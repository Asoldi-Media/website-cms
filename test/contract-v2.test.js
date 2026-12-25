/** Contract v2: append-only against the frozen v1 fixture, the request registry, and the HTML and seed checks. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as capabilities from '../server/capabilities.js';
import * as slotContract from '../server/cms-slot-contract.js';
import { normalizeSiteSeed } from '../server/site-seed.js';
import { REVIEW_SLOT_NAMES } from '../server/view-models/reviews.js';

const {
  ALL_CMS_SLOTS,
  CMS_ATTRIBUTES,
  CONTRACT_HISTORY,
  CONTRACT_VERSION,
  PAGE_KINDS,
  ROUTE_KEYS,
  SEED_VERSION,
  checkCmsHtmlCompatibility,
  checkCmsSeedCompatibility,
  cmsCapabilities,
  cmsCapabilitiesPromptBlock,
  cmsPackageVersion,
  compareCmsVersions,
  pageKindsForSeedVersion,
} = capabilities;

const V1 = JSON.parse(readFileSync(new URL('./fixtures/contract-v1.json', import.meta.url), 'utf8'));
const REGISTRY = JSON.parse(readFileSync(new URL('./fixtures/contract-v2-requests.json', import.meta.url), 'utf8')).rows;

/** Registry kind → cmsCapabilities() key and the live names of that vocabulary. */
const VOCABULARIES = {
  pageKind: 'pageKinds',
  slot: 'slots',
  schemaKey: 'schemaKeys',
  attribute: 'attributes',
  command: 'commands',
  region: 'regions',
  whenValue: 'whenValues',
  routeKey: 'routeKeys',
  funnelMode: 'funnelModes',
  shopMode: 'shopModes',
  seoFeeler: 'seoFeelers',
  publicEndpoint: 'publicEndpoints',
  adminEndpoint: 'adminEndpoints',
};

function liveNames(caps, key) {
  const value = caps[key];
  if (key === 'attributes') return Object.keys(value);
  if (key === 'publicEndpoints' || key === 'adminEndpoints') return value.map((row) => row.id);
  return [...value];
}

/** Names of each vocabulary that contract v1 already had. */
function v1Names(key) {
  const caps = V1.cmsCapabilities;
  if (key === 'attributes') return [caps.slotAttr, caps.whenAttr];
  if (key === 'publicEndpoints' || key === 'adminEndpoints') return caps[key].map((row) => row.id);
  return Array.isArray(caps[key]) ? caps[key] : [];
}

/** The release the live arrays describe: the package version, or the newest contract release when that is later. */
function contractTarget() {
  const latest = CONTRACT_HISTORY[CONTRACT_HISTORY.length - 1].cms;
  return compareCmsVersions(cmsPackageVersion(), latest) >= 0 ? cmsPackageVersion() : latest;
}

function assertPrefix(before, after, label) {
  assert.ok(Array.isArray(after), `${label} is no longer a list`);
  assert.ok(after.length >= before.length, `${label} lost entries`);
  assert.deepEqual(after.slice(0, before.length), before, `${label} changed or reordered a version 1 entry`);
}

/** Every v1 value is still there: lists keep their v1 entries as a prefix, other values are equal. */
function assertKept(before, after, label) {
  if (Array.isArray(before)) {
    assertPrefix(before, after, label);
    return;
  }
  if (before && typeof before === 'object') {
    for (const key of Object.keys(before)) assertKept(before[key], after?.[key], `${label}.${key}`);
    return;
  }
  assert.deepEqual(after, before, label);
}

test('every value of the frozen contract v1 is kept in the v2 exports (append-only)', () => {
  for (const [name, value] of Object.entries(V1.capabilities)) {
    if (name === 'CONTRACT_VERSION') continue;
    assert.ok(name in capabilities, `export ${name} was removed`);
    assertKept(value, capabilities[name], name);
  }
  for (const [name, value] of Object.entries(V1.slotContract)) {
    assert.ok(name in slotContract, `export ${name} was removed`);
    assertKept(value, slotContract[name], name);
  }
  const now = cmsCapabilities();
  for (const [key, value] of Object.entries(V1.cmsCapabilities)) {
    if (key === 'contractVersion') continue;
    assert.ok(key in now, `cmsCapabilities().${key} was removed`);
    assertKept(value, now[key], `cmsCapabilities().${key}`);
  }
  assert.equal(V1.contractVersion, 1);
});

