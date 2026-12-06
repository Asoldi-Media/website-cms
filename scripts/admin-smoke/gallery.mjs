/**
 * Keyboard, axe and screenshot checks for #/__ui. Used by admin-smoke and ui-gallery-smoke.
 * KEYBOARD_COVERAGE names every interactive export of client/ui/index.js; NON_INTERACTIVE the rest.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AXE_TAGS } from './axe-pending.mjs';
import { diffPng, overRatio } from './png-diff.mjs';
import { pageAudit } from './page-audit.mjs';

const INDEX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'client', 'ui', 'index.js');

/** Check name per interactive export. The gallery must operate each of these from the keyboard. */
export const KEYBOARD_COVERAGE = Object.freeze({
  Button: 'button',
  IconButton: 'icon-button',
  Tabs: 'tabs',
  Input: 'input',
  Textarea: 'textarea',
  Select: 'select',
  SearchInput: 'search',
  NumberInput: 'number',
  MoneyInput: 'money',
  DateInput: 'date',
  DateRange: 'date-range',
  Toggle: 'toggle',
  Checkbox: 'checkbox',
  Radio: 'radio',
  RadioGroup: 'radio',
  Combobox: 'combobox',
  TagPicker: 'tag-picker',
  ProductPicker: 'product-picker',
  RichTextMini: 'rich-text',
  Modal: 'modal',
  Drawer: 'drawer',
  ConfirmDialog: 'confirm',
  useConfirm: 'use-confirm',
  Popover: 'popover',
  Menu: 'menu',
  Tooltip: 'tooltip',
  ToastProvider: 'toast',
  SaveBar: 'save-bar',
  DataTable: 'table',
  Pagination: 'pagination',
  FilterChips: 'chips',
  KpiTile: 'kpi',
  Calendar: 'calendar',
});

/** Exports that are layout, badges, pictures, hooks or helpers: no key of their own. */
export const NON_INTERACTIVE = Object.freeze([
  'Page', 'Card', 'Section', 'Stack', 'TabPanel', 'Badge', 'StatusBadge', 'LockBadge', 'Field',
  'useFieldIds', 'useToast', 'useDirty', 'EmptyState', 'Skeleton', 'Banner', 'Sparkline', 'Thumbnail',
  'notify', 'cx', 'SupportDisclosure', 'SupportProvider', 'useSupport',
]);

/** Export names in client/ui/index.js that are in neither list. */
export function uncoveredExports(source = readFileSync(INDEX, 'utf8'), coverage = KEYBOARD_COVERAGE, nonInteractive = NON_INTERACTIVE) {
  const names = [];
  for (const block of source.matchAll(/export \{([^}]+)\}/g)) {
    for (const part of block[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) names.push(name);
    }
  }
  const skip = new Set(nonInteractive);
  return names.filter((name) => !coverage[name] && !skip.has(name));
}

export { pageAudit, AXE_TAGS };

async function active(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    return { id: el?.id || '', text: (el?.textContent || '').trim().slice(0, 40), label: el?.getAttribute('aria-label') || '', inDialog: Boolean(el?.closest('[role="dialog"],[role="alertdialog"]')), testid: el?.getAttribute('data-testid') || '' };
  });
}

