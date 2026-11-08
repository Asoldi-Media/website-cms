/**
 * One axe scan per page structure. The fingerprint ignores how many identical siblings there
 * are and the text they hold, so a table of three rows and a table of seven rows match.
 * The cache is process-wide: a second caller waits for the scan already running.
 */

/**
 * A string for this DOM-like tree at this width. Same structure, different row count: same string.
 * In the browser, pass `{ width, scope }` and the function reads the element `scope` selects (default
 * document.body; Playwright serializes the call).
 */
export function fingerprint(root, width) {
  if (root && root.width != null && root.nodeType == null) {
    width = root.width;
    root = (root.scope && globalThis.document.querySelector(root.scope)) || globalThis.document.body;
  }
  const bits = (el) => {
    const tag = String(el.tagName || '').toLowerCase();
    const attr = (name) => (typeof el.getAttribute === 'function' ? el.getAttribute(name) : null) || '';
    const cls = attr('class').trim().split(/\s+/).filter(Boolean).sort().join('.');
    const style = attr('style');
    const color = (/(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style) || [])[1]?.trim() || '';
    const bg = (/(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i.exec(style) || [])[1]?.trim() || '';
    const flags = ['aria-label', 'aria-labelledby', 'id', 'for', 'alt', 'title', 'href', 'tabindex', 'disabled']
      .filter((name) => el.hasAttribute?.(name)).join(',');
    let text = '';
    for (const child of el.childNodes || []) {
      if (child.nodeType === 3 && String(child.textContent || '').trim()) { text = 't'; break; }
    }
    return `${tag}|${attr('role')}|${attr('type')}|${cls}|${color}|${bg}|${flags}|${text}`;
  };
  const walk = (el) => {
    const children = [];
    let prev = '';
    for (const child of el.children || []) {
      const sig = walk(child);
      if (sig === prev) continue;
      children.push(sig);
      prev = sig;
    }
    return `${bits(el)}[${children.join('|')}]`;
  };
  return `${width}|${walk(root)}`;
}

/** Shared scan cache. `scan` runs `run` once per key; a caller that arrives mid-scan gets that result. */
export function createAxeCache() {
  const done = new Map();
  const inflight = new Map();
  return {
    async scan(key, run) {
      if (done.has(key)) return { reused: true, value: done.get(key) };
      if (inflight.has(key)) return { reused: true, value: await inflight.get(key) };
      const promise = Promise.resolve().then(run).then((value) => {
        done.set(key, value);
        inflight.delete(key);
        return value;
      }, (error) => {
        inflight.delete(key);
        throw error;
      });
      inflight.set(key, promise);
      return { reused: false, value: await promise };
    },
  };
}

export const axeMemo = createAxeCache();
