#!/usr/bin/env node
/**
 * Browser check of the design-system gallery (#/__ui): keyboard operation of every interactive
 * primitive, Escape and focus return for overlays, the focus trap, a visible focus ring, an
 * accessibility scan (names, labels, ids, text contrast; axe-core too when it is installed),
 * no horizontal scroll at 390 px, and a stable screenshot (pixel diff <= 0.1%).
 *
 *   node scripts/ui-gallery-smoke.mjs --dist admin-dist [--port 4599] [--cdp http://127.0.0.1:9222]
 *        [--public-host <name reachable from the browser>] [--modules <dir with node_modules/playwright>]
 *        [--out test-results/ui]
 *
 * Serves the built admin with a stub API (support session), so no CMS data or hub is involved.
 * Without --cdp it launches Playwright's Chromium. Exit 0 = pass, 1 = failures, 2 = cannot run.
 * Keyboard, axe and the pixel diff live in scripts/admin-smoke/ and are shared with admin-smoke.
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadModule } from './admin-smoke/load-module.mjs';
import { pageAudit } from './admin-smoke/page-audit.mjs';
import { diffPng, overRatio } from './admin-smoke/png-diff.mjs';
import { runGalleryAxe, runGalleryChecks, screenshotStability } from './admin-smoke/gallery.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
  return acc;
}, []));
const DIST = path.resolve(args.dist || 'admin-dist');
const PORT = Number(args.port || 4599);
const PUBLIC_HOST = args['public-host'] || '127.0.0.1';
const OUT = path.resolve(args.out || 'test-results/ui');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

function serve() {
  const indexFile = ['index.html', 'admin-index.html'].map((f) => path.join(DIST, f)).find(existsSync);
  if (!indexFile) throw new Error(`No built admin in ${DIST}. Run npm run build:admin first.`);
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/cms/admin/me') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ username: 'asoldi-support', rank: 'admin', role: 'admin', name: 'Asoldi', support: true }));
    }
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"message":"Not in the gallery stub"}');
    }
    const rel = decodeURIComponent(url.pathname.replace(/^\/admin\/?/, ''));
    const file = rel && !rel.includes('..') ? path.join(DIST, rel) : indexFile;
    const target = existsSync(file) && !file.endsWith(path.sep) ? file : indexFile;
    res.writeHead(200, { 'content-type': MIME[path.extname(target)] || 'application/octet-stream' });
    res.end(readFileSync(target));
  });
  const bindHost = args['public-host'] ? '0.0.0.0' : '127.0.0.1';
  return new Promise((resolve) => server.listen(PORT, bindHost, () => resolve(server)));
}

function axeBuilder() {
  const mod = loadModule('@axe-core/playwright');
  return mod?.default || mod?.AxeBuilder || null;
}

async function main() {
  const pw = loadModule('playwright') || loadModule('playwright-core');
  if (!pw) {
    console.error('Playwright is not installed here. Pass --modules <dir that holds node_modules/playwright>.');
    process.exit(2);
  }
  const server = await serve();
  const failures = [];
  const fail = (msg) => {
    failures.push(msg);
    console.log(`  FAIL ${msg}`);
  };
  const ok = (msg) => console.log(`  ok   ${msg}`);
  const browser = args.cdp ? await pw.chromium.connectOverCDP(args.cdp) : await pw.chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', locale: 'nb-NO', timezoneId: 'Europe/Oslo' });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    const url = `http://${PUBLIC_HOST}:${PORT}/admin/#/__ui`;
    await page.addInitScript(() => localStorage.setItem('adminToken', 'gallery-support'));
    await page.goto(url);
    await page.waitForSelector('[data-gallery="Kalender"]', { timeout: 20000 });
    ok(`gallery loaded at ${url}`);

    await runGalleryChecks(page, { ok, fail });

    const AxeBuilder = axeBuilder();
    if (AxeBuilder) {
      await runGalleryAxe(page, { ok, fail, AxeBuilder });
      await page.setViewportSize({ width: 390, height: 844 });
      await runGalleryAxe(page, { ok, fail, AxeBuilder });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    else console.log('  note @axe-core/playwright is not installed here; the built-in scan ran instead');

    await page.reload();
    await page.waitForSelector('[data-gallery="Kalender"]');
    const problems = await page.evaluate(pageAudit);
    if (!problems.length) ok('accessibility scan: names, labels, ids, contrast');
    else problems.forEach((p) => fail(`a11y: ${p}`));

    mkdirSync(OUT, { recursive: true });
    const shot = async () => {
      await page.reload();
      await page.waitForSelector('[data-gallery="Kalender"]');
      await page.evaluate(() => document.fonts?.ready);
      return page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
    };
    const first = await shot();
    const second = await shot();
    writeFileSync(path.join(OUT, 'ui-gallery-1440.png'), first);
    const stable = screenshotStability(first, second);
    if (stable.ok) ok(stable.message);
    else fail(stable.message);
    const baseline = path.join(OUT, 'baseline-ui-gallery-1440.png');
    if (existsSync(baseline)) {
      const diff = diffPng(first, readFileSync(baseline));
      const pct = diff.ratio * 100;
      if (!overRatio(diff, 0.001)) ok(`matches the baseline: ${pct.toFixed(4)}%`);
      else fail(`differs from the baseline: ${pct}%`);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.waitForSelector('[data-gallery="Kalender"]');
    const overflow = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, inner: window.innerWidth }));
    if (overflow.scroll <= overflow.client) ok(`390 px: no horizontal scroll (${overflow.scroll} <= ${overflow.client})`);
    else fail(`390 px overflow: ${JSON.stringify(overflow)}`);
    writeFileSync(path.join(OUT, 'ui-gallery-390.png'), await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' }));
    const mobileProblems = await page.evaluate(pageAudit);
    if (!mobileProblems.length) ok('390 px accessibility scan');
    else mobileProblems.forEach((p) => fail(`a11y 390: ${p}`));

    if (errors.length) errors.forEach((e) => fail(`console: ${e}`));
    else ok('no console or page errors');
  }
  finally {
    await context.close();
    if (!args.cdp) await browser.close();
    server.close();
  }
  console.log(failures.length ? `\n${failures.length} check(s) failed.` : '\nAll gallery checks passed.');
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(2);
});
