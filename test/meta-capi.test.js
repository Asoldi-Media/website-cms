/**
 * Meta Conversions API: a stub stands in for Graph. Nothing here calls Facebook.
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventBus, eventCursorsPath } from '../server/events.js';
import {
    CAPI_LOG_DAYS, CAPI_PENDING_DAYS, CAPI_PENDING_MAX, META_GRAPH_VERSION,
    capiLogPath, capiPendingPath, checkoutCapiFields, configureMetaCapi,
    hashIdentifier, listCapiDeliveries, metaEventsUrl, normalizePhone, readCapiToken,
    sendMetaTestEvent, setMetaGraphEndpoint,
} from '../server/integrations/meta-capi.js';
import { createIntegrationSettings } from '../server/integrations/scripts.js';
import { createPrivacyRegistry } from '../server/privacy/registry.js';
import { siteSettingsPath, createSiteSettings } from '../server/settings-spec.js';
import createCmsRoutes from '../server/routes.js';
import { api, browser, createProduct, employee, payStripe, withShop } from './_shop-harness.js';

const TOKEN = 'capi-token-example';
const PIXEL = '1234567890123';
const IP = '203.0.113.44';
const EMAIL = '  Kari.Æsen@Example.INVALID ';
const EMAIL_NORM = 'kari.æsen@example.invalid';
const OTHER = 'other@example.invalid';
const DAY = 24 * 60 * 60 * 1000;

function sha(value) {
    return createHash('sha256').update(value).digest('hex');
}

const EM = sha(EMAIL_NORM);
const PH = sha('4790000000');

function site() {
    const dir = mkdtempSync(join(tmpdir(), 'cms-capi-'));
    mkdirSync(join(dir, 'cms', 'private'), { recursive: true });
    return dir;
}

function writeJson(file, value) {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
}

function readJson(file) {
    return JSON.parse(readFileSync(file, 'utf8'));
}

/** Relative paths under dir whose bytes contain needle. */
function filesWith(dir, needle) {
    const found = [];
    const walk = (current) => {
        for (const name of readdirSync(current)) {
            const full = join(current, name);
            if (statSync(full).isDirectory())
                walk(full);
            else if (readFileSync(full).includes(needle))
                found.push(full.slice(dir.length + 1));
        }
    };
    if (existsSync(dir))
        walk(dir);
    return found.sort();
}

function listenStub() {
    const hits = [];
    const server = createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let body = null;
            try {
                body = JSON.parse(raw);
            }
            catch {
                body = { raw };
            }
            hits.push({ url: req.url || '', body });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end('{"events_received":1}');
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({
                hits,
                url: `http://127.0.0.1:${port}/events`,
                close: () => new Promise((done) => server.close(done)),
            });
        });
    });
}

function fakeReq({ marketing = false, ip = IP } = {}) {
    const consent = encodeURIComponent(JSON.stringify({ v: 1, analytics: false, marketing, embeds: [] }));
    return {
        headers: {
            cookie: `cms_consent=${consent}; _fbp=fb.1.1700000000000.1234567890; _fbc=fb.1.1700000000000.AbCdEf`,
            'user-agent': 'TestBrowser/1.0',
            'x-forwarded-for': ip,
        },
        socket: { remoteAddress: '127.0.0.1' },
    };
}

function writeShop(dir, { marketing = true, regulated = false, pixel = PIXEL, pending = true, checkoutIp = true } = {}) {
    writeJson(join(dir, 'cms', 'site-settings.json'), {
        sections: {
            integrations: {
                ...(pixel ? { metaPixelId: pixel } : {}),
                metaTestEventCode: 'TEST12345',
                consent: { privacyUrl: 'https://shop.example/personvern' },
            },
            legal: { privacyUrl: 'https://shop.example/personvern' },
            ...(regulated ? { compliance: { regulated: true } } : {}),
        },
    });
    mkdirSync(join(dir, 'cms', 'private', 'secrets'), { recursive: true });
    writeFileSync(join(dir, 'cms', 'private', 'secrets', 'meta-capi-token'), `${TOKEN}\n`);
    writeJson(join(dir, 'cms', 'categories.json'), [{ id: 'cat1', name: 'Drikke' }]);
    writeJson(join(dir, 'cms', 'products.json'), [{ id: 'p1', name: 'Blåbærsaft', categoryId: 'cat1' }]);
    writeJson(join(dir, 'cms', 'orders.json'), [{
        id: 'ord_1',
        number: '1001',
        totalMinor: 10000,
        currency: 'nok',
        customerEmail: EMAIL,
        customerPhone: ' +47 900 00 000 ',
        checkoutRef: 'chk_1',
        purchasedAt: '2026-12-03T10:00:00.000Z',
        lines: [{ productId: 'p1', name: 'Blåbærsaft', quantity: 1 }],
    }]);
    const checkout = {
        ref: 'chk_1',
        email: EMAIL_NORM,
        consent: true,
        consentEvidence: { marketing: { ticked: true, text: 'Ja takk til e-post' } },
        consentSnapshot: { v: 1, analytics: false, marketing },
        ipHash: 'h:abc',
        status: 'paid',
    };
    if (checkoutIp)
        checkout.ip = IP;
    writeJson(join(dir, 'cms', 'checkouts.json'), [checkout]);
    if (pending) {
        writeJson(join(dir, 'cms', 'private', 'capi-pending.json'), [{
            ref: 'chk_1',
            at: new Date().toISOString(),
            ip: IP,
            ua: 'TestBrowser/1.0',
            fbp: 'fb.1.1700000000000.1234567890',
            fbc: 'fb.1.1700000000000.AbCdEf',
            emailHash: EM,
        }]);
    }
}

function addPaidOrder(dir, { id, number, ref }) {
    const orders = readJson(join(dir, 'cms', 'orders.json'));
    orders.push({ ...orders[0], id, number, checkoutRef: ref });
    writeJson(join(dir, 'cms', 'orders.json'), orders);
    const checkouts = readJson(join(dir, 'cms', 'checkouts.json'));
    checkouts.push({ ...checkouts[0], ref });
    writeJson(join(dir, 'cms', 'checkouts.json'), checkouts);
}

function switchFile(dir) {
    return join(dir, 'cms', 'private', 'state', 'capi-switch.json');
}

async function deliver(dir, { feature = true, endpoint = '' } = {}) {
    const warnings = [];
    configureMetaCapi({ dataPath: dir, featureOn: () => feature, endpoint });
    const bus = createEventBus({ dataPath: dir, autoDispatch: false, log: { warn: (message) => warnings.push(String(message)) } });
    assert.equal(bus.hasDurable(), feature === true);
    bus.emit('order.paid', { orderId: 'ord_1', checkoutRef: 'chk_1', number: '1001' });
    const stats = await bus.dispatch();
    return { warnings, stats, bus };
}

test('the Graph version is pinned and a test can replace the address', () => {
    assert.equal(META_GRAPH_VERSION, 'v27.0');
    assert.equal(metaEventsUrl(PIXEL, ''), `https://graph.facebook.com/v27.0/${PIXEL}/events`);
    assert.equal(metaEventsUrl(PIXEL, 'http://127.0.0.1:9/events'), 'http://127.0.0.1:9/events');
});

test('the address hash is SHA-256 of the trimmed lower-case text, including æ', () => {
    assert.equal(hashIdentifier(EMAIL), EM);
    assert.equal(hashIdentifier(''), '');
    assert.equal(hashIdentifier('   '), '');
});

