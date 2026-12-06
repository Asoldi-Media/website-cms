/**
 * Blog editor form. The payload is the POST/PUT body. It never includes revisions or approval.
 */

import { blocksToHtml, htmlToBlocks } from './blocks-convert.js';

const STATUSES = ['draft', 'pending', 'scheduled', 'published'];
const FILTERS = new Set(STATUSES);
export const LEGACY_KEY = 'cms.blog.legacy';

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/** ISO (or datetime-local) to a datetime-local value in this machine's local time. */
export function toLocalInput(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) && !/[zZ]$/.test(text) && !/[+-]\d{2}:\d{2}$/.test(text)) {
    return text.slice(0, 16);
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A datetime-local value to an ISO string. Empty or invalid stays ''. */
export function fromLocalInput(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

function stringList(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? '').trim()).filter(Boolean);
}

/**
 * A new post form. Status starts as draft. The author is the signed-in user.
 * @param {object} [actor]
 */
export function blankPost(actor) {
  return {
    title: '',
    slug: '',
    excerpt: '',
    featuredImage: '',
    html: '',
    categories: [],
    tags: [],
    scheduledAt: '',
    status: 'draft',
    authorName: actor?.name || actor?.username || '',
  };
}

/**
 * Stored post to a form. html is the blocks joined for the editor.
 * @param {object} post
 */
export function formFromPost(post) {
  const src = post && typeof post === 'object' ? post : {};
  const status = STATUSES.includes(src.status) ? src.status : 'draft';
  return {
    title: String(src.title || ''),
    slug: String(src.slug || ''),
    excerpt: String(src.excerpt || ''),
    featuredImage: String(src.featuredImage || ''),
    html: blocksToHtml(src.blocks),
    categories: stringList(src.categories),
    tags: stringList(src.tags),
    scheduledAt: toLocalInput(src.scheduledAt),
    status,
    authorName: String(src.authorName || ''),
  };
}

/**
 * Body for POST/PUT /admin/posts. scheduledAt is sent only when the status is scheduled.
 * @param {object} form
 * @param {object[]} [previousBlocks]
 */
export function payloadFromForm(form, previousBlocks) {
  const src = form && typeof form === 'object' ? form : {};
  const status = STATUSES.includes(src.status) ? src.status : 'draft';
  const body = {
    title: String(src.title ?? '').trim(),
    slug: String(src.slug ?? '').trim(),
    excerpt: String(src.excerpt ?? ''),
    featuredImage: String(src.featuredImage ?? '').trim(),
    blocks: htmlToBlocks(src.html || '', previousBlocks),
    categories: stringList(src.categories),
    tags: stringList(src.tags),
    status,
  };
  if (status === 'scheduled') body.scheduledAt = fromLocalInput(src.scheduledAt);
  return body;
}

/**
 * Problems that block a save. Codes: required, too-long.
 * @param {object} form
 * @returns {{field: string, code: string}[]}
 */
export function validateForm(form) {
  const issues = [];
  if (!String(form?.title ?? '').trim()) issues.push({ field: 'title', code: 'required' });
  if (String(form?.excerpt ?? '').length > 300) issues.push({ field: 'excerpt', code: 'too-long' });
  if (form?.status === 'scheduled' && !String(form?.scheduledAt ?? '').trim()) {
    issues.push({ field: 'scheduledAt', code: 'required' });
  }
  return issues;
}

/**
 * Publish stays off while the form is invalid, and while a regulated post has no sign-off.
 * @param {object} form
 * @param {object} [post]
 */
export function canPublish(form, post) {
  if (validateForm(form).length) return false;
  const claims = post?.claims;
  if (claims && claims.regulated === true && claims.signoff == null) return false;
  return true;
}

/** True when the form differs from the snapshot taken at load or the last save. */
export function isDirty(initial, current) {
  return stable(initial) !== stable(current);
}

