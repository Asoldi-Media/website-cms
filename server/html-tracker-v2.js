/**
 * Request flow of a version 2 site (a seed with a route table): localized content routes filled on the server, the
 * shop funnel, redirects from old addresses, template pages with listings filled, and a 404 in the site shell.
 * Version 1 seeds never reach this file. Anything the visitor asked for that this flow does not own goes on with
 * `next()`, so the static folder, the API and the admin keep answering as they did.
 */
import { createHash } from 'crypto';
import { readFileSync, statSync } from 'fs';
import { extname, join, relative, sep } from 'path';
import { isPostPublic, slugify } from './blog.js';
import { findPublicProduct, isPublicProduct } from './catalog.js';
import { pagerHtml, blogCategoriesWithPosts, blogCategoryFragment, blogIndexFragment, categoryFragment, notFoundFragment, postCategoryLabel, postFragment, productIndexFragment, unavailableFragment } from './content-fragments.js';
import { isPublicAnalyticsEnabled } from './analytics-flag.js';
import { storefrontLanguage, storefrontStrings } from './i18n/index.js';
import { defaultRobotsForKind, renderInShell } from './page-shell.js';
import { partnerPageHtml } from './partner-links.js';
import { aliasRedirect, bookingWired, buildPath, matchRoute } from './routes-map.js';
import { applyHead as applySeoHead, buildContentHead } from './seo-head.js';
import { canonicalBase, isIndexableHost, seoActive } from './seo-host-guard.js';
import { fillPage, fillPost, fillProduct, makeContext } from './ssr-fill.js';
import { noteSsrError } from './health.js';
import { sendUnavailable } from './ssr-errors.js';

const ENTITY_KINDS = Object.freeze({
  product: 'product-page',
  productCategory: 'product-category',
  productIndex: 'product-index',
  blogPost: 'blog-post',
  blogIndex: 'blog-index',
  blogCategory: 'blog-category',
});
const FUNNEL_KEYS = Object.freeze(['cart', 'checkout', 'orderConfirmation', 'account', 'booking']);
const INDEX_KINDS = new Set(['product-index', 'blog-index']);

/** The CMS router mounted on an app (`app.use('/api/cms', createCmsRoutes(...))`), or null. */
export function cmsFromApp(app) {
  const stack = app?._router?.stack;
  if (!Array.isArray(stack)) return null;
  for (const layer of stack) {
    const cms = layer?.handle?.cms;
    if (cms && typeof cms === 'object') return cms;
  }
  return null;
}

