/**
 * Pulls ready posts from the hub and stores them on this site.
 *
 * A tick does nothing unless three things are true at once: the cached site config has
 * `blogQueue.enabled === true`, `blog.autoPosts` is in effect, and this site's hub credential
 * is enrolled. A 404 means there is nothing to pull. A 200 whose body cannot be read, or whose
 * JSON has no `items` array, fails the pull. Calls send `x-site-key`; `x-site-credential` is added
 * by the hub credential helper. Every call stops after 15 seconds. A body over 1 MB (bytes) is a failed pull.
 *
 * The contract (also in docs/blog-auto.md):
 *   GET  {hub}/api/hub/sites/me/blog-queue                      -> 200 { items } | 404 nothing
 *   POST {hub}/api/hub/sites/me/blog-queue/:id/ack             { status, slug, contentHash }
 *   GET  {hub}/api/hub/sites/me/blog-settings                  -> { cadence: 0|1|2|3 }
 *   PUT  {hub}/api/hub/sites/me/blog-settings                  { cadence: 0|1|2|3 }
 * The editor reads cadence with GET and falls back to the last value saved on this site.
 * Item status is `ready` (published) or `ready-client` (stored as pending).
 * Ack status is `published`, `pending-client` or `ack-failed`.
 * `contentHash` on an ack is the item's own hash, unchanged. A hash that is not 64 lowercase hex is not acked.
 * Ack outcomes: 2xx, 400 (logged), 404 (unless its body code is `disabled`) and 409 settle the owed ack.
 * 401, 403, 404 `disabled`, 429, 5xx, 3xx and a network error keep it owed. A 429 stops acking for the tick
 * and honours Retry-After (at most 24 hours) for the next one.
 */
import { slugify as slugifyPost } from './blog.js';
import { requireOwner } from './ranks.js';
import { postFingerprint } from './regulated.js';
import { listContentRoutes } from './routes-map.js';
import { htmlToPostBlocks, routePath } from './seo-sanitize.js';

export const BLOG_QUEUE_PATH = '/api/hub/sites/me/blog-queue';
export const BLOG_SETTINGS_PATH = '/api/hub/sites/me/blog-settings';

const HUB_TIMEOUT_MS = 15_000;
/** Read cap for a hub body, in bytes. Above this the pull fails instead of parsing a cut-off document. */
const BODY_CAP = 1024 * 1024;

/** The hub sends at most this many items in one batch. */
const ITEM_CAP = 20;
const TERM_MAX = 80;
const TERM_CAP = 20;
const REASON_MAX = 200;
const HTML_CAP = 100_000;
const TITLE_CAP = 300;
/** A pulled post's slug is at most this long. The hub's own limit is 180. */
const SLUG_CAP = 120;
/** Longest Retry-After (seconds) the pull honours. */
const RETRY_CAP_S = 24 * 60 * 60;
/** Per hub and site: the time (ms) before which a 429 asked us not to ack again. */
const holdUntil = new Map();

/**
 * True only for a boolean true. A missing field, a string `"true"` and an old hub are off.
 * @param {unknown} config
 * @returns {boolean}
 */
export function blogQueueEnabled(config) {
  return Boolean(config && typeof config === 'object' && config.blogQueue && config.blogQueue.enabled === true);
}

/**
 * 0, 1, 2 or 3 as a JSON number, or null. A string does not count.
 * @param {unknown} value
 * @returns {number|null}
 */
export function postsPerWeekValue(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 3) return null;
  return value;
}

/**
 * Paths a pulled link may use: `/`, route keys the seed itself names, the seed's pages and
 * `listContentRoutes`. Language defaults (a shop the site does not have) are not included.
 * A pattern (`/blogg/:slug`) is not a path.
 * @param {object} [seed]
 * @param {object} [store]
 * @returns {string[]}
 */
export function knownRoutesFor(seed, store) {
  const found = new Set();
  const add = (value) => {
    const path = routePath(value);
    if (path) found.add(path);
  };
  add('/');
  const named = seed?.routes && typeof seed.routes === 'object' && !Array.isArray(seed.routes) ? seed.routes : {};
  for (const [key, value] of Object.entries(named)) {
    if (key === 'aliases') continue;
    if (typeof value === 'string' && !value.includes(':') && !value.includes('*')) add(value);
  }
  const aliases = named.aliases && typeof named.aliases === 'object' && !Array.isArray(named.aliases) ? named.aliases : {};
  for (const from of Object.keys(aliases)) add(from);
  for (const page of Array.isArray(seed?.pages) ? seed.pages : []) add(page?.route);
  try {
    for (const row of listContentRoutes(seed, store)) add(row?.path);
  } catch {
    /* the store is not ready */
  }
  return [...found];
}

