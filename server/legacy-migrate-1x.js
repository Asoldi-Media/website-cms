/**
 * Offline copy of a CMS 1.7 data directory into the layout CMS 2.4 reads.
 *
 * What 2.4 already does with a 1.x directory, and what this module calls instead of redoing:
 *
 * - data-path.js `migrateLegacyCmsData` copies `./data/cms` into an empty data directory on
 *   start. It does not change records, and it writes next to the process, so an explicit
 *   from/to migration does not call it. The source stays untouched.
 * - Boot migrations in server/migrations.js are idempotent. This module calls their functions
 *   directly. `runMigrations` is not called: it takes a backup whose id is random and writes a
 *   lock file, so two runs would not be byte-identical.
 *   - 2.3.0-remove-stale-temp-files: nothing to remove in a directory we just wrote.
 *   - 2.3.0-features-client-toggles: `migrateFeatureToggles`, the first-start toggle writer.
 *     An existing site keeps the new automatic emails off.
 *   - 2.3.0-settings-owner-edits: `stampOwnerShopEdits`, after seller and shipping are mapped.
 *   - 2.3.0-orders-manual-numbers: `numberManualOrders`. A 1.7 order has no lines and no number,
 *     so it is a manual sale and receives an M-number. Ids, amounts, status, additions and
 *     addresses are not rewritten. 1.7 has no line totals, VAT lines or payment refs on the
 *     order; those stay absent. VAT and a discount, when the shop stored them as additions, stay
 *     on the row. The report's order total is the amount converted to øre.
 *   - 2.3.0-products-v2: handles, status, safe descriptions, tier price labels.
 *   - 2.4.0-categories-v2: parentId and handle.
 *   - 2.4.0-posts-v2: categories, tags, reading time, and one byte copy of the original posts file.
 * - `adoptLegacySignInFiles` moves cms/private/secrets.json and initial-admin.json into
 *   cms/private/secrets when those files are present, which is what a 2.4 start does.
 * - Read-time normalisers (orders, leads, payments, analytics) do not rewrite files on boot.
 *   2.4 `normalizePayments` keeps only `enabled`. This module leaves the 1.7 payment fields on
 *   payments.json and drops `platformReady`, which 1.7 always writes and 2.4 does not store.
 *   1.7 had no test mode, so shop settings `orders.testMode` is false. The report lists each
 *   provider's enabled, connected and livemode as stored. 1.7 settings.json stores `orderPreset`.
 *   Seller and shipping, when present on that file, are mapped into cms/shop/settings.json.
 *   1.7 has no gift cards (store.js has no gift-card file); the count is 0 and none are invented.
 * - Analytics: 1.7 and 2.4 use the same analytics.json fields. The file is copied, including
 *   dnsTxtValue. It is not passed through normalizeAnalytics, which would mint a random DNS token
 *   when the value is empty. Nothing is dropped.
 *
 * The source is opened read-only. An unknown file or record field fails the run unless
 * `keepUnknown` is set, in which case the file is copied. A symbolic link is never copied.
 * A copied file does not replace a file this migration already wrote. Same input and same
 * `now` write the same bytes. The report lists `products` ({id, handle}), `posts` ({id, slug},
 * published only, via `isPostPublic`) and `categories` ({id}) from the migrated folder.
 * Static HTML is read only when `public` is set.
 */
