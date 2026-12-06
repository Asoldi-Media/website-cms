/** Customer list: debounced search, filter chips, server pages, and owner import and export. */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Badge, Banner, Button, DataTable, EmptyState } from '../../ui/index.js';
import { kr } from '../shared/shop-ui.jsx';
import { SEARCH_DELAY_MS, debounceValue } from '../orders/debounce.js';
import { ImportDialog } from './ImportDialog.jsx';
import './texts.js';

/** Rows asked for in one page. The server keeps a page at 500. */
const PAGE_SIZE = 50;

function consentBadge(t, row) {
  const status = row?.consent?.marketing?.status;
  if (status === 'granted') return <Badge tone="success">{t('customers.consentGranted')}</Badge>;
  if (status === 'withdrawn') return <Badge tone="warning">{t('customers.consentWithdrawn')}</Badge>;
  return <Badge tone="neutral">{t('customers.consentMissing')}</Badge>;
}

/**
 * Columns for the customer table. The name is the card title.
 * @param {(key: string, vars?: object) => string} t
 */
function customerColumns(t) {
  return [
    { key: 'name', label: t('customers.colName'), primary: true, render: (row) => row.name || '–' },
    { key: 'email', label: t('customers.colEmail'), render: (row) => row.email || '–' },
    { key: 'orders', label: t('customers.colOrders'), align: 'right', render: (row) => String(row.orderCount ?? 0) },
    { key: 'spent', label: t('customers.colSpent'), align: 'right', render: (row) => kr(row.totalSpentMinor) },
    { key: 'consent', label: t('customers.colConsent'), render: (row) => consentBadge(t, row) },
  ];
}

function listPath({ filter, q, page }) {
  const params = new URLSearchParams();
  params.set('filter', filter || 'all');
  params.set('page', String(page || 1));
  params.set('pageSize', String(PAGE_SIZE));
  if (q) params.set('q', q);
  return `/shop/admin/customers?${params.toString()}`;
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * The customer list. Pass `rows` to show a page that is already loaded; otherwise the list asks the server.
 * `reloadKey` bumps after a drawer change so the rows are fetched again.
 * @param {object} props
 * @param {boolean} [props.isOwner]
 * @param {(row: object) => void} [props.onOpen]
 * @param {number} [props.reloadKey]
 * @param {object[]|null} [props.rows]
 */
export function CustomersList({ isOwner = false, onOpen, reloadKey = 0, rows = null }) {
  const { t } = useT();
  const preloaded = Array.isArray(rows);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [fetched, setFetched] = useState({ rows: [], total: 0 });
  const [loading, setLoading] = useState(!preloaded);
  const [error, setError] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const applySearch = useMemo(() => debounceValue((value) => {
    setQ(value);
    setPage(1);
  }, SEARCH_DELAY_MS), []);

  useEffect(() => () => applySearch.cancel(), [applySearch]);

  useEffect(() => {
    if (preloaded) return undefined;
    let live = true;
    setLoading(true);
    api.get(listPath({ filter, q, page }), { raw: true, quiet: true }).then(async (res) => {
      if (!live) return;
      const totalHeader = res.headers?.get?.('X-Total-Count');
      const items = await res.json();
      const list = Array.isArray(items) ? items : [];
      const total = totalHeader == null || totalHeader === '' ? list.length : Number(totalHeader);
      setFetched({ rows: list, total: Number.isFinite(total) ? total : list.length });
      setError('');
    }).catch((err) => {
      if (!live) return;
      setError(err?.message || t('customers.loadFailed'));
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, [preloaded, q, filter, page, reloadKey, tick, t]);

  const shown = preloaded ? rows : fetched.rows;
  const total = preloaded ? rows.length : fetched.total;

  async function downloadCsv() {
    const params = new URLSearchParams();
    params.set('filter', filter);
    if (q) params.set('q', q);
    params.set('sep', 'semicolon');
    try {
      const res = await api.get(`/shop/admin/customers/export.csv?${params}`, { raw: true, quiet: true });
      saveBlob(await res.blob(), 'kunder.csv');
      setError('');
    } catch (err) {
      setError(err?.message || t('customers.exportFailed'));
    }
  }

  return (
    <div data-customers-list className="min-w-0 max-w-full space-y-3">
      {isOwner ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setImportOpen(true)}>{t('customers.import')}</Button>
          <Button variant="secondary" onClick={() => { void downloadCsv(); }}>{t('customers.export')}</Button>
        </div>
      ) : null}
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <DataTable
        label={t('customers.searchLabel')}
        columns={customerColumns(t)}
        rows={shown}
        search={{ label: t('customers.searchLabel'), placeholder: t('customers.searchPlaceholder'), value: typed, onChange: (value) => { setTyped(value); applySearch(value); } }}
        filters={{
          label: t('customers.filters'),
          value: filter,
          onChange: (value) => { setFilter(value); setPage(1); },
          chips: [
            { id: 'all', label: t('customers.filterAll') },
            { id: 'buyers', label: t('customers.filterBuyers') },
            { id: 'repeat', label: t('customers.filterRepeat') },
            { id: 'lapsed90', label: t('customers.filterLapsed') },
          ],
        }}
        pagination={{ page, pageSize: PAGE_SIZE, total: Number(total) || 0, onPageChange: setPage }}
        onRowClick={onOpen}
        loading={preloaded ? false : loading}
        empty={<EmptyState title={t('customers.emptyTitle')} text={t('customers.emptyText')} />}
      />
      {isOwner ? (
        <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} onDone={() => setTick((n) => n + 1)} />
      ) : null}
    </div>
  );
}
