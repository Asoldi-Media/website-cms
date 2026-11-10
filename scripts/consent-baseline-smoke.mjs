#!/usr/bin/env node
/**
 * Browser check of the consent baseline on every synthetic preset site.
 *
 *   node scripts/consent-baseline-smoke.mjs [--preset all|<id>[,<id>...]] [--port 4900] [--modules <dir>]
 *        [--root <cms folder to serve>] [--shots <dir> --label before|after]
 *
 * For each preset: a dev server with a two-page site (a home page and a page with a YouTube and a Google Maps
 * frame, a remote font and a tracking pixel). A fresh visit must leave 0 localStorage keys and only necessary
 * cookies, send no id or user agent, make 0 requests to the embed hosts until the placeholder is clicked, and
 * remove keys an older tracker left behind. --shots saves screenshots at 1440 and 390 px of both pages
 * (for the before/after sign-off; --root serves another checkout, for the "before" shots).
 * Exit 0 pass, 1 failures, 2 cannot run.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './admin-smoke/args.mjs';
import { loadModule } from './admin-smoke/load-module.mjs';
import { listPresets, loadPreset, seedPreset } from './cms-seed-preset.mjs';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NECESSARY = new Set(['cms_consent', 'asoldi_cart', 'asoldi_cart_count', 'asoldi_account', 'cms_order_ref']);
// A frame in a padding-ratio wrapper (absolute child) and one that keeps about:blank as src.
const RATIO_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ratio</title><style>.ratio-box{position:relative;width:100%;max-width:640px;padding-top:56.25%}.ratio-box>*{position:absolute;top:0;left:0;width:100%;height:100%;border:0}</style></head><body>'
  + '<div class="ratio-box"><iframe width="560" height="315" src="https://www.youtube.com/embed/example" title="Film"></iframe></div><p>Text under the film</p>'
  + '<div class="ratio-box"><iframe class="lazyload" src="about:blank" data-src="https://www.google.com/maps/embed?pb=example" title="Map"></iframe></div><p>Text under the map</p></body></html>';
const EMBED_HOSTS = /(^|\.)(youtube(-nocookie)?\.com|google\.com|ytimg\.com)$/i;

function startDevServer({ root, dataPath, siteDir, hubConfig, port }) {
  const child = spawn(process.execPath, [path.join(root, 'dev-server.mjs')], {
    cwd: siteDir,
    env: { ...process.env, CMS_DATA_PATH: dataPath, CMS_DEV_HUB_CONFIG: hubConfig, CMS_DEV_ANALYTICS: '1', CMS_LOCAL_OPEN: '1', PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'development' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));
  return { child, log };
}

async function waitFor(url, server, timeoutMs = 120000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (server.child.exitCode !== null) throw new Error(`the dev server exited (${server.child.exitCode}): ${server.log.join('').slice(-400)}`);
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    }
    catch { /* not up yet */ }
    if (Date.now() > until) throw new Error(`${url} did not answer in time`);
    await new Promise((r) => setTimeout(r, 200));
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

function siteFolder(dir) {
  const pub = path.join(dir, 'public');
  mkdirSync(pub, { recursive: true });
  const fixtures = path.join(HERE, 'test', 'fixtures');
  writeFileSync(path.join(pub, 'index.html'), readFileSync(path.join(fixtures, 'site-editor', 'index.html')));
  writeFileSync(path.join(pub, 'embed.html'), readFileSync(path.join(fixtures, 'consent', 'third-party.html')));
  writeFileSync(path.join(pub, 'embed-ratio.html'), RATIO_PAGE);
  return dir;
}

