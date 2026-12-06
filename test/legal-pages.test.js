// The generated legal pages: terms, privacy and cookies from a synthetic seller, the processors in use,
// the visit-statistics sentence read from the retention registry, the recorded cookie list and the legal.pages check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnalyticsEventStore } from '../server/analytics-events.js';
import { collectLegalInputs, legalInputsHash, visitStatisticsFrom } from '../server/legal/inputs.js';
import { createPrivacyRegistry } from '../server/privacy/registry.js';
import { registerBuiltInStores } from '../server/privacy/stores.js';
import { RENDERERS } from '../server/legal/templates.js';
import { evaluateLegalPages } from '../server/legal/check.js';
import { createLegalPages } from '../server/legal/service.js';
import { FIRST_PARTY_COOKIES, necessaryNamesAllowed } from '../server/legal/cookie-registry.js';
import { withdrawalParagraph } from '../server/shop/fragments.js';
import { legalAdminView, routeKeyOf } from '../server/view-models/legal.js';
import { ROUTE_KEYS } from '../server/capabilities.js';
import { resolveRoutes } from '../server/routes-map.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures', 'legal');

const SELLER = { legalName: 'Example Handel AS', orgNumber: '123456789', address: 'Eksempelveien 1', postal: '0001', city: 'Testby', email: 'post@example.com', phone: '+47 00 00 00 00', vatRegistered: true };
const shopSettings = (extra = {}) => ({ currency: 'NOK', country: 'NO', seller: SELLER, tax: { pricesIncludeTax: true }, checkout: { buttonText: 'Kjøp nå' }, shipping: { zones: [{ name: 'Norge', countries: ['NO'], methods: [{ type: 'flat', name: 'Post', estimateMinDays: 2, estimateMaxDays: 4 }] }] }, ...extra });
const REGISTRY = (months = 26, action = 'delete') => [
  { id: 'orders', retention: { days: null, action: 'pseudonymize' } },
  { id: 'analytics-events', retention: { days: null, months, action } },
];
const eff = (...keys) => new Set(keys);

function inputs(over = {}) {
  return collectLegalInputs({
    language: 'nb', siteName: 'Example Handel', shopSettings: shopSettings(), shopMode: 'sell',
    effective: eff('site.legalPages', 'shop.shipping', 'forms'), providers: ['stripe'], sections: {}, retention: REGISTRY(),
    visitStatistics: true, emailActive: false, emailParts: {}, links: { terms: '/salgsbetingelser', privacy: '/personvern', cookies: '/informasjonskapsler' },
    ...over,
  });
}
const render = (kind, over) => RENDERERS[kind](inputs(over));
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ');

test('route keys: the three legal keys are appended, resolve to nb and en paths and map to page kinds', () => {
  for (const key of ['legalTerms', 'legalPrivacy', 'legalCookies']) assert.ok(ROUTE_KEYS.includes(key), key);
  const legalAt = ROUTE_KEYS.indexOf('legalTerms');
  assert.deepEqual(ROUTE_KEYS.slice(legalAt, legalAt + 3), ['legalTerms', 'legalPrivacy', 'legalCookies']);
  const nb = resolveRoutes({ version: 2, site: { language: 'nb' }, routes: {}, pages: [] });
  const en = resolveRoutes({ version: 2, site: { language: 'en' }, routes: {}, pages: [] });
  assert.equal(nb.legalTerms, '/salgsbetingelser');
  assert.equal(nb.legalPrivacy, '/personvern');
  assert.equal(nb.legalCookies, '/informasjonskapsler');
  assert.equal(en.legalTerms, '/terms');
  assert.equal(routeKeyOf('privacy'), 'legalPrivacy');
});

