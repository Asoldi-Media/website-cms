// Receipt brand. Negative control: brandFromDesign did not exist on the base tree (ERR_MODULE_NOT_FOUND).
// The legacy function below is the receipt builder before a brand key existed. A document with no
// valid brand must stringify to the same bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { brandFromDesign, orderDocument, refundTaxLines, sellerBlock } from '../server/shop/documents.js';
import { resolveDesign } from '../server/email/brand-templates.js';
import { normalizeShopSettings } from '../server/shop/settings.js';

function lineTitle(line) {
  let name = line.name;
  if (line.variantLabel) name += ` – ${line.variantLabel}`;
  if (line.extras?.length) name += ` (${line.extras.join(', ')})`;
  return name;
}

/** The receipt builder as it was before a brand could be attached. */
function legacyOrderDocument(order, { settings, siteName, origin, kind = 'order', refund = null, shipment = null, extra = {} }) {
  const base = {
    kind,
    number: order.number,
    orderNumber: order.number,
    date: order.purchasedAt,
    currency: String(order.currency || settings.currency).toLowerCase(),
    siteName,
    siteUrl: origin,
    seller: sellerBlock(settings, siteName),
    buyer: {
      name: order.customerName,
      email: order.customerEmail,
      phone: order.customerPhone,
      address: [order.shippingAddress?.line, [order.shippingAddress?.postal, order.shippingAddress?.city].filter(Boolean).join(' '), order.shippingAddress?.country].filter(Boolean).join(', '),
    },
    lines: order.lines.map((l) => ({ name: lineTitle(l), sku: l.sku, quantity: l.quantity, unitMinor: l.unitGrossMinor, discountMinor: l.discountMinor, totalMinor: l.lineTotalMinor, rate: l.rate, booking: l.booking })),
    shipping: order.shippingMethod ? { name: order.shippingMethod.name, amountMinor: order.shippingMinor } : null,
    discounts: order.discounts,
    taxLines: order.taxLines,
    subtotalMinor: order.subtotalMinor,
    totalMinor: order.totalMinor,
    giftcardPayments: order.giftcardPayments,
    amountPaidMinor: order.amountPaidMinor,
    paymentMethod: { stripe: 'Kort (Stripe)', paypal: 'PayPal', giftcard: 'Gavekort', reserve: 'Betales ved oppmøte', manual: 'Manuell' }[order.paymentProvider] || '',
    withdrawal: { text: settings.checkout.withdrawalText, formUrl: `${origin}/api/cms/angreskjema?order=${encodeURIComponent(order.number)}` },
    accountUrl: `${origin}/api/cms/account`,
    provider: order.paymentProvider,
    providerId: order.providerCheckoutId,
    ...extra,
  };
  if (kind === 'credit-note' && refund) {
    const byKey = new Map(order.lines.map((l) => [l.key, l]));
    base.number = refund.creditNoteNumber;
    base.date = refund.at;
    base.creditFor = order.number;
    base.reason = refund.reason;
    base.lines = refund.lines.map((r) => {
      const line = byKey.get(r.key);
      return { name: line ? lineTitle(line) : 'Vare', quantity: r.quantity, unitMinor: r.quantity ? Math.round(r.amountMinor / r.quantity) : r.amountMinor, totalMinor: r.amountMinor, rate: line?.rate || 0 };
    });
    base.shipping = refund.shippingMinor ? { name: 'Frakt', amountMinor: refund.shippingMinor } : null;
    base.discounts = [];
    base.taxLines = refundTaxLines(order, refund);
    base.totalMinor = refund.amountMinor;
    base.giftcardPayments = refund.giftcardMinor ? [{ last4: '', amountMinor: refund.giftcardMinor }] : [];
    base.amountPaidMinor = refund.amountMinor - (refund.giftcardMinor || 0);
  }
  if (kind === 'shipped' && shipment) base.shipment = shipment;
  return base;
}

function order() {
  return {
    number: '1001',
    purchasedAt: '2026-11-01T12:00:00.000Z',
    currency: 'nok',
    customerName: 'Ada Example',
    customerEmail: 'ada@example.com',
    customerPhone: '+4712345678',
    shippingAddress: { line: 'Example Road 1', postal: '0001', city: 'Oslo', country: 'NO' },
    lines: [{ key: 'line-1', name: 'Brass lamp', sku: 'LAMP-1', quantity: 1, unitGrossMinor: 19900, discountMinor: 0, lineTotalMinor: 19900, rate: 25 }],
    shippingMethod: { name: 'Post' },
    shippingMinor: 4900,
    discounts: [],
    taxLines: [{ rate: 25, netMinor: 19840, taxMinor: 4960 }],
    subtotalMinor: 19900,
    totalMinor: 24800,
    giftcardPayments: [],
    amountPaidMinor: 24800,
    paymentProvider: 'stripe',
    providerCheckoutId: 'cs_test_123',
  };
}

