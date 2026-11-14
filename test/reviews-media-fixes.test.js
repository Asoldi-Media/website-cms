import test from 'node:test';
import assert from 'node:assert/strict';

import { join } from 'node:path';
import { api, browser, createProduct, payStripe, withShop } from './_shop-harness.js';
import { registerReferenceHook } from '../server/reviews.js';
import { imageSize } from '../server/image-size.js';
import { importJsx } from './_jsx.js';

function bigHeadJpeg() {
  const seg = (marker, len) => Buffer.concat([Buffer.from([0xff, marker, (len >> 8) & 255, len & 255]), Buffer.alloc(len - 2, 1)]);
  const sof = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 10, 0, 20, 1, 1, 0x11, 0]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe1, 65535), seg(0xe2, 65535), sof, Buffer.from([0xff, 0xd9])]);
}

async function reviewed(base, admin, extra = {}, hub = null) {
  const bag = await createProduct(base, admin, { name: 'Veske', price: 600, reviewsEnabled: true });
  const v = browser(base);
  if (hub) {
    const b = browser(base);
    assert.equal((await b.post('/cart/add', { product: bag.id })).status, 303);
    const start = await b.post('/checkout', { provider: 'stripe', terms: '1', email: 'kari@example.com' });
    const id = start.location.split('/').pop();
    hub.sessions.get(id).customerEmail = 'kari@example.com';
    assert.equal((await payStripe(hub, b, id)).status, 200);
  }
  const res = await v.postJson('/reviews', { product: bag.id, rating: 5, name: 'Kari', email: 'kari@example.com', text: 'Fin', publishAsReference: true, ...extra });
  assert.equal(res.status, 201);
  const rows = (await api(base, admin, 'GET', '/shop/admin/reviews')).data;
  return { bag, row: rows.find((r) => r.email === 'kari@example.com'), v };
}

test('a typed buyer address does not give a verified badge', async () => {
  await withShop(async ({ base, admin, hub }) => {
    const { row } = await reviewed(base, admin, {}, hub);
    assert.equal(row.verified, false);
    assert.equal(row.verifiedBy, 'none');
  });
});

test('featuring needs an approved review and runs the hook once', async () => {
  await withShop(async ({ base, admin }) => {
    const { row } = await reviewed(base, admin);
    const seen = [];
    const off = registerReferenceHook((p) => seen.push(p));
    try {
      const put = (b) => api(base, admin, 'PUT', `/shop/admin/reviews/${row.id}`, b);
      assert.equal((await put({ featured: true })).status, 400, 'pending');
      assert.equal((await put({ status: 'rejected', rejectReason: 'spam', featured: true })).status, 400, 'rejected');
      assert.equal(seen.length, 0);
      assert.equal((await put({ status: 'approved', featured: true })).status, 200);
      assert.equal((await put({ featured: true })).status, 200);
      assert.equal(seen.length, 1, 'repeat does not call the hook again');
      const rej = await put({ status: 'rejected', rejectReason: 'spam' });
      assert.equal(rej.status, 200);
      assert.equal(rej.data.featured, false, 'rejection clears featured');
    } finally {
      off();
    }
  });
});

test('the feature button is off unless approved and not yet featured', async () => {
  const { featureReferenceDisabled } = await importJsx(`export { featureReferenceDisabled } from './client/panels/reviews/ReviewsPage.jsx';`);
  assert.equal(featureReferenceDisabled({ publishAsReference: true, status: 'pending' }), true);
  assert.equal(featureReferenceDisabled({ publishAsReference: true, status: 'approved', featured: true }), true);
  assert.equal(featureReferenceDisabled({ publishAsReference: true, status: 'approved' }), false);
});

test('a hidden product has no public review list', async () => {
  await withShop(async ({ base, admin }) => {
    const { bag, row, v } = await reviewed(base, admin);
    await api(base, admin, 'PUT', `/shop/admin/reviews/${row.id}`, { status: 'approved' });
    assert.equal((await v.get(`/reviews?product=${bag.id}`)).data.items.length, 1);
    const hid = await api(base, admin, 'PUT', `/products/${bag.id}`, { status: 'draft' });
    assert.equal(hid.status, 200, JSON.stringify(hid.data));
    const after = await v.get(`/reviews?product=${bag.id}`);
    assert.equal(after.data.items.length, 0);
    assert.equal(after.data.aggregate.onsite.count, 0);
  });
});

test('a JPEG whose size header sits after 128 KB of segments is measured', () => {
  const jpg = bigHeadJpeg();
  const size = imageSize(jpg);
  assert.equal(size.width, 20);
  assert.equal(size.height, 10);
});

test('upload stores a measured big-head JPEG and clamps credit and caption', async () => {
  const { default: express } = await import('express');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { default: createCmsRoutes } = await import('../server/routes.js');
  const { TEST_ADMIN_PASSWORD } = await import('./_admin.js');
  const root = mkdtempSync(join(tmpdir(), 'asoldi-media-fix-'));
  const app = express();
  app.use(express.json());
  app.use('/api/cms', createCmsRoutes({ dataPath: root, hubUrl: '', siteKey: 'test-site', adminSecret: 'test-secret' }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  try {
    const login = await fetch(`${base}/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }) });
    const auth = { Authorization: `Bearer ${(await login.json()).token}` };
    const form = new FormData();
    form.append('files', new Blob([bigHeadJpeg()], { type: 'image/jpeg' }), 'big.jpg');
    form.append('credit', 'c'.repeat(5000));
    form.append('caption', 'k'.repeat(5000));
    const up = await fetch(`${base}/media`, { method: 'POST', headers: auth, body: form });
    assert.equal(up.status, 201);
    const item = (await up.json()).items[0];
    assert.equal(item.width, 20);
    assert.equal(item.height, 10);
    assert.ok(item.credit.length <= 300 && item.credit.length > 0);
    assert.ok(item.caption.length <= 1000 && item.caption.length > 0);
    const patched = await fetch(`${base}/media/${encodeURIComponent(item.name)}`, { method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ credit: 'x'.repeat(9000), caption: 'y'.repeat(9000) }) });
    const next = (await patched.json()).item;
    assert.ok(next.credit.length <= 300 && next.caption.length <= 1000);
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
  }
});
