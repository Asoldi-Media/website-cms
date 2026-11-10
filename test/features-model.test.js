import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRows, changedKeys, orderedNodes } from '../client/panels/settings/features-model.js';

const node = (key, extra = {}) => ({ key, parent: key.includes('.') ? key.slice(0, key.lastIndexOf('.')) : null, type: 'bool', label: key, hint: '', entitled: true, canToggle: true, enabled: true, effective: true, requires: [], ...extra });

test('FM-1 children follow their parent and sit one level deeper', () => {
  const rows = orderedNodes([node('shop.discounts'), node('shop'), node('blog')]);
  assert.deepEqual(rows.map((r) => [r.node.key, r.depth]), [['shop', 0], ['shop.discounts', 1], ['blog', 0]]);
});

test('FM-2 a pending off on the parent disables its children and a locked row stays locked', () => {
  const nodes = [node('shop'), node('shop.discounts'), node('seo', { entitled: false, canToggle: false, enabled: false, effective: false, lockText: 'Inkludert i Tier 3' })];
  const rows = buildRows(nodes, { shop: false });
  assert.equal(rows.find((r) => r.key === 'shop.discounts').disabled, true);
  assert.equal(rows.find((r) => r.key === 'shop').disabled, false);
  const locked = rows.find((r) => r.key === 'seo');
  assert.equal(locked.locked, true);
  assert.equal(locked.lockText, 'Inkludert i Tier 3');
});

test('FM-3 only real changes to toggleable rows are sent', () => {
  const nodes = [node('shop'), node('seo', { canToggle: false })];
  assert.deepEqual(changedKeys(nodes, { shop: true, seo: false, ghost: true }), {});
  assert.deepEqual(changedKeys(nodes, { shop: false }), { shop: false });
});

test('FM-4 a row waits for a feature it requires that is not on', () => {
  const rows = buildRows([node('a', { enabled: false, effective: false }), node('b', { requires: ['a'] })], {});
  assert.deepEqual(rows.find((r) => r.key === 'b').waitingFor, ['a']);
});
