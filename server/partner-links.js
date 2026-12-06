/**
 * Partner links for one site: the hub's GET /api/hub/sites/me/partner-links, pulled on a timer.
 *
 * The pull runs only when the cached hub site config has `linkNetwork.enabled === true`. A missing
 * field is off, so a site with nothing switched on never calls the hub for this list. When the
 * switch turns off and a list is still active, the job records `active: false` and does not call
 * the hub. The pull is not made from a request handler. A 404 `{ code: 'disabled' }` or
 * `{ enabled: false }` stops the page; any other status, a network error or a malformed body keeps
 * the last good list. Every field in the answer is untrusted: names are escaped at render, and only
 * http(s) hrefs are kept.
 *
 * `deliveredNetworkHosts` is every host the hub has ever delivered. A post link to a host that was
 * delivered and is not in the list being served becomes plain text. When the page is not being
 * served (the site config is off or missing, or the feature is off), every delivered host is
 * treated that way. A link the client added to a host the hub never delivered is left as it is.
 *
 * The saved file is {dataPath}/cms/private/state/partner-links.json. It is tagged with the hub
 * origin and site key the same way as the saved hub config; a file written for another site is
 * ignored. It holds business names and public links, not a visitor's address, so it is not a
 * personal-data store.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './atomic-write.js';
import { hubConfigSiteTag } from './hub-config.js';
import { buildPath, resolveRoutes } from './routes-map.js';
import { esc, safeUrl } from './sanitize.js';

/** How often the list is pulled. The scheduler skips the job while the site config has it off, after one run that records the switch. */
export const PARTNER_LINKS_EVERY_MS = 6 * 60 * 60 * 1000;
export const PARTNER_LINKS_PATH = '/api/hub/sites/me/partner-links';
/** The hub sends a handful of partners. Anything past this is dropped. */
export const PARTNER_LINKS_MAX = 12;
const HOSTS_MAX = 200;
const ANCHOR_MAX = 200;
const FETCH_TIMEOUT_MS = 10_000;
const STATE_VERSION = 1;

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** {dataPath}/cms/private/state/partner-links.json */
export function partnerLinksPath(dataPath) {
  return join(String(dataPath || ''), 'cms', 'private', 'state', 'partner-links.json');
}

/**
 * Hostname of an http(s) URL, without a leading `www.`, or ''. Userinfo, other schemes and
 * single-label hosts are dropped. International names match their ASCII form.
 * @param {unknown} value
 */
export function networkHost(value) {
  const href = safeUrl(value, { schemes: ['http', 'https'], relative: false });
  if (!href) return '';
  let url;
  try {
    url = new URL(href);
  } catch {
    return '';
  }
  if (url.username || url.password) return '';
  let host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('www.')) host = host.slice(4);
  if (!host) return '';
  const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const ipv6 = host.includes(':');
  if (!ipv4 && !ipv6 && !host.includes('.')) return '';
  return host;
}

function cleanAnchor(value) {
  // eslint-disable-next-line no-control-regex
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > ANCHOR_MAX ? text.slice(0, ANCHOR_MAX) : text;
}

/** The links an answer may put on the page: http(s) only, a name, at most a handful, first href wins. */
export function sanitizePartnerLinks(raw) {
  const links = [];
  const seen = new Set();
  const hosts = [];
  const hostSeen = new Set();
  for (const row of Array.isArray(raw) ? raw : []) {
    if (links.length >= PARTNER_LINKS_MAX) break;
    if (!plainObject(row)) continue;
    const href = safeUrl(row.href, { schemes: ['http', 'https'], relative: false });
    const host = networkHost(href);
    const anchor = cleanAnchor(row.anchor);
    if (!href || !host || !anchor || seen.has(href)) continue;
    seen.add(href);
    links.push({ href, anchor });
    if (!hostSeen.has(host)) {
      hostSeen.add(host);
      hosts.push(host);
    }
  }
  return { links, hosts };
}