test('CONTRACT_VERSION is 2 and CONTRACT_HISTORY is monotonic and ends at it', () => {
  assert.equal(CONTRACT_VERSION, 2);
  assert.equal(SEED_VERSION, 2);
  assert.equal(cmsCapabilities().contractVersion, 2);
  assert.equal(cmsCapabilities().seedVersion, 2);
  assert.ok(CONTRACT_HISTORY.length >= 2);
  CONTRACT_HISTORY.forEach((entry, index) => {
    assert.equal(entry.version, index + 1, 'contract versions count up by one');
    assert.ok(compareCmsVersions(entry.cms, '0.0.0') !== null, `history ${entry.version} names a CMS release`);
    if (index) assert.equal(compareCmsVersions(CONTRACT_HISTORY[index - 1].cms, entry.cms), -1, 'each version ships in a later release');
  });
  assert.equal(CONTRACT_HISTORY[CONTRACT_HISTORY.length - 1].version, CONTRACT_VERSION);
  assert.ok(Object.isFrozen(CONTRACT_HISTORY));
});

test('live lists hold no duplicates', () => {
  const caps = cmsCapabilities();
  for (const key of Object.values(VOCABULARIES)) {
    const names = liveNames(caps, key);
    assert.equal(new Set(names).size, names.length, `${key} has a duplicate`);
  }
  const paths = caps.publicEndpoints.map((row) => `${row.method} ${row.path}`);
  assert.equal(new Set(paths).size, paths.length, 'two public endpoints share a method and path');
});

test('registry rows are well formed and unique', () => {
  const seen = new Set();
  for (const row of REGISTRY) {
    const label = JSON.stringify(row);
    assert.ok(VOCABULARIES[row.kind], `${label}: unknown kind`);
    assert.match(row.name, /^\S+$/, `${label}: name`);
    assert.ok(compareCmsVersions(row.since, '0.0.0') !== null, `${label}: since is not a version`);
    assert.match(row.requester, /^[a-z][a-z-]*$/, `${label}: requester is an area name`);
    assert.match(row.implementedBy || '', /^[a-z][a-z-]*$/, `${label}: implementedBy is an area name`);
    if (row.name.endsWith('.*')) {
      assert.ok(row.note, `${label}: a family name says how it becomes names`);
      assert.equal(compareCmsVersions(row.since, contractTarget()), 1, `${label}: a family name is reserved only; its release lists each name`);
    }
    const key = `${row.kind}:${row.name}`;
    assert.ok(!seen.has(key), `${label}: duplicate row`);
    seen.add(key);
    if (row.kind.endsWith('Endpoint')) {
      assert.match(row.method, /^(GET|POST|PUT|DELETE|PATCH)$/, `${label}: method`);
      assert.match(row.path, /^\//, `${label}: path`);
    }
  }
});

test('registry rows for a released version are live, later rows are not, and every new live name has a row', () => {
  const caps = cmsCapabilities();
  const target = contractTarget();
  const failures = [];
  for (const row of REGISTRY) {
    const live = liveNames(caps, VOCABULARIES[row.kind]).includes(row.name);
    const due = compareCmsVersions(row.since, target) <= 0;
    // A row marked liveEarly is on the next train: it may be live before its release, and must be live from it.
    if (row.liveEarly && !due) continue;
    if (due && !live) failures.push(`${row.kind} ${row.name} (asked for by ${row.requester}, since ${row.since}) is not in the live list`);
    if (!due && live) failures.push(`${row.kind} ${row.name} (asked for by ${row.requester}) is live before ${row.since}`);
  }
  for (const [kind, key] of Object.entries(VOCABULARIES)) {
    const before = new Set(v1Names(key));
    for (const name of liveNames(caps, key)) {
      if (before.has(name)) continue;
      const row = REGISTRY.find((r) => r.kind === kind && r.name === name);
      if (!row) failures.push(`${kind} ${name} is live but has no registry row`);
      else if (!row.liveEarly && compareCmsVersions(row.since, target) > 0) failures.push(`${kind} ${name} is live but reserved for ${row.since} (asked for by ${row.requester})`);
    }
  }
  assert.deepEqual(failures, []);
});

test('registry endpoint rows match the live method and path', () => {
  const caps = cmsCapabilities();
  for (const row of REGISTRY.filter((r) => r.kind.endsWith('Endpoint'))) {
    const live = caps[VOCABULARIES[row.kind]].find((e) => e.id === row.name);
    if (!live) continue;
    assert.equal(live.method, row.method, `${row.name} (asked for by ${row.requester}) method`);
    assert.equal(live.path, row.path, `${row.name} (asked for by ${row.requester}) path`);
    assert.equal(live.since, row.since, `${row.name} carries since`);
  }
});

test('CONTRACT_HISTORY lists exactly the registry rows of its release, by vocabulary and by requester', () => {
  for (const entry of CONTRACT_HISTORY.filter((e) => e.version >= 2)) {
    const rows = REGISTRY.filter((row) => row.since === entry.cms);
    const added = {};
    const requesters = {};
    for (const row of rows) {
      const key = VOCABULARIES[row.kind];
      (added[key] ||= []).push(row.name);
      ((requesters[row.requester] ||= {})[key] ||= []).push(row.name);
    }
    const sorted = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, [...v].sort()]));
    assert.deepEqual(sorted(entry.added), sorted(added), `added names of ${entry.cms}`);
    assert.deepEqual(Object.keys(entry.requesters).sort(), Object.keys(requesters).sort(), `requesters of ${entry.cms}`);
    for (const [requester, byKind] of Object.entries(requesters)) {
      assert.deepEqual(sorted(entry.requesters[requester]), sorted(byKind), `names asked for by ${requester}`);
    }
  }
});

