/**
 * Content for the page shell: product and post listings, a post, and the not-found and unavailable pages.
 * Every string comes from the storefront table; every value from the catalog or a post is escaped or sanitized.
 * Used when a page kind has no template page bound to it.
 */
import { buildPath } from './routes-map.js';
import { fmt, storefrontStrings } from './i18n/index.js';
import { formatDate } from './format.js';
import { guardNetworkLinks } from './partner-links.js';
import { esc, renderBlocks, safeUrl, sanitizePulled } from './sanitize.js';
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

/**
 * The page links of a paged listing: previous, numbered pages and next, as a `nav`. Page 1 has no query. Empty text
 * for one page or fewer.
 */
export function pagerHtml({ page = 1, pages = 1, basePath = '/', strings } = {}) {
  if (!(pages > 1)) return '';
  const s = table(strings);
  const href = (n) => esc(n <= 1 ? basePath : `${basePath}?page=${n}`);
  const links = [];
  if (page > 1) links.push(`<a rel="prev" href="${href(page - 1)}">${esc(s.content.pagerPrev)}</a>`);
  for (let n = 1; n <= pages; n += 1) links.push(n === page ? `<span aria-current="page">${n}</span>` : `<a href="${href(n)}">${n}</a>`);
  if (page < pages) links.push(`<a rel="next" href="${href(page + 1)}">${esc(s.content.pagerNext)}</a>`);
  return `<nav class="cms-pager" aria-label="${esc(s.content.pagerLabel)}">${links.join(' ')}</nav>`;
}

/** Display name of a stored category slug: hyphens become spaces, the first letter is upper case. */
export function postCategoryLabel(slug) {
  const text = String(slug || '').replace(/-/g, ' ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

function blogCategoryHref(slug, routes) {
  return buildPath('blogCategory', { slug }, routes) || '';
}

/** Category archive links. Empty unless category links are on, the post stores categories, and the archive route resolves. */
function postCategoryLinks(post, ctx, routes) {
  if (ctx?.blogCategoryLinks !== true || !Array.isArray(post?.categories)) return '';
  const links = [];
  for (const slug of post.categories) {
    const href = slug ? blogCategoryHref(slug, routes) : '';
    if (!href) continue;
    links.push(`<a href="${esc(href)}">${esc(postCategoryLabel(slug))}</a>`);
  }
  return links.length ? `<p class="cms-post__categories">${links.join(', ')}</p>` : '';
}

function postListItem(post, ctx, routes) {
  const href = buildPath('blogPost', { slug: post.slug }, routes) || '/';
  const when = formatDate(post.publishedAt, { locale: ctx?.locale });
  const excerpt = postExcerpt(post);
  return `<li class="cms-post"><h2><a href="${esc(href)}">${esc(post.title)}</a></h2>${when ? `<p class="cms-post__date">${esc(when)}</p>` : ''}${excerpt ? `<p>${esc(excerpt)}</p>` : ''}${postCategoryLinks(post, ctx, routes)}</li>`;
}

/**
 * The blog categories that the given posts name: one `{ id, name }` per stored slug, in first-seen order. The same rule
 * as the archive route, which answers a slug while some public post carries it in `categories`, so pass the public posts.
 */
export function blogCategoriesWithPosts(posts = []) {
  const seen = new Set();
  const out = [];
  for (const post of posts || []) {
    if (!Array.isArray(post?.categories)) continue;
    for (const slug of post.categories) {
      if (typeof slug !== 'string' || slug === '' || seen.has(slug)) continue;
      seen.add(slug);
      out.push({ id: slug, name: postCategoryLabel(slug) });
    }
  }
  return out;
}

/**
 * The category nav of the blog index: one link per category to its archive, labelled like the product nav. Empty unless
 * category links are on (`blog.categoryLinks`), and a category whose archive route does not resolve gets no link.
 */
function blogCategoryNav(categories, ctx, routes, label) {
  if (ctx?.blogCategoryLinks !== true) return '';
  const links = [];
  for (const category of categories || []) {
    if (!category?.id || !category.name) continue;
    const href = blogCategoryHref(category.id, routes);
    if (!href) continue;
    links.push(`<li><a href="${esc(href)}">${esc(category.name)}</a></li>`);
  }
  return links.length ? `<nav aria-label="${esc(label)}"><ul>${links.join('')}</ul></nav>` : '';
}

/**
 * The post listing with title, date and excerpt. `categories` (see blogCategoriesWithPosts) gives the category nav under
 * the title. `pager` is the nav html of a paged listing.
 */
export function blogIndexFragment({ posts = [], categories = [], ctx, routes, strings, pager = '' } = {}) {
  const s = table(strings);
  const items = posts.map((post) => postListItem(post, ctx, routes));
  return `<h1>${esc(s.content.postsTitle)}</h1>${blogCategoryNav(categories, ctx, routes, s.content.categoriesLabel)}${items.length ? `<ul class="cms-posts">${items.join('')}</ul>${pager}` : `<p>${esc(s.content.noPosts)}</p>`}`;
}

/** One category's posts. The heading names the category. `pager` is the same nav as the blog index. */
export function blogCategoryFragment({ category = null, posts = [], ctx, routes, strings, pager = '' } = {}) {
  const s = table(strings);
  if (!category) return `<h1>${esc(s.content.categoryNotFoundTitle)}</h1><p>${esc(s.content.categoryNotFoundBody)}</p>`;
  const items = posts.map((post) => postListItem(post, ctx, routes));
  const list = items.length ? `<ul class="cms-posts">${items.join('')}</ul>${pager}` : `<p>${esc(s.content.noPosts)}</p>`;
  return `<h1>${esc(fmt(s.content.categoryTitle, { name: category.name }))}</h1>${list}`;
}

/** One post, or the not-found text when `post` is null. */
export function postFragment({ post = null, ctx, routes, strings } = {}) {
  const s = table(strings);
  if (!post) return `<h1>${esc(s.content.postNotFoundTitle)}</h1><p>${esc(s.content.postNotFoundBody)}</p>`;
  const when = formatDate(post.publishedAt, { locale: ctx.locale });
  const meta = [when, post.authorName].filter(Boolean).map(esc).join(' · ');
  const cover = safeUrl(post.featuredImage);
  const categories = postCategoryLinks(post, ctx, routes);
  return `<article><h1>${esc(post.title)}</h1>${categories}${meta ? `<p class="cms-post__meta">${meta}</p>` : ''}${cover ? `<img src="${esc(cover)}" alt="">` : ''}${guardNetworkLinks(renderBlocks(post.blocks, post.auto ? sanitizePulled : undefined), ctx?.departedNetworkHosts)}</article>`;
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