test('a paid order is one Purchase whose event id is the order number', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    const { stats, bus } = await deliver(dir, { endpoint: graph.url });
    assert.equal(stats.failed, 0);
    assert.equal(graph.hits.length, 1);
    const hit = graph.hits[0];
    assert.equal(hit.url.includes(TOKEN), false);
    assert.equal(hit.body.access_token, TOKEN);
    assert.equal(hit.body.test_event_code, 'TEST12345');
    const event = hit.body.data[0];
    assert.equal(event.event_name, 'Purchase');
    assert.equal(event.event_id, 'order_1001');
    assert.equal(event.action_source, 'website');
    assert.deepEqual(event.user_data.em, [EM]);
    assert.deepEqual(event.user_data.ph, [PH]);
    assert.equal(event.user_data.client_ip_address, IP);
    assert.equal(event.custom_data.value, 100);
    assert.equal(event.custom_data.currency, 'NOK');
    assert.deepEqual(event.custom_data.content_ids, ['p1']);
    assert.equal(event.custom_data.content_name, 'Blåbærsaft');
    assert.equal(event.custom_data.content_category, 'Drikke');
    assert.deepEqual(readJson(capiPendingPath(dir)), []);
    const checkout = readJson(join(dir, 'cms', 'checkouts.json'))[0];
    assert.equal('ip' in checkout, false);
    assert.equal(JSON.stringify(checkout).includes(IP), false);
    const log = readFileSync(capiLogPath(dir), 'utf8');
    assert.equal(log.includes(TOKEN), false);
    assert.equal(log.includes(EMAIL_NORM), false);
    assert.equal(log.includes('emailHash'), false);
    assert.equal(log.includes(EM), false);
    assert.equal(log.includes(IP), false);
    assert.equal(log.includes('TestBrowser'), false);
    assert.deepEqual(filesWith(dir, TOKEN), ['cms/private/secrets/meta-capi-token']);
    bus.emit('order.paid', { orderId: 'ord_1', checkoutRef: 'chk_1', number: '1001' });
    await bus.dispatch();
    assert.equal(graph.hits.length, 1, 'a second delivery of the same order does not send again');
});

test('no call without banner marketing consent, even when the e-mail box is ticked', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir, { marketing: false });
    const { stats } = await deliver(dir, { endpoint: graph.url });
    assert.equal(stats.delivered, 1, 'the event is consumed so it is not retried');
    assert.equal(graph.hits.length, 0);
    assert.deepEqual(readJson(capiPendingPath(dir)), []);
    const checkout = readJson(join(dir, 'cms', 'checkouts.json'))[0];
    assert.equal(checkout.consent, true);
    assert.equal(checkout.consentEvidence.marketing.ticked, true);
    assert.equal(checkout.consentSnapshot.marketing, false);
    assert.equal('ip' in checkout, false);
    assert.equal(JSON.stringify(checkout).includes(IP), false);
});

test('a regulated shop sends no product name and no category', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir, { regulated: true });
    await deliver(dir, { endpoint: graph.url });
    assert.equal(graph.hits.length, 1);
    const data = graph.hits[0].body.data[0].custom_data;
    assert.deepEqual(Object.keys(data).sort(), ['content_ids', 'currency', 'value']);
    const blob = JSON.stringify(graph.hits[0].body.data[0]);
    assert.equal(blob.includes('Blåbærsaft'), false);
    assert.equal(blob.includes('Drikke'), false);
    assert.equal(blob.includes('content_name'), false);
    assert.equal(blob.includes('content_category'), false);
});

test('with the feature off or no pixel id, nothing is sent or stored', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    const before = readFileSync(capiPendingPath(dir), 'utf8');
    const checkoutBefore = readFileSync(join(dir, 'cms', 'checkouts.json'), 'utf8');
    await deliver(dir, { feature: false, endpoint: graph.url });
    assert.equal(graph.hits.length, 0);
    assert.equal(readFileSync(capiPendingPath(dir), 'utf8'), before);
    assert.equal(readFileSync(join(dir, 'cms', 'checkouts.json'), 'utf8'), checkoutBefore);
    assert.deepEqual(checkoutCapiFields(fakeReq({ marketing: true }), { dataPath: dir, email: EMAIL, ref: 'chk_new' }), {});

    const bare = site();
    t.after(() => rmSync(bare, { recursive: true, force: true }));
    writeShop(bare, { pixel: '', pending: false, checkoutIp: false });
    configureMetaCapi({ dataPath: bare, featureOn: () => true, endpoint: graph.url });
    assert.deepEqual(checkoutCapiFields(fakeReq({ marketing: true }), { dataPath: bare, email: EMAIL, ref: 'chk_new' }), {});
    assert.equal(existsSync(capiPendingPath(bare)), false);
    const bus = createEventBus({ dataPath: bare, autoDispatch: false });
    bus.emit('order.paid', { orderId: 'ord_1', checkoutRef: 'chk_1' });
    await bus.dispatch();
    assert.equal(graph.hits.length, 0);
    assert.equal(existsSync(capiPendingPath(bare)), false);
});

test('the checkout stores the banner snapshot and parks the address only after marketing consent', (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeJson(join(dir, 'cms', 'site-settings.json'), {
        sections: { integrations: { metaPixelId: PIXEL, consent: { privacyUrl: 'https://shop.example/personvern' } } },
    });
    configureMetaCapi({ dataPath: dir, featureOn: () => true });
    const refused = checkoutCapiFields(fakeReq({ marketing: false }), { dataPath: dir, email: EMAIL, ref: 'chk_no' });
    assert.equal(refused.consentSnapshot.marketing, false);
    assert.match(refused.ipHash, /^h:[0-9a-f]{32}$/);
    assert.equal('ip' in refused, false);
    assert.equal(existsSync(capiPendingPath(dir)), false);
    const granted = checkoutCapiFields(fakeReq({ marketing: true }), { dataPath: dir, email: EMAIL, ref: 'chk_yes' });
    assert.equal(granted.consentSnapshot.marketing, true);
    assert.equal(JSON.stringify(granted).includes(IP), false);
    const rows = readJson(capiPendingPath(dir));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].ref, 'chk_yes');
    assert.equal(rows[0].ip, IP);
    assert.equal(rows[0].emailHash, EM);
    assert.equal(rows[0].fbp, 'fb.1.1700000000000.1234567890');
    assert.equal(readFileSync(capiPendingPath(dir), 'utf8').includes('Kari'), false);
    assert.equal(readFileSync(capiPendingPath(dir), 'utf8').includes(EMAIL_NORM), false);
});

test('the access key is refused without a privacy page and never comes back in a read', async (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const settings = createSiteSettings(dir);
    const integrations = createIntegrationSettings({ siteSettings: settings, dataPath: dir });
    const denied = integrations.meta.write({ metaPixelId: PIXEL, testEventCode: 'TEST12345', capiToken: TOKEN }, integrations.meta.read().rev);
    assert.equal(denied.status, 400);
    assert.equal(denied.body.errors.privacyUrl, 'privacyUrl');
    assert.equal(readCapiToken(dir), '');
    const consent = integrations.consent.read();
    assert.equal(integrations.consent.write({ ...consent.values, privacyUrl: 'https://shop.example/personvern' }, consent.rev).status, 200);
    assert.equal(integrations.meta.write({ metaPixelId: PIXEL, capiToken: TOKEN, testEventCode: 'TEST12345' }, 'not-the-rev').status, 409);
    const saved = integrations.meta.write({ metaPixelId: PIXEL, capiToken: TOKEN, testEventCode: 'TEST12345' }, integrations.meta.read().rev);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.values.tokenSet, true);
    assert.equal(JSON.stringify(saved.body).includes(TOKEN), false);
    assert.equal(JSON.stringify(integrations.meta.read()).includes(TOKEN), false);
    assert.equal(JSON.stringify(integrations.integrations.read()).includes(TOKEN), false);
    assert.equal(readFileSync(siteSettingsPath(dir), 'utf8').includes(TOKEN), false);
    assert.equal(readCapiToken(dir), TOKEN);
    if (process.platform !== 'win32')
        assert.equal(statSync(join(dir, 'cms', 'private', 'secrets', 'meta-capi-token')).mode & 0o777, 0o600);
    const kept = integrations.meta.write({ metaPixelId: PIXEL, capiToken: '', testEventCode: 'TEST12345' }, integrations.meta.read().rev);
    assert.equal(kept.status, 200);
    assert.equal(readCapiToken(dir), TOKEN);
    settings.write('integrations', { ...settings.read().integrations, capiToken: TOKEN, accessToken: TOKEN });
    const view = integrations.integrations.read();
    assert.equal(JSON.stringify(view).includes(TOKEN), false);
    assert.equal(integrations.integrations.write(view.values, view.rev).status, 200);
    assert.equal(readFileSync(siteSettingsPath(dir), 'utf8').includes(TOKEN), false);
    assert.equal(readCapiToken(dir), TOKEN);
});