function flag(fn) {
  try {
    return typeof fn === 'function' && fn() === true;
  } catch {
    return false;
  }
}

function gateOf(options) {
  const queue = flag(options.queueEnabled);
  const feature = flag(options.featureOn);
  const enrolled = flag(options.enrolled);
  return { queue, feature, enrolled, serves: queue && feature && enrolled };
}

function hubBase(hubUrl) {
  return String(hubUrl || '').replace(/\/$/, '');
}

function headers(siteKey, extra = {}) {
  return { Accept: 'application/json', 'x-site-key': siteKey, ...extra };
}

function nowIso(clock) {
  try {
    const ms = typeof clock === 'function' ? clock() : Date.now();
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  } catch {
    /* fall through */
  }
  return new Date().toISOString();
}

function cleanItemId(value) {
  const itemId = String(value ?? '').trim();
  // eslint-disable-next-line no-control-regex
  if (!itemId || itemId.length > 200 || /[\u0000-\u001f\s]/.test(itemId)) return '';
  return itemId;
}

/** The item's contentHash as sent, or ''. A local hash is never invented. */
function givenContentHash(item) {
  return typeof item?.contentHash === 'string' ? item.contentHash : '';
}

/** A content hash the contract accepts: 64 lowercase hex characters, nothing else. */
function acceptedContentHash(value) {
  return /^[a-f0-9]{64}$/.test(value);
}

/** `published` for ready, `pending` for ready-client, or '' when the item is not for this site. */
function wantedStatus(raw) {
  const status = String(raw ?? '').trim().toLowerCase();
  if (status === 'ready') return 'published';
  if (status === 'ready-client') return 'pending';
  return '';
}

/** Hub ack status for a post on disk. Draft and pending both wait for the client. */
function ackStatusFor(postStatus) {
  return postStatus === 'published' ? 'published' : 'pending-client';
}

/** At most 120 characters. A cut does not leave a trailing hyphen. */
function capSlug(value) {
  const text = String(value ?? '').trim();
  return text.length > SLUG_CAP ? text.slice(0, SLUG_CAP).replace(/-+$/, '') : text;
}

const OVERFLOW = Symbol('overflow');
const nothingLogged = new Map();

function noteNothing(log, siteKey, when) {
  const day = String(when || '').slice(0, 10);
  if (nothingLogged.get(siteKey) === day) return;
  nothingLogged.set(siteKey, day);
  log.debug?.(`[posts] ${siteKey} nothing to pull.`);
}

function hubInit(siteKey, extraHeaders) {
  return {
    headers: headers(siteKey, extraHeaders || {}),
    signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
  };
}

/**
 * The response body as text, or null when it cannot be read. A body over the cap is `OVERFLOW`
 * and is not parsed.
 * @param {object} response
 * @returns {Promise<string|symbol|null>}
 */
async function readText(response) {
  try {
    const body = response?.body;
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader();
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > BODY_CAP) {
          try { await reader.cancel(); } catch { /* the extra bytes are dropped */ }
          return OVERFLOW;
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks).toString('utf8');
    }
  } catch {
    return null;
  }
  if (typeof response?.text === 'function') {
    try {
      const text = await response.text();
      return Buffer.byteLength(text) > BODY_CAP ? OVERFLOW : text;
    } catch {
      return null;
    }
  }
  if (typeof response?.json === 'function') {
    try {
      return JSON.stringify(await response.json());
    } catch {
      return null;
    }
  }
  return null;
}