test('(a) terms: the seller name and org number are printed and the angrerett text is the checkout text byte for byte', () => {
  let pages = 0;
  for (const language of ['nb', 'en']) {
    const page = render('terms', { language });
    pages += 1;
    assert.ok(page.html.includes('Example Handel AS'), language);
    assert.ok(page.html.includes('123456789'), language);
    assert.match(page.html, /angrerettloven|Right of Withdrawal Act/);
    assert.match(page.html, /forbrukerkjøpsloven|Consumer Purchases Act|Consumer Sales/i);
  }
  assert.equal(pages, 2);
  const checkout = withdrawalParagraph({ checkout: {} }, undefined);
  assert.ok(render('terms', { language: 'nb' }).html.includes(checkout), 'the checkout withdrawal paragraph');
});

test('(a) terms with an owner-written withdrawal text show that text, as the checkout does', () => {
  const settings = shopSettings({ checkout: { buttonText: 'Kjøp', withdrawalText: 'Owner withdrawal text. Fourteen days.' } });
  const page = render('terms', { shopSettings: settings });
  assert.ok(page.html.includes(withdrawalParagraph({ checkout: { withdrawalText: 'Owner withdrawal text. Fourteen days.' } })));
});

test('(b) privacy lists exactly the processors in use; switching an integration on adds one and bumps the version', () => {
  const base = inputs({ providers: [] });
  const withStripe = inputs({ providers: ['stripe'] });
  const withGa = inputs({ providers: ['stripe'], sections: { integrations: { ga4MeasurementId: 'G-ABCD1234' } } });
  const ids = (i) => i.processors.map((row) => row.id);
  assert.deepEqual(ids(base), ['hostinger']);
  assert.deepEqual(ids(withStripe), ['hostinger', 'stripe']);
  assert.deepEqual(ids(withGa), ['hostinger', 'stripe', 'google']);
  assert.notEqual(legalInputsHash('privacy', withStripe), legalInputsHash('privacy', base));
  assert.notEqual(legalInputsHash('privacy', withGa), legalInputsHash('privacy', withStripe));
  assert.equal(legalInputsHash('privacy', withStripe), legalInputsHash('privacy', inputs({ providers: ['stripe'] })));
  const html = RENDERERS.privacy(withStripe).html;
  assert.ok(html.includes('Stripe') && !html.includes('Meta Platforms') && !html.includes('Brevo'));
  const meta = RENDERERS.privacy(inputs({ providers: [], sections: { integrations: { metaPixelId: '1234567890' } } })).html;
  assert.ok(meta.includes('Meta Platforms'));
});

test('(b) a site without a shop has no Stripe and no terms requirement', () => {
  const none = inputs({ shopMode: 'none', providers: ['stripe'] });
  assert.equal(none.processors.some((row) => row.id === 'stripe'), false);
  assert.equal(RENDERERS.privacy(none).html.includes('Stripe'), false);
  const result = evaluateLegalPages({ mode: 'generated', enabled: true, generated: { privacy: true, cookies: true }, sells: none.shop.sells, tier3: false });
  assert.deepEqual(result.required, ['privacy']);
  assert.equal(result.status, 'pass');
});

