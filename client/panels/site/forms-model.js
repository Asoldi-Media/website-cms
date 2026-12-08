/** Sorting, filters and the inbox export for the forms, inbox and pages screens. */

export const KIND_ORDER = ['home', 'about', 'services', 'menu', 'pricing', 'gallery', 'faq', 'contact', 'cta', 'blog-index', 'blog-post', 'product-index', 'product-page', 'legal', 'other'];

const PURPOSES = new Set(['newsletter', 'contact', 'booking', 'order', 'search', 'login', 'other']);

/** Kind key that has a label. Anything else uses "other". */
export function kindKey(kind) {
  return KIND_ORDER.includes(kind) ? kind : 'other';
}

/** Badge tone for a page kind. Templates share one tone. */
export function kindTone(kind, isTemplate) {
  if (isTemplate) return 'accent';
  if (kind === 'home') return 'success';
  return 'neutral';
}

/** Purpose key that has a label. */
export function purposeKey(purpose) {
  return PURPOSES.has(purpose) ? purpose : 'other';
}

/** Home first, then kind order, then the route. */
export function sortPages(pages) {
  const rows = [...(pages || [])];
  rows.sort((a, b) => {
    if (a.route === '/') return -1;
    if (b.route === '/') return 1;
    const ka = KIND_ORDER.indexOf(a.kind);
    const kb = KIND_ORDER.indexOf(b.kind);
    if (ka !== kb) return ka - kb;
    return String(a.route || '').localeCompare(String(b.route || ''));
  });
  return rows;
}

/** Pages whose title, route or kind matches the query. */
export function filterPages(pages, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return pages || [];
  return (pages || []).filter((page) => `${page.title || ''} ${page.route || ''} ${page.kind || ''}`.toLowerCase().includes(q));
}

/**
 * Search visibility for one page.
 * A template stays a template. A seed rule with indexable false or sample is hidden.
 * A page with a title is ready. A page without a title is missing.
 * @param {object} page
 * @param {object[]} [rules] rows from the site seed's seo page list
 * @returns {'template'|'hidden'|'missing'|'ready'}
 */
export function pageSeoStatus(page, rules = []) {
  if (!page || typeof page !== 'object') return 'missing';
  if (page.isTemplate) return 'template';
  const route = String(page.route || '');
  const rule = (Array.isArray(rules) ? rules : []).find((row) => row && String(row.route || '') === route);
  if (rule && (rule.indexable === false || rule.sample === true)) return 'hidden';
  if (!String(page.title || '').trim()) return 'missing';
  return 'ready';
}

/** Signup forms and inbox forms, in the order they were given. */
export function formsByDestination(forms) {
  const list = [];
  const inbox = [];
  for (const form of forms || []) {
    const type = form?.destination?.type;
    if (type === 'list') list.push(form);
    else if (type === 'inbox') inbox.push(form);
  }
  return { list, inbox };
}

/** Forms whose pages include this route. */
export function formsOnPage(forms, route) {
  return (forms || []).filter((form) => Array.isArray(form?.pages) && form.pages.includes(route));
}

/** Unread inbox rows. */
export function unreadTotal(rows) {
  return (rows || []).filter((row) => !row?.read).length;
}

/** Inbox rows for one form and a search over name, email, subject and message. */
export function visibleSubmissions(rows, { formId = '', query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  return (rows || []).filter((row) => {
    if (formId && row?.formId !== formId) return false;
    if (!q) return true;
    return `${row?.name || ''} ${row?.email || ''} ${row?.subject || ''} ${row?.message || ''}`.toLowerCase().includes(q);
  });
}

/** CSV of the rows on screen. The columns match the previous inbox export. */
export function inboxCsv(rows) {
  const header = ['createdAt', 'name', 'email', 'subject', 'message', 'form', 'page', 'read'];
  const lines = [header.join(',')].concat((rows || []).map((row) => [
    row?.createdAt,
    row?.name,
    row?.email,
    row?.subject,
    row?.message,
    row?.formLabel || row?.formId,
    row?.page,
    row?.read,
  ].map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')));
  return lines.join('\n');
}

/**
 * The pages screen's view of GET /content-pages plus the site seed (forms and search rules).
 * A missing site still leaves the page list usable.
 */
export function pagesView(data, site) {
  const body = data && typeof data === 'object' ? data : {};
  const seed = site && typeof site === 'object' ? site : null;
  const rules = Array.isArray(seed?.seo?.pages) ? seed.seo.pages : (Array.isArray(body.seoPages) ? body.seoPages : []);
  return {
    pages: Array.isArray(body.pages) ? body.pages : [],
    content: Array.isArray(body.content) ? body.content : [],
    forms: Array.isArray(seed?.forms) ? seed.forms : (Array.isArray(body.forms) ? body.forms : []),
    seoPages: rules,
    generatedAt: seed?.generatedAt || body.generatedAt || '',
    siteName: seed?.site?.name || body.siteName || '',
  };
}
