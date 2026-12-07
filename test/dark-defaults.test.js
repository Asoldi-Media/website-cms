// Existing sites keep the public behaviour they had. The keys that would change a site
// are pinned off; the rest stay on and do nothing without their own data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeJsonAtomic } from '../server/atomic-write.js';
import { FEATURE_TREE } from '../server/features.js';
import { siteHadData } from '../server/feature-store.js';
import { MIGRATIONS, migrationsLedgerPath, runMigrations } from '../server/migrations.js';
import { DEFAULT_ON_KEYS, KEY_DISPOSITIONS, MIGRATION_OFF_KEYS, migration } from '../server/migrations/2.4.0-dark-defaults.js';
import { api, browser, createProduct } from './_shop-harness.js';
import { storefrontSeed, withStorefrontSite } from './_storefront-site.js';

const NOW = Date.parse('2026-06-01T00:00:00.000Z');
const DOC = readFileSync(new URL('../docs/release-trains.md', import.meta.url), 'utf8');
/** Default-on bool keys of the v2.3.1 registry (server/feature-tree.json at that tag). */
const SHIPPED_DEFAULT_ON = JSON.parse(readFileSync(new URL('./fixtures/default-on-v2.3.1.json', import.meta.url), 'utf8'));
const TIME_KEY = /(At|On)$|^uptimeSec$|^now$/;

function tempRoot() {
  return mkdtempSync(path.join(tmpdir(), 'dark-defaults-'));
}

/**
 * These tests build an upgraded site by adding data to a site that booted new. A site that had its
 * first boot on this version is new for good (firstBoot in the ledger), so drop that record: the
 * ledger of an earlier release does not have it.
 */
function asUpgradedSite(dataPath) {
  const file = migrationsLedgerPath(dataPath);
  if (!existsSync(file)) return;
  const ledger = JSON.parse(readFileSync(file, 'utf8'));
  delete ledger.firstBoot;
  writeFileSync(file, JSON.stringify(ledger));
}

function migrationCtx(dataPath, now = NOW) {
  asUpgradedSite(dataPath);
  mkdirSync(path.join(dataPath, 'cms'), { recursive: true });
  return {
    dataPath,
    cmsDir: path.join(dataPath, 'cms'),
    now,
    log: { warn() {} },
    readJson(rel, fallback) {
      const file = path.join(dataPath, 'cms', rel);
      if (!existsSync(file)) return fallback;
      return JSON.parse(readFileSync(file, 'utf8'));
    },
    writeJson(rel, value) {
      writeJsonAtomic(path.join(dataPath, 'cms', rel), value);
    },
  };
}

function featuresFile(dataPath) {
  return path.join(dataPath, 'cms', 'features.json');
}