async function readBody(response) {
  const text = await readText(response);
  if (text === OVERFLOW) return OVERFLOW;
  if (typeof text !== 'string' || !text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function ackUrl(base, itemId) {
  return `${base}${BLOG_QUEUE_PATH}/${encodeURIComponent(itemId)}/ack`;
}

/**
 * One pull. Owed acks go out first. Then at most 20 items are stored or updated, and each one is acked.
 * Same `auto.itemId` and the same hash: ack only, no second post.
 * Same id and a new hash: update that post and keep its slug.
 * An ack that does not land (anything other than 2xx, 400, 404 without code `disabled`, or 409) stays owed on the tombstone and is sent again
 * on the next tick. The post is not created a second time.
 * @param {object} [options]
 * @returns {Promise<{ok: boolean, skipped: string|null, pulled: number, acked: number}>}
 */
export async function runBlogQueueOnce(options = {}) {
  const gate = gateOf(options);
  if (!gate.queue) return { ok: true, skipped: 'off', pulled: 0, acked: 0 };
  if (!gate.feature) return { ok: true, skipped: 'feature-off', pulled: 0, acked: 0 };
  if (!gate.enrolled) return { ok: true, skipped: 'not-enrolled', pulled: 0, acked: 0 };
  const base = hubBase(options.hubUrl);
  const siteKey = String(options.siteKey || '').trim();
  const store = options.store;
  const fetchImpl = options.fetchImpl;
  if (!base || !siteKey || !store || typeof store.createPost !== 'function' || typeof fetchImpl !== 'function') {
    return { ok: false, skipped: 'not-configured', pulled: 0, acked: 0 };
  }
  const log = options.log || console;
  const when = nowIso(options.clock);
  const ctx = { store, base, siteKey, fetchImpl, log, when, settled: new Set(), clock: options.clock, stop: { on: false } };
  // A 429 with Retry-After on an earlier tick: keep acks owed until that time. The pull itself still runs.
  const held = holdUntil.get(holdKey(base, siteKey));
  if (held !== undefined && nowMs(options.clock) < held) ctx.stop.on = true;
  else holdUntil.delete(holdKey(base, siteKey));
  markPublishedOwed(store);
  const acked = await flushOwed(ctx);
  let response;
  try {
    response = await fetchImpl(`${base}${BLOG_QUEUE_PATH}`, hubInit(siteKey));
  } catch {
    log.warn?.(`[posts] ${siteKey} could not pull posts (network).`);
    return { ok: false, skipped: 'hub', pulled: 0, acked };
  }
  if (response?.status === 404) {
    noteNothing(log, siteKey, when);
    return { ok: true, skipped: 'nothing', pulled: 0, acked };
  }
  if (!response || response.ok !== true) {
    log.warn?.(`[posts] ${siteKey} could not pull posts (${response?.status || 'error'}).`);
    return { ok: false, skipped: 'hub', pulled: 0, acked };
  }
  const body = await readBody(response);
  if (body === OVERFLOW) {
    log.warn?.(`[posts] ${siteKey} could not pull posts (response too large).`);
    return { ok: false, skipped: 'hub', pulled: 0, acked };
  }
  if (!body || typeof body !== 'object' || !Array.isArray(body.items)) {
    log.warn?.(`[posts] ${siteKey} could not pull posts (response was not a list).`);
    return { ok: false, skipped: 'hub', pulled: 0, acked };
  }
  if (body.items.length > ITEM_CAP) {
    log.warn?.(`[posts] ${siteKey} got ${body.items.length} items; only the first ${ITEM_CAP} are read.`);
  }
  const items = body.items.filter((item) => item && typeof item === 'object').slice(0, ITEM_CAP);
  let pulled = 0;
  let ackedNow = acked;
  for (const item of items) {
    let routes;
    try {
      const next = typeof options.knownRoutes === 'function' ? options.knownRoutes() : [];
      routes = Array.isArray(next) ? next : [];
    } catch {
      routes = [];
    }
    const outcome = await storeItem(item, { ...ctx, routes });
    if (outcome.stored) pulled += 1;
    if (outcome.acked) ackedNow += 1;
  }
  return { ok: true, skipped: null, pulled, acked: ackedNow };
}

function notesOf(store) {
  if (typeof store.blogPullTombstone === 'function' && typeof store.rememberBlogPull === 'function') {
    return {
      get: (id) => store.blogPullTombstone(id),
      put: (entry) => store.rememberBlogPull(entry),
    };
  }
  return { get: () => null, put: () => {} };
}

function remember(store, entry) {
  try {
    notesOf(store).put(entry);
  } catch {
    /* a tombstone that cannot be written still leaves the post */
  }
}

function stripControls(value) {
  // eslint-disable-next-line no-control-regex
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '');
}

/** A refusal reason the hub accepts: no control characters, at most 200. */
function ackReason(value) {
  const text = stripControls(value).trim().slice(0, REASON_MAX);
  return text || 'claims-blocked';
}

/**
 * Blocked terms the hub accepts: trimmed, control characters removed, each cut to 80,
 * empties and duplicates dropped, at most 20.
 * @param {unknown} list
 * @returns {string[]}
 */
function ackTerms(list) {
  const out = [];
  const seen = new Set();
  for (const term of Array.isArray(list) ? list : []) {
    const text = stripControls(term).trim().slice(0, TERM_MAX);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= TERM_CAP) break;
  }
  return out;
}

