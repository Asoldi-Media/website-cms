import test from 'node:test';
import assert from 'node:assert/strict';
import { fromMinor, toMinor } from '../server/shop/money.js';
import {
  normalizeModifierGroups,
  selectionExtraMajor,
  selectionKey,
  validateSelection,
} from '../server/shop/modifiers.js';

test('normalize reads the flat extras list as one optional group', () => {
  const legacy = [
    { name: 'Gift wrap', price: '1 299,50' },
    { name: 'Card', price: '' },
    { name: '   ', price: '10' },
  ];
  const groups = normalizeModifierGroups(undefined, legacy);
  assert.deepEqual(groups, [{
    id: 'extras',
    name: '',
    mode: 'many',
    required: false,
    min: 0,
    max: 2,
    choices: [
      { id: 'Gift wrap', name: 'Gift wrap', price: 1299.5 },
      { id: 'Card', name: 'Card', price: '', unavailable: true },
    ],
  }]);
  assert.deepEqual(normalizeModifierGroups([], legacy), groups);
  assert.deepEqual(normalizeModifierGroups(groups), groups);

  const sized = normalizeModifierGroups([
    { id: 'size', name: 'Size', mode: 'one', required: true, choices: [{ id: 's', name: 'Small', price: 0 }] },
  ], legacy);
  assert.equal(sized.length, 1);
  assert.equal(sized[0].id, 'size');
  assert.equal(sized[0].choices[0].price, 0);

  assert.deepEqual(normalizeModifierGroups([], []), []);
  assert.deepEqual(normalizeModifierGroups(null, null), []);
  assert.deepEqual(normalizeModifierGroups(null, { name: 'Card', price: '5' }), []);
});

