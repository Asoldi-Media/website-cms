/** Order list: tabs, debounced search, filters, pages of 50, and bulk ship, cancel and print. */
import { useEffect, useMemo, useState } from 'react';
import { API_BASE, api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { STATUS, statusLabel, statusMap } from '../../i18n/status.js';
import { Banner, DataTable, EmptyState, Select, StatusBadge, useConfirm } from '../../ui/index.js';
import { kr, when } from '../shared/shop-ui.jsx';
import { SEARCH_DELAY_MS, debounceValue } from './debounce.js';
import { orderErrorText } from './order-requests.js';
import './texts.js';

/** Rows asked for in one page. */
export const PAGE_SIZE = 50;

const EMPTY = { rows: [], total: 0, counts: { all: 0, unfulfilled: 0, unpaid: 0 } };

function optionsFor(kind) {
  return Object.keys(STATUS[kind] || {}).map((value) => ({ value, label: statusLabel(kind, value) }));
}

/**
 * Columns for the order table. The order number is the card title; email and date stay off the card.
 * @param {(key: string, vars?: object) => string} t
 */
export function orderColumns(t) {
  return [
    { key: 'number', label: t('orders.colNumber'), primary: true, render: (row) => row.number || '–' },
    { key: 'customer', label: t('orders.colCustomer'), render: (row) => row.customerName || '–' },
    { key: 'email', label: t('orders.colEmail'), hideOnMobile: true, render: (row) => row.customerEmail || '–' },
    { key: 'when', label: t('orders.colWhen'), hideOnMobile: true, render: (row) => when(row.purchasedAt) },
    { key: 'total', label: t('orders.colTotal'), align: 'right', render: (row) => kr(row.totalMinor, row.currency) },
    { key: 'payment', label: t('orders.colPayment'), render: (row) => <StatusBadge status={row.paymentStatus} map={statusMap('payment')} /> },
    { key: 'fulfillment', label: t('orders.colFulfillment'), render: (row) => <StatusBadge status={row.fulfillment?.status} map={statusMap('fulfilment')} /> },
    { key: 'status', label: t('orders.colStatus'), render: (row) => <StatusBadge status={row.status} map={statusMap('order')} /> },
  ];
}

function ordersPath({ q, tab, status, payment, fulfillment, page }) {
  const params = new URLSearchParams();
  params.set('limit', String(PAGE_SIZE));
  params.set('page', String(page || 1));
  if (tab) params.set('tab', tab);
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  if (payment) params.set('payment', payment);
  if (fulfillment) params.set('fulfillment', fulfillment);
  return `/shop/admin/orders?${params.toString()}`;
}

function printHref(ids) {
  const list = ids.map((id) => encodeURIComponent(id)).join(',');
  return `${API_BASE}/shop/admin/orders/print?ids=${list}&kind=packing`;
}

/**
 * The order list. `reloadKey` bumps after a drawer action so the rows are fetched again.
 * @param {object} props
 * @param {(row: object) => void} [props.onOpen]
 * @param {number} [props.reloadKey]
 */
export function OrdersList({ onOpen, reloadKey = 0 }) {
  const { t } = useT();
  const [confirm, confirmElement] = useConfirm();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('all');
  const [status, setStatus] = useState('');
  const [payment, setPayment] = useState('');
  const [fulfillment, setFulfillment] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState([]);
  const [summary, setSummary] = useState(null);
  const [tick, setTick] = useState(0);
  const applySearch = useMemo(() => debounceValue((value) => {
    setQ(value);
    setPage(1);
  }, SEARCH_DELAY_MS), []);

  useEffect(() => () => applySearch.cancel(), [applySearch]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api.get(ordersPath({ q, tab, status, payment, fulfillment, page }), { quiet: true }).then((body) => {
      if (!live) return;
      setData(body && Array.isArray(body.rows) ? body : EMPTY);
      setError('');
    }).catch((err) => {
      if (!live) return;
      setError(orderErrorText(err) || t('orders.loadFailed'));
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, [q, tab, status, payment, fulfillment, page, reloadKey, tick, t]);

  const rows = Array.isArray(data.rows) ? data.rows : [];
  const counts = data.counts || EMPTY.counts;

  async function runBulk(action, ids) {
    if (action === 'cancel') {
      const ok = await confirm({
        title: t('orders.bulkCancelTitle'),
        message: t('orders.bulkCancelText'),
        confirmLabel: t('orders.bulkCancel'),
        tone: 'danger',
      });
      if (!ok) return;
    }
    const body = { action, ids };
    if (action === 'ship') body.notify = true;
    try {
      const answer = await api.post('/shop/admin/orders/bulk', body, { quiet: true });
      setSummary(answer);
      setSelected([]);
      setTick((n) => n + 1);
    } catch (err) {
      setSummary({ succeeded: 0, failed: ids.length, results: [{ ok: false, error: orderErrorText(err) }] });
    }
  }

  async function onPrint(event) {
    event.preventDefault();
    const ids = selected;
    try {
      const res = await api.get(`/shop/admin/orders/print?ids=${ids.map((id) => encodeURIComponent(id)).join(',')}&kind=packing`, { raw: true, quiet: true });
      const html = await res.text();
      const view = window.open('', '_blank', 'noopener');
      if (!view) return;
      view.document.write(html);
      view.document.close();
    } catch (err) {
      setSummary({ succeeded: 0, failed: ids.length, results: [{ ok: false, error: orderErrorText(err) }] });
    }
  }

  const summaryErrors = (summary?.results || []).filter((row) => !row.ok && row.error).map((row) => row.error);

  return (
    <div data-orders-list className="min-w-0 max-w-full space-y-3">
      {confirmElement}
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Select label={t('orders.filterStatus')} value={status} placeholder={t('orders.filterAny')} options={optionsFor('order')} onChange={(value) => { setStatus(value); setPage(1); }} />
        <Select label={t('orders.filterPayment')} value={payment} placeholder={t('orders.filterAny')} options={optionsFor('payment')} onChange={(value) => { setPayment(value); setPage(1); }} />
        <Select label={t('orders.filterFulfillment')} value={fulfillment} placeholder={t('orders.filterAny')} options={optionsFor('fulfilment')} onChange={(value) => { setFulfillment(value); setPage(1); }} />
      </div>
      {selected.length ? (
        <p className="text-sm">
          <a href={printHref(selected)} target="_blank" rel="noreferrer" className="font-medium text-accent-text underline" onClick={onPrint}>{t('orders.print')}</a>
        </p>
      ) : null}
      <DataTable
        label={t('orders.searchLabel')}
        columns={orderColumns(t)}
        rows={rows}
        search={{ label: t('orders.searchLabel'), placeholder: t('orders.searchPlaceholder'), value: typed, onChange: (value) => { setTyped(value); applySearch(value); } }}
        filters={{
          label: t('orders.tabs'),
          value: tab,
          onChange: (value) => { setTab(value); setPage(1); },
          chips: [
            { id: 'all', label: t('orders.tabAll'), count: counts.all },
            { id: 'unfulfilled', label: t('orders.tabUnfulfilled'), count: counts.unfulfilled },
            { id: 'unpaid', label: t('orders.tabUnpaid'), count: counts.unpaid },
          ],
        }}
        pagination={{ page, pageSize: PAGE_SIZE, total: Number(data.total) || 0, onPageChange: setPage }}
        selectable
        selected={selected}
        onSelectedChange={setSelected}
        bulkActions={[
          { id: 'ship', label: t('orders.bulkShip'), onSelect: (ids) => { void runBulk('ship', ids); } },
          { id: 'cancel', label: t('orders.bulkCancel'), tone: 'danger', onSelect: (ids) => { void runBulk('cancel', ids); } },
        ]}
        onRowClick={onOpen}
        loading={loading}
        empty={<EmptyState title={t('orders.emptyTitle')} text={t('orders.emptyText')} />}
      />
      {summary ? (
        <Banner tone={summary.failed ? 'warning' : 'success'}>
          {t('orders.bulkSummary', { ok: summary.succeeded ?? 0, failed: summary.failed ?? 0 })}
          {summaryErrors.length ? ` ${summaryErrors.join(' ')}` : null}
        </Banner>
      ) : null}
    </div>
  );
}
