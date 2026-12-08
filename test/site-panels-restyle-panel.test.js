// Forms, inbox, pages and media screens: fixture states, the same calls as before, and the field caps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { importJsx } from './_jsx.js';
import { hasJargon } from '../scripts/jargon-check.mjs';
import {
  CREDIT_MAX,
  CAPTION_MAX,
  canDeleteMedia,
  clampMediaText,
  fileOverLimit,
  findMediaUses,
  uploadAllowed,
} from '../client/panels/site/media-model.js';
import {
  inboxCsv,
  kindKey,
  pageSeoStatus,
  purposeKey,
  sortPages,
  visibleSubmissions,
} from '../client/panels/site/forms-model.js';

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const nb = read('client/panels/site/nb.json');
const en = read('client/panels/site/en.json');
const shellNb = read('client/i18n/nb.json');
const shellEn = read('client/i18n/en.json');

const NEW_FILES = [
  'client/panels/site/FormsPage.jsx',
  'client/panels/site/InboxPage.jsx',
  'client/panels/site/PagesPage.jsx',
  'client/panels/site/MediaPage.jsx',
  'client/panels/site/forms-model.js',
  'client/panels/site/media-model.js',
  'client/panels/site/screens.jsx',
];

const SITE = {
  site: { name: 'Eksempelbakeriet' },
  generatedAt: '2026-03-01T00:00:00.000Z',
  forms: [
    { id: 'news', label: 'Nyhetsbrev', purpose: 'newsletter', destination: { type: 'list', listName: 'Nyheter' }, count: 2, pages: ['/'] },
    { id: 'contact', label: 'Kontaktskjema', purpose: 'contact', destination: { type: 'inbox' }, count: 1, unread: 1, pages: ['/kontakt'] },
  ],
};

const MESSAGES = [
  { id: 'm1', formId: 'contact', formLabel: 'Kontaktskjema', name: 'Nora Eksempel', email: 'nora@example.invalid', subject: 'Hei', message: 'En melding', page: '/kontakt', read: false, createdAt: '2026-04-01T10:00:00.000Z', extra: { Firma: 'Eksempelbakeriet' } },
  { id: 'm2', formId: 'other', formLabel: 'Annet', name: 'Per Eksempel', email: 'per@example.invalid', subject: 'Takk', message: 'Kort tekst', page: '/', read: true, createdAt: '2026-04-02T10:00:00.000Z' },
];

const PAGES = {
  pages: [
    { route: '/', title: 'Hjem', kind: 'home', inNav: true },
    { route: '/om', title: 'Om oss', kind: 'about', inNav: true },
    { route: '/produkt', title: 'Produkt', kind: 'product-page', isTemplate: true, inNav: false },
    { route: '/tom', title: '', kind: 'other', inNav: false },
  ],
  content: [
    { kind: 'blog-index', path: '/blog', route: '', source: 'cms' },
    { kind: 'blog-post', path: '/blog/:slug', route: '/innlegg', source: 'client' },
  ],
  forms: [{ id: 'contact', label: 'Kontaktskjema', pages: ['/'] }],
  seoPages: [{ route: '/om', indexable: false }],
  generatedAt: '2026-03-01T00:00:00.000Z',
};

const FILES = [
  { name: 'brod.png', url: '/api/cms/uploads/brod.png', size: 2048, kind: 'image', mime: 'image/png', alt: 'Brod', credit: 'Foto', caption: 'Et brod', width: 32, height: 16, rightsConfirmed: { by: 'ada', at: '2026-01-01T00:00:00.000Z' }, origin: 'upload' },
  { name: 'logo.png', url: '/logo.png', size: 100, kind: 'image', mime: 'image/png', alt: '', credit: '', caption: '', width: null, height: null, rightsConfirmed: null, origin: 'site' },
];

function source(file) {
  return readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
}

function dictValues(dict) {
  const out = [];
  for (const value of Object.values(dict || {})) {
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object') out.push(...dictValues(value));
  }
  return out;
}

function known(key) {
  return (Object.prototype.hasOwnProperty.call(nb, key) && Object.prototype.hasOwnProperty.call(en, key))
    || (Object.prototype.hasOwnProperty.call(shellNb, key) && Object.prototype.hasOwnProperty.call(shellEn, key));
}