test('normalize clamps counts, lengths and negative prices', () => {
  const long = ` ${'n'.repeat(80)}`;
  const raw = Array.from({ length: 9 }, (_, groupIndex) => ({
    id: `g${groupIndex}`,
    name: groupIndex === 0 ? long : `Group ${groupIndex}`,
    mode: 'one',
    required: false,
    min: -5,
    max: 9,
    choices: Array.from({ length: 31 }, (_, i) => ({
      id: `g${groupIndex}c${i}`,
      name: i === 0 ? long : `Choice ${i}`,
      price: i === 0 ? -4 : i === 1 ? '' : i === 2 ? '12,50' : i === 3 ? 'soon' : 1,
    })),
  }));
  const groups = normalizeModifierGroups(raw, [{ name: 'Ignored', price: '4' }]);
  assert.equal(groups.length, 8);
  assert.deepEqual(groups.map((group) => group.id), ['g0', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7']);
  assert.equal(groups[0].name, 'n'.repeat(60));
  assert.equal(groups[0].mode, 'one');
  assert.equal(groups[0].min, 0);
  assert.equal(groups[0].max, 1);
  assert.equal(groups[0].choices.length, 30);
  assert.equal(groups[0].choices[0].name, 'n'.repeat(60));
  assert.equal(groups[0].choices[0].price, '');
  assert.equal(groups[0].choices[1].price, '');
  assert.equal(groups[0].choices[2].price, 12.5);
  assert.equal(groups[0].choices[3].price, '');
  assert.equal(groups[0].choices[4].price, 1);

  const many = normalizeModifierGroups([{
    id: 'top',
    name: long,
    mode: 'many',
    required: true,
    min: -3,
    max: 100,
    choices: [
      { id: 'basil', name: 'Basil', price: -0.5 },
      { id: 'mint', name: 'Mint', price: 0 },
      { name: '   ', price: 5 },
    ],
  }]);
  assert.equal(many[0].name.length, 60);
  assert.equal(many[0].required, true);
  assert.equal(many[0].min, 1);
  assert.equal(many[0].max, 2);
  assert.deepEqual(many[0].choices, [
    { id: 'basil', name: 'Basil', price: '', unavailable: true },
    { id: 'mint', name: 'Mint', price: 0 },
  ]);

  const tight = normalizeModifierGroups([{
    id: 'pick',
    name: 'Pick',
    mode: 'many',
    min: 4,
    max: 1,
    choices: ['A', 'B', 'C', 'D', 'E'].map((name) => ({ id: name, name, price: 1 })),
  }]);
  assert.equal(tight[0].min, 4);
  assert.equal(tight[0].max, 4);

  const none = normalizeModifierGroups([{
    id: 'none',
    name: 'None',
    mode: 'many',
    min: -2,
    max: -8,
    choices: [{ id: 'a', name: 'A', price: 1 }],
  }]);
  assert.equal(none[0].min, 0);
  assert.equal(none[0].max, 0);
  assert.equal(none[0].required, false);

  const evil = {};
  Object.defineProperty(evil, 'name', { get() { throw new Error('unreadable'); } });
  assert.doesNotThrow(() => normalizeModifierGroups([evil], [evil]));
  assert.deepEqual(normalizeModifierGroups([evil, {
    id: 'ok',
    name: 'Ok',
    choices: [{ id: 'a', name: 'A', price: 2 }],
  }]), [{
    id: 'ok',
    name: 'Ok',
    mode: 'many',
    required: false,
    min: 0,
    max: 1,
    choices: [{ id: 'a', name: 'A', price: 2 }],
  }]);
});

test('required, min, max and one-of rules are enforced with a group id', () => {
  const groups = normalizeModifierGroups([
    {
      id: 'size',
      name: 'Size',
      mode: 'one',
      required: true,
      choices: [
        { id: 's', name: 'Small', price: 0 },
        { id: 'l', name: 'Large', price: 10 },
      ],
    },
    {
      id: 'top',
      name: 'Toppings',
      mode: 'many',
      required: false,
      min: 0,
      max: 3,
      choices: [
        { id: 'a', name: 'Basil', price: 1 },
        { id: 'b', name: 'Mint', price: 1 },
        { id: 'c', name: 'Citrus', price: 1 },
        { id: 'd', name: 'Herb', price: 1 },
      ],
    },
  ]);
  assert.equal(groups[0].min, 1);
  assert.equal(groups[0].max, 1);

  assert.deepEqual(validateSelection(groups, []).errors, [{ groupId: 'size', reason: 'required' }]);
  assert.equal(validateSelection(groups, []).ok, false);

  assert.deepEqual(validateSelection(groups, ['s', 'l']).errors, [{ groupId: 'size', reason: 'one' }]);

  const tooMany = validateSelection(groups, ['s', 'a', 'b', 'c', 'd']);
  assert.equal(tooMany.ok, false);
  assert.deepEqual(tooMany.errors, [{ groupId: 'top', reason: 'max' }]);

  const sauce = normalizeModifierGroups([{
    id: 'sauce',
    name: 'Sauce',
    mode: 'many',
    required: true,
    min: 2,
    max: 3,
    choices: [
      { id: 'hot', name: 'Hot', price: 0 },
      { id: 'mild', name: 'Mild', price: 0 },
      { id: 'sweet', name: 'Sweet', price: 0 },
    ],
  }]);
  assert.deepEqual(validateSelection(sauce, ['hot']).errors, [{ groupId: 'sauce', reason: 'min' }]);
  assert.equal(validateSelection(sauce, ['hot', 'mild']).ok, true);

  const optional = normalizeModifierGroups([{
    id: 'sauce',
    name: 'Sauce',
    mode: 'one',
    required: false,
    choices: [
      { id: 'hot', name: 'Hot', price: 5 },
      { id: 'mild', name: 'Mild', price: '' },
    ],
  }]);
  assert.equal(validateSelection(optional, []).ok, true);
  assert.deepEqual(validateSelection(optional, []).chosen, []);
  const mild = validateSelection(optional, ['mild']);
  assert.equal(mild.ok, false);
  assert.deepEqual(mild.chosen, []);
  assert.deepEqual(mild.errors, [{ groupId: 'sauce', reason: 'unavailable' }]);
  assert.equal(validateSelection(optional, ['hot']).ok, true);
  const both = validateSelection(optional, ['hot', 'mild']);
  assert.equal(both.ok, false);
  assert.deepEqual(both.chosen, ['hot']);
  assert.deepEqual(both.errors, [{ groupId: 'sauce', reason: 'unavailable' }]);

  const ok = validateSelection(groups, ['l', 'a', 'c']);
  assert.deepEqual(ok, { ok: true, errors: [], chosen: ['l', 'a', 'c'] });
});

test('unknown and duplicate choice ids are handled', () => {
  const groups = normalizeModifierGroups([{
    id: 'size',
    name: 'Size',
    mode: 'one',
    required: true,
    choices: [
      { id: 's', name: 'Small', price: '' },
      { id: 'l', name: 'Large', price: 15 },
    ],
  }]);

  const dup = validateSelection(groups, ['l', 'l', 'l']);
  assert.equal(dup.ok, true);
  assert.deepEqual(dup.errors, []);
  assert.deepEqual(dup.chosen, ['l']);
  assert.equal(selectionExtraMajor(groups, ['l', 'l']), selectionExtraMajor(groups, dup.chosen));

  const mixed = validateSelection(groups, ['l', 'nope', 'nope']);
  assert.equal(mixed.ok, false);
  assert.deepEqual(mixed.chosen, ['l']);
  assert.deepEqual(mixed.errors, [{ groupId: '', reason: 'unknown' }]);

  const only = validateSelection(groups, ['missing']);
  assert.equal(only.ok, false);
  assert.deepEqual(only.chosen, []);
  assert.deepEqual(only.errors, [
    { groupId: 'size', reason: 'required' },
    { groupId: '', reason: 'unknown' },
  ]);

  assert.doesNotThrow(() => {
    validateSelection(null, null);
    selectionExtraMajor(undefined, undefined);
    selectionKey(undefined);
  });
});

test('extra sum has no float drift (0.1 + 0.2 style cases)', () => {
  const groups = normalizeModifierGroups([{
    id: 'bits',
    name: 'Bits',
    mode: 'many',
    choices: [
      { id: 'a', name: 'A', price: 0.1 },
      { id: 'b', name: 'B', price: 0.2 },
      { id: 'c', name: 'C', price: '' },
      { id: 'd', name: 'D', price: 0.3 },
    ],
  }]);
  const picked = validateSelection(groups, ['a', 'b']);
  assert.equal(picked.ok, true);
  assert.equal(selectionExtraMajor(groups, picked.chosen), 0.3);
  const withBlank = validateSelection(groups, ['a', 'b', 'c']);
  assert.equal(withBlank.ok, false);
  assert.deepEqual(withBlank.chosen, ['a', 'b']);
  assert.deepEqual(withBlank.errors, [{ groupId: 'bits', reason: 'unavailable' }]);
  assert.equal(selectionExtraMajor(groups, ['a', 'b', 'c']), 0.3);
  assert.equal(selectionExtraMajor(groups, ['a', 'b', 'd']), 0.6);
  assert.equal(selectionExtraMajor(groups, ['a', 'b']), fromMinor(toMinor(0.1) + toMinor(0.2)));

  const tenths = normalizeModifierGroups([{
    id: 'tenths',
    name: 'Tenths',
    mode: 'many',
    choices: Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, price: 0.1 })),
  }]);
  assert.equal(selectionExtraMajor(tenths, tenths[0].choices.map((choice) => choice.id)), 1);
  assert.equal(selectionExtraMajor(groups, []), 0);
});