import { chmodSync, closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'fs';
import { basename, dirname, join, resolve, sep } from 'path';
import { pathToFileURL } from 'url';
import { writeFileAtomic, writeJsonAtomic } from './atomic-write.js';
import { isPostPublic } from './blog.js';
import { isPublicProduct } from './catalog.js';
import { migrateFeatureToggles } from './feature-store.js';
import { resolvePublicHtml } from './html-tracker.js';
import { numberManualOrders } from './migrations/2.3.0-orders-manual-numbers.js';
import { migration as productsMigration } from './migrations/2.3.0-products.js';
import { migration as categoriesMigration } from './migrations/2.4.0-categories.js';
import { migration as postsMigration } from './migrations/2.4.0-posts.js';
import { aliasRedirect, bookingWired, computeSiteRoutes, matchRoute, resolveRoutes } from './routes-map.js';
import { adoptLegacySignInFiles } from './secret.js';
import { stampOwnerShopEdits } from './settings-spec.js';
import { toMinor } from './shop/money.js';
import { normalizeShopSettings } from './shop/settings.js';
import { normalizeSiteSeed } from './site-seed.js';

const RAW_FILES = Object.freeze([
    'users.json', 'admin.json', 'products.json', 'categories.json', 'orders.json',
    'lists.json', 'leads.json', 'posts.json', 'analytics.json', 'payments.json',
    'submissions.json', 'email-templates.json',
]);

const LIST_FILES = new Set([
    'users.json', 'products.json', 'categories.json', 'orders.json', 'lists.json', 'leads.json',
    'posts.json', 'submissions.json', 'email-templates.json',
]);

const PRIVATE_FILES = new Set([
    'secrets.json',
    'initial-admin.json',
    'secrets/hub-credential.json',
    'secrets/hub-enroll-pending.json',
]);

const ENTITIES = Object.freeze([
    'products', 'categories', 'orders', 'users', 'admin', 'settings', 'lists', 'leads',
    'submissions', 'posts', 'analytics', 'payments', 'giftcards',
]);

function fields(list, children = null) {
    return children ? { fields: new Set(list), children } : { fields: new Set(list) };
}

function each(spec, stringItems = false) {
    return { each: spec, stringItems };
}

function strings() {
    return { strings: true };
}

const FREE = Object.freeze({ free: true });
const ADDRESS = fields(['line', 'address', 'postal', 'zip', 'city', 'country']);
const CHECK = fields(['name', 'label', 'checked', 'price']);
const OPTION = fields(['name', 'price']);
const BLOCK = fields(['id', 'type', 'text', 'html', 'content', 'url', 'alt']);
const PROVIDER = fields(['enabled', 'connected', 'accountId', 'merchantId', 'status', 'livemode', 'platformReady', 'updatedAt']);
const TIER = fields(['upToGrams', 'price']);
const METHOD = fields(
    ['id', 'type', 'name', 'price', 'freeOver', 'minAmount', 'tiers', 'estimateMinDays', 'estimateMaxDays', 'pickupAddress', 'enabled'],
    { tiers: each(TIER) },
);
const ZONE = fields(['id', 'name', 'countries', 'methods'], { countries: strings(), methods: each(METHOD) });
const SELLER = fields(['legalName', 'orgNumber', 'vatRegistered', 'foretaksregisteret', 'address', 'postal', 'city', 'email', 'phone']);
const FORM_FIELD = fields(['key', 'name', 'type', 'label', 'required']);
const CONSENT = fields(['label', 'termsLabel', 'formHeading', 'buttonText', 'route', 'source']);
const FORM = fields(
    ['id', 'label', 'purpose', 'destination', 'fieldMap', 'notify', 'successMessage', 'fields', 'pages', 'reviewed', 'consentEvidence'],
    { destination: fields(['type', 'listId']), fieldMap: FREE, fields: each(FORM_FIELD), pages: strings(), consentEvidence: CONSENT },
);
const TEMPLATE = fields(
    ['id', 'key', 'name', 'subject', 'preheader', 'html', 'grapesProject', 'preset', 'createdAt', 'updatedAt'],
    { grapesProject: FREE },
);

const SPECS = {
    'users.json': fields(['id', 'username', 'passwordHash', 'name', 'email', 'avatarUrl', 'rank', 'createdAt']),
    'admin.json': fields(['username', 'passwordHash']),
    'products.json': fields([
        'id', 'name', 'title', 'price', 'comparePrice', 'comparisonPrice', 'contactInsteadOfPrice',
        'description', 'desc', 'imageUrl', 'image', 'categoryId', 'allergens', 'subtitle', 'included',
        'bullets', 'extraTexts', 'extraOptions', 'cta', 'productType', 'layout', 'stockQty', 'soldOut',
        'sortOrder', 'createdAt', 'updatedAt',
    ], {
        included: strings(),
        bullets: strings(),
        extraTexts: strings(),
        extraOptions: each(OPTION),
    }),
    'categories.json': fields(['id', 'name', 'sortOrder', 'createdAt', 'updatedAt']),
    'orders.json': fields([
        'id', 'customerName', 'name', 'customerEmail', 'email', 'customerPhone', 'phone', 'sms',
        'productId', 'productName', 'quantity', 'amount', 'income', 'currency', 'purchasedAt', 'date',
        'customNote', 'note', 'additions', 'additionalServices', 'status', 'preset', 'bookingFrom',
        'bookingTo', 'shippingAddress', 'createdAt', 'updatedAt',
    ], {
        shippingAddress: ADDRESS,
        additions: each(CHECK, true),
        additionalServices: each(CHECK, true),
    }),
    'settings.json': fields(
        ['orderPreset', 'currency', 'country', 'seller', 'shipping', 'payments'],
        {
            seller: SELLER,
            shipping: fields(['zones'], { zones: each(ZONE) }),
            payments: fields(['stripe', 'paypal', 'createdAt', 'updatedAt'], { stripe: PROVIDER, paypal: PROVIDER }),
        },
    ),
    'lists.json': fields(['id', 'name', 'slug', 'createdAt', 'updatedAt']),
    'leads.json': fields([
        'id', 'listId', 'name', 'fullName', 'email', 'sms', 'phone', 'whatsapp', 'language', 'lang',
        'signupAt', 'marketingAccept', 'marketingAcceptAt', 'source', 'formId', 'extra', 'createdAt', 'updatedAt',
    ], { extra: FREE }),
    'posts.json': fields([
        'id', 'title', 'slug', 'status', 'scheduledAt', 'publishedAt', 'authorId', 'authorName',
        'blocks', 'createdAt', 'updatedAt',
    ], { blocks: each(BLOCK) }),
    'analytics.json': fields([
        'measurementId', 'propertyId', 'domain', 'dnsTxtName', 'dnsTxtValue', 'verified', 'verifiedAt',
        'lastError', 'createdAt', 'updatedAt',
    ]),
    'payments.json': fields(['stripe', 'paypal', 'createdAt', 'updatedAt'], { stripe: PROVIDER, paypal: PROVIDER }),
    'submissions.json': fields([
        'id', 'formId', 'formLabel', 'purpose', 'page', 'name', 'email', 'sms', 'subject', 'message',
        'company', 'extra', 'read', 'forwarded', 'createdAt',
    ], { extra: FREE }),
    'email-templates.json': TEMPLATE,
};

const SEED_SPEC = fields(
    ['version', 'generatedAt', 'site', 'sourceStep', 'lists', 'forms', 'pages'],
    {
        site: fields(['name', 'language', 'domain']),
        lists: each(fields(['id', 'name', 'slug', 'description'])),
        forms: each(FORM),
        pages: each(fields(['route', 'title', 'navLabel', 'kind', 'isTemplate', 'inNav'])),
    },
);

/**
 * Failure of a legacy migration. `code` is `dest-not-empty` when the destination already holds
 * files, and `unknown` lists files and record fields this version does not know.
 */
export class LegacyMigrationError extends Error {
    /**
     * Record a failed migration.
     * @param {string} message
     * @param {{code?: string, unknown?: string[]}} [extra]
     */
    constructor(message, extra = {}) {
        super(message);
        this.name = 'LegacyMigrationError';
        this.code = extra.code || 'legacy-migration';
        this.unknown = extra.unknown || [];
    }
}

function readOnlyText(path) {
    const fd = openSync(path, 'r');
    try {
        return readFileSync(fd);
    }
    finally {
        closeSync(fd);
    }
}

function readOnlyJson(path) {
    try {
        return JSON.parse(readOnlyText(path).toString('utf8'));
    }
    catch (error) {
        throw new LegacyMigrationError(`Cannot read ${path}: ${error.message}`, { code: 'unreadable' });
    }
}

function isInside(parent, child) {
    const base = parent.endsWith(sep) ? parent : parent + sep;
    return child === parent || child.startsWith(base);
}

function assertDestEmpty(to) {
    if (!existsSync(to))
        return;
    let empty;
    try {
        empty = statSync(to).isDirectory() && readdirSync(to).length === 0;
    }
    catch {
        empty = false;
    }
    if (!empty)
        throw new LegacyMigrationError('Destination exists and is not empty.', { code: 'dest-not-empty' });
}

function rowLabel(file, row, index) {
    const id = row && typeof row === 'object' && row.id != null && String(row.id) !== '' ? String(row.id) : String(index);
    return `cms/${file}#${id}`;
}

function walkValue(value, spec, path, unknown) {
    if (value == null || !spec || spec.free)
        return;
    if (spec.strings) {
        if (!Array.isArray(value)) {
            unknown.push(path);
            return;
        }
        value.forEach((item, index) => {
            if (typeof item !== 'string')
                unknown.push(`${path}[${index}]`);
        });
        return;
    }
    if (spec.each) {
        if (!Array.isArray(value)) {
            unknown.push(path);
            return;
        }
        value.forEach((item, index) => {
            const here = `${path}[${index}]`;
            if (typeof item === 'string' && spec.stringItems)
                return;
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                unknown.push(here);
                return;
            }
            walkValue(item, spec.each, here, unknown);
        });
        return;
    }
    if (typeof value !== 'object' || Array.isArray(value))
        return;
    for (const key of Object.keys(value)) {
        const here = `${path}.${key}`;
        if (!spec.fields?.has(key)) {
            unknown.push(here);
            continue;
        }
        if (spec.children?.[key])
            walkValue(value[key], spec.children[key], here, unknown);
    }
}