function refusalAck(tomb, slug, contentHash) {
  return {
    status: 'ack-failed',
    slug: String(tomb?.slug || slug || ''),
    contentHash,
    reason: ackReason(tomb?.reason || 'claims-blocked'),
    blockedTerms: ackTerms(tomb?.blockedTerms),
  };
}

/** The ack body a tombstone still owes the hub. */
function owedBody(tomb) {
  const slug = capSlug(tomb?.slug);
  if (tomb?.refused === true || tomb?.refusedHash) {
    return refusalAck(tomb, slug, String(tomb.refusedHash || tomb.contentHash || ''));
  }
  if (tomb?.status === 'ack-failed' || tomb?.status === 'pending-client') {
    return { status: tomb.status, slug, contentHash: String(tomb.contentHash || '') };
  }
  return {
    status: ackStatusFor(tomb?.status),
    slug,
    contentHash: String(tomb?.contentHash || ''),
  };
}

function ackKey(itemId, contentHash) {
  return `${itemId}\0${contentHash}`;
}

function setAckOwed(store, itemId, owed) {
  const tomb = notesOf(store).get(itemId);
  if (!tomb) return;
  remember(store, { ...tomb, ackOwed: owed === true });
}

/** A post was stored for this item. A refusal of a later hash must not replace that record. */
function postWasStored(existing, tomb) {
  return Boolean(existing) || Boolean(tomb && tomb.refused !== true);
}

