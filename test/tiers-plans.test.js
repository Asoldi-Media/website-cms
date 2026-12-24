import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProduct, publicProduct } from '../server/catalog.js';
import { normalizeShopSettings } from '../server/shop/settings.js';
import { priceCart } from '../server/shop/pricing.js';
import { productFragment } from '../server/shop/fragments.js';
import { productPage } from '../server/shop/pages.js';
import { findVariant, isBuyable, isSubscription, subscriptionTerms, variantPricing } from '../server/shop/product.js';
import { clampTrialDays, planIncludedItems, planOffer, renderPlanIncludedHtml } from '../server/view-models/plans.js';

const NOW = Date.parse('2026-10-18T12:00:00Z');
const FLAGS = [true, false, undefined, 'true', 1];

const zones = [
  { id: 'no', name: 'Norge', countries: ['NO'], methods: [
    { id: 'post', type: 'flat', name: 'Posten', price: 99, freeOver: 1000, estimateMinDays: 2, estimateMaxDays: 4 },
    { id: 'pickup', type: 'pickup', name: 'Henting i butikk' },
  ] },
];

const settings = (patch = {}) => normalizeShopSettings({ shipping: { zones }, ...patch });

const UNCHANGED = {
  "physical": {
    "ok": true,
    "currency": "nok",
    "country": "NO",
    "errors": [],
    "lines": [
      {
        "key": "chair|default||||",
        "productId": "chair",
        "variantId": "default",
        "categoryId": "mobler",
        "name": "Kontorstol",
        "variantLabel": "",
        "extras": [],
        "sku": "",
        "kind": "physical",
        "taxClass": "standard",
        "rate": 25,
        "quantity": 1,
        "onSale": false,
        "unitRegularMinor": 25000,
        "unitGrossMinor": 25000,
        "lineGrossMinor": 25000,
        "discountMinor": 0,
        "requiresShipping": true,
        "weightGrams": 8000,
        "booking": null,
        "giftcard": null,
        "recurring": null,
        "digital": false,
        "lineTotalMinor": 25000,
        "taxMinor": 5000,
        "netMinor": 20000
      }
    ],
    "appliedCodes": [],
    "discounts": [],
    "subtotalMinor": 25000,
    "discountMinor": 0,
    "goodsMinor": 25000,
    "shipping": {
      "required": true,
      "zoneId": "no",
      "amountMinor": 0,
      "methods": [
        {
          "id": "post",
          "type": "flat",
          "name": "Posten",
          "amountMinor": 9900,
          "estimateMinDays": 2,
          "estimateMaxDays": 4,
          "pickupAddress": ""
        },
        {
          "id": "pickup",
          "type": "pickup",
          "name": "Henting i butikk",
          "amountMinor": 0,
          "estimateMinDays": 0,
          "estimateMaxDays": 0,
          "pickupAddress": ""
        }
      ],
      "countries": [
        "NO"
      ],
      "method": {
        "id": "pickup",
        "type": "pickup",
        "name": "Henting i butikk",
        "amountMinor": 0,
        "estimateMinDays": 0,
        "estimateMaxDays": 0,
        "pickupAddress": ""
      },
      "blocked": false,
      "taxMinor": 0
    },
    "taxLines": [
      {
        "rate": 25,
        "netMinor": 20000,
        "taxMinor": 5000
      }
    ],
    "taxMinor": 5000,
    "totalMinor": 25000,
    "giftcardPayments": [],
    "amountDueMinor": 25000,
    "trialDays": 0,
    "mode": "payment",
    "providerLines": [
      {
        "name": "Kontorstol",
        "unitAmount": 25000,
        "quantity": 1
      }
    ],
    "providerShipping": null,
    "recurringLines": [],
    "requiresStripe": false
  },
  "digital": {
    "ok": true,
    "currency": "nok",
    "country": "NO",
    "errors": [],
    "lines": [
      {
        "key": "handbook|default||||",
        "productId": "handbook",
        "variantId": "default",
        "categoryId": "",
        "name": "Handbok",
        "variantLabel": "",
        "extras": [],
        "sku": "",
        "kind": "digital",
        "taxClass": "standard",
        "rate": 25,
        "quantity": 1,
        "onSale": false,
        "unitRegularMinor": 9900,
        "unitGrossMinor": 9900,
        "lineGrossMinor": 9900,
        "discountMinor": 0,
        "requiresShipping": false,
        "weightGrams": 0,
        "booking": null,
        "giftcard": null,
        "recurring": null,
        "digital": true,
        "lineTotalMinor": 9900,
        "taxMinor": 1980,
        "netMinor": 7920
      }
    ],
    "appliedCodes": [],
    "discounts": [],
    "subtotalMinor": 9900,
    "discountMinor": 0,
    "goodsMinor": 9900,
    "shipping": {
      "required": false,
      "amountMinor": 0,
      "methods": [],
      "countries": [
        "NO"
      ],
      "method": null,
      "taxMinor": 0
    },
    "taxLines": [
      {
        "rate": 25,
        "netMinor": 7920,
        "taxMinor": 1980
      }
    ],
    "taxMinor": 1980,
    "totalMinor": 9900,
    "giftcardPayments": [],
    "amountDueMinor": 9900,
    "trialDays": 0,
    "mode": "payment",
    "providerLines": [
      {
        "name": "Handbok",
        "unitAmount": 9900,
        "quantity": 1
      }
    ],
    "providerShipping": null,
    "recurringLines": [],
    "requiresStripe": false
  },
  "giftcard": {
    "ok": true,
    "currency": "nok",
    "country": "NO",
    "errors": [],
    "lines": [
      {
        "key": "gift|default||||500",
        "productId": "gift",
        "variantId": "default",
        "categoryId": "",
        "name": "Gavekort",
        "variantLabel": "",
        "extras": [],
        "sku": "",
        "kind": "giftcard",
        "taxClass": "zero",
        "rate": 0,
        "quantity": 1,
        "onSale": false,
        "unitRegularMinor": 50000,
        "unitGrossMinor": 50000,
        "lineGrossMinor": 50000,
        "discountMinor": 0,
        "requiresShipping": false,
        "weightGrams": 0,
        "booking": null,
        "giftcard": {
          "amount": 500,
          "recipientName": "Kari Nord",
          "recipientEmail": "kari@example.invalid",
          "message": "Lykke til"
        },
        "recurring": null,
        "digital": false,
        "lineTotalMinor": 50000,
        "taxMinor": 0,
        "netMinor": 50000
      }
    ],
    "appliedCodes": [],
    "discounts": [],
    "subtotalMinor": 50000,
    "discountMinor": 0,
    "goodsMinor": 50000,
    "shipping": {
      "required": false,
      "amountMinor": 0,
      "methods": [],
      "countries": [
        "NO"
      ],
      "method": null,
      "taxMinor": 0
    },
    "taxLines": [
      {
        "rate": 0,
        "netMinor": 50000,
        "taxMinor": 0
      }
    ],
    "taxMinor": 0,
    "totalMinor": 50000,
    "giftcardPayments": [],
    "amountDueMinor": 50000,
    "trialDays": 0,
    "mode": "payment",
    "providerLines": [
      {
        "name": "Gavekort",
        "unitAmount": 50000,
        "quantity": 1
      }
    ],
    "providerShipping": null,
    "recurringLines": [],
    "requiresStripe": false
  },
  "subscription": {
    "ok": true,
    "currency": "nok",
    "country": "NO",
    "errors": [],
    "lines": [
      {
        "key": "course|default||||",
        "productId": "course",
        "variantId": "default",
        "categoryId": "",
        "name": "Kursrekke",
        "variantLabel": "",
        "extras": [],
        "sku": "",
        "kind": "subscription",
        "taxClass": "standard",
        "rate": 25,
        "quantity": 1,
        "onSale": false,
        "unitRegularMinor": 19900,
        "unitGrossMinor": 19900,
        "lineGrossMinor": 19900,
        "discountMinor": 0,
        "requiresShipping": false,
        "weightGrams": 0,
        "booking": null,
        "giftcard": null,
        "recurring": {
          "interval": "month",
          "intervalCount": 1,
          "trialDays": 0
        },
        "digital": false,
        "lineTotalMinor": 19900,
        "taxMinor": 3980,
        "netMinor": 15920
      }
    ],
    "appliedCodes": [],
    "discounts": [],
    "subtotalMinor": 19900,
    "discountMinor": 0,
    "goodsMinor": 19900,
    "shipping": {
      "required": false,
      "amountMinor": 0,
      "methods": [],
      "countries": [
        "NO"
      ],
      "method": null,
      "taxMinor": 0
    },
    "taxLines": [
      {
        "rate": 25,
        "netMinor": 15920,
        "taxMinor": 3980
      }
    ],
    "taxMinor": 3980,
    "totalMinor": 19900,
    "giftcardPayments": [],
    "amountDueMinor": 19900,
    "trialDays": 0,
    "mode": "subscription",
    "providerLines": [],
    "providerShipping": null,
    "recurringLines": [
      {
        "name": "Kursrekke",
        "unitAmount": 19900,
        "quantity": 1,
        "interval": "month",
        "intervalCount": 1
      }
    ],
    "requiresStripe": true
  },
  "variant": {
    "ok": true,
    "currency": "nok",
    "country": "NO",
    "errors": [],
    "lines": [
      {
        "key": "shirt|m||||",
        "productId": "shirt",
        "variantId": "m",
        "categoryId": "klaer",
        "name": "Genser",
        "variantLabel": "M",
        "extras": [],
        "sku": "GS-M",
        "kind": "physical",
        "taxClass": "standard",
        "rate": 25,
        "quantity": 2,
        "onSale": false,
        "unitRegularMinor": 30000,
        "unitGrossMinor": 30000,
        "lineGrossMinor": 60000,
        "discountMinor": 0,
        "requiresShipping": true,
        "weightGrams": 800,
        "booking": null,
        "giftcard": null,
        "recurring": null,
        "digital": false,
        "lineTotalMinor": 60000,
        "taxMinor": 12000,
        "netMinor": 48000
      }
    ],
    "appliedCodes": [],
    "discounts": [],
    "subtotalMinor": 60000,
    "discountMinor": 0,
    "goodsMinor": 60000,
    "shipping": {
      "required": true,
      "zoneId": "no",
      "amountMinor": 0,
      "methods": [
        {
          "id": "post",
          "type": "flat",
          "name": "Posten",
          "amountMinor": 9900,
          "estimateMinDays": 2,
          "estimateMaxDays": 4,
          "pickupAddress": ""
        },
        {
          "id": "pickup",
          "type": "pickup",
          "name": "Henting i butikk",
          "amountMinor": 0,
          "estimateMinDays": 0,
          "estimateMaxDays": 0,
          "pickupAddress": ""
        }
      ],
      "countries": [
        "NO"
      ],
      "method": {
        "id": "pickup",
        "type": "pickup",
        "name": "Henting i butikk",
        "amountMinor": 0,
        "estimateMinDays": 0,
        "estimateMaxDays": 0,
        "pickupAddress": ""
      },
      "blocked": false,
      "taxMinor": 0
    },
    "taxLines": [
      {
        "rate": 25,
        "netMinor": 48000,
        "taxMinor": 12000
      }
    ],
    "taxMinor": 12000,
    "totalMinor": 60000,
    "giftcardPayments": [],
    "amountDueMinor": 60000,
    "trialDays": 0,
    "mode": "payment",
    "providerLines": [
      {
        "name": "Genser – M",
        "unitAmount": 30000,
        "quantity": 2
      }
    ],
    "providerShipping": null,
    "recurringLines": [],
    "requiresStripe": false
  },
  "sale": {
    "ok": true,
    "currency": "nok",
    "country": "NO",
    "errors": [],
    "lines": [
      {
        "key": "lamp|default||||",
        "productId": "lamp",
        "variantId": "default",
        "categoryId": "",
        "name": "Lampe",
        "variantLabel": "",
        "extras": [],
        "sku": "",
        "kind": "physical",
        "taxClass": "standard",
        "rate": 25,
        "quantity": 1,
        "onSale": true,
        "unitRegularMinor": 50000,
        "unitGrossMinor": 40000,
        "lineGrossMinor": 40000,
        "discountMinor": 0,
        "requiresShipping": true,
        "weightGrams": 1200,
        "booking": null,
        "giftcard": null,
        "recurring": null,
        "digital": false,
        "lineTotalMinor": 40000,
        "taxMinor": 8000,
        "netMinor": 32000
      }
    ],
    "appliedCodes": [],
    "discounts": [],
    "subtotalMinor": 40000,
    "discountMinor": 0,
    "goodsMinor": 40000,
    "shipping": {
      "required": true,
      "zoneId": "no",
      "amountMinor": 0,
      "methods": [
        {
          "id": "post",
          "type": "flat",
          "name": "Posten",
          "amountMinor": 9900,
          "estimateMinDays": 2,
          "estimateMaxDays": 4,
          "pickupAddress": ""
        },
        {
          "id": "pickup",
          "type": "pickup",
          "name": "Henting i butikk",
          "amountMinor": 0,
          "estimateMinDays": 0,
          "estimateMaxDays": 0,
          "pickupAddress": ""
        }
      ],
      "countries": [
        "NO"
      ],
      "method": {
        "id": "pickup",
        "type": "pickup",
        "name": "Henting i butikk",
        "amountMinor": 0,
        "estimateMinDays": 0,
        "estimateMaxDays": 0,
        "pickupAddress": ""
      },
      "blocked": false,
      "taxMinor": 0
    },
    "taxLines": [
      {
        "rate": 25,
        "netMinor": 32000,
        "taxMinor": 8000
      }
    ],
    "taxMinor": 8000,
    "totalMinor": 40000,
    "giftcardPayments": [],
    "amountDueMinor": 40000,
    "trialDays": 0,
    "mode": "payment",
    "providerLines": [
      {
        "name": "Lampe",
        "unitAmount": 40000,
        "quantity": 1
      }
    ],
    "providerShipping": null,
    "recurringLines": [],
    "requiresStripe": false
  }
};