function scanPrivate(dir, rel, unknown, privateFiles, unknownFiles) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const child = `${rel}/${entry.name}`;
        const inside = child.slice('cms/private/'.length);
        const path = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
            unknown.push(child);
            unknownFiles.push({ rel: child, path, link: true });
            continue;
        }
        if (entry.isDirectory()) {
            if (inside === 'secrets')
                scanPrivate(path, child, unknown, privateFiles, unknownFiles);
            else {
                unknown.push(child);
                unknownFiles.push({ rel: child, path, dir: true });
                walkSymlinks(path, child, unknown, unknownFiles);
            }
            continue;
        }
        if (!PRIVATE_FILES.has(inside)) {
            unknown.push(child);
            unknownFiles.push({ rel: child, path });
            continue;
        }
        privateFiles.push({ rel: child, path });
    }
}

function scan(from, seedPath) {
    if (!existsSync(from))
        throw new LegacyMigrationError(`Source does not exist: ${from}`, { code: 'no-source' });
    const cms = join(from, 'cms');
    if (!existsSync(cms) || !statSync(cms).isDirectory())
        throw new LegacyMigrationError('Source has no cms directory.', { code: 'not-legacy' });
    const unknown = [];
    const unknownFiles = [];
    const extras = [];
    const privateFiles = [];
    const knownDirs = [];
    for (const entry of readdirSync(from, { withFileTypes: true })) {
        if (entry.name === 'cms' && entry.isDirectory())
            continue;
        if (entry.name === 'cms.site.json' && entry.isFile())
            continue;
        unknown.push(entry.name);
        const path = join(from, entry.name);
        if (entry.isSymbolicLink())
            unknownFiles.push({ rel: entry.name, path, link: true });
        else if (entry.isDirectory()) {
            unknownFiles.push({ rel: entry.name, path, dir: true });
            walkSymlinks(path, entry.name, unknown, unknownFiles);
        }
        else if (entry.isFile())
            unknownFiles.push({ rel: entry.name, path });
    }
    for (const entry of readdirSync(cms, { withFileTypes: true })) {
        const rel = `cms/${entry.name}`;
        const path = join(cms, entry.name);
        if (entry.isSymbolicLink()) {
            unknown.push(rel);
            unknownFiles.push({ rel, path, link: true });
            continue;
        }
        if (entry.isDirectory() && entry.name === 'uploads') {
            knownDirs.push({ rel, path });
            walkSymlinks(path, rel, unknown, unknownFiles);
            continue;
        }
        if (entry.isDirectory() && entry.name === 'private') {
            scanPrivate(path, rel, unknown, privateFiles, unknownFiles);
            continue;
        }
        if (!entry.isFile() || !SPECS[entry.name]) {
            unknown.push(rel);
            if (entry.isDirectory()) {
                unknownFiles.push({ rel, path, dir: true });
                walkSymlinks(path, rel, unknown, unknownFiles);
            }
            else if (entry.isFile())
                unknownFiles.push({ rel, path });
            continue;
        }
        const value = readOnlyJson(path);
        const spec = SPECS[entry.name];
        if (LIST_FILES.has(entry.name)) {
            if (!Array.isArray(value))
                throw new LegacyMigrationError(`${rel} is not a list.`, { code: 'shape' });
            value.forEach((row, index) => {
                const here = rowLabel(entry.name, row, index);
                if (!row || typeof row !== 'object' || Array.isArray(row)) {
                    unknown.push(here);
                    return;
                }
                const before = unknown.length;
                walkValue(row, spec, here, unknown);
                if (unknown.length > before)
                    extras.push({ file: entry.name, id: String(row.id || `#${index}`), row });
            });
            continue;
        }
        if (!value || typeof value !== 'object' || Array.isArray(value))
            throw new LegacyMigrationError(`${rel} is not an object.`, { code: 'shape' });
        const before = unknown.length;
        walkValue(value, spec, rel, unknown);
        if (unknown.length > before)
            extras.push({ file: entry.name, id: '', row: value });
    }
    const seeds = [];
    const seen = new Set();
    const addSeed = (path) => {
        if (!path)
            return;
        const abs = resolve(path);
        if (seen.has(abs))
            return;
        seen.add(abs);
        if (!existsSync(abs))
            throw new LegacyMigrationError(`Seed file does not exist: ${abs}`, { code: 'no-seed' });
        const raw = readOnlyJson(abs);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
            throw new LegacyMigrationError('Seed file is not an object.', { code: 'shape' });
        walkValue(raw, SEED_SPEC, 'cms.site.json', unknown);
        seeds.push(raw);
    };
    if (existsSync(join(from, 'cms.site.json')))
        addSeed(join(from, 'cms.site.json'));
    if (seedPath)
        addSeed(seedPath);
    const chosen = seedPath ? seeds[seeds.length - 1] : seeds[0] || null;
    return { unknown, unknownFiles, extras, privateFiles, knownDirs, seedRaw: chosen };
}

