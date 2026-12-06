import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cmsCapabilities } from '../server/capabilities.js';
import {
  FEELERS_MANIFEST_FILE,
  emptyFeelersManifest,
  feelersManifestErrors,
  feelersSnapshot,
  generateFeelersManifest,
  readFeelersManifest,
  serializeFeelersManifest,
} from '../scripts/release-train.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/release-train.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('..', import.meta.url));
const clone = (value) => JSON.parse(JSON.stringify(value));
const LIST_KEYS = [
  'formPurposes', 'destinationTypes', 'seedDestinationTypes', 'pageKinds', 'schemaKeys', 'slots',
  'attributes', 'commands', 'regions', 'whenValues', 'routeKeys', 'funnelModes', 'shopModes',
  'seoFeelers', 'seoSeedFeelers', 'publicEndpoints', 'adminEndpoints',
];

function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: REPO });
}

test('the 2.3.1 feelers entry is the snapshot of that release', () => {
  const frozen = JSON.parse(readFileSync(new URL('./fixtures/feelers-2.3.1.json', import.meta.url), 'utf8'));
  assert.deepEqual(readFeelersManifest().versions['2.3.1'], frozen);
  assert.equal(frozen.routeKeys.includes('legalTerms'), false);
  assert.equal(feelersSnapshot().routeKeys.includes('legalTerms'), true);
});

test('feelersSnapshot copies the closed catalog names in catalog order', () => {
  const snap = feelersSnapshot();
  assert.deepEqual(Object.keys(snap), ['contractVersion', 'seedVersion', ...LIST_KEYS]);
  assert.equal(typeof snap.contractVersion, 'number');
  assert.equal(typeof snap.seedVersion, 'number');
  for (const key of LIST_KEYS) {
    assert.ok(Array.isArray(snap[key]) && snap[key].length > 0, key);
    assert.ok(snap[key].every((name) => typeof name === 'string'), key);
  }
  assert.deepEqual(snap, feelersSnapshot());
  assert.deepEqual(snap.slots, cmsCapabilities().slots);
});

