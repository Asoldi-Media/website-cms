/**
 * Server-side fill of template pages. A template page carries `data-cms-slot` marks (and `data-cms-listing`,
 * `data-cms-item`, `data-cms-when`); this module puts the catalog or post data into them before the page is sent, so
 * the first response already holds the real name, price and text, not the template's demo.
 *
 * Everything here is pure: HTML in, HTML out, data passed in. Edits are splices of the page's own text
 * (html-splice.js), so the template's markup outside the filled slots is returned byte for byte. Every value
 * is escaped; rich text goes through the sanitizer (sanitize.js).
 *
 *   fillProduct(html, {product, ...})  -> {html} | {notFound: true}
 *   fillPost(html, {post, ...})        -> {html} | {notFound: true}
 *   fillListings(html, {products, posts, categories, ...})   listing.* slots, data-cms-listing roots
 *   fillPinnedItems(html, {products, ...})                   data-cms-item="product:<id>"
 *   fillCart(html, {...})                                    cart.count, cart.link, cart.total, cart.crossSell
 *   applyWhen(html, ctx)                                     data-cms-when
 *   fillRelated(html, {product, products, ...})              product.related
 *   fillPage(html, {kind, ...})                              all of the above for a page kind
 */
import { compileHtml, HtmlIndex, indexHtml, Splicer } from './html-splice.js';
import { formatDate, formatMoney, parseAmount } from './format.js';
import { descriptionHtml } from './catalog.js';
import { holdsOnlyPhrasing, inlineParagraphs } from './description.js';
import { esc, htmlToText, renderBlocks, safeUrl } from './sanitize.js';
import { productVariants, variantPricing } from './shop/product.js';
import { fillReviewSlots } from './view-models/reviews.js';

const SLOT = 'data-cms-slot';

/**
 * Pages travel between the fill stages either as text or as an already parsed index. A stage that changes nothing
 * hands its input back untouched, so the next stage does not parse the same page again.
 * @param {string|HtmlIndex} page
 */
const ix = (page) => (page instanceof HtmlIndex ? page : indexHtml(page));
const textOf = (page) => (page instanceof HtmlIndex ? page.html : page);
const finish = (sp, page) => (sp.edits.length ? sp.apply() : page);
const MISSING = 'data-cms-missing';

const TEXTS = {
  nb: { contact: 'Kontakt oss', contactShort: 'Kontakt', buy: 'Kjøp', soldOut: 'Utsolgt' },
  en: { contact: 'Contact us', contactShort: 'Contact', buy: 'Buy', soldOut: 'Sold out' },
};

/**
 * Settings every fill reads, built from the seed plus what the request knows.
 * @param {object} seed normalized cms.site.json
 * @param {object} [extra]
 * @param {string} [extra.shopMode] sell | display | closed | none
 * @param {string} [extra.catalogType] menu | tiers | normal
 * @param {{accounts?: boolean, bookings?: boolean}} [extra.features]
 * @param {{count?: number, total?: number|null}} [extra.cart]
 * @param {{buy?: string, related?: string, crossSell?: string}} [extra.fragments] ready-made HTML for the slots the storefront fills
 * @param {string} [extra.categoryId] category the page lists
 * @param {string} [extra.pageTitle]
 * @param {number} [extra.now]
 */
export function makeContext(seed, extra = {}) {
  const language = String(seed?.site?.language || '').toLowerCase().split(/[-_]/)[0];
  const lang = language === 'en' ? 'en' : 'nb';
  const locale = seed?.site?.locale || (lang === 'en' ? 'en-GB' : 'nb-NO');
  return {
    lang,
    locale,
    currency: seed?.site?.currency || (lang === 'en' ? 'USD' : 'NOK'),
    priceFormat: seed?.theme?.priceFormat || null,
    routes: seed?.routes || {},
    catalogType: extra.catalogType || seed?.catalog?.catalogType || 'normal',
    shopMode: extra.shopMode ?? 'sell',
    features: extra.features || {},
    cart: extra.cart || { count: 0, total: null },
    fragments: extra.fragments || {},
    categoryId: extra.categoryId || '',
    pageTitle: extra.pageTitle || '',
    now: extra.now ?? Date.now(),
  };
}

const t = (ctx, key) => (TEXTS[ctx.lang] || TEXTS.nb)[key];
const compact = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const money = (ctx, value) => formatMoney(value, { locale: ctx.locale, currency: ctx.currency, priceFormat: ctx.priceFormat });

function fillRoute(pattern, values, fallback) {
  const route = String(pattern || '');
  if (!route) return fallback;
  return route.replace(/:([A-Za-z]+)/g, (_m, name) => encodeURIComponent(String(values[name] ?? values.id ?? values.slug ?? '')));
}

/** Link to a product page, from the seed routes. */
export function productHref(ctx, product) {
  const id = compact(product?.id);
  return fillRoute(ctx.routes.product, { id, slug: id }, `/products/${encodeURIComponent(id)}`);
}

/** Link to a post page, from the seed routes. */
export function postHref(ctx, post) {
  const slug = compact(post?.slug || post?.id);
  return fillRoute(ctx.routes.blogPost, { id: slug, slug }, `/blog/${encodeURIComponent(slug)}`);
}

