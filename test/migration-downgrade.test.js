// Downgrade comparison: allow-listed feature keys, and a non-additive migration that shows up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DOWNGRADE_ALLOW,
  compareDowngrade,
  listReleaseMigrations,
  pairReads,
  readSite,
} from '../scripts/migration-downgrade.mjs';

const repoMigrations = path.join(import.meta.dirname, '..', 'server', 'migrations');
const KEYS = DOWNGRADE_ALLOW.keys;

function config(effective, clientRev) {
  return {
    name: 'Northline Supply',
    updatedAt: '2026-01-01T00:00:00.000Z',
    featureTree: { clientRev, effective: [...effective], values: {} },
  };
}

test('compareDowngrade ignores the pinned keys turning off and clientRev 1 to 2', () => {
  const beforeEffective = ['blog', ...KEYS, 'shop'].sort();
  const afterEffective = beforeEffective.filter((key) => !KEYS.includes(key));
  const before = {
    '/api/cms/products': [{ id: 'p01', name: 'Oak stool' }],
    '/api/cms/config': config(beforeEffective, 1),
    '/api/cms/features/public': { effective: beforeEffective, values: {} },
  };
  const after = {
    '/api/cms/products': [{ id: 'p01', name: 'Oak stool' }],
    '/api/cms/config': config(afterEffective, 2),
    '/api/cms/features/public': { effective: afterEffective, values: {} },
  };
  after['/api/cms/config'].packageBuild = 'abc';
  after['/api/cms/config'].updatedAt = '2026-08-01T00:00:00.000Z';
  const result = compareDowngrade(before, after, DOWNGRADE_ALLOW);
  assert.equal(result.endpoints, 3);
  assert.deepEqual(result.differences, []);
  const expectedPaths = result.expected.map((item) => `${item.endpoint} ${item.path}`).sort();
  assert.deepEqual(expectedPaths, [
    '/api/cms/config featureTree.clientRev',
    '/api/cms/config featureTree.effective',
    '/api/cms/features/public effective',
  ]);
  assert.deepEqual(result.expected.find((item) => item.path === 'featureTree.clientRev'), {
    endpoint: '/api/cms/config',
    path: 'featureTree.clientRev',
    before: 1,
    after: 2,
  });
});

test('compareDowngrade fails on any other change, including clientRev jumping past 2', () => {
  const same = { '/api/cms/posts': [{ id: 'post-1', title: 'Note' }] };
  assert.deepEqual(compareDowngrade(same, same, DOWNGRADE_ALLOW).differences, []);
  const rev = compareDowngrade(
    { '/api/cms/config': config(['shop'], 1) },
    { '/api/cms/config': config(['shop'], 3) },
    DOWNGRADE_ALLOW,
  );
  assert.equal(rev.differences.length, 1);
  assert.equal(rev.differences[0].path, 'featureTree.clientRev');
  const extra = compareDowngrade(
    { '/api/cms/features/public': { effective: ['blog', 'shop'] } },
    { '/api/cms/features/public': { effective: ['blog'] } },
    DOWNGRADE_ALLOW,
  );
  assert.equal(extra.differences.length, 1);
  assert.equal(extra.expected.length, 0);
});

test('listReleaseMigrations finds every 2.4.0 migration file', () => {
  const found = listReleaseMigrations(repoMigrations);
  const onDisk = readdirSync(repoMigrations).filter((name) => /^2\.4\.0-.*\.js$/.test(name)).sort();
  assert.deepEqual(found, onDisk);
  assert.ok(found.includes('2.4.0-categories.js'));
  assert.ok(found.includes('2.4.0-posts.js'));
  assert.ok(found.includes('2.4.0-dark-defaults.js'));
});

test('a migration that renames product title to name makes exactly one endpoint differ', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-downgrade-neg-'));
  const before = path.join(root, 'before');
  const after = path.join(root, 'after');
  const at = '2026-04-01T10:00:00.000Z';
  const shop = (dir) => {
    mkdirSync(path.join(dir, 'cms'), { recursive: true });
    writeFileSync(path.join(dir, 'cms', 'products.json'), JSON.stringify([
      { id: 'p01', name: 'Oak stool', title: 'Renamed stool', price: '80', createdAt: at, updatedAt: at },
    ]));
    writeFileSync(path.join(dir, 'cms', 'categories.json'), JSON.stringify([
      { id: 'cat-timber', name: 'Timber', sortOrder: 0, createdAt: at, updatedAt: at },
    ]));
    writeFileSync(path.join(dir, 'cms', 'posts.json'), JSON.stringify([
      { id: 'post-1', title: 'Workshop note', slug: 'workshop-note', status: 'published', publishedAt: at, authorName: 'Nia Holt', excerpt: 'A short note.', blocks: [{ id: 'b1', type: 'text', text: 'Wipe the timber.' }], createdAt: at, updatedAt: at },
    ]));
    writeFileSync(path.join(dir, 'cms', 'orders.json'), JSON.stringify([
      { id: 'ord-1', number: '1001', customerName: 'Buyer 1', customerEmail: 'buyer1@example.invalid', productId: 'p01', productName: 'Oak stool', quantity: 1, amount: '80', currency: 'NOK', status: 'new', paymentStatus: 'paid', createdAt: at, updatedAt: at, purchasedAt: at },
    ]));
  };
  try {
    shop(before);
    shop(after);
    const migDir = path.join(root, 'mig');
    mkdirSync(migDir);
    const migFile = path.join(migDir, '2.4.0-rename-title.js');
    writeFileSync(migFile, `
      export const migration = {
        id: '2.4.0-rename-title',
        train: '2.4.0',
        description: 'Rename product title to name.',
        run(ctx) {
          const rows = ctx.readJson('products.json', []);
          ctx.writeJson('products.json', rows.map((row) => {
            if (!row || row.title == null) return row;
            const next = { ...row, name: row.title };
            delete next.title;
            return next;
          }));
          return { changed: rows.length };
        },
      };
    `);
    const mod = await import(pathToFileURL(migFile).href);
    const cmsDir = path.join(after, 'cms');
    mod.migration.run({
      dataPath: after,
      cmsDir,
      now: Date.parse(at),
      readJson(rel, fallback) {
        try { return JSON.parse(readFileSync(path.join(cmsDir, rel), 'utf8')); } catch { return fallback; }
      },
      writeJson(rel, value) {
        writeFileSync(path.join(cmsDir, rel), JSON.stringify(value));
      },
    });
    const paired = pairReads(await readSite(before), await readSite(after));
    const result = compareDowngrade(paired.before, paired.after, DOWNGRADE_ALLOW);
    const differences = [...paired.problems, ...result.differences];
    const endpoints = [...new Set(differences.map((item) => item.endpoint))];
    assert.deepEqual(endpoints, ['/api/cms/products'], JSON.stringify({ differences, expected: result.expected, problems: paired.problems }, null, 2));
    assert.equal(result.expected.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
