import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aliasRedirect, resolveRoutes } from '../server/routes-map.js';
import { isPostPublic } from '../server/blog.js';
import { bootCms } from './_cms-boot.js';
import {
    compareLegacyMigration,
    legacyUrlAnswer,
    migrateLegacyDataDir,
} from '../server/legacy-migrate-1x.js';

// The synthetic 1.7 data folder is written fresh for this run (see fixtures/legacy-1.7/make.mjs).
const FIXTURE = mkdtempSync(join(tmpdir(), 'legacy-1.7-'));
execFileSync(process.execPath, [join(import.meta.dirname, 'fixtures', 'legacy-1.7', 'make.mjs'), FIXTURE], { stdio: 'ignore' });
const NOW = Date.UTC(2024, 5, 1);
const ADMIN_PASSWORD = 'admin-pass-4000';
const CUSTOMER_PASSWORD = 'test-pass-4000';
const CUSTOMER_USERNAME = 'kunde01';

function treeHash(dir) {
    const hash = createHash('sha256');
    const files = [];
    const walk = (current) => {
        for (const name of readdirSync(current).sort()) {
            const full = join(current, name);
            if (statSync(full).isDirectory())
                walk(full);
            else
                files.push(full);
        }
    };
    walk(dir);
    for (const full of files) {
        hash.update(full.slice(dir.length).split('\\').join('/'));
        hash.update('\0');
        hash.update(readFileSync(full));
        hash.update('\0');
    }
    return hash.digest('hex');
}

function tempDir() {
    return mkdtempSync(join(tmpdir(), 'legacy-1x-'));
}

function readJson(path) {
    return JSON.parse(readFileSync(path, 'utf8'));
}

const QUIET = { log() {}, warn() {}, error() {} };

function modeOf(path) {
    return statSync(path).mode & 0o777;
}

/** A copy of the fixture whose payments file has no platformReady, so one bug can be tested on its own. */
function fixtureCopy() {
    const from = tempDir();
    cpSync(FIXTURE, from, { recursive: true });
    const path = join(from, 'cms', 'payments.json');
    const payments = readJson(path);
    for (const name of ['stripe', 'paypal']) {
        if (payments[name])
            delete payments[name].platformReady;
    }
    writeFileSync(path, JSON.stringify(payments, null, 2));
    return from;
}

