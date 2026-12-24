// Device frame, inspector presentation and the editor's network budget.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import {
  BREAKPOINTS,
  DEVICE_WIDTHS,
  applyInspectorClose,
  applyPreviewSelect,
  deviceFrame,
  deviceLabelKey,
  frameStyle,
  inspectorAutofocusId,
  inspectorCanReopen,
  inspectorChrome,
  inspectorShown,
  layoutMode,
  nextPaletteOpen,
} from '../client/panels/site/editor-layout.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(repoRoot, file), 'utf8');

function finiteFrame(frame) {
  for (const value of [frame.width, frame.height, frame.scale, frame.offsetX]) {
    assert.equal(Number.isFinite(value), true);
  }
}

test('deviceFrame renders true widths and scales to fit the canvas', () => {
  assert.equal(DEVICE_WIDTHS.desktop, 1280);
  assert.equal(DEVICE_WIDTHS.tablet, 768);
  assert.equal(DEVICE_WIDTHS.phone, 390);

  const desktop = deviceFrame('desktop', 1000, 800);
  finiteFrame(desktop);
  assert.equal(desktop.width, 1280);
  assert.ok(Math.abs(desktop.scale - 0.7625) < 0.0001, desktop.scale);
  assert.ok(desktop.scale <= 1);
  assert.ok(Math.abs(desktop.height * desktop.scale - 800) < 0.02);
  assert.ok(Math.abs(desktop.offsetX - (1000 - desktop.width * desktop.scale) / 2) < 0.001);
  assert.ok(desktop.offsetX >= 0);

  const tablet = deviceFrame('tablet', 1000, 640);
  finiteFrame(tablet);
  assert.equal(tablet.width, 768);
  assert.equal(tablet.scale, 1);
  assert.equal(tablet.height, 640);
  assert.equal(tablet.offsetX, (1000 - 768) / 2);

  const phone = deviceFrame('phone', 300, 600);
  finiteFrame(phone);
  assert.equal(phone.width, 390);
  assert.ok(phone.scale < 1);
  assert.ok(phone.scale >= 0.2);
  assert.ok(Math.abs(phone.height * phone.scale - 600) < 0.02);
  assert.ok(phone.offsetX >= 0);

  const wide = deviceFrame('phone', 2000, 900);
  assert.equal(wide.width, 390);
  assert.equal(wide.scale, 1);
  assert.ok(wide.offsetX > 0);
});

test('deviceFrame never returns NaN or Infinity', () => {
  const samples = [
    [0, 100],
    [-20, 400],
    [500, 0],
    [500, -4],
    [NaN, 200],
    [200, NaN],
    [Infinity, 200],
    [200, Infinity],
    [undefined, 200],
    [200, undefined],
    ['1000', 800],
    [1000, '800'],
  ];
  for (const [width, height] of samples) {
    const frame = deviceFrame('phone', width, height);
    finiteFrame(frame);
    assert.equal(frame.width, DEVICE_WIDTHS.desktop);
    assert.equal(frame.scale, 1);
    assert.equal(frame.offsetX, 0);
    assert.ok(frame.height >= 0);
  }
  const unknown = deviceFrame('watch', 1000, 800);
  finiteFrame(unknown);
  assert.equal(unknown.width, DEVICE_WIDTHS.desktop);
  assert.ok(Math.abs(unknown.scale - 0.7625) < 0.0001);
});

test('scale is clamped to 0.2', () => {
  const desktop = deviceFrame('desktop', 100, 100);
  assert.equal(desktop.scale, 0.2);
  assert.equal(desktop.offsetX, 0);
  assert.equal(desktop.height, 500);

  const phone = deviceFrame('phone', 100, 80);
  assert.equal(phone.scale, 0.2);
  assert.ok(phone.scale >= 0.2);
  assert.ok(phone.offsetX >= 0);
  assert.equal(Number.isFinite(phone.height), true);
});

test('frameStyle has no transform at scale 1 and rounds to two decimals', () => {
  const full = frameStyle({ width: 768.456, height: 400.454, scale: 1, offsetX: 12.456 });
  assert.equal(full.width, 768.46);
  assert.equal(full.height, 400.45);
  assert.equal(full.marginLeft, 12.46);
  assert.equal(full.transformOrigin, 'top left');
  assert.equal(Object.hasOwn(full, 'transform'), false);

  const scaled = frameStyle({ width: 390.126, height: 800.124, scale: 0.7625, offsetX: 1.235 });
  assert.equal(scaled.width, 390.13);
  assert.equal(scaled.height, 800.12);
  assert.equal(scaled.marginLeft, 1.24);
  assert.equal(scaled.transform, 'scale(0.7625)');
  assert.equal(scaled.transformOrigin, 'top left');

  const fitted = frameStyle(deviceFrame('tablet', 1000, 640));
  assert.equal(fitted.width, 768);
  assert.equal(fitted.height, 640);
  assert.equal(fitted.marginLeft, 116);
  assert.equal(Object.hasOwn(fitted, 'transform'), false);
});

