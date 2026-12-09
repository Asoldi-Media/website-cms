/**
 * Title, description, canonical, robots, Open Graph and JSON-LD for a content page.
 * `buildContentHead` returns null unless the seed has an active `seo` block.
 * `applyHead` is a drop-in for the page shell's stand-in: same `applyHead(html, head)` signature.
 */
import { isPostPublic } from './blog.js';
import { compileHtml, Splicer } from './html-splice.js';
import { buildPath, resolveRoutes } from './routes-map.js';
import { esc, htmlToText, safeUrl } from './sanitize.js';
import { canonicalBase, seoActive } from './seo-host-guard.js';
import { fromMinor, grossFromNet, minorFactor, toMinor } from './shop/money.js';
import { productVariants, variantPricing, variantStockQty } from './shop/product.js';
import { normalizeShopSettings, taxRateFor } from './shop/settings.js';

const KINDS = new Set(['blog-post', 'product-page', 'product-index', 'product-category', 'blog-index', 'blog-category']);
const LOCALES = { nb: 'nb_NO', no: 'nb_NO', nn: 'nb_NO', en: 'en_US', sv: 'sv_SE', da: 'da_DK', de: 'de_DE' };
const META_PREFIX = /^(?:og|twitter|article|product):[\w:.-]+$/;
const TITLE_MAX = 60;

function text(value) {
  return String(value ?? '').trim();
}

function primaryLang(seed) {
  const raw = String(seed?.seo?.language || seed?.site?.language || '').trim().toLowerCase().replace(/_/g, '-');
  return raw.split('-')[0] || 'nb';
}

function norwegian(seed) {
  const lang = primaryLang(seed);
  return lang === 'nb' || lang === 'no' || lang === 'nn';
}

function labels(seed) {
  return norwegian(seed)
    ? { home: 'Hjem', products: 'Produkter', blog: 'Blogg', postsIn: 'Innlegg i {name}' }
    : { home: 'Home', products: 'Products', blog: 'Blog', postsIn: 'Posts in {name}' };
}

function ogLocale(seed) {
  const raw = String(seed?.seo?.language || seed?.site?.language || '').trim().replace(/-/g, '_');
  if (/^[a-z]{2}_[a-z]{2}$/i.test(raw)) {
    const [lang, region] = raw.split('_');
    return `${lang.toLowerCase()}_${region.toUpperCase()}`;
  }
  return LOCALES[primaryLang(seed)] || '';
}

function brandOf(seed) {
  return text(seed?.seo?.brand) || text(seed?.seo?.organization?.name) || text(seed?.brand?.name) || text(seed?.site?.name);
}

function fill(template, vars) {
  return String(template).replace(/\{(title|name|brand)\}/g, (_match, key) => vars[key] ?? '');
}

/** Shorten the entity placeholder so the title stays within 60 characters when it can. The brand is never cut. */
function fitTemplate(template, vars, key) {
  const render = (value) => fill(template, { ...vars, [key]: value });
  const entity = String(vars[key] ?? '');
  const full = render(entity);
  if (full.length <= TITLE_MAX) return full;
  const times = template.split(`{${key}}`).length - 1;
  if (times < 1 || !entity) return full;
  const overhead = full.length - entity.length * times;
  let keep = Math.floor((TITLE_MAX - overhead) / times) - 1;
  if (keep < 20) keep = Math.min(entity.length, 20);
  if (keep >= entity.length) return full;
  return render(`${entity.slice(0, keep)}…`);
}

function listingName(kind, entity, seed) {
  const given = text(entity?.title) || text(entity?.name) || text(entity?.category?.name);
  if (given) return given;
  const name = labels(seed);
  return kind === 'blog-index' || kind === 'blog-category' ? name.blog : name.products;
}

