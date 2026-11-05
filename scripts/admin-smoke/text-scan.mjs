/** Dictionary merge and the on-screen raw-value scan (runs in the page). */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Every dictionary merged (the shell's and each panel area's): { nb, en }. */
export function allTexts(root = ROOT) {
  const dirs = [path.join(root, 'client', 'i18n')];
  const panels = path.join(root, 'client', 'panels');
  for (const name of readdirSync(panels)) if (existsSync(path.join(panels, name, 'nb.json'))) dirs.push(path.join(panels, name));
  const texts = { nb: {}, en: {} };
  for (const dir of dirs) for (const lang of ['nb', 'en']) Object.assign(texts[lang], JSON.parse(readFileSync(path.join(dir, `${lang}.json`), 'utf8')));
  return texts;
}

/** Text keys ('nav.orders'): one on screen means a text that was never loaded. */
export function textKeys(texts = allTexts()) {
  return Object.keys(texts.nb);
}

/**
 * Runs in the page: visible text that shows a raw enum (snake_case), a feature key or a text key.
 * Passed to page.evaluate, so it must not close over anything.
 */
export function rawEnums(keys = []) {
  const found = [];
  const list = keys.map((k) => [k, new RegExp(`(^|[^\\w.@])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w|\\.\\w)`)]);
  const skip = 'code, pre, textarea, input, select, option, script, style, iframe, svg, [data-raw-ok]';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest(skip)) continue;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') continue;
    const text = n.textContent;
    const hit = text.match(/\b[a-z]+_[a-z_]+\b/) || text.match(/\b(shop|email|blog|site|seo|forms|content|reviews|social|integrations|users|analytics|changeRequests|experiments|i18n)\.[a-zA-Z]+(\.[a-zA-Z]+)*\b/)
      || text.match(/\b(notEntitled|feature_off|feature_locked|employee|writer|member)\b/);
    if (hit) found.push(`${hit[0]} in "${text.trim().slice(0, 60)}"`);
    const key = list.find(([, re]) => re.test(text));
    if (key) found.push(`text key ${key[0]} in "${text.trim().slice(0, 60)}"`);
  }
  return found;
}