test('layoutMode picks side, drawer and sheet at the exact breakpoints', () => {
  assert.equal(BREAKPOINTS.drawer, 1280);
  assert.equal(BREAKPOINTS.sheet, 390);
  assert.deepEqual(layoutMode(1280), { inspector: 'side', palette: 'popover' });
  assert.deepEqual(layoutMode(1600), { inspector: 'side', palette: 'popover' });
  assert.deepEqual(layoutMode(1279), { inspector: 'drawer', palette: 'popover' });
  assert.deepEqual(layoutMode(391), { inspector: 'drawer', palette: 'popover' });
  assert.deepEqual(layoutMode(390), { inspector: 'sheet', palette: 'popover' });
  assert.deepEqual(layoutMode(0), { inspector: 'sheet', palette: 'popover' });
  assert.deepEqual(layoutMode(NaN), { inspector: 'side', palette: 'popover' });
  assert.deepEqual(layoutMode(Infinity), { inspector: 'side', palette: 'popover' });
});

test('deviceLabelKey maps known devices and falls back to desktop', () => {
  assert.equal(deviceLabelKey('desktop'), 'siteEditor.device.desktop');
  assert.equal(deviceLabelKey('tablet'), 'siteEditor.device.tablet');
  assert.equal(deviceLabelKey('phone'), 'siteEditor.device.phone');
  assert.equal(deviceLabelKey('watch'), 'siteEditor.device.desktop');
  assert.equal(deviceLabelKey(undefined), 'siteEditor.device.desktop');
});

test('every siteEditor. key exists in nb and en with a non-empty value', () => {
  const nb = JSON.parse(read('client/i18n/nb.json'));
  const en = JSON.parse(read('client/i18n/en.json'));
  const nbKeys = Object.keys(nb).filter((key) => key.startsWith('siteEditor.')).sort();
  const enKeys = Object.keys(en).filter((key) => key.startsWith('siteEditor.')).sort();
  assert.ok(nbKeys.length > 0);
  assert.deepEqual(nbKeys, enKeys);
  for (const key of nbKeys) {
    assert.equal(typeof nb[key], 'string', key);
    assert.equal(typeof en[key], 'string', key);
    assert.ok(nb[key].trim(), key);
    assert.ok(en[key].trim(), key);
  }
  for (const key of [
    'siteEditor.device.desktop',
    'siteEditor.device.tablet',
    'siteEditor.device.phone',
    'siteEditor.blocks.open',
    'siteEditor.blocks.title',
    'siteEditor.inspector.title',
    'siteEditor.inspector.open',
    'siteEditor.close',
  ]) {
    assert.equal(nbKeys.includes(key), true, key);
  }
});

