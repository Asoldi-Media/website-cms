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
  deviceFrame,
  deviceLabelKey,
  frameStyle,
  layoutMode,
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
function renderInspector(props) {
  closes = 0;
  mount(ui.h(ui.SiteEditorInspector, {
    onTextChange() {},
    onHrefChange() {},
    onPickMedia() {},
    onSectionAction() {},
    onOpenTab() {},
    onProductPriceSave() {},
    onClose() { closes += 1; },
    ...props,
  }));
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
      if (presentation === 'sheet') assert.equal(dialog.getAttribute('aria-modal'), 'true');
    }
  }
});

test.after(() => {
  root?.unmount();
});