/** Link to a category listing, from the seed routes. */
export function categoryHref(ctx, category) {
  const id = compact(category?.id);
  if (ctx.routes.productCategory) return fillRoute(ctx.routes.productCategory, { id, slug: id }, '');
  return `${ctx.routes.productIndex || '/products'}?category=${encodeURIComponent(id)}`;
}

/** Link to the cart, from the seed routes. */
export function cartHref(ctx) {
  return ctx.routes.cart || '/api/cms/cart';
}

// ---------------------------------------------------------------------------------------------------------------
// Slot engine

/**
 * Apply `resolve(slotName, element, index)` to every `data-cms-slot` element of `html`. The resolver returns an action
 * or undefined (leave the element alone). Actions: `{text}`, `{html}` (already safe), `{src, alt}`, `{href}`,
 * `{hide: true}` and `{show: false}` to keep a hidden element hidden.
 */
function runSlots(html, resolve, { skip } = {}) {
  const index = ix(html);
  const sp = new Splicer(index);
  planSlots(sp, index, resolve, skip);
  return finish(sp, html);
}

function planSlots(sp, index, resolve, skip) {
  for (const el of index.elements) {
    const slot = el.attribs[SLOT];
    if (!slot) continue;
    if (skip && skip(el, index)) continue;
    const action = resolve(slot, el, index);
    if (action) applyAction(sp, el, index, action);
  }
}

function backgroundUrl(url) {
  return `url("${String(url).replace(/[\s"'()\\<>]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)}")`;
}

function applyAction(sp, el, index, action) {
  if (action.hide) {
    if (el.attribs[MISSING] === 'keep') return;
    if (!('hidden' in el.attribs)) sp.setAttr(el, 'hidden', true);
    if (!el.void) sp.setInner(el, '');
    if (el.tag === 'img') {
      // A hidden image would still be fetched: drop the template's picture and alt text.
      for (const name of ['src', 'srcset', 'alt']) if (name in el.attribs) sp.setAttr(el, name, null);
    }
    return;
  }
  if ('src' in action) {
    const url = safeUrl(action.src, { schemes: ['http', 'https'] });
    if (!url) return applyAction(sp, el, index, { hide: true });
    if (el.tag === 'img') {
      // A <source> in the same <picture> would win over the img and keep showing the template's picture.
      const picture = index.parentOf(el);
      if (picture?.tag === 'picture') for (const child of index.childrenOf(picture)) if (child.tag === 'source') sp.remove(child);
      sp.setAttr(el, 'src', url);
      if ('srcset' in el.attribs) sp.setAttr(el, 'srcset', null);
      if (action.alt != null) sp.setAttr(el, 'alt', action.alt);
    } else {
      const style = String(el.attribs.style || '').replace(/background-image\s*:[^;]*;?/gi, '').trim().replace(/;$/, '');
      sp.setAttr(el, 'style', `${style ? `${style};` : ''}background-image:${backgroundUrl(url)}`);
    }
  }
  if ('href' in action && action.href) {
    const href = safeUrl(action.href);
    if (href) {
      const target = el.tag === 'a' ? el : index.descendants(el).find((d) => d.tag === 'a');
      if (target) sp.setAttr(target, 'href', href);
    }
  }
  if ('text' in action) sp.setInner(el, esc(action.text));
  if ('html' in action) sp.setInner(el, action.flow && holdsOnlyPhrasing(el.tag) ? inlineParagraphs(action.html) : action.html);
  if ('list' in action) {
    // A list slot that is itself a ul/ol gets the items; any other element gets a list.
    const items = action.list.map((line) => `<li>${line}</li>`).join('');
    sp.setInner(el, el.tag === 'ul' || el.tag === 'ol' ? items : `<ul>${items}</ul>`);
  }
  if (action.hidden) {
    if (!('hidden' in el.attribs)) sp.setAttr(el, 'hidden', true);
  } else if (action.show !== false && 'hidden' in el.attribs) {
    sp.setAttr(el, 'hidden', null);
  }
}

const hideAction = { hide: true };