test('the registry carries the names other areas asked for', () => {
  const has = (kind, name, requester) => REGISTRY.some((r) => r.kind === kind && r.name === name && r.requester === requester);
  assert.ok(has('schemaKey', 'termsAccept', 'email'));
  for (const name of ['email.click', 'email.confirm', 'email.tick', 'email.hubEvent', 'cart.recover']) assert.ok(has('publicEndpoint', name, 'email'), name);
  assert.ok(has('slot', 'legal.privacyNotice', 'email'));
  assert.ok(has('publicEndpoint', 'features.public', 'platform'));
  assert.ok(has('adminEndpoint', 'features', 'platform'));
  assert.ok(has('slot', 'listing.item.category', 'commerce'));
  for (const name of ['seo.contentHead', 'seo.sitemap', 'seo.robots', 'seo.hostGuard', 'seo.redirects']) assert.ok(has('seoFeeler', name, 'seo'), name);
  assert.ok(has('publicEndpoint', 'seo.sitemap', 'seo') && has('publicEndpoint', 'seo.robots', 'seo'));
  assert.equal(REGISTRY.filter((r) => r.kind === 'pageKind' && r.requester === 'site-intelligence').length, 19);
  // Reserved for a later release.
  assert.ok(has('seoFeeler', 'blog.autoQueue', 'seo'));
  assert.ok(has('slot', 'reviews.*', 'commerce') && has('slot', 'content.*', 'content'));
  const discount = REGISTRY.find((r) => r.kind === 'publicEndpoint' && r.name === 'discount.redirect');
  assert.deepEqual([discount?.method, discount?.path], ['GET', '/api/cms/discount/:code']);
});

test('negative control: the search route key is reserved for a later release and is not live', () => {
  const row = REGISTRY.find((r) => r.kind === 'routeKey' && r.name === 'search');
  assert.ok(row);
  assert.equal(compareCmsVersions(row.since, '2.3.0'), 1);
  assert.equal(ROUTE_KEYS.includes('search'), false);
});

const MOVED_NOTE = 'Moved to 2.5.0: not shipped in 2.4.0.';

