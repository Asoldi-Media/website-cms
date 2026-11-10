#!/usr/bin/env node
/**
 * Admin jargon check (part of npm run test:ui-lint). A client reads the admin in plain Norwegian or
 * English, so product names of Asoldi's tools, step numbers, request examples and the names of
 * technical calls stay out of what the client sees.
 *
 * It parses every admin source file under client/ with the same Babel parser as i18n-check and
 * looks at what can reach the screen: JSX text, string literals and the values of the nb and en
 * dictionaries. It never looks at identifiers, imports, object keys, comments or class names, so a
 * variable called `endpoint` passes and the word "endpoint" in a label fails. Text inside a
 * <SupportDisclosure> element and the files client/i18n/support.* are for Asoldi's staff and are not checked.
 *
 *   node scripts/jargon-check.mjs [--json] [file ...]
 *
 * Exit 0 = clean, 1 = hits, 2 = cannot run.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * What a client must not read. "Cursor" is a tool name only when it stands alone: the CSS class
 * cursor-pointer is not jargon, so a hyphen or a letter next to the word clears it.
 */
export const JARGON = /Website (Creator|Maker)|Step \d|listSlug|DataForSEO|(?<![\w-])Cursor(?![\w-])|endpoint/i;
/** A request line such as "POST /x" is jargon; the Norwegian word "post" (e-post, Posten) is not, so this one is case sensitive. */
const REQUEST_VERB = /(?<![\p{L}-])POST /u;

/** True when the text holds a word a client must not read. */
export function hasJargon(text) {
  const value = String(text ?? '');
  return JARGON.test(value) || REQUEST_VERB.test(value);
}

/** Support-only samples that clients never see. */
const IGNORED = new Set(['client/ui/UiGallery.jsx']);
const SUPPORT_ELEMENT = 'SupportDisclosure';

function loadParser() {
  try {
    return createRequire(path.join(ROOT, 'package.json'))('@babel/parser');
  }
  catch {
    return null;
  }
}

const isSupportFile = (name) => /^client\/i18n\/support\./.test(name);

function elementName(node) {
  const name = node?.openingElement?.name;
  return name && name.type === 'JSXIdentifier' ? name.name : '';
}

/** Hits in one source file: [{ file, line, column, text }]. */
export function checkSource(code, file, { parser }) {
  const ast = parser.parse(code, { sourceType: 'module', plugins: ['jsx'], errorRecovery: false });
  const out = [];
  const add = (node, text) => {
    if (hasJargon(text)) out.push({ file, line: node.loc?.start.line ?? 0, column: (node.loc?.start.column ?? 0) + 1, text: String(text).replace(/\s+/g, ' ').trim().slice(0, 80) });
  };
  const visit = (node, parent, inSupport) => {
    if (!node || typeof node.type !== 'string') return;
    // Text of the support disclosure is for staff.
    if (node.type === 'JSXElement' && elementName(node) === SUPPORT_ELEMENT) inSupport = true;
    if (!inSupport) {
      if (node.type === 'JSXText') add(node, node.value);
      else if (node.type === 'StringLiteral') {
        const skip = (parent?.type === 'ImportDeclaration' || parent?.type === 'ExportAllDeclaration' || parent?.type === 'ExportNamedDeclaration')
          || ((parent?.type === 'ObjectProperty' || parent?.type === 'ClassProperty') && parent.key === node && !parent.computed)
          || (parent?.type === 'JSXAttribute' && ['className', 'class', 'id', 'href', 'to', 'type', 'name', 'role', 'key', 'ref'].includes(parent.name?.name));
        if (!skip) add(node, node.value);
      }
      else if (node.type === 'TemplateLiteral') {
        add(node, node.quasis.map((q) => q.value.cooked ?? q.value.raw).join(' '));
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key.endsWith('Comments')) continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach((child) => visit(child, node, inSupport));
      else if (value && typeof value.type === 'string') visit(value, node, inSupport);
    }
  };
  visit(ast.program, null, false);
  return out;
}

/** Hits in the values of one dictionary: plural forms are strings inside an object. */
export function checkDictionary(dict, file) {
  const out = [];
  const visit = (value, key) => {
    if (typeof value === 'string') {
      if (hasJargon(value)) out.push({ file, line: 0, column: 0, text: `${key}: ${value}`.slice(0, 80) });
    }
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) visit(v, key ? `${key}.${k}` : k);
  };
  visit(dict, '');
  return out;
}

function walk(dir, list = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, list);
    else if (/\.(jsx?|mjs|json)$/.test(name)) list.push(full);
  }
  return list;
}

/** Check the admin (or the given files). Returns { hits, files }. */
export function runCheck({ root = ROOT, files, parser = loadParser() } = {}) {
  const rel = (f) => path.relative(root, path.resolve(root, f)).split(path.sep).join('/');
  const clientDir = path.join(root, 'client');
  const targets = (files?.length ? files.map((f) => path.resolve(root, f)) : existsSync(clientDir) ? walk(clientDir) : [])
    .filter((f) => !IGNORED.has(rel(f)) && !isSupportFile(rel(f)));
  const hits = [];
  for (const file of targets) {
    const name = rel(file);
    const code = readFileSync(file, 'utf8');
    if (file.endsWith('.json')) {
      if (/(^|\/)(nb|en)\.json$/.test(name)) {
        try {
          hits.push(...checkDictionary(JSON.parse(code), name));
        }
        catch { /* not a dictionary */ }
      }
    }
    else hits.push(...checkSource(code, name, { parser }));
  }
  return { hits, files: targets.length };
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const files = args.filter((a) => !a.startsWith('--'));
  const parser = loadParser();
  if (!parser) {
    console.error('jargon-check: @babel/parser is not installed (it comes with the Vite React plugin; run npm ci).');
    process.exit(2);
  }
  const result = runCheck({ files, parser });
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    for (const hit of result.hits) console.log(`${hit.file}:${hit.line}:${hit.column} jargon ${hit.text}`);
    console.log(`jargon-check: ${result.hits.length} hit(s) in ${result.files} file(s).`);
  }
  process.exit(result.hits.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