function copyUnknownKeys(source, target, spec) {
    if (!source || typeof source !== 'object' || !target || typeof target !== 'object' || Array.isArray(target) || !spec?.fields)
        return;
    for (const key of Object.keys(source)) {
        if (!spec.fields.has(key)) {
            target[key] = source[key];
            continue;
        }
        const child = spec.children?.[key];
        if (!child || source[key] == null || typeof source[key] !== 'object')
            continue;
        if (child.each && Array.isArray(source[key]) && Array.isArray(target[key])) {
            source[key].forEach((item, index) => {
                if (item && typeof item === 'object' && target[key][index] && typeof target[key][index] === 'object')
                    copyUnknownKeys(item, target[key][index], child.each);
            });
        }
        else if (child.fields && !Array.isArray(source[key]) && target[key] && typeof target[key] === 'object') {
            copyUnknownKeys(source[key], target[key], child);
        }
    }
}

function reattach(dataPath, extras) {
    const grouped = new Map();
    for (const item of extras) {
        if (!grouped.has(item.file))
            grouped.set(item.file, []);
        grouped.get(item.file).push(item);
    }
    for (const [file, items] of grouped) {
        const path = join(dataPath, 'cms', file);
        if (!existsSync(path))
            continue;
        const value = JSON.parse(readFileSync(path, 'utf8'));
        const spec = SPECS[file];
        if (Array.isArray(value)) {
            for (const row of value) {
                const source = items.find((item) => item.id === String(row.id || ''));
                if (source)
                    copyUnknownKeys(source.row, row, spec);
            }
        }
        else if (value && typeof value === 'object' && items[0]) {
            copyUnknownKeys(items[0].row, value, spec);
        }
        writeJsonAtomic(path, value);
    }
}

/** A symbolic link is unknown in every folder. cp would retarget it at the old tree, so it is never copied. */
function walkSymlinks(dir, rel, unknown, unknownFiles) {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        const child = `${rel}/${name}`;
        let st;
        try {
            st = lstatSync(path);
        }
        catch {
            unknown.push(child);
            unknownFiles.push({ rel: child, path });
            continue;
        }
        if (st.isSymbolicLink()) {
            unknown.push(child);
            unknownFiles.push({ rel: child, path, link: true });
            continue;
        }
        if (st.isDirectory())
            walkSymlinks(path, child, unknown, unknownFiles);
    }
}

/** 1.7 keeps cms/private and cms/private/secrets at 0700. */
function sealPrivateDir(dir) {
    const chain = [];
    let cursor = dir;
    while (basename(cursor) !== 'cms') {
        chain.push(cursor);
        const parent = dirname(cursor);
        if (parent === cursor)
            break;
        cursor = parent;
    }
    for (const path of chain.reverse())
        chmodSync(path, 0o700);
}

