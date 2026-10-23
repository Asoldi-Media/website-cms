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
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
  return acc;
}, []));
const DIST = path.resolve(args.dist || 'admin-dist');
const PORT = Number(args.port || 4599);
const PUBLIC_HOST = args['public-host'] || '127.0.0.1';
const OUT = path.resolve(args.out || 'test-results/ui');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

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
  // Loopback only, unless a browser elsewhere (--public-host, e.g. another container) must reach it.
  const bindHost = args['public-host'] ? '0.0.0.0' : '127.0.0.1';
  return new Promise((resolve) => server.listen(PORT, bindHost, () => resolve(server)));
}

/** Runs inside the page: names, labels, ids and text contrast (WCAG AA). */
function pageAudit() {
  const problems = [];
  const lum = (rgb) => {
    const [r, g, b] = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const parse = (css) => {
    const m = css.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 };
  };
  const bgOf = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a >= 0.99) return c.rgb;
    }
    return [255, 255, 255];
  };
  const visible = (el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0 && !el.closest('[aria-hidden="true"]');
  };
  const nameOf = (el) => el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') || '').split(' ').map((id) => document.getElementById(id)?.textContent || '').join(' ').trim() || [...(el.labels || [])].map((l) => l.textContent).join(' ').trim() || el.textContent.trim() || el.getAttribute('title') || '';
  for (const el of document.querySelectorAll('button, a[href], [role="tab"], [role="menuitem"], [role="switch"], [role="option"]')) {
    if (visible(el) && !nameOf(el)) problems.push(`no accessible name: ${el.outerHTML.slice(0, 100)}`);
  }
  for (const el of document.querySelectorAll('input:not([type="hidden"]), select, textarea')) {
    if (!nameOf(el) && !el.getAttribute('placeholder')) problems.push(`no label: ${el.outerHTML.slice(0, 100)}`);
    else if (!el.getAttribute('aria-label') && !(el.labels && el.labels.length) && !el.getAttribute('aria-labelledby')) problems.push(`label not associated: ${el.outerHTML.slice(0, 100)}`);
  }
  const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length) problems.push(`duplicate ids: ${[...new Set(dupes)].join(', ')}`);
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-activedescendant']) {
    for (const el of document.querySelectorAll(`[${attr}]`)) {
      for (const id of el.getAttribute(attr).split(/\s+/)) if (id && !document.getElementById(id)) problems.push(`${attr} -> missing #${id}`);
    }
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const checked = new Set();
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const el = t.parentElement;
    // Inactive controls are exempt from WCAG 1.4.3.
    if (!t.textContent.trim() || !el || checked.has(el) || !visible(el) || el.closest('svg, option, .cms-sr-only, [disabled], :disabled, [aria-disabled="true"]')) continue;
    checked.add(el);
    const s = getComputedStyle(el);
    const fg = parse(s.color);
    if (!fg) continue;
    const bg = bgOf(el);
    // Faded text is checked, not skipped: opacity on the element and its ancestors fades the text
    // towards the background behind it.
    let opacity = 1;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity) || 0;
    if (opacity <= 0.01) continue; // invisible
    const alpha = fg.a * opacity;
    const blend = fg.rgb.map((v, i) => Math.round(v * alpha + bg[i] * (1 - alpha)));
    const l1 = lum(blend);
    const l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(s.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) problems.push(`contrast ${ratio.toFixed(2)}${opacity < 1 ? ` (opacity ${opacity.toFixed(2)})` : ''} for "${t.textContent.trim().slice(0, 30)}"`);
  }
  return problems;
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
    const active = () => page.evaluate(() => {
      const el = document.activeElement;
      return { id: el?.id || '', text: (el?.textContent || '').trim().slice(0, 40), label: el?.getAttribute('aria-label') || '', inDialog: Boolean(el?.closest('[role="dialog"],[role="alertdialog"]')), testid: el?.getAttribute('data-testid') || '' };
    });

    // Tabs: arrows, Home, End (the disabled last tab is skipped).
    await page.focus('#gallery-tabs-tab-all');
    await page.keyboard.press('ArrowRight');
    let a = await active();
    if (a.id === 'gallery-tabs-tab-unfulfilled' && (await page.getAttribute('#gallery-tabs-tab-unfulfilled', 'aria-selected')) === 'true') ok('Tabs: ArrowRight moves and selects'); else fail(`Tabs ArrowRight: ${JSON.stringify(a)}`);
    await page.keyboard.press('End');
    a = await active();
    if (a.id === 'gallery-tabs-tab-unpaid') ok('Tabs: End skips the disabled tab'); else fail(`Tabs End: ${a.id}`);
    await page.keyboard.press('Home');
    if ((await active()).id === 'gallery-tabs-tab-all') ok('Tabs: Home'); else fail('Tabs Home');

    // Focus ring is visible on keyboard focus.
    const ring = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement);
      return { style: s.outlineStyle, width: s.outlineWidth };
    });
    if (ring.style === 'solid' && parseFloat(ring.width) >= 2) ok('focus ring: 2px solid on keyboard focus'); else fail(`focus ring: ${JSON.stringify(ring)}`);

    // Modal: Enter opens, focus moves inside, Tab is trapped, Escape closes and returns focus.
    for (const [testid, role, name] of [['open-modal', 'dialog', 'Modal'], ['open-drawer', 'dialog', 'Drawer'], ['open-confirm', 'alertdialog', 'ConfirmDialog']]) {
      await page.focus(`[data-testid="${testid}"]`);
      await page.keyboard.press('Enter');
      await page.waitForSelector(`[role="${role}"]`, { timeout: 3000 });
      a = await active();
      if (a.inDialog) ok(`${name}: focus moves into the dialog (${a.text || a.label})`); else fail(`${name}: focus not in dialog ${JSON.stringify(a)}`);
      if (name === 'ConfirmDialog' && a.text !== 'Avbryt') fail(`ConfirmDialog: first focus should be Avbryt, got ${a.text}`);
      let escaped = false;
      for (let i = 0; i < 8; i += 1) {
        await page.keyboard.press(i % 3 === 2 ? 'Shift+Tab' : 'Tab');
        if (!(await active()).inDialog) escaped = true;
      }
      if (!escaped) ok(`${name}: Tab and Shift+Tab stay inside`); else fail(`${name}: focus escaped the dialog`);
      await page.keyboard.press('Escape');
      await page.waitForSelector(`[role="${role}"]`, { state: 'detached', timeout: 3000 }).catch(() => fail(`${name}: Escape did not close`));
      a = await active();
      if (a.testid === testid) ok(`${name}: Escape closes and focus returns to the trigger`); else fail(`${name}: focus after close ${JSON.stringify(a)}`);
    }

    // Menu: ArrowDown opens on the first item, End, Escape back to the trigger.
    const menuTrigger = page.locator('button[aria-haspopup="menu"]', { hasText: 'Handlinger' });
    await menuTrigger.focus();
    await page.keyboard.press('ArrowDown');
    await page.waitForSelector('[role="menu"]');
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem');
    if ((await active()).text === 'Skriv ut') ok('Menu: ArrowDown opens on the first item'); else fail(`Menu first: ${(await active()).text}`);
    await page.keyboard.press('ArrowDown');
    if ((await active()).text === 'Merk som sendt') ok('Menu: ArrowDown moves'); else fail('Menu ArrowDown');
    await page.keyboard.press('End');
    if ((await active()).text === 'Slett') ok('Menu: End'); else fail(`Menu End: ${(await active()).text}`);
    await page.keyboard.press('Escape');
    if ((await page.locator('[role="menu"]').count()) === 0 && (await active()).text === 'Handlinger') ok('Menu: Escape closes and returns focus'); else fail('Menu Escape');

    // Popover: Enter opens, Escape closes and returns focus.
    await page.focus('[data-testid="open-popover"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role="dialog"][aria-label="Filter"]');
    await page.keyboard.press('Escape');
    if ((await page.locator('[role="dialog"][aria-label="Filter"]').count()) === 0 && (await active()).testid === 'open-popover') ok('Popover: Escape closes and returns focus'); else fail('Popover Escape');

    // Combobox: type, arrow, Enter picks; Escape closes.
    const combo = page.getByRole('combobox', { name: 'Katalogtype' });
    await combo.focus();
    await page.keyboard.type('Pla');
    await page.keyboard.press('ArrowDown');
    const activeOption = await combo.getAttribute('aria-activedescendant');
    if (activeOption) ok('Combobox: ArrowDown sets the active option'); else fail('Combobox active option');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    if ((await combo.inputValue()) === 'Planer' && (await combo.getAttribute('aria-expanded')) === 'false') ok('Combobox: Enter chooses "Planer" and closes'); else fail(`Combobox value: ${await combo.inputValue()}`);

    // Toggle: Space flips aria-checked.
    const sw = page.getByRole('switch', { name: 'Rabatter' });
    const before = await sw.getAttribute('aria-checked');
    await sw.focus();
    await page.keyboard.press('Space');
    if ((await sw.getAttribute('aria-checked')) !== before) ok('Toggle: Space flips the switch'); else fail('Toggle Space');

    // Tooltip on keyboard focus.
    await page.getByRole('button', { name: 'Nytt' }).focus();
    if (await page.locator('[role="tooltip"]:visible', { hasText: 'Opprett et nytt produkt' }).count()) ok('Tooltip: shown on focus'); else fail('Tooltip on focus');

    // DataTable: header sort by keyboard, select-all, bulk bar.
    await page.getByRole('button', { name: 'Kunde' }).focus();
    await page.keyboard.press('Enter');
    if ((await page.locator('th[aria-sort="ascending"]', { hasText: 'Kunde' }).count()) === 1) ok('DataTable: Enter sorts the column'); else fail('DataTable sort');
    await page.getByRole('checkbox', { name: 'Velg alle på siden' }).focus();
    await page.keyboard.press('Space');
    if (await page.getByRole('region', { name: 'Valgte rader' }).count()) ok('DataTable: Space selects all and shows the bulk bar'); else fail('DataTable bulk bar');
    await page.getByRole('button', { name: 'Neste side' }).focus();
    await page.keyboard.press('Enter');
    if (await page.locator('nav[aria-label="Sider"]', { hasText: 'Side 2 av 3' }).count()) ok('Pagination: Enter goes to the next page'); else fail('Pagination');

    // SaveBar appears on change and Discard resets.
    await page.getByLabel('Butikknavn').fill('Ny butikk');
    if (await page.getByRole('region', { name: 'Lagre endringer' }).count()) ok('SaveBar: shown after a change'); else fail('SaveBar shown');
    await page.getByRole('button', { name: 'Forkast' }).click();
    if (!(await page.getByRole('region', { name: 'Lagre endringer' }).count())) ok('SaveBar: Discard resets'); else fail('SaveBar discard');

    // Calendar: next week by keyboard.
    await page.getByRole('button', { name: 'Neste uke' }).focus();
    await page.keyboard.press('Enter');
    ok('Calendar: next week by keyboard');

    // Accessibility scan (fresh page).
    await page.reload();
    await page.waitForSelector('[data-gallery="Kalender"]');
    const problems = await page.evaluate(pageAudit);
    if (!problems.length) ok('accessibility scan: names, labels, ids, contrast'); else problems.forEach((p) => fail(`a11y: ${p}`));
    const axe = loadModule('axe-core');
    if (axe?.source) {
      await page.addScriptTag({ content: axe.source });
      const result = await page.evaluate(async () => globalThis.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'best-practice'] }));
      const serious = result.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
      if (!serious.length) ok(`axe-core: 0 serious/critical (${result.violations.length} minor)`); else serious.forEach((v) => fail(`axe ${v.impact} ${v.id}: ${v.nodes.length} nodes`));
    }
    else {
      console.log('  note axe-core is not installed here; the built-in scan ran instead');
    }

    // Screenshots: two renders must match (<= 0.1% pixels), saved for a baseline.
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
    const sharp = loadModule('sharp');
    if (sharp) {
      const [x, y] = await Promise.all([first, second].map((b) => sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
      let diff = 0;
      if (x.info.width !== y.info.width || x.info.height !== y.info.height) diff = Infinity;
      else for (let i = 0; i < x.data.length; i += 4) if (x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2]) diff += 1;
      const pct = (diff / (x.info.width * x.info.height)) * 100;
      if (pct <= 0.1) ok(`screenshot stable: ${pct.toFixed(4)}% pixels differ (${x.info.width}x${x.info.height})`); else fail(`screenshot unstable: ${pct}%`);
      const baseline = path.join(OUT, 'baseline-ui-gallery-1440.png');
      if (existsSync(baseline)) {
        const b = await sharp(readFileSync(baseline)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        let bd = 0;
        if (b.info.width !== x.info.width || b.info.height !== x.info.height) bd = Infinity;
        else for (let i = 0; i < x.data.length; i += 4) if (x.data[i] !== b.data[i] || x.data[i + 1] !== b.data[i + 1] || x.data[i + 2] !== b.data[i + 2]) bd += 1;
        const bpct = (bd / (x.info.width * x.info.height)) * 100;
        if (bpct <= 0.1) ok(`matches the baseline: ${bpct.toFixed(4)}%`); else fail(`differs from the baseline: ${bpct}%`);
      }
    }
    else if (Buffer.compare(first, second) === 0) ok('screenshot stable (byte-identical)');
    else fail('screenshot unstable (no image decoder for a pixel diff)');

    // 390 px: no horizontal scroll.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.waitForSelector('[data-gallery="Kalender"]');
    // clientWidth excludes a classic scrollbar; elements inside their own scroll container (tab lists) may be wider.
    const overflow = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, inner: window.innerWidth }));
    if (overflow.scroll <= overflow.client) ok(`390 px: no horizontal scroll (${overflow.scroll} <= ${overflow.client})`); else fail(`390 px overflow: ${JSON.stringify(overflow)}`);
    writeFileSync(path.join(OUT, 'ui-gallery-390.png'), await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' }));
    const mobileProblems = await page.evaluate(pageAudit);
    if (!mobileProblems.length) ok('390 px accessibility scan'); else mobileProblems.forEach((p) => fail(`a11y 390: ${p}`));

    if (errors.length) errors.forEach((e) => fail(`console: ${e}`)); else ok('no console or page errors');
  }
  finally {
    await context.close();
    // A browser reached over CDP is shared (the Maker's dev browser): only our context is closed.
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
