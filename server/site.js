/**
 * startSite(): the whole client-site server, so a site's server.js can be three lines and routing upgrades ship
 * with the package:
 *
 *   import { startSite } from '@damianhch/client-cms/site';
 *   import { dirname } from 'path'; import { fileURLToPath } from 'url';
 *   startSite({ root: dirname(fileURLToPath(import.meta.url)), legacyPrecedence: 'defined' });
 *
 * It does what the template server.js does: CMS_HUB_URL, CMS_SITE_KEY, CMS_PUBLIC_PATH, CMS_SITE_SEED, CMS_DATA_PATH and PORT,
 * then cms.config.json, the CMS API at /api/cms, the admin and public HTML tracker, then the public folder.
 */
import express from 'express';
import { join, resolve } from 'path';
import createCmsRoutes, { mountCmsAdmin } from './routes.js';
import { mountStorefrontPages } from './shop/storefront.js';
import { createNotFoundHandler } from './html-tracker.js';
import { DEFAULT_HUB_URL, readSiteConfig } from './hub-source.js';

export { DEFAULT_HUB_URL, readSiteConfig };
/** How an empty CMS_HUB_URL is read: 'defined' (an empty value means no hub) or 'truthy' (it falls through to the file). */
export const LEGACY_PRECEDENCES = Object.freeze(['defined', 'truthy']);

/**
 * The hub address and where it came from ('env', 'file' or 'default').
 * 'defined': a set CMS_HUB_URL wins even when empty, then a hubUrl string in the file (an explicit "" means no hub),
 * then the default. 'truthy': a non-empty CMS_HUB_URL, then a non-empty hubUrl in the file, then the default.
 */
export function resolveHubUrl({ env = process.env, fileConfig = {}, legacyPrecedence = 'defined' } = {}) {
    if (legacyPrecedence === 'truthy') {
        if (env.CMS_HUB_URL)
            return { hubUrl: env.CMS_HUB_URL, source: 'env' };
        if (fileConfig.hubUrl)
            return { hubUrl: fileConfig.hubUrl, source: 'file' };
        return { hubUrl: DEFAULT_HUB_URL, source: 'default' };
    }
    if (env.CMS_HUB_URL !== undefined)
        return { hubUrl: env.CMS_HUB_URL, source: 'env' };
    if (Object.prototype.hasOwnProperty.call(fileConfig, 'hubUrl') && typeof fileConfig.hubUrl === 'string')
        return { hubUrl: fileConfig.hubUrl.trim(), source: 'file' };
    return { hubUrl: DEFAULT_HUB_URL, source: 'default' };
}

/** The settings startSite boots with; nothing here is logged except the hub source. */
export function siteSettings({ root = process.cwd(), env = process.env, legacyPrecedence = 'defined' } = {}) {
    if (!LEGACY_PRECEDENCES.includes(legacyPrecedence))
        throw new Error(`legacyPrecedence must be one of ${LEGACY_PRECEDENCES.join(', ')}`);
    const siteRoot = resolve(root);
    const fileConfig = readSiteConfig(siteRoot);
    const { hubUrl, source } = resolveHubUrl({ env, fileConfig, legacyPrecedence });
    return {
        root: siteRoot,
        port: env.PORT || 3000,
        publicPath: env.CMS_PUBLIC_PATH ? resolve(env.CMS_PUBLIC_PATH) : join(siteRoot, 'public'),
        siteSeedPath: env.CMS_SITE_SEED ? resolve(env.CMS_SITE_SEED) : join(siteRoot, 'cms.site.json'),
        hubUrl,
        hubSource: source,
        siteKey: env.CMS_SITE_KEY || fileConfig.siteKey || '',
        // Passed on as given: the CMS resolves it against the working directory, as it always did for CMS_DATA_PATH.
        dataPath: String(env.CMS_DATA_PATH || '').trim(),
    };
}

/** The Express app of a client site, without listening. */
export function createSiteApp(settings) {
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    const cms = createCmsRoutes({
        hubUrl: settings.hubUrl,
        siteKey: settings.siteKey,
        hubSource: settings.hubSource,
        dataPath: settings.dataPath || undefined,
        siteSeedPath: settings.siteSeedPath,
        publicPath: settings.publicPath,
    });
    app.use('/api/cms', cms);
    mountStorefrontPages(app, cms);
    mountCmsAdmin(app, { publicPath: settings.publicPath, siteSeedPath: settings.siteSeedPath, cms: cms.cms });
    app.use(express.static(settings.publicPath, { index: 'index.html' }));
    // A version 2 site answers an unknown address in its own shell; a version 1 site keeps Express's default 404.
    app.use(createNotFoundHandler(app, settings.publicPath, { siteSeedPath: settings.siteSeedPath, cms: cms.cms }));
    return app;
}

/**
 * Start the client site: listen on PORT (default 3000) on 0.0.0.0. Returns { app, server, settings }.
 * Pass `listen: false` to get the app without a server. `env` supplies the settings above (PORT, CMS_HUB_URL,
 * CMS_SITE_KEY, CMS_PUBLIC_PATH, CMS_SITE_SEED and CMS_DATA_PATH); the CMS's other switches are read from process.env.
 */
export function startSite({ root = process.cwd(), legacyPrecedence = 'defined', env = process.env, listen = true, log = console } = {}) {
    const settings = siteSettings({ root, env, legacyPrecedence });
    const app = createSiteApp(settings);
    if (!listen)
        return { app, server: null, settings };
    const server = app.listen(settings.port, '0.0.0.0', () => {
        log.log(`Server listening on ${settings.port}, public dir ${settings.publicPath} (hub address from ${settings.hubSource})`);
    });
    return { app, server, settings };
}
