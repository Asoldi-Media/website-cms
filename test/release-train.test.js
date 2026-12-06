import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRAINS, appendOnlyErrors, evaluateCanary, hubPairStatus, hubSyncStatus, missingRequiredMigrations, missingTrainFeatureKeys, registryDiff, releaseNotes, trainMigrations } from '../scripts/release-train.mjs';
import { MIGRATIONS } from '../server/migrations.js';

const SCRIPT = fileURLToPath(new URL('../scripts/release-train.mjs', import.meta.url));
const TREE = JSON.parse(readFileSync(new URL('../server/feature-tree.json', import.meta.url), 'utf8'));
const clone = (v) => JSON.parse(JSON.stringify(v));
const NOW = Date.parse('2026-11-10T12:00:00Z');

test('the three trains of the plan', () => {
  assert.deepEqual(Object.keys(TRAINS), ['2.3.0', '2.4.0', '2.5.0']);
  assert.deepEqual(TRAINS['2.5.0'].canaryStages, ['local-golden', 'canary-site', 'three-clients-72h', 'fleet']);
});

test('the 2.4.0 train names the feature keys it gives code to, and the check fails when one is missing', () => {
  const keys = TRAINS['2.4.0'].featureKeys;
  assert.deepEqual(keys, ['forms.wizard', 'changeRequests', 'reviews', 'reviews.onsite', 'reviews.google', 'site.media', 'site.consent', 'integrations.scripts', 'site.legalPages']);
  const tree = JSON.parse(readFileSync(new URL('../server/feature-tree.json', import.meta.url), 'utf8'));
  assert.deepEqual(missingTrainFeatureKeys('2.4.0', tree), [], 'every key is in the registry');
  // Each key is in the registry since 2.3.0: the train adds no key for them.
  const byKey = new Map(tree.nodes.map((node) => [node.key, node]));
  for (const key of keys) assert.equal(byKey.get(key)?.since, '2.3.0', key);
  // Control: a registry without one of the keys is reported.
  const without = { ...tree, nodes: tree.nodes.filter((node) => node.key !== 'forms.wizard') };
  assert.deepEqual(missingTrainFeatureKeys('2.4.0', without), ['forms.wizard']);
  assert.deepEqual(missingTrainFeatureKeys('2.3.0', tree), [], 'a train without a key list has nothing to miss');
  // The command prints the line, finds the changelog section, and leaves the version as a to-do until the release.
  const check = spawnSync(process.execPath, [SCRIPT, 'check', '2.4.0', '--from', 'v2.3.0'], { encoding: 'utf8' });
  assert.match(check.stdout, /ok {3}2\.4\.0 is a planned train - Commerce and content/);
  assert.match(check.stdout, /ok {3}the 9 feature keys of 2\.4\.0 are in the registry - forms\.wizard, changeRequests, /);
  assert.match(check.stdout, /ok {3}CHANGELOG\.md has a 2\.4\.0 section/);
  const packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.match(check.stdout, packageVersion === '2.4.0' ? /ok {3}package\.json is 2\.4\.0/ : /TODO package\.json is 2\.4\.0/);
});

test('registry diff: the first registry only adds; removals, retyping and lost enum values are append-only errors', () => {
  const first = registryDiff(null, TREE);
  assert.equal(first.added.length, TREE.nodes.length);
  assert.deepEqual(appendOnlyErrors(first), []);
  const next = clone(TREE);
  const nextVersion = '9.9.9';
  next.registryVersion = nextVersion;
  next.nodes = next.nodes.filter((n) => n.key !== 'experiments');
  next.nodes.find((n) => n.key === 'blog').type = 'enum';
  next.nodes.find((n) => n.key === 'shop.catalog').values = ['normal', 'menu'];
  next.nodes.find((n) => n.key === 'shop.giftcards').default = true;
  next.nodes.push({ key: 'shop.newThing', type: 'bool' });
  next.bundles.ecom.keys.push('shop.newThing');
  const diff = registryDiff(TREE, next);
  assert.deepEqual(diff.added, ['shop.newThing']);
  assert.deepEqual(diff.removed, ['experiments']);
  assert.deepEqual(diff.defaultsChanged, [{ key: 'shop.giftcards', from: false, to: true }]);
  assert.deepEqual(diff.bundlesChanged, ['ecom']);
  assert.deepEqual(diff.registryVersion, { from: TREE.registryVersion, to: nextVersion });
  assert.deepEqual(appendOnlyErrors(diff), [
    'feature key experiments was removed or renamed',
    'feature key blog changed type bool -> enum',
    'feature key shop.catalog lost enum values tiers',
  ]);
  assert.deepEqual(appendOnlyErrors(registryDiff(TREE, clone(TREE))), [], 'an unchanged registry is fine');
});