test('legacy 1.7 data migrates to the 2.4 layout', async (t) => {
    const sourceHash = treeHash(FIXTURE);
    const to = tempDir();
    const again = tempDir();
    try {
        const report = migrateLegacyDataDir({
            from: FIXTURE,
            to,
            now: NOW,
            seed: join(FIXTURE, 'cms.site.json'),
            log: { log() {}, warn() {}, error() {} },
        });
        assert.equal(treeHash(FIXTURE), sourceHash, 'the source directory is unchanged');
        const table = report.entities;
        const lines = Object.entries(table).map(([name, row]) => `${name} ${row.before} ${row.after}`);
        lines.push(`orderTotalMinor ${report.orderTotalMinor.before} ${report.orderTotalMinor.after}`);
        lines.push(`giftcardBalanceMinor ${report.giftcardBalanceMinor.before} ${report.giftcardBalanceMinor.after}`);
        t.diagnostic(lines.join('\n'));
        for (const [name, row] of Object.entries(table))
            assert.equal(row.before, row.after, name);
        assert.equal(table.products.before, 20);
        assert.equal(table.categories.before, 4);
        assert.equal(table.orders.before, 30);
        assert.equal(table.users.before, 15);
        assert.equal(table.posts.before, 3);
        assert.equal(table.lists.before, 2);
        assert.equal(table.leads.before, 10);
        assert.equal(table.giftcards.before, 0);
        assert.equal(report.orderTotalMinor.before, report.orderTotalMinor.after);
        assert.equal(report.giftcardBalanceMinor.before, 0);
        assert.match(report.giftcardsNote, /1\.7/);
        assert.equal(compareLegacyMigration(FIXTURE, to).length, 0);

        const sourceOrders = readJson(join(FIXTURE, 'cms', 'orders.json'));
        const migratedOrders = readJson(join(to, 'cms', 'orders.json'));
        assert.equal(sourceOrders.filter((row) => /15/.test(JSON.stringify(row.additions || []))).length > 0, true);
        assert.equal(sourceOrders.filter((row) => /25/.test(JSON.stringify(row.additions || []))).length > 0, true);
        const refunded = sourceOrders.find((row) => row.customNote === 'Refundert');
        assert.equal(refunded.status, 'cancelled');
        assert.equal(migratedOrders.find((row) => row.id === refunded.id).status, 'cancelled');
        assert.equal(migratedOrders.find((row) => row.id === refunded.id).customNote, 'Refundert');
        const discount = sourceOrders.find((row) => (row.additions || []).some((item) => item.name === 'Rabatt'));
        assert.ok(discount);
        assert.equal(migratedOrders.find((row) => row.id === discount.id).amount, discount.amount);
        assert.deepEqual(migratedOrders.map((row) => row.id).sort(), sourceOrders.map((row) => row.id).sort());
        assert.ok(migratedOrders.every((row) => /^M-\d+$/.test(row.number)));

        const sourceUsers = readJson(join(FIXTURE, 'cms', 'users.json'));
        const migratedUsers = readJson(join(to, 'cms', 'users.json'));
        assert.equal(migratedUsers.find((row) => row.username === CUSTOMER_USERNAME).passwordHash, sourceUsers.find((row) => row.username === CUSTOMER_USERNAME).passwordHash);
        assert.equal(JSON.stringify(report).includes(sourceUsers[0].passwordHash), false);

        const shop = readJson(join(to, 'cms', 'shop', 'settings.json'));
        assert.equal(shop.seller.legalName, 'Testbutikken AS');
        assert.equal(shop.seller.orgNumber, '123456789');
        assert.equal(shop.seller.phone.startsWith('4000'), true);
        assert.equal(shop.seller.email.endsWith('@example.no'), true);
        const sourcePayments = readJson(join(FIXTURE, 'cms', 'payments.json'));
        assert.equal(typeof sourcePayments.stripe.platformReady, 'boolean');
        assert.equal(typeof sourcePayments.paypal.platformReady, 'boolean');
        assert.equal(sourcePayments.paypal.livemode, false);
        const payments = readJson(join(to, 'cms', 'payments.json'));
        assert.equal(payments.stripe.livemode, false);
        assert.equal(payments.paypal.livemode, false);
        assert.equal(Object.hasOwn(payments.stripe, 'platformReady'), false);
        assert.equal(Object.hasOwn(payments.paypal, 'platformReady'), false);
        assert.equal(payments.stripe.enabled, true);
        assert.equal(payments.paypal.enabled, true);
        assert.equal(shop.orders.testMode, false);
        assert.equal(report.ok, true);
        assert.equal(report.payments.stripe.enabled, true);
        assert.equal(report.payments.stripe.connected, false);
        assert.equal(report.payments.stripe.livemode, false);
        assert.equal(report.payments.paypal.enabled, true);
        assert.equal(report.payments.paypal.connected, true);
        assert.equal(report.payments.paypal.livemode, false);

        const seed = readJson(join(to, 'cms.site.json'));
        assert.equal(seed.version, 2);
        const routes = resolveRoutes(seed);
        const posts = readJson(join(FIXTURE, 'cms', 'posts.json'));
        let answered = 0;
        for (const row of report.urls) {
            const answer = legacyUrlAnswer(seed, row.url, { publicPath: join(FIXTURE, 'public'), posts, now: NOW });
            assert.equal(row.status, answer.status, row.url);
            assert.equal(row.target, answer.target, row.url);
            const redirect = aliasRedirect({ pathname: row.url, search: '' }, routes);
            if (redirect) {
                assert.equal(row.status, redirect.status, row.url);
                assert.equal(row.target, redirect.location, row.url);
            }
            if (row.status === 200 || row.status === 301)
                answered += 1;
        }
        t.diagnostic(`urls ${answered}/${report.urls.length}`);
        assert.equal(answered > 0, true);
        assert.equal(answered < report.urls.length, true);
        assert.equal(report.urls.find((row) => row.url === '/products').status, 301);
        assert.equal(report.urls.find((row) => row.url === '/vilkar').status, null);
        assert.equal(report.urls.find((row) => row.url === '/om-oss').status, null);
        assert.equal(report.urls.find((row) => row.url === '/butikk').status, 200);
        assert.equal(routes.aliases['/vilkar'], undefined);

        const lossDir = tempDir();
        cpSync(to, lossDir, { recursive: true });
        const lossOrders = readJson(join(lossDir, 'cms', 'orders.json'));
        const removed = lossOrders.pop();
        writeFileSync(join(lossDir, 'cms', 'orders.json'), JSON.stringify(lossOrders, null, 2));
        const losses = compareLegacyMigration(FIXTURE, lossDir);
        assert.equal(losses.length, 1);
        assert.deepEqual(losses[0], { entity: 'orders', id: removed.id });
        rmSync(lossDir, { recursive: true, force: true });

        migrateLegacyDataDir({
            from: FIXTURE,
            to: again,
            now: NOW,
            seed: join(FIXTURE, 'cms.site.json'),
            log: { log() {}, warn() {}, error() {} },
        });
        assert.equal(treeHash(to), treeHash(again));
        assert.equal(treeHash(FIXTURE), sourceHash);
    }
    finally {
        rmSync(to, { recursive: true, force: true });
        rmSync(again, { recursive: true, force: true });
    }
});

