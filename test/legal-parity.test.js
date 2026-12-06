// The Norwegian and English legal pages carry the same sections, the same numbers and the same
// obligations. The English page starts with the line that says the Norwegian text governs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { collectLegalInputs, inputsFor, legalInputsHash, stableJson } from '../server/legal/inputs.js';
import { RENDERERS } from '../server/legal/templates.js';
import { GOVERNING_LINE, compareLegalRenders, legalOutline } from '../server/legal/outline.js';

const LINE = 'This is a translation. The Norwegian text governs if the two differ.';
const SELLER = { legalName: 'Example Handel AS', orgNumber: '123456789', address: 'Eksempelveien 1', postal: '0001', city: 'Testby', email: 'post@example.com', phone: '+47 00 00 00 00', vatRegistered: true };
const SOLE = { legalName: 'Example Enkelt', address: 'Eksempelveien 2', postal: '0000', city: 'Testby', email: 'owner@example.invalid', phone: '+47 00 00 00 00', vatRegistered: false };
const shopSettings = (extra = {}) => ({ currency: 'NOK', country: 'NO', seller: SELLER, tax: { pricesIncludeTax: true }, checkout: { buttonText: 'Kjøp nå' }, shipping: { zones: [{ name: 'Norge', countries: ['NO'], methods: [{ type: 'flat', name: 'Post', estimateMinDays: 2, estimateMaxDays: 4 }] }] }, ...extra });
const REGISTRY = (months = 26, action = 'delete') => [
  { id: 'orders', retention: { days: null, action: 'pseudonymize' } },
  { id: 'analytics-events', retention: { days: null, months, action } },
];
const eff = (...keys) => new Set(keys);
const KINDS = ['terms', 'privacy', 'cookies'];

function inputs(over = {}) {
  return collectLegalInputs({
    language: 'nb', siteName: 'Example Handel', shopSettings: shopSettings(), shopMode: 'sell',
    effective: eff('site.legalPages', 'shop.shipping', 'forms'), providers: ['stripe'], sections: {}, retention: REGISTRY(),
    visitStatistics: true, emailActive: false, emailParts: {}, links: { terms: '/salgsbetingelser', privacy: '/personvern', cookies: '/informasjonskapsler' },
    ...over,
  });
}

// The base shop is the "without" for bookings, subscriptions and digital goods, and it has an org number.
const CASES = [
  ['shipping', {}],
  ['no-shipping', { effective: eff('site.legalPages', 'forms') }],
  ['bookings', { effective: eff('site.legalPages', 'shop.shipping', 'shop.bookings', 'forms'), shopSettings: shopSettings({ bookings: { cancelHours: 24 } }) }],
  ['subscriptions', { effective: eff('site.legalPages', 'shop.shipping', 'shop.subscriptions', 'forms') }],
  ['digital', { effective: eff('site.legalPages', 'shop.shipping', 'shop.digital', 'forms') }],
  ['sole-trader', { shopSettings: shopSettings({ seller: SOLE }) }],
];

const render = (kind, over) => RENDERERS[kind](inputs(over));
const pair = (kind, over = {}) => ({
  nb: { kind, html: render(kind, { ...over, language: 'nb' }).html },
  en: { kind, html: render(kind, { ...over, language: 'en' }).html },
});

