import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importKeyFor, importRowToOrder, parseImportInput } from '../server/orders-import.js';
import { api, browser, createProduct, employee, payStripe, withShop } from './_shop-harness.js';
import { outboxEvents, seedOrders, webOrder } from './_orders-helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CSV = readFileSync(path.join(here, 'fixtures', 'orders', 'historic-orders.csv'), 'utf8');
const JSON_ROWS = JSON.parse(readFileSync(path.join(here, 'fixtures', 'orders', 'historic-orders.json'), 'utf8'));
/** The five good rows of the fixtures: 1 250,00 + 499,50 + 300 + 2 000,00 + 150 kroner. */
const TOTAL_MINOR = 125000 + 49950 + 30000 + 200000 + 15000;

async function importCsv(base, admin, text, query = '') {
  const res = await fetch(`${base}/shop/admin/orders/import${query}`, { method: 'POST', headers: { ...admin, 'Content-Type': 'text/csv' }, body: text });
  return { status: res.status, data: await res.json() };
}

const storedOrders = async (base, admin) => (await api(base, admin, 'GET', '/orders')).data;
const customers = async (base, admin) => (await api(base, admin, 'GET', '/shop/admin/customers')).data;

test('IM-1 a CSV of historic orders: counts, totals and customer links are kept; bad rows are named', async () => {
  await withShop(async ({ base, admin, root }) => {
    const res = await importCsv(base, admin, CSV);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.imported, 5);
    assert.equal(res.data.duplicates, 0);
    assert.equal(res.data.totalMinor, TOTAL_MINOR);
    assert.deepEqual(res.data.invalid.map((r) => r.row), [6, 7, 8, 9], 'the data rows, counted from 1');
    assert.match(res.data.invalid[0].message, /Datoen/);
    assert.match(res.data.invalid[1].message, /Beløpet/);
    assert.match(res.data.invalid[2].message, /Navn eller e-post/);
    assert.match(res.data.invalid[3].message, /E-postadressen/);
    assert.equal(res.data.customersCreated, 3);
    assert.equal(res.data.customersLinked, 0);

    const orders = await storedOrders(base, admin);
    assert.equal(orders.length, 5);
    assert.deepEqual(orders.map((o) => o.number).sort(), ['H-1', 'H-2', 'H-3', 'H-4', 'H-5']);
    assert.ok(orders.every((o) => o.source === 'import' && o.test === false && o.paymentStatus === 'paid'));
    assert.equal(orders.reduce((s, o) => s + o.totalMinor, 0), TOTAL_MINOR);
    const honey = orders.find((o) => o.externalId === 'G-100');
    assert.equal(honey.purchasedAt.slice(0, 10), '2024-03-05', 'the order keeps its own date');
    assert.equal(honey.customerEmail, 'lise@example.test');
    assert.equal(honey.shippingAddress.city, 'Oslo');

    const rows = await customers(base, admin);
    assert.equal(rows.length, 3);
    const lise = rows.find((c) => c.email === 'lise@example.test');
    assert.equal(lise.orderCount, 3);
    assert.equal(lise.totalSpentMinor, 125000 + 30000 + 200000);
    assert.deepEqual(lise.sources, ['import']);
    assert.equal(lise.consent.marketing, null, 'an imported buyer is not a mailing contact');
    assert.equal(lise.firstOrderAt.slice(0, 10), '2024-03-05');
    assert.equal(lise.lastOrderAt.slice(0, 10), '2025-01-15');
    assert.deepEqual(lise.orderIds.sort(), orders.filter((o) => o.customerEmail === 'lise@example.test').map((o) => o.id).sort(), 'the links point at the stored orders');
    assert.equal((await api(base, admin, 'GET', '/shop/admin/customers?filter=repeat')).data.length, 1);
    assert.equal((await api(base, admin, 'GET', '/shop/admin/customers?filter=lapsed90')).data.length, 3, 'old orders make a lapsed customer');

    const events = outboxEvents(root).map((e) => e.type);
    assert.deepEqual(events.filter((t) => t.startsWith('order.') || t.startsWith('customer.')), [], 'nothing tells the automations about old sales');
  });
});

