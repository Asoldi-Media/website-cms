#!/usr/bin/env node
/**
 * Admin smoke for every synthetic preset: one dev server and one browser context each,
 * every route at the given widths, axe once per page structure, and the flows the preset names.
 *
 *   node scripts/admin-smoke.mjs [--preset all|<id>[,<id>...]] [--widths 1440,390] [--jobs N]
 *        [--axe-widths 1440,390] [--no-flows] [--no-gallery] [--baseline <dir>] [--shrink-pending]
 *        [--out test-results/admin] [--port 4700] [--modules <dir>] [--cdp <url>]
 *        [--public-host <name|ip|auto>]
 *
 * Exit 0 pass, 1 failures, 2 cannot run. A run over six minutes still exits by its checks.
 */
import dns from 'node:dns/promises';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { shrinkRefusal, smokeOptions } from './admin-smoke/args.mjs';
import { AXE_TAGS, judgeAxe, observeLegacy, shrinkCandidates, shrinkPending } from './admin-smoke/axe-pending.mjs';
import { axeMemo, fingerprint } from './admin-smoke/axe-cache.mjs';
import { runFlows } from './admin-smoke/flows.mjs';
import { runGalleryAxe, runGalleryChecks, screenshotStability } from './admin-smoke/gallery.mjs';
import { pageAudit } from './admin-smoke/page-audit.mjs';
import { loadModule } from './admin-smoke/load-module.mjs';
import { diffPng, overRatio } from './admin-smoke/png-diff.mjs';
import { routePaths } from './admin-smoke/routes.mjs';
import { rawEnums, textKeys } from './admin-smoke/text-scan.mjs';
import { listPresets, loadPreset, seedPreset } from './cms-seed-preset.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PENDING_FILE = path.join(ROOT, 'scripts', 'admin-smoke', 'axe-pending.json');
const NB = JSON.parse(readFileSync(path.join(ROOT, 'client', 'i18n', 'nb.json'), 'utf8'));
const TEXT_KEYS = textKeys();

function publicHost(wanted) {
  if (!wanted) return '127.0.0.1';
  if (wanted !== 'auto') return wanted;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const nic of list || []) if (nic.family === 'IPv4' && !nic.internal) return nic.address;
  }
  return '127.0.0.1';
}

async function cdpUrl(raw) {
  const url = new URL(raw);
  if (!/^[\d.]+$/.test(url.hostname) && url.hostname !== 'localhost') url.hostname = (await dns.lookup(url.hostname, { family: 4 })).address;
  return url.toString().replace(/\/$/, '');
}

/**
 * Waits for the dev server (a slow or busy machine can take over a minute to load the CMS). On a
 * timeout or an early exit the error carries the end of the server's own output.
 */
