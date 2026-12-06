// A client site gets this package as a copy without client/, docs/ and test/ and without the build configs
// (Website Creator, lib/node-cms-scaffold.mjs: VENDOR_SKIP_DIRS and VENDOR_SKIP_FILES), and installs only
// `dependencies`. So nothing the server loads may come from a part that does not ship: one such import and the site
// stops at boot with ERR_MODULE_NOT_FOUND. Code the admin and the server share lives under server/ and the admin
// imports it from there (server/ranks.js, server/ui/color.js).
//
// Checked here, for every file under server/, every script a site can run, and every file those load:
//   - a relative import (static, re-export or import('...')) points to a file that exists and ships;
//   - a package import is a Node built-in, a dependency or a peer dependency, never a devDependency;
//   - no path into client/, docs/ or test/ is written as a string (a file read with fs);
//   - an import() of a computed path is refused, because it cannot be checked.
// The last test copies the shipped files alone to an empty folder and loads the two package entries there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Folder names (at any depth) and file names Website Creator leaves out of a client site's copy. */
export const UNSHIPPED_DIRS = Object.freeze(['node_modules', '.dev-data', '.git', 'test', 'client', 'docs']);
export const UNSHIPPED_FILES = Object.freeze(['vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'postcss.config.js', 'tailwind.config.js', 'dev-server.mjs', 'package-lock.json']);

/**
 * Scripts that run in this repo only and never on a client site: the admin build and browser checks, which need
 * client/ and the devDependencies (Vite, Tailwind, Playwright), the local hub check, which loads files of a hub
 * checkout, and the migration downgrade proof, which loads an extracted older tree and the test fixtures.
 * Nothing under server/ may load one (a file under server/ that imports one is followed into it and fails
 * on what it loads). Do not add a script a site runs.
 */
export const DEV_ONLY_SCRIPTS = Object.freeze([
  'scripts/admin-shell-smoke.mjs',
  'scripts/admin-smoke.mjs',
  'scripts/admin-smoke/',
  'scripts/client-cms-css.mjs',
  'scripts/email-local-e2e.mjs',
  'scripts/migration-downgrade.mjs',
]);

const slash = (value) => String(value).split(path.sep).join('/');

/** True when a path relative to the package root is part of a client site's copy. */
export function ships(rel) {
  const parts = slash(rel).split('/');
  if (parts[0] === '..' || parts.some((part) => UNSHIPPED_DIRS.includes(part))) return false;
  return !UNSHIPPED_FILES.includes(parts[parts.length - 1]);
}

/** Source lines that are code: comment lines (//, /*, and the * lines of a block) are blanked, line numbers kept. */
function codeLines(source) {
  return String(source).split(/\r?\n/).map((line) => (/^\s*(\/\/|\/\*|\*)/.test(line) ? '' : line));
}

/** What a source file loads: { imports: [specifier], computed: [code], paths: [string] }. */
export function loadsOf(source) {
  const code = codeLines(source).join('\n');
  const imports = [];
  for (const match of code.matchAll(/^[ \t]*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/gm)) imports.push(match[1]);
  for (const match of code.matchAll(/^[ \t]*import\s*['"]([^'"]+)['"]/gm)) imports.push(match[1]);
  const computed = [];
  for (const match of code.matchAll(/\bimport\s*\(\s*([^)\n]*)/g)) {
    const literal = match[1].match(/^(['"`])([^'"`$]+)\1\s*$/);
    if (literal) imports.push(literal[2]);
    else computed.push(`import(${match[1].trim()})`);
  }
  const paths = [];
  const unshipped = UNSHIPPED_DIRS.filter((name) => !name.startsWith('.') && name !== 'node_modules').join('|');
  for (const match of code.matchAll(new RegExp(`['"\`]((?:\\.{1,2}/)+(?:[^'"\`\\s]*/)?(?:${unshipped})(?:/[^'"\`]*)?)['"\`]`, 'g'))) paths.push(match[1]);
  return { imports, computed, paths };
}

/** The package name of a bare specifier ('@scope/name/sub' -> '@scope/name', 'express/lib' -> 'express'). */
function packageOf(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** Every .js/.mjs/.cjs file under a folder of the package, as paths relative to the root. */
function scriptFiles(root, dir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(child);
      } else if (/\.(js|mjs|cjs)$/.test(entry.name)) out.push(child);
    }
  };
  if (existsSync(path.join(root, dir))) walk(dir);
  return out.sort();
}

/**
 * Everything the entry files load, followed through relative imports, that a client site would not have.
 * Returns problems as "<file>: <what>" lines (empty when the entries can run from the shipped copy alone).
 */
export function unshippedLoads({ root, entries, allowed = [] }) {
  const problems = [];
  const seen = new Set();
  const queue = [...entries];
  const builtins = new Set(builtinModules);
  while (queue.length) {
    const rel = queue.shift();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const { imports, computed, paths } = loadsOf(readFileSync(path.join(root, rel), 'utf8'));
    for (const code of computed) problems.push(`${rel}: ${code} loads a computed path, which cannot be checked`);
    for (const found of paths.filter((value) => !imports.includes(value))) {
      const target = slash(path.relative(root, path.resolve(root, path.dirname(rel), found)));
      if (!ships(target)) problems.push(`${rel}: names the path '${found}', which a client site does not have`);
    }
    for (const specifier of imports) {
      if (!specifier.startsWith('.')) {
        const name = packageOf(specifier);
        if (specifier.startsWith('node:') || builtins.has(name) || allowed.includes(name)) continue;
        problems.push(`${rel}: imports the package '${name}', which is not a dependency of this package`);
        continue;
      }
      const target = slash(path.relative(root, path.resolve(root, path.dirname(rel), specifier)));
      if (!ships(target)) {
        problems.push(`${rel}: imports '${specifier}' (${target}), which a client site does not have`);
        continue;
      }
      if (!existsSync(path.join(root, target)) || !statSync(path.join(root, target)).isFile()) {
        problems.push(`${rel}: imports '${specifier}' (${target}), which does not exist`);
        continue;
      }
      if (/\.(js|mjs|cjs)$/.test(target)) queue.push(target);
    }
  }
  return problems;
}

/** The packages a client site installs for this package. */
function installedPackages(root) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  return [...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.peerDependencies || {})];
}

const isDevOnlyScript = (rel) => DEV_ONLY_SCRIPTS.some((entry) => (entry.endsWith('/') ? rel.startsWith(entry) : rel === entry));

test('no file under server/, and nothing it loads, comes from a part a client site does not get', () => {
  const entries = scriptFiles(ROOT, 'server');
  assert.ok(entries.includes('server/routes.js') && entries.includes('server/site.js') && entries.length > 50, 'the server files are found');
  assert.deepEqual(unshippedLoads({ root: ROOT, entries, allowed: installedPackages(ROOT) }), []);
});

test('the package entries a client site can import point into the shipped part', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const shipped = Object.entries(pkg.exports).filter(([, target]) => ships(String(target).replace(/^\.\//, '')));
  assert.deepEqual(shipped.map(([key]) => key).sort(), ['.', './site']);
  assert.ok(ships(pkg.main), 'main ships');
  for (const [, target] of shipped) assert.ok(existsSync(path.join(ROOT, target)), `${target} exists`);
});

test('the scripts a site can run load only shipped files; the scripts for this repo alone are the named exceptions', () => {
  const all = scriptFiles(ROOT, 'scripts');
  const entries = all.filter((rel) => !isDevOnlyScript(rel));
  assert.ok(entries.includes('scripts/cms-backup.mjs'), 'the backup script is checked');
  assert.deepEqual(unshippedLoads({ root: ROOT, entries, allowed: installedPackages(ROOT) }), []);
  for (const entry of DEV_ONLY_SCRIPTS) assert.ok(existsSync(path.join(ROOT, entry)), `${entry} is still here (remove it from DEV_ONLY_SCRIPTS when it goes)`);
  // An exception must need the exception: a script that passes the check is taken off the list.
  for (const entry of DEV_ONLY_SCRIPTS) {
    const files = entry.endsWith('/') ? all.filter((rel) => rel.startsWith(entry)) : [entry];
    assert.notDeepEqual(unshippedLoads({ root: ROOT, entries: files, allowed: installedPackages(ROOT) }), [], `${entry} loads only shipped files: take it off DEV_ONLY_SCRIPTS`);
  }
});

test('ships() follows the copy rules: client/, docs/, test/ and the build configs are left out at any depth', () => {
  for (const rel of ['server/routes.js', 'server/ui/color.js', 'admin-dist/index.html', 'scripts/cms-backup.mjs', 'package.json', 'README.md']) assert.equal(ships(rel), true, rel);
  for (const rel of ['client/ui/color.js', 'server/client/x.js', 'docs/a.md', 'test/a.test.js', 'server/shop/test/x.js', 'node_modules/express/index.js', 'dev-server.mjs', 'vite.config.js', 'tailwind.config.js', 'package-lock.json', '../outside.js']) assert.equal(ships(rel), false, rel);
});

/** A small package tree on disk: { 'server/a.js': source, ... }. Returns its root. */
function plantTree(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-ships-'));
  for (const [rel, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), source);
  }
  return root;
}

test('negative control: a planted load from client/ is reported in every form, and comments are not', () => {
  const clean = {
    'package.json': JSON.stringify({ dependencies: { express: '^4' }, devDependencies: { vite: '^6' } }),
    'client/x.js': 'export const x = 1;\n',
    'client/tokens.css': ':root{}\n',
    'server/shared.js': 'export const shared = 1;\n',
    'server/ok.js': [
      '/**',
      ' * Mentions ../client/x.js and import(\'../client/x.js\') in a comment only.',
      ' * @param {import(\'../client/x.js\').X} value',
      ' */',
      '// import { x } from \'../client/x.js\';',
      'import express from \'express\';',
      'import { readFileSync } from \'node:fs\';',
      'import path from \'path\';',
      'import { shared } from \'./shared.js\';',
      'export const scope = \'client\';',
      'export const lazy = () => import(\'./shared.js\');',
      'export default [express, readFileSync, path, shared];',
      '',
    ].join('\n'),
  };
  const run = (extra) => {
    const root = plantTree({ ...clean, ...extra });
    try {
      return unshippedLoads({ root, entries: scriptFiles(root, 'server'), allowed: installedPackages(root) });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  assert.deepEqual(run({}), [], 'the clean tree passes');

  const planted = {
    'a static import': ['server/bad.js', 'import { x } from \'../client/x.js\';\nexport default x;\n', /server\/bad\.js: imports '\.\.\/client\/x\.js' \(client\/x\.js\)/],
    'a multi-line import': ['server/bad.js', 'import {\n  x,\n} from "../client/x.js";\nexport default x;\n', /server\/bad\.js: imports '\.\.\/client\/x\.js'/],
    'a side-effect import': ['server/bad.js', 'import \'../client/x.js\';\n', /server\/bad\.js: imports '\.\.\/client\/x\.js'/],
    'a re-export': ['server/bad.js', 'export * from \'../client/x.js\';\n', /server\/bad\.js: imports '\.\.\/client\/x\.js'/],
    'a dynamic import': ['server/bad.js', 'export const load = async () => (await import(\'../client/x.js\')).x;\n', /server\/bad\.js: imports '\.\.\/client\/x\.js'/],
    'a nested folder': ['server/shop/bad.js', 'import { x } from \'../../client/x.js\';\nexport default x;\n', /server\/shop\/bad\.js: imports '\.\.\/\.\.\/client\/x\.js'/],
    'a file read': ['server/bad.js', 'import { readFileSync } from \'node:fs\';\nexport const css = readFileSync(new URL(\'../client/tokens.css\', import.meta.url), \'utf8\');\n', /server\/bad\.js: names the path '\.\.\/client\/tokens\.css'/],
    'a build config': ['server/bad.js', 'import config from \'../tailwind.config.js\';\nexport default config;\n', /server\/bad\.js: imports '\.\.\/tailwind\.config\.js'/],
    'a devDependency': ['server/bad.js', 'import { build } from \'vite\';\nexport default build;\n', /server\/bad\.js: imports the package 'vite'/],
    'a computed import': ['server/bad.js', 'export const load = (name) => import(name);\n', /server\/bad\.js: import\(.*\) loads a computed path/],
    'a missing file': ['server/bad.js', 'import { gone } from \'./gone.js\';\nexport default gone;\n', /server\/bad\.js: imports '\.\/gone\.js' \(server\/gone\.js\), which does not exist/],
  };
  for (const [label, [file, source, expected]] of Object.entries(planted)) {
    const problems = run({ [file]: source });
    assert.equal(problems.length, 1, `${label}: one problem (${problems.join(' | ')})`);
    assert.match(problems[0], expected, label);
  }

  // Through a file outside server/ that the server loads: the problem is reported on the file that has it.
  const viaShared = run({
    'server/bad.js': 'import { helper } from \'../shared/helper.js\';\nexport default helper;\n',
    'shared/helper.js': 'export { x as helper } from \'../client/x.js\';\n',
  });
  assert.equal(viaShared.length, 1);
  assert.match(viaShared[0], /^shared\/helper\.js: imports '\.\.\/client\/x\.js'/);
});

test('negative control on the real server: the old import in settings-store.js is caught', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-ships-real-'));
  try {
    cpSync(path.join(ROOT, 'server'), path.join(root, 'server'), { recursive: true });
    cpSync(path.join(ROOT, 'package.json'), path.join(root, 'package.json'));
    const check = () => unshippedLoads({ root, entries: scriptFiles(root, 'server'), allowed: installedPackages(root) });
    assert.deepEqual(check(), [], 'the copy passes before the import is planted');
    const file = path.join(root, 'server', 'settings-store.js');
    const source = readFileSync(file, 'utf8');
    assert.match(source, /from '\.\/ui\/color\.js'/, 'settings-store.js takes the colour helper from server/ui');
    writeFileSync(file, source.replace("from './ui/color.js'", "from '../client/ui/color.js'"));
    assert.deepEqual(check(), ["server/settings-store.js: imports '../client/ui/color.js' (client/ui/color.js), which a client site does not have"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the shipped files alone load: both package entries import from a copy without client/, docs/ and test/', (t) => {
  if (!existsSync(path.join(ROOT, 'node_modules', 'express'))) return t.skip('node_modules is not installed');
  const root = mkdtempSync(path.join(tmpdir(), 'cms-ships-copy-'));
  try {
    const copy = path.join(root, 'vendor', 'client-cms');
    cpSync(ROOT, copy, {
      recursive: true,
      filter: (source) => {
        const rel = slash(path.relative(ROOT, source));
        return !rel || (ships(rel) && !/^(test-results|admin-dist)(\/|$)/.test(rel));
      },
    });
    assert.equal(existsSync(path.join(copy, 'client')), false, 'the copy has no client/');
    assert.equal(existsSync(path.join(copy, 'server', 'ui', 'color.js')), true, 'the copy has the colour helper');
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'junction');
    const entries = ['server/routes.js', 'server/site.js', 'server/settings-store.js'].map((rel) => pathToFileURL(path.join(copy, rel)).href);
    const script = `const loaded = []; for (const url of ${JSON.stringify(entries)}) { const mod = await import(url); loaded.push(Object.keys(mod).length); } const store = await import(${JSON.stringify(entries[2])}); const bad = store.validateGeneral({ adminAccent: '#ffffff' }); if (bad.ok || bad.errors.adminAccent !== 'accentContrast') throw new Error('the accent contrast check did not run: ' + JSON.stringify(bad)); console.log('loaded ' + loaded.join(','));`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, NODE_ENV: 'test' } });
    assert.match(out, /^loaded [1-9]\d*,[1-9]\d*,[1-9]\d*/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
