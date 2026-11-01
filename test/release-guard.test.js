// Release guard: a name goes live in the release that ships its runtime. For the package version in package.json,
// every live endpoint (a version 1 row, or a row whose `since` is at or below the version) must be mounted on the
// site app, and every command and route key the registry has for this version must be handled by its runtime file.
// While the package is older than a row's release the row is not checked, so the guard fails exactly when the version
// is moved to a release whose runtime is not here yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cmsCapabilities, cmsPackageVersion, compareCmsVersions } from '../server/capabilities.js';
import { createSiteApp } from '../server/site.js';

const SERVER = fileURLToPath(new URL('../server/', import.meta.url));
const REGISTRY = JSON.parse(readFileSync(new URL('./fixtures/contract-v2-requests.json', import.meta.url), 'utf8')).rows;

/** The file that runs each vocabulary whose names are not HTTP routes. Append a vocabulary here with its runtime. */
const RUNTIME_FILES = Object.freeze({
  command: 'commerce-runtime.js',
  routeKey: 'routes-map.js',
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

/** True when the runtime file names `name` as a quoted string or an object key. */
function runtimeNames(file, name) {
  const full = join(SERVER, file);
  if (!existsSync(full)) return false;
  const source = readFileSync(full, 'utf8');
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(['"\`])${escaped}\\1|(^|[\\s{,])${escaped}\\s*:`, 'm').test(source);
}

/** Every reason the release `version` is not ready: an endpoint with no route, or a name its runtime does not handle. */
export function releaseGuardFailures({ version, app, caps = cmsCapabilities(), rows = REGISTRY }) {
  const due = (since) => !since || compareCmsVersions(since, version) <= 0;
  const failures = [];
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
    const file = RUNTIME_FILES[row.kind];
    if (!file || !due(row.since)) continue;
    if (!runtimeNames(file, row.name)) failures.push(`${row.kind} ${row.name} (asked for by ${row.requester}, implemented by ${row.implementedBy}) is live in ${version} but server/${file} does not handle it`);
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

test('every name that is live in the package version has its runtime', (t) => {
  const { app, close } = siteApp();
  try {
    const version = cmsPackageVersion();
    assert.deepEqual(releaseGuardFailures({ version, app }), []);
    // What would still block the newest registry release today (for the release notes; not a failure here).
    const newest = REGISTRY.map((row) => row.since).sort((a, b) => compareCmsVersions(a, b)).find((since) => compareCmsVersions(since, version) > 0);
    if (newest) {
      const waiting = releaseGuardFailures({ version: newest, app });
      t.diagnostic(`${waiting.length} name(s) would block ${newest} today${waiting.length ? `:\n${waiting.join('\n')}` : ''}`);
    }
  } finally {
    close();
  }
});

test('negative control: an unmounted endpoint, a command and a route key without a runtime fail the guard', () => {
  const { app, close } = siteApp();
  try {
    const caps = cmsCapabilities();
    const madeUp = { id: 'made.up', method: 'GET', path: '/api/cms/made-up/:id', since: '1.0.0' };
    const rows = [
      { kind: 'command', name: 'made.up', since: '1.0.0', requester: 'binding', implementedBy: 'binding' },
      { kind: 'routeKey', name: 'madeUpKey', since: '1.0.0', requester: 'binding', implementedBy: 'binding' },
      { kind: 'command', name: 'later.only', since: '99.0.0', requester: 'binding', implementedBy: 'binding' },
    ];
    const failures = releaseGuardFailures({ version: '2.3.0', app, caps: { ...caps, publicEndpoints: [...caps.publicEndpoints, madeUp] }, rows });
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