async function waitForServer(url, server, timeoutMs = 120000) {
  const until = Date.now() + timeoutMs;
  const tail = () => server.log.join('').trim().split(/\r?\n/).slice(-8).join(' | ');
  for (;;) {
    if (server.child.exitCode !== null) throw new Error(`the dev server exited (${server.child.exitCode}): ${tail()}`);
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return;
    }
    catch { /* not up yet */ }
    if (Date.now() > until) throw new Error(`${url} did not answer within ${timeoutMs / 1000} s: ${tail() || 'no output'}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

function syntheticSite(dir) {
  const pub = path.join(dir, 'public');
  mkdirSync(path.join(pub, 'om-oss'), { recursive: true });
  const fixtures = path.join(ROOT, 'test', 'fixtures', 'site-editor');
  writeFileSync(path.join(pub, 'index.html'), readFileSync(path.join(fixtures, 'index.html')));
  writeFileSync(path.join(pub, 'om-oss', 'index.html'), readFileSync(path.join(fixtures, 'about.html')));
  return dir;
}

function startDevServer({ dataPath, siteDir, hubConfig, port, host }) {
  const child = spawn(process.execPath, [path.join(ROOT, 'dev-server.mjs')], {
    cwd: siteDir,
    env: {
      ...process.env,
      CMS_DATA_PATH: dataPath,
      CMS_DEV_HUB_CONFIG: hubConfig,
      CMS_LOCAL_OPEN: '1',
      PORT: String(port),
      HOST: host,
      NODE_ENV: 'development',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));
  return { child, log };
}

function stopChild(child) {
  if (!child || child.exitCode != null || child.signalCode != null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      resolve();
    }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGTERM'); }
    catch { clearTimeout(timer); resolve(); }
  });
}

function trackApi(page) {
  let inflight = 0;
  const touch = (req, delta) => {
    if (req.url().includes('/api/')) inflight += delta;
  };
  page.on('request', (req) => touch(req, 1));
  page.on('requestfinished', (req) => touch(req, -1));
  page.on('requestfailed', (req) => touch(req, -1));
  return () => inflight;
}

/** h1 or iframe in main, nothing aria-busy, and no /api/ call in flight for 150 ms. Caps at 15 s. */
async function settle(page, inflight) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const main = document.querySelector('main');
      if (!main || (!main.querySelector('h1') && !main.querySelector('iframe'))) return false;
      return !document.querySelector('[aria-busy="true"]');
    }).catch(() => false);
    if (ready && inflight() <= 0) {
      await new Promise((r) => setTimeout(r, 150));
      if (inflight() <= 0) return;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
}

async function markLegacy(page, violations) {
  for (const violation of violations) {
    for (const node of violation.nodes || []) {
      const target = Array.isArray(node.target) ? node.target.filter((s) => typeof s === 'string').at(-1) : '';
      const marked = await page.evaluate((sel) => {
        if (!sel) return { legacy: false, signature: '' };
        try {
          const el = document.querySelector(sel);
          if (!el) return { legacy: false, signature: '' };
          const tag = el.tagName.toLowerCase();
          const cls = [...el.classList].sort().join('.');
          return { legacy: Boolean(el.closest('.cms-legacy')), signature: cls ? `${tag}.${cls}` : tag };
        }
        catch { return { legacy: false, signature: '' }; }
      }, target || '');
      node.legacy = marked.legacy;
      node.signature = marked.signature;
    }
  }
}

async function runPreset(browser, preset, index, options) {
  const started = Date.now();
  const lines = [];
  const failures = [];
  const fail = (msg) => { failures.push(msg); lines.push(`FAIL ${msg}`); };
  const ok = (msg) => lines.push(`ok   ${msg}`);
  const note = (msg) => lines.push(`note ${msg}`);
  const observed = {};
  const scanned = [];
  // Where the time goes (milliseconds per phase), printed with the elapsed time.
  const spent = {};
  const timed = async (phase, fn) => {
    const t = Date.now();
    try { return await fn(); }
    finally { spent[phase] = (spent[phase] || 0) + Date.now() - t; }
  };
  const tmp = mkdtempSync(path.join(os.tmpdir(), `cms-preset-${preset.id}-`));
  const dataPath = path.join(tmp, 'data');
  const siteDir = syntheticSite(path.join(tmp, 'site'));
  const port = options.port + index;
  const host = publicHost(options.publicHost);
  const bind = options.publicHost ? '0.0.0.0' : '127.0.0.1';
  let child = null;
  const contexts = [];
  try {
    const seeded = await seedPreset({ id: preset.id, dataPath, shift: true });
    note(`seeded ${Object.entries(seeded.counts).map(([k, n]) => `${k} ${n}`).join(', ') || 'nothing'}${seeded.kept.length ? `; kept ${seeded.kept.join(', ')}` : ''}`);
    const server = startDevServer({ dataPath, siteDir, hubConfig: preset.hubFile, port, host: bind });
    child = server.child;
    await waitForServer(`http://127.0.0.1:${port}/api/cms/config`, server);
    const origin = `http://${host}:${port}`;
    const ownHosts = new Set([new URL(origin).host, `127.0.0.1:${port}`]);
    const contextFor = async (width, token) => {
      const context = await browser.newContext({
        viewport: { width, height: width < 600 ? 844 : 900 },
        reducedMotion: 'reduce',
        locale: 'nb-NO',
        timezoneId: 'Europe/Oslo',
      });
      if (token) await context.addInitScript((value) => { try { localStorage.setItem('adminToken', value); } catch { /* about:blank */ } }, token);
      contexts.push(context);
      return context;
    };
    const desk = await contextFor(options.widths[0]);
    const page = await desk.newPage();
    const errors = [];
    const watch = (p) => {
      const where = () => { try { return new URL(p.url()).hash || p.url(); } catch { return p.url(); } };
      p.on('pageerror', (e) => errors.push(`page error on ${where()}: ${String(e?.stack || e).split('\n')[0]}`));
      p.on('console', (m) => {
        if (m.type() !== 'error') return;
        const source = m.location()?.url || '';
        if (/status of (404|503)/.test(m.text()) && /\/api\/cms\/features$/.test(source)) return;
        // A deep link to a record the fixture does not hold (the fixed id sample-1) answers 404 on purpose; the screen shows a calm not-found text.
        if (/status of 404/.test(m.text()) && /\/api\/cms\/(orders|shop\/admin\/customers)\/sample-1$/.test(source)) return;
        if (/^https?:/.test(source)) {
          try { if (!ownHosts.has(new URL(source).host)) { note(`other host: ${source}`); return; } }
          catch { /* ignore */ }
        }
        errors.push(`console on ${where()}: ${m.text()}`);
      });
    };
    watch(page);
    await page.goto(`${origin}/admin/`);
    await page.waitForSelector('nav[aria-label="Hovedmeny"] a', { timeout: 20000 });
    const token = await page.evaluate(() => localStorage.getItem('adminToken'));
    if (!token) fail('local-open did not sign in');
    else ok('local-open signed in');
    for (const err of errors.splice(0)) fail(`sign-in: ${err}`);
    const access = await import('../client/app/access.js');
    const features = await (await fetch(`http://127.0.0.1:${port}/api/cms/features`, { headers: { Authorization: `Bearer ${token}` } })).json();
    const tree = access.featuresFromResponse(features);
    const groups = access.navGroups({ rank: 'admin', effective: tree.effective });
    const ids = groups.map((g) => g.id);
    const labels = groups.map((g) => NB[g.label]);
    const nav = (await page.locator('nav[aria-label="Hovedmeny"] > ul > li > a').allTextContents()).map((s) => s.trim());
    if (JSON.stringify(ids) === JSON.stringify(preset.expect.navGroups) && JSON.stringify(nav) === JSON.stringify(labels)) ok(`menu ${ids.join(', ')}`);
    else fail(`menu ${JSON.stringify(nav)} ids ${JSON.stringify(ids)}, expected ${JSON.stringify(preset.expect.navGroups)} / ${JSON.stringify(labels)}`);

    const routes = routePaths();
    const pending = JSON.parse(readFileSync(PENDING_FILE, 'utf8'));
    const AxeBuilder = axeBuilder();
    for (const width of options.widths) {
      const context = width === options.widths[0] ? desk : await contextFor(width, token);
      const p = width === options.widths[0] ? page : await context.newPage();
      if (p !== page) {
        watch(p);
        await p.goto(`${origin}/admin/`);
        await p.waitForSelector('nav[aria-label="Hovedmeny"] a', { state: 'attached', timeout: 20000 });
      }
      const inflight = trackApi(p);
      for (const [routeIndex, route] of routes.entries()) {
        const where = `${route.id} @${width}`;
        let requests = 0;
        const count = () => { requests += 1; };
        p.on('request', count);
        try {
          const before = errors.length;
          await timed('load', async () => {
            await p.evaluate((hash) => { location.hash = `#${hash}`; }, route.path);
            await settle(p, inflight);
          });
          if (await p.getByText(NB['error.screenTitle']).count()) fail(`${where}: error screen`);
          const overflow = await p.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
          if (overflow.scroll > overflow.client) fail(`${where}: horizontal overflow ${overflow.scroll} > ${overflow.client}`);
          for (const hit of await p.evaluate(rawEnums, TEXT_KEYS)) fail(`${where}: raw value on screen: ${hit}`);
          if (requests > 150) fail(`${where}: ${requests} requests`);
          for (const err of errors.slice(before)) fail(`${where}: ${err}`);
          const dir = path.join(options.out, preset.id);
          mkdirSync(dir, { recursive: true });
          // Plain full-page shots: the context already asks for reduced motion, and stopping animations and
          // hiding the caret costs about a fifth more per shot in a browser without a GPU.
          const shot = await timed('screenshots', () => p.screenshot({ path: path.join(dir, `${route.id}-${width}.png`), fullPage: true }));
          if (options.baseline) {
            const baseFile = path.join(options.baseline, preset.id, `${route.id}-${width}.png`);
            if (!existsSync(baseFile)) note(`${where}: no baseline file`);
            else {
              const diff = diffPng(shot, readFileSync(baseFile));
              if (overRatio(diff, 0.005)) fail(`${where}: screenshot differs ${(diff.ratio * 100).toFixed(2)}%`);
            }
          }
          const axeHere = options.axeWidths.includes(width);
          if (axeHere && AxeBuilder) await timed('axe', () => scanAxe(p, { where, routeId: route.id, width, full: routeIndex === 0, AxeBuilder, pending, observed, scanned, ok, fail, note }));
          else if (axeHere) note(`${where}: axe skipped (@axe-core/playwright is not installed)`);
        }
        catch (error) {
          fail(`${where}: ${error?.message || error}`);
        }
        finally {
          p.off('request', count);
        }
      }
    }
    const logged = errors.length;
    if (options.flows) {
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await timed('flows', () => runFlows(page, { flows: preset.expect.flows || [], origin: `http://127.0.0.1:${port}`, token, ok, fail, note }));
      }
      catch (error) {
        fail(`flows: ${error?.message || error}`);
      }
    }
    for (const err of errors.slice(logged)) fail(err);
    if (!failures.length) ok('preset passed');
  }
  catch (error) {
    fail(error?.stack || error?.message || String(error));
  }
  finally {
    for (const context of contexts) await context.close().catch(() => {});
    await stopChild(child);
    rmSync(tmp, { recursive: true, force: true });
  }
  const phases = Object.entries(spent).map(([phase, ms]) => `${phase} ${(ms / 1000).toFixed(0)}s`).join(', ');
  note(`elapsed ${((Date.now() - started) / 1000).toFixed(1)}s${phases ? ` (${phases})` : ''}`);
  return { id: preset.id, lines, failures, observed, scanned };
}