test('IM-2 running the import again adds nothing: not the CSV, not the same orders as JSON', async () => {
  await withShop(async ({ base, admin }) => {
    assert.equal((await importCsv(base, admin, CSV)).data.imported, 5);
    const before = JSON.stringify([await storedOrders(base, admin), await customers(base, admin)]);
    const again = await importCsv(base, admin, CSV);
    assert.equal(again.data.imported, 0);
    assert.equal(again.data.duplicates, 5);
    assert.equal(again.data.invalid.length, 4);
    assert.equal(again.data.totalMinor, 0);
    const asJson = await api(base, admin, 'POST', '/shop/admin/orders/import', JSON_ROWS);
    assert.equal(asJson.status, 200, JSON.stringify(asJson.data));
    assert.equal(asJson.data.imported, 0, 'the same order ids, the same orders');
    assert.equal(asJson.data.duplicates, 5);
    assert.equal(JSON.stringify([await storedOrders(base, admin), await customers(base, admin)]), before);
    // The series did not move: the next import continues after H-5.
    const more = await api(base, admin, 'POST', '/shop/admin/orders/import', [{ id: 'G-200', date: '2025-03-01', name: 'Ny Kunde', email: 'ny@example.test', total: 10, items: 'Te' }]);
    assert.equal(more.data.imported, 1);
    assert.ok((await storedOrders(base, admin)).some((o) => o.number === 'H-6'));
  });
});

test('IM-3 a dry run writes nothing and tells what would happen', async () => {
  await withShop(async ({ base, admin }) => {
    const dry = await importCsv(base, admin, CSV, '?dryRun=1');
    assert.equal(dry.data.dryRun, true);
    assert.equal(dry.data.imported, 5);
    assert.equal(dry.data.customersCreated, 3);
    assert.equal(dry.data.totalMinor, TOTAL_MINOR);
    assert.deepEqual(await storedOrders(base, admin), []);
    assert.deepEqual(await customers(base, admin), []);
    assert.equal((await importCsv(base, admin, CSV)).data.imported, 5, 'the real run is not blocked by the dry one');
    const second = await importCsv(base, admin, CSV, '?dryRun=1');
    assert.equal(second.data.imported, 0);
    assert.equal(second.data.duplicates, 5);
  });
});

test('IM-4 imported orders count as sales but never in the VAT report; they keep the real order series free', async () => {
  await withShop(async ({ base, hub, admin }) => {
    assert.equal((await importCsv(base, admin, CSV)).data.imported, 5);
    const query = 'from=2020-01-01&to=2099-01-01';
    const sales = (await api(base, admin, 'GET', `/shop/admin/reports?${query}`)).data;
    assert.equal(sales.orders, 5);
    assert.equal(sales.grossMinor, TOTAL_MINOR);
    assert.deepEqual(sales.bySource, [{ source: 'import', orders: 5, totalMinor: TOTAL_MINOR }]);
    const vat = (await api(base, admin, 'GET', `/shop/admin/reports/vat?${query}`)).data;
    assert.deepEqual(vat.rates, []);
    assert.equal(vat.taxMinor, 0);
    assert.equal(vat.excluded.import, 5);
    // A real order after the import: its number, and its place in the buyer's history.
    const lamp = await createProduct(base, admin, { name: 'Lampe', price: 400, stockQty: 5 });
    const v = browser(base);
    await v.post('/cart/add', { product: lamp.id });
    const start = await v.post('/checkout', { provider: 'stripe', terms: '1', email: 'lise@example.test' });
    const id = start.location.split('/').pop();
    hub.sessions.get(id).customerEmail = 'lise@example.test';
    assert.equal((await payStripe(hub, v, id)).status, 200);
    const orders = await storedOrders(base, admin);
    assert.equal(orders.find((o) => o.source !== 'import').number, '1001', 'the real series starts where it always did');
    const vat2 = (await api(base, admin, 'GET', `/shop/admin/reports/vat?${query}`)).data;
    assert.equal(vat2.rates.length, 1);
    assert.equal(vat2.excluded.import, 5);
    const lise = (await customers(base, admin)).find((c) => c.email === 'lise@example.test');
    assert.equal(lise.orderCount, 4);
    assert.deepEqual(lise.sources.sort(), ['checkout', 'import']);
  });
});

