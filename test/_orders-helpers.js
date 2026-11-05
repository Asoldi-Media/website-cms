/** Shared setup for the order tests: stored order rows written straight into a data folder, and a few readers. */
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { eventsPath, parseEvents } from '../server/events.js';

/** A stored shop order (paid, one physical line). `i` makes the id, number and time unique; `over` replaces fields. */
export function webOrder(i, over = {}) {
  const totalMinor = over.totalMinor ?? 10000 + i * 100;
  const taxMinor = Math.round(totalMinor - totalMinor / 1.25);
  const at = over.purchasedAt || new Date(Date.now() - i * 3_600_000).toISOString();
  return {
    id: `w${i}`,
    number: String(1000 + i),
    test: false,
    lines: [{ key: `p${i}|default`, productId: `p${i}`, variantId: 'default', name: `Lampe ${i}`, kind: 'physical', quantity: 1, rate: 25, unitGrossMinor: totalMinor, lineTotalMinor: totalMinor, taxMinor, fulfilledQty: 0, refundedQty: 0 }],
    subtotalMinor: totalMinor,
    totalMinor,
    taxMinor,
    taxLines: [{ rate: 25, netMinor: totalMinor - taxMinor, taxMinor }],
    amount: totalMinor / 100,
    currency: 'NOK',
    customerName: `Kunde ${i}`,
    customerEmail: `kunde${i}@example.test`,
    productName: `Lampe ${i}`,
    quantity: 1,
    status: 'new',
    paymentProvider: 'stripe',
    paymentStatus: 'paid',
    amountPaidMinor: totalMinor,
    fulfillment: { status: 'unfulfilled', shipments: [] },
    createdAt: at,
    purchasedAt: at,
    ...over,
  };
}

/** A manual order as the admin stored it before numbers: no lines, no number, an amount in kroner. */
export function manualRow(i, over = {}) {
  const at = over.createdAt || new Date(Date.now() - i * 7_200_000).toISOString();
  return { id: `m${i}`, customerName: `Manuell ${i}`, customerEmail: '', productName: `Tjeneste ${i}`, quantity: 1, amount: 200 * i, currency: 'NOK', status: 'confirmed', preset: 'normal', createdAt: at, purchasedAt: at, ...over };
}

/** Write cms/orders.json under a data folder. */
export function seedOrders(root, rows) {
  const dir = path.join(root, 'cms');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'orders.json'), JSON.stringify(rows));
}

/** Events the site wrote to its outbox. */
export function outboxEvents(root) {
  try {
    return parseEvents(readFileSync(eventsPath(root), 'utf8'));
  } catch {
    return [];
  }
}

/** The files of a folder that match a pattern (empty when the folder is missing). */
export function filesMatching(dir, pattern) {
  return existsSync(dir) ? readdirSync(dir).filter((name) => pattern.test(name)) : [];
}

/**
 * A CMS on a temp data folder with options of its own (a site seed, the hub address). Without `hub` the CMS has no hub link.
 * fn gets { base, root, admin, cms, hub } where hub is the fake hub's state when `hub` is true.
 */
export async function withSite(fn, { siteSeed, hub = false, seed, siteConfig = null } = {}) {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { default: express } = await import('express');
  const { default: createCmsRoutes } = await import('../server/routes.js');
  const { fakeHub, listen, login, SITE_KEY } = await import('./_shop-harness.js');
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-site-'));
  seed?.(root);
  let hubServer = null;
  let hubState = null;
  let hubUrl = '';
  if (hub) {
    const fake = fakeHub();
    fake.state.siteConfig = siteConfig;
    hubState = fake.state;
    hubServer = await listen(fake.app);
    hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
  }
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath: root, hubUrl, siteKey: SITE_KEY, adminSecret: 'test-secret', siteSeed });
  app.use('/api/cms', router);
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}/api/cms`;
  try {
    const admin = await login(base);
    await fn({ base, root, admin, cms: router.cms, hub: hubState });
  } finally {
    router.cms.scheduler.stop();
    await new Promise((r) => server.close(r));
    if (hubServer) await new Promise((r) => hubServer.close(r));
    rmSync(root, { recursive: true, force: true });
  }
}
