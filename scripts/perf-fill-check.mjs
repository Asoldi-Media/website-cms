/**
 * Release check for server-side fill speed, over HTTP on 127.0.0.1.
 *
 *   node scripts/perf-fill-check.mjs [--concurrency 20] [--rounds 10] [--size-kb 310] [--limit-ms 500] [--json]
 *
 * Builds a temporary shop and pads each heavy page with ordinary body markup.
 * Each page kind prints a warm line and a cold line. The cold line clears the
 * HTML parse cache before every request and is the release gate: exit 1 when
 * any cold p95 is not under the limit, a request failed, or no page kind ran.
 * Not part of npm test: timings on a shared machine vary.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { clearCompileCache, compileCacheStats } from '../server/html-splice.js';
import { cmsFromApp } from '../server/html-tracker-v2.js';
import { startSite } from '../server/site.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHELL_DIR = path.join(ROOT, 'test', 'fixtures', 'shells', 'stamped');
const COMMENT_BYTES = 7;
// Eight elements and no data-cms attributes. One comment is a single parse node, so the pad is repeated markup.
const PAD_BLOCK = '<section class="pad"><h3>Lorem</h3><p>Ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. <a href="#">sit</a> amet <em>consectetur</em>.</p><ul><li>One</li><li>Two</li></ul></section>';
const SHELL = '<!doctype html><html lang="nb"><head><meta charset="utf-8"><title>Example Market</title></head><body><header>Example Market</header><main data-cms-region="main"></main></body></html>';

const CATEGORIES = [
  { name: 'Bowls', sortOrder: 1 },
  { name: 'Linen', sortOrder: 2 },
  { name: 'Pantry', sortOrder: 3 },
];

const PRODUCTS = [
  ['Cedar Bowl', 'cedar-bowl'],
  ['Ash Plate', 'ash-plate'],
  ['Oak Cup', 'oak-cup'],
  ['Birch Tray', 'birch-tray'],
  ['Linen Napkin', 'linen-napkin'],
  ['Wool Runner', 'wool-runner'],
  ['Cotton Cloth', 'cotton-cloth'],
  ['Hemp Sack', 'hemp-sack'],
  ['Rye Tin', 'rye-tin'],
  ['Oat Jar', 'oat-jar'],
  ['Honey Pot', 'honey-pot'],
  ['Salt Crock', 'salt-crock'],
].map(([name, handle], index) => ({
  name,
  handle,
  price: 40 + index * 15,
  stockQty: 8,
  productType: 'menu',
  status: 'active',
  subtitle: 'Example Market',
  description: '<p>A made-up item on the example market table.</p>',
  allergens: 'None listed',
}));

const POSTS = [
  ['Market Morning', 'market-morning'],
  ['Linen Care', 'linen-care'],
  ['Pantry Notes', 'pantry-notes'],
  ['Winter Stores', 'winter-stores'],
  ['Table Setting', 'table-setting'],
  ['Harbour Bread', 'harbour-bread'],
].map(([title, slug]) => ({
  title,
  slug,
  authorName: 'Example Editor',
  status: 'published',
  excerpt: 'Notes from the example market.',
}));

/** Page kinds measured over the version 2 page router. */
function pageSpecs() {
  const product = { name: 'Cedar Bowl', handle: 'cedar-bowl' };
  const post = { title: 'Market Morning', slug: 'market-morning' };
  return [
    spec('product', 'product-page.html', 'templates/product.html', {
      route: '/templates/product', kind: 'product-page', title: 'Product', binding: { mode: 'template' },
    }, () => `/produkter/${product.handle}`, 'product.name', product.name),
    spec('product-listing', 'menu-index.html', 'templates/listing.html', {
      route: '/templates/listing', kind: 'product-index', title: 'Products', binding: { mode: 'template' },
    }, () => '/produkter', 'listing.item.name', product.name),
    spec('blog-post', 'blog-post.html', 'templates/post.html', {
      route: '/templates/post', kind: 'blog-post', title: 'Post', binding: { mode: 'template' },
    }, () => `/blogg/${post.slug}`, 'post.title', post.title),
    spec('blog-listing', 'blog-index.html', 'templates/blog.html', {
      route: '/templates/blog', kind: 'blog-index', title: 'Blog', binding: { mode: 'template' },
    }, () => '/blogg', 'listing.item.name', post.title),
    spec('menu', 'menu-index.html', 'meny.html', {
      route: '/meny', kind: 'menu', title: 'Menu', binding: { mode: 'template' },
    }, () => '/meny', 'listing.item.name', product.name),
  ];
}

