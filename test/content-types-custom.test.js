/** Custom content type definitions: what is accepted, cleaned, or refused. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILT_IN_DEFINITIONS } from '../server/content-types/built-in.js';
import { validateDefinition } from '../server/content-types/custom-definitions.js';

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