test('an unknown field fails closed and --keep-unknown copies it', () => {
    const from = tempDir();
    const blocked = tempDir();
    const kept = tempDir();
    cpSync(FIXTURE, from, { recursive: true });
    const productsPath = join(from, 'cms', 'products.json');
    const products = readJson(productsPath);
    products[0].mystery = 'keep-me';
    writeFileSync(productsPath, JSON.stringify(products, null, 2));
    writeFileSync(join(from, 'cms', 'extra.json'), '{"note":"nope"}\n');
    const sourceHash = treeHash(from);
    assert.throws(() => migrateLegacyDataDir({ from, to: blocked, now: NOW, log: { log() {}, warn() {}, error() {} } }), (error) => {
        assert.ok(error.unknown.some((item) => item.includes('mystery')));
        assert.ok(error.unknown.some((item) => item.includes('extra.json')));
        return true;
    });
    assert.equal(treeHash(from), sourceHash);
    const report = migrateLegacyDataDir({
        from,
        to: kept,
        now: NOW,
        keepUnknown: true,
        seed: join(from, 'cms.site.json'),
        log: { log() {}, warn() {}, error() {} },
    });
    assert.equal(treeHash(from), sourceHash);
    const migrated = readJson(join(kept, 'cms', 'products.json'));
    assert.equal(migrated.find((row) => row.id === products[0].id).mystery, 'keep-me');
    assert.equal(readFileSync(join(kept, 'cms', 'extra.json'), 'utf8'), '{"note":"nope"}\n');
    assert.ok(report.unknown.length >= 2);
    rmSync(from, { recursive: true, force: true });
    rmSync(blocked, { recursive: true, force: true });
    rmSync(kept, { recursive: true, force: true });
});

test('a live 1.7 shop stays out of test mode', () => {
    const from = fixtureCopy();
    const to = tempDir();
    try {
        const report = migrateLegacyDataDir({ from, to, now: NOW, seed: join(from, 'cms.site.json'), log: QUIET });
        const shop = readJson(join(to, 'cms', 'shop', 'settings.json'));
        assert.equal(shop.orders.testMode, false);
        assert.equal(report.payments.stripe.enabled, true);
        assert.equal(report.payments.stripe.livemode, false);
        assert.equal(report.payments.paypal.enabled, true);
        assert.equal(report.payments.paypal.livemode, false);
        assert.equal(report.ok, true);
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
    }
});