test('a failed send does not write the access key into the event log', async (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeShop(dir);
    const dead = createServer((req, res) => {
        req.resume();
        res.destroy();
    });
    await new Promise((resolve) => dead.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => dead.close(resolve)));
    const { port } = dead.address();
    const { warnings } = await deliver(dir, { endpoint: `http://127.0.0.1:${port}/events` });
    const cursors = readFileSync(join(dir, 'cms', 'private', 'state', 'events-cursors.json'), 'utf8');
    assert.equal(cursors.includes(TOKEN), false);
    assert.equal(warnings.join('\n').includes(TOKEN), false);
    assert.deepEqual(filesWith(dir, TOKEN), ['cms/private/secrets/meta-capi-token']);
});

test('pending rows last 7 days and the send log 30, and an erase removes one person', async (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // The stores also read the real clock, so the test follows it instead of a fixed day.
    const now = Date.now();
    const otherHash = sha(OTHER);
    writeJson(join(dir, 'cms', 'checkouts.json'), [
        { ref: 'chk_old', email: EMAIL_NORM },
        { ref: 'chk_fresh', email: OTHER },
    ]);
    writeJson(capiPendingPath(dir), [
        { ref: 'chk_old', at: new Date(now - 8 * DAY).toISOString(), ip: IP, emailHash: EM },
        { ref: 'chk_fresh', at: new Date(now - DAY).toISOString(), ip: '203.0.113.45', emailHash: otherHash },
    ]);
    writeJson(capiLogPath(dir), [
        { at: new Date(now - 31 * DAY).toISOString(), eventId: 'order_1', ref: 'chk_old', emailHash: EM, ok: true },
        { at: new Date(now - DAY).toISOString(), eventId: 'order_2', ref: 'chk_fresh', emailHash: otherHash, ok: true },
    ]);
    const registry = createPrivacyRegistry({ dataPath: dir });
    const listed = registry.list();
    assert.equal(listed.find((row) => row.id === 'capi-pending').retention.days, CAPI_PENDING_DAYS);
    assert.equal(listed.find((row) => row.id === 'capi-log').retention.days, CAPI_LOG_DAYS);
    assert.equal(CAPI_PENDING_DAYS, 7);
    assert.equal(CAPI_LOG_DAYS, 30);
    const report = await registry.applyRetention(now, { mode: 'report' });
    assert.equal(report.stores['capi-pending'].candidates, 1);
    assert.equal(report.stores['capi-log'].candidates, 1);
    assert.equal(report.mode, 'report');
    assert.equal(report.stores['capi-pending'].removed, 1, 'rows deleted while counting are not reported as 0 removed');
    assert.equal(registry.retentionHeartbeat().removed['capi-pending'], 1);
    assert.deepEqual(readJson(capiPendingPath(dir)).map((row) => row.ref), ['chk_fresh'], 'a raw address is deleted after 7 days even in report mode');
    const removed = await registry.applyRetention(now, { mode: 'delete' });
    assert.equal(removed.stores['capi-pending'].removed, 0);
    assert.equal(removed.stores['capi-log'].removed, 1);
    assert.deepEqual(readJson(capiPendingPath(dir)).map((row) => row.ref), ['chk_fresh']);
    assert.deepEqual(readJson(capiLogPath(dir)).map((row) => row.eventId), ['order_2']);

    const eraseDir = site();
    t.after(() => rmSync(eraseDir, { recursive: true, force: true }));
    mkdirSync(join(eraseDir, 'cms', 'private', 'secrets'), { recursive: true });
    writeFileSync(join(eraseDir, 'cms', 'private', 'secrets', 'meta-capi-token'), `${TOKEN}\n`);
    writeJson(join(eraseDir, 'cms', 'checkouts.json'), [
        { ref: 'chk_kari', email: EMAIL_NORM },
        { ref: 'chk_other', email: OTHER },
    ]);
    writeJson(capiPendingPath(eraseDir), [
        { ref: 'chk_kari', at: new Date(now).toISOString(), ip: IP, ua: 'TestBrowser/1.0', emailHash: EM },
        { ref: 'chk_other', at: new Date(now).toISOString(), ip: '203.0.113.45', emailHash: otherHash },
    ]);
    writeJson(capiLogPath(eraseDir), [
        { at: new Date(now).toISOString(), eventId: 'order_1001', ref: 'chk_kari', emailHash: EM, ok: true },
        { at: new Date(now).toISOString(), eventId: 'order_1002', ref: 'chk_other', emailHash: otherHash, ok: true },
    ]);
    const privacy = createPrivacyRegistry({ dataPath: eraseDir });
    const exported = await privacy.exportFor(EMAIL_NORM);
    assert.equal(JSON.stringify(exported).includes(TOKEN), false);
    assert.equal(JSON.stringify(exported.stores['capi-log']).includes(EMAIL_NORM), false);
    assert.equal(exported.stores['capi-pending'][0].ip, IP);
    assert.equal(exported.stores['capi-pending'][0].emailHash, undefined);
    const erased = await privacy.erase(EMAIL_NORM);
    assert.equal(erased.results['capi-pending'].removed, 1);
    assert.equal(erased.results['capi-log'].removed, 1);
    assert.deepEqual(readJson(capiPendingPath(eraseDir)).map((row) => row.ref), ['chk_other']);
    assert.deepEqual(readJson(capiLogPath(eraseDir)).map((row) => row.eventId), ['order_1002']);
    assert.deepEqual(filesWith(eraseDir, TOKEN), ['cms/private/secrets/meta-capi-token']);
});

