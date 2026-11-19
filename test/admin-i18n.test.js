import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importJsx } from './_jsx.js';
import { currencyDigits, date, dateTime, fmtFor, localeFor, money, number, relative } from '../client/i18n/fmt.js';
import { GROUPS, ROUTES } from '../client/app/routes.js';

const nbDict = JSON.parse(readFileSync(new URL('../client/i18n/nb.json', import.meta.url), 'utf8'));
const enDict = JSON.parse(readFileSync(new URL('../client/i18n/en.json', import.meta.url), 'utf8'));
const plain = (s) => s.replace(/\s/g, ' ');

/** A fresh copy of client/i18n (its own language state); withReact adds the static renderer. */
function loadI18n({ withReact = false } = {}) {
  const react = "export { createElement as h } from 'react'; export { renderToStaticMarkup } from 'react-dom/server.node';";
  return importJsx(`export * from './client/i18n/index.js';\n${withReact ? react : ''}`);
}
// One bundle serves the tests that only read texts (bundling is the slow part).
const shared = loadI18n();

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, data };
}

test('t(): Norwegian by default, {var} filled in, numbers formatted for the language', async () => {
  const i18n = await shared;
  assert.equal(i18n.getLang(), 'nb');
  assert.equal(i18n.t('nav.orders'), 'Ordrer');
  assert.equal(i18n.t('home.greeting', { name: 'Kari' }), 'Hei, Kari.');
  assert.equal(i18n.translate('home.greeting', { name: 'Kari' }, 'en'), 'Hi, Kari.');
  assert.equal(plain(i18n.translate('ui.range', { from: 1, to: 25, total: 1234 }, 'nb')), '1–25 av 1 234');
  assert.equal(i18n.translate('ui.range', { from: 1, to: 25, total: 1234 }, 'en'), '1–25 of 1,234');
  assert.equal(i18n.t('home.greeting'), 'Hei, {name}.', 'a missing value leaves the placeholder');
  assert.equal(i18n.t('no.such.key'), 'no.such.key', 'a missing key shows the key');
  assert.equal(i18n.translate('nav.orders', {}, 'de'), 'Ordrer', 'an unknown language falls back to Norwegian');
});

test('plurals pick one or other by count, per language', async () => {
  const i18n = await shared;
  assert.equal(i18n.translate('staff.count', { count: 1 }, 'nb'), '1 innlogging');
  assert.equal(i18n.translate('staff.count', { count: 2 }, 'nb'), '2 innlogginger');
  assert.equal(i18n.translate('staff.count', { count: 0 }, 'nb'), '0 innlogginger');
  assert.equal(i18n.translate('staff.count', { count: 1 }, 'en'), '1 login');
  assert.equal(i18n.translate('staff.count', { count: 5 }, 'en'), '5 logins');
  assert.equal(i18n.translate('staff.count', {}, 'en'), '{count} logins', 'no count: the other form');
});

test('language: the user choice, then this browser (cms.lang), then nb; storage errors are ignored', async () => {
  const i18n = await shared;
  assert.equal(i18n.initialLang({ userLang: 'en', store: memoryStore({ 'cms.lang': 'nb' }) }), 'en');
  assert.equal(i18n.initialLang({ userLang: '', store: memoryStore({ 'cms.lang': 'en' }) }), 'en');
  assert.equal(i18n.initialLang({ userLang: 'fr', store: memoryStore({ 'cms.lang': 'xx' }) }), 'nb');
  assert.equal(i18n.initialLang({ store: null }), 'nb');
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(i18n.initialLang({ store: broken }), 'nb');
  assert.equal(i18n.readStoredLang(broken), '');
  for (const [raw, lang] of [['nb', 'nb'], ['NO', 'nb'], ['nb-NO', 'nb'], ['nn', 'nb'], ['en', 'en'], ['en-GB', 'en'], ['de', ''], ['', ''], [null, '']]) {
    assert.equal(i18n.normalizeLang(raw), lang, String(raw));
  }
});

test('a stored browser choice applies on load, and setLang updates <html lang>, storage and useT()', async () => {
  const store = memoryStore({ 'cms.lang': 'en' });
  globalThis.localStorage = store;
  globalThis.document = { documentElement: { lang: 'nb' } };
  try {
    const i18n = await loadI18n({ withReact: true });
    assert.equal(i18n.getLang(), 'en', 'cms.lang from this browser');
    const Probe = () => {
      const { t, lang, fmt } = i18n.useT();
      return i18n.h('p', { lang }, `${t('nav.settings')} ${fmt.number(1500.5)}`);
    };
    assert.equal(i18n.renderToStaticMarkup(i18n.h(Probe)), '<p lang="en">Settings 1,500.5</p>');
    let calls = 0;
    const unsubscribe = i18n.subscribeLang(() => { calls += 1; });
    assert.equal(i18n.setLang('nb'), 'nb');
    assert.equal(globalThis.document.documentElement.lang, 'nb');
    assert.equal(store.data['cms.lang'], 'nb');
    assert.equal(calls, 1);
    assert.equal(plain(i18n.renderToStaticMarkup(i18n.h(Probe))), '<p lang="nb">Innstillinger 1 500,5</p>');
    assert.equal(i18n.setLang('xx'), 'nb', 'an unsupported language means nb');
    i18n.setLang('en', { remember: false });
    assert.equal(store.data['cms.lang'], 'nb', 'remember: false leaves the stored choice');
    assert.equal(i18n.t('nav.settings'), 'Settings');
    unsubscribe();
  }
  finally {
    delete globalThis.localStorage;
    delete globalThis.document;
  }
});