function unchangedProducts() {
  return {
    physical: normalizeProduct({ id: 'chair', name: 'Kontorstol', price: 250, weightGrams: 8000, categoryId: 'mobler' }),
    digital: normalizeProduct({ id: 'handbook', name: 'Handbok', price: 99, kind: 'digital', digitalFiles: [{ id: 'f1', name: 'handbok.pdf', file: 'handbok.pdf' }] }),
    giftcard: normalizeProduct({ id: 'gift', name: 'Gavekort', kind: 'giftcard', giftcard: { amounts: [500, 1000] } }),
    subscription: normalizeProduct({ id: 'course', name: 'Kursrekke', price: 199, kind: 'subscription', subscription: { interval: 'month', trialDays: 0 } }),
    variant: normalizeProduct({ id: 'shirt', name: 'Genser', price: 250, categoryId: 'klaer', weightGrams: 400, options: [{ name: 'Str', values: ['S', 'M'] }], variants: [
      { id: 's', optionValues: { Str: 'S' }, stockQty: 2, sku: 'GS-S' },
      { id: 'm', optionValues: { Str: 'M' }, price: 300, sku: 'GS-M' },
    ] }),
    sale: normalizeProduct({ id: 'lamp', name: 'Lampe', price: 500, salePrice: 400, saleFrom: '2026-10-01T00:00:00Z', saleTo: '2026-11-01T00:00:00Z', weightGrams: 1200 }),
  };
}

