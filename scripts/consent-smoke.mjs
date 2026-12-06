#!/usr/bin/env node
/**
 * Browser check of the consent banner, GA4 and the script slots on every synthetic preset.
 *
 *   node scripts/consent-smoke.mjs [--preset all|<id>[,<id>...]] [--port 5100] [--modules <dir>]
 *        [--root <cms folder>] [--a11y] [--cookies-out <file>]
 *
 * GA4 and Meta are answered on this machine. Exit 0 pass, 1 failures, 2 cannot run.
 */
import { execSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './admin-smoke/args.mjs';
import { AXE_TAGS } from './admin-smoke/axe-pending.mjs';
import { loadModule } from './admin-smoke/load-module.mjs';
import { listPresets, loadPreset, seedPreset } from './cms-seed-preset.mjs';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NECESSARY = new Set(['cms_consent', 'asoldi_cart', 'asoldi_cart_count', 'asoldi_account', 'cms_order_ref']);
const PAGE = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const HOME = PAGE('Home', '<a href="/about">About</a>');
const ABOUT = PAGE('About', '<a href="/">Home</a>');
const CONTROLS = {
  'planted-gtag': PAGE('Planted', '<script src="https://www.googletagmanager.com/gtag/js?id=G-PLANTED"></script>'),
  'planted-pixel': PAGE('Planted', '<script src="https://connect.facebook.net/en_US/fbevents.js"></script>'),
  'planted-beacon': PAGE('Planted', '<img src="https://www.google-analytics.com/g/collect?en=planted" alt="">'),
  'planted-cookie': PAGE('Planted', '<script>document.cookie="planted_extra=1; Path=/";</script>'),
};

function commitOf(root) {
  try { return execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf8' }).trim(); }
  catch { return ''; }
}

function startHub(config) {
  const sessions = new Map();
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://hub.local');
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { body = {}; }
      const send = (code, data) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (req.method === 'GET' && url.pathname === '/api/hub/site-config') return send(200, config || {});
      if (req.method === 'GET' && url.pathname === '/api/hub/shop/status') {
        return send(200, { stripe: { available: true, connected: true, ready: true }, paypal: { available: false, connected: false, ready: false } });
      }
      if (req.method === 'POST' && url.pathname === '/api/hub/shop/stripe/checkout') {
        const id = `cs_test_${sessions.size + 1}`;
        sessions.set(id, body);
        return send(200, { id, url: `https://checkout.stripe.test/${id}` });
      }
      const session = url.pathname.match(/^\/api\/hub\/shop\/stripe\/session\/([^/]+)$/);
      if (req.method === 'GET' && session) {
        const row = sessions.get(decodeURIComponent(session[1]));
        if (!row) return send(404, { message: 'nope' });
        const lines = (row.lineItems || []).reduce((sum, line) => sum + line.unitAmount * line.quantity, 0);
        const recurring = row.trialDays ? 0 : (row.recurringLines || []).reduce((sum, line) => sum + line.unitAmount * line.quantity, 0);
        return send(200, {
          provider: 'stripe', id: session[1], ref: row.ref, paid: true, status: 'complete',
          amountMinor: lines + (row.shipping?.amountMinor || 0) + recurring, currency: row.currency,
          customerEmail: row.customerEmail || 'buyer@example.com',
        });
      }
      if (req.method === 'POST') return send(200, { ok: true });
      return send(404, { message: 'not found' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done) => server.close(done)),
    }));
  });
}

