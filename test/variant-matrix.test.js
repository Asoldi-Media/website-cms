// Variant matrix: stock stays on the row you did not edit, duplicates are refused, the server agrees.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { importJsx } from './_jsx.js';
import {
  bulkSet,
  combinationInfo,
  combinations,
  comboKey,
  findDuplicate,
  renameOption,
  renameValue,
  stockSnapshot,
  syncVariants,
  totalStock,
  updateVariant,
  validateOptions,
} from '../client/panels/products/variant-matrix-model.js';

const nb = JSON.parse(readFileSync(new URL('../client/panels/products/nb.json', import.meta.url), 'utf8'));

function compareStock(before, after) {
  const prior = stockSnapshot(before);
  const next = stockSnapshot(after);
  let compared = 0;
  let mismatch = false;
  for (const id of Object.keys(prior)) {
    if (!Object.prototype.hasOwnProperty.call(next, id)) continue;
    compared += 1;
    if (next[id] !== prior[id]) mismatch = true;
  }
  return { ok: compared > 0 && !mismatch, compared };
}

function baseOptions() {
  return [
    { name: 'Size', values: ['S', 'M', 'L'] },
    { name: 'Color', values: ['Red', 'Blue'] },
    { name: 'Fit', values: ['Slim', 'Relaxed'] },
  ];
}

function withStock(options) {
  return syncVariants(options, []).map((variant, index) => ({ ...variant, stockQty: index + 1 }));
}

test('editing one row, adding a value, renaming and removing a value keeps every other stock number', () => {
  const options = baseOptions();
  const started = withStock(options);
  assert.equal(started.length, 12);
  assert.equal(new Set(started.map((variant) => variant.stockQty)).size, 12);
  assert.equal(comboKey({ Fit: 'Slim', Color: 'Red', Size: 'M' }), 'Color=Red|Fit=Slim|Size=M');

  const target = started[4];
  const edited = updateVariant(started, target.id, { sku: 'LANTERN-4', price: 19 });
  assert.equal(edited[4].sku, 'LANTERN-4');
  assert.equal(edited[4].stockQty, target.stockQty);
  for (let i = 0; i < started.length; i += 1) {
    if (i === 4) assert.notEqual(edited[i], started[i]);
    else assert.equal(edited[i], started[i]);
  }
  const stepEdit = compareStock(started, edited);
  assert.equal(stepEdit.ok, true);
  assert.equal(stepEdit.compared, 12);

  const widened = options.map((option) => (
    option.name === 'Size' ? { ...option, values: [...option.values, 'XL'] } : option
  ));
  const added = syncVariants(widened, edited);
  assert.equal(added.length, 16);
  const stepAdd = compareStock(started, added);
  assert.equal(stepAdd.ok, true);
  assert.equal(stepAdd.compared, 12);
  for (const variant of added) {
    if (started.some((old) => old.id === variant.id)) continue;
    assert.equal(variant.stockQty, '');
    assert.match(variant.id, /^v\d+$/);
  }

  const reds = added.filter((variant) => variant.optionValues.Color === 'Red');
  const renamed = renameValue(widened, added, 'Color', 'Red', 'Scarlet');
  assert.equal(renamed.options.find((option) => option.values.includes('Scarlet')).name, 'Color');
  for (const old of reds) {
    const now = renamed.variants.find((variant) => variant.id === old.id);
    assert.equal(now.optionValues.Color, 'Scarlet');
    assert.equal(now.stockQty, old.stockQty);
  }
  for (const old of added.filter((variant) => variant.optionValues.Color === 'Blue')) {
    assert.equal(renamed.variants.find((variant) => variant.id === old.id), old);
  }
  const stepRename = compareStock(started, renamed.variants);
  assert.equal(stepRename.ok, true);
  assert.equal(stepRename.compared, 12);

  const named = renameOption(renamed.options, renamed.variants, 'Fit', 'Cut');
  assert.equal(compareStock(started, named.variants).ok, true);
  assert.equal(named.variants.find((variant) => variant.id === started[0].id).optionValues.Cut, started[0].optionValues.Fit);
  assert.equal(named.variants.find((variant) => variant.id === started[0].id).stockQty, started[0].stockQty);

  const withoutL = renamed.options.map((option) => (
    option.name === 'Size' ? { ...option, values: option.values.filter((value) => value !== 'L') } : option
  ));
  const removed = syncVariants(withoutL, renamed.variants);
  const kept = renamed.variants.find((variant) => variant.optionValues.Size !== 'L');
  assert.equal(removed.find((variant) => variant.id === kept.id), kept);
  assert.equal(removed.some((variant) => variant.optionValues.Size === 'L'), false);
  const stepRemove = compareStock(started, removed);
  assert.equal(stepRemove.ok, true);
  assert.ok(stepRemove.compared > 0);
  assert.ok(stepRemove.compared < 12);

  const fresh = syncVariants(
    withoutL.map((option) => (option.name === 'Fit' ? { ...option, values: [...option.values, 'Boxy'] } : option)),
    removed,
  ).filter((variant) => !removed.some((old) => old.id === variant.id));
  const maxKept = Math.max(...removed.map((variant) => Number(String(variant.id).replace(/\D/g, '')) || 0));
  assert.ok(fresh.length > 0);
  for (const variant of fresh) {
    assert.ok(Number(String(variant.id).replace(/\D/g, '')) > maxKept);
    assert.equal(variant.stockQty, '');
    assert.equal(removed.some((old) => old.id === variant.id), false);
  }

  // A rebuild that throws the rows away resets stock. The same comparison must notice.
  const naive = combinations(options).map((optionValues, index) => ({
    id: `v${index + 1}`,
    optionValues,
    sku: '',
    barcode: '',
    price: '',
    salePrice: '',
    stockQty: '',
    weightGrams: '',
    imageUrl: '',
    enabled: true,
  }));
  const detected = compareStock(started, naive);
  assert.equal(detected.ok, false);
  assert.equal(detected.compared, 12);
});

