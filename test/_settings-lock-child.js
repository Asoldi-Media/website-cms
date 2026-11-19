/**
 * Child process for settings-spec.test.js: an owner save of the shop shipping and its edit stamp, made
 * under the settings lock with a pause between the two, as a second process serving the same site.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSettingsSpec } from '../server/settings-spec.js';
import { createShopDb } from '../server/shop/db.js';

const dataPath = process.argv[2];
const pauseMs = Number(process.argv[3]) || 800;
const spec = createSettingsSpec({ dataPath, log: { warn() {} } });
const shopDb = createShopDb(dataPath);
const sleeper = new Int32Array(new SharedArrayBuffer(4));
spec.locked(() => {
  shopDb.saveSettings({ shipping: { zones: [{ name: 'Norge', countries: ['NO'], methods: [{ type: 'flat', name: 'Eiers frakt', price: 55 }] }] } });
  // A marker file says the lock is held and the owner's value is saved.
  writeFileSync(join(dataPath, 'child-holds-lock'), String(process.pid));
  Atomics.wait(sleeper, 0, 0, pauseMs);
  spec.stampEdited('shop.shipping');
});
