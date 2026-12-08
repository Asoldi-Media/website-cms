/**
 * Analytics screen: traffic, the daily series, sources, devices, Maps, shop conversion and the
 * search tabs. The search tabs are drawn by seo-view. Staff notes stay in the support dictionaries.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import supportEn from '../../i18n/support.en.json';
import supportNb from '../../i18n/support.nb.json';
import { Button } from '../../ui/Button.jsx';
import { Badge } from '../../ui/Badge.jsx';
import { DataTable, FilterChips } from '../../ui/DataTable.jsx';
import { Banner, EmptyState, Skeleton } from '../../ui/Feedback.jsx';
import { DateRange, Input } from '../../ui/Field.jsx';
import { KpiTile, Sparkline } from '../../ui/Kpi.jsx';
import { Card, Page } from '../../ui/Layout.jsx';
import { SaveBar, useDirty } from '../../ui/SaveBar.jsx';
import { SupportDisclosure } from '../../ui/Support.jsx';
import { TabPanel, Tabs } from '../../ui/Tabs.jsx';
import { notify } from '../../ui/toast-bus.js';
import '../shared/legacy-panel.css';
import { SeoGoogleAi, SeoReports, seoReady } from './seo-view.jsx';
import './texts.js';

const TAB_BASE = 'analytics';
const RANGES = ['7d', '14d', '30d', '90d', '6m', '1y', 'custom'];

/** Query string for the overview the previous screen loaded. */
export function overviewPath(range, from, to) {
  const params = new URLSearchParams({ range: range || '30d' });
  if (range === 'custom' && from && to) {
    params.set('from', from);
    params.set('to', to);
  }
  return `/analytics/overview?${params}`;
}

/** The three fields the save request sends. */
export function settingsBody(form) {
  return {
    measurementId: form?.measurementId || '',
    propertyId: form?.propertyId || '',
    domain: form?.domain || '',
  };
}

/** Editable snapshot of the settings response. */
export function formOf(settings) {
  if (!settings) return null;
  return {
    domain: String(settings.domain || ''),
    measurementId: String(settings.measurementId || ''),
    propertyId: String(settings.propertyId || ''),
  };
}

/** CSV of the most visited pages, same columns as before. */
export function pagesCsv(rows) {
  const lines = ['path,count'];
  for (const row of Array.isArray(rows) ? rows : []) lines.push(`${row.path},${row.count}`);
  return lines.join('\n');
}

/** loading, error, empty or list. A response with any count is a list. */
export function analyticsState(data, error) {
  if (!data) return error ? 'error' : 'loading';
  const traffic = data.traffic || {};
  const listed = (Number(traffic.visits) || 0)
    || (Number(traffic.pageviews) || 0)
    || (traffic.topPages?.length || 0)
    || (traffic.referrers?.length || 0)
    || (Number(data.ecommerce?.orders) || 0)
    || (Number(data.ecommerce?.revenue) || 0)
    || (data.maps?.queries?.length || 0)
    || (data.gbp?.insights ? 1 : 0)
    || (data.cta?.configured ? 1 : 0);
  return listed ? 'list' : 'empty';
}

function rangeLabel(id, t) {
  switch (id) {
    case '7d': return t('analyticsPage.range.7d');
    case '14d': return t('analyticsPage.range.14d');
    case '30d': return t('analyticsPage.range.30d');
    case '90d': return t('analyticsPage.range.90d');
    case '6m': return t('analyticsPage.range.6m');
    case '1y': return t('analyticsPage.range.1y');
    default: return t('analyticsPage.range.custom');
  }
}

function pageTabs(advanced, seo, t) {
  const tabs = [
    { id: 'overview', label: t('analyticsPage.tab.overview') },
    { id: 'maps', label: t('analyticsPage.tab.maps') },
  ];
  if (advanced) tabs.push({ id: 'shop', label: t('analyticsPage.tab.shop') });
  if (seo) {
    tabs.push({ id: 'google-ai', label: t('analyticsSeo.tabGoogle') });
    tabs.push({ id: 'reports', label: t('analyticsSeo.tabReports') });
  }
  return tabs;
}

