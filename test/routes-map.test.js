import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { ROUTE_KEYS } from '../server/capabilities.js';
import { normalizeSiteSeed } from '../server/site-seed.js';
import createCmsRoutes from '../server/routes.js';
import {
  ACTIVE_ROUTE_LANGUAGES,
  DEFAULT_ROUTES,
  LEGACY_ALIASES,
  ROUTE_KEY_HANDLERS,
  ROUTE_LANGUAGES,
  aliasRedirect,
  buildPath,
  computeSiteRoutes,
  defaultRoutes,
  isRoutePath,
  listContentRoutes,
  matchRoute,
  normalizeRouteLanguage,
  resolveRoutes,
  routeLanguage,
} from '../server/routes-map.js';

const EXPECTED = {
  nb: {
    productIndex: '/produkter',
    product: '/produkter/:slug',
    productCategory: '/produkter/kategori/:slug',
    blogIndex: '/blogg',
    blogPost: '/blogg/:slug',
    cart: '/handlekurv',
    checkout: '/kasse',
    orderConfirmation: '/kasse/bekreftelse',
    account: '/min-side',
    booking: '/bestill-time',
    legalTerms: '/salgsbetingelser',
    legalPrivacy: '/personvern',
    legalCookies: '/informasjonskapsler',
    partners: '/partnere',
    blogCategory: '/blogg/kategori/:slug',
  },
  en: {
    productIndex: '/products',
    product: '/products/:slug',
    productCategory: '/products/category/:slug',
    blogIndex: '/blog',
    blogPost: '/blog/:slug',
    cart: '/cart',
    checkout: '/checkout',
    orderConfirmation: '/checkout/confirmation',
    account: '/account',
    booking: '/book',
    legalTerms: '/terms',
    legalPrivacy: '/privacy',
    legalCookies: '/cookies',
    partners: '/partners',
    blogCategory: '/blog/category/:slug',
  },
  sv: {
    productIndex: '/produkter',
    product: '/produkter/:slug',
    productCategory: '/produkter/kategori/:slug',
    blogIndex: '/blogg',
    blogPost: '/blogg/:slug',
    cart: '/varukorg',
    checkout: '/kassa',
    orderConfirmation: '/kassa/bekraftelse',
    account: '/mina-sidor',
    booking: '/boka',
    legalTerms: '/kopvillkor',
    legalPrivacy: '/integritetspolicy',
    legalCookies: '/cookies',
    partners: '/partner',
    blogCategory: '/blogg/kategori/:slug',
  },
  da: {
    productIndex: '/produkter',
    product: '/produkter/:slug',
    productCategory: '/produkter/kategori/:slug',
    blogIndex: '/blog',
    blogPost: '/blog/:slug',
    cart: '/kurv',
    checkout: '/kasse',
    orderConfirmation: '/kasse/bekraeftelse',
    account: '/min-konto',
    booking: '/book-tid',
    legalTerms: '/handelsbetingelser',
    legalPrivacy: '/privatlivspolitik',
    legalCookies: '/cookies',
    partners: '/partnere',
    blogCategory: '/blog/kategori/:slug',
  },
  de: {
    productIndex: '/produkte',
    product: '/produkte/:slug',
    productCategory: '/produkte/kategorie/:slug',
    blogIndex: '/blog',
    blogPost: '/blog/:slug',
    cart: '/warenkorb',
    checkout: '/kasse',
    orderConfirmation: '/kasse/bestaetigung',
    account: '/konto',
    booking: '/termin',
    legalTerms: '/agb',
    legalPrivacy: '/datenschutz',
    legalCookies: '/cookies',
    partners: '/partner',
    blogCategory: '/blog/kategorie/:slug',
  },
};

const REGISTRY = JSON.parse(readFileSync(new URL('./fixtures/contract-v2-requests.json', import.meta.url), 'utf8')).rows;

function nbRoutes(extra = {}) {
  return resolveRoutes({ version: 2, site: { language: 'nb' }, routes: extra });
}