test('hub registry sync must ship first when keys or bundles change', () => {
  const next = clone(TREE);
  const nextVersion = '9.9.9';
  next.registryVersion = nextVersion;
  next.nodes.push({ key: 'shop.newThing', type: 'bool' });
  const diff = registryDiff(TREE, next);
  const none = hubSyncStatus({ diff, cmsTree: next });
  assert.deepEqual([none.needed, none.ok], [true, false]);
  assert.match(none.problems[0], /show the hub copy/);
  assert.equal(hubSyncStatus({ diff, cmsTree: next, hubTree: clone(next) }).ok, true, 'the synced hub copy matches');
  const stale = hubSyncStatus({ diff, cmsTree: next, hubTree: TREE });
  assert.equal(stale.ok, false);
  assert.match(stale.problems[0], /push the hub first/);
  assert.equal(hubSyncStatus({ diff, cmsTree: next, siteConfig: { featureTree: { registryVersion: nextVersion } } }).ok, true);
  assert.equal(hubSyncStatus({ diff, cmsTree: next, siteConfig: { featureTree: { registryVersion: TREE.registryVersion } } }).ok, false);
  assert.equal(hubSyncStatus({ diff, cmsTree: next, siteConfig: {} }).ok, false, 'an old hub without a tree');
  const same = hubSyncStatus({ diff: registryDiff(TREE, clone(TREE)), cmsTree: TREE });
  assert.deepEqual([same.needed, same.ok], [false, true]);
});

test('canary evaluation from heartbeat bodies and hub site records', () => {
  const heartbeat = { site_key: 'canary-site', packageVersion: '2.3.0', receivedAt: '2026-11-10T11:50:00Z', migrations: { items: [{ id: '2.3.0-remove-stale-temp-files', status: 'ok' }], failed: [] } };
  const hubSite = { domain: 'client-a.example', cms: { packageVersion: '2.3.0', lastHeartbeatAt: '2026-11-10T08:00:00Z', migrations: [{ id: 'x', status: 'ok' }], settingsConflicts: ['shop.shipping'], featureBlocksDaily: 3 } };
  const stale = { site_key: 'client-b', packageVersion: '2.3.0', lastHeartbeatAt: '2026-11-08T08:00:00Z', migrations: { failed: [] } };
  const old = { site_key: 'client-c', packageVersion: '2.2.0', receivedAt: '2026-11-10T11:00:00Z', migrations: { failed: ['2.3.0-x'] } };
  const results = evaluateCanary([heartbeat, hubSite, stale, old, {}], { version: '2.3.0', now: NOW });
  assert.deepEqual(results[0], { site: 'canary-site', ok: true, problems: [], warnings: [] });
  assert.equal(results[1].ok, true);
  assert.deepEqual(results[1].warnings, ['settings conflicts: shop.shipping', '3 would-block feature hits today (stay in log mode)']);
  assert.equal(results[2].ok, false);
  assert.match(results[2].problems[0], /last heartbeat 52\.0 h ago/);
  assert.deepEqual(results[3].problems, ['runs 2.2.0, expected 2.3.0', 'failed migrations: 2.3.0-x']);
  assert.deepEqual(results[4].problems, ['runs (unknown), expected 2.3.0', 'no heartbeat time in the snapshot', 'no migrations report in the heartbeat (expected items, failed or pending)']);
  assert.deepEqual(evaluateCanary({ cms: { packageVersion: '2.3.0', lastHeartbeatAt: '2026-11-10T11:00:00Z', migrations: [{ id: 'm', status: 'failed' }] } }, { version: '2.3.0', now: NOW })[0].problems, ['failed migrations: m']);
  const locked = { site_key: 'locked-site', packageVersion: '2.3.0', receivedAt: '2026-11-10T11:50:00Z', migrations: { items: [], failed: [], pending: ['2.3.0-a'], status: 'locked' } };
  assert.deepEqual(evaluateCanary(locked, { version: '2.3.0', now: NOW })[0].problems, ['migrations not applied (locked): 2.3.0-a'], 'an unmigrated site is not a passing canary');
  const failedAndPending = { site_key: 's', packageVersion: '2.3.0', receivedAt: '2026-11-10T11:50:00Z', migrations: { failed: ['2.3.0-b'], pending: ['2.3.0-b', '2.3.0-c'], status: 'failed' } };
  assert.deepEqual(evaluateCanary(failedAndPending, { version: '2.3.0', now: NOW })[0].problems, ['failed migrations: 2.3.0-b', 'migrations not applied (failed): 2.3.0-c']);
});

