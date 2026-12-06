/**
 * WCAG contrast for the email design card. A warning is shown; saving is never blocked.
 */

/** One sRGB channel (0–255) as relative luminance, WCAG 2. */
function channel(value) {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** #rgb or #rrggbb to [r, g, b], or null. */
function parseColour(input) {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(input ?? '').trim());
  if (!match) return null;
  const hex = match[1].length === 3 ? match[1].replace(/./g, (c) => c + c) : match[1];
  return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}

function luminance(rgb) {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

/**
 * WCAG contrast ratio of a foreground colour on a background colour.
 * Accepts #rgb or #rrggbb. Returns null when either colour is invalid.
 * @param {string} foreground
 * @param {string} background
 * @returns {number|null}
 */
export function contrastRatio(foreground, background) {
  const fg = parseColour(foreground);
  const bg = parseColour(background);
  if (!fg || !bg) return null;
  const lighter = Math.max(luminance(fg), luminance(bg));
  const darker = Math.min(luminance(fg), luminance(bg));
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * True when the contrast ratio is below min (default 4.5). An invalid colour is not low contrast.
 * @param {string} foreground
 * @param {string} background
 * @param {number} [min]
 * @returns {boolean}
 */
export function lowContrast(foreground, background, min = 4.5) {
  const ratio = contrastRatio(foreground, background);
  return ratio != null && ratio < min;
}