function documentTitle(kind, entity, seed) {
  const override = text(entity?.seo?.title);
  if (override) return override.length <= TITLE_MAX ? override : `${override.slice(0, TITLE_MAX - 1)}…`;
  const brand = brandOf(seed);
  if (kind === 'blog-post') {
    const template = text(seed?.seo?.content?.blogPost?.titleTemplate) || '{title} | {brand}';
    const postTitle = text(entity?.title);
    const key = template.includes('{title}') ? 'title' : 'name';
    return fitTemplate(template, { title: postTitle, name: postTitle, brand }, key);
  }
  if (kind === 'product-page') {
    const template = text(seed?.seo?.content?.productPage?.titleTemplate) || '{name} | {brand}';
    const productName = text(entity?.name);
    const key = template.includes('{name}') ? 'name' : 'title';
    return fitTemplate(template, { title: productName, name: productName, brand }, key);
  }
  if (kind === 'blog-category') {
    const template = categoryTemplate(seed);
    const categoryName = listingName(kind, entity, seed);
    const key = template.includes('{name}') ? 'name' : 'title';
    return fitTemplate(template, { title: categoryName, name: categoryName, brand }, key);
  }
  return fitTemplate('{name} | {brand}', { title: '', name: listingName(kind, entity, seed), brand }, 'name');
}

function categoryTemplate(seed) {
  return text(seed?.seo?.content?.blogCategory?.titleTemplate) || '{name} | {brand}';
}

function clipDescription(value) {
  const collapsed = htmlToText(value);
  if (collapsed.length <= 160) return collapsed;
  const room = 159;
  let cut = collapsed.lastIndexOf(' ', room);
  if (cut < 1) cut = room;
  return `${collapsed.slice(0, cut).trimEnd()}…`;
}

function firstBlockText(entity) {
  const blocks = Array.isArray(entity?.blocks) ? entity.blocks : [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || String(block.type || 'text') === 'image') continue;
    const body = block.text || block.html || block.content || '';
    if (String(body).trim()) return String(body);
  }
  return '';
}

function descriptionFor(kind, entity, seed) {
  if (text(entity?.seo?.description)) return clipDescription(entity.seo.description);
  if (kind === 'blog-post') {
    if (text(entity?.excerpt)) return clipDescription(entity.excerpt);
    return clipDescription(firstBlockText(entity));
  }
  if (kind === 'product-page') return clipDescription(entity?.subtitle || entity?.description || '');
  if (kind === 'blog-category') {
    const categoryName = listingName(kind, entity, seed);
    return clipDescription(fill(labels(seed).postsIn, { title: categoryName, name: categoryName, brand: brandOf(seed) }));
  }
  return '';
}

function normalizeRoutePath(value) {
  let raw = text(value);
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) {
    try {
      raw = new URL(raw).pathname;
    } catch {
      return '';
    }
  }
  const path = raw.split(/[?#]/)[0];
  if (!path.startsWith('/') || path.startsWith('//')) return '';
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

function decodePath(path) {
  return String(path || '').split('/').map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  }).join('/');
}

function routePath(seed, key, params = {}) {
  const routes = resolveRoutes(seed);
  if (routes) return buildPath(key, params, routes) || '';
  if (key === 'productIndex') return '/products';
  if (key === 'blogIndex') return '/blog';
  if (key === 'product' && params.slug) return `/products/${encodeURIComponent(params.slug)}`;
  if (key === 'blogPost' && params.slug) return `/blog/${encodeURIComponent(params.slug)}`;
  if (key === 'blogCategory' && params.slug) return `/blog/category/${encodeURIComponent(params.slug)}`;
  return '';
}

function pageNumber(value) {
  const n = typeof value === 'number' ? value : (/^[0-9]+$/.test(String(value ?? '')) ? Number(value) : 0);
  return Number.isInteger(n) && n >= 1 ? n : 0;
}