function startDevServer({ root, dataPath, siteDir, hubUrl, port }) {
  const child = spawn(process.execPath, [path.join(root, 'dev-server.mjs')], {
    cwd: siteDir,
    env: {
      ...process.env,
      CMS_DATA_PATH: dataPath,
      CMS_HUB_URL: hubUrl,
      CMS_SITE_KEY: 'consent-smoke',
      CMS_DEV_HUB_CONFIG: '',
      CMS_LOCAL_OPEN: '1',
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'development',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (chunk) => log.push(String(chunk)));
  child.stderr.on('data', (chunk) => log.push(String(chunk)));
  return { child, log };
}

async function waitFor(url, server, timeoutMs = 120000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (server.child.exitCode !== null) throw new Error(`the dev server exited (${server.child.exitCode}): ${server.log.join('').slice(-400)}`);
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    if (Date.now() > until) throw new Error(`${url} did not answer in time`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function stop(child) {
  if (!child || child.exitCode != null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

function siteFolder(dir, { controls = false } = {}) {
  const pub = path.join(dir, 'public');
  mkdirSync(pub, { recursive: true });
  writeFileSync(path.join(pub, 'index.html'), HOME);
  writeFileSync(path.join(pub, 'about.html'), ABOUT);
  if (controls) for (const [name, html] of Object.entries(CONTROLS)) writeFileSync(path.join(pub, `${name}.html`), html);
  writeFileSync(path.join(dir, 'cms.site.json'), JSON.stringify({
    version: 2,
    site: { name: 'Example', language: 'nb', locale: 'nb', currency: 'NOK' },
    routes: {},
  }));
  return dir;
}

function writeSettings(dataPath) {
  const file = path.join(dataPath, 'cms', 'site-settings.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({
    sections: {
      integrations: {
        ga4MeasurementId: 'G-TEST1234',
        metaPixelId: '1234567890',
        consent: {
          enabled: 'auto',
          version: 1,
          privacyUrl: 'https://example.com/privacy',
          text: { en: { title: 'Cookies and similar tools', body: 'Choose which tools this site may use. Necessary tools stay on.' } },
        },
      },
      legal: { privacyUrl: 'https://example.com/privacy' },
    },
  }));
}

function thirdParty(hostname) {
  return /(^|\.)googletagmanager\.com$|(^|\.)google-analytics\.com$|(^|\.)facebook\.net$/i.test(hostname);
}

const GTAG_STUB = `window.dataLayer=window.dataLayer||[];
(function(){
  function send(args){
    var cmd=args[0];
    var en=cmd==='config'?'page_view':cmd==='event'?String(args[1]||''):'';
    if(!en) return;
    var params=args[2]||{};
    var q='en='+encodeURIComponent(en);
    if(params.transaction_id) q+='&transaction_id='+encodeURIComponent(params.transaction_id);
    fetch('https://www.google-analytics.com/g/collect?'+q,{method:'POST',keepalive:true}).catch(function(){});
  }
  (window.dataLayer||[]).forEach(function(args){ send(args); });
  window.gtag=function(){ send(arguments); };
})();`;

async function watch(context, port, bucket) {
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    bucket.requests += 1;
    if (url.host === `127.0.0.1:${port}`) return route.continue();
    const hit = { host: url.hostname, en: url.searchParams.get('en') || '', transaction_id: url.searchParams.get('transaction_id') || '', phase: bucket.phase };
    if (thirdParty(url.hostname)) bucket.hits.push(hit);
    if (/googletagmanager\.com$/i.test(url.hostname) && url.pathname.includes('/gtag/js')) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: GTAG_STUB });
    }
    if (/facebook\.net$/i.test(url.hostname)) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.fbq=window.fbq||function(){window.fbq.q=window.fbq.q||[];window.fbq.q.push(arguments)};' });
    }
    if (/google-analytics\.com$/i.test(url.hostname)) return route.fulfill({ status: 204, body: '' });
    return route.fulfill({ status: 204, body: '' });
  });
}

async function snap(page) {
  const dom = await page.evaluate(() => ({
    keys: Object.keys(localStorage),
    gtag: document.querySelectorAll('script[src*="googletagmanager.com"], script[src*="gtag/js"]').length,
    fb: document.querySelectorAll('script[src*="fbevents.js"], script[src*="connect.facebook.net"]').length,
    injected: document.querySelectorAll('script[src*="consent-runtime"], script[src*="googletagmanager"], script[src*="fbevents"]').length,
  }));
  const cookies = (await page.context().cookies()).map((cookie) => cookie.name);
  return { ...dom, cookies, extra: cookies.filter((name) => !NECESSARY.has(name)) };
}

