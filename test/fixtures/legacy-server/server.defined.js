import createCmsRoutes, { mountCmsAdmin } from '@damianhch/client-cms';
import express from 'express';
import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const publicPath = process.env.CMS_PUBLIC_PATH
  ? resolve(process.env.CMS_PUBLIC_PATH)
  : join(__dirname, 'public');
const siteSeedPath = process.env.CMS_SITE_SEED
  ? resolve(process.env.CMS_SITE_SEED)
  : join(__dirname, 'cms.site.json');

function readCmsConfig() {
  const configPath = join(__dirname, 'cms.config.json');
  if (!existsSync(configPath)) return {};
  try {
    return JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    return {};
  }
}

const fileConfig = readCmsConfig();
// An explicit "" in cms.config.json means "no hub" (test runs, local hub
// target); only a missing key falls back to asoldi.com.
const hubUrl =
  process.env.CMS_HUB_URL !== undefined
    ? process.env.CMS_HUB_URL
    : Object.prototype.hasOwnProperty.call(fileConfig, 'hubUrl') && typeof fileConfig.hubUrl === 'string'
      ? fileConfig.hubUrl.trim()
      : 'https://asoldi.com';
const siteKey = process.env.CMS_SITE_KEY || fileConfig.siteKey || '';

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(
  '/api/cms',
  createCmsRoutes({
    hubUrl,
    siteKey,
    // Step 3 "CMS hookup" output from Website Creator: lists seed, form bindings, page map.
    siteSeedPath,
    publicPath,
  })
);
mountCmsAdmin(app, { publicPath, siteSeedPath });
app.use(express.static(publicPath, { index: 'index.html' }));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on ${PORT}, public dir ${publicPath}`);
});
