// Account pages and the withdrawal form render in the site shell.
import test from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './_shop-harness.js';
import { SHELL_FOOTER, SHELL_HEADER, withStorefrontSite } from './_storefront-site.js';

const regions = (html) => (html.match(/data-cms-region="main"/g) || []).length;

test('/min-side and a failed login render in the site shell', async () => {
  await withStorefrontSite(async ({ origin }) => {
    const v = browser(origin);
    const page = await v.get('/min-side');
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(SHELL_HEADER));
    assert.ok(page.text.includes(SHELL_FOOTER));
    assert.equal(regions(page.text), 1);
    assert.match(page.text, /data-cms-page-kind="account"/);
    assert.match(page.text, /<form method="post" action="\/api\/cms\/account\/login">/);
    assert.match(page.text, /<input id="email" type="email" name="email"/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('etag'), null);
    const legacy = await v.get('/api/cms/account');
    assert.equal(legacy.status, 200);
    assert.equal(legacy.headers.get('cache-control'), 'no-store');
    assert.equal(legacy.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(legacy.headers.get('etag'), null);
    const bad = await v.post('/api/cms/account/login', { email: 'nei' });
    assert.equal(bad.status, 400);
    assert.ok(bad.text.includes(SHELL_HEADER));
    assert.ok(bad.text.includes(SHELL_FOOTER));
    assert.equal(regions(bad.text), 1);
    assert.match(bad.text, /data-cms-page-kind="account"/);
    assert.match(bad.text, /Ugyldig e-post/);
  });
});

test('the withdrawal form is served in the shell and accepts a post', async () => {
  await withStorefrontSite(async ({ origin }) => {
    const v = browser(origin);
    const form = await v.get('/api/cms/angreskjema?order=1001');
    assert.equal(form.status, 200);
    assert.ok(form.text.includes(SHELL_HEADER));
    assert.ok(form.text.includes(SHELL_FOOTER));
    assert.equal(regions(form.text), 1);
    assert.match(form.text, /data-cms-page-kind="account"/);
    assert.match(form.text, /<form method="post" action="\/api\/cms\/angreskjema">/);
    assert.match(form.text, /value="1001"/);
    const sent = await v.post('/api/cms/angreskjema', {
      order: '1001',
      email: 'buyer@example.no',
      name: 'Test Buyer',
      text: 'Please cancel this order.',
    });
    assert.equal(sent.status, 200);
    assert.ok(sent.text.includes(SHELL_HEADER));
    assert.ok(sent.text.includes(SHELL_FOOTER));
    assert.equal(regions(sent.text), 1);
    assert.match(sent.text, /data-cms-page-kind="account"/);
    assert.match(sent.text, /Angreskjemaet er mottatt/);
  });
});