function osloDate(daysAhead) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + daysAhead * 86400000));
}

async function placeOrder(page, origin) {
  const catalog = await (await page.request.get(`${origin}/api/cms/catalog`)).json();
  const products = catalog.products || [];
  if (!products.length) return null;
  let added = false;
  for (const product of products) {
    const body = { productId: product.id };
    const variant = (product.variants || []).find((item) => item.id && item.id !== 'default' && item.inStock !== false);
    if (variant) body.variantId = variant.id;
    if (product.kind === 'booking') {
      let slot = null;
      for (let day = 1; day <= 21 && !slot; day += 1) {
        const res = await page.request.get(`${origin}/api/cms/shop/slots?product=${encodeURIComponent(product.id)}&date=${osloDate(day)}`);
        if (!res.ok()) continue;
        slot = ((await res.json()).slots || [])[0] || null;
      }
      if (!slot) continue;
      body.slot = slot.start;
      if (slot.staff?.[0]?.id) body.staffId = slot.staff[0].id;
    }
    const addedRes = await page.request.post(`${origin}/api/cms/cart/add`, { data: body });
    if (addedRes.ok()) { added = true; break; }
  }
  if (!added) throw new Error('no product could be added to the cart');
  const checkout = await page.request.post(`${origin}/api/cms/checkout`, { data: { provider: 'stripe', terms: '1', email: 'buyer@example.com' } });
  if (!checkout.ok()) throw new Error(`checkout ${checkout.status()} ${(await checkout.text()).slice(0, 240)}`);
  const data = await checkout.json();
  return { ref: data.ref, sessionId: String(data.url || '').split('/').pop() };
}

async function openContext(browser, port, bucket, width) {
  const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'reduce' });
  await watch(context, port, bucket);
  const page = await context.newPage();
  return { context, page };
}

function hostCount(hits, pattern) {
  return hits.filter((hit) => pattern.test(hit.host)).length;
}