test('language columns, normalization and gating', () => {
  assert.deepEqual([...ROUTE_LANGUAGES], ['nb', 'en', 'sv', 'da', 'de']);
  assert.deepEqual([...ACTIVE_ROUTE_LANGUAGES], ['nb', 'en']);
  assert.equal(Object.isFrozen(ROUTE_LANGUAGES), true);
  assert.equal(Object.isFrozen(ACTIVE_ROUTE_LANGUAGES), true);
  assert.equal(Object.isFrozen(DEFAULT_ROUTES), true);
  for (const lang of ROUTE_LANGUAGES) {
    assert.equal(Object.isFrozen(DEFAULT_ROUTES[lang]), true);
    assert.deepEqual(DEFAULT_ROUTES[lang], EXPECTED[lang]);
  }
  assert.equal(DEFAULT_ROUTES.nb.notFound, undefined);
  for (const tag of ['nb', 'nn', 'no', 'nb-NO', 'NN_no', 'nn-NO', 'no-NO']) {
    assert.equal(normalizeRouteLanguage(tag), 'nb', tag);
    assert.equal(routeLanguage(tag), 'nb', tag);
  }
  assert.equal(normalizeRouteLanguage('en'), 'en');
  assert.equal(normalizeRouteLanguage('en-GB'), 'en');
  assert.equal(normalizeRouteLanguage('  EN  '), 'en');
  assert.equal(routeLanguage('en'), 'en');
  assert.equal(routeLanguage('en-GB'), 'en');
  for (const tag of ['sv', 'da', 'de', 'de-AT', 'SV']) {
    assert.equal(normalizeRouteLanguage(tag), tag.toLowerCase().slice(0, 2) === 'de' ? 'de' : tag.toLowerCase().slice(0, 2));
    assert.equal(routeLanguage(tag), 'en', tag);
  }
  assert.equal(normalizeRouteLanguage(''), null);
  assert.equal(normalizeRouteLanguage(undefined), null);
  assert.equal(normalizeRouteLanguage('fr'), null);
  assert.equal(routeLanguage(''), 'nb');
  assert.equal(routeLanguage(undefined), 'nb');
  assert.equal(routeLanguage('   '), 'nb');
  assert.equal(routeLanguage('fr'), 'en');
  const hasStrings = (lang) => ['nb', 'en', 'sv'].includes(lang);
  assert.equal(routeLanguage('sv', { hasStrings }), 'sv');
  assert.equal(routeLanguage('da', { hasStrings }), 'en');
  assert.equal(routeLanguage('fr', { hasStrings: () => true }), 'en');
  assert.equal(routeLanguage('sv', { hasStrings: () => false }), 'en');
  const copy = defaultRoutes('nb');
  copy.cart = '/x';
  assert.equal(DEFAULT_ROUTES.nb.cart, '/handlekurv');
  assert.notEqual(copy, DEFAULT_ROUTES.nb);
  assert.deepEqual(defaultRoutes('sv'), { ...DEFAULT_ROUTES.en });
  assert.deepEqual(defaultRoutes('sv', { hasStrings }), { ...DEFAULT_ROUTES.sv });
  assert.deepEqual(defaultRoutes(''), { ...DEFAULT_ROUTES.nb });
});

test('isRoutePath accepts a site path and rejects reserved or broken ones', () => {
  for (const value of ['/', '/a', '/produkter/:slug', '/admin-page', '/apples', '/a/b..', `/${'a'.repeat(199)}`])
    assert.equal(isRoutePath(value), true, value);
  for (const value of ['', 'a', '//x', '/a b', ' /a', '/a ', '/a\n', '/a?b', '/a#b', '/a\\b', '/a<b', '/a>b', '/a"b', "/a'b", '/a`b', '/a/../b', `/${'a'.repeat(200)}`, '/api', '/api/x', '/API/x', '/admin', '/admin/x', '/Admin', null, 1, undefined, {}])
    assert.equal(isRoutePath(value), false, String(value));
  assert.equal(isRoutePath(`/${'a'.repeat(299)}`, 300), true);
  assert.equal(isRoutePath(`/${'a'.repeat(300)}`, 300), false);
  assert.equal(isRoutePath('/api/x', 300), false);
});

test('alias paths keep the length the seed reader keeps', () => {
  for (const length of [200, 201, 250, 300, 301]) {
    const route = `/${'a'.repeat(length - 1)}`;
    const raw = { version: 2, site: { language: 'nb', name: 'Example' }, routes: { aliases: { [route]: 'cart' } } };
    const normalized = normalizeSiteSeed(raw);
    assert.equal(normalized.version, 2);
    assert.deepEqual(resolveRoutes(normalized).aliases, normalized.routes.aliases);
  }
  const long = `/${'k'.repeat(220)}`;
  const made = computeSiteRoutes({
    language: 'nb',
    funnel: { cart: { mode: 'synthesize' } },
    pages: [{ route: long, kind: 'cart' }],
  });
  assert.equal(made.routes.aliases[long], 'cart');
  assert.equal(made.collisions.some((row) => row.reason === 'reserved'), false);
});

test('resolveRoutes keeps version 2 overrides and ignores a version 1 seed', () => {
  assert.equal(resolveRoutes({ version: 1, routes: { cart: '/x' } }), null);
  assert.equal(resolveRoutes({ version: 2, site: { language: 'nb' } }), null);
  assert.equal(resolveRoutes({ version: 2, routes: null }), null);
  assert.equal(resolveRoutes({ version: 2, routes: [] }), null);
  assert.equal(resolveRoutes(null), null);
  const seed = {
    version: 2,
    site: { language: 'nb' },
    routes: {
      cart: '/sekk',
      product: '//x',
      blogIndex: '/a b',
      checkout: '/api/x',
      extra: '/nope',
      notFound: '/fant-ikke',
      aliases: { '/old': 'cart', '/api/no': 'cart', '/bad': 'nope', '/kurven': 'cart' },
    },
  };
  const before = JSON.parse(JSON.stringify(seed));
  const resolved = resolveRoutes(seed);
  assert.deepEqual(seed, before);
  assert.equal(resolved.cart, '/sekk');
  assert.equal(resolved.product, '/produkter/:slug');
  assert.equal(resolved.blogIndex, '/blogg');
  assert.equal(resolved.checkout, '/kasse');
  assert.equal(resolved.extra, undefined);
  assert.equal(resolved.notFound, '/fant-ikke');
  assert.deepEqual(resolved.aliases, { '/old': 'cart', '/kurven': 'cart' });
  assert.equal(resolveRoutes({ version: 2, site: { language: 'sv' }, routes: {} }).cart, '/cart');
  assert.equal(resolveRoutes({ version: 2, site: { language: 'sv' }, routes: {} }, { hasStrings: (lang) => ['nb', 'en', 'sv'].includes(lang) }).cart, '/varukorg');
  assert.equal(resolveRoutes({ version: 2, routes: { cart: '/sekk' } }).cart, '/sekk');
  assert.deepEqual(resolveRoutes({ version: 2, routes: { aliases: 'no' } }).aliases, {});
});

