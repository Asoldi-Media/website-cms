import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BUNDLES,
  FEATURE_ALIASES,
  FEATURE_NODES,
  FEATURE_TREE,
  SERVICE_CATALOG,
  TIER_SERVICES,
  compareVersions,
  createFeatureRegistry,
  featurePromptBlock,
  featureRegistryStatus,
  legacyFromTree,
  mergeFeatureSpecs,
  normalizeFeatureKey,
  resolveFeatures,
  servicesFor,
  shopModeCap,
  treeInputFromLegacy,
  validateFeatureSpec,
  validateRegistry,
} from '../server/features.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const MATRIX = readJson('./fixtures/feature-matrix.json');
const FROZEN = readJson('./fixtures/feature-keys.v1.json');

// Delivery vocabulary (packages/suite/core/delivery/vocab.js), copied by hand: the only ids a bundle may use.
const DELIVERY_SERVICE_IDS = ['site', 'changes', 'seo', 'social', 'email', 'blog', 'ecom', 'dashboard', 'multilingual', 'unlimited', 'catalog', 'booking', 'backlinks'];
const DELIVERY_ONE_TIME_ADDON_IDS = ['pos', 'thirdpartyhost'];
const DELIVERY_TIER_SERVICES = {
  'tier-1-standard': ['site', 'changes', 'blog'],
  'tier-2-seo': ['site', 'changes', 'blog', 'seo', 'social', 'email', 'backlinks'],
  'tier-3-ecommerce': ['site', 'changes', 'blog', 'seo', 'social', 'email', 'backlinks', 'ecom', 'dashboard', 'multilingual'],
  custom: [],
};

function inputFor(profile) {
  if (profile.legacy) return treeInputFromLegacy(profile.legacy);
  const s = servicesFor({ sitePlan: profile.sitePlan });
  return { services: s.services, tierId: s.tierId, catalogType: profile.sitePlan?.catalogType };
}

/** A profile's input with its agency spec merged over the spec the legacy input carries (never replacing it). */
function resolveProfileObject(profile) {
  const input = inputFor(profile);
  return resolveFeatures({ ...input, spec: mergeFeatureSpecs(input.spec, profile.spec) });
}

function resolveProfile(name) {
  return resolveProfileObject(MATRIX.profiles[name]);
}

function cell(resolved, key) {
  if (resolved.effective.has(key)) return 'E';
  return resolved.entitled.has(key) ? 'o' : '-';
}

test('(a) golden matrix: 12 profiles x every key match the hand-authored table', () => {
  assert.equal(MATRIX.profileOrder.length, 12);
  assert.deepEqual(Object.keys(MATRIX.matrix).sort(), FEATURE_NODES.map((n) => n.key).sort(), 'the matrix covers every key, no more');
  const mismatches = [];
  MATRIX.profileOrder.forEach((name, col) => {
    const resolved = resolveProfile(name);
    for (const [key, row] of Object.entries(MATRIX.matrix)) {
      assert.equal(row.length, 12, `${key} has 12 cells`);
      if (cell(resolved, key) !== row[col]) mismatches.push(`${name} ${key}: expected ${row[col]} got ${cell(resolved, key)}`);
    }
    assert.deepEqual(resolved.values, MATRIX.expectedValues[name], `${name} enum values`);
    assert.equal(shopModeCap(resolved), MATRIX.expectedShopModeCap[name], `${name} shop mode cap`);
  });
  assert.deepEqual(mismatches, []);
});

test('(b) named golden cases', () => {
  const t1ecom = resolveProfile('tier1Ecom');
  for (const key of ['shop.checkout', 'shop.payments.stripe', 'email.automations.abandonedCart']) assert.ok(t1ecom.effective.has(key), `tier1+ecom: ${key} effective`);
  assert.ok(!t1ecom.entitled.has('email.campaigns'), 'tier1+ecom: email.campaigns not entitled');
  assert.ok(resolveProfile('tier2Booking').effective.has('shop.bookings'), 'tier2+booking: shop.bookings effective');
  assert.ok(resolveProfile('customLegacyEcom').effective.has('shop.checkout'), 'custom + legacy ecommerce: checkout effective');
  const t1cat = resolveProfile('tier1Catalog');
  assert.ok(t1cat.effective.has('shop'));
  assert.ok(!t1cat.entitled.has('shop.checkout'));
  assert.equal(shopModeCap(t1cat), 'display');
});

