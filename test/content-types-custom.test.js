/** Custom content type definitions: what is accepted, cleaned, or refused. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILT_IN_DEFINITIONS } from '../server/content-types/built-in.js';
import { validateDefinition } from '../server/content-types/custom-definitions.js';
import { validateFieldDefinition, validateFieldValue } from '../server/field-types.js';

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

  const updated = validateDefinition(definition({ key: 'k1', label: 'Renamed' }), { existingKeys: full, builtInKeys: BUILT_IN_KEYS, existingEntries: { count: 0 } });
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
    'content-pages', 'email', 'payments', 'wizards', 'reviews', 'change-requests', 'health', 'legal',
    'downloads', 'discount', 'angreskjema',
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

const SERVER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server');

function serverFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'content-types')
        files.push(...serverFiles(full));
    }
    else if (entry.name.endsWith('.js'))
      files.push(full);
  }
  return files;
}

/** Static first segments of the routes the server registers, found by reading its source. */
function registeredSegments() {
  const found = new Map();
  const add = (segment, file) => {
    if (!segment)
      return;
    if (!found.has(segment))
      found.set(segment, new Set());
    found.get(segment).add(path.basename(file));
  };
  const call = /\.(?:get|post|put|patch|delete|use|all)\(\s*['"`]\/([^'"`/?:(\s]*)/g;
  for (const file of serverFiles(SERVER_DIR)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(call))
      add(match[1], file);
  }
  // Path templates of the site routes: every quoted '/segment...' in the route table.
  const map = fs.readFileSync(path.join(SERVER_DIR, 'routes-map.js'), 'utf8');
  for (const match of map.matchAll(/'\/([^'/:\s]+)/g))
    add(match[1], 'routes-map.js');
  return found;
}

test('every static first route segment the server registers is refused as a type key', () => {
  const found = registeredSegments();
  // The scan must see the known routes, so an empty scan cannot pass.
  for (const segment of ['admin', 'shop', 'email', 'payments', 'wizards', 'reviews', 'health', 'legal', 'downloads', 'discount', 'angreskjema', 'change-requests', 'produkter', 'min-side'])
    assert.equal(found.has(segment), true, `scan finds ${segment}`);
  const missing = [];
  for (const [segment, files] of found) {
    // Only a segment that could be a type key matters (file names such as robots.txt cannot).
    if (!/^[a-z0-9-]{2,40}$/.test(segment))
      continue;
    // A built-in type that is also a route word (partners) is held by the built-in rule: it takes
    // optional added fields only, so a required field must be refused.
    const builtIn = Object.hasOwn(BUILT_IN_DEFINITIONS, segment);
    const fields = builtIn ? [{ key: 'title', type: 'text', label: 'Title', required: true }] : undefined;
    const result = validateDefinition(definition({ key: segment, ...(fields ? { fields } : {}) }), { existingKeys: [], builtInKeys: [] });
    const reason = builtIn ? 'A built-in type can only add optional fields' : 'Reserved word';
    const refused = result.ok === false && result.errors.some((error) => error.path === 'key' && error.reason === reason);
    if (!refused)
      missing.push(`${segment} (${[...files].join(', ')})`);
  }
  assert.deepEqual(missing, []);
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
  assert.equal(blank.ok, true);
  assert.equal(blank.definition.fields[0].label, 'title');
  const blankLabel = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: '' }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(blankLabel.ok, true);
  assert.equal(blankLabel.definition.fields[0].label, 'title');

  const tagOnly = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: '<img src=x onerror=1>' }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(tagOnly.ok, false);
  assert.equal(tagOnly.errors.some((error) => error.path === 'fields[0].label' && error.reason === 'Label is required'), true);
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
  assert.equal(result.definition.pluralLabel, 'Say "hi"');
  assert.equal(result.definition.fields[0].label, 'Size');
  assert.deepEqual(result.definition.fields[0].options, ['small', 'a & b']);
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

