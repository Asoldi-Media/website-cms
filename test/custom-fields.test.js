/** Custom field types, the product schema, and what the public catalog is allowed to show. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FIELD_TYPES, publicValues, validateFieldDefinition, validateFieldValue } from '../server/field-types.js';
import { applyCustomValues, validateCustomFieldList } from '../server/custom-fields.js';
import { publicProduct } from '../server/catalog.js';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';

const SECRET = 'SECRET-COST-91';

function defined(over) {
  return validateFieldDefinition({ label: 'Label', public: false, required: false, ...over });
}

test('each field type accepts a valid value and rejects an invalid one', () => {
  assert.deepEqual(FIELD_TYPES, ['text', 'longtext', 'number', 'boolean', 'date', 'select', 'url', 'color']);

  const text = defined({ key: 'title', type: 'text', required: true });
  assert.equal(text.ok, true);
  assert.equal(text.public, false);
  assert.deepEqual(validateFieldValue(text, '  Hello  '), { ok: true, value: 'Hello' });
  assert.equal(validateFieldValue(text, 'x'.repeat(501)).ok, false);
  assert.deepEqual(validateFieldValue(text, ''), { ok: false, error: 'required' });
  assert.deepEqual(validateFieldValue({ ...text, required: false }, '   '), { ok: true, value: null });

  const longtext = defined({ key: 'body', type: 'longtext' });
  assert.deepEqual(validateFieldValue(longtext, 'a'.repeat(5000)), { ok: true, value: 'a'.repeat(5000) });
  assert.equal(validateFieldValue(longtext, 'a'.repeat(5001)).ok, false);

  const number = defined({ key: 'weight', type: 'number' });
  assert.deepEqual(validateFieldValue(number, '12.5'), { ok: true, value: 12.5 });
  assert.deepEqual(validateFieldValue(number, 0), { ok: true, value: 0 });
  assert.equal(validateFieldValue(number, 'nope').ok, false);
  assert.equal(validateFieldValue(number, Infinity).ok, false);

  const flag = defined({ key: 'featured', type: 'boolean', required: true });
  assert.deepEqual(validateFieldValue(flag, 'yes'), { ok: true, value: true });
  assert.deepEqual(validateFieldValue(flag, false), { ok: true, value: false });
  assert.equal(validateFieldValue(flag, 'maybe').ok, false);

  const date = defined({ key: 'arrives', type: 'date' });
  assert.deepEqual(validateFieldValue(date, '2026-11-21'), { ok: true, value: '2026-11-21' });
  assert.equal(validateFieldValue(date, '2026-02-31').ok, false);
  assert.equal(validateFieldValue(date, '21.11.2026').ok, false);

  const select = defined({ key: 'size', type: 'select', options: ['small', 'large'] });
  assert.deepEqual(select.options, ['small', 'large']);
  assert.deepEqual(validateFieldValue(select, ' large '), { ok: true, value: 'large' });
  assert.equal(validateFieldValue(select, 'medium').ok, false);

  const url = defined({ key: 'site', type: 'url' });
  assert.deepEqual(validateFieldValue(url, ' https://example.no/a '), { ok: true, value: 'https://example.no/a' });
  assert.equal(validateFieldValue(url, 'javascript:alert(1)').ok, false);
  assert.equal(validateFieldValue(url, '/relative').ok, false);

  const color = defined({ key: 'swatch', type: 'color' });
  assert.deepEqual(validateFieldValue(color, '#AbC'), { ok: true, value: '#aabbcc' });
  assert.deepEqual(validateFieldValue(color, '#aabbcc'), { ok: true, value: '#aabbcc' });
  assert.equal(validateFieldValue(color, 'blue').ok, false);
  assert.equal(validateFieldValue(color, '#abcd').ok, false);
});

test('an invalid type, key or select without options is rejected', () => {
  const badType = validateFieldDefinition({ key: 'title', label: 'Title', type: 'html' });
  assert.equal(badType.ok, false);
  assert.ok(badType.errors.includes('Invalid type'));

  assert.equal(validateFieldDefinition({ key: '1bad', label: 'Title', type: 'text' }).ok, false);
  assert.equal(validateFieldDefinition({ key: 'a'.repeat(41), label: 'Title', type: 'text' }).ok, false);
  assert.equal(defined({ key: 'a', type: 'text' }).ok, true);
  assert.equal(defined({ key: `a${'b'.repeat(39)}`, type: 'text' }).ok, true);

  const select = validateFieldDefinition({ key: 'size', label: 'Size', type: 'select' });
  assert.equal(select.ok, false);
  assert.ok(select.errors.includes('Select needs options'));
  assert.equal(validateFieldDefinition({ key: 'title', label: 'Title', type: 'text', options: ['nope'] }).ok, false);

  const loose = defined({ key: 'note', type: 'text' });
  assert.equal(loose.public, false);
  assert.equal(loose.required, false);
  assert.equal(validateFieldDefinition({ key: 'note', label: 'Note', type: 'text', public: 'yes' }).ok, false);
});

test('publicValues keeps only public fields and drops unknown keys', () => {
  const definitions = [
    defined({ key: 'title', type: 'text', public: true }),
    defined({ key: 'cost', type: 'number', public: false }),
    defined({ key: 'swatch', type: 'color', public: true }),
  ];
  assert.deepEqual(publicValues(definitions, { title: 'Coat', cost: 12, swatch: '#aabbcc', secret: 'no' }), {
    title: 'Coat',
    swatch: '#aabbcc',
  });
  assert.deepEqual(publicValues(definitions, {}), {});
  assert.deepEqual(publicValues([], { title: 'Coat' }), {});
});

test('a schema rejects an invalid type, a duplicate key and a 31st field', () => {
  const bad = validateCustomFieldList([{ key: 'cost', label: 'Cost', type: 'html' }]);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((error) => error.includes('Invalid type')));
  const duplicate = validateCustomFieldList([
    { key: 'fabric', label: 'Fabric', type: 'text' },
    { key: 'fabric', label: 'Again', type: 'text' },
  ]);
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.errors.some((error) => error.includes('Duplicate key')));
  const tooMany = validateCustomFieldList(Array.from({ length: 31 }, (_, i) => ({ key: `f${i}`, label: 'Field', type: 'text' })));
  assert.equal(tooMany.ok, false);
  const applied = applyCustomValues({ fabric: ' wool ', cost: SECRET, bonus: 'nope' }, [
    { key: 'fabric', label: 'Fabric', type: 'text', public: true, required: false },
    { key: 'cost', label: 'Cost', type: 'text', public: false, required: true },
  ]);
  assert.deepEqual(applied, { ok: true, custom: { fabric: 'wool', cost: SECRET } });
  const missing = applyCustomValues({ fabric: 'wool' }, [
    { key: 'cost', label: 'Cost', type: 'text', public: false, required: true },
  ]);
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((error) => error.includes('required')));
});

test('without a schema the public product is unchanged, and a schema hides private values', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-fields-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'fields' });
  try {
    const headers = await login(cms.base);
    const created = await (await fetch(`${cms.base}/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Wool coat', handle: 'wool-coat', price: 40, custom: { fabric: 'wool', cost: SECRET, internal: 'staff-only' } }),
    })).json();
    const first = await (await fetch(`${cms.base}/catalog`)).json();
    const card = first.products.find((row) => row.id === created.id);
    const stored = (await (await fetch(`${cms.base}/products`, { headers })).json()).find((row) => row.id === created.id);
    const { buyable, ...rest } = card;
    assert.equal(typeof buyable, 'boolean');
    const golden = JSON.stringify(publicProduct(stored));
    assert.equal(JSON.stringify(rest), golden);
    assert.equal(golden.includes('"custom"'), false);
    assert.equal(golden.includes(SECRET), false);
    const second = await (await fetch(`${cms.base}/catalog`)).text();
    assert.equal(second, JSON.stringify(first));

    const invalid = await fetch(`${cms.base}/custom-fields`, {
      method: 'PUT',
      headers,
      body: JSON.stringify([{ key: 'cost', label: 'Cost', type: 'html' }]),
    });
    assert.equal(invalid.status, 422);
    assert.ok((await invalid.json()).errors.some((error) => error.includes('Invalid type')));

    const before = readFileSync(path.join(root, 'cms', 'products.json'), 'utf8');
    const saved = await fetch(`${cms.base}/custom-fields`, {
      method: 'PUT',
      headers,
      body: JSON.stringify([
        { key: 'fabric', label: 'Fabric', type: 'text', public: true },
        { key: 'cost', label: 'Cost', type: 'text', public: false, required: true },
      ]),
    });
    assert.equal(saved.status, 200);
    assert.equal(readFileSync(path.join(root, 'cms', 'products.json'), 'utf8'), before, 'saving a schema does not rewrite products');

    const listed = await (await fetch(`${cms.base}/catalog`)).json();
    const shown = listed.products.find((row) => row.id === created.id);
    assert.deepEqual(shown.custom, { fabric: 'wool' });
    assert.equal(JSON.stringify(shown).includes(SECRET), false);

    const refused = await fetch(`${cms.base}/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Plain', price: 5, custom: { fabric: 'linen' } }),
    });
    assert.equal(refused.status, 422);
    assert.ok((await refused.json()).errors.some((error) => error.includes('required')));

    const extra = await (await fetch(`${cms.base}/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Scarf', price: 15, custom: { fabric: 'silk', cost: '4', bonus: 'nope' } }),
    })).json();
    assert.deepEqual(extra.custom, { fabric: 'silk', cost: '4' });

    await fetch(`${cms.base}/collections`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Coats', handle: 'coats', kind: 'manual', productIds: [created.id] }),
    });
    const clean = await walk(cms.base, created.id, 'wool-coat');
    assert.equal(clean.found, 0);
    assert.ok(clean.walked > 0);

    const copy = mkdtempSync(path.join(tmpdir(), 'cms-fields-plant-'));
    cpSync(path.join(root, 'cms'), path.join(copy, 'cms'), { recursive: true });
    const collections = JSON.parse(readFileSync(path.join(copy, 'cms', 'collections.json'), 'utf8'));
    collections.push({
      id: 'col-plant',
      handle: 'planted',
      title: SECRET,
      kind: 'manual',
      productIds: [],
      rules: { match: 'all', conditions: [] },
      sortOrder: 50,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    writeFileSync(path.join(copy, 'cms', 'collections.json'), JSON.stringify(collections));
    const planted = await bootCms({ dataPath: copy, adminSecret: 'test-secret', siteKey: 'fields-plant' });
    try {
      const leaked = await walk(planted.base, created.id, 'wool-coat');
      assert.equal(leaked.found, 1);
      assert.ok(leaked.walked > 0);
    }
    finally {
      await planted.close();
      rmSync(copy, { recursive: true, force: true });
    }
  }
  finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function login(base) {
  const res = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200);
  return { Authorization: `Bearer ${(await res.json()).token}`, 'Content-Type': 'application/json' };
}

async function walk(base, id, handle) {
  const paths = [
    '/catalog',
    '/catalog?q=wool',
    '/catalog?collection=coats',
    `/products/${id}`,
    `/products/${handle}`,
    '/collections',
    '/collections/coats',
  ];
  let found = 0;
  let walked = 0;
  for (const pathname of paths) {
    const res = await fetch(`${base}${pathname}`);
    assert.equal(res.status, 200, pathname);
    walked += 1;
    if ((await res.text()).includes(SECRET))
      found += 1;
  }
  return { found, walked };
}