test('computeSiteRoutes resolves kinds, funnel modes and collisions', () => {
  assert.equal(computeSiteRoutes({ language: 'nb', pages: [{ route: '/meny', kind: 'menu' }] }).routes.productIndex, '/meny');
  const won = computeSiteRoutes({
    language: 'nb',
    pages: [{ route: '/meny', kind: 'menu' }, { route: '/katalog', kind: 'product-index' }],
  });
  assert.equal(won.routes.productIndex, '/katalog');
  assert.equal(computeSiteRoutes({ language: 'nb', pages: [{ route: '/produkt/a', kind: 'product-page' }] }).routes.product, '/produkt/:slug');
  const content = computeSiteRoutes({
    language: 'nb',
    pages: [
      { route: '/nytt', kind: 'blog-index' },
      { route: '/nytt/post-a', kind: 'blog-post' },
      { route: '/kat/cups', kind: 'product-category' },
    ],
  });
  assert.equal(content.routes.blogIndex, '/nytt');
  assert.equal(content.routes.blogPost, '/nytt/:slug');
  assert.equal(content.routes.productCategory, '/kat/:slug');
  const bound = computeSiteRoutes({
    language: 'nb',
    funnel: { cart: { mode: 'bind', route: '/sekk' } },
    pages: [{ route: '/other', kind: 'cart' }],
  });
  assert.equal(bound.routes.cart, '/sekk');
  assert.deepEqual(bound.routes.aliases, {});
  assert.equal(computeSiteRoutes({
    language: 'nb',
    funnel: { checkout: { mode: 'bind' } },
    pages: [{ route: '/betaling', kind: 'checkout' }],
  }).routes.checkout, '/betaling');
  const synthesized = computeSiteRoutes({
    language: 'nb',
    funnel: { cart: { mode: 'synthesize' } },
    pages: [{ route: '/kurven', kind: 'cart' }],
  });
  assert.equal(synthesized.routes.cart, '/handlekurv');
  assert.deepEqual(synthesized.routes.aliases, { '/kurven': 'cart' });
  assert.equal('notFound' in synthesized.routes, false);
  const same = computeSiteRoutes({
    language: 'nb',
    funnel: { cart: { mode: 'synthesize' } },
    pages: [{ route: '/handlekurv', kind: 'cart' }],
  });
  assert.deepEqual(same.routes.aliases, {});
  const kept = computeSiteRoutes({
    language: 'nb',
    funnel: { cart: { mode: 'keep', route: '/sekk' } },
    pages: [{ route: '/kurven', kind: 'cart' }],
  });
  assert.equal(kept.routes.cart, '/handlekurv');
  assert.deepEqual(kept.routes.aliases, {});
  const root = computeSiteRoutes({ language: 'nb', pages: [{ route: '/mug', kind: 'product-page' }] });
  assert.equal(root.routes.product, '/produkter/:slug');
  assert.deepEqual(root.collisions, [{ key: 'product', path: '/mug', reason: 'root-detail' }]);
  const reserved = computeSiteRoutes({ language: 'nb', funnel: { cart: { mode: 'bind', route: '/admin/cart' } } });
  assert.equal(reserved.routes.cart, '/handlekurv');
  assert.deepEqual(reserved.collisions, [{ key: 'cart', path: '/admin/cart', reason: 'reserved' }]);
  const pages = [{ route: '/handlekurv', kind: 'about', title: 'About' }];
  const copy = JSON.parse(JSON.stringify(pages));
  const collided = computeSiteRoutes({ language: 'nb', pages });
  assert.deepEqual(pages, copy);
  assert.equal(collided.routes.cart, undefined);
  assert.deepEqual(collided.collisions, [{ key: 'cart', path: '/handlekurv', page: '/handlekurv', kind: 'about', reason: 'page' }]);
  const dropped = computeSiteRoutes({
    language: 'nb',
    funnel: { cart: { mode: 'synthesize' } },
    pages: [{ route: '/kurven', kind: 'cart' }, { route: '/kurven', kind: 'about' }],
  });
  assert.equal(dropped.routes.aliases['/kurven'], undefined);
  assert.ok(dropped.collisions.some((row) => row.reason === 'page' && row.path === '/kurven' && row.kind === 'about' && row.key === 'cart'));
  const badAlias = computeSiteRoutes({
    language: 'nb',
    funnel: { cart: { mode: 'synthesize' } },
    pages: [{ route: '/api/cart', kind: 'cart' }],
  });
  assert.deepEqual(badAlias.routes.aliases, {});
  assert.ok(badAlias.collisions.some((row) => row.reason === 'reserved' && row.path === '/api/cart'));
  assert.equal(computeSiteRoutes({ language: 'nb', pages: [{ kind: 'menu', route: '' }] }).routes.productIndex, '/produkter');
  assert.equal(computeSiteRoutes({ language: 'nb', pages: [{ kind: 'menu' }] }).routes.productIndex, '/produkter');
  assert.equal(computeSiteRoutes({ language: 'nb', pages: [null, { route: '/meny', kind: 'menu' }] }).routes.productIndex, '/meny');
  assert.equal(computeSiteRoutes({ language: 'nb', pages: [{ kind: 'product-page' }] }).routes.product, '/produkter/:slug');
  assert.equal(computeSiteRoutes({ language: 'nb', pages: null }).routes.cart, '/handlekurv');
  assert.equal(computeSiteRoutes({ language: 'nb', funnel: null }).routes.cart, '/handlekurv');
  assert.equal(computeSiteRoutes({ language: 'sv', hasStrings: (lang) => ['nb', 'en', 'sv'].includes(lang) }).routes.cart, '/varukorg');
  assert.equal(computeSiteRoutes().routes.cart, '/handlekurv');
});