test('selectionKey is order independent and unambiguous', () => {
  assert.equal(selectionKey(['zest', 'basil', 'zest']), selectionKey(['basil', 'zest']));
  assert.equal(selectionKey(['zest', 'basil']), '["basil","zest"]');
  assert.equal(selectionKey(['basil', 'zest']), '["basil","zest"]');
  assert.equal(selectionKey([]), '[]');
  assert.equal(selectionKey(null), '[]');
  assert.notEqual(selectionKey(['a,b']), selectionKey(['a', 'b']));
  assert.equal(selectionKey(['a,b']), '["a,b"]');
  assert.equal(selectionKey(['a', 'b']), '["a","b"]');
  assert.notEqual(selectionKey(['Sauce,hot']), selectionKey(['Sauce', 'hot']));
  assert.equal(selectionKey(['Sauce, hot']), '["Sauce, hot"]');

  const groups = normalizeModifierGroups([{
    id: 'top',
    name: 'Toppings',
    mode: 'many',
    choices: [
      { id: 'zest', name: 'Zest', price: 1 },
      { id: 'basil', name: 'Basil', price: 1 },
    ],
  }]);
  const left = validateSelection(groups, ['zest', 'basil']).chosen;
  const right = validateSelection(groups, ['basil', 'zest']).chosen;
  assert.equal(selectionKey(left), selectionKey(right));
  assert.equal(selectionKey(left), '["basil","zest"]');
});