async function storeItem(item, ctx) {
  const { store, routes, when, siteKey, log } = ctx;
  const itemId = cleanItemId(item.id || item.itemId);
  const status = wantedStatus(item.status);
  const title = String(item.title ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_CAP);
  const slug = capSlug(item.slug);
  const contentHash = givenContentHash(item);
  if (!itemId || !status || !title || !acceptedContentHash(contentHash)) {
    return dropItem(ctx, { itemId, status, title, slug, contentHash });
  }
  const html = String(item.html ?? '').slice(0, HTML_CAP);
  // No list on the item means no external link. An unknown host is dropped the same way.
  const domains = Array.isArray(item.allowedExternalDomains) ? item.allowedExternalDomains.slice(0, 20) : [];
  const blocks = htmlToPostBlocks(html, { allowedExternalDomains: domains, rel: item.rel, knownRoutes: routes });
  if (!blocks.length) {
    return deliverAck(ctx, {
      itemId,
      kept: false,
      stored: false,
      body: { status: 'ack-failed', slug, contentHash },
    });
  }
  const draft = { title, blocks, status, auto: { itemId, contentHash } };
  if (typeof item.excerpt === 'string') draft.excerpt = item.excerpt;
  if (Array.isArray(item.categories)) draft.categories = item.categories;
  if (Array.isArray(item.tags)) draft.tags = item.tags;
  // With no slug on the item the store would build one from the whole title, so build it here with the same cap.
  draft.slug = slug || capSlug(slugifyPost(title));
  if (status === 'published') draft.publishedAt = when;
  let posts;
  try {
    posts = store.getAllPosts();
  } catch {
    return { stored: false, acked: false };
  }
  const existing = posts.find((post) => post?.auto?.itemId === itemId) || null;
  const tomb = notesOf(store).get(itemId);
  // This hash was already refused on a re-delivery. Report it again and do not apply it.
  if (tomb?.refusedHash && tomb.refusedHash === contentHash) {
    return deliverAck(ctx, {
      itemId,
      kept: false,
      stored: false,
      body: refusalAck(tomb, slug, contentHash),
    });
  }
  // Nothing on disk: a deleted post stays deleted. A never-stored refusal is retried only for a new hash.
  if (!existing && tomb && !(tomb.refused === true && tomb.contentHash !== contentHash)) {
    const failed = tomb.refused === true;
    return deliverAck(ctx, {
      itemId,
      kept: !failed,
      stored: false,
      body: failed ? refusalAck(tomb, slug, contentHash) : {
        status: ackStatusFor(tomb.status),
        slug: String(tomb.slug || slug || ''),
        contentHash,
      },
    });
  }
  let saved;
  let changed = false;
  try {
    if (existing && existing.auto?.contentHash === contentHash) {
      saved = { ok: true, post: existing };
    } else if (existing) {
      const same = tomb?.fingerprint && tomb.fingerprint === postFingerprint(existing);
      if (!same) {
        saved = { ok: true, post: existing };
      } else {
        const patch = { ...draft };
        delete patch.slug;
        if (existing.status === 'draft') {
          patch.status = 'draft';
          delete patch.publishedAt;
        } else if (status === 'published') {
          patch.publishedAt = existing.publishedAt || when;
        }
        saved = store.updatePost(existing.id, patch, {});
        changed = true;
      }
    } else {
      saved = store.createPost(draft, {});
      changed = true;
    }
  } catch {
    return { stored: false, acked: false };
  }
  if (saved && saved.ok === false && saved.code === 'claims-blocked') {
    const terms = ackTerms(saved.terms);
    const reason = ackReason(saved.error || 'claims-blocked');
    if (postWasStored(existing, tomb)) {
      if (tomb?.refusedHash !== contentHash) {
        log.warn?.(`[posts] ${siteKey} did not store ${itemId} (${terms.join(', ') || 'claims'}).`);
      }
      remember(store, {
        id: itemId,
        contentHash: String(tomb?.contentHash || existing?.auto?.contentHash || ''),
        pulledAt: tomb?.pulledAt || when,
        fingerprint: tomb?.fingerprint || (existing ? postFingerprint(existing) : ''),
        status: String(tomb?.status || existing?.status || ''),
        slug: String(tomb?.slug || existing?.slug || slug),
        refused: false,
        refusedHash: contentHash,
        reason,
        blockedTerms: terms,
      });
    } else {
      if (!(tomb?.refused === true && tomb.contentHash === contentHash)) {
        log.warn?.(`[posts] ${siteKey} did not store ${itemId} (${terms.join(', ') || 'claims'}).`);
      }
      remember(store, {
        id: itemId, contentHash, pulledAt: when, fingerprint: '', status: 'ack-failed', slug,
        refused: true, reason, blockedTerms: terms,
      });
    }
    return deliverAck(ctx, {
      itemId,
      kept: false,
      stored: false,
      body: { status: 'ack-failed', slug: String(tomb?.slug || existing?.slug || slug), contentHash, reason, blockedTerms: terms },
    });
  }
  if (!saved?.ok || !saved.post?.id) return { stored: false, acked: false };
  if (changed || !tomb) {
    remember(store, {
      id: itemId,
      contentHash: saved.post.auto?.contentHash || contentHash,
      pulledAt: when,
      fingerprint: postFingerprint(saved.post),
      status: saved.post.status,
      slug: saved.post.slug || slug,
      refused: false,
    });
  }
  return deliverAck(ctx, {
    itemId,
    kept: true,
    stored: changed,
    body: { status: ackStatusFor(saved.post.status), slug: String(saved.post.slug || slug || ''), contentHash },
  });
}

/**
 * An item the hub would not take as a post. A bad id or a bad hash is logged and not acked.
 * A missing title or an unknown status is acked `ack-failed` when the id and the hash are ones the hub accepts.
 * @param {object} ctx
 * @param {{itemId: string, slug: string, contentHash: string}} item
 */
async function dropItem(ctx, { itemId, slug, contentHash }) {
  const { siteKey, log } = ctx;
  if (!itemId || !acceptedContentHash(contentHash)) {
    if (!itemId) log.warn?.(`[posts] ${siteKey} skipped an item with a bad id.`);
    else log.warn?.(`[posts] ${siteKey} skipped ${itemId} (bad hash).`);
    return { stored: false, acked: false };
  }
  return deliverAck(ctx, {
    itemId,
    kept: false,
    stored: false,
    body: { status: 'ack-failed', slug, contentHash },
  });
}

function nowMs(clock) {
  try {
    const ms = typeof clock === 'function' ? clock() : Date.now();
    if (Number.isFinite(ms)) return Number(ms);
  } catch {
    /* fall through */
  }
  return Date.now();
}

function holdKey(base, siteKey) {
  return `${base}\0${siteKey}`;
}

/** Milliseconds a 429 asks us to wait, from Retry-After in whole seconds, capped at 24 hours. 0 when absent. */
function retryAfterMs(response) {
  let raw;
  try {
    raw = response?.headers?.get?.('retry-after');
  } catch {
    raw = null;
  }
  const seconds = /^\d{1,9}$/.test(String(raw ?? '').trim()) ? Number(String(raw).trim()) : 0;
  return Math.min(seconds, RETRY_CAP_S) * 1000;
}