/**
 * axe for one route. `full` (the first route of each preset and width) scans the whole page, so the
 * shell (menu, top bar) is checked with that preset's menu; every other route scans only <main>, keyed
 * by main's structure, so the same panel on another preset, whatever its menu, is scanned once.
 */
/** Wait until the page has had no DOM change for `quietMs` (at most `maxMs`), so late widgets and the repairs that follow them are in place. */
async function waitQuiet(page, quietMs = 400, maxMs = 4000) {
  await page.evaluate(({ quietMs, maxMs }) => new Promise((resolve) => {
    let timer = 0;
    const done = () => { clearTimeout(timer); clearTimeout(cap); observer.disconnect(); resolve(); };
    const arm = () => { clearTimeout(timer); timer = setTimeout(done, quietMs); };
    const observer = new MutationObserver(arm);
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    const cap = setTimeout(done, maxMs);
    arm();
  }), { quietMs, maxMs }).catch(() => {});
}

async function scanAxe(page, { where, routeId, width, full, AxeBuilder, pending, observed, scanned, fail, note }) {
  try {
    await waitQuiet(page);
    const mainOnly = !full && (await page.locator('main').count()) === 1;
    const key = `${mainOnly ? 'main' : 'page'}:${await page.evaluate(fingerprint, { width, scope: mainOnly ? 'main' : '' })}`;
    const hit = await axeMemo.scan(key, async () => {
      const builder = new AxeBuilder({ page }).withTags([...AXE_TAGS]).options({ resultTypes: ['violations'] });
      if (mainOnly) builder.include('main');
      const result = await builder.analyze();
      await markLegacy(page, result.violations);
      return result.violations;
    });
    if (hit.reused) note(`${where}: axe reused (same structure)`);
    else {
      const serious = hit.value.filter((v) => v.impact === 'serious' || v.impact === 'critical').length;
      note(`${where}: scanned: ${serious} serious/critical`);
    }
    const judged = judgeAxe({ routeId, violations: hit.value, pending });
    observeLegacy(routeId, hit.value, observed);
    if (!scanned.includes(routeId)) scanned.push(routeId);
    for (const msg of judged.failures) fail(`${where}: ${msg}`);
    for (const msg of judged.notes) note(msg);
  }
  catch (error) {
    fail(`${where}: axe ${error?.message || error}`);
  }
}

