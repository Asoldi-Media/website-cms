// Generated legal pages through startSite: the site app, not the storefront test mount.
// On when site.legalPages is effective, byte-for-byte unchanged when it is not, a template file wins,
// a non-selling site has no terms page, and the admin screen does not record a version while the pages are off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listen } from './_shop-harness.js';
import { SHELL, trackerSeed } from './_tracker-site.js';
import { cmsFromApp } from '../server/html-tracker-v2.js';
import { legalStatePath } from '../server/legal/store.js';
import { startSite } from '../server/site.js';

const HAND_MADE = '<!doctype html><html><head><title>Hand made</title></head><body><p>HAND_MADE_PRIVACY</p></body></html>';

function writeSite(root, { seed = trackerSeed(), files = {}, posts = null } = {}) {
  const publicPath = join(root, 'public');
  mkdirSync(join(publicPath, '_cms'), { recursive: true });
  writeFileSync(join(publicPath, '_cms', 'shell.html'), SHELL);
  for (const [name, content] of Object.entries(files)) {
    const file = join(publicPath, name);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  }
  writeFileSync(join(root, 'cms.site.json'), JSON.stringify(seed));
  const data = join(root, 'data');
  mkdirSync(join(data, 'cms'), { recursive: true });
  if (posts !== null) writeFileSync(join(data, 'cms', 'posts.json'), JSON.stringify(posts));
  return data;
}

async function boot(root) {
  const app = startSite({ root, env: { CMS_HUB_URL: '', CMS_DATA_PATH: join(root, 'data'), CMS_SITE_KEY: 'legal-site' }, listen: false }).app;
  const server = await listen(app);
  return { app, server, origin: `http://127.0.0.1:${server.address().port}`, cms: cmsFromApp(app) };
}

async function stop(site) {
  site.cms?.scheduler?.stop();
  await new Promise((resolve) => site.server.close(resolve));
}

async function grab(origin, path, { method = 'GET' } = {}) {
  const res = await fetch(`${origin}${path}`, { method, redirect: 'manual' });
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type'), cache: res.headers.get('cache-control') };
}

function same(left, right, label) {
  assert.equal(left.status, right.status, label);
  assert.ok(left.body.equals(right.body), label);
  assert.equal(left.type, right.type, label);
}

test('startSite serves generated legal pages in the shell when site.legalPages is on', async () => {
  const root = mkdtempSync(join(tmpdir(), 'legal-on-'));
  writeSite(root);
  const site = await boot(root);
  try {
    const privacy = await grab(site.origin, '/personvern');
    const html = privacy.body.toString('utf8');
    assert.equal(privacy.status, 200);
    assert.match(html, /SHELL_HEADER/);
    assert.match(html, /data-cms-page-kind="legal"/);
    assert.match(html, /Behandlingsansvarlig/);
    const cookies = await grab(site.origin, '/informasjonskapsler');
    assert.equal(cookies.status, 200);
    assert.match(cookies.body.toString('utf8'), /Informasjonskapsler/);
    const terms = await grab(site.origin, '/salgsbetingelser');
    assert.equal(terms.status, 200);
    assert.match(terms.body.toString('utf8'), /Salgsbetingelser/);
    const api = await fetch(`${site.origin}/api/cms/legal/privacy?format=json`);
    assert.equal(api.status, 200);
    assert.equal((await api.json()).kind, 'privacy');
  } finally {
    await stop(site);
    rmSync(root, { recursive: true, force: true });
  }
});

