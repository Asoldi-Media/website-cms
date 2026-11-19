/**
 * DataTable with search, filter chips, sortable headers, server pagination, row selection with a
 * bulk bar, and a card layout below 768 px. Pagination and FilterChips are exported too.
 */
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { t } from '../i18n/index.js';
import { cx } from './cx.js';
import { Button, IconButton } from './Button.jsx';
import { Checkbox } from './Choice.jsx';
import { SearchInput } from './Field.jsx';
import { EmptyState, Skeleton } from './Feedback.jsx';
import { ariaSort, nextSort, pageInfo, selectionState, toggleAll, toggleRow } from './table-model.js';

/**
 * FilterChips: one-tap filters (aria-pressed buttons).
 * @param {object} props
 * @param {string} props.label accessible name of the group
 * @param {{id: string, label: string, count?: number}[]} props.chips
 * @param {string|string[]} props.value selected id (or ids when multiple)
 * @param {(value: string|string[]) => void} props.onChange
 * @param {boolean} [props.multiple]
 */
export function FilterChips({ label, chips = [], value, onChange, multiple = false, className }) {
  const selected = multiple ? (Array.isArray(value) ? value : []) : [value];
  return (
    <div role="group" aria-label={label} className={cx('flex flex-wrap gap-1.5', className)}>
      {chips.map((chip) => {
        const on = selected.includes(chip.id);
        return (
          <button
            key={chip.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange?.(multiple ? toggleRow(selected, chip.id) : chip.id)}
            className={cx('cms-focus cms-motion inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[13px] transition-colors', on ? 'border-accent bg-accent-soft text-accent-text' : 'border-strong bg-surface text-fg hover:bg-surface-2')}
          >
            {chip.label}
            {Number.isFinite(chip.count) ? <span className="text-xs opacity-80">({chip.count})</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Pagination for server-side pages.
 * @param {object} props
 * @param {number} props.page 1-based
 * @param {number} props.pageSize
 * @param {number} props.total
 * @param {(page: number) => void} props.onPageChange
 * @param {string} [props.label] accessible name, default "Sider"
 */
export function Pagination({ page, pageSize, total, onPageChange, label = t('ui.pages'), className }) {
  const info = pageInfo({ page, pageSize, total });
  return (
    <nav aria-label={label} className={cx('flex flex-wrap items-center justify-between gap-2 text-sm text-muted', className)}>
      <p aria-live="polite">{info.total ? t('ui.range', { from: info.from, to: info.to, total: info.total }) : t('ui.zeroMatches')}</p>
      <div className="flex items-center gap-1">
        <IconButton label={t('ui.prevPage')} icon={ChevronLeft} size="sm" variant="secondary" disabled={!info.hasPrev} onClick={() => onPageChange?.(info.page - 1)} />
        <span className="px-2 text-fg">{t('ui.pageOf', { page: info.page, pages: info.pages })}</span>
        <IconButton label={t('ui.nextPage')} icon={ChevronRight} size="sm" variant="secondary" disabled={!info.hasNext} onClick={() => onPageChange?.(info.page + 1)} />
      </div>
    </nav>
  );
}

function SortHeader({ column, sort, onSortChange }) {
  const state = ariaSort(sort, column.key);
  const Icon = state === 'descending' ? ArrowDown : ArrowUp;
  return (
    <button type="button" onClick={() => onSortChange?.(nextSort(sort, column.key))} className="cms-focus inline-flex items-center gap-1 rounded-cms-sm font-semibold hover:text-fg">
      {column.label}
      <Icon size={14} className={state === 'none' ? 'opacity-0' : 'opacity-100'} aria-hidden="true" />
    </button>
  );
}

function cellContent(column, row) {
  if (typeof column.render === 'function') return column.render(row);
  const v = row?.[column.key];
  return v == null || v === '' ? '–' : String(v);
}

/**
 * DataTable.
 * @param {object} props
 * @param {string} props.label accessible name (table caption, screen readers only)
 * @param {{key: string, label: string, sortable?: boolean, render?: Function, align?: 'left'|'right'|'center', primary?: boolean, hideOnMobile?: boolean}[]} props.columns
 * @param {object[]} props.rows the current page of rows
 * @param {(row: object) => string} [props.rowKey] default row.id
 * @param {{value: string, onChange: Function, placeholder?: string, label?: string}} [props.search]
 * @param {{label: string, chips: object[], value: string|string[], onChange: Function, multiple?: boolean}} [props.filters]
 * @param {{key: string, dir: 'asc'|'desc'}} [props.sort]
 * @param {(sort: {key: string, dir: string}) => void} [props.onSortChange]
 * @param {{page: number, pageSize: number, total: number, onPageChange: Function}} [props.pagination]
 * @param {boolean} [props.selectable]
 * @param {string[]} [props.selected] selected row keys
 * @param {(keys: string[]) => void} [props.onSelectedChange]
 * @param {{id: string, label: string, onSelect: (keys: string[]) => void, tone?: 'danger'}[]} [props.bulkActions]
 * @param {(row: object) => void} [props.onRowClick] makes the primary cell a button
 * @param {boolean} [props.loading]
 * @param {import('react').ReactNode} [props.empty] EmptyState for no rows
 */
export function DataTable({
  label,
  columns = [],
  rows = [],
  rowKey = (row) => row.id,
  search,
  filters,
  sort,
  onSortChange,
  pagination,
  selectable = false,
  selected = [],
  onSelectedChange,
  bulkActions = [],
  onRowClick,
  loading = false,
  empty,
  className,
}) {
  const keys = rows.map(rowKey);
  const selState = selectionState(selected, keys);
  const primary = columns.find((c) => c.primary) || columns[0];
  const rest = columns.filter((c) => c !== primary);
  const alignClass = (c) => (c.align === 'right' ? 'text-right' : c.align === 'center' ? 'text-center' : 'text-left');
  const primaryCell = (row) => (onRowClick ? (
    <button type="button" onClick={() => onRowClick(row)} className="cms-focus rounded-cms-sm text-left font-medium text-fg hover:underline">{cellContent(primary, row)}</button>
  ) : cellContent(primary, row));
  return (
    <div className={cx('rounded-cms border border-subtle bg-surface shadow-cms', className)}>
      {search || filters ? (
        <div className="flex flex-col gap-2 border-b border-subtle p-3 md:flex-row md:items-center md:justify-between">
          {search ? <SearchInput label={search.label || t('ui.search')} value={search.value} onChange={search.onChange} placeholder={search.placeholder} className="md:max-w-xs md:flex-1" /> : null}
          {filters ? <FilterChips label={filters.label} chips={filters.chips} value={filters.value} onChange={filters.onChange} multiple={filters.multiple} /> : null}
        </div>
      ) : null}
      {selectable && selected.length ? (
        <div role="region" aria-label={t('ui.selectedRows')} className="flex flex-wrap items-center gap-2 border-b border-subtle bg-surface-2 px-3 py-2 text-sm">
          <span className="font-medium text-fg">{t('ui.selectedCount', { count: selected.length })}</span>
          {bulkActions.map((a) => (
            <Button key={a.id} size="sm" variant={a.tone === 'danger' ? 'danger-soft' : 'secondary'} onClick={() => a.onSelect?.(selected)}>{a.label}</Button>
          ))}
          <Button size="sm" variant="plain" onClick={() => onSelectedChange?.([])}>{t('ui.clearSelection')}</Button>
        </div>
      ) : null}
      {loading ? (
        <div className="p-4"><Skeleton lines={5} /></div>
      ) : !rows.length ? (
        empty || <EmptyState title={t('ui.noMatches')} text={t('ui.tryOtherSearch')} />
      ) : (
        <>
          <table className="hidden w-full border-collapse text-sm md:table">
            <caption className="cms-sr-only">{label}</caption>
            <thead>
              <tr className="border-b border-subtle text-xs text-muted">
                {selectable ? (
                  <th scope="col" className="w-10 px-3 py-2">
                    <Checkbox label={t('ui.selectAll')} hideLabel checked={selState === 'all'} indeterminate={selState === 'some'} onChange={() => onSelectedChange?.(toggleAll(selected, keys))} />
                  </th>
                ) : null}
                {columns.map((c) => (
                  <th key={c.key} scope="col" aria-sort={c.sortable ? ariaSort(sort, c.key) : undefined} className={cx('px-3 py-2 font-semibold', alignClass(c))}>
                    {c.sortable ? <SortHeader column={c} sort={sort} onSortChange={onSortChange} /> : c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => {
                const key = keys[i];
                const isSelected = selected.includes(key);
                return (
                  <tr key={key} className={cx('border-b border-subtle last:border-0', isSelected ? 'bg-accent-soft' : 'hover:bg-surface-2')}>
                    {selectable ? (
                      <td className="px-3 py-2.5">
                        <Checkbox label={t('ui.selectRow', { name: String(cellContent(primary, row)) })} hideLabel checked={isSelected} onChange={() => onSelectedChange?.(toggleRow(selected, key))} />
                      </td>
                    ) : null}
                    {columns.map((c) => (
                      <td key={c.key} className={cx('px-3 py-2.5 text-fg', alignClass(c))}>
                        {c === primary ? primaryCell(row) : cellContent(c, row)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <ul className="divide-y divide-subtle md:hidden" aria-label={label}>
            {rows.map((row, i) => {
              const key = keys[i];
              const isSelected = selected.includes(key);
              return (
                <li key={key} className={cx('flex gap-3 px-3 py-3', isSelected && 'bg-accent-soft')}>
                  {selectable ? (
                    <Checkbox label={t('ui.selectRow', { name: String(cellContent(primary, row)) })} hideLabel checked={isSelected} onChange={() => onSelectedChange?.(toggleRow(selected, key))} />
                  ) : null}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-sm">{primaryCell(row)}</div>
                    <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-[13px]">
                      {rest.filter((c) => !c.hideOnMobile).map((c) => (
                        <div key={c.key} className="contents">
                          <dt className="text-muted">{c.label}</dt>
                          <dd className="min-w-0 break-words text-fg">{cellContent(c, row)}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {pagination ? <Pagination className="border-t border-subtle px-3 py-2" {...pagination} /> : null}
    </div>
  );
}
