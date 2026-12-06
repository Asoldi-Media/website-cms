#!/usr/bin/env node
/**
 * Browser smoke for the admin shell. It starts dev-server.mjs with a temporary data folder and a
 * synthetic shop preset (CMS_DEV_HUB_CONFIG), signs in through the local-open session and checks:
 *  - every route at 1440 px and 390 px: no console or page error, no horizontal scroll, no raw
 *    enum or feature key on screen; a screenshot of each goes to test-results/admin/;
 *  - deep links survive a reload and the browser's back button;
 *  - the first load (entry + shell) is at most 300 KB of JavaScript, and the GrapesJS email
 *    editor loads only on #/marketing/email/templates;
 *  - the Asoldi sign-in landing (/api/cms/admin/sso) and the local-open sign-in still sign in,
 *    and a used sign-in link does not;
 *  - the Stripe/PayPal return (/admin?payments=stripe) opens #/settings/payments;
 *  - without GET /api/cms/features the legacy menu shows, and a failing features request (a server
 *    error) shows a retry instead of the legacy menu; a writer never reaches owner-only routes;
 *  - the language switch works and is remembered, and in English the home page, every settings
 *    page and the shop pages show no Norwegian text from the dictionaries; no route shows a text key;
 *  - a shop module switched off shows "Ikke aktivert" with a link to Funksjoner; switching the
 *    email view to the lists and back keeps an unsaved template name;
 *  - the ./ClientCMS export's stylesheet (admin-dist/client-cms.css) styles a host page only while
 *    the admin scope is on <html>.
 *
 *   node scripts/admin-shell-smoke.mjs [--modules <dir with node_modules/playwright>] [--cdp <url>]
 *        [--public-host <name|ip|auto>] [--port 4610] [--out test-results/admin] [--preset <json>]
 *
 * Needs a built admin (npm run build:admin). Playwright is passed in with --modules (no new
 * dependency here); without --cdp it launches Playwright's Chromium. The sign-in check uses a
 * second CMS in this process with a stand-in hub on 127.0.0.1. Nothing leaves this machine.
 * Exit 0 = pass, 1 = failures, 2 = cannot run.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
  return acc;
}, []));
const PORT = Number(args.port || 4610);
const OUT = path.resolve(args.out || path.join(ROOT, 'test-results', 'admin'));
const PRESET = path.resolve(args.preset || path.join(ROOT, 'test', 'fixtures', 'dev-hub', 'shop.json'));
const INITIAL_JS_LIMIT = 300 * 1024;
const NB = JSON.parse(readFileSync(path.join(ROOT, 'client', 'i18n', 'nb.json'), 'utf8'));

/** Every dictionary merged (the shell's and each panel area's): { nb, en }. */
function allTexts() {
  const dirs = [path.join(ROOT, 'client', 'i18n')];
  const panels = path.join(ROOT, 'client', 'panels');
  for (const name of readdirSync(panels)) if (existsSync(path.join(panels, name, 'nb.json'))) dirs.push(path.join(panels, name));
  const texts = { nb: {}, en: {} };
  for (const dir of dirs) for (const lang of ['nb', 'en']) Object.assign(texts[lang], JSON.parse(readFileSync(path.join(dir, `${lang}.json`), 'utf8')));
  return texts;
}
const TEXTS = allTexts();
/** Text keys ('nav.orders', 'shopOps.toFulfil'): one on screen means a text that was never loaded. */
const TEXT_KEYS = Object.keys(TEXTS.nb);
/** Norwegian wording that English says differently: the longest part of each text between its {placeholders}. */
const NB_ONLY = [...new Set(Object.entries(TEXTS.nb).flatMap(([key, value]) => (typeof value === 'string' ? [[key, value]] : Object.entries(value).map(([form, text]) => [key, text, form])))
  .filter(([key, text, form]) => text !== (form ? TEXTS.en[key]?.[form] : TEXTS.en[key]))
  .map(([, text]) => text.split(/\{\w+\}/).map((part) => part.trim()).sort((a, b) => b.length - a.length)[0])
  .filter((part) => part.length >= 5 && /\p{L}{3}/u.test(part)))];
// The shell's own check (CMS_LOCAL_OPEN) must only apply to the dev server, not to the sign-in CMS below.
delete process.env.CMS_LOCAL_OPEN;

function loadModule(name) {
  const roots = [import.meta.url, ...(args.modules ? [path.join(path.resolve(args.modules), 'noop.js')] : [])];
  for (const root of roots) {
    try {
      return createRequire(root)(name);
    }
    catch { /* next */ }
  }
  return null;
}

/** The address the browser uses for this machine: loopback, a name, or (auto) this container's private IPv4. */
function publicHost() {
  const wanted = args['public-host'];
  if (!wanted) return '127.0.0.1';
  if (wanted !== 'auto') return wanted;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const nic of list || []) if (nic.family === 'IPv4' && !nic.internal) return nic.address;
  }
  return '127.0.0.1';
}