function listingPage(entity, path) {
  const fromEntity = pageNumber(entity?.page);
  if (fromEntity) return fromEntity;
  const query = String(path || '').split('?')[1] || '';
  const match = /(?:^|&)page=([0-9]+)(?:&|$)/.exec(query.split('#')[0]);
  return (match && pageNumber(match[1])) || 1;
}

function entityPath(kind, entity, seed, path) {
  const given = normalizeRoutePath(path);
  if (kind === 'blog-category') {
    const slug = text(entity?.slug) || text(entity?.id) || categoryRef(entity).id;
    const archive = slug ? routePath(seed, 'blogCategory', { slug }) : '';
    const index = routePath(seed, 'blogIndex');
    // An archive keeps its own URL, including when every post is in it or the caller passed the blog index.
    const chosen = given && given !== index ? given : archive;
    if (!chosen || chosen === index) return '';
    return chosen;
  }
  if (given) return given;
  if (kind === 'blog-post') return routePath(seed, 'blogPost', { slug: entity?.slug || '' });
  if (kind === 'product-page') return routePath(seed, 'product', { slug: entity?.id || '' });
  if (kind === 'product-index') return routePath(seed, 'productIndex');
  if (kind === 'blog-index') return routePath(seed, 'blogIndex');
  if (kind === 'product-category') {
    const id = categoryRef(entity).id;
    return id ? routePath(seed, 'productCategory', { slug: id }) : '';
  }
  return '';
}

function pageRule(seed, path) {
  const want = decodePath(normalizeRoutePath(path));
  if (!want) return null;
  for (const page of Array.isArray(seed?.seo?.pages) ? seed.seo.pages : []) {
    if (decodePath(normalizeRoutePath(page?.route)) === want) return page;
  }
  return null;
}

function robotsFor(seed, path, robots, hostIndexable) {
  if (hostIndexable === false) return 'noindex';
  const page = pageRule(seed, path);
  if (page && page.indexable === false) return 'noindex,follow';
  return text(robots) || 'index,follow';
}

function absoluteUrl(origin, value) {
  const raw = text(value);
  if (!raw || raw.startsWith('//')) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (!origin) return '';
  return raw.startsWith('/') ? `${origin}${raw}` : `${origin}/${raw}`;
}

function joinUrl(origin, path) {
  if (!origin || !path) return '';
  return `${origin}${path.startsWith('/') ? path : `/${path}`}`;
}

function dateOf(value) {
  const raw = text(value);
  return raw && Number.isFinite(Date.parse(raw)) ? raw : '';
}

function compact(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined && value !== '') out[key] = value;
  }
  return out;
}

function categoryRef(entity) {
  const category = entity?.category;
  const id = (category && typeof category === 'object' ? category.id : '') || entity?.categoryId || '';
  const name = (category && typeof category === 'object' ? category.name : '') || entity?.categoryName || '';
  return { id: text(id), name: text(name) };
}

function productImageValue(product, origin) {
  const urls = [];
  if (Array.isArray(product?.images)) {
    for (const image of product.images) {
      const url = absoluteUrl(origin, typeof image === 'string' ? image : image?.url);
      if (url) urls.push(url);
    }
  }
  if (!urls.length) {
    const one = absoluteUrl(origin, product?.imageUrl);
    if (one) urls.push(one);
  }
  if (!urls.length) return undefined;
  return urls.length === 1 ? urls[0] : urls;
}

function consumerPrice(product, amount, shop) {
  const settings = shop ? normalizeShopSettings(shop) : null;
  const currency = settings ? settings.currency : 'nok';
  let major = amount;
  if (settings && settings.seller.vatRegistered && settings.tax.pricesIncludeTax === false) {
    const minor = toMinor(amount, currency);
    if (minor != null) {
      const rate = taxRateFor(settings, { country: settings.country, taxClass: product?.taxClass || 'standard' });
      major = fromMinor(grossFromNet(minor, rate), currency);
    }
  }
  const digits = minorFactor(currency) === 1 ? 0 : 2;
  const price = digits === 0 ? String(Math.round(Number(major))) : Number(major).toFixed(digits);
  return { price, priceCurrency: currency.toUpperCase() };
}