test('nb and en legal pages match, and the English page names the Norwegian text as the one that governs', (t) => {
  assert.equal(GOVERNING_LINE, LINE);
  assert.deepEqual(legalOutline('<p>14 dager, 1 000 og 25 %.</p>').numbers, [14, 25, 1000]);
  assert.deepEqual(legalOutline('<p>14 days, 1,000 and 25%.</p>').numbers, [14, 25, 1000]);
  assert.deepEqual(legalOutline('<p>14-day and 1\u00a0000.</p>').numbers, [14, 1000]);
  const nbHeads = legalOutline('<section id="pris"><h2>Pris</h2></section><section id="klage"><h2>Tvister</h2></section>').headings;
  const enHeads = legalOutline('<section id="pris"><h2>Price</h2></section><section id="klage"><h2>Disputes</h2></section>').headings;
  assert.deepEqual(nbHeads, enHeads);
  assert.deepEqual(
    legalOutline('<p>Du har angrerett. Org.nr. 1. Reklamasjon.</p>').obligations,
    legalOutline('<p>You have a right of withdrawal. Org. no. 1. A complaint.</p>').obligations,
  );

  let compared = 0;
  let sections = 0;
  for (const kind of KINDS) {
    for (const [name, over] of CASES) {
      const { nb, en } = pair(kind, over);
      const diffs = compareLegalRenders(nb, en);
      assert.deepEqual(diffs, [], `${kind} ${name}: ${JSON.stringify(diffs)}`);
      assert.equal(nb.html.includes(LINE), false, `${kind} ${name} norwegian`);
      assert.ok(en.html.startsWith(`<p>${LINE}</p>`), `${kind} ${name} english`);
      compared += 1;
      sections += legalOutline(nb.html).headings.length;
    }
  }
  t.diagnostic(`compared ${KINDS.length} kinds x ${CASES.length} inputs = ${compared}; sections compared ${sections}`);

  const terms = legalOutline(render('terms', { language: 'nb' }).html);
  assert.ok(terms.obligations.includes('angrerett'));
  assert.ok(terms.obligations.includes('reklamasjon'));
  assert.ok(terms.obligations.includes('seller identity'));
  const sole = legalOutline(render('terms', { language: 'nb', shopSettings: shopSettings({ seller: SOLE }) }).html);
  assert.equal(sole.obligations.includes('seller identity'), false);
  const privacy = legalOutline(render('privacy', { language: 'en' }).html);
  for (const id of ['data controller', 'retention', 'rights of the data subject']) assert.ok(privacy.obligations.includes(id), id);
  const cookies = legalOutline(render('cookies', { language: 'nb' }).html);
  assert.ok(cookies.obligations.includes('necessary cookies'));
  assert.ok(cookies.obligations.includes('consent'));
});

test('removing one section from the English terms page is reported as that section', () => {
  const { nb, en } = pair('terms');
  assert.deepEqual(compareLegalRenders(nb, en), []);
  const broken = en.html.replace(/<section id="pris">[\s\S]*?<\/section>/, '');
  assert.notEqual(broken, en.html);
  assert.deepEqual(compareLegalRenders(nb, { kind: 'terms', html: broken }), [{ kind: 'terms', code: 'section', section: 'pris' }]);
});

test('changing one number in the English privacy page is reported once', () => {
  const { nb, en } = pair('privacy');
  assert.deepEqual(compareLegalRenders(nb, en), []);
  const broken = en.html.replace('26 months', '99 months');
  assert.notEqual(broken, en.html);
  assert.deepEqual(compareLegalRenders(nb, { kind: 'privacy', html: broken }), [{ kind: 'privacy', code: 'number', nb: 26, en: 99 }]);
});

test('dropping the governing line is reported', () => {
  const { nb, en } = pair('cookies');
  assert.deepEqual(compareLegalRenders(nb, en), []);
  const broken = en.html.replace(LINE, '');
  assert.notEqual(broken, en.html);
  assert.deepEqual(compareLegalRenders(nb, { kind: 'cookies', html: broken }), [{ kind: 'cookies', code: 'governing', nb: 0, en: 0 }]);
});

// Version 1 is the hash from before the governing line. That line is English only.
function hashAt(version, kind, collected) {
  const body = stableJson({ kind, templateVersion: version, inputs: inputsFor(kind, collected) });
  return `sha256:${createHash('sha256').update(body).digest('hex')}`;
}

// Norwegian hashes for the fixed `inputs({ language: 'nb' })` above, template version 1 (7ce207f).
const NB_TERMS_HASH = 'sha256:feb4f42f88dab44353b4a0a462bfbe3483fee1f79a6babbe1182e72a4d396e3e';
const NB_PRIVACY_HASH = 'sha256:09ec652d1662568ad3f2fd0cbfe9ff873996fa279997be0c82eaee2e1934d277';
const NB_COOKIES_HASH = 'sha256:60aae291b2b8bfc96402cb938b37002b5858f91477cf4899c504b0f358548280';

