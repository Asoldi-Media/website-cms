#!/usr/bin/env node
/**
 * Admin text check (npm run test:ui-lint). Parses every admin source file under client/ with the
 * Babel parser (a Vite dependency) and reports:
 *  - jsx-text        visible JSX text with letters that does not come from t();
 *  - attr-literal    a label, placeholder, title or aria-label given as a literal with letters;
 *  - jsx-literal     a string with letters rendered from a JSX expression ({'Hei'}, {ok ? 'Ja' : 'Nei'});
 *  - locale-missing  toLocaleString(), toLocaleDateString() or toLocaleTimeString() without a locale
 *                    (use fmt from client/i18n, which formats in nb-NO or en-GB, Europe/Oslo);
 *  - unknown-key     t('key') with a key that neither the shell's nb.json nor the file's own panel
 *                    area's nb.json has;
 *  - texts-not-loaded  a file that uses its area's keys without importing the area's texts.js;
 *  - missing-en      a nb.json key, or one of its plural forms, that the en.json next to it lacks;
 *  - extra-en        an en.json key that the nb.json next to it does not have;
 *  - duplicate-key   a panel area key that the shell or another area also has;
 *  - texts-module    an area dictionary without a texts.js that adds it (addTexts).
 * The shell's texts are client/i18n/{nb,en}.json (the first load); a panel area's are
 * client/panels/<area>/{nb,en}.json, added by client/panels/<area>/texts.js when the area's chunk
 * loads. Brand names in client/i18n/allowlist.json may stand alone. Files listed in
 * scripts/i18n-check.pending.json are panels moved into the admin shell unchanged: their counts may
 * only go down, and a file leaves the list when its panel is rebuilt. Every other file must be clean.
 *
 *   node scripts/i18n-check.mjs [--json] [--report] [--shrink-pending] [file ...]
 *
 * Exit 0 = clean, 1 = violations, 2 = cannot run.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PENDING_FILE = path.join(ROOT, 'scripts', 'i18n-check.pending.json');
const TEXT_ATTRS = new Set(['label', 'placeholder', 'title', 'aria-label']);
const LOCALE_METHODS = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']);
/** Support-only sample screens, not shown to clients. */
const IGNORED = new Set(['client/ui/UiGallery.jsx']);
const LETTER = /\p{L}/u;

function loadParser() {
  try {
    return createRequire(path.join(ROOT, 'package.json'))('@babel/parser');
  }
  catch {
    return null;
  }
}

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  }
  catch {
    return fallback;
  }
};

/** True when the text has letters left after brand names from the allowlist are taken out. */
export function needsTranslation(text, allow = []) {
  let rest = String(text ?? '');
  for (const word of allow) rest = rest.split(word).join(' ');
  return LETTER.test(rest);
}

function literalText(node) {
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked ?? q.value.raw).join(' ');
  return null;
}

/** Literals a JSX expression puts on screen: branches of ?:, && / || / ??, + and arrays. Calls (t(), fmt) are not followed. */
function renderedLiterals(node, out = []) {
  if (!node) return out;
  switch (node.type) {
    case 'StringLiteral':
    case 'TemplateLiteral':
      out.push(node);
      if (node.type === 'TemplateLiteral') node.expressions.forEach((e) => renderedLiterals(e, out));
      break;
    case 'ConditionalExpression':
      renderedLiterals(node.consequent, out);
      renderedLiterals(node.alternate, out);
      break;
    case 'LogicalExpression':
      if (node.operator !== '&&') renderedLiterals(node.left, out);
      renderedLiterals(node.right, out);
      break;
    case 'BinaryExpression':
      if (node.operator === '+') {
        renderedLiterals(node.left, out);
        renderedLiterals(node.right, out);
      }
      break;
    case 'SequenceExpression':
      renderedLiterals(node.expressions[node.expressions.length - 1], out);
      break;
    case 'ArrayExpression':
      node.elements.forEach((e) => renderedLiterals(e, out));
      break;
    case 'ParenthesizedExpression':
      renderedLiterals(node.expression, out);
      break;
    default:
      break;
  }
  return out;
}

