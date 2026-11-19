#!/usr/bin/env node
/**
 * Browser check of the automations screen and the abandoned-cart list.
 *
 *   node test/e2e/email-automations.spec.mjs
 *
 * A dev server with the email engine on (local mode) and four invented recovery rows, then a
 * second server whose engine is off. Exit 0 pass, 1 failures, 2 cannot run (no built admin,
 * no Playwright, or no axe).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AXE_TAGS } from '../../scripts/admin-smoke/axe-pending.mjs';
import { loadModule } from '../../scripts/admin-smoke/load-module.mjs';
import { loadPreset, seedPreset } from '../../scripts/cms-seed-preset.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WIDTHS = [1440, 390];
const ADMIN_PASSWORD = `check-${Date.now().toString(36)}-${process.pid}`;
const EXPECTED = {
  abandoned: 4,
  emailable: 3,
  contacted: 2,
  recovered: 1,
  recoveredRevenueMinor: 0,
  recoveryRate: 0.5,
};

function cannotRun(message) {
  console.error(`cannot run: ${message}`);
  process.exit(2);
}

function startDevServer({ dataPath, hubConfig, port, localOpen, adminPassword }) {
  const env = {
    ...process.env,
    CMS_DATA_PATH: dataPath,
    CMS_DEV_HUB_CONFIG: hubConfig,
    CMS_LOCAL_OPEN: localOpen,
    PORT: String(port),
    HOST: '127.0.0.1',
    NODE_ENV: 'development',
  };
  if (adminPassword) {
    env.CMS_ADMIN_USERNAME = 'admin';
    env.CMS_ADMIN_PASSWORD = adminPassword;
  }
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
    }
    catch { /* not up yet */ }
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

/** Four invented carts: one contactable with a sent step, one not yet mailed, two masked. */
function writeIntents(dataPath) {
  const at = new Date().toISOString();
  const later = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const step = (i, result) => ({
    i,
    delayMinutes: i === 0 ? 60 : 1440,
    template: `cart-recovery-${i + 1}`,
    discount: null,
    dueAt: later,
    result,
    attempts: result === 'sent' ? 1 : 0,
    sentAt: result === 'sent' ? at : '',
    clickedAt: '',
  });
  const row = (id, email, status, extra) => ({
    id,
    kind: 'cart-recovery',
    email,
    name: '',
    consent: { ticked: true, at, source: 'checkout-checkbox', textHash: '' },
    origin: 'checkout',
    provider: 'stripe',
    status,
    pausedReason: '',
    createdAt: at,
    updatedAt: at,
    lastActivityAt: at,
    abandonedAt: at,
    closedAt: '',
    closeReason: '',
    orderId: '',
    test: false,
    priced: { totalMinor: 10000, currency: 'nok', lines: [{ name: 'Vare', productId: 'p1', quantity: 1, totalMinor: 10000 }] },
    cart: { items: [{ productId: 'p1', quantity: 1 }] },
    steps: [],
    ...extra,
  });
  const items = [
    row('int_ola', 'ola@example.com', 'abandoned', { steps: [step(0, 'pending')] }),
    row('int_kari', 'kari@example.com', 'in_sequence', { steps: [step(0, 'sent'), step(1, 'pending')] }),
    row('int_nora', 'nora@example.com', 'recovered', { steps: [step(0, 'sent')], closedAt: at, closeReason: 'recovered' }),
    row('int_hidden', 'hidden@example.com', 'stopped', {
      consent: { ticked: false, at, source: 'checkout-checkbox', textHash: '' },
      closedAt: at,
      closeReason: 'no_consent',
    }),
  ];
  const dir = path.join(dataPath, 'cms', 'email');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'intents.json'), `${JSON.stringify({ version: 1, items }, null, 2)}\n`);
}