function copyEntry(file, dest, { secret = false, overwrite = true } = {}) {
    const dir = dirname(dest);
    if (file.link)
        throw new LegacyMigrationError(`Refusing to copy symbolic link ${file.rel}.`, { code: 'unknown', unknown: [file.rel] });
    if (secret) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        sealPrivateDir(dir);
    }
    else {
        mkdirSync(dir, { recursive: true });
    }
    if (file.dir) {
        cpSync(file.path, dest, {
            recursive: true,
            force: overwrite,
            filter(source) {
                return !lstatSync(source).isSymbolicLink();
            },
        });
        return;
    }
    if (!overwrite && existsSync(dest))
        return;
    if (secret) {
        writeFileAtomic(dest, readOnlyText(file.path), { mode: 0o600 });
        chmodSync(dest, 0o600);
    }
    else {
        writeFileAtomic(dest, readOnlyText(file.path));
    }
}

function dropPlatformReady(dataPath) {
    const path = join(dataPath, 'cms', 'payments.json');
    if (!existsSync(path))
        return;
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return;
    let changed = false;
    for (const name of ['stripe', 'paypal']) {
        const row = value[name];
        if (row && typeof row === 'object' && Object.prototype.hasOwnProperty.call(row, 'platformReady')) {
            delete row.platformReady;
            changed = true;
        }
    }
    if (changed)
        writeJsonAtomic(path, value);
}

function paymentFlags(payments) {
    const out = {};
    for (const name of ['stripe', 'paypal']) {
        const row = payments?.[name] && typeof payments[name] === 'object' ? payments[name] : {};
        out[name] = {
            enabled: row.enabled === true,
            connected: row.connected === true,
            livemode: row.livemode === true,
        };
    }
    return out;
}

function sortedAliases(aliases) {
    return Object.fromEntries(Object.keys(aliases).sort().map((key) => [key, aliases[key]]));
}

function buildSeed(raw, now, publicPath = '') {
    const v1 = normalizeSiteSeed({ ...raw, version: 1 });
    const computed = computeSiteRoutes({ language: v1.site?.language || 'nb', pages: v1.pages });
    const paths = { ...computed.routes };
    const pages = Array.isArray(v1.pages) ? v1.pages : [];
    const aliases = {};
    for (const [from, key] of Object.entries(paths.aliases || {})) {
        // A page that already answers (its own route, or an HTML file) must not 301 onto a generic route.
        if (pages.some((page) => page?.route === from))
            continue;
        if (publicPath && resolvePublicHtml(publicPath, from))
            continue;
        aliases[from] = key;
    }
    delete paths.aliases;
    return normalizeSiteSeed({
        version: 2,
        generatedAt: v1.generatedAt || new Date(now).toISOString(),
        site: v1.site,
        sourceStep: v1.sourceStep,
        lists: v1.lists,
        forms: v1.forms,
        pages: v1.pages,
        routes: { ...paths, aliases: sortedAliases(aliases) },
    });
}

/** Route keys the CMS renders with no HTML file. Legal pages are not here: without the feature they 404. */
const CMS_RENDERED = new Set([
    'productIndex', 'product', 'productCategory', 'blogIndex', 'blogPost',
    'cart', 'checkout', 'orderConfirmation', 'account', 'booking',
]);

function publicPostAt(hit, posts) {
    const slug = String(hit.params?.slug || '');
    return posts.find((row) => row && (String(row.slug) === slug || String(row.id) === slug)) || null;
}

/**
 * What one old URL answers under the migrated seed. 301 only when the alias target itself answers
 * 200. 200 when the CMS renders the path (a published post, a shop or blog page) or when
 * `publicPath` has that HTML file. A draft post and a seed page with no file are not 200.
 * @param {object} seed version 2 seed
 * @param {string} url
 * @param {{publicPath?: string, posts?: object[], now?: number|Date}} [context]
 * @returns {{url: string, status: number|null, target: string|null}}
 */
export function legacyUrlAnswer(seed, url, context = {}) {
    const path = String(url || '').split('?')[0];
    const posts = Array.isArray(context.posts) ? context.posts : [];
    const publicPath = context.publicPath || '';
    const now = context.now == null ? new Date() : new Date(context.now);
    const routes = resolveRoutes(seed);
    if (routes) {
        const seen = context.seen instanceof Set ? context.seen : new Set();
        if (!seen.has(path)) {
            const redirect = aliasRedirect({ pathname: path, search: '' }, routes);
            if (redirect) {
                const nextSeen = new Set(seen);
                nextSeen.add(path);
                const target = legacyUrlAnswer(seed, redirect.location, { publicPath, posts, now, seen: nextSeen });
                if (target.status === 200)
                    return { url, status: redirect.status, target: redirect.location };
            }
        }
        const hit = matchRoute(path, routes);
        if (hit && CMS_RENDERED.has(hit.key)) {
            if (hit.key === 'blogPost') {
                const post = publicPostAt(hit, posts);
                if (!post || !isPostPublic(post, now))
                    return { url, status: null, target: null };
                return { url, status: 200, target: url };
            }
            if (hit.key !== 'booking' || bookingWired(seed))
                return { url, status: 200, target: url };
        }
    }
    if (publicPath && resolvePublicHtml(publicPath, path))
        return { url, status: 200, target: url };
    return { url, status: null, target: null };
}

function realDir(path) {
    try {
        return lstatSync(path).isDirectory() ? path : '';
    }
    catch {
        return '';
    }
}