const UNCHANGED_ITEMS = {
  physical: { productId: 'chair', quantity: 1 },
  digital: { productId: 'handbook', quantity: 1 },
  giftcard: { productId: 'gift', quantity: 1, giftcard: { amount: 500, recipientName: 'Kari Nord', recipientEmail: 'kari@example.invalid', message: 'Lykke til' } },
  subscription: { productId: 'course', quantity: 1 },
  variant: { productId: 'shirt', variantId: 'm', quantity: 2 },
  sale: { productId: 'lamp', quantity: 1 },
};

function priceOf(product, item, extra = {}) {
  return priceCart({
    items: [item],
    settings: settings(),
    getProduct: () => product,
    now: NOW,
    methodId: 'pickup',
    ...extra,
  });
}

test('a plan with buy mode and no valid interval is stored as contact', () => {
  for (const interval of ['', 'week', 'day', 'Week', null, 'month ']) {
    const product = normalizeProduct({
      id: 't',
      name: 'Nordlys Kontor',
      productType: 'tiers',
      price: 490,
      plan: { ctaMode: 'buy', interval, features: [{ text: 'Kalender', included: true }] },
    });
    assert.equal(product.plan.ctaMode, 'contact', String(interval));
    assert.equal(product.plan.interval, '');
    assert.notEqual(product.kind, 'subscription', String(interval));
  }
  const month = normalizeProduct({ id: 'm', name: 'Nordlys Kontor', productType: 'tiers', price: 490, plan: { ctaMode: 'buy', interval: 'month' } });
  assert.equal(month.plan.ctaMode, 'buy');
  assert.equal(month.plan.interval, 'month');
  assert.equal(month.kind, 'service');
  assert.equal(isSubscription(month), true);
  const kept = normalizeProduct({
    id: 'c',
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 490,
    kind: 'physical',
    subscription: { interval: 'week', intervalCount: 2, trialDays: 5 },
    plan: { ctaMode: 'contact', interval: 'year' },
  });
  assert.equal(kept.kind, 'physical');
  assert.equal(kept.plan.ctaMode, 'contact');
  assert.deepEqual(kept.subscription, { interval: 'week', intervalCount: 2, trialDays: 5 });
});

test('trialDays is clamped to 0..730 and absent when 0, and an old stored plan normalises byte-identically', () => {
  const base = {
    interval: 'year',
    highlight: true,
    badge: 'Anbefalt',
    features: [{ text: 'Felles kalender', included: true }, { text: 'Egen rådgiver', included: false }],
    ctaMode: 'buy',
    ctaUrl: 'https://example.invalid/nordlys',
  };
  const old = normalizeProduct({ id: 'old', name: 'Nordlys Kontor', productType: 'tiers', price: 490, plan: base });
  assert.equal(JSON.stringify(old.plan), JSON.stringify(base));
  assert.equal(Object.hasOwn(old.plan, 'trialDays'), false);
  const expectDays = (value, days) => {
    const product = normalizeProduct({ id: 't', name: 'Nordlys Kontor', productType: 'tiers', price: 490, plan: { ...base, trialDays: value } });
    if (days == null) assert.equal(Object.hasOwn(product.plan, 'trialDays'), false, JSON.stringify(value));
    else assert.equal(product.plan.trialDays, days, JSON.stringify(value));
    assert.equal(JSON.stringify({ ...product.plan, trialDays: undefined }), JSON.stringify(base));
  };
  expectDays(0, null);
  expectDays(-4, null);
  expectDays(1.9, 1);
  expectDays(14, 14);
  expectDays(730, 730);
  expectDays(731, 730);
  expectDays(730.2, 730);
  expectDays('21', 21);
  expectDays('no', null);
  expectDays(null, null);
  expectDays(true, null);
  expectDays(false, null);
  expectDays(Infinity, 730);
  expectDays([5], null);
  expectDays('1e3', null);
  expectDays('21.5', null);
  const noTrial = normalizeProduct({ id: 'n', name: 'Nordlys Kontor', productType: 'tiers', price: 100, plan: { ctaMode: 'buy', interval: 'year' } });
  assert.deepEqual(planOffer(noTrial, { subscriptions: true, checkout: true }).subscription, { interval: 'year', intervalCount: 1, trialDays: 0 });
});

