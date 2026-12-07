// siteHadData decides whether a site existed before this version. Visit files, files the site made
// in cms/private and a ledger run by an earlier version count; CMS bookkeeping and a new site's
// own first start do not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { firstRunToggles, migrateFeatureToggles, readFeatureState, siteHadData } from '../server/feature-store.js';
import { MIGRATIONS, migrationsLedgerPath, runMigrations } from '../server/migrations.js';
import { migration as darkDefaults } from '../server/migrations/2.4.0-dark-defaults.js';

const NOW = Date.parse('2026-06-01T00:00:00.000Z');
const quiet = { warn() {}, error() {}, log() {} };
const PINNED = ['changeRequests', 'site.legalPages', 'site.consent', 'email.automations.backInStock', 'seo.productFeed'];

function tempRoot() {
  return mkdtempSync(path.join(tmpdir(), 'site-had-data-'));
}

function put(root, rel, text) {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function putLedger(root, runs) {
  mkdirSync(path.dirname(migrationsLedgerPath(root)), { recursive: true });
  writeFileSync(migrationsLedgerPath(root), JSON.stringify({ v: 1, applied: {}, runs }));
}

function featuresFile(root) {
  return path.join(root, 'cms', 'features.json');
}

function ctxFor(root) {
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  return {
    dataPath: root,
    cmsDir: path.join(root, 'cms'),
    now: NOW,
    log: quiet,
    readJson(rel, fallback) {
      const file = path.join(root, 'cms', rel);
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
    },
    writeJson(rel, value) {
      put(root, path.join('cms', rel), JSON.stringify(value));
    },
  };
}

function withRoot(fn) {
  const root = tempRoot();
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('visit day files alone make a site an existing one', () => {
  withRoot((root) => {
    put(root, 'cms/analytics-events/2026-05-30.jsonl', '{"type":"pageview","path":"/"}\n');
    assert.equal(siteHadData(root, { version: '2.4.0' }), true);
  });
});

test('an empty visit folder does not count', () => {
  withRoot((root) => {
    mkdirSync(path.join(root, 'cms', 'analytics-events'), { recursive: true });
    assert.equal(siteHadData(root, { version: '2.4.0' }), false);
  });
});

test('a ledger run by an earlier version makes a site an existing one', () => {
  withRoot((root) => {
    putLedger(root, [{ at: '2026-05-01T10:00:00.000Z', version: '2.3.0', backup: null, ran: [], failed: null }]);
    assert.equal(siteHadData(root, { version: '2.4.0' }), true);
  });
});

test('a ledger run by the running version, a later version or a restore does not count', () => {
  withRoot((root) => {
    putLedger(root, [
      { at: '2026-05-01T10:00:00.000Z', version: '2.4.0', ran: [], failed: null },
      { at: '2026-05-02T10:00:00.000Z', version: '2.5.0', ran: [], failed: null },
      { at: '2026-05-03T10:00:00.000Z', action: 'restore', backupId: 'x', status: 'ok' },
    ]);
    assert.equal(siteHadData(root, { version: '2.4.0' }), false);
  });
});

test('state files and secrets alone do not count: they exist on a new site after its first start', () => {
  withRoot((root) => {
    put(root, 'cms/private/state/scheduler-state.json', '{}');
    put(root, 'cms/private/state/events.jsonl', '');
    put(root, 'cms/private/secrets/secrets.json', '{}');
    put(root, 'cms/private/analytics-day-salt.json', '{"day":"2026-06-01","value":"x"}');
    put(root, 'cms/features.json', '{}');
    put(root, 'cms/backups/2026-06-01T00-00-00-000Z-pre-2.4.0-migrations/products.json', '[]');
    assert.equal(siteHadData(root, { version: '2.4.0' }), false);
  });
});

test('a file the site made in cms/private counts: change requests, a download file, an archived test order', () => {
  for (const name of ['change-requests-outbox.json', '1717200000000-a1b2c3d4.pdf', 'test-archive-2026-05-01T10-00-00-000Z.json']) {
    withRoot((root) => {
      put(root, `cms/private/${name}`, 'x');
      assert.equal(siteHadData(root, { version: '2.4.0' }), true, name);
    });
  }
});

test('a temp file or a dot file in cms/private does not count', () => {
  withRoot((root) => {
    put(root, 'cms/private/capi-log.json.tmp-4242-1', '{}');
    put(root, 'cms/private/.keep', '');
    assert.equal(siteHadData(root, { version: '2.4.0' }), false);
  });
});

test('data in cms/ and cms/shop/ still counts, and the files that are not site data still do not', () => {
  withRoot((root) => {
    put(root, 'cms/dev-hub-config.json', '{}');
    put(root, 'cms/site-settings.json', '{}');
    assert.equal(siteHadData(root, { version: '2.4.0' }), false);
    put(root, 'cms/shop/orders.json', '[]');
    assert.equal(siteHadData(root, { version: '2.4.0' }), true);
  });
});

test('a new site on its first boot stays new, also when older-train migrations run in the same boot', () => {
  withRoot((root) => {
    const seen = [];
    const probe = {
      id: '2.4.0-probe',
      train: '2.4.0',
      description: 'Records what siteHadData says in the middle of the first boot.',
      run(ctx) {
        seen.push(siteHadData(ctx.dataPath, { version: probe.train }));
        return { changed: 0 };
      },
    };
    const older = MIGRATIONS.filter((m) => m.train === '2.3.0');
    assert.ok(older.length > 0, 'the registry has older-train migrations');
    const first = runMigrations({ dataPath: root, version: '2.4.0', migrations: [...older, probe, darkDefaults], now: NOW, log: quiet });
    assert.equal(first.status, 'ok');
    assert.deepEqual(first.ran.slice(0, older.length), older.map((m) => m.id), 'the older trains ran first, in the same boot');
    assert.deepEqual(seen, [false]);
    const state = readFeatureState(root);
    assert.equal(state.migration.existingSite, false);
    const pinned = JSON.parse(readFileSync(featuresFile(root), 'utf8')).enabled;
    for (const key of PINNED) assert.notEqual(pinned[key], false, key);
  });
});

test('a second boot on the same version, with no data, is still a new site', () => {
  withRoot((root) => {
    const first = runMigrations({ dataPath: root, version: '2.4.0', now: NOW, log: quiet });
    assert.equal(first.status, 'ok');
    assert.equal(siteHadData(root, { version: '2.4.0' }), false);
    const second = runMigrations({ dataPath: root, version: '2.4.0', now: NOW + 1000, log: quiet });
    assert.equal(second.status, 'none');
    assert.equal(siteHadData(root, { version: '2.4.0' }), false);
    assert.equal(firstRunToggles(root, { version: '2.4.0' }).existingSite, false);
    assert.deepEqual(migrateFeatureToggles(root, { version: '2.4.0' }), { changed: 0, created: false });
  });
});

test('a brochure site from 2.3.0 with no data: the dark-defaults migration pins its keys off when visit files exist', () => {
  withRoot((root) => {
    put(root, 'cms/analytics-events/2026-05-30.jsonl', '{"type":"pageview","path":"/"}\n');
    const result = darkDefaults.run(ctxFor(root));
    assert.equal(result.changed, PINNED.length);
    const stored = JSON.parse(readFileSync(featuresFile(root), 'utf8')).enabled;
    for (const key of PINNED) assert.equal(stored[key], false, key);
  });
});

test('a brochure site from 2.3.0 with no data: the same upgrade through runMigrations, from the ledger alone', () => {
  withRoot((root) => {
    // The 2.3.0 boot: its older migrations ran and the ledger has the run. No data, no visits, no features file.
    putLedger(root, [{ at: '2026-05-01T10:00:00.000Z', version: '2.3.0', backup: null, ran: [], failed: null }]);
    const result = runMigrations({ dataPath: root, version: '2.4.0', migrations: [darkDefaults], now: NOW, log: quiet });
    assert.deepEqual(result.ran, [darkDefaults.id]);
    const stored = JSON.parse(readFileSync(featuresFile(root), 'utf8')).enabled;
    for (const key of PINNED) assert.equal(stored[key], false, key);
  });
});

test('first-run toggles of an existing site: the three email keys are off when visit files or an earlier run say so', () => {
  withRoot((root) => {
    put(root, 'cms/analytics-events/2026-05-30.jsonl', '{}\n');
    const first = firstRunToggles(root, { version: '2.4.0' });
    assert.equal(first.existingSite, true);
    assert.equal(first.enabled['email.automations.welcome'], false);
    assert.equal(first.reasons['email.automations.welcome'], 'existing-site');
  });
  withRoot((root) => {
    putLedger(root, [{ at: '2026-05-01T10:00:00.000Z', version: '2.2.2', ran: [], failed: null }]);
    assert.equal(firstRunToggles(root, { version: '2.4.0' }).existingSite, true);
  });
});

test('a ledger run that failed does not count', () => {
  withRoot((root) => {
    putLedger(root, [{ at: '2026-05-01T10:00:00.000Z', version: '2.3.0', backup: null, ran: [], failed: '2.3.0-something' }]);
    assert.equal(siteHadData(root, { version: '2.4.0' }), false);
  });
});

test('cms/email JSON stores and files in cms/uploads count as data, and the first migration run of a new site writes neither', () => {
  withRoot((root) => {
    put(root, 'cms/email/settings.json', '{}');
    assert.equal(siteHadData(root, { version: '2.4.0' }), true);
  });
  withRoot((root) => {
    put(root, 'cms/uploads/media-index.json', '{}');
    assert.equal(siteHadData(root, { version: '2.4.0' }), true);
  });
  withRoot((root) => {
    put(root, 'cms/uploads/.keep', '');
    put(root, 'cms/uploads/photo.jpg.tmp-4242-1', 'x');
    put(root, 'cms/email/settings.json.tmp-4242-1', '{}');
    assert.equal(siteHadData(root, { version: '2.4.0' }), false);
  });
  withRoot((root) => {
    const first = runMigrations({ dataPath: root, version: '2.4.0', now: NOW, log: quiet });
    assert.equal(first.status, 'ok');
    assert.equal(existsSync(path.join(root, 'cms', 'email')), false, 'the migrations write nothing in cms/email');
    assert.equal(existsSync(path.join(root, 'cms', 'uploads')), false, 'the migrations write nothing in cms/uploads');
  });
});

test('a new site whose first boot failed a migration, then started on a fix release, is still new', () => {
  withRoot((root) => {
    let broken = true;
    const flaky = {
      id: '2.4.1-flaky',
      train: '2.4.1',
      description: 'Fails once.',
      run() {
        if (broken) throw new Error('disk full');
        return { changed: 0 };
      },
    };
    const registry = [flaky, darkDefaults];
    const first = runMigrations({ dataPath: root, version: '2.4.1', migrations: registry, now: NOW, log: quiet });
    assert.equal(first.status, 'failed');
    assert.equal(first.failed, flaky.id);
    broken = false;
    const second = runMigrations({ dataPath: root, version: '2.4.2', migrations: registry, now: NOW + 1000, log: quiet });
    assert.equal(second.status, 'ok');
    assert.ok(second.ran.includes(darkDefaults.id));
    assert.equal(existsSync(featuresFile(root)), false, 'nothing was pinned on a site with no data');
  });
});

test('the dark-defaults migration run again on a later version (after a restore) leaves an empty new site alone', () => {
  withRoot((root) => {
    putLedger(root, [{ at: '2026-05-01T10:00:00.000Z', version: '2.4.1', backup: null, ran: [], failed: null }]);
    const result = runMigrations({ dataPath: root, version: '2.4.2', migrations: [darkDefaults], now: NOW, log: quiet });
    assert.deepEqual(result.ran, [darkDefaults.id]);
    assert.equal(existsSync(featuresFile(root)), false);
  });
});

test('the first-run toggles ask about the 2.3.0 train by default: a run by a later version does not make a site existing', () => {
  withRoot((root) => {
    putLedger(root, [{ at: '2026-05-01T10:00:00.000Z', version: '2.4.1', ran: [], failed: null }]);
    assert.equal(firstRunToggles(root).existingSite, false);
    assert.equal(migrateFeatureToggles(root).created, true);
    assert.equal(readFeatureState(root).migration.existingSite, false);
  });
});