// pricing.js adds the extra majors, then converts that total once (toMinor: half away from zero).
function pricingExtraMajor(prices) {
  const sum = prices.reduce((total, price) => total + price, 0);
  return fromMinor(toMinor(sum));
}

function assertPricedLikePricing(groups, ids) {
  const prices = ids.map((id) => groups[0].choices.find((choice) => choice.id === id).price);
  const got = selectionExtraMajor(groups, ids);
  assert.equal(got, pricingExtraMajor(prices));
  assert.equal(toMinor(got), prices.reduce((total, price) => total + toMinor(price), 0));
}

test('stored prices use pricing cents and the extra sum agrees', () => {
  const fixed = [4.2, 8.75, 0.015, 13.335, 6.6, 2.225, 19.994, 0.995, 11.11, 0.007];
  const rows = [
    ['a', '1,005'],
    ['b', 1.005],
    ['c', '0,004'],
    ['d', 0.125],
    ['e', '19,995'],
    ['f', 0.1],
    ['g', 0.2],
    ...fixed.map((price, index) => [`n${index}`, price]),
  ];
  const groups = normalizeModifierGroups([{
    id: 'adds',
    name: 'Adds',
    mode: 'many',
    choices: rows.map(([id, price]) => ({ id, name: id, price })),
  }]);
  const priceOf = (id) => groups[0].choices.find((choice) => choice.id === id).price;

  assert.equal(priceOf('a'), fromMinor(toMinor('1,005')));
  assert.notEqual(priceOf('a'), 1.005);
  assert.equal(priceOf('b'), priceOf('a'));
  assert.equal(priceOf('c'), 0);
  assert.equal(groups[0].choices.find((choice) => choice.id === 'c').unavailable, undefined);
  assert.equal(validateSelection(groups, ['c']).ok, true);
  assert.equal(priceOf('d'), 0.13);
  assert.equal(priceOf('e'), 20);
  for (let index = 0; index < fixed.length; index += 1) {
    assert.equal(priceOf(`n${index}`), fromMinor(toMinor(fixed[index])));
  }

  assertPricedLikePricing(groups, ['a', 'b']);
  assertPricedLikePricing(groups, ['c']);
  assertPricedLikePricing(groups, ['d']);
  assertPricedLikePricing(groups, ['e']);
  assertPricedLikePricing(groups, ['f', 'g']);
  assertPricedLikePricing(groups, ['f', 'g', 'd']);
  assertPricedLikePricing(groups, fixed.map((_, index) => `n${index}`));
});

