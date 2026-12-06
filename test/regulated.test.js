// Regulated-category handling: the claims check, the owner sign-off tied to the catalogue hash, and pending posts.
// Fixtures use invented shops and example.no addresses only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { bearer, bootCms, fakeHub, postJson } from './_cms-boot.js';
import { BUILT_IN_CLAIMS, catalogHash, checkClaims, isRegulatedProduct, productHash, readPolicy } from '../server/regulated.js';
import { normalizeProduct } from '../server/catalog.js';

process.env.NODE_ENV = 'test';

const SITE_KEY = 'regulated-site';
const BLOG_ON = { version: 2, setup: { rev: 1, legacyFeatures: { blog: true, ecommerce: true } } };
const CLAIM_EN = BUILT_IN_CLAIMS[2].texts[1];
const CLAIM_NB = BUILT_IN_CLAIMS[2].texts[0];

async function login(base, username = 'admin', password = TEST_ADMIN_PASSWORD) {
  for (let i = 0; i < 20; i += 1) {
    const res = await postJson(`${base}/admin/login`, { username, password });
    if (res.status === 200) return bearer(res.data.token);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('login failed');
}

async function call(base, headers, method, url, body) {
  const res = await fetch(`${base}${url}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}

function writeSettings(root, compliance) {
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  writeFileSync(path.join(root, 'cms', 'site-settings.json'), JSON.stringify({ sections: compliance ? { compliance } : {} }));
}

async function withSite(compliance, fn) {
  const hub = await fakeHub({ siteKey: SITE_KEY, config: { name: 'Eksempel Helsekost', features: { users: true, ecommerce: true, blog: true } } });
  const root = mkdtempSync(path.join(tmpdir(), 'cms-regulated-'));
  writeSettings(root, compliance);
  const cms = await bootCms({ dataPath: root, hubUrl: hub.url, siteKey: SITE_KEY, siteSeed: BLOG_ON });
  try {
    const owner = await login(cms.base);
    await fn({ base: cms.base, root, hub, owner });
  } finally {
    await cms.close();
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const REGULATED = { regulated: true, categories: [], approvalRequired: true };

test('the claims check lists substance and disease terms, and passes only authorised wording word for word', () => {
  assert.deepEqual(checkClaims('Our Melatonin helps you sleep.').hits.find((h) => h.kind === 'substance')?.term, 'melatonin');
  const disease = checkClaims('<p>Dette kurerer kreft.</p>');
  assert.equal(disease.ok, false);
  assert.deepEqual(disease.terms.sort(), ['kreft', 'kurerer']);
  assert.equal(checkClaims('Fresh bread from the oven every morning.').ok, true);
  // The register wording passes, in both languages, inside a longer text.
  assert.equal(checkClaims(`Good to know. ${CLAIM_EN}. Order today.`).ok, true);
  assert.equal(checkClaims(`<p>${CLAIM_NB}.</p>`).ok, true);
  // Boundary control: one word changed is not the authorised claim and fails.
  const changed = CLAIM_EN.replace('normal function', 'better function');
  const fail = checkClaims(changed);
  assert.equal(fail.ok, false);
  assert.equal(fail.hits[0].kind, 'claim');
  assert.equal(checkClaims(CLAIM_EN.replace('immune system', 'nervous system')).ok, false);
  // A claim naming a nutrient with a claim verb that is nowhere near the register is refused too.
  assert.equal(checkClaims('Magnesium strengthens everything you do.').ok, false);
  // A site register adds wording, and its own one-word change fails.
  const site = ['Our tea is made from hand picked leaves in the valley'];
  assert.equal(checkClaims(`${site[0]}.`, { authorisedClaims: site }).ok, true);
  assert.equal(checkClaims('Our tea is made from hand picked buds in the valley.', { authorisedClaims: site }).ok, false);
  // Authorised wording does not hide a disease word next to it.
  assert.equal(checkClaims(`${CLAIM_EN} and cures cancer.`).ok, false);
});

test('policy: a site without the compliance section is not regulated', () => {
  assert.equal(readPolicy({}).active, false);
  assert.equal(readPolicy({ compliance: { regulated: false } }).active, false);
  assert.equal(readPolicy({ compliance: { regulated: true } }).active, true);
  const policy = readPolicy({ compliance: { regulated: true, categories: ['Kosttilskudd'] } });
  const product = normalizeProduct({ id: 'p1', name: 'Plain tea', price: '50' });
  assert.equal(isRegulatedProduct(product, { policy }), false);
  assert.equal(isRegulatedProduct(product, { policy, categoryNames: ['kosttilskudd'] }), true, 'a listed category');
  assert.equal(isRegulatedProduct(product, { policy, flagged: ['p1'] }), true, 'flagged by the owner');
  assert.equal(isRegulatedProduct(normalizeProduct({ id: 'p2', name: 'Melatonin 1 mg', price: '50' }), { policy }), true, 'a substance name');
  assert.equal(isRegulatedProduct(normalizeProduct({ id: 'p2', name: 'Melatonin 1 mg', price: '50' }), { policy: readPolicy({}) }), false, 'a site that is not regulated');
  const a = catalogHash([normalizeProduct({ id: 'p1', name: 'A', price: '10' })]);
  const b = catalogHash([normalizeProduct({ id: 'p1', name: 'A', price: '11' })]);
  assert.notEqual(a.hash, b.hash);
  assert.equal(productHash(normalizeProduct({ id: 'p1', name: 'A', price: '10', status: 'draft' })), productHash(normalizeProduct({ id: 'p1', name: 'A', price: '10', stockQty: 4 })), 'status and stock are not signed');
});

test('a site that is not regulated publishes products and posts as before (nothing here acts)', async () => {
  await withSite(null, async ({ base, owner }) => {
    const product = await call(base, owner, 'POST', '/products', { name: 'Melatonin 1 mg', price: '199', status: 'active' });
    assert.equal(product.status, 201);
    assert.equal(product.data.status, 'active');
    const post = await call(base, owner, 'POST', '/admin/posts', { title: 'Our cure for cancer', status: 'published' });
    assert.equal(post.status, 201);
    assert.equal(post.data.status, 'published');
    assert.deepEqual((await call(base, owner, 'GET', '/admin/compliance')).data, { regulated: false });
  });
});

test('P6-2: a regulated product is refused until the owner signs off its current content; a changed price voids the sign-off', async () => {
  await withSite(REGULATED, async ({ base, root, hub, owner }) => {
    const refused = await call(base, owner, 'POST', '/products', { name: 'Melatonin 1 mg', price: '199', status: 'active' });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.code, 'signoff-required');
    assert.deepEqual((await call(base, owner, 'GET', '/admin/compliance')).data.products, [], 'a refused request stored nothing');
    const draft = await call(base, owner, 'POST', '/products', { name: 'Melatonin 1 mg', price: '199', status: 'draft' });
    assert.equal(draft.status, 201);
    const id = draft.data.id;
    const publish = await call(base, owner, 'PUT', `/products/${id}`, { status: 'active' });
    assert.equal(publish.status, 409);
    assert.equal(publish.data.code, 'signoff-required');
    assert.equal((await call(base, owner, 'GET', `/products/${id}`)).status, 404, 'still not public');

    const view = (await call(base, owner, 'GET', '/admin/compliance')).data;
    assert.equal(view.regulated, true);
    assert.equal(view.products.length, 1);
    assert.equal(view.products[0].signed, false);

    // Who may confirm: only the owner's own login. Staff and Asoldi support get 403 and nothing is recorded.
    assert.equal((await postJson(`${base}/admin/users`, { username: 'staff1', password: 'staff-pass-2026', rank: 'employee' }, owner)).status, 201);
    const staff = await login(base, 'staff1', 'staff-pass-2026');
    const body = { catalogHash: view.catalogHash, legalBasis: 'Sold as a food supplement under the declared notification' };
    assert.equal((await call(base, staff, 'POST', '/admin/compliance/signoff', body)).status, 403);
    const page = await fetch(`${base}/admin/sso?token=${hub.issueSso('support@example.com')}`);
    const support = bearer(JSON.parse((await page.text()).match(/setItem\('adminToken',("[^"]+")\)/)[1]));
    assert.equal((await call(base, support, 'POST', '/admin/compliance/signoff', body)).status, 403, 'a developer cannot override');
    assert.equal((await call(base, owner, 'POST', '/admin/compliance/signoff', { catalogHash: view.catalogHash })).status, 400, 'a legal basis is needed');
    const stale = await call(base, owner, 'POST', '/admin/compliance/signoff', { ...body, catalogHash: 'f'.repeat(64) });
    assert.equal(stale.status, 409, 'a sign-off for another catalogue hash is refused');
    assert.equal(stale.data.code, 'catalog-changed');
    assert.equal((await call(base, owner, 'GET', '/admin/compliance')).data.latestSignoff, null, 'no record from the refused calls');

    const signed = await call(base, owner, 'POST', '/admin/compliance/signoff', body);
    assert.equal(signed.status, 201, JSON.stringify(signed.data));
    assert.equal(signed.data.legalBasis, body.legalBasis);
    assert.ok(signed.data.by.name || signed.data.by.username);
    assert.ok(Date.parse(signed.data.at));
    assert.equal(signed.data.catalogHash, view.catalogHash);

    const live = await call(base, owner, 'PUT', `/products/${id}`, { status: 'active' });
    assert.equal(live.status, 200, JSON.stringify(live.data));
    assert.equal((await call(base, owner, 'GET', `/products/${id}`)).status, 200, 'public after the sign-off');

    // Negative control: change one price and the old sign-off no longer counts.
    const price = await call(base, owner, 'PUT', `/products/${id}`, { price: '249' });
    assert.equal(price.status, 409);
    assert.equal(price.data.code, 'signoff-required');
    assert.equal((await call(base, owner, 'GET', `/products/${id}`)).status, 200, 'the refused edit changed nothing');
    // A change that reaches the data another way (an import) is held by the scheduler.
    const file = path.join(root, 'cms', 'products.json');
    const rows = JSON.parse(readFileSync(file, 'utf8'));
    rows[0].price = '249';
    writeFileSync(file, JSON.stringify(rows));
    assert.equal((await call(base, owner, 'GET', `/products/${id}`)).status, 200);
    assert.equal((await fetch(`${base}/_test/tick`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ now: new Date(Date.now() + 300000).toISOString() }) })).status, 200);
    assert.equal((await call(base, owner, 'GET', `/products/${id}`)).status, 404, 'held back to draft');
    assert.equal(JSON.parse(readFileSync(file, 'utf8'))[0].status, 'draft');
    // A product with a disease claim cannot be signed or published at all.
    const claim = await call(base, owner, 'POST', '/products', { name: 'Tea', price: '10', description: 'Dette kurerer kreft', status: 'draft' });
    assert.equal(claim.status, 201);
    assert.equal((await call(base, owner, 'PUT', `/products/${claim.data.id}`, { status: 'active' })).status, 200, 'not regulated: no hit on a substance, no flag');
    await call(base, owner, 'PUT', `/admin/compliance/products/${claim.data.id}`, { regulated: true });
    const after = (await call(base, owner, 'GET', '/admin/compliance')).data;
    assert.ok(after.products.some((p) => p.id === claim.data.id && p.flagged));
    const notSignable = await call(base, owner, 'POST', '/admin/compliance/signoff', { ...body, catalogHash: after.catalogHash });
    assert.equal(notSignable.status, 422);
    assert.deepEqual(notSignable.data.products[0].terms.sort(), ['kreft', 'kurerer']);
  });
});

test('regulated posts stay pending: nothing publishes without the owner, wording is checked, edits go back to pending', async () => {
  await withSite(REGULATED, async ({ base, root, owner }) => {
    // A post asked to be published is stored pending, with an approval request.
    const made = await call(base, owner, 'POST', '/admin/posts', { title: 'Spring tea', status: 'published', blocks: [{ type: 'text', text: 'A calm cup of tea.' }] });
    assert.equal(made.status, 201);
    assert.equal(made.data.status, 'pending');
    assert.equal(made.data.approval.state, 'pending');
    const scheduled = await call(base, owner, 'POST', '/admin/posts', { title: 'Later tea', status: 'scheduled', scheduledAt: '2020-01-01T00:00:00.000Z', blocks: [{ type: 'text', text: 'Soon.' }] });
    assert.equal(scheduled.data.status, 'pending');
    assert.deepEqual((await call(base, owner, 'GET', '/posts')).data, [], 'nothing public');

    // Blocked wording is refused with the terms listed (title, excerpt, category and text).
    for (const input of [
      { title: 'About melatonin', blocks: [] },
      { title: 'Tea', excerpt: 'Helps against diabetes', blocks: [] },
      { title: 'Tea', categories: ['kreft'], blocks: [] },
      { title: 'Tea', blocks: [{ type: 'text', text: '<p>This cures everything.</p>' }] },
    ]) {
      const res = await call(base, owner, 'POST', '/admin/posts', { ...input, status: 'pending' });
      assert.equal(res.status, 422, JSON.stringify(input));
      assert.equal(res.data.code, 'claims-blocked');
      assert.ok(res.data.terms.length >= 1);
    }
    assert.equal((await call(base, owner, 'GET', '/admin/posts')).data.length, 2, 'the refused posts were not stored');
    // A draft may still hold a draft text; the check applies when it moves on.
    const draft = await call(base, owner, 'POST', '/admin/posts', { title: 'Notes on melatonin', status: 'draft', blocks: [] });
    assert.equal(draft.status, 201);
    const submit = await call(base, owner, 'POST', `/admin/posts/${draft.data.id}/submit`);
    assert.equal(submit.status, 422);
    assert.deepEqual(submit.data.terms, ['melatonin']);

    // The register wording passes; one word changed fails.
    const okPost = await call(base, owner, 'POST', '/admin/posts', { title: 'Immune notes', status: 'pending', blocks: [{ type: 'text', text: `<p>${CLAIM_EN}.</p>` }] });
    assert.equal(okPost.status, 201, JSON.stringify(okPost.data));
    const off = await call(base, owner, 'POST', '/admin/posts', { title: 'Immune notes two', status: 'pending', blocks: [{ type: 'text', text: `<p>${CLAIM_EN.replace('normal function', 'strong function')}.</p>` }] });
    assert.equal(off.status, 422);
    assert.equal(off.data.code, 'claims-blocked');

    // Only the owner's own login approves; staff get 403 and the post stays pending.
    assert.equal((await postJson(`${base}/admin/users`, { username: 'staff2', password: 'staff-pass-2026', rank: 'employee' }, owner)).status, 201);
    const staff = await login(base, 'staff2', 'staff-pass-2026');
    assert.equal((await call(base, staff, 'POST', `/admin/posts/${okPost.data.id}/approve`)).status, 403);
    assert.equal((await call(base, owner, 'GET', '/posts')).data.length, 0);
    const approved = await call(base, owner, 'POST', `/admin/posts/${okPost.data.id}/approve`);
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.status, 'published');
    assert.equal((await call(base, owner, 'GET', '/posts')).data.length, 1);

    // Editing an approved post sends it back to pending and off the public list.
    const edit = await call(base, owner, 'PUT', `/admin/posts/${okPost.data.id}`, { title: 'Immune notes edited', status: 'published' });
    assert.equal(edit.status, 200);
    assert.equal(edit.data.status, 'pending');
    assert.equal((await call(base, owner, 'GET', '/posts')).data.length, 0);
    // Saving a published post without a change keeps it.
    const again = await call(base, owner, 'POST', `/admin/posts/${okPost.data.id}/approve`);
    assert.equal(again.status, 200);
    const same = await call(base, owner, 'PUT', `/admin/posts/${okPost.data.id}`, { status: 'published' });
    assert.equal(same.data.status, 'published');

    // A scheduled post that reached the file another way is held through the scheduler and every public endpoint.
    const file = path.join(root, 'cms', 'posts.json');
    const rows = JSON.parse(readFileSync(file, 'utf8'));
    rows.push({ id: 'legacy-1', title: 'Legacy plan', slug: 'legacy-plan', status: 'scheduled', scheduledAt: '2020-01-01T00:00:00.000Z', blocks: [{ id: 'b', type: 'text', text: 'Hello.' }], createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' });
    writeFileSync(file, JSON.stringify(rows));
    for (const url of ['/posts', '/posts/legacy-plan', '/posts/taxonomy']) {
      const res = await fetch(`${base}${url}`);
      assert.ok(!(await res.text()).includes('Legacy plan'), url);
    }
    assert.equal((await fetch(`${base}/posts/legacy-plan`)).status, 404);
    await fetch(`${base}/_test/tick`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ now: new Date(Date.now() + 300000).toISOString() }) });
    const stored = JSON.parse(readFileSync(file, 'utf8')).find((p) => p.id === 'legacy-1');
    assert.equal(stored.status, 'pending');
    assert.equal((await fetch(`${base}/posts/legacy-plan`)).status, 404);

    // Approval re-checks the wording: a pending post that holds a blocked term cannot be approved.
    const rows2 = JSON.parse(readFileSync(file, 'utf8'));
    rows2.push({ id: 'bad-1', title: 'Melatonin deal', slug: 'melatonin-deal', status: 'pending', approval: { state: 'pending', requestedAt: '2026-01-01T00:00:00.000Z', requestedBy: 'x' }, blocks: [], createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' });
    writeFileSync(file, JSON.stringify(rows2));
    const refusedApproval = await call(base, owner, 'POST', '/admin/posts/bad-1/approve');
    assert.equal(refusedApproval.status, 422);
    assert.deepEqual(refusedApproval.data.terms, ['melatonin']);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).find((p) => p.id === 'bad-1').status, 'pending');
  });
});

test('review fixes: an authorised claim passes only as the whole sentence', () => {
  assert.equal(checkClaims(`${CLAIM_NB}`).ok, true);
  assert.equal(checkClaims(`${CLAIM_NB} og styrker beinene dine`).ok, false, 'an appended claim is refused');
  assert.equal(checkClaims(`${CLAIM_NB}, og forebygger sykdom`).ok, false);
  assert.equal(checkClaims(`${CLAIM_NB}. Fri frakt over 500 kr.`).ok, true, 'a separate plain sentence is not a claim');
});

test('review fixes: only the owner unflags a product, and a CSV import cannot leave a regulated product public', async () => {
  await withSite(REGULATED, async ({ base, owner }) => {
    const tea = await call(base, owner, 'POST', '/products', { name: 'Tea', price: '10', status: 'draft' });
    assert.equal((await call(base, owner, 'PUT', `/admin/compliance/products/${tea.data.id}`, { regulated: true })).status, 200);
    assert.equal((await postJson(`${base}/admin/users`, { username: 'staff3', password: 'staff-pass-2026', rank: 'employee' }, owner)).status, 201);
    const staff = await login(base, 'staff3', 'staff-pass-2026');
    assert.equal((await call(base, staff, 'PUT', `/admin/compliance/products/${tea.data.id}`, { regulated: false })).status, 403);
    assert.equal((await call(base, owner, 'GET', '/admin/compliance')).data.products.find((p) => p.id === tea.data.id)?.flagged, true, 'still flagged');
    const imp = await fetch(`${base}/shop/admin/products/import`, { method: 'POST', headers: { ...owner, 'Content-Type': 'text/csv' }, body: 'Type,Name,SKU,Regular price,Published\nsimple,Melatonin 1 mg,MEL-1,199,1\n' });
    assert.equal(imp.status, 200, await imp.text());
    const csv = await (await fetch(`${base}/shop/admin/products/export.csv`, { headers: owner })).text();
    const line = csv.split('\n').find((l) => l.includes('MEL-1'));
    assert.ok(line, 'imported');
    assert.equal((await call(base, owner, 'GET', '/products')).data.find((p) => p.sku === 'MEL-1').status, 'draft', 'held as a draft in the same step');
  });
});
