/**
 * The two analytics tabs filled from the hub `seo` block. The block is not stored: the page
 * only draws it, and only a plain object opens the tabs. Dates are Europe/Oslo via fmt.
 */
import { useState } from 'react';
import { getLang, t } from '../../i18n/index.js';
import { date, dateTime, number } from '../../i18n/fmt.js';
import './texts.js';

// shortcut: 100 keywords, 6 reports and 300-character urls on screen, raise these if one run is larger
const KEYWORD_CAP = 100;
const REPORT_CAP = 6;
const URL_CAP = 300;

const FACT_LABELS = [
  ['visits', 'analyticsSeo.visits'],
  ['uniqueVisitors', 'analyticsSeo.uniqueVisitors'],
  ['pageviews', 'analyticsSeo.pageviews'],
  ['bounceRate', 'analyticsSeo.bounceRate'],
  ['sessions', 'analyticsSeo.sessions'],
  ['orders', 'analyticsSeo.orders'],
  ['revenue', 'analyticsSeo.revenue'],
  ['conversionRate', 'analyticsSeo.conversionRate'],
  ['aov', 'analyticsSeo.aov'],
  ['unitsSold', 'analyticsSeo.unitsSold'],
  ['customers', 'analyticsSeo.customers'],
];

/** A hub `seo` value the tabs can draw, or null. Arrays and other values stay closed. */
export function seoReady(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function isControl(code) {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f)
    || code === 0xad
    || code === 0x61c
    || (code >= 0x200b && code <= 0x200f)
    || (code >= 0x2028 && code <= 0x202e)
    || (code >= 0x2060 && code <= 0x2064)
    || (code >= 0x2066 && code <= 0x2069)
    || code === 0xfeff;
}

function plain(value, max) {
  if (typeof value !== 'string') return '';
  let text = '';
  for (const char of value) {
    if (!isControl(char.codePointAt(0))) text += char;
  }
  text = text.trim();
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function objectOf(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** http(s) only, no userinfo, capped. Anything else is dropped rather than linked or shown. */
function httpUrl(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > URL_CAP) return '';
  // No control, zero-width or direction characters: shown as text, they could make a URL read backwards.
  for (const char of text) {
    if (isControl(char.codePointAt(0))) return '';
  }
  try {
    const url = new URL(text);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return '';
    // The original text, so Norwegian letters stay as written instead of punycode or percent-encoding.
    return text;
  } catch {
    return '';
  }
}

function formatPosition(value, lang) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return t('analyticsSeo.dash');
  return `#${number(value, {}, lang)}`;
}

function searchDepth(value) {
  return value === 10 || value === 20 ? value : 20;
}

// A Google position is set only when it is a finite number above 0. Null, non-finite and 0 are outside the requested depth.
function ranked(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function formatGooglePosition(google, lang) {
  if (!ranked(google.position)) return t('analyticsSeo.notInTop', { depth: searchDepth(google.depth) });
  return `#${number(google.position, {}, lang)}`;
}

function formatChange(google) {
  const current = ranked(google.position);
  const previous = ranked(google.previousPosition);
  const depth = searchDepth(google.depth);
  if (!current && !previous) return t('analyticsSeo.dash');
  if (current && !previous) return t('analyticsSeo.changeNew');
  if (!current && previous) return t('analyticsSeo.changeOut', { depth });
  const delta = google.previousPosition - google.position;
  if (delta > 0) return t('analyticsSeo.changeUp', { n: delta });
  if (delta < 0) return t('analyticsSeo.changeDown', { n: -delta });
  return t('analyticsSeo.changeSame');
}

function yesNo(value, yesKey, noKey) {
  if (value === true) return t(yesKey);
  if (value === false) return t(noKey);
  return t('analyticsSeo.unknown');
}

function aiOverviewValue(ai) {
  const block = objectOf(ai);
  return `${yesNo(block.shown, 'analyticsSeo.shown', 'analyticsSeo.notShown')} · ${yesNo(block.cited, 'analyticsSeo.cited', 'analyticsSeo.notCited')}`;
}

function channelValue(channel) {
  return `${yesNo(channel.mentioned, 'analyticsSeo.mentioned', 'analyticsSeo.notMentioned')} · ${yesNo(channel.cited, 'analyticsSeo.cited', 'analyticsSeo.notCited')}`;
}

function formatWhen(value, empty, lang) {
  return dateTime(value, lang) || empty;
}

function formatPeriod(from, to, lang) {
  const a = date(from, lang) || t('analyticsSeo.dash');
  const b = date(to, lang) || t('analyticsSeo.dash');
  return `${a} – ${b}`;
}

function cadenceText(days, lang) {
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 366) return '';
  if (days === 7) return t('analyticsSeo.cadenceWeek');
  return t('analyticsSeo.cadence', { days: number(days, {}, lang) });
}

