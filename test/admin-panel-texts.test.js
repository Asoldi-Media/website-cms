import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importJsx } from './_jsx.js';

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const AREAS = ['settings', 'shop', 'shared'];
const dict = Object.fromEntries(AREAS.map((area) => [area, { nb: read(`client/panels/${area}/nb.json`), en: read(`client/panels/${area}/en.json`) }]));

// The settings pages, the home page and the shop pages, rendered with React's static renderer (the
// first paint, before any data has loaded), with the admin's own i18n state.
const panels = importJsx(`
  export { addTexts, dictionary, getLang, setLang, translate } from './client/i18n/index.js';
  export { PaymentsPanel } from './client/panels/settings/PaymentsPanel.jsx';
  export { ShopFilesPanel, ShopSettingsPanel } from './client/panels/settings/ShopSettingsPanel.jsx';
  export { ShopAbandonedPanel, ShopBookingsPanel, ShopCustomersPanel, ShopOverviewPanel, ShopReviewsPanel, ShopSubscriptionsPanel } from './client/panels/shop/ShopOpsPanels.jsx';
  export { OwnerNote } from './client/panels/shared/shop-ui.jsx';
  export { HomeScreen } from './client/panels/home/screens.jsx';
  export { createElement as h } from 'react';
  export { renderToStaticMarkup } from 'react-dom/server.node';
`);

/** Visible text of static markup: tags dropped, the entities React writes decoded. */
function textOf(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
}

/** Norwegian texts of the area dictionaries that English says differently (whole words, letters only). */
function norwegianOnly() {
  const list = [];
  for (const { nb, en } of Object.values(dict)) {
    for (const [key, value] of Object.entries(nb)) {
      if (typeof value !== 'string' || value === en[key]) continue;
      const plain = value.replace(/\{\w+\}/g, '').trim();
      if (plain.length >= 4 && /\p{L}{3}/u.test(plain)) list.push(plain);
    }
  }
  return list;
}

const ctx = { actor: { name: 'Kari', username: 'kari', rank: 'admin' }, effective: new Set(['shop']), groups: [], authHeaders: () => ({}) };
const noop = () => {};

async function renderAll(lang) {
  const m = await panels;
  m.setLang(lang, { remember: false });
  const props = { authHeaders: () => ({}), setLoading: noop, loading: false, isOwner: true };
  const html = {
    payments: m.renderToStaticMarkup(m.h(m.PaymentsPanel, props)),
    files: m.renderToStaticMarkup(m.h(m.ShopFilesPanel, props)),
    overview: m.renderToStaticMarkup(m.h(m.ShopOverviewPanel, { ...props, onOpen: noop })),
    home: m.renderToStaticMarkup(m.h(m.HomeScreen, { ctx, title: 'Hjem' })),
    bookings: m.renderToStaticMarkup(m.h(m.ShopBookingsPanel, props)),
    customers: m.renderToStaticMarkup(m.h(m.ShopCustomersPanel, props)),
    subscriptions: m.renderToStaticMarkup(m.h(m.ShopSubscriptionsPanel, props)),
    reviews: m.renderToStaticMarkup(m.h(m.ShopReviewsPanel, props)),
    abandoned: m.renderToStaticMarkup(m.h(m.ShopAbandonedPanel, props)),
    staffNote: m.renderToStaticMarkup(m.h(m.OwnerNote, { isOwner: false })),
  };
  m.setLang('nb', { remember: false });
  return Object.fromEntries(Object.entries(html).map(([name, markup]) => [name, textOf(markup)]));
}

test('loading a settings or shop panel adds its texts; the shell dictionary does not carry them', async () => {
  const m = await panels;
  const shell = read('client/i18n/nb.json');
  for (const area of AREAS) {
    for (const [key, value] of Object.entries(dict[area].nb)) {
      assert.ok(!(key in shell), `${key} stays out of the first load`);
      assert.deepEqual(m.dictionary('nb')[key], value, key);
      assert.deepEqual(m.dictionary('en')[key], dict[area].en[key], key);
    }
  }
  assert.equal(m.translate('payments.stripeDue', { count: 1 }, 'en'), 'Stripe needs 1 more detail before you can take payments.');
  assert.equal(m.translate('shopOps.every.week', { count: 2 }, 'nb'), 'hver 2. uke');
  assert.equal(m.translate('shopOps.every.week', { count: 2 }, 'en'), 'every 2 weeks');
});

test('in English, the settings pages, the home page and the shop pages show no Norwegian text', async () => {
  const pages = await renderAll('en');
  const nbOnly = norwegianOnly();
  for (const [name, text] of Object.entries(pages)) {
    for (const nb of nbOnly) assert.ok(!text.includes(nb), `${name} shows "${nb}" in English: ${text.slice(0, 200)}`);
  }
  assert.match(pages.payments, /Loading payments …/);
  assert.match(pages.files, /Files for digital products/);
  assert.match(pages.files, /Import \/ export products \(CSV\)/);
  assert.match(pages.files, /No changes logged\./);
  assert.match(pages.overview, /Sales/);
  assert.match(pages.overview, /Download CSV/);
  assert.match(pages.home, /Hi, Kari\./);
  assert.match(pages.home, /Web orders/);
  assert.match(pages.bookings, /New booking \(phone \/ drop-in\)/);
  assert.match(pages.bookings, /No bookings in the next 30 days\./);
  assert.match(pages.customers, /Customers \(0\)/);
  assert.match(pages.subscriptions, /No subscriptions yet\./);
  assert.match(pages.reviews, /No reviews yet\./);
  assert.match(pages.abandoned, /Abandoned \(expired\)/);
  assert.match(pages.staffNote, /Only the owner \(admin\) can change this\./);
});

test('in Norwegian the same pages keep their Norwegian texts', async () => {
  const pages = await renderAll('nb');
  assert.match(pages.payments, /Laster betalinger …/);
  assert.match(pages.files, /Filer for digitale produkter/);
  assert.match(pages.overview, /Salg/);
  assert.match(pages.overview, /Last ned CSV/);
  assert.match(pages.home, /Hei, Kari\./);
  assert.match(pages.bookings, /Ny time \(telefon \/ drop-in\)/);
  assert.match(pages.customers, /Kunder \(0\)/);
  assert.match(pages.staffNote, /Bare eier \(admin\) kan endre dette\./);
});

test('shop amounts and dates follow the admin language and Oslo time', async () => {
  const shopUi = await importJsx(`
    export { kr, when } from './client/panels/shared/shop-ui.jsx';
    export { setLang } from './client/i18n/index.js';
  `);
  const iso = '2026-07-01T22:30:00Z';
  shopUi.setLang('nb', { remember: false });
  assert.equal(shopUi.kr(12950).replace(/\s/g, ' '), '129,50 kr');
  assert.equal(shopUi.when(iso), '2. juli 2026, 00:30');
  assert.equal(shopUi.when(iso, false), '2.7.2026');
  assert.equal(shopUi.when(''), '—');
  shopUi.setLang('en', { remember: false });
  assert.equal(shopUi.kr(12950).replace(/\s/g, ' '), 'NOK 129.50');
  assert.equal(shopUi.when(iso), '2 Jul 2026, 00:30');
  assert.equal(shopUi.when(iso, false), '02/07/2026');
  shopUi.setLang('nb', { remember: false });
});
