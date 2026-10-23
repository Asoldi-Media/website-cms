/** Pure helpers behind DataTable: sort, search, filter, paginate and row selection. */

function cellValue(row, column) {
  if (typeof column?.sortValue === 'function') return column.sortValue(row);
  return row?.[column?.key];
}

function compare(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'nb', { numeric: true, sensitivity: 'base' });
}

/** Stable sort by { key, dir } using the column's sortValue when given. Empty values sort last. */
export function sortRows(rows, sort, columns = []) {
  const list = Array.isArray(rows) ? [...rows] : [];
  if (!sort?.key) return list;
  const column = columns.find((c) => c.key === sort.key) || { key: sort.key };
  const dir = sort.dir === 'desc' ? -1 : 1;
  return list
    .map((row, index) => ({ row, index }))
    .sort((x, y) => {
      const a = cellValue(x.row, column);
      const b = cellValue(y.row, column);
      if (a == null || b == null) return compare(a, b) || x.index - y.index;
      return compare(a, b) * dir || x.index - y.index;
    })
    .map((entry) => entry.row);
}

/** Next sort state when a header is clicked: asc -> desc -> none. */
export function nextSort(sort, key) {
  if (sort?.key !== key) return { key, dir: 'asc' };
  if (sort.dir === 'asc') return { key, dir: 'desc' };
  return { key: '', dir: 'asc' };
}

/** aria-sort value for a header. */
export function ariaSort(sort, key) {
  if (sort?.key !== key) return 'none';
  return sort.dir === 'desc' ? 'descending' : 'ascending';
}

/** Rows whose searchable columns contain every word of the query (case and accent insensitive). */
export function searchRows(rows, query, columns = []) {
  const words = String(query || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/\s+/).filter(Boolean);
  const list = Array.isArray(rows) ? rows : [];
  if (!words.length) return [...list];
  const keys = columns.filter((c) => c.searchable !== false).map((c) => c.key);
  return list.filter((row) => {
    const hay = keys.map((k) => row?.[k]).filter((v) => v != null).join(' ').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
    return words.every((w) => hay.includes(w));
  });
}

/** One page of rows plus the page count; page is 1-based and clamped. */
export function paginate(rows, page = 1, pageSize = 25) {
  const list = Array.isArray(rows) ? rows : [];
  const size = Math.max(1, Number(pageSize) || 25);
  const pages = Math.max(1, Math.ceil(list.length / size));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  return { rows: list.slice((current - 1) * size, current * size), page: current, pages, total: list.length };
}

/** Page count and the visible range text for server pagination. */
export function pageInfo({ page = 1, pageSize = 25, total = 0 } = {}) {
  const size = Math.max(1, Number(pageSize) || 25);
  const pages = Math.max(1, Math.ceil(Math.max(0, total) / size));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const from = total ? (current - 1) * size + 1 : 0;
  const to = Math.min(total, current * size);
  return { page: current, pages, from, to, total, hasPrev: current > 1, hasNext: current < pages };
}

/** Add or remove one id from a selection (array of ids, order kept). */
export function toggleRow(selected, id) {
  const list = Array.isArray(selected) ? selected : [];
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

/** Select every visible id, or clear them when all are already selected. */
export function toggleAll(selected, visibleIds) {
  const list = Array.isArray(selected) ? selected : [];
  const ids = Array.isArray(visibleIds) ? visibleIds : [];
  if (ids.length && ids.every((id) => list.includes(id))) return list.filter((id) => !ids.includes(id));
  return [...list, ...ids.filter((id) => !list.includes(id))];
}

/** 'none', 'some' or 'all' of the visible ids selected (drives the header checkbox). */
export function selectionState(selected, visibleIds) {
  const list = Array.isArray(selected) ? selected : [];
  const ids = Array.isArray(visibleIds) ? visibleIds : [];
  const count = ids.filter((id) => list.includes(id)).length;
  if (!count) return 'none';
  return count === ids.length ? 'all' : 'some';
}