test('checkout sends a Purchase only after the banner grants marketing, and the key stays hidden', async (t) => {
    const graph = await listenStub();
    t.after(() => graph.close());
    await withShop(async ({ base, root, hub, admin, cms }) => {
        setMetaGraphEndpoint(root, graph.url);
        const open = await fetch(`${base}/admin/settings/integrations/meta`);
        assert.equal(open.status, 401);

        const category = await api(base, admin, 'POST', '/categories', { name: 'Drikke' });
        assert.equal(category.status, 201, JSON.stringify(category.data));
        const product = await createProduct(base, admin, { name: 'Blåbærsaft', price: 100, stockQty: 8, categoryId: category.data.id });

        const quiet = await startCheckout(base, hub, product.id, { email: 'skip@example.invalid', consent: '1', marketing: '1' });
        const quietRow = checkoutRow(root, quiet.ref);
        assert.equal(quietRow.consentSnapshot, undefined);
        assert.equal(quietRow.consent, true);
        assert.equal(JSON.stringify(quietRow).includes('127.0.0.1'), false);
        assert.equal(pendingRows(root).some((row) => row.ref === quiet.ref), false);
        await quiet.visitor.get(`/checkout/cancel?ref=${quiet.ref}`);

        const features = await api(base, admin, 'GET', '/features');
        const turned = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'integrations.metaCapi': true } });
        assert.equal(turned.status, 200, JSON.stringify(turned.data));
        assert.equal(turned.data.effective['integrations.metaCapi'], true);

        const noPixel = await startCheckout(base, hub, product.id, { email: 'skip@example.invalid', consent: '1', marketing: '1' });
        assert.equal(checkoutRow(root, noPixel.ref).consentSnapshot, undefined);
        assert.equal(pendingRows(root).some((row) => row.ref === noPixel.ref), false);
        await noPixel.visitor.get(`/checkout/cancel?ref=${noPixel.ref}`);
        assert.equal(graph.hits.length, 0);

        const meta = await api(base, admin, 'GET', '/admin/settings/integrations/meta');
        const tooSoon = await api(base, admin, 'PUT', '/admin/settings/integrations/meta', {
            rev: meta.data.rev,
            values: { metaPixelId: PIXEL, testEventCode: 'TEST12345', capiToken: TOKEN },
        });
        assert.equal(tooSoon.status, 400, JSON.stringify(tooSoon.data));
        assert.equal(tooSoon.data.errors.privacyUrl, 'privacyUrl');

        const consent = await api(base, admin, 'GET', '/admin/settings/consent');
        const savedConsent = await api(base, admin, 'PUT', '/admin/settings/consent', {
            rev: consent.data.rev,
            values: { ...consent.data.values, privacyUrl: 'https://shop.example/personvern' },
        });
        assert.equal(savedConsent.status, 200, JSON.stringify(savedConsent.data));
        const again = await api(base, admin, 'GET', '/admin/settings/integrations/meta');
        const saved = await api(base, admin, 'PUT', '/admin/settings/integrations/meta', {
            rev: again.data.rev,
            values: { metaPixelId: PIXEL, testEventCode: 'TEST12345', capiToken: TOKEN },
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.equal(saved.data.values.tokenSet, true);
        assert.equal(JSON.stringify(saved.data).includes(TOKEN), false);
        const reread = await api(base, admin, 'GET', '/admin/settings/integrations/meta');
        const scripts = await api(base, admin, 'GET', '/admin/settings/integrations');
        assert.equal(JSON.stringify(reread.data).includes(TOKEN), false);
        assert.equal(JSON.stringify(scripts.data).includes(TOKEN), false);
        assert.equal(readFileSync(join(root, 'cms', 'site-settings.json'), 'utf8').includes(TOKEN), false);
        assert.equal(readCapiToken(root), TOKEN);

        const staff = await employee(base, admin);
        const forbidden = await api(base, staff, 'PUT', '/admin/settings/integrations/meta', {
            rev: reread.data.rev,
            values: { metaPixelId: '99999999', capiToken: 'another-token-xx' },
        });
        assert.equal(forbidden.status, 403);
        assert.equal(readCapiToken(root), TOKEN);

        const ticked = await startCheckout(base, hub, product.id, { email: 'ticked@example.invalid', consent: '1', marketing: '1' });
        const tickedRow = checkoutRow(root, ticked.ref);
        assert.equal(tickedRow.consent, true);
        assert.equal(tickedRow.consentSnapshot.marketing, false);
        assert.equal('ip' in tickedRow, false);
        assert.equal(JSON.stringify(tickedRow).includes('127.0.0.1'), false);
        assert.equal(pendingRows(root).some((row) => row.ref === ticked.ref), false);
        await ticked.visitor.get(`/checkout/cancel?ref=${ticked.ref}`);

        const buyer = 'Buyer.Æsen@Example.invalid';
        const paid = await startCheckout(base, hub, product.id, {
            email: buyer,
            headers: { 'user-agent': 'TestBrowser/1.0' },
            cookies: {
                cms_consent: encodeURIComponent(JSON.stringify({ v: 1, analytics: false, marketing: true, embeds: [] })),
                _fbp: 'fb.1.1700000000000.1234567890',
                _fbc: 'fb.1.1700000000000.AbCdEf',
            },
        });
        const parked = pendingRows(root).find((row) => row.ref === paid.ref);
        assert.equal(parked.ip, '127.0.0.1');
        assert.equal(parked.ua, 'TestBrowser/1.0');
        assert.equal(parked.fbp, 'fb.1.1700000000000.1234567890');
        assert.equal(parked.emailHash, sha('buyer.æsen@example.invalid'));
        const beforePay = checkoutRow(root, paid.ref);
        assert.equal(beforePay.consentSnapshot.marketing, true);
        assert.equal(beforePay.consent, false);
        assert.equal(JSON.stringify(beforePay).includes('127.0.0.1'), false);
        assert.equal(JSON.stringify(beforePay).includes('fb.1'), false);

        assert.equal(graph.hits.length, 0);
        const done = await payStripe(hub, paid.visitor, paid.id);
        assert.equal(done.status, 200, done.text.slice(0, 200));
        await new Promise((resolve) => setImmediate(resolve));
        const running = cms.events.running();
        if (running)
            await running;
        await cms.events.dispatch();

        assert.equal(graph.hits.length, 1);
        const event = graph.hits[0].body.data[0];
        assert.equal(event.event_name, 'Purchase');
        assert.equal(event.event_id, 'order_1001');
        assert.deepEqual(event.user_data.em, [sha('buyer.æsen@example.invalid')]);
        assert.equal(event.user_data.client_ip_address, '127.0.0.1');
        assert.equal(event.custom_data.content_name, 'Blåbærsaft');
        assert.equal(event.custom_data.content_category, 'Drikke');
        assert.equal(graph.hits[0].url.includes(TOKEN), false);
        assert.equal(graph.hits[0].body.access_token, TOKEN);
        assert.equal(pendingRows(root).some((row) => row.ref === paid.ref), false);
        const after = checkoutRow(root, paid.ref);
        assert.equal(JSON.stringify(after).includes('127.0.0.1'), false);
        assert.equal('ip' in after, false);
        const log = readFileSync(capiLogPath(root), 'utf8');
        assert.equal(log.includes(TOKEN), false);
        assert.equal(log.includes('buyer.æsen@example.invalid'), false);
        assert.equal(log.includes('127.0.0.1'), false);

        await cms.sendHeartbeat();
        const beat = hub.heartbeats.at(-1);
        assert.equal(JSON.stringify(beat).includes(TOKEN), false);
        const exported = await cms.privacy.exportFor('buyer.æsen@example.invalid');
        assert.equal(JSON.stringify(exported).includes(TOKEN), false);
        assert.deepEqual(filesWith(root, TOKEN), ['cms/private/secrets/meta-capi-token']);
    });
});

function pendingRows(root) {
    const file = capiPendingPath(root);
    return existsSync(file) ? readJson(file) : [];
}

function checkoutRow(root, ref) {
    return readJson(join(root, 'cms', 'checkouts.json')).find((row) => row.ref === ref);
}

async function startCheckout(base, hub, productId, { email, consent, marketing, headers = {}, cookies = {} } = {}) {
    const visitor = browser(base);
    for (const [key, value] of Object.entries(cookies))
        visitor.jar.set(key, value);
    const add = await visitor.post('/cart/add', { product: productId, quantity: '1' });
    assert.equal(add.status, 303, add.text.slice(0, 200));
    const start = await visitor.post('/checkout', {
        provider: 'stripe',
        terms: '1',
        email,
        ...(consent ? { consent } : {}),
        ...(marketing ? { marketing } : {}),
    }, { headers });
    assert.equal(start.status, 303, start.text.slice(0, 300));
    const id = start.location.split('/').pop();
    const ref = new URL(hub.sessions.get(id).successUrl).searchParams.get('ref');
    return { visitor, id, ref };
}

function consentReq(cookie) {
    return {
        headers: {
            cookie: `cms_consent=${encodeURIComponent(JSON.stringify(cookie))}`,
            'user-agent': 'TestBrowser/1.0',
            'x-forwarded-for': IP,
        },
        socket: { remoteAddress: '127.0.0.1' },
    };
}