test('the editor source adds no fetch, alert, confirm or prompt beyond the existing price save', () => {
  const panel = read('client/panels/site/SiteEditorPanel.jsx');
  const inspector = read('client/panels/site/SiteEditorInspector.jsx');
  const fetches = panel.match(/fetch\(/g) || [];
  assert.ok(fetches.length <= 8, `fetch count ${fetches.length}`);
  assert.equal(inspector.includes('fetch('), false);
  for (const name of ['alert(', 'confirm(', 'prompt(']) {
    assert.equal(panel.includes(name), false, name);
    assert.equal(inspector.includes(name), false, name);
  }
});

const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
dom.window.history = { replaceState() {}, pushState() {}, back() {}, forward() {} };
dom.window.location = {
  hash: '#/site',
  pathname: '/admin',
  search: '',
  href: 'http://localhost/admin#/site',
  origin: 'http://localhost',
};
globalThis.window = dom.window;
globalThis.document = dom.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.Event = dom.window.Event;
globalThis.MouseEvent = dom.window.MouseEvent;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
if (!globalThis.navigator) globalThis.navigator = { userAgent: 'test' };

const ui = await importJsx(`
  export { SiteEditorInspector } from './client/panels/site/SiteEditorInspector.jsx';
  export { SiteEditorPanel } from './client/panels/site/SiteEditorPanel.jsx';
  export { Popover } from './client/ui/Overlay.jsx';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

ui.setLang('nb', { remember: false });

const TEXT = {
  key: 'intro/body/1',
  kind: 'text',
  value: 'En kort setning om fjellet.',
  chip: 'Tekst',
  route: '/om',
};

const LINK = {
  key: 'intro/cta/1',
  kind: 'link',
  value: 'Les mer',
  href: '/om-oss',
  chip: 'Lenke',
  route: '/om',
};

function later(ms = 20) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(pred) {
  for (let i = 0; i < 40; i += 1) {
    if (pred()) return true;
    await later();
  }
  return false;
}

let root = null;
function mount(node) {
  if (root) {
    root.unmount();
    root = null;
  }
  const app = document.getElementById('app');
  app.replaceChildren();
  root = ui.createRoot(app);
  root.render(node);
  return root;
}

let closes = 0;
function inspectorNode(props) {
  return ui.h(ui.SiteEditorInspector, {
    onTextChange() {},
    onHrefChange() {},
    onPickMedia() {},
    onSectionAction() {},
    onOpenTab() {},
    onProductPriceSave() {},
    onClose() { closes += 1; },
    ...props,
  });
}
function renderInspector(props) {
  closes = 0;
  mount(inspectorNode(props));
}
function updateInspector(props) {
  root.render(inspectorNode(props));
}

function typeInto(el, value) {
  const view = el.ownerDocument.defaultView;
  const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onChange = propsKey && el[propsKey].onChange;
  if (onChange) onChange({ target: el, currentTarget: el });
  else el.dispatchEvent(new view.Event('input', { bubbles: true }));
}

function keydown(el, key, extra = {}) {
  const view = el.ownerDocument.defaultView;
  const event = new view.Event('keydown', { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    key: { value: key },
    shiftKey: { value: Boolean(extra.shiftKey) },
  });
  el.dispatchEvent(event);
  return event;
}

function coversViewport(el) {
  const className = el.getAttribute('class') || '';
  return className.split(/\s+/).includes('fixed') && className.split(/\s+/).includes('inset-0');
}

function closeControl(presentation) {
  if (presentation === 'side') return document.querySelector('button[aria-label="Lukk panel"]');
  return document.querySelector('[role="dialog"] button[aria-label]');
}

test('the inspector renders today\'s markup in side mode, the same fields in drawer and sheet mode, and calls onClose from the close control', async () => {
  renderInspector({ selected: null, presentation: 'side' });
  assert.equal(await waitFor(() => document.body.textContent.includes('Klikk tekst, bilde eller en seksjon på siden.')), true);
  const empty = document.querySelector('aside');
  assert.ok(empty);
  assert.equal(empty.className.includes('w-80'), true);
  assert.equal(document.querySelector('[role="dialog"]'), null);

  for (const presentation of ['drawer', 'sheet']) {
    renderInspector({ selected: null, presentation });
    await later();
    assert.equal(document.querySelector('aside'), null, presentation);
    assert.equal(document.querySelector('[role="dialog"]'), null, presentation);
  }

  for (const presentation of ['side', 'drawer', 'sheet']) {
    renderInspector({ selected: TEXT, presentation });
    assert.equal(await waitFor(() => document.querySelector('#inspector-text')?.value === TEXT.value), true, presentation);
    const close = closeControl(presentation);
    assert.ok(close, presentation);
    close.click();
    assert.equal(closes, 1, presentation);

    renderInspector({ selected: LINK, presentation });
    assert.equal(await waitFor(() => document.querySelector('#inspector-href')?.value === '/om-oss'), true, presentation);
    assert.ok(document.querySelector('#inspector-text'), presentation);
    assert.ok(closeControl(presentation), presentation);

    if (presentation === 'side') {
      const aside = document.querySelector('aside');
      assert.equal(aside.getAttribute('aria-label'), 'Innholdsredigering');
      assert.equal(aside.className.includes('w-80'), true);
      assert.equal(document.body.textContent.includes('Redigering'), true);
      assert.equal(document.querySelector('[role="dialog"]'), null);
    } else {
      assert.equal(document.querySelector('aside'), null, presentation);
      const dialog = document.querySelector('[role="dialog"]');
      assert.ok(dialog, presentation);
      assert.equal(dialog.getAttribute('aria-modal'), null, presentation);
    }
  }
});

test('the drawer stays off the header and the preview, and closing it keeps the section', async () => {
  const drawer = inspectorChrome('drawer');
  const sheet = inspectorChrome('sheet');
  assert.equal(drawer.scrim, false);
  assert.equal(drawer.modal, false);
  assert.equal(drawer.trapFocus, false);
  assert.equal(drawer.blocksReachable, true);
  assert.equal(drawer.previewClickable, true);
  assert.equal(sheet.scrim, false);
  assert.equal(sheet.blocksReachable, true);
  assert.equal(sheet.previewClickable, true);
  assert.equal(sheet.modal, false);
  assert.equal(sheet.trapFocus, false);
  assert.equal(sheet.role, 'dialog');
  assert.equal(inspectorChrome('side').blocksReachable, true);

  const panel = read('client/panels/site/SiteEditorPanel.jsx');
  assert.match(panel, /relative flex flex-1 min-h-0 overflow-hidden/);
  assert.match(panel, /applyInspectorClose/);
  assert.match(panel, /applyPreviewSelect/);
  const inspector = read('client/panels/site/SiteEditorInspector.jsx');
  assert.equal(inspector.includes('<Drawer'), false);
  assert.equal(inspector.includes('fixed inset-0'), false);

  const selected = { ...TEXT, sectionKey: 'sec-a', chip: 'Ingress' };
  let state = { presentation: 'drawer', selected, selectedSection: 'sec-a', panelHidden: false };
  mount(ui.h('div', null,
    ui.h('header', { className: 'relative z-20' }, ui.h('button', { type: 'button', id: 'blocks' }, 'Blokker')),
    ui.h('div', { id: 'stage', className: 'relative flex flex-1 min-h-0' },
      ui.h('div', { id: 'preview' }, 'preview'),
      inspectorNode({
        presentation: 'drawer',
        selected,
        panelHidden: false,
        onClose() {
          state = { ...state, ...applyInspectorClose(state) };
        },
      }),
    ),
  ));
  assert.equal(await waitFor(() => document.querySelector('[role="dialog"]')), true);
  const dialog = document.querySelector('[role="dialog"]');
  const blocks = document.getElementById('blocks');
  const preview = document.getElementById('preview');
  assert.equal(dialog.getAttribute('aria-modal'), null);
  assert.equal(dialog.getAttribute('role'), 'dialog');
  assert.ok(document.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent);
  assert.equal([...document.querySelectorAll('*')].some(coversViewport), false);
  assert.equal(dialog.className.includes('fixed'), false);
  assert.equal(dialog.className.includes('absolute'), true);
  assert.equal(dialog.contains(blocks), false);
  assert.equal(dialog.contains(preview), false);
  assert.equal(document.getElementById('stage').contains(dialog), true);
  const tab = keydown(dialog, 'Tab', { shiftKey: true });
  assert.equal(tab.defaultPrevented, false);

  closeControl('drawer').click();
  assert.equal(state.selectedSection, 'sec-a');
  assert.equal(state.panelHidden, true);
  assert.equal(state.selected.sectionKey, 'sec-a');
  assert.equal(inspectorShown({ presentation: 'drawer', selected: state.selected, panelHidden: true }), false);
  updateInspector({ presentation: 'drawer', selected: state.selected, panelHidden: true });
  await later();
  assert.equal(document.querySelector('[role="dialog"]'), null);

  const reopened = applyPreviewSelect(state.selected);
  assert.equal(reopened.panelHidden, false);
  assert.equal(reopened.selectedSection, 'sec-a');
  assert.equal(inspectorShown({ presentation: 'drawer', ...reopened }), true);

  const closedSheet = applyInspectorClose({ presentation: 'sheet', selected, selectedSection: 'sec-a' });
  assert.equal(closedSheet.selectedSection, 'sec-a');
  assert.equal(closedSheet.selected, selected);
  assert.equal(closedSheet.panelHidden, true);
  assert.equal(inspectorShown({ presentation: 'sheet', selected, panelHidden: true }), false);
  assert.equal(applyInspectorClose({ presentation: 'side', selected, selectedSection: 'sec-a' }).selected, null);
});

function layer(className) {
  const hit = /(?:^|\s)z-(\d+)(?:\s|$)/.exec(className || '');
  return hit ? Number(hit[1]) : null;
}

test('the header sits above the drawer and the sheet, and above nothing that covers a dialog', async () => {
  const panel = read('client/panels/site/SiteEditorPanel.jsx');
  const header = /<header className="([^"]*)"/.exec(panel);
  assert.ok(header);
  assert.match(header[1], /(?:^|\s)relative(?:\s|$)/);
  const headerLayer = layer(header[1]);
  assert.ok(headerLayer > 0);
  assert.match(panel, /Popover label=\{t\('siteEditor.blocks.title'\)\}/);

  renderInspector({ presentation: 'drawer', selected: TEXT });
  assert.equal(await waitFor(() => document.querySelector('[role="dialog"]')), true);
  const own = layer(document.querySelector('[role="dialog"]').getAttribute('class'));
  assert.ok(own > 0);
  assert.ok(own < headerLayer, `drawer layer ${own} must stay below the header layer ${headerLayer}`);
  // Dialogs that cover the editor (media picker, modals) use layer 50 and stay above the drawer.
  assert.ok(own < 50);
  assert.ok(headerLayer < 50);

  // The sheet is no layer: a layer in the root stacking context could reach under the header.
  renderInspector({ presentation: 'sheet', selected: TEXT });
  assert.equal(await waitFor(() => document.querySelector('[role="dialog"]')), true);
  assert.equal(layer(document.querySelector('[role="dialog"]').getAttribute('class')), null);
});

test('the sheet is the last row of the stage, not a fixed or portaled layer that can reach the header', async () => {
  const panel = read('client/panels/site/SiteEditorPanel.jsx');
  const inspector = read('client/panels/site/SiteEditorInspector.jsx');
  // No portal: the sheet renders where the panel puts the inspector.
  assert.equal(/createPortal|react-dom'/.test(inspector), false);
  // The stage becomes a column on phones so the sheet takes a row below the preview.
  assert.match(panel, /mode\.inspector === 'sheet' \? ' flex-col'/);
  // The inspector stays in the stage, after the preview, never in the header.
  const stageAt = panel.indexOf('<div className={`relative flex flex-1 min-h-0 overflow-hidden');
  const inspectorAt = panel.indexOf('<SiteEditorInspector');
  const headerEnd = panel.indexOf('</header>');
  assert.ok(headerEnd > 0 && stageAt > headerEnd && inspectorAt > stageAt);

  const selected = { ...TEXT, sectionKey: 'sec-a' };
  mount(ui.h('div', { id: 'editor', className: 'flex flex-col' },
    ui.h('header', { className: 'relative z-20' }, 'header'),
    ui.h('div', { id: 'stage', className: 'relative flex flex-1 min-h-0 flex-col' },
      ui.h('div', { id: 'preview', className: 'flex-1 min-h-0' }, 'preview'),
      inspectorNode({ presentation: 'sheet', selected }),
    ),
  ));
  assert.equal(await waitFor(() => document.querySelector('[role="dialog"]')), true);
  const dialog = document.querySelector('[role="dialog"]');
  const classes = dialog.getAttribute('class').split(/\s+/);
  const stage = document.getElementById('stage');
  // Inline in the stage: a child of it, after the preview, and not a child of the body.
  assert.equal(dialog.parentNode, stage);
  assert.equal(dialog.previousElementSibling, document.getElementById('preview'));
  assert.notEqual(dialog.parentNode, document.body);
  assert.equal(document.getElementById('editor').querySelector('header').contains(dialog), false);
  // Takes its own row, bounded by the stage so the preview keeps room.
  for (const name of ['fixed', 'absolute', 'sticky']) assert.equal(classes.includes(name), false, name);
  assert.equal(classes.some((name) => /^(?:bottom|top|inset)-/.test(name) || /^z-/.test(name)), false);
  assert.ok(classes.includes('shrink-0'));
  assert.ok(classes.includes('max-h-[60%]'));
  assert.equal(dialog.style.maxHeight, '');
  assert.equal(dialog.style.position, '');
});

