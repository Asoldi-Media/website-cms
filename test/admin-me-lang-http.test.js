import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { bearer, listen, postJson, tokenSignedWith } from './_cms-boot.js';
import createCmsRoutes from '../server/routes.js';
import { normalizeUserLang, publicUser } from '../server/ranks.js';

const SECRET = 'lang-test-secret';

async function withCms(fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-me-lang-'));
  const app = express();
  app.use(express.json());
  app.use('/api/cms', createCmsRoutes({ dataPath: root, hubUrl: '', siteKey: 'lang-site', adminSecret: SECRET }));
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  try {
    await fn({ base, root });
  }
  finally {
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
  }
}

async function login(base, username, password) {
  for (let i = 0; i < 20; i += 1) {
    const res = await postJson(`${base}/admin/login`, { username, password });
    if (res.status === 200) return bearer(res.data.token);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`login failed for ${username}`);
}

const getMe = async (base, headers) => (await fetch(`${base}/admin/me`, { headers })).json();
const putMe = (base, headers, body) => fetch(`${base}/admin/me`, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const usersFile = (root) => path.join(root, 'cms', 'users.json');
const adminFile = (root) => path.join(root, 'cms', 'admin.json');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

test('admin languages: nb and en only', () => {
  assert.equal(normalizeUserLang('EN'), 'en');
  assert.equal(normalizeUserLang(' nb '), 'nb');
  for (const bad of ['de', 'no', '', null, undefined, 42]) assert.equal(normalizeUserLang(bad), '');
  assert.equal(publicUser({ id: '1', username: 'a', rank: 'writer' }).lang, '');
  assert.equal(publicUser({ id: '1', username: 'a', rank: 'writer', lang: 'en' }).lang, 'en');
  assert.ok(!('passwordHash' in publicUser({ id: '1', username: 'a', passwordHash: 'x', lang: 'en' })));
});

test('the owner saves a language on /admin/me; it survives a new password', async () => {
  await withCms(async ({ base, root }) => {
    const owner = await login(base, 'admin', TEST_ADMIN_PASSWORD);
    assert.equal((await getMe(base, owner)).lang, '', 'no choice yet');
    const res = await putMe(base, owner, { lang: 'en' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { lang: 'en', saved: true });
    assert.equal((await getMe(base, owner)).lang, 'en');
    assert.equal(readJson(adminFile(root)).lang, 'en');
    const changed = await postJson(`${base}/admin/change-password`, { currentPassword: TEST_ADMIN_PASSWORD, newPassword: 'another-good-pass-2026' }, owner);
    assert.equal(changed.status, 200);
    assert.equal(readJson(adminFile(root)).lang, 'en', 'the password change keeps the language');
    const again = await login(base, 'admin', 'another-good-pass-2026');
    assert.equal((await getMe(base, again)).lang, 'en');
  });
});

test('staff save their own language; users.json keeps no lang for users who never chose one', async () => {
  await withCms(async ({ base, root }) => {
    const owner = await login(base, 'admin', TEST_ADMIN_PASSWORD);
    for (const [username, rank] of [['writer1', 'writer'], ['member1', 'member']]) {
      const made = await postJson(`${base}/admin/users`, { username, password: 'writer-pass-2026', rank }, owner);
      assert.equal(made.status, 201);
      assert.equal(made.data.lang, '');
    }
    const before = readFileSync(usersFile(root), 'utf8');
    assert.doesNotMatch(before, /"lang"/, 'nothing new is stored until a user picks a language');
    const writer = await login(base, 'writer1', 'writer-pass-2026');
    assert.equal((await putMe(base, writer, { lang: 'en' })).status, 200);
    assert.equal((await getMe(base, writer)).lang, 'en');
    const member = await login(base, 'member1', 'writer-pass-2026');
    assert.equal((await putMe(base, member, { lang: 'nb' })).status, 200, 'members choose their language too');
    const users = readJson(usersFile(root));
    assert.equal(users.find((u) => u.username === 'writer1').lang, 'en');
    assert.equal(users.find((u) => u.username === 'member1').lang, 'nb');
    const listed = await (await fetch(`${base}/admin/users`, { headers: owner })).json();
    assert.equal(listed.find((u) => u.username === 'writer1').lang, 'en');
    // A rank change keeps the language.
    const id = users.find((u) => u.username === 'writer1').id;
    const put = await fetch(`${base}/admin/users/${id}`, { method: 'PUT', headers: { ...owner, 'Content-Type': 'application/json' }, body: JSON.stringify({ rank: 'employee' }) });
    assert.equal(put.status, 200);
    assert.equal(readJson(usersFile(root)).find((u) => u.username === 'writer1').lang, 'en');
  });
});

test('negative controls: a bad language, no session, and an Asoldi support session store nothing', async () => {
  await withCms(async ({ base, root }) => {
    const owner = await login(base, 'admin', TEST_ADMIN_PASSWORD);
    for (const lang of ['de', '', null, 'en-GB']) {
      const res = await putMe(base, owner, { lang });
      assert.equal(res.status, 400, String(lang));
    }
    assert.equal((await putMe(base, {}, { lang: 'en' })).status, 401);
    assert.equal(readJson(adminFile(root)).lang, undefined);
    const at = Date.now();
    const support = bearer(tokenSignedWith(SECRET, { role: 'admin', username: 'asoldi-support', rank: 'admin', at, exp: at + 3600_000, sso: true, by: 'staff@example.com' }));
    const res = await putMe(base, support, { lang: 'en' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { lang: 'en', saved: false });
    assert.equal(readJson(adminFile(root)).lang, undefined, "the owner's language is untouched");
    assert.equal((await getMe(base, support)).lang, '');
    assert.equal(existsSync(usersFile(root)) ? /"lang"/.test(readFileSync(usersFile(root), 'utf8')) : false, false);
  });
});