test('credit stops at 200 characters and caption stops at 500', () => {
  assert.equal(CREDIT_MAX, 200);
  assert.equal(CAPTION_MAX, 500);
  assert.equal(clampMediaText('a'.repeat(250), CREDIT_MAX).length, 200);
  assert.equal(clampMediaText('b'.repeat(600), CAPTION_MAX).length, 500);
  assert.equal(clampMediaText('kort', CREDIT_MAX), 'kort');
  assert.equal(fileOverLimit([{ name: 'stor.png', size: 30 }], 25)?.name, 'stor.png');
  assert.equal(fileOverLimit([{ name: 'liten.png', size: 10 }], 25), null);
});

test('upload waits for the rights tick unless the session is support', () => {
  assert.equal(uploadAllowed({ rights: false, support: false }), false);
  assert.equal(uploadAllowed({ rights: true, support: false }), true);
  assert.equal(uploadAllowed({ rights: false, support: true }), true);
  assert.equal(canDeleteMedia({ rank: 'writer' }), false);
  assert.equal(canDeleteMedia({ rank: 'employee' }), true);
  assert.equal(canDeleteMedia({ rank: 'admin' }), true);
  assert.equal(canDeleteMedia({}), true);
});

test('usage check finds a product or a post that stores the file', () => {
  const item = { name: 'brod.png', url: '/api/cms/uploads/brod.png', origin: 'upload' };
  const hits = findMediaUses(item, {
    products: [{ name: 'Bolle', imageUrl: '/api/cms/uploads/brod.png' }, { name: 'Annet', imageUrl: '/annet.png' }],
    posts: [{ title: 'Oppskrift', featuredImage: '/api/cms/uploads/brod.png' }],
  });
  assert.deepEqual(hits.map((hit) => hit.label), ['Bolle', 'Oppskrift']);
  assert.equal(findMediaUses({ name: 'logo.png', url: '/logo.png', origin: 'site' }, { products: [] }).length, 0);
});

test('inbox export, page order and search visibility match the previous screens', () => {
  const csv = inboxCsv(MESSAGES);
  assert.equal(csv.split('\n')[0], 'createdAt,name,email,subject,message,form,page,read');
  assert.equal(csv.includes('"Nora Eksempel"'), true);
  assert.equal(csv.includes('"Kontaktskjema"'), true);
  assert.equal(visibleSubmissions(MESSAGES, { query: 'takk' }).map((row) => row.id).join(), 'm2');
  assert.equal(visibleSubmissions(MESSAGES, { formId: 'contact' }).length, 1);
  const ordered = sortPages(PAGES.pages).map((page) => page.route);
  assert.equal(ordered[0], '/');
  assert.equal(pageSeoStatus(PAGES.pages[0], PAGES.seoPages), 'ready');
  assert.equal(pageSeoStatus(PAGES.pages[1], PAGES.seoPages), 'hidden');
  assert.equal(pageSeoStatus(PAGES.pages[2], PAGES.seoPages), 'template');
  assert.equal(pageSeoStatus(PAGES.pages[3], PAGES.seoPages), 'missing');
  assert.equal(kindKey('nope'), 'other');
  assert.equal(purposeKey('nope'), 'other');
});