test('owner decisions: blog on every tier, auto posts and the link network from tier 2, no standalone mode', () => {
  const tiers = ['tier1', 'tier2', 'tier3'].map(resolveProfile);
  for (const r of tiers) {
    assert.ok(r.effective.has('blog') && r.effective.has('blog.posts'), `${r.tierId}: client-written blog`);
  }
  assert.ok(!tiers[0].entitled.has('blog.autoPosts'), 'tier 1 gets no automatic posts');
  assert.ok(tiers[1].effective.has('blog.autoPosts') && tiers[2].effective.has('blog.autoPosts'));
  assert.ok(!tiers[0].entitled.has('seo.linkNetwork'));
  assert.ok(tiers[1].entitled.has('seo.linkNetwork') && !tiers[1].effective.has('seo.linkNetwork'), 'backlink network is entitled from tier 2 and off until the site turns it on');
  assert.ok(tiers[2].entitled.has('seo.linkNetwork') && !tiers[2].effective.has('seo.linkNetwork'));
  // Only the seo service may entitle automatic posts (delivery SERVICE_EXCLUSIVE_FEATURES).
  for (const [id, bundle] of BUNDLES) {
    if (id !== 'seo') assert.ok(!bundle.keys.has('blog.autoPosts'), `${id} must not entitle blog.autoPosts`);
  }
  assert.ok(BUNDLES.get('backlinks').keys.has('seo.linkNetwork'), 'the backlinks service anchors the link network');
  const keys = FEATURE_NODES.map((n) => n.key);
  assert.ok(!keys.includes('site.standalone') && !keys.includes('email.ownProvider'), 'standalone mode and own email provider are not features');
  assert.equal(normalizeFeatureKey('blog.localPosts'), 'blog.autoPosts');
  assert.equal(normalizeFeatureKey('seo.backlinkNetwork'), 'seo.linkNetwork');
  // A custom plan with seo but without the backlinks service has no network.
  const customSeo = resolveFeatures({ services: ['site', 'seo'], tierId: 'custom' });
  assert.ok(customSeo.effective.has('blog.autoPosts') && !customSeo.entitled.has('seo.linkNetwork'));
});

test('(c) registry invariants: parents, owners, delivery ids, tier services, budget', () => {
  assert.deepEqual(validateRegistry(FEATURE_TREE), []);
  const keys = new Set(FEATURE_NODES.map((n) => n.key));
  for (const node of FEATURE_NODES) {
    const parent = node.key.includes('.') ? node.key.slice(0, node.key.lastIndexOf('.')) : null;
    if (parent) assert.ok(keys.has(parent), `${node.key} has its parent`);
    assert.ok(node.owner, `${node.key} has an owner`);
    assert.ok(node.label.nb && node.label.en && node.hint.nb && node.hint.en, `${node.key} has nb/en label and hint`);
    assert.ok(node.hint.nb.length <= 80 && node.hint.en.length <= 80, `${node.key} hint <= 80 chars`);
  }
  assert.ok(FEATURE_NODES.length <= 90, 'key budget');
  const allowed = new Set([...DELIVERY_SERVICE_IDS, ...DELIVERY_ONE_TIME_ADDON_IDS]);
  for (const id of BUNDLES.keys()) assert.ok(allowed.has(id), `bundle ${id} is a delivery id`);
  assert.deepEqual(SERVICE_CATALOG.map((s) => s.id), [...DELIVERY_SERVICE_IDS, ...DELIVERY_ONE_TIME_ADDON_IDS], 'catalog mirrors the delivery order');
  assert.deepEqual(JSON.parse(JSON.stringify(TIER_SERVICES)), DELIVERY_TIER_SERVICES, 'tierServices mirror the delivery TIER_SERVICES');

  const broken = JSON.parse(JSON.stringify(FEATURE_TREE));
  broken.nodes.push({ key: 'orphan.child', type: 'bool', scope: 'client', default: false, since: '2.3.0', label: { nb: 'x', en: 'x' }, hint: { nb: 'x', en: 'x' } });
  broken.bundles.nettbutikk = { keys: ['shop'] };
  const problems = validateRegistry(broken).join('\n');
  assert.match(problems, /orphan\.child: parent orphan is not a node/);
  assert.match(problems, /orphan\.child: no owner/);
  assert.match(problems, /bundle nettbutikk is not a delivery service/);
  assert.throws(() => createFeatureRegistry(broken), /Invalid feature tree/);
});