test('feelers --write is byte-identical the second time and ends with one LF', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-feelers-'));
  const file = path.join(dir, 'cms-feelers-by-version.json');
  try {
    const first = run(['feelers', '2.3.1', '--write', '--file', file]);
    assert.equal(first.status, 0, first.stderr);
    const written = readFileSync(file);
    const second = run(['feelers', '2.3.1', '--write', '--file', file]);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(readFileSync(file), written);
    assert.equal(written[written.length - 1], 0x0a);
    assert.notEqual(written[written.length - 2], 0x0a);
    assert.equal(written.includes(0x0d), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the committed manifest matches this package version and the dry run exits 0', () => {
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const committed = readFeelersManifest();
  assert.ok(committed?.versions?.[version], FEELERS_MANIFEST_FILE);
  assert.deepEqual(feelersManifestErrors(committed, { version }), []);
  const dry = run(['feelers', version]);
  assert.equal(dry.status, 0, dry.stderr);
});

test('append-only: a later list may grow, and a removed or renamed name is one error', () => {
  const snap = feelersSnapshot();
  const later = clone(snap);
  later.slots.push('zz.extra');
  later.seoFeelers.push('zz.extra');
  const good = generateFeelersManifest(generateFeelersManifest(null, '2.3.1', snap), '2.4.0', later);
  assert.deepEqual(feelersManifestErrors(good), []);

  const slot = snap.slots[0];
  const removed = clone(good);
  const laterSlots = removed.versions['2.4.0'].slots;
  laterSlots.splice(laterSlots.indexOf(slot), 1);
  assert.deepEqual(feelersManifestErrors(removed), [`feeler slots ${slot} (since 2.3.1) is missing from 2.4.0`]);

  const renamedLater = clone(good);
  const renameAt = renamedLater.versions['2.4.0'].slots.indexOf(slot);
  renamedLater.versions['2.4.0'].slots[renameAt] = 'zz.renamed';
  assert.deepEqual(feelersManifestErrors(renamedLater), [`feeler slots ${slot} (since 2.3.1) is missing from 2.4.0`]);

  const renamedEarlier = clone(good);
  const earlierSlots = renamedEarlier.versions['2.3.1'].slots;
  earlierSlots[earlierSlots.indexOf(slot)] = 'zz.renamed-early';
  assert.deepEqual(feelersManifestErrors(renamedEarlier), ['feeler slots zz.renamed-early (since 2.3.1) is missing from 2.4.0']);
  assert.deepEqual(feelersManifestErrors(good), []);
});

test('generateFeelersManifest copies past versions, orders semver, and replaces one version', () => {
  assert.deepEqual(emptyFeelersManifest(), { manifestVersion: 1, versions: {} });
  const snap = feelersSnapshot();
  const fromNull = generateFeelersManifest(null, '2.3.1');
  assert.deepEqual(fromNull, { manifestVersion: 1, versions: { '2.3.1': snap } });
  assert.deepEqual(generateFeelersManifest(undefined, '2.3.1'), fromNull);

  const later = clone(snap);
  later.slots = [...later.slots, 'zz.later'];
  const withLater = generateFeelersManifest(fromNull, '2.4.0', later);
  assert.equal(JSON.stringify(withLater.versions['2.3.1']), JSON.stringify(fromNull.versions['2.3.1']));
  assert.deepEqual(Object.keys(withLater.versions), ['2.3.1', '2.4.0']);
  withLater.versions['2.3.1'].slots.push('zz.mutated');
  assert.equal(JSON.stringify(fromNull), JSON.stringify(generateFeelersManifest(null, '2.3.1', snap)), 'past versions are copies, so a later edit cannot change them');
  withLater.versions['2.3.1'].slots.pop();

  const earlier = clone(snap);
  earlier.seoFeelers = [...earlier.seoFeelers, 'zz.early'];
  const withEarlier = generateFeelersManifest(withLater, '2.3.0', earlier);
  assert.deepEqual(Object.keys(withEarlier.versions), ['2.3.0', '2.3.1', '2.4.0']);
  assert.equal(JSON.stringify(withEarlier.versions['2.4.0']), JSON.stringify(later));
  assert.equal(JSON.stringify(withEarlier.versions['2.3.1']), JSON.stringify(snap));

  const replacement = clone(snap);
  replacement.commands = [...replacement.commands, 'zz.replaced'];
  const replaced = generateFeelersManifest(withEarlier, '2.4.0', replacement);
  assert.equal(JSON.stringify(replaced.versions['2.4.0']), JSON.stringify(replacement));
  assert.equal(JSON.stringify(replaced.versions['2.3.0']), JSON.stringify(earlier));
  assert.equal(JSON.stringify(replaced.versions['2.3.1']), JSON.stringify(snap));
  assert.deepEqual(Object.keys(replaced.versions), ['2.3.0', '2.3.1', '2.4.0']);

  assert.throws(() => generateFeelersManifest(null, '2.3'));
  assert.throws(() => generateFeelersManifest(null, 'v2.3.1'));
});

test('feelers --write refuses an append-only break and leaves the file untouched', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-feelers-refuse-'));
  const file = path.join(dir, 'cms-feelers-by-version.json');
  try {
    const planted = clone(feelersSnapshot());
    planted.slots.push('zz.planted');
    writeFileSync(file, serializeFeelersManifest(generateFeelersManifest(null, '2.9.0', planted)));
    const before = readFileSync(file);
    const refused = run(['feelers', '2.9.1', '--write', '--file', file]);
    assert.equal(refused.status, 1);
    assert.deepEqual(readFileSync(file), before);
    assert.match(refused.stderr, /zz\.planted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check prints an ok feelers-manifest row for the package version', () => {
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const check = run(['check', version]);
  // check also walks git history for the feature registry. The feelers row does not: it only reads the manifest.
  const line = (check.stdout || '').split('\n').find((row) => row.includes(`feelers manifest is append-only and has an entry for ${version}`));
  if (!line) {
    assert.deepEqual(feelersManifestErrors(readFeelersManifest(), { version }), [], 'check produced no feelers row; the manifest itself must still be valid');
    assert.fail(`check did not print the feelers row:\n${check.stdout}\n${check.stderr}`);
  }
  assert.equal(line.startsWith('ok'), true, line);
});

test('feelers --write on an already recorded version refuses a removed name and leaves the file untouched', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-feelers-same-'));
  const file = path.join(dir, 'cms-feelers-by-version.json');
  try {
    const planted = clone(feelersSnapshot());
    planted.slots.push('zz.removed');
    writeFileSync(file, serializeFeelersManifest(generateFeelersManifest(null, '2.3.1', planted)));
    const before = readFileSync(file);
    const refused = run(['feelers', '2.3.1', '--write', '--file', file]);
    assert.equal(refused.status, 1);
    assert.deepEqual(readFileSync(file), before);
    assert.match(refused.stderr, /zz\.removed/);

    // Growth of the same version is still allowed.
    const smaller = clone(feelersSnapshot());
    smaller.slots.pop();
    writeFileSync(file, serializeFeelersManifest(generateFeelersManifest(null, '2.3.1', smaller)));
    const grown = run(['feelers', '2.3.1', '--write', '--file', file]);
    assert.equal(grown.status, 0);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).versions['2.3.1'].slots, feelersSnapshot().slots);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