test('(b) visit statistics: the 26 months come from the registry entry, in nb and en', () => {
  let pagesChecked = 0;
  for (const [language, word] of [['nb', /26 måneder/], ['en', /26 months/]]) {
    const page = render('privacy', { language });
    pagesChecked += 1;
    assert.match(text(page.html), word, language);
  }
  assert.equal(pagesChecked, 2);
  // Another period in a test copy of the registry changes the text; the number is not written in the template.
  const other = text(render('privacy', { retention: REGISTRY(13) }).html);
  assert.match(other, /13 måneder/);
  assert.doesNotMatch(other, /26 måneder/);
  const src = readFileSync(path.join(here, '..', 'server', 'legal', 'templates.js'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /\b26\b/, 'a template with the period written in fails');
  assert.match('const t = "Slettes etter 26 måneder";', /\b26\b/, 'the scan sees a number written into a template');
  // Negative control: a template with the number written in would not follow the registry.
  const writtenIn = () => '26 måneder';
  assert.match(writtenIn(REGISTRY(13)), /26 måneder/);
  assert.doesNotMatch(text(render('privacy', { retention: REGISTRY(13) }).html), /26 måneder/);
  assert.notEqual(visitStatisticsFrom(REGISTRY(13), true).months, 26);
});

test('(b) no deletion sentence with visit statistics off, without the registry entry or without a delete action', () => {
  const cases = [
    ['statistics off', { visitStatistics: false }],
    ['entry missing', { retention: REGISTRY().filter((row) => row.id !== 'analytics-events') }],
    ['no delete action', { retention: REGISTRY(26, 'expire') }],
    ['no period', { retention: [{ id: 'analytics-events', retention: { days: null, months: null, action: 'delete' } }] }],
  ];
  let found = 0;
  let checked = 0;
  for (const [name, over] of cases) {
    for (const language of ['nb', 'en']) {
      const html = text(render('privacy', { ...over, language }).html);
      checked += 1;
      if (/26 (måneder|months)/.test(html)) found += 1;
      assert.doesNotMatch(html, /besøksstatistikk[^.]*slettes|visit statistics[^.]*deleted/i, `${name} ${language}`);
    }
  }
  assert.equal(checked, 8);
  assert.equal(found, 0);
});

test('(b) the privacy registry keeps the 26-month visit-statistics rule the privacy page reads', () => {
  // Checked on the content, not on git history: a release is one squashed commit.
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-legal-retention-'));
  try {
    const registry = createPrivacyRegistry({ dataPath, log: { warn() {} } });
    registerBuiltInStores(registry, {
      store: {},
      shop: { db: { dir: dataPath } },
      events: {},
      emailEngine: {},
      analyticsEvents: createAnalyticsEventStore(dataPath),
    });
    const entry = registry.list().find((row) => row.id === 'analytics-events');
    assert.equal(entry?.retention?.months, 26);
    assert.equal(entry?.retention?.action, 'delete');
  } finally {
    rmSync(dataPath, { recursive: true, force: true });
  }
});

function validateProvenance(list) {
  if (!list || list.kind !== 'recorded-run') return 'kind';
  if (list.script !== 'scripts/consent-smoke.mjs') return 'script';
  if (!Array.isArray(list.presets) || !list.presets.length) return 'presets';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(list.date || '')) return 'date';
  if (!/^[0-9a-f]{40}$/.test(list.commit || '')) return 'commit';
  const ids = Object.keys(list.cookies || {});
  if (!ids.length) return 'empty';
  return ids.every((id) => (list.cookies[id].accept || []).length > 0) ? '' : 'empty preset';
}

test('(c) the committed cookie list records its provenance and holds cookies including cms_consent', () => {
  const list = JSON.parse(readFileSync(path.join(FIXTURES, 'cookies-observed.json'), 'utf8'));
  assert.equal(validateProvenance(list), '');
  const presets = Object.keys(list.cookies);
  assert.ok(presets.length > 0);
  for (const id of presets) assert.ok(list.cookies[id].accept.length > 0, id);
  assert.ok(presets.some((id) => list.cookies[id].accept.includes('cms_consent')));
  // Negative controls built at test time.
  assert.notEqual(validateProvenance({ ...list, kind: 'human' }), '');
  assert.notEqual(validateProvenance({ ...list, kind: 'hand-written' }), '');
  const { kind: _kind, script: _script, ...noProvenance } = list;
  assert.notEqual(validateProvenance(noProvenance), '');
  assert.notEqual(validateProvenance({ ...list, cookies: {} }), '', 'an empty list cannot pass');
});

test('(c) the cookies page lists every recorded cookie and no cookie that was not recorded or marked transient', () => {
  const list = JSON.parse(readFileSync(path.join(FIXTURES, 'cookies-observed.json'), 'utf8'));
  const recorded = new Set(Object.entries(list.cookies).filter(([id]) => id !== 'planted-cookie').flatMap(([, row]) => row.accept));
  assert.ok(recorded.has('cms_consent') && recorded.size > 0);
  const page = inputs({ effective: eff('site.legalPages', 'shop.accounts'), providers: ['stripe'] });
  const first = page.cookies.filter((row) => row.party === 'first');
  const shown = new Set(first.map((row) => row.name));
  for (const name of recorded) assert.ok(shown.has(name), `${name} is listed`);
  for (const row of first) assert.ok(recorded.has(row.name) || row.transient, `${row.name} was recorded or is marked transient`);
  const html = RENDERERS.cookies(page).html;
  for (const name of recorded) assert.ok(html.includes(name), name);
  assert.equal(html.includes('planted_extra'), false);
  assert.ok(necessaryNamesAllowed());
  assert.ok(FIRST_PARTY_COOKIES.length > 0);
});

