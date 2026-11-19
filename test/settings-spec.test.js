import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { changedShopSections, createSeedSetupSource, createSettingsSpec, createSiteSettings, registerBuiltInSections, settingsSpecPath, siteSettingsPath } from '../server/settings-spec.js';
import { createShopDb } from '../server/shop/db.js';
import { featureRegistry } from '../server/features.js';
import { eventsPath, parseEvents, createEventBus } from '../server/events.js';
import { api, withShop } from './_shop-harness.js';

const quiet = { warn() {}, log() {}, error() {} };

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-spec-'));
}

function setup(root) {
  const events = createEventBus({ dataPath: root, log: quiet, autoDispatch: false });
  const spec = createSettingsSpec({ dataPath: root, events, registry: featureRegistry(), log: quiet });
  const shopDb = createShopDb(root);
  const siteSettings = createSiteSettings(root);
  registerBuiltInSections(spec, { shopDb, siteSettings });
  return { spec, shopDb, siteSettings };
}

const zones = (price) => ({ zones: [{ name: 'Norge', countries: ['NO'], methods: [{ type: 'flat', name: 'Posten', price }] }] });

test('settings spec: rev 1 applies every section; a section the owner edited is a conflict; force overwrites it and is recorded', () => {
  const root = tempData();
  try {
    const { spec, shopDb, siteSettings } = setup(root);
    const first = spec.applySpec({ rev: 1, sections: { 'shop.seller': { legalName: 'Eksempel AS', orgNumber: '999999999' }, 'shop.shipping': zones(79), general: { siteName: 'Eksempel', currency: 'NOK' }, social: { instagram: 'https://instagram.com/eksempel' } } }, { source: 'hub' });
    assert.equal(first.status, 'applied');
    assert.deepEqual(first.applied.sort(), ['shop.seller', 'shop.shipping']);
    assert.deepEqual(first.stored.sort(), ['general', 'social'], 'sections nothing reads yet are stored, not applied');
    assert.deepEqual(first.deferred.sort(), ['general', 'social']);
    assert.equal(shopDb.getSettings().seller.legalName, 'Eksempel AS');
    assert.equal(shopDb.getSettings().shipping.zones[0].methods[0].price, 79);
    assert.equal(siteSettings.read().general.siteName, 'Eksempel');
    // The owner changes shipping in the admin.
    spec.stampEdited('shop.shipping');
    const second = spec.applySpec({ rev: 2, sections: { 'shop.shipping': zones(99), 'shop.seller': { legalName: 'Eksempel Drift AS' } } }, { source: 'hub' });
    assert.deepEqual(second.conflicts, ['shop.shipping']);
    assert.equal(shopDb.getSettings().shipping.zones[0].methods[0].price, 79, 'the owner value stays');
    assert.equal(shopDb.getSettings().seller.legalName, 'Eksempel Drift AS', 'other sections still apply');
    assert.deepEqual(spec.report(), { settingsRevApplied: 2, settingsConflicts: ['shop.shipping'], settingsDeferred: ['general', 'social'] });
    const third = spec.applySpec({ rev: 3, sections: { 'shop.shipping': zones(99) }, force: ['shop.shipping'] }, { source: 'hub' });
    assert.deepEqual(third.forced, ['shop.shipping']);
    assert.equal(shopDb.getSettings().shipping.zones[0].methods[0].price, 99);
    const state = JSON.parse(readFileSync(settingsSpecPath(root), 'utf8'));
    assert.deepEqual(state.history.at(-1).forced, ['shop.shipping'], 'the history records the forced overwrite');
    assert.equal(state.editedAt['shop.shipping'], undefined, 'after a forced write the next spec applies again');
    assert.deepEqual(state.conflicts, []);
    const applied = parseEvents(readFileSync(eventsPath(root), 'utf8')).filter((e) => e.type === 'settings.applied');
    assert.deepEqual(applied.map((e) => e.data.rev), [1, 2, 3]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec: the same revision from either source is a no-op; the higher revision wins between seed and hub', () => {
  const root = tempData();
  try {
    const { spec, shopDb } = setup(root);
    assert.equal(spec.applySpec({ rev: 5, sections: { 'shop.seller': { legalName: 'Seed AS' } } }, { source: 'seed' }).status, 'applied');
    assert.equal(spec.applySpec({ rev: 4, sections: { 'shop.seller': { legalName: 'Hub 4 AS' } } }, { source: 'hub' }).status, 'noop', 'hub rev 4 is older than seed rev 5');
    assert.equal(shopDb.getSettings().seller.legalName, 'Seed AS');
    assert.equal(spec.applySpec({ rev: 5, sections: { 'shop.seller': { legalName: 'Again AS' } } }, { source: 'hub' }).status, 'noop', 'the same rev from the other source');
    assert.equal(spec.applySpec({ rev: 6, sections: { 'shop.seller': { legalName: 'Hub 6 AS' } } }, { source: 'hub' }).status, 'applied');
    assert.equal(spec.applySpec({ rev: 5, sections: { 'shop.seller': { legalName: 'Stale seed AS' } } }, { source: 'seed' }).status, 'noop');
    assert.equal(shopDb.getSettings().seller.legalName, 'Hub 6 AS');
    assert.equal(spec.readState().appliedSource, 'hub');
    assert.equal(spec.applySpec({ rev: 'x', sections: {} }).status, 'invalid');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec: a section a registered handler owns is guarded by the same edit map; invalid and storeless sections are left out', () => {
  const root = tempData();
  try {
    const { spec } = setup(root);
    const written = [];
    spec.registerSection('email', { apply: (value) => written.push(value.sender.name) });
    assert.throws(() => spec.registerSection('nonsense', { apply() {} }), /Unknown settings section/);
    const first = spec.applySpec({ rev: 1, sections: { email: { sender: { name: 'Butikken' } }, 'shop.tax': { pricesIncludeTax: 'yes' }, customFields: [{ key: 'farge', label: 'Farge', type: 'text' }] } });
    assert.deepEqual(first.applied, ['email']);
    assert.equal(first.rejected[0].name, 'shop.tax');
    assert.equal(first.rejected[0].errors[0].path, 'sections.shop.tax.pricesIncludeTax');
    assert.deepEqual(first.skipped, [{ name: 'customFields', reason: 'no-store' }]);
    spec.stampEdited('email');
    const second = spec.applySpec({ rev: 2, sections: { email: { sender: { name: 'Ny' } } } });
    assert.deepEqual(second.conflicts, ['email']);
    assert.deepEqual(written, ['Butikken']);
    spec.applySpec({ rev: 3, sections: { email: { sender: { name: 'Tvunget' } } }, force: ['email'] });
    assert.deepEqual(written, ['Butikken', 'Tvunget']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec: the shop settings save stamps only the sections it changed', () => {
  const before = { seller: { legalName: 'A' }, shipping: { zones: [] }, checkout: { buttonText: 'Kjøp' } };
  const after = { seller: { legalName: 'B' }, shipping: { zones: [] }, checkout: { buttonText: 'Kjøp' } };
  assert.deepEqual(changedShopSections(before, after, { seller: {}, shipping: {}, modules: {} }), ['shop.seller']);
  assert.deepEqual(changedShopSections(before, after, { checkout: {} }), []);
});

test('settings spec: the seed setup source reads the setup block and notices a changed file', async () => {
  const root = tempData();
  try {
    const file = path.join(root, 'cms.site.json');
    writeFileSync(file, JSON.stringify({ version: 2, setup: { rev: 3, sections: {} } }));
    const source = createSeedSetupSource({ siteSeedPath: file, env: {}, recheckMs: 0 });
    assert.deepEqual(source.current(), { rev: 3, sections: {} }, 'a lookup before the applier reads');
    assert.deepEqual(source.read(), { setup: { rev: 3, sections: {} }, changed: true }, 'lookups never use up a change');
    assert.equal(source.read().changed, false);
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(file, JSON.stringify({ version: 2, setup: { rev: 4, sections: {} } }));
    const later = new Date(Date.now() + 5000);
    (await import('node:fs')).utimesSync(file, later, later);
    assert.equal(source.current().rev, 4);
    assert.equal(source.current().rev, 4);
    assert.deepEqual(source.read(), { setup: { rev: 4, sections: {} }, changed: true });
    assert.equal(source.read().changed, false);
    const given = createSeedSetupSource({ siteSeed: { setup: { rev: 9 } } });
    assert.equal(given.read().changed, true);
    assert.equal(given.read().changed, false);
    assert.equal(createSeedSetupSource({ siteSeed: { forms: [] } }).current(), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec HTTP: hub pendingSettings apply on a good hub answer; the shop settings PUT makes a conflict; the heartbeat reports both', async () => {
  const seedRoot = (root) => {
    mkdirSync(path.join(root, 'cms'), { recursive: true });
  };
  await withShop(async ({ base, root, hub, admin }) => {
    hub.siteConfig = { name: 'Butikk', features: { users: true, ecommerce: true }, pendingSettings: { rev: 1, sections: { 'shop.seller': { legalName: 'Fra Asoldi AS' }, 'shop.checkout': { buttonText: 'Bestill nå' } } } };
    await fetch(`${base}/config`);
    let settings = (await api(base, admin, 'GET', '/shop/admin/settings')).data;
    assert.equal(settings.seller.legalName, 'Fra Asoldi AS');
    assert.equal(settings.checkout.buttonText, 'Bestill nå');
    // The owner changes the button text.
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/settings', { checkout: { buttonText: 'Kjøp' } })).status, 200);
    hub.siteConfig = { ...hub.siteConfig, pendingSettings: { rev: 2, sections: { 'shop.checkout': { buttonText: 'Bestill igjen' }, 'shop.seller': { legalName: 'Fra Asoldi 2 AS' } } } };
    await fetch(`${base}/config`);
    settings = (await api(base, admin, 'GET', '/shop/admin/settings')).data;
    assert.equal(settings.checkout.buttonText, 'Kjøp', 'the owner edit is kept');
    assert.equal(settings.seller.legalName, 'Fra Asoldi 2 AS');
    let beat;
    for (let i = 0; i < 100 && !beat; i += 1) {
      beat = hub.heartbeats.find((b) => b.settingsRevApplied === 2);
      if (!beat) await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(beat, 'the heartbeat reports the applied revision');
    assert.deepEqual(beat.settingsConflicts, ['shop.checkout']);
    assert.equal(existsSync(siteSettingsPath(root)), false, 'nothing for site-settings in these revisions');
  }, { seed: seedRoot });
});

test('settings spec HTTP: the seed setup applies at boot, and its legacy flags stand in for a hub that never answered', async () => {
  const { bootCms } = await import('./_cms-boot.js');
  const { TEST_ADMIN_PASSWORD } = await import('./_admin.js');
  const root = tempData();
  const cms = await bootCms({ dataPath: root, hubUrl: '', siteSeed: { version: 2, setup: { rev: 5, source: 'hub', sections: { 'shop.seller': { legalName: 'Seed AS' }, legal: { mode: 'generated', returnsDays: 30 } }, legacyFeatures: { blog: true }, catalogType: 'menu' } } });
  try {
    let token;
    for (let i = 0; i < 20 && !token; i += 1) {
      const res = await fetch(`${cms.base}/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }) });
      if (res.ok) token = (await res.json()).token;
      else await new Promise((r) => setTimeout(r, 50));
    }
    const settings = await fetch(`${cms.base}/shop/admin/settings`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    assert.equal(settings.seller.legalName, 'Seed AS');
    assert.equal(JSON.parse(readFileSync(siteSettingsPath(root), 'utf8')).sections.legal.returnsDays, 30);
    const state = JSON.parse(readFileSync(settingsSpecPath(root), 'utf8'));
    assert.deepEqual([state.appliedRev, state.appliedSource], [5, 'seed']);
    const config = await fetch(`${cms.base}/config`).then((r) => r.json());
    assert.equal(config.features.blog, true, 'the seed copy of the legacy flags');
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec: a spec from one process waits for an owner save and its stamp in another, so the owner value stays', async () => {
  const root = tempData();
  try {
    const { spec, shopDb } = setup(root);
    spec.applySpec({ rev: 1, sections: { 'shop.shipping': zones(79) } }, { source: 'hub' });
    const child = spawn(process.execPath, [fileURLToPath(new URL('./_settings-lock-child.js', import.meta.url)), root, '800'], { stdio: 'ignore' });
    const exited = new Promise((r) => child.on('exit', r));
    try {
      const marker = path.join(root, 'child-holds-lock');
      for (let i = 0; i < 400 && !existsSync(marker); i += 1) await new Promise((r) => setTimeout(r, 25));
      assert.ok(existsSync(marker), 'the other process holds the lock');
      const result = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet, lockWaitMs: 15_000 });
      registerBuiltInSections(result, { shopDb, siteSettings: createSiteSettings(root) });
      const applied = result.applySpec({ rev: 2, sections: { 'shop.shipping': zones(99) } }, { source: 'hub' });
      assert.deepEqual(applied.conflicts, ['shop.shipping'], 'the stamp written under the lock is seen');
      assert.equal(shopDb.getSettings().shipping.zones[0].methods[0].price, 55, "the owner's shipping is kept");
      assert.ok(spec.readState().editedAt['shop.shipping']);
    } finally {
      await exited;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec: without the lock (busy too long) a write keeps the stamps another process wrote meanwhile', async () => {
  const { createFileLock } = await import('../server/file-lock.js');
  const { settingsSpecLockPath } = await import('../server/settings-spec.js');
  const root = tempData();
  try {
    // A live holder that never lets go.
    mkdirSync(path.dirname(settingsSpecLockPath(root)), { recursive: true });
    const stuck = createFileLock(settingsSpecLockPath(root), { pid: 9_999_992, alive: () => true });
    assert.equal(stuck.tryAcquire(), true);
    const other = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet, lockWaitMs: 0, lock: { alive: () => true } });
    const spec = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet, lockWaitMs: 0, lock: { alive: () => true } });
    registerBuiltInSections(spec, { shopDb: createShopDb(root), siteSettings: createSiteSettings(root) });
    // While this spec applies, the other process stamps an owner edit.
    spec.registerSection('general', { apply: () => other.stampEdited('social') });
    const result = spec.applySpec({ rev: 1, sections: { general: { siteName: 'Eksempel', currency: 'NOK' } } }, { source: 'seed' });
    assert.deepEqual(result.applied, ['general']);
    const state = spec.readState();
    assert.ok(state.editedAt.social, 'the stamp written meanwhile is kept');
    assert.equal(state.appliedRev, 1);
    stuck.release();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec HTTP: the shop settings save and its stamp run inside one hold of the settings lock', async () => {
  await withShop(async ({ base, admin, cms }) => {
    const calls = [];
    let inside = false;
    const locked = cms.settingsSpec.locked;
    const stamp = cms.settingsSpec.stampEdited;
    cms.settingsSpec.locked = (fn) => locked(() => {
      inside = true;
      try {
        return fn();
      } finally {
        inside = false;
      }
    });
    cms.settingsSpec.stampEdited = (section, options) => {
      calls.push({ section, inside });
      return stamp(section, options);
    };
    const res = await api(base, admin, 'PUT', '/shop/admin/settings', { shipping: zones(65) });
    assert.equal(res.status, 200);
    assert.deepEqual(calls, [{ section: ['shop.shipping'], inside: true }]);
    assert.ok(cms.settingsSpec.readState().editedAt['shop.shipping']);
  });
});

test('settings spec: on a site from before this version, shop settings the owner changed survive the first spec and are reported as conflicts', async () => {
  const { runBootMigrations, readMigrationsLedger } = await import('../server/migrations.js');
  const withMigration = tempData();
  const without = tempData();
  try {
    for (const root of [withMigration, without]) {
      // Before 2.3.0 only the owner's admin saves wrote cms/shop/settings.json (the whole normalized object).
      createShopDb(root).saveSettings({ shipping: zones(55) });
    }
    runBootMigrations({ dataPath: withMigration, version: '2.3.0', log: quiet, now: Date.parse('2026-11-01T10:00:00Z') });
    const entry = readMigrationsLedger(withMigration).applied['2.3.0-settings-owner-edits'];
    assert.equal(entry.status, 'ok');
    assert.equal(entry.changed, 1, 'only shipping differs from the defaults');
    const rev1 = { rev: 1, sections: { 'shop.shipping': zones(99), 'shop.seller': { legalName: 'Fra Asoldi AS' } } };
    const kept = setup(withMigration);
    const result = kept.spec.applySpec(rev1, { source: 'hub' });
    assert.deepEqual(result.conflicts, ['shop.shipping']);
    assert.deepEqual(result.applied, ['shop.seller'], 'a section left at its defaults still applies');
    assert.equal(kept.shopDb.getSettings().shipping.zones[0].methods[0].price, 55, 'the owner shipping price stays');
    assert.deepEqual(kept.spec.report().settingsConflicts, ['shop.shipping']);
    // Negative control: without the migration the same spec overwrites the owner's price.
    const lost = setup(without);
    assert.deepEqual(lost.spec.applySpec(rev1, { source: 'hub' }).conflicts, []);
    assert.equal(lost.shopDb.getSettings().shipping.zones[0].methods[0].price, 99);
  } finally {
    rmSync(withMigration, { recursive: true, force: true });
    rmSync(without, { recursive: true, force: true });
  }
});

test('stampOwnerShopEdits: nothing for default settings or after a spec applied; existing stamps are kept and a second run changes nothing', async () => {
  const { stampOwnerShopEdits } = await import('../server/settings-spec.js');
  const roots = [tempData(), tempData(), tempData()];
  try {
    const [defaults, applied, stamped] = roots;
    assert.deepEqual(stampOwnerShopEdits(defaults), { changed: 0, sections: [] }, 'no settings file');
    createShopDb(defaults).saveSettings({});
    assert.equal(stampOwnerShopEdits(defaults).changed, 0, 'a saved file with the defaults stamps nothing');
    assert.equal(existsSync(settingsSpecPath(defaults)), false, 'and writes nothing');
    // The spec applied first: its own writes cannot be told from the owner's, so nothing is stamped.
    setup(applied).spec.applySpec({ rev: 1, sections: { 'shop.shipping': zones(70) } }, { source: 'seed' });
    assert.equal(stampOwnerShopEdits(applied).skipped, 'spec-applied');
    assert.equal(setup(applied).spec.readState().editedAt['shop.shipping'], undefined);
    // An existing stamp keeps its time; a second run adds nothing.
    createShopDb(stamped).saveSettings({ shipping: zones(55), seller: { legalName: 'Eier AS' } });
    const spec = setup(stamped).spec;
    spec.stampEdited('shop.shipping', { at: Date.parse('2026-10-01T00:00:00Z') });
    const first = stampOwnerShopEdits(stamped, { now: Date.parse('2026-11-01T10:00:00Z') });
    assert.deepEqual(first, { changed: 1, sections: ['shop.seller'] });
    const state = spec.readState();
    assert.equal(state.editedAt['shop.shipping'], '2026-10-01T00:00:00.000Z');
    assert.equal(state.editedAt['shop.seller'], '2026-11-01T10:00:00.000Z');
    assert.equal(stampOwnerShopEdits(stamped).changed, 0);
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec HTTP: an existing shop keeps its owner shipping when the hub sends the first spec at the first start of this version', async () => {
  const { bootCms, fakeHub } = await import('./_cms-boot.js');
  const root = tempData();
  createShopDb(root).saveSettings({ shipping: zones(55) });
  const hub = await fakeHub({ siteKey: 'owner-site', config: { name: 'Butikk', features: { users: true, ecommerce: true }, pendingSettings: { rev: 1, sections: { 'shop.shipping': zones(99), 'shop.seller': { legalName: 'Fra Asoldi AS' } } } } });
  const cms = await bootCms({ dataPath: root, hubUrl: hub.url, siteKey: 'owner-site', adminSecret: 'test-secret' });
  try {
    assert.equal((await fetch(`${cms.base}/config`)).status, 200);
    const settings = createShopDb(root).getSettings();
    assert.equal(settings.shipping.zones[0].methods[0].price, 55, 'the owner shipping price stays');
    assert.equal(settings.seller.legalName, 'Fra Asoldi AS');
    const state = JSON.parse(readFileSync(settingsSpecPath(root), 'utf8'));
    assert.equal(state.appliedRev, 1);
    assert.deepEqual(state.conflicts, ['shop.shipping']);
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec: sections nothing reads yet are kept and applied once a later version registers their store', () => {
  const root = tempData();
  try {
    const fields = [{ key: 'farge', label: 'Farge', type: 'text' }];
    const { spec, siteSettings } = setup(root);
    const first = spec.applySpec({ rev: 1, sections: { customFields: fields, general: { siteName: 'Eksempel', currency: 'NOK' }, 'shop.seller': { legalName: 'Eksempel AS' } } }, { source: 'hub' });
    assert.deepEqual(first.applied, ['shop.seller']);
    assert.deepEqual(first.stored, ['general'], 'site-settings.json only keeps it');
    assert.deepEqual(first.skipped, [{ name: 'customFields', reason: 'no-store' }]);
    assert.deepEqual(first.deferred.sort(), ['customFields', 'general']);
    assert.equal(siteSettings.read().general.siteName, 'Eksempel');
    let state = spec.readState();
    assert.deepEqual(state.deferred.customFields.value, fields);
    assert.equal(state.deferred.customFields.rev, 1);
    assert.deepEqual(state.history.at(-1).stored, ['general']);
    assert.deepEqual(spec.report().settingsDeferred, ['customFields', 'general']);
    assert.deepEqual(spec.applyDeferred(), { applied: [], conflicts: [], rejected: [], waiting: ['customFields', 'general'] }, 'nothing to do while no store exists');
    // A later version: custom fields and general settings have stores of their own.
    const later = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet });
    registerBuiltInSections(later, { shopDb: createShopDb(root), siteSettings });
    const received = [];
    later.registerSection('customFields', { apply: (value) => received.push(['customFields', value]) });
    later.registerSection('general', { apply: (value) => received.push(['general', value]) });
    const replay = later.applyDeferred();
    assert.deepEqual(replay.applied.sort(), ['customFields', 'general']);
    assert.deepEqual(replay.waiting, []);
    assert.deepEqual(received.find(([name]) => name === 'customFields')[1], fields, 'the kept value reaches the new store');
    state = later.readState();
    assert.deepEqual(state.deferred, {});
    assert.equal(state.history.at(-1).source, 'deferred');
    assert.equal(state.appliedRev, 1, 'the applied revision does not change');
    assert.deepEqual(later.applyDeferred().applied, [], 'a second run applies nothing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings spec: a kept section follows the edit map when it is applied later, and a newer revision replaces or clears it', () => {
  const root = tempData();
  try {
    const { spec } = setup(root);
    spec.applySpec({ rev: 1, sections: { customFields: [{ key: 'a', label: 'A', type: 'text' }], blog: { categories: ['Nytt'] } } }, { source: 'hub' });
    spec.applySpec({ rev: 2, sections: { customFields: [{ key: 'b', label: 'B', type: 'text' }], blog: null } }, { source: 'hub' });
    let state = spec.readState();
    assert.deepEqual(state.deferred.customFields.value, [{ key: 'b', label: 'B', type: 'text' }], 'the newer revision replaces the kept value');
    assert.equal(state.deferred.customFields.rev, 2);
    assert.equal(state.deferred.blog, undefined, 'a removed section is no longer kept');
    // The owner edits custom fields in the version that adds their store, before the kept value is applied.
    const later = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet });
    const received = [];
    later.registerSection('customFields', { apply: (value) => received.push(value) });
    later.stampEdited('customFields');
    const replay = later.applyDeferred();
    assert.deepEqual(replay.conflicts, ['customFields']);
    assert.deepEqual(received, [], 'the owner edit wins');
    state = later.readState();
    assert.deepEqual(state.deferred, {}, 'the row is settled');
    assert.ok(state.conflicts.includes('customFields'), 'the heartbeat reports the conflict');
    // A forced section is applied even over an owner edit.
    spec.applySpec({ rev: 3, sections: { blog: { categories: ['Tvunget'] } }, force: ['blog'] }, { source: 'hub' });
    const forcedLater = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet });
    const blog = [];
    forcedLater.registerSection('blog', { apply: (value) => blog.push(value) });
    forcedLater.stampEdited('blog');
    assert.deepEqual(forcedLater.applyDeferred().applied, ['blog']);
    assert.deepEqual(blog, [{ categories: ['Tvunget'] }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