test('a symlink inside uploads is refused', () => {
    const from = fixtureCopy();
    const to = tempDir();
    try {
        const uploads = join(from, 'cms', 'uploads');
        mkdirSync(join(from, 'cms', 'private'), { recursive: true });
        writeFileSync(join(from, 'cms', 'private', 'secrets.json'), '{"version":1,"adminSecret":"test-admin-secret-value-0123456789abcd"}\n', { mode: 0o600 });
        mkdirSync(uploads);
        writeFileSync(join(uploads, 'photo.txt'), 'pixels');
        symlinkSync('../private/secrets.json', join(uploads, 'leak'));
        const sourceHash = treeHash(from);
        assert.throws(() => migrateLegacyDataDir({ from, to, now: NOW, log: QUIET }), (error) => {
            assert.ok(error.unknown.some((item) => item.includes('leak')));
            return error.code === 'unknown';
        });
        assert.equal(treeHash(from), sourceHash);
        assert.equal(existsSync(join(to, 'cms', 'uploads', 'leak')), false);
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
    }
});

test('secret files are written 0600 and their folders 0700', () => {
    const from = fixtureCopy();
    const to = tempDir();
    try {
        const secret = '{"version":1,"adminSecret":"test-admin-secret-value-0123456789abcd","createdAt":"2024-06-01T12:00:00.000Z"}\n';
        const cred = '{"siteId":"example","token":"test-hub-credential-value-0123456789"}\n';
        mkdirSync(join(from, 'cms', 'private', 'secrets'), { recursive: true, mode: 0o700 });
        chmodSync(join(from, 'cms', 'private'), 0o700);
        writeFileSync(join(from, 'cms', 'private', 'secrets.json'), secret, { mode: 0o600 });
        writeFileSync(join(from, 'cms', 'private', 'secrets', 'hub-credential.json'), cred, { mode: 0o600 });
        migrateLegacyDataDir({ from, to, now: NOW, seed: join(from, 'cms.site.json'), log: QUIET });
        assert.equal(modeOf(join(to, 'cms', 'private')), 0o700);
        assert.equal(modeOf(join(to, 'cms', 'private', 'secrets')), 0o700);
        assert.equal(modeOf(join(to, 'cms', 'private', 'secrets', 'secrets.json')), 0o600);
        assert.equal(modeOf(join(to, 'cms', 'private', 'secrets', 'hub-credential.json')), 0o600);
        assert.equal(readFileSync(join(to, 'cms', 'private', 'secrets', 'secrets.json'), 'utf8'), secret);
        assert.equal(readFileSync(join(to, 'cms', 'private', 'secrets', 'hub-credential.json'), 'utf8'), cred);
        assert.equal(existsSync(join(to, 'cms', 'private', 'secrets.json')), false);
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
    }
});

