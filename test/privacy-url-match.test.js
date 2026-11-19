// A page address may hold an e-mail address percent-encoded, more than once. The matcher finds that
// span in the raw text and only counts it when the decoded neighbours are a whole address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { addressMatcher, urlAddressMatcher } from '../server/privacy/match.js';

const ADDRESS = 'an@example.no';
const match = urlAddressMatcher(ADDRESS);

const HITS = [
  '%20an%40example.no',
  'mailto%3Aan%40example.no',
  '%3Dan%2540example.no',
  'an%40example.no%20takk',
  'an%40example.no&x=1',
  '/s?q=%20an%40example.no',
  '/s?q=ola+an%40example.no',
  '/r?to=mailto%3Aan%40example.no',
  '/r?next=%2Fk%3Femail%3Dan%2540example.no',
  '/takk?email=an%40example.no%20takk',
  '/takk?email=AN%40Example.NO',
  'https://example.test/s?q=ola+an%40example.no',
  '/s?q=an%40example.no+takk',
];

const MISSES = [
  'jan%40example.no',
  'j%2Ean%40example.no',
  '%C3%A5an%40example.no',
  'an%40example.no%2Eshop.example',
  'an%40example.noshop',
  '/s?q=ola+an@example.no',
  '/ola+an%40example.no',
  '/an%40example.no+takk',
  '/s?q=an@example.no+takk',
];

test('urlAddressMatcher counts an encoded address only as a whole address', () => {
  for (const text of HITS) assert.equal(match.test(text), true, text);
  for (const text of MISSES) assert.equal(match.test(text), false, text);
  assert.equal(match.replace('/s?q=%20an%40example.no', '[slettet]'), '/s?q=%20[slettet]');
  assert.equal(match.replace('/s?q=ola+an%40example.no', '[slettet]'), '/s?q=ola+[slettet]');
  assert.equal(match.replace('/r?to=mailto%3Aan%40example.no', '[slettet]'), '/r?to=mailto%3A[slettet]');
  assert.equal(match.replace('/r?next=%2Fk%3Femail%3Dan%2540example.no', '[slettet]'), '/r?next=%2Fk%3Femail%3D[slettet]');
  assert.equal(match.replace('/takk?email=an%40example.no%20takk', '[slettet]'), '/takk?email=[slettet]%20takk');
  assert.equal(match.equals(' AN@example.no '), true);
  assert.equal(match.equals('an%40example.no'), false);
  assert.equal(match.test(null), false);
  assert.equal(match.replace(12, '[slettet]'), 12);
  for (const text of HITS) assert.equal(match.loose(text), true, text);
});

test('a malformed percent escape does not throw and does not continue the address', () => {
  assert.equal(match.test('/x?e=%zz%20an%40example.no%'), true);
  assert.equal(match.replace('/x?e=%zz%20an%40example.no%', '[slettet]'), '/x?e=%zz%20[slettet]%');
  assert.equal(match.test('an%40example.no%zz'), true);
  assert.equal(match.replace('an%40example.no%zz', '[slettet]'), '[slettet]%zz');
});

test('both encoded spans in one value are replaced and the rest stays', () => {
  const text = '/s?a=%20an%40example.no&b=an%2540example.no';
  assert.equal(match.replace(text, '[slettet]'), '/s?a=%20[slettet]&b=[slettet]');
});

test('a long run of percent signs with no address is not a match', () => {
  const text = '%25'.repeat(2667).slice(0, 8000);
  assert.equal(text.length, 8000);
  const started = Date.now();
  assert.equal(match.test(text), false);
  assert.equal(match.loose(text), false);
  assert.ok(Date.now() - started < 1000);
});

test('without a percent escape near the address, the written form matches addressMatcher', () => {
  const plain = addressMatcher(ADDRESS);
  const samples = [
    'an@example.no',
    '<AN@example.no>',
    'mailto:an@example.no',
    'skriv til an@example.no.',
    'jan@example.no',
    'j.an@example.no',
    'x+an@example.no',
    "o'an@example.no",
    'an@example.no.example',
    'an@example.noshop.example',
    '/s?q=ola+an@example.no',
  ];
  for (const text of samples) {
    assert.equal(match.test(text), plain.test(text), text);
    assert.equal(match.replace(text, '[slettet]'), plain.replace(text, '[slettet]'), text);
  }
});

