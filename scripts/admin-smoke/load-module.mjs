/** Resolve a package from this repo or from `--modules <dir>`, the same way the smoke scripts do. */
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from './args.mjs';

export function loadModule(name, argv = process.argv.slice(2)) {
  const modules = parseArgs(argv).modules;
  const roots = [import.meta.url];
  if (modules && modules !== 'true') roots.push(pathToFileURL(path.join(path.resolve(modules), 'noop.js')).href);
  for (const root of roots) {
    try {
      return createRequire(root)(name);
    }
    catch { /* next root */ }
  }
  return null;
}
