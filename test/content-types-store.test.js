import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BUILT_IN_CONTENT_TYPES, contentTypesPath, createContentTypesStore } from '../server/content-types-store.js';
import { createSettingsSpec, createSiteSettings, registerBuiltInSections } from '../server/settings-spec.js';
import { createEventBus } from '../server/events.js';
import { createShopDb } from '../server/shop/db.js';
import { featureRegistry } from '../server/features.js';

const quiet = { warn() {}, log() {}, error() {} };
const tempData = () => mkdtempSync(path.join(tmpdir(), 'asoldi-ctypes-'));

const EVENTS_TYPE = { key: 'happenings', label: { nb: 'Arrangementer' }, fields: [{ key: 'title', label: 'Tittel', type: 'text' }, { key: 'when', label: 'Dato', type: 'date' }], public: true, enabled: false };

function setup(root) {
  const events = createEventBus({ dataPath: root, log: quiet, autoDispatch: false });
  const spec = createSettingsSpec({ dataPath: root, events, registry: featureRegistry(), log: quiet });
  const stamped = [];
  const contentTypes = createContentTypesStore({ dataPath: root, onClientEdit: (section) => { stamped.push(section); spec.stampEdited(section); } });
  registerBuiltInSections(spec, { shopDb: createShopDb(root), siteSettings: createSiteSettings(root), contentTypes });
  return { spec, contentTypes, stamped };
}

test('content types: a site with no file has every built-in type on and nothing stored', () => {
  const root = tempData();
  try {
    const store = createContentTypesStore({ dataPath: root });
    for (const key of BUILT_IN_CONTENT_TYPES) assert.equal(store.isEnabled(key), true, key);
    assert.equal(store.isEnabled('somethingNew'), true);
    assert.deepEqual(store.disabled(), []);
    assert.equal(existsSync(contentTypesPath(root)), false, 'reading writes nothing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('content types: the owner switches a type off; the flag survives a restart and wins over the spec until a forced spec', () => {
  const root = tempData();
  try {
    const { spec, contentTypes, stamped } = setup(root);
    contentTypes.setEnabled('faq', false);
    assert.deepEqual(stamped, ['contentTypes'], 'an owner change stamps the section as edited');
    assert.equal(createContentTypesStore({ dataPath: root }).isEnabled('faq'), false, 'a new store reads the same file');
    assert.deepEqual(createContentTypesStore({ dataPath: root }).disabled(), ['faq']);
    // The spec's section is a conflict now, so it does not overwrite the owner's choice.
    const second = spec.applySpec({ rev: 1, sections: { contentTypes: [{ ...EVENTS_TYPE, enabled: true }] } });
    assert.deepEqual(second.conflicts, ['contentTypes']);
    assert.equal(contentTypes.types().happenings, undefined);
    // A forced spec clears the owner flags of the types it lists and stores them.
    const forced = spec.applySpec({ rev: 2, sections: { contentTypes: [{ ...EVENTS_TYPE, enabled: true }, { key: 'faq', label: { nb: 'Sporsmal' }, fields: [{ key: 'q', label: 'Q', type: 'text' }] }] }, force: ['contentTypes'] });
    assert.deepEqual(forced.stored, ['contentTypes']);
    assert.equal(contentTypes.isEnabled('faq'), true, 'the forced spec cleared the owner flag');
    assert.equal(contentTypes.isEnabled('happenings'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('content types: the contentTypes section is stored with its enabled flag and kept as deferred; a type the spec drops stays', () => {
  const root = tempData();
  try {
    const { spec, contentTypes } = setup(root);
    const first = spec.applySpec({ rev: 1, sections: { contentTypes: [EVENTS_TYPE] } });
    assert.deepEqual(first.skipped, [], 'a store exists, so the section is not skipped as having no store');
    assert.deepEqual(first.stored, ['contentTypes']);
    assert.deepEqual(first.applied, []);
    assert.deepEqual(first.deferred, ['contentTypes']);
    assert.equal(contentTypes.types().happenings.enabled, false, 'the spec flag is stored');
    assert.equal(contentTypes.isEnabled('happenings'), false);
    assert.deepEqual(contentTypes.disabled(), ['happenings']);
    spec.applySpec({ rev: 2, sections: { contentTypes: [{ key: 'camps', label: { nb: 'Leirer' }, fields: [{ key: 'title', label: 'Tittel', type: 'text' }] }] } });
    assert.deepEqual(Object.keys(contentTypes.types()).sort(), ['camps', 'happenings'], 'a type the spec no longer lists is kept');
    assert.equal(contentTypes.isEnabled('camps'), true, 'a type without a flag is on');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('content types: without the store the section has no store (negative control)', () => {
  const root = tempData();
  try {
    const events = createEventBus({ dataPath: root, log: quiet, autoDispatch: false });
    const spec = createSettingsSpec({ dataPath: root, events, registry: featureRegistry(), log: quiet });
    registerBuiltInSections(spec, { shopDb: createShopDb(root), siteSettings: createSiteSettings(root) });
    const result = spec.applySpec({ rev: 1, sections: { contentTypes: [EVENTS_TYPE] } });
    assert.deepEqual(result.skipped, [{ name: 'contentTypes', reason: 'no-store' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('content types: setEnabled needs a key and a boolean', () => {
  const root = tempData();
  try {
    const store = createContentTypesStore({ dataPath: root });
    assert.throws(() => store.setEnabled('', true));
    assert.throws(() => store.setEnabled('faq', 'yes'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