function attrName(node) {
  const name = node.name;
  if (!name) return '';
  return name.type === 'JSXNamespacedName' ? `${name.namespace.name}:${name.name.name}` : name.name;
}

function isTranslateCall(node) {
  const callee = node.callee;
  if (!callee) return false;
  if (callee.type === 'Identifier') return callee.name === 't';
  return callee.type === 'MemberExpression' && !callee.computed && callee.property?.name === 't';
}

/** Keys of a flat dictionary, with plural entries as one key. */
function keysOf(dict) {
  return new Set(Object.keys(dict && typeof dict === 'object' ? dict : {}));
}

/** The module a relative import in file names, repo-relative ('' for a package). */
function importTarget(file, source) {
  return source.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), source)) : '';
}

/**
 * Violations in one source file: [{ file, line, column, rule, text }].
 * @param {string} code file contents
 * @param {string} file repo-relative path (for messages)
 * @param {{ parser: object, nbKeys: Set<string>, allow: string[], areaKeys?: Set<string>, textsModule?: string }} options
 *   nbKeys: every key the file may use (the shell's and its area's); areaKeys: its area's own keys,
 *   which need an import of textsModule (the area's texts.js) so they are there when the file renders.
 */
export function checkSource(code, file, { parser, nbKeys = new Set(), allow = [], areaKeys = new Set(), textsModule = '' }) {
  const ast = parser.parse(code, { sourceType: 'module', plugins: ['jsx'], errorRecovery: false });
  const out = [];
  let areaUse = null;
  const imports = new Set();
  const add = (node, rule, text) => out.push({ file, line: node.loc?.start.line ?? 0, column: (node.loc?.start.column ?? 0) + 1, rule, text: String(text).replace(/\s+/g, ' ').trim().slice(0, 80) });
  const visit = (node, parent) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'JSXText') {
      if (needsTranslation(node.value, allow)) add(node, 'jsx-text', node.value);
    }
    else if (node.type === 'JSXAttribute' && TEXT_ATTRS.has(attrName(node)) && node.value) {
      const literals = node.value.type === 'JSXExpressionContainer' ? renderedLiterals(node.value.expression) : [node.value];
      for (const lit of literals) {
        const text = literalText(lit);
        if (text !== null && needsTranslation(text, allow)) add(lit, 'attr-literal', `${attrName(node)}="${text}"`);
      }
    }
    else if (node.type === 'JSXExpressionContainer' && (parent?.type === 'JSXElement' || parent?.type === 'JSXFragment')) {
      for (const lit of renderedLiterals(node.expression)) {
        const text = literalText(lit);
        if (text !== null && needsTranslation(text, allow)) add(lit, 'jsx-literal', text);
      }
    }
    else if (node.type === 'ImportDeclaration' || ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source)) {
      imports.add(importTarget(file, node.source.value));
    }
    else if (node.type === 'CallExpression') {
      const callee = node.callee;
      if (callee?.type === 'MemberExpression' && !callee.computed && LOCALE_METHODS.has(callee.property?.name)) {
        const first = node.arguments[0];
        if (!first || (first.type === 'Identifier' && first.name === 'undefined')) add(node, 'locale-missing', `${callee.property.name}()`);
      }
      if (isTranslateCall(node) && node.arguments[0]) {
        const arg = node.arguments[0];
        if (arg.type === 'StringLiteral' && !nbKeys.has(arg.value)) add(arg, 'unknown-key', arg.value);
        if (arg.type === 'StringLiteral' && areaKeys.has(arg.value)) areaUse ||= arg;
        if (arg.type === 'TemplateLiteral') {
          const prefix = arg.quasis[0]?.value.cooked ?? '';
          if (prefix && ![...nbKeys].some((key) => key.startsWith(prefix))) add(arg, 'unknown-key', `${prefix}…`);
          if (prefix && [...areaKeys].some((key) => key.startsWith(prefix))) areaUse ||= arg;
        }
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key.endsWith('Comments')) continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach((child) => visit(child, node));
      else if (value && typeof value.type === 'string') visit(value, node);
    }
  };
  visit(ast.program, null);
  if (areaUse && !imports.has(textsModule)) add(areaUse, 'texts-not-loaded', `import ${textsModule} before using its keys`);
  return out;
}