function keywordRows(value) {
  if (!Array.isArray(value)) return [];
  const rows = [];
  for (const row of value) {
    if (rows.length >= KEYWORD_CAP) break;
    if (row && typeof row === 'object' && !Array.isArray(row)) rows.push(row);
  }
  return rows;
}

function reportRows(seo) {
  const list = Array.isArray(seo?.reports) ? seo.reports : [];
  const rows = [];
  const seen = new Set();
  for (let i = 0; i < list.length && rows.length < REPORT_CAP; i += 1) {
    const row = list[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    let id = typeof row.id === 'string' ? row.id.trim().slice(0, 80) : '';
    if (!id) id = `index:${i}`;
    if (seen.has(id)) id = `${id}:${i}`;
    seen.add(id);
    rows.push({ ...row, id });
  }
  return rows;
}

function summaryLines(value) {
  if (!Array.isArray(value)) return [];
  const lines = [];
  for (const line of value) {
    if (lines.length >= 20) break;
    const text = plain(line, 2000);
    if (text) lines.push(text);
  }
  return lines;
}

function nb(n, digits = 0) {
  return Number(n || 0).toLocaleString('nb-NO', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}
function pct(n) {
  return `${nb(n, 1)}%`;
}
function kr(n) {
  return `${nb(n, 0)} kr`;
}

// Rates (bounceRate, conversionRate) are percents 0-100 with one decimal, as the hub computes them. Money (revenue, aov) is kroner.
function formatFact(key, item, lang) {
  if (key === 'bounceRate' || key === 'conversionRate') return pct(item);
  if (key === 'revenue' || key === 'aov') return kr(item);
  return number(item, {}, lang);
}

function factRows(value, lang) {
  const source = objectOf(value);
  const rows = [];
  for (const [key, label] of FACT_LABELS) {
    const item = source[key];
    if (typeof item === 'number' && Number.isFinite(item)) rows.push({ key, label: t(label), value: formatFact(key, item, lang) });
    else if (typeof item === 'boolean') rows.push({ key, label: t(label), value: item ? t('analyticsSeo.yes') : t('analyticsSeo.no') });
  }
  return rows;
}

function kindLabel(kind) {
  if (kind === 'basic') return t('analyticsSeo.kindBasic');
  if (kind === 'advanced') return t('analyticsSeo.kindAdvanced');
  return t('analyticsSeo.kindReport');
}

/** The analytics tab strip. The two seo tabs are absent unless `seo` is a plain object. */
export function analyticsTabs({ advanced = false, seo = null } = {}) {
  const tabs = [
    { id: 'overview', label: 'Trafikk' },
    { id: 'maps', label: 'Google Maps' },
  ];
  if (advanced) tabs.push({ id: 'shop', label: 'Nettbutikk' });
  if (seoReady(seo)) {
    tabs.push({ id: 'google-ai', label: t('analyticsSeo.tabGoogle') });
    tabs.push({ id: 'reports', label: t('analyticsSeo.tabReports') });
  }
  return tabs;
}

/**
 * The row of analytics tabs. The pressed button is the open one.
 * @param {{ tabs: {id: string, label: string}[], tab: string, onSelect?: (id: string) => void }} props
 */
export function AnalyticsTabBar({ tabs, tab, onSelect }) {
  return (
    <div className="flex flex-wrap gap-2 mb-5">
      {tabs.map((entry) => (
        <button
          key={entry.id}
          type="button"
          aria-pressed={tab === entry.id}
          onClick={() => onSelect?.(entry.id)}
          className={`px-4 py-2 rounded-xl text-sm ${tab === entry.id ? 'bg-white text-black' : 'bg-white/5 text-gray-300'}`}
        >
          {entry.label}
        </button>
      ))}
    </div>
  );
}

function Fact({ label, value, extra = '' }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-gray-500 break-words">{label}</dt>
      <dd className="text-sm text-white break-words">
        {value}
        {extra ? <span className="block text-xs text-gray-500 break-all">{extra}</span> : null}
      </dd>
    </div>
  );
}

function ChannelFact({ label, channel }) {
  if (!channel || typeof channel !== 'object' || Array.isArray(channel)) {
    return <Fact label={label} value={t('analyticsSeo.notChecked')} />;
  }
  return <Fact label={label} value={channelValue(channel)} extra={httpUrl(channel.url)} />;
}

function KeywordCard({ row }) {
  const lang = getLang();
  const google = objectOf(row.google);
  const ai = objectOf(row.aiOverview);
  const maps = objectOf(row.maps);
  const keyword = plain(row.keyword, 300) || t('analyticsSeo.unknown');
  return (
    <li className="rounded-2xl border border-white/10 bg-[#222] p-4 min-w-0 max-w-full">
      <h3 className="text-sm font-semibold text-white break-words">{keyword}</h3>
      <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Fact label={t('analyticsSeo.position')} value={formatGooglePosition(google, lang)} extra={httpUrl(google.url)} />
        <Fact label={t('analyticsSeo.change')} value={formatChange(google)} />
        <Fact label={t('analyticsSeo.aiOverview')} value={aiOverviewValue(ai)} extra={httpUrl(ai.url)} />
        <ChannelFact label={t('analyticsSeo.chatgpt')} channel={row.chatgpt} />
        <ChannelFact label={t('analyticsSeo.googleAiMode')} channel={row.googleAiMode} />
        <Fact label={t('analyticsSeo.maps')} value={formatPosition(maps.position, lang)} />
      </dl>
      <p className="mt-3 text-xs text-gray-500">{t('analyticsSeo.spotCheck')}</p>
    </li>
  );
}

function KeywordList({ rows, empty }) {
  if (!rows.length) return <p className="text-sm text-gray-400">{empty}</p>;
  return (
    <ul className="space-y-3 min-w-0">
      {rows.map((row, index) => <KeywordCard key={index} row={row} />)}
    </ul>
  );
}

/** Google position, AI spot check, Maps, and the last and next run. */
export function SeoGoogleAi({ seo }) {
  const block = seoReady(seo);
  if (!block) return null;
  const lang = getLang();
  const where = plain(block.locationLabel, 120);
  const cadence = cadenceText(block.cadenceDays, lang);
  return (
    <section className="space-y-5 min-w-0 max-w-full" data-seo-view="google-ai">
      <div className="rounded-2xl border border-white/10 bg-[#222] p-4 min-w-0">
        <h2 className="text-base font-semibold text-white">{t('analyticsSeo.tabGoogle')}</h2>
        <p className="mt-1 text-sm text-gray-400 break-words">{t('analyticsSeo.spotNote')}</p>
        <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Fact label={t('analyticsSeo.lastRun')} value={formatWhen(block.lastRunAt, t('analyticsSeo.notRun'), lang)} />
          <Fact label={t('analyticsSeo.nextRun')} value={formatWhen(block.nextRunAt, t('analyticsSeo.noNext'), lang)} />
          {where ? <Fact label={t('analyticsSeo.location')} value={where} /> : null}
        </dl>
        {cadence ? <p className="mt-3 text-sm text-gray-300 break-words">{cadence}</p> : null}
      </div>
      <KeywordList rows={keywordRows(block.keywords)} empty={t('analyticsSeo.noKeywords')} />
    </section>
  );
}

function FactBlock({ title, value, empty, lang }) {
  const rows = factRows(value, lang);
  return (
    <div className="min-w-0">
      <h3 className="text-white font-semibold">{title}</h3>
      {rows.length ? (
        <dl className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {rows.map((row) => (
            <div key={row.key} className="min-w-0">
              <dt className="text-xs text-gray-500 break-words">{row.label}</dt>
              <dd className="text-sm text-white break-words">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="mt-1 text-sm text-gray-400">{empty}</p>}
    </div>
  );
}

/** Report list (newest first, as sent) and the open report. */
export function SeoReports({ seo, initialId = '' }) {
  const reports = reportRows(seo);
  const [picked, setPicked] = useState(initialId);
  if (!seoReady(seo)) return null;
  if (!reports.length) return <p className="text-sm text-gray-400">{t('analyticsSeo.reportsEmpty')}</p>;
  const lang = getLang();
  const current = reports.find((row) => row.id === picked) || reports[0];
  const lines = summaryLines(current.summary);
  return (
    <section className="space-y-5 min-w-0 max-w-full" data-seo-view="reports">
      <h2 className="text-base font-semibold text-white">{t('analyticsSeo.tabReports')}</h2>
      <ul className="space-y-2 min-w-0">
        {reports.map((report) => {
          const selected = report.id === current.id;
          return (
            <li key={report.id} className="min-w-0">
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => setPicked(report.id)}
                className={`w-full text-left rounded-xl border px-3 py-2 min-w-0 max-w-full ${selected ? 'border-[#FF5B00]/60 bg-[#FF5B00]/10' : 'border-white/10 bg-black/20'}`}
              >
                <span className="block text-sm text-white break-words">{kindLabel(report.kind)}</span>
                <span className="block text-xs text-gray-500 break-words">{t('analyticsSeo.period')}: {formatPeriod(report.periodFrom, report.periodTo, lang)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="rounded-2xl border border-white/10 bg-[#222] p-4 min-w-0 space-y-4">
        <div>
          <h3 className="text-white font-semibold break-words">{kindLabel(current.kind)}</h3>
          <p className="mt-1 text-xs text-gray-500 break-words">
            {t('analyticsSeo.period')}: {formatPeriod(current.periodFrom, current.periodTo, lang)}
            {' · '}
            {t('analyticsSeo.created')}: {formatWhen(current.createdAt, t('analyticsSeo.dash'), lang)}
          </p>
        </div>
        <div>
          <h3 className="text-white font-semibold">{t('analyticsSeo.summary')}</h3>
          {lines.length ? (
            <ul className="mt-2 list-disc pl-5 space-y-1">
              {lines.map((line, index) => <li key={index} className="text-sm text-gray-300 break-words">{line}</li>)}
            </ul>
          ) : <p className="mt-1 text-sm text-gray-400">{t('analyticsSeo.noSummary')}</p>}
        </div>
        <div className="min-w-0">
          <h3 className="text-white font-semibold mb-2">{t('analyticsSeo.reportKeywords')}</h3>
          <KeywordList rows={keywordRows(current.keywords)} empty={t('analyticsSeo.noReportKeywords')} />
        </div>
        <FactBlock title={t('analyticsSeo.traffic')} value={current.traffic} empty={t('analyticsSeo.noTraffic')} lang={lang} />
        <FactBlock title={t('analyticsSeo.commerce')} value={current.commerce} empty={t('analyticsSeo.noCommerce')} lang={lang} />
      </div>
    </section>
  );
}