test('a page collision is settled the same way when the seed is read', () => {
  const pages = [{ kind: 'product-index', route: '/produkter' }, { kind: 'services', route: '/produkter/tilbehor' }];
  const built = computeSiteRoutes({ language: 'nb', pages });
  assert.ok(built.collisions.some((row) => row.key === 'product' && row.reason === 'page'));
  assert.equal(built.routes.product, undefined);
  const cms = resolveRoutes({ version: 2, site: { language: 'nb' }, routes: built.routes, pages });
  assert.equal(cms.product, undefined);
  assert.equal(matchRoute('/produkter/tilbehor', cms), null);
  assert.equal(matchRoute('/produkter/blue-mug', cms), null);
  assert.equal(cms.productIndex, '/produkter');
  const about = [{ kind: 'about', route: '/handlekurv' }];
  const aboutRoutes = computeSiteRoutes({ language: 'nb', pages: about }).routes;
  const aboutCms = resolveRoutes({ version: 2, site: { language: 'nb' }, routes: aboutRoutes, pages: about });
  assert.equal(aboutCms.cart, undefined);
  assert.equal(matchRoute('/handlekurv', aboutCms), null);
  const fallbackPages = [{ kind: 'product-page', route: '/tjenester/a' }, { kind: 'services', route: '/tjenester/klipp' }];
  const fallback = computeSiteRoutes({ language: 'nb', pages: fallbackPages });
  assert.equal(fallback.routes.product, '/produkter/:slug');
  assert.ok(fallback.collisions.some((row) => row.key === 'product' && row.path === '/tjenester/:slug' && row.page === '/tjenester/klipp' && row.reason === 'page'));
  assert.equal(resolveRoutes({ version: 2, site: { language: 'nb' }, routes: fallback.routes, pages: fallbackPages }).product, '/produkter/:slug');
  const both = [
    { kind: 'product-page', route: '/tjenester/a' },
    { kind: 'services', route: '/tjenester/klipp' },
    { kind: 'services', route: '/produkter/extra' },
  ];
  const blocked = computeSiteRoutes({ language: 'nb', pages: both });
  assert.equal(blocked.routes.product, undefined);
  assert.ok(blocked.collisions.some((row) => row.path === '/produkter/:slug' && row.page === '/produkter/extra' && row.reason === 'page'));
  const explicit = resolveRoutes({
    version: 2,
    site: { language: 'nb' },
    routes: { product: '/tjenester/:slug', cart: '/handlekurv' },
    pages: [{ kind: 'services', route: '/tjenester/klipp' }, { kind: 'about', route: '/handlekurv' }],
  });
  assert.equal(explicit.product, '/produkter/:slug');
  assert.equal(explicit.cart, undefined);
  assert.equal(resolveRoutes({ version: 2, site: { language: 'nb' }, routes: { cart: '/sekk' }, pages: null }).cart, '/sekk');
  assert.equal(resolveRoutes({ version: 2, site: { language: 'nb' }, routes: { cart: '/sekk' }, pages: [null, { kind: 'about' }] }).cart, '/sekk');
  assert.deepEqual(resolveRoutes({
    version: 2,
    site: { language: 'nb' },
    routes: { aliases: { '/gammel': 'notFound', '/': 'cart' } },
    pages: [{ kind: 'about', route: '/annet' }, { kind: 'about', route: '/' }],
  }).aliases, { '/gammel': 'notFound' });
  const fixtures = [
    { language: 'nb', pages },
    { language: 'nb', pages: about },
    { language: 'nb', pages: fallbackPages },
    { language: 'nb', funnel: { cart: { mode: 'synthesize' } }, pages: [{ route: '/kurven', kind: 'cart' }, { route: '/kurven', kind: 'about' }] },
    { language: 'nb', funnel: { cart: { mode: 'synthesize' } }, pages: [{ route: '/kurven/', kind: 'cart' }, { route: '/kurven', kind: 'about' }] },
    { language: 'nb', pages: [{ route: '/meny', kind: 'menu' }] },
    { language: 'nb', pages: [{ route: '/produkt/a', kind: 'product-page' }] },
    { language: 'en', pages: [{ kind: 'about', route: '/cart' }] },
    { language: 'nb', funnel: { cart: { mode: 'bind', route: '/sekk' } }, pages: [{ route: '/other', kind: 'cart' }] },
    { language: 'nb', pages: [{ route: '/mug', kind: 'product-page' }] },
  ];
  for (const input of fixtures) {
    const computed = computeSiteRoutes(input);
    const read = resolveRoutes({ version: 2, site: { language: input.language }, routes: computed.routes, pages: input.pages }, {});
    assert.deepEqual(read, computed.routes);
  }
  const slashed = computeSiteRoutes({
    language: 'nb',
    funnel: { cart: { mode: 'synthesize' } },
    pages: [{ route: '/kurven/', kind: 'cart' }, { route: '/kurven', kind: 'about' }],
  });
  assert.equal(slashed.routes.aliases['/kurven/'], undefined);
  assert.ok(slashed.collisions.some((row) => row.reason === 'page' && row.path === '/kurven/' && row.kind === 'about'));
});

