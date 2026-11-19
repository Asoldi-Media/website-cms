/**
 * Which admin routes a user sees: the site's effective features plus the user's rank.
 *
 * Features come from GET /api/cms/features ({ rev, effective: { key: true }, values, nodes: [{ key,
 * parent, labelNb, labelEn, state, lockText? }] }). A CMS without that endpoint (404) falls back to
 * the hub's legacy flags in GET /api/cms/config, with the shop modules from the shop settings, so
 * every site keeps the tabs it had. Any other failure keeps the features the shell already has
 * (featuresAfterError). The rank check is server/ranks.js canAccessTab, the same rule
 * the API applies.
 */
import { canAccessTab, normalizeRank } from '../../server/ranks.js';
import { matchPath } from './router.js';
import { GROUPS, ROUTES } from './routes.js';

const SHOP_MODULE_KEYS = Object.freeze({
  bookings: ['shop.bookings'],
  discounts: ['shop.discounts'],
  giftcards: ['shop.giftcards'],
  subscriptions: ['shop.subscriptions'],
  reviews: ['reviews', 'reviews.onsite'],
  abandoned: ['email.automations.abandonedCart'],
});

/**
 * Feature keys that the legacy hub flags (config.features) and shop modules stand for.
 * @param {object} flags users, general, ecommerce, blog, emailMarketing, analytics (socialSync is gone)
 * @param {object} modules shop modules as shopModulesFrom() returns them
 * @returns {Set<string>}
 */
export function effectiveFromLegacy(flags = {}, modules = {}) {
  const f = flags && typeof flags === 'object' ? flags : {};
  const keys = new Set(['site', 'site.editor', 'site.media', 'content']);
  const add = (...list) => list.forEach((key) => keys.add(key));
  if (f.users !== false) add('users');
  if (f.general) add('forms', 'users.ranks');
  if (f.ecommerce) {
    add('shop', 'shop.checkout', 'shop.payments', 'shop.shipping');
    for (const [module, list] of Object.entries(SHOP_MODULE_KEYS)) if (modules?.[module]) add(...list);
  }
  if (f.blog) add('blog', 'blog.posts');
  if (f.emailMarketing) add('email', 'email.newsletter', 'email.campaigns', 'email.automations');
  if (f.analytics) add('analytics');
  return keys;
}

/** GET /api/cms/features body -> { source: 'tree', rev, effective, nodes, values }, or null for any other shape. */
export function featuresFromResponse(body) {
  if (!body || typeof body !== 'object' || !body.effective || typeof body.effective !== 'object') return null;
  const effective = new Set(Array.isArray(body.effective) ? body.effective.map(String) : Object.keys(body.effective).filter((key) => body.effective[key] === true));
  const nodes = new Map((Array.isArray(body.nodes) ? body.nodes : []).filter((n) => n && typeof n.key === 'string').map((n) => [n.key, n]));
  return { source: 'tree', rev: body.rev ?? null, effective, nodes, values: body.values && typeof body.values === 'object' ? body.values : {} };
}

/**
 * The shell's features after GET /api/cms/features failed. Only a CMS without the endpoint (404)
 * uses the legacy flags (null). Any other failure (a server error, the network, a refused request)
 * keeps what the shell already has, so a passing error never swaps a tree-based menu for the legacy
 * flags, which can show modules the tree locks or hide ones it enables. With nothing loaded yet it
 * is 'failed', and the shell offers a retry.
 * @param {{status?: number}|null} error the ApiError
 * @param {object|null|undefined|'failed'} previous the shell's features (undefined while loading)
 * @returns {object|null|'failed'}
 */
export function featuresAfterError(error, previous) {
  if (error?.status === 404) return null;
  return previous === undefined ? 'failed' : previous;
}

/** The legacy fallback: features from GET /api/cms/config flags and the shop modules. */
export function featuresFromLegacy(config, modules) {
  const tree = config?.featureTree;
  if (Array.isArray(tree)) return { source: 'config', rev: null, effective: new Set(tree.map(String)), nodes: new Map(), values: {} };
  if (tree && typeof tree === 'object') {
    const parsed = featuresFromResponse(tree);
    if (parsed) return { ...parsed, source: 'config' };
  }
  return { source: 'legacy', rev: null, effective: effectiveFromLegacy(config?.features, modules), nodes: new Map(), values: {} };
}

/**
 * 'ok', 'off' (the feature is not effective: the route shows "Ikke aktivert") or 'forbidden' (the
 * rank may not open it: the route is never shown or rendered).
 */