test('(d) append-only: every frozen v1 key still exists with the same type and enum values', () => {
  const byKey = new Map(FEATURE_NODES.map((n) => [n.key, n]));
  assert.equal(FROZEN.keys.length, 85);
  for (const frozen of FROZEN.keys) {
    const node = byKey.get(frozen.key);
    assert.ok(node, `frozen key ${frozen.key} was removed or renamed`);
    assert.equal(node.type, frozen.type, `${frozen.key} changed type`);
    for (const value of frozen.values || []) assert.ok(node.values.includes(value), `${frozen.key} lost enum value ${value}`);
  }
  // The check catches a removal and a type change.
  const fail = (nodes) => FROZEN.keys.filter((f) => !nodes.some((n) => n.key === f.key && n.type === f.type)).map((f) => f.key);
  assert.deepEqual(fail(FEATURE_NODES.filter((n) => n.key !== 'shop.giftcards')), ['shop.giftcards']);
  assert.deepEqual(fail(FEATURE_NODES.map((n) => (n.key === 'blog' ? { ...n, type: 'enum' } : n))), ['blog']);
  for (const [alias] of Object.entries(FEATURE_ALIASES)) assert.ok(!byKey.has(alias), `alias ${alias} is not also a key`);
});

test('(e) the prompt block stays under 9,000 characters and collapses subtrees', () => {
  const tier3 = resolveProfile('tier3');
  const block = featurePromptBlock(tier3, { rev: 7, plan: 'tier-3-ecommerce' });
  assert.ok(block.length <= 9000, `tier 3 block is ${block.length}`);
  assert.match(block, /^CMS features v1 rev 7 plan tier-3-ecommerce services site,changes,seo,social,email,blog,ecom,dashboard,multilingual,backlinks/);
  assert.match(block, /^shop\.catalog \[enum normal\|tiers\|menu\] = normal \| agency$/m);
  assert.match(block, /^shop\.subscriptions \[bool\] E\/off -> off \| client$/m);
  assert.match(block, /^i18n \[bool\] E\/off -> off \| agency \| \(children hidden\)$/m);
  assert.ok(!/^i18n\.content /m.test(block), 'children of an off subtree are not printed');

  const allOn = resolveFeatures({
    services: [...DELIVERY_SERVICE_IDS, ...DELIVERY_ONE_TIME_ADDON_IDS],
    spec: { defaults: Object.fromEntries(FEATURE_NODES.filter((n) => n.type === 'bool').map((n) => [n.key, true])) },
  });
  assert.equal(allOn.effective.size, FEATURE_NODES.length, 'every key effective');
  const full = featurePromptBlock(allOn);
  assert.ok(full.length <= 9000, `all-keys-on block is ${full.length}`);
  assert.equal(full.split('\n').length, FEATURE_NODES.length + 3, 'one line per key plus header, legend and footer');

  const tier1 = featurePromptBlock(resolveProfile('tier1'));
  assert.match(tier1, /^email \[bool\] not entitled \(Inkludert i Tier 2\) \| \(children hidden\)$/m);
  assert.match(tier1, /^shop \[bool\] E\/off -> off \| agency \| \(children hidden\)$/m);
  assert.match(tier1, /^i18n \[bool\] not entitled \(Inkludert i Tier 3\)/m);
  assert.ok(!/email\.campaigns/.test(tier1));
});

test('(f) legacy flags survive the tree: legacyFromTree(resolve(treeInputFromLegacy(x))) covers x for all 128 combinations', () => {
  const flags = ['users', 'analytics', 'ecommerce', 'blog', 'socialSync', 'emailMarketing', 'general'];
  for (let mask = 0; mask < 128; mask += 1) {
    const x = Object.fromEntries(flags.map((flag, i) => [flag, Boolean(mask & (1 << i))]));
    for (const websitePlan of ['custom', 'tier-1-standard']) {
      const out = legacyFromTree(resolveFeatures(treeInputFromLegacy({ features: x, websitePlan })));
      for (const flag of flags) {
        if (flag === 'socialSync') {
          assert.equal(out.socialSync, false, 'socialSync is always false (the stub tab goes)');
        } else if (x[flag]) {
          assert.equal(out[flag], true, `${flag} kept for ${JSON.stringify(x)} on ${websitePlan}`);
        }
      }
      assert.equal(out.users, true);
    }
  }
});

