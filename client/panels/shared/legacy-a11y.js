/**
 * Accessible names and keyboard reach for panels that were moved into the shell unchanged.
 * Works on whatever the panel renders, by structure only: a form control without a name gets one from
 * its placeholder, title, the text next to it or the option it shows; an iframe without a title gets
 * one; a scrolling region with nothing focusable inside becomes focusable. Anything already named is
 * left alone, so a rebuilt panel is not touched.
 */

const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image']);
const CONTROLS = 'input, select, textarea';

const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();

/** Text of an element without the text of controls inside it. */
function plainText(el) {
  let out = '';
  for (const child of el.childNodes || []) {
    if (child.nodeType === 3) out += ` ${child.textContent}`;
    else if (child.nodeType === 1 && !child.matches?.(`${CONTROLS}, script, style, svg, button, table`)) out += ` ${plainText(child)}`;
  }
  return clean(out);
}

/** True when the control already has a name the browser can use. */
export function hasName(el) {
  if (clean(el.getAttribute('aria-label')) || clean(el.getAttribute('aria-labelledby'))) return true;
  if (clean(el.getAttribute('title'))) return true;
  const doc = el.ownerDocument;
  const id = el.getAttribute('id');
  if (id && doc && [...doc.querySelectorAll('label[for]')].some((l) => l.getAttribute('for') === id && clean(l.textContent))) return true;
  let up = el.parentNode;
  while (up && up.nodeType === 1) {
    if (up.tagName === 'LABEL') return Boolean(plainText(up));
    up = up.parentNode;
  }
  return false;
}

/**
 * A name for a control with none: placeholder, the text of its wrapper or the element before it, the shown
 * option of a select, then the fallback for its kind. `fallbacks` is `{ search, date, field }`.
 */
export function nameFor(el, fallbacks = {}) {
  const placeholder = clean(el.getAttribute('placeholder'));
  if (placeholder) return placeholder;
  const alone = el.parentElement && el.parentElement.querySelectorAll(CONTROLS).length === 1;
  const parentText = alone ? plainText(el.parentElement) : '';
  if (parentText && parentText.length <= 48) return parentText;
  const before = el.previousElementSibling;
  const beforeText = before && !before.matches?.(CONTROLS) ? clean(before.textContent) : '';
  if (beforeText && beforeText.length <= 48) return beforeText;
  const tag = el.tagName;
  const type = String(el.getAttribute('type') || '').toLowerCase();
  if (tag === 'SELECT') {
    const shown = [...(el.options || [])].find((o) => o.selected) || el.options?.[0];
    const text = clean(shown?.textContent);
    if (text) return text;
  }
  if (type === 'search') return fallbacks.search || 'Search';
  if (type === 'date' || type === 'datetime-local' || type === 'time' || type === 'month') return fallbacks.date || 'Date';
  const name = clean(el.getAttribute('name'));
  if (name) return name;
  return fallbacks.field || 'Field';
}

/** Give every unnamed control under `root` a name. Returns how many were named. */
export function nameControls(root, fallbacks = {}) {
  let count = 0;
  for (const el of root.querySelectorAll(CONTROLS)) {
    const type = String(el.getAttribute('type') || '').toLowerCase();
    if (SKIP_TYPES.has(type) || el.getAttribute('aria-hidden') === 'true') continue;
    if (hasName(el)) continue;
    el.setAttribute('aria-label', nameFor(el, fallbacks));
    count += 1;
  }
  return count;
}

/** Give every iframe without a title one. Returns how many. */
export function titleFrames(root, title) {
  let count = 0;
  for (const frame of root.querySelectorAll('iframe')) {
    if (clean(frame.getAttribute('title')) || clean(frame.getAttribute('aria-label'))) continue;
    frame.setAttribute('title', title);
    count += 1;
  }
  return count;
}

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';

/**
 * Make scrolling regions reachable by keyboard: an element that scrolls and holds nothing focusable gets
 * tabindex 0. `scrolls(el)` is injected (a browser measures it; a test answers directly).
 */
export function focusScrollRegions(root, scrolls, shown = () => true) {
  let count = 0;
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (el.hasAttribute('tabindex') || !scrolls(el)) continue;
    if ([...el.querySelectorAll(FOCUSABLE)].some(shown)) continue;
    el.setAttribute('tabindex', '0');
    count += 1;
  }
  return count;
}

/** The browser's answer to "does this element scroll": overflow auto or scroll, and content that does not fit. */
export function browserScrolls(el) {
  const view = el.ownerDocument?.defaultView;
  if (!view || el === el.ownerDocument.body || el === el.ownerDocument.documentElement) return false;
  const style = view.getComputedStyle(el);
  const x = style.overflowX === 'auto' || style.overflowX === 'scroll';
  const y = style.overflowY === 'auto' || style.overflowY === 'scroll';
  return (x && el.scrollWidth > el.clientWidth) || (y && el.scrollHeight > el.clientHeight);
}

/** The browser's answer to "can the user reach this element": it takes space on the page. */
export function browserShown(el) {
  return el.getClientRects().length > 0 && el.ownerDocument.defaultView.getComputedStyle(el).visibility !== 'hidden' && el.getAttribute('tabindex') !== '-1';
}

/** All three repairs. */
export function repairLegacy(root, { fallbacks, frameTitle, scrolls = browserScrolls, shown = browserShown } = {}) {
  return nameControls(root, fallbacks) + titleFrames(root, frameTitle || 'Embedded content') + focusScrollRegions(root, scrolls, shown);
}