test('a phone keeps digits, drops a leading 00, and gains the country code when it is national', () => {
    assert.equal(normalizePhone('+47 900-00 000', 'NO'), '4790000000');
    assert.equal(normalizePhone('+4790000000', 'NO'), '4790000000');
    assert.equal(normalizePhone('0047 90000000', 'NO'), '4790000000');
    assert.equal(normalizePhone('900 00 000', 'NO'), '4790000000');
    assert.equal(normalizePhone(' - ', 'NO'), '');
    assert.equal(normalizePhone('', 'NO'), '');
});

test('FR, NL, BE and CH drop one leading 0 before the country code; Norway does not', () => {
    assert.equal(normalizePhone('06 12 34 56 78', 'FR'), '33612345678');
    assert.equal(normalizePhone('06 12 34 56 78', 'NL'), '31612345678');
    assert.equal(normalizePhone('0470 12 34 56', 'BE'), '32470123456');
    assert.equal(normalizePhone('079 123 45 67', 'CH'), '41791234567');
    assert.equal(normalizePhone('+33 6 12 34 56 78', 'FR'), '33612345678');
    assert.equal(normalizePhone('900 00 000', 'NO'), '4790000000');
    assert.equal(normalizePhone('01234567', 'NO'), '4701234567');
});

test('a trunk 0 written just after the country code is dropped for FR, NL, BE and CH', () => {
    assert.equal(normalizePhone('+31 (0)6 12345678', 'NL'), '31612345678');
    assert.equal(normalizePhone('0031 (0)6 12345678', 'NL'), '31612345678');
    assert.equal(normalizePhone('+31 6 12345678', 'NL'), '31612345678');
    assert.equal(normalizePhone('+33 (0)6 12 34 56 78', 'FR'), '33612345678');
    assert.equal(normalizePhone('+32 (0)470 12 34 56', 'BE'), '32470123456');
    assert.equal(normalizePhone('+41 (0)79 123 45 67', 'CH'), '41791234567');
    assert.equal(normalizePhone('+47 (0)900 00 000', 'NO'), '47090000000');
});

test('a trunk 0 right after the country code is dropped even when the rest is short', () => {
    assert.equal(normalizePhone('+32 (0)2 123 45 67', 'BE'), '3221234567');
    assert.equal(normalizePhone('0032 (0)2 123 45 67', 'BE'), '3221234567');
    assert.equal(normalizePhone('+33 (0)1 2', 'FR'), '3312');
    assert.equal(normalizePhone('+31 (0)6', 'NL'), '316');
    assert.equal(normalizePhone('+41 (0)7', 'CH'), '417');
});

test('a national number is sent with the calling code of the order', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    const orders = readJson(join(dir, 'cms', 'orders.json'));
    orders[0].customerPhone = '900 00 000';
    orders[0].country = 'NO';
    writeJson(join(dir, 'cms', 'orders.json'), orders);
    await deliver(dir, { endpoint: graph.url });
    assert.deepEqual(graph.hits[0].body.data[0].user_data.ph, [sha('4790000000')]);
    orders[0].customerPhone = ' - ';
    orders[0].customerEmail = '   ';
    writeJson(join(dir, 'cms', 'orders.json'), orders);
    writeJson(capiPendingPath(dir), [{ ref: 'chk_1', at: new Date().toISOString(), ip: IP, emailHash: EM }]);
    writeJson(capiLogPath(dir), []);
    const bus = createEventBus({ dataPath: dir, autoDispatch: false });
    bus.emit('order.paid', { orderId: 'ord_1', checkoutRef: 'chk_1', number: '1001' });
    await bus.dispatch();
    const again = graph.hits.at(-1).body.data[0].user_data;
    assert.equal('ph' in again, false);
    assert.equal('em' in again, false);
});

test('a visitor with no consent cookie is snapshotted at version 0', (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeJson(join(dir, 'cms', 'site-settings.json'), {
        sections: { integrations: { metaPixelId: PIXEL, consent: { version: 1, privacyUrl: 'https://shop.example/personvern' } } },
    });
    configureMetaCapi({ dataPath: dir, featureOn: () => true });
    const fields = checkoutCapiFields({
        headers: { 'user-agent': 'TestBrowser/1.0', 'x-forwarded-for': IP },
        socket: { remoteAddress: '127.0.0.1' },
    }, { dataPath: dir, email: 'a@example.invalid', ref: 'chk_none' });
    assert.equal(fields.consentSnapshot.marketing, false);
    assert.equal(fields.consentSnapshot.analytics, false);
    assert.equal(fields.consentSnapshot.v, 0);
});

test('an old consent version is not consent, and the snapshot keeps the cookie version', (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeJson(join(dir, 'cms', 'site-settings.json'), {
        sections: { integrations: { metaPixelId: PIXEL, consent: { version: 2, privacyUrl: 'https://shop.example/personvern' } } },
    });
    configureMetaCapi({ dataPath: dir, featureOn: () => true });
    const stale = checkoutCapiFields(consentReq({ v: 1, marketing: true }), { dataPath: dir, email: EMAIL, ref: 'chk_old' });
    assert.equal(stale.consentSnapshot.v, 1);
    assert.equal(stale.consentSnapshot.marketing, false);
    for (const cookie of [{ marketing: true }, { v: 0, marketing: true }, { v: 'x', marketing: true }]) {
        const fields = checkoutCapiFields(consentReq(cookie), { dataPath: dir, email: EMAIL, ref: `chk_${cookie.v ?? 'none'}` });
        assert.equal(fields.consentSnapshot.marketing, false, JSON.stringify(cookie));
    }
    assert.equal(existsSync(capiPendingPath(dir)), false);
    const current = checkoutCapiFields(consentReq({ v: 2, marketing: true }), { dataPath: dir, email: EMAIL, ref: 'chk_now' });
    assert.equal(current.consentSnapshot.v, 2);
    assert.equal(current.consentSnapshot.marketing, true);
    assert.equal(readJson(capiPendingPath(dir)).length, 1);
});

test('pending rows older than 7 days are dropped on write, and the oldest go when the file is full', (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeJson(join(dir, 'cms', 'site-settings.json'), {
        sections: { integrations: { metaPixelId: PIXEL, consent: { privacyUrl: 'https://shop.example/personvern' } } },
    });
    configureMetaCapi({ dataPath: dir, featureOn: () => true });
    writeJson(capiPendingPath(dir), [{ ref: 'chk_old', at: new Date(Date.now() - 8 * DAY).toISOString(), ip: IP }]);
    checkoutCapiFields(fakeReq({ marketing: true }), { dataPath: dir, email: EMAIL, ref: 'chk_new' });
    assert.deepEqual(readJson(capiPendingPath(dir)).map((row) => row.ref), ['chk_new']);
    const rows = [];
    for (let i = 0; i < CAPI_PENDING_MAX; i += 1)
        rows.push({ ref: `chk_${String(i).padStart(4, '0')}`, at: new Date(Date.now() - (CAPI_PENDING_MAX - i) * 1000).toISOString(), ip: IP });
    writeJson(capiPendingPath(dir), rows);
    checkoutCapiFields(fakeReq({ marketing: true }), { dataPath: dir, email: EMAIL, ref: 'chk_last' });
    const kept = readJson(capiPendingPath(dir));
    assert.equal(kept.length, CAPI_PENDING_MAX);
    assert.equal(kept.some((row) => row.ref === 'chk_0000'), false);
    assert.equal(kept.at(-1).ref, 'chk_last');
});

