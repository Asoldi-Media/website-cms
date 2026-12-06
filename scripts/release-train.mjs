#!/usr/bin/env node
/**
 * Release trains (2.3.0 Platform, 2.4.0 Commerce and content, 2.5.0 Integrations and growth).
 * It never pushes, deploys or calls a live site. Steps that touch the hub or the fleet
 * are printed for the developer (docs/release-trains.md). `feelers --write` is the one step
 * that writes a file (lib/cms-feelers-by-version.json).
 *
 *   node scripts/release-train.mjs check 2.3.0 [--from v2.2.0] [--hub ../asoldi-website] [--site-config <saved site-config.json>]
 *        (--hub also checks that the hub's lib/cms-features.js is this features.js and its tree builds a registry)
 *   node scripts/release-train.mjs notes 2.3.0 [--from v2.2.0] [--canary <snapshot.json> ...]
 *   node scripts/release-train.mjs canary --version 2.3.0 <snapshot.json> [...]
 *   node scripts/release-train.mjs feelers <x.y.z> [--write] [--file <path>]
 *
 * check: append-only feature registry (no key removed, renamed or retyped, no enum value lost),
 *        the feature keys a train gives code to (TRAINS[v].featureKeys) are in the registry,
 *        the train's required data migrations (requiredMigrations / provides),
 *        the hub-registry-sync-first rule when keys were added, the train's migrations, the
 *        changelog section and the version in package.json, and the feelers manifest.
 * canary: evaluates heartbeat or hub site snapshots (saved JSON, never fetched here); a failed or
 *        pending migration fails the site.
 * notes: release note with migrations, feature keys and defaults changed, and canary evidence.
 * feelers: append-only names the website maker may bind, per released CMS version. No git and no
 *        feature tree. A second write changes no byte; a removed or renamed past name is refused.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS, trainAtOrBelow } from '../server/migrations.js';
import { createFeatureRegistry } from '../server/features.js';
import { cmsCapabilities } from '../server/capabilities.js';
import { changelogState, compareSemver } from './release.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Closed feeler names per released CMS version. Not shipped to client sites. */
export const FEELERS_MANIFEST_FILE = path.join(REPO, 'lib', 'cms-feelers-by-version.json');

/**
 * The three trains of the CMS with their gate. requiredMigrations lists data
 * rules that must ship in the train: some migration in MIGRATIONS (train at or below this
 * version) must declare `provides: [tag]`, or the train check fails.
 */
export const TRAINS = Object.freeze({
  '2.3.0': {
    name: 'Platform',
    gate: 'Local golden runs + canary site (visual sign-off of the consent baseline)',
    canaryStages: ['local-golden', 'canary-site'],
    requiredMigrations: [
      { provides: 'features.existing-site-email-defaults', why: 'first-boot features.json migration: existing sites get email.automations.welcome, email.automations.winback and email.notifications.checkoutStarted written off, so the registry default (welcome on) never starts new email on a live site' },
    ],
  },
  '2.4.0': {
    name: 'Commerce and content',
    gate: 'Local golden runs + canary site + 3 low-traffic live clients for 72 h',
    canaryStages: ['local-golden', 'canary-site', 'three-clients-72h'],
    // Feature keys that get their code in this train. Each is in the registry since 2.3.0, so the train adds
    // no key and needs no hub registry sync for them; the check fails when one is missing or renamed.
    featureKeys: ['forms.wizard', 'changeRequests', 'reviews', 'reviews.onsite', 'reviews.google', 'site.media', 'site.consent', 'integrations.scripts', 'site.legalPages'],
  },
  '2.5.0': { name: 'Integrations and growth', gate: 'Local golden runs + canary site + staged fleet rollout', canaryStages: ['local-golden', 'canary-site', 'three-clients-72h', 'fleet'] },
});

function nodesByKey(tree) {
  return new Map((Array.isArray(tree?.nodes) ? tree.nodes : []).map((n) => [n.key, n]));
}

/**
 * Differences between two feature-tree.json objects (before may be null: first registry).
 * @returns {{added: string[], removed: string[], typeChanged: object[], valuesRemoved: object[], defaultsChanged: object[], scopeChanged: object[], bundlesChanged: string[], tierServicesChanged: boolean, registryVersion: {from: string|null, to: string|null}}}
 */