test('a price above 10000000 major or with an unsafe minor is blank', () => {
  const rejected = [1e21, 1e300, '9007199254740993', 10_000_000.01, 10000001];
  for (const price of rejected) {
    const groups = normalizeModifierGroups([{
      id: 'g',
      name: 'G',
      choices: [
        { id: 'a', name: 'A', price },
        { id: 'b', name: 'B', price: 5 },
      ],
    }]);
    assert.equal(groups[0].choices[0].price, '', String(price));
    assert.equal(groups[0].choices[0].unavailable, true);
    const refused = validateSelection(groups, ['a']);
    assert.equal(refused.ok, false);
    assert.deepEqual(refused.errors, [{ groupId: 'g', reason: 'unavailable' }]);
    assert.equal(selectionExtraMajor(groups, ['a', 'b']), 5);
  }

  const top = normalizeModifierGroups([{
    id: 'g',
    name: 'G',
    mode: 'many',
    choices: [{ id: 'a', name: 'A', price: 10_000_000 }],
  }]);
  assert.equal(top[0].choices[0].price, 10_000_000);
  assert.equal(top[0].choices[0].unavailable, undefined);
  assert.equal(selectionExtraMajor(top, ['a']), 10_000_000);
  assert.equal(Number.isSafeInteger(toMinor(selectionExtraMajor(top, ['a']))), true);

  const groups = Array.from({ length: 8 }, (_, groupIndex) => ({
    id: `g${groupIndex}`,
    name: `Group ${groupIndex}`,
    mode: 'many',
    choices: Array.from({ length: 30 }, (_, choiceIndex) => ({
      id: `g${groupIndex}c${choiceIndex}`,
      name: `C${choiceIndex}`,
      price: 10_000_000,
    })),
  }));
  const full = normalizeModifierGroups(groups);
  const ids = full.flatMap((group) => group.choices.map((choice) => choice.id));
  const total = selectionExtraMajor(full, ids);
  assert.equal(total, 8 * 30 * 10_000_000);
  assert.equal(Number.isSafeInteger(toMinor(total)), true);
});

test('min and max clamp to the choices; required and one-of boundaries', () => {
  const few = normalizeModifierGroups([{
    id: 'g',
    name: 'G',
    mode: 'many',
    min: 5,
    max: 9,
    choices: [
      { id: 'a', name: 'A', price: 1 },
      { id: 'b', name: 'B', price: 2 },
    ],
  }]);
  assert.equal(few[0].required, false);
  assert.equal(few[0].min, 2);
  assert.equal(few[0].max, 2);
  assert.deepEqual(validateSelection(few, []).errors, [{ groupId: 'g', reason: 'min' }]);
  assert.equal(validateSelection(few, ['a', 'b']).ok, true);
  assert.equal(selectionExtraMajor(few, ['a']), 1);

  const zero = normalizeModifierGroups([{
    id: 'z',
    name: 'Z',
    mode: 'many',
    required: false,
    min: 0,
    max: 0,
    choices: [{ id: 'a', name: 'A', price: 1 }],
  }]);
  assert.equal(zero[0].min, 0);
  assert.equal(zero[0].max, 0);
  assert.equal(zero[0].required, false);
  assert.equal(validateSelection(zero, []).ok, true);
  assert.deepEqual(validateSelection(zero, ['a']).errors, [{ groupId: 'z', reason: 'max' }]);

  const requiredZero = normalizeModifierGroups([{
    id: 'r',
    name: 'R',
    mode: 'many',
    required: true,
    min: 0,
    max: 0,
    choices: [
      { id: 'a', name: 'A', price: 1 },
      { id: 'b', name: 'B', price: 2 },
    ],
  }]);
  assert.equal(requiredZero[0].required, true);
  assert.equal(requiredZero[0].min, 1);
  assert.equal(requiredZero[0].max, 1);
  assert.equal(validateSelection(requiredZero, []).errors[0].reason, 'required');
  assert.equal(validateSelection(requiredZero, ['b']).ok, true);

  const one = normalizeModifierGroups([{
    id: 'o',
    name: 'O',
    mode: 'one',
    required: false,
    min: 1,
    choices: [
      { id: 'a', name: 'A', price: 1 },
      { id: 'b', name: 'B', price: 0 },
    ],
  }]);
  assert.equal(one[0].required, true);
  assert.equal(one[0].min, 1);
  assert.equal(one[0].max, 1);
  assert.equal(validateSelection(one, []).errors[0].reason, 'required');
  assert.equal(validateSelection(one, ['b']).ok, true);

  const optionalOne = normalizeModifierGroups([{
    id: 'p',
    name: 'P',
    mode: 'one',
    required: false,
    min: 0,
    choices: [{ id: 'a', name: 'A', price: 1 }],
  }]);
  assert.equal(optionalOne[0].required, false);
  assert.equal(optionalOne[0].min, 0);
  assert.equal(optionalOne[0].max, 1);
  assert.equal(validateSelection(optionalOne, []).ok, true);
});