test('a legal page with its own html is not aliased to the generic terms route', () => {
    const parent = tempDir();
    const from = join(parent, 'data');
    const to = tempDir();
    const plain = tempDir();
    const cliTo = tempDir();
    try {
        cpSync(FIXTURE, from, { recursive: true });
        const paymentsPath = join(from, 'cms', 'payments.json');
        const payments = readJson(paymentsPath);
        for (const name of ['stripe', 'paypal'])
            delete payments[name].platformReady;
        writeFileSync(paymentsPath, JSON.stringify(payments, null, 2));
        const publicDir = join(parent, 'public');
        mkdirSync(publicDir);
        writeFileSync(join(publicDir, 'vilkar.html'), '<!doctype html><title>Vilkar</title><p>Syntetisk vilkar.</p>');
        const without = migrateLegacyDataDir({ from, to: plain, now: NOW, seed: join(from, 'cms.site.json'), log: QUIET });
        assert.equal(without.urls.find((item) => item.url === '/vilkar').status, null);
        const report = migrateLegacyDataDir({ from, to, now: NOW, seed: join(from, 'cms.site.json'), public: publicDir, log: QUIET });
        const seed = readJson(join(to, 'cms.site.json'));
        const row = report.urls.find((item) => item.url === '/vilkar');
        assert.equal(row.status, 200);
        assert.equal(row.target, '/vilkar');
        assert.equal(seed.routes.aliases['/vilkar'], undefined);
        assert.equal(report.urls.find((item) => item.url === '/om-oss').status, null);
        const cliReport = join(parent, 'cli-report.json');
        const cli = spawnSync(process.execPath, [
            join(import.meta.dirname, '../server/legacy-migrate-1x.js'),
            '--from', from,
            '--to', cliTo,
            '--seed', join(from, 'cms.site.json'),
            '--public', publicDir,
            '--report', cliReport,
        ], { encoding: 'utf8' });
        assert.equal(cli.status, 0, cli.stderr);
        assert.equal(readJson(cliReport).urls.find((item) => item.url === '/vilkar').status, 200);
    }
    finally {
        rmSync(parent, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
        rmSync(plain, { recursive: true, force: true });
        rmSync(cliTo, { recursive: true, force: true });
    }
});

test('a symlinked source or destination cannot write into the source', () => {
    const parent = tempDir();
    const realFrom = join(parent, 'real-source');
    const fromLink = join(parent, 'from-link');
    const toDir = join(parent, 'dest-parent');
    try {
        cpSync(FIXTURE, realFrom, { recursive: true });
        const paymentsPath = join(realFrom, 'cms', 'payments.json');
        const payments = readJson(paymentsPath);
        for (const name of ['stripe', 'paypal'])
            delete payments[name].platformReady;
        writeFileSync(paymentsPath, JSON.stringify(payments, null, 2));
        const sourceHash = treeHash(realFrom);
        symlinkSync(realFrom, fromLink);
        mkdirSync(toDir);
        assert.throws(() => migrateLegacyDataDir({ from: fromLink, to: join(realFrom, 'nested-out'), now: NOW, log: QUIET }), (error) => error.code === 'paths');
        assert.equal(treeHash(realFrom), sourceHash);
        const hop = join(toDir, 'hop');
        symlinkSync(realFrom, hop);
        assert.throws(() => migrateLegacyDataDir({ from: realFrom, to: join(hop, 'nested-out'), now: NOW, log: QUIET }), (error) => error.code === 'paths');
        assert.equal(treeHash(realFrom), sourceHash);
        assert.equal(existsSync(join(realFrom, 'nested-out')), false);
    }
    finally {
        rmSync(parent, { recursive: true, force: true });
    }
});

test('a draft post and a seed page without html are not listed as 200', () => {
    const from = fixtureCopy();
    const to = tempDir();
    try {
        const posts = readJson(join(from, 'cms', 'posts.json'));
        posts.push({
            id: 'post-draft',
            title: 'Utkast',
            slug: 'utkast',
            status: 'draft',
            scheduledAt: '',
            publishedAt: '',
            authorId: 'user-01',
            authorName: 'Test Kunde 01',
            blocks: [{ id: 'block-d', type: 'text', text: 'Ikke publisert.' }],
            createdAt: '2024-06-01T12:00:00.000Z',
            updatedAt: '2024-06-01T12:00:00.000Z',
        });
        writeFileSync(join(from, 'cms', 'posts.json'), JSON.stringify(posts, null, 2));
        const report = migrateLegacyDataDir({ from, to, now: NOW, seed: join(from, 'cms.site.json'), log: QUIET });
        assert.equal(report.urls.some((row) => row.url === '/blogg/utkast'), false, 'a draft is not listed at all');
        assert.equal(report.urls.some((row) => row.url === '/blog/utkast'), false);
        const published = report.urls.find((row) => row.url === '/blog/testinnlegg-1');
        assert.equal(published.status, 301);
        assert.equal(published.target, '/blogg/testinnlegg-1');
        const dead = legacyUrlAnswer(readJson(join(to, 'cms.site.json')), '/blog/utkast', { posts, now: NOW });
        assert.equal(dead.status, null);
        assert.equal(dead.target, null);
        assert.equal(report.urls.find((row) => row.url === '/blogg/testinnlegg-1').status, 200);
        assert.equal(report.urls.find((row) => row.url === '/').status, null);
        assert.equal(report.urls.find((row) => row.url === '/butikk').status, 200);
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
    }
});

function extraPost(id, slug, status, scheduledAt) {
    return {
        id,
        title: slug,
        slug,
        status,
        scheduledAt,
        publishedAt: '',
        authorId: 'user-01',
        authorName: 'Test Kunde 01',
        blocks: [{ id: `block-${id}`, type: 'text', text: 'Syntetisk.' }],
        createdAt: '2024-06-01T12:00:00.000Z',
        updatedAt: '2024-06-01T12:00:00.000Z',
    };
}

test('the report lists migrated products, published posts and categories', () => {
    const from = fixtureCopy();
    const to = tempDir();
    try {
        const posts = readJson(join(from, 'cms', 'posts.json'));
        posts.push(extraPost('post-draft', 'utkast', 'draft', ''));
        posts.push(extraPost('post-later', 'senere', 'scheduled', '2024-07-01T12:00:00.000Z'));
        posts.push(extraPost('post-due', 'klar', 'scheduled', '2024-05-01T12:00:00.000Z'));
        writeFileSync(join(from, 'cms', 'posts.json'), JSON.stringify(posts, null, 2));
        const report = migrateLegacyDataDir({ from, to, now: NOW, seed: join(from, 'cms.site.json'), log: QUIET });
        const migratedProducts = readJson(join(to, 'cms', 'products.json'));
        const migratedPosts = readJson(join(to, 'cms', 'posts.json'));
        const migratedCategories = readJson(join(to, 'cms', 'categories.json'));
        const at = new Date(NOW);
        assert.deepEqual(report.products, migratedProducts.filter((row) => row.id).map((row) => ({ id: String(row.id), handle: String(row.handle || '') })));
        assert.deepEqual(report.posts, migratedPosts.filter((row) => row.id && isPostPublic(row, at)).map((row) => ({ id: String(row.id), slug: String(row.slug || '') })));
        assert.deepEqual(report.categories, migratedCategories.filter((row) => row.id).map((row) => ({ id: String(row.id) })));
        assert.equal(report.products.length, 20);
        assert.equal(report.posts.some((row) => row.slug === 'utkast' || row.slug === 'senere'), false);
        assert.equal(report.posts.some((row) => row.id === 'post-due' && row.slug === 'klar'), true);
        assert.deepEqual(report.categories.map((row) => row.id), ['cat-utstyr', 'cat-klar', 'cat-mat', 'cat-drikke']);
        assert.equal(Object.keys(report.products[0]).sort().join(), 'handle,id');
        assert.equal(Object.keys(report.posts[0]).sort().join(), 'id,slug');
        assert.deepEqual(Object.keys(report.categories[0]), ['id']);
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
    }
});

test('keep-unknown still refuses a symlink and does not copy it', () => {
    const from = fixtureCopy();
    const to = tempDir();
    try {
        const uploads = join(from, 'cms', 'uploads');
        mkdirSync(join(from, 'cms', 'private'), { recursive: true });
        writeFileSync(join(from, 'cms', 'private', 'secrets.json'), '{"version":1,"adminSecret":"test-admin-secret-value-0123456789abcd"}\n', { mode: 0o600 });
        mkdirSync(uploads);
        writeFileSync(join(uploads, 'photo.txt'), 'pixels');
        symlinkSync('../private/secrets.json', join(uploads, 'leak'));
        mkdirSync(join(from, 'cms', 'extra'));
        symlinkSync('../products.json', join(from, 'cms', 'extra', 'jump'));
        const sourceHash = treeHash(from);
        assert.throws(() => migrateLegacyDataDir({ from, to, now: NOW, keepUnknown: true, log: QUIET }), (error) => {
            assert.equal(error.code, 'unknown');
            assert.equal(error.unknown.includes('cms/uploads/leak'), true);
            assert.equal(error.unknown.includes('cms/extra/jump'), true);
            assert.equal(/ENOENT/.test(error.message), false);
            return true;
        });
        assert.equal(treeHash(from), sourceHash);
        assert.equal(existsSync(join(to, 'cms', 'uploads', 'leak')), false);
        assert.equal(existsSync(join(to, 'cms', 'extra', 'jump')), false);
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
    }
});

test('keep-unknown does not overwrite a file the migration wrote', () => {
    const from = fixtureCopy();
    const to = tempDir();
    try {
        mkdirSync(join(from, 'cms', 'shop'));
        writeFileSync(join(from, 'cms', 'shop', 'settings.json'), '{"orders":{"testMode":true}}');
        writeFileSync(join(from, 'cms', 'shop', 'note.txt'), 'kept-note');
        writeFileSync(join(from, 'cms', 'features.json'), '{"by":"stray"}\n');
        const report = migrateLegacyDataDir({ from, to, now: NOW, keepUnknown: true, seed: join(from, 'cms.site.json'), log: QUIET });
        const shop = readJson(join(to, 'cms', 'shop', 'settings.json'));
        assert.equal(shop.orders.testMode, false);
        assert.equal(shop.seller.legalName, 'Testbutikken AS');
        assert.equal(readFileSync(join(to, 'cms', 'shop', 'note.txt'), 'utf8'), 'kept-note');
        assert.equal(readJson(join(to, 'cms', 'features.json')).by, 'migration');
        assert.equal(report.ok, true);
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
    }
});

test('a report path inside the source is refused', () => {
    const from = fixtureCopy();
    const to = tempDir();
    const outsideDir = tempDir();
    const linkParent = tempDir();
    try {
        const sourceHash = treeHash(from);
        const inside = join(from, 'report.json');
        assert.throws(() => migrateLegacyDataDir({ from, to, now: NOW, reportPath: inside, log: QUIET }), (error) => error.code === 'paths');
        assert.equal(existsSync(inside), false);
        assert.equal(treeHash(from), sourceHash);
        const via = join(linkParent, 'via');
        symlinkSync(from, via);
        const viaReport = join(via, 'via-report.json');
        assert.throws(() => migrateLegacyDataDir({ from, to, now: NOW, reportPath: viaReport, log: QUIET }), (error) => error.code === 'paths');
        assert.equal(existsSync(join(from, 'via-report.json')), false);
        writeFileSync(join(to, 'already.txt'), 'x');
        assert.throws(() => migrateLegacyDataDir({ from, to, now: NOW, reportPath: join(from, 'fail.json'), log: QUIET }), (error) => error.code === 'paths');
        assert.equal(existsSync(join(from, 'fail.json')), false);
        assert.equal(readFileSync(join(to, 'already.txt'), 'utf8'), 'x');
        const outside = join(outsideDir, 'report.json');
        const to2 = tempDir();
        try {
            const report = migrateLegacyDataDir({ from, to: to2, now: NOW, seed: join(from, 'cms.site.json'), reportPath: outside, log: QUIET });
            assert.equal(readJson(outside).ok, report.ok);
            assert.equal(treeHash(from), sourceHash);
        }
        finally {
            rmSync(to2, { recursive: true, force: true });
        }
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
        rmSync(outsideDir, { recursive: true, force: true });
        rmSync(linkParent, { recursive: true, force: true });
    }
});

test('the report is not ok and the cli exits 1 when a record is lost', () => {
    const from = fixtureCopy();
    const to = tempDir();
    const cliTo = tempDir();
    try {
        const products = readJson(join(from, 'cms', 'products.json'));
        products.push({ name: 'Uten id', price: 10 });
        writeFileSync(join(from, 'cms', 'products.json'), JSON.stringify(products, null, 2));
        const report = migrateLegacyDataDir({ from, to, now: NOW, seed: join(from, 'cms.site.json'), log: QUIET });
        assert.equal(report.entities.products.before, 21);
        assert.equal(report.entities.products.after, 20);
        assert.equal(report.ok, false);
        assert.ok(compareLegacyMigration(from, to).some((row) => row.entity === 'products'));
        const cli = spawnSync(process.execPath, [
            join(import.meta.dirname, '../server/legacy-migrate-1x.js'),
            '--from', from,
            '--to', cliTo,
            '--seed', join(from, 'cms.site.json'),
        ], { encoding: 'utf8' });
        assert.equal(cli.status, 1);
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
        rmSync(cliTo, { recursive: true, force: true });
    }
});

test('a version 1 seed may carry form consent evidence', () => {
    const from = fixtureCopy();
    const to = tempDir();
    try {
        const seedPath = join(from, 'cms.site.json');
        const seed = readJson(seedPath);
        seed.forms[0].consentEvidence = {
            label: 'Ja, send meg e-post',
            termsLabel: 'Vilkar',
            formHeading: 'Nyhetsbrev',
            buttonText: 'Meld meg pa',
            route: '/',
            source: 'page',
        };
        writeFileSync(seedPath, JSON.stringify(seed, null, 2));
        const report = migrateLegacyDataDir({ from, to, now: NOW, seed: seedPath, log: QUIET });
        const out = readJson(join(to, 'cms.site.json'));
        assert.equal(out.forms[0].consentEvidence.label, 'Ja, send meg e-post');
        assert.equal(out.forms[0].consentEvidence.buttonText, 'Meld meg pa');
        assert.equal(out.forms[0].consentEvidence.source, 'page');
        assert.equal(report.ok, true);
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
    }
});

test('a non-empty destination is refused', () => {
    const to = tempDir();
    writeFileSync(join(to, 'already.txt'), 'x');
    const sourceHash = treeHash(FIXTURE);
    assert.throws(() => migrateLegacyDataDir({ from: FIXTURE, to, now: NOW }), (error) => error.code === 'dest-not-empty');
    assert.equal(treeHash(FIXTURE), sourceHash);
    assert.equal(readFileSync(join(to, 'already.txt'), 'utf8'), 'x');
    rmSync(to, { recursive: true, force: true });
});

test('the 2.4 server serves the migrated directory', async () => {
    const to = tempDir();
    const report = migrateLegacyDataDir({
        from: FIXTURE,
        to,
        now: NOW,
        seed: join(FIXTURE, 'cms.site.json'),
        log: { log() {}, warn() {}, error() {} },
    });
    const seed = readJson(join(to, 'cms.site.json'));
    const cms = await bootCms({ dataPath: to, hubUrl: '', siteKey: 'legacy-migrate-test', siteSeed: seed });
    try {
        const admin = await postJson(`${cms.base}/admin/login`, { username: 'admin', password: ADMIN_PASSWORD });
        assert.equal(admin.status, 200, JSON.stringify(admin.data));
        const headers = { authorization: `Bearer ${admin.data.token}` };
        const products = await getJson(`${cms.base}/products`, headers);
        assert.equal(products.status, 200);
        assert.equal(products.data.length, report.entities.products.after);
        const posts = await getJson(`${cms.base}/posts`);
        assert.equal(posts.status, 200, JSON.stringify(posts.data));
        assert.equal(posts.data.length, report.entities.posts.after);
        const orders = await getJson(`${cms.base}/orders`, headers);
        assert.equal(orders.status, 200);
        assert.equal(orders.data.length, report.entities.orders.after);
        const customer = await postJson(`${cms.base}/auth/login`, { username: CUSTOMER_USERNAME, password: CUSTOMER_PASSWORD });
        assert.equal(customer.status, 200, JSON.stringify(customer.data));
        assert.equal(customer.data.user.username, CUSTOMER_USERNAME);
    }
    finally {
        await cms.close();
        rmSync(to, { recursive: true, force: true });
    }
});

function postJson(url, body) {
    return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (res) => ({ status: res.status, data: await res.json().catch(() => ({})) }));
}