test('prototype-named keys in plan and feature rows change nothing', () => {
  const before = Object.prototype.polluted;
  const raw = JSON.parse('{"interval":"month","ctaMode":"contact","highlight":false,"badge":"","ctaUrl":"https://example.invalid/nordlys","__proto__":{"polluted":true,"highlight":true,"interval":"year"},"constructor":{"polluted":true},"toString":"nope","features":[{"text":"__proto__","included":true,"__proto__":{"x":1},"constructor":{"y":1},"toString":"z"},{"text":"constructor","included":true},{"text":"toString","included":false}]}');
  raw.features.push(Object.create({ text: 'Stolen', included: true }));
  raw.features.push('not-a-row');
  raw.features.push(null);
  const product = normalizeProduct({ id: 'p', name: 'Nordlys Kontor', productType: 'tiers', price: 100, plan: raw });
  assert.equal(product.plan.interval, 'month');
  assert.equal(product.plan.highlight, false);
  assert.equal(product.plan.badge, '');
  assert.equal(product.plan.ctaMode, 'contact');
  assert.equal(product.plan.ctaUrl, 'https://example.invalid/nordlys');
  assert.deepEqual(product.plan.features, [
    { text: '__proto__', included: true },
    { text: 'constructor', included: true },
    { text: 'toString', included: false },
  ]);
  assert.equal(Object.hasOwn(product.plan, '__proto__'), false);
  assert.equal(Object.hasOwn(product.plan, 'constructor'), false);
  assert.equal(Object.hasOwn(product.plan, 'toString'), false);
  assert.equal(typeof product.plan.toString, 'function');
  assert.equal(product.plan.polluted, undefined);
  for (const row of product.plan.features) {
    assert.equal(Object.keys(row).join(','), 'text,included');
    assert.equal(row.polluted, undefined);
  }
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, before);
  const inherited = Object.create({ interval: 'year', ctaMode: 'buy', highlight: true, badge: 'Hacked', ctaUrl: 'https://example.invalid/hacked' });
  inherited.features = [{ text: 'Egen', included: true }];
  const fromProto = normalizeProduct({ id: 'q', name: 'Nordlys Kontor', productType: 'tiers', price: 50, plan: inherited });
  assert.equal(fromProto.plan, null);
  assert.equal(fromProto.kind, 'service');
  assert.equal(fromProto.subscription.interval, 'month');
  for (const value of [null, 'month', ['month'], new Date('2026-01-01T00:00:00Z')]) {
    assert.equal(normalizeProduct({ id: 'n', name: 'N', price: 1, plan: value }).plan, null, String(value));
  }
});

test('a javascript: or data: ctaUrl is dropped', () => {
  const dropped = (ctaUrl) => normalizeProduct({ id: 't', name: 'Nordlys Kontor', productType: 'tiers', price: 10, plan: { ctaMode: 'contact', interval: 'month', ctaUrl } }).plan.ctaUrl;
  assert.equal(dropped('javascript:alert(1)'), '');
  assert.equal(dropped('JAVASCRIPT:alert(1)'), '');
  assert.equal(dropped('  javascript:alert(1)'), '');
  assert.equal(dropped('data:text/html,hi'), '');
  assert.equal(dropped('data:text/html;base64,AAAA'), '');
  assert.equal(dropped('https://example.invalid/avtale'), 'https://example.invalid/avtale');
  assert.equal(dropped('/kontakt'), '/kontakt');
  const long = 'https://example.invalid/' + 'a'.repeat(400);
  assert.equal(dropped(long), '');
  assert.equal(dropped(long.slice(0, 301)), '');
  assert.equal(dropped('  ' + long.slice(0, 300) + '  '), long.slice(0, 300));
  assert.equal(dropped(long.slice(0, 300)), long.slice(0, 300));
});

test('planOffer resolves a subscription only when subscriptions and checkout are both exactly true', () => {
  const product = normalizeProduct({
    id: 'saas',
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 490,
    plan: { interval: 'month', ctaMode: 'buy', trialDays: 14, ctaUrl: 'https://example.invalid/avtale' },
  });
  for (const subscriptions of FLAGS) {
    for (const checkout of FLAGS) {
      const offer = planOffer(product, { subscriptions, checkout, contactHref: 'https://example.invalid/fallback' });
      if (subscriptions === true && checkout === true) {
        assert.deepEqual(offer, {
          buyable: true,
          kind: 'subscription',
          subscription: { interval: 'month', intervalCount: 1, trialDays: 14 },
          cta: { mode: 'buy', href: '' },
        });
      } else {
        assert.deepEqual(offer, {
          buyable: false,
          kind: product.kind,
          subscription: null,
          cta: { mode: 'contact', href: 'https://example.invalid/avtale' },
        });
      }
    }
  }
  assert.equal(planOffer(product).buyable, false);
  assert.equal(planOffer(product, {}).subscription, null);
});

test('planOffer gives a contact cta with the safe ctaUrl, else the contact href, when not buyable', () => {
  const withUrl = normalizeProduct({
    id: 'a',
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 100,
    plan: { interval: 'year', ctaMode: 'contact', ctaUrl: 'https://example.invalid/avtale' },
  });
  assert.deepEqual(planOffer(withUrl, { subscriptions: true, checkout: true, contactHref: 'https://example.invalid/fallback' }), {
    buyable: false,
    kind: withUrl.kind,
    subscription: null,
    cta: { mode: 'contact', href: 'https://example.invalid/avtale' },
  });
  const dropped = normalizeProduct({
    id: 'b',
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 100,
    plan: { interval: 'month', ctaMode: 'buy', ctaUrl: 'javascript:alert(1)' },
  });
  const off = planOffer(dropped, { subscriptions: false, checkout: false, contactHref: 'https://example.invalid/kontakt' });
  assert.equal(off.buyable, false);
  assert.equal(off.cta.mode, 'contact');
  assert.equal(off.cta.href, 'https://example.invalid/kontakt');
  assert.equal(planOffer(dropped, { subscriptions: 1, checkout: 'true', contactHref: 'https://example.invalid/kontakt' }).buyable, false);
  const blank = normalizeProduct({
    id: 'c',
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 100,
    plan: { ctaMode: 'contact', ctaUrl: '' },
  });
  assert.equal(planOffer(blank, { subscriptions: true, checkout: true }).cta.href, '');
  assert.equal(planOffer(blank, { subscriptions: true, checkout: true, contactHref: 'javascript:alert(1)' }).cta.href, '');
  assert.equal(planOffer(blank, { contactHref: 'https://example.invalid/hei' }).cta.href, 'https://example.invalid/hei');
  const none = normalizeProduct({ id: 'd', name: 'Stol', price: 10 });
  assert.equal(planOffer(none, { subscriptions: true, checkout: true }), null);
  assert.deepEqual(planIncludedItems(none), []);
  assert.equal(renderPlanIncludedHtml(none), '');
});

