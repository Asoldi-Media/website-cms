import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { importJsx } from './_jsx.js';
import createCmsRoutes from '../server/routes.js';
import { imageSize } from '../server/image-size.js';
import { buildFixtures } from './fixtures/media-meta/generate.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media-meta');

function provenanceProblems(manifest) {
  const problems = [];
  for (const row of manifest.files || []) {
    const kind = row?.provenance?.kind;
    if (!row?.provenance) problems.push({ name: row.name, problem: 'missing' });
    else if (kind === 'human') problems.push({ name: row.name, problem: 'human' });
    else if (kind !== 'generated') problems.push({ name: row.name, problem: 'kind' });
  }
  return problems;
}

async function withServer(fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-media-meta-'));
  const app = express();
  app.use(express.json());
  app.use('/api/cms', createCmsRoutes({ dataPath: root, hubUrl: '', siteKey: 'test-site', adminSecret: 'test-secret' }));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}/api/cms`, root);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    rmSync(root, { recursive: true, force: true });
  }
}

async function login(base) {
  for (let i = 0; i < 10; i += 1) {
    const res = await fetch(`${base}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
    });
    if (res.ok) return { Authorization: `Bearer ${(await res.json()).token}` };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('login failed');
}

test('generated headers match the committed files and a cut header has no size', () => {
  const built = buildFixtures();
  const dir = mkdtempSync(path.join(tmpdir(), 'asoldi-media-gen-'));
  try {
    for (const file of built.files) writeFileSync(path.join(dir, file.name), file.bytes);
    writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(built.manifest, null, 2)}\n`);
    const committed = JSON.parse(readFileSync(path.join(FIXTURES, 'manifest.json'), 'utf8'));
    assert.equal(committed.files.length, 10);
    assert.equal(provenanceProblems(committed).length, 0);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')), committed);
    for (const row of committed.files) {
      const bytes = readFileSync(path.join(FIXTURES, row.name));
      assert.deepEqual(bytes, readFileSync(path.join(dir, row.name)));
      const size = imageSize(bytes);
      assert.equal(size.width, row.width);
      assert.equal(size.height, row.height);
      assert.equal(size.type, row.type);
      const half = bytes.subarray(0, Math.floor(bytes.length / 2));
      assert.doesNotThrow(() => imageSize(half));
      assert.equal(imageSize(half), null);
    }
    assert.equal(imageSize(null), null);
    assert.equal(imageSize(Buffer.alloc(0)), null);
    const missing = { files: committed.files.map((row, index) => (index === 0 ? { ...row, provenance: undefined } : row)) };
    const human = { files: committed.files.map((row, index) => (index === 1 ? { ...row, provenance: { kind: 'human', generator: 'no' } } : row)) };
    const other = { files: committed.files.map((row, index) => (index === 2 ? { ...row, provenance: { kind: 'scanned', generator: 'no' } } : row)) };
    assert.equal(provenanceProblems(missing).length, 1);
    assert.equal(provenanceProblems(human).length, 1);
    assert.equal(provenanceProblems(other).length, 1);
    assert.equal(provenanceProblems(human)[0].problem, 'human');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the picker upload waits for the rights tick unless the session is support', async () => {
  const { uploadAllowed } = await importJsx(`export { uploadAllowed } from './client/panels/shared/MediaPanel.jsx';`);
  assert.equal(uploadAllowed({ rights: false, support: false }), false);
  assert.equal(uploadAllowed({ rights: true, support: false }), true);
  assert.equal(uploadAllowed({ rights: false, support: true }), true);
});

test('upload, patch and a legacy index row keep the new media fields', async () => {
  await withServer(async (base, root) => {
    const auth = await login(base);
    const png = readFileSync(path.join(FIXTURES, 'square.png'));
    const form = new FormData();
    form.append('files', new Blob([png], { type: 'image/png' }), 'square.png');
    const uploaded = await fetch(`${base}/media`, { method: 'POST', headers: auth, body: form });
    assert.equal(uploaded.status, 201);
    const item = (await uploaded.json()).items[0];
    assert.equal(item.rightsConfirmed, null);
    assert.equal(item.width, 32);
    assert.equal(item.height, 16);
    assert.equal(item.source, 'upload');

    const patched = await fetch(`${base}/media/${encodeURIComponent(item.name)}`, {
      method: 'PATCH',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ credit: 'Ada', caption: 'A square', source: 'client', rightsConfirmed: true, width: 9, height: 9 }),
    });
    assert.equal(patched.status, 200);
    const next = (await patched.json()).item;
    assert.equal(next.credit, 'Ada');
    assert.equal(next.caption, 'A square');
    assert.equal(next.source, 'client');
    assert.equal(next.width, 32);
    assert.equal(next.rightsConfirmed.by, 'admin');
    assert.match(next.rightsConfirmed.at, /^\d{4}-\d{2}-\d{2}T/);

    const ignored = await fetch(`${base}/media/${encodeURIComponent(item.name)}`, {
      method: 'PATCH',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rightsConfirmed: { by: 'other', at: '2000-01-01T00:00:00.000Z' } }),
    });
    assert.equal(ignored.status, 200);
    assert.equal((await ignored.json()).item.rightsConfirmed.by, 'admin');

    const open = await fetch(`${base}/media/${encodeURIComponent(item.name)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rightsConfirmed: true, credit: 'nope' }),
    });
    assert.equal(open.status, 401);
    const still = await fetch(`${base}/media`, { headers: auth }).then((res) => res.json());
    const kept = still.items.find((row) => row.name === item.name);
    assert.equal(kept.credit, 'Ada');
    assert.equal(kept.rightsConfirmed.by, 'admin');

    const gif = readFileSync(path.join(FIXTURES, 'old.gif'));
    writeFileSync(path.join(root, 'cms', 'uploads', 'legacy.gif'), gif);
    const indexPath = path.join(root, 'cms', 'uploads', 'media-index.json');
    const index = JSON.parse(readFileSync(indexPath, 'utf8'));
    index['legacy.gif'] = { alt: 'Gammel', uploadedBy: 'then', createdAt: '2020-01-01T00:00:00.000Z' };
    writeFileSync(indexPath, JSON.stringify(index));
    const listed = await fetch(`${base}/media`, { headers: auth }).then((res) => res.json());
    const legacy = listed.items.find((row) => row.name === 'legacy.gif');
    assert.ok(legacy);
    assert.equal(legacy.credit, '');
    assert.equal(legacy.caption, '');
    assert.equal(legacy.rightsConfirmed, null);
    assert.equal(legacy.width, null);
    assert.equal(legacy.height, null);
    const stored = JSON.parse(readFileSync(indexPath, 'utf8'))['legacy.gif'];
    assert.equal(stored.credit, undefined);
    assert.equal(stored.width, undefined);
  });
});