test('servicesFor: sitePlan, websitePlan and legacy sources; unknown ids are reported, never guessed', () => {
  assert.deepEqual(servicesFor({ sitePlan: { tierId: 'tier-1-standard', services: ['ecom', 'nettbutikk'], oneTimeAddOns: ['pos'] } }), {
    services: ['site', 'changes', 'blog', 'ecom', 'pos'],
    tierId: 'tier-1-standard',
    source: 'sitePlan',
    unknown: ['nettbutikk'],
  });
  assert.deepEqual(servicesFor({ websitePlan: 'tier-2-seo' }).source, 'websitePlan');
  assert.deepEqual(servicesFor({ legacyFeatures: { ecommerce: true } }), { services: ['site', 'ecom'], tierId: null, source: 'legacy', unknown: [] });
  assert.deepEqual(servicesFor({}), { services: ['site'], tierId: null, source: 'none', unknown: [] });
  const resolved = resolveFeatures({ services: ['site', 'shop'] });
  assert.deepEqual(resolved.unknownServices, ['shop']);
  assert.ok(!resolved.effective.has('shop.checkout'), 'an alias is not a service id here');
});

test('spec and client toggles: grants, revokes, locks, defaults, values and scopes', () => {
  const base = { services: ['site', 'changes', 'blog'], tierId: 'tier-1-standard' };
  // Agency grant reaches ancestors; revoke wins over the plan.
  const granted = resolveFeatures({ ...base, spec: { grant: ['shop.subscriptions'], defaults: { shop: true, 'shop.subscriptions': true } } });
  assert.ok(granted.effective.has('shop.subscriptions'));
  assert.ok(!granted.entitled.has('shop.checkout'), 'a key grant does not entitle siblings');
  const revoked = resolveFeatures({ ...base, spec: { revoke: ['blog'] } });
  assert.ok(!revoked.entitled.has('blog') && !revoked.entitled.has('blog.posts'), 'revoking a parent removes its subtree');
  // Service grants and revokes; site cannot be revoked.
  const svc = resolveFeatures({ ...base, spec: { grantServices: ['ecom'], revokeServices: ['changes', 'site'] } });
  assert.ok(svc.effective.has('shop.checkout'));
  assert.ok(!svc.entitled.has('changeRequests'));
  assert.ok(svc.effective.has('users'), 'site stays');
  // Client toggles apply only to client-scope, entitled, unlocked keys.
  const tier3 = { services: servicesFor({ sitePlan: { tierId: 'tier-3-ecommerce' } }).services, tierId: 'tier-3-ecommerce' };
  const toggled = resolveFeatures({ ...tier3, client: { enabled: { 'shop.discounts': false, 'shop.giftcards': true, shop: false, 'shop.payments.paypal': false } }, spec: { locks: ['shop.payments.paypal'] } });
  assert.ok(!toggled.effective.has('shop.discounts'), 'client turned discounts off');
  assert.ok(toggled.effective.has('shop.giftcards'), 'client turned gift cards on');
  assert.ok(toggled.effective.has('shop'), 'shop is agency scope: the client toggle is ignored');
  assert.ok(toggled.effective.has('shop.payments.paypal'), 'a locked key ignores the client toggle');
  const paypal = toggled.nodes.find((n) => n.key === 'shop.payments.paypal');
  assert.equal(paypal.lock, 'agency');
  assert.equal(paypal.canToggle, false);
  const discounts = toggled.nodes.find((n) => n.key === 'shop.discounts');
  assert.deepEqual({ lock: discounts.lock, canToggle: discounts.canToggle, enabled: discounts.enabled, effective: discounts.effective }, { lock: null, canToggle: true, enabled: false, effective: false });
  // requires: Vipps needs Stripe.
  const noStripe = resolveFeatures({ ...tier3, client: { 'shop.payments.vipps': true, 'shop.payments.stripe': false } });
  assert.ok(!noStripe.effective.has('shop.payments.vipps'));
  const vipps = noStripe.nodes.find((n) => n.key === 'shop.payments.vipps');
  assert.equal(vipps.enabled, true);
  assert.deepEqual(vipps.requires, ['shop.payments.stripe']);
  // Values: spec wins, then the highest bundle value, then the catalog type.
  assert.equal(resolveFeatures({ ...tier3, spec: { values: { 'analytics.level': 'basic' } } }).values['analytics.level'], 'basic');
  assert.equal(resolveFeatures({ ...tier3, catalogType: 'menu' }).values['shop.catalog'], 'menu');
  assert.equal(resolveFeatures({ ...tier3, catalogType: 'meny' }).values['shop.catalog'], 'normal', 'unknown catalog types fall back');
  // Plan lock texts.
  const t1 = resolveFeatures(base);
  assert.equal(t1.nodes.find((n) => n.key === 'email').lockText, 'Inkludert i Tier 2');
  assert.equal(t1.nodes.find((n) => n.key === 'shop.checkout').lockText, 'Inkludert i Tier 3');
  assert.deepEqual(t1.includedFrom['shop.bookings'], { tier: 3, services: ['ecom', 'booking'] });
  assert.equal(resolveFeatures({ ...base, lang: 'en' }).nodes.find((n) => n.key === 'email').lockText, 'Included in Tier 2');
  const custom = resolveFeatures({ services: ['site'], tierId: 'custom' });
  assert.equal(custom.nodes.find((n) => n.key === 'changeRequests').lockText, 'Inkludert i Tier 1');
});