test('the 2.4.0 rows are live or moved, and the partner route ships beside them', (t) => {
  const caps = cmsCapabilities();
  const extra = new Set(['email.waitlist', 'partners']);
  const decided = REGISTRY.filter((row) => !extra.has(row.name) && (row.since === '2.4.0' || row.note === MOVED_NOTE));
  const lines = [];
  let live = 0;
  let moved = 0;
  for (const row of decided) {
    const isLive = liveNames(caps, VOCABULARIES[row.kind]).includes(row.name);
    if (isLive) {
      live += 1;
      assert.equal(row.since, '2.4.0', `${row.kind} ${row.name}`);
      lines.push(`${row.name}\t${row.kind}\tlive`);
    } else {
      moved += 1;
      assert.equal(row.since, '2.5.0', `${row.kind} ${row.name}`);
      assert.equal(row.note, MOVED_NOTE, `${row.kind} ${row.name}`);
      lines.push(`${row.name}\t${row.kind}\tmoved`);
    }
  }
  assert.equal(live + moved, decided.length);
  assert.equal(decided.length, 26, 'blogCategory shipped early and is checked on its own');
  const blogCategory = REGISTRY.find((row) => row.kind === 'routeKey' && row.name === 'blogCategory');
  assert.equal(blogCategory.since, '2.5.0');
  assert.equal(blogCategory.liveEarly, true);
  assert.equal(liveNames(caps, 'routeKeys').includes('blogCategory'), true);
  const partners = REGISTRY.find((row) => row.kind === 'routeKey' && row.name === 'partners');
  assert.equal(partners.since, '2.4.0');
  assert.equal(partners.liveEarly, undefined);
  assert.equal(liveNames(caps, 'routeKeys').includes('partners'), true);
  t.diagnostic(`${lines.join('\n')}\nlive ${live} + moved ${moved} = ${decided.length}\n+1 partners`);
});

test('review slot names stay reserved for 2.5.0 and are not in the live slot list', () => {
  for (const name of REVIEW_SLOT_NAMES) {
    assert.equal(ALL_CMS_SLOTS.includes(name), false, name);
    assert.equal(REGISTRY.some((row) => row.kind === 'slot' && row.name === name && row.since === '2.5.0'), true, name);
  }
  for (const name of ['reviews.*', 'content.*']) {
    const row = REGISTRY.find((item) => item.kind === 'slot' && item.name === name);
    assert.equal(row.since, '2.5.0', name);
    assert.match(row.note, /family name/, name);
  }
});

/** Name and kind stay. `since` may move forward only when the row's release is this package version or later. */
function registryDrift(baseline, candidate, releasedFrom) {
  const errors = [];
  for (let i = 0; i < baseline.length; i += 1) {
    const before = baseline[i];
    const after = candidate[i];
    if (!after) {
      errors.push(`${before.kind} ${before.name} was removed`);
      continue;
    }
    if (before.kind !== after.kind || before.name !== after.name) {
      errors.push(`${before.kind} ${before.name} changed to ${after.kind} ${after.name}`);
      continue;
    }
    if (before.since !== after.since) {
      const unreleased = compareCmsVersions(before.since, releasedFrom) >= 0;
      const forward = compareCmsVersions(after.since, before.since) === 1;
      if (!unreleased || !forward) errors.push(`${before.kind} ${before.name} since ${before.since} moved to ${after.since}`);
    }
  }
  return errors;
}

function fixtureCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'cms-registry-'));
  const file = join(dir, 'contract-v2-requests.json');
  const data = JSON.parse(readFileSync(new URL('./fixtures/contract-v2-requests.json', import.meta.url), 'utf8'));
  mutate(data.rows);
  writeFileSync(file, JSON.stringify(data));
  const rows = JSON.parse(readFileSync(file, 'utf8')).rows;
  rmSync(dir, { recursive: true, force: true });
  return rows;
}

const FROZEN_REGISTRY = JSON.parse(readFileSync(new URL('./fixtures/contract-v2-requests-v2.4.0.json', import.meta.url), 'utf8')).rows;

test('the frozen v2.4.0 registry has not drifted except an unreleased since moving forward', () => {
  assert.deepEqual(registryDrift(FROZEN_REGISTRY, REGISTRY, cmsPackageVersion()), []);
});

