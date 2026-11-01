/**
 * The stylesheet the package export './ClientCMS' brings along: admin-dist/client-cms.css, written
 * by `npm run build:admin` (vite.config.js).
 *
 * A React host renders the admin inside its own page, with its own CSS: it has neither the admin's
 * Tailwind theme (bg-surface, bg-overlay, rounded-cms, ...) nor, necessarily, Tailwind at all. So the
 * build compiles the admin's classes once, from tailwind.config.js over client/, and puts every rule
 * under :where(.cms-admin-scope). ClientCMS sets that class on <html> only while the admin is
 * mounted (client/app/scope.js), so:
 *  - the host's own pages never match an admin rule, also when the host bundles the admin with them;
 *  - inside the admin, :where() adds no specificity, so the rules weigh what they weigh in admin-dist.
 * Tailwind's base styles (preflight) are scoped the same way; `html` and `:host` become the scope
 * itself. The design tokens (client/ui/tokens.css: --cms-* variables and .cms-* helpers) are added
 * unchanged, since their names are the admin's own.
 */
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import autoprefixer from 'autoprefixer';
import { transform } from 'esbuild';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import tailwindConfig from '../tailwind.config.js';
import { ADMIN_SCOPE } from '../client/app/scope.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The prefix every admin rule gets. */
export const SCOPE = `:where(.${ADMIN_SCOPE})`;

/** Browsers the minified file is written for (Vite's default build target). */
const CSS_TARGET = ['chrome87', 'edge88', 'firefox78', 'safari14'];

/** One selector under the scope: 'html' and ':host' become the scope element, everything else a descendant of it. */
export function scopeSelector(selector) {
  const s = String(selector).trim();
  if (s === 'html' || s === ':host' || s === ':root') return SCOPE;
  return `${SCOPE} ${s}`;
}

/** PostCSS plugin: scope every rule except keyframe steps. */
function scopeRules() {
  return {
    postcssPlugin: 'cms-admin-scope',
    OnceExit(root) {
      root.walkRules((rule) => {
        if (rule.parent?.type === 'atrule' && /keyframes$/i.test(rule.parent.name)) return;
        rule.selectors = [...new Set(rule.selectors.map(scopeSelector))];
      });
    },
  };
}
scopeRules.postcss = true;

/**
 * Build the export's stylesheet.
 * @param {{ root?: string, minify?: boolean }} [options] root: the repository (default this one)
 * @returns {Promise<string>}
 */
export async function buildClientCmsCss({ root = ROOT, minify = true } = {}) {
  const content = [`${path.join(root, 'client').replace(/\\/g, '/')}/**/*.{js,jsx}`];
  const compiled = await postcss([tailwindcss({ ...tailwindConfig, content }), autoprefixer(), scopeRules()])
    .process('@tailwind base;\n@tailwind components;\n@tailwind utilities;\n', { from: undefined });
  const tokens = readFileSync(path.join(root, 'client', 'ui', 'tokens.css'), 'utf8');
  const css = `${tokens}\n${compiled.css}`;
  const body = minify ? (await transform(css, { loader: 'css', minify: true, target: CSS_TARGET })).code : css;
  return `/* @damianhch/client-cms admin styles for the ./ClientCMS export: the rules apply only while the admin is mounted (.${ADMIN_SCOPE} on <html>). Built by npm run build:admin; do not edit. */\n${body}`;
}
