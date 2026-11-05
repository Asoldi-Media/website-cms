/**
 * A temporary site with a page shell, for the version 2 storefront tests.
 * Each call gets its own data folder, public shell and server.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { SITE_KEY, fakeHub, listen, login } from './_shop-harness.js';
import createCmsRoutes from '../server/routes.js';
import { mountStorefrontPages } from '../server/shop/storefront.js';

export const SHELL_HEADER = 'SHELL_HEADER';
export const SHELL_FOOTER = 'SHELL_FOOTER';

/** A version 2 seed whose routes fall through to the language defaults. */
export function storefrontSeed({ language = 'nb', pages = [], funnel = null, routes = {} } = {}) {
  const seed = {
    version: 2,
    site: { name: 'Example Shop', language, locale: language === 'en' ? 'en' : 'nb', currency: 'NOK' },
    routes,
    shell: { file: '_cms/shell.html', sourceRoute: '/' },
    pages,
  };
  if (funnel) seed.funnel = funnel;
  return seed;
}

/**
 * Boot a site and run `fn`. `version: 1` keeps the legacy pages.
 * `email: 'local'` turns the local email engine on.
 * `onApp` runs after the storefront pages are mounted and before listen.
 * @param {Function} fn
 * @param {object} [options]
 */
export async function withStorefrontSite(fn, { version = 2, language = 'nb', email = null, seed = null, onApp = null } = {}) {
  process.env.CMS_DEV_ECOMMERCE = '1';
  const previousOpen = process.env.CMS_LOCAL_OPEN;
  if (email === 'local') process.env.CMS_LOCAL_OPEN = '1';
  else delete process.env.CMS_LOCAL_OPEN;
  const hub = fakeHub();
  hub.state.siteConfig = { name: 'Example Shop', features: { ecommerce: true, emailMarketing: true } };
  const hubServer = await listen(hub.app);
  const hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
  const root = mkdtempSync(path.join(tmpdir(), 'storefront-site-'));
  const publicPath = path.join(root, 'public');
  mkdirSync(path.join(publicPath, '_cms'), { recursive: true });
  writeFileSync(
    path.join(publicPath, '_cms', 'shell.html'),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shell</title></head><body><header>${SHELL_HEADER}</header><nav>Menu</nav><main data-cms-region="main"></main><footer>${SHELL_FOOTER}</footer></body></html>`,
  );
  const siteSeed = seed || (version === 2 ? storefrontSeed({ language }) : { version: 1, site: { name: 'Example Shop', language: 'nb' } });
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({
    dataPath: root, hubUrl, siteKey: SITE_KEY, adminSecret: 'test-secret', hubEnroll: false, siteSeed, publicPath,
  });
  app.use('/api/cms', router);
  mountStorefrontPages(app, router);
  onApp?.(app, router);
  const server = await listen(app);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `${origin}/api/cms`;
  try {
    const admin = await login(base);
    await router.cms.hubConfig.get({ fresh: true });
    await fn({ base, origin, hub: hub.state, admin, cms: router.cms, root, publicPath, app });
  } finally {
    await router.cms.emailState?.settled?.().catch(() => {});
    router.cms.scheduler.stop();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => hubServer.close(resolve));
    rmSync(root, { recursive: true, force: true });
    if (previousOpen === undefined) delete process.env.CMS_LOCAL_OPEN;
    else process.env.CMS_LOCAL_OPEN = previousOpen;
  }
}
