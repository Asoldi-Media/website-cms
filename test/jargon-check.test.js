import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDictionary, checkSource, hasJargon, runCheck } from '../scripts/jargon-check.mjs';
import { importJsx } from './_jsx.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const parser = createRequire(path.join(ROOT, 'package.json'))('@babel/parser');
const hits = (code) => checkSource(code, 'x.jsx', { parser }).map((h) => h.text);

test('JC-1 an identifier named endpoint passes and JSX text "endpoint" fails', () => {
  assert.deepEqual(hits('const endpoint = "/x"; const A = () => <p>{endpoint}</p>;'), []);
  assert.deepEqual(hits('const A = () => <p>Form endpoint</p>;'), ['Form endpoint']);
  assert.deepEqual(hits('const A = () => <p>{t("x")}</p>; const o = { endpoint: 1 };'), []);
});

test('JC-2 string literals count, class names, imports and keys do not', () => {
  assert.deepEqual(hits('const a = "Use Website Creator";'), ['Use Website Creator']);
  assert.deepEqual(hits('const a = `Step ${n}`; const b = `Step 3 hookup`;'), ['Step 3 hookup']);
  assert.deepEqual(hits('const A = () => <div className="cursor-pointer"><span title="Cursor">x</span></div>;'), ['Cursor']);
  assert.deepEqual(hits('import x from "./endpoint.js"; const o = { "listSlug": 1 };'), []);
});

test('JC-3 text inside SupportDisclosure is for staff and passes', () => {
  assert.deepEqual(hits('const A = () => <SupportDisclosure><p>POST /x with listSlug</p></SupportDisclosure>;'), []);
  assert.deepEqual(hits('const A = () => <div><SupportDisclosure>endpoint</SupportDisclosure><p>endpoint</p></div>;'), ['endpoint']);
});

test('JC-4 the Norwegian word post is not a request verb', () => {
  assert.equal(hasJargon('Send e-post til kunden'), false);
  assert.equal(hasJargon('Bruk PayPal-e-post i stedet'), false);
  assert.equal(hasJargon('Copy POST example'), true);
  assert.equal(hasJargon('Posten leverer'), false);
});

test('JC-5 dictionary values are checked, keys are not', () => {
  assert.equal(checkDictionary({ endpoint: 'Hei', ok: { one: 'x', other: 'DataForSEO' } }, 'nb.json').length, 1);
});

test('JC-6 the admin has no jargon hits', () => {
  const result = runCheck({ root: ROOT, parser });
  assert.deepEqual(result.hits, []);
  assert.ok(result.files > 50);
});

test('ST-1 every status value has a label that is not the raw value, and an unknown value reads Ukjent', async () => {
  const { STATUS, statusLabel, statusMap } = await importJsx("export * from './client/i18n/status.js';");
  for (const [kind, values] of Object.entries(STATUS)) {
    for (const value of Object.keys(values)) {
      const label = statusLabel(kind, value);
      assert.notEqual(label, 'Ukjent', `${kind}.${value} has a label`);
      assert.ok(!/_/.test(label) && label.toLowerCase() !== value, `${kind}.${value} is not shown raw`);
    }
  }
  assert.equal(statusLabel('booking', 'no_show'), 'Møtte ikke opp');
  assert.equal(statusLabel('payment', 'partially_refunded'), 'Delvis refundert');
  assert.equal(statusLabel('post', 'pending'), 'Venter på godkjenning');
  assert.equal(statusLabel('order', 'whatever'), 'Ukjent');
  assert.equal(statusMap('booking').no_show.tone, 'danger');
});

test('SD-1 SupportDisclosure renders for a support session only', async () => {
  const mod = await importJsx(`export * from './client/ui/Support.jsx'; export { createElement as h } from 'react'; export { renderToStaticMarkup } from 'react-dom/server.node';`);
  const { h, renderToStaticMarkup, SupportDisclosure, SupportProvider } = mod;
  const page = (support) => renderToStaticMarkup(h(SupportProvider, { value: support }, h(SupportDisclosure, null, h('p', null, 'listSlug example'))));
  assert.match(page(true), /listSlug example/);
  assert.match(page(true), /data-support="true"/);
  assert.equal(page(false), '', 'a client session gets nothing');
  assert.equal(renderToStaticMarkup(h(SupportDisclosure, null, h('p', null, 'x'))), '', 'no provider means no details');
});