test('many whole addresses in one long value are all replaced in under a second', { timeout: 20000 }, () => {
  const text = 'an%40example.no '.repeat(20000);
  const started = performance.now();
  const hit = match.test(text);
  const replaced = match.replace(text, '[slettet]');
  const elapsed = performance.now() - started;
  assert.equal(hit, true);
  assert.equal(replaced, '[slettet] '.repeat(20000));
  assert.ok(elapsed < 1000, elapsed);
});

test('many addresses that continue a longer local part are left unchanged in under a second', { timeout: 20000 }, () => {
  const text = 'jan%40example.no '.repeat(20000);
  const started = performance.now();
  const hit = match.test(text);
  const replaced = match.replace(text, '[slettet]');
  const elapsed = performance.now() - started;
  assert.equal(hit, false);
  assert.equal(replaced, text);
  assert.ok(elapsed < 1000, elapsed);
});

test('a plus on each side of many addresses in a query is a space and every span is replaced', { timeout: 20000 }, () => {
  const text = `/s?q=${'x+an%40example.no+'.repeat(20000)}`;
  const started = performance.now();
  const hit = match.test(text);
  const replaced = match.replace(text, '[slettet]');
  const elapsed = performance.now() - started;
  assert.equal(hit, true);
  assert.equal(replaced, `/s?q=${'x+[slettet]+'.repeat(20000)}`);
  assert.ok(elapsed < 1000, elapsed);
});

test('neighbours past a short window still count the same as on the whole value', () => {
  const pad = 'a'.repeat(5000);
  assert.equal(match.test(`${pad}%20an%40example.no%20${pad}`), true);
  assert.equal(match.test(`${pad}jan%40example.no`), false);
  assert.equal(match.test(`an%40example.no%2Eshop${pad}`), false);
  assert.equal(match.test(`an%40example.no%2E ${pad}`), true);
  assert.equal(match.test(`${pad}%252520an%40example.no`), true);
  const thrice = (ch) => encodeURIComponent(encodeURIComponent(encodeURIComponent(ch)));
  const encodedPad = '%25'.repeat(3000);
  // U+1D482 is a letter, so it continues the local part. An emoji does not.
  assert.equal(match.test(`${encodedPad}${thrice('\u{1D482}')}an%40example.no`), false);
  assert.equal(match.test(`${encodedPad}${thrice('\u{1F600}')}an%40example.no`), true);
  assert.equal(match.test(`/s?q=${pad}+an%40example.no`), true);
  assert.equal(match.test(`/${pad}+an%40example.no`), false);
});

test('an escape that only forms in a later round is still decoded next to the address', () => {
  // %25%32c is %2c after one round and a comma after two; %2%3541 is %2541, then %41, then A.
  assert.equal(match.test('/k/%25%32can%40example.no'), true);
  assert.equal(match.replace('/k/%25%32can%40example.no', '[slettet]'), '/k/%25%32c[slettet]');
  assert.equal(match.test('/k/an%40example.no%2%3541'), false);
  assert.equal(match.test('/k/%2541an%40example.no'), false);
  assert.equal(match.test("/k/o%27an%40example.no"), false);
  assert.equal(match.test("/k/%20'an%40example.no"), true);
  assert.equal(match.test('/k/an%40example.no.%41'), false);
  assert.equal(match.test('/k/an%40example.no.%20'), true);
});

test('an encoded space before each of many addresses is decoded in under a second', { timeout: 20000 }, () => {
  const text = '%20an%40example.no'.repeat(5000);
  const started = performance.now();
  const hit = match.test(text);
  const replaced = match.replace(text, '[slettet]');
  const elapsed = performance.now() - started;
  assert.equal(hit, true);
  assert.equal(replaced, '%20[slettet]'.repeat(5000));
  assert.ok(elapsed < 1000, elapsed);
});