/** How much a preset has to check: the menu groups it opens, then the size of its data. */
export function presetWeight(preset) {
  return (preset?.expect?.navGroups?.length || 0) * 1000 + Math.min(999, Math.round(JSON.stringify(preset?.data || {}).length / 100));
}

function axeBuilder() {
  const mod = loadModule('@axe-core/playwright');
  return mod?.default || mod?.AxeBuilder || null;
}

async function runGallery(page, origin, { ok, fail, note }) {
  const step = async (name, fn) => {
    try { await fn(); }
    catch (error) { fail(`${name}: ${error?.message || error}`); }
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  // A fresh load at #/__ui (the token is already in this context's storage): changing the hash inside the
  // running admin lets its router send the unknown path back to #/home first.
  let opened = false;
  await step('gallery open', async () => {
    await page.goto('about:blank');
    await page.goto(`${origin}/admin/#/__ui`);
    await page.waitForSelector('[data-gallery="Kalender"]', { timeout: 20000 });
    opened = true;
  });
  if (!opened) return;
  await step('gallery keyboard', () => runGalleryChecks(page, { ok, fail }));
  const AxeBuilder = axeBuilder();
  if (AxeBuilder) {
    await step('gallery axe 1440', () => runGalleryAxe(page, { ok, fail, AxeBuilder }));
    await step('gallery axe 390', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await runGalleryAxe(page, { ok, fail, AxeBuilder });
    });
  }
  else note('gallery axe skipped (@axe-core/playwright is not installed)');
  await step('gallery accessibility scan', async () => {
    const problems = await page.evaluate(pageAudit);
    if (!problems.length) ok('gallery accessibility scan');
    else problems.forEach((p) => fail(`gallery a11y: ${p}`));
  });
  await step('gallery screenshot', async () => {
    const shot = async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.reload();
      await page.waitForSelector('[data-gallery="Kalender"]');
      await page.evaluate(() => document.fonts?.ready);
      return page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
    };
    const stable = screenshotStability(await shot(), await shot());
    if (stable.ok) ok(stable.message);
    else fail(stable.message);
  });
}