function rememberHosts(previous, more) {
  const out = [];
  const seen = new Set();
  for (const host of [...(Array.isArray(previous) ? previous : []), ...(Array.isArray(more) ? more : [])]) {
    const clean = networkHost(String(host).includes('://') ? host : `https://${host}`);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.length > HOSTS_MAX ? out.slice(out.length - HOSTS_MAX) : out;
}

function hrefOf(attrs) {
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(String(attrs || ''));
  if (!match) return '';
  return (match[1] ?? match[2] ?? match[3] ?? '').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
}

/**
 * Post HTML with links to hosts that left the network turned into their inner text. When `departed`
 * is empty, or no anchor points at one of them, the same string is returned.
 * @param {string} html
 * @param {Iterable<string>} departed hostnames, or absolute URLs
 */
export function guardNetworkLinks(html, departed) {
  if (typeof html !== 'string') return html;
  const set = new Set();
  for (const value of departed || []) {
    const host = networkHost(String(value).includes('://') ? value : `https://${value}`);
    if (host) set.add(host);
  }
  if (!set.size || !/<a\b/i.test(html)) return html;
  let changed = false;
  const next = html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs, inner) => {
    const host = networkHost(hrefOf(attrs));
    if (!host || !set.has(host)) return full;
    changed = true;
    return inner;
  });
  return changed ? next : html;
}

/** The partner page body: escaped names, ordinary followed links (no nofollow). */
export function partnerPageHtml({ links = [], title = '' } = {}) {
  const items = [];
  for (const link of links) {
    const href = safeUrl(link?.href, { schemes: ['http', 'https'], relative: false });
    const anchor = cleanAnchor(link?.anchor);
    if (!href || !networkHost(href) || !anchor) continue;
    items.push(`<li><a href="${esc(href)}">${esc(anchor)}</a></li>`);
  }
  return `<h1>${esc(title)}</h1><ul class="cms-partners">${items.join('')}</ul>`;
}

function normalizeState(raw) {
  if (!plainObject(raw) || raw.v !== STATE_VERSION) return null;
  const { links } = sanitizePartnerLinks(raw.links);
  return {
    v: STATE_VERSION,
    savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : '',
    active: raw.active === true,
    links: raw.active === true ? links : [],
    deliveredNetworkHosts: rememberHosts(raw.deliveredNetworkHosts, []),
  };
}

/**
 * The partner-link cache for one site.
 * `peekConfig()` and `getConfig()` read the hub site config (get may refresh it). `featureOn(config)`
 * is the effective `seo.linkNetwork` flag. `fetchImpl` is the hub fetch, which adds the site credential.
 */