test('matchRoute picks the most specific pattern and ignores api and admin', () => {
  assert.deepEqual(matchRoute('/handlekurv/', DEFAULT_ROUTES.nb), { key: 'cart', params: {} });
  assert.deepEqual(matchRoute('/produkter/blue-mug', DEFAULT_ROUTES.nb), { key: 'product', params: { slug: 'blue-mug' } });
  assert.deepEqual(matchRoute('/produkter/kategori/cups', DEFAULT_ROUTES.nb), { key: 'productCategory', params: { slug: 'cups' } });
  assert.deepEqual(matchRoute('/produkter/k%C3%A5pe', DEFAULT_ROUTES.nb), { key: 'product', params: { slug: 'kåpe' } });
  assert.equal(matchRoute('/produkter/%E0%A4%A', DEFAULT_ROUTES.nb), null);
  assert.equal(matchRoute('/api/cms/cart', { cart: '/api/cms/cart' }), null);
  assert.equal(matchRoute('/API/x', { cart: '/API/x' }), null);
  assert.equal(matchRoute('/admin', { cart: '/admin' }), null);
  assert.equal(matchRoute('/Admin/x', { account: '/Admin/x' }), null);
  assert.equal(matchRoute('/nope', DEFAULT_ROUTES.nb), null);
  assert.equal(matchRoute('/other/blue', DEFAULT_ROUTES.nb), null);
  assert.equal(matchRoute(null, DEFAULT_ROUTES.nb), null);
  assert.equal(matchRoute('handlekurv', DEFAULT_ROUTES.nb), null);
  assert.equal(matchRoute('/handlekurv', null), null);
  assert.equal(matchRoute('/handlekurv', ['/handlekurv']), null);
  assert.equal(matchRoute('/handlekurv', 'nope'), null);
  assert.deepEqual(matchRoute('/handlekurv?x=1#y', DEFAULT_ROUTES.nb), { key: 'cart', params: {} });
  assert.deepEqual(matchRoute('/handlekurv#top', DEFAULT_ROUTES.nb), { key: 'cart', params: {} });
  assert.deepEqual(matchRoute('/produkter//blue-mug', DEFAULT_ROUTES.nb), { key: 'product', params: { slug: 'blue-mug' } });
  assert.deepEqual(matchRoute('/x/a', { productIndex: '/x/:slug', product: '/x/:slug' }), { key: 'productIndex', params: { slug: 'a' } });
  assert.deepEqual(matchRoute('/produkter/cups', { product: '/:a/:b', productCategory: '/produkter/:slug' }), { key: 'productCategory', params: { slug: 'cups' } });
  assert.deepEqual(matchRoute('/handlekurv', { product: 12, cart: '/handlekurv' }), { key: 'cart', params: {} });
  assert.equal(matchRoute('/handlekurv', { cart: 'handlekurv' }), null);
  assert.equal(matchRoute('/', DEFAULT_ROUTES.nb), null);
  assert.deepEqual(matchRoute('/', { cart: '/' }), { key: 'cart', params: {} });
  assert.equal(matchRoute('/produkter', { cart: '/' }), null);
});

test('buildPath encodes parameters and refuses a missing one', () => {
  assert.equal(buildPath('product', { slug: 'kåpe' }), '/produkter/k%C3%A5pe');
  assert.equal(buildPath('product', { slug: 'a b' }), '/produkter/a%20b');
  assert.equal(buildPath('product', {}), null);
  assert.equal(buildPath('product', { slug: '' }), null);
  assert.equal(buildPath('product', { slug: null }), null);
  assert.equal(buildPath('product', null), null);
  assert.equal(buildPath('missing'), null);
  assert.equal(buildPath('notFound'), null);
  assert.equal(buildPath('cart'), '/handlekurv');
  assert.equal(buildPath('cart', {}, DEFAULT_ROUTES.en), '/cart');
  assert.equal(buildPath('cart', {}, { cart: 'relative' }), null);
  assert.equal(buildPath('cart', {}, null), null);
});