test('a 2.3.0+ canary without a migrations report fails; a 2.2.0 one does not need it', () => {
  const bare = { site_key: 'bare', packageVersion: '2.3.0', receivedAt: '2026-11-10T11:50:00Z' };
  assert.deepEqual(evaluateCanary(bare, { version: '2.3.0', now: NOW })[0], { site: 'bare', ok: false, problems: ['no migrations report in the heartbeat (expected items, failed or pending)'], warnings: [] }, 'a normalizer that dropped the field gives no evidence');
  assert.equal(evaluateCanary({ ...bare, migrations: {} }, { version: '2.3.0', now: NOW })[0].ok, false, 'an empty object is no report either');
  assert.equal(evaluateCanary({ ...bare, migrations: 'ok' }, { version: '2.3.0', now: NOW })[0].ok, false);
  assert.equal(evaluateCanary({ ...bare, packageVersion: '2.4.1', migrations: null }, { version: '2.4.1', now: NOW })[0].ok, false, 'later trains too');
  assert.equal(evaluateCanary({ ...bare, cms: { migrations: { pending: [] } } }, { version: '2.3.0', now: NOW })[0].ok, true, 'a report under cms counts');
  assert.equal(evaluateCanary({ ...bare, migrations: [] }, { version: '2.3.0', now: NOW })[0].ok, true, 'a hub list of items counts');
  assert.equal(evaluateCanary({ ...bare, packageVersion: '2.2.0' }, { version: '2.2.0', now: NOW })[0].ok, true, 'before 2.3.0 there is no report');
});

