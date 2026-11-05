import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyEmailSpec, defaultEmailSettings, emailSettingsPath, readEmailSettings, registerEmailSection } from '../server/email/settings.js';
import { createSettingsSpec } from '../server/settings-spec.js';
import { createFeatureStore, migrateFeatureToggles, readFeatureState } from '../server/feature-store.js';
import { featureRegistry, FEATURE_NODES } from '../server/features.js';

const quiet = { warn() {}, log() {}, error() {} };
const tier3 = { features: { users: true, ecommerce: true, emailMarketing: true, blog: true }, websitePlan: 'tier-3-ecommerce' };

/** A synthetic spec: one reminder right after, one after two weeks, no discount, instant notice of started checkouts, win-back on. */
const SPEC_EMAIL = {
  rev: 2,
  sender: { name: 'Eksempelbutikken', replyTo: 'post@example.com' },
  identity: { legalName: 'Eksempel AS', orgNumber: '999999999', address: 'Gate 1, 0150 Oslo', email: 'post@example.com' },
  recovery: { enabled: true, steps: [{ delayMinutes: 60 }, { delayMinutes: 20160 }], discount: null },
  ownerNotifications: { checkoutStarted: 'instant' },
  winback: { enabled: true, afterDays: 90 },
  reviewRequest: { enabled: true },
  evidence: { 'recovery.steps': 'Kunden ba om en påminnelse rett etter og en etter to uker.' },
  features: { 'email.automations.winback': true, 'email.notifications.checkoutStarted': true },
};

function site({ existing = true } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-email-spec-'));
  if (existing) {
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'orders.json'), '[]');
  }
  migrateFeatureToggles(root);
  const spec = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet });
  const features = createFeatureStore({ dataPath: root, onClientEdit: (s) => spec.stampEdited(s) });
  registerEmailSection(spec, { dataPath: root, featureStore: features, getConfig: () => tier3 });
  return { root, spec, features };
}

