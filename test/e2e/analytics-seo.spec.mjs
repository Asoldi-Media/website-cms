#!/usr/bin/env node
/**
 * Browser check of the analytics search tabs.
 *
 *   node test/e2e/analytics-seo.spec.mjs
 *
 * A dev server whose hub stub sends an invented `seo` block, then the same server with the block
 * removed. Exit 0 pass, 1 failures, 2 cannot run (no built admin, no Playwright, or no axe).
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { AXE_TAGS } from '../../scripts/admin-smoke/axe-pending.mjs';
import { loadModule } from '../../scripts/admin-smoke/load-module.mjs';
import { loadPreset, seedPreset } from '../../scripts/cms-seed-preset.mjs';
import { dateTime } from '../../client/i18n/fmt.js';
import { HIDDEN_EMAIL, LAST_RUN_AT, SEO } from '../fixtures/analytics-seo.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WIDTHS = [1440, 390];
const LAST_RUN = dateTime(LAST_RUN_AT, 'nb');

function cannotRun(message) {
  console.error(`cannot run: ${message}`);
  process.exit(2);
}

const HUB_BASE = {
  traffic: { visits: 8, pageviews: 10, uniqueVisitors: 4, series: [] },
  maps: { queries: [] },
  subject: { name: 'Månevik verksted', address: 'Eksempelveien 1, Månevik' },
};

function startStub(config) {
  const state = { analytics: { ...HUB_BASE, seo: SEO } };
  const app = express();
  app.get('/api/hub/site-config', (_req, res) => res.json(config));
  app.get('/api/hub/analytics', (_req, res) => res.json(state.analytics));
  app.post(/.*/, (_req, res) => res.json({ ok: true }));
  app.use((_req, res) => res.status(404).json({ message: 'Not found' }));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({
        state,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function startDevServer({ dataPath, hubUrl, port }) {
  const env = {
    ...process.env,
    CMS_DATA_PATH: dataPath,
    CMS_HUB_URL: hubUrl,
    CMS_SITE_KEY: 'local-dev',
    CMS_DEV_HUB_CONFIG: '',
    CMS_LOCAL_OPEN: '1',
    PORT: String(port),
    HOST: '127.0.0.1',
    NODE_ENV: 'development',
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'dev-server.mjs')], {
    cwd: ROOT,
    env,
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
    if (server.child.exitCode !== null) throw new Error(`the dev server exited (${server.child.exitCode}): ${server.log.join('').slice(-500)}`);
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    if (Date.now() > until) throw new Error(`${url} did not answer in time: ${server.log.join('').slice(-500)}`);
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

async function authGet(origin, token, apiPath) {
  const res = await fetch(`${origin}/api/cms${apiPath}`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function watchNetwork(page) {
  const failed = [];
  page.on('response', (res) => {
    if (res.status() >= 400) failed.push(`${res.status()} ${res.url()}`);
  });
  page.on('requestfailed', (req) => {
    failed.push(`failed ${req.failure()?.errorText || 'error'} ${req.url()}`);
  });
  return failed;
}

async function openAdmin(page, origin, hash) {
  page.once('dialog', (dialog) => { dialog.accept().catch(() => {}); });
  await page.goto(`${origin}/admin/#${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('nav[aria-label="Hovedmeny"] a', { state: 'attached', timeout: 30000 });
  await page.waitForSelector('main', { state: 'visible', timeout: 30000 });
}

async function failureDetail(page, failed) {
  const mainText = await page.locator('main').innerText().catch(() => '(no main)');
  const net = failed.length ? failed.slice(-15).join(' | ') : 'none';
  return `\n--- main ---\n${String(mainText).slice(0, 1200)}\n--- failed network ---\n${net}`;
}

async function axeSerious(page, AxeBuilder) {
  const result = await new AxeBuilder({ page }).withTags([...AXE_TAGS]).options({ resultTypes: ['violations'] }).analyze();
  return (result.violations || []).filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

async function overflowPx(page) {
  return page.evaluate(() => Math.max(
    document.documentElement.scrollWidth - document.documentElement.clientWidth,
    document.body.scrollWidth - document.body.clientWidth,
  ));
}

async function viewOverflow(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-seo-view]');
    if (!el) return 0;
    return el.scrollWidth - el.clientWidth;
  });
}

const failures = [];
const ok = (msg) => console.log(`ok   ${msg}`);
const fail = (msg) => { failures.push(msg); console.log(`FAIL ${msg}`); };

if (!existsSync(path.join(ROOT, 'admin-dist', 'index.html'))) cannotRun('admin-dist/index.html is missing');
const pw = loadModule('playwright');
const axeMod = loadModule('@axe-core/playwright');
const AxeBuilder = axeMod?.default || axeMod?.AxeBuilder;
if (!pw?.chromium) cannotRun('playwright is not installed');
if (!AxeBuilder) cannotRun('@axe-core/playwright is not installed');

let browser = null;
try {
  browser = await pw.chromium.launch();
} catch (error) {
  cannotRun(`could not launch Chromium (${error?.message || error})`);
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'cms-analytics-seo-'));
const dataPath = path.join(tmp, 'data');
const port = 5241;
const origin = `http://127.0.0.1:${port}`;
let server = null;
let hub = null;

try {
  const preset = loadPreset('shop-normal');
  await seedPreset({ id: 'shop-normal', dataPath, shift: true });
  hub = await startStub(preset.hubConfig);
  server = startDevServer({ dataPath, hubUrl: hub.url, port });
  await waitFor(`${origin}/api/cms/config`, server);

  const sessionRes = await fetch(`${origin}/api/cms/admin/local-session`);
  const session = await sessionRes.json().catch(() => ({}));
  if (!sessionRes.ok || !session.token) fail(`local session ${sessionRes.status}`);
  else {
    const restOf = (body) => {
      const settings = { ...(body?.settings || {}) };
      delete settings.dnsTxtValue;
      delete settings.createdAt;
      delete settings.updatedAt;
      const copy = { ...body, settings };
      delete copy.seo;
      return copy;
    };
    const overviewPath = '/analytics/overview?range=custom&from=2026-03-01T00:00:00.000Z&to=2026-03-15T00:00:00.000Z';
    const on = await authGet(origin, session.token, overviewPath);
    if (on.status === 200 && on.body?.seo?.keywords?.[0]?.keyword === 'håndstrikket genser') ok('overview passes the seo block');
    else fail(`overview with seo ${on.status} ${JSON.stringify(on.body?.seo)?.slice(0, 180)}`);
    hub.state.analytics = { ...HUB_BASE };
    const off = await authGet(origin, session.token, overviewPath);
    if (off.status === 200 && off.body?.seo === null && JSON.stringify(restOf(on.body)) === JSON.stringify(restOf(off.body))) ok('overview without seo keeps the other fields and seo null');
    else fail(`overview without seo ${off.status} seo=${JSON.stringify(off.body?.seo)}`);
    hub.state.analytics = { ...HUB_BASE, seo: SEO };

    for (const width of WIDTHS) {
      const context = await browser.newContext({
        viewport: { width, height: width < 600 ? 844 : 900 },
        reducedMotion: 'reduce',
        locale: 'nb-NO',
        timezoneId: 'Europe/Oslo',
      });
      await context.addInitScript((value) => { localStorage.setItem('adminToken', value); localStorage.setItem('cms.lang', 'nb'); }, session.token);
      const page = await context.newPage();
      const failed = watchNetwork(page);
      try {
        await openAdmin(page, origin, '/analytics');
        await page.getByRole('button', { name: 'Google og AI', exact: true }).waitFor({ timeout: 20000 });
        await page.getByRole('button', { name: 'Rapporter', exact: true }).waitFor({ timeout: 5000 });
        ok(`@${width}: both search tabs are shown`);
        await page.getByRole('button', { name: 'Google og AI', exact: true }).click();
        await page.getByRole('heading', { name: 'håndstrikket genser' }).waitFor({ timeout: 5000 });
        await page.getByText('AI-tallene er en stikkprøve, ikke en full telling.').waitFor({ timeout: 5000 });
        await page.getByText(LAST_RUN).first().waitFor({ timeout: 5000 });
        await page.getByText('sjal i ås').waitFor({ timeout: 5000 });
        const mainHtml = await page.locator('main').innerHTML();
        if (!mainHtml.includes('<img src=x') && !mainHtml.includes(HIDDEN_EMAIL) && !mainHtml.includes('javascript:')) ok(`@${width}: unsafe urls and the planted address stay off the page`);
        else fail(`@${width}: main leaked a dropped value`);
        const googleAxe = await axeSerious(page, AxeBuilder);
        if (googleAxe.length === 0) ok(`@${width}: google tab axe serious+critical 0`);
        else fail(`@${width}: google tab axe ${googleAxe.map((v) => v.id).join(', ')}`);
        if (width === 390) {
          const over = await overflowPx(page);
          const inner = await viewOverflow(page);
          if (over <= 1 && inner <= 1) ok('@390: google tab no horizontal overflow');
          else fail(`@390: google tab overflow page ${over}px view ${inner}px`);
        }

        await page.getByRole('button', { name: 'Rapporter', exact: true }).click();
        await page.getByText('Flere besøk på gensersiden.').waitFor({ timeout: 5000 });
        await page.getByRole('button', { name: /Grunnleggende/ }).click();
        await page.getByText('Stille måned.').waitFor({ timeout: 5000 });
        await page.getByText('Ingen salgstall i denne rapporten.').waitFor({ timeout: 5000 });
        ok(`@${width}: report list opens the older report`);
        const reportAxe = await axeSerious(page, AxeBuilder);
        if (reportAxe.length === 0) ok(`@${width}: reports tab axe serious+critical 0`);
        else fail(`@${width}: reports tab axe ${reportAxe.map((v) => `${v.id} (${v.nodes?.[0]?.target})`).join(', ')}`);
        if (width === 390) {
          const over = await overflowPx(page);
          const inner = await viewOverflow(page);
          if (over <= 1 && inner <= 1) ok('@390: reports tab no horizontal overflow');
          else fail(`@390: reports tab overflow page ${over}px view ${inner}px`);
        }
      } catch (error) {
        fail(`@${width}: ${error?.message || error}${await failureDetail(page, failed)}`);
      }

      hub.state.analytics = { ...HUB_BASE };
      try {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Trafikk', exact: true }).waitFor({ timeout: 20000 });
        const google = await page.getByRole('button', { name: 'Google og AI', exact: true }).count();
        const reports = await page.getByRole('button', { name: 'Rapporter', exact: true }).count();
        if (google === 0 && reports === 0) ok(`@${width}: no seo block hides both tabs`);
        else fail(`@${width}: tabs still present google=${google} reports=${reports}`);
        if (width === 390) {
          const over = await overflowPx(page);
          if (over <= 1) ok('@390: analytics without seo has no horizontal overflow');
          else fail(`@390: analytics without seo overflow ${over}px`);
        }
      } catch (error) {
        fail(`@${width} without seo: ${error?.message || error}${await failureDetail(page, failed)}`);
      }
      hub.state.analytics = { ...HUB_BASE, seo: SEO };
      await context.close();
    }
  }
} catch (error) {
  fail(error?.message || String(error));
  if (server) console.error(server.log.join('').slice(-800));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await stop(server.child);
  if (hub) await hub.close();
  rmSync(tmp, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`${failures.length} failed`);
  process.exit(1);
}
console.log('analytics seo e2e passed');
process.exit(0);