test('(c) live recording: LEGAL_COOKIES_OBSERVED equals the committed list per preset (added and removed cookie fail)', { skip: !process.env.LEGAL_COOKIES_OBSERVED && 'set LEGAL_COOKIES_OBSERVED to a consent-smoke --cookies-out file' }, () => {
  const committed = JSON.parse(readFileSync(path.join(FIXTURES, 'cookies-observed.json'), 'utf8'));
  const observed = JSON.parse(readFileSync(process.env.LEGAL_COOKIES_OBSERVED, 'utf8'));
  const compare = (a, b) => {
    const ids = Object.keys(b.cookies);
    let compared = 0;
    let cookies = 0;
    for (const id of ids) {
      const want = [...(b.cookies[id]?.accept || [])].sort();
      const got = [...(a.cookies[id]?.accept || [])].sort();
      if (JSON.stringify(want) !== JSON.stringify(got)) return { ok: false, id, compared, cookies };
      compared += 1;
      cookies += got.length;
    }
    return { ok: Object.keys(a.cookies).length === ids.length, compared, cookies };
  };
  const result = compare(observed, committed);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(result.compared > 0 && result.cookies > 0);
  const added = structuredClone(committed);
  added.cookies[Object.keys(added.cookies)[0]].accept.push('cms_extra_added');
  assert.equal(compare(observed, added).ok, false, 'one cookie added must fail');
  const removed = structuredClone(committed);
  removed.cookies[Object.keys(removed.cookies)[0]].accept.pop();
  assert.equal(compare(observed, removed).ok, false, 'one cookie removed must fail');
});

test('(d) the legal.pages check blocks a tier 3 site without legal pages and passes with generated or external ones', () => {
  const none = evaluateLegalPages({ mode: 'generated', enabled: true, generated: {}, tier3: true, sells: true });
  assert.equal(none.status, 'fail');
  assert.equal(none.blocking, true);
  assert.deepEqual(none.missing, ['terms', 'privacy', 'cookies']);
  const generated = evaluateLegalPages({ mode: 'generated', enabled: true, generated: { terms: true, privacy: true, cookies: true }, tier3: true, sells: true });
  assert.equal(generated.status, 'pass');
  assert.deepEqual(generated.templateKept, []);
  const kept = evaluateLegalPages({ mode: 'generated', enabled: true, generated: { terms: true, privacy: true, cookies: true }, tier3: true, sells: true, templateKept: ['privacy'] });
  assert.equal(kept.status, 'pass');
  assert.equal(kept.blocking, false);
  assert.deepEqual(kept.templateKept, ['privacy']);
  const off = evaluateLegalPages({ mode: 'generated', enabled: false, generated: { terms: true, privacy: true, cookies: true }, tier3: true, sells: true });
  assert.equal(off.status, 'fail');
  const external = evaluateLegalPages({ mode: 'external', urls: { terms: 'https://example.com/t', privacy: '/p', cookies: 'https://example.com/c' }, tier3: true, sells: true });
  assert.equal(external.status, 'pass');
  const badUrl = evaluateLegalPages({ mode: 'external', urls: { terms: 'ftp://x', privacy: '/p', cookies: '/c' }, tier3: true, sells: true });
  assert.equal(badUrl.status, 'fail');
  const dead = evaluateLegalPages({ mode: 'external', urls: { terms: '/t', privacy: '/p', cookies: '/c' }, urlStatus: { terms: 404 }, tier3: true, sells: true });
  assert.deepEqual(dead.unreachable, ['terms']);
  const plain = evaluateLegalPages({ mode: 'generated', enabled: true, generated: {}, tier3: false, sells: false });
  assert.equal(plain.status, 'warn');
  assert.equal(plain.blocking, false);
});