/** Static HTML directory, or a throw when the option is set and is not a directory. */
function requirePublicDir(value) {
    const path = canonicalPath(String(value));
    if (!realDir(path))
        throw new LegacyMigrationError(`Public directory does not exist: ${path}`, { code: 'no-public' });
    return path;
}

/** `migrated` is the finished copy: its product rows carry the status the storefront reads. */
function collectUrls(seedRaw, from, now, migrated) {
    const at = now == null ? new Date() : new Date(now);
    const pages = Array.isArray(seedRaw?.pages) ? seedRaw.pages : [];
    const products = readList(migrated, 'products.json').filter(isPublicProduct);
    const posts = readList(from, 'posts.json');
    const categories = readList(from, 'categories.json');
    const urls = new Set();
    for (const page of pages) {
        const route = String(page?.route || '');
        if (!route)
            continue;
        if (!route.includes(':')) {
            urls.add(route);
            continue;
        }
        const values = page.kind === 'blog-post'
            ? posts.filter((row) => isPostPublic(row, at)).map((row) => row.slug)
            : page.kind === 'product-category'
                ? categories.map((row) => row.id)
                : products.map((row) => row.id);
        for (const value of values) {
            if (value)
                urls.add(route.replace(/:[^/]+/g, encodeURIComponent(String(value))));
        }
    }
    urls.add('/products');
    for (const product of products) {
        if (product?.id)
            urls.add(`/products/${encodeURIComponent(String(product.id))}`);
    }
    urls.add('/blog');
    for (const post of posts) {
        if (post?.slug && isPostPublic(post, at))
            urls.add(`/blog/${encodeURIComponent(String(post.slug))}`);
    }
    return [...urls].sort();
}

/** Product handles, published post slugs and category ids from a migrated data folder. */
function siteCatalog(dir, now) {
    const at = new Date(now);
    const withId = (row) => row.id != null && String(row.id) !== '';
    return {
        products: readList(dir, 'products.json').filter((row) => withId(row) && isPublicProduct(row)).map((row) => ({ id: String(row.id), handle: String(row.handle || '') })),
        posts: readList(dir, 'posts.json').filter((row) => withId(row) && isPostPublic(row, at)).map((row) => ({ id: String(row.id), slug: String(row.slug || '') })),
        categories: readList(dir, 'categories.json').filter(withId).map((row) => ({ id: String(row.id) })),
    };
}

function readList(dir, file) {
    const path = join(dir, 'cms', file);
    if (!existsSync(path))
        return [];
    const value = readOnlyJson(path);
    return Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : [];
}

function idsOf(dir, entity) {
    if (entity === 'giftcards') {
        const path = join(dir, 'cms', 'shop', 'giftcards.json');
        if (!existsSync(path))
            return [];
        const value = readOnlyJson(path);
        return (Array.isArray(value) ? value : []).filter((row) => row && row.id).map((row) => String(row.id));
    }
    if (entity === 'admin') {
        const path = join(dir, 'cms', 'admin.json');
        if (!existsSync(path))
            return [];
        const value = readOnlyJson(path);
        return value && typeof value === 'object' && !Array.isArray(value) && value.username ? [String(value.username)] : [];
    }
    if (entity === 'settings' || entity === 'analytics') {
        const path = join(dir, 'cms', `${entity}.json`);
        if (!existsSync(path))
            return [];
        const value = readOnlyJson(path);
        return value && typeof value === 'object' && !Array.isArray(value) ? [entity] : [];
    }
    if (entity === 'payments') {
        const path = join(dir, 'cms', 'payments.json');
        if (!existsSync(path))
            return [];
        const value = readOnlyJson(path);
        return ['stripe', 'paypal'].filter((name) => value?.[name] && typeof value[name] === 'object');
    }
    const file = {
        products: 'products.json',
        categories: 'categories.json',
        orders: 'orders.json',
        users: 'users.json',
        lists: 'lists.json',
        leads: 'leads.json',
        submissions: 'submissions.json',
        posts: 'posts.json',
    }[entity];
    return readList(dir, file).map((row, index) => String(row.id || `#${index}`));
}

/**
 * Minor units for one order. A stored totalMinor of 0 with an amount still uses the amount:
 * a 1.7 row has no totalMinor, and a manual number does not add one.
 * @param {object} order
 * @returns {number}
 */
function orderTotalMinor(order) {
    if (!order || typeof order !== 'object')
        return 0;
    const stored = Number(order.totalMinor);
    const amount = order.amount != null && order.amount !== '' ? order.amount : order.income;
    if (Number.isFinite(stored) && stored !== 0)
        return Math.round(stored);
    return toMinor(amount, order.currency || 'nok') || 0;
}

function giftcardBalance(card) {
    return (Array.isArray(card?.ledger) ? card.ledger : []).reduce((sum, entry) => sum + (Number(entry?.amountMinor) || 0), 0);
}

function sumOrders(dir) {
    return readList(dir, 'orders.json').reduce((sum, row) => sum + orderTotalMinor(row), 0);
}

function sumGiftcards(dir) {
    const path = join(dir, 'cms', 'shop', 'giftcards.json');
    if (!existsSync(path))
        return 0;
    const value = readOnlyJson(path);
    return (Array.isArray(value) ? value : []).reduce((sum, card) => sum + giftcardBalance(card), 0);
}

/**
 * Records present in `from` and missing in `to`, one entry per record.
 * @param {string} from
 * @param {string} to
 * @returns {{entity: string, id: string}[]}
 */