export function registryDiff(before, after) {
  const a = nodesByKey(before);
  const b = nodesByKey(after);
  const diff = { added: [], removed: [], typeChanged: [], valuesRemoved: [], defaultsChanged: [], scopeChanged: [], bundlesChanged: [], tierServicesChanged: false, registryVersion: { from: before?.registryVersion || null, to: after?.registryVersion || null } };
  for (const [key, node] of b) {
    const old = a.get(key);
    if (!old) {
      diff.added.push(key);
      continue;
    }
    if (old.type !== node.type) diff.typeChanged.push({ key, from: old.type, to: node.type });
    const lost = (old.values || []).filter((v) => !(node.values || []).includes(v));
    if (lost.length) diff.valuesRemoved.push({ key, values: lost });
    if (JSON.stringify(old.default) !== JSON.stringify(node.default)) diff.defaultsChanged.push({ key, from: old.default, to: node.default });
    if (old.scope !== node.scope) diff.scopeChanged.push({ key, from: old.scope, to: node.scope });
  }
  for (const key of a.keys()) if (!b.has(key)) diff.removed.push(key);
  const ids = new Set([...Object.keys(before?.bundles || {}), ...Object.keys(after?.bundles || {})]);
  for (const id of ids) {
    if (JSON.stringify(before?.bundles?.[id] || null) !== JSON.stringify(after?.bundles?.[id] || null)) diff.bundlesChanged.push(id);
  }
  diff.tierServicesChanged = Boolean(before) && JSON.stringify(before.tierServices || {}) !== JSON.stringify(after?.tierServices || {});
  return diff;
}

/** Append-only violations in a diff (empty when the registry only grew). */
export function appendOnlyErrors(diff) {
  return [
    ...diff.removed.map((key) => `feature key ${key} was removed or renamed`),
    ...diff.typeChanged.map((c) => `feature key ${c.key} changed type ${c.from} -> ${c.to}`),
    ...diff.valuesRemoved.map((c) => `feature key ${c.key} lost enum values ${c.values.join(', ')}`),
  ];
}

/** sha256 of a JSON value with stable formatting (key order kept, whitespace ignored). */
export function jsonHash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * The "hub registry sync first" rule: when a train adds feature keys (or spec sections), the hub's
 * synced copy must already match before the CMS ships. Evidence is either the hub repo's synced
 * file (data/cms-feature-tree.json) or a saved hub site-config response.
 * @returns {{needed: boolean, ok: boolean, evidence: string[], problems: string[]}}
 */
export function hubSyncStatus({ diff, cmsTree, hubTree = null, siteConfig = null, sectionsAdded = [] }) {
  const needed = diff.added.length > 0 || sectionsAdded.length > 0 || diff.bundlesChanged.length > 0 || diff.tierServicesChanged;
  const evidence = [];
  const problems = [];
  if (hubTree) {
    if (jsonHash(hubTree) === jsonHash(cmsTree)) evidence.push('hub data/cms-feature-tree.json matches server/feature-tree.json');
    else problems.push('hub data/cms-feature-tree.json differs from server/feature-tree.json: run the hub sync script (scripts/sync-cms-feature-tree.mjs) and push the hub first');
  }
  if (siteConfig) {
    const version = siteConfig?.featureTree?.registryVersion || null;
    if (version && compareSemver(version, cmsTree.registryVersion) >= 0) evidence.push(`hub site-config reports registryVersion ${version}`);
    else problems.push(`hub site-config reports registryVersion ${version || '(none)'}; the CMS needs ${cmsTree.registryVersion}`);
  }
  if (needed && !evidence.length && !problems.length) problems.push('keys or bundles changed: show the hub copy (--hub) or a saved site-config (--site-config) before shipping');
  return { needed, ok: !needed || (evidence.length > 0 && problems.length === 0), evidence, problems };
}

/**
 * The hub's synced pair: lib/cms-features.js must be this repo's server/features.js byte
 * for byte, and data/cms-feature-tree.json must build a registry. A hub whose copy fails here would
 * have no working feature resolver after deploy.
 * @returns {{ok: boolean, evidence: string[], problems: string[]}}
 */
