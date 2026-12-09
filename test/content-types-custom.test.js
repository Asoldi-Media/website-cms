/** Custom content type definitions: what is accepted, cleaned, or refused. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILT_IN_DEFINITIONS } from '../server/content-types/built-in.js';
import { validateDefinition } from '../server/content-types/custom-definitions.js';
import { validateFieldDefinition } from '../server/field-types.js';

const BUILT_IN_KEYS = Object.keys(BUILT_IN_DEFINITIONS);

function definition(over = {}) {
  return {
    key: 'camps',
    label: 'Camp',
    pluralLabel: 'Camps',
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
    ...over,
  };
}

function keys(count) {
  return Array.from({ length: count }, (_, index) => `k${index + 1}`);
}

test('a minimal valid definition is accepted and cleaned', () => {
  const input = definition({
    label: '  Camp  ',
    route: '/camps',
    enabled: true,
    fields: [{ key: 'title', type: 'text', label: '  Title  ', extra: true, hint: 'nope' }],
  });
  const result = validateDefinition(input, { existingKeys: [], builtInKeys: BUILT_IN_KEYS });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.note, null);
  assert.deepEqual(result.definition, {
    key: 'camps',
    label: 'Camp',
    pluralLabel: 'Camps',
    fields: [{ key: 'title', label: 'Title', type: 'text', public: false, required: false }],
  });
  assert.equal(Object.hasOwn(result.definition, 'route'), false);
  assert.equal(Object.hasOwn(result.definition.fields[0], 'extra'), false);

  const select = validateDefinition(definition({
    key: 'menus',
    label: 'Menu',
    pluralLabel: 'Menus',
    fields: [{ key: 'size', type: 'select', label: 'Size', options: [' small ', 'large'] }],
  }), { existingKeys: ['camps'], builtInKeys: BUILT_IN_KEYS });
  assert.equal(select.ok, true);
  assert.deepEqual(select.definition.fields[0].options, ['small', 'large']);

  const maxLabel = 'a'.repeat(60);
  const bounded = validateDefinition(definition({ label: maxLabel, pluralLabel: maxLabel }), { existingKeys: [], builtInKeys: [] });
  assert.equal(bounded.ok, true);
  assert.equal(bounded.definition.label, maxLabel);
});

test('bad keys, duplicate field keys and unknown field types are rejected with a path', () => {
  const result = validateDefinition(definition({
    key: 'Bad Key',
    fields: [
      { key: 'title', type: 'markdown', label: 'Title' },
      { key: 'title', type: 'text', label: 'Title' },
      { key: 'A', type: 'text', label: 'Title' },
      { key: 'constructor', type: 'text', label: 'Title' },
      { key: 'size', type: 'select', label: 'Size' },
      { key: 'note', type: 'text', label: 'Note', options: ['nope'] },
    ],
  }), { existingKeys: [], builtInKeys: BUILT_IN_KEYS });
  assert.equal(result.ok, false);
  assert.equal(result.definition, null);
  const byPath = Object.fromEntries(result.errors.map((error) => [error.path, error.reason]));
  assert.equal(byPath.key, 'Invalid key');
  assert.equal(byPath['fields[0].type'], 'Invalid type');
  assert.equal(byPath['fields[1].key'], 'Duplicate key');
  assert.equal(byPath['fields[2].key'], 'Invalid key');
  assert.equal(byPath['fields[3].key'], 'Reserved word');
  assert.equal(byPath['fields[4].options'], 'Select needs options');
  assert.equal(byPath['fields[5].options'], 'Options are not allowed');
  assert.ok(result.errors.every((error) => typeof error.path === 'string' && typeof error.reason === 'string'));

  const short = validateDefinition(definition({ key: 'a' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(short.errors.some((error) => error.path === 'key' && error.reason === 'Invalid key'), true);
  const long = validateDefinition(definition({ key: 'a'.repeat(41) }), { existingKeys: [], builtInKeys: [] });
  assert.equal(long.errors.some((error) => error.path === 'key'), true);
  const underscored = validateDefinition(definition({ key: 'bad_key' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(underscored.errors.some((error) => error.path === 'key' && error.reason === 'Invalid key'), true);
  const reserved = validateDefinition(definition({ key: 'constructor' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(reserved.errors.some((error) => error.path === 'key' && error.reason === 'Reserved word'), true);

  const label = validateDefinition(definition({ label: 'a'.repeat(61), pluralLabel: '' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(label.errors.some((error) => error.path === 'label' && error.reason === 'At most 60 characters'), true);
  assert.equal(label.errors.some((error) => error.path === 'pluralLabel'), true);

  const tooMany = validateDefinition(definition({
    fields: Array.from({ length: 41 }, (_, index) => ({ key: `f${index + 1}`, type: 'text', label: 'Field' })),
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(tooMany.errors.some((error) => error.path === 'fields' && error.reason === 'At most 40 fields'), true);
  const none = validateDefinition(definition({ fields: [] }), { existingKeys: [], builtInKeys: [] });
  assert.equal(none.errors.some((error) => error.path === 'fields' && error.reason === 'At least 1 field'), true);
});

test('a built-in key is refused unless the definition only adds optional fields', () => {
  const required = validateDefinition(definition({
    key: 'projects',
    label: 'Project',
    pluralLabel: 'Projects',
    fields: [{ key: 'venue', type: 'text', label: 'Venue', required: true }],
  }), { existingKeys: [], builtInKeys: BUILT_IN_KEYS });
  assert.equal(required.ok, false);
  assert.equal(required.note, null);
  assert.equal(required.errors.some((error) => error.path === 'key' && error.reason === 'A built-in type can only add optional fields'), true);

  const collision = validateDefinition(definition({
    key: 'projects',
    label: 'Project',
    pluralLabel: 'Projects',
    fields: [{ key: 'title', type: 'text', label: 'Title', required: false }],
  }), { existingKeys: [], builtInKeys: BUILT_IN_KEYS });
  assert.equal(collision.ok, false);
  assert.equal(collision.errors.some((error) => error.path === 'key'), true);

  const added = validateDefinition(definition({
    key: 'projects',
    label: 'Project',
    pluralLabel: 'Projects',
    fields: [{ key: 'venue', type: 'text', label: 'Venue' }],
  }), { existingKeys: [], builtInKeys: BUILT_IN_KEYS });
  assert.equal(added.ok, true);
  assert.equal(added.note, 'extends');
  assert.equal(added.definition.key, 'projects');
  assert.equal(added.definition.fields[0].required, false);
  assert.deepEqual(added.definition.fields.map((field) => field.key), ['venue']);

  const customRequired = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title', required: true }],
  }), { existingKeys: [], builtInKeys: BUILT_IN_KEYS });
  assert.equal(customRequired.ok, true);
  assert.equal(customRequired.note, null);
  assert.equal(customRequired.definition.fields[0].required, true);
});

test('the per-site limit is enforced', () => {
  const full = keys(20);
  const blocked = validateDefinition(definition({ key: 'k21' }), { existingKeys: full, builtInKeys: BUILT_IN_KEYS });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.definition, null);
  assert.equal(blocked.errors.some((error) => error.path === 'key' && error.reason === 'At most 20 custom types'), true);

  const updated = validateDefinition(definition({ key: 'k1', label: 'Renamed' }), { existingKeys: full, builtInKeys: BUILT_IN_KEYS });
  assert.equal(updated.ok, true);
  assert.equal(updated.definition.key, 'k1');
  assert.equal(updated.definition.label, 'Renamed');

  const room = validateDefinition(definition({ key: 'k20' }), { existingKeys: keys(19), builtInKeys: BUILT_IN_KEYS });
  assert.equal(room.ok, true);

  const extension = validateDefinition(definition({
    key: 'projects',
    label: 'Project',
    pluralLabel: 'Projects',
    fields: [{ key: 'venue', type: 'text', label: 'Venue' }],
  }), { existingKeys: full, builtInKeys: BUILT_IN_KEYS });
  assert.equal(extension.ok, true);
  assert.equal(extension.note, 'extends');
});

test('hostile input (null, array, deep nesting, __proto__ keys) never throws', () => {
  for (const raw of [null, undefined, [], 'text', 1, true, false]) {
    const result = validateDefinition(raw, null);
    assert.equal(result.ok, false);
    assert.ok(Array.isArray(result.errors));
    assert.equal(result.definition, null);
  }
  assert.equal(validateDefinition(undefined).ok, false);

  let deep = { end: true };
  for (let i = 0; i < 10000; i += 1) deep = { child: deep };
  const nested = validateDefinition(deep, {});
  assert.equal(nested.ok, false);

  let list = ['end'];
  for (let i = 0; i < 10000; i += 1) list = [list];
  assert.equal(validateDefinition(list).ok, false);

  const parsed = JSON.parse('{"__proto__":{"polluted":true},"key":"camps","label":"Camp","pluralLabel":"Camps","fields":[{"__proto__":{"x":1},"key":"title","type":"text","label":"Title"}]}');
  const proto = validateDefinition(parsed, { existingKeys: [], builtInKeys: [] });
  assert.equal(proto.ok, true);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(proto.definition.fields[0].key, 'title');

  const reservedField = validateDefinition(definition({
    fields: [{ key: '__proto__', type: 'text', label: 'Title' }],
  }), {});
  assert.equal(reservedField.ok, false);
  assert.equal(reservedField.errors.some((error) => error.path === 'fields[0].key'), true);
});

test('the input object is not mutated', () => {
  const field = { key: 'size', type: 'select', label: ' Size ', options: [' small ', 'large'], extra: { n: 1 } };
  const input = definition({
    label: '  Camp  ',
    route: '/camps',
    extra: { a: 1 },
    fields: [field],
  });
  const snapshot = structuredClone(input);
  Object.freeze(field);
  Object.freeze(field.options);
  Object.freeze(field.extra);
  Object.freeze(input.extra);
  Object.freeze(input.fields);
  Object.freeze(input);
  const result = validateDefinition(input, { existingKeys: ['k1'], builtInKeys: BUILT_IN_KEYS });
  assert.equal(result.ok, true);
  assert.deepEqual(input, snapshot);
  assert.equal(input.fields[0], field);
  assert.notEqual(result.definition, input);
  assert.notEqual(result.definition.fields, input.fields);
  assert.notEqual(result.definition.fields[0], input.fields[0]);
  assert.notEqual(result.definition.fields[0].options, input.fields[0].options);
  result.definition.fields[0].key = 'changed';
  result.definition.label = 'Changed';
  assert.equal(input.fields[0].key, 'size');
  assert.equal(input.label, '  Camp  ');
  assert.deepEqual(input.fields[0].options, [' small ', 'large']);
});

test('built-in keys are refused with no options, and a stored built-in does not use a custom slot', () => {
  for (const key of BUILT_IN_KEYS) {
    const result = validateDefinition(definition({
      key,
      label: 'Name',
      pluralLabel: 'Names',
      fields: [{ key: 'title', type: 'text', label: 'Title', required: true }],
    }));
    assert.equal(result.ok, false, key);
    assert.equal(result.note, null, key);
    assert.equal(result.errors.some((error) => error.path === 'key' && error.reason === 'A built-in type can only add optional fields'), true, key);
  }

  const extended = validateDefinition(definition({
    key: 'projects',
    label: 'Project',
    pluralLabel: 'Projects',
    fields: [{ key: 'venue', type: 'text', label: 'Venue' }],
  }));
  assert.equal(extended.ok, true);
  assert.equal(extended.note, 'extends');

  const partners = validateDefinition(definition({
    key: 'partners',
    label: 'Partner',
    pluralLabel: 'Partners',
    fields: [{ key: 'since', type: 'text', label: 'Since' }],
  }));
  assert.equal(partners.ok, true);
  assert.equal(partners.note, 'extends');

  const room = [...keys(19), 'projects'];
  const added = validateDefinition(definition({ key: 'k20' }), { existingKeys: room });
  assert.equal(added.ok, true);
  assert.equal(added.definition.key, 'k20');

  const full = [...keys(20), 'projects'];
  const blocked = validateDefinition(definition({ key: 'extra' }), { existingKeys: full });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errors.some((error) => error.path === 'key' && error.reason === 'At most 20 custom types'), true);
});

test('route words are reserved and ordinary words are not', () => {
  const routeWords = [
    'content', 'admin', 'api', 'private', 'uploads', 'shop', 'checkout', 'cart', 'account', 'blog',
    'products', 'search', 'static', 'assets', 'book', 'orders', 'posts', 'kasse', 'blogg', 'min-side',
    'content-pages',
  ];
  for (const key of routeWords) {
    const result = validateDefinition(definition({ key }), { existingKeys: [], builtInKeys: [] });
    assert.equal(result.ok, false, key);
    assert.equal(result.errors.some((error) => error.path === 'key' && error.reason === 'Reserved word'), true, key);
  }
  for (const key of ['do', 'if', 'in', 'public']) {
    const result = validateDefinition(definition({ key }), { existingKeys: [], builtInKeys: [] });
    assert.equal(result.ok, true, key);
    const field = validateDefinition(definition({
      fields: [{ key, type: 'text', label: 'Label' }],
    }), { existingKeys: [], builtInKeys: [] });
    assert.equal(field.ok, true, `field ${key}`);
  }
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const type = validateDefinition(definition({ key }), { existingKeys: [], builtInKeys: [] });
    assert.equal(type.errors.some((error) => error.path === 'key' && error.reason === 'Reserved word'), true, key);
    const field = validateDefinition(definition({
      fields: [{ key, type: 'text', label: 'Label' }],
    }), {});
    assert.equal(field.errors.some((error) => error.path === 'fields[0].key' && error.reason === 'Reserved word'), true, key);
  }
});

test('field keys follow the shared field-type rule', () => {
  for (const key of ['my-field', '2024']) {
    const result = validateDefinition(definition({
      fields: [{ key, type: 'text', label: 'Label' }],
    }), { existingKeys: [], builtInKeys: [] });
    assert.equal(result.ok, false, key);
    assert.equal(result.errors.some((error) => error.path === 'fields[0].key' && error.reason === 'Invalid key'), true, key);
  }
  assert.equal(validateDefinition(definition({ key: 'my-field' }), { existingKeys: [], builtInKeys: [] }).ok, true);
  assert.equal(validateDefinition(definition({ key: '2024' }), { existingKeys: [], builtInKeys: [] }).ok, true);

  const dated = validateDefinition(definition({
    fields: [
      { key: 'completed_on', type: 'date', label: 'Completed' },
      { key: 'internal_note', type: 'longtext', label: 'Note' },
    ],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(dated.ok, true);
  assert.deepEqual(dated.definition.fields.map((field) => field.key), ['completed_on', 'internal_note']);
  for (const field of dated.definition.fields)
    assert.equal(validateFieldDefinition(field).ok, true, field.key);

  const extended = validateDefinition(definition({
    key: 'projects',
    label: 'Project',
    pluralLabel: 'Projects',
    fields: [{ key: 'site_note', type: 'text', label: 'Note' }],
  }));
  assert.equal(extended.ok, true);
  assert.equal(extended.note, 'extends');
  assert.equal(extended.definition.fields[0].key, 'site_note');
});

test('a field with no label is stored under its key', () => {
  const result = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', required: true }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(result.ok, true);
  assert.equal(result.definition.fields[0].label, 'title');
  assert.equal(result.definition.fields[0].required, true);
  assert.equal(validateFieldDefinition(result.definition.fields[0]).ok, true);

  const blank = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: '   ' }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(blank.ok, false);
  assert.equal(blank.errors.some((error) => error.path === 'fields[0].label' && error.reason === 'Label is required'), true);
});

test('labels and select options are stored as plain text', () => {
  const result = validateDefinition(definition({
    label: '<b>Camp</b>',
    pluralLabel: 'Say "hi"',
    fields: [{
      key: 'size',
      type: 'select',
      label: '<img src=x onerror=1>Size',
      options: ['<b>small</b>', 'a & b'],
    }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(result.ok, true);
  assert.equal(result.definition.label, 'Camp');
  assert.equal(result.definition.pluralLabel, 'Say &quot;hi&quot;');
  assert.equal(result.definition.fields[0].label, 'Size');
  assert.deepEqual(result.definition.fields[0].options, ['small', 'a &amp; b']);
  assert.equal(validateFieldDefinition(result.definition.fields[0]).ok, true);
  assert.equal(JSON.stringify(result.definition).includes('<'), false);
  assert.equal(JSON.stringify(result.definition).includes('onerror'), false);

  const dropped = validateDefinition(definition({
    label: '<img src=x onerror=1>',
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(dropped.ok, false);
  assert.equal(dropped.errors.some((error) => error.path === 'label' && error.reason === 'Label is required'), true);

  const collapsed = validateDefinition(definition({
    fields: [{ key: 'size', type: 'select', label: 'Size', options: ['<b>small</b>', 'small'] }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(collapsed.ok, false);
  assert.equal(collapsed.errors.some((error) => error.path === 'fields[0].options' && error.reason === 'Duplicate option'), true);
});

test('field removal, retyping and narrower options are refused while entries exist', () => {
  const stored = [
    { key: 'title', type: 'text' },
    { key: 'size', type: 'select', options: ['s', 'm'] },
  ];
  const kept = validateDefinition(definition({
    label: 'Trip',
    fields: [
      { key: 'title', type: 'text', label: 'Name' },
      { key: 'size', type: 'select', label: 'Size', options: ['s', 'm', 'l'] },
      { key: 'note', type: 'longtext', label: 'Note' },
    ],
  }), { existingEntries: { count: 2, fields: stored } });
  assert.equal(kept.ok, true);
  assert.equal(kept.definition.label, 'Trip');
  assert.equal(kept.definition.fields.length, 3);

  const removed = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), { existingEntries: stored });
  assert.equal(removed.ok, false);
  assert.equal(removed.definition, null);
  assert.equal(removed.errors.some((error) => error.path === 'fields' && error.reason === 'Cannot remove field size while entries exist'), true);

  const retyped = validateDefinition(definition({
    fields: [
      { key: 'title', type: 'number', label: 'Title' },
      { key: 'size', type: 'select', label: 'Size', options: ['s', 'm'] },
    ],
  }), { existingEntries: { count: 1, fields: stored } });
  assert.equal(retyped.ok, false);
  assert.equal(retyped.errors.some((error) => error.path === 'fields[0].type' && error.reason === 'Cannot change a field type while entries exist'), true);

  const byKeys = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), { existingEntries: { count: 4, keys: ['title', 'size'] } });
  assert.equal(byKeys.ok, false);
  assert.equal(byKeys.errors.some((error) => error.reason === 'Cannot remove field size while entries exist'), true);

  const none = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), { existingEntries: { count: 0, fields: stored } });
  assert.equal(none.ok, true);

  const narrowed = validateDefinition(definition({
    fields: [
      { key: 'title', type: 'text', label: 'Title' },
      { key: 'size', type: 'select', label: 'Size', options: ['s'] },
    ],
  }), { existingEntries: stored });
  assert.equal(narrowed.ok, false);
  assert.equal(narrowed.errors.some((error) => error.path === 'fields[1].options' && error.reason === 'Cannot narrow select options while entries exist'), true);

  assert.equal(validateDefinition(definition(), { existingEntries: 3 }).ok, true);
  assert.equal(validateDefinition(definition(), { existingEntries: 'many' }).ok, true);
});

test('duplicate options, prototype, flags and a non-array existingKeys list', () => {
  const dup = validateDefinition(definition({
    fields: [{ key: 'size', type: 'select', label: 'Size', options: ['small', ' small '] }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(dup.ok, false);
  assert.equal(dup.errors.some((error) => error.path === 'fields[0].options' && error.reason === 'Duplicate option'), true);
  assert.equal(dup.errors.some((error) => error.reason === 'Select needs options'), false);

  const proto = validateDefinition(definition({ key: 'prototype' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(proto.errors.some((error) => error.path === 'key' && error.reason === 'Reserved word'), true);
  const protoField = validateDefinition(definition({
    fields: [{ key: 'prototype', type: 'text', label: 'Title' }],
  }), {});
  assert.equal(protoField.errors.some((error) => error.path === 'fields[0].key' && error.reason === 'Reserved word'), true);

  const flags = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title', required: 'yes', public: 1 }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(flags.ok, false);
  assert.equal(flags.errors.some((error) => error.path === 'fields[0].required' && error.reason === 'Must be true or false'), true);
  assert.equal(flags.errors.some((error) => error.path === 'fields[0].public' && error.reason === 'Must be true or false'), true);

  for (const existingKeys of [20, 'camps', { length: 20 }, { 0: 'k1' }]) {
    const result = validateDefinition(definition({ key: 'camps' }), { existingKeys });
    assert.equal(result.ok, true);
    assert.equal(result.definition.key, 'camps');
  }
});