function tableAfter(heading) {
  const at = DOC.indexOf(heading);
  assert.ok(at >= 0, heading);
  const rows = [];
  for (const line of DOC.slice(at).split('\n').slice(1)) {
    if (line.startsWith('## ')) break;
    const match = /^\| `([^`]+)` \| (.*) \|$/.exec(line.trim());
    if (match) rows.push([match[1], match[2].trim()]);
  }
  return rows;
}

function nodeDefault(key) {
  return FEATURE_TREE.nodes.find((node) => node.key === key)?.default;
}

function calm(value) {
  if (Array.isArray(value)) return value.map(calm);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (TIME_KEY.test(key) || key === 'clientRev') continue;
      out[key] = calm(item);
    }
    return out;
  }
  return value;
}

function calmHtml(text) {
  return String(text).replace(/([?&]v=)[^"'&\s>]+/g, '$1N');
}

function bodyOf(res) {
  const type = res.headers.get('content-type') || '';
  if (type.includes('json')) return JSON.stringify(calm(res.data));
  return calmHtml(res.text);
}

async function snap(visitor, paths) {
  const out = {};
  for (const urlPath of paths) {
    const res = await visitor.get(urlPath);
    out[urlPath] = { status: res.status, body: bodyOf(res), text: res.text };
  }
  return out;
}

function effectives(text) {
  const body = JSON.parse(text);
  return body.effective || body.featureTree?.effective || [];
}

/** The calmed JSON body, with every `effective` list set to `effective`. */
function bodyWithEffective(body, effective) {
  const walk = (value) => {
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      const out = {};
      for (const [key, item] of Object.entries(value)) {
        out[key] = key === 'effective' && Array.isArray(item) ? effective : walk(item);
      }
      return out;
    }
    return value;
  };
  return walk(JSON.parse(body));
}

test('the docs table, the migration and the registry agree on the default-on keys', () => {
  assert.equal(DEFAULT_ON_KEYS.length, 15);
  assert.deepEqual(MIGRATION_OFF_KEYS, ['changeRequests', 'site.legalPages', 'site.consent', 'email.automations.backInStock', 'seo.productFeed']);
  const rows = tableAfter('## 2.4.0: default-on keys');
  assert.deepEqual(rows.map(([key]) => key), [...DEFAULT_ON_KEYS]);
  for (const [key, disposition] of rows) {
    assert.equal(disposition, KEY_DISPOSITIONS[key], key);
    assert.equal(nodeDefault(key), true, `${key} stays default-on`);
  }
  const migrated = rows.filter(([, disposition]) => disposition.startsWith('migration writes false')).map(([key]) => key);
  assert.deepEqual(migrated, [...MIGRATION_OFF_KEYS]);
  const newer = tableAfter('## 2.4.0: new-feature keys');
  assert.deepEqual(newer, [
    ['email.campaigns', KEY_DISPOSITIONS['email.campaigns']],
    ['seo.linkNetwork', KEY_DISPOSITIONS['seo.linkNetwork']],
    ['integrations.metaCapi', KEY_DISPOSITIONS['integrations.metaCapi']],
  ]);
  assert.equal(nodeDefault('email.campaigns'), true);
  assert.equal(nodeDefault('seo.linkNetwork'), false);
  assert.equal(nodeDefault('integrations.metaCapi'), false);
  assert.equal(FEATURE_TREE.registryVersion, '2.4.0');
  assert.ok(MIGRATIONS.some((row) => row.id === migration.id && row.train === '2.4.0'));
  assert.equal(SHIPPED_DEFAULT_ON.length, 65);
  assert.equal(new Set(SHIPPED_DEFAULT_ON).size, SHIPPED_DEFAULT_ON.length);
  const shipped = new Set(SHIPPED_DEFAULT_ON);
  const currentOn = FEATURE_TREE.nodes.filter((node) => node.type === 'bool' && node.default === true).map((node) => node.key);
  for (const key of currentOn) {
    if (!shipped.has(key))
      assert.equal(typeof KEY_DISPOSITIONS[key], 'string', key);
  }
  for (const key of SHIPPED_DEFAULT_ON) {
    assert.equal(typeof KEY_DISPOSITIONS[key], 'string', key);
    assert.ok(KEY_DISPOSITIONS[key], key);
  }
});

test('unset keys on an existing site become false, an explicit true is kept, and a second run writes nothing', () => {
  const root = tempRoot();
  try {
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'posts.json'), '[]\n');
    writeJsonAtomic(featuresFile(root), { rev: 4, enabled: { changeRequests: true }, by: 'owner' });
    const ran = migration.run(migrationCtx(root));
    assert.equal(ran.changed, 4);
    const stored = JSON.parse(readFileSync(featuresFile(root), 'utf8'));
    assert.equal(stored.enabled.changeRequests, true);
    assert.equal(stored.enabled['site.legalPages'], false);
    assert.equal(stored.enabled['site.consent'], false);
    assert.equal(stored.rev, 5);
    const bytes = readFileSync(featuresFile(root));
    assert.equal(migration.run(migrationCtx(root, NOW + 86_400_000)).changed, 0);
    assert.ok(readFileSync(featuresFile(root)).equals(bytes));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a site with no values yet gets the pins, and a site with no data is not touched', () => {
  const existing = tempRoot();
  const fresh = tempRoot();
  try {
    mkdirSync(path.join(existing, 'cms'), { recursive: true });
    writeFileSync(path.join(existing, 'cms', 'posts.json'), '{"items":[]}\n');
    assert.equal(migration.run(migrationCtx(existing)).changed, 5);
    const stored = JSON.parse(readFileSync(featuresFile(existing), 'utf8'));
    assert.deepEqual(stored.enabled, {
      changeRequests: false,
      'site.legalPages': false,
      'site.consent': false,
      'email.automations.backInStock': false,
      'seo.productFeed': false,
    });
    const bytes = readFileSync(featuresFile(existing));
    assert.equal(migration.run(migrationCtx(existing)).changed, 0);
    assert.ok(readFileSync(featuresFile(existing)).equals(bytes));

    assert.equal(siteHadData(fresh), false);
    const quiet = { warn() {}, error() {}, log() {} };
    const first = runMigrations({ dataPath: fresh, version: '2.4.0', now: NOW, log: quiet });
    assert.equal(first.status, 'ok');
    assert.ok(first.ran.includes(migration.id));
    const pinned = existsSync(featuresFile(fresh)) ? JSON.parse(readFileSync(featuresFile(fresh), 'utf8')).enabled : {};
    assert.notEqual(pinned?.['site.legalPages'], false);
    assert.notEqual(pinned?.changeRequests, false);
    assert.notEqual(pinned?.['site.consent'], false);
    assert.notEqual(pinned?.['email.automations.backInStock'], false);
    assert.notEqual(pinned?.['seo.productFeed'], false);
    writeFileSync(path.join(fresh, 'cms', 'posts.json'), '[]\n');
    asUpgradedSite(fresh);
    assert.equal(siteHadData(fresh), true);
    const second = runMigrations({ dataPath: fresh, version: '2.4.0', now: NOW + 1000, log: quiet });
    assert.equal(second.ran.includes(migration.id), false);
    const later = JSON.parse(readFileSync(featuresFile(fresh), 'utf8')).enabled;
    assert.notEqual(later['site.legalPages'], false);
    assert.notEqual(later.changeRequests, false);
    assert.notEqual(later['site.consent'], false);
    assert.notEqual(later['email.automations.backInStock'], false);
    assert.notEqual(later['seo.productFeed'], false);
  } finally {
    rmSync(existing, { recursive: true, force: true });
    rmSync(fresh, { recursive: true, force: true });
  }
});

test('an existing v2 shop with no new feature data keeps its public pages, and a planted review changes the product page', async () => {
  await withStorefrontSite(async ({ base, origin, admin, cms, hub, root }) => {
    hub.siteConfig.websitePlan = 'tier-1-standard';
    await cms.hubConfig.get({ fresh: true });
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5 });
    const visitor = browser(origin);
    const pages = ['/', `/produkter/${product.id}`, '/produkter', '/handlekurv', '/sitemap.xml', '/robots.txt'];
    const apis = ['/api/cms/config', '/api/cms/features/public', '/api/cms/health'];
    const legal = ['/personvern', '/informasjonskapsler', '/salgsbetingelser'];
    const before = await snap(visitor, [...pages, ...apis, ...legal]);
    asUpgradedSite(root);
    assert.equal(siteHadData(root), true);
    const ran = migration.run(migrationCtx(root));
    assert.ok(ran.changed > 0);
    const after = await snap(visitor, [...pages, ...apis, ...legal]);
    for (const urlPath of pages) {
      assert.equal(after[urlPath].status, before[urlPath].status, urlPath);
      assert.equal(after[urlPath].body, before[urlPath].body, urlPath);
    }
    assert.equal(after['/api/cms/health'].status, before['/api/cms/health'].status);
    assert.equal(after['/api/cms/health'].body, before['/api/cms/health'].body);
    const dropped = ['changeRequests', 'email.automations.backInStock', 'seo.productFeed', 'site.consent', 'site.legalPages'];
    const beforeOn = effectives(before['/api/cms/features/public'].text);
    const afterOn = effectives(after['/api/cms/features/public'].text);
    assert.deepEqual(afterOn.filter((key) => !beforeOn.includes(key)), []);
    assert.deepEqual(beforeOn.filter((key) => !afterOn.includes(key)).sort(), dropped);
    assert.deepEqual(afterOn, beforeOn.filter((key) => !dropped.includes(key)));
    assert.deepEqual(effectives(after['/api/cms/config'].text), afterOn);
    assert.deepEqual(bodyWithEffective(after['/api/cms/features/public'].body, afterOn), bodyWithEffective(before['/api/cms/features/public'].body, afterOn));
    assert.deepEqual(bodyWithEffective(after['/api/cms/config'].body, afterOn), bodyWithEffective(before['/api/cms/config'].body, afterOn));
    assert.notEqual(before['/personvern'].status + before['/personvern'].body, after['/personvern'].status + after['/personvern'].body);
    assert.notEqual(before['/informasjonskapsler'].status + before['/informasjonskapsler'].body, after['/informasjonskapsler'].status + after['/informasjonskapsler'].body);
    cms.shop.db.upsert('reviews', {
      id: 'rev-planted',
      productId: product.id,
      status: 'approved',
      rating: 5,
      name: 'Kari',
      text: 'PLANTED_REVIEW_TEXT',
      createdAt: '2026-06-01T00:00:00.000Z',
    });
    const planted = await visitor.get(`/produkter/${product.id}`);
    assert.equal(planted.status, 200);
    assert.match(planted.text, /PLANTED_REVIEW_TEXT/);
    assert.equal(before[`/produkter/${product.id}`].text.includes('PLANTED_REVIEW_TEXT'), false);
  });
});

test('a v1 seed renders the same public pages and APIs after the migration', async () => {
  await withStorefrontSite(async ({ base, origin, admin, root }) => {
    const product = await createProduct(base, admin, { name: 'Lampe', price: 100, stockQty: 5 });
    const visitor = browser(origin);
    const pages = [`/api/cms/shop/product/${product.id}`, '/'];
    const apis = ['/api/cms/config', '/api/cms/features/public', '/api/cms/health'];
    const before = await snap(visitor, [...pages, ...apis]);
    assert.equal(before[`/api/cms/shop/product/${product.id}`].status, 200);
    migration.run(migrationCtx(root));
    const after = await snap(visitor, [...pages, ...apis]);
    for (const urlPath of pages) {
      assert.equal(after[urlPath].status, before[urlPath].status, urlPath);
      assert.equal(after[urlPath].body, before[urlPath].body, urlPath);
    }
    assert.equal(after['/api/cms/health'].status, before['/api/cms/health'].status);
    assert.equal(after['/api/cms/health'].body, before['/api/cms/health'].body);
    const dropped = ['email.automations.backInStock', 'seo.productFeed', 'site.consent', 'site.legalPages'];
    const beforeOn = effectives(before['/api/cms/features/public'].text);
    const afterOn = effectives(after['/api/cms/features/public'].text);
    assert.deepEqual(afterOn.filter((key) => !beforeOn.includes(key)), []);
    assert.deepEqual(beforeOn.filter((key) => !afterOn.includes(key)).sort(), dropped);
    assert.deepEqual(afterOn, beforeOn.filter((key) => !dropped.includes(key)));
    assert.deepEqual(effectives(after['/api/cms/config'].text), afterOn);
    assert.deepEqual(bodyWithEffective(after['/api/cms/features/public'].body, afterOn), bodyWithEffective(before['/api/cms/features/public'].body, afterOn));
    assert.deepEqual(bodyWithEffective(after['/api/cms/config'].body, afterOn), bodyWithEffective(before['/api/cms/config'].body, afterOn));
  }, { version: 1 });
});

test('a new site seeded with featureSpec defaults gets those values and the migration does not pin them off', async () => {
  const seed = storefrontSeed();
  seed.setup = { featureSpec: { defaults: { 'site.legalPages': true, changeRequests: true } } };
  await withStorefrontSite(async ({ cms, hub }) => {
    hub.siteConfig.websitePlan = 'tier-1-standard';
    await cms.hubConfig.get({ fresh: true });
    const { input, resolved } = cms.featureStore.resolve(cms.hubConfig.peek());
    assert.equal(input.spec.defaults['site.legalPages'], true);
    assert.equal(input.spec.defaults.changeRequests, true);
    assert.equal(resolved.effective.has('site.legalPages'), true);
    assert.equal(resolved.effective.has('changeRequests'), true);
    assert.notEqual(cms.featureStore.state().enabled['site.legalPages'], false);
    assert.notEqual(cms.featureStore.state().enabled.changeRequests, false);
  }, { seed });
});

async function effectiveList(cms) {
  const config = await cms.hubConfig.get({ fresh: true });
  return [...cms.featureStore.resolve(config).resolved.effective].sort();
}

test('an existing site whose seed has setup.features.tree answers the same effective list as a site without it', async () => {
  const treeSeed = storefrontSeed();
  treeSeed.setup = {
    features: {
      'forms.wizard': true,
      tree: { 'shop.preorder': false, 'forms.wizard': true, 'site.legalPages': false, changeRequests: true },
    },
  };
  const plainSeed = storefrontSeed();
  let withTree;
  let plain;
  await withStorefrontSite(async ({ cms, hub, root }) => {
    hub.siteConfig.websitePlan = 'tier-1-standard';
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'posts.json'), '[]\n');
    migration.run(migrationCtx(root));
    withTree = await effectiveList(cms);
    assert.equal(cms.featureStore.resolve(cms.hubConfig.peek()).resolved.effective.has('shop.preorder'), true);
    assert.equal(cms.featureStore.resolve(cms.hubConfig.peek()).resolved.effective.has('forms.wizard'), false);
  }, { seed: treeSeed });
  await withStorefrontSite(async ({ cms, hub, root }) => {
    hub.siteConfig.websitePlan = 'tier-1-standard';
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'posts.json'), '[]\n');
    migration.run(migrationCtx(root));
    plain = await effectiveList(cms);
  }, { seed: plainSeed });
  assert.deepEqual(withTree, plain);
});

function pageHasWaitlist(text) {
  return text.includes('/email/waitlist');
}

test('an upgraded shop hides the notify form until back-in-stock mail is on, and a preorder product stays buyable', async () => {
  await withStorefrontSite(async ({ base, origin, admin, cms, root }) => {
    const sold = await createProduct(base, admin, { name: 'Empty shelf', price: 50, stockQty: 0 });
    const stocked = await createProduct(base, admin, { name: 'Desk lamp', price: 100, stockQty: 4 });
    const pre = await createProduct(base, admin, { name: 'Spring coat', price: 180, stockQty: 2, availability: 'preorder', requiresShipping: false });
    const visitor = browser(origin);
    const buyer = browser(`${origin}/api/cms`);
    const before = await visitor.get(`/produkter/${sold.id}`);
    assert.equal(before.status, 200);
    assert.equal(pageHasWaitlist(before.text), true);
    migration.run(migrationCtx(root));
    const afterSold = await visitor.get(`/produkter/${sold.id}`);
    assert.equal(pageHasWaitlist(afterSold.text), false);
    const added = await buyer.postJson('/cart/add', { product: pre.id });
    assert.equal(added.status, 200, JSON.stringify(added.data));
    assert.equal(added.data.items[0].preorder, true);
    assert.equal((await api(base, admin, 'PUT', '/shop/admin/mode', { mode: 'closed' })).status, 200);
    for (const product of [sold, stocked, pre]) {
      const page = await visitor.get(`/produkter/${product.id}`);
      assert.equal(page.status, 200, product.name);
      assert.equal(pageHasWaitlist(page.text), false, product.name);
    }
    const refused = await fetch(`${base}/email/waitlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: sold.id, email: 'ada@example.invalid', consent: true, consentText: 'Email me when this item can be bought.' }),
    });
    assert.equal(refused.status, 404);
    const features = await api(base, admin, 'GET', '/features');
    const on = await api(base, admin, 'PUT', '/features', { rev: features.data.rev, set: { 'email.automations.backInStock': true } });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    assert.equal(cms.featureStore.isEffective(cms.hubConfig.peek(), 'shop.preorder'), true);
    for (const product of [sold, stocked, pre]) {
      const page = await visitor.get(`/produkter/${product.id}`);
      assert.equal(pageHasWaitlist(page.text), true, product.name);
    }
  });
});