function spec(kind, shellName, file, seedPage, pathname, slot, marker) {
  const shellPath = path.join(SHELL_DIR, shellName);
  if (!existsSync(shellPath)) throw new Error(`Missing stamped shell ${shellName}`);
  const shell = readFileSync(shellPath, 'utf8').replace(/\r\n/g, '\n');
  return { kind, file, seedPage, pathname, slot, marker, shell };
}

function siteSeed(pages) {
  return {
    version: 2,
    site: { name: 'Example Market', language: 'nb', locale: 'nb-NO', currency: 'NOK' },
    routes: {},
    shell: { file: '_cms/shell.html', sourceRoute: '/' },
    catalog: {
      catalogType: 'menu',
      source: 'live',
      confirmedAt: '2026-06-01T09:00:00Z',
      categories: [],
      products: [],
    },
    pages,
  };
}

/**
 * Nearest-rank percentile. `p` is from 0 to 100. p0 is the minimum and p100 is the maximum.
 * Rank is `ceil(p * n / 100)` so the multiplication stays exact for integer ranks. An empty list throws.
 * @param {number[]} values
 * @param {number} p
 */
export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) throw new Error('percentile of an empty list');
  const rank = Number(p);
  if (!Number.isFinite(rank) || rank < 0 || rank > 100) throw new Error('percentile p must be between 0 and 100');
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return sorted[Math.max(1, Math.ceil((rank * n) / 100)) - 1];
}

/**
 * Pad `html` to exactly `targetBytes` UTF-8 bytes. Markup blocks go in before `</body>`
 * (or at the end when there is no `</body>`), then one comment makes the length exact.
 * A target that is not larger than the input returns the input.
 * @param {string} html
 * @param {number} targetBytes
 */
export function padHtml(html, targetBytes) {
  const input = String(html ?? '');
  const target = Number(targetBytes);
  if (!Number.isFinite(target) || target < 0) throw new Error('padHtml target must be a non-negative byte length');
  const current = Buffer.byteLength(input);
  if (target <= current) return input;
  const gap = target - current;
  if (gap < COMMENT_BYTES) throw new Error(`padHtml needs at least ${COMMENT_BYTES} extra bytes for a comment`);
  const blockBytes = Buffer.byteLength(PAD_BLOCK);
  let blocks = Math.floor(gap / blockBytes);
  let rest = gap - blocks * blockBytes;
  if (rest !== 0 && rest < COMMENT_BYTES) {
    blocks -= 1;
    rest += blockBytes;
  }
  const comment = rest === 0 ? '' : `<!--${' '.repeat(rest - COMMENT_BYTES)}-->`;
  const pad = `${PAD_BLOCK.repeat(blocks)}${comment}`;
  const at = lastBodyClose(input);
  if (at === -1) return input + pad;
  return `${input.slice(0, at)}${pad}${input.slice(at)}`;
}

function lastBodyClose(html) {
  const re = /<\/body>/gi;
  let at = -1;
  for (let match = re.exec(html); match; match = re.exec(html)) at = match.index;
  return at;
}

function insertedMarkup(shell, padded) {
  const at = lastBodyClose(shell);
  if (at === -1) return padded.startsWith(shell) ? padded.slice(shell.length) : '';
  const head = shell.slice(0, at);
  const tail = shell.slice(at);
  if (!padded.startsWith(head) || !padded.endsWith(tail) || padded.length < shell.length) return '';
  return padded.slice(head.length, padded.length - tail.length);
}