export function routeAccess(route, { rank, effective }) {
  if (!route) return 'forbidden';
  if (route.owner && normalizeRank(rank, 'member') !== 'admin') return 'forbidden';
  if (!canAccessTab(rank, route.tab)) return 'forbidden';
  const keys = route.feature == null ? [] : [].concat(route.feature);
  if (keys.length && !keys.some((key) => effective?.has(key))) return 'off';
  return 'ok';
}

/** The first route whose pattern matches path: { route, params }, or null. */
export function findRoute(path, routes = ROUTES) {
  for (const route of routes) {
    const params = matchPath(route.path, path);
    if (params) return { route, params };
  }
  return null;
}

/** Sidebar groups for this user: [{ id, label, items: [route] }], empty groups left out. */
export function navGroups(ctx, routes = ROUTES) {
  return GROUPS.filter((g) => g.id !== 'settings')
    .map((group) => ({ ...group, items: routes.filter((r) => r.group === group.id && r.nav && routeAccess(r, ctx) === 'ok') }))
    .filter((group) => group.items.length > 0);
}

/** Settings sections this user may open, in menu order. */
export function settingsSections(ctx, routes = ROUTES) {
  return routes.filter((r) => r.group === 'settings' && r.nav && routeAccess(r, ctx) === 'ok');
}

/** Where to land: the first route this user may open (#/home for staff, the blog for writers), or null. */
export function firstPath(ctx, routes = ROUTES) {
  const first = routes.find((r) => r.nav && routeAccess(r, ctx) === 'ok');
  return first ? first.path : null;
}

/**
 * What the shell shows for a path:
 *  - { kind: 'redirect', to } for '/', unknown paths, group roots and routes the rank may not open;
 *  - { kind: 'screen', route, params, access } with access 'ok' or 'off';
 *  - { kind: 'none' } when the user may open nothing at all (rank member).
 */
export function resolvePath(path, ctx, routes = ROUTES) {
  const home = firstPath(ctx, routes);
  if (!home) return { kind: 'none' };
  const found = path && path !== '/' ? findRoute(path, routes) : null;
  if (!found) return { kind: 'redirect', to: home };
  const { route, params } = found;
  if (route.redirect === 'group') {
    const first = routes.find((r) => r.group === route.group && r.nav && routeAccess(r, ctx) === 'ok');
    return { kind: 'redirect', to: first ? first.path : home };
  }
  const access = routeAccess(route, ctx);
  if (access === 'forbidden') return { kind: 'redirect', to: home };
  return { kind: 'screen', route, params, access };
}

/** The i18n key (and node) that explains why a route is off: plan, Asoldi lock or switched off. */
export function lockReason(route, features) {
  const keys = route?.feature == null ? [] : [].concat(route.feature);
  const node = keys.map((key) => features?.nodes?.get(key)).find(Boolean) || null;
  if (node?.lockText) return { text: String(node.lockText), node };
  if (node?.state === 'notEntitled') return { key: 'locked.notEntitled', node };
  if (node?.state === 'locked') return { key: 'locked.agency', node };
  return { key: 'locked.off', node };
}

/**
 * Why a resolved screen shows "Ikke aktivert", or null when it opens: its feature is off
 * (lockReason), or the route is registered ahead of its screen (pending: { key: 'locked.pending' }).
 */
export function screenLock(resolved, features) {
  if (resolved?.kind !== 'screen') return null;
  if (resolved.access === 'off') return { ...lockReason(resolved.route, features), pending: false };
  if (resolved.route?.pending) return { key: 'locked.pending', node: null, pending: true };
  return null;
}

const SWITCHABLE_MODULE_KEYS = new Set(Object.values(SHOP_MODULE_KEYS).flat());

/**
 * Where the user can switch an "Ikke aktivert" route back on: '/settings/features' when the
 * feature is one the site switched off itself (a shop module on the legacy flags, or a tree node in
 * state 'off') and the user may open that page; otherwise null. Plan and Asoldi locks have no link.
 */
export function switchOnPath(route, lock, features, ctx, routes = ROUTES) {
  if (lock?.key !== 'locked.off' || lock.pending) return null;
  const keys = route?.feature == null ? [] : [].concat(route.feature);
  const switchable = features?.source === 'legacy' ? keys.some((key) => SWITCHABLE_MODULE_KEYS.has(key)) : lock.node?.state === 'off';
  if (!switchable) return null;
  const target = findRoute('/settings/features', routes)?.route;
  return target && routeAccess(target, ctx) === 'ok' ? target.path : null;
}