test('version skew: keys newer than the hub registry come from the CMS bundles', () => {
  const tree = JSON.parse(JSON.stringify(FEATURE_TREE));
  tree.registryVersion = '2.4.0';
  tree.nodes.push({ key: 'shop.newThing', type: 'bool', scope: 'client', default: true, owner: 'cms', since: '2.4.0', label: { nb: 'Ny', en: 'New' }, hint: { nb: 'Ny', en: 'New' } });
  const registry = createFeatureRegistry(tree);
  const services = registry.servicesFor({ sitePlan: { tierId: 'tier-3-ecommerce' } }).services;
  // An old hub (registry 2.3.0) lists what it knows; shop.newThing is not in its list.
  const hubEntitled = [...registry.resolveFeatures({ services }).entitled].filter((k) => k !== 'shop.newThing' && k !== 'shop.digital');
  const resolved = registry.resolveFeatures({ services, hubEntitled, hubRegistryVersion: '2.3.0' });
  assert.ok(resolved.effective.has('shop.newThing'), 'the newer key is entitled from the services');
  assert.ok(!resolved.entitled.has('shop.digital'), 'for keys the hub knows, its list decides');
  assert.equal(compareVersions('2.3.0', '2.4.0'), -1);
  assert.equal(compareVersions('x', '2.4.0'), null);
  assert.deepEqual(resolved.warnings, []);
});

test('an unparseable hub registry version never lets the hub list decide every key', () => {
  const tier2 = servicesFor({ sitePlan: { tierId: 'tier-2-seo' } });
  for (const version of ['1', 'v2.3', 'garbage']) {
    const resolved = resolveFeatures({ services: tier2.services, tierId: tier2.tierId, hubEntitled: ['shop', 'shop.checkout'], hubRegistryVersion: version });
    assert.ok(resolved.entitled.has('users') && resolved.entitled.has('forms') && resolved.entitled.has('blog.autoPosts'), `${version}: the CMS bundles decide`);
    assert.ok(!resolved.entitled.has('shop.checkout'), `${version}: the ignored hub list grants nothing either`);
    assert.match(resolved.warnings[0], /is not a version/);
  }
});

test('a hub that collapses a parent\'s children into the parent does not switch them off', () => {
  const tier1 = servicesFor({ sitePlan: { tierId: 'tier-1-standard' } });
  const full = [...resolveFeatures({ services: tier1.services, tierId: tier1.tierId }).entitled];
  assert.ok(full.includes('blog.posts'));
  // An older delivery vocabulary mapped blog.posts to blog before sending the list.
  const collapsed = full.filter((k) => !k.startsWith('blog.'));
  const resolved = resolveFeatures({ services: tier1.services, tierId: tier1.tierId, hubEntitled: collapsed, hubRegistryVersion: '2.3.0' });
  assert.ok(resolved.effective.has('blog.posts'), 'client-written posts stay on (owner decision)');
  assert.ok(!resolved.entitled.has('blog.autoPosts'), 'the CMS bundles still keep auto posts at tier 2+');
  assert.ok(resolved.warnings.some((w) => /entitles blog but none of/.test(w)));
  // A hub that lists a child is trusted for that parent's children.
  const partial = resolveFeatures({ services: tier1.services, tierId: tier1.tierId, hubEntitled: [...collapsed, 'blog.posts'], hubRegistryVersion: '2.3.0' });
  assert.deepEqual(partial.warnings, []);
});

