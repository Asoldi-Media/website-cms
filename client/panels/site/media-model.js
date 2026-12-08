/** Caps, the rights tick and the usage check for the media library. */

/** Credit is a short line. The field stops at 200 characters. */
export const CREDIT_MAX = 200;

/** A caption is longer than a credit. The field stops at 500 characters. */
export const CAPTION_MAX = 500;

const KINDS = new Set(['all', 'image', 'video', 'audio', 'document']);

/** Keep free text inside the field cap. */
export function clampMediaText(value, max) {
  return String(value ?? '').slice(0, Math.max(0, Number(max) || 0));
}

/**
 * A client upload needs the rights tick. A support session may upload without it.
 * @param {{rights?: boolean, support?: boolean}} [state]
 */
export function uploadAllowed({ rights = false, support = false } = {}) {
  return support === true || rights === true;
}

/** admin and employee may delete. A writer may not. A missing rank keeps the previous allowance. */
export function canDeleteMedia(actor) {
  const rank = actor?.rank;
  return !rank || rank === 'admin' || rank === 'employee';
}

/** The editable metadata of one file. Credit and caption are already capped. */
export function mediaForm(item) {
  return {
    name: String(item?.name || ''),
    alt: String(item?.alt || ''),
    credit: clampMediaText(item?.credit, CREDIT_MAX),
    caption: clampMediaText(item?.caption, CAPTION_MAX),
    rights: Boolean(item?.rightsConfirmed),
  };
}

/** Apply one field change and cap credit and caption. */
export function setMediaField(form, key, value) {
  const next = { ...(form || {}) };
  if (key === 'credit') next.credit = clampMediaText(value, CREDIT_MAX);
  else if (key === 'caption') next.caption = clampMediaText(value, CAPTION_MAX);
  else if (key === 'rights') next.rights = value === true;
  else next[key] = value;
  return next;
}

/** Bytes as a short size, matching the previous library. */
export function formatBytes(bytes = 0) {
  const size = Number(bytes) || 0;
  if (!size) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(size) / Math.log(1024)));
  return `${(size / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** First file over the upload cap, or null. */
export function fileOverLimit(files, maxBytes) {
  const cap = Number(maxBytes) || 0;
  return Array.from(files || []).find((file) => file && Number(file.size) > cap) || null;
}

/** Files of one kind whose name, alt, credit or caption matches the query. */
export function filterMedia(items, { kind = 'all', query = '' } = {}) {
  const want = KINDS.has(kind) ? kind : 'all';
  const q = String(query || '').trim().toLowerCase();
  return (items || []).filter((item) => {
    if (want !== 'all' && item?.kind !== want) return false;
    if (!q) return true;
    return `${item?.name || ''} ${item?.alt || ''} ${item?.credit || ''} ${item?.caption || ''}`.toLowerCase().includes(q);
  });
}

/**
 * Products and posts whose stored text contains this file's address or file name.
 * A file that came with the site is not deleted from here.
 * @param {object} item
 * @param {{products?: object[], posts?: object[]}} [corpus]
 * @returns {{kind: string, label: string}[]}
 */
export function findMediaUses(item, corpus = {}) {
  const url = String(item?.url || '');
  const name = String(item?.name || '');
  const needles = [];
  if (url.length >= 4) needles.push(url);
  if (name.includes('.') && name.length >= 5) needles.push(name);
  if (!needles.length) return [];
  const hits = [];
  const scan = (rows, kind, labelOf) => {
    for (const row of rows || []) {
      let blob = '';
      try {
        blob = JSON.stringify(row);
      } catch {
        blob = '';
      }
      if (needles.some((needle) => blob.includes(needle))) hits.push({ kind, label: labelOf(row) });
    }
  };
  scan(corpus.products, 'product', (row) => String(row?.name || row?.id || ''));
  scan(corpus.posts, 'post', (row) => String(row?.title || row?.id || ''));
  return hits.filter((hit) => hit.label);
}

/** Uploaded files can be removed. Files that shipped with the site stay. */
export function deletableItems(items) {
  return (items || []).filter((item) => item && item.origin !== 'site' && item.name);
}