/** Dictionary drift: missing-en and extra-en, plus the share of nb keys that en covers. file names en.json in messages. */
export function checkDictionaries(nb, en, file = 'client/i18n/en.json') {
  const out = [];
  const nbKeys = keysOf(nb);
  const enKeys = keysOf(en);
  let covered = 0;
  for (const key of nbKeys) {
    const a = nb[key];
    const b = en[key];
    let ok = enKeys.has(key);
    if (ok && a && typeof a === 'object') ok = Boolean(b && typeof b === 'object' && Object.keys(a).every((form) => typeof b[form] === 'string' || (form !== 'other' && typeof b.other === 'string')));
    if (ok) covered += 1;
    else out.push({ file, line: 0, column: 0, rule: 'missing-en', text: key });
  }
  for (const key of enKeys) if (!nbKeys.has(key)) out.push({ file, line: 0, column: 0, rule: 'extra-en', text: key });
  return { violations: out, coverage: nbKeys.size ? covered / nbKeys.size : 1, keys: nbKeys.size, covered };
}

/**
 * The dictionaries: the shell's (area '', client/i18n) and each panel area's that has one
 * (client/panels/<area>/nb.json and en.json), with the area's texts.js module path.
 */
export function loadDictionaries(root = ROOT) {
  const list = [{ area: '', dir: 'client/i18n' }];
  const panels = path.join(root, 'client', 'panels');
  if (existsSync(panels)) {
    for (const name of readdirSync(panels).sort()) {
      const dir = `client/panels/${name}`;
      if (['nb.json', 'en.json'].some((f) => existsSync(path.join(root, dir, f)))) list.push({ area: name, dir });
    }
  }
  return list.map((d) => ({ ...d, texts: d.area ? `${d.dir}/texts.js` : '', nb: readJson(path.join(root, d.dir, 'nb.json'), {}), en: readJson(path.join(root, d.dir, 'en.json'), {}) }));
}

/** Drift in every dictionary, area keys that repeat another dictionary's key, and areas without a texts.js that adds them. */
function checkAllDictionaries(root, dicts) {
  const violations = [];
  let keys = 0;
  let covered = 0;
  const owner = new Map();
  for (const dict of dicts) {
    const result = checkDictionaries(dict.nb, dict.en, `${dict.dir}/en.json`);
    violations.push(...result.violations);
    keys += result.keys;
    covered += result.covered;
    for (const key of keysOf(dict.nb)) {
      if (owner.has(key)) violations.push({ file: `${dict.dir}/nb.json`, line: 0, column: 0, rule: 'duplicate-key', text: `${key} (also in ${owner.get(key)}/nb.json)` });
      else owner.set(key, dict.dir);
    }
    if (dict.area) {
      const file = path.join(root, dict.texts);
      const source = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const ok = /\baddTexts\(/.test(source) && /from '\.\/nb\.json'/.test(source) && /from '\.\/en\.json'/.test(source);
      if (!ok) violations.push({ file: dict.texts, line: 0, column: 0, rule: 'texts-module', text: `${dict.texts} must import ./nb.json and ./en.json and pass them to addTexts()` });
    }
  }
  return { violations, coverage: keys ? covered / keys : 1, keys, dictionaries: dicts.length };
}

function walk(dir, list = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, list);
    else if (/\.(jsx?|mjs)$/.test(name)) list.push(full);
  }
  return list;
}

/**
 * Check the admin. Returns { violations, byFile, strict, pending, coverage, keys, failures }:
 * failures are the violations that fail the run (any in a file not on the pending list, a pending
 * file over its count, and dictionary drift).
 */
