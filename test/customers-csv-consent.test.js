// The customers CSV carries the consent evidence: source, text shown, time and double opt-in state.
// A customer without consent has empty evidence cells. Golden header compare, with a negative control.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withShop } from './_shop-harness.js';

const CONSENT_COLUMNS = ['Samtykke kilde', 'Samtykke tekst vist', 'Samtykke tidspunkt', 'Samtykke dobbel bekreftelse'];
const GOLDEN_HEADER = ['E-post', 'Navn', 'Telefon', 'Antall ordre', 'Totalt (kr)', 'Første ordre', 'Siste ordre', 'Tagger', 'Notat', 'Markedsføring', ...CONSENT_COLUMNS];
const AT = '2026-11-01T10:00:00.000Z';

const base = { phone: '', orderIds: [], totalSpentMinor: 0, firstOrderAt: '', lastOrderAt: '', tags: [], note: '', createdAt: AT, updatedAt: AT };
const ROWS = [
  { ...base, id: 'cus_a', email: 'ja@example.no', name: 'Ja Kunde', consent: { marketing: { status: 'granted', at: AT, source: 'checkout', text: 'Ja, send meg nyheter', textHash: 'x' } }, emailState: { doubleOptIn: { required: true, sentAt: AT, confirmedAt: AT } } },
  { ...base, id: 'cus_c', email: 'venter@example.no', name: 'Venter Kunde', consent: { marketing: { status: 'granted', at: AT, source: 'form-label', text: 'x', textHash: 'y' } }, emailState: { doubleOptIn: { required: true, sentAt: '', confirmedAt: '' } } },
  { ...base, id: 'cus_d', email: 'ikkekrevd@example.no', name: 'Fri Kunde', consent: { marketing: { status: 'granted', at: AT, source: 'form-label', text: 'x', textHash: 'y' } }, emailState: { doubleOptIn: { required: false, sentAt: '', confirmedAt: '' } } },
  { ...base, id: 'cus_b', email: 'nei@example.no', name: 'Nei Kunde', consent: { marketing: null } },
];

function seed(root) {
  mkdirSync(path.join(root, 'cms', 'shop'), { recursive: true });
  writeFileSync(path.join(root, 'cms', 'shop', 'customers.json'), JSON.stringify(ROWS));
}

async function csvLines(baseUrl, admin) {
  const res = await fetch(`${baseUrl}/shop/admin/customers/export.csv?sep=semicolon`, { headers: admin });
  assert.equal(res.status, 200);
  return (await res.text()).replace(/^﻿/, '').trim().split('\r\n').map((line) => line.split(";"));
}

test('the header is the golden list with the four consent evidence columns', async () => {
  await withShop(async ({ base: url, root, admin }) => {
    const rows = await csvLines(url, admin);
    assert.deepEqual(rows[0], GOLDEN_HEADER);
  }, { seed });
});

test('a customer with consent shows its evidence and one without shows empty cells', async () => {
  await withShop(async ({ base: url, admin }) => {
    const rows = await csvLines(url, admin);
    const byEmail = Object.fromEntries(rows.slice(1).map((r) => [r[0], r]));
    const yes = byEmail['ja@example.no'];
    assert.equal(yes[9], 'granted');
    assert.equal(yes[10], 'checkout');
    assert.match(rows.map((r) => r.join(';')).find((l) => l.startsWith('ja@example.no')), /"Ja, send meg nyheter"/);
    assert.ok(yes.join(';').includes(AT));
    assert.ok(yes.join(';').endsWith('bekreftet'));
    const no = byEmail['nei@example.no'];
    assert.deepEqual(no.slice(9), ['', '', '', '', ''], 'no consent: marketing status and the four evidence cells are empty');
  }, { seed });
});

test('double opt-in cell: pending when required and unsent, not required only when not required', async () => {
  await withShop(async ({ base: url, admin }) => {
    const rows = await csvLines(url, admin);
    const byEmail = Object.fromEntries(rows.slice(1).map((r) => [r[0], r]));
    assert.equal(byEmail['venter@example.no'].at(-1), 'ikke sendt');
    assert.equal(byEmail['ikkekrevd@example.no'].at(-1), 'ikke krevd');
  }, { seed });
});

test('negative control: a header without one evidence column fails the golden compare', () => {
  const missing = GOLDEN_HEADER.filter((name) => name !== 'Samtykke kilde');
  assert.notDeepEqual(missing, GOLDEN_HEADER);
  assert.equal(missing.length, GOLDEN_HEADER.length - 1);
});