function availability(product, variant) {
  const qty = variantStockQty(product, variant);
  const none = typeof qty === 'number' && qty <= 0;
  if (product?.soldOut || (none && product?.backorders !== 'yes')) return 'https://schema.org/OutOfStock';
  if (none && product?.backorders === 'yes') return 'https://schema.org/BackOrder';
  return 'https://schema.org/InStock';
}

function offerFor(product, variant, canonical, shop) {
  const pricing = variantPricing(product, variant);
  if (pricing.price == null) return null;
  const money = consumerPrice(product, pricing.price, shop);
  const offer = {
    '@type': 'Offer',
    price: money.price,
    priceCurrency: money.priceCurrency,
    availability: availability(product, variant),
    url: canonical,
    sku: text(variant?.sku) || text(product?.sku),
  };
  if (pricing.onSale && dateOf(product?.saleTo)) offer.priceValidUntil = String(product.saleTo).slice(0, 10);
  return compact(offer);
}

function blogLd(entity, seed, origin, canonical, description) {
  const org = seed?.seo?.organization && typeof seed.seo.organization === 'object' ? seed.seo.organization : {};
  const brand = brandOf(seed);
  let author;
  if (text(org.name)) author = { '@type': 'Organization', name: text(org.name) };
  else if (text(entity?.authorName)) author = { '@type': 'Person', name: text(entity.authorName) };
  else if (brand) author = { '@type': 'Organization', name: brand };
  const publisher = compact({ '@type': 'Organization', name: text(org.name) || brand });
  const logo = absoluteUrl(origin, org.logo);
  if (logo) publisher.logo = { '@type': 'ImageObject', url: logo };
  return compact({
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: text(entity?.seo?.title) || text(entity?.title),
    description,
    datePublished: dateOf(entity?.publishedAt) || dateOf(entity?.createdAt),
    dateModified: dateOf(entity?.updatedAt),
    author,
    publisher: publisher.name ? publisher : undefined,
    image: absoluteUrl(origin, entity?.featuredImage),
    mainEntityOfPage: canonical ? { '@type': 'WebPage', '@id': canonical } : undefined,
  });
}

function productLd(entity, origin, canonical, description, shop) {
  const offers = [];
  if (!entity?.contactInsteadOfPrice) {
    for (const variant of productVariants(entity)) {
      const offer = offerFor(entity, variant, canonical, shop);
      if (offer) offers.push(offer);
    }
  }
  return compact({
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: text(entity?.seo?.title) || text(entity?.name),
    image: productImageValue(entity, origin),
    description,
    sku: text(entity?.sku),
    brand: text(entity?.brand) ? { '@type': 'Brand', name: text(entity.brand) } : undefined,
    offers: offers.length === 1 ? offers[0] : offers.length > 1 ? offers : undefined,
  });
}

function archiveCount(entity) {
  const given = entity?.postCount;
  if (typeof given === 'number' && Number.isInteger(given) && given >= 0) return given;
  const items = Array.isArray(entity?.items) ? entity.items : [];
  let count = 0;
  for (const item of items) {
    if (item && typeof item === 'object' && isPostPublic(item)) count += 1;
  }
  return count;
}

function collectionLd(entity, seed, origin, canonical, description) {
  const list = listLd('blog-category', entity, seed, origin);
  return compact({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: listingName('blog-category', entity, seed),
    description,
    url: canonical,
    mainEntity: list ? { '@type': 'ItemList', itemListElement: list.itemListElement } : undefined,
  });
}