async function runGalleryJob(browser, options, port) {
  const started = Date.now();
  const lines = [];
  const failures = [];
  const fail = (msg) => { failures.push(msg); lines.push(`FAIL ${msg}`); };
  const ok = (msg) => lines.push(`ok   ${msg}`);
  const note = (msg) => lines.push(`note ${msg}`);
  const preset = loadPreset('it-services');
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cms-preset-gallery-'));
  const dataPath = path.join(tmp, 'data');
  const siteDir = syntheticSite(path.join(tmp, 'site'));
  const host = publicHost(options.publicHost);
  const bind = options.publicHost ? '0.0.0.0' : '127.0.0.1';
  let child = null;
  const contexts = [];
  try {
    await seedPreset({ id: preset.id, dataPath, shift: true });
    const server = startDevServer({ dataPath, siteDir, hubConfig: preset.hubFile, port, host: bind });
    child = server.child;
    await waitForServer(`http://127.0.0.1:${port}/api/cms/config`, server);
    const origin = `http://${host}:${port}`;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', locale: 'nb-NO', timezoneId: 'Europe/Oslo' });
    contexts.push(context);
    const page = await context.newPage();
    await page.goto(`${origin}/admin/`);
    await page.waitForSelector('nav[aria-label="Hovedmeny"] a', { timeout: 20000 });
    await runGallery(page, origin, { ok, fail, note });
  }
  catch (error) {
    fail(error?.stack || error?.message || String(error));
  }
  finally {
    for (const context of contexts) await context.close().catch(() => {});
    await stopChild(child);
    rmSync(tmp, { recursive: true, force: true });
  }
  note(`elapsed ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return { id: 'gallery', lines, failures, observed: {}, scanned: [] };
}

async function main() {
  const started = Date.now();
  const options = smokeOptions(process.argv.slice(2), { cpus: os.cpus().length });
  const refusal = shrinkRefusal(options);
  if (refusal) {
    console.error(refusal);
    process.exit(2);
  }
  options.out = path.resolve(options.out || path.join(ROOT, 'test-results', 'admin'));
  if (options.baseline) options.baseline = path.resolve(options.baseline);
  if (!existsSync(path.join(ROOT, 'admin-dist', 'index.html'))) {
    console.error('run npm run build:admin');
    process.exit(2);
  }
  const pw = loadModule('playwright') || loadModule('playwright-core');
  if (!pw) {
    console.error('Playwright is not installed here. Pass --modules <dir that holds node_modules/playwright>.');
    process.exit(2);
  }
  let presets;
  try {
    presets = options.presets === 'all'
      ? listPresets().map((row) => loadPreset(row.id))
      : options.presets.map((id) => loadPreset(id));
  }
  catch (error) {
    console.error(error.message || error);
    process.exit(1);
  }
  // --cdp may name several browsers (comma-separated): worker n uses browser n modulo their number, so
  // browsers without a GPU (a headless Chromium in a container) do not all render through one process.
  const cdpList = options.cdp ? options.cdp.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const browsers = cdpList.length
    ? await Promise.all(cdpList.map(async (url) => pw.chromium.connectOverCDP(await cdpUrl(url))))
    : [await pw.chromium.launch()];
  const browserFor = (n) => browsers[n % browsers.length];
  // The presets with the most to check start first, so the slowest one does not start last. Each keeps
  // its own port (by its place in the preset list).
  const jobs = presets.map((preset, index) => ({ preset, index })).sort((a, b) => presetWeight(b.preset) - presetWeight(a.preset));
  const results = [];
  const report = (result) => {
    results.push(result);
    console.log(result.lines.map((line) => `[${result.id}] ${line}`).join('\n'));
  };
  let cursor = 0;
  const workers = Math.min(options.jobs, Math.max(jobs.length, 1));
  try {
    // The gallery runs beside the preset workers: it is mostly keyboard steps on one page.
    const gallery = options.gallery ? runGalleryJob(browserFor(workers), options, options.port + presets.length).then(report) : null;
    await Promise.all([gallery, ...Array.from({ length: workers }, async (_, worker) => {
      for (;;) {
        const i = cursor;
        cursor += 1;
        if (i >= jobs.length) return;
        report(await runPreset(browserFor(worker), jobs[i].preset, jobs[i].index, options));
      }
    })]);
  }
  finally {
    // A browser reached over CDP may be shared: only the contexts made here were closed.
    if (!cdpList.length) await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  }
  const pending = JSON.parse(readFileSync(PENDING_FILE, 'utf8'));
  const observed = {};
  const scanned = new Set();
  for (const result of results) {
    if (!result) continue;
    for (const id of result.scanned) scanned.add(id);
    for (const [routeId, rules] of Object.entries(result.observed)) {
      observed[routeId] = observed[routeId] || {};
      for (const [rule, count] of Object.entries(rules)) observed[routeId][rule] = Math.max(observed[routeId][rule] || 0, count);
    }
  }
  mkdirSync(options.out, { recursive: true });
  writeFileSync(path.join(options.out, 'axe-observed.json'), `${JSON.stringify(observed, null, 2)}\n`);
  for (const item of shrinkCandidates(pending, observed, [...scanned])) {
    console.log(`note ${item.routeId} ${item.rule}: can shrink ${item.allowed} -> ${item.count}`);
  }
  if (options.shrinkPending) {
    const filled = structuredClone(observed);
    for (const routeId of scanned) {
      filled[routeId] = filled[routeId] || {};
      for (const rule of Object.keys(pending[routeId] || {})) if (!Number.isInteger(filled[routeId][rule])) filled[routeId][rule] = 0;
    }
    writeFileSync(PENDING_FILE, `${JSON.stringify(shrinkPending(pending, filled), null, 2)}\n`);
  }
  const failed = results.reduce((n, r) => n + (r?.failures.length || 0), 0);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n${failed ? `${failed} check(s) failed` : 'All presets passed'} in ${seconds}s.`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.stack || error);
    process.exit(2);
  });
}
