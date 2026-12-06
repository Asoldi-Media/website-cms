/**
 * Partner page: a 6-hour pull of the hub list, the shell page, and the sitemap.
 * A site whose hub config has no linkNetwork.enabled makes no call.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { ROUTE_KEYS, ROUTE_KEYS_2_4 } from '../server/capabilities.js';
import { hubConfigSiteTag } from '../server/hub-config.js';
import { storefrontStrings } from '../server/i18n/index.js';
import { ROBOTS_BY_KIND } from '../server/page-shell.js';
import {
  PARTNER_LINKS_EVERY_MS,
  PARTNER_LINKS_MAX,
  PARTNER_LINKS_PATH,
  createPartnerLinks,
  guardNetworkLinks,
  networkHost,
  partnerLinksPath,
  partnerPageHtml,
  sanitizePartnerLinks,
} from '../server/partner-links.js';
import { DEFAULT_ROUTES } from '../server/routes-map.js';
import { buildSitemapXml } from '../server/seo-sitemap.js';
import createCmsRoutes, { mountCmsAdmin } from '../server/routes.js';

const SHELL = '<!doctype html><html><head><title>Shell</title></head><body><header>SHELL_HEADER</header><main data-cms-region="main"></main><footer>SHELL_FOOTER</footer></body></html>';

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'partner-page-'));
}

function fakeResponse(reply) {
  return {
    status: reply.status,
    headers: { get: () => null },
    json: async () => reply.body,
    body: { cancel: async () => {} },
  };
}

function harness({ config = () => ({ linkNetwork: { enabled: true }, websitePlan: 'tier-2-seo' }), feature = () => true, replies = [] } = {}) {
  const root = tempDir();
  const calls = [];
  let cursor = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const reply = replies[Math.min(cursor, Math.max(0, replies.length - 1))] || { status: 500, body: {} };
    cursor += 1;
    if (reply.throw) throw new Error(reply.throw);
    return fakeResponse(reply);
  };
  const links = createPartnerLinks({
    dataPath: root,
    hubUrl: 'https://hub.example.invalid',
    siteKey: 'site-key-1',
    fetchImpl,
    peekConfig: () => config(),
    getConfig: async () => config(),
    featureOn: () => feature(),
    log: { warn() {} },
  });
  return { root, links, calls, close: () => rmSync(root, { recursive: true, force: true }) };
}

const GOOD = {
  status: 200,
  body: {
    enabled: true,
    links: [
      { href: 'https://north-pier.example.invalid/om', anchor: 'Blåbær & Co <nord>' },
      { href: 'javascript:alert(1)', anchor: 'Dropped' },
      { href: (() => { const u = new URL('https://blue-fjord.example.invalid/'); u.username = 'user'; u.password = 'pass'; return u.href; })(), anchor: 'Secret' },
      { href: 'https://blue-fjord.example.invalid/besok', anchor: 'Blue Fjord' },
      { href: 'notaurl', anchor: 'Relative' },
      { href: 'https://north-pier.example.invalid/om', anchor: 'Duplicate' },
    ],
  },
};

test('the partners route is appended, with the nb and en paths, and the page is index,follow', () => {
  assert.equal(ROUTE_KEYS.includes('partners'), true);
  assert.equal(ROUTE_KEYS_2_4.at(-1), 'partners');
  assert.equal(ROUTE_KEYS[ROUTE_KEYS.indexOf('legalCookies') + 1], 'partners');
  assert.equal(DEFAULT_ROUTES.nb.partners, '/partnere');
  assert.equal(DEFAULT_ROUTES.en.partners, '/partners');
  assert.equal(ROBOTS_BY_KIND.partners, 'index,follow');
  assert.equal(PARTNER_LINKS_EVERY_MS, 6 * 60 * 60 * 1000);
  assert.equal(storefrontStrings('nb').content.partnersTitle, 'Partnere');
  assert.equal(storefrontStrings('en').content.partnersTitle, 'Partners');
});

test('a site config without linkNetwork.enabled makes no call, and a request never pulls', async () => {
  for (const value of [undefined, null, {}, { linkNetwork: {} }, { linkNetwork: { enabled: false } }, { linkNetwork: { enabled: 'true' } }]) {
    const bag = harness({ config: () => value, replies: [GOOD] });
    try {
      assert.equal(bag.links.scheduled(), false, JSON.stringify(value));
      const result = await bag.links.pull();
      assert.equal(result.called, false);
      assert.equal(bag.calls.length, 0);
      assert.equal(bag.links.status().code, 'disabled');
      assert.deepEqual(bag.links.departedHosts(), []);
    } finally {
      bag.close();
    }
  }
});

test('the pull sends the site key, keeps a safe handful, and serves the last good list after an error', async () => {
  const bag = harness({ replies: [GOOD, { status: 503, body: { enabled: true, links: [] } }, { throw: 'down' }, { status: 200, body: { enabled: true, links: 'nope' } }] });
  try {
    assert.equal(bag.links.status().code, 'disabled');
    const first = await bag.links.pull();
    assert.equal(first.called, true);
    assert.equal(first.count, 2);
    assert.equal(bag.calls.length, 1);
    assert.equal(bag.calls[0].url, `https://hub.example.invalid${PARTNER_LINKS_PATH}`);
    assert.equal(bag.calls[0].init.headers['x-site-key'], 'site-key-1');
    const view = bag.links.status();
    assert.equal(view.code, 'ok');
    assert.deepEqual(view.links.map((link) => link.anchor), ['Blåbær & Co <nord>', 'Blue Fjord']);
    const html = partnerPageHtml({ links: view.links, title: 'Partnere' });
    assert.match(html, /<h1>Partnere<\/h1>/);
    assert.match(html, /<a href="https:\/\/north-pier\.example\.invalid\/om">Blåbær &amp; Co &lt;nord&gt;<\/a>/);
    assert.equal(html.includes('nofollow'), false);
    assert.equal(html.includes('javascript'), false);
    assert.equal(html.includes('user:pass@'), false);
    assert.equal(html.includes('Secret'), false);
    assert.deepEqual(bag.links.departedHosts(), []);
    for (const next of ['503', 'down', 'malformed']) {
      const again = await bag.links.pull();
      assert.equal(again.kept, true, next);
      assert.equal(bag.links.status().code, 'ok');
      assert.equal(bag.links.status().links.length, 2);
    }
    assert.equal(bag.calls.length, 4);
  } finally {
    bag.close();
  }
});

test('a disabled answer stops the page and remembers the hosts; an empty list is an empty page', async () => {
  const bag = harness({
    replies: [
      GOOD,
      { status: 404, body: { code: 'disabled' } },
      GOOD,
      { status: 200, body: { enabled: false, links: [{ href: 'https://north-pier.example.invalid/', anchor: 'North Pier' }] } },
      { status: 200, body: { enabled: true, links: [] } },
    ],
  });
  try {
    await bag.links.pull();
    assert.equal(bag.links.status().code, 'ok');
    await bag.links.pull();
    assert.equal(bag.links.status().code, 'disabled');
    assert.deepEqual(bag.links.departedHosts().sort(), ['blue-fjord.example.invalid', 'north-pier.example.invalid']);
    await bag.links.pull();
    assert.equal(bag.links.status().code, 'ok');
    await bag.links.pull();
    assert.equal(bag.links.status().code, 'disabled');
    assert.ok(bag.links.departedHosts().includes('north-pier.example.invalid'));
    await bag.links.pull();
    assert.equal(bag.links.status().code, 'empty');
    assert.equal(bag.links.sitemapPath({ version: 2, site: { language: 'nb' }, routes: {} }), '');
  } finally {
    bag.close();
  }
});

test('the feature being off is a 404 even when the hub list has links, and the sitemap stays empty', async () => {
  const bag = harness({ feature: () => false, replies: [GOOD] });
  try {
    await bag.links.pull();
    assert.equal(bag.calls.length, 1, 'the site config still allows the pull');
    assert.equal(bag.links.status().code, 'feature-off');
    assert.equal(bag.links.read().active, true, 'the feature gate does not wipe the saved list');
    assert.deepEqual(bag.links.departedHosts().sort(), ['blue-fjord.example.invalid', 'north-pier.example.invalid']);
    const seed = { version: 2, site: { language: 'nb' }, routes: {}, seo: { version: 1, canonicalOrigin: 'https://example.invalid' } };
    assert.equal(bag.links.sitemapPath(seed), '');
    const xml = buildSitemapXml({ seed, extraPaths: [] });
    assert.equal(xml.includes('/partnere'), false);
    assert.equal(buildSitemapXml({ seed, extraPaths: [bag.links.sitemapPath(seed)] }), xml);
  } finally {
    bag.close();
  }
});

test('the sitemap lists the page only when there is at least one link', async () => {
  const bag = harness({ replies: [GOOD] });
  try {
    const seed = { version: 2, site: { language: 'en' }, routes: {}, seo: { version: 1, canonicalOrigin: 'https://example.invalid' } };
    const before = buildSitemapXml({ seed });
    assert.equal(bag.links.sitemapPath(seed), '');
    assert.equal(buildSitemapXml({ seed, extraPaths: [] }), before);
    await bag.links.pull();
    assert.equal(bag.links.sitemapPath(seed), '/partners');
    const xml = buildSitemapXml({ seed, extraPaths: [bag.links.sitemapPath(seed)] });
    assert.equal(xml.includes('<loc>https://example.invalid/partners</loc>'), true);
    assert.equal(before.includes('/partners'), false);
  } finally {
    bag.close();
  }
});

test('more than a handful of links is cut, and two pulls at once share one call', async () => {
  const many = Array.from({ length: PARTNER_LINKS_MAX + 4 }, (_n, i) => ({ href: `https://p${i}.example.invalid/`, anchor: `Partner ${i}` }));
  let hits = 0;
  const root = tempDir();
  try {
    const links = createPartnerLinks({
      dataPath: root,
      hubUrl: 'https://hub.example.invalid',
      siteKey: 'site-key-1',
      peekConfig: () => ({ linkNetwork: { enabled: true } }),
      getConfig: async () => ({ linkNetwork: { enabled: true } }),
      featureOn: () => true,
      log: { warn() {} },
      fetchImpl: () => new Promise((resolve) => {
        hits += 1;
        setTimeout(() => resolve(fakeResponse({ status: 200, body: { enabled: true, links: many } })), 20);
      }),
    });
    const [a, b] = await Promise.all([links.pull(), links.pull()]);
    assert.equal(hits, 1);
    assert.equal(a.count, PARTNER_LINKS_MAX);
    assert.equal(b.count, PARTNER_LINKS_MAX);
    assert.equal(sanitizePartnerLinks(many).links.length, PARTNER_LINKS_MAX);
    assert.equal(networkHost('https://www.P0.example.invalid/x'), 'p0.example.invalid');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function request(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method: 'GET', headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('the page renders in the shell when the network is on, and a request does not call the hub', async () => {
  const calls = [];
  let partnerBody = { enabled: true, links: [{ href: 'https://north-pier.example.invalid/om', anchor: 'Blåbær & Co <nord>' }] };
  const hub = express();
  hub.use(express.json());
  hub.use((req, res) => {
    calls.push({ method: req.method, path: req.path, key: req.get('x-site-key') || '', credential: req.get('x-site-credential') || '' });
    if (req.path === '/api/hub/site-config') {
      res.json({ name: 'Example Workshop', websitePlan: 'tier-2-seo', linkNetwork: { enabled: true }, features: { blog: true } });
      return;
    }
    if (req.path === PARTNER_LINKS_PATH) {
      res.json(partnerBody);
      return;
    }
    res.json({ ok: true });
  });
  const hubServer = await listen(hub);
  const root = tempDir();
  const publicPath = path.join(root, 'public');
  mkdirSync(path.join(publicPath, '_cms'), { recursive: true });
  writeFileSync(path.join(publicPath, '_cms', 'shell.html'), SHELL);
  const seed = {
    version: 2,
    site: { name: 'Example Workshop', language: 'nb', locale: 'nb-NO', currency: 'NOK' },
    routes: {},
    shell: { file: '_cms/shell.html' },
    pages: [],
    seo: { version: 1, canonicalOrigin: 'https://example.invalid' },
    setup: { featureSpec: { defaults: { 'seo.linkNetwork': true } } },
  };
  const app = express();
  const router = createCmsRoutes({
    hubUrl: `http://127.0.0.1:${hubServer.address().port}`,
    siteKey: 'partner-site',
    dataPath: path.join(root, 'data'),
    siteSeed: seed,
    publicPath,
    hubEnroll: false,
    bootDelayMs: 60_000,
    adminSecret: 'test-secret',
  });
  app.use('/api/cms', router);
  mountCmsAdmin(app, { publicPath, siteSeed: seed, cms: router.cms });
  const server = await listen(app);
  const port = server.address().port;
  try {
    const early = await request(port, '/partnere');
    assert.equal(early.status, 404);
    assert.equal(early.body.includes('SHELL_HEADER'), true);
    assert.equal(early.body.includes('north-pier'), false);
    assert.equal(calls.some((row) => row.path === PARTNER_LINKS_PATH), false);

    const pulled = await router.cms.partnerLinks.pull();
    assert.equal(pulled.count, 1);
    const partnerCall = calls.filter((row) => row.path === PARTNER_LINKS_PATH);
    assert.equal(partnerCall.length, 1);
    assert.equal(partnerCall[0].key, 'partner-site');
    assert.match(partnerCall[0].credential, /^[A-Za-z0-9_-]{43}$/);

    const page = await request(port, '/partnere', { host: 'example.invalid' });
    assert.equal(page.status, 200);
    assert.equal(page.body.includes('SHELL_HEADER'), true);
    assert.equal(page.body.includes('SHELL_FOOTER'), true);
    assert.match(page.body, /<main[^>]*data-cms-region="main"/);
    assert.match(page.body, /<meta name="robots" content="index,follow">/);
    assert.match(page.body, /<link rel="canonical" href="https:\/\/example\.invalid\/partnere">/);
    assert.match(page.body, /<meta name="description" content="Blåbær &amp; Co &lt;nord&gt;">/);
    assert.match(page.body, /<a href="https:\/\/north-pier\.example\.invalid\/om">Blåbær &amp; Co &lt;nord&gt;<\/a>/);
    assert.equal(page.body.includes('nofollow'), false);
    assert.equal(calls.filter((row) => row.path === PARTNER_LINKS_PATH).length, 1, 'rendering the page does not pull');

    const map = await request(port, '/sitemap.xml');
    assert.equal(map.status, 200);
    assert.equal(map.body.includes('<loc>https://example.invalid/partnere</loc>'), true);

    partnerBody = { enabled: true, links: [] };
    await router.cms.partnerLinks.pull();
    const empty = await request(port, '/partnere');
    assert.equal(empty.status, 404);
    const quiet = await request(port, '/sitemap.xml');
    assert.equal(quiet.body.includes('/partnere'), false);
  } finally {
    router.cms.scheduler.stop();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => hubServer.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

test('a tier without the feature, and a switched-off site, answer 404 and do not list the page', async () => {
  const calls = [];
  let plan = 'tier-1-standard';
  let network = true;
  const hub = express();
  hub.use((req, res) => {
    calls.push(req.path);
    if (req.path === '/api/hub/site-config') {
      res.json({ name: 'Example Workshop', websitePlan: plan, ...(network ? { linkNetwork: { enabled: true } } : {}), features: { blog: true } });
      return;
    }
    if (req.path === PARTNER_LINKS_PATH) {
      res.json({ enabled: true, links: [{ href: 'https://north-pier.example.invalid/', anchor: 'North Pier' }] });
      return;
    }
    res.json({ ok: true });
  });
  const hubServer = await listen(hub);
  const root = tempDir();
  const publicPath = path.join(root, 'public');
  mkdirSync(path.join(publicPath, '_cms'), { recursive: true });
  writeFileSync(path.join(publicPath, '_cms', 'shell.html'), SHELL);
  const seed = {
    version: 2,
    site: { name: 'Example Workshop', language: 'nb' },
    routes: {},
    shell: { file: '_cms/shell.html' },
    pages: [],
    seo: { version: 1, canonicalOrigin: 'https://example.invalid' },
  };
  const app = express();
  const router = createCmsRoutes({
    hubUrl: `http://127.0.0.1:${hubServer.address().port}`,
    siteKey: 'partner-site',
    dataPath: path.join(root, 'data'),
    siteSeed: seed,
    publicPath,
    hubEnroll: false,
    bootDelayMs: 60_000,
    adminSecret: 'test-secret',
  });
  app.use('/api/cms', router);
  mountCmsAdmin(app, { publicPath, siteSeed: seed, cms: router.cms });
  const server = await listen(app);
  const port = server.address().port;
  try {
    await router.cms.partnerLinks.pull();
    assert.equal(calls.includes(PARTNER_LINKS_PATH), true);
    const off = await request(port, '/partnere');
    assert.equal(off.status, 404);
    assert.equal(off.body.includes('North Pier'), false);
    assert.equal((await request(port, '/sitemap.xml')).body.includes('/partnere'), false);

    plan = 'tier-2-seo';
    network = false;
    await router.cms.hubConfig.get({ fresh: true });
    const before = calls.filter((row) => row === PARTNER_LINKS_PATH).length;
    const skipped = await router.cms.partnerLinks.pull();
    assert.equal(skipped.called, false);
    assert.equal(calls.filter((row) => row === PARTNER_LINKS_PATH).length, before);
    assert.equal((await request(port, '/partnere')).status, 404);
  } finally {
    router.cms.scheduler.stop();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => hubServer.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

test('switching the site config off unlinks every delivered host and leaves a client link', async () => {
  let config = { linkNetwork: { enabled: true } };
  const bag = harness({ config: () => config, replies: [GOOD] });
  const body = '<p><a href="https://north-pier.example.invalid/om">North Pier</a> and <a href="https://client-shop.example.invalid/egen">Ours</a>.</p>';
  try {
    await bag.links.pull();
    assert.deepEqual(bag.links.departedHosts(), []);
    assert.equal(guardNetworkLinks(body, bag.links.departedHosts()), body);
    config = { linkNetwork: { enabled: false } };
    assert.equal(bag.links.status().code, 'disabled');
    assert.equal(bag.links.scheduled(), true);
    assert.deepEqual(bag.links.departedHosts().sort(), ['blue-fjord.example.invalid', 'north-pier.example.invalid']);
    const html = guardNetworkLinks(body, bag.links.departedHosts());
    assert.equal(html.includes('href="https://north-pier.example.invalid/om"'), false);
    assert.equal(html.includes('North Pier'), true);
    assert.equal(html.includes('href="https://client-shop.example.invalid/egen"'), true);
    const stopped = await bag.links.pull();
    assert.equal(stopped.called, false);
    assert.equal(bag.calls.length, 1);
    assert.equal(bag.links.read().active, false);
    assert.equal(bag.links.scheduled(), false);
    assert.deepEqual(bag.links.departedHosts().sort(), ['blue-fjord.example.invalid', 'north-pier.example.invalid']);
    config = null;
    assert.deepEqual(bag.links.departedHosts().sort(), ['blue-fjord.example.invalid', 'north-pier.example.invalid']);
  } finally {
    bag.close();
  }
});

test('a 404 without code disabled keeps the list, and a throwing getConfig uses peekConfig', async () => {
  const bag = harness({ replies: [GOOD, { status: 404, body: { code: 'missing' } }, { status: 404, body: {} }] });
  try {
    await bag.links.pull();
    assert.equal(bag.links.status().code, 'ok');
    for (const label of ['missing', 'empty']) {
      const again = await bag.links.pull();
      assert.equal(again.kept, true, label);
      assert.equal(again.called, true, label);
      assert.equal(bag.links.status().code, 'ok');
      assert.equal(bag.links.status().links.length, 2);
    }
  } finally {
    bag.close();
  }
  const root = tempDir();
  try {
    let peeks = 0;
    const links = createPartnerLinks({
      dataPath: root,
      hubUrl: 'https://hub.example.invalid',
      siteKey: 'site-key-1',
      peekConfig: () => {
        peeks += 1;
        return { linkNetwork: { enabled: true } };
      },
      getConfig: async () => { throw new Error('config down'); },
      featureOn: () => true,
      log: { warn() {} },
      fetchImpl: async () => fakeResponse(GOOD),
    });
    const result = await links.pull();
    assert.equal(result.called, true);
    assert.equal(result.count, 2);
    assert.ok(peeks >= 1);
    assert.equal(links.status().code, 'ok');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('partner-links.json is tagged for this site and a file for another site is ignored', async () => {
  const bag = harness({ replies: [GOOD] });
  const warnings = [];
  try {
    await bag.links.pull();
    const file = partnerLinksPath(bag.root);
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(saved.site, hubConfigSiteTag('https://hub.example.invalid', 'site-key-1'));
    assert.equal(readFileSync(file, 'utf8').includes('site-key-1'), false);
    const other = createPartnerLinks({
      dataPath: bag.root,
      hubUrl: 'https://hub.example.invalid',
      siteKey: 'other-site',
      peekConfig: () => ({ linkNetwork: { enabled: true } }),
      getConfig: async () => ({ linkNetwork: { enabled: true } }),
      featureOn: () => true,
      log: { warn(line) { warnings.push(String(line)); } },
      fetchImpl: async () => { throw new Error('no call'); },
    });
    assert.equal(other.status().code, 'disabled');
    assert.deepEqual(other.departedHosts(), []);
    assert.ok(warnings.some((line) => line.includes('another site')));
    const otherHub = createPartnerLinks({
      dataPath: bag.root,
      hubUrl: 'https://other-hub.example.invalid',
      siteKey: 'site-key-1',
      peekConfig: () => ({ linkNetwork: { enabled: true } }),
      getConfig: async () => ({ linkNetwork: { enabled: true } }),
      featureOn: () => true,
      log: { warn() {} },
      fetchImpl: async () => { throw new Error('no call'); },
    });
    assert.equal(otherHub.status().code, 'disabled');
    assert.deepEqual(otherHub.departedHosts(), []);
    delete saved.site;
    writeFileSync(file, JSON.stringify(saved));
    assert.equal(bag.links.status().code, 'disabled');
    assert.deepEqual(bag.links.departedHosts(), []);
  } finally {
    bag.close();
  }
});

test('a public file at the partners path is the page, including when the network has links', async () => {
  const calls = [];
  const hub = express();
  hub.use(express.json());
  hub.use((req, res) => {
    calls.push(req.path);
    if (req.path === '/api/hub/site-config') {
      res.json({ name: 'Example Workshop', websitePlan: 'tier-2-seo', linkNetwork: { enabled: true }, features: { blog: true } });
      return;
    }
    if (req.path === PARTNER_LINKS_PATH) {
      res.json({ enabled: true, links: [{ href: 'https://north-pier.example.invalid/om', anchor: 'North Pier' }] });
      return;
    }
    res.json({ ok: true });
  });
  const hubServer = await listen(hub);
  const root = tempDir();
  const publicPath = path.join(root, 'public');
  mkdirSync(path.join(publicPath, '_cms'), { recursive: true });
  writeFileSync(path.join(publicPath, '_cms', 'shell.html'), SHELL);
  writeFileSync(path.join(publicPath, 'partnere.html'), '<!doctype html><html><head><title>Template</title></head><body><p>TEMPLATE_PARTNERS</p></body></html>');
  const seed = {
    version: 2,
    site: { name: 'Example Workshop', language: 'nb' },
    routes: {},
    shell: { file: '_cms/shell.html' },
    pages: [],
    seo: { version: 1, canonicalOrigin: 'https://example.invalid' },
  };
  const app = express();
  const router = createCmsRoutes({
    hubUrl: `http://127.0.0.1:${hubServer.address().port}`,
    siteKey: 'partner-site',
    dataPath: path.join(root, 'data'),
    siteSeed: seed,
    publicPath,
    hubEnroll: false,
    bootDelayMs: 60_000,
    adminSecret: 'test-secret',
  });
  app.use('/api/cms', router);
  mountCmsAdmin(app, { publicPath, siteSeed: seed, cms: router.cms });
  const server = await listen(app);
  const port = server.address().port;
  try {
    const pulled = await router.cms.partnerLinks.pull();
    assert.equal(pulled.count, 1);
    const page = await request(port, '/partnere');
    assert.equal(page.status, 200);
    assert.equal(page.body.includes('TEMPLATE_PARTNERS'), true);
    assert.equal(page.body.includes('north-pier.example.invalid'), false);
    assert.equal(calls.filter((row) => row === PARTNER_LINKS_PATH).length, 1);
  } finally {
    router.cms.scheduler.stop();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => hubServer.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

test('a switched-off network turns a delivered host into text on the post page and in the posts API', async () => {
  const delivered = 'https://north-pier.example.invalid/om';
  const client = 'https://client-shop.example.invalid/egen';
  let network = { enabled: true };
  const hub = express();
  hub.use(express.json());
  hub.use((req, res) => {
    if (req.path === '/api/hub/site-config') {
      res.json({ name: 'Example Workshop', websitePlan: 'tier-2-seo', linkNetwork: network, features: { blog: true } });
      return;
    }
    if (req.path === PARTNER_LINKS_PATH) {
      res.json({ enabled: true, links: [{ href: delivered, anchor: 'North Pier' }] });
      return;
    }
    res.json({ ok: true });
  });
  const hubServer = await listen(hub);
  const root = tempDir();
  const publicPath = path.join(root, 'public');
  mkdirSync(path.join(publicPath, '_cms'), { recursive: true });
  writeFileSync(path.join(publicPath, '_cms', 'shell.html'), SHELL);
  const seed = {
    version: 2,
    site: { name: 'Example Workshop', language: 'nb' },
    routes: {},
    shell: { file: '_cms/shell.html' },
    pages: [],
    seo: { version: 1, canonicalOrigin: 'https://example.invalid' },
    setup: { featureSpec: { defaults: { 'seo.linkNetwork': true } } },
  };
  const app = express();
  const router = createCmsRoutes({
    hubUrl: `http://127.0.0.1:${hubServer.address().port}`,
    siteKey: 'partner-site',
    dataPath: path.join(root, 'data'),
    siteSeed: seed,
    publicPath,
    hubEnroll: false,
    bootDelayMs: 60_000,
    adminSecret: 'test-secret',
  });
  app.use('/api/cms', router);
  mountCmsAdmin(app, { publicPath, siteSeed: seed, cms: router.cms });
  const server = await listen(app);
  const port = server.address().port;
  const block = `<p>See <a href="${delivered}">North Pier</a> and <a href="${client}">Ours</a>.</p>`;
  try {
    const created = router.cms.store.createPost({ title: 'A note', slug: 'a-note', status: 'published', blocks: [{ type: 'text', text: block }] }, { name: 'Editor' });
    assert.equal(created.ok, true);
    const pulled = await router.cms.partnerLinks.pull();
    assert.equal(pulled.count, 1);
    const linked = await request(port, '/blogg/a-note');
    assert.equal(linked.status, 200);
    assert.equal(linked.body.includes(`href="${delivered}"`), true);
    assert.equal(linked.body.includes(`href="${client}"`), true);
    const apiBefore = JSON.parse((await request(port, '/api/cms/posts/a-note')).body);
    assert.equal(apiBefore.blocks[0].text.includes(`href="${delivered}"`), true);
    assert.equal(apiBefore.blocks[0].text.includes(`href="${client}"`), true);

    network = { enabled: false };
    await router.cms.hubConfig.get({ fresh: true });
    const page = await request(port, '/blogg/a-note');
    assert.equal(page.status, 200);
    assert.equal(page.body.includes(`href="${delivered}"`), false);
    assert.equal(page.body.includes('North Pier'), true);
    assert.equal(page.body.includes(`href="${client}"`), true);
    for (const urlPath of ['/api/cms/posts', '/api/cms/posts/a-note']) {
      const payload = JSON.parse((await request(port, urlPath)).body);
      const post = Array.isArray(payload) ? payload[0] : payload;
      const text = post.blocks.map((row) => row.text || row.html || '').join('\n');
      assert.equal(text.includes(`href="${delivered}"`), false, urlPath);
      assert.equal(text.includes('North Pier'), true, urlPath);
      assert.equal(text.includes(`href="${client}"`), true, urlPath);
    }
    const stored = router.cms.store.getPostBySlug('a-note');
    assert.equal(stored.blocks[0].text.includes(`href="${delivered}"`), true, 'the saved post is not rewritten');
  } finally {
    router.cms.scheduler.stop();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => hubServer.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

test('with the network on and a saved active list, the default-off feature keeps the partner page at 404 and the sitemap at 200', async () => {
  const hub = express();
  hub.use(express.json());
  hub.use((req, res) => {
    if (req.path === '/api/hub/site-config') {
      res.json({ name: 'Example Workshop', websitePlan: 'tier-2-seo', linkNetwork: { enabled: true }, features: { blog: true } });
      return;
    }
    if (req.path === PARTNER_LINKS_PATH) {
      res.json({ enabled: true, links: [{ href: 'https://north-pier.example.invalid/om', anchor: 'North Pier' }] });
      return;
    }
    res.json({ ok: true });
  });
  const hubServer = await listen(hub);
  const root = tempDir();
  const publicPath = path.join(root, 'public');
  mkdirSync(path.join(publicPath, '_cms'), { recursive: true });
  writeFileSync(path.join(publicPath, '_cms', 'shell.html'), SHELL);
  const seed = {
    version: 2,
    site: { name: 'Example Workshop', language: 'nb', locale: 'nb-NO', currency: 'NOK' },
    routes: {},
    shell: { file: '_cms/shell.html' },
    pages: [],
    seo: { version: 1, canonicalOrigin: 'https://example.invalid' },
  };
  const app = express();
  const router = createCmsRoutes({
    hubUrl: `http://127.0.0.1:${hubServer.address().port}`,
    siteKey: 'partner-site',
    dataPath: path.join(root, 'data'),
    siteSeed: seed,
    publicPath,
    hubEnroll: false,
    bootDelayMs: 60_000,
    adminSecret: 'test-secret',
  });
  app.use('/api/cms', router);
  mountCmsAdmin(app, { publicPath, siteSeed: seed, cms: router.cms });
  const server = await listen(app);
  const port = server.address().port;
  try {
    const pulled = await router.cms.partnerLinks.pull();
    assert.equal(pulled.count, 1);
    assert.equal(router.cms.partnerLinks.read().active, true);
    assert.equal(router.cms.partnerLinks.status().code, 'feature-off');
    const page = await request(port, '/partnere');
    const map = await request(port, '/sitemap.xml', { host: 'example.invalid' });
    assert.equal(page.status, 404);
    assert.equal(map.status, 200);
    assert.equal(map.body.includes('/partnere') || map.body.includes('/partners'), false);
  } finally {
    router.cms.scheduler.stop();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => hubServer.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});
