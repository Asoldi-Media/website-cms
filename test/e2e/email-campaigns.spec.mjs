#!/usr/bin/env node
/**
 * Browser check of the campaigns screen: create, preview, test send, schedule, cancel,
 * a wording hit, and the screen hidden when email campaigns are switched off.
 *
 *   node test/e2e/email-campaigns.spec.mjs
 *
 * A dev server in local mode with one invented eligible contact. Exit 0 pass, 1 failures,
 * 2 cannot run (no built admin, no Playwright, or no axe). The built admin has to include
 * this screen; a stale admin-dist cannot show it.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AXE_TAGS } from '../../scripts/admin-smoke/axe-pending.mjs';
import { loadModule } from '../../scripts/admin-smoke/load-module.mjs';
import { loadPreset, seedPreset } from '../../scripts/cms-seed-preset.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WIDTHS = [1440, 390];
const ADDRESS = 'ase.fjord@example.invalid';
const MASKED = 'a***@example.invalid';
const IDENTITY = {
  legalName: 'Nordlys Handel AS',
  orgNumber: '999888777',
  address: 'Testveien 2, 0150 Oslo',
  email: 'post@example.invalid',
};

function cannotRun(message) {
  console.error(`cannot run: ${message}`);
  process.exit(2);
}

function startDevServer({ dataPath, hubConfig, port, localOpen }) {
  const child = spawn(process.execPath, [path.join(ROOT, 'dev-server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      CMS_DATA_PATH: dataPath,
      CMS_DEV_HUB_CONFIG: hubConfig,
      CMS_LOCAL_OPEN: localOpen,
      CMS_PUBLIC_URL: `http://127.0.0.1:${port}`,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'development',
    },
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

/** One eligible contact on the Nyheter list. Written before the server starts. */
function seedAudience(dataPath) {
  const at = '2026-06-01T12:00:00.000Z';
  const customersPath = path.join(dataPath, 'cms', 'shop', 'customers.json');
  const customers = JSON.parse(readFileSync(customersPath, 'utf8'));
  customers.push({
    id: 'cus_ase',
    email: ADDRESS,
    name: 'Åse Fjord',
    orderIds: [],
    totalSpentMinor: 0,
    sources: ['checkout'],
    consent: { marketing: { status: 'granted', at, source: 'checkout', text: 'Ja takk', textHash: 'sha256:abc' } },
    emailState: { evidence: { grade: 'checkout', at, textHash: 'sha256:abc' }, doubleOptIn: { required: false, confirmedAt: at } },
    createdAt: at,
    updatedAt: at,
  });
  writeFileSync(customersPath, JSON.stringify(customers));
  const now = new Date().toISOString();
  writeFileSync(path.join(dataPath, 'cms', 'lists.json'), `${JSON.stringify([{ id: 'list-nyheter', name: 'Nyheter', slug: 'nyheter', createdAt: now, updatedAt: now }])}\n`);
  writeFileSync(path.join(dataPath, 'cms', 'leads.json'), `${JSON.stringify([{ id: 'lead_ase', listId: 'list-nyheter', name: 'Åse Fjord', email: ADDRESS, marketingAccept: true, createdAt: now, updatedAt: now }])}\n`);
}

