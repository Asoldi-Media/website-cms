/**
 * Where a site's hub address came from, for the health check: 'env', 'file', 'default' or 'unknown'. startSite()
 * knows it. A server.js that mounts the CMS itself does not say, so createCmsRoutes infers it from the places such a
 * server.js reads: CMS_HUB_URL, then cms.config.json (in the folder of the site's cms.site.json, else the working
 * directory), then the default address.
 */
import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';

export const DEFAULT_HUB_URL = 'https://asoldi.com';

/** cms.config.json in `root`, or {} when it is missing or unreadable. */
export function readSiteConfig(root) {
    const configPath = join(root, 'cms.config.json');
    if (!existsSync(configPath))
        return {};
    try {
        const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    }
    catch {
        return {};
    }
}

/** cms.config.json from `root` (the folder of the site's seed file) when it has one, else from the working directory. */
function siteConfigFor(root) {
    const fromRoot = root ? readSiteConfig(root) : {};
    if (Object.keys(fromRoot).length)
        return fromRoot;
    const fromCwd = readSiteConfig(process.cwd());
    if (Object.keys(fromCwd).length)
        return fromCwd;
    // The oldest server.js shape names no seed path: use the folder of the script that started the process.
    return process.argv[1] ? readSiteConfig(dirname(resolve(process.argv[1]))) : {};
}

/**
 * The source of `hubUrl` when the caller did not name one: 'env' when it equals a set CMS_HUB_URL, 'file' when it
 * equals the hubUrl in cms.config.json (as written or trimmed; read from `root`, the folder of the seed file the CMS
 * loads, else the working directory), 'default' when it is the default address, else 'unknown'. Checked in that order, the order every server.js variant reads them in, so it names the same source
 * startSite() would for the same environment and file.
 */
export function inferHubSource({ hubUrl, env = process.env, fileConfig, root = '' } = {}) {
    if (typeof hubUrl !== 'string')
        return 'unknown';
    if (typeof env?.CMS_HUB_URL === 'string' && hubUrl === env.CMS_HUB_URL)
        return 'env';
    const file = fileConfig === undefined ? siteConfigFor(root) : fileConfig;
    if (typeof file?.hubUrl === 'string' && (hubUrl === file.hubUrl || hubUrl === file.hubUrl.trim()))
        return 'file';
    if (hubUrl === DEFAULT_HUB_URL)
        return 'default';
    return 'unknown';
}