test('a blank price is kept and refused; zero stays free', () => {
  const groups = normalizeModifierGroups([{
    id: 'g',
    name: 'G',
    mode: 'many',
    required: true,
    choices: [
      { id: 'free', name: 'Free', price: 0 },
      { id: 'blank', name: 'Blank', price: '' },
      { id: 'soon', name: 'Soon', price: 'soon' },
      { id: 'neg', name: 'Neg', price: -1 },
      { id: 'paid', name: 'Paid', price: 1.5 },
    ],
  }]);
  for (const id of ['blank', 'soon', 'neg']) {
    const choice = groups[0].choices.find((item) => item.id === id);
    assert.equal(choice.price, '');
    assert.equal(choice.unavailable, true);
  }
  const free = groups[0].choices.find((item) => item.id === 'free');
  assert.equal(free.price, 0);
  assert.equal(free.unavailable, undefined);
  assert.equal(validateSelection(groups, ['free']).ok, true);
  assert.equal(selectionExtraMajor(groups, ['free']), 0);

  const refused = validateSelection(groups, ['blank', 'paid']);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.chosen, ['paid']);
  assert.deepEqual(refused.errors, [{ groupId: 'g', reason: 'unavailable' }]);
  assert.equal(selectionExtraMajor(groups, ['blank', 'soon', 'paid']), 1.5);

  const onlyBlank = validateSelection(groups, ['soon']);
  assert.equal(onlyBlank.ok, false);
  assert.deepEqual(onlyBlank.errors, [
    { groupId: 'g', reason: 'required' },
    { groupId: 'g', reason: 'unavailable' },
  ]);
});