function listLd(kind, entity, seed, origin) {
  const posts = kind === 'blog-index' || kind === 'blog-category';
  const elements = [];
  for (const item of Array.isArray(entity?.items) ? entity.items : []) {
    if (!item || typeof item !== 'object') continue;
    if (posts && !isPostPublic(item)) continue;
    const path = posts ? routePath(seed, 'blogPost', { slug: item.slug || '' }) : routePath(seed, 'product', { slug: item.id || '' });
    const name = text(posts ? item.title : item.name);
    const url = joinUrl(origin, path);
    if (!name || !url) continue;
    elements.push({ '@type': 'ListItem', position: elements.length + 1, url, name });
  }
  if (!elements.length) return null;
  return { '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: elements };
}

function pushCrumb(items, crumb) {
  if (!crumb?.name || !crumb.item || items.some((row) => row.item === crumb.item)) return;
  items.push(crumb);
}

function breadcrumbLd(kind, entity, seed, origin, canonical) {
  if (!origin || !canonical) return null;
  const name = labels(seed);
  const items = [];
  pushCrumb(items, { name: name.home, item: `${origin}/` });
  const productish = kind.startsWith('product');
  pushCrumb(items, {
    name: productish ? name.products : name.blog,
    item: joinUrl(origin, routePath(seed, productish ? 'productIndex' : 'blogIndex')),
  });
  if (kind === 'product-page') {
    const category = categoryRef(entity);
    if (category.id && category.name) {
      pushCrumb(items, { name: category.name, item: joinUrl(origin, routePath(seed, 'productCategory', { slug: category.id })) });
    }
  }
  const label = kind === 'blog-post' ? text(entity?.title) : kind === 'product-page' ? text(entity?.name) : listingName(kind, entity, seed);
  pushCrumb(items, { name: label, item: canonical });
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((row, index) => ({ '@type': 'ListItem', position: index + 1, name: row.name, item: row.item })),
  };
}

function socialImage(kind, entity, origin) {
  if (kind === 'blog-post') return absoluteUrl(origin, entity?.featuredImage);
  if (kind === 'product-page') {
    const image = productImageValue(entity, origin);
    return Array.isArray(image) ? image[0] : image || '';
  }
  return '';
}

function openGraph({ kind, title, description, canonical, image, brand, seed, entity }) {
  const type = kind === 'blog-post' ? 'article' : kind === 'product-page' ? 'product' : 'website';
  const pairs = [
    ['og:type', type],
    ['og:title', title],
    ['og:description', description],
    ['og:url', canonical],
    ['og:image', image],
    ['og:site_name', brand],
    ['og:locale', ogLocale(seed)],
  ];
  if (kind === 'blog-post') {
    pairs.push(['article:published_time', dateOf(entity?.publishedAt) || dateOf(entity?.createdAt)]);
    pairs.push(['article:modified_time', dateOf(entity?.updatedAt)]);
  }
  return pairs.filter(([, content]) => content).map(([property, content]) => ({ property, content: String(content) }));
}

/**
 * Head fields for a blog post, product or listing, or null when the seed has no active `seo` block
 * or `kind` is not one of those pages.
 * @param {{kind?: string, entity?: object, seed?: object, origin?: string, shop?: object|null, robots?: string, hostIndexable?: boolean, path?: string}} options
 * @returns {{title: string, description: string, canonical: string, robots: string, ogTags: {property: string, content: string}[], jsonLd: object[]}|null}
 */
