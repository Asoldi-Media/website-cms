/**
 * Colour contrast helpers (WCAG 2.x) for the admin tokens and the brand accent override. The file lives under
 * server/ because the server checks a saved accent colour with it and a client site ships no client/ folder;
 * admin code that needs it imports it from here.
 */

/** '#ff5b00' or '#f50' -> [r, g, b] (0-255), or null. */
export function parseHex(hex) {
  const raw = String(hex || '').trim().replace(/^#/, '');
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

/** WCAG relative luminance of a hex colour (0 black .. 1 white). */
export function relativeLuminance(hex) {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio between two hex colours (1 .. 21), or null for an invalid colour. */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  if (la == null || lb == null) return null;
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Darken (amount < 0) or lighten (amount > 0) a hex colour by mixing with black or white. */
export function mix(hex, amount) {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const target = amount < 0 ? 0 : 255;
  const t = Math.min(1, Math.abs(amount));
  return `#${rgb.map((v) => Math.round(v + (target - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Accent tokens for a brand colour (settings general.adminAccent). The brand colour is used
 * as is for marks and the focus ring; text on a filled accent uses the brand colour darkened
 * until white text reaches 4.5:1. Returns null when the colour is invalid or too light to keep
 * 3:1 against white for the ring (the default Asoldi accent is used then).
 */
export function accentTokens(brandHex, { surface = '#ffffff', text = '#ffffff' } = {}) {
  if (!parseHex(brandHex) || contrastRatio(brandHex, surface) < 3) return null;
  let strong = brandHex.toLowerCase();
  for (let step = 0; contrastRatio(strong, text) < 4.5 && step < 20; step += 1) strong = mix(strong, -0.05);
  if (contrastRatio(strong, text) < 4.5) return null;
  return { accent: brandHex.toLowerCase(), accentStrong: strong, contrast: Number(contrastRatio(strong, text).toFixed(2)) };
}