test('email spec: applying the section gives the reminder steps, the owner notice and the email toggles', () => {
  const { root, spec, features } = site();
  try {
    const result = spec.applySpec({ rev: 4, sections: { email: SPEC_EMAIL } }, { source: 'hub' });
    assert.deepEqual(result.stored, ['email'], 'nothing sends from the settings yet, so the section is stored, not applied');
    assert.deepEqual(result.applied, []);
    assert.deepEqual(spec.report().settingsDeferred, ['email']);
    const settings = readEmailSettings(root);
    assert.deepEqual(settings.recovery.steps.map((s) => s.delayMinutes), [60, 20160]);
    assert.deepEqual(settings.recovery.steps.map((s) => s.discount), [null, null]);
    assert.equal(settings.ownerNotifications.checkoutStarted, 'instant');
    assert.equal(settings.winback.enabled, true);
    assert.equal(settings.sender.name, 'Eksempelbutikken');
    assert.equal(settings.identity.orgNumber, '999999999');
    assert.equal(settings.meta.specRev, 2);
    const toggles = readFeatureState(root).enabled;
    assert.equal(toggles['email.automations.winback'], true, 'the spec turns win-back on for this site');
    assert.equal(toggles['email.notifications.checkoutStarted'], true);
    assert.equal(toggles['email.automations.welcome'], false, 'untouched keys keep the existing-site default');
    const { resolved } = features.resolve(tier3);
    assert.ok(resolved.effective.has('email.automations.winback'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('email spec: re-applying the same revision changes nothing', () => {
  const { root, spec } = site();
  try {
    spec.applySpec({ rev: 1, sections: { email: SPEC_EMAIL } });
    const before = readFileSync(emailSettingsPath(root), 'utf8');
    assert.equal(spec.applySpec({ rev: 1, sections: { email: { ...SPEC_EMAIL, winback: { enabled: false } } } }).status, 'noop');
    assert.equal(readFileSync(emailSettingsPath(root), 'utf8'), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('email spec: a recovery section the owner edited is not overwritten; the rest applies; forcing the email section overwrites it', () => {
  const { root, spec } = site();
  try {
    spec.applySpec({ rev: 1, sections: { email: { recovery: { steps: [{ delayMinutes: 60 }, { delayMinutes: 1440 }] } } } });
    spec.stampEdited('email.recovery');
    const second = spec.applySpec({ rev: 2, sections: { email: SPEC_EMAIL } });
    assert.deepEqual(second.conflicts, ['email.recovery']);
    let settings = readEmailSettings(root, { editedAt: spec.readState().editedAt });
    assert.deepEqual(settings.recovery.steps.map((s) => s.delayMinutes), [60, 1440], 'the owner steps stay');
    assert.equal(settings.ownerNotifications.checkoutStarted, 'instant', 'other parts still apply');
    assert.ok(settings.meta.editedAt.recovery, 'meta.editedAt reads through the one edit map');
    assert.equal(settings.meta.editedAt.sender, '');
    const third = spec.applySpec({ rev: 3, sections: { email: SPEC_EMAIL }, force: ['email'] });
    assert.ok(third.forced.includes('email.recovery'));
    settings = readEmailSettings(root);
    assert.deepEqual(settings.recovery.steps.map((s) => s.delayMinutes), [60, 20160]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('email spec: an owner toggle of an email key keeps the spec toggles away from it', async () => {
  const { root, spec, features } = site();
  try {
    const result = features.put({ rev: 1, set: { 'email.automations.winback': false } }, { config: tier3, actor: { username: 'eier' } });
    assert.equal(result.status, 200);
    spec.applySpec({ rev: 1, sections: { email: SPEC_EMAIL } });
    assert.equal(readFeatureState(root).enabled['email.automations.winback'], false, 'the owner choice stays');
    assert.ok(spec.readState().conflicts.includes('email.features'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('email spec: invalid sections are refused with exact paths; the registry keeps welcome on by default and off for existing sites', () => {
  const { root, spec } = site();
  try {
    const bad = spec.applySpec({ rev: 1, sections: { email: { recovery: { steps: [{ delayMinutes: 600 }, { delayMinutes: 60 }] }, features: { 'shop.discounts': true } } } });
    assert.deepEqual(bad.applied, []);
    const paths = bad.rejected[0].errors.map((e) => e.path);
    assert.ok(paths.includes('sections.email.recovery.steps[1].delayMinutes'));
    assert.ok(paths.includes('sections.email.features.shop.discounts'));
    const welcome = FEATURE_NODES.find((n) => n.key === 'email.automations.welcome');
    assert.equal(welcome.default, true, 'the registry default (new sites)');
    assert.equal(readFeatureState(root).enabled['email.automations.welcome'], false, 'existing sites keep it off');
    const fresh = site({ existing: false });
    try {
      assert.equal(readFeatureState(fresh.root).enabled['email.automations.welcome'], undefined);
    } finally {
      rmSync(fresh.root, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('email settings: defaults never start automatic email; applyEmailSpec skips the parts it is told to', () => {
  const defaults = defaultEmailSettings({ siteName: 'Butikk' });
  assert.equal(defaults.welcome.enabled, false);
  assert.equal(defaults.winback.enabled, false);
  assert.equal(defaults.ownerNotifications.checkoutStarted, 'off');
  assert.deepEqual(defaults.recovery.steps.map((s) => s.delayMinutes), [60, 1440]);
  const { next, applied, skipped } = applyEmailSpec(defaults, SPEC_EMAIL, { skip: new Set(['winback']) });
  assert.ok(applied.includes('recovery') && skipped.includes('winback'));
  assert.equal(next.winback.enabled, false);
});

test('a forced store-only revision is not replayed over what the owner changed after it, once the section starts applying', () => {
  const { root, spec } = site();
  try {
    const result = spec.applySpec({ rev: 1, sections: { email: { ...SPEC_EMAIL, rev: 1, recovery: { enabled: true, steps: [{ delayMinutes: 60 }] } } }, force: ['email'] }, { source: 'hub' });
    assert.deepEqual(result.stored, ['email']);
    // The owner edits the recovery steps (PUT /email/settings does this) and the edit is stamped.
    const settings = readEmailSettings(root);
    settings.recovery.steps = [{ delayMinutes: 240, discount: null }];
    writeFileSync(emailSettingsPath(root), JSON.stringify(settings));
    spec.stampEdited('email.recovery');
    // The version that reads the store flips the flag: a fresh spec registers the same section as applying.
    const later = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet });
    registerEmailSection({ ...later, registerSection: (name, handler) => later.registerSection(name, { ...handler, storeOnly: false }) }, { dataPath: root, getConfig: () => tier3 });
    const replay = later.applyDeferred();
    assert.deepEqual(replay.applied, ['email']);
    assert.deepEqual(replay.conflicts, ['email.recovery'], 'the edited part is reported as a conflict, not overwritten');
    assert.deepEqual(readEmailSettings(root).recovery.steps.map((s) => s.delayMinutes), [240], 'the owner value survives the replay');
    assert.ok(later.readState().editedAt['email.recovery'], 'the owner edit stamp is kept');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