test('the reopen control appears only for a hidden drawer or sheet that keeps its selection', () => {
  const selected = { ...TEXT, sectionKey: 'sec-a' };
  for (const presentation of ['drawer', 'sheet']) {
    assert.equal(inspectorCanReopen({ presentation, selected, panelHidden: true }), true, presentation);
    assert.equal(inspectorCanReopen({ presentation, selected, panelHidden: false }), false, presentation);
    assert.equal(inspectorCanReopen({ presentation, selected: null, panelHidden: true }), false, presentation);
  }
  assert.equal(inspectorCanReopen({ presentation: 'side', selected, panelHidden: true }), false);
  const panel = read('client/panels/site/SiteEditorPanel.jsx');
  assert.match(panel, /inspectorCanReopen\(/);
  assert.match(panel, /siteEditor\.inspector\.open/);
});

test('the same element follows a new value unless an edit is pending', async () => {
  renderInspector({ presentation: 'drawer', selected: LINK });
  assert.equal(await waitFor(() => document.querySelector('#inspector-text')?.value === LINK.value), true);
  const fresh = { ...LINK, value: 'Ny tekst etter innlasting', href: '/nytt-mal' };
  updateInspector({ presentation: 'drawer', selected: fresh });
  assert.equal(await waitFor(() => document.querySelector('#inspector-text')?.value === fresh.value), true);
  assert.equal(document.querySelector('#inspector-href').value, '/nytt-mal');

  typeInto(document.querySelector('#inspector-text'), 'Skrevet av brukeren');
  updateInspector({ presentation: 'drawer', selected: { ...fresh, value: 'Annen tekst fra siden' } });
  await later();
  assert.equal(document.querySelector('#inspector-text').value, 'Skrevet av brukeren');
});

test('a value that is not a string never throws while the same element resyncs', async () => {
  const numeric = { key: 'n/1', kind: 'text', value: 42, chip: 'Tall', route: '/om' };
  for (const presentation of ['side', 'drawer', 'sheet']) {
    renderInspector({ presentation, selected: numeric });
    assert.equal(await waitFor(() => document.querySelector('#inspector-text')?.value === '42'), true, presentation);
    updateInspector({ presentation, selected: { ...numeric, value: 7, href: 5 } });
    assert.equal(await waitFor(() => document.querySelector('#inspector-text')?.value === '7'), true, presentation);
    updateInspector({ presentation, selected: { ...numeric, value: null } });
    assert.equal(await waitFor(() => document.querySelector('#inspector-text')?.value === ''), true, presentation);
    updateInspector({ presentation, selected: { ...numeric, value: { odd: true } } });
    await later();
    assert.ok(document.querySelector('#inspector-text'), presentation);
  }
  const locked = { key: 'p/1', kind: 'text', value: 120, chip: 'Pris', route: '/b', lock: { locked: true, reason: 'cms-slot', slot: 'price', productId: 'p-1', tab: 'ecommerce' } };
  renderInspector({ presentation: 'drawer', selected: locked });
  assert.equal(await waitFor(() => document.querySelector('#inspector-product-price')?.value === '120'), true);
  updateInspector({ presentation: 'drawer', selected: { ...locked, value: 130 } });
  assert.equal(await waitFor(() => document.querySelector('#inspector-product-price')?.value === '130'), true);
});

test('an object or array value shows as empty text in the text, link and price fields', async () => {
  const text = { key: 'copy/1', kind: 'text', value: { odd: true }, chip: 'Tekst', route: '/om' };
  renderInspector({ presentation: 'drawer', selected: text });
  assert.equal(await waitFor(() => document.querySelector('#inspector-text')), true);
  assert.equal(document.querySelector('#inspector-text').value, '');
  assert.equal(document.querySelector('#inspector-text').value.includes('object'), false);

  updateInspector({ presentation: 'drawer', selected: { ...text, value: 7 } });
  assert.equal(await waitFor(() => document.querySelector('#inspector-text')?.value === '7'), true);

  const link = { key: 'cta/1', kind: 'link', href: ['a'], chip: 'Lenke', route: '/om' };
  renderInspector({ presentation: 'drawer', selected: link });
  assert.equal(await waitFor(() => document.querySelector('#inspector-href')), true);
  assert.equal(document.querySelector('#inspector-text').value, '');
  assert.equal(document.querySelector('#inspector-href').value, '');
  assert.equal(document.querySelector('#inspector-href').value.includes('object'), false);

  const lockedPrice = {
    key: 'price/obj',
    kind: 'text',
    value: { n: 1 },
    chip: 'Pris',
    route: '/butikk',
    lock: { locked: true, reason: 'cms-slot', slot: 'price', productId: 'p-1', tab: 'ecommerce' },
  };
  renderInspector({ presentation: 'drawer', selected: lockedPrice });
  assert.equal(await waitFor(() => document.querySelector('#inspector-product-price')), true);
  assert.equal(document.querySelector('#inspector-product-price').value, '');
  assert.equal(document.querySelector('#inspector-product-price').value.includes('object'), false);
});

test('a price entry that is not saved yet survives a new value for the same element, and a save releases it', async () => {
  const locked = { key: 'p/1', kind: 'text', value: '120 kr', chip: 'Pris', route: '/b', lock: { locked: true, reason: 'cms-slot', slot: 'price', productId: 'p-1', tab: 'ecommerce' } };
  const saved = [];
  const props = (value) => ({ presentation: 'drawer', selected: { ...locked, value }, onProductPriceSave(id, price) { saved.push([id, price]); } });
  renderInspector(props('120 kr'));
  assert.equal(await waitFor(() => document.querySelector('#inspector-product-price')?.value === '120'), true);
  typeInto(document.querySelector('#inspector-product-price'), '99');
  updateInspector(props('125 kr'));
  await later();
  assert.equal(document.querySelector('#inspector-product-price').value, '99');
  const save = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Lagre');
  save.click();
  assert.deepEqual(saved, [['p-1', '99']]);
  updateInspector(props('130 kr'));
  assert.equal(await waitFor(() => document.querySelector('#inspector-product-price')?.value === '130'), true);
  // A different element always starts from its own value.
  typeInto(document.querySelector('#inspector-product-price'), '77');
  updateInspector({ ...props('140 kr'), selected: { ...locked, key: 'p/2', value: '140 kr' } });
  assert.equal(await waitFor(() => document.querySelector('#inspector-product-price')?.value === '140'), true);
});

test('escape tells the panel it was a keyboard close, and the panel moves focus to the reopen button', async () => {
  const how = [];
  renderInspector({ presentation: 'sheet', selected: TEXT, onClose(arg) { how.push(arg); } });
  assert.equal(await waitFor(() => document.querySelector('#inspector-text')), true);
  keydown(document.querySelector('#inspector-text'), 'Escape');
  assert.deepEqual(how, [{ keyboard: true }]);

  // The harness window has no innerWidth and does not track which element has focus.
  const previousFetch = globalThis.fetch;
  const elementProto = dom.window.Element.prototype;
  const origFocus = elementProto.focus;
  let focused = null;
  let viewport = 390;
  const openLabel = JSON.parse(read('client/i18n/nb.json'))['siteEditor.inspector.open'];
  const reopen = () => [...document.querySelectorAll('button')].find((el) => el.textContent.includes(openLabel));
  const postSelect = (selection) => {
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      origin: dom.window.location.origin,
      data: { source: 'asoldi-editor', type: 'asoldi-editor-select', selection },
    }));
  };
  try {
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ pages: [], items: [], draft: { patches: [] }, published: { patches: [] } }),
    });
    elementProto.focus = function focus() {
      focused = this;
      return origFocus.call(this);
    };
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => focused });
    Object.defineProperty(dom.window, 'innerWidth', { configurable: true, get: () => viewport });
    Object.defineProperty(dom.window, 'innerHeight', { configurable: true, get: () => 800 });
    mount(ui.h(ui.SiteEditorPanel, { authHeaders: () => ({}), actor: { rank: 'admin' } }));
    // Side never hides the panel, so only the sheet and the drawer have a reopen button.
    for (const [nextWidth, presentation] of [[390, 'sheet'], [1279, 'drawer']]) {
      viewport = nextWidth;
      dom.window.dispatchEvent(new dom.window.Event('resize'));
      const selected = { ...TEXT, sectionKey: 'sec-a' };
      const opened = await waitFor(() => {
        postSelect(selected);
        const dialog = document.querySelector('[role="dialog"]');
        if (!dialog || !document.querySelector('#inspector-text')) return false;
        return presentation === 'sheet'
          ? dialog.className.includes('max-h-[60%]')
          : dialog.className.includes('absolute');
      });
      assert.equal(opened, true, presentation);
      await later();
      keydown(document.querySelector('#inspector-text'), 'Escape');
      const moved = await waitFor(() => document.activeElement === reopen());
      assert.equal(moved, true, presentation);
      assert.equal(document.querySelector('#inspector-text'), null, presentation);
    }
  } finally {
    elementProto.focus = origFocus;
    delete document.activeElement;
    mount(ui.h('div'));
    globalThis.fetch = previousFetch;
  }
});