test('aliases work in client toggles, spec defaults and spec values; the real key wins', () => {
  const tier2 = servicesFor({ sitePlan: { tierId: 'tier-2-seo' } });
  const base = { services: tier2.services, tierId: tier2.tierId };
  assert.ok(resolveFeatures(base).effective.has('blog.autoPosts'));
  assert.ok(!resolveFeatures({ ...base, client: { 'blog.localPosts': false } }).effective.has('blog.autoPosts'), 'a stored toggle under the old name turns auto posts off');
  assert.ok(!resolveFeatures({ ...base, client: { enabled: { 'blog.localPosts': false } } }).effective.has('blog.autoPosts'));
  assert.ok(!resolveFeatures({ ...base, spec: { defaults: { 'blog.localPosts': false } } }).effective.has('blog.autoPosts'), 'a hub default under the old name');
  assert.ok(resolveFeatures({ ...base, client: { 'blog.localPosts': false, 'blog.autoPosts': true } }).effective.has('blog.autoPosts'), 'the real key wins over its alias');
  assert.ok(!resolveFeatures({ ...base, spec: { defaults: { 'seo.backlinkNetwork': false } } }).effective.has('seo.linkNetwork'));
  assert.equal(normalizeFeatureKey('seo.meta'), 'seo.contentHead');
});

test('legacy analytics alone gives statistics, not automatic posts', () => {
  const custom = treeInputFromLegacy({ websitePlan: 'custom', features: { users: true, analytics: true } });
  assert.deepEqual(custom.spec, { defaults: { 'blog.autoPosts': false } });
  const resolved = resolveFeatures(custom);
  assert.ok(resolved.effective.has('analytics'));
  assert.equal(resolved.values['analytics.level'], 'basic');
  assert.ok(resolved.entitled.has('blog.autoPosts') && !resolved.effective.has('blog.autoPosts'), 'entitled through seo, but off unless someone turns it on');
  assert.ok(resolveFeatures({ ...custom, client: { 'blog.autoPosts': true } }).effective.has('blog.autoPosts'), 'the client can still turn it on');
  const tier2 = treeInputFromLegacy({ websitePlan: 'tier-2-seo', features: { users: true, analytics: true } });
  assert.equal(tier2.spec, undefined, 'a plan that includes seo keeps its default');
  assert.ok(resolveFeatures(tier2).effective.has('blog.autoPosts'));
  assert.equal(treeInputFromLegacy({ websitePlan: 'custom', features: { users: true } }).spec, undefined);
});

test('mergeFeatureSpecs keeps the legacy defaults under the agency spec', () => {
  assert.equal(mergeFeatureSpecs(undefined, null), undefined);
  assert.deepEqual(mergeFeatureSpecs({ defaults: { 'blog.autoPosts': false } }, undefined), { defaults: { 'blog.autoPosts': false } });
  assert.deepEqual(mergeFeatureSpecs(undefined, { locks: ['shop.upsell'] }), { locks: ['shop.upsell'] });
  assert.deepEqual(
    mergeFeatureSpecs(
      { defaults: { 'blog.autoPosts': false, 'shop.upsell': true }, grant: ['shop.subscriptions'], rev: 1 },
      { defaults: { 'shop.upsell': false }, values: { 'shop.catalog': 'menu' }, grant: ['shop.subscriptions', 'shop.giftcards'], revoke: ['shop.payments.paypal'], rev: 4 },
    ),
    { defaults: { 'blog.autoPosts': false, 'shop.upsell': false }, values: { 'shop.catalog': 'menu' }, grant: ['shop.subscriptions', 'shop.giftcards'], revoke: ['shop.payments.paypal'], rev: 4 },
    'per key the agency wins; lists are joined',
  );
  assert.deepEqual(mergeFeatureSpecs({ defaults: { 'blog.autoPosts': false } }, { defaults: { 'blog.localPosts': true } }).defaults, { 'blog.autoPosts': true }, 'an agency alias key overrides the real key underneath');
});