const refund = {
  creditNoteNumber: 'K-1',
  at: '2026-11-02T12:00:00.000Z',
  reason: 'Returned',
  lines: [{ key: 'line-1', quantity: 1, amountMinor: 19900 }],
  shippingMinor: 0,
  amountMinor: 19900,
  giftcardMinor: 0,
};

function options(extra = {}) {
  return {
    settings: normalizeShopSettings({ seller: { legalName: 'Northwind Pantry AS', orgNumber: '123456789', email: 'post@example.com' } }),
    siteName: 'Northwind Pantry',
    origin: 'https://shop.example.com',
    ...extra,
  };
}

test('a valid brand is kept and an invalid colour or logo is dropped', () => {
  const branded = orderDocument(order(), options({
    brand: { accent: '#AbC', logoUrl: 'https://cdn.example.com/logo.png', logoText: '  Northwind  ', footerText: 'Thanks' },
  }));
  assert.deepEqual(branded.brand, {
    accent: '#aabbcc',
    logoUrl: 'https://cdn.example.com/logo.png',
    logoText: 'Northwind',
    footerText: 'Thanks',
  });
  assert.equal(Object.keys(branded).at(-1), 'brand');
  assert.equal(branded.seller.name, 'Northwind Pantry AS');
  assert.equal(branded.seller.orgNumber, '123456789');

  const dropped = orderDocument(order(), options({
    brand: { accent: 'red', logoUrl: 'http://cdn.example.com/logo.png' },
  }));
  assert.equal(Object.hasOwn(dropped, 'brand'), false);
  const script = orderDocument(order(), options({ brand: { logoUrl: 'javascript:alert(1)' } }));
  assert.equal(Object.hasOwn(script, 'brand'), false);
  const data = orderDocument(order(), options({ brand: { logoUrl: 'data:image/png;base64,aaaa' } }));
  assert.equal(Object.hasOwn(data, 'brand'), false);
  const colourOnly = orderDocument(order(), options({ brand: { accent: '#112233', logoUrl: 'javascript:alert(1)' } }));
  assert.deepEqual(colourOnly.brand, { accent: '#112233' });
});

test('no brand and an invalid brand match the old receipt for order, credit note and shipped', () => {
  const cases = [
    options(),
    options({ brand: { accent: 'nope', logoUrl: 'http://cdn.example.com/a.png', logoText: '   ', footerText: '' } }),
    options({ kind: 'credit-note', refund }),
    options({ kind: 'credit-note', refund, brand: { logoUrl: 'javascript:alert(1)' } }),
    options({ kind: 'shipped', shipment: { carrier: 'Post', tracking: 'TRACK1' } }),
    options({ kind: 'shipped', shipment: { carrier: 'Post', tracking: 'TRACK1' }, brand: { accent: '#12' } }),
  ];
  for (const input of cases) {
    const current = orderDocument(order(), input);
    const legacy = legacyOrderDocument(order(), input);
    assert.deepEqual(current, legacy);
    assert.equal(JSON.stringify(current), JSON.stringify(legacy));
    assert.equal(current.seller.email, 'post@example.com');
  }
});

test('the default email design is not a brand', () => {
  assert.equal(brandFromDesign(undefined), null);
  assert.equal(brandFromDesign({}), null);
  assert.equal(brandFromDesign({ accent: '#1E2A5A' }), null);
  assert.equal(brandFromDesign({ accent: '#1e2a5a' }), null);
  assert.equal(brandFromDesign(resolveDesign({})), null);
  assert.deepEqual(brandFromDesign({ accent: '#112233', logoUrl: 'https://cdn.example.com/logo.png' }), {
    accent: '#112233',
    logoUrl: 'https://cdn.example.com/logo.png',
  });
  assert.deepEqual(brandFromDesign({ logoText: 'Northwind', footerText: 'x'.repeat(400) }), {
    logoText: 'Northwind',
    footerText: 'x'.repeat(300),
  });
});