/** Chrome's debugging port answers only to an IP or localhost Host header, so resolve a container name first. */
async function cdpUrl(raw) {
  const url = new URL(raw);
  if (!/^[\d.]+$/.test(url.hostname) && url.hostname !== 'localhost') url.hostname = (await dns.lookup(url.hostname, { family: 4 })).address;
  return url.toString().replace(/\/$/, '');
}

async function waitForHttp(url, timeoutMs = 30000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    }
    catch { /* not up yet */ }
    if (Date.now() > until) throw new Error(`${url} did not answer`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** A small synthetic public site (the site-editor test pages) for the editor's preview frame. */
function syntheticSite(dir) {
  const pub = path.join(dir, 'public');
  mkdirSync(path.join(pub, 'om-oss'), { recursive: true });
  const fixtures = path.join(ROOT, 'test', 'fixtures', 'site-editor');
  writeFileSync(path.join(pub, 'index.html'), readFileSync(path.join(fixtures, 'index.html')));
  writeFileSync(path.join(pub, 'om-oss', 'index.html'), readFileSync(path.join(fixtures, 'about.html')));
  return dir;
}

function startDevServerProcess(dataPath, host, siteDir) {
  const child = spawn(process.execPath, [path.join(ROOT, 'dev-server.mjs')], {
    // The dev server serves ./public from its working folder as the client site.
    cwd: siteDir,
    env: { ...process.env, CMS_DATA_PATH: dataPath, CMS_DEV_HUB_CONFIG: PRESET, CMS_LOCAL_OPEN: '1', PORT: String(PORT), HOST: host, NODE_ENV: 'development' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));
  return { child, log };
}

/** A hub stand-in for the Asoldi sign-in check: each issued token works once. */
async function startSignInHub() {
  const tokens = new Map();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/api/cms/sso/redeem') {
        const token = JSON.parse(body || '{}').token;
        const ok = tokens.get(token) === 'fresh';
        if (ok) tokens.set(token, 'used');
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(ok ? { ok: true, by: 'smoke@example.com' } : { ok: false }));
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"message":"Not found"}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    issue() {
      const token = randomBytes(32).toString('base64url');
      tokens.set(token, 'fresh');
      return token;
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

async function startSignInCms(hubUrl, dataPath, host) {
  const { default: express } = await import('express');
  const { default: createCmsRoutes, mountCmsAdmin } = await import('../server/routes.js');
  const app = express();
  app.use(express.json());
  app.use('/api/cms', createCmsRoutes({ dataPath, hubUrl, siteKey: 'smoke-sso-site', hubEnroll: false, adminSecret: randomBytes(24).toString('hex') }));
  mountCmsAdmin(app, { publicPath: dataPath });
  const server = await new Promise((resolve) => {
    const s = app.listen(PORT + 1, host, () => resolve(s));
  });
  return { close: () => new Promise((r) => server.close(r)) };
}

/** Concrete paths for every route (detail routes get sample ids, content routes a sample type). */
async function routePaths() {
  const { ROUTES } = await import('../client/app/routes.js');
  const concrete = (r) => r.path.replace(':type', 'projects').replace(':id', r.id.startsWith('blog') ? '1' : 'sample-1').replace('/*', '');
  return ROUTES.filter((r) => !r.redirect).map((r) => ({ id: r.id, label: r.label, route: r, path: concrete(r) }));
}

/**
 * What the shell should show the owner, worked out the way the shell does: the feature tree from
 * GET /api/cms/features, or (404) the hub flags in /config with the shop modules.
 */
async function expectedAccess(origin, token) {
  const access = await import('../client/app/access.js');
  const { shopModulesFrom } = await import('../client/shop-modules.js');
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  const answer = await fetch(`${origin}/api/cms/features`, auth);
  const tree = answer.ok ? access.featuresFromResponse(await answer.json().catch(() => null)) : null;
  const config = await (await fetch(`${origin}/api/cms/config`)).json();
  const settings = config?.features?.ecommerce ? await (await fetch(`${origin}/api/cms/shop/admin/settings`, auth)).json().catch(() => null) : null;
  const features = tree || access.featuresFromLegacy(config, shopModulesFrom(settings?.modules));
  const ctx = { rank: 'admin', effective: features.effective };
  const navFor = (rank) => access.navGroups({ rank, effective: features.effective }).map((g) => NB[g.label]);
  const flags = config?.features || {};
  return {
    status: answer.status,
    tree: Boolean(tree),
    flagsOn: ['users', 'general', 'ecommerce', 'blog', 'emailMarketing', 'analytics'].every((k) => flags[k] === true),
    nav: navFor('admin'),
    navFor,
    shop: features.effective.has('shop'),
    firstFor: (rank) => access.firstPath({ rank, effective: features.effective }),
    // "Ikke aktivert": the feature is off, or the route is registered ahead of its screen.
    isOff: (route) => access.screenLock({ kind: 'screen', route, access: access.routeAccess(route, ctx) }, features) !== null,
    // Where "Ikke aktivert" links (Funksjoner), or null.
    switchOn: (route) => access.switchOnPath(route, access.screenLock({ kind: 'screen', route, access: access.routeAccess(route, ctx) }, features), features, ctx),
  };
}

/** Runs in the page: visible text that shows a raw enum (snake_case), a feature key or a text key. */
function rawEnums(textKeys = []) {
  const found = [];
  // A key as a whole word ('shopOps.toFulfil'), not inside an address or a longer name.
  const keys = textKeys.map((k) => [k, new RegExp(`(^|[^\\w.@])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w|\\.\\w)`)]);
  const skip = 'code, pre, textarea, input, select, option, script, style, iframe, svg, [data-raw-ok]';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest(skip)) continue;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') continue;
    const text = n.textContent;
    const hit = text.match(/\b[a-z]+_[a-z_]+\b/) || text.match(/\b(shop|email|blog|site|seo|forms|content|reviews|social|integrations|users|analytics|changeRequests|experiments|i18n)\.[a-zA-Z]+(\.[a-zA-Z]+)*\b/)
      || text.match(/\b(notEntitled|feature_off|feature_locked|employee|writer|member)\b/);
    if (hit) found.push(`${hit[0]} in "${text.trim().slice(0, 60)}"`);
    const key = keys.find(([, re]) => re.test(text));
    if (key) found.push(`text key ${key[0]} in "${text.trim().slice(0, 60)}"`);
  }
  return found;
}