test('an upgraded shop keeps the product feed at 404, and a new site can serve it', async () => {
  const seed = storefrontSeed();
  seed.seo = { version: 1, canonicalOrigin: 'https://shop.example.invalid' };
  await withStorefrontSite(async ({ base, admin, root }) => {
    await createProduct(base, admin, {
      name: 'Lamp',
      price: 100,
      stockQty: 4,
      imageUrl: 'https://cdn.example.invalid/lamp.jpg',
      description: 'A lamp for the table.',
    });
    const feed = () => fetch(`${base}/feeds/google-products.xml`);
    const open = await feed();
    assert.equal(open.status, 200);
    assert.match(await open.text(), /<rss/);
    migration.run(migrationCtx(root));
    const closed = await feed();
    assert.equal(closed.status, 404);
    await closed.text();
  }, { seed });

  const fresh = storefrontSeed();
  fresh.seo = { version: 1, canonicalOrigin: 'https://shop.example.invalid' };
  fresh.setup = { featureSpec: { defaults: { 'seo.productFeed': true } } };
  await withStorefrontSite(async ({ base, admin, cms }) => {
    await createProduct(base, admin, {
      name: 'Lamp',
      price: 100,
      stockQty: 4,
      imageUrl: 'https://cdn.example.invalid/lamp.jpg',
      description: 'A lamp for the table.',
    });
    assert.equal(cms.featureStore.isEffective(cms.hubConfig.peek(), 'seo.productFeed'), true);
    const res = await fetch(`${base}/feeds/google-products.xml`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<rss/);
  }, { seed: fresh });
});