test('fmt: money from minor units in nb-NO and en-GB', () => {
  // ICU versions differ on where the currency goes (kr 129,50 or 129,50 kr); the amount and its separators do not.
  assert.match(plain(money(12950, 'NOK', 'nb')), /^(kr 129,50|129,50 kr)$/);
  assert.equal(plain(money(12950, 'NOK', 'en')), 'NOK 129.50');
  assert.match(plain(money(-50, 'nok', 'nb')), /^[−-](kr 0,50|0,50 kr)$|^(kr [−-]0,50|[−-]0,50 kr)$/);
  assert.equal(currencyDigits('JPY'), 0);
  assert.match(plain(money(1500, 'JPY', 'en')), /^JP¥ ?1,500$/);
  // A code Intl does not know: the plain amount and the code, with the currency's digits.
  assert.equal(plain(money(12950, 'NOPE', 'nb')), '129,50 NOPE');
  assert.equal(money('x', 'NOK', 'nb'), '');
});

test('fmt: dates and times in Oslo time on a 24-hour clock, whatever the machine', () => {
  // 23:30 UTC on 1 November is 00:30 on 2 November in Oslo (UTC+1).
  assert.equal(date('2026-11-01T23:30:00Z', 'nb'), '2. nov. 2026');
  assert.equal(date('2026-11-01T23:30:00Z', 'en'), '2 Nov 2026');
  // 13:05 UTC in July is 15:05 in Oslo (UTC+2).
  assert.equal(plain(dateTime('2026-07-01T13:05:00Z', 'nb')), '1. juli 2026, 15:05');
  assert.equal(dateTime('2026-07-01T13:05:00Z', 'en'), '1 Jul 2026, 15:05');
  assert.equal(date('not a date', 'nb'), '');
  assert.equal(dateTime(null, 'en'), '');
  assert.equal(localeFor('en'), 'en-GB');
  assert.equal(localeFor('xx'), 'nb-NO');
});

test('fmt: relative time and numbers', () => {
  const now = Date.parse('2026-11-01T12:00:00Z');
  assert.equal(relative(now - 3600e3, { now }, 'nb'), 'for 1 time siden');
  assert.equal(relative(now - 3600e3, { now }, 'en'), '1 hour ago');
  assert.equal(relative(now + 2 * 86400e3, { now }, 'en'), 'in 2 days');
  assert.equal(relative(now - 86400e3, { now }, 'nb'), 'i går');
  assert.equal(relative(now, { now }, 'en'), 'now');
  assert.equal(relative('x', { now }, 'en'), '');
  assert.equal(plain(number(1234.5, {}, 'nb')), '1 234,5');
  assert.equal(number(1234.5, {}, 'en'), '1,234.5');
  assert.equal(number(Number.NaN, {}, 'en'), '');
  const en = fmtFor('en');
  assert.equal(plain(en.money(100, 'NOK')), 'NOK 1.00');
  assert.equal(en.locale, 'en-GB');
});

test('dictionaries: English has every Norwegian key and plural form, and every menu label exists', () => {
  assert.deepEqual(Object.keys(enDict).sort(), Object.keys(nbDict).sort());
  for (const [key, value] of Object.entries(nbDict)) {
    if (value && typeof value === 'object') assert.deepEqual(Object.keys(enDict[key]).sort(), Object.keys(value).sort(), key);
    else assert.equal(typeof enDict[key], 'string', key);
  }
  const labels = new Set([...ROUTES.map((r) => r.label), ...GROUPS.map((g) => g.label), 'locked.off', 'locked.notEntitled', 'locked.agency', 'rank.admin', 'rank.employee', 'rank.writer', 'rank.member']);
  for (const key of labels) {
    assert.ok(key in nbDict, `nb.json has ${key}`);
    assert.ok(key in enDict, `en.json has ${key}`);
  }
  assert.equal(nbDict['locked.title'], 'Ikke aktivert');
  assert.equal(nbDict['app.poweredBy'], 'Levert av Asoldi');
});

test('a panel area adds its own texts when its chunk loads, without changing the shell\'s dictionaries', async () => {
  const i18n = await loadI18n();
  assert.equal(i18n.t('areaTest.title'), 'areaTest.title', 'not there before the area loads');
  i18n.addTexts({ nb: { 'areaTest.title': 'Tittel', 'areaTest.rows': { one: '{count} rad', other: '{count} rader' } }, en: { 'areaTest.title': 'Title', 'areaTest.rows': { one: '{count} row', other: '{count} rows' } } });
  assert.equal(i18n.t('areaTest.title'), 'Tittel');
  assert.equal(i18n.translate('areaTest.title', {}, 'en'), 'Title');
  assert.equal(i18n.translate('areaTest.rows', { count: 2 }, 'en'), '2 rows');
  assert.equal(i18n.translate('areaTest.rows', { count: 1 }, 'nb'), '1 rad');
  i18n.addTexts({ nb: { 'areaTest.other': 'Annen' } });
  assert.equal(i18n.translate('areaTest.other', {}, 'en'), 'Annen', 'a missing English text still falls back to Norwegian');
  i18n.addTexts(undefined);
  assert.equal(i18n.translate('nav.orders', {}, 'en'), enDict['nav.orders'], 'the shell texts are unchanged');
  assert.ok(!('areaTest.title' in nbDict) && !('areaTest.title' in enDict), 'nb.json and en.json themselves are not changed');
});

test('the admin page is Norwegian by default', () => {
  assert.match(readFileSync(new URL('../admin-index.html', import.meta.url), 'utf8'), /<html lang="nb">/);
});
