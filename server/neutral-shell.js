/**
 * The page the CMS draws when a site has no shell of its own: a clean, minimal document themed from `seed.theme` and
 * `seed.brand`. It has the one `data-cms-region="main"` that `renderInShell` fills. It styles itself with variables and
 * zero-specificity rules, so it never fights a stylesheet that is added later.
 */
import { esc, safeUrl } from './sanitize.js';
import { themeFonts } from './theme-css.js';

const TEXTS = {
  nb: { skip: 'Hopp til innhold', cart: 'Handlekurv', menu: 'Hovedmeny' },
  en: { skip: 'Skip to content', cart: 'Cart', menu: 'Main menu' },
};

/** `nb`, `en`, ... for the html lang attribute and the texts. */
export function siteLang(seed) {
  const raw = String(seed?.site?.language || seed?.site?.locale || '').toLowerCase();
  const base = raw.split(/[-_]/)[0];
  if (base === 'no' || base === 'nn') return 'nb';
  return /^[a-z]{2,3}$/.test(base) ? base : 'nb';
}

function navLinks(seed) {
  const pages = Array.isArray(seed?.pages) ? seed.pages : [];
  const out = [];
  for (const page of pages) {
    if (out.length >= 8) break;
    if (page.inNav === false || page.isTemplate) continue;
    const href = safeUrl(page.route, { schemes: [] });
    const label = String(page.navLabel || page.title || '').trim();
    if (!href || !label || href.includes(':')) continue;
    out.push(`<a href="${esc(href)}">${esc(label)}</a>`);
  }
  return out.join('');
}

/**
 * The neutral shell document.
 * @param {object} seed normalized cms.site.json
 */
export function neutralShell(seed) {
  const lang = siteLang(seed);
  const t = TEXTS[lang] || TEXTS.en;
  const name = String(seed?.brand?.name || seed?.site?.name || '').trim();
  const logo = safeUrl(seed?.brand?.logo, { schemes: ['https'] });
  const brand = logo
    ? `<img src="${esc(logo)}" alt="${esc(name)}" height="40">`
    : `<span>${esc(seed?.brand?.logoText || name)}</span>`;
  const cartRoute = safeUrl(seed?.routes?.cart, { schemes: [] });
  const cart = cartRoute
    ? `<a data-cms-slot="cart.link" href="${esc(cartRoute)}">${esc(t.cart)} <span data-cms-slot="cart.count" hidden>0</span></a>`
    : '';
  const nav = navLinks(seed);
  const fonts = themeFonts(seed);
  const css = [
    ':where(html){-webkit-text-size-adjust:100%}',
    `:where(body){margin:0;font-family:${fonts.body || 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif'};line-height:1.5;background:var(--cms-bg,Canvas);color:var(--cms-fg,CanvasText)}`,
    `:where(h1,h2,h3,h4){font-family:${fonts.heading || 'inherit'};line-height:1.2}`,
    ':where(a){color:var(--cms-primary,inherit)}',
    ':where(.cms-neutral-bar){display:flex;flex-wrap:wrap;align-items:center;gap:1rem 1.5rem;padding:1rem;border-bottom:1px solid var(--cms-border,currentColor)}',
    ':where(.cms-neutral-bar nav){display:flex;flex-wrap:wrap;gap:.5rem 1.25rem;margin-inline-start:auto}',
    ':where(.cms-neutral-brand){font-weight:700;font-size:1.25rem;text-decoration:none;color:inherit}',
    ':where(.cms-neutral-main){padding:1.5rem 1rem 3rem}',
    ':where(.cms-neutral-foot){padding:1.5rem 1rem;border-top:1px solid var(--cms-border,currentColor);font-size:.9rem}',
    ':where(.cms-skip){position:absolute;inset-inline-start:-999px}',
    ':where(.cms-skip:focus){inset-inline-start:1rem;top:1rem;padding:.5rem 1rem;background:var(--cms-bg,Canvas)}',
  ].join('\n');
  return [
    '<!doctype html>',
    `<html lang="${esc(lang)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title></title>',
    `<style id="cms-neutral">${css}</style>`,
    '</head>',
    '<body>',
    `<a class="cms-skip" href="#cms-main">${esc(t.skip)}</a>`,
    `<header class="cms-neutral-bar"><a class="cms-neutral-brand" href="/">${brand}</a>${nav ? `<nav aria-label="${esc(t.menu)}">${nav}</nav>` : ''}${cart}</header>`,
    '<main id="cms-main" class="cms-neutral-main" data-cms-region="main"></main>',
    `<footer class="cms-neutral-foot">${esc(name)}</footer>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
