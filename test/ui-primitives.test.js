import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { loadUi } from './_jsx.js';
import { contrastRatio } from '../client/ui/color.js';

const ui = await loadUi();
const { h, renderToStaticMarkup: render } = ui;
const UI_DIR = new URL('../client/ui/', import.meta.url);
const read = (name) => readFileSync(new URL(name, UI_DIR), 'utf8');
const noop = () => {};

/** Minimal tag/attribute scan of static markup (React output is well formed). */
function tags(html, name) {
  const out = [];
  const re = new RegExp(`<${name}(\\s[^>]*)?>`, 'g');
  for (const m of html.matchAll(re)) {
    const attrs = {};
    for (const a of (m[1] || '').matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
    out.push({ attrs, index: m.index });
  }
  return out;
}

function textOf(fragment) {
  return fragment.replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, 'x').trim();
}

/** Accessibility checks on markup: names, labels, unique ids and valid references. */
function audit(html) {
  const problems = [];
  const ids = tags(html, '[a-zA-Z][a-zA-Z0-9]*').map((t) => t.attrs.id).filter(Boolean);
  const idSet = new Set(ids);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length) problems.push(`duplicate ids: ${[...new Set(dupes)].join(', ')}`);
  for (const m of html.matchAll(/<button(\s[^>]*)?>([\s\S]*?)<\/button>/g)) {
    const attrs = m[1] || '';
    if (!/aria-label="[^"]+"/.test(attrs) && !/aria-labelledby=/.test(attrs) && !textOf(m[2]) && !/<label[^>]+for="/.test(html.slice(0, 0))) {
      const id = /id="([^"]+)"/.exec(attrs)?.[1];
      if (!id || !html.includes(`for="${id}"`)) problems.push(`button without a name: ${attrs.slice(0, 80)}`);
    }
  }
  for (const tag of ['input', 'select', 'textarea']) {
    for (const t of tags(html, tag)) {
      if (t.attrs.type === 'hidden') continue;
      const named = t.attrs['aria-label'] || t.attrs['aria-labelledby'] || (t.attrs.id && html.includes(`for="${t.attrs.id}"`));
      if (!named) problems.push(`${tag} without a label: ${JSON.stringify(t.attrs).slice(0, 120)}`);
    }
  }
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-activedescendant']) {
    for (const m of html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))) {
      for (const ref of m[1].split(/\s+/)) if (!idSet.has(ref)) problems.push(`${attr} points at a missing id ${ref}`);
    }
  }
  for (const t of tags(html, 'img')) if (!('alt' in t.attrs)) problems.push('img without alt');
  for (const t of tags(html, 'svg')) {
    if (t.attrs.role === 'img' && !t.attrs['aria-label']) problems.push('svg role=img without a label');
    if (!t.attrs.role && t.attrs['aria-hidden'] !== 'true') problems.push('decorative svg not hidden');
  }
  for (const t of tags(html, '[a-z]+')) {
    if (t.attrs.role === 'tab' && !html.slice(0, t.index).includes('role="tablist"')) problems.push('tab outside a tablist');
  }
  if (/\bdefaultValue=|defaultvalue=/i.test(html)) problems.push('uncontrolled input');
  return problems;
}

const PRIMITIVES = [
  'Button', 'IconButton', 'Page', 'Card', 'Section', 'Stack', 'Tabs', 'DataTable', 'Badge', 'StatusBadge', 'Field', 'Input',
  'Textarea', 'Select', 'Combobox', 'TagPicker', 'ProductPicker', 'Toggle', 'Checkbox', 'Radio', 'MoneyInput', 'NumberInput',
  'DateInput', 'DateRange', 'Drawer', 'Modal', 'ConfirmDialog', 'ToastProvider', 'useToast', 'SaveBar', 'useDirty', 'EmptyState',
  'Skeleton', 'Banner', 'Popover', 'Menu', 'Tooltip', 'Pagination', 'FilterChips', 'SearchInput', 'KpiTile', 'Sparkline',
  'LockBadge', 'Thumbnail', 'Calendar',
];

test('every primitive listed in the plan is exported from client/ui', () => {
  for (const name of PRIMITIVES) {
    const value = ui[name];
    // Function components, or forwardRef objects (Button, IconButton, Input).
    assert.ok(typeof value === 'function' || Boolean(value?.$$typeof), `${name} is exported`);
  }
});