export function hubPairStatus(hubRoot, { cmsModule = path.join(REPO, 'server', 'features.js') } = {}) {
  const evidence = [];
  const problems = [];
  const moduleFile = path.join(hubRoot, 'lib', 'cms-features.js');
  const treeFile = path.join(hubRoot, 'data', 'cms-feature-tree.json');
  if (!existsSync(moduleFile)) problems.push(`${moduleFile} does not exist yet (hub sync)`);
  // Line endings are compared normalized: a Windows checkout has CRLF where the repository has LF.
  else if (readFileSync(moduleFile, 'utf8').replace(/\r\n/g, '\n') !== readFileSync(cmsModule, 'utf8').replace(/\r\n/g, '\n')) problems.push('hub lib/cms-features.js differs from server/features.js: run the hub sync script');
  else evidence.push('hub lib/cms-features.js matches server/features.js');
  // The settings validator is copied byte for byte too: a stale one would refuse sections this CMS sends (privacy, new owners).
  const schemaFile = path.join(hubRoot, 'lib', 'cms-spec-schema.js');
  const cmsSchema = path.join(path.dirname(cmsModule), 'cms-spec-schema.js');
  if (existsSync(cmsSchema)) {
    if (!existsSync(schemaFile)) problems.push(`${schemaFile} does not exist yet (hub sync)`);
    else if (readFileSync(schemaFile, 'utf8').replace(/\r\n/g, '\n') !== readFileSync(cmsSchema, 'utf8').replace(/\r\n/g, '\n')) problems.push('hub lib/cms-spec-schema.js differs from server/cms-spec-schema.js: run the hub sync script');
    else evidence.push('hub lib/cms-spec-schema.js matches server/cms-spec-schema.js');
  }
  if (existsSync(treeFile)) {
    try {
      createFeatureRegistry(JSON.parse(readFileSync(treeFile, 'utf8')));
      evidence.push('hub data/cms-feature-tree.json builds a registry');
    }
    catch (error) {
      problems.push(`hub data/cms-feature-tree.json does not build a registry: ${error?.message || error}`);
    }
  }
  return { ok: problems.length === 0, evidence, problems };
}

function pick(...values) {
  return values.find((v) => v !== undefined && v !== null && v !== '');
}

/** The first version whose heartbeat reports migrations (server/migrations.js). */
export const MIGRATIONS_REPORT_SINCE = '2.3.0';

/** A heartbeat report ({ items, failed, pending, ... }) or a hub's stored list of items. */
function isMigrationsReport(m) {
  if (Array.isArray(m)) return true;
  return Boolean(m) && typeof m === 'object' && ['items', 'failed', 'pending'].some((field) => Array.isArray(m[field]));
}

function failedMigrations(m) {
  if (!m) return [];
  if (Array.isArray(m.failed)) return m.failed;
  const items = Array.isArray(m) ? m : Array.isArray(m.items) ? m.items : [];
  return items.filter((i) => i?.status === 'failed').map((i) => i.id);
}

/**
 * Evaluate canary evidence offline. Each snapshot is a heartbeat body or a hub site record
 * (site.cms.*). Fails on a wrong version, a missing or stale heartbeat, a failed or pending migration,
 * or (from 2.3.0) a snapshot without a migrations report;
 * warns on settings conflicts, would-block feature hits and a pending first login.
 * @returns {{site: string, ok: boolean, problems: string[], warnings: string[]}[]}
 */
