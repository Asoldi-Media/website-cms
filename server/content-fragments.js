/**
 * Content for the page shell: product and post listings, a post, and the not-found and unavailable pages.
 * Every string comes from the storefront table; every value from the catalog or a post is escaped or sanitized.
 * Used when a page kind has no template page bound to it.
 */
import { buildPath } from './routes-map.js';
import { fmt, storefrontStrings } from './i18n/index.js';
import { formatDate } from './format.js';
import { esc, renderBlocks, safeUrl } from './sanitize.js';
import { postExcerpt, priceOf } from './ssr-fill.js';

function table(strings) {
  return strings || storefrontStrings('nb');
}

function productCard(product, ctx, routes) {
  const href = buildPath('product', { slug: product.id }, routes) || '/';
  const image = safeUrl(product.imageUrl);
  const price = priceOf(product, ctx);
  return `<li class="cms-card" data-cms-product="${esc(product.id)}"><a href="${esc(href)}">${image ? `<img src="${esc(image)}" alt="${esc(product.name)}" loading="lazy">` : ''}<span class="cms-card__name">${esc(product.name)}</span></a>${price ? ` <span class="cms-card__price">${esc(price)}</span>` : ''}</li>`;
}

function categoryLinks(categories, ctx, routes) {
  const links = (categories || [])
    .filter((category) => category && category.id && category.name)
    .map((category) => `<li><a href="${esc(buildPath('productCategory', { slug: category.id }, routes) || '/')}">${esc(category.name)}</a></li>`);
  return links.length ? `<nav aria-label="${esc(ctx.categoriesLabel || '')}"><ul>${links.join('')}</ul></nav>` : '';
}

/** The product listing: every product it is given, with links to the product routes. */
export function productIndexFragment({ products = [], categories = [], ctx, routes, strings } = {}) {
  const s = table(strings);
  const list = products.length
    ? `<ul class="cms-grid">${products.map((product) => productCard(product, ctx, routes)).join('')}</ul>`
    : `<p>${esc(s.content.noProducts)}</p>`;
  return `<h1>${esc(s.content.productsTitle)}</h1>${categoryLinks(categories, { categoriesLabel: s.content.productsTitle }, routes)}${list}`;
}

/** One category's products, or the not-found text when `category` is null. */
export function categoryFragment({ category = null, products = [], ctx, routes, strings } = {}) {
  const s = table(strings);
  if (!category) return `<h1>${esc(s.content.categoryNotFoundTitle)}</h1><p>${esc(s.content.categoryNotFoundBody)}</p>`;
  const list = products.length
    ? `<ul class="cms-grid">${products.map((product) => productCard(product, ctx, routes)).join('')}</ul>`
    : `<p>${esc(s.content.noProducts)}</p>`;
  return `<h1>${esc(fmt(s.content.categoryTitle, { name: category.name }))}</h1>${list}`;
}

/** The post listing with title, date and excerpt. */
export function blogIndexFragment({ posts = [], ctx, routes, strings } = {}) {
  const s = table(strings);
  const items = posts.map((post) => {
    const href = buildPath('blogPost', { slug: post.slug }, routes) || '/';
    const when = formatDate(post.publishedAt, { locale: ctx.locale });
    const excerpt = postExcerpt(post);
    return `<li class="cms-post"><h2><a href="${esc(href)}">${esc(post.title)}</a></h2>${when ? `<p class="cms-post__date">${esc(when)}</p>` : ''}${excerpt ? `<p>${esc(excerpt)}</p>` : ''}</li>`;
  });
  return `<h1>${esc(s.content.postsTitle)}</h1>${items.length ? `<ul class="cms-posts">${items.join('')}</ul>` : `<p>${esc(s.content.noPosts)}</p>`}`;
}

/** One post, or the not-found text when `post` is null. */
export function postFragment({ post = null, ctx, strings } = {}) {
  const s = table(strings);
  if (!post) return `<h1>${esc(s.content.postNotFoundTitle)}</h1><p>${esc(s.content.postNotFoundBody)}</p>`;
  const when = formatDate(post.publishedAt, { locale: ctx.locale });
  const meta = [when, post.authorName].filter(Boolean).map(esc).join(' · ');
  const cover = safeUrl(post.featuredImage);
  return `<article><h1>${esc(post.title)}</h1>${meta ? `<p class="cms-post__meta">${meta}</p>` : ''}${cover ? `<img src="${esc(cover)}" alt="">` : ''}${renderBlocks(post.blocks)}</article>`;
}

/** The text of a page that does not exist. */
export function notFoundFragment({ strings } = {}) {
  const s = table(strings);
  return `<h1>${esc(s.content.notFoundTitle)}</h1><p>${esc(s.content.notFoundBody)}</p><p><a href="/">${esc(s.common.backToFront)}</a></p>`;
}

/** The text of a page the server could not build right now. */
export function unavailableFragment({ strings } = {}) {
  const s = table(strings);
  return `<h1>${esc(s.content.unavailableTitle)}</h1><p>${esc(s.content.unavailableBody)}</p>`;
}