test('a purchase paid while the feature was off is not sent when it is turned on again', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    let on = true;
    configureMetaCapi({ dataPath: dir, endpoint: graph.url, featureOn: () => on });
    const first = createEventBus({ dataPath: dir, autoDispatch: false });
    assert.equal(first.hasDurable(), true);
    first.emit('order.paid', { orderId: 'ord_1', checkoutRef: 'chk_1', number: '1001' });
    // No off mark: a restart still delivers a purchase that was paid while the feature was on.
    const restarted = createEventBus({ dataPath: dir, autoDispatch: false });
    await restarted.dispatch();
    assert.equal(graph.hits.length, 1);
    on = false;
    restarted.emit('features.changed', { rev: 2, set: { 'integrations.metaCapi': false }, by: 'owner' });
    assert.equal(restarted.hasDurable(), false);
    const orders = readJson(join(dir, 'cms', 'orders.json'));
    orders.push({ ...orders[0], id: 'ord_2', number: '1002', checkoutRef: 'chk_2' });
    writeJson(join(dir, 'cms', 'orders.json'), orders);
    const checkouts = readJson(join(dir, 'cms', 'checkouts.json'));
    checkouts.push({ ...checkouts[0], ref: 'chk_2' });
    writeJson(join(dir, 'cms', 'checkouts.json'), checkouts);
    restarted.emit('order.paid', { orderId: 'ord_2', checkoutRef: 'chk_2', number: '1002' });
    await restarted.dispatch();
    assert.equal(graph.hits.length, 1);
    on = true;
    restarted.emit('features.changed', { rev: 3, set: { 'integrations.metaCapi': true }, by: 'owner' });
    await restarted.dispatch();
    assert.equal(graph.hits.length, 1);
    assert.equal(restarted.readCursors().subscribers['meta-capi'].offAt, undefined);
});

test('an in-flight dispatch, then off, then a purchase while off, sends only the earlier order', async (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let release = () => {};
    const held = new Promise((resolve) => { release = resolve; });
    t.after(() => release());
    const hits = [];
    const server = createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', async () => {
            let body = null;
            try {
                body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            }
            catch {
                body = null;
            }
            hits.push({ url: req.url || '', body });
            if (hits.length === 1)
                await held;
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end('{"events_received":1}');
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const { port } = server.address();
    writeShop(dir);
    const clock = { now: Date.parse('2026-06-01T10:00:00.000Z') };
    let on = true;
    configureMetaCapi({
        dataPath: dir,
        endpoint: `http://127.0.0.1:${port}/events`,
        featureOn: () => on,
        clock: () => clock.now,
    });
    const bus = createEventBus({ dataPath: dir, autoDispatch: false, clock: () => clock.now });
    bus.emit('order.paid', { orderId: 'ord_1', checkoutRef: 'chk_1', number: '1001' });
    const inflight = bus.dispatch();
    const start = Date.now();
    while (hits.length < 1) {
        if (Date.now() - start > 2000)
            throw new Error('timed out waiting for the in-flight dispatch');
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    clock.now += 60_000;
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.metaCapi': false }, by: 'owner' });
    assert.equal(bus.hasDurable(), false);
    release();
    await inflight;
    assert.equal(hits.length, 1);
    assert.equal(hits[0].body.data[0].event_id, 'order_1001');
    clock.now += 60_000;
    const orders = readJson(join(dir, 'cms', 'orders.json'));
    orders.push({ ...orders[0], id: 'ord_2', number: '1002', checkoutRef: 'chk_2' });
    writeJson(join(dir, 'cms', 'orders.json'), orders);
    const checkouts = readJson(join(dir, 'cms', 'checkouts.json'));
    checkouts.push({ ...checkouts[0], ref: 'chk_2' });
    writeJson(join(dir, 'cms', 'checkouts.json'), checkouts);
    bus.emit('order.paid', { orderId: 'ord_2', checkoutRef: 'chk_2', number: '1002' });
    await bus.dispatch();
    assert.equal(hits.length, 1);
    clock.now += 60_000;
    on = true;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.metaCapi': true }, by: 'owner' });
    assert.equal(bus.hasDurable(), true);
    await bus.dispatch();
    assert.equal(hits.length, 1, 'a purchase paid while the feature was off was sent after it was turned on');
    assert.equal(hits[0].body.data[0].event_id, 'order_1001');
    assert.equal(bus.readCursors().subscribers['meta-capi'].offAt, undefined);
    const offEvent = bus.readEvents().find((evt) => evt.data.orderId === 'ord_2');
    const switched = readJson(join(dir, 'cms', 'private', 'state', 'capi-switch.json'));
    assert.equal(typeof switched.offAt, 'string');
    assert.equal(typeof switched.onAt, 'string');
    const offAt = Date.parse(switched.offAt);
    const onAt = Date.parse(switched.onAt);
    const paidAt = Date.parse(offEvent.at);
    assert.equal(paidAt >= offAt && paidAt < onAt, true);
    const cursors = bus.readCursors();
    cursors.subscribers['meta-capi'].cursor = bus.readEvents().find((evt) => evt.data.orderId === 'ord_1').id;
    writeJson(eventCursorsPath(dir), cursors);
    await bus.dispatch();
    assert.equal(hits.length, 1, 'rewinding the cursor still does not send the purchase from the off window');
});

test('a purchase at the same millisecond the feature turns on is not sent', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    const clock = { now: Date.parse('2026-06-01T12:00:00.000Z') };
    let on = true;
    configureMetaCapi({ dataPath: dir, endpoint: graph.url, featureOn: () => on, clock: () => clock.now });
    const bus = createEventBus({ dataPath: dir, autoDispatch: false, clock: () => clock.now });
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.metaCapi': false }, by: 'owner' });
    addPaidOrder(dir, { id: 'ord_2', number: '1002', ref: 'chk_2' });
    bus.emit('order.paid', { orderId: 'ord_2', checkoutRef: 'chk_2', number: '1002' });
    on = true;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.metaCapi': true }, by: 'owner' });
    const paid = bus.readEvents().find((evt) => evt.data?.orderId === 'ord_2');
    const switched = readJson(switchFile(dir));
    assert.equal(Date.parse(paid.at), Date.parse(switched.onAt));
    const cursors = bus.readCursors();
    cursors.subscribers['meta-capi'].cursor = null;
    writeJson(eventCursorsPath(dir), cursors);
    await bus.dispatch();
    assert.equal(graph.hits.length, 0, 'a purchase paid while off, at the turn-on millisecond, was sent');
});

test('turning the feature on closes an off window another process left open', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    const clock = { now: Date.parse('2026-06-01T10:00:00.000Z') };
    configureMetaCapi({ dataPath: dir, endpoint: graph.url, featureOn: () => true, clock: () => clock.now });
    const bus = createEventBus({ dataPath: dir, autoDispatch: false, clock: () => clock.now });
    assert.equal(bus.hasDurable(), true);
    writeJson(switchFile(dir), { offAt: new Date(clock.now).toISOString() });
    assert.equal(bus.hasDurable(), true, 'this process still holds the subscriber');
    clock.now += 60_000;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.metaCapi': true }, by: 'owner' });
    assert.equal(bus.hasDurable(), true);
    const switched = readJson(switchFile(dir));
    assert.equal(Date.parse(switched.onAt), clock.now);
    clock.now += 60_000;
    addPaidOrder(dir, { id: 'ord_2', number: '1002', ref: 'chk_2' });
    bus.emit('order.paid', { orderId: 'ord_2', checkoutRef: 'chk_2', number: '1002' });
    await bus.dispatch();
    assert.equal(graph.hits.length, 1, 'a purchase after the closed window was not sent');
    assert.equal(graph.hits[0].body.data[0].event_id, 'order_1002');
});