export function evaluateCanary(snapshots, { version, now = Date.now(), maxHeartbeatAgeHours = 24 } = {}) {
  return (Array.isArray(snapshots) ? snapshots : [snapshots]).map((snap, i) => {
    const cms = snap?.cms || {};
    const site = String(pick(snap?.site_key, snap?.siteKey, snap?.domain, snap?.id, `snapshot ${i + 1}`));
    const problems = [];
    const warnings = [];
    const running = pick(snap?.packageVersion, cms.packageVersion);
    if (running !== version) problems.push(`runs ${running || '(unknown)'}, expected ${version}`);
    const beat = pick(snap?.receivedAt, snap?.lastHeartbeatAt, cms.lastHeartbeatAt);
    const age = beat ? (now - Date.parse(beat)) / 3600000 : null;
    if (age == null || !Number.isFinite(age)) problems.push('no heartbeat time in the snapshot');
    else if (age > maxHeartbeatAgeHours) problems.push(`last heartbeat ${age.toFixed(1)} h ago (limit ${maxHeartbeatAgeHours} h)`);
    const migrations = pick(snap?.migrations, cms.migrations);
    // From 2.3.0 every heartbeat carries a migrations report; a snapshot without one is no evidence.
    if (version && trainAtOrBelow(MIGRATIONS_REPORT_SINCE, version) && !isMigrationsReport(migrations)) problems.push('no migrations report in the heartbeat (expected items, failed or pending)');
    const failed = failedMigrations(migrations);
    if (failed.length) problems.push(`failed migrations: ${failed.join(', ')}`);
    const pending = migrations && Array.isArray(migrations.pending) ? migrations.pending.filter((id) => !failed.includes(id)) : [];
    if (pending.length) problems.push(`migrations not applied${migrations.status ? ` (${migrations.status})` : ''}: ${pending.join(', ')}`);
    const conflicts = pick(snap?.settingsConflicts, cms.settingsConflicts) || [];
    if (conflicts.length) warnings.push(`settings conflicts: ${conflicts.join(', ')}`);
    const blocks = Number(pick(snap?.featureBlocksDaily, cms.featureBlocksDaily, 0)) || 0;
    if (blocks > 0) warnings.push(`${blocks} would-block feature hits today (stay in log mode)`);
    if (snap?.initialAdminPending === true) warnings.push('the first admin login has not been used yet');
    return { site, ok: problems.length === 0, problems, warnings };
  });
}

/** Migrations that ship in a train. */
export function trainMigrations(version, migrations = MIGRATIONS) {
  return migrations.filter((m) => m.train === version).map((m) => ({ id: m.id, description: m.description || '' }));
}

/** Required data rules of a train (TRAINS[v].requiredMigrations) that no migration provides yet. */
export function missingRequiredMigrations(version, migrations = MIGRATIONS) {
  const provided = new Set(migrations.filter((m) => trainAtOrBelow(m.train, version)).flatMap((m) => (Array.isArray(m.provides) ? m.provides : [])));
  return (TRAINS[version]?.requiredMigrations || []).filter((r) => !provided.has(r.provides));
}

/** Feature keys a train gives code to (TRAINS[v].featureKeys) that the registry does not hold. */
export function missingTrainFeatureKeys(version, tree) {
  const keys = new Set((Array.isArray(tree?.nodes) ? tree.nodes : []).map((node) => node.key));
  return (TRAINS[version]?.featureKeys || []).filter((key) => !keys.has(key));
}

