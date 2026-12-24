import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importJsx } from './_jsx.js';
import { GROUPS, ROUTES } from '../client/app/routes.js';
import { effectiveFromLegacy, featuresAfterError, featuresFromLegacy, featuresFromResponse, findRoute, firstPath, lockReason, navGroups, resolvePath, routeAccess, screenLock, settingsSections, switchOnPath } from '../client/app/access.js';
import { ADMIN_HEAD_ATTR, enterAdminHead } from '../client/app/head.js';
import { ADMIN_SCOPE, enterAdminScope } from '../client/app/scope.js';
import { authErrorKey, paymentsReturnUrl } from '../client/app/session.js';

const LEGACY_SHOP = { users: true, general: true, ecommerce: true, blog: true, emailMarketing: true, analytics: true, socialSync: true };
const ALL_MODULES = { bookings: true, discounts: true, giftcards: true, subscriptions: true, reviews: true, abandoned: true };
const legacy = (rank, flags = LEGACY_SHOP, modules = ALL_MODULES) => ({ rank, effective: featuresFromLegacy({ features: flags }, modules).effective });
const ids = (ctx) => navGroups(ctx).flatMap((g) => g.items.map((r) => r.id));

test('every route has a group, a label, a rank tab and (unless it redirects or is pending) a lazily loaded screen', () => {
  const groups = new Set(GROUPS.map((g) => g.id));
  const seen = new Set();
  for (const route of ROUTES) {
    assert.ok(!seen.has(route.path), `duplicate path ${route.path}`);
    seen.add(route.path);
    assert.ok(groups.has(route.group), `${route.id} group`);
    assert.match(route.label, /^(nav|settings)\.[a-zA-Z]+$/, `${route.id} label is an i18n key`);
    assert.equal(typeof route.tab, 'string', `${route.id} tab`);
    if (route.redirect) continue;
    if (route.pending) {
      // Registered ahead of its screen: never in a menu, nothing to load yet.
      assert.equal(route.load, undefined, `${route.id} pending`);
      assert.equal(route.nav, false, `${route.id} pending`);
      continue;
    }
    assert.equal(typeof route.load, 'function', `${route.id} load`);
    assert.match(String(route.load), /import\(['"]\.\.\/panels\/[a-z]+\/screens\.jsx['"]\)/, `${route.id} loads a panel group lazily`);
    const file = String(route.load).match(/\.\.\/panels\/([a-z]+)\/screens\.jsx/)[1];
    const source = readFileSync(new URL(`../client/panels/${file}/screens.jsx`, import.meta.url), 'utf8');
    assert.match(source, new RegExp(`export (function|const) ${route.screen}\\b`), `${route.id}: panels/${file}/screens.jsx exports ${route.screen}`);
  }
});

test('the shell has no static import of a panel, so panels stay out of the first load', () => {
  for (const file of ['app/Shell.jsx', 'app/AdminApp.jsx', 'app/access.js', 'app/routes.js', 'app/router.js', 'app/session.js', 'ClientCMS.jsx', 'admin-main.jsx']) {
    const source = readFileSync(new URL(`../client/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /^import [^;]*from ['"][./]*panels\//m, `${file} imports a panel statically`);
  }
});

test('the legacy repair is started by LegacyPanel, not by the shell entry, and no file under app/ imports it', () => {
  const read = (file) => readFileSync(new URL(`../client/${file}`, import.meta.url), 'utf8');
  assert.ok(read('panels/shared/LegacyPanel.jsx').includes("from './legacy-watch.js'"));
  for (const file of ['admin-main.jsx', 'ClientCMS.jsx', 'app/Shell.jsx', 'app/AdminApp.jsx', 'app/router.js']) {
    assert.doesNotMatch(read(file), /legacy-(watch|a11y)/, `${file} pulls the legacy repair into the first load`);
  }
  // every component that renders the cms-legacy class starts the repair itself
  for (const file of readdirSync(new URL('../client/panels/', import.meta.url), { recursive: true })) {
    if (!file.endsWith('.jsx') || file.endsWith('LegacyPanel.jsx')) continue;
    const source = read(`panels/${file.split(String.fromCharCode(92)).join("/")}`);
    if (/className=["'`][^"'`]*cms-legacy/.test(source)) assert.ok(source.includes("useLegacyRepair()"), `${file} renders cms-legacy without starting the repair`);
  }
  assert.equal(existsSync(new URL('../client/app/legacy-watch.js', import.meta.url)), false);
});

test('the router is at most 80 lines and depends only on React and the leave guard', () => {
  const source = readFileSync(new URL('../client/app/router.js', import.meta.url), 'utf8');
  assert.ok(source.trimEnd().split('\n').length <= 80, `router.js has ${source.trimEnd().split('\n').length} lines`);
  const imports = [...source.matchAll(/^import .* from ['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ['../ui/dirty.js', 'react']);
});

test('the deep links of the admin resolve, with query strings kept for the panel', () => {
  const ctx = legacy('admin');
  for (const [path, id] of [
    ['/home', 'home'], ['/orders', 'orders'], ['/orders/123', 'orders.item'], ['/orders/abandoned', 'orders.abandoned'],
    ['/products', 'products'], ['/products/new', 'products.new'], ['/products/p1', 'products.item'],
    ['/customers/c1', 'customers.item'], ['/bookings', 'bookings'], ['/blog', 'blog'], ['/blog/42', 'blog.item'], ['/reviews', 'reviews'],
    ['/marketing/email', 'marketing.email'], ['/marketing/campaigns', 'marketing.campaigns'], ['/marketing/automations', 'marketing.automations'], ['/marketing/email/templates', 'marketing.email.templates'], ['/marketing/email/templates/t1', 'marketing.email.templates'],
    ['/site', 'site'], ['/site/pages', 'site.pages'], ['/settings/payments', 'settings.payments'], ['/settings/staff', 'settings.staff'],
  ]) {
    const result = resolvePath(path, ctx);
    assert.equal(result.kind, 'screen', path);
    assert.equal(result.route.id, id, path);
    assert.equal(result.access, 'ok', path);
  }
  assert.deepEqual(findRoute('/orders/7').params, { id: '7' });
  assert.deepEqual(resolvePath('/', ctx), { kind: 'redirect', to: '/home' });
  assert.deepEqual(resolvePath('/no/such/page', ctx), { kind: 'redirect', to: '/home' });
  assert.deepEqual(resolvePath('/settings', ctx), { kind: 'redirect', to: '/settings/general' });
  assert.deepEqual(resolvePath('/marketing', ctx), { kind: 'redirect', to: '/marketing/discounts' });
});

test('collections and content types keep their deep links before their screens, and change requests open', () => {
  const ctx = legacy('admin');
  const features = featuresFromLegacy({ features: LEGACY_SHOP }, ALL_MODULES);
  // A collection opens the product list (like the other detail links until their screens land).
  const collection = resolvePath('/collections/c1', ctx);
  assert.equal(collection.route.id, 'collections.item');
  assert.equal(collection.route.screen, 'ProductsScreen');
  assert.deepEqual(collection.params, { id: 'c1' });
  assert.equal(screenLock(collection, features), null);
  // Content types keep their address and show "Ikke aktivert": coming later.
  for (const [path, id, params] of [
    ['/content/projects/p1', 'content.entry', { type: 'projects', '*': 'p1' }],
    ['/content/projects', 'content.entry', { type: 'projects', '*': '' }],
  ]) {
    const result = resolvePath(path, ctx);
    assert.equal(result.kind, 'screen', path);
    assert.equal(result.route.id, id, path);
    assert.deepEqual(result.params, params, path);
    assert.deepEqual(screenLock(result, features), { key: 'locked.pending', node: null, pending: true }, path);
  }
  const requestsOn = { rank: 'admin', effective: new Set(['changeRequests']) };
  for (const [path, id] of [['/requests/new', 'requests.new'], ['/requests', 'requests']]) {
    const result = resolvePath(path, requestsOn);
    assert.equal(result.kind, 'screen', path);
    assert.equal(result.route.id, id, path);
    assert.equal(result.access, 'ok', path);
    assert.equal(screenLock(result, features), null, path);
  }
  assert.ok(ids(requestsOn).includes('requests'));
  // Without the change requests feature the request link is plain "Ikke aktivert" (switched off).
  const off = resolvePath('/requests/new', ctx);
  assert.equal(off.access, 'off');
  assert.equal(screenLock(off, features).key, 'locked.off');
  // Shop off: the collection link stays put and says why.
  const noShop = resolvePath('/collections/c1', legacy('admin', { users: true }));
  assert.equal(noShop.access, 'off');
  // Writers still only reach the blog and media.
  for (const path of ['/collections/c1', '/content/projects/p1', '/requests/new']) {
    assert.deepEqual(resolvePath(path, legacy('writer')), { kind: 'redirect', to: '/blog' }, path);
  }
  // Pending routes, and change requests on a legacy plan, are in no menu.
  assert.ok(!ids(ctx).some((id) => ['collections.item', 'content.entry', 'requests'].includes(id)));
});

test('both email routes use one screen, so switching between lists and templates keeps the panel mounted', () => {
  const email = ROUTES.find((r) => r.id === 'marketing.email');
  const templates = ROUTES.find((r) => r.id === 'marketing.email.templates');
  assert.equal(email.load, templates.load);
  assert.equal(email.screen, templates.screen);
  assert.equal(email.view, 'lists');
  assert.equal(templates.view, 'templates');
  const automations = ROUTES.find((r) => r.id === 'marketing.automations');
  assert.equal(automations.screen, 'AutomationsScreen');
  assert.equal(automations.load, email.load);
  assert.equal(automations.feature, 'email.automations', 'gated on the automations feature, not the newsletter');
  const source = readFileSync(new URL('../client/panels/marketing/screens.jsx', import.meta.url), 'utf8');
  assert.match(source, /export function EmailScreen\b/);
  assert.match(source, /export function AutomationsScreen\b/);
  assert.equal(email.screen, templates.screen);
});

test('"Ikke aktivert" links to Funksjoner only for a module the site switched off and a user who may open it', () => {
  const route = (id) => ROUTES.find((r) => r.id === id);
  // Legacy flags: the discounts module is off; the owner and staff get the link, a writer never sees the route.
  const modules = { ...ALL_MODULES, discounts: false };
  const legacyFeatures = featuresFromLegacy({ features: LEGACY_SHOP }, modules);
  const owner = { rank: 'admin', effective: legacyFeatures.effective };
  const discounts = resolvePath('/marketing/discounts', owner);
  const lock = screenLock(discounts, legacyFeatures);
  assert.equal(lock.key, 'locked.off');
  assert.equal(switchOnPath(discounts.route, lock, legacyFeatures, owner), '/settings/features');
  assert.equal(switchOnPath(discounts.route, lock, legacyFeatures, { rank: 'employee', effective: legacyFeatures.effective }), '/settings/features');
  // A hub flag (blog) is not switched on in Funksjoner: no link.
  const noBlog = featuresFromLegacy({ features: { ...LEGACY_SHOP, blog: false } }, ALL_MODULES);
  const blogOff = resolvePath('/blog', { rank: 'admin', effective: noBlog.effective });
  assert.equal(switchOnPath(blogOff.route, screenLock(blogOff, noBlog), noBlog, { rank: 'admin', effective: noBlog.effective }), null);
  // No shop at all: Funksjoner stays open (it also holds the content types), so the link points there.
  const noShop = featuresFromLegacy({ features: { users: true } }, {});
  const shopOff = resolvePath('/marketing/discounts', { rank: 'admin', effective: noShop.effective });
  assert.equal(switchOnPath(shopOff.route, screenLock(shopOff, noShop), noShop, { rank: 'admin', effective: noShop.effective }), '/settings/features');
  // Feature tree: only a node in state 'off' links; plan and Asoldi locks do not; pending routes never.
  const tree = featuresFromResponse({
    effective: { shop: true, 'shop.checkout': true, content: true },
    nodes: [
      { key: 'shop.discounts', parent: 'shop', labelNb: 'Rabatter', labelEn: 'Discounts', state: 'off' },
      { key: 'shop.giftcards', parent: 'shop', labelNb: 'Gavekort', labelEn: 'Gift cards', state: 'notEntitled' },
      { key: 'analytics', parent: null, labelNb: 'Analyse', labelEn: 'Analytics', state: 'locked' },
    ],
  });
  const ctx = { rank: 'admin', effective: tree.effective };
  const linkFor = (id) => {
    const resolved = resolvePath(route(id).path, ctx);
    return switchOnPath(resolved.route, screenLock(resolved, tree), tree, ctx);
  };
  assert.equal(linkFor('marketing.discounts'), '/settings/features');
  assert.equal(linkFor('marketing.giftcards'), null);
  assert.equal(linkFor('analytics'), null);
  const pending = resolvePath('/content/projects', ctx);
  assert.equal(switchOnPath(pending.route, screenLock(pending, tree), tree, ctx), null);
});

test('with the features endpoint absent, the legacy hub flags give the tabs the old admin had', () => {
  const groups = navGroups(legacy('admin')).map((g) => g.id);
  assert.deepEqual(groups, ['home', 'orders', 'products', 'customers', 'bookings', 'content', 'reviews', 'marketing', 'site', 'analytics']);
  assert.deepEqual(navGroups(legacy('admin')).find((g) => g.id === 'site').items.map((r) => r.id), ['site', 'site.pages', 'site.media', 'site.forms']);
  assert.deepEqual(settingsSections(legacy('admin')).map((r) => r.id), ['settings.general', 'settings.email', 'settings.features', 'settings.shopStatus', 'settings.store', 'settings.payments', 'settings.shipping', 'settings.tax', 'settings.checkout', 'settings.bookings', 'settings.files', 'settings.test', 'settings.staff']);
  // A site without the shop, blog, email or analytics flags keeps the website tools only.
  const plain = legacy('admin', { users: true });
  assert.deepEqual(navGroups(plain).map((g) => g.id), ['home', 'site']);
  assert.deepEqual(navGroups(plain).find((g) => g.id === 'site').items.map((r) => r.id), ['site', 'site.pages', 'site.media']);
  assert.deepEqual(settingsSections(plain).map((r) => r.id), ['settings.general', 'settings.features', 'settings.staff']);
  assert.deepEqual(settingsSections(legacy('admin', { users: false })).map((r) => r.id), ['settings.general', 'settings.features']);
  // The social sync placeholder is gone even when the old flag is on.
  assert.ok(!ROUTES.some((r) => /social/i.test(r.id) || /social/i.test(r.path)));
  assert.ok(!effectiveFromLegacy({ socialSync: true }).has('social'));
});

test('only a CMS without the features endpoint (404) uses the legacy flags; other failures keep what the shell shows', () => {
  const tree = featuresFromResponse({ rev: 3, effective: { shop: true, blog: true }, nodes: [] });
  const notFound = { status: 404 };
  // No endpoint: the legacy flags, also after a tree was shown (a CMS rolled back).
  assert.equal(featuresAfterError(notFound, undefined), null);
  assert.equal(featuresAfterError(notFound, tree), null);
  for (const error of [{ status: 500 }, { status: 503 }, { status: 0, code: 'network' }, { status: 403 }, new Error('boom'), null]) {
    const name = JSON.stringify(error);
    assert.equal(featuresAfterError(error, tree), tree, `${name}: the tree stays`);
    assert.equal(featuresAfterError(error, null), null, `${name}: the legacy flags stay`);
    assert.equal(featuresAfterError(error, undefined), 'failed', `${name}: nothing yet, so a retry instead of the legacy flags`);
    assert.equal(featuresAfterError(error, 'failed'), 'failed', name);
  }
  // The shell keeps the previous value through a state updater, and shows a retry while it has none.
  const shell = readFileSync(new URL('../client/app/Shell.jsx', import.meta.url), 'utf8');
  assert.match(shell, /\.catch\(\(error\) => live && setTree\(\(previous\) => featuresAfterError\(error, previous\)\)\)/);
  assert.match(shell, /t\('features\.retry'\)/);
});

test('a writer sees the blog and media only; owner-only routes never open for other ranks', () => {
  const writer = legacy('writer');
  assert.deepEqual(ids(writer), ['blog', 'site.media']);
  assert.deepEqual(settingsSections(writer), []);
  assert.equal(firstPath(writer), '/blog');
  for (const route of ROUTES.filter((r) => !r.redirect && !['blog', 'blog.item', 'site.media'].includes(r.id))) {
    assert.equal(routeAccess(route, writer), 'forbidden', route.id);
    assert.deepEqual(resolvePath(route.path.replace(':id', 'x').replace('*', ''), writer), { kind: 'redirect', to: '/blog' }, route.id);
  }
  const employee = legacy('employee');
  const owner = legacy('admin');
  const ownerOnly = ROUTES.filter((r) => r.owner);
  assert.ok(ownerOnly.length > 0);
  for (const route of ownerOnly) {
    // A feature the legacy flags do not stand for stays off for the owner too. The rank check is separate.
    const keys = route.feature == null ? [] : [].concat(route.feature);
    const expected = keys.length && !keys.some((key) => owner.effective.has(key)) ? 'off' : 'ok';
    assert.equal(routeAccess(route, owner), expected, route.id);
    assert.equal(routeAccess(route, employee), 'forbidden', `${route.id} for employee`);
    assert.equal(routeAccess(route, writer), 'forbidden', `${route.id} for writer`);
    assert.ok(!settingsSections(employee).includes(route));
  }
  // A writer on a blog-less site still has the media library.
  assert.equal(firstPath(legacy('writer', { users: true })), '/site/media');
  // Members have nothing.
  assert.deepEqual(resolvePath('/home', legacy('member')), { kind: 'none' });
  assert.deepEqual(resolvePath('/home', legacy('unknown-rank')), { kind: 'none' });
});

test('the feature tree drives the groups; a route whose feature is off shows "Ikke aktivert" with the reason', () => {
  const body = {
    rev: 7,
    effective: { site: true, 'site.editor': true, 'site.media': true, users: true, shop: true, 'shop.checkout': true, 'shop.payments': true, blog: true, 'blog.posts': true },
    values: { 'shop.catalog': 'menu' },
    nodes: [
      { key: 'shop.discounts', parent: 'shop', labelNb: 'Rabatter', labelEn: 'Discounts', state: 'off' },
      { key: 'shop.giftcards', parent: 'shop', labelNb: 'Gavekort', labelEn: 'Gift cards', state: 'notEntitled' },
      { key: 'analytics', parent: null, labelNb: 'Statistikk', labelEn: 'Analytics', state: 'locked', lockText: 'Styres av Asoldi' },
      { key: 'shop.bookings', parent: 'shop', labelNb: 'Timebestilling', labelEn: 'Bookings', state: 'locked' },
    ],
  };
  const features = featuresFromResponse(body);
  assert.equal(features.source, 'tree');
  assert.equal(features.rev, 7);
  const ctx = { rank: 'admin', effective: features.effective };
  assert.deepEqual(navGroups(ctx).map((g) => g.id), ['home', 'orders', 'products', 'customers', 'content', 'site']);
  assert.ok(!ids(ctx).includes('marketing.discounts'));
  const off = resolvePath('/marketing/discounts', ctx);
  assert.equal(off.access, 'off');
  assert.deepEqual(lockReason(off.route, features), { key: 'locked.off', node: body.nodes[0] });
  assert.equal(lockReason(resolvePath('/marketing/giftcards', ctx).route, features).key, 'locked.notEntitled');
  assert.equal(lockReason(resolvePath('/settings/bookings', ctx).route, features).key, 'locked.agency');
  assert.equal(lockReason(resolvePath('/analytics', ctx).route, features).text, 'Styres av Asoldi');
  // Any one of several keys opens a route (email: newsletter or campaigns).
  assert.equal(resolvePath('/marketing/email', { rank: 'admin', effective: new Set(['email.newsletter']) }).access, 'ok');
  // Effective may also be a list of keys; another shape means "no tree" (legacy fallback).
  assert.ok(featuresFromResponse({ effective: ['shop'] }).effective.has('shop'));
  for (const bad of [null, {}, { effective: 'shop' }, 'nope', []]) assert.equal(featuresFromResponse(bad), null);
  // A /config that already carries the resolved tree beats the legacy flags.
  assert.equal(featuresFromLegacy({ featureTree: ['blog'], features: { ecommerce: true } }).effective.has('shop'), false);
  assert.equal(featuresFromLegacy({ featureTree: ['blog'] }).source, 'config');
});

test('the Stripe and PayPal return opens #/settings/payments and drops ?payments=', () => {
  assert.equal(paymentsReturnUrl({ pathname: '/admin', search: '?payments=stripe', hash: '' }), '/admin#/settings/payments');
  assert.equal(paymentsReturnUrl({ pathname: '/admin/', search: '?payments=paypal&x=1', hash: '#/home' }), '/admin/?x=1#/settings/payments');
  assert.equal(paymentsReturnUrl({ pathname: '/admin', search: '', hash: '#/orders' }), null);
  assert.equal(resolvePath('/settings/payments', legacy('admin')).route.screen, 'PaymentsScreen');
});

test('sign-in and password errors map to messages, never to a sign-out', () => {
  assert.equal(authErrorKey('login', 401), 'login.failed');
  assert.equal(authErrorKey('login', 429), 'error.tooMany');
  assert.equal(authErrorKey('login', 0), 'error.network');
  assert.equal(authErrorKey('password', 401), 'password.wrongCurrent');
  assert.equal(authErrorKey('password', 400), 'password.rule');
  assert.equal(authErrorKey('password', 500), 'error.server');
});

test('an importer of ./ClientCMS renders the admin shell', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./ClientCMS'], './client/ClientCMS.jsx');
  const mod = await importJsx(`
    export { ClientCMS, default as ClientCMSDefault } from './client/ClientCMS.jsx';
    export { createElement as h } from 'react';
    export { renderToStaticMarkup } from 'react-dom/server.node';
  `);
  assert.equal(typeof mod.ClientCMS, 'function');
  assert.equal(mod.ClientCMSDefault, mod.ClientCMS);
  const html = mod.renderToStaticMarkup(mod.h(mod.ClientCMS));
  assert.match(html, /data-cms-admin="shell"/);
  // No stored session: the sign-in form, in Norwegian, with labelled fields.
  assert.match(html, /<h1[^>]*>Logg inn<\/h1>/);
  assert.match(html, /<label for="[^"]+"[^>]*>Brukernavn/);
  assert.match(html, /type="password"/);
  assert.doesNotMatch(html, /Social|Dashboard \(soon\)|Coming soon/i);
});

/** The CSS a host bundler collects when it follows `entry`'s imports (packages stay external, as in a host). */
async function cssOfBundle(entry) {
  const { build } = await import('esbuild');
  const result = await build({
    stdin: { contents: entry, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'jsx', sourcefile: 'host-entry.jsx' },
    bundle: true,
    write: false,
    outdir: 'host-out',
    format: 'esm',
    platform: 'browser',
    packages: 'external',
    jsx: 'automatic',
    loader: { '.js': 'jsx' },
    logLevel: 'silent',
  });
  return result.outputFiles.filter((file) => file.path.endsWith('.css')).map((file) => file.text).join('\n');
}

/** selector -> { property: value } for every rule outside @keyframes (later rules win, as in the browser). */
async function rulesOf(css) {
  const { default: postcss } = await import('postcss');
  const rules = new Map();
  postcss.parse(css).walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && /keyframes$/i.test(rule.parent.name)) return;
    for (const selector of rule.selectors) {
      const decls = rules.get(selector) || {};
      rule.walkDecls((decl) => {
        decls[decl.prop] = decl.value;
      });
      rules.set(selector, decls);
    }
  });
  return rules;
}

test('an importer of ./ClientCMS also gets the admin stylesheet, scoped to the admin', async () => {
  const rules = await rulesOf(await cssOfBundle("export { ClientCMS } from './client/ClientCMS.jsx';"));
  const scoped = (cls) => rules.get(`:where(.${ADMIN_SCOPE}) .${cls}`) || {};
  // The theme classes the shell, sign-in card, drawer and dialogs use, and the variables behind them.
  assert.equal(scoped('bg-surface')['background-color'], 'var(--cms-surface)');
  assert.equal(scoped('bg-overlay')['background-color'], 'var(--cms-overlay)');
  assert.equal(scoped('bg-canvas')['background-color'], 'var(--cms-bg)');
  assert.equal(scoped('rounded-cms')['border-radius'], 'var(--cms-radius)');
  assert.equal(scoped('font-cms')['font-family'], 'var(--cms-font)');
  assert.equal(scoped('border-subtle')['border-color'], 'var(--cms-border)');
  assert.equal(rules.get(':root')['--cms-surface'], '#ffffff');
  // Tailwind's base styles come along, also scoped: borders are solid inside the admin.
  assert.equal(rules.get(`:where(.${ADMIN_SCOPE}) *`)['border-style'], 'solid');
  // Nothing in it styles the host's own pages: every rule is the admin's (scoped, the tokens, the
  // .cms-legacy panels, the email editor), none a bare utility or element.
  for (const selector of rules.keys()) {
    const own = selector.startsWith(`:where(.${ADMIN_SCOPE})`) || selector === ':root' || /^\.(cms-|email-gjs)/.test(selector);
    assert.ok(own, `the host page would match ${selector}`);
  }
  // Negative control: AdminApp on its own (what the export renders) brings none of the theme rules.
  const bare = await rulesOf(await cssOfBundle("export { AdminApp } from './client/app/AdminApp.jsx';"));
  for (const selector of bare.keys()) assert.doesNotMatch(selector, /\.(bg-surface|bg-overlay|bg-canvas)$/, selector);
});

test('the admin scope is on <html> while an admin is mounted, and only then', () => {
  const classes = new Set(['host-theme']);
  const root = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } };
  const first = enterAdminScope(root);
  assert.ok(classes.has(ADMIN_SCOPE));
  const second = enterAdminScope(root);
  first();
  first();
  assert.ok(classes.has(ADMIN_SCOPE), 'a second admin is still mounted');
  second();
  assert.ok(!classes.has(ADMIN_SCOPE), 'gone with the last admin');
  assert.ok(classes.has('host-theme'), 'the host keeps its own classes');
  assert.equal(typeof enterAdminScope(null), 'function', 'no document (server render): nothing to do');
  const source = readFileSync(new URL('../client/ClientCMS.jsx', import.meta.url), 'utf8');
  assert.match(source, /enterAdminScope\(\)/);
  assert.match(source, /import '\.\.\/admin-dist\/client-cms\.css';/);
});

/** A stand-in document: <html> attributes, the head's elements and the title. */
function standInDocument({ lang = null, title = '', metas = [] } = {}) {
  const attrs = new Map(lang === null ? [] : [['lang', lang]]);
  const head = [];
  const element = (tag) => {
    const own = new Map();
    const el = {
      tag,
      getAttribute: (name) => (own.has(name) ? own.get(name) : null),
      setAttribute: (name, value) => own.set(name, String(value)),
      remove: () => {
        const at = head.indexOf(el);
        if (at >= 0) head.splice(at, 1);
      },
    };
    return el;
  };
  const doc = {
    title,
    head: { appendChild: (el) => head.push(el) },
    documentElement: { getAttribute: (n) => (attrs.has(n) ? attrs.get(n) : null), setAttribute: (n, v) => attrs.set(n, String(v)), removeAttribute: (n) => attrs.delete(n) },
    createElement: element,
  };
  for (const content of metas) {
    const meta = element('meta');
    meta.setAttribute('name', 'robots');
    meta.setAttribute('content', content);
    head.push(meta);
  }
  const robots = () => head.filter((el) => el.tag === 'meta' && el.getAttribute('name') === 'robots').map((el) => el.getAttribute('content'));
  return { doc, head, robots, lang: () => doc.documentElement.getAttribute('lang') };
}

test('a React host that shows the admin gets noindex while it is open, then its own lang, title and robots back', () => {
  // The host's index.html says index,follow: the admin still adds its own noindex next to it.
  const page = standInDocument({ lang: 'de', title: 'Host home', metas: ['index,follow'] });
  const leave = enterAdminHead(page.doc);
  assert.deepEqual(page.robots(), ['index,follow', 'noindex,nofollow']);
  assert.equal(page.head.at(-1).getAttribute(ADMIN_HEAD_ATTR), 'robots');
  // The admin sets its language and title while it is open (AdminApp and Shell do this).
  page.doc.documentElement.setAttribute('lang', 'nb');
  page.doc.title = 'Ordrer · Nettbutikk';
  const second = enterAdminHead(page.doc);
  second();
  second();
  assert.deepEqual(page.robots(), ['index,follow', 'noindex,nofollow'], 'another admin is still mounted');
  leave();
  assert.deepEqual(page.robots(), ['index,follow'], 'only the host meta is left');
  assert.equal(page.lang(), 'de');
  assert.equal(page.doc.title, 'Host home');
  leave();
  assert.deepEqual(page.robots(), ['index,follow'], 'a second undo changes nothing');
  // A host without a lang attribute or a robots meta gets exactly that back.
  const bare = standInDocument({ title: 'Shop' });
  const undo = enterAdminHead(bare.doc);
  assert.deepEqual(bare.robots(), ['noindex,nofollow']);
  bare.doc.documentElement.setAttribute('lang', 'en');
  bare.doc.title = 'Hjem · Shop';
  undo();
  assert.deepEqual(bare.robots(), []);
  assert.equal(bare.lang(), null);
  assert.equal(bare.doc.title, 'Shop');
  assert.equal(typeof enterAdminHead(null), 'function', 'no document (server render): nothing to do');
  // ClientCMS takes the head over before the first paint and gives it back when it unmounts; the
  // admin itself no longer adds a robots meta that would stay on the host's pages.
  const source = readFileSync(new URL('../client/ClientCMS.jsx', import.meta.url), 'utf8');
  assert.match(source, /const leaveHead = enterAdminHead\(\);/);
  assert.match(source, /leaveHead\(\);\s*leaveScope\(\);/);
  const admin = readFileSync(new URL('../client/app/AdminApp.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(admin, /robots/);
});