async function auth(origin, token, method, apiPath, body) {
  const res = await fetch(`${origin}/api/cms${apiPath}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await res.json().catch(() => ({}));
  return { status: res.status, body: payload };
}

function watchNetwork(page) {
  const failed = [];
  page.on('response', (res) => {
    if (res.status() >= 400) failed.push(`${res.status()} ${res.url()}`);
  });
  page.on('requestfailed', (req) => failed.push(`failed ${req.failure()?.errorText || 'error'} ${req.url()}`));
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

async function fillCampaign(page, name, subject) {
  await page.getByRole('button', { name: 'Ny kampanje' }).click();
  await page.getByLabel('Navn').fill(name);
  await page.getByLabel('Emne').fill(subject);
  await page.getByRole('button', { name: 'Neste', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Nyheter' }).check();
  await page.getByText('1 mottaker').waitFor({ timeout: 15000 });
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

const tmp = mkdtempSync(path.join(os.tmpdir(), 'cms-email-campaigns-'));
const dataPath = path.join(tmp, 'data');
const port = 5221;
const origin = `http://127.0.0.1:${port}`;
let server = null;

try {
  const preset = loadPreset('shop-normal');
  await seedPreset({ id: 'shop-normal', dataPath, shift: true });
  seedAudience(dataPath);
  server = startDevServer({ dataPath, hubConfig: preset.hubFile, port, localOpen: '1' });
  await waitFor(`${origin}/api/cms/config`, server);
  await new Promise((r) => setTimeout(r, 1500));

  let token = '';
  for (const width of WIDTHS) {
    const context = await browser.newContext({
      viewport: { width, height: width < 600 ? 844 : 900 },
      reducedMotion: 'reduce',
      locale: 'nb-NO',
      timezoneId: 'Europe/Oslo',
    });
    if (token) await context.addInitScript((value) => { localStorage.setItem('adminToken', value); }, token);
    const page = await context.newPage();
    const failed = watchNetwork(page);
    try {
      await openAdmin(page, origin, '/marketing/campaigns');
      token = token || await page.evaluate(() => localStorage.getItem('adminToken') || '');
      if (!token) fail(`@${width}: local-open did not sign in`);
      else if (width === WIDTHS[0]) {
        const identified = await auth(origin, token, 'PUT', '/email/settings', { identity: IDENTITY });
        if (identified.status !== 200) fail(`identity ${identified.status} ${JSON.stringify(identified.body).slice(0, 200)}`);
      }
      await page.locator('[data-campaigns-panel]').waitFor({ timeout: 20000 });
      const label = width === WIDTHS[0] ? 'Vårnyhet Æøå' : 'Sommercyhet';
      await fillCampaign(page, label, 'Tilbud til deg Æøå');
      const main = await page.locator('main').innerText();
      if (main.includes(MASKED) && !main.includes(ADDRESS)) ok(`@${width}: preview shows the masked address`);
      else fail(`@${width}: preview text did not mask the address`);
      await page.getByRole('button', { name: 'Neste', exact: true }).click();
      await page.getByLabel('Testmottaker').fill('eier@example.invalid');
      await page.getByRole('button', { name: 'Send test' }).click();
      await page.getByText('Testen er sendt.').waitFor({ timeout: 15000 });
      ok(`@${width}: test send confirmed`);
      await page.getByRole('button', { name: 'Neste', exact: true }).click();
      await page.getByLabel('Dato').fill('2027-03-15');
      await page.getByLabel('Klokkeslett').fill('10:30');
      await page.getByRole('button', { name: 'Planlegg', exact: true }).click();
      await page.getByText('Planlagt', { exact: true }).waitFor({ timeout: 15000 });
      ok(`@${width}: scheduled`);
      await page.getByRole('button', { name: 'Avbryt utsending' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Bekreft' }).click();
      await page.getByText('Avbrutt', { exact: true }).waitFor({ timeout: 15000 });
      ok(`@${width}: cancelled`);
      const axe = await axeSerious(page, AxeBuilder);
      if (axe.length === 0) ok(`@${width}: campaigns axe serious+critical 0`);
      else fail(`@${width}: campaigns axe ${axe.map((v) => v.id).join(', ')}`);
      if (width === 390) {
        const over = await overflowPx(page);
        if (over <= 1) ok('@390: campaigns no horizontal overflow');
        else fail(`@390: campaigns overflow ${over}px`);
      }
    }
    catch (error) {
      fail(`@${width}: ${error?.message || error}${await failureDetail(page, failed)}`);
    }
    await context.close();
  }

  if (token) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', locale: 'nb-NO', timezoneId: 'Europe/Oslo' });
    await context.addInitScript((value) => { localStorage.setItem('adminToken', value); }, token);
    const page = await context.newPage();
    const failed = watchNetwork(page);
    try {
      await openAdmin(page, origin, '/marketing/campaigns');
      await page.locator('[data-campaigns-panel]').waitFor({ timeout: 20000 });
      await fillCampaign(page, 'Stoppet', 'Dette kurerer alt');
      await page.getByRole('button', { name: 'Neste', exact: true }).click();
      await page.getByRole('button', { name: 'Neste', exact: true }).click();
      await page.getByRole('button', { name: 'Send nå' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Bekreft' }).click();
      await page.getByText('kurerer', { exact: true }).waitFor({ timeout: 15000 });
      const listed = await auth(origin, token, 'GET', '/email/campaigns');
      const row = (listed.body.items || []).find((item) => item.name === 'Stoppet');
      if (row?.status === 'draft' && !(await page.locator('main').innerText()).includes('eier@example.invalid')) ok('a wording hit stays a draft and shows the word');
      else fail(`wording hit status ${row?.status}`);
    }
    catch (error) {
      fail(`wording hit: ${error?.message || error}${await failureDetail(page, failed)}`);
    }

    try {
      const features = await auth(origin, token, 'GET', '/features');
      const off = await auth(origin, token, 'PUT', '/features', { rev: features.body.rev, set: { 'email.campaigns': false } });
      if (off.status !== 200) fail(`could not switch campaigns off ${off.status} ${JSON.stringify(off.body).slice(0, 180)}`);
      else {
        const calls = [];
        page.on('request', (req) => { if (req.url().includes('/email/campaigns')) calls.push(req.url()); });
        await openAdmin(page, origin, '/marketing/campaigns');
        await page.getByText('Ikke aktivert').waitFor({ timeout: 15000 });
        if (calls.length === 0) ok('campaigns off: the screen stays hidden and makes no campaigns call');
        else fail(`campaigns off: still called ${calls.join(', ')}`);
        await openAdmin(page, origin, '/marketing/email');
        await page.getByRole('button', { name: 'Lists' }).waitFor({ timeout: 15000 });
        const tab = await page.getByRole('button', { name: 'Kampanjer' }).count();
        if (tab === 0) ok('campaigns off: the email tab is hidden');
        else fail('campaigns off: the email tab is still there');
      }
    }
    catch (error) {
      fail(`campaigns off: ${error?.message || error}${await failureDetail(page, failed)}`);
    }
    await context.close();
  }
}
catch (error) {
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
console.log('email campaigns e2e passed');
process.exit(0);