test('aliasRedirect sends legacy and API paths to the localized route', () => {
  assert.deepEqual(LEGACY_ALIASES.map((row) => ({ ...row })), [
    { from: '/products', key: 'productIndex', status: 301 },
    { from: '/products/:id', key: 'product', status: 301 },
    { from: '/blog', key: 'blogIndex', status: 301 },
    { from: '/blog/:slug', key: 'blogPost', status: 301 },
    { from: '/api/cms/shop/product/:id', key: 'product', status: 301, api: true },
    { from: '/api/cms/checkout?product=:id', key: 'product', status: 301, api: true },
    { from: '/api/cms/cart', key: 'cart', status: 302, api: true },
  ]);
  const nb = nbRoutes({ aliases: { '/kurven': 'cart' } });
  const en = resolveRoutes({ version: 2, site: { language: 'en' }, routes: {} });
  assert.deepEqual(aliasRedirect({ pathname: '/api/cms/checkout', search: '?product=p1' }, nb), { status: 301, location: '/produkter/p1' });
  assert.deepEqual(aliasRedirect({ pathname: '/api/cms/checkout', search: '?product=p1&code=X' }, nb), { status: 301, location: '/produkter/p1?code=X' });
  assert.deepEqual(aliasRedirect({ pathname: '/api/cms/shop/product/p1' }, nb), { status: 301, location: '/produkter/p1' });
  assert.deepEqual(aliasRedirect({ pathname: '/api/cms/cart', search: '?code=X' }, nb), { status: 302, location: '/handlekurv?code=X' });
  assert.deepEqual(aliasRedirect({ pathname: '/api/cms/cart', search: 'code=X' }, nb), { status: 302, location: '/handlekurv?code=X' });
  assert.equal(aliasRedirect({ pathname: '/api/cms/checkout' }, nb), null);
  assert.equal(aliasRedirect({ pathname: '/api/cms/checkout', search: '?product=' }, nb), null);
  assert.equal(aliasRedirect({ pathname: '/api/cms/other' }, nb), null);
  assert.equal(aliasRedirect({ pathname: '/admin/x' }, nb), null);
  assert.equal(aliasRedirect({ pathname: '/API/cms/cart' }, nb), null);
  assert.equal(aliasRedirect({ pathname: '/api/cms/shop/product/%E0%A4%A' }, nb), null);
  assert.deepEqual(aliasRedirect({ pathname: '/kurven' }, nb), { status: 301, location: '/handlekurv' });
  assert.deepEqual(aliasRedirect({ pathname: '/products' }, nb), { status: 301, location: '/produkter' });
  assert.deepEqual(aliasRedirect({ pathname: '/products/' }, nb), { status: 301, location: '/produkter' });
  assert.deepEqual(aliasRedirect({ pathname: '/products/p1' }, nb), { status: 301, location: '/produkter/p1' });
  assert.deepEqual(aliasRedirect({ pathname: '/products/p1', search: '?code=X' }, nb), { status: 301, location: '/produkter/p1?code=X' });
  assert.deepEqual(aliasRedirect({ pathname: '/blog' }, nb), { status: 301, location: '/blogg' });
  assert.deepEqual(aliasRedirect({ pathname: '/blog/hello' }, nb), { status: 301, location: '/blogg/hello' });
  assert.equal(aliasRedirect({ pathname: '/products' }, en), null);
  assert.equal(aliasRedirect({ pathname: '/products/p1' }, en), null);
  const history = (slug) => (slug === 'old-mug' ? 'blue-mug' : '');
  assert.deepEqual(aliasRedirect({ pathname: '/produkter/old-mug' }, nb, { handleHistory: history }), { status: 301, location: '/produkter/blue-mug' });
  // On an English site the legacy row builds the same path, so the handle hook still runs.
  assert.deepEqual(aliasRedirect({ pathname: '/products/old-mug', search: '?code=X' }, en, { handleHistory: history }), { status: 301, location: '/products/blue-mug?code=X' });
  assert.equal(aliasRedirect({ pathname: '/produkter/blue-mug' }, nb, { handleHistory: history }), null);
  assert.equal(aliasRedirect({ pathname: '/produkter/blue-mug' }, nb, { handleHistory: () => 'blue-mug' }), null);
  assert.equal(aliasRedirect({ pathname: '/produkter/blue-mug' }, nb), null);
  assert.equal(aliasRedirect({ pathname: '/handlekurv' }, nb), null);
  assert.equal(aliasRedirect({ pathname: '/' }, nb), null);
  assert.equal(aliasRedirect({ pathname: '/products' }, null), null);
  assert.equal(aliasRedirect({ pathname: 'products' }, nb), null);
  assert.equal(aliasRedirect(null, nb), null);
  assert.equal(aliasRedirect({ pathname: '/old' }, { ...DEFAULT_ROUTES.nb, aliases: { '/old': 'nope' } }), null);
  assert.equal(aliasRedirect({ pathname: '/old' }, { ...DEFAULT_ROUTES.nb, aliases: { '/old': 'notFound' } }), null);
  assert.equal(aliasRedirect({ pathname: '/item/x' }, { product: '/item/:id' }), null);
  assert.equal(aliasRedirect({ pathname: '/kurven' }, DEFAULT_ROUTES.nb), null);
});