/** The slot sits in a card another entity fills (a listing item, a pinned item, a related list). */
function insideCard(el, index) {
  let at = index.parentOf(el);
  while (at) {
    if (at.attribs['data-cms-item'] || at.attribs[SLOT] === 'listing.item' || at.attribs[SLOT] === 'listing.group' || at.attribs[SLOT] === 'product.related') return true;
    at = index.parentOf(at);
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// Product data

/** Prices of a product's first (default) variant: `{price, onSale, before}`; works for store rows and public rows. */
export function productPricing(product, ctx) {
  const first = Array.isArray(product?.variants) ? product.variants[0] : null;
  if (first && 'regularPrice' in first) {
    return { price: first.price, onSale: !!first.onSale, before: first.onSale ? first.beforePrice : null };
  }
  const pricing = variantPricing(product, productVariants(product)[0] || null, ctx.now);
  return { price: pricing.price, onSale: pricing.onSale, before: pricing.onSale ? pricing.beforePrice : null };
}

/** The price text of a product card: its own label, else the formatted price of the first variant, else ''. */
export function priceOf(product, ctx) {
  const label = compact(product?.priceLabel);
  if (label) return label;
  const { price } = productPricing(product, ctx);
  const raw = price ?? product?.price;
  if (raw == null || raw === '') return '';
  const amount = parseAmount(raw);
  if (!Number.isNaN(amount) && amount === 0) return '';
  return money(ctx, raw);
}

/** Text for the compare-at price, only from a real førpris of a product on sale; '' otherwise. */
export function comparePriceText(product, ctx) {
  if (product?.contactInsteadOfPrice) return '';
  const { price, onSale, before } = productPricing(product, ctx);
  if (!onSale || typeof before !== 'number' || typeof price !== 'number' || !(before > price)) return '';
  return money(ctx, before);
}

function categoryName(product, categories) {
  const id = compact(product?.categoryId);
  if (!id) return '';
  for (const category of categories || []) if (String(category.id) === id) return compact(category.name);
  return '';
}

function productBuyHref(ctx, product) {
  return product?.buyable ? `/api/cms/shop/product/${encodeURIComponent(compact(product.id))}` : productHref(ctx, product);
}

const escLines = (items) => items.map((item) => esc(compact(item)));

/** Slot actions for the `product.*` slots of one product. */
function productActions(product, ctx, categories) {
  const contact = !!product?.contactInsteadOfPrice;
  const soldOut = !!product?.soldOut;
  const priceText = contact ? '' : priceOf(product, ctx);
  const compare = comparePriceText(product, ctx);
  const description = descriptionHtml(product?.description);
  const included = (product?.included || []).map(compact).filter(Boolean);
  const extras = (product?.extraTexts || []).map(compact).filter(Boolean);
  const options = product?.extraOptions || [];
  const stock = product?.stockQty !== '' && product?.stockQty != null ? String(product.stockQty) : '';
  const category = categoryName(product, categories);
  const subtitle = compact(product?.subtitle);
  const allergens = compact(product?.allergens);
  const image = compact(product?.imageUrl);
  const optionLines = options.map((o) => `${esc(compact(o.name))}${o.price ? ` \u2014 ${esc(money(ctx, o.price))}` : ''}`);
  const map = {
    'product.name': { text: compact(product?.name) },
    'product.subtitle': subtitle ? { text: subtitle } : hideAction,
    'product.image': image ? { src: image, alt: compact(product?.name) } : hideAction,
    'product.price': priceText ? { text: priceText } : hideAction,
    'product.comparePrice': compare ? { text: compare } : hideAction,
    'product.contactInsteadOfPrice': contact ? { text: compact(product?.cta) || t(ctx, 'contact') } : hideAction,
    'product.description': description ? { html: description, flow: true } : hideAction,
    'product.included': included.length ? { list: escLines(included) } : hideAction,
    'product.allergens': allergens ? { text: allergens } : hideAction,
    'product.extraTexts': extras.length ? { html: extras.map((line) => `<p>${esc(line)}</p>`).join('') } : hideAction,
    'product.extraOptions': optionLines.length ? { list: optionLines } : hideAction,
    'product.cta': contact ? hideAction : { text: compact(product?.cta) || t(ctx, 'buy'), href: productBuyHref(ctx, product) },
    'product.stockQty': stock ? { text: stock } : hideAction,
    'product.soldOut': soldOut ? { text: t(ctx, 'soldOut') } : hideAction,
    'product.category': category ? { text: category } : hideAction,
    'product.href': { href: productHref(ctx, product) },
    'product.buy': ctx.fragments.buy ? { html: ctx.fragments.buy } : hideAction,
  };
  return { map, compareValid: !!compare };
}

/** Slot actions for the `listing.item.*` slots of one product. */
function productItemActions(product, ctx, categories) {
  const contact = !!product?.contactInsteadOfPrice;
  const href = productHref(ctx, product);
  const priceText = contact ? compact(product?.cta) || t(ctx, 'contactShort') : priceOf(product, ctx);
  const compare = comparePriceText(product, ctx);
  const image = compact(product?.imageUrl);
  const category = categoryName(product, categories);
  const map = {
    'listing.item.name': { text: compact(product?.name) },
    'listing.item.image': image ? { src: image, alt: compact(product?.name) } : hideAction,
    'listing.item.price': priceText ? { text: priceText } : hideAction,
    'listing.item.href': { href },
    'listing.item.cta': contact ? hideAction : { text: compact(product?.cta) || t(ctx, 'buy'), href: productBuyHref(ctx, product) },
    'listing.item.category': category ? { text: category } : hideAction,
    'listing.item.comparePrice': compare ? { text: compare } : hideAction,
    'listing.item.soldOut': product?.soldOut ? { text: t(ctx, 'soldOut') } : hideAction,
  };
  return { map, href, compareValid: !!compare };
}

// ---------------------------------------------------------------------------------------------------------------
// Post data

function coverUrl(post) {
  if (compact(post?.featuredImage)) return compact(post.featuredImage);
  for (const block of post?.blocks || []) if (block && block.type === 'image' && compact(block.url)) return compact(block.url);
  return '';
}

/** The written excerpt of a post, else the start of its first text block. */
export function postExcerpt(post) {
  const clip = (text) => (text.length > 160 ? `${text.slice(0, 159)}…` : text);
  if (compact(post?.excerpt)) return clip(compact(post.excerpt));
  const first = (post?.blocks || []).find((block) => block && block.type !== 'image');
  return clip(htmlToText(String(first?.text ?? first?.html ?? '')));
}

function postActions(post, ctx) {
  const when = formatDate(post?.publishedAt, { locale: ctx.locale });
  const body = renderBlocks(post?.blocks);
  const author = compact(post?.authorName);
  const excerpt = postExcerpt(post);
  const cover = coverUrl(post);
  return {
    'post.title': { text: compact(post?.title) },
    'post.slug': { text: compact(post?.slug) },
    'post.authorName': author ? { text: author } : hideAction,
    'post.publishedAt': when ? { text: when } : hideAction,
    'post.body': body ? { html: body } : hideAction,
    'post.href': { href: postHref(ctx, post) },
    'post.excerpt': excerpt ? { text: excerpt } : hideAction,
    'post.featuredImage': cover ? { src: cover, alt: compact(post?.title) } : hideAction,
  };
}

function postItemActions(post, ctx) {
  const href = postHref(ctx, post);
  const when = formatDate(post?.publishedAt, { locale: ctx.locale });
  const cover = coverUrl(post);
  const excerpt = postExcerpt(post);
  const author = compact(post?.authorName);
  return {
    map: {
      'listing.item.name': { text: compact(post?.title) },
      'listing.item.image': cover ? { src: cover, alt: compact(post?.title) } : hideAction,
      'listing.item.href': { href },
      'listing.item.excerpt': excerpt ? { text: excerpt } : hideAction,
      'listing.item.date': when ? { text: when } : hideAction,
      'listing.item.author': author ? { text: author } : hideAction,
    },
    href,
    compareValid: false,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The førpris rule: a card without a real førpris keeps no compare-at price

const WAS_LABEL = '(?:før(?:pris)?|was|opprinnelig(?:\\s+pris)?|ordinær(?:\\s+pris)?|ordinar(?:\\s+pris)?|tidligere(?:\\s+pris)?|normalpris)';
const AMOUNT = '(?:(?:kr\\.?|[$€£])\\s*)?-?\\d[\\d\\s.,]*(?:,-|:-|\\s*kr\\.?|\\s*nok|\\s*,-)?';
const WAS_PRICE = new RegExp(`^${WAS_LABEL}\\s*:?\\s*${AMOUNT}$`, 'i');
const PRICE_ONLY = new RegExp(`^(?:[$€£]\\s*)?${AMOUNT}(?:\\s*[$€£])?$`, 'i');
const WAS_LABEL_ONLY = new RegExp(`^(?:${WAS_LABEL}|\\s|:)*$`, 'i');

const CARD_SLOTS = new Set(['listing.item', 'listing.group', 'product.related']);

function hasSlot(el, index) {
  return !!el.attribs[SLOT] || index.descendants(el).some((d) => !!d.attribs[SLOT]);
}

function isStrikeLike(el, index) {
  if (el.void || hasSlot(el, index) || index.descendants(el).length > 3) return false;
  const text = index.textOf(el);
  if (!text || text.length > 40 || !/\d/.test(text)) return false;
  if (WAS_PRICE.test(text)) return true;
  const classes = String(el.attribs.class || '').toLowerCase().split(/\s+/);
  const struck = el.tag === 's' || el.tag === 'del' || el.tag === 'strike' || /line-through/i.test(String(el.attribs.style || '')) || classes.some((c) => /line-through|strike/.test(c));
  return struck && PRICE_ONLY.test(text);
}

/**
 * Remove the template's own compare-at price from a bound card. When the card has no real førpris, the compare-at
 * slot is also left empty and a bare "Før" label around it is removed.
 * @param {string} html the card (or the page, for a product page)
 * @param {{valid: boolean, skipCards?: boolean}} options
 */
const PRICE_SLOTS = new Set(['product.price', 'product.comparePrice']);
/** Largest block that still counts as "the price area" of a product page, in elements. */
const PRICE_BLOCK_MAX = 40;

/**
 * On a whole page, a static struck price belongs to the product only when it sits in the small block that also holds
 * the product's price slot; a promo in the footer or a banner is the template's own content and stays.
 */
function priceBlockTest(index) {
  const holders = new Set();
  for (const slot of index.elements) {
    if (!PRICE_SLOTS.has(slot.attribs[SLOT])) continue;
    for (let at = index.parentOf(slot); at && !holders.has(at.i); at = index.parentOf(at)) holders.add(at.i);
  }
  return (el) => {
    const block = index.closest(el, (a) => a.i !== el.i && holders.has(a.i));
    if (!block || block.tag === 'body' || block.tag === 'html') return false;
    // A big info column still owns a struck price that sits directly in it, next to the wrapper of the price slot.
    return index.descendants(block).length <= PRICE_BLOCK_MAX || index.parentOf(el)?.i === block.i;
  };
}

function cleanComparePrice(html, options) {
  const index = ix(html);
  const sp = new Splicer(index);
  return planCleanComparePrice(sp, index, options) ? sp.apply() : html;
}

/** The edits of cleanComparePrice, planned on a splicer the caller owns. True when it planned any. */
function planCleanComparePrice(sp, index, { valid, skipCards = false }) {
  let changed = false;
  const remove = (el) => {
    sp.remove(el);
    changed = true;
  };
  // A slot that is a card itself (a listing item, a group, a related list) holds the card's other content.
  const inLeafSlot = (el) => !!index.closest(el, (a) => !!a.attribs[SLOT] && !CARD_SLOTS.has(a.attribs[SLOT]));
  const inPriceBlock = skipCards ? priceBlockTest(index) : null;
  const staticStrike = index.elements.filter((el) => !inLeafSlot(el) && (!skipCards || !insideCard(el, index)) && isStrikeLike(el, index) && (!inPriceBlock || inPriceBlock(el)));
  // Leaf-most only: a wrapper that merely holds a struck price is reached through its child.
  for (const el of staticStrike) if (!staticStrike.some((other) => other !== el && index.within(other, el))) remove(el);
  if (!valid) {
    for (const slot of index.elements) {
      const name = slot.attribs[SLOT];
      if ((name !== 'product.comparePrice' && name !== 'listing.item.comparePrice') || (skipCards && insideCard(slot, index))) continue;
      const wrapper = index.parentOf(slot);
      if (wrapper && wrapper.tag !== 'body' && !wrapper.attribs[SLOT]) {
        const own = index.slice(wrapper.innerStart, slot.openStart) + index.slice(slot.end, wrapper.innerEnd);
        const siblings = index.childrenOf(wrapper);
        if (siblings.length === 1 && WAS_LABEL_ONLY.test(own.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim()) && own.trim() !== '') {
          remove(wrapper);
          continue;
        }
        // A label in an element of its own right before the slot ('<small>Før</small> <s slot>').
        const before = siblings.filter((sibling) => sibling.end <= slot.openStart).pop();
        if (before && !hasSlot(before, index) && index.slice(before.end, slot.openStart).trim() === '') {
          const text = index.textOf(before);
          if (text && WAS_LABEL_ONLY.test(text)) remove(before);
        }
      }
    }
  }
  return changed;
}

// ---------------------------------------------------------------------------------------------------------------
// Cards: one template filled for one entity

/** Fill one card (a listing item or a pinned block): its slots, the compare-at rule and visibility. */
function fillCard(cardHtml, { map, href, compareValid, rootIsItem = false }) {
  const filled = runSlots(cardHtml, (slot, el) => {
    if (slot === 'listing.item' && rootIsItem) return el.tag === 'a' && href ? { href } : {};
    return map[slot];
  }, {
    skip: (el, index) => {
      // A nested card fills itself; slots inside it are not this card's.
      let at = index.parentOf(el);
      while (at) {
        if (at.i !== 0 && (at.attribs['data-cms-item'] || at.attribs[SLOT] === 'listing.item') && at.openStart > 0) return true;
        at = index.parentOf(at);
      }
      return false;
    },
  });
  return cleanComparePrice(filled, { valid: compareValid });
}

// ---------------------------------------------------------------------------------------------------------------
// Listings

function parseQuery(value) {
  const out = { source: '', category: '', ids: [], limit: 0, group: '' };
  if (!value) return out;
  let params;
  try {
    params = new URLSearchParams(String(value));
  } catch {
    return out;
  }
  out.source = compact(params.get('source')).toLowerCase();
  out.category = compact(params.get('category'));
  out.ids = compact(params.get('ids')).split(',').map(compact).filter(Boolean);
  const limit = Number(params.get('limit'));
  out.limit = Number.isInteger(limit) && limit > 0 ? limit : 0;
  out.group = compact(params.get('group')).toLowerCase();
  return out;
}

const slugOf = (text) =>
  compact(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

function categoryMatches(category, wanted) {
  if (!wanted) return true;
  const w = wanted.toLowerCase();
  return String(category.id).toLowerCase() === w || compact(category.name).toLowerCase() === w || slugOf(category.name) === slugOf(w);
}

/** Items a listing shows after the `data-cms-listing` query and the page's own category are applied. */
export function selectItems(all, query, { kind, categories = [], categoryId = '' } = {}) {
  let items = Array.isArray(all) ? [...all] : [];
  if (query.ids.length) {
    const byId = new Map(items.map((item) => [String(kind === 'post' ? item.slug || item.id : item.id), item]));
    items = query.ids.map((id) => byId.get(id)).filter(Boolean);
  }
  const wanted = query.category || categoryId;
  if (kind === 'product' && wanted) {
    const ids = new Set(categories.filter((category) => categoryMatches(category, wanted)).map((category) => String(category.id)));
    items = items.filter((item) => ids.has(String(item.categoryId)));
  }
  if (query.limit) items = items.slice(0, query.limit);
  return items;
}

function topLevelItems(index, scope) {
  return index.findAll((el) => el.attribs[SLOT] === 'listing.item', scope || undefined).filter((el) => {
    let at = index.parentOf(el);
    while (at && (!scope || at.i >= scope.i)) {
      if (at.attribs[SLOT] === 'listing.item') return false;
      at = index.parentOf(at);
    }
    return true;
  });
}

function actionsFor(kind, item, ctx, categories) {
  return kind === 'post' ? postItemActions(item, ctx) : productItemActions(item, ctx, categories);
}

function cardsHtml(templateHtml, items, kind, ctx, categories) {
  return items.map((item) => fillCard(templateHtml, { ...actionsFor(kind, item, ctx, categories), rootIsItem: true })).join('');
}

/** Replace the item templates inside `scope` of a page, in place, with filled cards (or nothing). */
function planItems(sp, index, scope, items, kind, ctx, categories) {
  const templates = topLevelItems(index, scope);
  if (!templates.length) return;
  const first = templates[0];
  sp.replace(first, cardsHtml(index.slice(first.openStart, first.end), items, kind, ctx, categories));
  for (const extra of templates.slice(1)) sp.remove(extra);
}

function planEmpty(sp, index, scope, count) {
  for (const el of index.findAll((e) => e.attribs[SLOT] === 'listing.empty', scope || undefined)) {
    if (count === 0) {
      if ('hidden' in el.attribs) sp.setAttr(el, 'hidden', null);
    } else if (!('hidden' in el.attribs)) {
      sp.setAttr(el, 'hidden', true);
    }
  }
}

function planExtras(sp, index, scope, count) {
  if (!count) return;
  for (const el of index.findAll((e) => 'data-cms-listing-extra' in e.attribs, scope || undefined)) sp.remove(el);
}

function planFilters(sp, index, scope, categories, ctx) {
  for (const filter of index.findAll((e) => e.attribs[SLOT] === 'listing.filter', scope || undefined)) {
    if (filter.void) continue;
    const children = index.childrenOf(filter);
    const links = categories.map((category) => ({ name: compact(category.name), href: categoryHref(ctx, category), active: !!ctx.categoryId && categoryMatches(category, ctx.categoryId) }));
    if (!links.length) {
      sp.setInner(filter, '');
      continue;
    }
    if (children.length) {
      const template = index.slice(children[0].openStart, children[0].end);
      const rest = children.slice(1);
      sp.replace(children[0], links.map((link) => fillLink(template, link)).join(''));
      for (const extra of rest) sp.remove(extra);
    } else {
      sp.setInner(filter, links.map((link) => `<a href="${esc(link.href)}"${link.active ? ' aria-current="page"' : ''}>${esc(link.name)}</a>`).join(' '));
    }
  }
}

function fillLink(templateHtml, link) {
  const index = indexHtml(templateHtml);
  const sp = new Splicer(index);
  const root = index.elements.find((el) => el.parent === -1) || index.elements[0];
  if (!root) return templateHtml;
  const anchor = root.tag === 'a' ? root : index.descendants(root).find((el) => el.tag === 'a') || root;
  if (anchor.tag === 'a') sp.setAttr(anchor, 'href', link.href);
  sp.setInner(anchor, esc(link.name));
  if (link.active) sp.setAttr(root, 'aria-current', 'page');
  else if ('aria-current' in root.attribs) sp.setAttr(root, 'aria-current', null);
  return sp.apply();
}

function groupItems(items, categories) {
  const byCategory = new Map();
  for (const item of items) {
    const key = String(item.categoryId || '');
    if (!byCategory.has(key)) byCategory.set(key, []);
    byCategory.get(key).push(item);
  }
  const groups = [];
  const ordered = [...categories].sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
  for (const category of ordered) {
    const rows = byCategory.get(String(category.id));
    if (rows?.length) groups.push({ name: compact(category.name), items: rows });
    byCategory.delete(String(category.id));
  }
  const rest = [...byCategory.values()].flat();
  if (rest.length) groups.push({ name: '', items: rest });
  return groups;
}

function fillGroup(groupHtml, group, kind, ctx, categories) {
  const named = runSlots(groupHtml, (slot) => (slot === 'listing.group.name' ? (group.name ? { text: group.name } : hideAction) : undefined));
  const index = indexHtml(named);
  const sp = new Splicer(index);
  planItems(sp, index, null, group.items, kind, ctx, categories);
  planExtras(sp, index, null, group.items.length);
  return sp.apply();
}

/**
 * Fill the listing slots of a page. A `data-cms-listing` element is its own listing (`source`, `category`, `ids`,
 * `limit`, `group`); without one the whole page is one listing, taken from `ctx.listingSource` ('catalog' or
 * 'posts'). A `listing.group` element makes the listing grouped by category.
 * @param {string} html
 * @param {{products?: object[], posts?: object[], categories?: object[], ctx: object, source?: 'catalog'|'posts'}} data
 */
export function fillListings(html, { products = [], posts = [], categories = [], ctx, source = '' }) {
  const index = ix(html);
  const roots = index.findAll((el) => 'data-cms-listing' in el.attribs).filter((el) => !index.closest(index.parentOf(el), (a) => 'data-cms-listing' in a.attribs));
  const sp = new Splicer(index);
  let hasProducts = false;
  const jobs = roots.map((scope) => ({ scope, query: parseQuery(scope.attribs['data-cms-listing']) }));
  if (!jobs.length) {
    if (!source || !index.find((el) => /^listing\./.test(el.attribs[SLOT] || ''))) return html;
    jobs.push({ scope: null, query: parseQuery('') });
  }
  for (const { scope, query } of jobs) {
    const kind = (query.source || source) === 'posts' ? 'post' : 'product';
    if (kind === 'product') hasProducts = true;
    const all = kind === 'post' ? posts : products;
    const items = selectItems(all, query, { kind, categories, categoryId: query.ids.length ? '' : ctx.categoryId });
    const groupTemplates = index.findAll((el) => el.attribs[SLOT] === 'listing.group', scope || undefined);
    if (groupTemplates.length && kind === 'product' && query.group !== 'none') {
      const groups = groupItems(items, categories);
      const template = index.slice(groupTemplates[0].openStart, groupTemplates[0].end);
      sp.replace(groupTemplates[0], groups.map((group) => fillGroup(template, group, kind, ctx, categories)).join(''));
      for (const extra of groupTemplates.slice(1)) sp.remove(extra);
    } else {
      planItems(sp, index, scope, items, kind, ctx, categories);
    }
    planEmpty(sp, index, scope, items.length);
    planExtras(sp, index, scope, items.length);
  }
  // Category links sit anywhere on the page, not only inside a listing; they list the categories that have products.
  if (hasProducts) {
    const used = new Set(products.map((product) => String(product.categoryId)));
    planFilters(sp, index, null, categories.filter((category) => used.has(String(category.id))), ctx);
  }
  return finish(sp, html);
}

// ---------------------------------------------------------------------------------------------------------------
// Pinned items

/**
 * Fill every `data-cms-item="product:<id>"` block with that product. A block whose product does not exist is hidden,
 * or left as it is when it carries `data-cms-missing="keep"`.
 */
export function fillPinnedItems(html, { products = [], categories = [], ctx }) {
  const index = ix(html);
  const pinned = index.findAll((el) => /^product:[\w-]+$/.test(el.attribs['data-cms-item'] || ''));
  if (!pinned.length) return html;
  const sp = new Splicer(index);
  const byId = new Map(products.map((product) => [String(product.id), product]));
  for (const el of pinned) {
    const product = byId.get(el.attribs['data-cms-item'].slice('product:'.length));
    if (!product) {
      if (el.attribs[MISSING] === 'keep') continue;
      if (!('hidden' in el.attribs)) sp.setAttr(el, 'hidden', true);
      if (!el.void) sp.setInner(el, '');
      continue;
    }
    const full = productActions(product, ctx, categories);
    const item = productItemActions(product, ctx, categories);
    sp.replace(el, fillCard(index.slice(el.openStart, el.end), { map: { ...full.map, ...item.map }, href: item.href, compareValid: full.compareValid }));
  }
  return finish(sp, html);
}

// ---------------------------------------------------------------------------------------------------------------
// data-cms-when

/** Show or hide `data-cms-when` elements for the catalog type, shop mode and features of this request. */
export function applyWhen(html, ctx, { catalogType = '' } = {}) {
  const index = ix(html);
  const whens = index.findAll((el) => 'data-cms-when' in el.attribs);
  if (!whens.length) return html;
  const active = new Set(['all', catalogType || ctx.catalogType || 'normal']);
  if (ctx.shopMode) active.add(ctx.shopMode);
  if (ctx.features?.accounts) active.add('accounts');
  if (ctx.features?.bookings) active.add('bookings');
  const sp = new Splicer(index);
  for (const el of whens) {
    const allowed = compact(el.attribs['data-cms-when']).split('|').map(compact).filter(Boolean);
    if (!allowed.length) continue;
    const show = allowed.some((value) => active.has(value));
    if (show && 'hidden' in el.attribs) sp.setAttr(el, 'hidden', null);
    if (!show && !('hidden' in el.attribs)) sp.setAttr(el, 'hidden', true);
  }
  return finish(sp, html);
}

// ---------------------------------------------------------------------------------------------------------------
// Cart, related, page title

/** `cart.count`, `cart.link`, `cart.total` and `cart.crossSell`. */
export function fillCart(html, { ctx }) {
  return runSlots(html, cartResolver(ctx));
}

function cartResolver(ctx) {
  const count = Math.max(0, Math.floor(Number(ctx.cart?.count) || 0));
  const total = ctx.cart?.total;
  return (slot) => {
    if (slot === 'cart.count') return count > 0 ? { text: String(count) } : { text: '0', hidden: true };
    if (slot === 'cart.link') return { href: cartHref(ctx) };
    if (slot === 'cart.total') return total == null ? hideAction : { text: money(ctx, total) };
    if (slot === 'cart.crossSell') return ctx.fragments.crossSell ? { html: ctx.fragments.crossSell } : hideAction;
    return undefined;
  };
}

/** Products related to `product`: the ids it names, else up to `limit` others of its category. */
export function relatedProducts(product, products, { limit = 4, ids = null } = {}) {
  const others = (products || []).filter((p) => String(p.id) !== String(product?.id));
  const named = ids || product?.relatedIds;
  if (Array.isArray(named) && named.length) {
    const byId = new Map(others.map((p) => [String(p.id), p]));
    return named.map((id) => byId.get(String(id))).filter(Boolean).slice(0, limit);
  }
  const category = compact(product?.categoryId);
  return others.filter((p) => category && compact(p.categoryId) === category).slice(0, limit);
}

/** The `product.related` slot: a ready-made fragment, else the cards of its own `listing.item` template. */
export function fillRelated(html, { product, products = [], categories = [], ctx }) {
  const index = ix(html);
  const slots = index.findAll((el) => el.attribs[SLOT] === 'product.related');
  if (!slots.length) return html;
  const sp = new Splicer(index);
  const items = relatedProducts(product, products, { ids: ctx.relatedIds });
  for (const slot of slots) {
    if (ctx.fragments.related) {
      sp.setInner(slot, ctx.fragments.related);
      if ('hidden' in slot.attribs) sp.setAttr(slot, 'hidden', null);
    } else if (items.length && topLevelItems(index, slot).length) {
      planItems(sp, index, slot, items, 'product', ctx, categories);
      if ('hidden' in slot.attribs) sp.setAttr(slot, 'hidden', null);
    } else if (slot.attribs[MISSING] !== 'keep') {
      if (!('hidden' in slot.attribs)) sp.setAttr(slot, 'hidden', true);
      sp.setInner(slot, '');
    }
  }
  return finish(sp, html);
}

function titleResolver(ctx) {
  return (slot) => (slot === 'page.title' && ctx.pageTitle ? { text: ctx.pageTitle } : undefined);
}

/**
 * The last stage of every page fill, in one parse and one splice: the entity's own slots (outside cards), the compare-at
 * rule, the cart slots, the page title and the `data-cms-ssr` mark.
 * @param {string|HtmlIndex} page
 * @param {{ctx: object, map?: object, compare?: {valid: boolean}}} options
 * @returns {string}
 */
function finishPage(page, { ctx, map = null, compare = null }) {
  const index = ix(page);
  const sp = new Splicer(index);
  const cart = cartResolver(ctx);
  const title = titleResolver(ctx);
  planSlots(sp, index, (slot, el) => cart(slot) || title(slot) || (map && !insideCard(el, index) ? map[slot] : undefined));
  if (compare) planCleanComparePrice(sp, index, { valid: compare.valid, skipCards: true });
  const root = index.find((el) => el.tag === 'html');
  if (root) sp.setAttr(root, 'data-cms-ssr', '1');
  return sp.edits.length ? sp.apply() : textOf(page);
}

/** `<html data-cms-ssr="1">`, so the browser runtime knows the page is filled. */
export function markSsr(html) {
  const index = ix(html);
  const root = index.find((el) => el.tag === 'html');
  if (!root || root.attribs['data-cms-ssr'] === '1') return textOf(html);
  const sp = new Splicer(index);
  sp.setAttr(root, 'data-cms-ssr', '1');
  return sp.apply();
}

// ---------------------------------------------------------------------------------------------------------------
// Entity pages

/**
 * A product page. Returns `{notFound: true}` for an unknown product. The product's own slots, the compare-at rule,
 * `product.buy`/`product.related`, pinned items and listings inside the page, `data-cms-when` and the cart slots are all
 * filled; the result carries `<html data-cms-ssr="1">`.
 */
export function fillProduct(html, { product, products = [], categories = [], ctx }) {
  if (!product) return { notFound: true };
  const { map, compareValid } = productActions(product, ctx, categories);
  let out = applyWhen(compileHtml(html), ctx, { catalogType: product.productType || ctx.catalogType });
  out = fillPinnedItems(out, { products, categories, ctx });
  out = fillRelated(out, { product, products, categories, ctx });
  out = fillListings(out, { products, categories, ctx });
  return { html: finishPage(out, { ctx, map, compare: { valid: compareValid } }) };
}

/** A blog post page. Returns `{notFound: true}` for an unknown post. */
export function fillPost(html, { post, posts = [], products = [], categories = [], ctx }) {
  if (!post) return { notFound: true };
  const map = postActions(post, ctx);
  let out = applyWhen(compileHtml(html), ctx);
  out = fillPinnedItems(out, { products, categories, ctx });
  out = fillListings(out, { products, posts, categories, ctx });
  return { html: finishPage(out, { ctx, map }) };
}

/**
 * Any template page: listings, pinned items, `data-cms-when`, cart slots and the page title. For a listing page kind the
 * whole page is the listing; pass `kind` as the page kind of the seed.
 */
export function fillPage(html, { kind = '', products = [], posts = [], categories = [], ctx }) {
  const source = kind === 'blog-index' ? 'posts' : kind === 'product-index' || kind === 'product-category' ? 'catalog' : '';
  let out = applyWhen(compileHtml(html), ctx);
  out = fillPinnedItems(out, { products, categories, ctx });
  out = fillListings(out, { products, posts, categories, ctx, source });
  const page = finishPage(out, { ctx });
  if (typeof page === 'string' && /data-cms-slot\s*=\s*["']reviews\./i.test(page)) {
    return { html: fillReviewSlots(page, ctx?.reviews || null) };
  }
  return { html: page };
}