test('a norwegian legal input hash stays on template version 1 and an english hash changes', () => {
  const nb = inputs({ language: 'nb' });
  const en = inputs({ language: 'en' });
  assert.equal(legalInputsHash('terms', nb), NB_TERMS_HASH);
  assert.equal(legalInputsHash('privacy', nb), NB_PRIVACY_HASH);
  assert.equal(legalInputsHash('cookies', nb), NB_COOKIES_HASH);
  for (const kind of KINDS) {
    assert.notEqual(legalInputsHash(kind, en), hashAt(1, kind, en), `${kind} en`);
    assert.equal(legalInputsHash(kind, en), hashAt(2, kind, en), `${kind} en version`);
  }
});

test('planted control: Consumer Complaints Board alone is not the complaint obligation', () => {
  const board = '<p>You can bring the matter before the Consumer Complaints Board (Forbrukerklageutvalget).</p>';
  assert.equal(legalOutline(board).obligations.includes('reklamasjon'), false);
  assert.ok(legalOutline('<p>The complaint period is two years.</p>').obligations.includes('reklamasjon'));
  assert.ok(legalOutline('<p>Reklamasjon.</p>').obligations.includes('reklamasjon'));
});

test('planted control: the org-number label alone is not the seller identity', () => {
  assert.equal(legalOutline('<p>Org.nr. 123456789</p>').obligations.includes('seller identity'), false);
  assert.equal(legalOutline('<p>Org. no. 123456789</p>').obligations.includes('seller identity'), false);
  const full = '<p>Example Handel AS · Org. no. 123456789 · Eksempelveien 1, 0001 Testby · post@example.com</p>';
  assert.ok(legalOutline(full).obligations.includes('seller identity'));
  const noName = '<p>Org. no. 123456789 · Eksempelveien 1, 0001 Testby · post@example.com</p>';
  const noAddress = '<p>Example Handel AS · Org. no. 123456789 · post@example.com</p>';
  const noEmail = '<p>Example Handel AS · Org. no. 123456789 · Eksempelveien 1, 0001 Testby</p>';
  assert.equal(legalOutline(noName).obligations.includes('seller identity'), false);
  assert.equal(legalOutline(noAddress).obligations.includes('seller identity'), false);
  assert.equal(legalOutline(noEmail).obligations.includes('seller identity'), false);
  const labelAndYear = '<p>Seller · Org. no. 123456789 · since 2024 · post@example.com</p>';
  const labelAndYearNb = '<p>Selger · Org.nr. 123456789 · siden 2024 · post@example.com</p>';
  const yearAsAddress = '<p>Example Handel AS · Org. no. 123456789 · since 2024 · post@example.com</p>';
  assert.equal(legalOutline(labelAndYear).obligations.includes('seller identity'), false);
  assert.equal(legalOutline(labelAndYearNb).obligations.includes('seller identity'), false);
  assert.equal(legalOutline(yearAsAddress).obligations.includes('seller identity'), false);
  const sinceInBergen = '<p>Example Handel AS · Org. no. 123456789 · since 2024 in Bergen · post@example.com</p>';
  const copyrightYear = '<p>Example Handel AS · Org. no. 123456789 · © 2024 Example AS · post@example.com</p>';
  const storgata = '<p>Example Handel AS · Org. no. 123456789 · Storgata 1, 5003 Bergen · post@example.com</p>';
  const postcodeOnly = '<p>Example Handel AS · Org. no. 123456789 · 5003 Bergen · post@example.com</p>';
  assert.equal(legalOutline(sinceInBergen).obligations.includes('seller identity'), false);
  assert.equal(legalOutline(copyrightYear).obligations.includes('seller identity'), false);
  assert.ok(legalOutline(storgata).obligations.includes('seller identity'));
  assert.ok(legalOutline(postcodeOnly).obligations.includes('seller identity'));
});