test('tokens: text and tone pairs reach 4.5:1, input edges and the focus ring 3:1', () => {
  const css = read('tokens.css');
  const vars = Object.fromEntries([...css.matchAll(/--cms-([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
  const surfaces = ['bg', 'surface', 'surface-2'];
  for (const fg of ['text', 'muted', 'accent-strong', 'danger-text', 'success-text', 'info-text', 'warning-text', 'neutral-text']) {
    for (const bg of surfaces) assert.ok(contrastRatio(vars[fg], vars[bg]) >= 4.5, `${fg} on ${bg}: ${contrastRatio(vars[fg], vars[bg]).toFixed(2)}`);
  }
  assert.ok(contrastRatio(vars['accent-contrast'], vars['accent-strong']) >= 4.5, 'button text on the strong accent');
  assert.ok(contrastRatio(vars['accent-contrast'], vars['danger-text']) >= 4.5, 'button text on danger');
  for (const tone of ['success', 'warning', 'danger', 'info', 'neutral', 'accent']) {
    assert.ok(contrastRatio(vars[`${tone}-text`], vars[`${tone}-soft`]) >= 4.5, `${tone} badge text`);
  }
  assert.ok(contrastRatio(vars['surface'], vars.text) >= 4.5, 'save bar (light text on dark)');
  for (const bg of surfaces) {
    assert.ok(contrastRatio(vars['border-strong'], bg === 'bg' ? vars.surface : vars[bg]) >= 3, `input edge on ${bg}`);
    assert.ok(contrastRatio(vars.focus, vars[bg]) >= 3, `focus ring on ${bg}`);
  }
  assert.match(css, /prefers-reduced-motion/);
});

test('client/ui uses tokens only: no hex colour classes, no uncontrolled inputs, no alert/confirm', () => {
  for (const name of readdirSync(UI_DIR)) {
    if (!/\.(jsx?|css)$/.test(name) || name === 'tokens.css' || name === 'color.js') continue;
    // Code only: comments may name what the primitives replace (alert, confirm, defaultValue).
    const src = read(name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    // Hex colours as Tailwind arbitrary classes (bg-[#fff]) or inline style values.
    assert.ok(!/\[#[0-9a-fA-F]{3,8}\]|(?:color|background|border|fill|stroke)[a-zA-Z]*:\s*['"]#[0-9a-fA-F]{3,8}/.test(src), `${name} has a hex colour`);
    assert.ok(!/\bdefault(Value|Checked)\b/.test(src), `${name} uses an uncontrolled input`);
    assert.ok(!/\b(window\.)?(alert|confirm)\(/.test(src.replace(/useConfirm\(|confirm\(\{|await confirm\(/g, '')), `${name} calls alert/confirm`);
    assert.ok(!/\bfetch\(/.test(src), `${name} calls fetch (use client/api.js)`);
  }
  const tailwind = readFileSync(new URL('../tailwind.config.js', import.meta.url), 'utf8');
  for (const token of ['surface', 'muted', 'subtle', 'accent', 'canvas']) assert.match(tailwind, new RegExp(`\\b${token}\\b`));
});

test('buttons: type=button by default, icon buttons always named, loading is busy', () => {
  assert.match(render(h(ui.Button, null, 'Lagre')), /^<button type="button"/);
  assert.match(render(h(ui.Button, { type: 'submit', variant: 'primary' }, 'Lagre')), /type="submit"[^>]*class="[^"]*bg-accent-strong text-accent-contrast/);
  const loading = render(h(ui.Button, { loading: true }, 'Lagrer'));
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /animate-spin/);
  const icon = render(h(ui.IconButton, { label: 'Slett', icon: ui.Thumbnail }));
  assert.match(icon, /aria-label="Slett"/);
  assert.match(render(h(ui.IconButton, { label: 'Fet', pressed: true })), /aria-pressed="true"/);
});

test('fields: label, hint and error are wired by id; values are controlled', () => {
  const html = render(h(ui.Input, { label: 'E-post', value: 'a@b.no', onChange: noop, hint: 'Vi svarer hit', error: 'Ugyldig', required: true, id: 'email' }));
  assert.match(html, /<label for="email"/);
  assert.match(html, /id="email"[^>]*aria-describedby="email-hint email-error"[^>]*aria-invalid="true"[^>]*required=""/);
  assert.match(html, /value="a@b.no"/);
  assert.match(html, /role="alert">Ugyldig/);
  assert.match(render(h(ui.Input, { label: 'Tomt', value: undefined, onChange: noop })), /value=""/, 'never uncontrolled');
  assert.match(render(h(ui.MoneyInput, { label: 'Pris', valueMinor: 149950, onChange: noop })), /inputMode="decimal" value="1\u00a0499,50"/);
  assert.match(render(h(ui.MoneyInput, { label: 'Pris', valueMinor: null, onChange: noop })), /value=""/);
  assert.match(render(h(ui.NumberInput, { label: 'Min', value: 1.5, onChange: noop })), /value="1,5"/);
  const select = render(h(ui.Select, { label: 'Språk', value: 'en', onChange: noop, placeholder: 'Velg', options: [{ value: 'nb', label: 'Norsk' }, { value: 'en', label: 'Engelsk' }] }));
  assert.match(select, /<option value="">Velg<\/option><option value="nb">Norsk<\/option><option value="en" selected="">Engelsk/);
  const search = render(h(ui.SearchInput, { label: 'Søk i ordrer', value: 'kari', onChange: noop }));
  assert.match(search, /role="search"/);
  assert.match(search, /aria-label="Tøm søket"/);
  const range = render(h(ui.DateRange, { label: 'Periode', value: { from: '2026-11-10', to: '2026-11-01' }, onChange: noop }));
  assert.match(range, /<legend[^>]*>Periode<\/legend>/);
  assert.match(range, /Sluttdatoen kan ikke være før startdatoen/);
  for (const part of [html, select, search, range]) assert.deepEqual(audit(part), []);
});

test('choices: switch, mixed checkbox and radio group semantics', () => {
  const toggle = render(h(ui.Toggle, { label: 'Rabatter', checked: true, onChange: noop, hint: 'I kassen' }));
  assert.match(toggle, /role="switch" aria-checked="true"/);
  assert.match(render(h(ui.Toggle, { label: 'Av', checked: false, onChange: noop })), /aria-checked="false"/);
  assert.match(render(h(ui.Checkbox, { label: 'Alle', checked: false, indeterminate: true, onChange: noop })), /aria-checked="mixed"/);
  const radios = render(h(ui.RadioGroup, { label: 'Levering', name: 'd', value: 'b', onChange: noop, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }));
  assert.match(radios, /role="radiogroup" aria-label="Levering"/);
  assert.equal((radios.match(/type="radio"/g) || []).length, 2);
  assert.match(radios, /checked="" value="b"/);
  for (const part of [toggle, radios]) assert.deepEqual(audit(part), []);
});

test('tabs, combobox and menu expose their ARIA state', () => {
  const tabs = render(h(ui.Tabs, { label: 'Filter', idBase: 't', value: 'b', onChange: noop, tabs: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', count: 3 }] }));
  assert.match(tabs, /role="tablist" aria-label="Filter"/);
  assert.match(tabs, /id="t-tab-a" aria-selected="false" tabindex="-1"/);
  assert.match(tabs, /id="t-tab-b" aria-selected="true" aria-controls="t-panel-b" tabindex="0"/);
  const panel = render(h(ui.TabPanel, { idBase: 't', id: 'b' }, 'x'));
  assert.match(panel, /role="tabpanel" id="t-panel-b" aria-labelledby="t-tab-b"/);
  assert.deepEqual(audit(tabs + panel), [], 'one render: the selected tab points at its panel');
  const combo = render(h(ui.Combobox, { label: 'Type', value: 'menu', onChange: noop, options: [{ value: 'menu', label: 'Meny' }] }));
  assert.match(combo, /role="combobox" aria-autocomplete="list" aria-expanded="false"/);
  assert.ok(!/aria-controls=/.test(combo), 'a closed combobox does not point at its (absent) list');
  assert.match(combo, /value="Meny"/, 'shows the label of the chosen value');
  const tagsHtml = render(h(ui.TagPicker, { label: 'Tagger', value: ['ull', 'vinter'], onChange: noop }));
  assert.match(tagsHtml, /aria-label="Fjern ull"/);
  const menu = render(h(ui.Menu, { label: 'Handlinger', items: [{ id: 'a', label: 'A', onSelect: noop }] }));
  assert.match(menu, /aria-haspopup="menu" aria-expanded="false"/);
});

test('overlays: dialogs are modal, labelled and closable; ConfirmDialog is an alertdialog', () => {
  assert.equal(render(h(ui.Modal, { open: false, title: 'X', onClose: noop })), '', 'closed overlays render nothing');
  const modal = render(h(ui.Modal, { open: true, title: 'Rediger', onClose: noop, description: 'Endre navn', footer: h(ui.Button, null, 'Lagre') }, h(ui.Input, { label: 'Navn', value: 'x', onChange: noop })));
  assert.match(modal, /role="dialog" aria-modal="true" aria-labelledby="([^"]+)" aria-describedby="([^"]+)"/);
  assert.match(modal, /aria-label="Lukk"/);
  const drawer = render(h(ui.Drawer, { open: true, title: 'Ordre', onClose: noop }, 'x'));
  assert.match(drawer, /role="dialog" aria-modal="true"/);
  const confirm = render(h(ui.ConfirmDialog, { open: true, title: 'Slette?', message: 'Kan ikke angres', tone: 'danger', onConfirm: noop, onCancel: noop }));
  assert.match(confirm, /role="alertdialog"/);
  assert.match(confirm, /data-autofocus="true"[^>]*>Avbryt/, 'Cancel gets focus first');
  assert.match(confirm, /bg-danger-text[^>]*>Bekreft/);
  const tooltip = render(h(ui.Tooltip, { text: 'Hjelp' }, h('button', { type: 'button' }, 'Nytt')));
  assert.match(tooltip, /aria-describedby="([^"]+)"[\s\S]*role="tooltip"/);
  for (const part of [modal, drawer, confirm, tooltip]) assert.deepEqual(audit(part), []);
});

test('feedback, KPI and media primitives', () => {
  assert.match(render(h(ui.Skeleton, { lines: 2 })), /role="status" aria-busy="true" aria-label="Laster"/);
  assert.match(render(h(ui.Banner, { tone: 'danger', title: 'Feil' })), /^<div role="alert"/);
  assert.match(render(h(ui.Banner, { tone: 'info', title: 'Info' })), /^<div role="status"/);
  assert.match(render(h(ui.EmptyState, { title: 'Ingen ordrer', text: 'Kommer her' })), /<h2[^>]*>Ingen ordrer<\/h2>/);
  const status = render(h(ui.StatusBadge, { status: 'partially_refunded', map: { partially_refunded: { label: 'Delvis refundert', tone: 'warning' } } }));
  assert.match(status, />Delvis refundert</);
  assert.ok(!/>partially_refunded</.test(status), 'raw enum is never shown');
  assert.match(render(h(ui.StatusBadge, { status: 'nope', map: {} })), />Ukjent</);
  assert.match(render(h(ui.Sparkline, { values: [1, 2, 3], label: 'Salg' })), /role="img" aria-label="Salg"[\s\S]*<polyline points="2.0,26.0 48.0,14.0 94.0,2.0"/);
  assert.match(render(h(ui.KpiTile, { label: 'Besøk', value: '1 904', href: '#/analytics' })), /^<a href="#\/analytics"/);
  assert.match(render(h(ui.Thumbnail, { alt: 'Genser' })), /role="img" aria-label="Genser"/);
  assert.match(render(h(ui.Thumbnail, { src: '/a.png', alt: '' })), /<img src="\/a.png" alt=""/);
  assert.match(render(h(ui.LockBadge, { text: 'Inkludert i Tier 3' })), /Inkludert i Tier 3/);
  assert.equal(render(h(ui.SaveBar, { dirty: false, onSave: noop, onDiscard: noop })), '', 'no bar without changes');
  assert.match(render(h(ui.SaveBar, { dirty: true, onSave: noop, onDiscard: noop })), /role="region" aria-label="Lagre endringer"[\s\S]*Forkast[\s\S]*Lagre/);
});

test('DataTable: caption, sortable headers, bulk bar, card layout and pagination', () => {
  const rows = [{ id: 'o1', number: '#1001', customer: 'Kari', status: 'paid' }, { id: 'o2', number: '#1002', customer: 'Ola', status: 'pending' }];
  const columns = [{ key: 'number', label: 'Ordre', sortable: true, primary: true }, { key: 'customer', label: 'Kunde', sortable: true }, { key: 'status', label: 'Status', hideOnMobile: true }];
  const html = render(h(ui.DataTable, {
    label: 'Ordrer', columns, rows, sort: { key: 'customer', dir: 'desc' }, onSortChange: noop, selectable: true, selected: ['o2'], onSelectedChange: noop,
    bulkActions: [{ id: 'ship', label: 'Merk som sendt', onSelect: noop }], onRowClick: noop,
    search: { value: '', onChange: noop, label: 'Søk i ordrer' }, filters: { label: 'Status', chips: [{ id: 'all', label: 'Alle' }], value: 'all', onChange: noop },
    pagination: { page: 2, pageSize: 2, total: 5, onPageChange: noop },
  }));
  assert.match(html, /<caption class="cms-sr-only">Ordrer<\/caption>/);
  assert.match(html, /<th scope="col" aria-sort="none"[^>]*><button[^>]*>Ordre/);
  assert.match(html, /<th scope="col" aria-sort="descending"/);
  assert.match(html, /role="region" aria-label="Valgte rader"[\s\S]*1 valgt[\s\S]*Merk som sendt/);
  assert.match(html, /aria-checked="mixed"/, 'header checkbox is mixed with one of two selected');
  assert.match(html, /hidden w-full border-collapse text-sm md:table/, 'table from 768 px');
  assert.match(html, /<ul class="divide-y divide-subtle md:hidden" aria-label="Ordrer">/, 'cards below 768 px');
  assert.ok(!/<dt[^>]*>Status<\/dt>/.test(html), 'hideOnMobile columns are left out of the cards');
  assert.match(html, /<nav aria-label="Sider"[\s\S]*3–4 av 5[\s\S]*Side 2 av 3/);
  assert.match(html, /aria-pressed="true"[^>]*>Alle/);
  assert.deepEqual(audit(html), []);
  const empty = render(h(ui.DataTable, { label: 'Tom', columns, rows: [] }));
  assert.match(empty, /Ingen treff/);
  assert.match(render(h(ui.DataTable, { label: 'Laster', columns, rows: [], loading: true })), /aria-busy="true"/);
});

test('Calendar: week grid with named events, day view with resource columns, list for phones', () => {
  const at = (d, hh, mm = 0) => new Date(2026, 10, d, hh, mm);
  const events = [{ id: 'b1', title: 'Klipp', start: at(10, 9), end: at(10, 9, 45), resourceId: 'r1' }];
  const week = render(h(ui.Calendar, { view: 'week', date: at(11, 12), events, onEventClick: noop, onSlotClick: noop }));
  assert.match(week, /<section aria-label="Kalender"/);
  assert.match(week, /aria-label="Klipp, 09:00–09:45"/);
  assert.match(week, /aria-label="Forrige uke"/);
  assert.match(week, /aria-pressed="true"[^>]*>Uke/);
  assert.equal((week.match(/data-day="/g) || []).length, 7);
  assert.match(week, /<ol class="divide-y divide-subtle md:hidden">/);
  const day = render(h(ui.Calendar, { view: 'day', date: at(10, 0), events, resources: [{ id: 'r1', label: 'Sara' }, { id: 'r2', label: 'Jonas' }] }));
  assert.match(day, />Sara<\/div>[\s\S]*>Jonas<\/div>/);
  assert.match(day, /Ingen avtaler|Klipp/);
  assert.deepEqual(audit(week), []);
});

test('#/__ui renders every primitive and passes the markup accessibility checks', () => {
  const html = render(h(ui.UiGallery));
  for (const marker of ['role="switch"', 'role="combobox"', 'role="tablist"', 'role="radiogroup"', '<table', 'role="img"', 'aria-haspopup="menu"', 'aria-haspopup="dialog"', 'role="search"', 'type="date"', 'aria-busy="true"', 'role="alert"', 'Kalender', 'Inkludert i Tier 3', 'data-testid="open-modal"', 'data-testid="open-drawer"', 'data-testid="open-confirm"']) {
    assert.ok(html.includes(marker), `gallery shows ${marker}`);
  }
  for (const section of ['Knapper', 'Merker', 'Skjemafelt', 'Valg', 'Velgere', 'Faner', 'Dialoger og menyer', 'Tilbakemelding', 'Tabell', 'Nøkkeltall', 'Kalender', 'Lagrelinje']) {
    assert.ok(html.includes(`data-gallery="${section}"`), `section ${section}`);
  }
  assert.deepEqual(audit(html), []);
  assert.ok(!/>(paid|pending|refunded|failed)</.test(html), 'no raw status values');
});

test('the audit catches the problems it is meant to catch', () => {
  const bad = '<button type="button"></button><input id="x"/><div id="d"></div><div id="d" aria-labelledby="nope"></div><img src="a"/><svg></svg>';
  const problems = audit(bad).join('\n');
  for (const expected of ['button without a name', 'input without a label', 'duplicate ids: d', 'missing id nope', 'img without alt', 'decorative svg']) {
    assert.ok(problems.includes(expected), expected);
  }
});
