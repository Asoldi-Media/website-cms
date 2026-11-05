/** Every slot name and data-cms attribute a CMS runtime reads or writes is declared in the contract. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { CMS_ATTRIBUTES, cmsCapabilities } from '../server/capabilities.js';

/** Runtimes that fill or render slots. Files a later release adds are scanned as soon as they exist. */
const SLOT_RUNTIMES = ['content-runtime.js', 'commerce-runtime.js', 'ssr-fill.js', 'page-shell.js', 'fragments.js'];
/** Every server file that writes or reads data-cms attributes in served HTML. */
const ATTRIBUTE_RUNTIMES = [...SLOT_RUNTIMES, 'forms.js', 'site-hydrator.js', 'site-editor-runtime.js', 'cms-templates.js', 'slot-map.js', 'cms-slot-contract.js'];
const SLOT_GROUPS = ['product', 'post', 'listing', 'cart', 'page', 'legal', 'reviews', 'content', 'consent', 'social', 'form'];

function source(name) {
  const file = new URL(`../server/${name}`, import.meta.url);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

/** Quoted 'group.name' strings: the slot names a runtime passes around. */
export function slotNamesIn(text) {
  const re = new RegExp(`['"\`]((?:${SLOT_GROUPS.join('|')})\\.[A-Za-z][A-Za-z.]*)['"\`]`, 'g');
  return [...new Set([...text.matchAll(re)].map((m) => m[1]))];
}

export function attributeNamesIn(text) {
  return [...new Set([...text.matchAll(/data-cms-[a-z][a-z-]*[a-z]/g)].map((m) => m[0]))];
}

test('the scanners find slot and attribute names', () => {
  assert.deepEqual(slotNamesIn(`nodes(document,'cart.count'); setSlot(x,"product.name"); var u='/api/cms/cart.json';`), ['cart.count', 'product.name']);
  assert.deepEqual(attributeNamesIn('<b data-cms-slot="x" data-cms-listing-extra></b>[data-cms-when]'), ['data-cms-slot', 'data-cms-listing-extra', 'data-cms-when']);
});

test('slot names in the runtimes are live slots', () => {
  const caps = cmsCapabilities();
  const live = new Set(caps.slots);
  const commands = new Set(caps.commands);
  const scanned = SLOT_RUNTIMES.filter((name) => source(name) !== null);
  assert.ok(scanned.includes('content-runtime.js'));
  const missing = [];
  for (const name of scanned) {
    for (const slot of slotNamesIn(source(name))) if (!live.has(slot) && !commands.has(slot)) missing.push(`${name}: ${slot}`);
  }
  assert.deepEqual(missing, []);
  const sample = slotNamesIn("'cart.bogus' 'cart.add'");
  assert.deepEqual(sample.filter((slot) => !live.has(slot) && !commands.has(slot)), ['cart.bogus']);
  assert.ok(commands.has('cart.add') && sample.includes('cart.add'));
});

test('data-cms attributes in the runtimes are in CMS_ATTRIBUTES', () => {
  const missing = [];
  for (const name of ATTRIBUTE_RUNTIMES) {
    const text = source(name);
    if (text === null) continue;
    for (const attr of attributeNamesIn(text)) if (!CMS_ATTRIBUTES[attr]) missing.push(`${name}: ${attr}`);
  }
  assert.deepEqual(missing, []);
});

test('negative control: a runtime that used an undeclared slot or attribute would be caught', () => {
  const live = new Set(cmsCapabilities().slots);
  const fake = "setSlot(document,'cart.bogus',{}); el.setAttribute('data-cms-sparkle','1');";
  assert.deepEqual(slotNamesIn(fake).filter((slot) => !live.has(slot)), ['cart.bogus']);
  assert.deepEqual(attributeNamesIn(fake).filter((attr) => !CMS_ATTRIBUTES[attr]), ['data-cms-sparkle']);
});