/**
 * What the approval card may offer this actor.
 * canApprove and canReject are only for an admin looking at a pending post.
 * A writer cannot change the status of a pending post (canEdit is false).
 * showPublicUrl is only for a published post.
 * @param {object} post
 * @param {object} [actor]
 */
export function approvalView(post, actor) {
  const status = STATUSES.includes(post?.status) ? post.status : 'draft';
  const rank = actor?.rank || '';
  const approval = post?.approval && typeof post.approval === 'object' ? post.approval : null;
  let state = status;
  if (approval?.state === 'rejected') state = 'rejected';
  else if (approval?.state === 'approved') state = 'approved';
  else if (status === 'pending' || approval?.state === 'pending') state = 'pending';
  const pending = status === 'pending';
  return {
    state,
    canSubmit: status === 'draft' || status === 'scheduled',
    canApprove: pending && rank === 'admin',
    canReject: pending && rank === 'admin',
    canEdit: !(rank === 'writer' && pending),
    showPublicUrl: status === 'published',
    note: approval?.state === 'rejected' ? String(approval.note || '') : '',
  };
}

/**
 * Run submit, approve or reject. A thrown error keeps the post and carries the server message.
 * @param {object} actions
 * @param {object} post
 * @param {string} [kind]
 * @param {string} [note]
 */
export async function runApproval(actions, post, kind = 'approve', note) {
  const fn = actions && actions[kind];
  if (typeof fn !== 'function') return { post, message: '' };
  try {
    const next = await fn(post, note);
    if (!next || typeof next !== 'object') return { post, message: '' };
    return { post: next, message: '' };
  } catch (error) {
    return { post, message: String(error?.message || '') };
  }
}

/**
 * List filter. Unknown statuses become "all".
 * @param {object} [state]
 */
export function listQuery(state = {}) {
  const src = state && typeof state === 'object' ? state : {};
  const status = String(src.status || 'all');
  return {
    q: String(src.q || '').trim(),
    status: status === 'all' || FILTERS.has(status) ? status : 'all',
    category: String(src.category || '').trim(),
  };
}

/**
 * Search title and tags, filter by status and category, newest updatedAt first.
 * @param {object[]} posts
 * @param {object} [state]
 */
export function filterPosts(posts, state) {
  const query = listQuery(state);
  const needle = query.q.toLowerCase();
  const rows = (Array.isArray(posts) ? posts : []).filter((post) => {
    if (!post || typeof post !== 'object') return false;
    if (query.status !== 'all' && post.status !== query.status) return false;
    if (query.category && !(Array.isArray(post.categories) && post.categories.includes(query.category))) return false;
    if (!needle) return true;
    const tags = Array.isArray(post.tags) ? post.tags.join(' ') : '';
    return `${post.title || ''} ${tags}`.toLowerCase().includes(needle);
  });
  rows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return rows;
}

/**
 * Distinct categories and tags already used, for the pickers.
 * @param {object[]} posts
 */
export function taxonomyOf(posts) {
  const categories = new Set();
  const tags = new Set();
  for (const post of Array.isArray(posts) ? posts : []) {
    for (const category of post?.categories || []) if (category) categories.add(String(category));
    for (const tag of post?.tags || []) if (tag) tags.add(String(tag));
  }
  return {
    categories: [...categories].sort((a, b) => a.localeCompare(b)),
    tags: [...tags].sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * 'legacy' when the operator forced the previous form, or the new page failed; otherwise 'v2'.
 * @param {{forced?: boolean, failed?: boolean}} [choice]
 */
export function viewChoice({ forced = false, failed = false } = {}) {
  return forced || failed ? 'legacy' : 'v2';
}

/** True when the hash says legacy=1 or this browser stored cms.blog.legacy = 1. Never throws. */
export function legacyForced(query) {
  if (query && String(query.legacy) === '1') return true;
  try {
    return globalThis.localStorage?.getItem(LEGACY_KEY) === '1';
  } catch {
    return false;
  }
}