test('with site.legalPages off the legal paths answer byte for byte as before', async () => {
  const root = mkdtempSync(join(tmpdir(), 'legal-off-'));
  writeSite(root, { posts: [], files: { 'personvern.html': HAND_MADE, 'om-personvern.html': HAND_MADE } });
  const site = await boot(root);
  try {
    const pinned = site.cms.featureStore.state().enabled['site.legalPages'];
    assert.equal(pinned, false);
    const privacy = await grab(site.origin, '/personvern');
    const twin = await grab(site.origin, '/om-personvern');
    same(privacy, twin, 'template privacy page');
    assert.match(privacy.body.toString('utf8'), /HAND_MADE_PRIVACY/);
    assert.equal(privacy.body.toString('utf8').includes('Behandlingsansvarlig'), false);
    const cookies = await grab(site.origin, '/informasjonskapsler');
    const missing = await grab(site.origin, '/not-a-page');
    same(cookies, missing, 'cookies path stays a 404');
    const terms = await grab(site.origin, '/salgsbetingelser');
    same(terms, missing, 'terms path stays a 404');
    assert.equal((await fetch(`${site.origin}/api/cms/legal/privacy`)).status, 404);
  } finally {
    await stop(site);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a template file at the legal path wins while site.legalPages is on', async () => {
  const root = mkdtempSync(join(tmpdir(), 'legal-file-'));
  writeSite(root, { files: { 'personvern.html': HAND_MADE, 'om-personvern.html': HAND_MADE } });
  const site = await boot(root);
  try {
    assert.equal(site.cms.featureStore.state().enabled['site.legalPages'], undefined);
    const privacy = await grab(site.origin, '/personvern');
    const twin = await grab(site.origin, '/om-personvern');
    same(privacy, twin, 'hand-made page');
    assert.match(privacy.body.toString('utf8'), /HAND_MADE_PRIVACY/);
    assert.equal(privacy.body.toString('utf8').includes('data-legal-kind'), false);
    const cookies = await grab(site.origin, '/informasjonskapsler');
    assert.equal(cookies.status, 200);
    assert.match(cookies.body.toString('utf8'), /Behandlingsansvarlig|Informasjonskapsler/);
  } finally {
    await stop(site);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a non-selling site serves no terms page', async () => {
  const root = mkdtempSync(join(tmpdir(), 'legal-brochure-'));
  const data = writeSite(root);
  const site = await boot(root);
  try {
    writeFileSync(join(data, 'cms', 'shop-mode.json'), JSON.stringify({ mode: 'none', at: '2026-06-01T00:00:00.000Z', source: 'file', rev: 1, by: '' }));
    const terms = await grab(site.origin, '/salgsbetingelser');
    const missing = await grab(site.origin, '/not-a-page');
    same(terms, missing, 'terms');
    const privacy = await grab(site.origin, '/personvern');
    assert.equal(privacy.status, 200);
    assert.match(privacy.body.toString('utf8'), /Behandlingsansvarlig/);
    assert.equal((await fetch(`${site.origin}/api/cms/legal/terms`)).status, 404);
  } finally {
    await stop(site);
    rmSync(root, { recursive: true, force: true });
  }
});

test('HEAD and a trailing slash serve the generated page, and a folder index or extensionless file wins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'legal-files-'));
  writeSite(root, {
    files: {
      'personvern/index.html': HAND_MADE,
      'om-personvern/index.html': HAND_MADE,
      salgsbetingelser: HAND_MADE,
      'om-salgsbetingelser': HAND_MADE,
    },
  });
  const site = await boot(root);
  try {
    const privacy = await grab(site.origin, '/personvern');
    const privacyTwin = await grab(site.origin, '/om-personvern');
    same(privacy, privacyTwin, 'folder index');
    assert.match(privacy.body.toString('utf8'), /HAND_MADE_PRIVACY/);
    assert.equal(privacy.body.toString('utf8').includes('data-legal-kind'), false);
    const terms = await grab(site.origin, '/salgsbetingelser');
    const termsTwin = await grab(site.origin, '/om-salgsbetingelser');
    same(terms, termsTwin, 'extensionless file');
    assert.match(terms.body.toString('utf8'), /HAND_MADE_PRIVACY/);
    assert.equal(terms.body.toString('utf8').includes('data-legal-kind'), false);
    const cookies = await grab(site.origin, '/informasjonskapsler');
    assert.equal(cookies.status, 200);
    assert.equal(cookies.cache, 'no-cache');
    assert.match(cookies.body.toString('utf8'), /Informasjonskapsler/);
    const head = await grab(site.origin, '/informasjonskapsler', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    assert.equal(head.cache, 'no-cache');
    assert.match(head.type, /text\/html/);
    const slash = await grab(site.origin, '/informasjonskapsler/');
    assert.equal(slash.status, 200);
    assert.equal(slash.cache, 'no-cache');
    assert.match(slash.body.toString('utf8'), /Informasjonskapsler/);
  } finally {
    await stop(site);
    rmSync(root, { recursive: true, force: true });
  }
});

test('an English site serves the legal pages on the English routes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'legal-en-'));
  writeSite(root, { seed: trackerSeed({ site: { name: 'Example Shop', language: 'en', locale: 'en-GB', currency: 'NOK' } }) });
  const site = await boot(root);
  try {
    const privacy = await grab(site.origin, '/privacy');
    assert.equal(privacy.status, 200);
    assert.match(privacy.body.toString('utf8'), /The Norwegian text governs/);
    assert.equal(privacy.cache, 'no-cache');
    const terms = await grab(site.origin, '/terms');
    assert.equal(terms.status, 200);
    assert.match(terms.body.toString('utf8'), /Terms of sale/);
    const cookies = await grab(site.origin, '/cookies');
    assert.equal(cookies.status, 200);
    assert.match(cookies.body.toString('utf8'), /About cookies/);
    const norwegian = await grab(site.origin, '/personvern');
    const missing = await grab(site.origin, '/not-a-page');
    same(norwegian, missing, 'norwegian path is not an English legal route');
  } finally {
    await stop(site);
    rmSync(root, { recursive: true, force: true });
  }
});

test('the admin legal screen records no version on a second boot while legal pages are off', async () => {
  const previous = process.env.CMS_LOCAL_OPEN;
  process.env.CMS_LOCAL_OPEN = '1';
  const root = mkdtempSync(join(tmpdir(), 'legal-boot-'));
  const data = writeSite(root, { posts: [] });
  const versions = async (site) => {
    const session = await (await fetch(`${site.origin}/api/cms/admin/local-session`)).json();
    const res = await fetch(`${site.origin}/api/cms/admin/legal`, { headers: { authorization: `Bearer ${session.token}` } });
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    return body.kinds.map((row) => row.version);
  };
  try {
    const first = await boot(root);
    try {
      assert.deepEqual(await versions(first), [0, 0, 0]);
    } finally {
      await stop(first);
    }
    const second = await boot(root);
    try {
      assert.deepEqual(await versions(second), [0, 0, 0]);
      const file = legalStatePath(data);
      const stored = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { pages: {} };
      for (const kind of ['terms', 'privacy', 'cookies']) assert.equal((stored.pages?.[kind] || []).length, 0, kind);
    } finally {
      await stop(second);
    }
  } finally {
    if (previous === undefined) delete process.env.CMS_LOCAL_OPEN;
    else process.env.CMS_LOCAL_OPEN = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

async function adminLegal(site) {
  const session = await (await fetch(`${site.origin}/api/cms/admin/local-session`)).json();
  const res = await fetch(`${site.origin}/api/cms/admin/legal`, { headers: { authorization: `Bearer ${session.token}` } });
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}

async function withLocalOpen(fn) {
  const previous = process.env.CMS_LOCAL_OPEN;
  process.env.CMS_LOCAL_OPEN = '1';
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.CMS_LOCAL_OPEN;
    else process.env.CMS_LOCAL_OPEN = previous;
  }
}

test('the settings screen and the check name each legal path where the template page is served, through startSite', async () => {
  await withLocalOpen(async () => {
    const cases = [
      { label: 'html file at the legal route', files: { 'personvern.html': HAND_MADE }, seed: trackerSeed(), kind: 'privacy', path: '/personvern' },
      { label: 'an about page that took the legal route', files: { 'personvern.html': HAND_MADE }, seed: trackerSeed({ pages: [{ route: '/personvern', title: 'Om oss', kind: 'about' }] }), kind: 'privacy', path: '/personvern' },
      { label: 'extensionless file', files: { salgsbetingelser: HAND_MADE }, seed: trackerSeed(), kind: 'terms', path: '/salgsbetingelser' },
      { label: 'an English about page that took the legal route', files: { 'privacy.html': HAND_MADE }, seed: trackerSeed({ site: { name: 'Example Shop', language: 'en', locale: 'en-GB', currency: 'GBP' }, pages: [{ route: '/privacy', title: 'About', kind: 'about' }] }), kind: 'privacy', path: '/privacy' },
    ];
    for (const item of cases) {
      const root = mkdtempSync(join(tmpdir(), 'legal-kept-'));
      writeSite(root, { seed: item.seed, files: item.files });
      const site = await boot(root);
      try {
        const body = await adminLegal(site);
        const row = body.kinds.find((entry) => entry.kind === item.kind);
        assert.equal(row.templatePageKept, item.path, item.label);
        assert.ok(body.check.templateKept.includes(item.kind), item.label);
        const served = await grab(site.origin, item.path);
        assert.match(served.body.toString('utf8'), /HAND_MADE_PRIVACY/, item.label);
      } finally {
        await stop(site);
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});

test('a custom legal route that was not dropped keeps the generated page, so a file at the default path is not named', async () => {
  await withLocalOpen(async () => {
    const root = mkdtempSync(join(tmpdir(), 'legal-custom-'));
    writeSite(root, { seed: trackerSeed({ routes: { legalPrivacy: '/privacy-policy' } }), files: { 'personvern.html': HAND_MADE } });
    const site = await boot(root);
    try {
      const body = await adminLegal(site);
      const row = body.kinds.find((entry) => entry.kind === 'privacy');
      assert.equal(row.path, '/privacy-policy');
      assert.equal(row.templatePageKept, undefined);
      assert.equal(body.check.templateKept.includes('privacy'), false);
      const generated = await grab(site.origin, '/privacy-policy');
      assert.equal(generated.status, 200);
      assert.equal(generated.body.toString('utf8').includes('HAND_MADE_PRIVACY'), false);
    } finally {
      await stop(site);
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test('a dropped legal route with no template file there shows no path', async () => {
  await withLocalOpen(async () => {
    const root = mkdtempSync(join(tmpdir(), 'legal-dropped-'));
    writeSite(root, { seed: trackerSeed({ pages: [{ route: '/personvern', title: 'Om oss', kind: 'about' }] }) });
    const site = await boot(root);
    try {
      const row = (await adminLegal(site)).kinds.find((entry) => entry.kind === 'privacy');
      assert.equal(row.path, '');
      assert.equal(row.templatePageKept, undefined);
    } finally {
      await stop(site);
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test('with site.legalPages off the settings screen and the check name no kept template page', async () => {
  await withLocalOpen(async () => {
    const root = mkdtempSync(join(tmpdir(), 'legal-kept-off-'));
    writeSite(root, { posts: [], files: { 'personvern.html': HAND_MADE, salgsbetingelser: HAND_MADE } });
    const site = await boot(root);
    try {
      assert.equal(site.cms.featureStore.state().enabled['site.legalPages'], false);
      const body = await adminLegal(site);
      for (const row of body.kinds) assert.equal(row.templatePageKept, undefined, row.kind);
      assert.deepEqual(body.check.templateKept, []);
    } finally {
      await stop(site);
      rmSync(root, { recursive: true, force: true });
    }
  });
});