function supportText(lang, key) {
  const pack = lang === 'en' ? supportEn : supportNb;
  return pack[key] || supportNb[key] || '';
}

function durationLabel(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}m ${r}s`;
}

function linePath(values, width, height) {
  const list = (Array.isArray(values) ? values : []).map((value) => Number(value) || 0);
  if (!list.length) return null;
  const min = Math.min(...list, 0);
  const max = Math.max(...list, 1);
  const span = Math.max(max - min, 1);
  const coords = list.map((value, i) => {
    const x = list.length === 1 ? width / 2 : (i / (list.length - 1)) * (width - 8) + 4;
    const y = height - 4 - ((value - min) / span) * (height - 8);
    return [x, y];
  });
  const d = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const last = coords[coords.length - 1];
  const area = `${d} L${last[0].toFixed(1)} ${height} L${coords[0][0].toFixed(1)} ${height} Z`;
  return { d, area };
}

function downloadPages(rows) {
  const blob = new Blob([pagesCsv(rows)], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pages.csv';
  link.click();
  URL.revokeObjectURL(url);
}

function Total({ name, value, children }) {
  return <div data-total={name} data-value={value ?? ''}>{children}</div>;
}

function SeriesChart({ visits, unique }) {
  const { t } = useT();
  const width = 320;
  const height = 112;
  const visitLine = linePath(visits, width, height);
  const uniqueLine = linePath(unique, width, height);
  if (!visitLine) return <p className="text-sm text-muted">{t('analyticsPage.seriesEmpty')}</p>;
  return (
    <div className="min-w-0">
      <svg
        role="img"
        aria-label={t('analyticsPage.series')}
        viewBox={`0 0 ${width} ${height}`}
        className="h-32 w-full"
        data-points={visits.join(',')}
        data-unique={unique.join(',')}
      >
        <path d={visitLine.area} className="text-accent" fill="currentColor" opacity="0.12" />
        <path d={visitLine.d} className="text-accent" fill="none" stroke="currentColor" strokeWidth="2" />
        {uniqueLine ? <path d={uniqueLine.d} className="text-fg" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" /> : null}
      </svg>
      <ul className="mt-2 flex flex-wrap gap-3 text-xs text-fg">
        <li className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
          {t('analyticsPage.seriesVisits')}
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-fg" aria-hidden="true" />
          {t('analyticsPage.seriesUnique')}
        </li>
      </ul>
    </div>
  );
}

function OverviewTab({ data }) {
  const { t, fmt } = useT();
  const traffic = data.traffic || {};
  const series = traffic.series || [];
  const visits = series.map((row) => row.visits || 0);
  const unique = series.map((row) => row.uniqueVisitors || 0);
  const views = series.map((row) => row.pageviews || 0);
  const devices = traffic.devices || {};
  const cta = data.cta || {};
  const goals = data.goals || {};
  const gbp = data.gbp;
  const percent = (n) => `${fmt.number(Number(n) || 0, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  const pages = traffic.topPages || [];
  const sources = traffic.referrers || [];
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Total name="visits" value={traffic.visits || 0}>
          <KpiTile label={t('analyticsPage.visits')} value={fmt.number(traffic.visits || 0)} trend={visits} hint={t('analyticsPage.noComparison')} />
        </Total>
        <Total name="uniqueVisitors" value={traffic.uniqueVisitors || 0}>
          <KpiTile label={t('analyticsPage.uniqueVisitors')} value={fmt.number(traffic.uniqueVisitors || 0)} trend={unique} hint={t('analyticsPage.baseline')} />
        </Total>
        <Total name="pageviews" value={traffic.pageviews || 0}>
          <KpiTile label={t('analyticsPage.pageviews')} value={fmt.number(traffic.pageviews || 0)} trend={views} hint={t('analyticsPage.noComparison')} />
        </Total>
        <Total name="bounceRate" value={traffic.bounceRate || 0}>
          <KpiTile label={t('analyticsPage.bounce')} value={percent(traffic.bounceRate)} hint={t('analyticsPage.noComparison')} />
        </Total>
      </div>
      <p className="text-sm text-muted" data-baseline="visitors">{t('analyticsPage.baseline')}</p>
      <Card title={t('analyticsPage.series')}>
        <SeriesChart visits={visits} unique={unique} />
      </Card>
      {cta.configured ? (
        <Card title={t('analyticsPage.ctaTitle')}>
          <p className="text-sm font-medium">{goals.label || t('analyticsPage.ctaFallback')}</p>
          <p className="mt-1 text-xs text-muted">{t('analyticsPage.ctaTraffic', { path: cta.path })}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Total name="cta-pageviews" value={cta.pageviews || 0}><KpiTile label={t('analyticsPage.ctaViews')} value={fmt.number(cta.pageviews || 0)} /></Total>
            <Total name="cta-visitors" value={cta.visitors || 0}><KpiTile label={t('analyticsPage.ctaVisitors')} value={fmt.number(cta.visitors || 0)} /></Total>
            <Total name="cta-clicks" value={cta.clicks || 0}><KpiTile label={t('analyticsPage.ctaClicks')} value={fmt.number(cta.clicks || 0)} /></Total>
            <Total name="cta-rate" value={cta.rate || 0}><KpiTile label={t('analyticsPage.ctaShare')} value={percent(cta.rate)} /></Total>
          </div>
        </Card>
      ) : <Banner tone="info">{t('copy.ctaMissing')}</Banner>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <p className="text-xs text-muted">{t('analyticsPage.avgTime')}</p>
          <p className="mt-1 text-xl font-semibold" data-total="avgDurationSec" data-value={traffic.avgDurationSec || 0}>{durationLabel(traffic.avgDurationSec)}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">{t('analyticsPage.pagesPerVisit')}</p>
          <p className="mt-1 text-xl font-semibold" data-total="viewRate" data-value={traffic.viewRate || 0}>{fmt.number(traffic.viewRate || 0, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</p>
        </Card>
        <Card title={t('analyticsPage.devices')}>
          <dl className="grid grid-cols-1 gap-2 text-sm">
            <div className="flex items-center justify-between gap-3" data-total="device-mobile" data-value={devices.mobile || 0}>
              <dt>{t('analyticsPage.deviceMobile')}</dt>
              <dd className="tabular-nums">{fmt.number(devices.mobile || 0)}</dd>
            </div>
            <div className="flex items-center justify-between gap-3" data-total="device-desktop" data-value={devices.desktop || 0}>
              <dt>{t('analyticsPage.deviceDesktop')}</dt>
              <dd className="tabular-nums">{fmt.number(devices.desktop || 0)}</dd>
            </div>
            <div className="flex items-center justify-between gap-3" data-total="device-tablet" data-value={devices.tablet || 0}>
              <dt>{t('analyticsPage.deviceTablet')}</dt>
              <dd className="tabular-nums">{fmt.number(devices.tablet || 0)}</dd>
            </div>
          </dl>
        </Card>
      </div>
      {gbp?.insights ? (
        <Card title={t('analyticsPage.gbpTitle')}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Total name="gbp-maps" value={gbp.insights.mapsViews || 0}><KpiTile label={t('analyticsPage.gbpMaps')} value={fmt.number(gbp.insights.mapsViews || 0)} /></Total>
            <Total name="gbp-search" value={gbp.insights.searchViews || 0}><KpiTile label={t('analyticsPage.gbpSearch')} value={fmt.number(gbp.insights.searchViews || 0)} /></Total>
            <Total name="gbp-website" value={gbp.insights.websiteClicks || 0}><KpiTile label={t('analyticsPage.gbpWebsite')} value={fmt.number(gbp.insights.websiteClicks || 0)} /></Total>
            <Total name="gbp-directions" value={gbp.insights.directionRequests || 0}><KpiTile label={t('analyticsPage.gbpDirections')} value={fmt.number(gbp.insights.directionRequests || 0)} /></Total>
          </div>
        </Card>
      ) : <Banner tone="info">{t('analyticsPage.gbpMissing')}</Banner>}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t('analyticsPage.topPages')}</h2>
            <Button size="sm" onClick={() => downloadPages(pages)}>{t('analyticsPage.export')}</Button>
          </div>
          <DataTable
            label={t('analyticsPage.topPages')}
            rows={pages}
            rowKey={(row) => row.path}
            columns={[
              { key: 'path', label: t('analyticsPage.path'), primary: true },
              { key: 'count', label: t('analyticsPage.views'), align: 'right', render: (row) => <span data-total={`page:${row.path}`} data-value={row.count}>{fmt.number(row.count)}</span> },
            ]}
            empty={<EmptyState title={t('analyticsPage.noPages')} />}
          />
        </div>
        <div className="min-w-0 space-y-2">
          <h2 className="text-sm font-semibold">{t('analyticsPage.sources')}</h2>
          <DataTable
            label={t('analyticsPage.sources')}
            rows={sources}
            rowKey={(row) => row.source}
            columns={[
              { key: 'source', label: t('analyticsPage.source'), primary: true },
              { key: 'count', label: t('analyticsPage.count'), align: 'right', render: (row) => <span data-total={`source:${row.source}`} data-value={row.count}>{fmt.number(row.count)}</span> },
            ]}
            empty={<EmptyState title={t('analyticsPage.noSources')} />}
          />
        </div>
      </div>
    </div>
  );
}

function packOf(queries) {
  const list = Array.isArray(queries) ? queries : [];
  const first = list.find((row) => row.found) || list[0];
  return Array.isArray(first?.pack) ? first.pack : [];
}

function MapsTab({ data }) {
  const { t, fmt, lang } = useT();
  const maps = data.maps || {};
  const queries = maps.queries || [];
  const summary = maps.summary || {};
  const pack = packOf(queries);
  const history = Array.isArray(maps.history) ? maps.history : [];
  const historyPoints = history.map((row) => (row.bestPosition ? 21 - row.bestPosition : 0));
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Total name="maps-best" value={summary.bestPosition || 0}>
          <KpiTile label={t('analyticsPage.mapsBest')} value={summary.bestPosition ? `#${summary.bestPosition}` : t('analyticsPage.dash')} hint={t('analyticsPage.noComparison')} />
        </Total>
        <Total name="maps-avg" value={summary.avgPosition || 0}>
          <KpiTile label={t('analyticsPage.mapsAvg')} value={summary.avgPosition ? fmt.number(summary.avgPosition, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : t('analyticsPage.dash')} hint={t('analyticsPage.noComparison')} />
        </Total>
        <Total name="maps-rating" value={summary.rating || 0}>
          <KpiTile label={t('analyticsPage.mapsRating')} value={summary.rating ? `${fmt.number(summary.rating, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ★` : t('analyticsPage.dash')} hint={t('analyticsPage.noComparison')} />
        </Total>
        <Total name="maps-reviews" value={summary.reviews || 0}>
          <KpiTile label={t('analyticsPage.mapsReviews')} value={fmt.number(summary.reviews || 0)} hint={t('analyticsPage.noComparison')} />
        </Total>
      </div>
      <Card title={t('analyticsPage.mapsTitle')}>
        <p className="text-xs text-muted">
          {t('copy.mapsNote', { address: data.subject?.address || t('copy.mapsNoAddress'), next: maps.nextRunAt ? fmt.date(maps.nextRunAt) : t('analyticsPage.dash') })}
        </p>
        <div className="mt-2">
          <SupportDisclosure>
            <p>{supportText(lang, 'analyticsMaps')}</p>
          </SupportDisclosure>
        </div>
        <p className="mt-2 text-xs text-muted">{maps.lastRunAt ? t('analyticsPage.mapsLast', { when: fmt.dateTime(maps.lastRunAt) }) : t('analyticsPage.mapsNever')}</p>
        {maps.lastError ? <div className="mt-3"><Banner tone="warning">{maps.lastError}</Banner></div> : null}
        {pack.length ? (
          <ol className="mt-4 space-y-2">
            {pack.slice(0, 8).map((row) => (
              <li key={`${row.position}-${row.title}`} className={`flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-cms border px-3 py-2.5 ${row.isSelf ? 'border-accent bg-accent-soft' : 'border-subtle bg-surface-2'}`}>
                <div className="flex min-w-0 items-center gap-3">
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${row.isSelf ? 'bg-accent-strong text-accent-contrast' : 'bg-surface text-fg'}`}>{row.position}</span>
                  <div className="min-w-0">
                    <p className="break-words text-sm">{row.title || t('analyticsPage.mapsUnknown')}</p>
                    <p className="break-words text-xs text-muted">{row.address}</p>
                  </div>
                </div>
                <div className="text-right text-xs text-muted">
                  {row.rating ? <p>{fmt.number(row.rating, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ★</p> : null}
                  {row.reviews ? <p>{t('analyticsPage.reviewCount', { n: row.reviews })}</p> : null}
                </div>
              </li>
            ))}
          </ol>
        ) : <p className="mt-4 text-sm text-muted">{t('analyticsPage.mapsEmpty')}</p>}
      </Card>
      <DataTable
        label={t('analyticsPage.mapsKeywords')}
        rows={queries}
        rowKey={(row) => row.keyword}
        columns={[
          { key: 'keyword', label: t('analyticsPage.keyword'), primary: true },
          { key: 'position', label: t('analyticsPage.position'), render: (row) => (row.found ? `#${row.position}` : t('analyticsPage.notFound')) },
          { key: 'found', label: t('analyticsPage.inList'), render: (row) => (row.found ? t('analyticsPage.found') : t('analyticsPage.no')) },
          { key: 'category', label: t('analyticsPage.category'), render: (row) => row.listing?.category || t('analyticsPage.dash') },
        ]}
        empty={<EmptyState title={t('analyticsPage.noRank')} />}
      />
      {history.length > 1 ? (
        <Card title={t('analyticsPage.history')}>
          <Sparkline values={historyPoints} label={t('analyticsPage.history')} width={280} height={56} className="h-16 w-full max-w-full" />
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {history.slice(-4).map((row) => (
              <div key={row.ranAt} className="rounded-cms-sm bg-surface-2 p-3 text-xs text-muted">
                <p>{fmt.date(row.ranAt)}</p>
                <p className="mt-1 text-sm text-fg">#{row.bestPosition || t('analyticsPage.dash')}</p>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
    </div>
  );
}

function Funnel({ stages }) {
  const { t, fmt } = useT();
  const percent = (n) => `${fmt.number(Number(n) || 0, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  if (!stages.length) return <p className="text-sm text-muted">{t('analyticsPage.noShopSessions')}</p>;
  const max = Math.max(...stages.map((row) => Number(row.count) || 0), 1);
  return (
    <ol className="space-y-3">
      {stages.map((stage, index) => (
        <li key={stage.id || stage.label} data-total={`funnel-${stage.id}`} data-value={stage.count}>
          <div className="mb-1 flex flex-wrap items-end justify-between gap-3">
            <p className="text-sm">{stage.label}</p>
            <p className="text-xs text-muted">{`${fmt.number(stage.count || 0)} · ${percent(stage.share)}`}</p>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(4, (Number(stage.count) / max) * 100)}%` }} />
          </div>
          {index > 0 && Number(stage.dropoff) > 0 ? <p className="mt-1 text-xs text-danger-text">{t('analyticsPage.dropoff', { drop: percent(stage.dropoff), kept: percent(stage.kept) })}</p> : null}
        </li>
      ))}
    </ol>
  );
}

function ShopTab({ data }) {
  const { t, fmt } = useT();
  const ecommerce = data.ecommerce;
  const percent = (n) => `${fmt.number(Number(n) || 0, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  const kroner = (n) => t('analyticsPage.kroner', { amount: fmt.number(Number(n) || 0, { maximumFractionDigits: 0 }) });
  if (!ecommerce) return <p className="text-sm text-muted">{t('analyticsPage.noShopSessions')}</p>;
  const series = ecommerce.series || [];
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">{t('analyticsPage.shopIntro')}</p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Total name="revenue" value={ecommerce.revenue || 0}>
          <KpiTile label={t('analyticsPage.revenue')} value={kroner(ecommerce.revenue)} trend={series.map((row) => row.revenue || 0)} hint={t('analyticsPage.noComparison')} />
        </Total>
        <Total name="orders" value={ecommerce.orders || 0}>
          <KpiTile label={t('analyticsPage.orders')} value={fmt.number(ecommerce.orders || 0)} trend={series.map((row) => row.orders || 0)} hint={t('analyticsPage.noComparison')} />
        </Total>
        <Total name="aov" value={ecommerce.aov || 0}>
          <KpiTile label={t('analyticsPage.aov')} value={kroner(ecommerce.aov)} hint={t('analyticsPage.noComparison')} />
        </Total>
        <Total name="conversionRate" value={ecommerce.conversionRate || 0}>
          <KpiTile label={t('analyticsPage.conversion')} value={percent(ecommerce.conversionRate)} hint={t('analyticsPage.noComparison')} />
        </Total>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <p className="text-xs text-muted">{t('analyticsPage.units')}</p>
          <p className="mt-1 text-xl font-semibold" data-total="unitsSold" data-value={ecommerce.unitsSold || 0}>{fmt.number(ecommerce.unitsSold || 0)}</p>
          <p className="mt-1 text-xs text-muted">{t('analyticsPage.perOrder', { n: fmt.number(ecommerce.itemsPerOrder || 0, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">{t('analyticsPage.returning')}</p>
          <p className="mt-1 text-xl font-semibold" data-total="returningRate" data-value={ecommerce.returningRate || 0}>{percent(ecommerce.returningRate)}</p>
          <p className="mt-1 text-xs text-muted">{t('analyticsPage.returningOf', { returning: ecommerce.returningCustomers || 0, customers: ecommerce.customers || 0 })}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">{t('analyticsPage.newCustomers')}</p>
          <p className="mt-1 text-xl font-semibold" data-total="newCustomers" data-value={ecommerce.newCustomers || 0}>{fmt.number(ecommerce.newCustomers || 0)}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">{t('analyticsPage.cancelled')}</p>
          <p className="mt-1 text-xl font-semibold" data-total="cancelled" data-value={ecommerce.cancelled || 0}>{fmt.number(ecommerce.cancelled || 0)}</p>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-5">
        <Card title={t('analyticsPage.funnel')} className="lg:col-span-3">
          <p className="mb-4 text-xs text-muted">{t('analyticsPage.funnelHint')}</p>
          <Funnel stages={ecommerce.funnel || []} />
        </Card>
        <div className="space-y-3 lg:col-span-2">
          <Card>
            <p className="text-xs text-muted">{t('analyticsPage.cartAbandon')}</p>
            <p className="mt-1 text-3xl font-semibold" data-total="abandon-cart" data-value={ecommerce.abandonment?.cart || 0}>{percent(ecommerce.abandonment?.cart)}</p>
            <p className="mt-2 text-xs text-muted">{t('analyticsPage.cartAbandonHint')}</p>
          </Card>
          <Card>
            <p className="text-xs text-muted">{t('analyticsPage.checkoutAbandon')}</p>
            <p className="mt-1 text-3xl font-semibold" data-total="abandon-checkout" data-value={ecommerce.abandonment?.checkout || 0}>{percent(ecommerce.abandonment?.checkout)}</p>
            <p className="mt-2 text-xs text-muted">{t('analyticsPage.checkoutAbandonHint')}</p>
          </Card>
        </div>
      </div>
      <DataTable
        label={t('analyticsPage.topProducts')}
        rows={ecommerce.topProducts || []}
        rowKey={(row) => row.name}
        columns={[
          { key: 'name', label: t('analyticsPage.product'), primary: true },
          { key: 'count', label: t('analyticsPage.sold'), render: (row) => <span data-total={`product:${row.name}`} data-value={row.count}>{fmt.number(row.count)}</span> },
          { key: 'revenue', label: t('analyticsPage.sales'), align: 'right', render: (row) => kroner(row.revenue) },
        ]}
        empty={<EmptyState title={t('analyticsPage.noOrders')} />}
      />
    </div>
  );
}

function SetupForm({ settings, form, setForm, saving, saveError, dirty, onSave, onVerify }) {
  const { t, lang } = useT();
  const [open, setOpen] = useState(false);
  if (!settings || !form) return null;
  return (
    <div className="space-y-3">
      <SaveBar dirty={dirty} saving={saving} onSave={onSave} onDiscard={() => setForm(formOf(settings))} />
      <Button type="button" variant="plain" onClick={() => setOpen((value) => !value)}>
        {open ? t('analyticsPage.setupHide') : t('analyticsPage.setupShow')}
      </Button>
      {open ? (
        <form onSubmit={(event) => { event.preventDefault(); if (dirty) onSave(); }}>
          <button type="submit" className="cms-sr-only" disabled={!dirty || saving}>{t('common.save')}</button>
          <Card>
            <div className="space-y-4">
              <Input label={t('analyticsPage.domain')} value={form.domain} onChange={(value) => setForm((current) => ({ ...current, domain: value }))} />
              <Input label={t('analyticsPage.measurement')} value={form.measurementId} onChange={(value) => setForm((current) => ({ ...current, measurementId: value }))} />
              <SupportDisclosure>
                <p>{supportText(lang, 'analyticsSetup')}</p>
              </SupportDisclosure>
              <div>
                <p className="text-[13px] font-medium">{t('analyticsPage.dnsTitle')}</p>
                <code className="mt-1 block break-all text-sm">{settings.dnsRecord}</code>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm">{t('analyticsPage.statusLabel')}</p>
                <Badge tone={settings.verified ? 'success' : 'warning'}>{settings.verified ? t('analyticsPage.verified') : t('analyticsPage.unverified')}</Badge>
              </div>
              {saveError ? <Banner tone="danger">{saveError}</Banner> : null}
              <Button type="button" onClick={onVerify} disabled={saving}>{t('analyticsPage.verify')}</Button>
            </div>
          </Card>
        </form>
      ) : null}
    </div>
  );
}

/** The analytics page. `ctx.setLoading` still marks a save or a record check. */
export function AnalyticsPage({ ctx }) {
  const { t } = useT();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [settings, setSettings] = useState(null);
  const [form, setForm] = useState(null);
  const [range, setRange] = useState('30d');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [tab, setTab] = useState('overview');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const dirty = useDirty(formOf(settings), form);

  const load = useCallback(async (nextRange, nextFrom, nextTo) => {
    const fromValue = nextFrom === undefined ? from : nextFrom;
    const toValue = nextTo === undefined ? to : nextTo;
    const [overviewResult, settingsResult] = await Promise.all([
      api.get(overviewPath(nextRange, fromValue, toValue), { quiet: true }).then((value) => ({ ok: true, value })).catch((err) => ({ ok: false, err })),
      api.get('/analytics', { quiet: true }).then((value) => ({ ok: true, value })).catch((err) => ({ ok: false, err })),
    ]);
    const nextData = overviewResult.ok ? overviewResult.value : null;
    let overviewError = overviewResult.ok ? '' : (overviewResult.err?.message || t('analyticsPage.loadFailed'));
    const nextSettings = settingsResult.ok ? settingsResult.value : null;
    if (!overviewError && !settingsResult.ok) overviewError = settingsResult.err?.message || t('analyticsPage.loadFailed');
    if (nextData) {
      setData(nextData);
      setError('');
    } else setError(overviewError);
    if (nextSettings) {
      setSettings(nextSettings);
      setForm(formOf(nextSettings));
    }
  }, [from, to, t]);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    void loadRef.current('30d', '', '');
  }, []);

  const applyRange = (id) => {
    setRange(id);
    if (id !== 'custom') void load(id, from, to);
  };

  const runBusy = async (fn) => {
    setSaving(true);
    setSaveError('');
    ctx?.setLoading?.(true);
    try {
      await fn();
    } finally {
      setSaving(false);
      ctx?.setLoading?.(false);
    }
  };

  const save = () => runBusy(async () => {
    try {
      const payload = await api.put('/analytics', settingsBody(form), { quiet: true });
      const next = { ...(settings || {}), ...payload };
      setSettings(next);
      setForm(formOf(next));
      notify({ tone: 'success', message: t('analyticsPage.saved') });
    } catch (err) {
      const message = err?.message || t('analyticsPage.saveFailed');
      setSaveError(message);
      notify({ tone: 'danger', message });
    }
  });

  const verify = () => runBusy(async () => {
    try {
      const payload = await api.post('/analytics/verify', undefined, { quiet: true });
      const next = { ...(settings || {}), ...payload };
      setSettings(next);
      setForm(formOf(next));
      notify({ tone: 'success', message: t('analyticsPage.checked') });
    } catch (err) {
      const message = err?.message || t('analyticsPage.verifyFailed');
      setSaveError(message);
      notify({ tone: 'danger', message });
    }
  });

  const advanced = Boolean(data?.access?.level === 'advanced' || data?.access?.ecommerce);
  const seo = seoReady(data?.seo);
  const tabs = pageTabs(advanced, seo, t);
  const visible = tabs.some((entry) => entry.id === tab) ? tab : 'overview';
  const state = analyticsState(data, error);
  const subtitle = data
    ? `${data.subject?.name || t('analyticsPage.subjectFallback')} · ${data.subject?.address || t('analyticsPage.addressFallback')}`
    : undefined;

  return (
    <Page title={advanced ? t('analyticsPage.titleShop') : t('analyticsPage.titleSeo')} subtitle={subtitle}>
      <div data-analytics-state={state} data-analytics-level={advanced ? 'advanced' : 'basic'} className="min-w-0 max-w-full space-y-5">
        <FilterChips
          label={t('analyticsPage.ranges')}
          chips={RANGES.map((id) => ({ id, label: rangeLabel(id, t) }))}
          value={range}
          onChange={applyRange}
        />
        {range === 'custom' ? (
          <div className="space-y-3">
            <DateRange label={t('analyticsPage.ranges')} value={{ from, to }} onChange={(value) => { setFrom(value.from); setTo(value.to); }} />
            <Button type="button" variant="primary" onClick={() => load('custom', from, to)}>{t('analyticsPage.showRange')}</Button>
          </div>
        ) : null}
        {error ? <Banner tone="danger">{error}</Banner> : null}
        {state === 'loading' ? <Skeleton lines={4} label={t('app.loading')} /> : null}
        {data ? (
          <>
            <Tabs tabs={tabs} value={visible} onChange={setTab} label={t('analyticsPage.tabs')} idBase={TAB_BASE} />
            <TabPanel idBase={TAB_BASE} id={visible}>
              {visible === 'overview' ? <OverviewTab data={data} /> : null}
              {visible === 'maps' ? <MapsTab data={data} /> : null}
              {visible === 'shop' ? <ShopTab data={data} /> : null}
              {visible === 'google-ai' && seo ? (
                <div className="cms-legacy min-w-0 max-w-full"><SeoGoogleAi seo={seo} /></div>
              ) : null}
              {visible === 'reports' && seo ? (
                <div className="cms-legacy min-w-0 max-w-full"><SeoReports seo={seo} /></div>
              ) : null}
            </TabPanel>
          </>
        ) : null}
        <SetupForm
          settings={settings}
          form={form}
          setForm={setForm}
          saving={saving}
          saveError={saveError}
          dirty={dirty}
          onSave={save}
          onVerify={verify}
        />
      </div>
    </Page>
  );
}
