/** Child process for store-atomic.test.js: rewrites orders.json through store.js until it is killed. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStore } from '../server/store.js';

const dataPath = process.argv[2];
const store = createStore(dataPath);
const ids = store.getAllOrders().map((order) => order.id);
let i = 0;
for (;;) {
  i += 1;
  store.updateOrder(ids[i % ids.length], { customerName: `Kunde ${i} ${'x'.repeat(200 + (i % 600))}` });
  // A marker file (not stdout, which may be asynchronous on a busy loop) says writes have begun.
  if (i === 1) writeFileSync(join(dataPath, 'child-ready'), String(process.pid));
}