/**
 * Send one ack. 2xx, 400 (logged), 404 (unless its code is `disabled`) and 409 settle it: nothing more to send.
 * 401, 403, 404 `disabled`, 429, 5xx, 3xx and a network error keep it owed.
 * A network error sets `network` and a 429 sets `rateLimited`, so the caller can stop for this tick.
 */
async function ackItem(ctx) {
  const { base, siteKey, fetchImpl, log, itemId, body, kept = true } = ctx;
  const detail = (text) => {
    const lead = kept ? `stored ${itemId} but` : `did not store ${itemId};`;
    log.warn?.(`[posts] ${siteKey} ${lead} ${text}`);
  };
  try {
    const response = await fetchImpl(ackUrl(base, itemId), {
      method: 'POST',
      ...hubInit(siteKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    const status = Number(response?.status) || 0;
    if (status >= 200 && status < 300) return { settled: true, acked: true };
    if (status === 409) return { settled: true, acked: false };
    if (status === 400) {
      detail('the hub refused the ack (400); it is not sent again.');
      return { settled: true, acked: false };
    }
    if (status === 404) {
      const answer = await readBody(response);
      if (answer && typeof answer === 'object' && answer.code === 'disabled') {
        detail('the hub has automatic posts off for this site (404); the ack stays owed.');
        return { settled: false, acked: false };
      }
      // Only the hub's own "not found" settles an ack; any other 404 (a proxy, a broken deploy) keeps it owed.
      if (answer && typeof answer === 'object' && answer.code === 'not_found') return { settled: true, acked: false };
      return { settled: false, acked: false };
    }
    if (status === 429) {
      const wait = retryAfterMs(response);
      if (wait > 0) holdUntil.set(holdKey(base, siteKey), nowMs(ctx.clock) + wait);
      detail('the hub is rate limiting acks (429); the rest wait for the next tick.');
      return { settled: false, acked: false, rateLimited: true };
    }
    detail(`the hub did not accept the ack (${status || 'error'}).`);
  } catch {
    detail('the ack did not reach the hub.');
    return { settled: false, acked: false, network: true };
  }
  return { settled: false, acked: false };
}

/** True while the tombstone still says what was sent: the same ack status and the same hash. */
function stillOwes(tomb, body) {
  if (!tomb) return false;
  const now = owedBody(tomb);
  return now.status === body.status && now.contentHash === body.contentHash;
}

/** Clear the owed flag only if the tombstone has not moved on during the await. */
function clearOwed(store, itemId, body) {
  const tomb = notesOf(store).get(itemId);
  if (stillOwes(tomb, body)) setAckOwed(store, itemId, false);
}

/** Ack, and keep or clear the tombstone flag. A hash already settled this tick is not sent again. */
async function deliverAck(ctx, { itemId, body, kept, stored }) {
  const key = ackKey(itemId, body.contentHash);
  if (ctx.settled.has(key)) return { stored, acked: false };
  const tomb = notesOf(ctx.store).get(itemId);
  const tracks = tomb && (tomb.contentHash === body.contentHash || tomb.refusedHash === body.contentHash);
  if (tracks) setAckOwed(ctx.store, itemId, true);
  if (ctx.stop.on) return { stored, acked: false };
  const result = await ackItem({ ...ctx, itemId, body, kept });
  if (result.rateLimited || result.network) ctx.stop.on = true;
  if (tracks && result.settled) clearOwed(ctx.store, itemId, body);
  if (result.settled) ctx.settled.add(key);
  return { stored, acked: result.acked };
}

/**
 * Every pulled post that is published now while its tombstone does not say so owes the hub a `published` ack.
 * This covers a publish by any route: approve, a draft that is published later, a scheduled post that came due,
 * a restored revision, or a publish while the pull was off.
 */
function markPublishedOwed(store) {
  let posts;
  try {
    posts = store.getAllPosts();
  } catch {
    return;
  }
  for (const post of Array.isArray(posts) ? posts : []) {
    if (post?.status !== 'published') continue;
    const itemId = cleanItemId(post.auto?.itemId);
    const contentHash = typeof post.auto?.contentHash === 'string' ? post.auto.contentHash : '';
    if (!itemId || !acceptedContentHash(contentHash)) continue;
    const tomb = notesOf(store).get(itemId);
    if (!tomb || tomb.refused === true || tomb.refusedHash || tomb.status === 'published') continue;
    remember(store, { ...tomb, contentHash, status: 'published', slug: capSlug(post.slug || tomb.slug), ackOwed: true });
  }
}

/** Re-send every tombstone whose last ack did not land. Stops at a network error or a 429. */
async function flushOwed(ctx) {
  let rows;
  try {
    rows = typeof ctx.store.blogPullTombstones === 'function' ? ctx.store.blogPullTombstones() : [];
  } catch {
    return 0;
  }
  let acked = 0;
  for (const tomb of Array.isArray(rows) ? rows : []) {
    if (ctx.stop.on) break;
    if (tomb?.ackOwed !== true || !tomb.id) continue;
    const body = owedBody(tomb);
    if (!acceptedContentHash(body.contentHash)) continue;
    const kept = tomb.refused !== true && tomb.status !== 'ack-failed' && !tomb.refusedHash;
    const result = await ackItem({ ...ctx, itemId: tomb.id, body, kept });
    if (result.rateLimited || result.network) ctx.stop.on = true;
    if (result.settled) {
      clearOwed(ctx.store, tomb.id, body);
      ctx.settled.add(ackKey(tomb.id, body.contentHash));
    }
    if (result.acked) acked += 1;
  }
  return acked;
}

function cadenceOf(body) {
  if (!body || typeof body !== 'object') return null;
  return postsPerWeekValue(body.cadence ?? body.postsPerWeek);
}

function savedCadence(store) {
  try {
    const value = typeof store?.blogAutoCadence === 'function' ? store.blogAutoCadence() : null;
    return postsPerWeekValue(value);
  } catch {
    return null;
  }
}

function saveCadence(store, value) {
  try {
    store?.rememberBlogAutoCadence?.(value);
  } catch {
    /* the hub still has the number */
  }
}

async function readSettings(options) {
  if (!gateOf(options).serves) {
    const error = new Error('off');
    error.code = 'off';
    throw error;
  }
  const local = savedCadence(options.store);
  const base = hubBase(options.hubUrl);
  if (!base || typeof options.fetchImpl !== 'function') return { postsPerWeek: local };
  try {
    const response = await options.fetchImpl(`${base}${BLOG_SETTINGS_PATH}`, hubInit(options.siteKey));
    if (!response || response.status < 200 || response.status >= 300) return { postsPerWeek: local };
    const cadence = cadenceOf(await readBody(response));
    if (cadence !== null) saveCadence(options.store, cadence);
    return { postsPerWeek: cadence === null ? local : cadence };
  } catch {
    return { postsPerWeek: local };
  }
}

/**
 * A pulled post is published now. The tombstone is the record of what the hub was told, not `previous`:
 * when it does not say `published`, the ack is marked owed first (also while the gate is off, with no hub call),
 * then sent with the same hash. A failed ack stays owed for the next tick.
 * @param {object} options
 * @param {object} post
 * @param {object} [previous] the post before this change; only used to start a tombstone that has expired
 */
async function notifyPublished(options, post, previous) {
  const itemId = cleanItemId(post?.auto?.itemId);
  const contentHash = typeof post?.auto?.contentHash === 'string' ? post.auto.contentHash : '';
  if (!itemId || !acceptedContentHash(contentHash)) return { ok: false };
  if (post.status !== 'published') return { ok: false };
  const store = options.store;
  const tomb = notesOf(store).get(itemId);
  if (tomb?.status === 'published' && tomb.ackOwed !== true) return { ok: false };
  if (!tomb && previous?.status !== 'pending') return { ok: false };
  // The editor's slug has no length limit; the hub refuses one over 180 characters, so every ack sends the capped slug.
  const slug = capSlug(post.slug || tomb?.slug);
  remember(store, {
    id: itemId,
    contentHash,
    pulledAt: tomb?.pulledAt || nowIso(options.clock),
    fingerprint: tomb?.fingerprint || postFingerprint(post),
    status: 'published',
    slug,
    refused: false,
    ackOwed: true,
  });
  if (!gateOf(options).serves) return { ok: false };
  const ctx = {
    store,
    base: hubBase(options.hubUrl),
    siteKey: String(options.siteKey || '').trim(),
    fetchImpl: options.fetchImpl,
    log: options.log || console,
    when: nowIso(options.clock),
    clock: options.clock,
    settled: new Set(),
    stop: { on: false },
  };
  const held = holdUntil.get(holdKey(ctx.base, ctx.siteKey));
  if (held !== undefined && nowMs(options.clock) < held) return { ok: false };
  const outcome = await deliverAck(ctx, {
    itemId,
    kept: true,
    stored: false,
    body: { status: 'published', slug, contentHash },
  });
  return { ok: outcome.acked === true };
}

async function writeSettings(options, value) {
  const postsPerWeek = postsPerWeekValue(value);
  if (postsPerWeek === null) {
    const error = new Error('postsPerWeek');
    error.code = 'postsPerWeek';
    throw error;
  }
  if (!gateOf(options).serves) {
    const error = new Error('off');
    error.code = 'off';
    throw error;
  }
  const base = hubBase(options.hubUrl);
  const response = await options.fetchImpl(`${base}${BLOG_SETTINGS_PATH}`, {
    method: 'PUT',
    ...hubInit(options.siteKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ cadence: postsPerWeek }),
  });
  if (!response || response.status < 200 || response.status >= 300) throw new Error('settings');
  const body = await readBody(response);
  const echoed = cadenceOf(body);
  const saved = echoed === null ? postsPerWeek : echoed;
  saveCadence(options.store, saved);
  return { postsPerWeek: saved };
}

/**
 * The pull for one site. `serves()` is synchronous and fail-closed. `run()` ignores a second call
 * that starts while the first is still going.
 * @param {object} [options]
 */
export function createBlogQueuePull(options = {}) {
  let inflight = null;
  function serves() {
    return gateOf(options).serves;
  }
  function run() {
    if (inflight) return inflight;
    inflight = runBlogQueueOnce(options).finally(() => {
      inflight = null;
    });
    return inflight;
  }
  return {
    serves,
    run,
    queueEnabled: () => gateOf(options).queue,
    featureOn: () => gateOf(options).feature,
    enrolled: () => gateOf(options).enrolled,
    readSettings: () => readSettings(options),
    writeSettings: (value) => writeSettings(options, value),
    notifyPublished: (post, previous) => notifyPublished(options, post, previous),
  };
}

function resolvePull(pull) {
  const value = typeof pull === 'function' ? pull() : pull;
  if (!value) throw new Error('pull');
  return value;
}

/**
 * GET and PUT `/admin/blog/auto`. The feature or a missing enrollment is a 404 and does not call
 * the hub. The switch being off is `{ enabled: false }` for GET and a 404 for PUT, still with no
 * hub call. PUT is the site owner only. `postsPerWeek` must be the number 0, 1, 2 or 3. The hub
 * stores that number as `cadence`.
 * @param {import('express').Router} router
 * @param {{auth: Function, pull: object|Function}} options
 */
export function mountBlogQueueAdmin(router, { auth, pull } = {}) {
  router.get('/admin/blog/auto', auth, async (_req, res) => {
    let api;
    try {
      api = resolvePull(pull);
    } catch {
      res.status(404).json({ message: 'Not found' });
      return;
    }
    if (!api.featureOn() || !api.enrolled()) {
      res.status(404).json({ message: 'Not found' });
      return;
    }
    if (!api.queueEnabled()) {
      res.json({ enabled: false, postsPerWeek: null });
      return;
    }
    try {
      const settings = await api.readSettings();
      res.json({ enabled: true, postsPerWeek: settings.postsPerWeek });
    } catch {
      // A failed hub read still shows the 0-3 control, with the last cadence saved on this site.
      if (!res.headersSent) res.json({ enabled: true, postsPerWeek: null });
    }
  });
  router.put('/admin/blog/auto', auth, async (req, res) => {
    if (!requireOwner(req.actor)) {
      res.status(403).json({ message: 'Forbidden' });
      return;
    }
    let api;
    try {
      api = resolvePull(pull);
    } catch {
      res.status(404).json({ message: 'Not found' });
      return;
    }
    if (!api.featureOn() || !api.enrolled() || !api.queueEnabled()) {
      res.status(404).json({ message: 'Not found' });
      return;
    }
    const postsPerWeek = postsPerWeekValue(req.body?.postsPerWeek);
    if (postsPerWeek === null) {
      res.status(400).json({ message: 'postsPerWeek must be 0, 1, 2 or 3' });
      return;
    }
    try {
      const saved = await api.writeSettings(postsPerWeek);
      res.json({ enabled: true, postsPerWeek: saved.postsPerWeek });
    } catch {
      if (!res.headersSent) res.status(502).json({ message: 'Could not save the setting.' });
    }
  });
}