test('hubPairStatus: the hub copy must be this features.js and its tree must build a registry', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-hubpair-'));
  try {
    mkdirSync(path.join(dir, 'lib'));
    mkdirSync(path.join(dir, 'data'));
    writeFileSync(path.join(dir, 'data', 'cms-feature-tree.json'), JSON.stringify(TREE));
    const missing = hubPairStatus(dir);
    assert.equal(missing.ok, false);
    assert.match(missing.problems[0], /cms-features\.js does not exist yet/);
    writeFileSync(path.join(dir, 'lib', 'cms-features.js'), readFileSync(new URL('../server/features.js', import.meta.url)));
    writeFileSync(path.join(dir, 'lib', 'cms-spec-schema.js'), readFileSync(new URL('../server/cms-spec-schema.js', import.meta.url)));
    assert.deepEqual(hubPairStatus(dir), { ok: true, evidence: ['hub lib/cms-features.js matches server/features.js', 'hub lib/cms-spec-schema.js matches server/cms-spec-schema.js', 'hub data/cms-feature-tree.json builds a registry'], problems: [] });
    const lf = readFileSync(new URL('../server/features.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    writeFileSync(path.join(dir, 'lib', 'cms-features.js'), lf.replace(/\n/g, '\r\n'));
    assert.equal(hubPairStatus(dir).ok, true, 'CRLF and LF copies of the same text match');
    writeFileSync(path.join(dir, 'lib', 'cms-features.js'), lf);
    assert.equal(hubPairStatus(dir).ok, true);
    writeFileSync(path.join(dir, 'lib', 'cms-features.js'), '// edited by hand\n');
    assert.match(hubPairStatus(dir).problems[0], /differs from server\/features\.js/);
    writeFileSync(path.join(dir, 'lib', 'cms-features.js'), readFileSync(new URL('../server/features.js', import.meta.url)));
    const broken = clone(TREE);
    broken.nodes.push({ key: 'blog.posts', type: 'bool' });
    writeFileSync(path.join(dir, 'data', 'cms-feature-tree.json'), JSON.stringify(broken));
    const bad = hubPairStatus(dir);
    assert.equal(bad.ok, false);
    assert.match(bad.problems[0], /does not build a registry/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2.3.0 needs the migration that keeps new email off on existing sites', () => {
  assert.deepEqual(missingRequiredMigrations('2.3.0'), [], 'the features.json migration provides it');
  const without = MIGRATIONS.filter((m) => !(m.provides || []).includes('features.existing-site-email-defaults'));
  assert.deepEqual(missingRequiredMigrations('2.3.0', without).map((r) => r.provides), ['features.existing-site-email-defaults'], 'nothing else provides it');
  const withIt = [...without, { id: '2.3.0-features-json', train: '2.3.0', provides: ['features.existing-site-email-defaults'], run() {} }];
  assert.deepEqual(missingRequiredMigrations('2.3.0', withIt), []);
  const tooLate = [...without, { id: '2.4.0-features-json', train: '2.4.0', provides: ['features.existing-site-email-defaults'], run() {} }];
  assert.equal(missingRequiredMigrations('2.3.0', tooLate).length, 1, 'a later train does not count');
  assert.deepEqual(missingRequiredMigrations('2.4.0'), []);
});

test('release notes list migrations, feature changes and canary evidence', () => {
  assert.deepEqual(trainMigrations('2.3.0').map((m) => m.id), ['2.3.0-remove-stale-temp-files', '2.3.0-features-client-toggles', '2.3.0-settings-owner-edits', '2.3.0-orders-manual-numbers', '2.3.0-products-v2']);
  const notes = releaseNotes({ version: '2.3.0', diff: registryDiff(null, TREE), canary: evaluateCanary([{ site_key: 'canary-site', packageVersion: '2.3.0', receivedAt: '2026-11-10T11:59:00Z', migrations: { failed: [] } }], { version: '2.3.0', now: NOW }) });
  assert.match(notes, /^## Client CMS 2\.3\.0 \(Platform\)/);
  assert.match(notes, /`2\.3\.0-remove-stale-temp-files`: Remove temp files/);
  assert.match(notes, new RegExp(`Keys added \\(${TREE.nodes.length}\\)`));
  assert.match(notes, /- PASS canary-site/);
  assert.match(releaseNotes({ version: '2.5.0', diff: null }), /- None\.[\s\S]*Not attached yet/);
});

test('CLI: check reports the train state; canary exits non-zero on a failing site', () => {
  const check = spawnSync(process.execPath, [SCRIPT, 'check', '2.3.0', '--from', 'v2.2.0'], { encoding: 'utf8' });
  assert.equal(check.status, 1, 'not releasable from this call alone: the hub copy is not shown');
  assert.match(check.stdout, /ok {3}2\.3\.0 is a planned train - Platform/);
  // The version line follows package.json: a to-do before the version is set, ok once it is.
  const packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.match(check.stdout, packageVersion === '2.3.0' ? /ok {3}package\.json is 2\.3\.0/ : /TODO package\.json is 2\.3\.0/);
  assert.match(check.stdout, /ok {3}feature registry is append-only since v2\.2\.0/);
  assert.match(check.stdout, /TODO hub registry sync ships first/);
  assert.match(check.stdout, /5 migration\(s\) ship in 2\.3\.0 - 2\.3\.0-remove-stale-temp-files, 2\.3\.0-features-client-toggles, 2\.3\.0-settings-owner-edits, 2\.3\.0-orders-manual-numbers, 2\.3\.0-products-v2/);
  assert.match(check.stdout, /ok {3}required data migrations of 2\.3\.0 are registered/);
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-canary-'));
  try {
    const good = path.join(dir, 'good.json');
    const bad = path.join(dir, 'bad.json');
    writeFileSync(good, JSON.stringify({ site_key: 'canary-site', packageVersion: '2.3.0', receivedAt: new Date().toISOString(), migrations: { failed: [] } }));
    writeFileSync(bad, JSON.stringify({ site_key: 'other', packageVersion: '2.2.0', receivedAt: new Date().toISOString() }));
    const pass = spawnSync(process.execPath, [SCRIPT, 'canary', '--version', '2.3.0', good], { encoding: 'utf8' });
    assert.equal(pass.status, 0);
    assert.match(pass.stdout, /PASS canary-site/);
    const fail = spawnSync(process.execPath, [SCRIPT, 'canary', '--version', '2.3.0', good, bad], { encoding: 'utf8' });
    assert.equal(fail.status, 1);
    assert.match(fail.stdout, /FAIL other: runs 2\.2\.0, expected 2\.3\.0/);
    const hub = path.join(dir, 'hub');
    mkdirSync(path.join(hub, 'data'), { recursive: true });
    writeFileSync(path.join(hub, 'data', 'cms-feature-tree.json'), readFileSync(new URL('../server/feature-tree.json', import.meta.url)));
    const synced = spawnSync(process.execPath, [SCRIPT, 'check', '2.3.0', '--from', 'v2.2.0', '--hub', hub], { encoding: 'utf8' });
    assert.match(synced.stdout, /ok {3}hub registry sync ships first - hub data\/cms-feature-tree\.json matches/);
    assert.match(synced.stdout, /TODO hub copy of the feature resolver loads - .*cms-features\.js does not exist yet/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hubPairStatus: the hub copy of the settings validator must be this cms-spec-schema.js', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-hubpair-schema-'));
  try {
    mkdirSync(path.join(dir, 'lib'));
    mkdirSync(path.join(dir, 'data'));
    writeFileSync(path.join(dir, 'data', 'cms-feature-tree.json'), JSON.stringify(TREE));
    writeFileSync(path.join(dir, 'lib', 'cms-features.js'), readFileSync(new URL('../server/features.js', import.meta.url)));
    assert.match(hubPairStatus(dir).problems.join(' '), /cms-spec-schema\.js does not exist yet/);
    writeFileSync(path.join(dir, 'lib', 'cms-spec-schema.js'), '// stale validator\n');
    assert.match(hubPairStatus(dir).problems.join(' '), /differs from server\/cms-spec-schema\.js/);
    writeFileSync(path.join(dir, 'lib', 'cms-spec-schema.js'), readFileSync(new URL('../server/cms-spec-schema.js', import.meta.url)));
    assert.equal(hubPairStatus(dir).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
