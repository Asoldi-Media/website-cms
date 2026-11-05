import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSettingsSpec, createSiteSettings, registerBuiltInSections, sectionHash, settingsSpecPath } from '../server/settings-spec.js';
import { createShopMode, shopModePath } from '../server/shop-mode.js';
import { createShopDb } from '../server/shop/db.js';
import { featureRegistry } from '../server/features.js';
import { withSite } from './_orders-helpers.js';
import { api } from './_shop-harness.js';

const quiet = { warn() {}, log() {}, error() {} };
const zones = (price) => ({ zones: [{ id: 'no', name: 'Norge', countries: ['NO'], methods: [{ id: 'post', type: 'flat', name: 'Post', price }] }] });

function site(root) {
  const shopDb = createShopDb(root);
  const spec = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet });
  const shopMode = createShopMode({ dataPath: root });
  registerBuiltInSections(spec, { shopDb, siteSettings: createSiteSettings(root), shopMode });
  return { shopDb, spec, shopMode };
}

/** A 2.2 admin save: the shop settings file changes and nothing is stamped (2.2 knows no edit map). */
function saveLike22(shopDb, patch) {
  shopDb.saveSettings(patch);
}

test('RL-1 2.3 applies the setup, 2.2 code saves the seller, then 2.3 receives rev 2: the seller is not overwritten and shop-mode.json still says closed', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-rollback-'));
  try {
    const { shopDb, spec } = site(root);
    const first = spec.applySpec({ rev: 1, sections: { 'shop.seller': { legalName: 'Fra Oppsett AS' }, 'shop.shipping': zones(79), 'shop.mode': { mode: 'closed' } } }, { source: 'seed' });
    assert.deepEqual(first.applied, ['shop.seller', 'shop.shipping', 'shop.mode']);
    assert.equal(JSON.parse(readFileSync(shopModePath(root), 'utf8')).mode, 'closed');
    // The rolled back version's admin saves the seller; the mode file is not its business.
    saveLike22(shopDb, { seller: { legalName: 'Eier Endret AS', city: 'Eksempelby' } });
    assert.deepEqual(spec.readState().editedAt, {}, 'no stamp: the old code does not know the edit map');
    // Back on 2.3 (a new process), rev 2 names the seller and the shipping.
    const again = site(root);
    const second = again.spec.applySpec({ rev: 2, sections: { 'shop.seller': { legalName: 'Fra Rev 2 AS' }, 'shop.shipping': zones(99) } }, { source: 'hub' });
    assert.deepEqual(second.conflicts, ['shop.seller'], 'the value changed since the spec wrote it');
    assert.deepEqual(second.applied, ['shop.shipping'], 'the shipping nobody touched follows the spec');
    assert.equal(again.shopDb.getSettings().seller.legalName, 'Eier Endret AS');
    assert.equal(again.shopDb.getSettings().shipping.zones[0].methods[0].price, 99);
    assert.equal(JSON.parse(readFileSync(shopModePath(root), 'utf8')).mode, 'closed', 'shop-mode.json is closed');
    assert.deepEqual(again.shopMode.resolve(), { mode: 'closed', source: 'file' });
    assert.deepEqual(again.spec.report().settingsConflicts, ['shop.seller']);
    // The conflict goes on being a conflict: the drift is still there, a third revision does not take the section either.
    const third = again.spec.applySpec({ rev: 3, sections: { 'shop.seller': { legalName: 'Fra Rev 3 AS' } } }, { source: 'hub' });
    assert.deepEqual(third.conflicts, ['shop.seller']);
    // Only a spec that forces the section takes it back.
    const forced = again.spec.applySpec({ rev: 4, sections: { 'shop.seller': { legalName: 'Tvunget AS' } }, force: ['shop.seller'] }, { source: 'hub' });
    assert.deepEqual(forced.forced, ['shop.seller']);
    assert.equal(again.shopDb.getSettings().seller.legalName, 'Tvunget AS');
    const fifth = again.spec.applySpec({ rev: 5, sections: { 'shop.seller': { legalName: 'Rev 5 AS' } } }, { source: 'hub' });
    assert.deepEqual(fifth.applied, ['shop.seller'], 'after the forced write the section follows the spec again');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RL-2 control: the same story without the ledger\'s hashes overwrites the seller (the hash is what protects it)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-rollback-'));
  try {
    const { shopDb, spec } = site(root);
    spec.applySpec({ rev: 1, sections: { 'shop.seller': { legalName: 'Fra Oppsett AS' } } }, { source: 'seed' });
    saveLike22(shopDb, { seller: { legalName: 'Eier Endret AS' } });
    // A ledger as the version before this one wrote it: revisions and edit times, no per-section hashes.
    const file = settingsSpecPath(root);
    const state = JSON.parse(readFileSync(file, 'utf8'));
    delete state.sections;
    writeFileSync(file, JSON.stringify(state));
    const result = site(root).spec.applySpec({ rev: 2, sections: { 'shop.seller': { legalName: 'Fra Rev 2 AS' } } }, { source: 'hub' });
    assert.deepEqual(result.applied, ['shop.seller']);
    assert.equal(createShopDb(root).getSettings().seller.legalName, 'Fra Rev 2 AS');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RL-3 the ledger records, per section, the revision and the hash of the value written; key order never counts as a change', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-rollback-'));
  try {
    const { shopDb, spec } = site(root);
    spec.applySpec({ rev: 3, sections: { 'shop.seller': { legalName: 'A AS', city: 'By' } } }, { source: 'hub' });
    const recorded = spec.readState().sections['shop.seller'];
    assert.equal(recorded.appliedRev, 3);
    assert.equal(recorded.appliedHash, sectionHash(shopDb.getSettings().seller));
    assert.equal(sectionHash({ a: 1, b: { c: 2, d: 3 } }), sectionHash({ b: { d: 3, c: 2 }, a: 1 }));
    assert.notEqual(sectionHash({ a: 1 }), sectionHash({ a: 2 }));
    // A save of the same value (a 2.2 admin pressing save without a change) is no edit.
    saveLike22(shopDb, { seller: shopDb.getSettings().seller });
    assert.deepEqual(spec.applySpec({ rev: 4, sections: { 'shop.seller': { legalName: 'B AS' } } }, { source: 'hub' }).applied, ['shop.seller']);
    // A section applied by a handler that cannot read its value is tracked by the edit map only.
    spec.registerSection('blog', { storeOnly: true, apply: () => {} });
    spec.applySpec({ rev: 5, sections: { blog: { defaultAuthor: 'X' } } }, { source: 'hub' });
    assert.equal(spec.readState().sections.blog.appliedHash, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RL-4 over HTTP: the owner\'s shipping edit from 2.2 survives a hub spec after a restart, the seed\'s mode survives with it', async () => {
  const seed = { version: 2, setup: { rev: 1, tier: 'tier-3-ecommerce', sections: { 'shop.shipping': zones(79), 'shop.mode': { mode: 'closed' } } } };
  await withSite(async ({ base, admin, cms, root: dir }) => {
    // Rolled back and forward again: the file of the old version's save is in place before this boot's spec comes.
    const settings = (await api(base, admin, 'GET', '/shop/admin/settings')).data;
    assert.equal(settings.shipping.zones[0].methods[0].price, 55, 'the old version\'s save is what the shop has');
    const result = cms.settingsSpec.applySpec({ rev: 2, sections: { 'shop.shipping': zones(99), 'shop.mode': { mode: 'sell' } } }, { source: 'hub' });
    assert.deepEqual(result.conflicts, ['shop.shipping']);
    assert.deepEqual(result.applied, ['shop.mode']);
    assert.equal((await api(base, admin, 'GET', '/shop/admin/settings')).data.shipping.zones[0].methods[0].price, 55);
    assert.equal(JSON.parse(readFileSync(shopModePath(dir), 'utf8')).mode, 'sell');
  }, {
    siteSeed: seed,
    // The data folder as 2.3 left it after the seed: the ledger with its hashes, then a 2.2 save of the shipping.
    seed: (dir) => {
      const shopDb = createShopDb(dir);
      const spec = createSettingsSpec({ dataPath: dir, registry: featureRegistry(), log: quiet });
      registerBuiltInSections(spec, { shopDb, siteSettings: createSiteSettings(dir), shopMode: createShopMode({ dataPath: dir }) });
      spec.applySpec(seed.setup, { source: 'seed' });
      saveLike22(shopDb, { shipping: zones(55) });
    },
  });
});