async function runPreset(browser, preset, index, options) {
  const lines = [];
  const failures = [];
  const ok = (msg) => lines.push(`ok   ${msg}`);
  const fail = (msg) => { failures.push(msg); lines.push(`FAIL ${msg}`); };
  const tmp = mkdtempSync(path.join(os.tmpdir(), `cms-consent-${preset.id}-`));
  const port = options.port + index;
  const origin = `http://127.0.0.1:${port}`;
  let server = null;
  try {
    await seedPreset({ id: preset.id, dataPath: path.join(tmp, 'data'), shift: true });
    server = startDevServer({ root: options.root, dataPath: path.join(tmp, 'data'), siteDir: siteFolder(path.join(tmp, 'site')), hubConfig: preset.hubFile, port });
    await waitFor(`${origin}/api/cms/config`, server);

    const watch = async (context) => {
      const seen = { embed: [], collect: [], other: [] };
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.host === `127.0.0.1:${port}`) {
          if (url.pathname === '/api/cms/analytics/collect') seen.collect.push(route.request().postData() || '');
          return route.continue();
        }
        (EMBED_HOSTS.test(url.hostname) ? seen.embed : seen.other).push(url.host);
        // Nothing leaves the machine: the frames and fonts are answered with an empty page.
        return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title>' });
      });
      return seen;
    };
    const state = async (page) => ({
      keys: await page.evaluate(() => Object.keys(localStorage)),
      cookies: (await page.context().cookies()).map((c) => c.name),
    });

    // 1. A fresh visit at both widths.
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'reduce' });
      const seen = await watch(context);
      const page = await context.newPage();
      await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
      const home = await state(page);
      if (home.keys.length === 0) ok(`home @${width}: 0 localStorage keys`);
      else fail(`home @${width}: localStorage keys ${home.keys.join(', ')}`);
      const extra = home.cookies.filter((n) => !NECESSARY.has(n));
      if (extra.length === 0) ok(`home @${width}: only necessary cookies (${home.cookies.join(', ') || 'none'})`);
      else fail(`home @${width}: cookies ${extra.join(', ')}`);
      if (seen.collect.length) {
        const body = seen.collect.join('');
        if (/visitorId|sessionId|"ua"|Mozilla/.test(body)) fail(`home @${width}: the tracker sent an id or user agent`);
        else ok(`home @${width}: tracker sent no id or user agent (${seen.collect.length} call(s))`);
      }
      else fail(`home @${width}: the tracker did not send a visit`);
      if (options.shots) {
        mkdirSync(options.shots, { recursive: true });
        await page.screenshot({ path: path.join(options.shots, `${options.label}-${preset.id}-home-${width}.png`), fullPage: true });
      }

      // 2. The page with embeds.
      await page.goto(`${origin}/embed`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
      const boxes = await page.locator('[data-cms-embed]').count();
      if (seen.embed.length === 0) ok(`embed @${width}: 0 requests to the embed hosts before a click (${boxes} placeholder(s))`);
      else fail(`embed @${width}: requests to ${[...new Set(seen.embed)].join(', ')} before a click`);
      if (boxes !== 2) fail(`embed @${width}: ${boxes} placeholders, expected 2`);
      const after = await state(page);
      if (after.keys.length || after.cookies.some((n) => !NECESSARY.has(n))) fail(`embed @${width}: storage ${after.keys.join(',')} / ${after.cookies.join(',')}`);
      if (options.shots) await page.screenshot({ path: path.join(options.shots, `${options.label}-${preset.id}-embed-${width}.png`), fullPage: true });
      if (width === 1440 && boxes) {
        await page.locator('[data-cms-embed-load]').first().click();
        await page.waitForTimeout(500);
        if (seen.embed.length > 0) ok('embed: the host is requested after the click');
        else fail('embed: nothing was requested after the click');
        if ((await page.locator('iframe').count()) < 1) fail('embed: no frame after the click');
      }
      seen.embed.length = 0;
      await page.goto(`${origin}/embed-ratio`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
      if (seen.embed.length === 0) ok(`ratio @${width}: 0 requests to the embed hosts before a click`);
      else fail(`ratio @${width}: requests to ${[...new Set(seen.embed)].join(', ')} before a click`);
      const fit = await page.evaluate(() => [...document.querySelectorAll('.ratio-box')].map((box) => {
        const inner = box.querySelector('[data-cms-embed]');
        if (!inner) return 'no placeholder';
        const b = box.getBoundingClientRect();
        const r = inner.getBoundingClientRect();
        return r.bottom <= b.bottom + 1 && r.right <= b.right + 1 && inner.scrollHeight <= inner.clientHeight + 1 ? '' : `overflow ${Math.round(r.height)} in ${Math.round(b.height)}`;
      }));
      if (fit.length !== 2 || fit.some(Boolean)) fail(`ratio @${width}: ${fit.join(' | ')}`);
      else ok(`ratio @${width}: placeholders fit their ratio boxes`);
      await context.close();
    }

    // 3. Keys an older tracker left behind are removed.
    const old = await browser.newContext();
    await watch(old);
    await old.addInitScript(() => { try { localStorage.setItem('asoldi_vid', 'v'); localStorage.setItem('asoldi_sid', 's'); localStorage.setItem('asoldi_sid_at', '1'); localStorage.setItem('theme', 'keep'); } catch { /* about:blank */ } });
    const page = await old.newPage();
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
    const keys = await page.evaluate(() => Object.keys(localStorage).sort());
    if (JSON.stringify(keys) === JSON.stringify(['theme'])) ok('old asoldi_* keys removed, other keys kept');
    else fail(`old keys: left ${keys.join(', ')}`);
    await old.close();
  }
  catch (error) {
    fail(`could not run: ${error?.message || error}`);
  }
  finally {
    await stop(server?.child);
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ }
  }
  return { id: preset.id, lines, failures };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const options = {
    port: Number(args.port || 4900),
    root: path.resolve(args.root && args.root !== 'true' ? args.root : HERE),
    shots: args.shots && args.shots !== 'true' ? path.resolve(args.shots) : '',
    label: args.label && args.label !== 'true' ? args.label : 'after',
  };
  const pw = loadModule('playwright') || loadModule('playwright-core');
  if (!pw) {
    console.error('Playwright is not installed here. Pass --modules <dir that holds node_modules/playwright>.');
    process.exit(2);
  }
  const wanted = !args.preset || args.preset === 'all' || args.preset === 'true' ? listPresets().map((p) => p.id) : String(args.preset).split(',').map((s) => s.trim()).filter(Boolean);
  const presets = wanted.map((id) => loadPreset(id));
  const browser = await pw.chromium.launch();
  let failed = 0;
  try {
    // One preset at a time: this machine is small and a dev server is heavy.
    for (const [index, preset] of presets.entries()) {
      const result = await runPreset(browser, preset, index, options);
      console.log(result.lines.map((l) => `[${result.id}] ${l}`).join('\n'));
      failed += result.failures.length;
    }
  }
  finally {
    await browser.close().catch(() => {});
  }
  console.log(failed ? `\n${failed} check(s) failed.` : `\nAll ${presets.length} presets passed.`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(2); });