test('new screens have no dialog, raw fetch or hex colour, and every text key exists in both languages', () => {
  assert.deepEqual(Object.keys(nb).sort(), Object.keys(en).sort());
  const banned = /\balert\s*\(|\bconfirm\s*\(|\bfetch\s*\(|#[0-9a-fA-F]{3,8}\b/;
  const keys = new Set();
  for (const file of NEW_FILES) {
    const text = source(file);
    assert.equal(banned.test(text), false, file);
    for (const match of text.matchAll(/\bt\(\s*'([^']+)'/g)) keys.add(match[1]);
  }
  assert.equal(source('client/panels/site/screens.jsx').includes('GeneralPanel'), false);
  assert.equal(source('client/panels/site/screens.jsx').includes('PagesPanel'), false);
  assert.equal(source('client/panels/site/screens.jsx').includes('MediaPanel'), false);
  assert.equal(source('client/panels/site/screens.jsx').includes('WizardBuilder'), true);
  assert.equal(source('client/panels/site/screens.jsx').includes('SiteEditorPanel'), true);
  for (const key of keys) assert.equal(known(key), true, key);
  for (const kind of ['home', 'about', 'services', 'menu', 'pricing', 'gallery', 'faq', 'contact', 'cta', 'blog-index', 'blog-post', 'product-index', 'product-page', 'legal', 'other']) {
    assert.equal(known(`sitePages.kind.${kind}`), true, kind);
  }
  for (const status of ['ready', 'hidden', 'template', 'missing']) assert.equal(known(`sitePages.seo.${status}`), true, status);
  for (const purpose of ['newsletter', 'contact', 'booking', 'order', 'search', 'login', 'other']) assert.equal(known(`siteForms.purpose.${purpose}`), true, purpose);
  for (const id of ['all', 'image', 'video', 'audio', 'document']) assert.equal(known(`siteMedia.filter.${id}`), true, id);
  for (const kind of ['image', 'video', 'audio', 'document', 'other']) assert.equal(known(`siteMedia.kind.${kind}`), true, kind);
  const words = /wave|ticket|cursor|asoldi/i;
  for (const value of [...dictValues(nb), ...dictValues(en)]) {
    assert.equal(hasJargon(value), false, value);
    assert.equal(words.test(value), false, value);
  }
});

function response(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => (typeof body === 'string' ? JSON.parse(text) : body),
    text: async () => text,
  };
}

const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
dom.window.location = { hash: '#/', pathname: '/admin', search: '', origin: 'http://localhost', href: 'http://localhost/admin#/' };
globalThis.window = dom.window;
globalThis.document = dom.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
if (!globalThis.URL.createObjectURL) globalThis.URL.createObjectURL = () => 'blob:inbox';
if (!globalThis.URL.revokeObjectURL) globalThis.URL.revokeObjectURL = () => {};

const ui = await importJsx(`
  export { FormsPage } from './client/panels/site/FormsPage.jsx';
  export { InboxPage } from './client/panels/site/InboxPage.jsx';
  export { PagesPage } from './client/panels/site/PagesPage.jsx';
  export { MediaPage } from './client/panels/site/MediaPage.jsx';
  export { FormsScreen, PagesScreen, MediaScreen } from './client/panels/site/screens.jsx';
  export { configureApi } from './client/api.js';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

ui.setLang('nb', { remember: false });

function setValue(el, value) {
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onChange = propsKey && el[propsKey].onChange;
  if (onChange) onChange({ target: { value, checked: value === true }, currentTarget: { value } });
}

function click(el) {
  const propsKey = Object.keys(el).find((name) => name.startsWith('__reactProps'));
  const onClick = propsKey && el[propsKey].onClick;
  if (onClick) onClick({ preventDefault() {}, target: el, currentTarget: el });
  else el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
}

function byLabel(text) {
  const label = [...document.querySelectorAll('label')].find((el) => el.textContent.trim() === text);
  if (!label) return null;
  const id = label.getAttribute('for');
  if (id) return document.getElementById(id);
  return label.querySelector('input,textarea,select');
}

function buttonByText(text, root = document) {
  return [...root.querySelectorAll('button')].find((el) => el.textContent.trim() === text);
}

async function until(fn, times = 40) {
  for (let i = 0; i < times; i += 1) {
    if (fn()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return false;
}

let root = null;
const calls = [];

function stub(handler) {
  calls.length = 0;
  ui.configureApi({
    fetch: async (url, init) => {
      const hit = { url: String(url), method: init?.method || 'GET', body: init?.body };
      calls.push(hit);
      return handler(hit);
    },
    toast: () => {},
    onUnauthorized: () => {},
    onFeatureOff: () => {},
  });
}

async function render(Component, props) {
  if (root) {
    root.unmount();
    root = null;
  }
  const app = document.getElementById('app');
  app.replaceChildren();
  document.body.querySelectorAll('[role="dialog"],[role="alertdialog"]').forEach((node) => node.remove());
  root = ui.createRoot(app);
  root.render(ui.h(Component, props));
  await until(() => (document.body.textContent || '').trim());
  return root;
}

test('forms render empty, list and error, and the list reads the site', async () => {
  stub(() => response(200, { forms: [] }));
  await render(ui.FormsPage, { site: { forms: [], site: { name: 'Eksempelbakeriet' } } });
  assert.equal(document.querySelector('[data-screen="forms"]').getAttribute('data-state'), 'empty');
  assert.match(document.body.textContent, /Ingen påmeldingsskjema/);
  assert.match(document.body.textContent, /Ingen kontaktskjema/);

  await render(ui.FormsPage, { site: SITE });
  assert.equal(document.querySelector('[data-screen="forms"]').getAttribute('data-state'), 'list');
  assert.match(document.body.textContent, /Nyhetsbrev/);
  assert.match(document.body.textContent, /Kontaktskjema/);
  assert.match(document.body.textContent, /Nyheter/);
  const picked = [];
  await render(ui.FormsPage, { site: SITE, onSelectForm: (id) => picked.push(id) });
  click([...document.querySelectorAll('button')].find((el) => el.textContent.includes('Kontaktskjema')));
  assert.deepEqual(picked, ['contact']);

  await render(ui.FormsPage, { problem: 'Skjemaene svarte ikke' });
  assert.equal(document.querySelector('[data-screen="forms"]').getAttribute('data-state'), 'error');
  assert.match(document.body.textContent, /Skjemaene svarte ikke/);

  stub((hit) => {
    assert.equal(hit.method, 'GET');
    assert.match(hit.url, /\/site$/);
    return response(200, SITE);
  });
  await render(ui.FormsPage, {});
  assert.equal(await until(() => document.body.textContent.includes('Nyhetsbrev')), true);
  assert.equal(calls.length, 1);
});

test('inbox renders empty, list and error, and search, export, read and delete use the same calls', async () => {
  await render(ui.InboxPage, { submissions: [] });
  assert.equal(document.querySelector('[data-screen="inbox"]').getAttribute('data-state'), 'empty');
  assert.match(document.body.textContent, /Ingen meldinger ennå/);

  await render(ui.InboxPage, { problem: 'Innboksen svarte ikke' });
  assert.equal(document.querySelector('[data-screen="inbox"]').getAttribute('data-state'), 'error');
  assert.match(document.body.textContent, /Innboksen svarte ikke/);

  stub((hit) => response(hit.method === 'PUT' ? 200 : 204, hit.method === 'PUT' ? { id: 'm1', read: true } : ''));
  await render(ui.InboxPage, { submissions: MESSAGES });
  assert.equal(document.querySelector('[data-screen="inbox"]').getAttribute('data-state'), 'list');
  assert.match(document.body.textContent, /Nora Eksempel/);
  assert.match(document.body.textContent, /nora@example\.invalid/);
  assert.match(document.body.textContent, /Eksempelbakeriet/);
  const before = calls.length;
  click(buttonByText('Eksporter'));
  assert.equal(calls.length, before);

  const search = () => document.querySelector('[data-screen="inbox"] input[type="search"]');
  setValue(search(), 'Takk');
  assert.equal(await until(() => !document.body.textContent.includes('Nora Eksempel') && document.body.textContent.includes('Per Eksempel')), true);

  setValue(search(), '');
  await until(() => document.body.textContent.includes('Nora Eksempel'));
  click(document.querySelector('[aria-label="Merk som lest"]'));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'PUT' && hit.url.includes('/submissions/m1'))), true);
  const put = calls.find((hit) => hit.method === 'PUT');
  assert.deepEqual(JSON.parse(put.body), { read: true });

  click(buttonByText('Slett'));
  assert.equal(await until(() => document.querySelector('[role="alertdialog"]')), true);
  click(buttonByText('Slett', document.querySelector('[role="alertdialog"]')));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'DELETE' && hit.url.includes('/submissions/m1'))), true);

  stub(() => response(500, { message: 'nede' }));
  await render(ui.InboxPage, {});
  assert.equal(await until(() => document.querySelector('[data-state="error"]')), true);
  assert.equal(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/submissions')), true);
});

test('pages render empty, list and error, edit opens the editor, and the list reads the same pages call', async () => {
  await render(ui.PagesPage, { data: { pages: [], content: [] } });
  assert.equal(document.querySelector('[data-screen="pages"]').getAttribute('data-state'), 'empty');
  assert.match(document.body.textContent, /Ingen sider/);

  await render(ui.PagesPage, { problem: 'Sidene svarte ikke' });
  assert.equal(document.querySelector('[data-screen="pages"]').getAttribute('data-state'), 'error');
  assert.match(document.body.textContent, /Sidene svarte ikke/);

  const opened = [];
  await render(ui.PagesPage, { data: PAGES, onOpenPage: (route) => opened.push(route) });
  assert.equal(document.querySelector('[data-screen="pages"]').getAttribute('data-state'), 'list');
  assert.equal(document.querySelector('[data-seo="ready"]')?.textContent, 'Klar');
  assert.equal(document.querySelector('[data-seo="hidden"]')?.textContent, 'Skjult');
  assert.equal(document.querySelector('[data-seo="template"]')?.textContent, 'Mal');
  assert.equal(document.querySelector('[data-seo="missing"]')?.textContent, 'Mangler tittel');
  assert.match(document.body.textContent, /Forside/);
  assert.match(document.body.textContent, /Kontaktskjema/);
  assert.match(document.body.textContent, /CMS-mal/);
  assert.match(document.body.textContent, /Sidens egen side/);
  const edit = [...document.querySelectorAll('a')].find((el) => el.textContent.trim() === 'Rediger' && decodeURIComponent(el.getAttribute('href') || '').includes('/om'));
  assert.ok(edit);
  click(edit);
  assert.deepEqual(opened, ['/om']);
  const view = [...document.querySelectorAll('a')].find((el) => el.textContent.trim() === 'Vis' && el.getAttribute('href') === '/om');
  assert.ok(view);

  stub((hit) => {
    if (hit.url.includes('/content-pages')) return response(200, { pages: PAGES.pages, content: PAGES.content });
    if (hit.url.endsWith('/site')) return response(200, { forms: PAGES.forms, seo: { pages: PAGES.seoPages }, generatedAt: PAGES.generatedAt, site: { name: 'Eksempelbakeriet' } });
    return response(404, { message: 'missing' });
  });
  await render(ui.PagesPage, { onOpenPage() {} });
  assert.equal(await until(() => document.body.textContent.includes('Forside')), true);
  assert.equal(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/content-pages')), true);
  assert.equal(calls.some((hit) => hit.method === 'GET' && hit.url.endsWith('/site')), true);
});

test('media renders empty, list and error, caps the fields, and requires the rights tick before upload', async () => {
  await render(ui.MediaPage, { items: [], actor: { rank: 'admin' } });
  assert.equal(document.querySelector('[data-screen="media"]').getAttribute('data-state'), 'empty');
  assert.match(document.body.textContent, /Ingen filer ennå/);
  const credit = document.getElementById('upload-credit');
  const caption = document.getElementById('upload-caption');
  const file = document.getElementById('upload-file');
  assert.match(credit.outerHTML, /maxLength="200"/);
  assert.match(caption.outerHTML, /maxLength="500"/);
  assert.equal(file.disabled, true);
  setValue(credit, 'c'.repeat(250));
  setValue(caption, 'd'.repeat(600));
  assert.equal(await until(() => document.getElementById('upload-credit').value.length === 200 && document.getElementById('upload-caption').value.length === 500), true);

  stub(() => response(201, { items: [] }));
  const propsKey = Object.keys(file).find((name) => name.startsWith('__reactProps'));
  file[propsKey].onChange({ target: { files: [new File(['x'], 'photo.png', { type: 'image/png' })], value: '' } });
  await until(() => document.body.textContent.includes('Kryss av'));
  assert.equal(calls.some((hit) => hit.method === 'POST'), false);

  const box = byLabel('Jeg har rett til å bruke bildet');
  box[Object.keys(box).find((name) => name.startsWith('__reactProps'))].onChange({ target: { checked: true } });
  assert.equal(await until(() => document.getElementById('upload-file').disabled === false), true);
  const input = document.getElementById('upload-file');
  input[Object.keys(input).find((name) => name.startsWith('__reactProps'))].onChange({
    target: { files: [new File(['x'], 'photo.png', { type: 'image/png' })], value: '' },
  });
  assert.equal(await until(() => calls.some((hit) => hit.method === 'POST' && hit.url.includes('/media'))), true);
  const posted = calls.find((hit) => hit.method === 'POST');
  assert.equal(posted.body.get('rightsConfirmed'), 'true');
  assert.equal(posted.body.get('credit').length, 200);
  assert.equal(posted.body.get('caption').length, 500);

  await render(ui.MediaPage, { items: [], actor: { rank: 'admin' }, support: true });
  assert.equal(document.getElementById('upload-file').disabled, false);

  await render(ui.MediaPage, { problem: 'Filene svarte ikke' });
  assert.equal(document.querySelector('[data-screen="media"]').getAttribute('data-state'), 'error');
  assert.match(document.body.textContent, /Filene svarte ikke/);
});

test('media delete checks products and posts, then uses the same delete call', async () => {
  stub((hit) => {
    if (hit.url.includes('/products')) return response(200, [{ name: 'Bolle', imageUrl: '/api/cms/uploads/brod.png' }]);
    if (hit.url.includes('/admin/posts')) return response(200, []);
    if (hit.method === 'DELETE') return response(200, { ok: true });
    if (hit.method === 'PATCH') return response(200, { item: { ...FILES[0], alt: 'Rundt brod' } });
    return response(200, { items: FILES, maxBytes: 1024 });
  });
  await render(ui.MediaPage, { items: FILES, actor: { rank: 'admin' } });
  assert.equal(document.querySelector('[data-screen="media"]').getAttribute('data-state'), 'list');
  assert.match(document.body.textContent, /brod\.png/);
  assert.match(document.body.textContent, /32 × 16|32/);
  const tile = [...document.querySelectorAll('button')].find((el) => el.textContent.includes('brod.png'));
  click(tile);
  assert.equal(await until(() => byLabel('Alternativ tekst')), true);
  const alt = byLabel('Alternativ tekst');
  setValue(alt, 'Rundt brod');
  assert.equal(await until(() => buttonByText('Lagre')), true);
  click(buttonByText('Lagre'));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'PATCH' && hit.url.includes('/media/brod.png'))), true);
  const patch = JSON.parse(calls.find((hit) => hit.method === 'PATCH').body);
  assert.equal(patch.alt, 'Rundt brod');
  assert.equal(patch.credit, 'Foto');
  assert.equal(patch.caption, 'Et brod');
  assert.equal(patch.rightsConfirmed, true);

  click([...document.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Slett'));
  assert.equal(await until(() => document.body.textContent.includes('Bolle')), true);
  assert.equal(calls.some((hit) => hit.url.includes('/products')), true);
  assert.equal(calls.some((hit) => hit.url.includes('/admin/posts')), true);
  click(buttonByText('Slett', document.querySelector('[role="alertdialog"]')));
  assert.equal(await until(() => calls.some((hit) => hit.method === 'DELETE' && hit.url.includes('/media/brod.png'))), true);

  const box = byLabel('Velg logo.png');
  assert.equal(box, null);
  click([...document.querySelectorAll('button')].find((el) => el.textContent.includes('logo.png')));
  assert.equal(await until(() => document.body.textContent.includes('lå på siden')), true);

  await render(ui.MediaPage, { items: [FILES[0]], actor: { rank: 'writer' } });
  assert.equal(byLabel('Velg brod.png'), null);
  click([...document.querySelectorAll('button')].find((el) => el.textContent.includes('brod.png')));
  await until(() => document.body.textContent.includes('Alternativ tekst'));
  assert.equal(buttonByText('Slett') ?? null, null);
});

test('the forms, pages and media screens are the ones the routes render', async () => {
  stub((hit) => {
    if (hit.url.endsWith('/site')) return response(200, SITE);
    if (hit.url.includes('/submissions')) return response(200, MESSAGES);
    if (hit.url.includes('/content-pages')) return response(200, { pages: PAGES.pages, content: PAGES.content });
    if (hit.url.includes('/media')) return response(200, { items: FILES, maxBytes: 1024 });
    return response(200, {});
  });
  await render(ui.FormsScreen, { ctx: { siteName: 'Eksempelbakeriet', authHeaders() { return {}; } }, title: 'Skjemaer og innboks' });
  assert.equal(await until(() => document.body.textContent.includes('Nyhetsbrev') && document.body.textContent.includes('Nora Eksempel')), true);
  assert.match(document.body.textContent, /Skjemaer og innboks/);

  await render(ui.PagesScreen, { title: 'Sider' });
  assert.equal(await until(() => document.body.textContent.includes('Hjem')), true);

  await render(ui.MediaScreen, { ctx: { actor: { rank: 'admin' } }, title: 'Media' });
  assert.equal(await until(() => document.body.textContent.includes('brod.png')), true);
  assert.equal(calls.some((hit) => hit.method === 'GET' && hit.url.includes('/media')), true);
});