test('escape and the close button commit the pending text before the panel closes', async () => {
  const typed = 'Ny setning som ikke er lagret';
  for (const presentation of ['drawer', 'sheet']) {
    for (const via of ['button', 'escape']) {
      const calls = [];
      renderInspector({
        presentation,
        selected: TEXT,
        onTextChange(value, meta) { calls.push(['text', Boolean(meta?.commit), value]); },
        onClose() { calls.push(['close']); },
      });
      assert.equal(await waitFor(() => document.querySelector('#inspector-text')), true, `${presentation} ${via}`);
      typeInto(document.querySelector('#inspector-text'), typed);
      if (via === 'button') closeControl(presentation).click();
      else keydown(document.querySelector('#inspector-text'), 'Escape');
      const textAt = calls.findIndex((row) => row[0] === 'text' && row[1] === true && row[2] === typed);
      const closeAt = calls.findIndex((row) => row[0] === 'close');
      assert.ok(textAt >= 0, `${presentation} ${via} commit ${JSON.stringify(calls)}`);
      assert.ok(closeAt > textAt, `${presentation} ${via} order ${JSON.stringify(calls)}`);
    }
  }
});

test('an uncommitted edit survives a presentation change', async () => {
  const typed = 'Utkast som ikke er bekreftet';
  const hrefTyped = '/ny-side';
  const calls = [];
  const handlers = {
    onTextChange(value, meta) { calls.push(['text', Boolean(meta?.commit), value]); },
    onHrefChange(value, meta) { calls.push(['href', Boolean(meta?.commit), value]); },
  };
  renderInspector({ presentation: 'side', selected: LINK, ...handlers });
  assert.equal(await waitFor(() => document.querySelector('#inspector-text')?.value === LINK.value), true);
  typeInto(document.querySelector('#inspector-text'), typed);
  typeInto(document.querySelector('#inspector-href'), hrefTyped);
  updateInspector({ presentation: 'drawer', selected: LINK, ...handlers });
  assert.equal(await waitFor(() => document.querySelector('[role="dialog"] #inspector-text')?.value === typed), true);
  assert.equal(document.querySelector('#inspector-href').value, hrefTyped);
  assert.equal(calls.some((row) => row[0] === 'text' && row[1] === true && row[2] === typed), true);
  assert.equal(calls.some((row) => row[0] === 'href' && row[1] === true && row[2] === hrefTyped), true);

  const priceCalls = [];
  const locked = {
    key: 'price/1',
    kind: 'text',
    value: '120',
    chip: 'Pris',
    route: '/butikk',
    lock: { locked: true, reason: 'cms-slot', slot: 'price', productId: 'p-1', tab: 'ecommerce' },
  };
  renderInspector({
    presentation: 'side',
    selected: locked,
    onProductPriceSave() { priceCalls.push('save'); },
  });
  assert.equal(await waitFor(() => document.querySelector('#inspector-product-price')?.value === '120'), true);
  typeInto(document.querySelector('#inspector-product-price'), '64');
  updateInspector({ presentation: 'sheet', selected: locked });
  assert.equal(await waitFor(() => document.querySelector('[role="dialog"] #inspector-product-price')?.value === '64'), true);
  assert.equal(priceCalls.length, 0);
});