test('duplicate values, duplicate combinations, empty names and the 100 cap are refused', () => {
  const dupValue = validateOptions([{ name: 'Color', values: ['Red', ' red '] }]);
  assert.deepEqual(dupValue, [{ code: 'dup-value', optionIndex: 0, valueIndex: 1 }]);

  const empty = validateOptions([
    { name: ' ', values: ['A'] },
    { name: 'Size', values: [' ', 'M'] },
    { name: ' size ', values: ['S'] },
  ]);
  assert.ok(empty.some((issue) => issue.code === 'empty-name' && issue.optionIndex === 0));
  assert.ok(empty.some((issue) => issue.code === 'empty-value' && issue.optionIndex === 1 && issue.valueIndex === 0));
  assert.ok(empty.some((issue) => issue.code === 'dup-option' && issue.optionIndex === 2));

  const many = validateOptions([0, 1, 2, 3].map((n) => ({ name: `Opt${n}`, values: ['A'] })));
  assert.ok(many.some((issue) => issue.code === 'too-many-options' && issue.optionIndex === 3));

  const dupRows = [
    { id: 'v1', optionValues: { Color: 'Red', Size: 'S' }, stockQty: 2 },
    { id: 'v2', optionValues: { Size: 'S', Color: 'Red' }, stockQty: 8 },
  ];
  assert.equal(findDuplicate([{ name: 'Color', values: ['Red'] }, { name: 'Size', values: ['S', 'M'] }], dupRows), 'Color=Red|Size=S');
  const clean = syncVariants([{ name: 'Color', values: ['Red', 'Blue'] }], []);
  assert.equal(findDuplicate([{ name: 'Color', values: ['Red', 'Blue'] }], clean), '');

  assert.deepEqual(combinations([]), []);
  assert.deepEqual(combinations([{ name: 'Size', values: [] }]), []);
  assert.deepEqual(combinationInfo([{ name: 'Size', values: ['S'] }, { name: 'Color', values: [] }]).combos, [{ Size: 'S' }]);

  const exact = combinationInfo([
    { name: 'A', values: Array.from({ length: 10 }, (_, i) => `a${i}`) },
    { name: 'B', values: Array.from({ length: 10 }, (_, i) => `b${i}`) },
  ]);
  assert.equal(exact.capped, false);
  assert.equal(exact.combos.length, 100);
  const wide = combinationInfo([
    { name: 'A', values: Array.from({ length: 10 }, (_, i) => `a${i}`) },
    { name: 'B', values: Array.from({ length: 10 }, (_, i) => `b${i}`) },
    { name: 'C', values: Array.from({ length: 2 }, (_, i) => `c${i}`) },
  ]);
  assert.equal(wide.capped, true);
  assert.equal(wide.combos.length, 100);
  assert.equal(combinations([
    { name: 'A', values: Array.from({ length: 10 }, (_, i) => `a${i}`) },
    { name: 'B', values: Array.from({ length: 10 }, (_, i) => `b${i}`) },
    { name: 'C', values: ['c0', 'c1'] },
  ]).length, 100);

  assert.equal(totalStock([
    { id: 'a', enabled: true, stockQty: 2 },
    { id: 'b', enabled: false, stockQty: 9 },
    { id: 'c', enabled: true, stockQty: '' },
    { id: 'd', enabled: true, stockQty: 4 },
  ]), 6);
  assert.equal(totalStock([{ id: 'a', enabled: true, stockQty: '' }]), null);
  const rows = [{ id: 'a', price: '', stockQty: 1 }, { id: 'b', price: '', stockQty: 2 }];
  const priced = bulkSet(rows, ['b'], 'price', '15');
  assert.equal(priced[0], rows[0]);
  assert.equal(priced[1].price, '15');
  assert.equal(priced[1].stockQty, 2);
  assert.equal(priced[0].stockQty, 1);
});

