/**
 * Contrast of the colours legacy-panel.css sets. A text colour is checked on white, on
 * --cms-bg, on --cms-surface-2, and on every fill this file sets by itself. A rule that sets
 * both colour and background is that one pair (white on a button is not checked on the canvas).
 */
import { readFileSync } from 'node:fs';
import { contrastRatio } from '../../client/ui/color.js';

const tokensCss = readFileSync(new URL('../../client/ui/tokens.css', import.meta.url), 'utf8');
const shopUi = readFileSync(new URL('../../client/panels/shared/shop-ui.jsx', import.meta.url), 'utf8');

function tokens(css) {
  const map = {};
  for (const match of css.matchAll(/(--cms-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})/g)) map[match[1]] = match[2];
  return map;
}

function resolveColor(value, map) {
  const raw = String(value || '').trim();
  const ref = /^var\((--cms-[a-z0-9-]+)\)$/.exec(raw);
  if (ref) return map[ref[1]] || null;
  return /^#[0-9a-fA-F]{3,8}$/.test(raw) ? raw : null;
}

function blocks(css) {
  return [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)];
}

/** Light fills the stylesheet sets on their own, plus the canvas tokens. */
function surfaceBackgrounds(css, map) {
  const set = new Set(['#ffffff']);
  for (const name of ['--cms-bg', '--cms-surface-2']) if (map[name]) set.add(map[name].toLowerCase());
  for (const block of blocks(css)) {
    const body = block[2];
    if (/(?:^|[;\s])color\s*:/.test(body)) continue;
    const bgDecl = /(?:^|[;\s])background-color\s*:\s*([^;]+)/.exec(body);
    const bg = bgDecl ? resolveColor(bgDecl[1], map) : null;
    if (bg) set.add(bg.toLowerCase());
  }
  return [...set];
}

/** Colour pairs and faded text this stylesheet sets. */
export function contrastProblems(css, map = tokens(tokensCss)) {
  const problems = [];
  const surfaces = surfaceBackgrounds(css, map);
  for (const block of blocks(css)) {
    const body = block[2];
    const opacity = /(?:^|[;\s])opacity\s*:\s*([0-9.]+)/.exec(body);
    if (opacity && Number(opacity[1]) < 1) problems.push(`opacity ${opacity[1]} on ${block[1].trim()}`);
    const color = /(?:^|[;\s])color\s*:\s*([^;]+)/.exec(body);
    if (!color) continue;
    const fg = resolveColor(color[1], map);
    if (!fg) continue;
    const bgDecl = /(?:^|[;\s])background-color\s*:\s*([^;]+)/.exec(body);
    const backgrounds = bgDecl ? [resolveColor(bgDecl[1], map)].filter(Boolean) : surfaces;
    for (const bg of backgrounds) {
      const ratio = contrastRatio(fg, bg);
      if (ratio < 4.5) problems.push(`${fg} on ${bg} = ${ratio.toFixed(2)} (${block[1].trim().slice(0, 90)})`);
    }
  }
  return problems;
}

/** The primary button and the error line, as legacy-panel.css resolves their utility classes. */
export function shopUiPairs(css, source = shopUi, map = tokens(tokensCss)) {
  const primary = /primary:\s*'([^']+)'/.exec(source)?.[1] || '';
  const error = /function ErrorLine[\s\S]*?className="([^"]+)"/.exec(source)?.[1] || '';
  const buttonRule = blocks(css).find((m) => m[1].includes('bg-\\[\\#FF5B00\\]') && m[1].includes('.text-white') && !m[1].includes('hover'));
  const buttonBody = buttonRule ? buttonRule[2] : '';
  const buttonBg = resolveColor((/(?:^|[;\s])background-color\s*:\s*([^;]+)/.exec(buttonBody) || [])[1], map) || '#ff5b00';
  const buttonFg = resolveColor((/(?:^|[;\s])color\s*:\s*([^;]+)/.exec(buttonBody) || [])[1], map) || '#ffffff';
  const errorRule = blocks(css).find((m) => /\.text-red-400/.test(m[1]) && !m[1].includes('hover'));
  const errorFg = errorRule ? resolveColor((/(?:^|[;\s])color\s*:\s*([^;]+)/.exec(errorRule[2]) || [])[1], map) : '#f87171';
  return {
    primary,
    error,
    button: { fg: buttonFg, bg: buttonBg, ratio: contrastRatio(buttonFg, buttonBg) },
    errorLine: { fg: errorFg, bg: '#ffffff', ratio: contrastRatio(errorFg, '#ffffff') },
  };
}