/** Markdown release note for a train. */
export function releaseNotes({ version, diff, migrations = trainMigrations(version), canary = [] }) {
  const train = TRAINS[version];
  const lines = [`## Client CMS ${version}${train ? ` (${train.name})` : ''}`, ''];
  if (train) lines.push(`Gate: ${train.gate}.`, '');
  lines.push('### Data migrations', '');
  lines.push(...(migrations.length ? migrations.map((m) => `- \`${m.id}\`: ${m.description}`) : ['- None.']));
  lines.push('', '### Feature registry', '');
  if (diff) {
    lines.push(`- Registry version: ${diff.registryVersion.from || '(none)'} -> ${diff.registryVersion.to}`);
    lines.push(`- Keys added (${diff.added.length}): ${diff.added.length ? diff.added.map((k) => `\`${k}\``).join(', ') : 'none'}`);
    lines.push(`- Defaults changed: ${diff.defaultsChanged.length ? diff.defaultsChanged.map((c) => `\`${c.key}\` ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`).join(', ') : 'none'}`);
    lines.push(`- Bundles changed: ${diff.bundlesChanged.length ? diff.bundlesChanged.join(', ') : 'none'}`);
  }
  lines.push('', '### Canary evidence', '');
  if (canary.length) {
    for (const c of canary) lines.push(`- ${c.ok ? 'PASS' : 'FAIL'} ${c.site}${c.problems.length ? `: ${c.problems.join('; ')}` : ''}${c.warnings.length ? ` (warnings: ${c.warnings.join('; ')})` : ''}`);
  }
  else {
    lines.push('- Not attached yet. Run the canary stages in docs/release-trains.md and attach the snapshots.');
  }
  return `${lines.join('\n')}\n`;
}

function gitShow(ref, file) {
  try {
    return execFileSync('git', ['show', `${ref}:${file}`], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  }
  catch {
    return null;
  }
}

function readJsonFile(file) {
  return JSON.parse(readFileSync(path.resolve(file), 'utf8'));
}

function previousTag(version) {
  try {
    const tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: REPO, encoding: 'utf8' }).split(/\r?\n/).map((t) => t.trim().slice(1)).filter(Boolean);
    return tags.filter((t) => { try { return compareSemver(t, version) < 0; } catch { return false; } }).sort(compareSemver).map((t) => `v${t}`).pop() || null;
  }
  catch {
    return null;
  }
}

const stringList = (list) => (Array.isArray(list) ? list : []).map((item) => String(item));

/** Names only, in catalog order. Order is part of the contract, so the lists are not sorted. */
export function feelersSnapshot(caps = cmsCapabilities()) {
  return {
    contractVersion: caps.contractVersion,
    seedVersion: caps.seedVersion,
    formPurposes: stringList(caps.formPurposes),
    destinationTypes: stringList(caps.destinationTypes),
    seedDestinationTypes: stringList(caps.seedDestinationTypes),
    pageKinds: stringList(caps.pageKinds),
    schemaKeys: stringList(caps.schemaKeys),
    slots: stringList(caps.slots),
    attributes: Object.keys(caps.attributes),
    commands: stringList(caps.commands),
    regions: stringList(caps.regions),
    whenValues: stringList(caps.whenValues),
    routeKeys: stringList(caps.routeKeys),
    funnelModes: stringList(caps.funnelModes),
    shopModes: stringList(caps.shopModes),
    seoFeelers: stringList(caps.seoFeelers),
    seoSeedFeelers: stringList(caps.seo?.feelers),
    publicEndpoints: stringList((caps.publicEndpoints || []).map((row) => row.id)),
    adminEndpoints: stringList((caps.adminEndpoints || []).map((row) => row.id)),
  };
}

/** An empty append-only manifest. */
export function emptyFeelersManifest() {
  return { manifestVersion: 1, versions: {} };
}

/**
 * Copy `existing` and set `version` to `snapshot`. Same version is replaced, so a rerun is idempotent.
 * Version keys come back in ascending semver order.
 */
export function generateFeelersManifest(existing, version, snapshot = feelersSnapshot()) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a version: ${version}`);
  const prior = existing?.versions && typeof existing.versions === 'object' && !Array.isArray(existing.versions) ? existing.versions : {};
  const copied = {};
  for (const key of Object.keys(prior)) copied[key] = JSON.parse(JSON.stringify(prior[key]));
  copied[version] = JSON.parse(JSON.stringify(snapshot));
  const versions = {};
  for (const key of Object.keys(copied).sort(compareSemver)) versions[key] = copied[key];
  return { manifestVersion: 1, versions };
}

/** Pretty JSON, LF, one trailing newline. No timestamps and no host paths. */
export function serializeFeelersManifest(manifest) {
  return JSON.stringify(manifest, null, 2) + '\n';
}

/**
 * Append-only errors across versions, plus (when `version` is set) whether that entry
 * still matches the live catalog. Empty when the manifest is fine.
 */
export function feelersManifestErrors(manifest, { version, snapshot = feelersSnapshot() } = {}) {
  if (manifest == null) {
    const at = version && /^\d+\.\d+\.\d+$/.test(version) ? version : '<x.y.z>';
    return [`lib/cms-feelers-by-version.json does not exist: run node scripts/release-train.mjs feelers ${at} --write`];
  }
  if (typeof manifest !== 'object' || Array.isArray(manifest) || manifest.manifestVersion !== 1 || typeof manifest.versions !== 'object' || manifest.versions == null || Array.isArray(manifest.versions)) {
    return ['feelers manifest is not an object with manifestVersion 1 and a versions object'];
  }
  const errors = [];
  const order = Object.keys(manifest.versions).sort(compareSemver);
  for (let i = 0; i < order.length; i += 1) {
    for (let j = i + 1; j < order.length; j += 1) {
      const earlierVer = order[i];
      const laterVer = order[j];
      const earlier = manifest.versions[earlierVer];
      const later = manifest.versions[laterVer];
      if (!earlier || typeof earlier !== 'object' || Array.isArray(earlier)) continue;
      const laterEntry = later && typeof later === 'object' && !Array.isArray(later) ? later : {};
      for (const key of Object.keys(earlier)) {
        if (key === 'contractVersion' || key === 'seedVersion') {
          const before = earlier[key];
          const after = laterEntry[key];
          if (typeof before === 'number' && !(typeof after === 'number' && after >= before)) errors.push(`feeler ${key} ${before} (since ${earlierVer}) is missing from ${laterVer}`);
          continue;
        }
        if (!Array.isArray(earlier[key])) continue;
        const laterList = Array.isArray(laterEntry[key]) ? laterEntry[key] : [];
        for (const name of earlier[key]) {
          if (!laterList.includes(name)) errors.push(`feeler ${key} ${name} (since ${earlierVer}) is missing from ${laterVer}`);
        }
      }
    }
  }
  if (version) {
    if (!Object.hasOwn(manifest.versions, version)) errors.push(`no entry for ${version}`);
    else if (JSON.stringify(manifest.versions[version]) !== JSON.stringify(snapshot)) errors.push(`the ${version} entry differs from server/capabilities.js: run node scripts/release-train.mjs feelers ${version} --write`);
  }
  return errors;
}