test('a clock stepped back still sends a purchase the day after the feature was off', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    const clock = { now: Date.parse('2026-06-01T10:00:00.000Z') };
    let on = true;
    configureMetaCapi({ dataPath: dir, endpoint: graph.url, featureOn: () => on, clock: () => clock.now });
    const bus = createEventBus({ dataPath: dir, autoDispatch: false, clock: () => clock.now });
    on = false;
    bus.emit('features.changed', { rev: 2, set: { 'integrations.metaCapi': false }, by: 'owner' });
    clock.now = Date.parse('2026-06-01T09:00:00.000Z');
    on = true;
    bus.emit('features.changed', { rev: 3, set: { 'integrations.metaCapi': true }, by: 'owner' });
    const switched = readJson(switchFile(dir));
    assert.equal(Date.parse(switched.offAt), Date.parse('2026-06-01T10:00:00.000Z'));
    assert.equal(Date.parse(switched.onAt), Date.parse('2026-06-01T10:00:00.000Z'));
    clock.now = Date.parse('2026-06-02T10:00:00.000Z');
    addPaidOrder(dir, { id: 'ord_2', number: '1002', ref: 'chk_2' });
    bus.emit('order.paid', { orderId: 'ord_2', checkoutRef: 'chk_2', number: '1002' });
    await bus.dispatch();
    assert.equal(graph.hits.length, 1, 'a purchase the day after a stepped-back turn-on was not sent');
    assert.equal(graph.hits[0].body.data[0].event_id, 'order_1002');
});

test('a purchase-window write that fails is warned without the access key or the address', (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeShop(dir);
    const warnings = [];
    let on = true;
    configureMetaCapi({ dataPath: dir, featureOn: () => on });
    const bus = createEventBus({ dataPath: dir, autoDispatch: false, log: { warn: (message) => warnings.push(String(message)) } });
    assert.equal(bus.hasDurable(), true);
    mkdirSync(switchFile(dir));
    on = false;
    assert.doesNotThrow(() => {
        bus.emit('features.changed', { rev: 2, set: { 'integrations.metaCapi': false }, by: 'owner' });
    });
    assert.equal(bus.hasDurable(), false);
    const text = warnings.join('\n');
    assert.match(text, /purchase window could not be saved/);
    assert.equal(text.includes(TOKEN), false);
    assert.equal(text.includes(IP), false);
    assert.equal(text.includes(dir), false);
});

test('a hub answer that turns integrations.metaCapi on attaches the purchase subscriber', async () => {
    const preset = JSON.parse(readFileSync(new URL('./fixtures/presets/shop-normal/hub-config.json', import.meta.url), 'utf8'));
    await withShop(async ({ hub, cms }) => {
        await cms.hubConfig.refresh();
        const key = 'integrations.metaCapi';
        const effective = () => cms.featureStore.isEffective(cms.hubConfig.peek(), key);
        assert.equal(effective(), false);
        assert.equal(Boolean(cms.events.readCursors().subscribers['meta-capi']), false);
        const next = JSON.parse(JSON.stringify(preset));
        next.featureTree.defaults = {
            ...(next.featureTree.defaults || {}),
            integrations: true,
            'integrations.scripts': true,
            'site.consent': true,
            [key]: true,
        };
        next.featureTree.rev = (Number(next.featureTree.rev) || 1) + 1;
        hub.siteConfig = next;
        await cms.hubConfig.refresh();
        assert.equal(effective(), true);
        assert.equal(Boolean(cms.events.readCursors().subscribers['meta-capi']), true);
    }, { siteConfig: preset });
});

test('the purchase subscriber exists only while the feature is on', (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let on = false;
    configureMetaCapi({ dataPath: dir, featureOn: () => on });
    const bus = createEventBus({ dataPath: dir, autoDispatch: false });
    assert.equal(bus.hasDurable(), false);
    on = true;
    configureMetaCapi({ dataPath: dir, featureOn: () => on });
    assert.equal(bus.hasDurable(), true);
    writeJson(capiPendingPath(dir), [{ ref: 'chk_1', at: new Date().toISOString(), ip: IP }]);
    on = false;
    configureMetaCapi({ dataPath: dir, featureOn: () => on });
    assert.equal(bus.hasDurable(), false);
    assert.deepEqual(readJson(capiPendingPath(dir)), []);
});

test('a Graph 400 is stored once and not sent again', async (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const hits = [];
    const server = createServer((req, res) => {
        req.resume();
        hits.push(req.url || '');
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(`{"error":{"message":"bad ${TOKEN}"}}`);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const { port } = server.address();
    writeShop(dir);
    const clock = { now: Date.now() };
    const warnings = [];
    configureMetaCapi({ dataPath: dir, featureOn: () => true, endpoint: `http://127.0.0.1:${port}/events`, clock: () => clock.now });
    const bus = createEventBus({ dataPath: dir, autoDispatch: false, clock: () => clock.now, log: { warn: (message) => warnings.push(String(message)) } });
    bus.emit('order.paid', { orderId: 'ord_1', checkoutRef: 'chk_1', number: '1001' });
    await bus.dispatch();
    for (let i = 0; i < 6; i += 1) {
        clock.now += 3 * 60 * 60 * 1000;
        await bus.dispatch();
    }
    assert.equal(hits.length, 1);
    assert.equal(warnings.join('\n').includes(TOKEN), false);
    const log = readJson(capiLogPath(dir));
    assert.equal(log.length, 1);
    assert.equal(log[0].status, 400);
    assert.equal(log[0].ok, false);
    assert.equal('emailHash' in log[0], false);
    assert.equal(JSON.stringify(log).includes(TOKEN), false);
    assert.deepEqual(readJson(capiPendingPath(dir)), []);
});

test('a Graph 503 is retried and the failure row keeps no address', async (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const hits = [];
    const server = createServer((req, res) => {
        req.resume();
        hits.push(1);
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"down"}}');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const { port } = server.address();
    writeShop(dir);
    const clock = { now: Date.now() };
    configureMetaCapi({ dataPath: dir, featureOn: () => true, endpoint: `http://127.0.0.1:${port}/events`, clock: () => clock.now });
    const bus = createEventBus({ dataPath: dir, autoDispatch: false, clock: () => clock.now });
    bus.emit('order.paid', { orderId: 'ord_1', checkoutRef: 'chk_1', number: '1001' });
    await bus.dispatch();
    await bus.dispatch();
    assert.equal(hits.length, 1);
    clock.now += 61_000;
    await bus.dispatch();
    assert.equal(hits.length, 2);
    const log = readJson(capiLogPath(dir));
    assert.equal(log.at(-1).status, 503);
    assert.equal('emailHash' in log.at(-1), false);
    assert.equal(JSON.stringify(log).includes(EMAIL_NORM), false);
});

test('a test-mode order is sent only with a test code', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    const orders = readJson(join(dir, 'cms', 'orders.json'));
    orders[0].test = true;
    orders[0].number = 'TEST-1';
    writeJson(join(dir, 'cms', 'orders.json'), orders);
    const settings = readJson(siteSettingsPath(dir));
    delete settings.sections.integrations.metaTestEventCode;
    writeJson(siteSettingsPath(dir), settings);
    const { bus } = await deliver(dir, { endpoint: graph.url });
    assert.equal(graph.hits.length, 0);
    settings.sections.integrations.metaTestEventCode = 'TEST12345';
    writeJson(siteSettingsPath(dir), settings);
    writeJson(capiPendingPath(dir), [{ ref: 'chk_1', at: new Date().toISOString(), ip: IP }]);
    bus.emit('order.paid', { orderId: 'ord_1', checkoutRef: 'chk_1', number: 'TEST-1' });
    await bus.dispatch();
    assert.equal(graph.hits.length, 1);
    assert.equal(graph.hits[0].body.test_event_code, 'TEST12345');
    assert.equal(graph.hits[0].body.data[0].event_id, 'order_TEST-1');
});

test('the event address uses CMS_PUBLIC_URL when it is set', async (t) => {
    const previous = process.env.CMS_PUBLIC_URL;
    process.env.CMS_PUBLIC_URL = 'https://shop.example.invalid/';
    t.after(() => {
        if (previous === undefined)
            delete process.env.CMS_PUBLIC_URL;
        else
            process.env.CMS_PUBLIC_URL = previous;
    });
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    writeJson(join(dir, 'cms', 'shop', 'meta.json'), { origin: 'https://other.example.invalid' });
    await deliver(dir, { endpoint: graph.url });
    assert.equal(graph.hits[0].body.data[0].event_source_url, 'https://shop.example.invalid/');
});

test('a blocked pending file does not throw, and the snapshot is still returned', (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeJson(join(dir, 'cms', 'site-settings.json'), {
        sections: { integrations: { metaPixelId: PIXEL, consent: { privacyUrl: 'https://shop.example/personvern' } } },
    });
    configureMetaCapi({ dataPath: dir, featureOn: () => true });
    mkdirSync(capiPendingPath(dir), { recursive: true });
    let fields;
    assert.doesNotThrow(() => {
        fields = checkoutCapiFields(fakeReq({ marketing: true }), { dataPath: dir, email: EMAIL, ref: 'chk_x' });
    });
    assert.equal(fields.consentSnapshot.marketing, true);
});

test('an access key of 512 characters is accepted, and the test code may use _ and -', (t) => {
    const dir = site();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const settings = createSiteSettings(dir);
    const integrations = createIntegrationSettings({ siteSettings: settings, dataPath: dir });
    const consent = integrations.consent.read();
    assert.equal(integrations.consent.write({ ...consent.values, privacyUrl: 'https://shop.example/personvern' }, consent.rev).status, 200);
    const long = `E${'a'.repeat(511)}`;
    assert.equal(long.length, 512);
    const saved = integrations.meta.write({ metaPixelId: PIXEL, testEventCode: 'TEST_1-ok', capiToken: long }, integrations.meta.read().rev);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.values.testEventCode, 'TEST_1-ok');
    const tooLong = `E${'a'.repeat(512)}`;
    const rejected = integrations.meta.write({ metaPixelId: PIXEL, testEventCode: 'TEST_1-ok', capiToken: tooLong }, integrations.meta.read().rev);
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.errors.capiToken, 'token');
    const nb = JSON.parse(readFileSync(new URL('../client/panels/settings/nb.json', import.meta.url), 'utf8'));
    const en = JSON.parse(readFileSync(new URL('../client/panels/settings/en.json', import.meta.url), 'utf8'));
    assert.match(nb['metaPage.error.testCode'], /understrek/);
    assert.match(nb['metaPage.error.testCode'], /bindestrek/);
    assert.match(en['metaPage.error.testCode'], /underscore/);
    assert.match(en['metaPage.error.testCode'], /hyphen/);
});