test('a legacy site whose seo comes only from the analytics flag keeps auto posts off under an agency spec', () => {
  const legacy = { websitePlan: 'custom', features: { users: true, analytics: true } };
  const withSpec = resolveProfileObject({ legacy, spec: { locks: ['analytics.level'], values: { 'analytics.level': 'basic' } } });
  assert.ok(withSpec.entitled.has('blog.autoPosts') && !withSpec.effective.has('blog.autoPosts'), 'the legacy default survives an unrelated agency spec');
  assert.equal(withSpec.values['analytics.level'], 'basic');
  // What the old helper did: the agency spec replaced the legacy one and auto posts came on.
  const replaced = resolveFeatures({ ...treeInputFromLegacy(legacy), spec: { locks: ['analytics.level'] } });
  assert.ok(replaced.effective.has('blog.autoPosts'), 'replacing input.spec loses the legacy default');
  const agencyOn = resolveProfileObject({ legacy, spec: { defaults: { 'blog.autoPosts': true } } });
  assert.ok(agencyOn.effective.has('blog.autoPosts'), 'an agency default still wins per key');
});

test('validateFeatureSpec returns paths an AI writer can act on', () => {
  assert.deepEqual(validateFeatureSpec({ rev: 3, grantServices: ['ecom'], grant: ['shop.subscriptions'], revoke: ['shop.payments.paypal'], defaults: { 'shop.upsell': true }, values: { 'shop.catalog': 'normal' }, locks: ['shop.payments.paypal'] }), { ok: true, errors: [] });
  const bad = validateFeatureSpec({
    grantServices: ['nettbutikk'],
    revokeServices: ['site'],
    defaults: { 'shop.foo': true, 'shop.catalog': true, 'shop.upsell': 'yes' },
    values: { 'shop.catalog': 'meny', 'shop.upsell': 'on' },
    grant: ['blog.localPosts'],
    locks: 'shop',
    extra: 1,
  });
  assert.equal(bad.ok, false);
  const paths = bad.errors.map((e) => e.path);
  for (const path of [
    'featureSpec.grantServices[0]',
    'featureSpec.revokeServices[0]',
    'featureSpec.defaults.shop.foo',
    'featureSpec.defaults.shop.catalog',
    'featureSpec.defaults.shop.upsell',
    'featureSpec.values.shop.catalog',
    'featureSpec.values.shop.upsell',
    'featureSpec.grant[0]',
    'featureSpec.locks',
    'featureSpec.extra',
  ]) assert.ok(paths.includes(path), `error at ${path}`);
  assert.match(bad.errors.find((e) => e.path === 'featureSpec.grant[0]').message, /Use blog\.autoPosts/);
  assert.match(bad.errors.find((e) => e.path === 'featureSpec.values.shop.catalog').message, /normal, tiers, menu/);
  assert.equal(validateFeatureSpec(null).ok, false);
  assert.deepEqual(validateFeatureSpec({ grant: ['x'] }, { prefix: '' }).errors[0].path, 'grant[0]');
});

test('docs/feature-entitlements.md lists every key and the 12-profile matrix', () => {
  const doc = readFileSync(new URL('../docs/feature-entitlements.md', import.meta.url), 'utf8');
  for (const node of FEATURE_NODES) assert.ok(doc.includes(`\`${node.key}\``), `${node.key} is documented`);
  for (const [key, row] of Object.entries(MATRIX.matrix)) assert.ok(doc.includes(`| \`${key}\` | ${row.split('').join(' | ')} |`), `matrix row ${key} matches the doc`);
});