async function login(base) {
  const res = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  return { Authorization: `Bearer ${data.token}` };
}

test('saving one variant price on the real route leaves the other 12 stock numbers', async () => {
  const options = baseOptions();
  const variants = withStock(options);
  const root = mkdtempSync(path.join(tmpdir(), 'cms-variant-matrix-'));
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'variant-matrix' });
  try {
    const headers = await login(cms.base);
    const json = { ...headers, 'Content-Type': 'application/json' };
    const createdRes = await fetch(`${cms.base}/products`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ name: 'Northline Lantern', price: 80, options, variants }),
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.equal(created.variants.length, 12);
    const before = stockSnapshot(created.variants);
    const target = created.variants[0];
    const changed = updateVariant(created.variants, target.id, { price: 27 });
    assert.equal(changed.find((variant) => variant.id === target.id).price, 27);
    for (const variant of created.variants) {
      if (variant.id === target.id) continue;
      assert.equal(changed.find((row) => row.id === variant.id), variant);
    }
    const saved = await fetch(`${cms.base}/products/${created.id}`, {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ name: created.name, price: created.price, options: created.options, variants: changed }),
    });
    assert.equal(saved.status, 200, JSON.stringify(await saved.clone().json()));
    const listed = await fetch(`${cms.base}/products`, { headers }).then((res) => res.json());
    const stored = listed.find((product) => product.id === created.id);
    let compared = 0;
    for (const variant of created.variants) {
      const now = stored.variants.find((row) => row.id === variant.id);
      assert.ok(now, variant.id);
      assert.equal(now.stockQty, before[variant.id]);
      compared += 1;
    }
    assert.equal(compared, 12);
    assert.equal(stored.variants.find((variant) => variant.id === target.id).price, 27);
    assert.equal(stored.variants.filter((variant) => variant.id !== target.id).every((variant) => variant.price === ''), true);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

function tags(html, name) {
  const out = [];
  const re = new RegExp(`<${name}(\\s[^>]*)?>`, 'g');
  for (const match of html.matchAll(re)) {
    const attrs = {};
    for (const attr of (match[1] || '').matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)")?/g)) attrs[attr[1]] = attr[2] ?? '';
    out.push({ attrs, index: match.index });
  }
  return out;
}

function textOf(fragment) {
  return fragment.replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, 'x').trim();
}