export function compareLegacyMigration(from, to) {
    const losses = [];
    for (const entity of ENTITIES) {
        const after = new Set(idsOf(to, entity));
        for (const id of idsOf(from, entity)) {
            if (!after.has(id))
                losses.push({ entity, id });
        }
    }
    return losses;
}

function canonical(value) {
    if (Array.isArray(value))
        return value.map(canonical);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort())
            out[key] = canonical(value[key]);
        return out;
    }
    return value;
}

function migrationContext(dataPath, now, log) {
    const cmsDir = join(dataPath, 'cms');
    return {
        dataPath,
        cmsDir,
        now,
        log,
        readJson(rel, fallback) {
            const path = join(cmsDir, rel);
            if (!existsSync(path))
                return fallback;
            try {
                return JSON.parse(readFileSync(path, 'utf8'));
            }
            catch {
                return fallback;
            }
        },
        writeJson(rel, value) {
            writeJsonAtomic(join(cmsDir, rel), value);
        },
    };
}

function sweepLocks(dataPath) {
    const dir = join(dataPath, 'cms', 'private', 'state');
    if (!existsSync(dir))
        return;
    for (const name of readdirSync(dir)) {
        if (name === 'settings-spec.lock' || name.includes('.stale-'))
            rmSync(join(dir, name), { force: true });
    }
}

function wipe(to, created) {
    if (!existsSync(to))
        return;
    if (created) {
        rmSync(to, { recursive: true, force: true });
        return;
    }
    for (const name of readdirSync(to))
        rmSync(join(to, name), { recursive: true, force: true });
}

function writeFailure(reportPath, error) {
    if (!reportPath)
        return;
    try {
        writeJsonAtomic(resolve(reportPath), { ok: false, unknown: error?.unknown || [] });
    }
    catch {
        // The original error is the one the caller sees.
    }
}

/** Real path of `path`. A missing path uses the real path of the nearest parent, so a linked folder cannot hide an overlap. */
function canonicalPath(path) {
    const abs = resolve(path);
    const tail = [];
    let cursor = abs;
    while (!existsSync(cursor)) {
        const parent = dirname(cursor);
        if (parent === cursor)
            return abs;
        tail.push(basename(cursor));
        cursor = parent;
    }
    let real;
    try {
        real = realpathSync(cursor);
    }
    catch (error) {
        throw new LegacyMigrationError(`Cannot resolve ${path}: ${error.message}`, { code: 'paths' });
    }
    for (const part of tail.reverse())
        real = join(real, part);
    return real;
}

/** A report file inside the source would change the source. Real paths, so a link cannot hide it. */
function assertReportOutside(from, reportPath) {
    const report = canonicalPath(String(reportPath));
    if (report === from || isInside(from, report))
        throw new LegacyMigrationError('Report path is inside the source.', { code: 'paths' });
}

/**
 * Copy a CMS 1.7 data directory to `to` in the 2.4 layout. Never writes into `from`.
 * `to` must be missing or empty. Same `from` and same `now` write the same bytes.
 * @param {{from: string, to: string, now?: number, seed?: string, public?: string, keepUnknown?: boolean, reportPath?: string, log?: {log?: Function, warn?: Function, error?: Function}}} options
 * @returns {object} the migration report
 */
