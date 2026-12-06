/** Product list (#/products): search, filters, sort and pages live in the hash and come from GET /admin/products. */
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { navigate, toHash, useRoute } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { Badge, Banner, Button, DataTable, EmptyState, FilterChips, StatusBadge, Thumbnail } from '../../ui/index.js';
import { chipsFromFacets, listQuery, queryFromState, stateFromQuery } from './products-list-model.js';
import './texts.js';

function useDebounced(value, wait) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (value === debounced) return undefined;
    const id = setTimeout(() => setDebounced(value), wait);
    return () => clearTimeout(id);
  }, [value, wait, debounced]);
  return debounced;
}

function defaultLoad(queryString) {
  return api.get(`/admin/products?${queryString}`, { quiet: true });
}

function priceText(row, t, fmt) {
  if (row?.contactInsteadOfPrice) return t('products.contactPrice');
  const price = row?.price;
  if (typeof price === 'number' && Number.isFinite(price)) return fmt.number(price);
  if (price == null || price === '') return '–';
  return String(price);
}

function stockText(row, t, fmt) {
  if (typeof row?.stockTotal !== 'number' || !Number.isFinite(row.stockTotal)) return t('products.stockUntracked');
  return fmt.number(row.stockTotal);
}

function filtering(state) {
  return Boolean(state.q || state.status || state.availability || state.stock || state.category || state.collection);
}

/**
 * The paged product table. `load` receives the query string and defaults to GET /admin/products.
 * @param {object} [props]
 * @param {(queryString: string) => Promise<object>} [props.load]
 * @param {(error: Error) => void} [props.onFail] first load failed (other than 401)
 */
export function ProductsList({ load = defaultLoad, onFail }) {
  const { t, fmt } = useT();
  const location = useRoute();
  const [state, setState] = useState(() => stateFromQuery(location.query));
  const stateRef = useRef(state);
  stateRef.current = state;
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const seen = useRef(false);
  const [draft, setDraft] = useState(state.q);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const debounced = useDebounced(draft, 250);
  const qs = listQuery(state);

  // Back and reload come through the hash. A click updates local state at once, then the hash.
  useEffect(() => {
    const next = stateFromQuery(location.query);
    if (listQuery(next) === listQuery(stateRef.current)) return;
    stateRef.current = next;
    setState(next);
    setDraft(next.q);
  }, [location.hash]);

  useEffect(() => {
    if (debounced === stateRef.current.q) return;
    apply({ q: debounced, page: 1 });
  }, [debounced]);

  function apply(patch) {
    const next = stateFromQuery({ ...stateRef.current, ...patch });
    stateRef.current = next;
    setState(next);
    navigate(toHash('/products', queryFromState(next)), { replace: true });
  }

  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.resolve()
      .then(() => load(qs))
      .then((body) => {
        if (!live) return;
        seen.current = true;
        setData(body && typeof body === 'object' ? body : {});
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (!live) return;
        if (Number(err?.status) !== 401 && !seen.current && failRef.current) {
          failRef.current(err);
          return;
        }
        setError(err);
        setLoading(false);
      });
    return () => { live = false; };
  }, [qs, load, attempt]);

  function openNew() {
    navigate('/products/new');
  }

  function clearFilters() {
    setDraft('');
    apply({ q: '', status: '', availability: '', stock: '', category: '', collection: '', page: 1 });
  }

  const labels = {
    status: { active: t('products.statusActive'), draft: t('products.statusDraft') },
    stock: {
      in: t('products.stockIn'),
      low: t('products.stockLow'),
      out: t('products.stockOut'),
      untracked: t('products.stockUntracked'),
    },
  };
  const facets = chipsFromFacets(data?.facets, labels);
  const rows = Array.isArray(data?.items) ? data.items : [];
  const total = Number.isFinite(Number(data?.total)) ? Number(data.total) : 0;
  const statusMap = {
    active: { label: t('products.statusActive'), tone: 'success' },
    draft: { label: t('products.statusDraft'), tone: 'neutral' },
  };
  const columns = [
    { key: 'image', label: t('products.image'), render: (row) => <Thumbnail src={row.imageUrl || ''} alt="" size="sm" /> },
    { key: 'name', label: t('products.name'), sortable: true, primary: true },
    { key: 'sku', label: t('products.sku') },
    { key: 'status', label: t('products.status'), render: (row) => <StatusBadge status={row.status} map={statusMap} /> },
    { key: 'price', label: t('products.price'), sortable: true, render: (row) => priceText(row, t, fmt) },
    {
      key: 'stock',
      label: t('products.stock'),
      sortable: true,
      render: (row) => (
        <span className="inline-flex items-center gap-1">
          {stockText(row, t, fmt)}
          {row.lowStock ? <Badge tone="warning">{t('products.lowStock')}</Badge> : null}
        </span>
      ),
    },
    { key: 'variants', label: t('products.variants'), render: (row) => fmt.number(Number(row.variantCount) || 0) },
    { key: 'updated', label: t('products.updated'), sortable: true, render: (row) => fmt.dateTime(row.updatedAt) || '–' },
  ];
  const groups = [
    ['status', t('products.status'), facets.status, state.status],
    ['stock', t('products.stock'), facets.stock, state.stock],
    ['category', t('products.category'), facets.categories, state.category],
  ];
  const empty = filtering(state)
    ? <EmptyState title={t('products.noMatchTitle')} text={t('products.noMatchText')} action={<Button onClick={clearFilters}>{t('products.clear')}</Button>} />
    : <EmptyState title={t('products.emptyTitle')} text={t('products.emptyText')} action={<Button variant="primary" onClick={openNew}>{t('products.new')}</Button>} />;
  const showTable = data || loading || !error;

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button variant="primary" onClick={openNew}>{t('products.new')}</Button>
      </div>
      {error ? (
        <Banner tone="danger" action={<Button onClick={() => setAttempt((n) => n + 1)}>{t('products.retry')}</Button>}>
          {t('products.loadFailed')}
        </Banner>
      ) : null}
      {groups.map(([key, label, chips, value]) => (chips.length ? (
        <FilterChips key={key} label={label} chips={chips} value={value} onChange={(id) => apply({ [key]: value === id ? '' : id, page: 1 })} />
      ) : null))}
      {showTable ? (
        <DataTable
          label={t('products.table')}
          columns={columns}
          rows={loading ? [] : rows}
          sort={{ key: state.sort, dir: state.dir }}
          onSortChange={(next) => apply({ sort: next?.key || 'name', dir: next?.dir === 'desc' ? 'desc' : 'asc', page: 1 })}
          onRowClick={(row) => navigate(`/products/${encodeURIComponent(row.id)}`)}
          search={{ value: draft, onChange: setDraft, label: t('products.search'), placeholder: t('products.searchPlaceholder') }}
          pagination={data ? { page: state.page, pageSize: state.limit, total, onPageChange: (page) => apply({ page }) } : undefined}
          loading={loading}
          empty={empty}
        />
      ) : null}
    </div>
  );
}
