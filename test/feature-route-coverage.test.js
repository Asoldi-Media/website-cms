import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import createCmsRoutes from '../server/routes.js';
import { ROUTE_CLASSES, ROUTE_FEATURES, routeFeatureFor } from '../server/feature-routes.js';
import { FEATURE_NODES } from '../server/features.js';
import { withShop } from './_shop-harness.js';

/** Every route and mount of the router, as 'METHOD /path' and 'USE /prefix'. */
function routerSurface() {
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test'; // the test tick route is part of the surface under test
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-frc-'));
  try {
    const router = createCmsRoutes({ dataPath: root, siteKey: 'frc', adminSecret: 'frc' });
    const routes = router.stack.filter((l) => l.route).flatMap((l) => Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${l.route.path}`));
    const mounts = router.stack.filter((l) => !l.route);
    router.cms.scheduler.stop();
    return { routes, mounts };
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved;
    rmSync(root, { recursive: true, force: true });
  }
}

test('feature routes: every route of the CMS router has a feature key or a class (0 unmapped), and no row is stale', () => {
  const { routes, mounts } = routerSurface();
  assert.ok(routes.length >= 150, `the full surface (${routes.length} routes)`);
  const unmapped = routes.filter((route) => !(route in ROUTE_FEATURES));
  assert.deepEqual(unmapped, [], `routes without a feature row: ${unmapped.join(', ')}`);
  const useRows = Object.keys(ROUTE_FEATURES).filter((row) => row.startsWith('USE '));
  const stale = Object.keys(ROUTE_FEATURES).filter((row) => !row.startsWith('USE ') && !routes.includes(row));
  assert.deepEqual(stale, [], `rows for routes that do not exist: ${stale.join(', ')}`);
  // Mounted middleware: the guard itself (runs for every path) and static folders with a USE row.
  for (const layer of mounts) {
    if (layer.regexp.fast_slash) continue;
    const row = useRows.find((r) => layer.regexp.test(r.slice(4)));
    assert.ok(row, `middleware ${layer.name} at ${layer.regexp} has no USE row`);
  }
});

test('feature routes: every method and path is registered once on the CMS router (a guard is middleware, not a second route)', () => {
  const { routes } = routerSurface();
  const twice = [...new Set(routes.filter((route, i) => routes.indexOf(route) !== i))];
  assert.deepEqual(twice, [], `registered more than once: ${twice.join(', ')}`);
});

test('feature routes: OPTIONS on the checkout path lists every method it has, the shop mode guard included', async () => {
  await withShop(async ({ base }) => {
    for (const route of ['/checkout', '/CHECKOUT/', '/cart/add']) {
      const res = await fetch(`${base}${route}`, { method: 'OPTIONS' });
      assert.equal(res.status, 200, route);
      const allow = String(res.headers.get('allow') || '').split(',').sort().join(',');
      assert.equal(allow, route === '/cart/add' ? 'POST' : 'GET,HEAD,POST', route);
    }
  });
});

test('feature routes: every key is a registry key (no aliases) or a route class', () => {
  const keys = new Set(FEATURE_NODES.map((n) => n.key));
  for (const [route, key] of Object.entries(ROUTE_FEATURES)) {
    assert.ok(ROUTE_CLASSES.includes(key) || keys.has(key), `${route} -> ${key}`);
  }
  // What must keep working whatever is switched off.
  for (const route of ['GET /config', 'GET /features', 'PUT /features', 'POST /admin/login', 'GET /angreskjema', 'POST /angreskjema']) assert.equal(ROUTE_FEATURES[route], 'core', route);
  for (const route of ['POST /checkout/notify', 'GET /checkout/return', 'POST /orders/:id/refund', 'GET /orders/:id', 'GET /downloads/:token', 'GET /shop/admin/reports/vat', 'GET /email/waitlist/unsubscribe', 'POST /email/waitlist/unsubscribe']) assert.equal(ROUTE_FEATURES[route], 'retained', route);
});

test('feature routes: requests resolve to their row (static paths before parameters, HEAD as GET, mounts by prefix)', () => {
  assert.deepEqual(routeFeatureFor('GET', '/orders/stats'), { route: 'GET /orders/stats', key: 'retained' });
  assert.deepEqual(routeFeatureFor('GET', '/orders/ord_1'), { route: 'GET /orders/:id', key: 'retained' });
  assert.deepEqual(routeFeatureFor('HEAD', '/catalog'), { route: 'GET /catalog', key: 'shop' });
  assert.deepEqual(routeFeatureFor('GET', '/posts/hello-world/'), { route: 'GET /posts/:slug', key: 'blog.posts' });
  assert.deepEqual(routeFeatureFor('GET', '/account/bookings/bk_1.ics'), { route: 'GET /account/bookings/:id.ics', key: 'shop.bookings' });
  assert.deepEqual(routeFeatureFor('POST', '/cart/code/remove'), { route: 'POST /cart/code/remove', key: 'shop.discounts' });
  assert.deepEqual(routeFeatureFor('GET', '/uploads/logo.png'), { route: 'USE /uploads', key: 'core' });
  assert.equal(routeFeatureFor('GET', '/no-such-route'), null);
});
