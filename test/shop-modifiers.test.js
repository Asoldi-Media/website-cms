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
      { id: 'Card', name: 'Card', price: '' },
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
  const choices = Array.from({ length: 31 }, (_, i) => ({
    id: `c${i}`,
    name: i === 0 ? long : `Choice ${i}`,
    price: i === 0 ? -4 : i === 1 ? '' : i === 2 ? '12,50' : i === 3 ? 'soon' : 1,
  }));
  const raw = Array.from({ length: 9 }, (_, i) => ({
    id: `g${i}`,
    name: i === 0 ? long : `Group ${i}`,
    mode: 'one',
    required: false,
    min: -5,
    max: 9,
    choices,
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
  assert.equal(many[0].max, 30);
  assert.deepEqual(many[0].choices, [
    { id: 'basil', name: 'Basil', price: '' },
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
      { id: 'hot', name: 'Hot', price: '' },
      { id: 'mild', name: 'Mild', price: '' },
      { id: 'sweet', name: 'Sweet', price: '' },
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
  assert.equal(validateSelection(optional, ['mild']).ok, true);
  assert.deepEqual(validateSelection(optional, ['hot', 'mild']).errors, [{ groupId: 'sauce', reason: 'one' }]);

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
  const picked = validateSelection(groups, ['a', 'b', 'c']);
  assert.equal(picked.ok, true);
  assert.equal(selectionExtraMajor(groups, picked.chosen), 0.3);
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

test('selectionKey is order independent', () => {
  assert.equal(selectionKey(['zest', 'basil', 'zest']), selectionKey(['basil', 'zest']));
  assert.equal(selectionKey(['zest', 'basil']), 'basil,zest');
  assert.equal(selectionKey(['basil', 'zest']), 'basil,zest');
  assert.equal(selectionKey([]), '');
  assert.equal(selectionKey(null), '');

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
  assert.equal(selectionKey(left), 'basil,zest');
});