export function buildContentHead({ kind, entity = null, seed = null, origin = '', shop = null, robots, hostIndexable, path } = {}) {
  if (!seoActive(seed) || !KINDS.has(kind)) return null;
  const row = entity && typeof entity === 'object' ? entity : {};
  const brand = brandOf(seed);
  const base = canonicalBase(seed?.seo?.canonicalOrigin) || canonicalBase(origin);
  const route = entityPath(kind, row, seed, path);
  const pageNo = kind === 'blog-index' || kind === 'blog-category' ? listingPage(row, path) : 1;
  const canonical = joinUrl(base, pageNo >= 2 && route ? `${route}?page=${pageNo}` : route);
  const title = documentTitle(kind, row, seed);
  const description = descriptionFor(kind, row, seed);
  const jsonLd = [];
  if (kind === 'blog-post') jsonLd.push(blogLd(row, seed, base, canonical, description));
  else if (kind === 'product-page') jsonLd.push(productLd(row, base, canonical, description, shop));
  else if (kind === 'blog-category') jsonLd.push(collectionLd(row, seed, base, canonical, description));
  else {
    const list = listLd(kind, row, seed, base);
    if (list) jsonLd.push(list);
  }
  const crumbs = breadcrumbLd(kind, row, seed, base, canonical);
  if (crumbs) jsonLd.push(crumbs);
  let robotsOut = robotsFor(seed, route, robots, hostIndexable);
  // Fewer than two public posts is a thin archive: noindex, and the sitemap leaves it out.
  if (kind === 'blog-category' && hostIndexable !== false && archiveCount(row) < 2 && !String(robotsOut).startsWith('noindex')) {
    robotsOut = 'noindex,follow';
  }
  return {
    title,
    description,
    canonical,
    robots: robotsOut,
    ogTags: openGraph({ kind, title, description, canonical, image: socialImage(kind, row, base), brand, seed, entity: row }),
    jsonLd,
  };
}

function attr(el, name) {
  const want = name.toLowerCase();
  if (el.attribs && want in el.attribs) return el.attribs[want];
  for (const [key, value] of Object.entries(el.attribs || {})) {
    if (key.toLowerCase() === want) return value;
  }
  return '';
}

function isManaged(el) {
  const tag = String(el.tag || '').toLowerCase();
  if (tag === 'title') return true;
  if (tag === 'meta') {
    const name = String(attr(el, 'name') || '').toLowerCase();
    const property = String(attr(el, 'property') || '').toLowerCase();
    if (name === 'description' || name === 'robots') return true;
    return ['og:', 'twitter:', 'article:', 'product:'].some((prefix) => name.startsWith(prefix) || property.startsWith(prefix));
  }
  if (tag === 'link') return String(attr(el, 'rel') || '').toLowerCase().split(/\s+/).includes('canonical');
  if (tag === 'script') return String(attr(el, 'type') || '').toLowerCase() === 'application/ld+json';
  return false;
}

/**
 * A template tag stays when the new head has no value of its own for it: the description family (description,
 * og:description, twitter:description) when the new description is empty, the image family (og:image,
 * twitter:image) when there is no image, and twitter:card unless the new head sets one.
 */
function keptMeta(head) {
  const given = new Set((Array.isArray(head.ogTags) ? head.ogTags : []).filter((tag) => tag?.content).map((tag) => String(tag.property || tag.name || '').toLowerCase()));
  const hasDescription = Boolean(head.description);
  return (el) => {
    if (String(el.tag || '').toLowerCase() !== 'meta') return false;
    const name = String(attr(el, 'name') || attr(el, 'property') || '').toLowerCase();
    if (['description', 'og:description', 'twitter:description'].includes(name)) return !hasDescription && !given.has(name);
    if (name === 'og:image' || name === 'twitter:image') return !given.has('og:image') && !given.has(name);
    if (name === 'twitter:card') return !given.has(name);
    return false;
  };
}

const HEAD_CONTENT = new Set(['title', 'meta', 'link', 'style', 'script', 'base', 'noscript', 'template', 'html', 'head']);

/** Start of the first element that is real body content, when the document has neither head nor body. */
function implicitHeadEnd(index) {
  for (const el of index.elements) {
    if (HEAD_CONTENT.has(el.tag)) continue;
    let parent = el.parent;
    let inside = false;
    while (parent >= 0) {
      const ancestor = index.elements[parent];
      if (!ancestor) break;
      if (HEAD_CONTENT.has(ancestor.tag) && ancestor.tag !== 'html' && ancestor.tag !== 'head') {
        inside = true;
        break;
      }
      parent = ancestor.parent;
    }
    if (!inside) return el.openStart;
  }
  return index.html.length;
}

