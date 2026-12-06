// The analytics overview passes a hub `seo` block through, and the page draws it only when it is an object.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { bearer, bootCms, listen, postJson } from './_cms-boot.js';
import { importJsx } from './_jsx.js';
import { HIDDEN_EMAIL, HIDDEN_NOTE, LAST_RUN_AT, NEXT_RUN_AT, NORWEGIAN_URL, SEO } from './fixtures/analytics-seo.mjs';

process.env.NODE_ENV = 'test';

const SITE_KEY = 'seo-tab-site';
const OVERVIEW_KEYS = ['access', 'cta', 'ecommerce', 'gbp', 'goals', 'localTraffic', 'maps', 'range', 'seo', 'settings', 'subject', 'traffic'];
const HUB_BASE = {
  goals: { mainCtaText: 'Ring oss', ctaPath: '/kontakt' },
  maps: { summary: { bestPosition: 3 }, queries: [] },
  gbp: null,
  subject: { name: 'Månevik verksted', address: 'Eksempelveien 1, Månevik' },
  traffic: { visits: 12, pageviews: 20, uniqueVisitors: 9, series: [] },
};

function filesContaining(dir, needle) {
  const found = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const file = path.join(current, name);
      if (statSync(file).isDirectory()) walk(file);
      else if (readFileSync(file, 'utf8').includes(needle)) found.push(file);
    }
  };
  walk(dir);
  return found;
}

