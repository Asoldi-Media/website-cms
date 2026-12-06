/**
 * `GET /feeds/google-products.xml`. A Google Merchant RSS feed of public products.
 * Without an active `seo` block, a canonical origin, the product-feed feature, or shop mode `sell`,
 * the handler calls `next()` so the response matches an unknown route.
 */
import { isPublicProduct } from './catalog.js';
import { descriptionText } from './description.js';
import { listContentRoutes } from './routes-map.js';
import { canonicalBase, createSeoSeed } from './seo-host-guard.js';
import { fromMinor, grossFromNet, toMinor } from './shop/money.js';
import { productVariants, variantLabel, variantPricing, variantStockQty } from './shop/product.js';
import { normalizeShopSettings, taxRateFor } from './shop/settings.js';

const G_NS = 'http://base.google.com/ns/1.0';
const REQUIRED = Object.freeze(['g:id', 'g:title', 'g:description', 'g:link', 'g:image_link', 'g:price', 'g:availability', 'g:condition']);

function xmlEscape(value) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]));
}

function tag(name, value) {
  return `<${name}>${xmlEscape(value)}</${name}>`;
}

/** Displayed gross price in major units. Ex-VAT shops add the product's VAT; tax-inclusive shops keep the entered price. */
function grossMajor(product, amount, settings) {
  const major = Number(amount);
  if (!Number.isFinite(major)) return null;
  if (settings?.seller?.vatRegistered && settings?.tax?.pricesIncludeTax === false) {
    const minor = toMinor(major, settings.currency);
    if (minor != null) {
      const rate = taxRateFor(settings, { country: settings.country, taxClass: product?.taxClass || 'standard' });
      return fromMinor(grossFromNet(minor, rate), settings.currency);
    }
  }
  return major;
}

function priceText(major, currency) {
  const n = Number(major);
  if (!Number.isFinite(n)) return '';
  return `${n.toFixed(2)} ${String(currency || 'NOK').toUpperCase()}`;
}

/** Absolute https image, or '' . Relative paths use `origin`. http, data and protocol-relative URLs are dropped. */
function httpsImage(raw, origin) {
  const text = String(raw ?? '').trim();
  if (!text || text.startsWith('//') || /^http:\/\//i.test(text)) return '';
  let abs = text;
  if (!/^https:\/\//i.test(text)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return '';
    if (!origin) return '';
    abs = text.startsWith('/') ? `${origin}${text}` : `${origin}/${text}`;
  }
  try {
    const url = new URL(abs);
    return url.protocol === 'https:' && url.hostname ? url.href : '';
  } catch {
    return '';
  }
}

function itemImage(product, variant, origin) {
  const fromList = Array.isArray(product?.images) ? product.images[0] : '';
  return httpsImage(variant?.imageUrl, origin)
    || httpsImage(product?.imageUrl, origin)
    || httpsImage(typeof fromList === 'string' ? fromList : fromList?.url, origin);
}

function categoryPaths(product, categories) {
  const list = Array.isArray(categories) ? categories : [];
  const byId = new Map(list.filter((row) => row && row.id).map((row) => [String(row.id), row]));
  const ids = Array.isArray(product?.categoryIds) && product.categoryIds.length
    ? product.categoryIds
    : (product?.categoryId ? [product.categoryId] : []);
  const paths = [];
  for (const id of ids) {
    const names = [];
    const seen = new Set();
    let current = byId.get(String(id));
    while (current && !seen.has(String(current.id))) {
      seen.add(String(current.id));
      const name = String(current.name || '').trim();
      if (name) names.unshift(name);
      const parent = current.parentId || current.parent || '';
      current = parent ? byId.get(String(parent)) : null;
    }
    if (names.length) paths.push(names.join(' > '));
  }
  return paths;
}

/** Google availability for one variant. */
function googleAvailability(product, variant) {
  const availability = product?.availability || 'in_stock';
  if (availability === 'preorder') return 'preorder';
  if (availability === 'coming_soon') return 'out_of_stock';
  const qty = variantStockQty(product, variant);
  const none = typeof qty === 'number' && qty <= 0;
  if (product?.soldOut || none) return product?.backorders === 'yes' ? 'backorder' : 'out_of_stock';
  return 'in_stock';
}

function productLinks(products, seed, origin) {
  const map = new Map();
  try {
    const store = {
      getAllProducts: () => products,
      getAllCategories: () => [],
      getAllPosts: () => [],
    };
    for (const row of listContentRoutes(seed || { version: 1 }, store)) {
      if (row.key === 'product' && row.id) map.set(String(row.id), `${origin}${row.path}`);
    }
  } catch {
    /* one bad path must not drop the feed */
  }
  return map;
}

function plainDescription(product, title) {
  let text;
  try {
    text = descriptionText(product?.description || product?.subtitle || '');
  } catch {
    text = '';
  }
  text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 5000);
  return text || title;
}

/**
 * Merchant RSS for the public catalog. One bad product is skipped; the rest of the feed is still built.
 * @param {{ products?: object[], categories?: object[], settings?: object, origin?: string, now?: number, seed?: object }} input
 * @returns {{ xml: string, items: object[], skipped: { id: string, reason: string }[] }}
 */