async function runPreset(browser, preset, index, options, cookiesOut) {
  const lines = [];
  const failures = [];
  const ok = (msg) => lines.push(`ok   ${msg}`);
  const fail = (msg) => { failures.push(msg); lines.push(`FAIL ${msg}`); };
  const tmp = mkdtempSync(path.join(os.tmpdir(), `cms-consent-banner-${preset.id}-`));
  const port = options.port + index;
  const origin = `http://127.0.0.1:${port}`;
  const controls = index === 0;
  let server = null;
  let hub = null;
  try {
    const dataPath = path.join(tmp, 'data');
    await seedPreset({ id: preset.id, dataPath, shift: true });
    writeSettings(dataPath);
    hub = await startHub(loadPreset(preset.id).hubConfig);
    server = startDevServer({ root: options.root, dataPath, siteDir: siteFolder(path.join(tmp, 'site'), { controls }), hubUrl: hub.url, port });
    await waitFor(`${origin}/api/cms/config`, server);
    const bucket = { requests: 0, hits: [], phase: 'before' };

    const before = await openContext(browser, port, bucket, 1440);
    await before.page.goto(`${origin}/`, { waitUntil: 'networkidle' });
    await before.page.goto(`${origin}/about`, { waitUntil: 'networkidle' });
    const beforeSnap = await snap(before.page);
    const beforeHits = bucket.hits.filter((hit) => hit.phase === 'before');
    const pagesBefore = 2;
    if (pagesBefore > 0 && bucket.requests > 0) ok(`before: pages ${pagesBefore}, requests ${bucket.requests}`);
    else fail(`before: pages ${pagesBefore}, requests ${bucket.requests}`);
    if (hostCount(beforeHits, /googletagmanager/) === 0 && hostCount(beforeHits, /google-analytics/) === 0 && hostCount(beforeHits, /facebook\.net/) === 0 && beforeSnap.gtag === 0 && beforeSnap.fb === 0 && beforeSnap.extra.length === 0 && beforeSnap.keys.length === 0) {
      ok('before consent: 0 third-party requests, 0 gtag.js, 0 fbevents.js, no extra cookie or storage key');
    } else {
      fail(`before consent: gtm ${hostCount(beforeHits, /googletagmanager/)} ga ${hostCount(beforeHits, /google-analytics/)} fb ${hostCount(beforeHits, /facebook\.net/)} gtag.js ${beforeSnap.gtag} fbevents.js ${beforeSnap.fb} cookies ${beforeSnap.extra.join(',') || '0'} storage ${beforeSnap.keys.join(',') || '0'}`);
    }
    await before.context.close();

    if (controls) {
      const expect = {
        'planted-gtag': ['googletagmanager.com', 'gtag.js'],
        'planted-pixel': ['facebook.net', 'fbevents.js'],
        'planted-beacon': ['google-analytics.com'],
        'planted-cookie': ['planted_extra'],
      };
      for (const [name, wanted] of Object.entries(expect)) {
        const controlBucket = { requests: 0, hits: [], phase: 'control' };
        const ctx = await openContext(browser, port, controlBucket, 1440);
        await ctx.page.goto(`${origin}/${name}.html`, { waitUntil: 'networkidle' });
        const seen = await snap(ctx.page);
        const problems = [];
        if (hostCount(controlBucket.hits, /googletagmanager/) > 0) problems.push('googletagmanager.com');
        if (hostCount(controlBucket.hits, /google-analytics/) > 0) problems.push('google-analytics.com');
        if (hostCount(controlBucket.hits, /facebook\.net/) > 0) problems.push('facebook.net');
        if (seen.gtag > 0) problems.push('gtag.js');
        if (seen.fb > 0) problems.push('fbevents.js');
        problems.push(...seen.extra);
        const hit = wanted.every((item) => problems.includes(item));
        if (hit) ok(`control ${name}: failed as expected`);
        else fail(`control ${name}: expected ${wanted.join(', ')} but saw ${problems.join(', ') || 'nothing'}`);
        console.log(`control ${name}: ${hit ? 'failed as expected' : 'PASSED, which is wrong'}`);
        await ctx.context.close();
      }
    }

    bucket.phase = 'accept';
    bucket.requests = 0;
    const accept = await openContext(browser, port, bucket, 1440);
    await accept.page.goto(`${origin}/`, { waitUntil: 'networkidle' });
    const banner = await accept.page.waitForSelector('[data-cms-consent-banner]', { timeout: 5000 }).then(() => true).catch(() => false);
    if (!banner) fail('banner did not open');
    else ok('banner opened');
    if (banner) {
      const pageView = accept.page.waitForResponse((res) => res.url().includes('google-analytics.com/g/collect') && res.url().includes('en=page_view'));
      await accept.page.getByRole('button', { name: 'Godta alle' }).click();
      await pageView;
    }
    const visited = ['/'];
    await accept.page.goto(`${origin}/about`, { waitUntil: 'networkidle' });
    visited.push('/about');
    let shop = false;
    try {
      const order = await placeOrder(accept.page, origin);
      if (order) {
        shop = true;
        await accept.page.goto(`${origin}/kasse/bekreftelse?ref=${order.ref}&provider=stripe&session_id=${order.sessionId}`, { waitUntil: 'networkidle' });
        visited.push('/kasse/bekreftelse');
        const href = await accept.page.locator('a[href*="order="]').first().getAttribute('href');
        const orderNumber = decodeURIComponent(String(href || '').split('order=')[1]?.split('&')[0] || '');
        const purchase = bucket.hits.filter((hit) => hit.phase === 'accept' && hit.en === 'purchase');
        if (orderNumber && purchase.length === 1 && purchase[0].transaction_id === orderNumber) ok(`purchase transaction_id ${orderNumber}`);
        else fail(`purchase hits ${purchase.length} transaction_id ${purchase.map((hit) => hit.transaction_id).join(',') || 'none'} order ${orderNumber || 'none'}`);
      } else ok('shop: no products, no order');
    } catch (error) {
      fail(`order: ${error?.message || error}`);
    }
    const acceptHits = bucket.hits.filter((hit) => hit.phase === 'accept');
    const pageViews = acceptHits.filter((hit) => hit.en === 'page_view').length;
    if (visited.length > 0 && pageViews === visited.length) ok(`page_view ${pageViews} equals pages ${visited.length}`);
    else fail(`page_view ${pageViews} pages ${visited.length}`);
    const acceptSnap = await snap(accept.page);
    const acceptNames = [...new Set(acceptSnap.cookies)].sort();
    if (acceptNames.includes('cms_consent') && acceptNames.length > 0) ok(`cookies after Godta alle: ${acceptNames.join(', ')}`);
    else fail(`cookies after Godta alle: ${acceptNames.join(', ') || '0'}`);
    cookiesOut.push({ id: preset.id, accept: acceptNames });

    bucket.phase = 'editor';
    const editorStart = bucket.hits.length;
    const editorPages = [`${origin}/admin`, `${origin}/?asoldi-edit=1`, `${origin}/about?asoldi-edit=1`];
    let editorRoutes = 0;
    for (const url of editorPages) {
      await accept.page.goto(url, { waitUntil: 'domcontentloaded' });
      editorRoutes += 1;
      const editorSnap = await snap(accept.page);
      if (editorSnap.injected !== 0) fail(`${url} injected scripts ${editorSnap.injected}`);
    }
    const editorHits = bucket.hits.slice(editorStart).filter((hit) => thirdParty(hit.host));
    if (editorRoutes > 0 && editorHits.length === 0) ok(`editor and admin routes ${editorRoutes}: 0 third-party requests, 0 injected scripts`);
    else fail(`editor routes ${editorRoutes} third-party ${editorHits.length}`);
    await accept.context.close();

    bucket.phase = 'necessary';
    const necessaryBucket = { requests: 0, hits: [], phase: 'necessary' };
    const necessary = await openContext(browser, port, necessaryBucket, 1440);
    await necessary.page.goto(`${origin}/`, { waitUntil: 'networkidle' });
    await necessary.page.getByRole('button', { name: 'Kun nødvendige' }).click();
    await necessary.page.waitForSelector('[data-cms-consent-banner]', { state: 'detached', timeout: 5000 });
    await necessary.page.goto(`${origin}/about`, { waitUntil: 'networkidle' });
    const necessarySnap = await snap(necessary.page);
    const necessaryNames = [...new Set(necessarySnap.cookies)].sort();
    if (necessary.page.url() && necessaryBucket.requests > 0 && necessaryBucket.hits.length === 0 && necessarySnap.gtag === 0 && necessarySnap.fb === 0 && necessarySnap.keys.length === 0 && necessaryNames.includes('cms_consent')) {
      ok(`Kun nødvendige: pages 2, requests ${necessaryBucket.requests}, third-party 0, tracker storage 0`);
    } else {
      fail(`Kun nødvendige: requests ${necessaryBucket.requests} third-party ${necessaryBucket.hits.length} gtag.js ${necessarySnap.gtag} fbevents.js ${necessarySnap.fb} storage ${necessarySnap.keys.join(',') || '0'} cookies ${necessaryNames.join(',') || '0'}`);
    }
    cookiesOut.at(-1).necessary = necessaryNames;
    await necessary.context.close();

    if (options.a11y) {
      const AxeBuilder = options.AxeBuilder;
      let checks = 0;
      for (const width of [1440, 390]) {
        const ctx = await openContext(browser, port, { requests: 0, hits: [], phase: 'a11y' }, width);
        await ctx.page.goto(`${origin}/`, { waitUntil: 'networkidle' });
        const opened = await ctx.page.waitForSelector('[data-cms-consent-banner]', { timeout: 5000 }).then(() => true).catch(() => false);
        if (!opened) {
          fail(`a11y @${width}: banner did not open`);
          await ctx.context.close();
          continue;
        }
        checks += 1;
        for (const step of ['banner', 'settings']) {
          if (step === 'settings') await ctx.page.getByRole('button', { name: 'Innstillinger' }).click();
          const results = await new AxeBuilder({ page: ctx.page }).include('[data-cms-consent-banner]').withTags([...AXE_TAGS]).analyze();
          const rules = (results.passes?.length || 0) + (results.violations?.length || 0);
          const nodes = [...(results.passes || []), ...(results.violations || [])].reduce((sum, rule) => sum + (rule.nodes?.length || 0), 0);
          if (rules > 0 && nodes > 0 && (results.violations || []).length === 0) ok(`a11y @${width} ${step}: rules ${rules}, nodes ${nodes}`);
          else fail(`a11y @${width} ${step}: rules ${rules}, nodes ${nodes}, violations ${(results.violations || []).map((item) => item.id).join(', ') || '0'}`);
        }
        const trapped = await ctx.page.evaluate(() => {
          const banner = document.querySelector('[data-cms-consent-banner]');
          const list = [...banner.querySelectorAll('button, a[href], input, select, textarea')].filter((el) => !el.disabled && !el.closest('[hidden]'));
          list[0].focus();
          return banner.contains(document.activeElement);
        });
        await ctx.page.keyboard.press('Shift+Tab');
        const stayed = await ctx.page.evaluate(() => document.querySelector('[data-cms-consent-banner]')?.contains(document.activeElement));
        if (trapped && stayed) ok(`a11y @${width}: focus stays in the banner`);
        else fail(`a11y @${width}: focus left the banner`);
        await ctx.page.keyboard.press('Escape');
        await ctx.page.waitForSelector('[data-cms-consent-banner]', { state: 'detached', timeout: 5000 }).catch(() => {});
        const closed = await ctx.page.locator('[data-cms-consent-banner]').count();
        if (closed === 0) ok(`a11y @${width}: Escape closed the banner`);
        else fail(`a11y @${width}: Escape left the banner open`);
        await ctx.context.close();
      }
      if (checks === 0) fail('a11y: banner checks 0');
      else ok(`a11y banner checks ${checks}`);
      if (controls) {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await ctx.newPage();
        await page.setContent('<!doctype html><html lang="en"><body><div data-cms-consent-banner role="dialog" aria-modal="true" aria-labelledby="t"><h2 id="t">Cookies</h2><button type="button"></button><button type="button">Kun nødvendige</button><button type="button">Innstillinger</button></div></body></html>');
        const results = await new options.AxeBuilder({ page }).include('[data-cms-consent-banner]').withTags([...AXE_TAGS]).analyze();
        const names = (results.violations || []).filter((item) => item.id === 'button-name');
        const nodes = names.reduce((sum, item) => sum + (item.nodes?.length || 0), 0);
        if (names.length === 1 && nodes === 1) {
          ok('control button-name: failed as expected');
          console.log('control button-name: failed as expected');
        } else fail(`control button-name: violations ${names.length} nodes ${nodes}`);
        await ctx.close();
      }
    }

    if (options.cookiesOut && controls) {
      const planted = await openContext(browser, port, { requests: 0, hits: [], phase: 'planted' }, 1440);
      await planted.page.goto(`${origin}/planted-cookie.html`, { waitUntil: 'networkidle' });
      await planted.page.getByRole('button', { name: 'Godta alle' }).click();
      await planted.page.waitForSelector('[data-cms-consent-banner]', { state: 'detached', timeout: 5000 });
      const names = [...new Set((await planted.context.cookies()).map((cookie) => cookie.name))].sort();
      cookiesOut.push({ id: 'planted-cookie', accept: names, necessary: [] });
      await planted.context.close();
    }
    return { id: preset.id, lines, failures, shop };
  } catch (error) {
    fail(`could not run: ${error?.message || error}`);
    return { id: preset.id, lines, failures, shop: false };
  } finally {
    await stop(server?.child);
    await hub?.close();
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const options = {
    port: Number(args.port || 5100),
    root: path.resolve(args.root && args.root !== 'true' ? args.root : HERE),
    a11y: args.a11y === 'true',
    cookiesOut: args['cookies-out'] && args['cookies-out'] !== 'true' ? path.resolve(args['cookies-out']) : '',
  };
  const pw = loadModule('playwright') || loadModule('playwright-core');
  if (!pw?.chromium) {
    console.error('Playwright is not installed here. Pass --modules <dir that holds node_modules/playwright>.');
    process.exit(2);
  }
  if (options.a11y) {
    const axeMod = loadModule('@axe-core/playwright');
    options.AxeBuilder = axeMod?.default || axeMod?.AxeBuilder || null;
    if (!options.AxeBuilder) {
      console.error('@axe-core/playwright is not installed here.');
      process.exit(2);
    }
  }
  const known = listPresets().map((preset) => preset.id);
  const wanted = !args.preset || args.preset === 'all' || args.preset === 'true' ? known : String(args.preset).split(',').map((item) => item.trim()).filter(Boolean);
  const missing = wanted.filter((id) => !known.includes(id));
  if (!wanted.length || missing.length) {
    console.error(`Unknown preset. Known: ${known.join(', ')}.`);
    process.exit(2);
  }
  let browser = null;
  try {
    browser = await pw.chromium.launch();
  } catch (error) {
    console.error(`cannot launch a browser (${error?.message || error})`);
    process.exit(2);
  }
  const cookiesOut = [];
  let failed = 0;
  let shopPresets = 0;
  let bannerChecks = 0;
  try {
    for (const [index, id] of wanted.entries()) {
      const result = await runPreset(browser, { id }, index, options, cookiesOut);
      console.log(result.lines.map((line) => `[${result.id}] ${line}`).join('\n'));
      failed += result.failures.length;
      if (result.shop) shopPresets += 1;
      bannerChecks += Number((result.lines.map((line) => /a11y banner checks (\d+)$/.exec(line)).find(Boolean) || [])[1] || 0);
    }
  } finally {
    await browser.close().catch(() => {});
  }
  console.log(`presets checked: ${wanted.length}`);
  console.log(`shop presets: ${shopPresets}`);
  if (options.a11y) console.log(`banner checks: ${bannerChecks}`);
  if (wanted.length !== known.length && args.preset && args.preset !== 'all') {
    /* a named subset does not have to include a shop */
  } else if (shopPresets < 1) {
    failed += 1;
    console.log('FAIL shop presets 0');
  }
  if (wanted.length < 1) failed += 1;
  if (options.cookiesOut) {
    const planted = cookiesOut.find((row) => row.id === 'planted-cookie');
    const real = cookiesOut.filter((row) => row.id !== 'planted-cookie');
    const once = planted && planted.accept.filter((name) => name === 'planted_cookie' || name === 'planted_extra').length === 1
      && real.every((row) => !row.accept.includes('planted_extra') && !row.accept.includes('planted_cookie'));
    if (!once) {
      failed += 1;
      console.log('FAIL planted cookie was not listed once for its preset only');
    } else console.log('control planted-cookie-file: failed as expected');
    for (const row of real) {
      if (!row.accept?.length || !row.accept.includes('cms_consent') || !row.necessary?.includes('cms_consent')) {
        failed += 1;
        console.log(`FAIL ${row.id} cookies missing cms_consent`);
      }
    }
    const body = {
      kind: 'recorded-run',
      script: 'scripts/consent-smoke.mjs',
      presets: cookiesOut.map((row) => row.id),
      date: new Date().toISOString().slice(0, 10),
      commit: commitOf(options.root),
      cookies: Object.fromEntries(cookiesOut.map((row) => [row.id, { accept: row.accept, necessary: row.necessary }])),
    };
    writeFileSync(options.cookiesOut, `${JSON.stringify(body, null, 2)}\n`);
    console.log(`cookies written: ${options.cookiesOut}`);
  }
  console.log(failed ? `\n${failed} check(s) failed.` : `\nAll ${wanted.length} presets passed.`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(2);
});