function paddingElements(shell, padded) {
  return (insertedMarkup(shell, padded).match(/<[a-zA-Z]/g) || []).length;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The ssr mark is on `<html>`, before `<body>`. A title or og:title is not a filled slot.
function hasSsrMark(html) {
  return /<html\b[^>]*\bdata-cms-ssr\s*=\s*["']1["']/i.test(html);
}

function matchingClose(html, tag, from) {
  const re = new RegExp(`<(/?)${escapeRegExp(tag)}\\b[^>]*>`, 'gi');
  re.lastIndex = from;
  let depth = 1;
  for (let match = re.exec(html); match; match = re.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return match.index;
  }
  return -1;
}

function slotHasValue(body, slot, value) {
  const re = new RegExp(`<([a-zA-Z][\\w:-]*)\\b[^>]*\\bdata-cms-slot\\s*=\\s*(["'])${escapeRegExp(slot)}\\2[^>]*>`, 'gi');
  for (let match = re.exec(body); match; match = re.exec(body)) {
    const start = match.index + match[0].length;
    const close = matchingClose(body, match[1], start);
    if (close !== -1 && body.slice(start, close).includes(value)) return true;
    re.lastIndex = start;
  }
  return false;
}

/**
 * True when the page is marked filled and, after `<body>`, the slot element contains `value`.
 * @param {string} html
 * @param {string} slot
 * @param {string} value
 */
export function bodyHasFilledSlot(html, slot, value) {
  const text = String(html ?? '');
  const needle = String(value ?? '');
  if (!needle || !slot || !hasSsrMark(text)) return false;
  const bodyAt = text.search(/<body\b/i);
  if (bodyAt < 0) return false;
  return slotHasValue(text.slice(bodyAt), String(slot), needle);
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function positiveInt(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be an integer of at least 1`);
  return n;
}

function positiveNumber(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a number greater than 0`);
  return n;
}

/** Defaults match the release check: 20 at once, 10 rounds, a 310 KB page, p95 under 500 ms. */
export function normalizeOptions(options = {}) {
  return {
    concurrency: positiveInt(options.concurrency ?? 20, 'concurrency'),
    rounds: positiveInt(options.rounds ?? 10, 'rounds'),
    sizeKb: positiveNumber(options.sizeKb ?? 310, 'sizeKb'),
    limitMs: positiveNumber(options.limitMs ?? 500, 'limitMs'),
  };
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    const key = { '--concurrency': 'concurrency', '--rounds': 'rounds', '--size-kb': 'sizeKb', '--limit-ms': 'limitMs' }[arg];
    if (!key) throw new Error(`Unknown argument ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    options[key] = value;
    i += 1;
  }
  return options;
}

function formatLine(page) {
  const size = Number(page.sizeKb || 0).toFixed(1).padStart(6);
  const requests = String(page.requests).padStart(4);
  const elements = String(page.elements ?? 0).padStart(5);
  const num = (value) => (value == null || Number.isNaN(value) ? '    n/a' : Number(value).toFixed(1).padStart(7));
  const line = String(page.line || '').padEnd(4);
  const hits = String(page.cacheHits ?? 0).padStart(4);
  const misses = String(page.cacheMisses ?? 0).padStart(5);
  return `${String(page.kind).padEnd(16)} ${line}  ${size} KB  ${elements} el  ${requests} req  p50 ${num(page.p50)} ms  p95 ${num(page.p95)} ms  max ${num(page.max)} ms  ${page.verdict}  hits ${hits} misses ${misses}`;
}

function listen(app) {
  let clearEach = false;
  let account = null;
  // clearCompileCache zeroes the counters, so each span is noted before a clear and the line total is the sum.
  const note = () => {
    if (!account) return;
    const now = compileCacheStats();
    if (now.hits >= account.mark.hits && now.misses >= account.mark.misses) {
      account.hits += now.hits - account.mark.hits;
      account.misses += now.misses - account.mark.misses;
    }
    account.mark = now;
  };
  const server = http.createServer((req, res) => {
    if (clearEach) {
      note();
      clearCompileCache();
      if (account) account.mark = compileCacheStats();
    }
    let noted = false;
    const done = () => {
      if (noted) return;
      noted = true;
      note();
    };
    res.on('finish', done);
    res.on('close', done);
    app(req, res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      setClearEach(value) { clearEach = value === true; },
      startLine() {
        account = { hits: 0, misses: 0, mark: compileCacheStats() };
      },
      endLine() {
        note();
        const out = { hits: account ? account.hits : 0, misses: account ? account.misses : 0 };
        account = null;
        return out;
      },
    }));
  });
}

function timedGet(origin, pathname, agent) {
  const url = new URL(pathname, origin);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (row) => {
      if (settled) return;
      settled = true;
      resolve(row);
    };
    let started = 0;
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: 'GET',
      agent,
      headers: { Connection: 'close', Host: url.host },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => finish({ status: res.statusCode, ms: performance.now() - started, body: Buffer.concat(chunks) }));
      res.on('error', (error) => {
        req.destroy();
        finish({ status: res.statusCode || 0, ms: performance.now() - started, body: Buffer.alloc(0), error: error.message || 'response aborted' });
      });
      res.on('close', () => {
        if (!res.complete) {
          req.destroy();
          finish({ status: res.statusCode || 0, ms: performance.now() - started, body: Buffer.alloc(0), error: 'response aborted' });
        }
      });
    });
    req.setTimeout(30_000, () => req.destroy(new Error('timed out')));
    req.on('error', (error) => finish({ status: 0, ms: 0, body: Buffer.alloc(0), error: error.message || 'request failed' }));
    started = performance.now();
    req.end();
  });
}

/**
 * The fill and the injected script tags change the byte length, so the pad is sized until the
 * response is within 5% of the target.
 */
async function fitPage(filePath, shell, target, fetchPage) {
  let aim = target;
  let sample = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let padded;
    try {
      padded = padHtml(shell, aim);
    } catch {
      return sample;
    }
    const fileBytes = Buffer.byteLength(padded);
    writeFileSync(filePath, padded);
    sample = await fetchPage();
    const served = sample.body.length;
    if (sample.status === 200 && served >= target * 0.95 && served <= target * 1.05) return sample;
    if (sample.status !== 200 || !served) return sample;
    const next = target - (served - fileBytes);
    if (next <= Buffer.byteLength(shell) || next === aim) return sample;
    aim = next;
  }
  return sample;
}

function withinTarget(bytes, target) {
  return bytes >= target * 0.95 && bytes <= target * 1.05;
}

function summarize(kind, line, target, warmup, samples, slot, marker, limitMs, elements, cache) {
  const checked = [...warmup, ...samples];
  const reasons = [];
  let status = checked.length ? 200 : 0;
  let filled = checked.length > 0;
  for (const sample of checked) {
    if (sample.error || sample.status !== 200) {
      status = sample.status || 0;
      filled = false;
      reasons.push(sample.error || `HTTP ${sample.status}`);
      break;
    }
    const html = sample.body.toString('utf8');
    if (!bodyHasFilledSlot(html, slot, marker)) {
      filled = false;
      reasons.push(`response body has no filled ${slot}`);
      break;
    }
    if (!withinTarget(sample.body.length, target)) {
      reasons.push(`served ${sample.body.length} bytes is outside 5% of ${target}`);
      break;
    }
  }
  const times = samples.filter((sample) => !sample.error && sample.status === 200).map((sample) => sample.ms);
  const sized = checked.find((sample) => sample && sample.body && sample.body.length);
  const bytes = sized ? sized.body.length : 0;
  let p50 = null;
  let p95 = null;
  let max = null;
  if (times.length) {
    p50 = round1(percentile(times, 50));
    p95 = round1(percentile(times, 95));
    max = round1(Math.max(...times));
    if (line === 'cold' && p95 >= limitMs) reasons.push(`p95 ${p95.toFixed(1)} ms is not under ${limitMs} ms`);
  } else if (!reasons.length) {
    reasons.push('no successful request');
  }
  return {
    kind,
    line,
    elements,
    sizeKb: round1(bytes / 1024),
    bytes,
    requests: samples.length,
    p50,
    p95,
    max,
    verdict: reasons.length ? 'fail' : 'pass',
    status,
    filled,
    cacheHits: cache?.hits ?? 0,
    cacheMisses: cache?.misses ?? 0,
    reason: reasons.join('; '),
  };
}

async function collectTimes(fetchPage, settings) {
  const warmup = await Promise.all(Array.from({ length: settings.concurrency }, fetchPage));
  const samples = [];
  for (let round = 0; round < settings.rounds; round += 1) {
    const batch = await Promise.all(Array.from({ length: settings.concurrency }, fetchPage));
    samples.push(...batch);
  }
  return { warmup, samples };
}

async function measurePage(origin, page, settings, publicPath, session) {
  const target = Math.round(settings.sizeKb * 1024);
  const filePath = path.join(publicPath, page.file);
  const agent = new http.Agent({ keepAlive: false, maxSockets: settings.concurrency });
  const fetchPage = () => timedGet(origin, page.pathname(), agent);
  try {
    session.setClearEach(false);
    await fitPage(filePath, page.shell, target, fetchPage);
    const elements = paddingElements(page.shell, readFileSync(filePath, 'utf8'));
    const lines = [];
    for (const line of ['warm', 'cold']) {
      session.setClearEach(line === 'cold');
      session.startLine();
      const { warmup, samples } = await collectTimes(fetchPage, settings);
      const cache = session.endLine();
      lines.push(summarize(page.kind, line, target, warmup, samples, page.slot, page.marker, settings.limitMs, elements, cache));
    }
    return lines;
  } finally {
    session.setClearEach(false);
    agent.destroy();
  }
}

function failedPage(kind, line, reason) {
  return {
    kind,
    line,
    elements: 0,
    sizeKb: 0,
    bytes: 0,
    requests: 0,
    p50: null,
    p95: null,
    max: null,
    verdict: 'fail',
    status: 0,
    filled: false,
    cacheHits: 0,
    cacheMisses: 0,
    reason,
  };
}

function restoreEnv(saved) {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** Shop, blog and menu flags the HTTP tests use so those page kinds render. */
function enablePageFeatures() {
  const saved = {
    CMS_DEV_ECOMMERCE: process.env.CMS_DEV_ECOMMERCE,
    CMS_DEV_BLOG: process.env.CMS_DEV_BLOG,
    CMS_DEV_CATALOG_TYPE: process.env.CMS_DEV_CATALOG_TYPE,
    CMS_ADMIN_PASSWORD: process.env.CMS_ADMIN_PASSWORD,
  };
  process.env.CMS_DEV_ECOMMERCE = '1';
  process.env.CMS_DEV_BLOG = '1';
  process.env.CMS_DEV_CATALOG_TYPE = 'menu';
  // A usable local login so the first start does not write a one-time admin file.
  process.env.CMS_ADMIN_PASSWORD = 'fill-check-1';
  return saved;
}

function bindSignals(cleanup) {
  let exiting = false;
  const on = (code) => {
    if (exiting) return;
    exiting = true;
    Promise.resolve(cleanup()).catch(() => {}).finally(() => process.exit(code));
  };
  const sigint = () => on(130);
  const sigterm = () => on(143);
  process.on('SIGINT', sigint);
  process.on('SIGTERM', sigterm);
  return () => {
    process.off('SIGINT', sigint);
    process.off('SIGTERM', sigterm);
  };
}

let activeCleanup = null;

async function withShop(files, seed, fn) {
  const savedEnv = enablePageFeatures();
  let root = '';
  let server = null;
  let cms = null;
  let pending = null;
  const cleanup = () => {
    if (!pending) {
      pending = (async () => {
        try {
          try {
            cms?.scheduler?.stop?.();
          } catch {
            /* the server still has to close */
          }
          if (server) {
            const current = server;
            server = null;
            if (typeof current.closeAllConnections === 'function') current.closeAllConnections();
            await new Promise((resolve) => current.close(() => resolve()));
          }
        } finally {
          if (root) {
            const dir = root;
            root = '';
            rmSync(dir, { recursive: true, force: true });
          }
          restoreEnv(savedEnv);
        }
      })();
    }
    return pending;
  };
  activeCleanup = cleanup;
  try {
    root = mkdtempSync(path.join(tmpdir(), 'cms-fill-'));
    const publicPath = path.join(root, 'public');
    const seedPath = path.join(root, 'cms.site.json');
    const dataPath = path.join(root, 'data');
    mkdirSync(path.join(publicPath, '_cms'), { recursive: true });
    writeFileSync(path.join(publicPath, '_cms', 'shell.html'), SHELL);
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(publicPath, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    writeFileSync(seedPath, JSON.stringify(seed));
    const app = startSite({
      root,
      listen: false,
      env: {
        PORT: '0',
        CMS_HUB_URL: '',
        CMS_SITE_KEY: 'fill-check',
        CMS_PUBLIC_PATH: publicPath,
        CMS_SITE_SEED: seedPath,
        CMS_DATA_PATH: dataPath,
      },
    }).app;
    cms = cmsFromApp(app);
    const { store } = cms;
    const categories = CATEGORIES.map((row) => {
      const created = store.createCategory(row);
      if (!created.ok || !created.category?.id) throw new Error(created.error || 'Could not create a category');
      return created.category;
    });
    const products = [];
    for (const row of PRODUCTS) {
      const created = store.createProduct({ ...row, categoryId: '' });
      if (!created.ok) throw new Error(created.error || 'Could not create a product');
      products.push(created.product);
    }
    for (const row of POSTS) {
      const created = store.createPost({ status: 'published', blocks: [{ type: 'text', text: 'Body text.' }], ...row });
      if (!created.ok) throw new Error(created.error || 'Could not create a post');
    }
    for (let i = 0; i < products.length; i += 1) {
      const updated = store.updateProduct(products[i].id, { categoryId: categories[i % categories.length].id });
      if (!updated.ok) throw new Error(updated.error || 'Could not set a product category');
    }
    const listening = await listen(app);
    server = listening.server;
    const origin = `http://127.0.0.1:${server.address().port}`;
    return await fn({ origin, publicPath, session: listening });
  } finally {
    await cleanup();
    if (activeCleanup === cleanup) activeCleanup = null;
  }
}

/**
 * Run the fill check in process. Resolves with the same numbers the CLI prints. Does not exit the process.
 * @param {{concurrency?: number, rounds?: number, sizeKb?: number, limitMs?: number}} [options]
 */
export async function run(options = {}) {
  const settings = normalizeOptions(options);
  const specs = pageSpecs();
  const target = Math.round(settings.sizeKb * 1024);
  const files = {};
  for (const page of specs) files[page.file] = padHtml(page.shell, target);
  const measured = await withShop(files, siteSeed(specs.map((page) => page.seedPage)), async ({ origin, publicPath, session }) => {
    const pages = [];
    for (const page of specs) {
      try {
        pages.push(...await measurePage(origin, page, settings, publicPath, session));
      } catch (error) {
        const reason = error.message || 'page failed';
        pages.push(failedPage(page.kind, 'warm', reason), failedPage(page.kind, 'cold', reason));
      }
    }
    return pages;
  });
  const cold = measured.filter((page) => page.line === 'cold');
  return {
    ok: cold.length > 0 && measured.every((page) => page.verdict === 'pass'),
    limitMs: settings.limitMs,
    concurrency: settings.concurrency,
    rounds: settings.rounds,
    sizeKb: settings.sizeKb,
    pages: measured,
  };
}

function printResult(result, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  for (const page of result.pages) process.stdout.write(`${formatLine(page)}\n`);
  if (!result.pages.length) process.stderr.write('No page kind ran.\n');
  for (const page of result.pages) {
    if (page.reason) process.stderr.write(`${page.kind} ${page.line}: ${page.reason}\n`);
  }
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const unbind = bindSignals(() => activeCleanup?.());
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = await run(args);
    printResult(result, args.json === true);
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`${error.message || 'fill check failed'}\n`);
    process.exitCode = 1;
  } finally {
    unbind();
  }
}
