/**
 * Test helper: bundle admin JSX (client/*) with esbuild (a Vite dependency) into one ESM file
 * with its own React and react-dom/server (node build: it leaves no open handles), so node:test
 * can render components to HTML.
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Bundle `source` (ESM + JSX, resolved from the repo root) and import it. The source should
 * export what the test needs, e.g. `export * from './client/ui/index.js'` plus React helpers.
 */
export async function importJsx(source) {
  const result = await build({
    stdin: { contents: source, resolveDir: ROOT, loader: 'jsx', sourcefile: 'jsx-test-entry.jsx' },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    // Node builtins required by react-dom/server.node resolve through a real require.
    banner: { js: "import { createRequire as __cmsCreateRequire } from 'node:module'; const require = __cmsCreateRequire(import.meta.url);" },
    target: 'es2022',
    jsx: 'automatic',
    loader: { '.js': 'jsx', '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-jsx-'));
  const file = path.join(dir, 'bundle.mjs');
  writeFileSync(file, result.outputFiles[0].text);
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The design system plus React's static renderer, bundled once per test file. */
export function loadUi() {
  return importJsx(`
    export * from './client/ui/index.js';
    export { default as UiGallery } from './client/ui/UiGallery.jsx';
    export { createElement as h, Fragment } from 'react';
    export { renderToStaticMarkup } from 'react-dom/server.node';
  `);
}
