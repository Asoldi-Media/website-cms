/**
 * Review slots. The names are exported here. They are not part of the live slot list yet:
 * that list is reserved for the release that ships them, and adding them earlier would mark
 * them live before that release.
 */
import { indexHtml, Splicer } from '../html-splice.js';
import { esc } from '../sanitize.js';

const SLOT = 'data-cms-slot';

/** Slot names this module fills. */
export const REVIEW_SLOT_NAMES = Object.freeze([
  'reviews.item',
  'reviews.item.stars',
  'reviews.item.author',
  'reviews.item.text',
  'reviews.item.date',
  'reviews.item.reply',
  'reviews.item.verified',
  'reviews.aggregate.onsite',
  'reviews.aggregate.google',
  'reviews.policy',
]);

function language(locale) {
  return String(locale || '').toLowerCase().startsWith('en') ? 'en' : 'nb';
}

function starText(rating) {
  const count = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  return `${'★'.repeat(count)}${'☆'.repeat(5 - count)}`;
}

function starsLabel(rating, lang) {
  const count = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  return lang === 'en' ? `${count} of 5 stars` : `${count} av 5 stjerner`;
}

/**
 * Slot values for one public reviews payload.
 * @param {object} [payload] `{items, aggregate, policy}` from the public list
 * @param {{locale?: string}} [options]
 */
export function buildReviewsViewModel(payload = {}, { locale = 'nb' } = {}) {
  const lang = language(locale || payload.locale);
  const verifiedLabel = lang === 'en' ? 'Verified purchase' : 'Verifisert kjøp';
  const items = (Array.isArray(payload.items) ? payload.items : []).map((item) => ({
    stars: starText(item?.rating),
    starsLabel: starsLabel(item?.rating, lang),
    author: String(item?.author || ''),
    text: String(item?.text || ''),
    date: String(item?.date || ''),
    reply: String(item?.reply || ''),
    verified: Boolean(item?.verified),
    verifiedLabel,
  }));
  const policy = payload.policy && payload.policy.url
    ? { url: String(payload.policy.url), text: String(payload.policy.text || '') }
    : { url: '/personvern#omtaler', text: lang === 'en' ? 'How we check reviews' : 'Slik verifiserer vi omtaler' };
  return { kind: 'reviews-view', items, policy, aggregate: payload.aggregate || null, locale: lang };
}

function hasReviewSlot(html) {
  return /data-cms-slot\s*=\s*["']reviews\./i.test(String(html || ''));
}

function topLevel(index, name) {
  return index.findAll((el) => el.attribs[SLOT] === name).filter((el) => {
    let at = index.parentOf(el);
    while (at) {
      if (at.attribs[SLOT] === name) return false;
      at = index.parentOf(at);
    }
    return true;
  });
}

function insideItem(el, index) {
  let at = el;
  while (at) {
    if (at.attribs[SLOT] === 'reviews.item') return true;
    at = index.parentOf(at);
  }
  return false;
}

function hide(sp, el) {
  if (!('hidden' in el.attribs)) sp.setAttr(el, 'hidden', true);
}

function fillItem(templateHtml, item) {
  const index = indexHtml(templateHtml);
  const sp = new Splicer(index);
  for (const el of index.elements) {
    const slot = el.attribs[SLOT];
    if (slot === 'reviews.item.stars') {
      sp.setInner(el, esc(item.stars));
      sp.setAttr(el, 'aria-label', item.starsLabel);
    } else if (slot === 'reviews.item.author') {
      sp.setInner(el, esc(item.author));
    } else if (slot === 'reviews.item.text') {
      sp.setInner(el, esc(item.text));
    } else if (slot === 'reviews.item.date') {
      sp.setInner(el, esc(item.date));
    } else if (slot === 'reviews.item.reply') {
      if (item.reply) sp.setInner(el, esc(item.reply));
      else hide(sp, el);
    } else if (slot === 'reviews.item.verified') {
      if (item.verified) sp.setInner(el, esc(item.verifiedLabel));
      else hide(sp, el);
    }
  }
  return sp.edits.length ? sp.apply() : templateHtml;
}

function setLink(sp, index, el, href, text) {
  const target = el.tag === 'a' ? el : index.descendants(el).find((child) => child.tag === 'a');
  if (target && href) sp.setAttr(target, 'href', href);
  sp.setInner(target || el, esc(text));
}

/**
 * Fill `data-cms-slot="reviews.*"` in `html`. `reviews.item` is cloned once per item.
 * A page with no review slot is returned unchanged.
 * @param {string} html
 * @param {object|null} model a view model, or a public payload (`{items, aggregate, policy}`)
 * @returns {string}
 */
export function fillReviewSlots(html, model) {
  if (typeof html !== 'string' || !hasReviewSlot(html)) return html;
  const ready = model?.kind === 'reviews-view' ? model : buildReviewsViewModel(model || {}, { locale: model?.locale });
  const index = indexHtml(html);
  const sp = new Splicer(index);
  const templates = topLevel(index, 'reviews.item');
  if (templates.length) {
    const template = index.slice(templates[0].openStart, templates[0].end);
    sp.replace(templates[0], ready.items.map((item) => fillItem(template, item)).join(''));
    for (const extra of templates.slice(1)) sp.remove(extra);
  }
  for (const el of index.elements) {
    const slot = el.attribs[SLOT];
    if (!slot || slot === 'reviews.item' || slot.startsWith('reviews.item.') || insideItem(el, index)) continue;
    if (slot === 'reviews.policy') setLink(sp, index, el, ready.policy.url, ready.policy.text);
    if (slot === 'reviews.aggregate.onsite') {
      const onsite = ready.aggregate?.onsite;
      sp.setInner(el, esc(onsite?.count ? `${Number(onsite.average).toFixed(1)} (${onsite.count})` : ''));
    }
    if (slot === 'reviews.aggregate.google') {
      const google = ready.aggregate?.google;
      const target = el.tag === 'a' ? el : index.descendants(el).find((child) => child.tag === 'a');
      if (target && google?.url) sp.setAttr(target, 'href', google.url);
      if (google?.count) sp.setInner(target || el, esc(`${Number(google.average).toFixed(1)} (${google.count})`));
    }
  }
  return sp.edits.length ? sp.apply() : html;
}
