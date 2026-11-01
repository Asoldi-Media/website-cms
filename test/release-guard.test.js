// Release guard: a name goes live in the release that ships its runtime. For the package version in package.json,
// every live endpoint (a version 1 row, or a row whose `since` is at or below the version) must be mounted on the
// site app, and every command and route key the registry has for this version must be handled by its runtime: a key
// of the handler map the runtime module exports, whose value is a function. While the package is older than a row's
// release the row is not checked, so the guard fails exactly when the version is moved to a release whose runtime is
// not here yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cmsCapabilities, cmsPackageVersion, compareCmsVersions } from '../server/capabilities.js';
import { createSiteApp } from '../server/site.js';

const SERVER = fileURLToPath(new URL('../server/', import.meta.url));
const REGISTRY = JSON.parse(readFileSync(new URL('./fixtures/contract-v2-requests.json', import.meta.url), 'utf8')).rows;

/**
 * The runtime of each vocabulary whose names are not HTTP routes: the module under server/ and the handler map it
 * exports ({ name: handler function }). Append a vocabulary here with its runtime.
 */
export const RUNTIMES = Object.freeze({
  command: Object.freeze({ file: 'commerce-runtime.js', exportName: 'COMMAND_HANDLERS' }),
  routeKey: Object.freeze({ file: 'routes-map.js', exportName: 'ROUTE_KEY_HANDLERS' }),
});

/** A request path for an endpoint path: each `:param` becomes a sample value and the query string is left out. */
function samplePath(path) {
  return String(path).split('?')[0].replace(/:([A-Za-z_]\w*)/g, 'sample');
}

/** True when an Express stack (with nested routers) has a route for this method and path. */
function stackHandles(stack, method, path) {
  for (const layer of stack || []) {
    if (!layer.match(path)) continue;
    if (layer.route) {
      if (layer.route._handles_method(method.toLowerCase())) return true;
      continue;
    }
    if (layer.handle && Array.isArray(layer.handle.stack)) {
      const rest = path.slice(layer.path.length) || '/';
      if (stackHandles(layer.handle.stack, method, rest.startsWith('/') ? rest : `/${rest}`)) return true;
    }
  }
  return false;
}

/**
 * The handler map a runtime module exports, as { map } (null when the module does not exist), or { problem } when it
 * exists but cannot be loaded or exports no map. A name in the module's source text never counts: only the map does.
 */
async function loadRuntime(runtimeDir, { file, exportName }) {
  const full = join(runtimeDir, file);
  if (!existsSync(full)) return { map: null, problem: `server/${file} does not exist` };
  let mod;
  try {
    mod = await import(pathToFileURL(full).href);
  } catch (error) {
    return { map: null, problem: `server/${file} does not load (${error?.message || error})` };
  }
  const map = mod[exportName];
  if (!map || typeof map !== 'object' || Array.isArray(map)) return { map: null, problem: `server/${file} does not export ${exportName}` };
  return { map, problem: '' };
}

/** True when the runtime's handler map has `name` as its own key with a function value. */
function runtimeHandles(map, name) {
  return Boolean(map) && Object.prototype.hasOwnProperty.call(map, name) && typeof map[name] === 'function';
}

/** Every reason the release `version` is not ready: an endpoint with no route, or a name its runtime does not handle. */
export async function releaseGuardFailures({ version, app, caps = cmsCapabilities(), rows = REGISTRY, runtimeDir = SERVER, runtimes = RUNTIMES }) {
  const due = (since) => !since || compareCmsVersions(since, version) <= 0;
  const failures = [];
  const loaded = new Map();
  for (const [label, list] of [['public endpoint', caps.publicEndpoints], ['admin endpoint', caps.adminEndpoints]]) {
    for (const row of list) {
      if (!due(row.since)) continue;
      if (!stackHandles(app._router.stack, row.method, samplePath(row.path))) {
        const asked = rows.find((r) => r.kind.endsWith('Endpoint') && r.name === row.id);
        failures.push(`${label} ${row.id} (${row.method} ${row.path}${asked ? `, asked for by ${asked.requester}, implemented by ${asked.implementedBy}` : ''}) is live in ${version} but not mounted`);
      }
    }
  }
  for (const row of rows) {
    const runtime = runtimes[row.kind];
    if (!runtime || !due(row.since)) continue;
    if (!loaded.has(row.kind)) loaded.set(row.kind, await loadRuntime(runtimeDir, runtime));
    const { map, problem } = loaded.get(row.kind);
    if (!runtimeHandles(map, row.name)) {
      const why = problem || `${runtime.exportName} in server/${runtime.file} has no handler for it`;
      failures.push(`${row.kind} ${row.name} (asked for by ${row.requester}, implemented by ${row.implementedBy}) is live in ${version} but ${why}`);
    }
  }
  return failures;
}

function siteApp() {
  const root = mkdtempSync(join(tmpdir(), 'cms-release-guard-'));
  mkdirSync(join(root, 'public'));
  writeFileSync(join(root, 'public', 'index.html'), '<!doctype html><title>x</title>');
  const app = createSiteApp({
    root,
    port: 0,
    publicPath: join(root, 'public'),
    siteSeedPath: join(root, 'cms.site.json'),
    hubUrl: '',
    hubSource: 'env',
    siteKey: 'release-guard',
    dataPath: join(root, 'data'),
  });
  return { app, close: () => rmSync(root, { recursive: true, force: true }) };
}