test('the first field takes autofocus and the chip is shown', async () => {
  const picked = { ...TEXT, chip: 'Ingress' };
  assert.equal(inspectorAutofocusId(picked), 'inspector-text');
  assert.equal(inspectorAutofocusId({ kind: 'section', key: 's' }), 'inspector-section');
  assert.equal(inspectorAutofocusId({ kind: 'media', key: 'm' }), 'inspector-media');
  assert.equal(inspectorAutofocusId(null), '');

  for (const presentation of ['drawer', 'sheet']) {
    renderInspector({ presentation, selected: picked });
    assert.equal(await waitFor(() => document.querySelector('#inspector-text')?.getAttribute('data-autofocus') === 'true'), true, presentation);
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog.textContent.includes('Ingress'), presentation);
    assert.equal(dialog.querySelector('button[aria-label]')?.hasAttribute('data-autofocus'), false, presentation);
    const labelled = document.getElementById(dialog.getAttribute('aria-labelledby'));
    assert.equal(labelled?.textContent, 'Redigering', presentation);
    if (presentation === 'sheet') {
      assert.match(dialog.className, /max-h-\[60%\]/);
      const close = dialog.querySelector('button[aria-label]');
      close.focus();
      const tab = keydown(close, 'Tab', { shiftKey: true });
      assert.equal(tab.defaultPrevented, false);
    }
  }
});

