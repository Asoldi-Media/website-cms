import express from 'express';
import { readFileSync } from 'fs';
import { createServer } from 'http';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import createCmsRoutes, { mountCmsAdmin } from './server/routes.js';

/** Local dev data folder. `fileURLToPath` keeps the drive letter right on Windows. */
export function defaultDevDataPath(env = process.env) {
  return env.CMS_DATA_PATH || fileURLToPath(new URL('./.dev-data', import.meta.url));
}

/** The JSON file named by CMS_DEV_HUB_CONFIG, or null when it is not set. Refused when NODE_ENV is production. */
export function devHubConfigPath(env = process.env) {
  const file = String(env.CMS_DEV_HUB_CONFIG || '').trim();
  if (!file) return null;
  if (String(env.NODE_ENV || '').trim() === 'production') throw new Error('CMS_DEV_HUB_CONFIG is for local development only; it is not read when NODE_ENV is production.');
  return resolve(file);
}

/**
 * A stand-in hub on this machine for local work: GET /api/hub/site-config answers with the JSON
 * file (read on every request; the CMS keeps an answer for 60 seconds, so an edit shows within about
 * a minute); every other hub call gets 404, so it can never sign anyone in or take payments.
 * Resolves { url, close }.
 */
export async function startDevHub(configPath, { host = '127.0.0.1' } = {}) {
  JSON.parse(readFileSync(configPath, 'utf8'));
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://dev-hub');
    if (req.method === 'GET' && url.pathname === '/api/hub/site-config') {
      try {
        const body = JSON.stringify(JSON.parse(readFileSync(configPath, 'utf8')));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(body);
      }
      catch {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"message":"The dev hub config file could not be read"}');
      }
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"message":"Not found"}');
  });
  await new Promise((done) => server.listen(0, host, done));
  return { url: `http://${host}:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}

/**
 * Local CMS dev server: the admin opens without a password on this machine (unless CMS_LOCAL_OPEN
 * is set to something else). Without CMS_DEV_HUB_CONFIG or CMS_HUB_URL every module is on; with
 * CMS_DEV_HUB_CONFIG, the site config (features, name, catalog type) comes from that JSON file, as
 * if a hub sent it. CMS_HUB_URL and CMS_SITE_KEY link the dev server to a real hub on this machine
 * (a local hub in safe mode), as a client site would be; they win over CMS_DEV_HUB_CONFIG. The site
 * credential is not enrolled on its own here. Resolves the listening server.
 */
export async function startDevServer(env = process.env) {
  const linkedHubUrl = String(env.CMS_HUB_URL || '').trim();
  const linkedSiteKey = String(env.CMS_SITE_KEY || '').trim();
  const hubConfig = linkedHubUrl ? null : devHubConfigPath(env);
  if (!hubConfig && !linkedHubUrl) {
    env.CMS_DEV_ECOMMERCE = env.CMS_DEV_ECOMMERCE || '1';
    env.CMS_DEV_CATALOG_TYPE = env.CMS_DEV_CATALOG_TYPE || 'menu';
    env.CMS_DEV_EMAIL = env.CMS_DEV_EMAIL || '1';
    env.CMS_DEV_BLOG = env.CMS_DEV_BLOG || '1';
    env.CMS_DEV_ANALYTICS = env.CMS_DEV_ANALYTICS || '1';
    env.CMS_DEV_GENERAL = env.CMS_DEV_GENERAL || '1';
  }
  env.CMS_LOCAL_OPEN = env.CMS_LOCAL_OPEN || '1';
  const devHub = hubConfig ? await startDevHub(hubConfig) : null;

  const port = Number(env.PORT || 3044);
  const host = env.HOST || '127.0.0.1';
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(
    '/api/cms',
    createCmsRoutes({
      dataPath: defaultDevDataPath(env),
      hubUrl: linkedHubUrl || (devHub ? devHub.url : ''),
      siteKey: linkedSiteKey || 'local-dev',
      // {data}/cms/dev-hub-config.json may stand in for the hub here (never on a server).
      localMode: true,
      hubEnroll: false,
    })
  );
  mountCmsAdmin(app);
  return new Promise((done) => {
    const server = app.listen(port, host, () => {
      console.log(`CMS dev listening on http://${host}:${port}/admin${linkedHubUrl ? ` (hub ${linkedHubUrl})` : devHub ? ` (site config from ${hubConfig})` : ''}`);
      done(server);
    });
    if (devHub) server.on('close', () => devHub.close());
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startDevServer().catch((error) => {
    console.error(error?.message || error);
    process.exit(1);
  });
}