export function buildGoogleFeed({ products = [], categories = [], settings = {}, origin = '', now = Date.now(), seed = null } = {}) {
  const shop = normalizeShopSettings(settings || {});
  const base = String(origin || '').replace(/\/$/, '');
  const links = productLinks(Array.isArray(products) ? products : [], seed, base);
  const items = [];
  const skipped = [];
  for (const product of Array.isArray(products) ? products : []) {
    try {
      const id = String(product?.id || '').trim();
      if (!product || typeof product !== 'object' || !isPublicProduct(product)) {
        skipped.push({ id, reason: 'not_public' });
        continue;
      }
      const enabled = productVariants(product);
      const several = enabled.length > 1;
      const title = String(product.name || '').trim();
      if (!title) {
        skipped.push({ id, reason: 'no_title' });
        continue;
      }
      const link = links.get(id) || `${base}/products/${encodeURIComponent(id)}`;
      const description = plainDescription(product, title);
      const types = categoryPaths(product, categories);
      for (const variant of enabled.length ? enabled : [{ id: 'default' }]) {
        const pricing = variantPricing(product, variant, now);
        if (pricing.regular == null || !(Number(pricing.regular) > 0)) {
          skipped.push({ id: several ? String(variant.id || id) : id, reason: 'no_price' });
          continue;
        }
        const image = itemImage(product, variant, base);
        if (!image) {
          skipped.push({ id: several ? String(variant.id || id) : id, reason: 'no_image' });
          continue;
        }
        const regular = grossMajor(product, pricing.regular, shop);
        const current = pricing.onSale ? grossMajor(product, pricing.price, shop) : null;
        const name = (several && variantLabel(variant) ? `${title} - ${variantLabel(variant)}` : title).slice(0, 150);
        const row = {
          'g:id': (several ? String(variant.id || id) : id).slice(0, 50),
          'g:title': name,
          'g:description': description,
          'g:link': link,
          'g:image_link': image,
          'g:price': priceText(regular, shop.currency),
          'g:availability': googleAvailability(product, variant),
          'g:condition': 'new',
        };
        if (several) row['g:item_group_id'] = id;
        if (current != null) row['g:sale_price'] = priceText(current, shop.currency);
        const brand = String(product.brand || '').trim();
        const gtin = String(variant.barcode || product.barcode || '').trim();
        const mpn = String(variant.sku || product.sku || '').trim();
        if (brand) row['g:brand'] = brand;
        if (gtin) row['g:gtin'] = gtin;
        if (mpn) row['g:mpn'] = mpn;
        if (types.length) row['g:product_type'] = types;
        items.push(row);
      }
    } catch {
      skipped.push({ id: String(product?.id || ''), reason: 'not_public' });
    }
  }
  const body = items.map((row) => {
    const parts = REQUIRED.map((name) => tag(name, row[name]));
    if (row['g:item_group_id']) parts.splice(1, 0, tag('g:item_group_id', row['g:item_group_id']));
    if (row['g:sale_price']) parts.push(tag('g:sale_price', row['g:sale_price']));
    for (const name of ['g:brand', 'g:gtin', 'g:mpn']) {
      if (row[name]) parts.push(tag(name, row[name]));
    }
    for (const type of row['g:product_type'] || []) parts.push(tag('g:product_type', type));
    return `<item>${parts.join('')}</item>`;
  });
  const title = String(shop.seller?.legalName || 'Products');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="${G_NS}">\n<channel>\n${tag('title', title)}\n${tag('link', base)}\n${tag('description', 'Products')}\n${body.join('\n')}\n</channel>\n</rss>\n`;
  return { xml, items, skipped };
}

/**
 * Express handler for `GET /feeds/google-products.xml`. Calls `next()` unless the feed may be served.
 * @param {{ siteSeed?: object, siteSeedPath?: string, store?: object, getSettings?: () => object, shopMode?: { resolve?: () => { mode?: string } }, featureOn?: () => boolean | Promise<boolean>, clock?: () => number }} [options]
 */
export function createGoogleFeedRoute({ siteSeed, siteSeedPath, store = null, getSettings = () => ({}), shopMode = null, featureOn = () => false, clock = Date.now } = {}) {
  const seoSeed = createSeoSeed({ siteSeed, siteSeedPath });
  return async function googleProductFeed(req, res, next) {
    try {
      const seed = seoSeed(req);
      const origin = seed ? canonicalBase(seed.seo?.canonicalOrigin) : '';
      if (!seed || !origin) return next();
      let on = false;
      try {
        on = await featureOn();
      } catch {
        on = false;
      }
      if (on !== true) return next();
      let mode = '';
      try {
        mode = shopMode?.resolve?.().mode || '';
      } catch {
        mode = '';
      }
      if (mode !== 'sell') return next();
      const products = typeof store?.getAllProducts === 'function' ? store.getAllProducts() : [];
      const categories = typeof store?.getAllCategories === 'function' ? store.getAllCategories() : [];
      const settings = typeof getSettings === 'function' ? getSettings() : {};
      const now = Number(clock());
      const { xml } = buildGoogleFeed({ products, categories, settings, origin, now: Number.isFinite(now) ? now : Date.now(), seed });
      res.set('Content-Type', 'application/xml; charset=utf-8');
      res.status(200).send(xml);
    } catch {
      return next();
    }
  };
}