function getJson(url, headers = {}) {
    return fetch(url, { headers }).then(async (res) => ({ status: res.status, data: await res.json().catch(() => ({})) }));
}

test('the seeded address list keeps 1.7 products without a status and leaves a draft and an archived product out', () => {
    const from = fixtureCopy();
    const to = tempDir();
    try {
        const products = readJson(join(from, 'cms', 'products.json'));
        assert.ok(products.every((row) => row.status === undefined), '1.7 products carry no status');
        const live = String(products[0].id);
        const draft = String(products[1].id);
        const archived = String(products[2].id);
        products[1].status = 'draft';
        products[2].status = 'archived';
        writeFileSync(join(from, 'cms', 'products.json'), JSON.stringify(products, null, 2));
        const report = migrateLegacyDataDir({ from, to, now: NOW, seed: join(from, 'cms.site.json'), keepUnknown: true, log: QUIET });
        const urls = report.urls.map((row) => row.url);
        assert.ok(urls.includes(`/products/${encodeURIComponent(live)}`));
        assert.equal(urls.includes(`/products/${encodeURIComponent(draft)}`), false);
        assert.equal(urls.includes(`/products/${encodeURIComponent(archived)}`), false, 'the copy keeps the archived status and the storefront hides it');
    }
    finally {
        rmSync(from, { recursive: true, force: true });
        rmSync(to, { recursive: true, force: true });
    }
});