test('the hub copy (lib/cms-features.js + data/cms-feature-tree.json) loads its synced tree', async () => {
  const { mkdtempSync, mkdirSync, copyFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { pathToFileURL, fileURLToPath } = await import('node:url');
  const hub = mkdtempSync(path.join(tmpdir(), 'hub-sim-'));
  try {
    mkdirSync(path.join(hub, 'lib'));
    mkdirSync(path.join(hub, 'data'));
    copyFileSync(fileURLToPath(new URL('../server/features.js', import.meta.url)), path.join(hub, 'lib', 'cms-features.js'));
    copyFileSync(fileURLToPath(new URL('../server/feature-tree.json', import.meta.url)), path.join(hub, 'data', 'cms-feature-tree.json'));
    const hubFeatures = await import(pathToFileURL(path.join(hub, 'lib', 'cms-features.js')).href);
    assert.equal(hubFeatures.FEATURE_NODES.length, FEATURE_NODES.length);
    const s = hubFeatures.servicesFor({ sitePlan: { tierId: 'tier-1-standard', services: ['ecom'] } });
    assert.deepEqual([...hubFeatures.resolveFeatures(s).effective].sort(), [...resolveFeatures(servicesFor({ sitePlan: { tierId: 'tier-1-standard', services: ['ecom'] } })).effective].sort());
    assert.deepEqual(hubFeatures.featureRegistryStatus(), { ok: true, error: null });
  } finally {
    rmSync(hub, { recursive: true, force: true });
  }
});

test('a hub copy without its tree, or with a broken one, imports without throwing and fails only the feature calls', async () => {
  const { mkdtempSync, mkdirSync, copyFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { pathToFileURL, fileURLToPath } = await import('node:url');
  const hub = mkdtempSync(path.join(tmpdir(), 'hub-sim-broken-'));
  const errors = [];
  const original = console.error;
  console.error = (line) => errors.push(String(line));
  try {
    mkdirSync(path.join(hub, 'lib'));
    mkdirSync(path.join(hub, 'data'));
    copyFileSync(fileURLToPath(new URL('../server/features.js', import.meta.url)), path.join(hub, 'lib', 'cms-features.js'));
    const missing = await import(pathToFileURL(path.join(hub, 'lib', 'cms-features.js')).href);
    assert.equal(missing.featureRegistryStatus().ok, false);
    assert.match(missing.featureRegistryStatus().error, /not found/);
    assert.deepEqual([missing.FEATURE_NODES.length, missing.FEATURE_TREE, missing.BUNDLES.size], [0, null, 0]);
    assert.throws(() => missing.resolveFeatures({}), /not found/, 'a feature call fails, not the hub');
    assert.ok(errors.some((line) => /feature registry did not load/.test(line)), 'the load error is logged');

    // A tree that fails validation (a second copy of the module, so it is a fresh import).
    const broken = JSON.parse(JSON.stringify(FEATURE_TREE));
    broken.nodes.push({ ...broken.nodes[0] });
    writeFileSync(path.join(hub, 'data', 'cms-feature-tree.json'), JSON.stringify(broken));
    copyFileSync(fileURLToPath(new URL('../server/features.js', import.meta.url)), path.join(hub, 'lib', 'cms-features-2.js'));
    const invalid = await import(pathToFileURL(path.join(hub, 'lib', 'cms-features-2.js')).href);
    assert.equal(invalid.featureRegistryStatus().ok, false);
    assert.throws(() => invalid.servicesFor({}));
    assert.equal(invalid.loadFeatureRegistry().registry, null);
  } finally {
    console.error = original;
    rmSync(hub, { recursive: true, force: true });
  }
});

test('in the CMS the module loads its own tree', () => {
  assert.deepEqual(featureRegistryStatus(), { ok: true, error: null });
});

test('feature tree: owner values are area words, and the module keeps every export name', async () => {
  const owners = [...new Set(FEATURE_NODES.map((node) => node.owner))].sort();
  assert.deepEqual(owners, ['cms', 'email', 'seo']);
  const text = readFileSync(new URL('../server/features.js', import.meta.url), 'utf8') + readFileSync(new URL('../server/feature-tree.json', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /\bWS\d/, 'no planning ids in the registry or its tree');
  const names = Object.keys(await import('../server/features.js')).sort();
  assert.deepEqual(names, ['BUNDLES', 'FEATURE_ALIASES', 'FEATURE_NODES', 'FEATURE_TREE', 'LEGACY_FLAG_SERVICES', 'SERVICE_CATALOG', 'TIER_SERVICES', 'compareVersions', 'createFeatureRegistry', 'featurePromptBlock', 'featureRegistry', 'featureRegistryStatus', 'legacyFromTree', 'loadFeatureRegistry', 'mergeFeatureSpecs', 'normalizeFeatureKey', 'resolveFeatures', 'servicesFor', 'shopModeCap', 'treeInputFromLegacy', 'validateFeatureSpec', 'validateRegistry']);
});
