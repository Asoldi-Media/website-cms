#!/usr/bin/env node
/**
 * Font check for the service-picker wizard on every synthetic preset.
 *
 *   node scripts/wizard-font-smoke.mjs [--preset all|<id>[,<id>...]] [--port 4910] [--modules <dir>] [--shots <dir>]
 *
 * Seeds each preset with a 3-step wizard, opens the page, and compares the computed
 * font-family of the wizard question, inputs and buttons with the page's body text
 * and first button. Saves one screenshot per preset at 1440 and 390 px.
 * Exit 0 pass, 1 failures (including fewer than eight presets), 2 cannot run.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './admin-smoke/args.mjs';
import { loadModule } from './admin-smoke/load-module.mjs';
import { PRESET_IDS, listPresets, seedPreset } from './cms-seed-preset.mjs';
import { wizardSlotHtml } from '../server/wizard-runtime.js';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIDTHS = [1440, 390];
const WIZARD = {
  id: 'wz_1',
  title: 'Hva trenger du hjelp med?',
  steps: [
    { id: 's1', question: 'Hva gjelder det?', type: 'single', options: [{ id: 'o1', label: 'Klipp', next: 's2', tag: 'klipp' }, { id: 'o2', label: 'Farge', next: 's3', tag: 'farge' }] },
    { id: 's2', question: 'Hvem er timen for?', type: 'single', options: [{ id: 'o1', label: 'Voksen', next: 'final', tag: 'voksen' }, { id: 'o2', label: 'Barn', next: 'final', tag: 'barn' }] },
    { id: 's3', question: 'Beskriv ønsket kort', type: 'text', next: 'final' },
  ],
  final: { fields: ['name', 'email', 'phone', 'message'], destination: { type: 'inbox', listId: '' }, submitText: 'Send' },
};

/**
 * Font mismatches for one page. Question and input follow the body text; the wizard
 * button follows the page's first button. Each failure names the preset.
 * @param {object} sample
 * @returns {Array<{ preset: string, element: string, expected: string, actual: string }>}
 */
export function compareWizardFonts(sample = {}) {
  const preset = String(sample.preset || '');
  const failures = [];
  const check = (element, actual, expected) => {
    if (String(actual ?? '') !== String(expected ?? ''))
      failures.push({ preset, element, expected: String(expected ?? ''), actual: String(actual ?? '') });
  };
  check('question', sample.question, sample.body);
  check('input', sample.input, sample.body);
  check('button', sample.button, sample.pageButton);
  return failures;
}

/**
 * 0 when every preset passed, 1 when something failed or fewer presets were checked, 2 when the browser could not run.
 * @param {{ presetsChecked?: number, failures?: number, cannotRun?: boolean, expected?: number }} result
 * @returns {0|1|2}
 */
export function smokeExitCode({ presetsChecked = 0, failures = 0, cannotRun = false, expected = 8 } = {}) {
  if (cannotRun) return 2;
  if (Number(presetsChecked) < expected || Number(failures) > 0) return 1;
  return 0;
}

function pageHtml() {
  return `<!doctype html><html lang="nb"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wizard</title><style>
body{font-family:Georgia,"Times New Roman",serif;margin:1rem}
button.site-action{font-family:"Palatino Linotype",Palatino,serif}
input.site-field,textarea.site-field{font-family:Georgia,"Times New Roman",serif}
</style></head><body>
<p>Side tekst</p>
<button class="site-action" type="button" data-page-button>Side</button>
<input class="site-field" type="text">
${wizardSlotHtml('wz_1')}
<script>window.__CMS__={theme:{classes:{}}}</script>
<script src="/api/cms/wizard-runtime.js"></script>
</body></html>`;
}