test('the checkout snapshot is what the personal-data note says decides', () => {
    const doc = readFileSync(new URL('../docs/personal-data.md', import.meta.url), 'utf8');
    assert.match(doc, /consentSnapshot/);
    assert.match(doc, /Withdrawing the choice later does not stop a purchase/);
});

test('a test event is refused without a test code, and the delivery list keeps no address', async (t) => {
    const dir = site();
    const graph = await listenStub();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => graph.close());
    writeShop(dir);
    configureMetaCapi({ dataPath: dir, featureOn: () => true, endpoint: graph.url });
    const settings = readJson(siteSettingsPath(dir));
    delete settings.sections.integrations.metaTestEventCode;
    writeJson(siteSettingsPath(dir), settings);
    const refused = await sendMetaTestEvent(dir);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.errors.testEventCode, 'testEventCode');
    assert.equal(graph.hits.length, 0);
    settings.sections.integrations.metaTestEventCode = 'TEST12345';
    writeJson(siteSettingsPath(dir), settings);
    const sent = await sendMetaTestEvent(dir);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(graph.hits.length, 1);
    assert.equal(graph.hits[0].body.test_event_code, 'TEST12345');
    assert.equal(graph.hits[0].url.includes(TOKEN), false);
    const log = readFileSync(capiLogPath(dir), 'utf8');
    assert.equal(log.includes('emailHash'), false);
    assert.equal(log.includes('buyer@example.invalid'), false);
    assert.equal(log.includes(TOKEN), false);
    const listed = listCapiDeliveries(dir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].status, 'sent');
    assert.equal(JSON.stringify(listed).includes('emailHash'), false);
    const many = [];
    for (let i = 0; i < 25; i += 1)
        many.push({ at: new Date(Date.now() + i).toISOString(), eventId: `order_${i}`, ref: 'chk_secret', emailHash: EM, ok: true, status: 200 });
    writeJson(capiLogPath(dir), many);
    const last = listCapiDeliveries(dir);
    assert.equal(last.length, 20);
    assert.equal(last[0].event, 'order_24');
    assert.equal(JSON.stringify(last).includes(EM), false);
    assert.equal(JSON.stringify(last).includes('chk_secret'), false);
});

test('only the owner can send a test event or read deliveries', async (t) => {
    const graph = await listenStub();
    t.after(() => graph.close());
    await withShop(async ({ base, root, admin }) => {
        setMetaGraphEndpoint(root, graph.url);
        const open = await fetch(`${base}/admin/settings/integrations/meta/deliveries`);
        assert.equal(open.status, 401);
        const features = await api(base, admin, 'GET', '/features');
        const turned = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'integrations.metaCapi': true } });
        assert.equal(turned.status, 200, JSON.stringify(turned.data));
        const consent = await api(base, admin, 'GET', '/admin/settings/consent');
        assert.equal((await api(base, admin, 'PUT', '/admin/settings/consent', {
            rev: consent.data.rev,
            values: { ...consent.data.values, privacyUrl: 'https://shop.example/personvern' },
        })).status, 200);
        const before = await api(base, admin, 'POST', '/admin/settings/integrations/meta/test', {});
        assert.equal(before.status, 400);
        assert.equal(before.data.errors.testEventCode, 'testEventCode');
        assert.equal(graph.hits.length, 0);
        const meta = await api(base, admin, 'GET', '/admin/settings/integrations/meta');
        const saved = await api(base, admin, 'PUT', '/admin/settings/integrations/meta', {
            rev: meta.data.rev,
            values: { metaPixelId: PIXEL, testEventCode: 'TEST_1-ok', capiToken: TOKEN },
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        const sent = await api(base, admin, 'POST', '/admin/settings/integrations/meta/test', {});
        assert.equal(sent.status, 200, JSON.stringify(sent.data));
        assert.equal(graph.hits.length, 1);
        assert.equal(graph.hits[0].body.test_event_code, 'TEST_1-ok');
        assert.equal(graph.hits[0].url.includes(TOKEN), false);
        const list = await api(base, admin, 'GET', '/admin/settings/integrations/meta/deliveries');
        assert.equal(list.status, 200);
        assert.equal(list.data.deliveries[0].status, 'sent');
        assert.equal(JSON.stringify(list.data).includes(TOKEN), false);
        assert.equal(JSON.stringify(list.data).includes('buyer@example.invalid'), false);
        const staff = await employee(base, admin);
        assert.equal((await api(base, staff, 'GET', '/admin/settings/integrations/meta/deliveries')).status, 403);
        assert.equal((await api(base, staff, 'POST', '/admin/settings/integrations/meta/test', {})).status, 403);
    });
});

test('with no hub site config and default settings the purchase subscriber sends nothing', () => {
    const dir = site();
    const router = createCmsRoutes({ dataPath: dir, adminSecret: 'test-secret', hubEnroll: false, bootDelayMs: 600_000 });
    try {
        assert.equal(Boolean(router.cms.events.readCursors().subscribers['meta-capi']), false);
    } finally {
        router.cms.scheduler.stop();
        rmSync(dir, { recursive: true, force: true });
    }
});

test('the trunk 0 after the country code is dropped only for a number written in international form', () => {
    assert.equal(normalizePhone('+32 (0)2 123 45 67', 'BE'), '3221234567');
    assert.equal(normalizePhone('0032 (0)2 123 45 67', 'BE'), '3221234567');
    assert.equal(normalizePhone('330123456', 'FR'), '33330123456');
});