export function createPartnerLinks({ dataPath, hubUrl, siteKey, fetchImpl = fetch, peekConfig = () => null, getConfig = peekConfig, featureOn = () => false, clock = () => Date.now(), log = console, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const file = partnerLinksPath(dataPath);
  const base = String(hubUrl || '').replace(/\/$/, '');
  const key = String(siteKey || '');
  const siteTag = hubConfigSiteTag(base, key);
  let memory = { mtimeMs: -1, state: null, missing: true };
  let flight = null;
  let warned = false;
  let warnedSite = false;

  function read() {
    let mtimeMs;
    try {
      if (!existsSync(file)) {
        memory = { mtimeMs: -1, state: null, missing: true };
        return null;
      }
      mtimeMs = statSync(file).mtimeMs;
    } catch {
      return memory.missing ? null : memory.state;
    }
    if (!memory.missing && memory.mtimeMs === mtimeMs) return memory.state;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (!plainObject(parsed) || parsed.site !== siteTag) {
        if (!warnedSite) {
          warnedSite = true;
          log.warn?.('[cms] The saved partner links were written for another site or hub address; they are not used.');
        }
        memory = { mtimeMs, state: null, missing: false };
        return null;
      }
      const state = normalizeState(parsed);
      memory = { mtimeMs, state, missing: false };
      return state;
    } catch (error) {
      if (!warned) {
        warned = true;
        log.warn?.(`[cms] The saved partner links could not be read (${error?.code || error?.message || 'error'}).`);
      }
      return null;
    }
  }

  function write(state) {
    try {
      writeJsonAtomic(file, state);
      const mtimeMs = statSync(file).mtimeMs;
      memory = { mtimeMs, state: normalizeState(state) || state, missing: false };
      return true;
    } catch (error) {
      log.warn?.(`[cms] The partner links could not be saved (${error?.code || 'error'}).`);
      return false;
    }
  }

  function publish({ active, links = [], hosts = [] }) {
    const prev = read();
    const clean = sanitizePartnerLinks(links);
    const state = {
      v: STATE_VERSION,
      site: siteTag,
      savedAt: new Date(clock()).toISOString(),
      active: active === true,
      links: active === true ? clean.links : [],
      deliveredNetworkHosts: rememberHosts(prev?.deliveredNetworkHosts, [...hosts, ...clean.hosts]),
    };
    write(state);
    return state;
  }

  /** True when the cached site config says the pull may run. A missing field is false. */
  function enabledConfig(config) {
    return plainObject(config) && config.linkNetwork?.enabled === true;
  }

  /** What the scheduler asks before the job is due. A saved active list stays due once, so the job can record the switch off without a hub call. */
  function scheduled() {
    try {
      if (enabledConfig(peekConfig())) return true;
    } catch {
      return false;
    }
    return read()?.active === true;
  }

  function featureEffective(config) {
    try {
      return featureOn(config) === true;
    } catch {
      return false;
    }
  }

  /**
   * What the page and the sitemap may show. Never calls the hub.
   * `disabled` (switch off or no list), `feature-off`, `empty`, or `ok` with links.
   */
  function status() {
    let config;
    try {
      config = peekConfig() || null;
    } catch {
      config = null;
    }
    if (!enabledConfig(config)) return { code: 'disabled', links: [] };
    if (!featureEffective(config)) return { code: 'feature-off', links: [] };
    const state = read();
    if (!state || state.active !== true) return { code: 'disabled', links: [] };
    if (!state.links.length) return { code: 'empty', links: [] };
    return { code: 'ok', links: state.links.map((link) => ({ href: link.href, anchor: link.anchor })) };
  }

  /** Hosts that were delivered and are not being served. Every delivered host when the page is off. */
  function departedHosts() {
    const state = read();
    if (!state) return [];
    const code = status().code;
    if (code !== 'ok' && code !== 'empty') return state.deliveredNetworkHosts.slice();
    const current = new Set();
    for (const link of state.links) {
      const host = networkHost(link.href);
      if (host) current.add(host);
    }
    return state.deliveredNetworkHosts.filter((host) => !current.has(host));
  }

  /** The partners path for the sitemap, or '' when the page is not public. */
  function sitemapPath(seed) {
    if (status().code !== 'ok') return '';
    const routes = resolveRoutes(seed);
    if (!routes) return '';
    return buildPath('partners', {}, routes) || '';
  }

  async function readJson(response) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  async function run() {
    let config;
    try {
      config = await getConfig();
    } catch {
      try {
        config = peekConfig() || null;
      } catch {
        config = null;
      }
    }
    if (!enabledConfig(config)) {
      const prev = read();
      if (prev?.active === true) publish({ active: false, links: [], hosts: [] });
      return { ok: false, skipped: 'disabled', called: false };
    }
    if (!base || !key || typeof fetchImpl !== 'function') return { ok: false, skipped: 'not-configured', called: false };
    let response;
    try {
      response = await fetchImpl(`${base}${PARTNER_LINKS_PATH}`, {
        headers: { Accept: 'application/json', 'x-site-key': key },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { ok: false, skipped: 'error', called: true, kept: true };
    }
    const statusCode = Number(response?.status);
    if (statusCode === 404) {
      const body = await readJson(response);
      if (plainObject(body) && body.code === 'disabled') {
        publish({ active: false, links: [], hosts: [] });
        return { ok: true, skipped: 'disabled', called: true };
      }
      return { ok: false, skipped: 'error', called: true, kept: true };
    }
    if (statusCode !== 200) {
      await response?.body?.cancel?.().catch?.(() => {});
      return { ok: false, skipped: 'error', called: true, kept: true };
    }
    const body = await readJson(response);
    if (!plainObject(body) || typeof body.enabled !== 'boolean') return { ok: false, skipped: 'malformed', called: true, kept: true };
    if (body.enabled === false) {
      const extra = Array.isArray(body.links) ? sanitizePartnerLinks(body.links).hosts : [];
      publish({ active: false, links: [], hosts: extra });
      return { ok: true, skipped: 'disabled', called: true };
    }
    if (!Array.isArray(body.links)) return { ok: false, skipped: 'malformed', called: true, kept: true };
    const clean = sanitizePartnerLinks(body.links);
    publish({ active: true, links: clean.links, hosts: clean.hosts });
    return { ok: true, called: true, count: clean.links.length };
  }

  function pull() {
    if (flight) return flight;
    flight = run().finally(() => {
      flight = null;
    });
    return flight;
  }

  return { pull, status, departedHosts, sitemapPath, scheduled, read };
}