/** Runs in the page: the Norwegian wordings in the list that the main area or the menus show. */
function norwegianOn(list) {
  const text = [...document.querySelectorAll('main, nav, header, aside')].map((el) => el.innerText).join('\n');
  return list.filter((nb) => text.includes(nb));
}

async function main() {
  const pw = loadModule('playwright') || loadModule('playwright-core');
  if (!pw) {
    console.error('Playwright is not installed here. Pass --modules <dir that holds node_modules/playwright>.');
    process.exit(2);
  }
  if (!existsSync(path.join(ROOT, 'admin-dist', 'index.html'))) {
    console.error('No built admin in admin-dist. Run npm run build:admin first.');
    process.exit(2);
  }
  const failures = [];
  const fail = (msg) => {
    failures.push(msg);
    console.log(`  FAIL ${msg}`);
  };
  const ok = (msg) => console.log(`  ok   ${msg}`);
  const check = (cond, good, bad = good) => (cond ? ok(good) : fail(bad));

  const host = publicHost();
  const bindHost = args['public-host'] ? '0.0.0.0' : '127.0.0.1';
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cms-admin-smoke-'));
  const dev = startDevServerProcess(path.join(tmp, 'dev'), bindHost, syntheticSite(path.join(tmp, 'site')));
  const signInHub = await startSignInHub();
  let signInCms = null;
  let browser = null;
  const base = `http://${host}:${PORT}`;
  const ssoBase = `http://${host}:${PORT + 1}`;
  mkdirSync(OUT, { recursive: true });
  try {
    await waitForHttp(`http://127.0.0.1:${PORT}/api/cms/config`);
    signInCms = await startSignInCms(signInHub.url, path.join(tmp, 'sso'), bindHost);
    ok(`dev server with ${path.relative(ROOT, PRESET)} at ${base}`);

    // (c) The first load: the entry and everything it preloads.
    const html = await (await fetch(`http://127.0.0.1:${PORT}/admin/`)).text();
    const initial = [...html.matchAll(/<(?:script[^>]+src|link[^>]+rel="modulepreload"[^>]+href)="([^"]+\.js)"/g)].map((m) => m[1]);
    let bytes = 0;
    for (const src of initial) bytes += (await (await fetch(`http://127.0.0.1:${PORT}${src}`)).arrayBuffer()).byteLength;
    check(initial.length > 0 && bytes <= INITIAL_JS_LIMIT, `first load: ${(bytes / 1024).toFixed(1)} KB of JavaScript in ${initial.length} file(s) (limit 300 KB)`, `first load is ${(bytes / 1024).toFixed(1)} KB (limit 300 KB): ${initial.join(', ')}`);
    check(!/email-editor/.test(html), 'the email editor is not preloaded', 'the first load preloads the email editor');

    browser = args.cdp ? await pw.chromium.connectOverCDP(await cdpUrl(args.cdp)) : await pw.chromium.launch();
    const errors = [];
    const thirdParty = new Set();
    const ownHosts = new Set([new URL(base).host, new URL(ssoBase).host]);
    const contextFor = async (width, { token } = {}) => {
      const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'reduce', locale: 'nb-NO', timezoneId: 'Europe/Oslo' });
      // The init script also runs on about:blank, which has no storage.
      if (token) await context.addInitScript((value) => { try { localStorage.setItem('adminToken', value); } catch { /* about:blank */ } }, token);
      context.on('page', (page) => {
        const where = () => new URL(page.url()).hash || page.url();
        page.on('pageerror', (e) => errors.push(`page error on ${where()}: ${String(e?.stack || e).split('\n').slice(0, 3).join(' | ')}`));
        page.on('request', (r) => {
          const url = new URL(r.url());
          if (/^https?:$/.test(url.protocol) && !ownHosts.has(url.host)) thirdParty.add(`${url.origin}${url.pathname} (from ${where()})`);
        });
        page.on('console', (m) => {
          if (m.type() !== 'error') return;
          const source = m.location()?.url || '';
          // GET /api/cms/features answers 404 on a CMS without the features endpoint: the shell falls back on
          // purpose. The 503 is the failing-features check below.
          if (/status of (404|503)/.test(m.text()) && /\/api\/cms\/features$/.test(source)) return;
          // A deep link to a record the fixture does not hold (the fixed id sample-1) opens the screen with a calm
          // "not found" text; the one request by id answers 404 on purpose.
          if (/status of 404/.test(m.text()) && /\/api\/cms\/(orders|shop\/admin\/customers)\/sample-1$/.test(source)) return;
          // This network has no way out; calls to other hosts are listed as notes below, not failures.
          if (/^https?:/.test(source) && !ownHosts.has(new URL(source).host)) return;
          errors.push(`console on ${where()}: ${m.text()} ${source}`);
        });
      });
      return context;
    };
    const h1 = async (page) => ((await page.locator('main h1').count()) ? ((await page.locator('main h1').first().textContent()) || '').trim() : '');
    const settle = async (page) => {
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await page.waitForSelector('main h1, main iframe', { timeout: 10000 }).catch(() => {});
      await page.waitForFunction(() => !document.querySelector('[data-cms-admin] [aria-busy="true"]'), null, { timeout: 15000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    };
    /** A full load of the admin at a hash in a new tab (as after typing the address), counting its requests. */
    const open = async (context, hash) => {
      const p = await context.newPage();
      let requests = 0;
      p.on('request', () => { requests += 1; });
      await p.goto(`${base}/admin/#${hash}`);
      await p.waitForSelector('main', { timeout: 20000 });
      await settle(p);
      return { p, requests: () => requests };
    };

    // (d) local-open: the dev server signs this machine in without a password.
    const desk = await contextFor(1440);
    const page = await desk.newPage();
    const featureAnswers = [];
    page.on('response', (r) => { if (r.url().endsWith('/api/cms/features')) featureAnswers.push(r.status()); });
    await page.goto(`${base}/admin/`);
    await page.waitForSelector('nav[aria-label="Hovedmeny"] a', { timeout: 20000 });
    await settle(page);
    check(new URL(page.url()).hash === '#/home' && (await h1(page)) === NB['nav.home'], 'local-open signs in and lands on #/home (Hjem)', `local-open landing: ${page.url()} "${await h1(page)}"`);
    check((await page.evaluate(() => document.documentElement.lang)) === 'nb', '<html lang="nb">');
    check(page.url().includes('/admin') && (await page.locator('text=Levert av Asoldi').count()) > 0, 'sidebar shows the "Levert av Asoldi" credit');

    // The menu follows the feature tree, or without the features endpoint (404) the hub flags: the old tabs.
    const nav = (await page.locator('nav[aria-label="Hovedmeny"] > ul > li > a').allTextContents()).map((s) => s.trim());
    const expected = await expectedAccess(`http://127.0.0.1:${PORT}`, await page.evaluate(() => localStorage.getItem('adminToken')));
    if (expected.tree) {
      check(featureAnswers.includes(200) && JSON.stringify(nav) === JSON.stringify(expected.nav), `feature tree (GET /api/cms/features): menu ${nav.join(', ')}`, `menu ${JSON.stringify(nav)}, expected ${JSON.stringify(expected.nav)}`);
    }
    else {
      // With every legacy flag on (the shop preset) these are the old admin's tabs.
      const legacyGroups = ['nav.home', 'nav.orders', 'nav.products', 'nav.customers', 'nav.bookings', 'nav.content', 'nav.reviews', 'nav.marketing', 'nav.site', 'nav.analytics'].map((k) => NB[k]);
      const allFlags = expected.flagsOn;
      const good = featureAnswers.includes(404) && expected.status === 404 && JSON.stringify(nav) === JSON.stringify(expected.nav) && (!allFlags || JSON.stringify(nav) === JSON.stringify(legacyGroups));
      check(good, `features endpoint absent (404): legacy menu ${nav.join(', ')}`, `menu ${JSON.stringify(nav)}, expected ${JSON.stringify(allFlags ? legacyGroups : expected.nav)} (features answered ${featureAnswers.join(',')})`);
    }
    check(!(await page.locator('text=/Social sync|Dashboard \\(soon\\)/').count()), 'no social sync or "Dashboard (soon)" placeholder');

    // A features request that fails with a server error never swaps in the legacy menu: the shell
    // offers a retry, and the retry loads the menu (from the endpoint, or the hub flags on a 404).
    const failing = await desk.newPage();
    let failFeatures = true;
    await failing.route('**/api/cms/features', (r) => (failFeatures ? r.fulfill({ status: 503, contentType: 'application/json', body: '{"message":"busy"}' }) : r.continue()));
    await failing.goto(`${base}/admin/#/home`);
    await failing.waitForSelector(`main button:has-text("${NB['features.retry']}")`, { timeout: 20000 }).catch(() => {});
    const retryShown = await failing.locator(`main [role="alert"]:has-text("${NB['features.failedTitle']}") button:has-text("${NB['features.retry']}")`).count();
    const navWhileFailing = (await failing.locator('nav[aria-label="Hovedmeny"] > ul > li > a').allTextContents()).map((t) => t.trim());
    failFeatures = false;
    if (retryShown) await failing.click(`main button:has-text("${NB['features.retry']}")`);
    await failing.waitForFunction((n) => document.querySelectorAll('nav[aria-label="Hovedmeny"] > ul > li > a').length === n, expected.nav.length, { timeout: 15000 }).catch(() => {});
    await settle(failing);
    const navAfterRetry = (await failing.locator('nav[aria-label="Hovedmeny"] > ul > li > a').allTextContents()).map((t) => t.trim());
    check(retryShown === 1 && navWhileFailing.length <= 1 && JSON.stringify(navAfterRetry) === JSON.stringify(expected.nav),
      `a failing features request (503) shows a retry, not the legacy menu, and the retry loads the menu (${navAfterRetry.length} groups)`,
      `failing features: retry ${retryShown}, menu while failing ${JSON.stringify(navWhileFailing)}, after retry ${JSON.stringify(navAfterRetry)}`);
    await failing.close();

    // Every route at both widths.
    const routes = await routePaths();
    for (const width of [1440, 390]) {
      const context = width === 1440 ? desk : await contextFor(390, { token: await page.evaluate(() => localStorage.getItem('adminToken')) });
      for (const r of routes) {
        const { p, requests } = await open(context, r.path);
        const hash = new URL(p.url()).hash;
        const where = `${r.path} @${width}`;
        if (!hash.startsWith(`#${r.path}`)) fail(`${where}: redirected to ${hash}`);
        const offShown = (await p.locator(`main h2:has-text("${NB['locked.title']}")`).count()) > 0;
        if (offShown !== expected.isOff(r.route)) fail(`${where}: "${NB['locked.title']}" ${offShown ? 'shown' : 'missing'}`);
        if (offShown && !(await p.locator('main span:has(svg) >> nth=0').count())) fail(`${where}: no lock badge`);
        const switchLink = offShown ? (await p.locator('main a[href="#/settings/features"]').count()) > 0 : false;
        if (offShown && switchLink !== Boolean(expected.switchOn(r.route))) fail(`${where}: the link to ${NB['settings.features']} is ${switchLink ? 'shown' : 'missing'}`);
        if (await p.locator(`text=${NB['error.screenTitle']}`).count()) fail(`${where}: the panel failed to render`);
        const overflow = await p.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        if (overflow.scroll > overflow.client) fail(`${where}: horizontal scroll ${overflow.scroll} > ${overflow.client}`);
        for (const hit of await p.evaluate(rawEnums, TEXT_KEYS)) fail(`${where}: raw value on screen: ${hit}`);
        const templates = r.path.startsWith('/marketing/email/templates') && !expected.isOff(r.route);
        // The editor is large: on its own routes, wait until it has drawn (a busy machine can take a while).
        if (templates) await p.waitForSelector('.gjs-editor', { timeout: 60000 }).catch(() => {});
        const grapes = await p.evaluate(() => performance.getEntriesByType('resource').some((e) => /\/email-editor-[^/]+\.js$/.test(e.name)));
        if (grapes !== templates) fail(`${where}: email editor ${grapes ? 'loaded' : 'not loaded'}`);
        // A panel that asks the API again and again (a render loop) shows up here.
        if (requests() > 150) fail(`${where}: ${requests()} requests on one load`);
        writeFileSync(path.join(OUT, `${r.id.replace(/[^a-z0-9.]+/gi, '-')}-${width}.png`), await p.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' }));
        await p.close();
      }
      ok(`${routes.length} routes at ${width} px checked (overflow, raw values, email editor, screenshots)`);
      if (width === 390) {
        // The sidebar folds into a top bar and a drawer below 1024 px.
        const { p } = await open(context, '/home');
        await p.waitForSelector('header button[aria-label="Åpne menyen"]', { timeout: 15000 });
        check(!(await p.locator('aside nav[aria-label="Hovedmeny"]').isVisible()), '390 px: the sidebar is folded away');
        const userBox = await p.locator('header button[aria-haspopup="menu"]').boundingBox();
        const clientWidth = await p.evaluate(() => document.documentElement.clientWidth);
        check(userBox && userBox.x + userBox.width <= clientWidth, `390 px: the user menu sits inside the top bar (${Math.round(userBox?.x + userBox?.width)} <= ${clientWidth})`);
        await p.click('header button[aria-label="Åpne menyen"]');
        await p.waitForSelector('[role="dialog"] nav[aria-label="Hovedmeny"]');
        // The second menu entry (the first after Hjem) navigates away from #/home.
        await p.locator('[role="dialog"] nav[aria-label="Hovedmeny"] > ul > li > a').nth(1).click();
        await p.waitForFunction(() => location.hash !== '#/home');
        check(!(await p.locator('[role="dialog"]').count()), '390 px: the drawer menu navigates and closes');
        await context.close();
      }
    }

    // (a) Deep links survive a reload and the back button.
    // A create screen carries its own title; list and detail placeholders keep the section label.
    const deepLinks = [
      // An "Ikke aktivert" page carries the route's own title; the settings frame says "Innstillinger".
      ['/orders?tab=unfulfilled', NB['nav.ordersAll']],
      ['/settings/payments', expected.isOff(routes.find((r) => r.id === 'settings.payments').route) ? NB['settings.payments'] : NB['nav.settings']], ['/site/pages', null],
      ['/marketing/email/templates', null], ['/blog?tab=pending', null], ['/products/new', TEXTS.nb['products.editor.titleNew']],
      ['/customers/sample-1', NB['nav.customers']], ['/reviews?tab=pending', NB['nav.reviews']], ['/bookings?view=week&date=2026-11-10', NB['nav.bookings']],
      ['/site?route=/', null],
      // Registered ahead of their screens: the product list for a collection, "Ikke aktivert" for the others.
      ['/collections/sample-1', NB['nav.products']], ['/content/projects/sample-1', NB['nav.content']], ['/requests/new?ref=home-hero', NB['nav.requests']],
    ];
    for (const [link, title] of deepLinks) {
      const { p: tab } = await open(desk, link);
      const first = await h1(tab);
      await tab.reload();
      await settle(tab);
      const afterReload = new URL(tab.url()).hash;
      const reloadedTitle = await h1(tab);
      await tab.click(`nav[aria-label="Hovedmeny"] a:has-text("${NB['nav.home']}")`);
      await tab.waitForFunction(() => location.hash === '#/home');
      await tab.goBack();
      await tab.waitForFunction((want) => location.hash === want, `#${link}`, { timeout: 10000 }).catch(() => {});
      await settle(tab);
      const back = new URL(tab.url()).hash;
      const backTitle = await h1(tab);
      const good = afterReload === `#${link}` && back === `#${link}` && reloadedTitle === first && (!title || first === title) && backTitle === first;
      check(good, `deep link #${link} survives reload and back ("${first || 'editor'}")`, `deep link #${link}: reload ${afterReload} "${reloadedTitle}", back ${back} "${backTitle}", title "${first}"`);
      await tab.close();
    }

    // Both email routes are one screen: moving to the lists and back keeps unsaved template work.
    if (!expected.isOff(routes.find((r) => r.id === 'marketing.email.templates').route)) {
      const { p: mail } = await open(desk, '/marketing/email/templates');
      const draft = 'Utkast fra testen';
      const name = mail.locator('main input[placeholder="Navn"]');
      await name.fill(draft);
      await mail.click('main button:has-text("Lists")');
      await mail.waitForFunction(() => location.hash === '#/marketing/email', null, { timeout: 10000 }).catch(() => {});
      const onLists = new URL(mail.url()).hash;
      await mail.click('main button:has-text("Templates")');
      await mail.waitForFunction(() => location.hash === '#/marketing/email/templates', null, { timeout: 10000 }).catch(() => {});
      const kept = await name.inputValue({ timeout: 30000 }).catch(() => '');
      check(onLists === '#/marketing/email' && kept === draft, 'email: switching to the lists and back keeps an unsaved template name', `email: lists at ${onLists}, template name after switching back "${kept}"`);
      await mail.close();
    }

    // A module the site switched off itself shows "Ikke aktivert" with a link to Funksjoner (the hub
    // flags with the shop on; with the feature tree the switch belongs to the features page).
    if (!expected.tree && expected.shop) {
      const ownerHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('adminToken'))}` };
      const settingsUrl = `http://127.0.0.1:${PORT}/api/cms/shop/admin/settings`;
      const before = await (await fetch(settingsUrl, { headers: ownerHeaders })).json();
      const put = (modules) => fetch(settingsUrl, { method: 'PUT', headers: ownerHeaders, body: JSON.stringify({ modules }) });
      const switched = await put({ ...before.modules, discounts: false });
      const { p: offPage } = await open(desk, '/marketing/discounts');
      const lockShown = await offPage.locator(`main h2:has-text("${NB['locked.title']}")`).count();
      const linkShown = await offPage.locator(`main a[href="#/settings/features"]:has-text("${NB['locked.openFeatures']}")`).count();
      if (linkShown) await offPage.click('main a[href="#/settings/features"]');
      await offPage.waitForFunction(() => location.hash === '#/settings/features', null, { timeout: 10000 }).catch(() => {});
      const landed = new URL(offPage.url()).hash;
      check(switched.ok && lockShown === 1 && linkShown === 1 && landed === '#/settings/features', `a switched-off module (Rabatter) shows "${NB['locked.title']}" with a link that opens ${NB['settings.features']}`, `switched-off module: status ${switched.status}, lock ${lockShown}, link ${linkShown}, landed on ${landed}`);
      await offPage.close();
      await put(before.modules);
    }

    // The ./ClientCMS export's stylesheet in a host page: its rules apply only while the admin scope
    // class is on <html>, and the host's own (here layered, like Tailwind 4) rules are untouched otherwise.
    const exportCss = await (await fetch(`http://127.0.0.1:${PORT}/admin/client-cms.css`)).text();
    const hostPage = await desk.newPage();
    await hostPage.setContent(`<!doctype html><html lang="nb"><head><style>@layer utilities { .hidden { display: none } @media (min-width: 768px) { .md\\:flex { display: flex } } .bg-accent { background-color: rgb(1, 2, 3) } }</style><style>${exportCss}</style></head>`
      + '<body><nav id="host-nav" class="hidden md:flex">Host</nav><p id="host-accent" class="bg-accent">Host</p><div id="card" class="bg-surface border border-subtle rounded-cms">Admin</div><div id="overlay" class="bg-overlay">Admin</div></body></html>');
    const look = () => hostPage.evaluate(() => {
      const s = (el) => getComputedStyle(typeof el === 'string' ? document.getElementById(el) : el);
      return {
        nav: s('host-nav').display,
        accent: s('host-accent').backgroundColor,
        card: s('card').backgroundColor,
        border: `${s('card').borderTopStyle} ${s('card').borderTopWidth} ${s('card').borderTopColor}`,
        radius: s('card').borderTopLeftRadius,
        overlay: s('overlay').backgroundColor,
        bodyMargin: s(document.body).marginTop,
      };
    });
    const hostOnly = await look();
    await hostPage.evaluate((cls) => document.documentElement.classList.add(cls), 'cms-admin-scope');
    const mounted = await look();
    await hostPage.evaluate((cls) => document.documentElement.classList.remove(cls), 'cms-admin-scope');
    const unmounted = await look();
    check(hostOnly.nav === 'flex' && hostOnly.accent === 'rgb(1, 2, 3)' && hostOnly.card === 'rgba(0, 0, 0, 0)' && hostOnly.overlay === 'rgba(0, 0, 0, 0)' && hostOnly.bodyMargin === '8px',
      'export stylesheet: without the admin the host page keeps its own look', `export stylesheet without the admin: ${JSON.stringify(hostOnly)}`);
    check(mounted.card === 'rgb(255, 255, 255)' && mounted.border === 'solid 1px rgb(227, 227, 227)' && mounted.radius === '10px' && mounted.overlay === 'rgba(26, 26, 26, 0.45)' && mounted.bodyMargin === '0px',
      'export stylesheet: with the admin mounted the surface, border, radius and overlay come from the admin theme', `export stylesheet with the admin: ${JSON.stringify(mounted)}`);
    check(JSON.stringify(unmounted) === JSON.stringify(hostOnly), 'export stylesheet: unmounting the admin gives the host its look back', `after unmount: ${JSON.stringify(unmounted)}`);
    await hostPage.close();

    // (e) Stripe/PayPal onboarding return.
    await page.goto(`${base}/admin?payments=stripe`);
    await page.waitForFunction(() => location.hash === '#/settings/payments', null, { timeout: 15000 }).catch(() => {});
    await settle(page);
    const returned = new URL(page.url());
    const paymentsOff = expected.isOff(routes.find((r) => r.id === 'settings.payments').route);
    const current = paymentsOff
      ? ((await page.locator(`main h2:has-text("${NB['locked.title']}")`).count()) ? NB['locked.title'] : '')
      : (await page.locator('nav[aria-label="Innstillinger"] a[aria-current="page"]').textContent().catch(() => '')).trim();
    check(returned.hash === '#/settings/payments' && !returned.search.includes('payments') && current === (paymentsOff ? NB['locked.title'] : NB['settings.payments']), `payments return opens #/settings/payments (${current})`, `payments return: ${returned.href} "${current}"`);

    // Language: switch to English, kept after a reload (saved on /admin/me), then back.
    await page.goto(`${base}/admin/#/home`);
    await settle(page);
    const menuButton = page.locator('aside button[aria-haspopup="menu"]');
    await menuButton.click();
    await page.click('[role="menuitem"]:has-text("English")');
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await page.reload();
    await settle(page);
    const englishNav = (await page.locator('nav[aria-label="Main menu"] > ul > li > a').allTextContents()).map((s) => s.trim());
    check(englishNav[0] === 'Home' && (await h1(page)) === 'Home' && (await page.evaluate(() => document.documentElement.lang)) === 'en', 'language switch to English is kept after a reload', `English: ${JSON.stringify(englishNav)} "${await h1(page)}"`);
    writeFileSync(path.join(OUT, 'home-en-1440.png'), await page.screenshot({ fullPage: true }));
    // In English the translated pages show no Norwegian wording from the dictionaries: the home page
    // with its shop overview, every settings page and the shop pages.
    const translated = routes.filter((r) => ['home', 'customers', 'bookings', 'reviews', 'settings'].includes(r.route.group) || ['marketing.subscriptions', 'orders.abandoned'].includes(r.id));
    const norwegian = [];
    for (const r of translated) {
      await page.goto(`${base}/admin/#${r.path}`);
      await settle(page);
      for (const nb of await page.evaluate(norwegianOn, NB_ONLY)) norwegian.push(`#${r.path}: "${nb}"`);
      if (r.id === 'home' || r.id === 'settings.store') writeFileSync(path.join(OUT, `${r.id}-en-1440.png`), await page.screenshot({ fullPage: true }));
    }
    check(norwegian.length === 0, `English: ${translated.length} translated pages show no Norwegian wording (${NB_ONLY.length} checked)`, `English pages show Norwegian: ${norwegian.slice(0, 12).join('; ')}`);
    await page.goto(`${base}/admin/#/home`);
    await settle(page);
    await page.locator('aside button[aria-haspopup="menu"]').click();
    await page.click('[role="menuitem"]:has-text("Norsk")');
    await page.waitForFunction(() => document.documentElement.lang === 'nb');
    check((await h1(page)) === NB['nav.home'], 'and back to Norwegian');

    // A writer: blog and media only; owner-only and staff routes send them to their landing (the blog when it is on).
    const writerHome = `#${expected.firstFor('writer')}`;
    const ownerToken = await page.evaluate(() => localStorage.getItem('adminToken'));
    const made = await fetch(`http://127.0.0.1:${PORT}/api/cms/admin/users`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ username: 'skribent', password: 'smoke-writer-2026', rank: 'writer' }) });
    const writerLogin = await (await fetch(`http://127.0.0.1:${PORT}/api/cms/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'skribent', password: 'smoke-writer-2026' }) })).json();
    const writerContext = await contextFor(1440, { token: writerLogin.token });
    const writer = await writerContext.newPage();
    await writer.goto(`${base}/admin/#/settings/test`);
    await writer.waitForFunction((want) => location.hash === want, writerHome, { timeout: 15000 }).catch(() => {});
    await settle(writer);
    const writerNav = (await writer.locator('nav[aria-label="Hovedmeny"] a').allTextContents()).map((s) => s.trim());
    const writerSettings = await writer.locator(`a:has-text("${NB['nav.settings']}")`).count();
    const writerExpected = expected.navFor('writer');
    check(made.status === 201 && new URL(writer.url()).hash === writerHome && JSON.stringify(writerNav) === JSON.stringify(writerExpected) && writerSettings === 0 && writerNav.length <= 2, `writer: owner-only #/settings/test goes to ${writerHome}; menu ${writerNav.join(', ')}`, `writer: ${writer.url()} menu ${JSON.stringify(writerNav)} (expected ${JSON.stringify(writerExpected)}) settings links ${writerSettings}`);
    for (const blocked of ['/orders', '/settings/staff', '/site', '/home']) {
      await writer.goto(`${base}/admin/#${blocked}`);
      await writer.waitForFunction((want) => location.hash === want, writerHome, { timeout: 10000 }).catch(() => {});
      if (new URL(writer.url()).hash !== writerHome) fail(`writer reached #${blocked}`);
    }
    ok(`writer: orders, staff, editor and home all redirect to ${writerHome}`);
    await writerContext.close();

    // (d) The Asoldi sign-in landing, on a CMS that checks the link with a (stand-in) hub.
    const token = signInHub.issue();
    const ssoContext = await contextFor(1440);
    const sso = await ssoContext.newPage();
    await sso.goto(`${ssoBase}/api/cms/admin/sso?token=${token}`);
    await sso.waitForSelector('nav[aria-label="Hovedmeny"] a', { timeout: 20000 }).catch(() => {});
    await settle(sso);
    const me = await sso.evaluate(async () => (await fetch('/api/cms/admin/me', { headers: { Authorization: `Bearer ${localStorage.getItem('adminToken')}` } })).json()).catch(() => ({}));
    check(new URL(sso.url()).hash === '#/home' && me.support === true && me.username === 'asoldi-support', 'Asoldi sign-in landing signs in and opens #/home', `sign-in landing: ${sso.url()} ${JSON.stringify(me)}`);
    await ssoContext.close();
    // A used link does not sign in (the hub refuses it): the browser stays on the sign-in form.
    const reuse = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const again = await reuse.newPage();
    const refused = await again.goto(`${ssoBase}/api/cms/admin/sso?token=${token}`);
    await again.goto(`${ssoBase}/admin/`);
    await again.waitForSelector('main h1', { timeout: 15000 }).catch(() => {});
    check(refused.status() === 401 && (await again.locator(`main h1:has-text("${NB['login.title']}")`).count()) === 1, 'a used sign-in link is refused and the admin asks for a password', `used link: status ${refused.status()}`);
    await reuse.close();

    if (errors.length) [...new Set(errors)].forEach((e) => fail(e));
    else ok('no console or page errors');
    for (const call of thirdParty) console.log(`  note request to another host: ${call}`);
    await desk.close();
  }
  catch (error) {
    fail(`smoke stopped: ${error?.stack || error}`);
  }
  finally {
    // A browser reached over CDP may be shared: only the contexts made here were closed above.
    if (browser && !args.cdp) await browser.close().catch(() => {});
    dev.child.kill();
    await signInCms?.close();
    await signInHub.close();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(tmp, { recursive: true, force: true });
  }
  if (failures.length && dev.log.length) console.log(`\ndev server log:\n${dev.log.join('').slice(-3000)}`);
  console.log(failures.length ? `\n${failures.length} check(s) failed.` : `\nAll admin shell checks passed. Screenshots: ${OUT}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(2);
});