/** Parsed manifest, or null when the file is not there yet. */
export function readFeelersManifest(file = FEELERS_MANIFEST_FILE) {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** A recorded version may only grow: every name or number already in its entry must survive in `snapshot`. */
export function feelersSameVersionErrors(manifest, version, snapshot) {
  const recorded = manifest?.versions && Object.hasOwn(manifest.versions, version) ? manifest.versions[version] : null;
  if (!recorded || typeof recorded !== 'object' || Array.isArray(recorded)) return [];
  const errors = [];
  for (const key of Object.keys(recorded)) {
    if (key === 'contractVersion' || key === 'seedVersion') {
      if (typeof recorded[key] === 'number' && !(typeof snapshot[key] === 'number' && snapshot[key] >= recorded[key])) errors.push(`feeler ${key} ${recorded[key]} (recorded for ${version}) is missing from server/capabilities.js`);
      continue;
    }
    if (!Array.isArray(recorded[key])) continue;
    const now = Array.isArray(snapshot[key]) ? snapshot[key] : [];
    for (const name of recorded[key]) if (!now.includes(name)) errors.push(`feeler ${key} ${name} (recorded for ${version}) is missing from server/capabilities.js`);
  }
  return errors;
}

function runFeelers(version, flags) {
  const file = flags.file ? path.resolve(String(flags.file)) : FEELERS_MANIFEST_FILE;
  const snapshot = feelersSnapshot();
  if (flags.write) {
    const same = feelersSameVersionErrors(readFeelersManifest(file), version, snapshot);
    if (same.length) {
      console.error(same.join('\n'));
      return 1;
    }
  }
  const next = generateFeelersManifest(readFeelersManifest(file), version, snapshot);
  const text = serializeFeelersManifest(next);
  if (flags.write) {
    const errors = feelersManifestErrors(next, { version, snapshot });
    if (errors.length) {
      console.error(errors.join('\n'));
      return 1;
    }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return 0;
  }
  process.stdout.write(text);
  const onDisk = existsSync(file) ? readFileSync(file) : null;
  if (onDisk && onDisk.equals(Buffer.from(text))) return 0;
  console.error(`lib/cms-feelers-by-version.json is not up to date: run node scripts/release-train.mjs feelers ${version} --write`);
  return 1;
}

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) rest.push(a);
    else if (a === '--canary') {
      flags.canary = flags.canary || [];
      while (argv[i + 1] && !argv[i + 1].startsWith('--')) flags.canary.push(argv[(i += 1)]);
    }
    else flags[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[(i += 1)] : true;
  }
  return { flags, rest };
}