test('(d2) a tier 3 site that does not sell needs privacy and cookies only and passes with generated ones', () => {
  const ok = evaluateLegalPages({ mode: 'generated', enabled: true, generated: { privacy: true, cookies: true }, sells: false, tier3: true });
  assert.equal(ok.status, 'pass');
  assert.deepEqual(ok.required, ['privacy', 'cookies']);
  const none = evaluateLegalPages({ mode: 'generated', enabled: true, generated: {}, sells: false, tier3: true });
  assert.equal(none.status, 'fail');
  assert.deepEqual(none.missing, ['privacy', 'cookies']);
});

test('(e) legalKindOf ignores inherited object keys', async () => {
  const { legalKindOf } = await import('../server/view-models/legal.js');
  for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.equal(legalKindOf(key), '');
  assert.equal(legalKindOf('legalTerms'), 'terms');
});

test('(e) nb and en render all three pages, with different text', () => {
  for (const kind of ['terms', 'privacy', 'cookies']) {
    const nb = render(kind, { language: 'nb' });
    const en = render(kind, { language: 'en' });
    assert.ok(nb.html.length > 500 && en.html.length > 500, kind);
    assert.notEqual(nb.title, en.title);
    assert.notEqual(text(nb.html), text(en.html));
  }
});

function service(over = {}, state = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'legal-pages-'));
  const now = Date.parse('2026-11-14T10:00:00Z');
  const sources = {
    language: () => 'nb', siteName: () => 'Example Handel', shopSettings: () => shopSettings(), shopMode: () => state.mode || 'sell',
    effective: () => state.effective || eff('site.legalPages', 'shop.shipping'), providers: () => state.providers || ['stripe'],
    sections: () => state.sections || {}, retention: () => REGISTRY(), visitStatistics: () => true, enabled: () => state.enabled !== false,
    emailActive: () => false, emailParts: () => ({}), embeds: () => false,
    links: () => ({ terms: '/salgsbetingelser', privacy: '/personvern', cookies: '/informasjonskapsler' }), ...over,
  };
  const legal = createLegalPages({ dataPath: dir, clock: () => now, sources, log: { warn() {} } });
  return { legal, dir };
}

