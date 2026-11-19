// The copyable recovery link in GET /email/recovery/intents.
import test from 'node:test';
import assert from 'node:assert/strict';
import { api, browser, createProduct, shopSettings } from './_shop-harness.js';
import { withEmailSite } from './_email-site.js';
import { tickAt } from './_email-recovery.js';
import { readIntents } from '../server/email/jobs.js';

const SELLER = { legalName: 'Nordlys Handel AS', orgNumber: '123 456 780', address: 'Storgata 1', postal: '0001', city: 'Teststed', email: 'post@example.com' };
const MIN = 60_000;

const rows = (dataPath) => readIntents(dataPath).items.filter((row) => row?.kind === 'cart-recovery');

test('the list gives an absolute recover link once a step is sent and none before', async () => {
  await withEmailSite(async ({ base, admin, cms, dataPath, email }) => {
    await shopSettings(base, admin, { checkout: { reminderConsent: true }, seller: SELLER });
    const saved = await api(base, admin, 'PUT', '/email/settings', { recovery: { steps: [{ delayMinutes: 60 }, { delayMinutes: 1440 }] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const product = await createProduct(base, admin, { name: 'Lue', price: 300, stockQty: 50 });
    const v = browser(base);
    await v.post('/cart/add', { product: product.id });
    await v.get('/cart');
    await v.postJson('/cart/options', { email: 'lenke@example.com', consent: true });
    assert.ok(['cart', 'checkout'].includes(rows(dataPath)[0].origin), 'intents store the capture point, not a URL');

    const before = await api(base, admin, 'GET', '/email/recovery/intents');
    assert.equal(before.data.items[0].recoverUrl, '', 'no step sent yet');

    const T = Date.parse(rows(dataPath)[0].lastActivityAt) + 61 * MIN;
    await tickAt(cms, T);
    await tickAt(cms, T + 61 * MIN);
    assert.equal(email.sends.filter((s) => s.kind === 'cart-recovery').length, 1);

    const after = await api(base, admin, 'GET', '/email/recovery/intents');
    const url = after.data.items[0].recoverUrl;
    assert.match(url, /^https?:\/\/[^/]+\/api\/cms\/cart\/recover\?token=[\w-]+$/);
    const sentHtml = email.sends.find((s) => s.kind === 'cart-recovery').html;
    assert.ok(sentHtml.includes(url.replace(/&/g, '&amp;')) || sentHtml.includes(url), 'same link the mail carries');
  });
});
