/**
 * Styling for the parts the CMS renders itself (buttons, inputs, tables, notices) inside a template's page.
 *
 * Every selector is wrapped whole in `:where()`, so it weighs nothing: any rule of the template's own stylesheet wins,
 * and the CMS parts still look right on a page that styles nothing. Colours and radii come from the `--cms-*` variables
 * (theme-css.js) and fall back to what the page already uses. Fonts and body colours are inherited, never set.
 */

/** [selector inside .cms-ui, declarations] */
const RULES = [
  ['', 'box-sizing:border-box;padding-top:var(--cms-header-offset,0px);max-width:var(--cms-container-max,none);margin-inline:auto;font:inherit;color:inherit'],
  ['*', 'box-sizing:inherit'],
  ['.cms-btn', 'display:inline-flex;align-items:center;justify-content:center;gap:.5em;min-height:var(--cms-control-height,2.75rem);padding:.5em 1.25em;border:1px solid var(--cms-primary,currentColor);border-radius:var(--cms-radius,.25rem);background:var(--cms-primary,currentColor);color:var(--cms-primary-contrast,Canvas);font:inherit;font-weight:600;line-height:1.2;text-decoration:none;cursor:pointer'],
  ['.cms-btn[disabled], .cms-btn[aria-disabled="true"]', 'opacity:.55;cursor:not-allowed'],
  ['.cms-btn--secondary', 'background:transparent;color:inherit'],
  ['button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible, .cms-btn:focus-visible', 'outline:2px solid var(--cms-focus,currentColor);outline-offset:2px'],
  ['input, select, textarea', 'max-width:100%;min-height:var(--cms-control-height,2.5rem);padding:.4em .75em;border:1px solid var(--cms-border,currentColor);border-radius:var(--cms-radius,.25rem);background:transparent;color:inherit;font:inherit'],
  ['textarea', 'min-height:6em'],
  ['label', 'display:block;margin-block:.75em .25em;font-weight:600'],
  ['fieldset', 'margin:0 0 1.25em;padding:1em;border:1px solid var(--cms-border,currentColor);border-radius:var(--cms-radius,.25rem)'],
  ['table', 'width:100%;border-collapse:collapse'],
  ['th, td', 'padding:.6em .5em;border-bottom:1px solid var(--cms-border,currentColor);text-align:start;vertical-align:top'],
  ['.cms-notice', 'margin-block:1em;padding:.75em 1em;border:1px solid var(--cms-border,currentColor);border-inline-start-width:4px;border-radius:var(--cms-radius,.25rem)'],
  ['.cms-notice--error', 'border-color:var(--cms-danger,currentColor)'],
  ['.cms-price-was', 'text-decoration:line-through;opacity:.7'],
  ['.cms-visually-hidden', 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0'],
];

/** The stylesheet text. */
export function cmsUiCss() {
  return RULES.map(([selector, body]) => {
    const parts = selector ? selector.split(/,\s*/) : [''];
    const list = parts.map((part) => `:where(.cms-ui${part ? ` ${part}` : ''})`).join(',');
    return `${list}{${body}}`;
  }).join('\n');
}

/** The `<style id="cms-ui">` element. */
export function cmsUiStyleTag() {
  return `<style id="cms-ui">${cmsUiCss()}</style>`;
}