test('listContentRoutes lists products, categories and public posts', () => {
  const store = {
    getAllProducts() {
      return [
        { id: 'p1', updatedAt: '2026-01-01T00:00:00.000Z', categoryId: 'c1' },
        { id: 'p2', updatedAt: '2026-01-02T00:00:00.000Z', categoryId: '' },
      ];
    },
    getAllCategories() {
      return [
        { id: 'c1', updatedAt: '2026-02-01T00:00:00.000Z' },
        { id: 'c-empty', updatedAt: '2026-02-02T00:00:00.000Z' },
        { id: '' },
      ];
    },
    getAllPosts() {
      return [
        { id: 'post-1', slug: 'hello', status: 'published', updatedAt: '2026-03-01T00:00:00.000Z' },
        { id: 'post-2', slug: 'draft', status: 'draft', updatedAt: '2026-03-02T00:00:00.000Z' },
      ];
    },
  };
  const v2 = { version: 2, site: { language: 'nb' }, routes: { cart: '/handlekurv' } };
  assert.deepEqual(listContentRoutes(v2, store), [
    { key: 'productIndex', path: '/produkter', id: '', updatedAt: '' },
    { key: 'product', path: '/produkter/p1', id: 'p1', updatedAt: '2026-01-01T00:00:00.000Z' },
    { key: 'product', path: '/produkter/p2', id: 'p2', updatedAt: '2026-01-02T00:00:00.000Z' },
    { key: 'productCategory', path: '/produkter/kategori/c1', id: 'c1', updatedAt: '2026-02-01T00:00:00.000Z' },
    { key: 'blogIndex', path: '/blogg', id: '', updatedAt: '' },
    { key: 'blogPost', path: '/blogg/hello', id: 'post-1', updatedAt: '2026-03-01T00:00:00.000Z' },
  ]);
  assert.deepEqual(listContentRoutes({ version: 1, pages: [] }, store), [
    { key: 'productIndex', path: '/products', id: '', updatedAt: '' },
    { key: 'product', path: '/products/p1', id: 'p1', updatedAt: '2026-01-01T00:00:00.000Z' },
    { key: 'product', path: '/products/p2', id: 'p2', updatedAt: '2026-01-02T00:00:00.000Z' },
    { key: 'blogIndex', path: '/blog', id: '', updatedAt: '' },
    { key: 'blogPost', path: '/blog/hello', id: 'post-1', updatedAt: '2026-03-01T00:00:00.000Z' },
  ]);
  assert.deepEqual(listContentRoutes(v2, {}), []);
  assert.deepEqual(listContentRoutes(v2, { getAllProducts: () => null, getAllCategories: () => null, getAllPosts: () => null }), []);
  assert.deepEqual(listContentRoutes(v2, { getAllProducts: () => [{ id: 'p9' }] }), [
    { key: 'productIndex', path: '/produkter', id: '', updatedAt: '' },
    { key: 'product', path: '/produkter/p9', id: 'p9', updatedAt: '' },
  ]);
  assert.deepEqual(listContentRoutes(v2, { getAllProducts: () => [{ id: '' }, { id: 'p1', updatedAt: 't' }] }).map((row) => row.path), ['/produkter', '/produkter/p1']);
  assert.deepEqual(listContentRoutes(v2, { getAllPosts: () => [{ slug: 'bare', status: 'published' }] }), [
    { key: 'blogIndex', path: '/blogg', id: '', updatedAt: '' },
    { key: 'blogPost', path: '/blogg/bare', id: '', updatedAt: '' },
  ]);
});

test('ROUTE_KEY_HANDLERS has a function for every route key of this release', () => {
  assert.deepEqual(Object.keys(ROUTE_KEY_HANDLERS), [...ROUTE_KEYS]);
  for (const key of ROUTE_KEYS) {
    assert.equal(Object.prototype.hasOwnProperty.call(ROUTE_KEY_HANDLERS, key), true);
    assert.equal(typeof ROUTE_KEY_HANDLERS[key], 'function');
  }
  assert.equal(ROUTE_KEY_HANDLERS.cart({}, DEFAULT_ROUTES.nb), '/handlekurv');
  assert.equal(ROUTE_KEY_HANDLERS.notFound({}, DEFAULT_ROUTES.nb), null);
  for (const row of REGISTRY) {
    if (row.kind === 'routeKey' && row.since === '2.3.0')
      assert.equal(typeof ROUTE_KEY_HANDLERS[row.name], 'function', row.name);
  }
});

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        location: res.headers.location || '',
        type: String(res.headers['content-type'] || ''),
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    }).on('error', reject);
  });
}