/** Same markup checks as the design-system tests. */
function audit(html) {
  const problems = [];
  const ids = tags(html, '[a-zA-Z][a-zA-Z0-9]*').map((tag) => tag.attrs.id).filter(Boolean);
  const idSet = new Set(ids);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length) problems.push(`duplicate ids: ${[...new Set(dupes)].join(', ')}`);
  for (const match of html.matchAll(/<button(\s[^>]*)?>([\s\S]*?)<\/button>/g)) {
    const attrs = match[1] || '';
    if (!/aria-label="[^"]+"/.test(attrs) && !/aria-labelledby=/.test(attrs) && !textOf(match[2])) {
      const id = /id="([^"]+)"/.exec(attrs)?.[1];
      if (!id || !html.includes(`for="${id}"`)) problems.push(`button without a name: ${attrs.slice(0, 80)}`);
    }
  }
  for (const tag of ['input', 'select', 'textarea']) {
    for (const found of tags(html, tag)) {
      if (found.attrs.type === 'hidden') continue;
      const named = found.attrs['aria-label'] || found.attrs['aria-labelledby'] || (found.attrs.id && html.includes(`for="${found.attrs.id}"`));
      if (!named) problems.push(`${tag} without a label: ${JSON.stringify(found.attrs).slice(0, 120)}`);
    }
  }
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-activedescendant']) {
    for (const match of html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))) {
      for (const ref of match[1].split(/\s+/)) if (ref && !idSet.has(ref)) problems.push(`${attr} points at a missing id ${ref}`);
    }
  }
  for (const found of tags(html, 'img')) if (!('alt' in found.attrs)) problems.push('img without alt');
  for (const found of tags(html, 'svg')) {
    if (found.attrs.role === 'img' && !found.attrs['aria-label']) problems.push('svg role=img without a label');
    if (!found.attrs.role && found.attrs['aria-hidden'] !== 'true') problems.push('decorative svg not hidden');
  }
  if (/\bdefaultValue=|defaultvalue=/i.test(html)) problems.push('uncontrolled input');
  return problems;
}

const view = await importJsx(`
  export { VariantMatrix } from './client/panels/products/VariantMatrix.jsx';
  export { createElement as h } from 'react';
  export { renderToStaticMarkup } from 'react-dom/server.node';
`);

test('the matrix renders one row per combination, names every input, and refuses a duplicate value', () => {
  const options = [
    { name: 'Size', values: ['S', 'M'] },
    { name: 'Color', values: ['Red', 'Blue', 'Green'] },
  ];
  const variants = syncVariants(options, []).map((variant, index) => ({ ...variant, stockQty: index + 1 }));
  assert.equal(variants.length, 6);
  const calls = [];
  const html = view.renderToStaticMarkup(view.h(view.VariantMatrix, {
    options,
    variants,
    currency: 'kr',
    onChange: () => {},
    onValidity: (valid) => calls.push(valid),
  }));
  const body = html.match(/<tbody>([\s\S]*?)<\/tbody>/);
  assert.ok(body, 'table body');
  assert.equal((body[1].match(/<tr\b/g) || []).length, 6);
  assert.match(html, /<caption/);
  assert.match(html, /<th[^>]*scope="col"/);
  assert.match(html, /<th[^>]*scope="row"/);
  assert.match(html, /aria-label="[^"]*S \/ Red"/);
  for (const input of tags(html, 'input')) {
    if (input.attrs.type === 'hidden') continue;
    assert.ok(input.attrs['aria-label'], JSON.stringify(input.attrs));
  }
  assert.equal(html.includes('role="alert"'), false);
  assert.deepEqual(calls, [true]);
  assert.deepEqual(audit(html), []);

  const dupCalls = [];
  const dupHtml = view.renderToStaticMarkup(view.h(view.VariantMatrix, {
    options: [{ name: 'Color', values: ['Red', ' red '] }],
    variants: [{
      id: 'v1', optionValues: { Color: 'Red' }, sku: '', barcode: '', price: '', salePrice: '', stockQty: 3, weightGrams: '', imageUrl: '', enabled: true,
    }],
    onChange: () => {},
    onValidity: (valid) => dupCalls.push(valid),
  }));
  assert.deepEqual(dupCalls, [false]);
  assert.match(dupHtml, /role="alert"/);
  const expected = nb['products.variants.dupValue'].replace('{value}', ' red ');
  assert.ok(dupHtml.includes(expected), expected);
  assert.ok(dupHtml.includes('Red,  red '), 'both values stay on screen');
  assert.deepEqual(audit(dupHtml), []);
});
