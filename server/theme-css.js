/**
 * The site's theme as CSS variables. `seed.theme` and `seed.brand` (already checked by the seed reader) become a
 * `:root` block of `--cms-*` custom properties; every value is checked again here, so a value that could leave its
 * declaration never reaches a stylesheet.
 */

const COLOR_ALIASES = {
  bg: ['bg', 'background', 'surface', 'body'],
  fg: ['fg', 'text', 'foreground', 'ink', 'body-text'],
  primary: ['primary', 'brand', 'accent', 'main'],
  'primary-contrast': ['primaryContrast', 'primary-contrast', 'onPrimary', 'on-primary', 'buttonText'],
  muted: ['muted', 'secondary', 'subtle'],
  border: ['border', 'line', 'divider'],
  focus: ['focus', 'ring'],
  danger: ['danger', 'error', 'negative'],
};

/** A CSS value that cannot leave its declaration, or ''. */
export function cssValue(value, max = 120) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  const out = String(value ?? '').trim();
  if (!out || out.length > max) return '';
  if (/[<>{};\\]|\/\*|url\s*\(|expression\s*\(|@import|javascript:/i.test(out)) return '';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(out)) return '';
  return out;
}

function pick(colors, names) {
  for (const name of names) if (colors && colors[name]) return cssValue(colors[name], 40);
  return '';
}

/** The `--cms-*` variables of a seed, name to value, in a fixed order. Missing values are left out. */
export function themeVars(seed) {
  const colors = { ...(seed?.brand?.colors || {}), ...(seed?.theme?.colors || {}) };
  const vars = {};
  for (const [name, aliases] of Object.entries(COLOR_ALIASES)) {
    const found = pick(colors, aliases);
    if (found) vars[`--cms-${name}`] = found;
  }
  if (!vars['--cms-focus'] && vars['--cms-primary']) vars['--cms-focus'] = vars['--cms-primary'];
  const theme = seed?.theme || {};
  const radius = cssValue(theme.radius);
  if (radius) vars['--cms-radius'] = radius;
  const controlHeight = cssValue(theme.controlHeight);
  if (controlHeight) vars['--cms-control-height'] = controlHeight;
  const containerMax = cssValue(theme.containerMax);
  if (containerMax) vars['--cms-container-max'] = containerMax;
  const offset = Number(seed?.shell?.headerOffsetPx);
  vars['--cms-header-offset'] = Number.isFinite(offset) && offset > 0 ? `${Math.round(offset)}px` : '0px';
  return vars;
}

/** Fonts the neutral shell uses (a template shell keeps its own and never reads these). */
export function themeFonts(seed) {
  const fonts = seed?.theme?.fonts || {};
  return { body: cssValue(fonts.body), heading: cssValue(fonts.heading) };
}

/** `:root{--cms-bg:…;…}` for a seed. */
export function themeCss(seed) {
  const vars = themeVars(seed);
  return `:root{${Object.entries(vars)
    .map(([name, value]) => `${name}:${value}`)
    .join(';')}}`;
}

/** A class list from `theme.classes.<name>` that is safe in a class attribute, or ''. */
export function themeClass(seed, name) {
  const value = seed?.theme?.classes?.[name];
  if (typeof value !== 'string') return '';
  const out = value.trim();
  return out.length <= 200 && !/["'<>`=&]/.test(out) ? out : '';
}