export function runCheck({ root = ROOT, files, parser = loadParser(), pending = readJson(PENDING_FILE, {}) } = {}) {
  const dicts = loadDictionaries(root);
  const allow = readJson(path.join(root, 'client/i18n/allowlist.json'), []);
  const shellKeys = keysOf(dicts[0].nb);
  const areas = new Map(dicts.slice(1).map((d) => [d.area, { keys: keysOf(d.nb), texts: d.texts }]));
  const scopeOf = (name) => {
    const area = areas.get(name.match(/^client\/panels\/([^/]+)\//)?.[1]);
    return area ? { nbKeys: new Set([...shellKeys, ...area.keys]), areaKeys: area.keys, textsModule: area.texts } : { nbKeys: shellKeys };
  };
  const rel = (f) => path.relative(root, path.resolve(root, f)).split(path.sep).join('/');
  const targets = (files?.length ? files.map((f) => path.resolve(root, f)) : walk(path.join(root, 'client'))).filter((f) => !IGNORED.has(rel(f)));
  const violations = [];
  const byFile = {};
  for (const file of targets) {
    const name = rel(file);
    const found = checkSource(readFileSync(file, 'utf8'), name, { parser, allow, ...scopeOf(name) });
    byFile[name] = found.length;
    violations.push(...found);
  }
  const dict = checkAllDictionaries(root, dicts);
  const failures = [...dict.violations];
  for (const [name, count] of Object.entries(byFile)) {
    const limit = Object.prototype.hasOwnProperty.call(pending, name) ? Number(pending[name]) : 0;
    if (count > limit) failures.push(...violations.filter((v) => v.file === name).map((v) => ({ ...v, limit })));
  }
  if (!files?.length) {
    for (const name of Object.keys(pending)) {
      if (!existsSync(path.join(root, name))) failures.push({ file: 'scripts/i18n-check.pending.json', line: 0, column: 0, rule: 'stale-pending', text: name });
    }
  }
  const strictFiles = Object.keys(byFile).filter((name) => !Object.prototype.hasOwnProperty.call(pending, name));
  return {
    violations: [...violations, ...dict.violations],
    byFile,
    strict: { files: strictFiles.length, violations: strictFiles.reduce((n, name) => n + byFile[name], 0) },
    pending: { files: Object.keys(pending).length, violations: Object.keys(pending).reduce((n, name) => n + (byFile[name] || 0), 0), limit: Object.values(pending).reduce((n, v) => n + Number(v), 0) },
    coverage: dict.coverage,
    keys: dict.keys,
    dictionaries: dict.dictionaries,
    failures,
  };
}

function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const files = args.filter((a) => !a.startsWith('--'));
  const parser = loadParser();
  if (!parser) {
    console.error('i18n-check: @babel/parser is not installed (it comes with the Vite React plugin; run npm ci).');
    process.exit(2);
  }
  const result = runCheck({ files, parser });
  if (flags.has('--shrink-pending') && !files.length) {
    const pending = readJson(PENDING_FILE, {});
    const next = Object.fromEntries(Object.entries(pending)
      .filter(([name]) => existsSync(path.join(ROOT, name)) && result.byFile[name] > 0)
      .map(([name, count]) => [name, Math.min(Number(count), result.byFile[name])])
      .sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(PENDING_FILE, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`i18n-check: pending list now has ${Object.keys(next).length} file(s).`);
  }
  if (flags.has('--json')) {
    console.log(JSON.stringify(result, null, 2));
  }
  else {
    const shown = flags.has('--report') ? result.violations : result.failures;
    for (const v of shown) console.log(`${v.file}:${v.line}:${v.column} ${v.rule} ${v.text}${v.limit !== undefined ? ` (pending limit ${v.limit})` : ''}`);
    console.log(`i18n-check: ${result.strict.violations} violation(s) in ${result.strict.files} checked file(s); `
      + `${result.pending.violations} left in ${result.pending.files} unchanged panel file(s) (limit ${result.pending.limit}); `
      + `en covers ${(result.coverage * 100).toFixed(1)}% of ${result.keys} nb keys in ${result.dictionaries} dictionaries.`);
  }
  process.exit(result.failures.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
