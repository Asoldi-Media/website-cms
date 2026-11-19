/**
 * A temporary version 2 site for the request-flow tests: a public folder, a seed file, a data folder and the app,
 * either through `startSite` (shell 404 included) or wired by hand the way an older custom server.js does it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { listen } from './_shop-harness.js';
import createCmsRoutes, { mountCmsAdmin } from '../server/routes.js';
import { startSite } from '../server/site.js';
import { cmsFromApp } from '../server/html-tracker-v2.js';

export const SHELL_HEADER = 'SHELL_HEADER';
export const SHELL_FOOTER = 'SHELL_FOOTER';
export const SHELL = `<!doctype html><html lang="nb"><head><meta charset="utf-8"><title>Shell</title></head><body><header>${SHELL_HEADER}</header><main data-cms-region="main"></main><footer>${SHELL_FOOTER}</footer></body></html>`;

/** A version 2 seed with the nb defaults for its routes. */
export function trackerSeed(extra = {}) {
  return {
    version: 2,
    site: { name: 'Example Shop', language: 'nb', locale: 'nb-NO', currency: 'NOK' },
    routes: {},
    shell: { file: '_cms/shell.html', sourceRoute: '/' },
    pages: [],
    ...extra,
  };
}

/**
 * Boot a site and run `fn`. `files` maps public paths to text; `products` and `posts` go straight into the store.
 * `custom: true` mounts the CMS the way an older server.js does (no 404 handler); otherwise `startSite` builds the app.
 * @param {Function} fn receives { origin, get, cms, store, publicPath, root, seedPath }
 * @param {object} [options]
 */
export async function withTrackerSite(fn, { seed = trackerSeed(), files = {}, custom = false, products = [], posts = [], categories = [], shell = true } = {}) {
  const previous = process.env.CMS_DEV_ECOMMERCE;
  process.env.CMS_DEV_ECOMMERCE = '1';
  const root = mkdtempSync(path.join(tmpdir(), 'tracker-site-'));
  const publicPath = path.join(root, 'public');
  const seedPath = path.join(root, 'cms.site.json');
  const dataPath = path.join(root, 'data');
  mkdirSync(publicPath, { recursive: true });
  if (shell) {
    mkdirSync(path.join(publicPath, '_cms'), { recursive: true });
    writeFileSync(path.join(publicPath, '_cms', 'shell.html'), SHELL);
  }
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(publicPath, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  writeFileSync(seedPath, JSON.stringify(seed));
  const env = { PORT: '0', CMS_HUB_URL: '', CMS_SITE_KEY: 'tracker-test', CMS_PUBLIC_PATH: publicPath, CMS_SITE_SEED: seedPath, CMS_DATA_PATH: dataPath };
  let app;
  if (custom) {
    app = express();
    app.use(express.json());
    const router = createCmsRoutes({ hubUrl: '', siteKey: env.CMS_SITE_KEY, dataPath, siteSeedPath: seedPath, publicPath, hubEnroll: false });
    app.use('/api/cms', router);
    mountCmsAdmin(app, { publicPath, siteSeedPath: seedPath });
    app.use(express.static(publicPath, { index: 'index.html' }));
  } else {
    app = startSite({ root, env, listen: false }).app;
  }
  const cms = cmsFromApp(app);
  const { store } = cms;
  const made = { categories: categories.map((row) => store.createCategory(row)), products: [], posts: [] };
  for (const row of categories.length ? products.map((p) => ({ ...p, categoryId: p.categoryId ?? '' })) : products) {
    const created = store.createProduct({ productType: 'normal', status: 'active', ...row });
    made.products.push(created.product || created);
  }
  for (const row of posts) {
    const created = store.createPost({ status: 'published', blocks: [{ type: 'text', text: 'Body text.' }], ...row });
    made.posts.push(created.post || created);
  }
  const server = await listen(app);
  const origin = `http://127.0.0.1:${server.address().port}`;
  // node:http, not fetch: fetch drops a conditional request's validators from the cache and adds no-cache.
  const get = (url, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const target = new URL(url, origin);
    const req = http.request({ host: target.hostname, port: target.port, path: `${target.pathname}${target.search}`, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const lower = Object.fromEntries(Object.entries(res.headers).map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : value]));
        resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), headers: { get: (name) => lower[String(name).toLowerCase()] ?? null }, raw: res.headers });
      });
    });
    req.on('error', reject);
    req.end();
  });
  try {
    await fn({ origin, get, cms, store, made, publicPath, root, seedPath, app });
  } finally {
    cms.scheduler.stop();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.CMS_DEV_ECOMMERCE;
    else process.env.CMS_DEV_ECOMMERCE = previous;
  }
}