async function login(base) {
  for (let i = 0; i < 20; i += 1) {
    const res = await postJson(`${base}/admin/login`, { username: 'admin', password: TEST_ADMIN_PASSWORD });
    if (res.status === 200 && res.data?.token) return bearer(res.data.token);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('login failed');
}

async function stubHub(state) {
  const app = express();
  app.get('/api/hub/site-config', (_req, res) => {
    res.json({
      name: 'Månevik verksted',
      analyticsLevel: 'basic',
      features: { analytics: true, users: true, ecommerce: false },
    });
  });
  app.post('/api/hub/heartbeat', (_req, res) => res.json({ ok: true }));
  app.post('/api/hub/site-credential/enroll', (_req, res) => res.json({ ok: true }));
  app.get('/api/hub/analytics', (req, res) => {
    state.calls.push({
      key: req.get('x-site-key') || '',
      credential: req.get('x-site-credential') || '',
    });
    res.status(state.status).json(state.analytics);
  });
  const server = await listen(app);
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

async function overview(base, headers) {
  const qs = new URLSearchParams({
    range: 'custom',
    from: '2026-03-01T00:00:00.000Z',
    to: '2026-03-15T00:00:00.000Z',
  });
  const res = await fetch(`${base}/analytics/overview?${qs}`, { headers });
  const body = await res.json();
  return { status: res.status, body };
}

const FACT_KEYS = ['visits', 'uniqueVisitors', 'pageviews', 'bounceRate', 'sessions', 'orders', 'revenue', 'conversionRate', 'aov', 'unitsSold', 'customers'];

function plainRow(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function numOrNull(value) {
  if (value === null) return null;
  return finite(value) ? value : undefined;
}

function boolOrNull(value) {
  if (value === null || typeof value === 'boolean') return value;
  return undefined;
}

function put(out, key, value) {
  if (value !== undefined) out[key] = value;
}

function channel(value, build) {
  if (value === null) return null;
  if (!plainRow(value)) return undefined;
  return build(value);
}

function browserGoogle(row) {
  const out = {};
  put(out, 'position', numOrNull(row.position));
  put(out, 'depth', finite(row.depth) ? row.depth : undefined);
  put(out, 'previousPosition', numOrNull(row.previousPosition));
  put(out, 'delta', numOrNull(row.delta));
  if (typeof row.url === 'string') out.url = row.url;
  return out;
}

function browserOverview(row) {
  const out = {};
  put(out, 'shown', boolOrNull(row.shown));
  put(out, 'cited', boolOrNull(row.cited));
  if (typeof row.url === 'string') out.url = row.url;
  return out;
}

function browserAssistant(row) {
  const out = {};
  put(out, 'mentioned', boolOrNull(row.mentioned));
  put(out, 'cited', boolOrNull(row.cited));
  if (typeof row.url === 'string') out.url = row.url;
  return out;
}

function browserMaps(row) {
  const out = {};
  put(out, 'position', numOrNull(row.position));
  return out;
}

function browserKeyword(row) {
  const out = {};
  if (typeof row.keyword === 'string') out.keyword = row.keyword;
  put(out, 'google', channel(row.google, browserGoogle));
  put(out, 'aiOverview', channel(row.aiOverview, browserOverview));
  put(out, 'chatgpt', channel(row.chatgpt, browserAssistant));
  put(out, 'googleAiMode', channel(row.googleAiMode, browserAssistant));
  put(out, 'maps', channel(row.maps, browserMaps));
  return out;
}

function browserFacts(value) {
  if (value === null) return null;
  if (!plainRow(value)) return null;
  const out = {};
  for (const key of FACT_KEYS) {
    const item = value[key];
    if (finite(item) || typeof item === 'boolean') out[key] = item;
  }
  return out;
}

function browserReport(row) {
  const out = {};
  for (const key of ['id', 'kind', 'periodFrom', 'periodTo', 'createdAt']) {
    if (typeof row[key] === 'string') out[key] = row[key];
  }
  if (Array.isArray(row.summary)) out.summary = row.summary.filter((line) => typeof line === 'string');
  if (Array.isArray(row.keywords)) out.keywords = row.keywords.filter(plainRow).map(browserKeyword);
  if (Object.prototype.hasOwnProperty.call(row, 'traffic')) out.traffic = browserFacts(row.traffic);
  if (Object.prototype.hasOwnProperty.call(row, 'commerce')) out.commerce = browserFacts(row.commerce);
  return out;
}

/** The seo fields the overview is allowed to send on. Extra keys, including customerEmail, are not. */
function browserSeo(value) {
  if (!value || typeof value !== 'object') return value || null;
  if (Array.isArray(value)) return value;
  const out = {};
  if (finite(value.cadenceDays)) out.cadenceDays = value.cadenceDays;
  if (typeof value.lastRunAt === 'string') out.lastRunAt = value.lastRunAt;
  if (typeof value.nextRunAt === 'string') out.nextRunAt = value.nextRunAt;
  if (typeof value.locationLabel === 'string') out.locationLabel = value.locationLabel;
  if (Array.isArray(value.keywords)) out.keywords = value.keywords.filter(plainRow).map(browserKeyword);
  if (Array.isArray(value.reports)) out.reports = value.reports.filter(plainRow).map(browserReport);
  return out;
}

function withoutSeo(body) {
  // The GA4 token and its timestamps are generated on read when none is stored, so they are not part of the hub answer.
  const settings = { ...(body.settings || {}) };
  delete settings.dnsTxtValue;
  delete settings.createdAt;
  delete settings.updatedAt;
  const copy = { ...body, settings };
  delete copy.seo;
  return copy;
}

test('overview passes seo through and a hub without it leaves the rest of the JSON unchanged', { timeout: 60_000 }, async () => {
  const state = { calls: [], status: 200, analytics: { ...HUB_BASE } };
  const hub = await stubHub(state);
  const root = mkdtempSync(path.join(tmpdir(), 'cms-seo-tab-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  const cms = await bootCms({ dataPath: root, hubUrl: hub.url, siteKey: SITE_KEY });
  try {
    const headers = await login(cms.base);
    const plain = await overview(cms.base, headers);
    assert.equal(plain.status, 200);
    assert.equal(plain.body.seo, null);
    assert.deepEqual(Object.keys(plain.body).sort(), OVERVIEW_KEYS);
    assert.equal(plain.body.subject.name, 'Månevik verksted');
    assert.equal(plain.body.traffic.visits, 12);
    assert.equal(plain.body.maps.summary.bestPosition, 3);
    assert.equal(state.calls[0].key, SITE_KEY);
    assert.match(state.calls[0].credential, /^[A-Za-z0-9_-]{43}$/);
    const rest = withoutSeo(plain.body);

    for (const blank of [null, false, '', 0]) {
      state.analytics = { ...HUB_BASE, seo: blank };
      const again = await overview(cms.base, headers);
      assert.equal(again.status, 200);
      assert.equal(again.body.seo, null, `blank ${JSON.stringify(blank)}`);
      assert.deepEqual(withoutSeo(again.body), rest);
    }

    const sent = {
      ...SEO,
      marker: 'æøå-extra',
      keywords: SEO.keywords.map((row, index) => (index === 0
        ? { ...row, leak: HIDDEN_NOTE, google: { ...row.google, token: HIDDEN_EMAIL } }
        : row)),
    };
    state.analytics = { ...HUB_BASE, seo: sent };
    const withSeo = await overview(cms.base, headers);
    assert.equal(withSeo.status, 200);
    assert.equal(withSeo.body.seo.marker, undefined);
    assert.equal(withSeo.body.seo.keywords[0].leak, undefined);
    assert.equal(withSeo.body.seo.keywords[0].google.token, undefined);
    assert.equal(withSeo.body.seo.keywords[0].google.position, 4);
    assert.equal(withSeo.body.seo.reports[0].commerce.customerEmail, undefined);
    assert.equal(withSeo.body.seo.reports[0].commerce.revenue, 1500);
    assert.equal(withSeo.body.seo.reports[0].traffic.note, undefined);
    assert.equal(withSeo.body.seo.reports[0].traffic.secretEmail, undefined);
    assert.equal(withSeo.body.seo.reports[0].traffic.visits, 40);
    assert.equal(withSeo.body.seo.reports[1].commerce, null);
    assert.equal(JSON.stringify(withSeo.body.seo).includes(HIDDEN_EMAIL), false);
    assert.equal(JSON.stringify(withSeo.body.seo).includes(HIDDEN_NOTE), false);
    assert.deepEqual(withSeo.body.seo, browserSeo(sent));
    assert.deepEqual(withoutSeo(withSeo.body), rest);

    state.analytics = { ...HUB_BASE, seo: { customerEmail: HIDDEN_EMAIL, keywords: [{ keyword: 'synlig', secret: HIDDEN_NOTE, google: { position: 3, depth: 20, url: 'https://example.invalid/synlig', leak: HIDDEN_EMAIL } }] } };
    const cut = await overview(cms.base, headers);
    assert.equal(JSON.stringify(cut.body.seo).includes(HIDDEN_EMAIL), false);
    assert.equal(JSON.stringify(cut.body.seo).includes(HIDDEN_NOTE), false);
    assert.deepEqual(cut.body.seo, {
      keywords: [{ keyword: 'synlig', google: { position: 3, depth: 20, url: 'https://example.invalid/synlig' } }],
    });

    state.analytics = { ...HUB_BASE, seo: 'hei' };
    const text = await overview(cms.base, headers);
    assert.equal(text.body.seo, null);
    state.analytics = { ...HUB_BASE, seo: [] };
    const list = await overview(cms.base, headers);
    assert.equal(list.body.seo, null);
    state.analytics = { ...HUB_BASE, seo: [{ customerEmail: HIDDEN_EMAIL }] };
    const planted = await overview(cms.base, headers);
    assert.equal(planted.body.seo, null);

    state.status = 500;
    const failed = await overview(cms.base, headers);
    assert.equal(failed.status, 200);
    assert.equal(failed.body.seo, null);
    assert.equal(failed.body.maps, null);
    assert.equal(failed.body.subject, null);

    assert.deepEqual(filesContaining(root, 'håndstrikket genser'), []);
    assert.deepEqual(filesContaining(root, HIDDEN_EMAIL), []);
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('overview with no hub still answers and seo is null', { timeout: 60_000 }, async () => {
  const saved = process.env.CMS_DEV_ANALYTICS;
  process.env.CMS_DEV_ANALYTICS = '1';
  const root = mkdtempSync(path.join(tmpdir(), 'cms-seo-tab-none-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  const cms = await bootCms({ dataPath: root, hubUrl: '', siteKey: '' });
  try {
    const headers = await login(cms.base);
    const res = await overview(cms.base, headers);
    assert.equal(res.status, 200);
    assert.equal(res.body.seo, null);
    assert.deepEqual(Object.keys(res.body).sort(), OVERVIEW_KEYS);
    assert.equal(res.body.maps, null);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
    if (saved === undefined) delete process.env.CMS_DEV_ANALYTICS;
    else process.env.CMS_DEV_ANALYTICS = saved;
  }
});

const ui = await importJsx(`
  export { AnalyticsTabBar, SeoGoogleAi, SeoReports, analyticsTabs, seoReady } from './client/panels/analytics/seo-view.jsx';
  export { setLang, t } from './client/i18n/index.js';
  export { dateTime, number } from './client/i18n/fmt.js';
  export { createElement as h } from 'react';
  export { renderToStaticMarkup } from 'react-dom/server.node';
`);

const { h, renderToStaticMarkup: render, AnalyticsTabBar, SeoGoogleAi, SeoReports, analyticsTabs, seoReady, setLang, t, dateTime, number } = ui;

function labels(seo, advanced = false) {
  return analyticsTabs({ advanced, seo }).map((row) => row.label);
}

function ids(seo, advanced = false) {
  return analyticsTabs({ advanced, seo }).map((row) => row.id);
}

test('without seo the tab strip is the same tabs as before', () => {
  setLang('nb');
  assert.equal(seoReady(null), null);
  assert.equal(seoReady([]), null);
  assert.equal(seoReady('hei'), null);
  assert.ok(seoReady({}));
  assert.deepEqual(ids(null), ['overview', 'maps']);
  assert.deepEqual(labels(null, true), ['Trafikk', 'Google Maps', 'Nettbutikk']);
  assert.deepEqual(ids(null, true), ['overview', 'maps', 'shop']);
  const html = render(h(AnalyticsTabBar, { tabs: analyticsTabs({ advanced: false, seo: null }), tab: 'overview' }));
  assert.equal(html, '<div class="flex flex-wrap gap-2 mb-5"><button type="button" aria-pressed="true" class="px-4 py-2 rounded-xl text-sm bg-white text-black">Trafikk</button><button type="button" aria-pressed="false" class="px-4 py-2 rounded-xl text-sm bg-white/5 text-gray-300">Google Maps</button></div>');
  assert.equal(html.includes('Google og AI'), false);
  assert.equal(html.includes('Rapporter'), false);
  const source = readFileSync(new URL('../client/panels/analytics/AnalyticsPanel.jsx', import.meta.url), 'utf8');
  assert.match(source, /Besøk/);
  assert.match(source, /seoReady\(data\?\.seo\)/);
  assert.match(source, /visibleTab === 'google-ai'/);
  assert.match(source, /visibleTab === 'reports'/);
  assert.equal(render(h(SeoGoogleAi, { seo: null })), '');
  assert.equal(render(h(SeoReports, { seo: null })), '');
  assert.equal(render(h(SeoGoogleAi, { seo: 'hei' })), '');
  assert.match(render(h(SeoGoogleAi, { seo: {} })), /Ingen søkeord i denne målingen/);
  assert.match(render(h(SeoGoogleAi, { seo: {} })), /Ikke målt ennå/);
  assert.match(render(h(SeoGoogleAi, { seo: {} })), /Sist målt/);
  assert.match(render(h(SeoGoogleAi, { seo: {} })), /Neste måling/);
  assert.match(render(h(SeoGoogleAi, { seo: { cadenceDays: 7 } })), /Hver uke/);
  assert.equal(render(h(SeoGoogleAi, { seo: { cadenceDays: 7 } })).includes('Hver 7'), false);
  assert.match(render(h(SeoReports, { seo: { reports: [] } })), /Ingen rapporter ennå/);
});

test('the google and reports tabs draw the hub block in Norwegian and English', () => {
  setLang('nb');
  const html = render(h(SeoGoogleAi, { seo: SEO }));
  const when = dateTime(LAST_RUN_AT, 'nb');
  const next = dateTime(NEXT_RUN_AT, 'nb');
  assert.match(when, /00[:.]30/);
  assert.doesNotMatch(when, /22[:.]30/);
  assert.ok(html.includes(when), when);
  assert.ok(html.includes(next), next);
  assert.ok(html.includes('Månevik'));
  assert.ok(html.includes(t('analyticsSeo.cadence', { days: number(14, {}, 'nb') })));
  assert.ok(html.includes('håndstrikket genser'));
  assert.ok(html.includes('sjal i ås'));
  assert.ok(html.includes(`#${number(4, {}, 'nb')}`));
  assert.ok(html.includes(`#${number(2, {}, 'nb')}`));
  assert.ok(html.includes(`#${number(11, {}, 'nb')}`));
  assert.ok(html.includes('>Ned 2<'));
  assert.ok(html.includes('>Opp 3<'));
  assert.ok(html.includes('>Uendret<'));
  assert.ok(html.includes('>Ny<'));
  assert.ok(html.includes('>Ute av topp 20<'));
  assert.ok(html.includes('>Ikke blant de 20 første<'));
  assert.ok(html.includes('>Ikke blant de 10 første<'));
  assert.equal(html.includes('#0'), false);
  assert.equal(html.includes('#null'), false);
  assert.equal(html.includes('+3'), false);
  assert.equal(html.includes(number(-2, {}, 'nb')), false);
  assert.ok(html.includes(NORWEGIAN_URL));
  assert.equal(html.includes('xn--'), false);
  assert.equal(html.includes('%C3%'), false);
  assert.equal(html.includes('user:pass'), false);
  assert.equal(html.includes('hemmelig'), false);
  assert.ok(html.includes('Vist · Sitert'));
  assert.ok(html.includes('Ikke vist · Ikke sitert'));
  assert.ok(html.includes('Ukjent · Ikke sitert'));
  assert.ok(html.includes('Nevnt · Ikke sitert'));
  assert.ok(html.includes('Ikke nevnt · Sitert'));
  assert.ok(html.includes('Nevnt · Sitert'));
  assert.ok(html.includes('Ikke sjekket'));
  assert.ok(html.includes('Stikkprøve'));
  assert.ok(html.includes('AI-tallene er en stikkprøve, ikke en full telling.'));
  assert.ok(html.includes('https://example.invalid/genser'));
  assert.equal(html.includes('javascript:'), false);
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('<script'), false);
  assert.ok(html.includes('&lt;img'));
  assert.deepEqual(ids(SEO), ['overview', 'maps', 'google-ai', 'reports']);
  assert.deepEqual(labels(SEO).slice(-2), ['Google og AI', 'Rapporter']);

  const reports = render(h(SeoReports, { seo: SEO }));
  assert.ok(reports.includes('Flere besøk på gensersiden.'));
  assert.ok(reports.includes(number(40, {}, 'nb')));
  assert.ok(reports.includes(`${number(1500, {}, 'nb')} kr`));
  assert.ok(reports.includes(`${number(500, {}, 'nb')} kr`));
  assert.ok(reports.includes('25,0%'));
  assert.ok(reports.includes('12,5%'));
  assert.ok(reports.includes('Avvisningsrate'));
  assert.ok(reports.includes(number(3, {}, 'nb')));
  const rates = render(h(SeoReports, { seo: { reports: [{ id: 'rates', kind: 'basic', summary: [], keywords: [], traffic: { bounceRate: 0.8 }, commerce: { conversionRate: 50, revenue: 0, aov: 0 } }] } }));
  // 0.8 is a percent from the hub (3 orders from 400 visits), never 80 %.
  assert.ok(rates.includes('0,8%'));
  assert.equal(rates.includes('80,0%'), false);
  assert.ok(rates.includes('50,0%'));
  assert.ok(rates.includes('0 kr'));
  assert.equal(reports.includes(HIDDEN_NOTE), false);
  assert.equal(reports.includes(HIDDEN_EMAIL), false);
  assert.equal(reports.includes('<script>'), false);
  assert.ok(reports.includes('&lt;script&gt;'));
  assert.equal(reports.includes('Ingen salgstall'), false);
  assert.equal(reports.includes('Ingen trafikktall'), false);

  const older = render(h(SeoReports, { seo: SEO, initialId: 'rep-old' }));
  assert.ok(older.includes('Stille måned.'));
  assert.ok(older.includes('Ingen salgstall i denne rapporten.'));
  assert.ok(older.includes('Ingen trafikktall i denne rapporten.'));
  assert.ok(older.includes('Ingen søkeord i denne rapporten.'));
  assert.equal(older.includes('Flere besøk på gensersiden.'), false);

  const manyKeywords = Array.from({ length: 101 }, (_, i) => ({ keyword: `ord-${i}` }));
  manyKeywords[100].keyword = 'ORD-SKJULT';
  const cappedKeywords = render(h(SeoGoogleAi, { seo: { keywords: manyKeywords } }));
  assert.ok(cappedKeywords.includes('ord-99'));
  assert.equal(cappedKeywords.includes('ORD-SKJULT'), false);

  const manyReports = [...SEO.reports];
  while (manyReports.length < 6) {
    manyReports.push({ id: `pad-${manyReports.length}`, kind: 'basic', summary: [`pad-${manyReports.length}`], keywords: [], traffic: {}, commerce: null });
  }
  manyReports.push({ id: 'hidden-report', kind: 'basic', summary: ['SKJULT-RAPPORT'], keywords: [], traffic: {}, commerce: null });
  const cappedReports = render(h(SeoReports, { seo: { reports: manyReports } }));
  assert.equal(cappedReports.match(/<button/g).length, 6);
  assert.equal(cappedReports.includes('SKJULT-RAPPORT'), false);

  setLang('en');
  try {
    const english = render(h(SeoGoogleAi, { seo: SEO }));
    assert.ok(english.includes('The AI figures are a spot check, not a full count.'));
    assert.ok(english.includes('Spot check'));
    assert.ok(english.includes('Not shown'));
    assert.ok(english.includes('Not checked'));
    assert.ok(english.includes('Shown'));
    assert.ok(english.includes(dateTime(LAST_RUN_AT, 'en')));
    assert.deepEqual(labels(SEO, true).slice(-2), ['Google and AI', 'Reports']);
    assert.deepEqual(labels(null, true), ['Trafikk', 'Google Maps', 'Nettbutikk']);
    assert.ok(english.includes('Up 3'));
    assert.ok(english.includes('Down 2'));
    assert.ok(english.includes('Unchanged'));
    assert.ok(english.includes('>New<'));
    assert.ok(english.includes('Out of the top 20'));
    assert.ok(english.includes('Not in the top 10'));
    assert.ok(english.includes('Not in the top 20'));
    assert.ok(english.includes(NORWEGIAN_URL));
    const sales = render(h(SeoReports, { seo: SEO }));
    assert.ok(sales.includes(`${number(1500, {}, 'nb')} kr`));
    assert.ok(sales.includes('Sales'));
    assert.ok(sales.includes('Bounce rate'));
    assert.ok(render(h(SeoGoogleAi, { seo: { cadenceDays: 7 } })).includes('Every week'));
    assert.equal(render(h(SeoGoogleAi, { seo: { cadenceDays: 7 } })).includes('Every 7'), false);
    assert.ok(render(h(SeoGoogleAi, { seo: {} })).includes('Not measured yet'));
    assert.ok(render(h(SeoGoogleAi, { seo: {} })).includes('Next measurement'));
    assert.ok(render(h(SeoGoogleAi, { seo: {} })).includes('No keywords in this measurement.'));
  } finally {
    setLang('nb');
  }
});

test('a missing rank is not a hash, and the change column follows the two positions', () => {
  setLang('nb');
  const row = (google) => render(h(SeoGoogleAi, { seo: { keywords: [{ keyword: 'ord', google }] } }));
  const changeCell = (html) => /Endring<\/dt><dd class="text-sm text-white break-words">([^<]*)<\/dd>/.exec(html)?.[1];
  const none = row({ position: null, depth: 20, previousPosition: null, delta: null });
  assert.match(none, />Ikke blant de 20 første</);
  assert.equal(changeCell(none), '—');
  assert.equal(none.includes('#null'), false);

  const zero = row({ position: 0, depth: 10, previousPosition: null, delta: null });
  assert.match(zero, />Ikke blant de 10 første</);
  assert.equal(changeCell(zero), '—');
  assert.equal(zero.includes('#0'), false);

  const dropped = row({ position: null, previousPosition: 4, delta: null });
  assert.match(dropped, />Ikke blant de 20 første</);
  assert.match(dropped, />Ute av topp 20</);

  const zeroWasRanked = row({ position: 0, depth: 10, previousPosition: 4, delta: 4 });
  assert.match(zeroWasRanked, />Ute av topp 10</);
  assert.equal(zeroWasRanked.includes('Opp'), false);

  const fresh = row({ position: 8, depth: 20, previousPosition: null, delta: -2 });
  assert.equal(changeCell(fresh), 'Ny');
  assert.equal(changeCell(fresh).includes('2'), false);

  assert.match(row({ position: Number.NaN, depth: 99 }), />Ikke blant de 20 første</);
  assert.match(row({ position: Number.POSITIVE_INFINITY, depth: 20 }), />Ikke blant de 20 første</);
  assert.equal(row({ position: -3, depth: 20 }).includes('#-3') || row({ position: -3, depth: 20 }).includes('#−3'), false);
});

test('a URL with direction or zero-width characters is dropped, and a Maps position of 0 is not drawn as #0', () => {
  const seo = { keywords: [
    { keyword: 'retning', google: { position: 2, depth: 20, url: 'https://example.invalid/fil\u202Egnp.exe' }, maps: { position: 0 } },
    { keyword: 'usynlig', google: { position: 3, depth: 20, url: 'https://example.invalid/a\u200Bb' } },
    { keyword: 'arabisk', google: { position: 4, depth: 20, url: 'https://example.invalid/alm-mark\u061Cx' } },
    { keyword: 'format', google: { position: 5, depth: 20, url: 'https://example.invalid/fmt-mark\u2062x' } },
    { keyword: 'linje', google: { position: 6, depth: 20, url: 'https://example.invalid/line-sep\u2028x' } },
    { keyword: 'avsnitt', google: { position: 7, depth: 20, url: 'https://example.invalid/para-sep\u2029x' } },
    { keyword: 'myk', google: { position: 8, depth: 20, url: 'https://example.invalid/soft-hyphen\u00ADx' } },
    { keyword: 'kontroll', google: { position: 9, depth: 20, url: 'https://example.invalid/c1-ctrl\u0085x' } },
  ] };
  const html = render(h(SeoGoogleAi, { seo }));
  assert.equal(html.includes('\u202E'), false);
  assert.equal(html.includes('\u200B'), false);
  assert.equal(html.includes('gnp.exe'), false);
  assert.equal(html.includes('#0'), false);
  assert.equal(html.includes('alm-mark'), false);
  assert.equal(html.includes('fmt-mark'), false);
  assert.equal(html.includes('line-sep'), false);
  assert.equal(html.includes('para-sep'), false);
  assert.equal(html.includes('soft-hyphen'), false);
  assert.equal(html.includes('c1-ctrl'), false);
});

test('the analytics panel has no SEO tab without the hub seo block', () => {
  assert.equal(ids(null).some((id) => id === 'google-ai' || id === 'reports'), false);
});