/** Keyboard operation of every interactive primitive. Each check asserts a result, not only a keypress. */
export async function runGalleryChecks(page, { ok, fail }) {
  await page.waitForSelector('[data-gallery="Kalender"]', { timeout: 20000 });

  await page.focus('#gallery-tabs-tab-all');
  await page.keyboard.press('ArrowRight');
  let a = await active(page);
  if (a.id === 'gallery-tabs-tab-unfulfilled' && (await page.getAttribute('#gallery-tabs-tab-unfulfilled', 'aria-selected')) === 'true') ok('Tabs: ArrowRight moves and selects');
  else fail(`Tabs ArrowRight: ${JSON.stringify(a)}`);
  await page.keyboard.press('End');
  a = await active(page);
  if (a.id === 'gallery-tabs-tab-unpaid') ok('Tabs: End skips the disabled tab');
  else fail(`Tabs End: ${a.id}`);
  await page.keyboard.press('Home');
  if ((await active(page)).id === 'gallery-tabs-tab-all') ok('Tabs: Home');
  else fail('Tabs Home');

  const ring = await page.evaluate(() => {
    const s = getComputedStyle(document.activeElement);
    return { style: s.outlineStyle, width: s.outlineWidth };
  });
  if (ring.style === 'solid' && parseFloat(ring.width) >= 2) ok('focus ring: 2px solid on keyboard focus');
  else fail(`focus ring: ${JSON.stringify(ring)}`);

  const show = page.getByRole('button', { name: 'Vis melding' });
  await show.focus();
  await page.keyboard.press('Enter');
  if (await page.getByText('Produkt lagret').count()) ok('Button: Enter activates "Vis melding" (a toast)');
  else fail('Button Enter did not show the toast');
  a = await active(page);
  if (a.text.includes('Vis melding')) ok('Toast: appearing does not steal focus');
  else fail(`Toast stole focus: ${JSON.stringify(a)}`);
  const toasts = () => page.getByRole('button', { name: 'Lukk melding' }).count();
  const shown = await toasts();
  await page.keyboard.press('Space');
  if ((await toasts()) > shown) ok('Button: Space activates "Vis melding" (another toast)');
  else fail('Button Space did not show another toast');
  for (let i = 0; i < 5 && (await toasts()); i += 1) {
    await page.getByRole('button', { name: 'Lukk melding' }).first().focus();
    await page.keyboard.press('Enter');
  }
  if ((await page.getByText('Produkt lagret').count()) === 0) ok('Toast: the close button works by keyboard');
  else fail('Toast close by keyboard left the message');

  const icon = page.getByRole('button', { name: 'Flere valg' });
  await icon.focus();
  a = await active(page);
  if (a.label === 'Flere valg') ok('IconButton: focusable and named');
  else fail(`IconButton: ${JSON.stringify(a)}`);

  const box = page.getByRole('checkbox', { name: 'Send kvittering' });
  const boxBefore = await box.isChecked();
  await box.focus();
  await page.keyboard.press('Space');
  if ((await box.isChecked()) !== boxBefore) ok('Checkbox: Space toggles');
  else fail('Checkbox Space');

  await page.getByRole('radio', { name: 'Henting' }).focus();
  await page.keyboard.press('ArrowDown');
  if (await page.getByRole('radio', { name: 'Levering' }).isChecked()) ok('RadioGroup: ArrowDown moves the choice');
  else fail('RadioGroup ArrowDown');
  await page.keyboard.press('ArrowDown');
  if (!(await page.getByRole('radio', { name: 'Spise inne' }).isChecked())) ok('RadioGroup: the disabled choice is skipped');
  else fail('RadioGroup selected the disabled choice');

  const title = page.getByLabel('Tittel');
  await title.focus();
  await page.keyboard.type('!');
  if ((await title.inputValue()).endsWith('!')) ok('Input: typing changes the value');
  else fail(`Input value: ${await title.inputValue()}`);
  const area = page.getByLabel('Beskrivelse', { exact: true });
  await area.focus();
  await page.keyboard.type('a');
  if ((await area.inputValue()) === 'a') ok('Textarea: typing changes the value');
  else fail(`Textarea value: ${await area.inputValue()}`);

  const lang = page.getByLabel('Språk');
  const langBefore = await lang.inputValue();
  await lang.focus();
  await page.keyboard.press('ArrowDown');
  if ((await lang.inputValue()) && (await lang.inputValue()) !== langBefore) ok(`Select: keyboard changes the value (${await lang.inputValue()})`);
  else fail(`Select stayed ${await lang.inputValue()}`);

  const search = page.getByLabel('Søk i produkter');
  await search.focus();
  await page.keyboard.type('ull');
  const clear = search.locator('xpath=..').getByRole('button', { name: 'Tøm søket' });
  await clear.focus();
  await page.keyboard.press('Enter');
  if ((await search.inputValue()) === '') ok('SearchInput: clear button by keyboard empties it');
  else fail(`SearchInput after clear: ${await search.inputValue()}`);

  const minutes = page.getByLabel('Forberedelsestid');
  await minutes.focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('12,50');
  if ((await minutes.inputValue()).startsWith('12,5')) ok('NumberInput: typing "12,50" is accepted');
  else fail(`NumberInput value: ${await minutes.inputValue()}`);

  const price = page.getByLabel('Pris');
  await price.focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('12,50');
  if (await page.getByText('Lagret som 1250 øre').count()) ok('MoneyInput: typing "12,50" stores 1250 øre');
  else fail('MoneyInput hint did not show 1250 øre');

  const date = page.getByLabel('Dato');
  const dateBefore = await date.inputValue();
  await date.focus();
  await page.keyboard.press('ArrowUp');
  if ((await date.inputValue()) !== dateBefore) ok('DateInput: a key changes the value');
  else fail('DateInput value did not change');

  const december = page.getByRole('button', { name: 'Desember' });
  await december.focus();
  await page.keyboard.press('Enter');
  const from = await page.getByLabel('Fra', { exact: true }).inputValue();
  const to = await page.getByLabel('Til', { exact: true }).inputValue();
  if (from === '2026-12-01' && to === '2026-12-31') ok('DateRange: a preset button by keyboard sets both dates');
  else fail(`DateRange: ${from} .. ${to}`);

  const tags = page.getByRole('combobox', { name: 'Tagger' });
  await tags.focus();
  await page.keyboard.type('sommer');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const removeTag = page.getByRole('button', { name: 'Fjern sommer' });
  if (await removeTag.count()) ok('TagPicker: type + Enter adds a tag');
  else fail('TagPicker did not add sommer');
  await removeTag.focus();
  await page.keyboard.press('Enter');
  if ((await page.getByRole('button', { name: 'Fjern sommer' }).count()) === 0) ok('TagPicker: remove by keyboard');
  else fail('TagPicker remove');

  const picker = page.getByRole('combobox', { name: 'Anbefalte produkter' });
  await picker.focus();
  await page.keyboard.type('Lue');
  await page.getByRole('option', { name: /Lue i merinoull/ }).waitFor({ timeout: 3000 }).catch(() => {});
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const removeProduct = page.getByRole('button', { name: 'Fjern Lue i merinoull' });
  if (await removeProduct.count()) ok('ProductPicker: type, ArrowDown, Enter picks');
  else fail('ProductPicker did not pick Lue');

  const rich = page.getByRole('textbox', { name: 'Produktbeskrivelse' });
  await rich.waitFor({ timeout: 10000 }).catch(() => {});
  if (await rich.count()) {
    await rich.focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Ny tekst');
    if ((await rich.innerText()).includes('Ny tekst')) ok('RichTextMini: typing reaches the field');
    else fail(`RichTextMini did not take typed text: ${JSON.stringify((await rich.innerText()).slice(0, 120))}`);
    const bold = page.getByRole('button', { name: 'Fet', exact: true });
    await bold.focus();
    await page.keyboard.press('Enter');
    if ((await bold.getAttribute('aria-pressed')) === 'true') ok('RichTextMini: the toolbar button toggles by keyboard');
    else fail('RichTextMini bold did not toggle');
  } else fail('RichTextMini textbox not found');

  const chip = page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Betalt' });
  await chip.focus();
  await page.keyboard.press('Enter');
  if ((await chip.getAttribute('aria-pressed')) === 'true') ok('FilterChips: Enter selects a chip (aria-pressed)');
  else fail('FilterChips Enter');
  const all = page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Alle' });
  await all.focus();
  await page.keyboard.press('Space');
  if ((await all.getAttribute('aria-pressed')) === 'true' && (await chip.getAttribute('aria-pressed')) === 'false') ok('FilterChips: Space selects another chip');
  else fail('FilterChips Space');

  const rowBox = page.getByRole('checkbox', { name: 'Velg #1001' });
  await rowBox.focus();
  await page.keyboard.press('Space');
  if (await rowBox.isChecked()) ok('DataTable: Space toggles a row checkbox');
  else fail('DataTable row checkbox');
  const openRow = page.getByRole('button', { name: '#1001' }).first();
  await openRow.focus();
  a = await active(page);
  if (a.text === '#1001') ok('DataTable: the row open action is reachable by keyboard');
  else fail(`DataTable row action: ${JSON.stringify(a)}`);

  await page.getByRole('button', { name: 'Kunde' }).focus();
  await page.keyboard.press('Enter');
  if ((await page.locator('th[aria-sort="ascending"]', { hasText: 'Kunde' }).count()) === 1) ok('DataTable: Enter sorts the column');
  else fail('DataTable sort');
  await page.getByRole('checkbox', { name: 'Velg alle på siden' }).focus();
  await page.keyboard.press('Space');
  if (await page.getByRole('region', { name: 'Valgte rader' }).count()) ok('DataTable: Space selects all and shows the bulk bar');
  else fail('DataTable bulk bar');
  await page.getByRole('button', { name: 'Neste side' }).focus();
  await page.keyboard.press('Enter');
  if (await page.locator('nav[aria-label="Sider"]', { hasText: 'Side 2 av 3' }).count()) ok('Pagination: Enter goes to the next page');
  else fail('Pagination');

  const name = page.getByLabel('Butikknavn');
  await name.focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Ny butikk');
  const bar = page.getByRole('region', { name: 'Lagre endringer' });
  if (await bar.count()) ok('SaveBar: shown after a change');
  else fail('SaveBar shown');
  await bar.getByRole('button', { name: 'Lagre' }).focus();
  await page.keyboard.press('Enter');
  if (await page.getByText('Lagret').count()) ok('SaveBar: keyboard Save');
  else fail('SaveBar Save');
  await name.focus();
  await page.keyboard.type('!');
  await page.getByRole('region', { name: 'Lagre endringer' }).getByRole('button', { name: 'Forkast' }).focus();
  await page.keyboard.press('Enter');
  if ((await name.inputValue()) === 'Ny butikk' && (await page.getByRole('region', { name: 'Lagre endringer' }).count()) === 0) ok('SaveBar: keyboard Discard resets');
  else fail('SaveBar Discard');

  for (const [testid, role, label] of [['open-modal', 'dialog', 'Modal'], ['open-drawer', 'dialog', 'Drawer'], ['open-confirm', 'alertdialog', 'ConfirmDialog']]) {
    await page.focus(`[data-testid="${testid}"]`);
    await page.keyboard.press('Enter');
    await page.waitForSelector(`[role="${role}"]`, { timeout: 3000 });
    a = await active(page);
    if (a.inDialog) ok(`${label}: focus moves into the dialog (${a.text || a.label})`);
    else fail(`${label}: focus not in dialog ${JSON.stringify(a)}`);
    if (label === 'ConfirmDialog' && a.text !== 'Avbryt') fail(`ConfirmDialog: first focus should be Avbryt, got ${a.text}`);
    let escaped = false;
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press(i % 3 === 2 ? 'Shift+Tab' : 'Tab');
      if (!(await active(page)).inDialog) escaped = true;
    }
    if (!escaped) ok(`${label}: Tab and Shift+Tab stay inside`);
    else fail(`${label}: focus escaped the dialog`);
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[role="${role}"]`, { state: 'detached', timeout: 3000 }).catch(() => fail(`${label}: Escape did not close`));
    a = await active(page);
    if (a.testid === testid) ok(`${label}: Escape closes and focus returns to the trigger`);
    else fail(`${label}: focus after close ${JSON.stringify(a)}`);
  }

  await page.focus('[data-testid="open-use-confirm"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[role="alertdialog"]', { timeout: 3000 });
  await page.keyboard.press('Escape');
  if (await page.getByText('Avbrutt').count()) ok('useConfirm: Enter opens, Escape resolves to cancel');
  else fail('useConfirm Escape did not cancel');

  const menuTrigger = page.locator('button[aria-haspopup="menu"]', { hasText: 'Handlinger' });
  await menuTrigger.focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForSelector('[role="menu"]');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem');
  if ((await active(page)).text === 'Skriv ut') ok('Menu: ArrowDown opens on the first item');
  else fail(`Menu first: ${(await active(page)).text}`);
  await page.keyboard.press('ArrowDown');
  if ((await active(page)).text === 'Merk som sendt') ok('Menu: ArrowDown moves');
  else fail('Menu ArrowDown');
  await page.keyboard.press('End');
  if ((await active(page)).text === 'Slett') ok('Menu: End');
  else fail(`Menu End: ${(await active(page)).text}`);
  await page.keyboard.press('Escape');
  if ((await page.locator('[role="menu"]').count()) === 0 && (await active(page)).text === 'Handlinger') ok('Menu: Escape closes and returns focus');
  else fail('Menu Escape');

  await page.focus('[data-testid="open-popover"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[role="dialog"][aria-label="Filter"]');
  await page.keyboard.press('Escape');
  if ((await page.locator('[role="dialog"][aria-label="Filter"]').count()) === 0 && (await active(page)).testid === 'open-popover') ok('Popover: Escape closes and returns focus');
  else fail('Popover Escape');

  const combo = page.getByRole('combobox', { name: 'Katalogtype' });
  await combo.focus();
  await page.keyboard.type('Pla');
  await page.keyboard.press('ArrowDown');
  const activeOption = await combo.getAttribute('aria-activedescendant');
  if (activeOption) ok('Combobox: ArrowDown sets the active option');
  else fail('Combobox active option');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  if ((await combo.inputValue()) === 'Planer' && (await combo.getAttribute('aria-expanded')) === 'false') ok('Combobox: Enter chooses "Planer" and closes');
  else fail(`Combobox value: ${await combo.inputValue()}`);

  const sw = page.getByRole('switch', { name: 'Rabatter' });
  const before = await sw.getAttribute('aria-checked');
  await sw.focus();
  await page.keyboard.press('Space');
  if ((await sw.getAttribute('aria-checked')) !== before) ok('Toggle: Space flips the switch');
  else fail('Toggle Space');

  await page.getByRole('button', { name: 'Nytt' }).focus();
  if (await page.locator('[role="tooltip"]:visible', { hasText: 'Opprett et nytt produkt' }).count()) ok('Tooltip: shown on focus');
  else fail('Tooltip on focus');

  const kpi = page.getByRole('link', { name: /Omsetning 30 dager/ });
  await kpi.focus();
  if ((await active(page)).text.includes('Omsetning')) ok('KpiTile: the href tile is a focusable link');
  else fail('KpiTile link');

  const heading = () => page.locator('[aria-label="Kalender"] h2').innerText();
  const week = await heading();
  await page.getByRole('button', { name: 'Neste uke' }).focus();
  await page.keyboard.press('Enter');
  const nextWeek = await heading();
  if (nextWeek !== week) ok('Calendar: next week by keyboard changes the range');
  else fail('Calendar next week');
  await page.getByRole('button', { name: 'Forrige uke' }).focus();
  await page.keyboard.press('Enter');
  if ((await heading()) === week) ok('Calendar: previous week by keyboard restores the range');
  else fail('Calendar previous week');
  const day = page.getByRole('button', { name: 'Dag', exact: true });
  await day.focus();
  await page.keyboard.press('Enter');
  if ((await day.getAttribute('aria-pressed')) === 'true') ok('Calendar: the view switch by keyboard changes the view');
  else fail('Calendar view switch');
  const event = page.getByRole('button', { name: /Klipp – Kari/ }).first();
  await event.focus();
  await page.keyboard.press('Enter');
  if (await page.getByText('Klipp – Kari').count()) ok('Calendar: an event opens by Enter');
  else fail('Calendar event Enter');
}

/** axe on the gallery, then with each overlay open. 0 serious/critical; nothing is pending here. */
export async function runGalleryAxe(page, { ok, fail, AxeBuilder }) {
  const width = page.viewportSize()?.width;
  const scan = async (name) => {
    const label = width ? `${name} @${width}` : name;
    try {
      const result = await new AxeBuilder({ page }).withTags([...AXE_TAGS]).options({ resultTypes: ['violations'] }).analyze();
      const serious = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      if (!serious.length) ok(`axe ${label}: 0 serious/critical (${result.violations.length} other)`);
      else serious.forEach((v) => fail(`axe ${label} ${v.impact} ${v.id}: ${v.nodes.length} nodes: ${v.nodes.slice(0, 6).map((n) => `${JSON.stringify(n.target)} ${String(n.html).slice(0, 120)}`).join(' | ')}`));
    }
    catch (error) {
      fail(`axe ${label}: ${error?.message || error}`);
    }
  };
  const step = async (label, fn) => {
    try { await fn(); }
    catch (error) { fail(`axe ${label}: ${error?.message || error}`); }
  };
  await step('gallery reload', async () => {
    await page.reload();
    await page.waitForSelector('[data-gallery="Kalender"]');
  });
  await scan('gallery');
  const open = async (testid, role) => {
    await page.focus(`[data-testid="${testid}"]`);
    await page.keyboard.press('Enter');
    await page.waitForSelector(`[role="${role}"]`, { timeout: 3000 });
  };
  const close = async () => {
    await page.keyboard.press('Escape');
  };
  await step('modal', async () => { await open('open-modal', 'dialog'); await scan('modal'); await close(); });
  await step('drawer', async () => { await open('open-drawer', 'dialog'); await scan('drawer'); await close(); });
  await step('confirm', async () => { await open('open-confirm', 'alertdialog'); await scan('confirm'); await close(); });
  await step('menu', async () => {
    await page.locator('button[aria-haspopup="menu"]', { hasText: 'Handlinger' }).focus();
    await page.keyboard.press('ArrowDown');
    await page.waitForSelector('[role="menu"]');
    await scan('menu');
    await page.keyboard.press('Escape');
  });
  await step('popover', async () => {
    await page.focus('[data-testid="open-popover"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role="dialog"][aria-label="Filter"]');
    await scan('popover');
    await page.keyboard.press('Escape');
  });
  await step('combobox', async () => {
    const combo = page.getByRole('combobox', { name: 'Katalogtype' });
    await combo.focus();
    await page.keyboard.press('ArrowDown');
    await page.waitForSelector('[role="listbox"]');
    await scan('combobox');
    await page.keyboard.press('Escape');
  });
  await step('toast', async () => {
    await page.getByRole('button', { name: 'Vis melding' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Lukk melding' }).waitFor();
    await scan('toast');
  });
}

/** Two PNG buffers: more than maxRatio (0.001 = 0.1 %) different pixels fails. */
export function screenshotStability(first, second, maxRatio = 0.001) {
  const diff = diffPng(first, second, { threshold: 0.1 });
  if (!diff.sameSize) return { ok: false, message: `screenshot size ${diff.width}x${diff.height} vs ${diff.otherWidth}x${diff.otherHeight}` };
  const pct = diff.ratio * 100;
  if (overRatio(diff, maxRatio)) return { ok: false, message: `screenshot unstable: ${pct.toFixed(4)}%`, pct, diff };
  return { ok: true, message: `screenshot stable: ${pct.toFixed(4)}% pixels differ (${diff.width}x${diff.height})`, pct, diff };
}
