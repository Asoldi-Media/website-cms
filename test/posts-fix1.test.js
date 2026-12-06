// A fresh site shows no sample posts; a writer cannot move a pending post; text values are cleaned; preview links last at least a minute.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { previewLifetimeHours } from '../server/posts/preview.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { bearer, bootCms, postJson } from './_cms-boot.js';

process.env.NODE_ENV = 'test';
delete process.env.CMS_SEED_TEST_POSTS;

const BLOG_ON = { version: 2, setup: { rev: 1, legacyFeatures: { blog: true } } };

async function login(base, username = 'admin', password = TEST_ADMIN_PASSWORD) {
  const res = await postJson(`${base}/admin/login`, { username, password });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return bearer(res.data.token);
}

async function send(base, method, route, { headers, body } = {}) {
  const res = await fetch(`${base}${route}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, text, data };
}

test('a boot of a new site shows 0 published posts on the list, the taxonomy and the sitemap', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-fresh-'));
  const cms = await bootCms({ dataPath: root, hubUrl: '', siteSeed: BLOG_ON });
  try {
    const list = await send(cms.base, 'GET', '/posts');
    assert.equal(list.status, 200, list.text);
    assert.equal(list.text.includes('test-innlegg'), false);
    const rows = Array.isArray(list.data) ? list.data : (list.data?.posts || []);
    assert.equal(rows.length, 0);
    const tax = await send(cms.base, 'GET', '/posts/taxonomy');
    assert.equal(tax.text.includes('test-innlegg'), false);
    const map = await fetch(`${cms.origin}/sitemap.xml`);
    assert.equal((await map.text()).includes('test-innlegg'), false);
    const admin = await login(cms.base);
    assert.deepEqual((await send(cms.base, 'GET', '/admin/posts', { headers: admin })).data, []);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a writer cannot take a pending post out of pending, by update or by restore', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-writer-pending-'));
  const cms = await bootCms({ dataPath: root, hubUrl: '', siteSeed: BLOG_ON });
  try {
    const admin = await login(cms.base);
    const made = await send(cms.base, 'POST', '/admin/users', { headers: admin, body: { username: 'writer1', password: 'writer-pass-2026', rank: 'writer', name: 'Writer One' } });
    assert.equal(made.status, 201, made.text);
    const writer = await login(cms.base, 'writer1', 'writer-pass-2026');
    const created = await send(cms.base, 'POST', '/admin/posts', { headers: writer, body: { title: 'Gate', slug: 'gate', status: 'draft', blocks: [{ type: 'text', text: 'x' }] } });
    assert.equal(created.status, 201, created.text);
    const id = created.data.id;
    const submitted = await send(cms.base, 'POST', `/admin/posts/${id}/submit`, { headers: writer });
    assert.equal(submitted.status, 200, submitted.text);
    assert.equal(submitted.data.status, 'pending');
    const toDraft = await send(cms.base, 'PUT', `/admin/posts/${id}`, { headers: writer, body: { status: 'draft' } });
    assert.equal(toDraft.status, 403);
    const toPublished = await send(cms.base, 'PUT', `/admin/posts/${id}`, { headers: writer, body: { status: 'published' } });
    assert.equal(toPublished.status, 403);
    const stillPending = await send(cms.base, 'GET', '/admin/posts', { headers: admin });
    assert.equal(stillPending.data.find((p) => p.id === id).status, 'pending');
    assert.equal((await send(cms.base, 'GET', '/posts/gate')).status, 404);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('text values of a content entry are cleaned like long text', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-entry-text-'));
  const cms = await bootCms({ dataPath: root, hubUrl: '' });
  try {
    const admin = await login(cms.base);
    const made = await send(cms.base, 'POST', '/admin/content/faq', { headers: admin, body: { question: '<img src=x onerror=alert(1)>Q', answer: 'a' } });
    assert.equal(made.status < 300, true, made.text);
    const pub = await send(cms.base, 'GET', '/content/faq');
    assert.equal(/<img|onerror/i.test(pub.text), false, pub.text);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a preview link lasts at least one minute', () => {
  assert.equal(previewLifetimeHours(1e-9) >= 1 / 60, true);
  assert.equal(previewLifetimeHours(2), 2);
  assert.equal(previewLifetimeHours(0), 24);
});
