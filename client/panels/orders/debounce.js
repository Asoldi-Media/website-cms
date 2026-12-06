/** Quiet period before a typed order search is sent. */
export const SEARCH_DELAY_MS = 350;

/**
 * Call `fn` after `delay` ms with no newer call. A delay of 0 calls `fn` immediately,
 * so nothing is collapsed.
 * @param {(...args: unknown[]) => void} fn
 * @param {number} delay
 * @returns {((...args: unknown[]) => void) & { cancel: () => void }}
 */
export function debounceValue(fn, delay) {
  if (!(Number(delay) > 0)) {
    const immediate = (...args) => fn(...args);
    immediate.cancel = () => {};
    return immediate;
  }
  let timer = null;
  const wrapped = (...args) => {
    if (timer != null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, delay);
  };
  wrapped.cancel = () => {
    if (timer != null) clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}