test('versions: a changed input bumps the version of that page only and the history keeps at most 20', async () => {
  const state = { providers: ['stripe'] };
  const { legal, dir } = service({}, state);
  try {
    const first = await legal.refresh();
    assert.equal(first.privacy.version, 1);
    assert.equal(first.terms.version, 1);
    const same = await legal.refresh();
    assert.equal(same.privacy.version, 1);
    assert.equal(same.privacy.changed, false);
    state.sections = { integrations: { metaPixelId: '1234567890' } };
    const next = await legal.refresh();
    assert.equal(next.privacy.version, 2);
    assert.equal(next.terms.version, 1);
    for (let i = 0; i < 25; i += 1) {
      state.sections = { integrations: { metaPixelId: '1234567890' }, legal: { returnsDays: 20 + i } };
      await legal.refresh();
    }
    assert.ok(legal.store.history('terms').length <= 20);
    assert.ok(legal.store.history('terms').length > 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('article: a site without a shop gets no terms page; external mode serves nothing and points to the owner address', async () => {
  const noShop = service({}, { mode: 'none' });
  try {
    assert.equal((await noShop.legal.article('terms')).status, 'not-applicable');
    assert.equal((await noShop.legal.article('privacy')).status, 'ok');
    assert.equal((await noShop.legal.article('nope')).status, 'unknown');
  } finally {
    rmSync(noShop.dir, { recursive: true, force: true });
  }
  const ext = service({}, { sections: { legal: { mode: 'external', termsUrl: 'https://example.com/terms' } } });
  try {
    const page = await ext.legal.article('terms');
    assert.equal(page.status, 'external');
    assert.equal(page.url, 'https://example.com/terms');
  } finally {
    rmSync(ext.dir, { recursive: true, force: true });
  }
  const off = service({}, { enabled: false });
  try {
    assert.equal((await off.legal.article('privacy')).status, 'off');
    assert.equal((await off.legal.check({ tier3: true })).status, 'fail');
  } finally {
    rmSync(off.dir, { recursive: true, force: true });
  }
});

test('operator PC golden input: the private preset renders three pages with the seller name and org number', { skip: !process.env.LEGAL_PRIVATE_PRESET && 'set LEGAL_PRIVATE_PRESET to the private preset folder' }, async () => {
  const dir = process.env.LEGAL_PRIVATE_PRESET;
  assert.ok(existsSync(dir), 'preset folder');
  const read = (name) => { try { return JSON.parse(readFileSync(path.join(dir, name), 'utf8')); } catch { return null; } };
  const settings = read('shop-settings.json') || read('shop.json') || {};
  const seller = settings.seller || read('seller.json') || {};
  assert.ok(seller.legalName && seller.orgNumber, 'the preset holds a seller');
  const { legal, dir: data } = service({ shopSettings: () => settings }, {});
  let requested = 0;
  let answering = 0;
  let withSeller = 0;
  try {
    for (const kind of ['terms', 'privacy', 'cookies']) {
      requested += 1;
      const page = await legal.article(kind);
      if (page.status === 'ok') answering += 1;
      const html = page.html || '';
      if ((html.includes(seller.legalName) && html.includes(seller.orgNumber)) || kind === 'cookies') withSeller += 1;
    }
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
  console.log(`pages requested ${requested}, answering 200 ${answering}, with seller ${withSeller}`);
  assert.equal(requested, 3);
  assert.equal(answering, 3);
  assert.equal(withSeller, 3);
});

test('http: the pages are served in the site shell on the route keys and as JSON on /api/cms/legal/:kind', async () => {
  const { withStorefrontSite } = await import('./_storefront-site.js');
  const { shopSettings: saveShopSettings } = await import('./_shop-harness.js');
  await withStorefrontSite(async ({ base, origin, admin }) => {
    await saveShopSettings(base, admin, { seller: SELLER, checkout: { termsUrl: 'https://example.com/terms' } });
    const privacy = await fetch(`${origin}/personvern`);
    assert.equal(privacy.status, 200);
    const html = await privacy.text();
    assert.ok(html.includes('SHELL_HEADER'), 'in the template shell');
    assert.ok(html.includes('Behandlingsansvarlig'));
    const json = await (await fetch(`${base}/legal/privacy?format=json`)).json();
    assert.equal(json.kind, 'privacy');
    assert.equal(json.version, 1);
    assert.equal((await fetch(`${base}/legal/nope`)).status, 404);
    const check = await (await fetch(`${base}/admin/legal/check?tier=3`, { headers: admin })).json();
    assert.equal(check.id, 'legal.pages');
  });
});

test('a template file at the generated path is kept, and a legal seed entry without a file is not', async () => {
  const files = new Set(['/personvern']);
  const mixed = service({
    pages: () => [
      { route: '/salgsbetingelser', kind: 'legal', title: 'Old terms' },
      { route: '/personvern', kind: 'about', title: 'About' },
    ],
    publicHtml: (urlPath) => (files.has(urlPath) ? 'kept.html' : null),
  });
  try {
    const view = legalAdminView(await mixed.legal.status());
    const row = (kind) => view.kinds.find((item) => item.kind === kind);
    assert.equal(Object.hasOwn(row('terms'), 'templatePageKept'), false);
    assert.equal(row('privacy').templatePageKept, '/personvern');
    assert.equal(Object.hasOwn(row('cookies'), 'templatePageKept'), false);
    assert.deepEqual((await mixed.legal.check()).templateKept, ['privacy']);
  }
  finally {
    rmSync(mixed.dir, { recursive: true, force: true });
  }
  const seedOnly = service({
    pages: () => [{ route: '/salgsbetingelser', kind: 'legal', title: 'Old terms' }],
    publicHtml: () => null,
  });
  try {
    const view = legalAdminView(await seedOnly.legal.status());
    for (const row of view.kinds) assert.equal(Object.hasOwn(row, 'templatePageKept'), false);
    assert.deepEqual((await seedOnly.legal.check()).templateKept, []);
  }
  finally {
    rmSync(seedOnly.dir, { recursive: true, force: true });
  }
  const external = service({ publicHtml: () => 'kept.html' }, { sections: { legal: { mode: 'external', privacyUrl: '/personvern' } } });
  try {
    const view = legalAdminView(await external.legal.status());
    for (const row of view.kinds) assert.equal(Object.hasOwn(row, 'templatePageKept'), false);
    assert.deepEqual((await external.legal.check()).templateKept, []);
  }
  finally {
    rmSync(external.dir, { recursive: true, force: true });
  }
});

test('terms on a site that does not sell do not name the template file at /salgsbetingelser', async () => {
  const noShop = service({
    pages: () => [
      { route: '/salgsbetingelser', kind: 'legal', title: 'Old terms' },
      { route: '/personvern', kind: 'about', title: 'Old privacy' },
    ],
    publicHtml: (urlPath) => (urlPath === '/salgsbetingelser' || urlPath === '/personvern' ? 'kept.html' : null),
  }, { mode: 'none' });
  try {
    const view = legalAdminView(await noShop.legal.status());
    const row = (kind) => view.kinds.find((item) => item.kind === kind);
    assert.equal(row('terms').applicable, false);
    assert.equal(Object.hasOwn(row('terms'), 'templatePageKept'), false);
    assert.equal(row('privacy').templatePageKept, '/personvern');
    assert.deepEqual((await noShop.legal.check()).templateKept, ['privacy']);
  }
  finally {
    rmSync(noShop.dir, { recursive: true, force: true });
  }
});

test('refresh while legal pages are off forgets freshness so the next request regenerates', async () => {
  let on = true;
  const state = { sections: {} };
  const { legal, dir } = service({ enabled: () => on, sections: () => state.sections });
  try {
    const first = await legal.article('privacy');
    assert.equal(first.status, 'ok');
    assert.equal(first.html.includes('Meta Platforms'), false);
    on = false;
    await legal.refresh({ fetchClauses: true });
    state.sections = { integrations: { metaPixelId: '1234567890' } };
    on = true;
    const next = await legal.article('privacy');
    assert.equal(next.status, 'ok');
    assert.ok(next.html.includes('Meta Platforms'));
  }
  finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the legal page names the template page visitors see, and hides fetching clauses while the feature is off', async () => {
  const { parseHTML } = await import('linkedom');
  const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    Element: globalThis.Element,
    MutationObserver: globalThis.MutationObserver,
    fetch: globalThis.fetch,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  globalThis.window = dom.window;
  globalThis.document = dom.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.Element = dom.window.Element;
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  const { LegalPagesPage, h, createRoot } = await import('./_jsx.js').then((mod) => mod.importJsx(`
    export { LegalPagesPage } from './client/panels/settings/LegalPagesPage.jsx';
    export { createElement as h } from 'react';
    export { createRoot } from 'react-dom/client';
  `));
  const legal = (replaces) => ({
    enabled: true,
    settings: { mode: 'generated', returnsDays: 14, complaintsEmail: '', termsUrl: '', privacyUrl: '', cookiesUrl: '' },
    extra: { terms: '', privacy: '', cookies: '' },
    sellerMissing: [],
    check: { status: 'pass', blocking: false, missing: [], unreachable: [] },
    clauses: { inUse: false, cached: false },
    kinds: [
      { kind: 'terms', applicable: true, version: 1, path: '/salgsbetingelser', ...(replaces ? { templatePageKept: '/salgsbetingelser' } : {}) },
      { kind: 'privacy', applicable: true, version: 1, path: '/personvern' },
      { kind: 'cookies', applicable: true, version: 1, path: '/informasjonskapsler' },
    ],
  });
  const warning = 'Malen har en egen side på /salgsbetingelser, så besøkende ser den siden og ikke den genererte. For å vise den genererte teksten der må malens side fjernes (send en endringsforespørsel), eller bruk egne adresser.';
  const respond = (body) => {
    const text = JSON.stringify(body);
    return { ok: true, status: 200, headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) }, json: async () => JSON.parse(text), text: async () => text };
  };
  const app = document.getElementById('app');
  let root = null;
  const show = async (body, until) => {
    if (root) root.unmount();
    app.replaceChildren();
    globalThis.fetch = async () => respond(body);
    root = createRoot(app);
    root.render(h(LegalPagesPage, { ctx: { isOwner: true } }));
    for (let i = 0; i < 30 && !document.body.textContent.includes(until); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  try {
    await show(legal(true), 'Malen har en egen side');
    const html = document.body.innerHTML;
    assert.ok(html.includes(warning), html);
    assert.ok(html.indexOf(warning) < html.indexOf('data-legal-kind'), 'the warning sits above the list');
    assert.ok(document.body.textContent.includes('Hent klausulene på nytt'));
    await show(legal(false), 'Juridiske sider');
    assert.equal(document.body.textContent.includes('Malen har en egen side'), false);
    await show({ ...legal(true), enabled: false }, 'Juridiske sider er slått av');
    assert.equal(document.body.textContent.includes('Hent klausulene på nytt'), false);
  }
  finally {
    if (root) root.unmount();
    for (const [key, value] of Object.entries(previous)) globalThis[key] = value;
  }
});

test('clauses: the hub answer is cached; disabled, offline and malformed answers keep the last cached one', async () => {
  const { createClauseSource } = await import('../server/legal/clauses.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'legal-clauses-'));
  const good = { ok: true, mode: 'auto', hash: 'sha256:abc', version: 3, clauses: [{ id: 'dpa', version: 1, title: 'Databehandler', paragraphs: ['Asoldi behandler opplysninger etter instruks.'] }], subprocessors: [{ id: 'host', name: 'Hostinger', entity: 'Hostinger', region: 'EU', transfer: '', role: 'hosting' }] };
  let answer = { status: 200, body: good };
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers });
    if (answer.throws) throw new Error('offline');
    return { status: answer.status, json: async () => answer.body };
  };
  try {
    const source = createClauseSource({ dataPath: dir, hubUrl: 'https://hub.example.com/', siteKey: 'site-a', fetchImpl });
    assert.equal(source.cached('nb'), null);
    const first = await source.refresh({ language: 'nb', features: ['shop', 'forms'] });
    assert.equal(first.source, 'hub');
    assert.match(seen[0].url, /^https:\/\/hub\.example\.com\/api\/hub\/legal\/clauses\?language=nb&features=forms%2Cshop$/);
    assert.equal(source.cached('nb').hash, 'sha256:abc');
    assert.equal(source.cached('en'), null, 'the cache is per language');
    for (const next of [{ status: 404, body: { code: 'disabled' } }, { status: 401, body: {} }, { status: 200, body: { ok: true } }, { throws: true }]) {
      answer = next;
      const result = await source.refresh({ language: 'nb' });
      assert.equal(result.source, 'cache', JSON.stringify(next));
      assert.equal(source.cached('nb').hash, 'sha256:abc');
    }
    // The privacy page prints the clauses only in auto mode.
    const withClauses = (mode) => RENDERERS.privacy(inputs({ clauses: { ...good, mode } })).html;
    assert.ok(withClauses('auto').includes('Asoldi behandler opplysninger etter instruks.'));
    assert.equal(withClauses('shadow').includes('Asoldi behandler opplysninger etter instruks.'), false);
    const noCache = createClauseSource({ dataPath: mkdtempSync(path.join(tmpdir(), 'legal-clauses-')), hubUrl: 'https://hub.example.com', siteKey: 'x', fetchImpl });
    answer = { status: 404, body: {} };
    assert.equal((await noCache.refresh({ language: 'nb' })).source, 'none');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