function startDevServer({ root, dataPath, siteDir, hubConfig, port }) {
  const child = spawn(process.execPath, [path.join(root, 'dev-server.mjs')], {
    cwd: siteDir,
    env: { ...process.env, CMS_DATA_PATH: dataPath, CMS_DEV_HUB_CONFIG: hubConfig, CMS_LOCAL_OPEN: '1', PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'development' },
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
    }
    catch { /* not up yet */ }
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

function printCounts({ presetsChecked, screenshots, compared }) {
  console.log(`presets checked: ${presetsChecked}`);
  console.log(`screenshots: ${screenshots}`);
  console.log(`elements compared: ${compared}`);
}

async function runPreset(browser, id, { port, shots }) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'wizard-font-'));
  const dataPath = path.join(tmp, 'data');
  const siteDir = path.join(tmp, 'site');
  mkdirSync(path.join(siteDir, 'public'), { recursive: true });
  writeFileSync(path.join(siteDir, 'public', 'index.html'), pageHtml());
  const seeded = await seedPreset({ id, dataPath, force: true });
  writeFileSync(path.join(dataPath, 'cms', 'wizards.json'), JSON.stringify([WIZARD], null, 2));
  writeFileSync(path.join(dataPath, 'cms', 'features.json'), JSON.stringify({ rev: 1, enabled: { 'forms.wizard': true } }));
  const server = startDevServer({ root: HERE, dataPath, siteDir, hubConfig: seeded.devHubConfigPath, port });
  const failures = [];
  let compared = 0;
  let screenshots = 0;
  try {
    await waitFor(`http://127.0.0.1:${port}/`, server);
    for (const width of WIDTHS) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
      await page.waitForSelector('[data-cms-wizard-question]');
      const sample = await page.evaluate(() => {
        const font = (el) => (el ? getComputedStyle(el).fontFamily : '');
        const slot = document.querySelector('[data-cms-slot="form.wizard"]');
        return {
          body: font(document.body),
          pageButton: font(document.querySelector('[data-page-button]')),
          question: font(slot?.querySelector('[data-cms-wizard-question]')),
          input: font(slot?.querySelector('input:not([name="hp"])')),
          button: font(slot?.querySelector('button')),
        };
      });
      const found = compareWizardFonts({ preset: id, ...sample });
      compared += 3;
      failures.push(...found);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: path.join(shots, `${id}-${width}.png`) });
        screenshots += 1;
      }
      await context.close();
    }
  }
  finally {
    await stop(server.child);
    rmSync(tmp, { recursive: true, force: true });
  }
  return { failures, compared, screenshots };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const wanted = !args.preset || args.preset === 'all' || args.preset === 'true'
    ? listPresets().map((preset) => preset.id)
    : String(args.preset).split(',').map((id) => id.trim()).filter(Boolean);
  const port = Number(args.port || 4910);
  const shots = args.shots && args.shots !== 'true' ? path.resolve(args.shots) : path.join(os.tmpdir(), 'wizard-font-shots');
  const pw = loadModule('playwright') || loadModule('playwright-core');
  if (!pw) {
    console.error('Playwright is not installed here. Pass --modules <dir that holds node_modules/playwright>.');
    printCounts({ presetsChecked: 0, screenshots: 0, compared: 0 });
    process.exit(smokeExitCode({ cannotRun: true, expected: PRESET_IDS.length }));
  }
  let browser;
  let presetsChecked = 0;
  let screenshots = 0;
  let compared = 0;
  let failures = 0;
  try {
    browser = await pw.chromium.launch();
    for (const id of wanted) {
      const result = await runPreset(browser, id, { port, shots });
      presetsChecked += 1;
      screenshots += result.screenshots;
      compared += result.compared;
      failures += result.failures.length;
      for (const failure of result.failures) console.error(`${failure.preset}: ${failure.element} is ${failure.actual}, expected ${failure.expected}`);
    }
  }
  catch (error) {
    console.error(error?.message || error);
    printCounts({ presetsChecked, screenshots, compared });
    process.exit(smokeExitCode({ cannotRun: true, expected: PRESET_IDS.length }));
  }
  finally {
    await browser?.close?.().catch?.(() => {});
  }
  printCounts({ presetsChecked, screenshots, compared });
  process.exit(smokeExitCode({ presetsChecked, failures, expected: PRESET_IDS.length }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main();