function inHeadScope(index, el, head, body) {
  if (head) return el !== head && index.within(el, head);
  if (body) return el.openStart < body.openStart;
  return el.openStart < implicitHeadEnd(index);
}

function jsonScript(jsonLd) {
  const list = (Array.isArray(jsonLd) ? jsonLd : jsonLd && typeof jsonLd === 'object' ? [jsonLd] : []).filter((item) => item && typeof item === 'object' && !Array.isArray(item));
  if (!list.length) return '';
  const data = list.length === 1 ? list[0] : list;
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<script type="application/ld+json" data-cms-seo>${json}</script>`;
}

function headTags(head) {
  const tags = [];
  if (head.title) tags.push(`<title>${esc(head.title)}</title>`);
  if (head.description) tags.push(`<meta name="description" content="${esc(head.description)}">`);
  if (head.canonical) {
    const href = safeUrl(head.canonical, { schemes: ['http', 'https'], relative: false });
    if (href) tags.push(`<link rel="canonical" href="${esc(href)}">`);
  }
  if (head.robots) tags.push(`<meta name="robots" content="${esc(head.robots)}">`);
  for (const tag of Array.isArray(head.ogTags) ? head.ogTags : []) {
    const name = String(tag?.property || tag?.name || '');
    if (!tag?.content || !META_PREFIX.test(name)) continue;
    const key = tag.property ? 'property' : 'name';
    tags.push(`<meta ${key}="${esc(name)}" content="${esc(tag.content)}">`);
  }
  const script = jsonScript(head.jsonLd);
  if (script) tags.push(script);
  return tags.join('');
}

function insertAt(index) {
  const head = index.find((el) => el.tag === 'head');
  if (head) return head.innerEnd;
  const html = index.find((el) => el.tag === 'html');
  if (html) return html.openEnd;
  const doctype = /^[\s\uFEFF]*(?:<!--[\s\S]*?-->[\s\uFEFF]*)*<!doctype[^>]*>/i.exec(index.html);
  return doctype ? doctype[0].length : 0;
}

const HEAD_REGION = new Set(['html', 'head', 'meta', 'link', 'title', 'style', 'script', 'base']);
const VOID_REGION = new Set(['meta', 'link', 'base']);
const RAW_REGION = new Set(['script', 'style', 'title']);

function tagNameAt(html, i) {
  const closing = html[i + 1] === '/';
  let j = i + 1 + (closing ? 1 : 0);
  if (j >= html.length || !/[A-Za-z]/.test(html[j])) return null;
  const start = j;
  while (j < html.length && /[A-Za-z0-9:-]/.test(html[j])) j += 1;
  return { closing, name: html.slice(start, j).toLowerCase(), nameEnd: j };
}

/** End of a raw-text element (`script`, `style`, `title`), or -1 when it never closes. */
function rawEnd(html, from, name) {
  const needle = `</${name}`;
  for (let i = from; i < html.length; i += 1) {
    if (html.charCodeAt(i) !== 60) continue;
    let matches = true;
    for (let k = 0; k < needle.length; k += 1) {
      const code = html.charCodeAt(i + k);
      const folded = code >= 65 && code <= 90 ? code + 32 : code;
      if (folded !== needle.charCodeAt(k)) {
        matches = false;
        break;
      }
    }
    if (!matches) continue;
    const after = html[i + needle.length];
    if (after !== '>' && after !== '/' && !/\s/.test(after || '')) continue;
    const gt = html.indexOf('>', i + needle.length);
    if (gt < 0) return -1;
    return gt + 1;
  }
  return -1;
}

function bodyStackOk(stack) {
  if (stack.length === 0) return true;
  if (stack.length === 1) return stack[0] === 'html' || stack[0] === 'head';
  return stack.length === 2 && stack[0] === 'html' && stack[1] === 'head';
}

/**
 * First byte that is not part of the head region, or -1 when that cut is not certain.
 * A real `<body` counts only after a `<head>` start tag, and only when the open elements are `html` and `head`.
 * The byte after `</head>` counts when no `head` is still open and the document has no body.
 * `<![CDATA[` runs through `]]>`. Comments, raw text and uppercase tags are skipped; anything else
 * (no head, a tag that is not head content, a body nested in something else) is not certain.
 * @param {string} html
 * @returns {number}
 */
function headCut(html) {
  const stack = [];
  let headClose = -1;
  let sawHead = false;
  let i = 0;
  while (i < html.length) {
    if (html.charCodeAt(i) !== 60) {
      i += 1;
      continue;
    }
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      if (end < 0) return -1;
      i = end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', i)) {
      const end = html.indexOf(']]>', i + 9);
      if (end < 0) return -1;
      i = end + 3;
      continue;
    }
    if (html.startsWith('<!', i) || html.startsWith('<?', i)) {
      const end = html.indexOf('>', i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    const tag = tagNameAt(html, i);
    if (!tag) {
      i += 1;
      continue;
    }
    let j = tag.nameEnd;
    let quote = '';
    while (j < html.length) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      j += 1;
    }
    if (j >= html.length || quote) return -1;
    const tagEnd = j + 1;
    if (tag.closing) {
      const at = stack.lastIndexOf(tag.name);
      if (at < 0) return -1;
      stack.length = at;
      if (tag.name === 'head' && !stack.includes('head') && bodyStackOk(stack)) headClose = tagEnd;
      i = tagEnd;
      continue;
    }
    if (tag.name === 'body') return sawHead && bodyStackOk(stack) ? i : -1;
    if (!HEAD_REGION.has(tag.name)) return -1;
    if (VOID_REGION.has(tag.name)) {
      i = tagEnd;
      continue;
    }
    stack.push(tag.name);
    if (tag.name === 'head') sawHead = true;
    if (RAW_REGION.has(tag.name)) {
      const end = rawEnd(html, tagEnd, tag.name);
      if (end < 0) return -1;
      stack.pop();
      i = end;
      continue;
    }
    i = tagEnd;
  }
  return headClose;
}

function rewriteHead(html, head) {
  const index = compileHtml(html);
  const headEl = index.find((el) => el.tag === 'head');
  const bodyEl = index.find((el) => el.tag === 'body');
  const keep = keptMeta(head);
  const victims = index.findAll((el) => isManaged(el) && !keep(el) && inHeadScope(index, el, headEl, bodyEl));
  const at = insertAt(index);
  const tags = headTags(head);
  const splicer = new Splicer(index);
  // A zero-width insert at the start of a removed element is swallowed by that removal, so the new tags
  // replace the first element that begins there.
  let placed = false;
  for (const el of victims) {
    if (!placed && el.openStart === at) {
      splicer.replace(el, tags);
      placed = true;
    } else splicer.remove(el);
  }
  if (!placed) splicer.insertAt(at, tags);
  return splicer.apply();
}

/**
 * Replace the managed head tags in `html` (a `<head>` element or a whole document) with `head`.
 * Null or a non-object `head` returns `html` unchanged. Bytes outside the removed tags stay as they were.
 * One `application/ld+json` script with `data-cms-seo` holds the JSON-LD object, or the array when there are several.
 * The body is not parsed: only the bytes up to `<body` (or through `</head>` when there is no body) are indexed,
 * and the rest is joined back unchanged. An uncertain cut parses the whole document.
 * @param {string} html
 * @param {object|null} head
 */
export function applyHead(html, head) {
  if (!head || typeof head !== 'object') return html;
  const text = String(html ?? '');
  const cut = headCut(text);
  if (cut < 0) return rewriteHead(text, head);
  return rewriteHead(text.slice(0, cut), head) + text.slice(cut);
}