test('labels and options keep their characters and never hold a tag', () => {
  const result = validateDefinition(definition({
    label: 'Q&A',
    pluralLabel: '5 < 6',
    fields: [
      { key: 'topic', type: 'select', label: 'Q&A <b>Bold</b>', options: ['Q&A', '5 < 6', '<script>x</script>Hi'] },
      { key: 'note', type: 'text', label: '<script>x</script>Hi' },
      { key: 'other', type: 'text', label: '&lt;b&gt;Bold&lt;/b&gt;' },
    ],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(result.ok, true);
  assert.equal(result.definition.label, 'Q&A');
  assert.equal(result.definition.pluralLabel, '5 < 6');
  assert.equal(result.definition.fields[0].label, 'Q&A Bold');
  assert.deepEqual(result.definition.fields[0].options, ['Q&A', '5 < 6', 'Hi']);
  assert.equal(result.definition.fields[1].label, 'Hi');
  assert.equal(result.definition.fields[2].label, 'Bold');
  assert.equal(/<[a-z!/?]/i.test(JSON.stringify(result.definition)), false);
  // A user value of an option now passes the field check.
  assert.equal(validateFieldValue(result.definition.fields[0], 'Q&A').ok, true);
  assert.equal(validateFieldValue(result.definition.fields[0], '5 < 6').ok, true);

  const bold = validateDefinition(definition({ label: '<b>Bold</b>' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(bold.definition.label, 'Bold');
  const hi = validateDefinition(definition({ label: '<script>x</script>Hi' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(hi.definition.label, 'Hi');
  const image = validateDefinition(definition({ label: '<img src=x onerror=1>' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(image.ok, false);
  assert.equal(image.errors.some((error) => error.path === 'label' && error.reason === 'Label is required'), true);

  const nested = validateDefinition(definition({ label: '&lt;img src=x onerror=1&gt;' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(nested.ok, false);
  const stacked = validateDefinition(definition({ label: '&lt;&lt;b&gt;b&gt;Hi' }), { existingKeys: [], builtInKeys: [] });
  assert.equal(/<[a-z!/?]/i.test(stacked.definition?.label ?? ''), false);
});

test('a select option over 200 characters reports its length', () => {
  const long = 'o'.repeat(201);
  const result = validateDefinition(definition({
    fields: [{ key: 'size', type: 'select', label: 'Size', options: ['small', long] }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(result.ok, false);
  const error = result.errors.find((item) => item.path === 'fields[0].options');
  assert.equal(error.reason, 'At most 200 characters');
  assert.equal(result.errors.some((item) => item.reason === 'Select needs options'), false);
  const edge = validateDefinition(definition({
    fields: [{ key: 'size', type: 'select', label: 'Size', options: ['o'.repeat(200)] }],
  }), { existingKeys: [], builtInKeys: [] });
  assert.equal(edge.ok, true);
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

  assert.equal(validateDefinition(definition(), { existingEntries: { count: 0 } }).ok, true);
  assert.equal(validateDefinition(definition(), { existingEntries: 0 }).ok, true);
  assert.equal(validateDefinition(definition(), {}).ok, true);
  assert.equal(validateDefinition(definition(), { existingKeys: [], existingEntries: undefined }).ok, true);
});

test('entries without a usable stored field list refuse a change to an existing type', () => {
  const unusable = [3, Number.NaN, '3', true, { count: 3 }, [], {}, { count: 2, fields: [] }, { count: 'x', keys: [null, 4] }, -1, Infinity];
  for (const existingEntries of unusable) {
    const result = validateDefinition(definition(), { existingKeys: ['camps'], existingEntries });
    assert.equal(result.ok, false, String(JSON.stringify(existingEntries) ?? existingEntries));
    assert.equal(result.definition, null);
    assert.equal(result.errors.some((error) => error.path === 'fields' && /Stored fields are required/.test(error.reason)), true);
    // A count that is not zero names an existing type even when the key list was not passed.
    if (existingEntries !== 0)
      assert.equal(validateDefinition(definition(), { existingEntries }).ok, false);
  }
  // A missing parameter on a type that is already stored cannot prove there are no entries.
  const missing = validateDefinition(definition(), { existingKeys: ['camps'] });
  assert.equal(missing.ok, false);
  assert.equal(missing.errors.some((error) => /Stored fields are required/.test(error.reason)), true);
  // A missing parameter or a zero count on a type that is not stored yet stays allowed.
  assert.equal(validateDefinition(definition(), { existingKeys: ['other'] }).ok, true);
  assert.equal(validateDefinition(definition(), { existingKeys: ['camps'], existingEntries: { count: 0 } }).ok, true);
  assert.equal(validateDefinition(definition(), { existingKeys: ['camps'], existingEntries: 0 }).ok, true);
});

test('with the stored fields given a rename and an optional field are accepted', () => {
  const stored = [{ key: 'title', type: 'text' }];
  const result = validateDefinition(definition({
    label: 'Trip',
    fields: [
      { key: 'title', type: 'text', label: 'Name' },
      { key: 'note', type: 'text', label: 'Note' },
    ],
  }), { existingKeys: ['camps'], existingEntries: { count: 5, fields: stored } });
  assert.equal(result.ok, true);
  assert.equal(result.definition.label, 'Trip');
  assert.equal(validateDefinition(definition(), { existingKeys: ['camps'], existingEntries: stored }).ok, true);
});

test('stored fields given as plain keys leave the types unknown, so a kept field is refused', () => {
  for (const existingEntries of [['title'], { count: 3, keys: ['title'] }, { count: 3, fields: ['title'] }, { count: 3, fields: [{ key: 'title' }] }]) {
    const result = validateDefinition(definition({
      fields: [{ key: 'title', type: 'number', label: 'Title' }],
    }), { existingKeys: ['camps'], existingEntries });
    assert.equal(result.ok, false, JSON.stringify(existingEntries));
    assert.equal(result.errors.some((error) => error.path === 'fields[0].type' && error.reason === 'Stored field type is required while entries exist'), true, JSON.stringify(existingEntries));
    // The same field kept under its old type cannot be proven unchanged either.
    const same = validateDefinition(definition(), { existingKeys: ['camps'], existingEntries });
    assert.equal(same.ok, false, JSON.stringify(existingEntries));
  }
  const select = validateDefinition(definition({
    fields: [{ key: 'size', type: 'select', label: 'Size', options: ['s'] }],
  }), { existingEntries: { count: 1, fields: [{ key: 'size', type: 'select' }] } });
  assert.equal(select.ok, false);
  assert.equal(select.errors.some((error) => error.path === 'fields[0].options' && /Stored select options are required/.test(error.reason)), true);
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
    assert.equal(result.ok, false);
    assert.deepEqual(result, {
      ok: false,
      errors: [{ path: 'key', reason: 'Stored types are required' }],
      definition: null,
      note: null,
    });
  }
});

test('a present but unreadable existingKeys list is refused, an absent one is not', () => {
  const unreadable = [20, 'camps', { length: 20 }, { 0: 'k1' }, ['k1', 2], [''], ['camps', ''], [null], [undefined]];
  for (const existingKeys of unreadable) {
    const result = validateDefinition(definition(), { existingKeys });
    assert.deepEqual(result, {
      ok: false,
      errors: [{ path: 'key', reason: 'Stored types are required' }],
      definition: null,
      note: null,
    }, JSON.stringify(existingKeys));
  }
  assert.equal(validateDefinition(definition()).ok, true);
  assert.equal(validateDefinition(definition(), { existingKeys: undefined }).ok, true);
  assert.equal(validateDefinition(definition(), { existingKeys: null }).ok, true);
  assert.equal(validateDefinition(definition(), { existingKeys: [] }).ok, true);
  assert.equal(validateDefinition(definition(), { existingKeys: ['tents'] }).ok, true);
});

test('a new required field is refused over existing entries, an optional one is accepted, and a count of zero accepts both', () => {
  const stored = [{ key: 'title', type: 'text' }];
  const entries = { existingKeys: ['camps'], existingEntries: { count: 2, fields: stored } };
  const required = validateDefinition(definition({
    fields: [
      { key: 'title', type: 'text', label: 'Title' },
      { key: 'note', type: 'text', label: 'Note', required: true },
    ],
  }), entries);
  assert.equal(required.ok, false);
  assert.deepEqual(required.errors, [{ path: 'fields[1].required', reason: 'Cannot add a required field while entries exist' }]);

  const optional = validateDefinition(definition({
    fields: [
      { key: 'title', type: 'text', label: 'Title' },
      { key: 'note', type: 'text', label: 'Note' },
    ],
  }), entries);
  assert.equal(optional.ok, true);
  assert.equal(optional.definition.fields[1].required, false);

  const atZero = validateDefinition(definition({
    fields: [
      { key: 'title', type: 'text', label: 'Title' },
      { key: 'note', type: 'text', label: 'Note', required: true },
      { key: 'extra', type: 'text', label: 'Extra' },
    ],
  }), { existingKeys: ['camps'], existingEntries: { count: 0, fields: stored } });
  assert.equal(atZero.ok, true);
  assert.equal(atZero.definition.fields[1].required, true);
  assert.equal(atZero.definition.fields[2].required, false);
});

test('an optional stored field cannot become required while entries exist', () => {
  const requiredNow = [{ key: 'title', type: 'text', label: 'Title', required: true }];
  const reason = 'Cannot add a required field while entries exist';
  for (const fields of [
    [{ key: 'title', type: 'text', required: false }],
    [{ key: 'title', type: 'text' }],
  ]) {
    const result = validateDefinition(definition({ fields: requiredNow }), {
      existingKeys: ['camps'],
      existingEntries: { count: 1, fields },
    });
    assert.equal(result.ok, false, JSON.stringify(fields));
    assert.deepEqual(result.errors, [{ path: 'fields[0].required', reason }]);
  }
  const plain = validateDefinition(definition({ fields: requiredNow }), {
    existingKeys: ['camps'],
    existingEntries: ['title'],
  });
  assert.equal(plain.ok, false);
  assert.equal(plain.errors.some((error) => error.path === 'fields[0].required' && error.reason === reason), true);
  assert.equal(plain.errors.some((error) => error.path === 'fields[0].type' && error.reason === 'Stored field type is required while entries exist'), true);

  const already = validateDefinition(definition({ fields: requiredNow }), {
    existingKeys: ['camps'],
    existingEntries: { count: 1, fields: [{ key: 'title', type: 'text', required: true }] },
  });
  assert.equal(already.ok, true);

  const atZero = validateDefinition(definition({ fields: requiredNow }), {
    existingKeys: ['camps'],
    existingEntries: { count: 0, fields: [{ key: 'title', type: 'text', required: false }] },
  });
  assert.equal(atZero.ok, true);
  assert.equal(atZero.definition.fields[0].required, true);
});

test('a stored option kept in its cleaned form is not seen as removed', () => {
  const options = ['  North   shore  ', ' <b>East</b>   bay '];
  const result = validateDefinition(definition({
    fields: [
      { key: 'title', type: 'text', label: 'Title' },
      { key: 'shore', type: 'select', label: 'Shore', options },
    ],
  }), {
    existingKeys: ['camps'],
    existingEntries: {
      count: 2,
      fields: [
        { key: 'title', type: 'text' },
        { key: 'shore', type: 'select', options },
      ],
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.definition.fields[1].options, ['North shore', 'East bay']);
});

test('a stored list of many removed fields gives a bounded error list with clipped keys', () => {
  const longKey = 'k'.repeat(500);
  const named = Array.from({ length: 300 }, (_, index) => `f${index + 1}`);
  const stored = [
    { key: longKey, type: 'text' },
    ...named.map((key) => ({ key, type: 'text' })),
  ];
  const result = validateDefinition(definition({
    fields: [{ key: 'f300', type: 'text', label: 'Kept' }],
  }), { existingEntries: { count: 4, fields: stored } });
  assert.equal(result.ok, false);
  assert.ok(result.errors.length <= 7);
  const prefix = 'Cannot remove field ';
  const suffix = ' while entries exist';
  for (const error of result.errors.slice(0, 5)) {
    assert.equal(error.path, 'fields');
    assert.equal(error.reason.startsWith(prefix), true);
    assert.equal(error.reason.endsWith(suffix), true);
    const key = error.reason.slice(prefix.length, error.reason.length - suffix.length);
    assert.ok(key.length <= 41);
  }
  assert.equal(result.errors[0].reason, `Cannot remove field ${longKey.slice(0, 40)}… while entries exist`);
  const more = stored.length - 1 - 5;
  assert.equal(result.errors.at(-1).path, 'fields');
  assert.equal(result.errors.at(-1).reason, `Cannot remove ${more} more fields while entries exist`);

  const few = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), {
    existingEntries: {
      count: 1,
      fields: [
        { key: 'title', type: 'text' },
        { key: 'size', type: 'text' },
        { key: 'note', type: 'text' },
        { key: 'color', type: 'text' },
      ],
    },
  });
  assert.equal(few.ok, false);
  assert.deepEqual(few.errors, [
    { path: 'fields', reason: 'Cannot remove field size while entries exist' },
    { path: 'fields', reason: 'Cannot remove field note while entries exist' },
    { path: 'fields', reason: 'Cannot remove field color while entries exist' },
  ]);
});

test('exactly one field over the listed five reads as one more field', () => {
  const stored = keys(6).map((key) => ({ key, type: 'text' }));
  const result = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), { existingEntries: { count: 3, fields: stored } });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 6);
  assert.equal(result.errors.at(-1).reason, 'Cannot remove 1 more field while entries exist');
});

test('two fields over the listed five read as more fields', () => {
  const stored = keys(7).map((key) => ({ key, type: 'text' }));
  const result = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), { existingEntries: { count: 3, fields: stored } });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 6);
  assert.equal(result.errors.at(-1).reason, 'Cannot remove 2 more fields while entries exist');
});

test('a removed key with an emoji on the clip boundary is shown well formed', () => {
  const emoji = '\u{1F642}';
  const key = `${'k'.repeat(39)}${emoji}tail`;
  const result = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), { existingEntries: { count: 1, fields: [{ key: 'title', type: 'text' }, { key, type: 'text' }] } });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  const { reason } = result.errors[0];
  assert.equal(reason.isWellFormed(), true);
  assert.equal(reason, `Cannot remove field ${'k'.repeat(39)}${emoji}… while entries exist`);
  const shown = reason.slice('Cannot remove field '.length, -' while entries exist'.length);
  assert.equal(shown.endsWith('…'), true);
  assert.ok(Array.from(shown.slice(0, -1)).length <= 40);
});

test('a removed key of exactly 40 characters is shown whole with no ellipsis', () => {
  const key = 'a'.repeat(40);
  const result = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), { existingEntries: { count: 1, fields: [{ key: 'title', type: 'text' }, { key, type: 'text' }] } });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, [{ path: 'fields', reason: `Cannot remove field ${key} while entries exist` }]);
  // Forty emoji are forty code points (eighty UTF-16 units): still shown whole.
  const emojiKey = '\u{1F642}'.repeat(40);
  const emojiResult = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), { existingEntries: { count: 1, fields: [{ key: 'title', type: 'text' }, { key: emojiKey, type: 'text' }] } });
  assert.deepEqual(emojiResult.errors, [{ path: 'fields', reason: `Cannot remove field ${emojiKey} while entries exist` }]);
});

test('a stored select option that cleans to empty does not block saving the type', () => {
  const fields = [{ key: 'size', type: 'select', options: ['s', '<b></b>', '   '] }];
  const saved = validateDefinition(definition({
    fields: [{ key: 'size', type: 'select', label: 'Size', options: ['s', 'm'] }],
  }), { existingEntries: { count: 1, fields } });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.definition.fields[0].options, ['s', 'm']);

  const narrowed = validateDefinition(definition({
    fields: [{ key: 'size', type: 'select', label: 'Size', options: ['m'] }],
  }), { existingEntries: { count: 1, fields } });
  assert.equal(narrowed.ok, false);
  assert.equal(narrowed.errors.some((error) => error.path === 'fields[0].options' && error.reason === 'Cannot narrow select options while entries exist'), true);
});

test('a stored field named like an object prototype member is guarded', () => {
  const fields = [{ key: 'constructor', type: 'text' }, { key: 'title', type: 'text' }];
  const removed = validateDefinition(definition({
    fields: [{ key: 'title', type: 'text', label: 'Title' }],
  }), { existingEntries: { count: 2, fields } });
  assert.equal(removed.ok, false);
  assert.equal(removed.errors.some((error) => error.reason === 'Cannot remove field constructor while entries exist'), true);

  const required = validateDefinition(definition({
    fields: [
      { key: 'title', type: 'text', label: 'Title' },
      { key: 'notes', type: 'text', label: 'Notes', required: true },
    ],
  }), { existingEntries: { count: 2, fields } });
  assert.equal(required.ok, false);
  assert.equal(required.errors.some((error) => error.path === 'fields[1].required' && error.reason === 'Cannot add a required field while entries exist'), true);
});