async function authGet(origin, token, path) {
  const res = await fetch(`${origin}/api/cms${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

/** Failed responses for the failure message: url and status, newest last. */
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

/**
 * Open an admin hash. Below the large breakpoint the sidebar is hidden and the drawer is closed,
 * so the menu links are in the document but not visible. A dirty form asks beforeunload; accepting
 * lets the load continue.
 */
async function openAdmin(page, origin, hash) {
  page.once('dialog', (dialog) => { dialog.accept().catch(() => {}); });
  await page.goto(`${origin}/admin/#${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('nav[aria-label="Hovedmeny"] a', { state: 'attached', timeout: 30000 });
  await page.waitForSelector('main', { state: 'visible', timeout: 30000 });
}

/** Drop unsaved edits so the next load is not cancelled by the leave prompt. */
async function discardEdits(page) {
  const discard = page.getByRole('button', { name: 'Forkast', exact: true });
  if (await discard.isVisible().catch(() => false)) await discard.click();
}

async function failureDetail(page, failed) {
  const mainText = await page.locator('main').innerText().catch(() => '(no main)');
  const net = failed.length ? failed.slice(-15).join(' | ') : 'none';
  return `\n--- main ---\n${String(mainText).slice(0, 1200)}\n--- failed network ---\n${net}`;
}

async function setStep(page, step, amount, unit) {
  const delay = page.getByLabel(`Forsinkelse, steg ${step}`);
  await delay.fill(String(amount));
  await delay.blur();
  await page.getByLabel(`Enhet, steg ${step}`).selectOption(unit);
}

async function saveIfDirty(page) {
  const save = page.getByRole('button', { name: 'Lagre', exact: true });
  try {
    await save.waitFor({ timeout: 4000 });
  }
  catch {
    return false;
  }
  await save.click();
  await page.getByText('Automatiseringene er lagret.').waitFor({ timeout: 15000 });
  return true;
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

async function visibleCopyButtons(page) {
  return page.evaluate(() => [...document.querySelectorAll('button')]
    .filter((b) => (b.textContent || '').includes('Kopier gjenopprettingslenke') && b.offsetParent !== null)
    .length);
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
}
catch (error) {
  cannotRun(`could not launch Chromium (${error?.message || error})`);
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'cms-email-automations-'));
const dataPath = path.join(tmp, 'data');
const port = 5211;
const origin = `http://127.0.0.1:${port}`;
let server = null;

try {
  const preset = loadPreset('shop-normal');
  await seedPreset({ id: 'shop-normal', dataPath, shift: true });
  server = startDevServer({ dataPath, hubConfig: preset.hubFile, port, localOpen: '1' });
  await waitFor(`${origin}/api/cms/config`, server);
  await new Promise((r) => setTimeout(r, 1500));
  writeIntents(dataPath);

  let token = '';
  for (const width of WIDTHS) {
    const context = await browser.newContext({
      viewport: { width, height: width < 600 ? 844 : 900 },
      reducedMotion: 'reduce',
      locale: 'nb-NO',
      timezoneId: 'Europe/Oslo',
    });
    if (token) await context.addInitScript((value) => { localStorage.setItem('adminToken', value); }, token);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    const page = await context.newPage();
    const failed = watchNetwork(page);
    try {
      await openAdmin(page, origin, '/marketing/automations');
      token = token || await page.evaluate(() => localStorage.getItem('adminToken') || '');
      if (!token) fail(`@${width}: local-open did not sign in`);
      await page.getByLabel('Forsinkelse, steg 1').waitFor({ timeout: 20000 });
      await setStep(page, 1, 1, 'hours');
      await setStep(page, 2, 14, 'days');
      await saveIfDirty(page);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByLabel('Forsinkelse, steg 1').waitFor({ timeout: 20000 });
      const shown = {
        a1: await page.getByLabel('Forsinkelse, steg 1').inputValue(),
        u1: await page.getByLabel('Enhet, steg 1').inputValue(),
        a2: await page.getByLabel('Forsinkelse, steg 2').inputValue(),
        u2: await page.getByLabel('Enhet, steg 2').inputValue(),
      };
      if (shown.a1 === '1' && shown.u1 === 'hours' && shown.a2 === '14' && shown.u2 === 'days') ok(`@${width}: reloaded delays are 1 hour and 14 days`);
      else fail(`@${width}: reloaded delays ${JSON.stringify(shown)}`);

      const saved = await authGet(origin, token, '/email/settings');
      const delays = (saved.body?.recovery?.steps || []).map((step) => step.delayMinutes);
      if (delays[0] === 60 && delays[1] === 20160) ok(`@${width}: stored delays are 60 and 20160`);
      else fail(`@${width}: stored delays ${JSON.stringify(delays)}`);

      const autoAxe = await axeSerious(page, AxeBuilder);
      if (autoAxe.length === 0) ok(`@${width}: automations axe serious+critical 0`);
      else fail(`@${width}: automations axe ${autoAxe.map((v) => v.id).join(', ')}`);
      if (width === 390) {
        const over = await overflowPx(page);
        if (over <= 1) ok('@390: automations no horizontal overflow');
        else fail(`@390: automations overflow ${over}px`);
      }

      await setStep(page, 1, 2, 'hours');
      await setStep(page, 2, 60, 'minutes');
      await page.getByRole('button', { name: 'Lagre', exact: true }).click();
      await page.getByText('Hvert steg må vente lenger enn det forrige.').waitFor({ timeout: 5000 });
      ok(`@${width}: a shorter second delay is refused on screen`);
      const after = await authGet(origin, token, '/email/settings');
      const still = (after.body?.recovery?.steps || []).map((step) => step.delayMinutes);
      if (still[0] === 60 && still[1] === 20160) ok(`@${width}: the refused sequence was not saved`);
      else fail(`@${width}: settings changed after a refused save ${JSON.stringify(still)}`);

      await discardEdits(page);
      writeIntents(dataPath);
      await openAdmin(page, origin, '/orders/abandoned');
      await page.locator('[data-kpi="abandoned"]').waitFor({ timeout: 20000 });
      const report = await authGet(origin, token, '/email/reports');
      const recovery = report.body?.recovery || {};
      const mismatches = [];
      for (const [key, value] of Object.entries(EXPECTED)) {
        if (Number(recovery[key]) !== value) mismatches.push(`${key}=${recovery[key]}`);
      }
      if (mismatches.length === 0) ok(`@${width}: report matches the four seeded carts`);
      else fail(`@${width}: report ${mismatches.join(', ')}`);
      const kpiMismatch = [];
      for (const [kpi, field] of [['abandoned', 'abandoned'], ['contactable', 'emailable'], ['contacted', 'contacted'], ['recovered', 'recovered'], ['revenue', 'recoveredRevenueMinor'], ['rate', 'recoveryRate']]) {
        const shownValue = await page.locator(`[data-kpi="${kpi}"]`).getAttribute('data-value');
        if (Number(shownValue) !== Number(recovery[field])) kpiMismatch.push(`${kpi} ${shownValue}!=${recovery[field]}`);
      }
      if (kpiMismatch.length === 0) ok(`@${width}: abandoned KPIs match the report`);
      else fail(`@${width}: KPIs ${kpiMismatch.join(', ')}`);

      const copies = await visibleCopyButtons(page);
      const full = await page.getByText('kari@example.com').count();
      const maskedNora = await page.getByText('n***@example.com').count();
      const maskedHidden = await page.getByText('h***@example.com').count();
      const fullOla = await page.getByText('ola@example.com').count();
      if (copies === 1 && full > 0 && fullOla > 0 && maskedNora > 0 && maskedHidden > 0) ok(`@${width}: one recovery link, masked rows have none`);
      else fail(`@${width}: copy buttons ${copies}, kari ${full}, ola ${fullOla}, nora ${maskedNora}, hidden ${maskedHidden}`);
      try {
        await page.getByRole('button', { name: 'Kopier gjenopprettingslenke' }).first().click();
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        if (/^https?:\/\/[^/]+\/api\/cms\/cart\/recover\?token=/.test(copied)) ok(`@${width}: copied recovery link is absolute`);
        else fail(`@${width}: copied recovery link is not absolute: ${copied}`);
      }
      catch (error) {
        fail(`@${width}: copy link: ${error?.message || error}`);
      }
      if (await page.getByRole('link', { name: 'Rediger sekvensen' }).count() > 0) ok(`@${width}: link to the sequence settings`);
      else fail(`@${width}: no link to the sequence settings`);

      const cartAxe = await axeSerious(page, AxeBuilder);
      if (cartAxe.length === 0) ok(`@${width}: abandoned axe serious+critical 0`);
      else fail(`@${width}: abandoned axe ${cartAxe.map((v) => `${v.id} (${v.nodes?.[0]?.target})`).join(', ')}`);
      if (width === 390) {
        const over = await overflowPx(page);
        if (over <= 1) ok('@390: abandoned no horizontal overflow');
        else fail(`@390: abandoned overflow ${over}px`);
      }
    }
    catch (error) {
      fail(`@${width}: ${error?.message || error}${await failureDetail(page, failed)}`);
    }
    await context.close();
  }

  await stop(server.child);
  server = null;

  const legacyHub = path.join(tmp, 'hub-legacy.json');
  const hub = JSON.parse(readFileSync(preset.hubFile, 'utf8'));
  hub.email = { enabled: false };
  writeFileSync(legacyHub, `${JSON.stringify(hub)}\n`);
  const legacyData = path.join(tmp, 'legacy-data');
  await seedPreset({ id: 'shop-normal', dataPath: legacyData, shift: true });
  server = startDevServer({ dataPath: legacyData, hubConfig: legacyHub, port, localOpen: '0', adminPassword: ADMIN_PASSWORD });
  await waitFor(`${origin}/api/cms/config`, server);
  const login = await fetch(`${origin}/api/cms/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  const session = await login.json().catch(() => ({}));
  if (!login.ok || !session.token) fail(`legacy sign-in ${login.status} ${JSON.stringify(session)}`);
  else {
    let mode = '';
    for (let i = 0; i < 40 && mode !== 'legacy'; i += 1) {
      const status = await authGet(origin, session.token, '/email/status');
      mode = status.body?.mode || '';
      if (mode === 'legacy') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (mode === 'legacy') ok('engine off: status mode is legacy');
    else fail(`engine off: status mode is ${mode || 'missing'}`);
    const blocked = await authGet(origin, session.token, '/email/recovery/intents');
    if (blocked.status === 404 && blocked.body?.code === 'disabled') ok('engine off: recovery list answers 404 disabled');
    else fail(`engine off: recovery list ${blocked.status} ${JSON.stringify(blocked.body)}`);

    for (const width of WIDTHS) {
      const context = await browser.newContext({
        viewport: { width, height: width < 600 ? 844 : 900 },
        reducedMotion: 'reduce',
        locale: 'nb-NO',
        timezoneId: 'Europe/Oslo',
      });
      await context.addInitScript((value) => { localStorage.setItem('adminToken', value); }, session.token);
      const page = await context.newPage();
      const failed = watchNetwork(page);
      try {
        await openAdmin(page, origin, '/orders/abandoned');
        await page.getByText('E-postmotoren er av').waitFor({ timeout: 20000 });
        const select = page.locator('main select');
        await select.waitFor({ state: 'visible', timeout: 10000 });
        await page.locator('main select option', { hasText: 'Forlatt (utløpt)' }).waitFor({ state: 'attached', timeout: 10000 });
        const value = await select.inputValue();
        const buttons = await page.locator('main button').count();
        if (value === 'expired' && buttons === 0) ok(`@${width}: engine off shows the banner, the old list, and no buttons`);
        else fail(`@${width}: engine off select=${value} buttons=${buttons}${await failureDetail(page, failed)}`);
      }
      catch (error) {
        fail(`@${width} engine off: ${error?.message || error}${await failureDetail(page, failed)}`);
      }
      try {
        const before = await authGet(origin, session.token, '/email/settings');
        await openAdmin(page, origin, '/marketing/automations');
        await page.getByText('E-postmotoren er av').waitFor({ timeout: 20000 });
        const mainButtons = await page.locator('main button:visible:enabled, main [role=switch]:visible:enabled').count();
        const after = await authGet(origin, session.token, '/email/settings');
        if (mainButtons === 0 && JSON.stringify(before.body) === JSON.stringify(after.body)) ok(`@${width}: engine off shows the banner and no buttons on the automations screen`);
        else fail(`@${width}: engine off automations buttons=${mainButtons}`);
      }
      catch (error) {
        fail(`@${width} engine off automations: ${error?.message || error}`);
      }
      await context.close();
    }
  }
}
catch (error) {
  if (error?.code === 'ERR_CANNOT_RUN') throw error;
  fail(error?.message || String(error));
  if (server) console.error(server.log.join('').slice(-800));
}
finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await stop(server.child);
  rmSync(tmp, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`${failures.length} failed`);
  process.exit(1);
}
console.log('email automations e2e passed');
process.exit(0);