test('IM-5 an import of JSON lines keeps each line; an imported order never replaces the name or phone of an existing customer', async () => {
  await withShop(async ({ base, admin }) => {
    const first = await api(base, admin, 'POST', '/shop/admin/orders/import', JSON_ROWS);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    const honey = (await storedOrders(base, admin)).find((o) => o.externalId === 'G-100');
    assert.deepEqual(honey.lines.map((l) => [l.name, l.quantity, l.lineTotalMinor]), [['Honning', 2, 125000]]);
    assert.equal(honey.customerEmail, 'lise@example.test', 'the address is normalized to lower case');
    assert.equal(honey.productName, '2x Honning');
    assert.equal((await customers(base, admin)).find((c) => c.email === 'lise@example.test').name, 'Lise Test', 'a customer the import makes takes the historic name');
  });
  const row = { id: 'cus_1', email: 'lise@example.test', name: 'Lise Nyere', phone: '+4700000009', orderIds: ['w1'], orderCount: 1, totalSpentMinor: 10100, firstOrderAt: '2026-01-01T00:00:00.000Z', lastOrderAt: '2026-01-01T00:00:00.000Z', tags: ['vip'], note: '', sources: ['checkout'], consent: { marketing: null } };
  await withShop(async ({ base, admin }) => {
    const res = await api(base, admin, 'POST', '/shop/admin/orders/import', JSON_ROWS);
    assert.equal(res.data.imported, 5);
    assert.equal(res.data.customersLinked, 1);
    assert.equal(res.data.customersCreated, 2);
    const lise = (await customers(base, admin)).find((c) => c.email === 'lise@example.test');
    assert.equal(lise.name, 'Lise Nyere');
    assert.equal(lise.phone, '+4700000009');
    assert.deepEqual(lise.tags, ['vip']);
    assert.equal(lise.orderCount, 4);
    assert.equal(lise.firstOrderAt.slice(0, 10), '2024-03-05', 'the first order is now the oldest imported one');
    assert.equal(lise.lastOrderAt, '2026-01-01T00:00:00.000Z');
    assert.deepEqual(lise.sources.sort(), ['checkout', 'import']);
  }, {
    seed: (root) => {
      seedOrders(root, [webOrder(1, { customerEmail: 'lise@example.test', customerName: 'Lise Nyere' })]);
      mkdirSync(path.join(root, 'cms', 'shop'), { recursive: true });
      writeFileSync(path.join(root, 'cms', 'shop', 'customers.json'), JSON.stringify([row]));
    },
  });
});

test('IM-6 only the owner imports; the body is checked', async () => {
  await withShop(async ({ base, admin }) => {
    const emp = await employee(base, admin);
    assert.equal((await api(base, emp, 'POST', '/shop/admin/orders/import', JSON_ROWS)).status, 403);
    assert.equal((await api(base, {}, 'POST', '/shop/admin/orders/import', JSON_ROWS)).status, 401);
    assert.equal((await api(base, admin, 'POST', '/shop/admin/orders/import', {})).status, 400);
    assert.equal((await api(base, admin, 'POST', '/shop/admin/orders/import', [])).status, 400);
    assert.equal((await importCsv(base, admin, '')).status, 400);
    const tooMany = ['Dato;Kunde;Totalt', ...Array.from({ length: 5001 }, () => '2025-01-01;A;1')].join('\n');
    const res = await importCsv(base, admin, tooMany);
    assert.equal(res.status, 400);
    assert.match(res.data.message, /5000/);
    assert.deepEqual(await storedOrders(base, admin), []);
  });
});

test('IM-7 rows: column names in both languages, a stable key per order, future dates and bad amounts refused', () => {
  const nb = importRowToOrder({ Ordrenummer: 'A1', Dato: '2024-05-06', Kunde: 'Test Person', 'E-post': 'T@Example.test', Totalt: '1 299,50', Varer: 'Ting', Valuta: 'nok' });
  assert.equal(nb.order.totalMinor, 129950);
  assert.equal(nb.order.customerEmail, 't@example.test');
  assert.equal(nb.order.currency, 'NOK');
  const en = importRowToOrder({ orderId: 'A1', date: '2024-05-06', customerName: 'Other Name', email: 'x@example.test', amount: 5, products: 'Annet' });
  assert.equal(en.order.importKey, nb.order.importKey, 'the order id alone makes the key');
  const noId = (over = {}) => importRowToOrder({ date: '2024-05-06T10:00:00Z', name: 'A', email: 'a@example.test', total: 10, items: 'Te', ...over }).order.importKey;
  assert.equal(noId(), noId(), 'without an id: the same date, buyer, total and items');
  assert.notEqual(noId(), noId({ total: 11 }));
  assert.notEqual(noId(), noId({ date: '2024-05-07T10:00:00Z' }));
  assert.match(importRowToOrder({ date: '2999-01-01', name: 'A', total: 1 }).error, /frem i tid/);
  assert.match(importRowToOrder({ date: '2024-01-01', name: 'A', total: 'mye' }).error, /Beløpet/);
  assert.match(importRowToOrder({ date: '2024-01-01', total: 1 }).error, /Navn eller e-post/);
  assert.equal(importRowToOrder({ date: '2024-01-01', name: 'A', total: 0 }).order.totalMinor, 0, 'a free order is still an order');
  assert.equal(importKeyFor({ externalId: 'ID', purchasedAt: '', email: '', name: '', totalMinor: 0, items: '' }), importKeyFor({ externalId: 'id', purchasedAt: 'x', email: 'y', name: 'z', totalMinor: 9, items: 'q' }));
  assert.deepEqual(parseImportInput([{ a: 1 }, 'x', null]).rows, [{ a: 1 }, {}, {}]);
  assert.equal(parseImportInput({ csv: 'Dato;Totalt\n2024-01-01;5\n' }).rows.length, 1);
  assert.ok(parseImportInput(42).error);
});