function originOf(req) {
  const forwarded = String(req.get?.('x-forwarded-proto') || '').split(',')[0].trim();
  const proto = /^https?$/i.test(forwarded) ? forwarded.toLowerCase() : req.protocol || 'http';
  const host = String(req.get?.('x-forwarded-host') || req.get?.('host') || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

function weakEtag(html) {
  return `W/"${createHash('sha1').update(html).digest('hex').slice(0, 20)}"`;
}

/** A file that sits at this path itself (no `.html` suffix and no directory index). */
export function exactFileAt(publicPath, pathname) {
  let decoded = String(pathname || '');
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return false;
  }
  if (!decoded.startsWith('/') || decoded.includes('\0')) return false;
  if (decoded.replaceAll('\\', '/').split('/').includes('..')) return false;
  const rel = decoded.replace(/^\//, '').replace(/\/$/, '');
  if (!rel) return false;
  try {
    return statSync(join(publicPath, rel)).isFile();
  } catch {
    return false;
  }
}

/** A real non-HTML file in the public folder (feed, image, PDF) at this address. */
function staticFileAt(publicPath, pathname) {
  try {
    const ext = extname(pathname).toLowerCase();
    if (!ext || ext === '.html' || ext === '.htm') return false;
    const decoded = decodeURIComponent(pathname);
    if (decoded.replaceAll(String.fromCharCode(92), '/').split('/').includes('..')) return false;
    return statSync(join(publicPath, decoded)).isFile();
  } catch {
    return false;
  }
}

function searchOf(req) {
  const raw = String(req.originalUrl || req.url || '');
  const at = raw.indexOf('?');
  return at === -1 ? '' : raw.slice(at);
}

/** Public products, public posts, categories and the shop settings, read for one request. Null without a store. */
function loadData(cms) {
  const store = cms?.store;
  if (!store) return null;
  return {
    store,
    products: store.getAllProducts().filter(isPublicProduct),
    posts: store.getAllPosts().filter((post) => isPostPublic(post)),
    categories: store.getAllCategories(),
    settings: cms.shop?.db?.getSettings?.() ?? null,
  };
}

/**
 * @param {object} options
 * @param {string} options.publicPath
 * @param {(req?: object) => object} options.getCms the CMS router's `cms` object (called per request), or null
 * @param {Function} options.resolvePublicHtml
 * @param {Function} options.preparePublicHtml
 * @param {Function} options.isSiteEditorRequest
 */
export function createV2Tracker({ publicPath, getCms = () => null, resolvePublicHtml, preparePublicHtml, isSiteEditorRequest }) {
  const strings = (seed) => storefrontStrings(storefrontLanguage(seed));

  function seedPage(seed, kind) {
    return (Array.isArray(seed.pages) ? seed.pages : []).find((page) => page?.kind === kind) || null;
  }

  function templateFile(seed, kind) {
    const page = seedPage(seed, kind);
    if (!page || page.binding?.mode !== 'template') return null;
    return resolvePublicHtml(publicPath, page.route);
  }

  /** Send finished HTML: status, robots header, validators and cache rule for the kind of page. */
  function respond(req, res, seed, html, { status = 200, validators = true, noindex = false } = {}) {
    res.status(status);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // Until an seo block lets the host guard decide, a version 2 response is not for indexing.
    if (noindex || status !== 200 || !seoActive(seed)) res.setHeader('X-Robots-Tag', 'noindex');
    if (validators && status === 200) {
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('ETag', weakEtag(html));
      res.send(html);
      return;
    }
    // No validators: res.send would add an ETag of its own, and a 404 or the editor view must never answer 304.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', Buffer.byteLength(html));
    if (req.method === 'HEAD') res.end();
    else res.end(html);
  }

  async function siteName(cms, seed) {
    try {
      const name = await cms?.shop?.getSiteName?.();
      if (name) return String(name);
    } catch {
      /* fall back to the seed */
    }
    return String(seed?.site?.name || seed?.name || strings(seed).common.siteFallback);
  }

  function inShell(cms, seed, { title, body, kind, name, head = null, robots = '' }) {
    const rendered = renderInShell({
      seed,
      body,
      kind,
      pageTitle: title,
      head: head || { title: `${title} – ${name}`, robots: robots || defaultRobotsForKind(kind) },
      ...(head ? { applyHead: applySeoHead } : {}),
      patches: cms?.siteEdits?.readPublished?.()?.patches || [],
      publicPath,
    });
    return rendered.html;
  }

  /** The page of an address that does not exist: the template's 404 page, else the shell with the not-found text. */
  async function renderNotFound(req, res, seed, cms) {
    const copy = strings(seed);
    const file = templateFile(seed, '404') || (seedPage(seed, '404') ? resolvePublicHtml(publicPath, seedPage(seed, '404').route) : null);
    let html;
    if (file) {
      html = preparePublicHtml(readFileSync(file, 'utf8'), { editor: false, analytics: isPublicAnalyticsEnabled(), seed });
    } else {
      const name = await siteName(cms, seed);
      html = preparePublicHtml(inShell(cms, seed, { title: copy.content.notFoundTitle, body: notFoundFragment({ strings: copy }), kind: '404', name, robots: 'noindex' }), { editor: false, analytics: isPublicAnalyticsEnabled(), seed });
    }
    respond(req, res, seed, html, { status: 404, validators: false, noindex: true });
  }

  /** A 503 for a page that has no honest fallback: shell error text, retry hint, never template demo content. */
  function unavailable(req, res, seed, cms, error) {
    const copy = strings(seed);
    sendUnavailable(req, res, error, {
      strings: copy,
      render: () => inShell(cms, seed, { title: copy.content.unavailableTitle, body: unavailableFragment({ strings: copy }), kind: '404', name: String(seed?.site?.name || copy.common.siteFallback), robots: 'noindex' }),
    });
  }

  async function fillContext(req, seed, cms, routes, extra = {}) {
    let more = {};
    const storefront = cms?.storefront;
    if (storefront?.v2 && typeof storefront.contentContext === 'function') more = await storefront.contentContext(req, { product: extra.product || null });
    // The seed holds only the routes it overrides; the links need the resolved table.
    const ctx = { ...makeContext(seed, { ...more, categoryId: extra.categoryId || '', pageTitle: extra.pageTitle || '' }), routes };
    if (typeof cms?.socialProfiles === 'function') ctx.social = cms.socialProfiles();
    // Empty when the network has never delivered a host, so a post renders as it did before.
    const departed = cms?.partnerLinks?.departedHosts?.() || [];
    if (departed.length) ctx.departedNetworkHosts = departed;
    return ctx;
  }

  function contentHead(req, seed, data, kind, entity) {
    if (!seoActive(seed)) return null;
    return buildContentHead({ kind, entity, seed, origin: originOf(req), shop: data?.settings || null, hostIndexable: isIndexableHost(req, seed) });
  }

  function send(req, res, seed, html, options) {
    const prepared = preparePublicHtml(html, { editor: false, analytics: isPublicAnalyticsEnabled(), seed });
    respond(req, res, seed, prepared, options);
  }

  /** A public HTML page from the folder: filled when it has CMS slots, served as it is when filling fails. */
  async function serveFile(req, res, seed, cms, routes, file) {
    const raw = readFileSync(file, 'utf8');
    const editor = isSiteEditorRequest(req);
    let html = raw;
    if (!editor && raw.includes('data-cms-')) {
      try {
        const data = loadData(cms);
        if (data) {
          const ctx = await fillContext(req, seed, cms, routes);
          html = fillPage(raw, { products: data.products, posts: data.posts, categories: data.categories, ctx }).html;
        }
      } catch (error) {
        noteSsrError();
        html = raw;
        void error;
      }
    }
    const prepared = preparePublicHtml(html, { editor, analytics: !editor && isPublicAnalyticsEnabled(), seed });
    respond(req, res, seed, prepared, { validators: !editor });
  }

  /** The partner page, or the site's 404 when the network is off, the feature is off, or there is no link. */
  async function renderPartners(req, res, seed, cms, routes) {
    const view = cms?.partnerLinks?.status?.() || { code: 'disabled', links: [] };
    if (view.code !== 'ok') return renderNotFound(req, res, seed, cms);
    const copy = strings(seed);
    const title = copy.content.partnersTitle;
    const name = await siteName(cms, seed);
    let head = null;
    if (seoActive(seed)) {
      const route = buildPath('partners', {}, routes) || '';
      const origin = canonicalBase(seed?.seo?.canonicalOrigin) || canonicalBase(originOf(req));
      const raw = view.links.map((link) => link.anchor).join(', ');
      head = {
        title: `${title} – ${name}`,
        description: raw.length > 160 ? `${raw.slice(0, 159).trimEnd()}…` : raw,
        canonical: origin && route.startsWith('/') ? `${origin}${route}` : '',
        robots: isIndexableHost(req, seed) ? defaultRobotsForKind('partners') : 'noindex',
      };
    }
    const html = inShell(cms, seed, { title, body: partnerPageHtml({ links: view.links, title }), kind: 'partners', name, head });
    return send(req, res, seed, html, { validators: true });
  }

  /** Content kinds: a bound template page filled, or the shell with a fragment. */
  async function renderEntity(req, res, next, seed, cms, routes, match) {
    const kind = ENTITY_KINDS[match.key];
    const slug = String(match.params.slug || '');
    const storefront = cms?.storefront;
    const data = loadData(cms);
    if (!data) return next();
    const copy = strings(seed);
    let entity;
    let product = null;
    let post = null;
    let category = null;
    let items = [];
    if (kind === 'product-page') {
      product = findPublicProduct(data.products, slug);
      entity = product;
    } else if (kind === 'blog-post') {
      post = data.posts.find((row) => row.slug === slug.toLowerCase() || row.id === slug) || null;
      entity = post;
    } else if (kind === 'product-category') {
      category = data.categories.find((row) => String(row.id) === slug) || null;
      items = category ? data.products.filter((row) => String(row.categoryId || '') === String(category.id)) : [];
      entity = category;
    } else if (kind === 'blog-category') {
      items = data.posts.filter((row) => Array.isArray(row.categories) && row.categories.includes(slug));
      if (!items.length) {
        const folded = slugify(slug);
        // Case is the only alias: other spellings are not the stored slug.
        if (folded !== slug && slug.toLowerCase() === folded && data.posts.some((row) => Array.isArray(row.categories) && row.categories.includes(folded))) {
          const path = buildPath('blogCategory', { slug: folded }, routes);
          if (path) {
            res.redirect(301, `${path}${searchOf(req)}`);
            return;
          }
        }
      }
      category = items.length ? { id: slug, name: postCategoryLabel(slug) } : null;
      entity = category;
    } else if (kind === 'product-index') {
      items = data.products;
      entity = {};
    } else {
      items = data.posts;
      entity = {};
    }
    // A category path with no public post in it: a page the site already has at that path keeps answering, with any query
    // string. It runs before the pager, so a page query on such a path is not a 404 from the archive rules.
    if (!entity && kind === 'blog-category') {
      const own = resolvePublicHtml(publicPath, req.path);
      if (own) return await serveFile(req, res, seed, cms, routes, own);
    }
    // Paged blog index and category archive: only when the seed names a page size, so a seed without it renders as before.
    let pager = '';
    let pageNumber = 1;
    const listedCount = items.length;
    if (kind === 'blog-index' || kind === 'blog-category') {
      const size = Math.floor(Number(seed?.blog?.pageSize));
      if (size >= 1 && size <= 100) {
        const pages = Math.max(1, Math.ceil(items.length / size));
        const raw = String(req.query?.page ?? '1');
        const page = /^[0-9]+$/.test(raw) ? Number(raw) : 0;
        if (page < 1 || page > pages) return renderNotFound(req, res, seed, cms);
        pageNumber = page;
        items = items.slice((page - 1) * size, page * size);
        pager = pagerHtml({ page, pages, basePath: req.path.replace(/(.)\/+$/, '$1'), strings: copy });
      }
    }
    // A product page without a bound template is the storefront's: it knows the product shell, buy block and 404.
    const file = templateFile(seed, kind) || (INDEX_KINDS.has(kind) ? resolvePublicHtml(publicPath, req.path) : null);
    if (!file && kind === 'product-page') {
      if (!storefront?.v2) return next();
      return storefront.renderPage(req, res, 'product', { params: match.params });
    }
    if (!entity) return renderNotFound(req, res, seed, cms);
    if (isSiteEditorRequest(req) && file) {
      return respond(req, res, seed, preparePublicHtml(readFileSync(file, 'utf8'), { editor: true, analytics: false, seed }), { validators: false });
    }
    // A thin archive is noindex even when no seo block builds the head.
    const archiveRobots = kind === 'blog-category' && listedCount < 2 ? 'noindex,follow' : '';
    const head = contentHead(req, seed, data, kind, kindEntity(kind, entity, items, category, data, { page: pageNumber, postCount: listedCount }));
    if (file) {
      const raw = readFileSync(file, 'utf8');
      const ctx = await fillContext(req, seed, cms, routes, { product, categoryId: category?.id || '', pageTitle: category?.name || '' });
      const args = { products: data.products, posts: kind === 'blog-index' || kind === 'blog-category' ? items : data.posts, categories: data.categories, ctx };
      let filled;
      if (kind === 'product-page') filled = fillProduct(raw, { product, ...args });
      else if (kind === 'blog-post') filled = fillPost(raw, { post, ...args });
      else filled = fillPage(raw, { kind, ...args });
      if (filled.notFound) return renderNotFound(req, res, seed, cms);
      // Without an seo block the template's demo title and tags must still go: a minimal head names the entity.
      let page = filled.html;
      if (pager) page = /<\/main>/i.test(page) ? page.replace(/<\/main>(?![\s\S]*<\/main>)/i, `${pager}</main>`) : page.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${pager}</body>`);
      const html = applySeoHead(page, head || plainHead(kind, entity, copy, await siteName(cms, seed), archiveRobots));
      return send(req, res, seed, html, { validators: true });
    }
    const ctx = await fillContext(req, seed, cms, routes, { categoryId: category?.id || '' });
    let body;
    let title;
    if (kind === 'blog-post') {
      body = postFragment({ post, ctx, routes, strings: copy });
      title = post.title;
    } else if (kind === 'blog-index') {
      body = blogIndexFragment({ posts: items, categories: blogCategoriesWithPosts(data.posts), ctx, routes, strings: copy, pager });
      title = copy.content.postsTitle;
    } else if (kind === 'blog-category') {
      body = blogCategoryFragment({ category, posts: items, ctx, routes, strings: copy, pager });
      title = category.name;
    } else if (kind === 'product-category') {
      body = categoryFragment({ category, products: items, ctx, routes, strings: copy });
      title = category.name;
    } else {
      body = productIndexFragment({ products: items, categories: data.categories, ctx, routes, strings: copy });
      title = copy.content.productsTitle;
    }
    const html = inShell(cms, seed, { title, body, kind, name: await siteName(cms, seed), head, robots: archiveRobots });
    return send(req, res, seed, html, { validators: true });
  }

  /** The head of a template page when no seo block builds one: entity title and text replace the demo tags. */
  function plainHead(kind, entity, copy, name, robots = '') {
    const heading = entityTitle(kind, entity, copy);
    const text = String(entity.excerpt || entity.shortDescription || '').replace(/\s+/g, ' ').trim().slice(0, 200) || heading;
    return {
      title: `${heading} – ${name}`,
      description: text,
      robots: robots || defaultRobotsForKind(kind),
      ogTags: [{ property: 'og:title', content: heading }, { property: 'og:description', content: text }],
    };
  }

  function entityTitle(kind, entity, copy) {
    if (kind === 'product-page') return entity.name || entity.title || '';
    if (kind === 'blog-post') return entity.title || '';
    if (kind === 'product-category' || kind === 'blog-category') return entity.name || '';
    return kind === 'blog-index' ? copy.content.postsTitle : copy.content.productsTitle;
  }

  function kindEntity(kind, entity, items, category, data, extra = {}) {
    if (kind === 'product-page') {
      const named = data.categories.find((row) => String(row.id) === String(entity.categoryId || ''));
      return named ? { ...entity, categoryName: named.name } : entity;
    }
    if (kind === 'blog-post') return entity;
    if (kind === 'product-category') return { ...entity, items, category: { id: category.id, name: category.name } };
    if (kind === 'blog-category') {
      return {
        id: category.id,
        slug: category.id,
        name: category.name,
        items,
        postCount: extra.postCount,
        page: extra.page || 1,
        category: { id: category.id, name: category.name },
      };
    }
    if (kind === 'blog-index') return { items, page: extra.page || 1 };
    return { items };
  }

  async function renderFunnel(req, res, next, seed, cms, routes, match) {
    const storefront = cms?.storefront;
    const step = seed.funnel?.[match.key] || {};
    const file = resolvePublicHtml(publicPath, req.path);
    if (step.mode === 'keep' && file) return serveFile(req, res, seed, cms, routes, file);
    if (!storefront?.v2) return file ? serveFile(req, res, seed, cms, routes, file) : next();
    const options = { params: match.params };
    if (step.mode === 'bind' && file) options.shellFile = relative(publicPath, file).split(sep).join('/');
    return storefront.renderPage(req, res, match.key, options);
  }

  /** Express middleware for one request of a version 2 site. `seed` and `routes` come from the caller. */
  async function handle(req, res, next, seed, routes) {
    // A real file such as a feed, image or PDF under a content prefix is served by the static folder.
    if (staticFileAt(publicPath, req.path)) return next();
    const cms = getCms(req);
    let target;
    try {
      // A store that cannot be read here fails the page itself later (503); the redirect check just finds nothing.
      const history = (slug) => {
        try {
          const product = cms?.store?.getAllProducts?.().find((row) => Array.isArray(row.handleHistory) && row.handleHistory.includes(slug));
          return product ? product.id : '';
        } catch {
          return '';
        }
      };
      const redirect = aliasRedirect({ pathname: req.path, search: searchOf(req) }, routes, { handleHistory: history });
      if (redirect) {
        res.redirect(redirect.status, redirect.location);
        return;
      }
      target = matchRoute(req.path, routes);
    } catch {
      return next();
    }
    try {
      if (target?.key === 'partners') {
        const file = resolvePublicHtml(publicPath, req.path);
        if (file) return await serveFile(req, res, seed, cms, routes, file);
        return await renderPartners(req, res, seed, cms, routes);
      }
      if (target && ENTITY_KINDS[target.key]) return await renderEntity(req, res, next, seed, cms, routes, target);
      if (target && FUNNEL_KEYS.includes(target.key) && (target.key !== 'booking' || bookingWired(seed))) return await renderFunnel(req, res, next, seed, cms, routes, target);
      const file = resolvePublicHtml(publicPath, req.path);
      if (file) return await serveFile(req, res, seed, cms, routes, file);
      // `.html` and a directory index were served above. An extensionless file belongs to the static folder.
      // Generated legal pages fill only the gap that is left, and only while the feature is on.
      if (exactFileAt(publicPath, req.path)) return next();
      if (target && typeof cms?.storefront?.renderLegalPage === 'function') {
        const drawn = await cms.storefront.renderLegalPage(req, res, next, target.key);
        if (drawn !== false) return drawn;
      }
      return next();
    } catch (error) {
      if (res.headersSent) {
        noteSsrError();
        res.end();
        return undefined;
      }
      return unavailable(req, res, seed, cms, error);
    }
  }

  return { handle, renderNotFound, unavailable, strings };
}