test('renderPlanIncludedHtml escapes feature text and carries a hidden marker word in nb and en', () => {
  const clean = normalizeProduct({
    id: 'p',
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 100,
    plan: { ctaMode: 'contact', interval: 'month', features: [{ text: 'Kalender', included: true }, { text: 'Rådgiver', included: false }] },
  });
  assert.equal(renderPlanIncludedHtml(clean), '<ul class="cms-plan-features"><li data-included="true"><span class="cms-visually-hidden">Inkludert</span> Kalender</li><li data-included="false"><span class="cms-visually-hidden">Ikke inkludert</span> Rådgiver</li></ul>');
  assert.equal(renderPlanIncludedHtml(clean, { lang: 'en' }), '<ul class="cms-plan-features"><li data-included="true"><span class="cms-visually-hidden">Included</span> Kalender</li><li data-included="false"><span class="cms-visually-hidden">Not included</span> Rådgiver</li></ul>');
  assert.equal(renderPlanIncludedHtml(clean, { lang: 'de' }), renderPlanIncludedHtml(clean, { lang: 'nb' }));
  const host = normalizeProduct({ id: 'h', name: 'Nordlys Kontor', productType: 'tiers', price: 100, plan: { ctaMode: 'contact', interval: 'month', features: [{ text: 'Kalender', included: true }] } });
  host.plan.features = [
    { text: '<img src=x onerror=alert(1)>', included: true },
    { text: '"><script>', included: false },
  ];
  const nb = renderPlanIncludedHtml(host, { lang: 'nb' });
  const en = renderPlanIncludedHtml(host, { lang: 'en' });
  assert.equal(nb.includes('<img'), false);
  assert.equal(nb.includes('<script'), false);
  assert.equal(en.includes('<img'), false);
  assert.equal(en.includes('<script'), false);
  assert.match(nb, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(nb, /&quot;&gt;&lt;script&gt;/);
  assert.match(nb, /<span class="cms-visually-hidden">Inkludert<\/span>/);
  assert.match(nb, /<span class="cms-visually-hidden">Ikke inkludert<\/span>/);
  assert.match(en, /<span class="cms-visually-hidden">Included<\/span>/);
  assert.match(en, /<span class="cms-visually-hidden">Not included<\/span>/);
  assert.equal(en.includes('Inkludert'), false);
  assert.match(renderPlanIncludedHtml(host, { lang: 'sv' }), /Ikke inkludert/);
  const empty = normalizeProduct({ id: 'e', name: 'Tom', price: 1, productType: 'tiers', plan: { ctaMode: 'contact', features: [] } });
  assert.equal(renderPlanIncludedHtml(empty), '');
  assert.deepEqual(planIncludedItems(clean), [
    { text: 'Kalender', included: true, marker: 'included' },
    { text: 'Rådgiver', included: false, marker: 'not-included' },
  ]);
});

test('priceCart refuses a buy-mode plan product unless allowPlans is true, then prices it as a subscription with the plan interval and trial', () => {
  const product = normalizeProduct({
    id: 'saas',
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 490,
    kind: 'service',
    subscription: { interval: 'week', intervalCount: 4, trialDays: 3 },
    plan: { interval: 'year', ctaMode: 'buy', trialDays: 14, features: [{ text: 'Kalender', included: true }] },
  });
  assert.equal(product.kind, 'service');
  assert.deepEqual(product.subscription, { interval: 'year', intervalCount: 1, trialDays: 14 });
  assert.equal(product.plan.trialDays, 14);
  for (const extra of [{}, { allowPlans: false }, { allowPlans: undefined }, { allowPlans: 'true' }, { allowPlans: 1 }]) {
    const refused = priceOf(product, { productId: 'saas', quantity: 1 }, extra);
    assert.equal(refused.ok, false);
    assert.equal(refused.lines.length, 0);
    assert.equal(refused.errors[0].message, 'Nordlys Kontor kan ikke kjøpes nå.');
  }
  assert.equal(isBuyable(product), false);
  assert.equal(isBuyable(product, { allowPlans: false }), false);
  assert.equal(isBuyable(product, { allowPlans: 'true' }), false);
  assert.equal(isBuyable(product, { allowPlans: true }), true);
  const priced = priceOf(product, { productId: 'saas', quantity: 1 }, { allowPlans: true });
  assert.equal(priced.ok, true);
  assert.equal(priced.lines[0].kind, 'subscription');
  assert.deepEqual(priced.lines[0].recurring, { interval: 'year', intervalCount: 1, trialDays: 14 });
  assert.equal(priced.lines[0].unitGrossMinor, 49000);
  assert.equal(priced.lines[0].lineGrossMinor, 49000);
  assert.equal(priced.trialDays, 14);
  assert.equal(priced.amountDueMinor, 0);
  assert.equal(priced.mode, 'subscription');
  assert.deepEqual(priced.recurringLines, [{ name: 'Nordlys Kontor', unitAmount: 49000, quantity: 1, interval: 'year', intervalCount: 1 }]);
});

test('money never changes for products without a plan', () => {
  const products = unchangedProducts();
  assert.equal(Object.keys(products).length >= 6, true);
  for (const key of Object.keys(products)) {
    const product = products[key];
    const item = UNCHANGED_ITEMS[key];
    const plain = priceOf(product, item);
    const off = priceOf(product, item, { allowPlans: false });
    const on = priceOf(product, item, { allowPlans: true });
    assert.deepEqual(plain, UNCHANGED[key], key);
    assert.deepEqual(off, UNCHANGED[key], key);
    assert.deepEqual(on, UNCHANGED[key], key);
    assert.equal(JSON.stringify(plain), JSON.stringify(UNCHANGED[key]), key);
    const pub = publicProduct(product);
    assert.equal(Object.hasOwn(pub, 'includedItems'), false, key);
    assert.equal(JSON.stringify(pub).includes('includedItems'), false, key);
    assert.equal(pub.plan, null, key);
  }
  assert.deepEqual(publicProduct(products.subscription).subscription, { interval: 'month', intervalCount: 1, trialDays: 0 });
  for (const key of ['physical', 'digital', 'giftcard', 'variant', 'sale']) {
    assert.equal(publicProduct(products[key]).subscription, undefined, key);
  }
});

test('a contact plan has no price and is never buyable even with allowPlans true', () => {
  const product = normalizeProduct({
    id: 'ask',
    name: 'Skreddersydd avtale',
    productType: 'tiers',
    price: 1200,
    plan: { interval: 'month', ctaMode: 'contact', ctaUrl: 'https://example.invalid/avtale' },
  });
  assert.equal(variantPricing(product, findVariant(product), NOW).price, null);
  assert.equal(isBuyable(product), false);
  assert.equal(isBuyable(product, { allowPlans: true }), false);
  assert.equal(isBuyable(product, { allowPreorder: true, allowPlans: true }), false);
  const priced = priceOf(product, { productId: 'ask', quantity: 1 }, { allowPlans: true });
  assert.equal(priced.ok, false);
  assert.equal(priced.lines.length, 0);
  assert.equal(priced.errors[0].message, 'Skreddersydd avtale kan ikke kjøpes nå.');
  const offer = planOffer(product, { subscriptions: true, checkout: true, contactHref: 'https://example.invalid/fallback' });
  assert.equal(offer.buyable, false);
  assert.equal(offer.subscription, null);
  assert.deepEqual(offer.cta, { mode: 'contact', href: 'https://example.invalid/avtale' });
});

test('the public payload carries plan and includedItems only for plan products', () => {
  const tier = normalizeProduct({
    id: 'tier',
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 490,
    plan: {
      interval: 'month',
      highlight: true,
      badge: 'Anbefalt',
      ctaMode: 'buy',
      features: [{ text: 'Felles kalender', included: true }, { text: 'Egen rådgiver', included: false }],
    },
  });
  const pub = publicProduct(tier);
  assert.equal(pub.plan.interval, 'month');
  assert.equal(pub.plan.ctaMode, 'buy');
  assert.equal(pub.plan.highlight, true);
  assert.equal(pub.plan.badge, 'Anbefalt');
  assert.deepEqual(pub.includedItems, [
    { text: 'Felles kalender', included: true, marker: 'included' },
    { text: 'Egen rådgiver', included: false, marker: 'not-included' },
  ]);
  const chair = publicProduct(normalizeProduct({ id: 'chair', name: 'Kontorstol', price: 250 }));
  assert.equal(chair.plan, null);
  assert.equal(Object.hasOwn(chair, 'includedItems'), false);
  assert.equal(JSON.stringify(chair).includes('includedItems'), false);
});

test('a plan with 14 trial days and a year interval shows both on the public subscription and in the charge', () => {
  const product = normalizeProduct({
    id: 'saas',
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 490,
    subscription: { interval: 'week', intervalCount: 4, trialDays: 3 },
    plan: { interval: 'year', ctaMode: 'buy', trialDays: 14 },
  });
  assert.equal(product.kind, 'service');
  const shown = { interval: 'year', intervalCount: 1, trialDays: 14 };
  const pub = publicProduct(product);
  assert.deepEqual(pub.subscription, shown);
  const priced = priceOf(product, { productId: 'saas', quantity: 1 }, { allowPlans: true });
  assert.equal(priced.ok, true);
  assert.deepEqual(priced.lines[0].recurring, pub.subscription);
  assert.equal(priced.trialDays, pub.subscription.trialDays);
  assert.equal(priced.lines[0].recurring.interval, 'year');
  const page = productPage({ product, settings: settings(), siteName: 'Nordlys', cartCount: 0, providers: [{ id: 'card' }] });
  const fragment = productFragment({ product, settings: settings(), shopMode: 'sell', providers: [{ id: 'card' }] });
  for (const html of [page, fragment]) {
    assert.match(html, /14 dager gratis prøveperiode/);
    assert.match(html, /\/ år/);
    assert.equal(html.includes('/ uke'), false);
    assert.equal(html.includes('3 dager'), false);
  }
});

test('a buy plan is priced only for a subscription or a service, and the quantity stays 1', () => {
  const plan = { interval: 'month', ctaMode: 'buy', trialDays: 7 };
  const stored = (kind) => normalizeProduct({
    id: kind,
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 100,
    kind,
    digitalFiles: kind === 'digital' ? [{ id: 'file', name: 'handbok.pdf', file: 'handbok.pdf' }] : undefined,
    giftcard: kind === 'giftcard' ? { amounts: [500] } : undefined,
    plan,
  });
  for (const kind of ['physical', 'digital', 'giftcard', 'booking']) {
    const product = stored(kind);
    const item = { productId: product.id, quantity: 3 };
    if (kind === 'giftcard') item.giftcard = { amount: 500, recipientName: 'Kari Nord', recipientEmail: 'kari@example.invalid' };
    if (kind === 'booking') item.booking = { start: '2026-10-20T10:00:00.000Z', staffId: '' };
    const priced = priceOf(product, item, { allowPlans: true });
    assert.equal(priced.ok, false, kind);
    assert.equal(priced.lines.length, 0, kind);
    assert.equal(priced.errors[0].message, 'Nordlys Kontor kan ikke kjøpes nå.', kind);
    assert.equal(priced.mode, 'payment', kind);
    assert.equal(priced.requiresStripe, false, kind);
  }
  for (const kind of ['subscription', 'service']) {
    const product = stored(kind);
    const priced = priceOf(product, { productId: product.id, quantity: 4 }, { allowPlans: true });
    assert.equal(priced.ok, true, kind);
    assert.equal(priced.lines[0].kind, 'subscription', kind);
    assert.equal(priced.lines[0].quantity, 1, kind);
    assert.equal(priced.lines[0].giftcard, null, kind);
    assert.equal(priced.lines[0].booking, null, kind);
    assert.equal(priced.lines[0].digital, false, kind);
    assert.equal(priced.lines[0].requiresShipping, false, kind);
    assert.deepEqual(priced.lines[0].recurring, { interval: 'month', intervalCount: 1, trialDays: 7 }, kind);
  }
  const service = stored('service');
  const merged = priceCart({
    items: [
      { productId: service.id, quantity: 2 },
      { productId: service.id, quantity: 3 },
    ],
    settings: settings(),
    getProduct: () => service,
    now: NOW,
    methodId: 'pickup',
    allowPlans: true,
  });
  assert.equal(merged.ok, true);
  assert.equal(merged.lines.length, 1);
  assert.equal(merged.lines[0].quantity, 1);
  const blankKind = {
    id: 'blank',
    name: 'Nordlys Kontor',
    price: 100,
    kind: '',
    plan: { interval: 'month', ctaMode: 'buy', trialDays: 7 },
  };
  const open = priceOf(blankKind, { productId: 'blank', quantity: 5 }, { allowPlans: true });
  assert.equal(open.ok, true);
  assert.equal(open.lines[0].kind, 'subscription');
  assert.equal(open.lines[0].quantity, 1);
  assert.deepEqual(open.lines[0].recurring, { interval: 'month', intervalCount: 1, trialDays: 7 });
});

test('isBuyable is false for a physical, digital, giftcard or booking product that carries a buy plan', () => {
  const plan = { interval: 'month', ctaMode: 'buy', trialDays: 7 };
  const stored = (kind) => normalizeProduct({
    id: kind,
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 100,
    kind,
    digitalFiles: kind === 'digital' ? [{ id: 'file', name: 'handbok.pdf', file: 'handbok.pdf' }] : undefined,
    giftcard: kind === 'giftcard' ? { amounts: [500] } : undefined,
    plan,
  });
  for (const kind of ['physical', 'digital', 'giftcard', 'booking']) {
    const product = stored(kind);
    assert.equal(product.kind, kind);
    assert.equal(isBuyable(product, { allowPlans: true }), false, kind);
    const item = { productId: product.id, quantity: 3 };
    if (kind === 'giftcard') item.giftcard = { amount: 500, recipientName: 'Kari Nord', recipientEmail: 'kari@example.invalid' };
    if (kind === 'booking') item.booking = { start: '2026-10-20T10:00:00.000Z', staffId: '' };
    const priced = priceOf(product, item, { allowPlans: true });
    const cart = priceCart({
      items: [item],
      settings: settings(),
      getProduct: () => product,
      now: NOW,
      methodId: 'pickup',
      allowPlans: true,
    });
    assert.equal(priced.ok, false, kind);
    assert.equal(cart.ok, false, kind);
    assert.equal(priced.lines.length, 0, kind);
    assert.equal(cart.lines.length, 0, kind);
    assert.equal(priced.errors[0].message, 'Nordlys Kontor kan ikke kjøpes nå.', kind);
    assert.equal(cart.errors[0].message, priced.errors[0].message, kind);
  }
});

test('isBuyable stays true for a subscription, a service and an unset kind with a valid buy plan', () => {
  const plan = { interval: 'month', ctaMode: 'buy', trialDays: 7 };
  const stored = (kind) => normalizeProduct({
    id: kind,
    name: 'Nordlys Kontor',
    productType: 'tiers',
    price: 100,
    kind,
    digitalFiles: kind === 'digital' ? [{ id: 'file', name: 'handbok.pdf', file: 'handbok.pdf' }] : undefined,
    giftcard: kind === 'giftcard' ? { amounts: [500] } : undefined,
    plan,
  });
  for (const kind of ['subscription', 'service']) {
    const product = stored(kind);
    assert.equal(product.kind, kind);
    assert.equal(isBuyable(product, { allowPlans: true }), true, kind);
    assert.equal(isBuyable(product), false, kind);
  }
  const blank = normalizeProduct({ id: 'blank', name: 'Nordlys Kontor', price: 100, plan: { interval: 'month', ctaMode: 'buy', trialDays: 7 } });
  assert.equal(blank.kind, 'service');
  assert.equal(isBuyable(blank, { allowPlans: true }), true);
  assert.equal(isBuyable(blank), false);
  // normalizeProduct never stores an empty kind, so the empty stored kind is checked on a raw object.
  const rawEmptyKind = { id: 'raw-blank', name: 'Nordlys Kontor', price: 100, kind: '', plan: { interval: 'month', ctaMode: 'buy', trialDays: 7 } };
  assert.equal(isBuyable(rawEmptyKind, { allowPlans: true }), true);
  assert.equal(isBuyable(rawEmptyKind), false);
  assert.notEqual(subscriptionTerms(rawEmptyKind), null);
});

test('subscriptionTerms and isBuyable accept the same stored kinds', () => {
  const plan = { interval: 'month', ctaMode: 'buy', trialDays: 7 };
  const offered = new Set(['subscription', 'service']);
  // An empty stored kind is left out: normalizeProduct never stores one (see the test above).
  for (const kind of ['subscription', 'service', 'physical', 'digital', 'giftcard', 'booking']) {
    const product = normalizeProduct({
      id: kind,
      name: 'Nordlys Kontor',
      productType: 'tiers',
      price: 100,
      kind,
      digitalFiles: kind === 'digital' ? [{ id: 'file', name: 'handbok.pdf', file: 'handbok.pdf' }] : undefined,
      giftcard: kind === 'giftcard' ? { amounts: [500] } : undefined,
      plan,
    });
    assert.equal(product.kind, kind);
    const terms = subscriptionTerms(product);
    assert.equal(terms !== null, offered.has(kind), kind);
    assert.equal(isBuyable(product, { allowPlans: true }), terms !== null, kind);
  }
});

test('a plain physical product without a plan is still buyable', () => {
  const product = normalizeProduct({ id: 'shelf', name: 'Lagerhylle', price: 100, kind: 'physical', stockQty: 4 });
  assert.equal(product.plan, null);
  assert.equal(product.kind, 'physical');
  assert.equal(product.price, 100);
  assert.equal(product.stockQty, 4);
  assert.equal(isBuyable(product), true);
  assert.equal(isBuyable(product, { allowPlans: false }), true);
  assert.equal(isBuyable(product, { allowPlans: true }), true);
});

test('a buy plan with no month or year interval is never buyable, even when allowPlans is true', () => {
  for (const interval of [undefined, '', 'week', 'day']) {
    const loose = {
      id: 'loose',
      name: 'Nordlys Kontor',
      price: 490,
      kind: 'service',
      plan: { ctaMode: 'buy', ...(interval === undefined ? {} : { interval }) },
    };
    assert.equal(isBuyable(loose, { allowPlans: true }), false, String(interval));
    assert.equal(isBuyable(loose), false, String(interval));
    const priced = priceOf(loose, { productId: 'loose', quantity: 1 }, { allowPlans: true });
    assert.equal(priced.ok, false, String(interval));
    assert.equal(priced.lines.length, 0, String(interval));
    assert.equal(priced.errors[0].message, 'Nordlys Kontor kan ikke kjøpes nå.', String(interval));
  }
  const offered = {
    id: 'offered',
    name: 'Nordlys Kontor',
    price: 200,
    kind: 'service',
    plan: { ctaMode: 'buy', interval: 'month', trialDays: 14 },
  };
  assert.equal(isBuyable(offered, { allowPlans: true }), true);
  assert.equal(isBuyable(offered), false);
  assert.equal(isBuyable(offered, { allowPlans: 'true' }), false);
});

test('a service with a buy plan is shown as the subscription it is charged as', () => {
  const plan = { interval: 'year', ctaMode: 'buy', trialDays: 14 };
  const product = normalizeProduct({ id: 'svc', name: 'Nordlys Kontor', productType: 'tiers', price: 490, kind: 'service', plan });
  assert.equal(product.kind, 'service');
  assert.equal(isSubscription(product), true);
  const priced = priceOf(product, { productId: 'svc', quantity: 1 }, { allowPlans: true });
  assert.equal(priced.ok, true);
  const charged = { interval: 'year', intervalCount: 1, trialDays: 14 };
  assert.deepEqual(priced.lines[0].recurring, charged);
  assert.deepEqual(publicProduct(product).subscription, charged);
  const page = productPage({ product, settings: settings(), siteName: 'Nordlys', cartCount: 0, providers: [{ id: 'card' }] });
  const fragment = productFragment({ product, settings: settings(), shopMode: 'sell', providers: [{ id: 'card' }] });
  for (const html of [page, fragment]) {
    assert.match(html, /14 dager gratis prøveperiode/);
    assert.match(html, /\/ år/);
  }
  // A product with no stored kind is stored as a service and behaves the same way.
  const unkinded = normalizeProduct({ id: 'n', name: 'N', productType: 'tiers', price: 1, plan });
  assert.equal(unkinded.kind, 'service');
  assert.equal(isSubscription(unkinded), true);
  assert.equal(normalizeProduct({ id: 'n2', name: 'N', price: 1, kind: 'nonsense', plan }).kind, 'service');
  // Without a buy plan, or with a contact plan, a service stays a service and shows no recurring price.
  for (const loose of [
    { id: 'a', name: 'A', productType: 'tiers', price: 1, kind: 'service' },
    { id: 'b', name: 'B', productType: 'tiers', price: 1, kind: 'service', plan: { interval: 'year', ctaMode: 'contact' } },
    { id: 'c', name: 'C', productType: 'tiers', price: 1, kind: 'service', plan: { interval: 'week', ctaMode: 'buy' } },
  ]) {
    const stored = normalizeProduct(loose);
    assert.equal(stored.kind, 'service', loose.id);
    assert.equal(publicProduct(stored).subscription, undefined, loose.id);
  }
  // Other kinds keep their own kind, so a buy plan on them is still refused.
  for (const kind of ['physical', 'digital', 'giftcard', 'booking']) {
    assert.equal(normalizeProduct({ id: kind, name: 'X', productType: 'tiers', price: 1, kind, plan }).kind, kind);
  }
});

test('a trial given as a digit-only string too long to be finite is the maximum', () => {
  assert.equal(clampTrialDays('9'.repeat(400)), 730);
  assert.equal(clampTrialDays('731'), 730);
  assert.equal(clampTrialDays('14'), 14);
  assert.equal(clampTrialDays('0'), 0);
  assert.equal(clampTrialDays('-5'), 0);
  assert.equal(clampTrialDays('1e3'), 0);
  assert.equal(clampTrialDays(Infinity), 730);
  assert.equal(clampTrialDays(Number('1e999')), 730);
  assert.equal(clampTrialDays(-Infinity), 0);
  assert.equal(clampTrialDays(NaN), 0);
  const product = normalizeProduct({ id: 'long', name: 'Nordlys Kontor', productType: 'tiers', price: 100, plan: { interval: 'month', ctaMode: 'buy', trialDays: '9'.repeat(400) } });
  assert.equal(product.subscription.trialDays, 730);
  assert.equal(planOffer(product, { subscriptions: true, checkout: true }).subscription.trialDays, 730);
});

test('removing a plan never leaves a recurring or buyable subscription behind, and a plan still shows and charges recurring', () => {
  const plan = { interval: 'year', ctaMode: 'buy', trialDays: 14 };
  const withPlan = normalizeProduct({ id: 'svc', name: 'Nordlys Kontor', productType: 'tiers', price: 490, kind: 'service', plan });
  assert.equal(isSubscription(withPlan), true);
  assert.deepEqual(publicProduct(withPlan).subscription, { interval: 'year', intervalCount: 1, trialDays: 14 });
  assert.equal(isBuyable(withPlan, { allowPlans: true }), true);
  assert.equal(isBuyable(withPlan), false);
  // The owner removes the plan: the stored record is normalized again with the plan gone.
  for (const removed of [{ plan: null }, { plan: undefined }, { plan: { interval: 'year', ctaMode: 'contact' } }, { plan: { interval: 'week', ctaMode: 'buy' } }]) {
    const after = normalizeProduct({ ...withPlan, ...removed });
    assert.equal(after.kind, 'service');
    assert.equal(isSubscription(after), false);
    assert.equal(publicProduct(after).subscription, undefined);
    const priced = priceOf(after, { productId: 'svc', quantity: 1 }, { allowPlans: true });
    assert.notEqual(priced.mode, 'subscription');
    for (const lineItem of priced.lines) assert.equal(lineItem.recurring, null);
    assert.equal(priced.recurringLines.length, 0);
    const page = productPage({ product: after, settings: settings(), siteName: 'Nordlys', cartCount: 0, providers: [{ id: 'card' }] });
    const fragment = productFragment({ product: after, settings: settings(), shopMode: 'sell', providers: [{ id: 'card' }] });
    for (const html of [page, fragment]) {
      assert.equal(html.includes('/ år'), false);
      assert.equal(html.includes('gratis prøveperiode'), false);
    }
  }
  // A product with no stored kind and a plan is stored as a service, so removing the plan leaves a one-time product too.
  const unkinded = normalizeProduct({ id: 'u', name: 'U', productType: 'tiers', price: 1, plan });
  assert.equal(isSubscription(normalizeProduct({ ...unkinded, plan: null })), false);
  // A subscription the owner chose is still a subscription without a plan.
  const chosen = normalizeProduct({ id: 'c', name: 'Kasse', price: 299, kind: 'subscription', subscription: { interval: 'month', intervalCount: 1 } });
  assert.equal(isSubscription(chosen), true);
  assert.equal(isSubscription(normalizeProduct({ ...chosen, plan: null })), true);
  // With a plan it still shows and charges recurring, on the page, the fragment and the charge.
  const page = productPage({ product: withPlan, settings: settings(), siteName: 'Nordlys', cartCount: 0, providers: [{ id: 'card' }] });
  const fragment = productFragment({ product: withPlan, settings: settings(), shopMode: 'sell', providers: [{ id: 'card' }] });
  for (const html of [page, fragment]) {
    assert.match(html, /\/ år/);
    assert.match(html, /14 dager gratis prøveperiode/);
  }
  const priced = priceOf(withPlan, { productId: 'svc', quantity: 1 }, { allowPlans: true });
  assert.deepEqual(priced.lines[0].recurring, publicProduct(withPlan).subscription);
  assert.equal(priced.mode, 'subscription');
});
