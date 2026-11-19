/**
 * Runs in the page: names, labels, ids and text contrast (WCAG AA).
 * Passed to page.evaluate, so it must not close over anything.
 */
export function pageAudit() {
  const problems = [];
  const lum = (rgb) => {
    const [r, g, b] = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const parse = (css) => {
    const m = css.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 };
  };
  const bgOf = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a >= 0.99) return c.rgb;
    }
    return [255, 255, 255];
  };
  const visible = (el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0 && !el.closest('[aria-hidden="true"]');
  };
  const nameOf = (el) => el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') || '').split(' ').map((id) => document.getElementById(id)?.textContent || '').join(' ').trim() || [...(el.labels || [])].map((l) => l.textContent).join(' ').trim() || el.textContent.trim() || el.getAttribute('title') || '';
  for (const el of document.querySelectorAll('button, a[href], [role="tab"], [role="menuitem"], [role="switch"], [role="option"]')) {
    if (visible(el) && !nameOf(el)) problems.push(`no accessible name: ${el.outerHTML.slice(0, 100)}`);
  }
  for (const el of document.querySelectorAll('input:not([type="hidden"]), select, textarea')) {
    if (!nameOf(el) && !el.getAttribute('placeholder')) problems.push(`no label: ${el.outerHTML.slice(0, 100)}`);
    else if (!el.getAttribute('aria-label') && !(el.labels && el.labels.length) && !el.getAttribute('aria-labelledby')) problems.push(`label not associated: ${el.outerHTML.slice(0, 100)}`);
  }
  const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length) problems.push(`duplicate ids: ${[...new Set(dupes)].join(', ')}`);
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-activedescendant']) {
    for (const el of document.querySelectorAll(`[${attr}]`)) {
      for (const id of el.getAttribute(attr).split(/\s+/)) if (id && !document.getElementById(id)) problems.push(`${attr} -> missing #${id}`);
    }
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const checked = new Set();
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const el = t.parentElement;
    if (!t.textContent.trim() || !el || checked.has(el) || !visible(el) || el.closest('svg, option, .cms-sr-only, [disabled], :disabled, [aria-disabled="true"]')) continue;
    checked.add(el);
    const s = getComputedStyle(el);
    const fg = parse(s.color);
    if (!fg) continue;
    const bg = bgOf(el);
    let opacity = 1;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity) || 0;
    if (opacity <= 0.01) continue;
    const alpha = fg.a * opacity;
    const blend = fg.rgb.map((v, i) => Math.round(v * alpha + bg[i] * (1 - alpha)));
    const l1 = lum(blend);
    const l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(s.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) problems.push(`contrast ${ratio.toFixed(2)}${opacity < 1 ? ` (opacity ${opacity.toFixed(2)})` : ''} for "${t.textContent.trim().slice(0, 30)}"`);
  }
  return problems;
}