test('explicit ids stay verbatim; name-derived ids round-trip through 80 characters', () => {
  const explicit = `id-${'q'.repeat(90)}`;
  const groupId = `g-${'q'.repeat(90)}`;
  const kept = normalizeModifierGroups([{
    id: groupId,
    name: 'Sauces',
    choices: [
      { id: explicit, name: 'Long', price: 1 },
      { id: 'Sauce, hot', name: 'Hot', price: 1 },
      { id: 'Sauce, hot', name: 'Duplicate', price: 2 },
      { name: 'Sauce, hot', price: 3 },
    ],
  }]);
  assert.equal(kept[0].id, groupId);
  assert.equal(kept[0].choices[0].id, explicit);
  assert.equal(kept[0].choices[1].id, 'Sauce, hot');
  assert.equal(kept[0].choices.some((choice) => choice.name === 'Duplicate'), false);
  assert.equal(kept[0].choices[2].id, 'Sauce, hot-2');
  assert.equal(kept[0].choices[2].name, 'Sauce, hot');
  const again = normalizeModifierGroups(kept);
  assert.equal(again[0].id, groupId);
  assert.equal(again[0].choices[0].id, explicit);
  assert.equal(again[0].choices[1].id, 'Sauce, hot');
  assert.equal(again[0].choices[2].id, 'Sauce, hot-2');
  assert.equal(validateSelection(again, [explicit, 'Sauce, hot']).ok, true);

  for (const length of [61, 70, 80]) {
    const name = `N${'y'.repeat(length - 1)}`;
    assert.equal(name.length, length);
    const groups = normalizeModifierGroups([{
      name,
      choices: [{ name, price: 1.5 }, { name, price: 2.5 }],
    }]);
    assert.equal(groups[0].name, name.slice(0, 60));
    assert.equal(groups[0].id, name);
    assert.equal(groups[0].choices[0].name, name.slice(0, 60));
    assert.equal(groups[0].choices[0].id, name);
    const suffix = `${name.slice(0, 78)}-2`;
    assert.equal(groups[0].choices[1].id, suffix);
    const round = normalizeModifierGroups(groups);
    assert.equal(round[0].id, name);
    assert.equal(round[0].choices[0].id, name);
    assert.equal(round[0].choices[1].id, suffix);
    assert.equal(round[0].choices[0].name, name.slice(0, 60));
    assert.equal(validateSelection(round, [name, suffix]).ok, true);
  }

  const over = 'Z'.repeat(81);
  const cut = normalizeModifierGroups([{ name: 'G', choices: [{ name: over, price: 1 }] }]);
  assert.equal(cut[0].choices[0].id, 'Z'.repeat(80));
  assert.equal(cut[0].choices[0].name.length, 60);

  const both = normalizeModifierGroups(undefined, [
    { name: 'Sauce', price: 1 },
    { name: 'Sauce', price: 2 },
  ]);
  assert.deepEqual(both[0].choices.map((choice) => choice.id), ['Sauce', 'Sauce-2']);
  const second = normalizeModifierGroups(undefined, [{ name: 'Sauce', price: 2 }]);
  assert.equal(second[0].choices[0].id, 'Sauce');
  assert.equal(validateSelection(second, ['Sauce-2']).ok, false);
  assert.equal(validateSelection(second, ['Sauce-2']).errors[0].reason, 'unknown');
});

test('an all-invalid group list falls back to legacy extras', () => {
  const legacy = [{ name: 'Gift wrap', price: '10' }];
  const groups = normalizeModifierGroups([{}], legacy);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, 'extras');
  assert.equal(groups[0].choices[0].id, 'Gift wrap');
  assert.equal(groups[0].choices[0].price, 10);
  const several = normalizeModifierGroups([{}, { name: 'Empty' }, { choices: [] }], legacy);
  assert.equal(several[0].id, 'extras');
  const mixed = normalizeModifierGroups([
    {},
    { id: 'size', name: 'Size', choices: [{ id: 's', name: 'Small', price: 1 }] },
  ], legacy);
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].id, 'size');
  assert.deepEqual(normalizeModifierGroups([{}], []), []);
});

test('__proto__, constructor and valueOf are ordinary ids', () => {
  const groups = normalizeModifierGroups([
    {
      id: '__proto__',
      name: 'Proto',
      choices: [
        { id: '__proto__', name: 'P', price: 1 },
        { id: 'constructor', name: 'C', price: 2 },
        { id: 'valueOf', name: 'V', price: 0 },
      ],
    },
    {
      id: 'constructor',
      name: 'Other',
      choices: [{ id: 'ok', name: 'Ok', price: 4 }],
    },
  ]);
  assert.equal(groups[0].id, '__proto__');
  assert.equal(groups[1].id, 'constructor');
  assert.deepEqual(groups[0].choices.map((choice) => choice.id), ['__proto__', 'constructor', 'valueOf']);
  assert.equal(groups[1].choices[0].id, 'ok');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.unavailable, undefined);
  const picked = validateSelection(groups, ['__proto__', 'constructor', 'valueOf']);
  assert.equal(picked.ok, true);
  assert.deepEqual(picked.chosen, ['__proto__', 'constructor', 'valueOf']);
  assert.equal(selectionExtraMajor(groups, picked.chosen), 3);
  assert.equal(selectionKey(picked.chosen), JSON.stringify(['__proto__', 'constructor', 'valueOf'].sort()));
});
