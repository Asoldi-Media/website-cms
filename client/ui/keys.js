/** Pure keyboard rules shared by Tabs, Menu, RadioGroup, Combobox and Calendar. */

const NEXT = { horizontal: ['ArrowRight'], vertical: ['ArrowDown'], both: ['ArrowRight', 'ArrowDown'] };
const PREV = { horizontal: ['ArrowLeft'], vertical: ['ArrowUp'], both: ['ArrowLeft', 'ArrowUp'] };

/**
 * Roving focus: the index to focus after `key`, or null when the key is not a navigation key.
 * Home/End jump to the ends; arrows wrap when `loop` is true. `disabled` lists skipped indexes.
 */
export function rovingIndex(current, count, key, { orientation = 'horizontal', loop = true, disabled = [] } = {}) {
  if (!count) return null;
  const allowed = (i) => !disabled.includes(i);
  const firstAllowed = () => Array.from({ length: count }, (_, i) => i).find(allowed) ?? null;
  const lastAllowed = () => Array.from({ length: count }, (_, i) => count - 1 - i).find(allowed) ?? null;
  if (key === 'Home') return firstAllowed();
  if (key === 'End') return lastAllowed();
  const step = NEXT[orientation]?.includes(key) ? 1 : PREV[orientation]?.includes(key) ? -1 : 0;
  if (!step) return null;
  let i = current;
  for (let n = 0; n < count; n += 1) {
    i += step;
    if (i >= count || i < 0) {
      if (!loop) return current;
      i = (i + count) % count;
    }
    if (allowed(i)) return i;
  }
  return current;
}

/**
 * Combobox listbox state after a key: { open, active, select } where `select` is the index to
 * choose (Enter) or null. Escape closes (and clears the active option); ArrowDown opens.
 */
export function comboboxKey({ open, active, count }, key, { altKey = false } = {}) {
  if (key === 'ArrowDown') {
    // Alt+ArrowDown only opens the list; ArrowDown opens on the first option or moves down.
    if (!open) return { open: true, active: altKey || !count ? -1 : 0, select: null };
    return { open: true, active: count ? Math.min(count - 1, (active ?? -1) + 1) : -1, select: null };
  }
  if (key === 'ArrowUp') {
    if (!open) return { open: true, active: count ? count - 1 : -1, select: null };
    return { open: true, active: count ? Math.max(0, (active ?? count) - 1) : -1, select: null };
  }
  if (key === 'Home' && open) return { open, active: count ? 0 : -1, select: null };
  if (key === 'End' && open) return { open, active: count ? count - 1 : -1, select: null };
  if (key === 'Enter') {
    if (open && active != null && active >= 0 && active < count) return { open: false, active: -1, select: active };
    return { open, active, select: null };
  }
  if (key === 'Escape') return { open: false, active: -1, select: null };
  if (key === 'Tab') return { open: false, active: -1, select: null };
  return null;
}