function main(argv) {
  const { flags, rest } = parseArgs(argv);
  const [command, maybeVersion, ...files] = rest;
  const version = command === 'canary' ? flags.version : maybeVersion;
  if (!['check', 'notes', 'canary', 'feelers'].includes(command) || !version) throw new Error('Usage: node scripts/release-train.mjs check|notes|feelers <x.y.z> [--from <ref>] [--hub <dir>] [--site-config <file>] [--canary <files>] [--write] [--file <path>] | canary --version <x.y.z> <files>');
  if (command === 'feelers') return runFeelers(version, flags);
  if (command === 'canary') {
    const results = evaluateCanary([maybeVersion, ...files].filter(Boolean).map(readJsonFile), { version });
    for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.site}${r.problems.length ? `: ${r.problems.join('; ')}` : ''}${r.warnings.length ? `\n     warnings: ${r.warnings.join('; ')}` : ''}`);
    return results.every((r) => r.ok) ? 0 : 1;
  }
  const from = flags.from || previousTag(version);
  const cmsTree = JSON.parse(readFileSync(path.join(REPO, 'server', 'feature-tree.json'), 'utf8'));
  const beforeText = from ? gitShow(from, 'server/feature-tree.json') : null;
  const diff = registryDiff(beforeText ? JSON.parse(beforeText) : null, cmsTree);
  if (command === 'notes') {
    const canary = flags.canary ? evaluateCanary(flags.canary.map(readJsonFile), { version }) : [];
    process.stdout.write(releaseNotes({ version, diff, canary }));
    return 0;
  }
  const checks = [];
  const add = (ok, label, detail = '') => checks.push({ ok, label, detail });
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  add(Boolean(TRAINS[version]), `${version} is a planned train`, TRAINS[version]?.name || 'not one of 2.3.0, 2.4.0, 2.5.0');
  add(pkg.version === version, `package.json is ${version}`, pkg.version === version ? '' : `package.json says ${pkg.version}; run node scripts/release.mjs ${version}`);
  const changelog = existsSync(path.join(REPO, 'CHANGELOG.md')) ? readFileSync(path.join(REPO, 'CHANGELOG.md'), 'utf8') : '';
  add(changelogState(changelog, version) === 'ok', `CHANGELOG.md has a ${version} section`);
  const appendErrors = appendOnlyErrors(diff);
  add(appendErrors.length === 0, `feature registry is append-only since ${from || '(no earlier registry)'}`, appendErrors.join('; '));
  const trainKeys = TRAINS[version]?.featureKeys || [];
  if (trainKeys.length) {
    const missingKeys = missingTrainFeatureKeys(version, cmsTree);
    add(missingKeys.length === 0, `the ${trainKeys.length} feature keys of ${version} are in the registry`, missingKeys.length ? `missing: ${missingKeys.join(', ')}` : trainKeys.join(', '));
  }
  const hubTreeFile = flags.hub ? path.join(path.resolve(flags.hub), 'data', 'cms-feature-tree.json') : null;
  const hubTree = hubTreeFile && existsSync(hubTreeFile) ? readJsonFile(hubTreeFile) : null;
  if (flags.hub && !hubTree) add(false, 'hub copy found', `${hubTreeFile} does not exist yet (hub sync)`);
  const sync = hubSyncStatus({ diff, cmsTree, hubTree, siteConfig: flags['site-config'] ? readJsonFile(flags['site-config']) : null });
  add(sync.ok, sync.needed ? 'hub registry sync ships first' : 'no hub registry sync needed', [...sync.evidence, ...sync.problems].join('; '));
  if (flags.hub) {
    const pair = hubPairStatus(path.resolve(flags.hub));
    add(pair.ok, 'hub copy of the feature resolver loads', [...pair.evidence, ...pair.problems].join('; '));
  }
  const feelersErrors = feelersManifestErrors(readFeelersManifest(), { version: pkg.version });
  add(feelersErrors.length === 0, `feelers manifest is append-only and has an entry for ${pkg.version}`, feelersErrors.join('; '));
  const migs = trainMigrations(version);
  add(true, `${migs.length} migration(s) ship in ${version}`, migs.map((m) => m.id).join(', '));
  const missing = missingRequiredMigrations(version);
  add(missing.length === 0, `required data migrations of ${version} are registered`, missing.map((r) => `nothing provides ${r.provides} (${r.why})`).join('; '));
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'TODO'} ${c.label}${c.detail ? ` - ${c.detail}` : ''}`);
  console.log('\nThen: npm test, npm run lint, npm run build:admin, npm run test:ui-gallery; commit; Maker node scripts/sync-client-cms.mjs (zero drift); Maker npm test; local golden runs; canary site; staged fleet rollout (docs/release-trains.md).');
  return checks.every((c) => c.ok) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  }
  catch (error) {
    console.error(error?.message || error);
    process.exit(2);
  }
}
