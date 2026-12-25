import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSettingsSpec, createSiteSettings } from '../server/settings-spec.js';
import { createGeneralSettings } from '../server/settings-store.js';

const quiet = { warn() {}, log() {} };
const NOW = Date.parse('2026-12-01T10:00:00Z');
const SEED = { siteName: 'Eksempel Verksted', contactEmail: 'post@example.invalid', phone: '+4700000000', currency: 'NOK', languages: ['nb', 'en'], adminAccent: '#b00020' };

/**
 * The general store over a temp data folder, as the route builds it. `interleave(hook)` makes the next
 * save run `hook` after it has taken the settings lock and before it reads the stored values: the write
 * another process would make in that window. Only the lock orders two saves, so that is where a stale
 * read would show.
 */
function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-general-save-'));
  const siteSettings = createSiteSettings(root);
  const settingsSpec = createSettingsSpec({ dataPath: root, log: quiet });
  let pending = null;
  const locked = settingsSpec.locked;
  settingsSpec.locked = (fn) => locked(() => {
    const hook = pending;
    pending = null;
    hook?.();
    return fn();
  });
  const general = createGeneralSettings({ siteSettings, settingsSpec, clock: () => NOW });
  return {
    siteSettings,
    settingsSpec,
    general,
    interleave: (hook) => {
      pending = hook;
    },
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('GS-1 two saves of different fields on the same rev: the second is refused and the first one stays', () => {
  const s = setup();
  try {
    s.general.write(SEED);
    const rev = s.general.read().rev;
    const phone = s.general.write({ phone: '+4711111111' }, rev);
    assert.equal(phone.status, 200);
    const name = s.general.write({ siteName: 'Annet' }, rev);
    assert.equal(name.status, 409);
    assert.deepEqual(Object.keys(name.body).sort(), ['message', 'rev', 'values']);
    assert.equal(name.body.values.phone, '+4711111111', 'the 409 shows the saved phone');
    assert.equal(name.body.values.siteName, SEED.siteName, 'the refused name is not stored');
    assert.equal(name.body.rev, phone.body.rev);
    assert.deepEqual(s.general.read().values, phone.body.values);
  } finally {
    s.done();
  }
});

test('GS-2 a save whose rev goes stale while it holds the lock is refused, and the other save stays', () => {
  const s = setup();
  try {
    s.general.write(SEED);
    const rev = s.general.read().rev;
    s.interleave(() => s.siteSettings.write('general', { ...SEED, phone: '+4722222222' }));
    const late = s.general.write({ siteName: 'Annet' }, rev);
    assert.equal(late.status, 409, 'the other save landed first, so the rev the page read is stale');
    assert.equal(late.body.values.phone, '+4722222222');
    assert.equal(late.body.values.siteName, SEED.siteName);
    assert.equal(s.general.read().values.siteName, SEED.siteName);
  } finally {
    s.done();
  }
});

test('GS-3 a save without a rev changes only the fields it sends and keeps the others as stored now', () => {
  const s = setup();
  try {
    s.general.write(SEED);
    const opened = s.general.read();
    assert.equal(s.general.write({ phone: '+4733333333' }, opened.rev).status, 200);
    const noRev = s.general.write({ siteName: 'Annet' });
    assert.equal(noRev.status, 200);
    assert.equal(noRev.body.values.siteName, 'Annet');
    assert.equal(noRev.body.values.phone, '+4733333333', 'the phone is the stored one, not the one the page opened with');
    assert.deepEqual(noRev.body.values, { ...SEED, siteName: 'Annet', phone: '+4733333333' });
    assert.equal(noRev.body.rev, s.general.read().rev);
  } finally {
    s.done();
  }
});

test('GS-4 a save without a rev merges the values read inside the lock, not the ones read before it', () => {
  const s = setup();
  try {
    s.general.write(SEED);
    s.interleave(() => s.siteSettings.write('general', { ...SEED, phone: '+4744444444', contactEmail: 'ny@example.invalid' }));
    const noRev = s.general.write({ siteName: 'Annet' });
    assert.equal(noRev.status, 200);
    assert.equal(noRev.body.values.phone, '+4744444444', 'the other save made inside the lock is kept');
    assert.equal(noRev.body.values.contactEmail, 'ny@example.invalid');
    assert.equal(noRev.body.values.siteName, 'Annet');
  } finally {
    s.done();
  }
});

test('GS-5 validation reads only the input: stored values never change what a save is refused for', () => {
  const s = setup();
  try {
    // Stored values that would fail validation if it read them.
    s.siteSettings.write('general', { ...SEED, adminAccent: '#ffff00', contactEmail: 'ikke-en-epost' });
    const badEmail = s.general.write({ contactEmail: 'ikke-en-epost' });
    assert.equal(badEmail.status, 400);
    assert.equal(badEmail.body.errors.contactEmail, 'email');
    const lowContrast = s.general.write({ adminAccent: '#ffff00' });
    assert.equal(lowContrast.status, 400);
    assert.equal(lowContrast.body.errors.adminAccent, 'accentContrast');
    assert.equal(s.settingsSpec.readState().editedAt.general, undefined, 'a refused save does not stamp the section as edited');
    const other = s.general.write({ siteName: 'Annet' });
    assert.equal(other.status, 200, 'the stored email and accent do not block a save that does not send them');
    assert.equal(other.body.values.contactEmail, 'ikke-en-epost', 'an unsent field keeps its stored value');
    assert.equal(other.body.values.adminAccent, '#ffff00');
  } finally {
    s.done();
  }
});

test('GS-6 a field sent as null or an empty string is cleared and the other fields stay', () => {
  const s = setup();
  try {
    s.general.write(SEED);
    const rev = s.general.read().rev;
    const cleared = s.general.write({ phone: null, contactEmail: '' }, rev);
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.values.phone, '');
    assert.equal(cleared.body.values.contactEmail, '');
    assert.equal(cleared.body.values.siteName, SEED.siteName);
    assert.deepEqual(cleared.body.values.languages, SEED.languages);
    assert.equal(cleared.body.values.adminAccent, SEED.adminAccent);
    assert.notEqual(cleared.body.rev, rev);
    const again = s.general.write({ siteName: '', languages: null, adminAccent: null }, cleared.body.rev);
    assert.equal(again.status, 200);
    assert.deepEqual(again.body.values, { siteName: '', contactEmail: '', phone: '', languages: [], currency: 'NOK', adminAccent: '' });
    assert.deepEqual(s.general.read().values, again.body.values);
  } finally {
    s.done();
  }
});