test('negative control: renaming a 2.3.0 row fails the registry probe once, and only an unreleased since may move', () => {
  assert.equal(cmsPackageVersion(), JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  const renamed = fixtureCopy((rows) => {
    const row = rows.find((item) => item.since === '2.3.0');
    row.name = 'renamed-row';
  });
  assert.equal(registryDrift(REGISTRY, renamed, cmsPackageVersion()).length, 1);
  const deferred = fixtureCopy((rows) => {
    const row = rows.find((item) => item.since === '2.5.0');
    row.since = '2.6.0';
  });
  assert.deepEqual(registryDrift(REGISTRY, deferred, cmsPackageVersion()), []);
  const shipped = fixtureCopy((rows) => {
    const row = rows.find((item) => item.since === '2.3.0');
    row.since = '2.5.0';
  });
  assert.equal(registryDrift(REGISTRY, shipped, cmsPackageVersion()).length, 1);
});

test('the attribute vocabulary names every data-cms attribute with a value list, a pattern or a note', () => {
  for (const [name, spec] of Object.entries(CMS_ATTRIBUTES)) {
    assert.match(name, /^data-cms-[a-z-]+$/);
    assert.ok(spec.values || spec.pattern || spec.note, name);
  }
  for (const name of ['data-cms-listing-extra', 'data-cms-page-kind', 'data-cms-shell-route', 'data-cms-command', 'data-cms-region', 'data-cms-item', 'data-cms-when', 'data-cms-slot']) {
    assert.ok(CMS_ATTRIBUTES[name], name);
  }
  assert.equal(CMS_ATTRIBUTES['data-cms-slot'].values, 'ALL_CMS_SLOTS');
});

function everyLiveValueHtml() {
  const caps = cmsCapabilities();
  const tags = [];
  for (const slot of caps.slots) tags.push(`<div data-cms-slot="${slot}"></div>`);
  for (const command of caps.commands) tags.push(`<a href="#" data-cms-command="${command}" data-cms-then="cart" data-cms-item="product:p-1"></a>`);
  for (const region of caps.regions) tags.push(`<main data-cms-region="${region}"></main>`);
  tags.push(`<div data-cms-when="${caps.whenValues.join('|')}"></div>`);
  for (const kind of caps.pageKinds) tags.push(`<section data-cms-page-kind="${kind}"></section>`);
  for (const [name, spec] of Object.entries(CMS_ATTRIBUTES)) {
    if (Array.isArray(spec.values) && !spec.separator) for (const value of spec.values) tags.push(`<span ${name}="${value}"></span>`);
    if (!spec.values && !spec.pattern) tags.push(`<span ${name}="anything"></span>`);
  }
  return `<!doctype html><html><body>${tags.join('\n')}</body></html>`;
}

test('checkCmsHtmlCompatibility accepts every live value and flags data-cms-slot="cart.bogus"', () => {
  const good = checkCmsHtmlCompatibility({ 'index.html': everyLiveValueHtml() });
  assert.deepEqual(good.errors, []);
  assert.deepEqual(good.warnings, []);
  assert.equal(good.ok, true);
  const bad = checkCmsHtmlCompatibility({ 'shop/index.html': '<header><a data-cms-slot="cart.bogus" href="/cart">0</a></header>' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.files, { 'shop/index.html': [{ attribute: 'data-cms-slot', value: 'cart.bogus' }] });
  assert.match(bad.errors[0], /^shop\/index\.html: data-cms-slot="cart\.bogus" is not in this CMS$/);
});

test('checkCmsHtmlCompatibility checks commands, regions, items and each part of data-cms-when', () => {
  const html = [
    '<a data-cms-command="cart.empty"></a>',
    '<main data-cms-region="sidebar"></main>',
    '<div data-cms-item="post:abc"></div>',
    '<div data-cms-item="product:ok-1"></div>',
    '<p data-cms-when="menu|weekend"></p>',
    '<p data-cms-when=""></p>',
    '<b DATA-CMS-SLOT="Product.Name"></b>',
    '<i data-cms-slot=""></i>',
  ].join('');
  const result = checkCmsHtmlCompatibility([['a.html', html]]);
  assert.deepEqual(result.files['a.html'], [
    { attribute: 'data-cms-command', value: 'cart.empty' },
    { attribute: 'data-cms-region', value: 'sidebar' },
    { attribute: 'data-cms-item', value: 'post:abc' },
    { attribute: 'data-cms-when', value: 'weekend' },
    { attribute: 'data-cms-slot', value: 'Product.Name' },
    { attribute: 'data-cms-slot', value: '' },
  ]);
});

test('checkCmsHtmlCompatibility reads markup only: script text, comments and entities are handled like a browser', () => {
  const html = '<script>var t = \'<b data-cms-slot="cart.bogus">\';</script><!-- <i data-cms-slot="cart.bogus"> --><style>[data-cms-slot="x"]{}</style><p data-cms-slot="product&#46;name"></p>';
  const result = checkCmsHtmlCompatibility(new Map([['page.html', html]]));
  assert.deepEqual(result.errors, []);
});

test('an unknown data-cms attribute name is a warning, not an error', () => {
  const result = checkCmsHtmlCompatibility({ 'x.html': '<div data-cms-sparkle="1" data-cms-slot="product.name"></div>' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.warnings, ['x.html: attribute data-cms-sparkle is not one this CMS reads']);
});

test('checkCmsHtmlCompatibility takes an older capability object and checks against it', () => {
  const older = { slots: V1.cmsCapabilities.slots };
  const result = checkCmsHtmlCompatibility({ 'a.html': '<b data-cms-slot="cart.count"></b>' }, older);
  assert.deepEqual(result.errors, ['a.html: data-cms-slot="cart.count" is not in this CMS']);
});

test('the prompt block is at most 1,400 characters, one line per vocabulary', () => {
  const block = cmsCapabilitiesPromptBlock();
  assert.ok(block.length <= 1400, `prompt block is ${block.length} characters`);
  assert.ok(1400 - block.length >= 60, `prompt block has ${1400 - block.length} characters of headroom`);
  assert.match(block, /Do not invent HTTP endpoints or any name not listed here/);
  assert.match(block, /POST \/api\/cms\/forms\/:id\/submit/);
  const lines = block.split('\n');
  assert.equal(lines.length, 6);
  for (const word of ['Forms:', 'List keys:', 'Page kinds:', 'Slots:', 'Commands:']) assert.ok(lines.some((line) => line.startsWith(word)), word);
  const slotsLine = lines.find((line) => line.startsWith('Slots:'));
  for (const slot of ALL_CMS_SLOTS) {
    const dot = slot.lastIndexOf('.');
    const head = slot.slice(0, dot);
    const tail = slot.slice(dot + 1);
    assert.ok(slotsLine.includes(slot) || new RegExp(`${head.replace(/\./g, '\\.')}\\.\\{[^}]*\\b${tail}\\b`).test(slotsLine), `${slot} is in the prompt`);
  }
});

test('compareCmsVersions orders by major, minor and patch and counts a release candidate as its release', () => {
  assert.equal(compareCmsVersions('2.3.0', '2.3.0'), 0);
  assert.equal(compareCmsVersions('2.3.0-rc.2', '2.3.0'), 0);
  assert.equal(compareCmsVersions('2.2.10', '2.3.0'), -1);
  assert.equal(compareCmsVersions('10.0.0', '9.9.9'), 1);
  assert.equal(compareCmsVersions('2.3', '2.3.0'), null);
});

const V2_SEED = {
  version: 2,
  contract: { version: 2, minCms: '2.3.0' },
  routes: { productIndex: '/produkter', product: '/produkter/:slug', cart: '/handlekurv', aliases: { '/cart': 'cart' } },
  funnel: { cart: { mode: 'synthesize', route: '/handlekurv' }, booking: { mode: 'keep' } },
  setup: { sections: { 'shop.mode': 'closed' } },
  pages: [{ route: '/produkt/a', kind: 'product-page', binding: { mode: 'template', stamped: ['product.name', 'product.buy'], injected: [] } }],
};

test('seed compatibility v2: a valid seed passes on a 2.3.0 CMS and a release candidate', () => {
  for (const packageVersion of ['2.3.0', '2.3.0-rc.1', '2.4.0']) {
    assert.deepEqual(checkCmsSeedCompatibility(V2_SEED, { ...cmsCapabilities(), packageVersion }), { ok: true, errors: [] }, packageVersion);
  }
});

test('seed compatibility v2: minCms above the package fails', () => {
  const result = checkCmsSeedCompatibility(V2_SEED, { ...cmsCapabilities(), packageVersion: '2.2.2' });
  assert.deepEqual(result.errors, ['seed needs CMS 2.3.0 or later; this CMS is 2.2.2']);
  const bad = checkCmsSeedCompatibility({ contract: { version: 2, minCms: 'soon' } }, { ...cmsCapabilities(), packageVersion: '2.3.0' });
  assert.deepEqual(bad.errors, ['seed contract.minCms "soon" is not a version']);
});

test('seed compatibility v2: an unknown route key fails, and the route key search fails in 2.3.0', () => {
  const caps = { ...cmsCapabilities(), packageVersion: '2.3.0' };
  const search = checkCmsSeedCompatibility({ ...V2_SEED, routes: { ...V2_SEED.routes, search: '/sok' } }, caps);
  assert.deepEqual(search.errors, ['route key "search" is not in this CMS']);
  const alias = checkCmsSeedCompatibility({ ...V2_SEED, routes: { aliases: { '/finn': 'search' } } }, caps);
  assert.deepEqual(alias.errors, ['route alias /finn points to "search", which is not a route key in this CMS']);
  const made = checkCmsSeedCompatibility({ routes: { wishlist: '/onsker' } }, caps);
  assert.deepEqual(made.errors, ['route key "wishlist" is not in this CMS']);
});

test('seed compatibility v2: funnel modes, binding slots, shop mode, seed and contract versions are checked', () => {
  const caps = { ...cmsCapabilities(), packageVersion: '2.3.0' };
  const result = checkCmsSeedCompatibility({
    version: 3,
    contract: { version: 3 },
    funnel: { cart: { mode: 'strip' }, wishlist: { mode: 'keep' } },
    setup: { sections: { 'shop.mode': 'auction' } },
    pages: [{ route: '/p', kind: 'product-page', binding: { slots: ['product.bogus'], stamped: [{ slot: 'cart.bogus' }] } }],
  }, caps);
  assert.deepEqual(result.errors, [
    'page /p binding slot "product.bogus" is not in this CMS',
    'page /p binding slot "cart.bogus" is not in this CMS',
    'seed version 3 is newer than this CMS reads (2)',
    'seed contract version "3" is not one this CMS implements (2)',
    'funnel cart mode "strip" is not in this CMS',
    'funnel step "wishlist" is not a route key in this CMS',
    'shop mode "auction" is not in this CMS',
  ]);
});

test('negative control: a version 1 seed gets the same answer as from the version 1 check', () => {
  const v1Seed = {
    version: 1,
    forms: [{ id: 'f1', destination: { type: 'webhook' }, fieldMap: { a: 'email', b: 'made-up' } }],
    pages: [{ route: '/', kind: 'home', slots: { cmsSlots: [{ slot: 'product.name' }, { slot: 'product.bogus' }] } }, { route: '/x', kind: 'made-up' }],
  };
  assert.deepEqual(checkCmsSeedCompatibility(v1Seed), {
    ok: false,
    errors: [
      'form f1 destination "webhook" is not in this CMS',
      'form f1 fieldMap key "made-up" is not in this CMS',
      'page / slot "product.bogus" is not in this CMS',
      'page /x kind "made-up" is not in this CMS',
    ],
  });
  assert.deepEqual(checkCmsSeedCompatibility(null), { ok: true, errors: [], skipped: 'no-seed' });
});

test('a later page kind fails in a version 1 seed and passes in a version 2 seed, as the normalizer reads them', () => {
  const pages = [{ route: '/kategori', kind: 'product-category' }, { route: '/team', kind: 'team' }, { route: '/', kind: 'home' }];
  for (const version of [1, undefined, 0, '1']) {
    const v1 = checkCmsSeedCompatibility({ version, pages });
    assert.deepEqual(v1.errors, [
      'page /kategori kind "product-category" needs seed version 2; a version 1 seed reads it as "other"',
      'page /team kind "team" needs seed version 2; a version 1 seed reads it as "other"',
    ], `version ${version}`);
    const read = normalizeSiteSeed({ version, pages });
    assert.deepEqual(read.pages.map((page) => page.kind), ['other', 'other', 'home'], 'the normalizer agrees');
  }
  assert.deepEqual(checkCmsSeedCompatibility({ version: 2, pages }), { ok: true, errors: [] });
  assert.deepEqual(normalizeSiteSeed({ version: 2, pages }).pages.map((page) => page.kind), ['product-category', 'team', 'home']);
  // Every kind the check accepts survives the normalizer unchanged, for both seed versions.
  for (const version of [1, 2]) {
    const all = PAGE_KINDS.map((kind, i) => ({ route: `/p${i}`, kind }));
    const accepted = all.filter((page) => checkCmsSeedCompatibility({ version, pages: [page] }).ok);
    assert.deepEqual(normalizeSiteSeed({ version, pages: accepted }).pages.map((page) => page.kind), accepted.map((page) => page.kind), `version ${version}`);
    assert.deepEqual(accepted.map((page) => page.kind), [...pageKindsForSeedVersion(version)], `version ${version}`);
  }
});