test('every name that is live in the package version has its runtime', async (t) => {
  const { app, close } = siteApp();
  try {
    const version = cmsPackageVersion();
    assert.deepEqual(await releaseGuardFailures({ version, app }), []);
    // What would still block the newest registry release today (for the release notes; not a failure here).
    const newest = REGISTRY.map((row) => row.since).sort((a, b) => compareCmsVersions(a, b)).find((since) => compareCmsVersions(since, version) > 0);
    if (newest) {
      const waiting = await releaseGuardFailures({ version: newest, app });
      t.diagnostic(`${waiting.length} name(s) would block ${newest} today${waiting.length ? `:\n${waiting.join('\n')}` : ''}`);
    }
  } finally {
    close();
  }
});

/** A folder with runtime modules written from `files` ({ name: source }), as ES modules. */
function runtimeFolder(files) {
  const dir = mkdtempSync(join(tmpdir(), 'cms-release-guard-runtime-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  return { dir, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a command or route key counts only as a function in the exported handler map, never as a string in the file', async () => {
  const { app, close } = siteApp();
  const runtime = runtimeFolder({
    'commerce-runtime.js': [
      "// cart.add is mentioned here, and 'cart.clear' too.",
      "const labels = { 'cart.remove': 'Remove', cart: 'Cart' };",
      'export const COMMAND_HANDLERS = { "cart.add": () => {}, "cart.flag": true };',
      'export default labels;',
      '',
    ].join('\n'),
    'routes-map.js': "export const routeLabels = { cart: 'Cart', product: 'Product' };\n",
  });
  try {
    const rows = [
      { kind: 'command', name: 'cart.add', since: '1.0.0', requester: 'binding', implementedBy: 'commerce' },
      { kind: 'command', name: 'cart.clear', since: '1.0.0', requester: 'binding', implementedBy: 'commerce' },
      { kind: 'command', name: 'cart.remove', since: '1.0.0', requester: 'binding', implementedBy: 'commerce' },
      { kind: 'command', name: 'cart.flag', since: '1.0.0', requester: 'binding', implementedBy: 'commerce' },
      { kind: 'routeKey', name: 'cart', since: '1.0.0', requester: 'binding', implementedBy: 'routing' },
    ];
    const failures = await releaseGuardFailures({ version: '2.3.0', app, caps: { publicEndpoints: [], adminEndpoints: [] }, rows, runtimeDir: runtime.dir });
    const failed = failures.map((line) => line.split(' ').slice(0, 2).join(' '));
    // Positive control: the one real handler passes.
    assert.ok(!failed.includes('command cart.add'), failures.join('\n'));
    // Negative controls: a comment, a label string, a label object key and a non-function value do not count.
    for (const name of ['command cart.clear', 'command cart.remove', 'command cart.flag']) assert.ok(failed.includes(name), `${name}: ${failures.join('\n')}`);
    assert.ok(failures.some((line) => line.startsWith('routeKey cart ') && line.includes('does not export ROUTE_KEY_HANDLERS')), failures.join('\n'));
  } finally {
    runtime.close();
    close();
  }
});

test('negative control: an unmounted endpoint, a command and a route key without a runtime fail the guard', async () => {
  const { app, close } = siteApp();
  try {
    const caps = cmsCapabilities();
    const madeUp = { id: 'made.up', method: 'GET', path: '/api/cms/made-up/:id', since: '1.0.0' };
    const rows = [
      { kind: 'command', name: 'made.up', since: '1.0.0', requester: 'binding', implementedBy: 'binding' },
      { kind: 'routeKey', name: 'madeUpKey', since: '1.0.0', requester: 'binding', implementedBy: 'binding' },
      { kind: 'command', name: 'later.only', since: '99.0.0', requester: 'binding', implementedBy: 'binding' },
    ];
    const failures = await releaseGuardFailures({ version: '2.3.0', app, caps: { ...caps, publicEndpoints: [...caps.publicEndpoints, madeUp] }, rows });
    assert.ok(failures.some((line) => line.startsWith('public endpoint made.up (GET /api/cms/made-up/:id)')), failures.join('\n'));
    assert.ok(failures.some((line) => line.startsWith('command made.up ')));
    assert.ok(failures.some((line) => line.startsWith('routeKey madeUpKey ')));
    assert.ok(!failures.some((line) => line.includes('later.only')), 'a row for a later release is not checked');
    // Positive controls: mounted version 1 routes and the site-level static folder are found.
    assert.equal(stackHandles(app._router.stack, 'POST', samplePath('/api/cms/forms/:id/submit')), true);
    assert.equal(stackHandles(app._router.stack, 'GET', samplePath('/api/cms/checkout?product=:id')), true);
    assert.equal(stackHandles(app._router.stack, 'GET', '/api/cms/health'), true);
    assert.equal(stackHandles(app._router.stack, 'DELETE', '/api/cms/health'), false);
  } finally {
    close();
  }
});