test('the blocks popover closes when the window blurs', async () => {
  assert.equal(nextPaletteOpen(false, 'toggle'), true);
  assert.equal(nextPaletteOpen(true, 'toggle'), false);
  assert.equal(nextPaletteOpen(true, 'window-blur'), false);
  assert.equal(nextPaletteOpen(true, 'escape'), false);
  assert.equal(nextPaletteOpen(true, 'outside'), false);
  assert.equal(nextPaletteOpen(true, 'close'), false);
  assert.equal(nextPaletteOpen(true, 'other'), true);
  const panel = read('client/panels/site/SiteEditorPanel.jsx');
  assert.match(panel, /reduce=\{nextPaletteOpen\}/);
  assert.match(panel, /closeOnWindowBlur/);

  function harness(extra = {}) {
    return ui.h(ui.Popover, {
      label: 'Sett inn blokk',
      reduce: nextPaletteOpen,
      closeOnWindowBlur: true,
      trigger: (props) => ui.h('button', { ...props, type: 'button' }, 'Blokker'),
      ...extra,
    }, (close) => ui.h('button', { type: 'button', onClick: () => close() }, 'Overskrift'));
  }
  mount(harness());
  const button = () => [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Blokker');
  assert.equal(await waitFor(() => button()), true);
  button().click();
  assert.equal(await waitFor(() => document.querySelector('[role="dialog"]')), true);
  button().click();
  assert.equal(await waitFor(() => !document.querySelector('[role="dialog"]')), true);

  button().click();
  assert.equal(await waitFor(() => document.querySelector('[role="dialog"]')), true);
  dom.window.dispatchEvent(new dom.window.Event('blur'));
  assert.equal(await waitFor(() => !document.querySelector('[role="dialog"]')), true);

  button().click();
  assert.equal(await waitFor(() => document.querySelector('[role="dialog"]')), true);
  const escape = new dom.window.Event('keydown', { bubbles: true, cancelable: true });
  Object.defineProperty(escape, 'key', { value: 'Escape' });
  document.dispatchEvent(escape);
  assert.equal(await waitFor(() => !document.querySelector('[role="dialog"]')), true);
});

test.after(() => {
  root?.unmount();
});

test('on a phone the editor leaves room for the sticky app header so its last row is not below the fold', () => {
  const panel = read('client/panels/site/SiteEditorPanel.jsx');
  assert.match(panel, /className="h-\[calc\(100dvh-3\.5rem\)\] max-h-\[calc\(100dvh-3\.5rem\)\] lg:h-\[100dvh\] lg:max-h-\[100dvh\]/);
});