export function migrateLegacyDataDir(options = {}) {
    if (!options.from || !options.to)
        throw new LegacyMigrationError('from and to are required.', { code: 'paths' });
    const from = canonicalPath(String(options.from));
    const to = canonicalPath(String(options.to));
    const now = options.now == null ? Date.now() : options.now;
    const log = options.log || { log() {} };
    const keepUnknown = options.keepUnknown === true;
    if (from === to || isInside(from, to) || isInside(to, from))
        throw new LegacyMigrationError('Source and destination must be different directories.', { code: 'paths' });
    if (options.reportPath)
        assertReportOutside(from, options.reportPath);
    const publicPath = options.public ? requirePublicDir(options.public) : '';
    try {
        assertDestEmpty(to);
    }
    catch (error) {
        writeFailure(options.reportPath, error);
        throw error;
    }
    let scanned;
    try {
        scanned = scan(from, options.seed || '');
    }
    catch (error) {
        writeFailure(options.reportPath, error);
        throw error;
    }
    const linkCount = scanned.unknownFiles.filter((file) => file.link).length;
    if (linkCount || (scanned.unknown.length && !keepUnknown)) {
        const error = new LegacyMigrationError(
            linkCount ? `Refusing to copy symbolic links: ${linkCount}.` : `Unknown files or fields: ${scanned.unknown.length}.`,
            { code: 'unknown', unknown: scanned.unknown },
        );
        writeFailure(options.reportPath, error);
        throw error;
    }
    let created = false;
    try {
        if (!existsSync(to)) {
            mkdirSync(to, { recursive: true });
            created = true;
        }
        for (const file of RAW_FILES) {
            const src = join(from, 'cms', file);
            if (!existsSync(src))
                continue;
            writeFileAtomic(join(to, 'cms', file), readOnlyText(src));
        }
        const settingsPath = join(from, 'cms', 'settings.json');
        const settings = existsSync(settingsPath) ? readOnlyJson(settingsPath) : null;
        if (settings && typeof settings === 'object')
            writeJsonAtomic(join(to, 'cms', 'settings.json'), { orderPreset: settings.orderPreset === 'service' ? 'service' : 'normal' });
        const paymentsPath = join(from, 'cms', 'payments.json');
        const payments = existsSync(paymentsPath) ? readOnlyJson(paymentsPath) : null;
        const ctx = migrationContext(to, now, log);
        productsMigration.run(ctx);
        categoriesMigration.run(ctx);
        postsMigration.run(ctx);
        numberManualOrders(to);
        const paymentSource = payments && typeof payments === 'object' ? payments : (settings?.payments && typeof settings.payments === 'object' ? settings.payments : {});
        const shopInput = { orders: { testMode: false } };
        if (settings && typeof settings === 'object') {
            if (settings.currency)
                shopInput.currency = settings.currency;
            if (settings.country)
                shopInput.country = settings.country;
            if (settings.seller)
                shopInput.seller = settings.seller;
            if (settings.shipping)
                shopInput.shipping = settings.shipping;
        }
        writeJsonAtomic(join(to, 'cms', 'shop', 'settings.json'), normalizeShopSettings(shopInput));
        migrateFeatureToggles(to, { now });
        stampOwnerShopEdits(to, { now });
        sweepLocks(to);
        if (keepUnknown)
            reattach(to, scanned.extras);
        dropPlatformReady(to);
        for (const file of scanned.privateFiles)
            copyEntry(file, join(to, file.rel), { secret: true });
        for (const dir of scanned.knownDirs)
            copyEntry({ ...dir, dir: true }, join(to, dir.rel));
        if (keepUnknown) {
            for (const file of scanned.unknownFiles)
                copyEntry(file, join(to, file.rel), { overwrite: false });
        }
        if (scanned.privateFiles.length)
            adoptLegacySignInFiles(to);
        let seed = null;
        if (scanned.seedRaw) {
            seed = buildSeed(scanned.seedRaw, now, publicPath);
            if (keepUnknown)
                copyUnknownKeys(scanned.seedRaw, seed, SEED_SPEC);
            writeJsonAtomic(join(to, 'cms.site.json'), seed);
        }
        sweepLocks(to);
        const entities = {};
        for (const name of ENTITIES)
            entities[name] = { before: idsOf(from, name).length, after: idsOf(to, name).length };
        const posts = readList(from, 'posts.json');
        const urls = seed ? collectUrls(scanned.seedRaw, from, now, to).map((url) => legacyUrlAnswer(seed, url, { publicPath, posts, now })) : [];
        const orderTotalMinor = { before: sumOrders(from), after: sumOrders(to) };
        const giftcardBalanceMinor = { before: sumGiftcards(from), after: sumGiftcards(to) };
        const losses = compareLegacyMigration(from, to);
        const countsOk = ENTITIES.every((name) => entities[name].before === entities[name].after);
        const catalog = siteCatalog(to, now);
        const report = canonical({
            ok: countsOk && orderTotalMinor.before === orderTotalMinor.after && giftcardBalanceMinor.before === giftcardBalanceMinor.after && losses.length === 0,
            entities,
            products: catalog.products,
            posts: catalog.posts,
            categories: catalog.categories,
            orderTotalMinor,
            giftcardBalanceMinor,
            giftcardsNote: 'CMS 1.7 has no gift cards, so the count is 0.',
            analyticsNote: 'Analytics was copied as stored, including the DNS token. CMS 2.4 reads the same fields, so nothing was dropped.',
            payments: paymentFlags(paymentSource),
            unknown: [...scanned.unknown].sort(),
            urls,
        });
        if (options.reportPath)
            writeJsonAtomic(resolve(options.reportPath), report);
        log.log?.(`Migrated ${entities.orders.after} orders, ${entities.products.after} products, ${entities.users.after} accounts.`);
        return report;
    }
    catch (error) {
        wipe(to, created);
        const wrapped = error instanceof LegacyMigrationError ? error : new LegacyMigrationError(error.message || 'Migration failed.');
        writeFailure(options.reportPath, wrapped);
        throw wrapped;
    }
}

function parseArgs(argv) {
    const out = { keepUnknown: false };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--keep-unknown') {
            out.keepUnknown = true;
            continue;
        }
        if (arg === '--from' || arg === '--to' || arg === '--seed' || arg === '--report' || arg === '--public') {
            const value = argv[i + 1];
            if (!value || value.startsWith('--'))
                throw new LegacyMigrationError(`Missing value for ${arg}.`);
            out[arg.slice(2)] = value;
            i += 1;
            continue;
        }
        throw new LegacyMigrationError(`Unknown argument ${arg}.`);
    }
    if (!out.from || !out.to)
        throw new LegacyMigrationError('Need --from and --to.');
    return out;
}

function main() {
    let args;
    try {
        args = parseArgs(process.argv.slice(2));
    }
    catch (error) {
        console.error(error.message);
        process.exitCode = 1;
        return;
    }
    try {
        const report = migrateLegacyDataDir({
            from: args.from,
            to: args.to,
            seed: args.seed,
            public: args.public,
            keepUnknown: args.keepUnknown,
            reportPath: args.report,
            log: console,
        });
        if (!report.ok) {
            console.error('Migration comparison failed.');
            process.exitCode = 1;
        }
    }
    catch (error) {
        console.error(error.message || 'Migration failed.');
        if (Array.isArray(error.unknown) && error.unknown.length)
            console.error(error.unknown.join('\n'));
        process.exitCode = 1;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    main();
