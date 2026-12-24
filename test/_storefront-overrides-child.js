// Second process for storefront-overrides.test.js: reads the overrides file, pauses, then writes one key.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createOverridesStore } from '../server/i18n/overrides.js';

const dataPath = process.argv[2];
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const store = createOverridesStore({
  dataPath,
  beforeWrite() {
    writeFileSync(join(dataPath, 'child-read'), '1');
    Atomics.wait(sleeper, 0, 0, 400);
  },
});
const result = await store.set('en', { 'cart.title': 'Basket' });
if (!result.ok) {
  process.stderr.write(JSON.stringify(result));
  process.exit(1);
}