async function withCms(seed, fn) {
  const data = mkdtempSync(path.join(tmpdir(), 'cms-routes-'));
  const publicDir = mkdtempSync(path.join(tmpdir(), 'cms-routes-pub-'));
  writeFileSync(path.join(publicDir, 'index.html'), '<html><body>home</body></html>');
  const app = express();
  const router = createCmsRoutes({
    dataPath: data,
    hubUrl: '',
    siteKey: 'routes-test',
    adminSecret: 'test-secret',
    siteSeed: seed,
    publicPath: publicDir,
  });
  app.use('/api/cms', router);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  }
  finally {
    router.cms.scheduler.stop();
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    rmSync(data, { recursive: true, force: true });
    rmSync(publicDir, { recursive: true, force: true });
  }
}

test('version 2 API aliases redirect and a version 1 seed still renders', async () => {
  const v2 = { version: 2, site: { language: 'nb', name: 'Example' }, routes: {} };
  await withCms(v2, async (origin) => {
    const checkout = await get(`${origin}/api/cms/checkout?product=p1`);
    assert.equal(checkout.status, 301);
    assert.equal(checkout.location, '/produkter/p1');
    const cart = await get(`${origin}/api/cms/cart`);
    assert.equal(cart.status, 302);
    assert.equal(cart.location, '/handlekurv');
  });
  await withCms({ version: 1, site: { language: 'nb', name: 'Example' }, pages: [] }, async (origin) => {
    const checkout = await get(`${origin}/api/cms/checkout?product=p1`);
    assert.equal(checkout.status === 301 || checkout.status === 302, false);
    assert.match(checkout.type, /html/);
    assert.match(checkout.body, /Fant ikke produktet/);
    const cart = await get(`${origin}/api/cms/cart`);
    assert.equal(cart.status === 301 || cart.status === 302, false);
    assert.match(cart.type, /html/);
    assert.match(cart.body, /Handlekurv/);
  });
});

function routeSurface(seed) {
  const data = mkdtempSync(path.join(tmpdir(), 'cms-routes-surface-'));
  try {
    const router = createCmsRoutes({ dataPath: data, hubUrl: '', siteKey: 'routes-test', adminSecret: 'test-secret', siteSeed: seed });
    const routes = router.stack.filter((layer) => layer.route).flatMap((layer) => Object.keys(layer.route.methods).map((method) => `${method.toUpperCase()} ${layer.route.path}`));
    router.cms.scheduler.stop();
    return routes;
  }
  finally {
    rmSync(data, { recursive: true, force: true });
  }
}

test('the version 2 aliases are middleware: one route per method and path, and OPTIONS answers as for version 1', async () => {
  const v1Seed = { version: 1, site: { language: 'nb', name: 'Example' } };
  const v2Seed = { version: 2, site: { language: 'nb', name: 'Example' }, routes: {} };
  const v1 = routeSurface(v1Seed);
  const v2 = routeSurface(v2Seed);
  const twice = [...new Set(v2.filter((route, i) => v2.indexOf(route) !== i))];
  assert.deepEqual(twice, [], `registered more than once: ${twice.join(', ')}`);
  for (const route of ['GET /checkout', 'GET /cart', 'GET /shop/product/:id'])
    assert.equal(v2.filter((row) => row === route).length, v1.filter((row) => row === route).length, route);
  const allow = {};
  for (const [name, seed] of [['v1', v1Seed], ['v2', v2Seed]]) {
    await withCms(seed, async (origin) => {
      for (const route of ['/api/cms/cart', '/api/cms/checkout', '/api/cms/shop/product/p1']) {
        const res = await fetch(`${origin}${route}`, { method: 'OPTIONS' });
        allow[`${name} ${route}`] = String(res.headers.get('allow') || '').split(',').sort().join(',');
      }
    });
  }
  for (const route of ['/api/cms/cart', '/api/cms/checkout', '/api/cms/shop/product/p1'])
    assert.equal(allow[`v2 ${route}`], allow[`v1 ${route}`], route);
  await withCms(v2Seed, async (origin) => {
    for (const [route, method, status, location] of [
      ['/api/cms/cart/', 'GET', 302, '/handlekurv'],
      ['/api/cms/cart', 'HEAD', 302, '/handlekurv'],
      ['/api/cms/shop/product/p1/', 'GET', 301, '/produkter/p1'],
      ['/api/cms/checkout/?product=p1', 'GET', 301, '/produkter/p1'],
    ]) {
      const res = await fetch(`${origin}${route}`, { method, redirect: 'manual' });
      assert.equal(res.status, status, `${method} ${route}`);
      assert.equal(res.headers.get('location'), location, `${method} ${route}`);
    }
    const post = await fetch(`${origin}/api/cms/cart`, { method: 'POST', redirect: 'manual' });
    assert.equal(post.headers.get('location') === '/handlekurv', false);
  });
});

test('a route stored percent-encoded matches its own path in both spellings', () => {
  const built = computeSiteRoutes({
    language: 'nb',
    pages: [{ kind: 'product-index', route: '/v%C3%A5re-produkter' }, { kind: 'product-page', route: '/v%C3%A5re-produkter/kopp' }],
  });
  for (const request of ['/v%C3%A5re-produkter', '/våre-produkter']) {
    assert.equal(matchRoute(request, built.routes).key, 'productIndex', request);
  }
  assert.equal(matchRoute('/v%C3%A5re-produkter/kopp', built.routes).key, 'product');
  assert.equal(matchRoute('/x', { productIndex: '/a%ZZ' }), null);
});
