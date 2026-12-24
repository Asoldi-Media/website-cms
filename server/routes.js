/** CMS HTTP API. Client sites mount the default export at /api/cms. */
import express from 'express';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import multer from 'multer';
import { createStore } from './store.js';
import { runLocalBlogOnce } from './local-blog-job.js';
import { SIX_HOURS_MS, localBlogEnabled } from './local-blog.js';
import { blogQueueEnabled, createBlogQueuePull, knownRoutesFor, mountBlogQueueAdmin } from './blog-queue-pull.js';
import { seedTestBlogPosts } from './test-posts.js';
import { resolveCmsDataPath } from './data-path.js';
import { DEFAULT_FEATURES, findPublicProduct, isPublicProduct, normalizeFeatures, publicCategory, publicProduct, queryCatalog, resolveCatalogType, slugifyHandle, validateProductInput, } from './catalog.js';
import { listAdminProducts } from './admin-products-list.js';
import { evaluateCollection, findCollection, publicCollection } from './collections.js';
import { filterOrders, isReadOnlyOrder, rangeFromPreset, unifiedOrders } from './orders.js';
import { salesReport } from './shop/reports.js';
import { createDashboard, lowStockCount } from './dashboard.js';
import { createGeneralSettings, validateGeneral } from './settings-store.js';
import { createSocialSettings, siteProfile, validateSocial } from './social-profiles.js';
import { createShopMode, modeSells } from './shop-mode.js';
import { legacyFeaturesOf, specFromSeed } from './setup-source.js';
import { publicLead } from './leads.js';
import { isPostPublic, publicPost, slugify } from './blog.js';
import { approve, reject, submitForApproval } from './posts/approval.js';
import { previewLifetimeHours, signPreviewToken, verifyPreviewToken } from './posts/preview.js';
import { canDeleteUsers, normalizeRank, normalizeUserLang, requireOwner } from './ranks.js';
import { publicAnalyticsSnippet, verifyAnalyticsDns } from './analytics.js';
import { createAnalyticsEventStore, createVisitorKeys } from './analytics-events.js';
import { embedRuntimeScript } from './consent/embeds.js';
import { CONSENT_COOKIE, CONSENT_MAX_AGE_SEC, readConsent, saveConsent, setVisitorCookie } from './consent/cookies.js';
import { consentRuntimeScript } from './integrations/consent-runtime.js';
import { configureMetaCapi, listCapiDeliveries, sendMetaTestEvent, syncMetaCapi } from './integrations/meta-capi.js';
import { configureWebhooks, mountWebhookAdmin, syncWebhooks } from './integrations/webhooks.js';
import { mountApiV1 } from './api-v1.js';
import { createIntegrationSettings, integrationView, setIntegrationsProvider } from './integrations/scripts.js';
import { clearTouch, rememberTouch } from './attribution.js';
import { analyticsTrackerScript, rangeFromPreset as analyticsRangeFromPreset, summarizeTrafficEvents } from './analytics-tracker.js';
import { summarizeCta, summarizeEcommerceFunnel, summarizeShopifyCommerce, normalizeAnalyticsPath } from './analytics-insights.js';
import { setPublicAnalyticsEnabled } from './analytics-flag.js';
import { isBuyable, siteOrigin } from './shop-checkout.js';
import { createShop } from './shop/index.js';
import { createRateLimiter, clientIp as requestClientIp, mountStorefront } from './shop/storefront.js';
import { createOps } from './shop/ops.js';
import { mountAccount } from './shop/account.js';
import { productRating, registerReviewRoutes } from './reviews.js';
import { createWaitlistStore, registerWaitlistRoute } from './waitlist.js';
import { createGoogleFeedRoute } from './seo-feed.js';
import { createBackInStock } from './email/back-in-stock.js';
import { mountShopAdmin, mountPayments } from './shop/admin-routes.js';
import { formatMoney, minorFactor } from './shop/money.js';
import { createSsoVerifier, ssoLandingHtml, SSO_SESSION_MS } from './sso.js';
import { createHubCredential } from './hub-credential.js';
import { createEmailTemplateStore, mergeFieldsMeta, shouldSeedAsoldiPresets } from './email-templates.js';
import { loadSiteSeed, resolveSiteSeedFile } from './site-seed.js';
import { hostnameFromHostHeader, isLocalCmsOpenEnvOn, isLocalCmsOpenRequest, isLoopbackOrPrivateHostname, localDevInboxForm, LOCAL_DEV_INBOX_FORM_ID } from './local-open.js';
import { createMediaLibrary, isAllowedMediaName, listPublicSiteMedia } from './media.js';
import { createSiteEditsStore } from './site-edits.js';
import { siteHydratorScript } from './site-hydrator.js';
import { siteEditorRuntimeScript } from './site-editor-runtime.js';
import { contentRuntimeScript } from './content-runtime.js';
import { commerceRoutes, commerceRuntimeScript } from './commerce-runtime.js';
import { aliasRedirect, resolveRoutes } from './routes-map.js';
import { extractSlotMapFromHtml } from './slot-map.js';
import { contentCoverage, resolvePublicHtml } from './html-tracker.js';
import { exactFileAt } from './html-tracker-v2.js';
import { cmsCapabilities } from './capabilities.js';
import { healthShopMode, mountHealth } from './health.js';
import { inferHubSource } from './hub-source.js';
import { loadedSiteSeedHash } from './site-seed.js';
import { clearInitialAdminFile, initialAdminCredentials, isUsableAdminPassword, readInitialAdminFile, resolveCmsSecrets, writeInitialAdminFile, DEFAULT_ADMIN_PASSWORDS } from './secret.js';
import { createTokenSigner, LOCAL_TOKEN_MS, LOGIN_TOKEN_MS } from './admin-token.js';
import { createLoginLimiter, clientAddressMode, clientIp, guardLogin, readLoginBody, MAX_PASSWORD_LENGTH } from './login-limiter.js';
import { publicConfig, readPackageBuild } from './public-config.js';
import { MIGRATIONS, migrationsSummary, pruneBackupsUnderLock, runBootMigrations } from './migrations.js';
import { applyFieldMap, consentFlagsToExtra, errorMessageFor, formsRuntimeScript, looksLikeBot, publicSubmission, safeReturnPath, successMessageFor, wantsJson, } from './forms.js';
import { createHubConfig } from './hub-config.js';
import { createPartnerLinks, guardNetworkLinks, PARTNER_LINKS_EVERY_MS } from './partner-links.js';
import { createEventBus } from './events.js';
import { createScheduler } from './scheduler.js';
import { featureRegistry, shopModeCap } from './features.js';
import { createFeatureStore, migrateFeatureToggles } from './feature-store.js';
import { createFeatureBlocks, createFeatureGuard, enforcementMode } from './feature-routes.js';
import { changedShopSections, createSeedSetupSource, createSettingsSpec, createSiteSettings, registerBuiltInSections, stampOwnerShopEdits } from './settings-spec.js';
import { registerEmailSection } from './email/settings.js';
import { BUILT_IN_CONTENT_TYPES, createContentTypesStore } from './content-types-store.js';
import { definitionFor } from './content-types/definitions.js';
import { checkContentEvidence } from './content-types/evidence.js';
import { createEntriesStore } from './content-types/entries.js';
import { publicValues } from './field-types.js';
import { registerPrivacySection } from './privacy/settings.js';
import { createEmailEngine } from './email/index.js';
import { createEmailState } from './email/email-state.js';
import { checkEmail } from './email/render.js';
import { mountEmailRoutes } from './email/routes.js';
import { createEmailAutomations } from './email/automations.js';
import { formsPrivacyConfig } from './email/privacy.js';
import { createRecovery } from './email/recovery.js';
import { createAttribution } from './email/attribution.js';
import { createEmailHooks } from './email/hooks.js';
import { createPrivacyRegistry } from './privacy/registry.js';
import { registerBuiltInStores } from './privacy/stores.js';
import { mountExportRoutes } from './export.js';
import { mountPrivacyRoutes } from './privacy/routes.js';
import { createLegalPages } from './legal/service.js';
import { createClauseSource } from './legal/clauses.js';
import { mountLegalRoutes } from './legal/routes.js';
import { KIND_ROUTE_KEYS } from './legal/inputs.js';
import { buildPath as buildRoutePath, defaultRoutes } from './routes-map.js';
import { mountCustomerPrivacyRoutes } from './privacy/customers-admin.js';
import { createPiiHasher } from './privacy/ip-hash.js';
import { emitStockChanges } from './shop/stock.js';
import { createChangeRequests, mountChangeRequestRoutes } from './change-requests.js';
import { createWizards, mountWizardRoutes } from './wizards.js';
import { createComplianceStore, createRegulated, isConfirmingOwner, registerComplianceRoutes } from './regulated.js';
import { createGoogleReviews, registerGoogleReviewsRoute } from './reviews-google.js';
import { normalizeProduct } from './catalog.js';
export { resolveCmsDataPath } from './data-path.js';
export { loadSiteSeed, normalizeSiteSeed } from './site-seed.js';
export { getAdminDistDir, mountCmsAdmin } from './admin-static.js';
const PACKAGE_VERSION = (() => {
    try {
        const packagePath = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
        return JSON.parse(readFileSync(packagePath, 'utf8')).version || '0.0.0';
    }
    catch {
        return '0.0.0';
    }
})();
const PACKAGE_BUILD = readPackageBuild();
const PASSWORD_RULE = 'Choose a password with at least 8 characters that is not a common default.';
/** New admin and staff passwords: text, 8 to 1024 characters, not a well-known default. */
function acceptablePassword(value) {
    return typeof value === 'string' && value.length <= MAX_PASSWORD_LENGTH && isUsableAdminPassword(value);
}
/**
 * Config without a hub answer (and without a saved one). `setup` is the settings-spec copy in the
 * site seed: its legacyFeatures and catalogType stand in for the hub's flags when present.
 */
function fallbackConfig(setup = null) {
    const devEcommerce = process.env.CMS_DEV_ECOMMERCE === '1';
    const publicUrl = String(process.env.CMS_PUBLIC_URL || '').trim();
    const domain = publicUrl.replace(/^https?:\/\//, '').split('/')[0];
    const seedLegacy = legacyFeaturesOf(setup);
    const seedFlags = seedLegacy ? normalizeFeatures({ ...DEFAULT_FEATURES, ...seedLegacy }) : null;
    const seedCatalog = seedFlags?.ecommerce && setup.catalogType ? resolveCatalogType(setup.catalogType) : null;
    return {
        features: applyDevFlags(seedFlags || { ...DEFAULT_FEATURES }),
        name: 'Site',
        id: null,
        domain,
        ecommerceCatalogType: devEcommerce ? resolveCatalogType(process.env.CMS_DEV_CATALOG_TYPE || 'menu') : seedCatalog,
        websitePlan: null,
        analyticsLevel: 'none',
        desiredCmsVersion: null,
        analyticsGoals: { mainCtaText: '', mainCtaUrl: '', ctaPath: '' },
        packageVersion: PACKAGE_VERSION,
    };
}
function applyDevFlags(features) {
    const next = { ...features };
    if (process.env.CMS_DEV_ECOMMERCE === '1')
        next.ecommerce = true;
    if (process.env.CMS_DEV_EMAIL === '1')
        next.emailMarketing = true;
    if (process.env.CMS_DEV_BLOG === '1')
        next.blog = true;
    if (process.env.CMS_DEV_ANALYTICS === '1')
        next.analytics = true;
    if (process.env.CMS_DEV_GENERAL === '1')
        next.general = true;
    setPublicAnalyticsEnabled(next.analytics === true);
    return next;
}
const MEDIA_SOURCES = new Set(['upload', 'client', 'stock', 'generated']);

/** true, false, or undefined. A client-supplied object is ignored. */
function mediaRightsFlag(value) {
    if (value === true || value === 'true' || value === '1' || value === 'on')
        return true;
    if (value === false || value === 'false' || value === '0' || value === 'off')
        return false;
    return undefined;
}

/** Fields stored on upload. Rights are recorded only when the tick is actually set. */
function mediaUploadFields(body, actor) {
    const b = body || {};
    const who = actor?.username || actor?.role || '';
    const fields = { uploadedBy: who, alt: b.alt || '', credit: b.credit || '', caption: b.caption || '' };
    if (MEDIA_SOURCES.has(b.source))
        fields.source = b.source;
    if (mediaRightsFlag(b.rightsConfirmed) === true)
        fields.rightsConfirmed = { by: who, at: new Date().toISOString() };
    return fields;
}

/** PATCH body. Width, height, and a raw rights object are not copied. */
function mediaPatchFields(body) {
    const b = body || {};
    const patch = { alt: b.alt, rename: b.rename };
    if (b.credit !== undefined)
        patch.credit = b.credit;
    if (b.caption !== undefined)
        patch.caption = b.caption;
    if (MEDIA_SOURCES.has(b.source))
        patch.source = b.source;
    const rights = mediaRightsFlag(b.rightsConfirmed);
    if (b.rightsConfirmed !== undefined && rights !== undefined)
        patch.rightsConfirmed = rights;
    return patch;
}

function withPackageVersion(data) {
    return {
        ...fallbackConfig(),
        ...data,
        features: applyDevFlags(normalizeFeatures(data?.features || DEFAULT_FEATURES)),
        analyticsLevel: data?.analyticsLevel || (data?.features?.ecommerce ? 'advanced' : data?.features?.analytics ? 'basic' : 'none'),
        packageVersion: PACKAGE_VERSION,
    };
}
const HEARTBEAT_EVERY_MS = 15 * 60 * 1000;
/** The scheduler's first run waits this long after start (after the site credential's first enrollment try). */
const SCHEDULER_BOOT_DELAY_MS = 10 * 1000;
/** A heartbeat from GET /config that repeats the last one this soon is not sent again. */
const HEARTBEAT_DEDUPE_MS = 5 * 60 * 1000;

const SEO_FACT_KEYS = ['visits', 'uniqueVisitors', 'pageviews', 'bounceRate', 'sessions', 'orders', 'revenue', 'conversionRate', 'aov', 'unitsSold', 'customers'];

function seoPlain(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function seoFinite(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

function seoNumberOrNull(value) {
    if (value === null) return null;
    return seoFinite(value) ? value : undefined;
}

function seoBoolOrNull(value) {
    if (value === null || typeof value === 'boolean') return value;
    return undefined;
}

function seoPut(out, key, value) {
    if (value !== undefined) out[key] = value;
}

function seoChannel(value, build) {
    if (value === null) return null;
    if (!seoPlain(value)) return undefined;
    return build(value);
}

function publicSeoGoogle(row) {
    const out = {};
    seoPut(out, 'position', seoNumberOrNull(row.position));
    seoPut(out, 'depth', seoFinite(row.depth) ? row.depth : undefined);
    seoPut(out, 'previousPosition', seoNumberOrNull(row.previousPosition));
    seoPut(out, 'delta', seoNumberOrNull(row.delta));
    if (typeof row.url === 'string') out.url = row.url;
    return out;
}

function publicSeoOverview(row) {
    const out = {};
    seoPut(out, 'shown', seoBoolOrNull(row.shown));
    seoPut(out, 'cited', seoBoolOrNull(row.cited));
    if (typeof row.url === 'string') out.url = row.url;
    return out;
}

/** chatgpt and googleAiMode: the assistant checks on a keyword. */
function publicSeoAssistant(row) {
    const out = {};
    seoPut(out, 'mentioned', seoBoolOrNull(row.mentioned));
    seoPut(out, 'cited', seoBoolOrNull(row.cited));
    if (typeof row.url === 'string') out.url = row.url;
    return out;
}

function publicSeoMaps(row) {
    const out = {};
    seoPut(out, 'position', seoNumberOrNull(row.position));
    return out;
}

function publicSeoKeyword(row) {
    const out = {};
    if (typeof row.keyword === 'string') out.keyword = row.keyword;
    seoPut(out, 'google', seoChannel(row.google, publicSeoGoogle));
    seoPut(out, 'aiOverview', seoChannel(row.aiOverview, publicSeoOverview));
    seoPut(out, 'chatgpt', seoChannel(row.chatgpt, publicSeoAssistant));
    seoPut(out, 'googleAiMode', seoChannel(row.googleAiMode, publicSeoAssistant));
    seoPut(out, 'maps', seoChannel(row.maps, publicSeoMaps));
    return out;
}

function publicSeoFacts(value) {
    if (value === null) return null;
    if (!seoPlain(value)) return null;
    const out = {};
    for (const key of SEO_FACT_KEYS) {
        const item = value[key];
        if (seoFinite(item) || typeof item === 'boolean') out[key] = item;
    }
    return out;
}

function publicSeoReport(row) {
    const out = {};
    for (const key of ['id', 'kind', 'periodFrom', 'periodTo', 'createdAt']) {
        if (typeof row[key] === 'string') out[key] = row[key];
    }
    if (Array.isArray(row.summary)) out.summary = row.summary.filter((line) => typeof line === 'string');
    if (Array.isArray(row.keywords)) out.keywords = row.keywords.filter(seoPlain).map(publicSeoKeyword);
    if (Object.prototype.hasOwnProperty.call(row, 'traffic')) out.traffic = publicSeoFacts(row.traffic);
    if (Object.prototype.hasOwnProperty.call(row, 'commerce')) out.commerce = publicSeoFacts(row.commerce);
    return out;
}

/**
 * The seo block the browser may see. Anything but a plain object (a blank value, an array, a text)
 * is null, so the page leaves the tabs hidden. A plain object is cut to the fields the
 * analytics page draws: keywords, the assistant checks on each keyword, and reports. Every other
 * key is dropped, so a planted address never reaches the browser.
 */
function publicSeoBlock(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const out = {};
    if (seoFinite(value.cadenceDays)) out.cadenceDays = value.cadenceDays;
    if (typeof value.lastRunAt === 'string') out.lastRunAt = value.lastRunAt;
    if (typeof value.nextRunAt === 'string') out.nextRunAt = value.nextRunAt;
    if (typeof value.locationLabel === 'string') out.locationLabel = value.locationLabel;
    if (Array.isArray(value.keywords)) out.keywords = value.keywords.filter(seoPlain).map(publicSeoKeyword);
    if (Array.isArray(value.reports)) out.reports = value.reports.filter(seoPlain).map(publicSeoReport);
    return out;
}
/**
 * CMS router. Pass hubUrl, siteKey, and optional dataPath, siteSeed, siteSeedPath, publicPath, adminSecret (else env or the private
 * data folder) and hubEnroll (false: do not enroll the site credential on its own; the proof route still answers). `migrations`
 * replaces the migration registry (tests only). `localMode` (the dev server) lets {dataPath}/cms/dev-hub-config.json
 * stand in for a hub when there is no hub address (CMS_LOCAL_OPEN=1 does the same). `hubSource` ('env', 'file' or
 * 'default') says where hubUrl came from, for the health check. `clock`, `bootDelayMs` (when the scheduler first runs,
 * default 10 s) and `hubTimeoutMs` (how long a site-config fetch may take, default 10 s) are for tests.
 */
export default function createCmsRoutes({ hubUrl, siteKey, dataPath, siteSeed: siteSeedInput, siteSeedPath, publicPath, adminSecret: adminSecretOption, migrations: migrationsOption = MIGRATIONS, hubEnroll = true, hubSource = '', localMode: localModeOption = false, clock: clockOption = null, bootDelayMs = SCHEDULER_BOOT_DELAY_MS, hubTimeoutMs, } = {}) {
    const resolvedDataPath = resolveCmsDataPath({ dataPath, siteKey });
    const secrets = resolveCmsSecrets({ dataPath: resolvedDataPath, env: process.env, explicit: adminSecretOption });
    if (secrets.warning)
        console.warn(`[cms] ${secrets.warning}`);
    if (secrets.adopted?.length)
        console.log(`[cms] Moved ${secrets.adopted.length} sign-in file(s) from an earlier CMS version into cms/private/secrets.`);
    const adminSecret = secrets.adminSecret;
    const tokens = createTokenSigner(adminSecret);
    /** How the last sign-in reached the CMS (the mode only, never an address), for the heartbeat. */
    let lastSignInAddress = null;
    let warnedPublicProxy = false;
    function noteSignInAddress(req) {
        lastSignInAddress = clientAddressMode(req);
        if (lastSignInAddress.mode === 'direct' && lastSignInAddress.forwardedFor && !warnedPublicProxy) {
            warnedPublicProxy = true;
            console.warn('[cms] Sign-ins arrive with X-Forwarded-For from an address that is not local, so the sign-in limits count everyone behind that proxy as one address. See docs/security.md.');
        }
    }
    const resolvedPublicPath = publicPath || join(process.cwd(), 'public');
    const router = express.Router();
    const store = createStore(resolvedDataPath);
    // One clock for the scheduler, the event bus and the caches. Under NODE_ENV=test the test tick route moves it.
    const testMode = process.env.NODE_ENV === 'test';
    let testNow = null;
    const clock = typeof clockOption === 'function' ? clockOption : () => (testNow ?? Date.now());
    const events = createEventBus({ dataPath: resolvedDataPath, clock });
    const scheduler = createScheduler({ dataPath: resolvedDataPath, clock });
    // Before every route: a cheap scheduler wake-up after an idle gap, then the feature guard (feature-routes.js).
    router.use((req, res, next) => {
        scheduler.poke();
        featureGuard.middleware(req, res, next);
    });
    // Data migrations for this version run once, before any request, after a backup (docs/release-trains.md).
    let bootMigrations = runBootMigrations({
        dataPath: resolvedDataPath,
        version: PACKAGE_VERSION,
        migrations: migrationsOption,
        onUpdate: (result) => { bootMigrations = result; },
    });
    // Boot pruned expired backups; the scheduler's daily job prunes after that (backups expire after 30 days).
    // First run of this version: the owner's feature toggles from the data the site already has (feature-store.js).
    try {
        migrateFeatureToggles(resolvedDataPath, { now: clock() });
    }
    catch (error) {
        console.warn(`[cms] Feature toggles could not be prepared: ${error?.message || error}`);
    }
    // Before any settings spec: shop settings the owner changed before this version count as edited (settings-spec.js).
    try {
        stampOwnerShopEdits(resolvedDataPath, { now: clock() });
    }
    catch (error) {
        console.warn(`[cms] The owner's shop settings could not be marked as edited: ${error?.message || error}`);
    }
    // Counts for real usernames are never dropped to make room while they are inside the window.
    const loginLimiter = createLoginLimiter({ isKnownAccount: (username) => store.isKnownUsername(username) });
    /** Failed 'Open CMS as Asoldi' links per address, so the link check cannot be used to flood the hub. */
    const ssoLimiter = createLoginLimiter({ maxPerIp: 10, maxInFlight: 2 });
    // Sample posts only when asked for (a test site); a new production site starts with no published posts.
    if (process.env.CMS_SEED_TEST_POSTS === '1')
        seedTestBlogPosts(store, resolvedDataPath);
    const analyticsEvents = createAnalyticsEventStore(resolvedDataPath);
    const visitorKeys = createVisitorKeys({ dataPath: resolvedDataPath, siteKey, ipHash: createPiiHasher({ dataPath: resolvedDataPath }).ipHash });
    const emailTemplates = createEmailTemplateStore(resolvedDataPath);
    const siteEdits = createSiteEditsStore(resolvedDataPath);
    /** Site credential for calls to the hub (server/hub-credential.js): made once, enrolled a few seconds after start. */
    const hubCredential = createHubCredential({ dataPath: resolvedDataPath, hubUrl, siteKey, autoEnroll: hubEnroll !== false });
    hubCredential.start();
    const hubFetch = (url, init) => hubCredential.hubFetch(url, init);
    const sso = createSsoVerifier({ dataPath: resolvedDataPath, siteKey, hubUrl, fetchImpl: hubFetch });
    /** Step 3 seed: lists are created once (ids kept); forms and pages stay read-only. */
    const siteSeed = loadSiteSeed({ siteSeed: siteSeedInput, siteSeedPath });
    const seedListIdMap = store.seedLists(siteSeed.lists);
    if (siteSeed.catalog)
        store.seedCatalog(siteSeed.catalog);
    /** The settings-spec copy in the site seed (its setup block), for the fallback config and the applier. */
    const seedSetup = createSeedSetupSource({ siteSeed: siteSeedInput, siteSeedPath, normalizedSeed: siteSeed });
    const configFallback = () => fallbackConfig(seedSetup.current());
    /** The fallback config's shop flag (seed flags, else the defaults, plus CMS_DEV_ECOMMERCE) without its side effects. */
    function unlinkedShopFlag() {
        const setup = seedSetup.current();
        const legacy = legacyFeaturesOf(setup) ? { ...DEFAULT_FEATURES, ...legacyFeaturesOf(setup) } : DEFAULT_FEATURES;
        return normalizeFeatures(legacy).ecommerce || process.env.CMS_DEV_ECOMMERCE === '1';
    }
    /** The hub's site-config: 60 s in memory, the last good answer on disk (hub-config.js). */
    const hubConfig = createHubConfig({
        hubUrl,
        siteKey,
        dataPath: resolvedDataPath,
        localMode: localModeOption === true || isLocalCmsOpenEnvOn(process.env),
        clock,
        fetchImpl: hubFetch,
        prepare: withPackageVersion,
        fallback: configFallback,
        ...(Number(hubTimeoutMs) > 0 ? { timeoutMs: Number(hubTimeoutMs) } : {}),
    });
    function resolveListForForm(form) {
        const wanted = String(form?.destination?.listId || '');
        if (!wanted)
            return null;
        const liveId = seedListIdMap[wanted] || wanted;
        if (store.getListById(liveId))
            return store.getListById(liveId);
        const seedList = siteSeed.lists.find((l) => l.id === wanted);
        return seedList ? store.getListBySlug(seedList.slug) : null;
    }
    function publicSiteSeed() {
        return {
            ...siteSeed,
            forms: siteSeed.forms.map((form) => {
                const list = form.destination.type === 'list' ? resolveListForForm(form) : null;
                return {
                    ...form,
                    destination: { ...form.destination, listId: list?.id || form.destination.listId, listName: list?.name || '' },
                    count: form.destination.type === 'list'
                        ? store.queryLeads({ formId: form.id }).length
                        : store.querySubmissions({ formId: form.id }).length,
                    unread: form.destination.type === 'inbox' ? store.querySubmissions({ formId: form.id, unread: true }).length : 0,
                };
            }),
        };
    }
    function safeRefererPath(referer) {
        try {
            return new URL(String(referer || '')).pathname || '/';
        }
        catch {
            return '/';
        }
    }
    /** E-mail the client through the hub's existing client-forms pipe. */
    async function forwardToHub(form, mapped, extra, page) {
        if (!siteKey || !hubUrl)
            return false;
        const base = hubUrl.replace(/\/$/, '');
        const payload = {
            site_key: siteKey,
            _cms_form: form.label || form.id,
            _cms_purpose: form.purpose,
            _cms_page: page || '',
            ...mapped,
            ...extra,
        };
        try {
            const r = await hubFetch(`${base}/api/client-forms/${encodeURIComponent(siteKey)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify(payload),
            });
            return r.ok;
        }
        catch {
            return false;
        }
    }
    const uploadsDir = resolve(resolvedDataPath, 'cms', 'uploads');
    if (!existsSync(uploadsDir))
        mkdirSync(uploadsDir, { recursive: true });
    /** Uploads (photos, video, PDFs) are listed and reusable from the media library. */
    const media = createMediaLibrary(uploadsDir);
    const upload = multer({
        storage: multer.diskStorage({
            destination: (_req, _file, cb) => cb(null, uploadsDir),
            filename: (_req, file, cb) => cb(null, media.pickName(file.originalname)),
        }),
        limits: { fileSize: media.maxBytes, files: 20 },
        fileFilter: (_req, file, cb) => {
            if (!isAllowedMediaName(file.originalname))
                return cb(new Error(`File type not allowed: ${file.originalname}`));
            cb(null, true);
        },
    });
    function uploadErrorResponse(res, error) {
        if (error?.code === 'LIMIT_FILE_SIZE') {
            res.status(413).json({ message: `File is larger than ${Math.round(media.maxBytes / 1024 / 1024)} MB (CMS_UPLOAD_MAX_MB).` });
            return;
        }
        res.status(400).json({ message: error?.message || 'Upload failed' });
        return;
    }
    const signToken = (payload, ttlMs = LOGIN_TOKEN_MS) => tokens.sign(payload, ttlMs);
    const verifyToken = (token) => tokens.verify(token);
    /** Generated admin login: the file and the stored hash land together; only the path is logged. */
    async function setGeneratedAdmin(username, reason) {
        const { password } = initialAdminCredentials({});
        const passwordHash = await store.hashPassword(password);
        const file = writeInitialAdminFile(resolvedDataPath, { username, password, reason });
        store.applyAdminHash(username, passwordHash);
        console.warn(`[cms] Admin login for this site was generated. One-time login: ${file}`);
    }
    async function adminUsesDefaultPassword(admin) {
        if (!admin?.passwordHash)
            return false;
        for (const weak of DEFAULT_ADMIN_PASSWORDS) {
            if (await store.verifyPassword(weak, admin.passwordHash))
                return true;
        }
        return false;
    }
    async function ensureAdminOnce() {
        const admin = await store.getAdmin();
        if (admin) {
            // A well-known password is replaced; the hub's client admin or a password change takes over from there.
            if (await adminUsesDefaultPassword(admin))
                await setGeneratedAdmin(admin.username || 'admin', 'replaced-default-password');
            return;
        }
        const initial = initialAdminCredentials(process.env);
        if (initial.generated)
            await setGeneratedAdmin(initial.username, 'first-start');
        else
            await store.setAdminCredentials(initial.username, initial.password);
    }
    let ensureAdminPromise = null;
    function ensureAdmin() {
        if (!ensureAdminPromise) {
            ensureAdminPromise = ensureAdminOnce().catch((error) => {
                ensureAdminPromise = null;
                console.error('[cms] Admin setup failed:', error?.message || error);
            });
        }
        return ensureAdminPromise;
    }
    function allow(...ranks) {
        return (req, res, next) => {
            const auth = req.headers.authorization;
            const token = auth && auth.startsWith('Bearer ') ? auth.slice(7) : null;
            const payload = token ? verifyToken(token) : null;
            if (!payload) {
                res.status(401).json({ message: 'Unauthorized' });
                return;
            }
            if (payload.role === 'admin') {
                req.actor = { role: 'admin', rank: 'admin', username: payload.username };
                req.admin = payload;
                return next();
            }
            if (payload.role === 'staff' || payload.role === 'employee') {
                const user = store.getUserById(payload.userId);
                if (!user) {
                    res.status(401).json({ message: 'Unauthorized' });
                    return;
                }
                const rank = normalizeRank(user.rank);
                req.actor = { role: 'staff', rank, userId: user.id, username: user.username, name: user.name };
                if (rank === 'admin' || ranks.includes(rank))
                    return next();
                res.status(403).json({ message: 'Forbidden' });
                return;
            }
            res.status(401).json({ message: 'Unauthorized' });
            return;
        };
    }
    /** The stored admin language of the signed-in user ('' for Asoldi support and until a choice is saved). */
    async function actorLang(req) {
        if (req.admin?.sso)
            return '';
        if (req.actor?.role === 'admin')
            return normalizeUserLang((await store.getAdmin())?.lang);
        return normalizeUserLang(store.getUserById(req.actor?.userId)?.lang);
    }
    const adminAuth = allow('employee');
    const blogAuth = allow('employee', 'writer');
    const anyAuth = allow('employee', 'writer', 'member');
    const PAID_VIA = { stripe: 'kort/Stripe', paypal: 'PayPal', giftcard: 'gavekort', reserve: 'betales på stedet' };
    const shop = createShop({
        store,
        dataPath: resolvedDataPath,
        hubUrl,
        siteKey,
        hubCredential,
        adminSecret,
        events,
        getSiteName: async () => (await hubConfig.get()).name || siteSeed.name || '',
        notifyOwner: (order, { lowStock = [], message = '' } = {}) => {
            if (!order)
                return forwardToHub({ id: 'shop-notice', label: 'Nettbutikk', purpose: 'order' }, { name: 'Nettbutikk', message }, {}, '/api/cms/shop');
            const lines = order.lines.map((l) => `${l.quantity} × ${l.name}${l.variantLabel ? ` (${l.variantLabel})` : ''}${l.booking ? ` – ${new Date(l.booking.start).toLocaleString('nb-NO', { timeZone: 'Europe/Oslo' })}` : ''}`);
            const low = lowStock.map((x) => `${x.name}${x.variantLabel ? ` (${x.variantLabel})` : ''}: ${x.qty} igjen`);
            return forwardToHub({ id: 'shop-order', label: order.paymentProvider === 'reserve' ? 'Ny booking (betales på stedet)' : 'Ny nettbestilling (betalt)', purpose: 'order' }, {
                name: order.customerName,
                email: order.customerEmail,
                phone: order.customerPhone,
                message: `Ordre #${order.number}\n${lines.join('\n')}\nTotalt ${formatMoney(order.totalMinor, order.currency)} (${PAID_VIA[order.paymentProvider] || order.paymentProvider})${order.customNote ? `\n\n${order.customNote}` : ''}${low.length ? `\n\nLite på lager:\n${low.join('\n')}` : ''}`,
            }, {}, '/api/cms/checkout');
        },
    });
    // The withdrawal form's audit row keeps a salted hash of the client address, never the address (privacy/ip-hash.js).
    const shopOps = createOps(shop, { ipHash: createPiiHasher({ dataPath: resolvedDataPath }).ipHash });
    const privateDir = join(resolvedDataPath, 'cms', 'private');
    /** One settings channel (settings-spec.js): hub pendingSettings and the seed's setup, one edit map. */
    const settingsSpec = createSettingsSpec({ dataPath: resolvedDataPath, clock, events, registry: featureRegistry() });
    /** The owner's feature toggles and the resolved tree (feature-store.js). */
    const featureStore = createFeatureStore({
        dataPath: resolvedDataPath,
        clock,
        events,
        onClientEdit: (section) => settingsSpec.stampEdited(section),
        seedSpec: () => seedSetup.current()?.featureSpec || null,
    });
    shop.setAllowPreorder(() => featureStore.isEffective(hubConfig.peek() || configFallback(), 'shop.preorder'));
    const siteSettingsStore = createSiteSettings(resolvedDataPath);
    // Regulated-category rules (server/regulated.js). They act only on a site whose compliance section says regulated.
    const regulated = createRegulated({
        sections: () => siteSettingsStore.read(),
        compliance: createComplianceStore({ dataPath: resolvedDataPath, clock }),
        store,
        listCategories: () => store.getAllCategories(),
        clock,
    });
    store.setPostRules({ gate: regulated.postGate, holds: regulated.holdPost });
    setIntegrationsProvider(() => integrationView({
        sections: siteSettingsStore.read(),
        pages: siteSeed?.pages,
        language: siteSeed?.site?.language,
    }));
    configureMetaCapi({
        dataPath: resolvedDataPath,
        clock,
        featureOn: (config) => featureStore.isEffective(config || hubConfig.peek() || configFallback(), 'integrations.metaCapi'),
    });
    hubConfig.onChange(({ config }) => syncMetaCapi(resolvedDataPath, config));
    configureWebhooks({
        dataPath: resolvedDataPath,
        clock,
        scheduler,
        featureOn: (config) => featureStore.isEffective(config || hubConfig.peek() || configFallback(), 'integrations.webhooks'),
    });
    hubConfig.onChange(({ config }) => syncWebhooks(resolvedDataPath, config));
    const contentTypesStore = createContentTypesStore({ dataPath: resolvedDataPath, onClientEdit: (section) => settingsSpec.stampEdited(section) });
    /** The shop mode (shop-mode.js): its own file, written by the applier and by the owner. */
    const shopMode = createShopMode({ dataPath: resolvedDataPath, seed: () => siteSeed, siteSettings: siteSettingsStore, clock });
    registerBuiltInSections(settingsSpec, {
        shopDb: shop.db,
        siteSettings: siteSettingsStore,
        contentTypes: contentTypesStore,
        shopMode,
        // A spec that turns test mode off with a promotion archives the test data first, then clears it (shop/index.js).
        promotion: { archive: (promotion) => shop.archiveTestData(promotion), clear: (archived, promotion) => shop.clearArchivedTestData(archived, promotion) },
    });
    registerEmailSection(settingsSpec, { dataPath: resolvedDataPath, featureStore, getConfig: () => hubConfig.current() || configFallback() });
    registerPrivacySection(settingsSpec, { dataPath: resolvedDataPath });
    const featureBlocks = createFeatureBlocks({ dataPath: resolvedDataPath, clock });
    const featureGuard = createFeatureGuard({
        getConfig: () => hubConfig.get(),
        // Requests are decided on the config at hand and never wait for the hub (feature-routes.js).
        peekConfig: () => hubConfig.peek(),
        isEffective: (config, key) => featureStore.isEffective(config, key),
        blocks: featureBlocks,
    });
    /** The email engine (server/email/index.js): mode from the hub's `email` block, the key, the tick. */
    const emailEngine = createEmailEngine({
        dataPath: resolvedDataPath,
        hubUrl,
        siteKey,
        hubFetch,
        hubConfig,
        featureCheck: (key) => featureGuard.check(key, { record: false }),
        scheduler,
        clock,
    });
    /** The email state of contacts (server/email/email-state.js): consent evidence, double opt-in, suppression. Idle while the engine is off. */
    const emailState = createEmailState({
        dataPath: resolvedDataPath,
        clock,
        customers: shop.customers,
        engine: emailEngine,
        events,
        store,
        templates: emailTemplates,
        shop,
        getSeed: () => siteSeed,
        featureCheck: (key) => featureGuard.check(key, { record: false }),
        hasher: createPiiHasher({ dataPath: resolvedDataPath }),
        clientAddress: requestClientIp,
        forwardOwner: (form, mapped, extra, page) => forwardToHub(form, mapped, extra, page),
        siteName: async () => (await hubConfig.get()).name || siteSeed.name || '',
    });
    shop.setEmailState(emailState);
    /** Welcome, review requests and win-back (server/email/automations.js); idle while the engine is off. */
    const emailAutomations = createEmailAutomations({
        dataPath: resolvedDataPath,
        clock,
        engine: emailEngine,
        emailState,
        customers: shop.customers,
        store,
        shop,
        events,
        featureCheck: (key) => featureGuard.check(key, { record: false }),
        fallbackOrigin: () => {
            const domain = String(siteSeed?.site?.domain || '').trim().toLowerCase();
            return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) ? `https://${domain}` : '';
        },
    });
    createBackInStock({
        dataPath: resolvedDataPath,
        clock,
        engine: emailEngine,
        emailState,
        store,
        shop,
        events,
        waitlist: createWaitlistStore({ dataPath: resolvedDataPath, clock }),
        featureCheck: (key) => featureGuard.check(key, { record: false }),
        fallbackOrigin: () => {
            const domain = String(siteSeed?.site?.domain || '').trim().toLowerCase();
            return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) ? `https://${domain}` : '';
        },
        getSeed: () => siteSeed,
        router,
    });
    const emailRecovery = createRecovery({ dataPath: resolvedDataPath, clock, engine: emailEngine, emailState, shop, store, events, getSeed: () => siteSeed });
    const emailAttribution = createAttribution({ dataPath: resolvedDataPath, clock, engine: emailEngine, emailState, shop, store, recovery: emailRecovery, siteOrigin });
    shop.setEmailHooks(createEmailHooks({ emailState, recovery: emailRecovery, attribution: emailAttribution }));
    /** Public list signups (bound list forms and POST /leads): 10 per address in 15 minutes. */
    const signupLimit = createRateLimiter({ max: 10, windowMs: 15 * 60_000 });
    // A good hub answer applies its one-shot fields: the client admin password and the settings spec.
    hubConfig.onChange(async ({ config, raw }) => {
        if (!raw?.pendingAdmin?.passwordHash)
            return;
        // First-start setup must finish first, or it could overwrite the hub's login.
        await ensureAdmin();
        const applied = store.applyAdminHash(raw.pendingAdmin.username, raw.pendingAdmin.passwordHash);
        if (applied?.ok !== false)
            clearInitialAdminFile(resolvedDataPath);
        config.adminSynced = true;
    });
    hubConfig.onChange(({ config, raw, source }) => {
        if (raw?.pendingSettings && typeof raw.pendingSettings === 'object') {
            settingsSpec.applySpec(raw.pendingSettings, { source: source === 'local' ? 'local' : 'hub', context: { config } });
            applyUnheldSeedSections({ config });
        }
    });
    /** Apply the seed's setup block when it is new or changed (the higher revision wins). */
    function applySeedSetup() {
        const { setup, changed } = seedSetup.read();
        if (!changed || !setup)
            return null;
        const context = { config: hubConfig.current() };
        const applied = settingsSpec.applySpec(setup, { source: 'seed', context });
        // Sections no spec decided here (the hub's spec never named them) come from the seed's copy.
        applyUnheldSeedSections(context);
        return applied;
    }
    function applyUnheldSeedSections(context) {
        try {
            const spec = specFromSeed(seedSetup.current() ? { setup: seedSetup.current() } : siteSeed);
            if (spec)
                settingsSpec.applyUnheld(spec, { source: 'seed', context });
        }
        catch (error) {
            console.warn(`[cms] The seed's other settings could not be applied: ${error?.message || error}`);
        }
    }
    try {
        // Sections an earlier version kept for later and this version has a store for (settings-spec.js).
        settingsSpec.applyDeferred({ context: { config: hubConfig.current() } });
    }
    catch (error) {
        console.warn(`[cms] Kept settings could not be applied: ${error?.message || error}`);
    }
    try {
        applySeedSetup();
    }
    catch (error) {
        console.warn(`[cms] The seed settings could not be applied: ${error?.message || error}`);
    }
    function attachCmsConfig(req, res, next) {
        hubConfig.get()
            .then((config) => {
            req.cmsConfig = config;
            next();
        })
            .catch(next);
    }
    async function fetchHubAnalytics(query = {}) {
        if (!siteKey || !hubUrl)
            return null;
        try {
            const params = new URLSearchParams({ site_key: siteKey, ...query });
            const r = await hubFetch(`${hubUrl.replace(/\/$/, '')}/api/hub/analytics?${params}`, {
                headers: { Accept: 'application/json', 'x-site-key': siteKey },
            });
            if (!r.ok)
                return null;
            return await r.json();
        }
        catch {
            return null;
        }
    }
    function forwardCommerceToHub(payload) {
        if (!siteKey || !hubUrl || !payload)
            return;
        hubFetch(`${hubUrl.replace(/\/$/, '')}/api/hub/analytics/commerce`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ site_key: siteKey, ...payload }),
        }).catch(() => { });
    }
    function forwardTrafficToHub(events) {
        if (!siteKey || !hubUrl || !events?.length)
            return;
        hubFetch(`${hubUrl.replace(/\/$/, '')}/api/hub/analytics/collect`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ site_key: siteKey, events }),
        }).catch(() => { });
    }
    /**
     * Which address the sign-in limits use (`direct`, `forwarded`, `shared-proxy`), from the last sign-in or else
     * this request. No address is sent. A scheduled beat before any sign-in has no request: then nothing is reported.
     */
    function loginAddressReport(req) {
        const seen = lastSignInAddress || (req ? clientAddressMode(req) : null);
        if (!seen)
            return {};
        return { loginAddressMode: seen.mode, loginForwardedFor: seen.forwardedFor, loginAddressFrom: lastSignInAddress ? 'sign-in' : 'request' };
    }
    let lastAdminUrl = '';
    let lastBeat = { key: '', at: 0 };
    function adminUrlFor(req) {
        if (!req)
            return process.env.CMS_PUBLIC_URL ? `${process.env.CMS_PUBLIC_URL.replace(/\/$/, '')}/admin` : lastAdminUrl;
        const host = req.get('host') || '';
        // A visitor can write X-Forwarded-Proto; public hosts are always https behind the proxy.
        const proto = isLoopbackOrPrivateHostname(hostnameFromHostHeader(host)) ? (req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim() || 'http' : 'https';
        const adminUrl = process.env.CMS_PUBLIC_URL
            ? `${process.env.CMS_PUBLIC_URL.replace(/\/$/, '')}/admin`
            : host
                ? `${proto}://${host}/admin`
                : '';
        if (adminUrl)
            lastAdminUrl = adminUrl;
        return adminUrl;
    }
    /**
     * The heartbeat body: version, admin state, migrations, sign-in mode, features, blocks and settings.
     * `adminApplied` is true only when this config is the answer of a fetch that just succeeded and carried
     * the client admin password the change hook applied (the hub then marks that password as synced, so a
     * cached or saved answer must never claim it).
     */
    // Filled once the personal-data registry exists (it is created after this function).
    let privacyHeartbeat = () => null;
    function heartbeatBody(config, req) {
        let email;
        try {
            email = emailEngine.healthBlock();
        }
        catch {
            email = null;
        }
        let privacyRetention = null;
        try {
            privacyRetention = privacyHeartbeat();
        }
        catch {
            // A failing retention report never blocks the heartbeat.
        }
        return {
            site_key: siteKey,
            packageVersion: PACKAGE_VERSION,
            packageBuild: PACKAGE_BUILD,
            adminUrl: adminUrlFor(req),
            name: config?.name || '',
            adminApplied: config?.adminSynced === true && hubConfig.answered(config),
            initialAdminPending: Boolean(readInitialAdminFile(resolvedDataPath)),
            migrations: migrationsSummary(resolvedDataPath, { version: PACKAGE_VERSION, migrations: migrationsOption, boot: bootMigrations }),
            ...loginAddressReport(req),
            ...featureStore.report(config),
            featureBlocksDaily: featureBlocks.daily(),
            ...settingsSpec.report(),
            ...(email ? { email } : {}),
            ...(privacyRetention ? { privacyRetention } : {}),
        };
    }
    /**
     * Send a heartbeat. The scheduler sends one at boot and every 15 minutes; GET /config sends one too, unless it
     * repeats the last one sent in the last 5 minutes with the same site credential state (a beat right after
     * enrollment is verified by the hub, so it always goes). Without a config it waits for a fresh hub answer
     * (the 60 s cache has expired by the next scheduled beat anyway), so the beat reports what the hub asks now.
     * Resolves to true when the hub took it.
     */
    async function sendHeartbeat({ req = null, config = null } = {}) {
        if (!siteKey || !hubUrl)
            return false;
        try {
            // A handed-in config that claims the client admin password as applied may be older than the hub's
            // newest password: the claim is made only on an answer fetched now, which the change hook has just applied.
            const reported = config && config.adminSynced !== true ? config : await hubConfig.get({ fresh: true });
            const body = heartbeatBody(reported, req);
            const key = `${hubCredential.enrolledHere() ? 'enrolled' : 'not-enrolled'} ${JSON.stringify(body)}`;
            if (req && key === lastBeat.key && clock() - lastBeat.at < HEARTBEAT_DEDUPE_MS)
                return false;
            lastBeat = { key, at: clock() };
            // Enroll first when needed (paused after a failure), so the hub can act on this heartbeat.
            void hubCredential.ensureEnrolled();
            const response = await hubFetch(`${hubUrl.replace(/\/$/, '')}/api/hub/heartbeat`, {
                method: 'POST',
                // The emailKey goes along once the site has one, so the hub can trust the email block.
                headers: { 'Content-Type': 'application/json', ...emailEngine.key.headers() },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(10_000),
            });
            await response.body?.cancel?.().catch?.(() => { });
            return response.ok;
        }
        catch (error) {
            // A hub that cannot be reached is normal (the next beat tries again); anything else is a bug worth a line.
            const unreachable = ['TimeoutError', 'AbortError'].includes(error?.name) || /fetch failed/i.test(String(error?.message));
            if (!unreachable)
                console.warn(`[cms] The heartbeat could not be sent: ${error?.message || error}`);
            return false;
        }
    }
    ensureAdmin();
    router.get('/config', async (req, res) => {
        // The admin opens with this call, so it waits for a fresh hub answer (one fetch shared by concurrent calls).
        const config = await hubConfig.get({ fresh: true });
        void sendHeartbeat({ req, config });
        let featureTree;
        try {
            featureTree = featureStore.configTree(config);
        }
        catch (error) {
            console.warn(`[cms] The feature tree could not be resolved: ${error?.message || error}`);
        }
        res.json(featureTree ? { ...publicConfig(config), featureTree } : publicConfig(config));
    });
    /** The resolved feature tree for the admin (any signed-in rank). */
    router.get('/features', anyAuth, async (_req, res) => {
        const config = await hubConfig.get();
        res.json(featureStore.adminPayload(config, { enforcement: enforcementMode(config) }));
    });
    /** Effective keys and values for the site's browser runtimes. No plan data. */
    router.get('/features/public', async (_req, res) => {
        const config = await hubConfig.get();
        res.set('Cache-Control', 'public, max-age=60');
        res.json(featureStore.publicPayload(config));
    });
    /** The owner's toggles: { rev, set: { key: boolean } }. 409 on a stale rev, 403 feature_locked on keys the owner may not set. */
    router.put('/features', allow(), async (req, res) => {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        const config = await hubConfig.get();
        const bySupport = Boolean(req.admin?.sso);
        const result = featureStore.put(req.body, { config, actor: { username: req.actor.username, sso: bySupport }, enforcement: enforcementMode(config) });
        if (result.status === 200 && bySupport) {
            try {
                sso.audit({ action: 'features-change', by: req.admin.by || 'asoldi', keys: Object.keys(req.body?.set || {}).slice(0, 50) });
            }
            catch (error) {
                console.warn(`[cms] A feature change by Asoldi support could not be written to the audit log (${error?.code || 'error'}).`);
            }
        }
        res.status(result.status).json(result.body);
    });
    if (testMode) {
        // Tests only (NODE_ENV=test, a direct loopback connection with a local Host): move the clock to `now` and run
        // the scheduler once. The Host header alone is the caller's to write, so the socket address decides, and a
        // request through a proxy (X-Forwarded-For) is refused.
        router.post('/_test/tick', async (req, res) => {
            const socket = String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '');
            const loopback = (socket === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(socket)) && !req.get('x-forwarded-for');
            if (!loopback || !isLoopbackOrPrivateHostname(hostnameFromHostHeader(req.get('host') || ''))) {
                res.status(404).json({ message: 'Not found' });
                return;
            }
            const at = Date.parse(req.body?.now);
            if (Number.isFinite(at))
                testNow = at;
            while (scheduler.running())
                await scheduler.running().catch(() => { });
            const result = await scheduler.tick();
            res.json({ now: new Date(clock()).toISOString(), ...result });
        });
    }
    // A nested query or a bad product body must answer, never reject: Express 4 does not catch an async throw.
    function answerOr500(handler) {
        return async (req, res) => {
            try {
                await handler(req, res);
            }
            catch {
                if (!res.headersSent)
                    res.status(500).json({ message: 'Server error' });
            }
        };
    }
    router.get('/catalog', answerOr500(async (req, res) => {
        const config = await hubConfig.get();
        const products = store.getAllProducts().filter(isPublicProduct);
        if (!config.features.ecommerce && !products.length) {
            res.status(404).json({ message: 'Ecommerce is not enabled' });
            return;
        }
        const catalogType = resolveCatalogType(config.ecommerceCatalogType || siteSeed.catalog?.catalogType);
        const checkout = (await shop.readyProviders()).length > 0;
        const publicIds = new Set(products.map((product) => product.id));
        const categories = store.getAllCategories();
        const fields = store.getCustomFieldSchema();
        const card = (product) => ({ ...publicProduct(product, { publicIds, fields }), buyable: checkout && isBuyable(product, { allowPlans: shop.plansAllowed() }) });
        const body = {
            catalogType,
            name: config.name,
            checkout,
            categories: categories.map(publicCategory),
        };
        const queried = ['category', 'collection', 'tag', 'q', 'sort', 'page', 'limit'].some((key) => req.query[key] !== undefined);
        if (!queried) {
            res.json({ ...body, products: products.map(card) });
            return;
        }
        let catalogProducts = products;
        let catalogQuery = req.query;
        const asked = typeof req.query.collection === 'string'
            ? req.query.collection
            : (Array.isArray(req.query.collection) && typeof req.query.collection[0] === 'string' ? req.query.collection[0] : '');
        if (asked) {
            const collection = findCollection(store.getAllCollections(), asked);
            if (collection) {
                const members = new Set(evaluateCollection(collection, products).map((product) => product.id));
                catalogProducts = products.filter((product) => members.has(product.id));
                catalogQuery = { ...req.query, collection: '' };
            }
        }
        const result = queryCatalog(catalogProducts, categories, catalogQuery);
        res.json({
            ...body,
            products: result.items.map(card),
            page: result.page,
            limit: result.limit,
            total: result.total,
            pages: result.pages,
            facets: result.facets,
        });
    }));
    // The hub confirms an enrollment by asking this site's own domain for the proof of a nonce the
    // CMS sent it in the last two minutes (server/hub-credential.js). Anything else is 404.
    router.get('/hub-enroll-proof', (req, res) => {
        res.set('Cache-Control', 'no-store');
        const proof = hubCredential.proofFor(req.query.nonce);
        if (!proof) {
            res.status(404).json({ message: 'Not found' });
            return;
        }
        res.json({ proof });
    });
    router.get('/admin/local-open', (req, res) => {
        res.json({ open: isLocalCmsOpenRequest(req) });
    });
    router.get('/admin/local-session', async (req, res) => {
        if (!isLocalCmsOpenRequest(req)) {
            res.status(404).json({ message: 'Not found' });
            return;
        }
        await ensureAdmin();
        const admin = await store.getAdmin();
        const username = admin?.username || 'admin';
        const token = signToken({ role: 'admin', username, rank: 'admin', at: Date.now(), local: true }, LOCAL_TOKEN_MS);
        res.json({ token, rank: 'admin', username, name: username, local: true });
        return;
    });
    // Async on Express 4: every error is caught here, so a failing step can never stop the process.
    router.get('/admin/sso', async (req, res) => {
        try {
            await ssoSignIn(req, res);
        }
        catch (error) {
            console.error(`[cms] Asoldi sign-in failed (${error?.code || error?.name || 'error'}).`);
            if (!res.headersSent)
                res.status(500).type('html').send('<!doctype html><meta charset="utf-8"><p>Innloggingen feilet. Åpne CMS på nytt fra Asoldi.</p>');
        }
    });
    async function ssoSignIn(req, res) {
        res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        const refused = (status) => res.status(status).type('html').send('<!doctype html><meta charset="utf-8"><p>Innloggingslenken er brukt eller utløpt. Åpne CMS på nytt fra Asoldi.</p>');
        const ip = clientIp(req);
        // Counted before the hub is asked, like a sign-in attempt; only a good link takes it back.
        const attempt = ssoLimiter.begin('', ip);
        if (!attempt.ok) {
            res.set('Retry-After', String(attempt.retryAfterSec));
            res.status(429).type('html').send('<!doctype html><meta charset="utf-8"><p>For mange forsøk. Prøv igjen om litt.</p>');
            return;
        }
        let result;
        try {
            result = await sso.verify(req.query.token);
        }
        catch {
            result = { ok: false, reason: 'error' };
        }
        if (!result.ok) {
            attempt.ticket.fail();
            if (result.reason === 'hub-unreachable' || result.reason === 'hub-answer')
                console.warn(`[cms] Asoldi sign-in link could not be checked with the hub (${result.reason}).`);
            refused(result.reason === 'not-linked' ? 404 : 401);
            return;
        }
        attempt.ticket.succeed();
        const at = Date.now();
        const token = signToken({ role: 'admin', username: 'asoldi-support', rank: 'admin', at, exp: at + SSO_SESSION_MS, sso: true, by: result.by });
        try {
            sso.audit({ action: 'sso-login', by: result.by, ip });
        }
        catch (error) {
            // The hub has already burned the link and keeps its own record; a full or read-only disk must not block the sign-in.
            console.warn(`[cms] Asoldi sign-in could not be written to the audit log (${error?.code || 'error'}).`);
        }
        res.type('html').send(ssoLandingHtml(token));
    }
    router.get('/admin/audit', allow(), (_req, res) => {
        res.json(sso.auditLog().slice(-100).reverse());
    });
    router.post('/admin/login', async (req, res) => {
        const { username, password, error } = readLoginBody(req.body);
        if (error) {
            res.status(400).json({ message: error });
            return;
        }
        noteSignInAddress(req);
        // The attempt is counted here, before any await, so parallel requests cannot pass the limits together.
        const attempt = guardLogin(loginLimiter, req, res, username, clientIp(req));
        if (!attempt)
            return;
        try {
            // A sign-in right after start waits for first-start admin setup instead of failing.
            await ensureAdmin();
            const valid = await store.verifyAdmin(username, password);
            if (valid) {
                attempt.succeed();
                const token = signToken({ role: 'admin', username, rank: 'admin', at: Date.now() });
                res.json({ token, rank: 'admin', username, name: username });
                return;
            }
            const staff = await store.verifyEmployee(username, password);
            if (!staff.ok || !staff.user) {
                attempt.fail();
                res.status(401).json({ message: 'Invalid credentials' });
                return;
            }
            attempt.succeed();
            const rank = normalizeRank(staff.user.rank);
            const token = signToken({ role: 'staff', userId: staff.user.id, username: staff.user.username, rank, at: Date.now() });
            res.json({ token, rank, username: staff.user.username, name: staff.user.name || staff.user.username });
        }
        catch (error) {
            console.error('[cms] Admin sign-in failed:', error?.message || error);
            if (!res.headersSent)
                res.status(500).json({ message: 'Sign-in failed' });
        }
        finally {
            attempt.fail();
        }
    });
    router.get('/admin/me', anyAuth, async (req, res) => {
        res.json({
            username: req.actor.username,
            rank: req.actor.rank,
            role: req.actor.role,
            name: req.actor.name || req.actor.username,
            // Asoldi support (SSO) or a local session: may see support-only tools such as #/__ui.
            support: Boolean(req.admin?.sso || req.admin?.local),
            // The admin language this user chose ('' until they pick one; the admin then uses the browser's choice or nb).
            lang: await actorLang(req),
        });
    });
    // The signed-in user's admin language: { lang: 'nb' | 'en' }. Asoldi support sessions are not a
    // stored user, so their choice stays in their browser (saved: false).
    router.put('/admin/me', anyAuth, async (req, res) => {
        const lang = normalizeUserLang(req.body?.lang);
        if (!lang) {
            res.status(400).json({ message: 'lang must be nb or en' });
            return;
        }
        if (req.admin?.sso) {
            res.json({ lang, saved: false });
            return;
        }
        const result = req.actor.role === 'admin' ? store.setAdminLang(lang) : await store.updateUser(req.actor.userId, { lang });
        if (!result.ok) {
            res.status(404).json({ message: 'User not found' });
            return;
        }
        res.json({ lang, saved: true });
    });
    // The general settings page and the dashboard (settings-store.js, dashboard.js).
    const generalSettings = createGeneralSettings({ siteSettings: siteSettingsStore, settingsSpec, clock });
    const socialSettings = createSocialSettings({ siteSettings: siteSettingsStore, settingsSpec, clock });
    const generalBody = (general, social = socialSettings.read()) => ({ ...general, social: social.values, socialRev: social.rev });
    router.get('/admin/settings/general', adminAuth, (_req, res) => {
        res.json(generalBody(generalSettings.read()));
    });
    router.put('/admin/settings/general', allow(), (req, res) => {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        const socialSent = req.body && Object.prototype.hasOwnProperty.call(req.body, 'social');
        if (socialSent) {
            const socialChecked = validateSocial(req.body.social);
            const generalChecked = validateGeneral(req.body?.values);
            if (!socialChecked.ok || !generalChecked.ok) {
                res.status(400).json({ message: 'Invalid settings', errors: { ...(generalChecked.errors || {}), ...(socialChecked.errors || {}) } });
                return;
            }
            const currentSocial = socialSettings.read();
            if (req.body.socialRev !== undefined && String(req.body.socialRev) !== currentSocial.rev) {
                res.status(409).json({ message: 'The settings changed since you opened the page.', ...generalBody(generalSettings.read(), currentSocial) });
                return;
            }
        }
        const result = generalSettings.write(req.body?.values, req.body?.rev);
        if (result.status !== 200 || !socialSent) {
            res.status(result.status).json(result.status === 200 ? generalBody(result.body) : result.body);
            return;
        }
        const socialResult = socialSettings.write(req.body.social, req.body.socialRev);
        if (socialResult.status !== 200) {
            res.status(socialResult.status).json({ ...socialResult.body, values: result.body.values, rev: result.body.rev });
            return;
        }
        res.status(200).json({ ...result.body, social: socialResult.body.values, socialRev: socialResult.body.rev });
    });
    // Public site name, contact and profile links. Cacheable. No sign-in. Nothing private.
    router.get('/site-profile', async (_req, res) => {
        const config = await hubConfig.get().catch(() => hubConfig.peek() || {});
        // Off answers like any other feature that is off, whatever the enforcement mode of the route guard is.
        if (!featureStore.isEffective(config, 'social.profiles')) {
            res.status(404).json({ code: 'feature_off', message: 'Not available' });
            return;
        }
        const general = generalSettings.read().values;
        res.set('Cache-Control', 'public, max-age=60');
        res.json(siteProfile({
            config,
            contact: { email: general.contactEmail, phone: general.phone },
            social: socialSettings.published(),
        }));
    });
    const integrationSettings = createIntegrationSettings({ siteSettings: siteSettingsStore, settingsSpec, dataPath: resolvedDataPath });
    router.get('/admin/settings/integrations', adminAuth, (_req, res) => {
        res.json(integrationSettings.integrations.read());
    });
    router.put('/admin/settings/integrations', allow(), (req, res) => {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        const result = integrationSettings.integrations.write(req.body?.values, req.body?.rev);
        res.status(result.status).json(result.body);
    });
    router.get('/admin/settings/integrations/meta', adminAuth, (_req, res) => {
        res.json(integrationSettings.meta.read());
    });
    router.put('/admin/settings/integrations/meta', allow(), (req, res) => {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        const result = integrationSettings.meta.write(req.body?.values, req.body?.rev);
        res.status(result.status).json(result.body);
    });
    router.get('/admin/settings/integrations/meta/deliveries', allow(), (req, res) => {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        res.json({ deliveries: listCapiDeliveries(resolvedDataPath) });
    });
    router.post('/admin/settings/integrations/meta/test', allow(), async (req, res) => {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        const result = await sendMetaTestEvent(resolvedDataPath);
        res.status(result.status).json(result.body);
    });
    // Outbound webhooks (server/integrations/webhooks.js). Owner only, and only while the feature is effective.
    mountWebhookAdmin(router, { allow, dataPath: resolvedDataPath });
    router.get('/admin/settings/consent', adminAuth, (_req, res) => {
        res.json(integrationSettings.consent.read());
    });
    router.put('/admin/settings/consent', allow(), (req, res) => {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        const result = integrationSettings.consent.write(req.body?.values, req.body?.rev);
        res.status(result.status).json(result.body);
    });
    // The content types the owner can switch on and off on the Funksjoner page (content-types-store.js).
    // A spec label is a string or a { nb, en } map; the page gets the Norwegian text (or the first one given).
    const typeLabel = (label) => (label && typeof label === 'object' ? String(label.nb || label.en || Object.values(label).find((v) => typeof v === 'string') || '') : typeof label === 'string' ? label : '');
    const contentTypeRows = () => {
        const defined = contentTypesStore.types();
        const keys = [...new Set([...BUILT_IN_CONTENT_TYPES, ...Object.keys(defined)])];
        return keys.map((key) => ({ key, label: typeLabel(defined[key]?.label), builtIn: BUILT_IN_CONTENT_TYPES.includes(key), enabled: contentTypesStore.isEnabled(key) }));
    };
    router.get('/admin/content-types', adminAuth, (_req, res) => {
        res.json({ types: contentTypeRows() });
    });
    router.put('/admin/content-types', allow(), (req, res) => {
        if (!requireOwner(req.actor)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        const known = new Set(contentTypeRows().map((row) => row.key));
        const set = req.body?.set && typeof req.body.set === 'object' && !Array.isArray(req.body.set) ? req.body.set : null;
        const entries = set ? Object.entries(set) : [];
        if (!entries.length || entries.some(([key, value]) => !known.has(key) || typeof value !== 'boolean')) {
            res.status(400).json({ message: 'Send { set: { type: true|false } } for known content types.' });
            return;
        }
        settingsSpec.locked(() => {
            for (const [key, value] of entries)
                contentTypesStore.setEnabled(key, value);
        });
        res.json({ types: contentTypeRows() });
    });
    // Entries for built-in types and for types the spec stored. One path serves both.
    const contentEntries = createEntriesStore({ dataPath: resolvedDataPath, clock });
    const contentDefinition = (key) => definitionFor(contentTypesStore, key);
    const visibleDefinition = (key) => {
        const definition = contentDefinition(key);
        if (!definition || definition.public !== true || !contentTypesStore.isEnabled(key))
            return null;
        return definition;
    };
    const publicEntry = (definition, entry) => ({ id: entry.id, ...publicValues(definition.fields, entry.values) });
    const notFound = (res) => {
        res.status(404).json({ message: 'Not found' });
    };
    const contentResult = (res, result) => {
        const body = { message: result.message };
        if (result.code)
            body.code = result.code;
        if (result.errors)
            body.errors = result.errors;
        res.status(result.status).json(body);
    };
    router.get('/content/:type', (req, res) => {
        const definition = visibleDefinition(req.params.type);
        if (!definition) {
            notFound(res);
            return;
        }
        res.json(contentEntries.list(req.params.type).map((entry) => publicEntry(definition, entry)));
    });
    router.get('/content/:type/:id', (req, res) => {
        const definition = visibleDefinition(req.params.type);
        if (!definition) {
            notFound(res);
            return;
        }
        const entry = contentEntries.get(req.params.type, req.params.id);
        if (!entry) {
            notFound(res);
            return;
        }
        res.json(publicEntry(definition, entry));
    });
    router.get('/admin/content/:type', adminAuth, (req, res) => {
        if (!contentDefinition(req.params.type)) {
            notFound(res);
            return;
        }
        res.json(contentEntries.list(req.params.type));
    });
    router.post('/admin/content/:type', adminAuth, (req, res) => {
        const definition = contentDefinition(req.params.type);
        if (!definition) {
            notFound(res);
            return;
        }
        const evidence = checkContentEvidence(req.params.type, req.body || {}, shop.db.list('reviews'));
        if (!evidence.ok) {
            contentResult(res, evidence);
            return;
        }
        const result = contentEntries.create(req.params.type, definition, req.body || {}, evidence.evidence);
        if (!result.ok) {
            contentResult(res, result);
            return;
        }
        res.status(201).json(result.entry);
    });
    router.put('/admin/content/:type/:id', adminAuth, (req, res) => {
        const definition = contentDefinition(req.params.type);
        if (!definition) {
            notFound(res);
            return;
        }
        const evidence = checkContentEvidence(req.params.type, req.body || {}, shop.db.list('reviews'));
        if (!evidence.ok) {
            contentResult(res, evidence);
            return;
        }
        const result = contentEntries.update(req.params.type, req.params.id, definition, req.body || {}, evidence.evidence);
        if (!result.ok) {
            contentResult(res, result);
            return;
        }
        res.json(result.entry);
    });
    router.delete('/admin/content/:type/:id', adminAuth, (req, res) => {
        if (!contentDefinition(req.params.type)) {
            notFound(res);
            return;
        }
        const result = contentEntries.remove(req.params.type, req.params.id);
        if (!result.ok) {
            notFound(res);
            return;
        }
        res.json({ ok: true });
    });
    // One dashboard request asks for the stored orders several times; they are read and parsed once per request.
    let dashOrdersMemo = null;
    const dashOrders = () => {
        dashOrdersMemo ??= store.getAllOrders();
        return dashOrdersMemo;
    };
    const dashboard = createDashboard({
        dataPath: resolvedDataPath,
        clock,
        sources: {
            shopSettings: () => shop.db.getSettings(),
            readyProviders: () => shop.readyProviders(),
            editedAt: () => settingsSpec.readState().editedAt,
            orders: () => unifiedOrders(dashOrders().filter((o) => !o.test), { settings: shop.db.getSettings() }),
            allOrders: () => dashOrders(),
            analytics: () => ({ measurementId: siteSettingsStore.read().integrations?.ga4MeasurementId || store.getAnalytics().measurementId || '' }),
            pageviews: (from, to) => analyticsEvents.read(from, to),
            pageviewTotal: () => analyticsEvents.read(clock() - 90 * 86_400_000, clock()).length,
            posts: () => store.getAllPosts(),
            passwordPending: () => Boolean(readInitialAdminFile(resolvedDataPath)),
            social: () => socialSettings.published(),
            todos: () => {
                const orders = dashOrders().filter((o) => !o.test && o.number);
                const posts = store.getAllPosts();
                return {
                    toShip: orders.filter((o) => ['paid', 'partially_refunded'].includes(o.paymentStatus) && o.fulfillment?.status !== 'fulfilled' && o.status !== 'cancelled').length,
                    unpaid: orders.filter((o) => o.paymentStatus === 'pending' && o.status !== 'cancelled').length,
                    unreadMessages: store.querySubmissions({ unread: true }).length,
                    pendingReviews: shop.db.list('reviews').filter((r) => r.status === 'pending').length,
                    lowStock: lowStockCount(store.getAllProducts(), shop.db.getSettings()),
                    scheduledPosts: posts.filter((post) => post.status === 'scheduled').length,
                };
            },
        },
    });
    router.get('/admin/dashboard', adminAuth, async (_req, res) => {
        dashOrdersMemo = null;
        const config = await hubConfig.get();
        const body = await dashboard.build({ effective: (key) => featureStore.isEffective(config, key) });
        dashOrdersMemo = null;
        res.json(body);
    });
    router.post('/admin/dashboard/dismiss', adminAuth, (req, res) => {
        const result = dashboard.dismiss(req.body?.id);
        res.status(result.ok ? 200 : 400).json(result);
    });
    router.get('/admin/users', adminAuth, (_req, res) => {
        res.json(store.getPublicUsers());
    });
    router.post('/admin/users', adminAuth, async (req, res) => {
        const { username, password, rank, name, email, avatarUrl } = req.body || {};
        if (!username || !password) {
            res.status(400).json({ message: 'Username and password required' });
            return;
        }
        if (!acceptablePassword(password)) {
            res.status(400).json({ message: PASSWORD_RULE });
            return;
        }
        const result = await store.createUser(username, password, { rank, name, email, avatarUrl });
        if (!result.ok) {
            res.status(400).json({ message: result.error });
            return;
        }
        res.status(201).json(result.user);
    });
    router.put('/admin/users/:id', adminAuth, async (req, res) => {
        const patch = req.body || {};
        if (patch.password !== undefined && patch.password !== '' && patch.password !== null && !acceptablePassword(patch.password)) {
            res.status(400).json({ message: PASSWORD_RULE });
            return;
        }
        const result = await store.updateUser(req.params.id, patch);
        if (!result.ok) {
            res.status(400).json({ message: result.error });
            return;
        }
        res.json(result.user || { ok: true });
    });
    router.delete('/admin/users/:id', adminAuth, async (req, res) => {
        if (!canDeleteUsers(req.actor?.rank)) {
            res.status(403).json({ message: 'Employees cannot delete users' });
            return;
        }
        const result = await store.deleteUser(req.params.id);
        if (!result.ok) {
            res.status(404).json({ message: result.error });
            return;
        }
        res.json({ ok: true });
    });
    router.post('/admin/change-password', anyAuth, async (req, res) => {
        const { currentPassword, newPassword } = req.body || {};
        if (!currentPassword || !newPassword) {
            res.status(400).json({ message: 'Current and new password required' });
            return;
        }
        if (!acceptablePassword(newPassword)) {
            res.status(400).json({ message: PASSWORD_RULE });
            return;
        }
        if (req.actor.rank === 'admin') {
            const valid = await store.verifyAdmin(req.actor.username, currentPassword);
            if (!valid) {
                res.status(401).json({ message: 'Current password is wrong' });
                return;
            }
            const admin = await store.getAdmin();
            if (!admin) {
                res.status(500).json({ message: 'Admin not found' });
                return;
            }
            await store.setAdminCredentials(admin.username, newPassword);
            clearInitialAdminFile(resolvedDataPath);
            res.json({ ok: true });
            return;
        }
        const user = store.getUserById(req.actor.userId);
        if (!user) {
            res.status(404).json({ message: 'User not found' });
            return;
        }
        const valid = await store.verifyPassword(currentPassword, user.passwordHash);
        if (!valid) {
            res.status(401).json({ message: 'Current password is wrong' });
            return;
        }
        await store.updateUserPassword(user.id, newPassword);
        res.json({ ok: true });
    });
    router.post('/auth/login', async (req, res) => {
        const { username, password, error } = readLoginBody(req.body);
        if (error) {
            res.status(400).json({ message: error });
            return;
        }
        noteSignInAddress(req);
        const attempt = guardLogin(loginLimiter, req, res, username, clientIp(req));
        if (!attempt)
            return;
        try {
            const result = await store.verifyEmployee(username, password);
            if (!result.ok || !result.user) {
                attempt.fail();
                res.status(401).json({ message: 'Invalid username or password' });
                return;
            }
            attempt.succeed();
            const token = signToken({ role: 'employee', userId: result.user.id, at: Date.now() });
            res.json({ token, user: result.user });
        }
        catch (error) {
            console.error('[cms] Staff sign-in failed:', error?.message || error);
            if (!res.headersSent)
                res.status(500).json({ message: 'Sign-in failed' });
        }
        finally {
            attempt.fail();
        }
    });
    /** The alt-text index is private. Other files under uploads/ are public. */
    router.get('/uploads/media-index.json', (_req, res) => res.status(404).end());
    router.use('/uploads', express.static(uploadsDir, { index: false, dotfiles: 'deny', maxAge: '1d' }));
    router.post('/upload', blogAuth, (req, res) => {
        upload.single('file')(req, res, (error) => {
            if (error)
                return uploadErrorResponse(res, error);
            if (!req.file) {
                res.status(400).json({ message: 'No file uploaded' });
                return;
            }
            media.register(req.file.filename, mediaUploadFields(req.body, req.actor));
            const item = media.get(req.file.filename, req.baseUrl);
            res.json({ url: item?.url || `${req.baseUrl}/uploads/${encodeURIComponent(req.file.filename)}`, item });
        });
    });
    /** Media library routes. */
    router.get('/media', blogAuth, (req, res) => {
        const uploads = media.list(req.baseUrl);
        const taken = new Set(uploads.map((item) => item.name));
        const fromSite = listPublicSiteMedia(resolvedPublicPath).filter((item) => !taken.has(item.name));
        const items = [...uploads, ...fromSite].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        res.json({ items, maxBytes: media.maxBytes });
    });
    router.post('/media', blogAuth, (req, res) => {
        upload.array('files', 20)(req, res, (error) => {
            if (error)
                return uploadErrorResponse(res, error);
            const files = Array.isArray(req.files) ? req.files : [];
            if (!files.length) {
                res.status(400).json({ message: 'No files uploaded' });
                return;
            }
            const items = [];
            for (const file of files) {
                media.register(file.filename, mediaUploadFields(req.body, req.actor));
                const item = media.get(file.filename, req.baseUrl);
                if (item)
                    items.push(item);
            }
            res.status(201).json({ items });
        });
    });
    router.patch('/media/:name', blogAuth, (req, res) => {
        const result = media.update(req.params.name, mediaPatchFields(req.body), { by: req.actor?.username || req.actor?.role || '' });
        if (!result.ok) {
            const messages = { 'not-found': 'File not found', 'bad-name': 'Invalid file name (keep the same extension)', exists: 'A file with that name already exists' };
            res.status(result.reason === 'not-found' ? 404 : 400).json({ message: messages[result.reason || ''] || 'Update failed' });
            return;
        }
        res.json({ item: media.get(result.name, req.baseUrl) });
    });
    router.delete('/media/:name', adminAuth, (req, res) => {
        const result = media.remove(req.params.name);
        if (!result.ok) {
            res.status(result.reason === 'not-found' ? 404 : 400).json({ message: 'Could not delete file' });
            return;
        }
        res.json({ ok: true });
    });
    router.get('/categories', adminAuth, (_req, res) => {
        res.json(store.getAllCategories());
    });
    router.post('/categories', adminAuth, (req, res) => {
        const result = store.createCategory(req.body || {});
        if (!result.ok) {
            res.status(result.status || 400).json({ message: result.error });
            return;
        }
        res.status(201).json(result.category);
    });
    router.put('/categories/:id', adminAuth, (req, res) => {
        const result = store.updateCategory(req.params.id, req.body || {});
        if (!result.ok) {
            const status = result.status || (result.error === 'Category not found' ? 404 : 400);
            res.status(status).json({ message: result.error });
            return;
        }
        res.json(result.category);
    });
    function namedMove(req) {
        const body = req.body && typeof req.body === 'object' ? req.body.moveTo : undefined;
        const value = body !== undefined ? body : req.query?.moveTo;
        if (value == null || value === '')
            return undefined;
        return String(value);
    }
    router.delete('/categories/:id', adminAuth, (req, res) => {
        const result = store.deleteCategory(req.params.id, { moveTo: namedMove(req) });
        if (!result.ok) {
            const status = result.status || (result.error === 'Category not found' ? 404 : 400);
            res.status(status).json({ message: result.error });
            return;
        }
        res.json({ ok: true });
    });
    function collectionBody(result) {
        return { message: result.error, ...(result.code ? { code: result.code } : {}) };
    }
    // The storefront list. Writing a collection still requires a session.
    router.get('/collections', (_req, res) => {
        res.json({ collections: store.getAllCollections().map(publicCollection) });
    });
    // Full rows (product ids and rules) for the admin only.
    router.get('/collections/admin/list', adminAuth, (_req, res) => {
        res.json({ collections: store.getAllCollections() });
    });
    router.post('/collections', adminAuth, (req, res) => {
        const result = store.createCollection(req.body || {});
        if (!result.ok) {
            res.status(result.status || 400).json(collectionBody(result));
            return;
        }
        res.status(201).json(result.collection);
    });
    router.put('/collections/:id', adminAuth, (req, res) => {
        const result = store.updateCollection(req.params.id, req.body || {});
        if (!result.ok) {
            const status = result.status || (result.error === 'Collection not found' ? 404 : 400);
            res.status(status).json(collectionBody(result));
            return;
        }
        res.json(result.collection);
    });
    router.delete('/collections/:id', adminAuth, (req, res) => {
        const result = store.deleteCollection(req.params.id);
        if (!result.ok) {
            res.status(404).json({ message: result.error });
            return;
        }
        res.json({ ok: true });
    });
    router.get('/collections/:handle', answerOr500(async (req, res) => {
        const collection = findCollection(store.getAllCollections(), req.params.handle);
        if (!collection) {
            res.status(404).json({ message: 'Not found' });
            return;
        }
        const products = store.getAllProducts().filter(isPublicProduct);
        const publicIds = new Set(products.map((product) => product.id));
        const fields = store.getCustomFieldSchema();
        const members = evaluateCollection(collection, products);
        res.json({
            ...publicCollection(collection),
            products: members.map((product) => publicProduct(product, { publicIds, fields })),
        });
    }));
    router.get('/custom-fields', adminAuth, (_req, res) => {
        res.json(store.getCustomFields());
    });
    router.put('/custom-fields', adminAuth, (req, res) => {
        const result = store.saveCustomFields(req.body);
        if (!result.ok) {
            res.status(422).json({ message: 'Invalid custom fields', errors: result.errors });
            return;
        }
        res.json(result.definitions);
    });
    function emitProductUpdated(before, product) {
        const keys = new Set([...Object.keys(before || {}), ...Object.keys(product || {})]);
        const changed = [...keys].filter((key) => JSON.stringify(before?.[key]) !== JSON.stringify(product?.[key]));
        events.emit('product.updated', { productId: product.id, handle: product.handle, status: product.status, changed });
    }
    function emitAvailabilityChanged(before, product) {
        const to = product?.availability || 'in_stock';
        const from = before ? (before.availability || 'in_stock') : 'in_stock';
        if (from === to)
            return;
        events.emit('product.availability_changed', { productId: product.id, from, to });
    }
    router.get('/admin/products', adminAuth, (req, res) => {
        const lowStockAt = shop.db.getSettings().checkout.lowStockAt;
        res.json(listAdminProducts(store.getAllProducts(), store.getAllCategories(), req.query, { lowStockAt }));
    });
    router.get('/products', adminAuth, attachCmsConfig, (_req, res) => {
        res.json(store.getAllProducts());
    });
    router.get('/products/:id/handle-check', adminAuth, (req, res) => {
        const handle = slugifyHandle(req.query.handle);
        if (!handle) {
            res.status(400).json({ message: 'Invalid handle' });
            return;
        }
        res.json({
            handle,
            available: store.isHandleAvailable(handle, req.params.id),
            suggestion: store.suggestHandle(handle, req.params.id),
        });
    });
    router.post('/products', adminAuth, attachCmsConfig, answerOr500(async (req, res) => {
        const problem = validateProductInput(req.body || {});
        if (problem) {
            res.status(400).json({ message: problem.message, field: problem.field });
            return;
        }
        const candidate = normalizeProduct({ ...(req.body || {}), id: 'new', status: req.body?.status === 'draft' ? 'draft' : 'active' });
        const gate = regulated.productGate(candidate);
        if (!gate.ok) {
            res.status(gate.code === 'claims-blocked' ? 422 : 409).json({ message: gate.error, code: gate.code, ...(gate.terms ? { terms: gate.terms } : {}) });
            return;
        }
        const config = req.cmsConfig || (await hubConfig.get());
        const result = store.createProduct({
            ...(req.body || {}),
            defaultProductType: resolveCatalogType(config.ecommerceCatalogType),
            productType: req.body?.productType || resolveCatalogType(config.ecommerceCatalogType),
        });
        if (!result.ok) {
            res.status(result.status || (result.code === 'handle-taken' ? 409 : 400)).json({ message: result.error, ...(result.code ? { code: result.code, suggestion: result.suggestion } : {}), ...(result.errors ? { errors: result.errors } : {}) });
            return;
        }
        emitStockChanges(events, null, result.product, shop.db.getSettings().checkout.lowStockAt);
        emitAvailabilityChanged(null, result.product);
        res.status(201).json(result.product);
    }));
    router.put('/products/:id', adminAuth, attachCmsConfig, (req, res) => {
        const problem = validateProductInput(req.body || {});
        if (problem) {
            res.status(400).json({ message: problem.message, field: problem.field });
            return;
        }
        const before = store.getProductById(req.params.id);
        if (before) {
            const gate = regulated.productGate(normalizeProduct({ ...before, ...(req.body || {}), id: before.id }));
            if (!gate.ok) {
                res.status(gate.code === 'claims-blocked' ? 422 : 409).json({ message: gate.error, code: gate.code, ...(gate.terms ? { terms: gate.terms } : {}) });
                return;
            }
        }
        const result = store.updateProduct(req.params.id, req.body || {});
        if (!result.ok) {
            const status = result.status || (result.code === 'handle-taken' ? 409 : (result.error === 'Product not found' ? 404 : 400));
            res.status(status).json({ message: result.error, ...(result.code ? { code: result.code, suggestion: result.suggestion } : {}), ...(result.errors ? { errors: result.errors } : {}) });
            return;
        }
        emitStockChanges(events, before, result.product, shop.db.getSettings().checkout.lowStockAt);
        emitProductUpdated(before, result.product);
        emitAvailabilityChanged(before, result.product);
        res.json(result.product);
    });
    router.delete('/products/:id', adminAuth, attachCmsConfig, (req, res) => {
        const result = store.deleteProduct(req.params.id);
        if (!result.ok) {
            res.status(404).json({ message: result.error });
            return;
        }
        res.json({ ok: true });
    });
    router.get('/products/:handleOrId', answerOr500(async (req, res) => {
        const config = await hubConfig.get();
        const products = store.getAllProducts();
        const active = products.filter(isPublicProduct);
        if (!config.features.ecommerce && !active.length) {
            res.status(404).json({ message: 'Ecommerce is not enabled' });
            return;
        }
        const product = findPublicProduct(products, req.params.handleOrId);
        if (!product) {
            res.status(404).json({ message: 'Not found' });
            return;
        }
        const summary = productRating(shop.db.list('reviews'), product.id);
        const checkout = (await shop.readyProviders()).length > 0;
        const publicIds = new Set(active.map((row) => row.id));
        res.json({
            ...publicProduct(product, { publicIds, fields: store.getCustomFieldSchema() }),
            buyable: checkout && isBuyable(product, { allowPlans: shop.plansAllowed() }),
            rating: summary.rating,
            ...(summary.aggregateRating ? { aggregateRating: summary.aggregateRating } : {}),
            reviews: summary.publicReviews,
        });
    }));
    router.get('/settings', adminAuth, attachCmsConfig, async (req, res) => {
        const catalogType = resolveCatalogType(req.cmsConfig?.ecommerceCatalogType);
        const fallbackPreset = catalogType === 'tiers' ? 'service' : 'normal';
        res.json(store.getSettings(fallbackPreset));
    });
    router.put('/settings', adminAuth, attachCmsConfig, async (req, res) => {
        const catalogType = resolveCatalogType(req.cmsConfig?.ecommerceCatalogType);
        const fallbackPreset = catalogType === 'tiers' ? 'service' : 'normal';
        res.json(store.writeSettings(req.body || {}, fallbackPreset));
    });
    router.get('/orders', adminAuth, attachCmsConfig, (req, res) => {
        const filtered = filterOrders(store.getAllOrders(), req.query || {});
        res.json(filtered);
    });
    router.get('/orders/stats', adminAuth, attachCmsConfig, (req, res) => {
        const query = req.query || {};
        const rangeQuery = { ...query, range: query.range || 'month' };
        // One source of truth: web, manual and imported orders through the same sales report as /shop/admin/reports (shop/reports.js).
        const settings = shop.db.getSettings();
        const filtered = filterOrders(unifiedOrders(store.getAllOrders().filter((o) => !o.test), { settings }), { ...rangeQuery, range: 'all' });
        const window = rangeQuery.range === 'all' ? { from: new Date(0), to: new Date() } : rangeFromPreset(rangeQuery.range, rangeQuery.from, rangeQuery.to);
        const report = salesReport(filtered, { from: window.from.getTime(), to: window.to.getTime() });
        const factor = minorFactor(settings.currency);
        res.json({
            count: report.orders,
            revenue: report.grossMinor / factor,
            average: report.orders ? report.grossMinor / factor / report.orders : 0,
            revenueMinor: report.grossMinor,
            bySource: report.bySource,
            range: rangeQuery.range,
            from: window.from.toISOString(),
            to: window.to.toISOString(),
        });
    });
    router.post('/orders', adminAuth, attachCmsConfig, (req, res) => {
        // A manual order is a sale the owner logs by hand. It gets the next number of the M series (a test order, the next TEST- one);
        // its number, source and import fields are the server's, never the body's.
        const { number: _number, source: _source, importKey: _importKey, externalId: _externalId, ...input } = req.body || {};
        const result = store.createOrder({ ...input, source: 'manual' }, { assignNumber: (order) => (order.test ? shop.nextOrderNumber(true) : shop.nextManualNumber()) });
        if (!result.ok) {
            res.status(400).json({ message: result.error });
            return;
        }
        res.status(201).json(result.order);
    });
    router.put('/orders/:id', adminAuth, attachCmsConfig, (req, res) => {
        const current = store.getOrderById(req.params.id);
        if (current && isReadOnlyOrder(current)) {
            res.status(409).json({ message: 'Ordren er importert fra tidligere salg og kan ikke endres.' });
            return;
        }
        // The number is fixed once an order has one, and the source and import fields never change.
        const { source: _source, importKey: _importKey, externalId: _externalId, ...input } = req.body || {};
        if (current?.number) {
            delete input.number;
            // A numbered order stays in its series: flipping test would leave a gap in M-/order numbers when test data is cleared.
            delete input.test;
        }
        const result = store.updateOrder(req.params.id, input);
        if (!result.ok) {
            res.status(result.error === 'Order not found' ? 404 : 400).json({ message: result.error });
            return;
        }
        res.json(result.order);
    });
    router.options('/leads', (_req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.status(204).end();
    });
    router.post('/leads', async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        const engineOn = emailState.active();
        if (engineOn && signupLimit(requestClientIp(req))) {
            res.status(429).json({ message: 'For mange forsøk. Vent litt og prøv igjen.' });
            return;
        }
        const raw = req.body || {};
        // A filled honeypot gets the same answer as a real sign-up and stores nothing.
        if (engineOn && looksLikeBot(raw)) {
            res.status(201).json({ ok: true });
            return;
        }
        const trap = engineOn ? emailState.checkFormTs(raw._ts) : null;
        // The engine on: the visitor's own ids and times are dropped, every time here is the server's.
        const body = engineOn ? serverStampedLead(raw, new Date(clock()).toISOString()) : raw;
        const list = store.getListById(body.listId) ||
            store.getListBySlug(body.listSlug || body.list || body.source) ||
            store.ensureDefaultList();
        const termsAccept = body.termsAccept === true || body.termsAccept === 'true' || body.termsAccept === '1';
        const result = store.upsertLead({
            ...body,
            listId: list.id,
            source: body.source || body.listSlug || list.slug,
            /** The terms time is always the server's. */
            termsAccept,
            termsAcceptedAt: termsAccept ? new Date().toISOString() : '',
        });
        if (!result.ok) {
            res.status(400).json({ message: result.error });
            return;
        }
        if (result.created)
            events.emit('lead.created', { lead: { id: result.lead.id, email: result.lead.email, listId: list.id }, form: null, source: result.lead.source || '' });
        // A marketing box from outside a bound form is a request, not finished consent: pending until the address confirms.
        // A submission faster than a person can fill the form, or with an altered render time, is accepted and sends no mail.
        const trapped = Boolean(trap?.present && (!trap.valid || trap.tooFast || trap.tooOld));
        if (engineOn && !trapped && acceptsMarketing(raw.marketingAccept))
            emailState.track(emailState.signup({ email: result.lead.email, grade: 'lead-api', page: safeReturnPath(raw._cms_page, ''), ip: requestClientIp(req), origin: siteOrigin(req) }));
        res.status(result.created ? 201 : 200).json({ ok: true, id: result.lead.id, listId: list.id, listSlug: list.slug });
    });
    /** A lead body without the visitor's own id, times and form id; signup and marketing-accept times are `at`. */
    function serverStampedLead(raw, at) {
        // eslint-disable-next-line no-unused-vars
        const { id, createdAt, updatedAt, signupAt, marketingAcceptAt, termsAcceptedAt, formId, _ts, _cms_page, ...rest } = raw;
        return { ...rest, signupAt: at, marketingAcceptAt: at };
    }
    function acceptsMarketing(value) {
        return value === true || value === 'true' || value === '1';
    }
    router.delete('/leads/:id', adminAuth, (req, res) => {
        const result = store.deleteLead(req.params.id);
        if (!result.ok) {
            res.status(404).json({ message: result.error });
            return;
        }
        res.json({ ok: true });
    });
    router.get('/lists', adminAuth, (_req, res) => {
        store.ensureDefaultList();
        const lists = store.getAllLists().map((list) => ({
            ...list,
            count: store.queryLeads({ listId: list.id }).length,
            /** Step 3 forms that feed this list. */
            forms: siteSeed.forms
                .filter((form) => form.destination.type === 'list' && resolveListForForm(form)?.id === list.id)
                .map((form) => ({ id: form.id, label: form.label, purpose: form.purpose, pages: form.pages })),
        }));
        res.json(lists);
    });
    /** Step 3 site structure and bound frontend forms. */
    router.get('/site', adminAuth, (_req, res) => {
        res.json(publicSiteSeed());
    });
    router.get('/pages', adminAuth, (_req, res) => {
        res.json(siteSeed.pages);
    });
    router.get('/content-pages', adminAuth, (_req, res) => {
        res.json({
            pages: siteSeed.pages,
            content: contentCoverage(siteSeed, resolvedPublicPath),
        });
    });
    // The About page of the settings: versions and the state of the event outbox, no secrets.
    router.get('/admin/about', adminAuth, (_req, res) => {
        let outbox = { subscribers: [] };
        try {
            const cursors = events.readCursors();
            outbox = {
                subscribers: Object.entries(cursors?.subscribers || {}).map(([name, row]) => ({ name, delivered: Number(row?.delivered) || 0, parked: Array.isArray(row?.parked) ? row.parked.length : 0, failing: Boolean(row?.failing) })),
            };
        }
        catch { /* the page shows no subscribers */ }
        res.json({ packageVersion: PACKAGE_VERSION, packageBuild: PACKAGE_BUILD, contractVersion: cmsCapabilities().contractVersion, outbox });
    });
    router.get('/capabilities', adminAuth, (_req, res) => {
        res.json(cmsCapabilities());
    });
    // Public deploy check: versions, seed hash, key fingerprint and shop state, never a secret (server/health.js).
    mountHealth(router, {
        packageVersion: PACKAGE_VERSION,
        packageBuild: PACKAGE_BUILD,
        siteKey,
        hubUrl,
        // A server.js that mounts the CMS itself does not say where the address came from: read it from env and file.
        hubSource: hubSource || inferHubSource({ hubUrl, root: siteSeedInput && typeof siteSeedInput === 'object' ? '' : (typeof siteSeedPath === 'string' && siteSeedPath ? dirname(resolve(siteSeedPath)) : dirname(resolveSiteSeedFile({ siteSeedPath }) || '')) }),
        seed: () => siteSeed,
        // The hash of the bytes this seed was loaded from at start, never of a file changed on disk since.
        seedHash: loadedSiteSeedHash(siteSeed),
        // With a hub link only a hub answer counts (the cached one or the saved one, never a fallback), and health never
        // asks the hub for it. Without one the local config is the config, or the fallback config's shop flag, read
        // without fallbackConfig()'s switch side effects.
        // The mode file (shop-mode.js) decides when it exists.
        shopMode: () => {
            // What the guard enforces: the mode file, the kept section, or a v2 shop plan without a mode (closed).
            const resolved = shopMode.resolve();
            if (['file', 'section', 'default-closed'].includes(resolved.source))
                return resolved.mode;
            return healthShopMode({
                seed: siteSeed,
                hubConfig: hubConfig.linked ? hubConfig.current() : hubConfig.current() || { features: { ecommerce: unlinkedShopFlag() } },
            });
        },
        publicPath: resolvedPublicPath,
        dataPath: resolvedDataPath,
        shop,
    });
    router.get('/forms', adminAuth, (_req, res) => {
        res.json(publicSiteSeed().forms);
    });
    // A signed render time for the forms runtime's time trap; only while the engine is on.
    router.get('/forms/ts', (_req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        if (!emailState.active()) {
            res.status(404).json({ code: 'disabled' });
            return;
        }
        res.json({ ts: emailState.issueFormTs(clock()) });
    });
    router.get('/forms-runtime.js', (_req, res) => {
        const success = {};
        for (const form of siteSeed.forms)
            success[form.id] = successMessageFor(form, siteSeed.site.language);
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        // The privacy line under bound sign-up forms comes only while the email engine is on (server/email/privacy.js).
        const privacy = emailState.active() ? formsPrivacyConfig({ forms: siteSeed.forms, language: siteSeed.site.language, privacyUrl: emailState.privacyUrl() }) : null;
        res.send(formsRuntimeScript({ messages: { success, error: errorMessageFor(siteSeed.site.language) }, timeTrap: emailState.active(), privacy }));
    });
    router.get('/site-hydrator.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(siteHydratorScript());
    });
    router.get('/content-runtime.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.send(contentRuntimeScript());
    });
    const commerceRuntimeSource = commerceRuntimeScript({ routes: commerceRoutes(siteSeed), language: siteSeed.site.language });
    router.get('/commerce-runtime.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.send(commerceRuntimeSource);
    });
    router.get('/site-editor-runtime.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(siteEditorRuntimeScript());
    });
    router.get('/site-edits/public', (_req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ patches: siteEdits.readPublished().patches });
    });
    router.get('/site-edits', adminAuth, (_req, res) => {
        res.json(siteEdits.snapshot());
    });
    router.put('/site-edits/draft', adminAuth, (req, res) => {
        const next = siteEdits.writeDraft(req.body?.patches || []);
        res.json({ draft: next, ...siteEdits.snapshot() });
    });
    router.post('/site-edits/publish', adminAuth, (req, res) => {
        if (req.actor?.rank === 'writer') {
            res.status(403).json({ message: 'Writers cannot publish site edits.' });
            return;
        }
        const published = siteEdits.publish();
        res.json({ published, ...siteEdits.snapshot() });
    });
    router.get('/site-edits/scan', adminAuth, (req, res) => {
        const route = String(req.query.route || '/');
        const file = resolvePublicHtml(resolvedPublicPath, route);
        if (!file) {
            res.json({ route, slots: extractSlotMapFromHtml('') });
            return;
        }
        try {
            res.json({ route, slots: extractSlotMapFromHtml(readFileSync(file, 'utf8')) });
            return;
        }
        catch {
            res.json({ route, slots: extractSlotMapFromHtml('') });
            return;
        }
    });
    /** Public form post. JSON from the runtime, urlencoded when JS is off. */
    router.post('/forms/:id/submit', express.urlencoded({ extended: false, limit: '200kb' }), async (req, res) => {
        let form = siteSeed.forms.find((f) => f.id === String(req.params.id || ''));
        if (!form && isLocalCmsOpenRequest(req)) {
            form = localDevInboxForm(req.params.id || LOCAL_DEV_INBOX_FORM_ID);
        }
        const json = wantsJson(req);
        const body = req.body || {};
        const returnPath = safeReturnPath(body._cms_return || safeRefererPath(req.get('referer')), '/');
        const fail = (status, message) => {
            if (json) {
                res.status(status).json({ ok: false, message });
                return;
            }
            res.redirect(303, `${returnPath}${returnPath.includes('?') ? '&' : '?'}cms-form=error`);
            return;
        };
        if (!form)
            return fail(404, 'Unknown form.');
        if (looksLikeBot(body)) {
            /** Pretend success so bots learn nothing. */
            if (json) {
                res.json({ ok: true, message: successMessageFor(form, siteSeed.site.language) });
                return;
            }
            res.redirect(303, `${returnPath}?cms-form=ok&form=${encodeURIComponent(form.id)}`);
            return;
        }
        // The engine on: list sign-ups are limited per address, and a newsletter form on a site without the
        // newsletter feature is kept as an inbox message (and an owner notice), never as a list lead.
        const engineOn = emailState.active();
        let trap = null;
        let asInbox = false;
        if (engineOn && form.destination.type === 'list') {
            if (signupLimit(requestClientIp(req)))
                return fail(429, 'Too many attempts. Try again later.');
            trap = emailState.checkFormTs(body._ts);
            asInbox = form.purpose === 'newsletter' && !(await emailState.newsletterEffective());
        }
        const { mapped, extra } = applyFieldMap(body, form);
        const page = safeReturnPath(body._cms_page || body._cms_return, '');
        let stored;
        if (form.destination.type === 'list' && !asInbox) {
            if (!mapped.email)
                return fail(400, 'E-mail is required.');
            const list = resolveListForForm(form) || store.ensureDefaultList();
            const result = store.upsertLead({
                ...mapped,
                listId: list.id,
                source: form.label || form.id,
                formId: form.id,
                language: mapped.language || siteSeed.site.language,
                extra,
            });
            if (!result.ok)
                return fail(400, result.error || 'Could not save.');
            stored = { kind: 'lead', id: result.lead.id, listId: list.id };
            if (result.created)
                events.emit('lead.created', { lead: { id: result.lead.id, email: result.lead.email, listId: list.id }, form: { id: form.id, purpose: form.purpose, destination: form.destination.type } });
            if (engineOn && !(trap.present && (!trap.valid || trap.tooFast || trap.tooOld))) {
                // A form with a marketing box needs it ticked; an e-mail-only newsletter form is itself the request.
                const hasBox = Object.values(form.fieldMap || {}).includes('marketingAccept');
                emailState.track(emailState.signup({ email: result.lead.email, grade: 'form-label', form, page, ip: requestClientIp(req), origin: siteOrigin(req), consentGiven: hasBox ? mapped.marketingAccept === true : form.purpose === 'newsletter', strictDoi: !hasBox }));
            }
            if (form.notify)
                forwardToHub(form, mapped, extra, page).catch(() => { });
        }
        else {
            /** A consent or terms box on an inbox form is kept in extra, not dropped. */
            const inbox = consentFlagsToExtra(mapped, extra);
            const result = store.createSubmission({
                formId: form.id,
                formLabel: form.label,
                purpose: form.purpose,
                page,
                ...inbox.mapped,
                extra: inbox.extra,
            });
            if (!result.ok)
                return fail(400, result.error || 'Could not save.');
            stored = { kind: 'submission', id: result.submission.id };
            /** Inbox rows are also emailed through the hub's client-forms pipe. */
            forwardToHub(form, inbox.mapped, inbox.extra, page)
                .then((ok) => ok && store.updateSubmission(result.submission.id, { forwarded: true }))
                .catch(() => { });
        }
        events.emit('form.submitted', { formId: form.id, purpose: form.purpose, destination: form.destination.type, kind: stored.kind, id: stored.id, page });
        if (json) {
            res.status(201).json({ ok: true, ...stored, message: successMessageFor(form, siteSeed.site.language) });
            return;
        }
        res.redirect(303, `${returnPath}${returnPath.includes('?') ? '&' : '?'}cms-form=ok&form=${encodeURIComponent(form.id)}`);
        return;
    });
    router.get('/submissions', adminAuth, (req, res) => {
        const rows = store.querySubmissions({ formId: req.query.formId, unread: req.query.unread === 'true' });
        res.json(rows.map(publicSubmission));
    });
    router.put('/submissions/:id', adminAuth, (req, res) => {
        const result = store.updateSubmission(req.params.id, { read: req.body?.read === true });
        if (!result.ok) {
            res.status(404).json({ message: result.error });
            return;
        }
        res.json(publicSubmission(result.submission));
    });
    router.delete('/submissions/:id', adminAuth, (req, res) => {
        const result = store.deleteSubmission(req.params.id);
        if (!result.ok) {
            res.status(404).json({ message: result.error });
            return;
        }
        res.status(204).end();
    });
    router.post('/lists', adminAuth, (req, res) => {
        const result = store.createList(req.body || {});
        if (!result.ok) {
            res.status(400).json({ message: result.error });
            return;
        }
        res.status(201).json(result.list);
    });
    router.get('/email-templates', adminAuth, async (req, res) => {
        const config = req.cmsConfig || (await hubConfig.get());
        res.json({
            templates: emailTemplates.list({ seedAsoldi: shouldSeedAsoldiPresets(config) }),
            mergeFields: mergeFieldsMeta({ engine: emailState.active() }),
        });
    });
    /** A client never makes a system template: those fields come from the generator only. */
    function clientTemplateBody(body) {
        // eslint-disable-next-line no-unused-vars
        const { system, kind, version, edited, ...rest } = body && typeof body === 'object' ? body : {};
        return rest;
    }
    /** With the engine on: the quality gate on a template (server/email/render.js). Blocks a system template; others get the result as a hint. */
    async function templateCheck(template) {
        if (!emailState.active())
            return null;
        const ctx = await emailState.renderContext();
        return checkEmail(template.html, { kind: template.kind || 'campaign', identity: ctx.identity, design: ctx.design, subject: template.system ? template.subject : null, imageHosts: emailEngine.status().emailConfig?.imageHosts || null });
    }
    router.post('/email-templates', adminAuth, async (req, res) => {
        const body = clientTemplateBody(req.body);
        const existing = body.id ? emailTemplates.getById(String(body.id)) : null;
        // Posting over a system template goes through the same quality gate as PUT.
        if (existing?.system === true) {
            const check = await templateCheck({ ...existing, ...body, id: existing.id });
            if (check && !check.ok) {
                res.status(422).json({ message: 'The email did not pass the quality check', code: 'quality', errors: check.errors });
                return;
            }
        }
        const result = emailTemplates.save(body);
        if (!result.ok) {
            res.status(400).json({ message: result.error });
            return;
        }
        const check = await templateCheck(result.template);
        res.status(201).json({ template: result.template, ...(check ? { check } : {}) });
    });
    router.put('/email-templates/:id', adminAuth, async (req, res) => {
        const existing = emailTemplates.getById(req.params.id);
        if (!existing) {
            res.status(404).json({ message: 'Template not found' });
            return;
        }
        const next = { ...existing, ...clientTemplateBody(req.body), id: existing.id };
        const check = await templateCheck(next);
        // A failing system template is not saved: the reasons go back to the editor.
        if (check && !check.ok && existing.system === true) {
            res.status(422).json({ message: 'The email did not pass the quality check', code: 'quality', errors: check.errors });
            return;
        }
        const result = emailTemplates.save(next);
        if (!result.ok) {
            res.status(400).json({ message: result.error });
            return;
        }
        res.json({ template: result.template, ...(check ? { check } : {}) });
    });
    router.delete('/email-templates/:id', adminAuth, (req, res) => {
        const result = emailTemplates.delete(req.params.id);
        if (!result.ok) {
            res.status(result.code === 'system_template' ? 409 : 404).json({ message: result.error, ...(result.code ? { code: result.code } : {}) });
            return;
        }
        res.json({ ok: true });
    });
    router.post('/email-templates/import', adminAuth, (req, res) => {
        const result = emailTemplates.importHtml(clientTemplateBody(req.body));
        if (!result.ok) {
            res.status(400).json({ message: result.error });
            return;
        }
        res.status(201).json({ template: result.template });
    });
    router.get('/leads', adminAuth, (req, res) => {
        res.json(store.queryLeads(req.query || {}).map(publicLead));
    });
    function taxonomySlug(value) {
        const raw = Array.isArray(value) ? value[0] : value;
        const text = String(raw || '').trim();
        if (!text)
            return '';
        return slugify(text).slice(0, 40);
    }
    function taxonomyCounts(posts, key) {
        const counts = new Map();
        for (const post of posts) {
            for (const slug of Array.isArray(post?.[key]) ? post[key] : [])
                counts.set(slug, (counts.get(slug) || 0) + 1);
        }
        return [...counts].map(([slug, count]) => ({ slug, count }));
    }
    /** Public post JSON with links to departed network hosts turned into text. The stored post is not changed. */
    function guardPublicPost(post) {
        const view = publicPost(post);
        if (!view || !Array.isArray(view.blocks))
            return view;
        const departed = partnerLinks.departedHosts();
        if (!departed.length)
            return view;
        return {
            ...view,
            blocks: view.blocks.map((block) => {
                if (!block || typeof block !== 'object')
                    return block;
                const html = typeof block.html === 'string' ? guardNetworkLinks(block.html, departed) : undefined;
                const text = typeof block.text === 'string' ? guardNetworkLinks(block.text, departed) : undefined;
                if (html === block.html && text === block.text)
                    return block;
                return { ...block, ...(html !== undefined ? { html } : {}), ...(text !== undefined ? { text } : {}) };
            }),
        };
    }
    router.get('/posts', async (req, res) => {
        const config = await hubConfig.get();
        const posts = store.getAllPosts().filter((post) => isPostPublic(post));
        if (!config.features.blog && !posts.length) {
            res.status(404).json({ message: 'Blog is not enabled' });
            return;
        }
        const category = taxonomySlug(req.query.category);
        const tag = taxonomySlug(req.query.tag);
        const filtered = posts.filter((post) => (!category || (post.categories || []).includes(category))
            && (!tag || (post.tags || []).includes(tag)));
        res.json(filtered.map(guardPublicPost));
    });
    router.get('/posts/taxonomy', (_req, res) => {
        const posts = store.getAllPosts().filter((post) => isPostPublic(post));
        res.json({
            categories: taxonomyCounts(posts, 'categories'),
            tags: taxonomyCounts(posts, 'tags'),
        });
    });
    router.get('/posts/:slug', async (req, res) => {
        const config = await hubConfig.get();
        if (!config.features.blog) {
            res.status(404).json({ message: 'Blog is not enabled' });
            return;
        }
        const post = store.getPostBySlug(req.params.slug);
        const preview = Array.isArray(req.query.preview) ? req.query.preview[0] : req.query.preview;
        if (preview !== undefined && String(preview) !== '') {
            const verdict = verifyPreviewToken({ secret: adminSecret, token: String(preview), now: clock() });
            if (!verdict.ok || !post || verdict.postId !== post.id) {
                res.status(404).json({ message: 'Post not found' });
                return;
            }
            res.set('Cache-Control', 'no-store');
            res.set('X-Robots-Tag', 'noindex, nofollow');
            res.json(guardPublicPost(post));
            return;
        }
        if (!post || !isPostPublic(post)) {
            res.status(404).json({ message: 'Post not found' });
            return;
        }
        res.json(guardPublicPost(post));
    });
    function postById(res, id) {
        const post = store.getPostById(id);
        if (!post) {
            res.status(404).json({ message: 'Post not found' });
            return null;
        }
        return post;
    }
    /** A failed post write: 404, 422 with the listed terms when the claims check refused it, else 400. */
    function postFailure(res, result) {
        const status = result.error === 'Post not found' ? 404 : result.code ? 422 : 400;
        res.status(status).json({ message: result.error, ...(result.code ? { code: result.code, terms: result.terms || [] } : {}) });
    }
    function savePostPatch(res, id, patch, actor, meta = {}) {
        const saved = store.updatePost(id, patch, actor, meta);
        if (!saved.ok) {
            postFailure(res, saved);
            return;
        }
        res.json(saved.post);
    }
    /**
     * A pulled post is published: the hub is told with the same hash. The owed flag is written before any hub call,
     * and the hub call is not awaited, so a slow or unreachable hub never delays the answer. A failed ack is sent on the next tick.
     */
    function notePublishedPull(post, previous) {
        try {
            if (post?.status === 'published' && post.auto?.itemId) {
                blogPull.notifyPublished(post, previous).catch(() => {
                    /* the post is published; the next tick sends the owed ack */
                });
            }
        }
        catch {
            /* the post is published; the next tick sends the owed ack */
        }
    }
    router.get('/admin/posts', blogAuth, (_req, res) => {
        res.json(store.getAllPosts());
    });
    router.post('/admin/posts', blogAuth, (req, res) => {
        const body = { ...(req.body || {}) };
        // The pull marker is written by the pull itself. A request cannot set it.
        delete body.auto;
        const result = store.createPost(body, req.actor);
        if (!result.ok) {
            postFailure(res, result);
            return;
        }
        res.status(201).json(result.post);
    });
    router.put('/admin/posts/:id', blogAuth, (req, res) => {
        const body = { ...(req.body || {}) };
        delete body.revisions;
        delete body.approval;
        delete body.auto;
        // A writer cannot move a post that is waiting for approval to any other state. Approve and reject do that.
        if (req.actor?.rank === 'writer' && body.status !== undefined) {
            const current = store.getPostById(req.params.id);
            const nextStatus = String(body.status).trim().toLowerCase();
            if (current?.status === 'pending' && nextStatus !== 'pending') {
                res.status(403).json({ message: 'Forbidden' });
                return;
            }
        }
        const current = store.getPostById(req.params.id);
        const result = store.updatePost(req.params.id, body, req.actor);
        if (!result.ok) {
            postFailure(res, result);
            return;
        }
        notePublishedPull(result.post, current);
        res.json(result.post);
    });
    router.delete('/admin/posts/:id', blogAuth, (req, res) => {
        const result = store.deletePost(req.params.id);
        if (!result.ok) {
            res.status(404).json({ message: result.error });
            return;
        }
        res.json({ ok: true });
    });
    router.post('/admin/posts/:id/preview-link', blogAuth, (req, res) => {
        const post = postById(res, req.params.id);
        if (!post)
            return;
        const expiresAtMs = clock() + Math.round(previewLifetimeHours(req.body?.hours) * 60 * 60 * 1000);
        const token = signPreviewToken({ secret: adminSecret, postId: post.id, expiresAt: expiresAtMs });
        res.json({
            token,
            url: `/posts/${post.slug}?preview=${token}`,
            expiresAt: new Date(expiresAtMs).toISOString(),
        });
    });
    router.post('/admin/posts/:id/submit', blogAuth, (req, res) => {
        const post = postById(res, req.params.id);
        if (!post)
            return;
        const result = submitForApproval(post, { now: new Date(clock()), by: req.actor?.userId || req.actor?.id || '' });
        if (!result.ok) {
            res.status(409).json({ message: result.error });
            return;
        }
        savePostPatch(res, post.id, { status: result.post.status, approval: result.post.approval }, req.actor);
    });
    router.post('/admin/posts/:id/approve', adminAuth, (req, res) => {
        const post = postById(res, req.params.id);
        if (!post)
            return;
        // On a regulated site only the owner's own login approves, and the wording is checked again.
        if (regulated.policy().active && !isConfirmingOwner(req)) {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        const result = approve(post, { now: new Date(clock()), by: req.actor?.userId || req.actor?.id || '' });
        if (!result.ok) {
            res.status(409).json({ message: result.error });
            return;
        }
        const patch = { status: result.post.status, approval: result.post.approval };
        if (result.post.status === 'published')
            patch.publishedAt = result.post.publishedAt;
        const saved = store.updatePost(post.id, patch, req.actor, { approved: true });
        if (!saved.ok) {
            postFailure(res, saved);
            return;
        }
        notePublishedPull(saved.post, post);
        res.json(saved.post);
        if (regulated.policy().active)
            regulated.compliance.logEvent('post-approved', { postId: post.id, by: String(req.actor?.name || req.actor?.username || '') });
    });
    router.post('/admin/posts/:id/reject', adminAuth, (req, res) => {
        const post = postById(res, req.params.id);
        if (!post)
            return;
        const result = reject(post, { now: new Date(clock()), by: req.actor?.userId || req.actor?.id || '', note: req.body?.note });
        if (!result.ok) {
            res.status(409).json({ message: result.error });
            return;
        }
        savePostPatch(res, post.id, { status: result.post.status, approval: result.post.approval }, req.actor);
    });
    router.get('/admin/posts/:id/revisions', blogAuth, (req, res) => {
        const post = postById(res, req.params.id);
        if (!post)
            return;
        res.json((post.revisions || []).map((row) => ({
            n: row.n,
            savedAt: row.savedAt,
            savedBy: row.savedBy,
            title: row.title,
            status: row.status,
        })));
    });
    router.post('/admin/posts/:id/revisions/:n/restore', blogAuth, (req, res) => {
        const current = postById(res, req.params.id);
        if (!current)
            return;
        const n = Number(req.params.n);
        const revision = (current.revisions || []).find((row) => row.n === n);
        if (!revision) {
            res.status(404).json({ message: 'Revision not found' });
            return;
        }
        if (req.actor?.rank === 'writer' && current.status === 'pending' && revision.status !== 'pending') {
            res.status(403).json({ message: 'Forbidden' });
            return;
        }
        const result = store.restorePostRevision(current.id, n, req.actor);
        if (!result.ok) {
            if (result.code)
                postFailure(res, result);
            else
                res.status(404).json({ message: result.error });
            return;
        }
        notePublishedPull(result.post, current);
        res.json(result.post);
    });
    mountBlogQueueAdmin(router, { auth: blogAuth, pull: () => blogPull });
    router.get('/analytics', adminAuth, async (req, res) => {
        const config = req.cmsConfig || (await hubConfig.get());
        const settings = store.getAnalytics({
            domain: config.domain || '',
            measurementId: process.env.GA4_MEASUREMENT_ID || '',
            propertyId: process.env.GA4_PROPERTY_ID || '',
        });
        res.json({
            ...settings,
            analyticsLevel: config.analyticsLevel || (config.features?.ecommerce ? 'advanced' : config.features?.analytics ? 'basic' : 'none'),
            snippet: publicAnalyticsSnippet(settings),
            dnsRecord: `${settings.dnsTxtName}.${settings.domain || '<domain>'} TXT ${settings.dnsTxtValue}`,
        });
    });
    router.put('/analytics', adminAuth, attachCmsConfig, async (req, res) => {
        const config = req.cmsConfig || (await hubConfig.get());
        const settings = store.writeAnalytics(req.body || {}, {
            domain: req.body?.domain || config.domain || '',
        });
        res.json(settings);
    });
    router.post('/analytics/verify', adminAuth, attachCmsConfig, async (req, res) => {
        const config = req.cmsConfig || (await hubConfig.get());
        const current = store.getAnalytics({ domain: config.domain || '' });
        const verified = await verifyAnalyticsDns(current);
        store.writeAnalytics(verified);
        res.json(verified);
    });
    router.get('/analytics/public', async (_req, res) => {
        const settings = store.getAnalytics();
        res.json(publicAnalyticsSnippet(settings));
    });
    router.get('/analytics/collect.js', async (req, res) => {
        const config = req.cmsConfig || (await hubConfig.get());
        const ctaPath = normalizeAnalyticsPath(config?.analyticsGoals?.ctaPath || config?.analyticsGoals?.mainCtaUrl || '');
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=120');
        res.send(analyticsTrackerScript({ ctaPath }));
    });
    router.get('/consent-embeds.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.send(embedRuntimeScript());
    });
    router.get('/consent-runtime.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.send(consentRuntimeScript());
    });
    router.post('/consent', (req, res) => {
        const body = req.body || {};
        const version = Number.isInteger(body.version) && body.version > 0 && body.version < 1000000 ? body.version : 1;
        const current = readConsent(req);
        const next = { v: version, analytics: body.analytics === true, marketing: body.marketing === true, embeds: current.embeds };
        const ok = setVisitorCookie(res, req, CONSENT_COOKIE, JSON.stringify(next), { category: 'necessary', maxAgeSec: CONSENT_MAX_AGE_SEC, httpOnly: false });
        if (ok && !next.analytics)
            clearTouch(res);
        res.json({ ok: Boolean(ok) });
    });
    router.post('/attribution', (req, res) => {
        rememberTouch(res, req, req.body || {});
        res.status(204).end();
    });
    router.post('/consent/embeds', (req, res) => {
        const host = String(req.body?.host || '').trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9.-]{0,98}$/.test(host))
            return res.status(400).json({ ok: false, code: 'bad_host' });
        const saved = saveConsent(res, req, { embedsAdd: [host] });
        res.json({ ok: Boolean(saved) });
    });
    router.post('/analytics/collect', (req, res) => {
        const incoming = Array.isArray(req.body?.events) ? req.body.events : Array.isArray(req.body) ? req.body : [];
        // The browser sends no ids and no user agent. The server makes the visitor and session keys and keeps a
        // device class; ids or a user agent in an old script's payload are replaced, never stored.
        const keys = visitorKeys.keysFor({ ip: requestClientIp(req), ua: req.get('user-agent') || '' });
        const events = incoming.slice(0, 40).filter((event) => event && typeof event === 'object').map((event) => {
            const { ua: _ua, visitorId: _visitor, sessionId: _session, at: _at, ...rest } = event;
            return { ...rest, visitorId: keys.visitorId, sessionId: keys.sessionId, device: keys.device, at: new Date(keys.at).toISOString() };
        });
        const accepted = analyticsEvents.append(events);
        // The hub reads a device class from its `ua` field, so the class goes there; no user agent leaves this server.
        forwardTrafficToHub(events.map((event) => ({ ...event, ua: event.device || '' })));
        res.json({ ok: true, accepted });
    });
    router.get('/analytics/overview', adminAuth, attachCmsConfig, async (req, res) => {
        const config = req.cmsConfig || (await hubConfig.get());
        const level = config.analyticsLevel || (config.features?.ecommerce ? 'advanced' : config.features?.analytics ? 'basic' : 'none');
        if (level === 'none' && !config.features?.analytics) {
            res.status(403).json({ message: 'Analytics is not enabled for this plan.' });
            return;
        }
        const window = analyticsRangeFromPreset(req.query.range || '30d', req.query.from, req.query.to);
        const events = analyticsEvents.read(window.from.getTime(), window.to.getTime());
        const traffic = summarizeTrafficEvents(events, window);
        const hub = await fetchHubAnalytics({
            range: String(req.query.range || '30d'),
            from: String(req.query.from || ''),
            to: String(req.query.to || ''),
            refresh: String(req.query.refresh || ''),
        });
        const goals = hub?.goals || config.analyticsGoals || {};
        const cta = summarizeCta(events, goals.ctaPath || goals.mainCtaUrl, {
            from: window.from,
            to: window.to,
            visits: traffic.visits,
        });
        let ecommerce = null;
        if (level === 'advanced' || config.features?.ecommerce) {
            const orders = filterOrders(store.getAllOrders().filter((o) => !o.test), {
                range: 'custom',
                from: window.from.toISOString(),
                to: window.to.toISOString(),
            });
            const shop = summarizeShopifyCommerce(orders, traffic.visits);
            const funnel = summarizeEcommerceFunnel(events, orders, window);
            ecommerce = {
                ...shop,
                funnel: funnel.stages,
                abandonment: funnel.abandonment,
            };
            forwardCommerceToHub({
                ...shop,
                funnel: funnel.stages,
                abandonment: funnel.abandonment,
                range: { preset: window.preset, from: window.from.toISOString(), to: window.to.toISOString() },
            });
        }
        res.json({
            access: { level, ecommerce: Boolean(ecommerce) },
            range: { preset: window.preset, from: window.from.toISOString(), to: window.to.toISOString() },
            traffic: hub?.traffic?.visits ? hub.traffic : traffic,
            localTraffic: traffic,
            cta,
            goals: { ...goals, label: goals.mainCtaText || goals.label || '' },
            maps: hub?.maps || null,
            gbp: hub?.gbp || null,
            subject: hub?.subject || null,
            // Missing or blank stays null, so a hub with no seo block leaves the other fields as they are.
            seo: publicSeoBlock(hub?.seo),
            ecommerce,
            settings: store.getAnalytics({ domain: config.domain || '' }),
        });
    });
    // The shop mode (shop-mode.js): a shop that is not in `sell` mode takes no cart additions and no orders.
    // It matches as the storefront's router.post handlers do (any letter case, an optional trailing slash), and it is
    // middleware, not a second route: the CMS router keeps one route per method and path, and OPTIONS answers as before.
    const SHOP_MODE_PATHS = /^\/(?:cart\/add|checkout)\/?$/i;
    router.use((req, res, next) => {
        if (req.method !== 'POST' || !SHOP_MODE_PATHS.test(req.path))
            return next();
        const { mode } = shopMode.resolve();
        if (modeSells(mode))
            return next();
        const message = { closed: 'Nettbutikken er ikke åpen ennå.', display: 'Nettbutikken viser bare produktene akkurat nå.' }[mode] || 'Nettbutikken er ikke i bruk.';
        res.setHeader('Cache-Control', 'no-store');
        return wantsJson(req) ? res.status(409).json({ code: `shop-${mode}`, mode, message }) : res.status(409).type('html').send(`<!doctype html><meta charset="utf-8"><title>${message}</title><p>${message}</p>`);
    });
    mountPayments(router, shop, { adminAuth, ownerAuth: allow(), siteOrigin });
    // Only a version 2 seed with a route table: the old checkout, product and cart addresses go to the localized
    // routes (server/routes-map.js). Without one nothing is registered here and the storefront answers as before.
    // It is middleware, not a second route, so the router keeps one route per method and path; it matches as the
    // storefront's GET routes do (GET and HEAD, an optional trailing slash), except that the redirect itself is case sensitive: a request in another letter case goes on to the old page.
    const siteRoutes = resolveRoutes(siteSeed);
    if (siteRoutes) {
        const ALIAS_PATHS = /^\/(?:checkout|cart|shop\/product\/[^/]+)\/?$/i;
        router.use((req, res, next) => {
            if ((req.method !== 'GET' && req.method !== 'HEAD') || !ALIAS_PATHS.test(req.path))
                return next();
            const url = new URL(req.originalUrl, 'http://site.invalid');
            const hit = aliasRedirect({ pathname: url.pathname, search: url.search }, siteRoutes);
            if (hit)
                return res.redirect(hit.status, hit.location);
            return next();
        });
    }
    // Preorder stays buyable on an upgraded shop. The notify form and its endpoint also need back-in-stock mail, which the migration pins off.
    const waitlistOn = () => {
        const config = hubConfig.peek() || configFallback();
        return featureStore.isEffective(config, 'shop.preorder') === true && featureStore.isEffective(config, 'email.automations.backInStock') === true;
    };
    const storefront = mountStorefront(router, shop, {
        siteOrigin, emailState, seed: siteSeed, publicPath: resolvedPublicPath, siteEdits, shopMode,
        waitlistFeatureOn: () => waitlistOn(),
    });
    mountAccount(router, shop, shopOps, { siteOrigin, privateDir, storefront });
    registerReviewRoutes(router, { shop, storefront, placeId: () => siteSettingsStore.read()?.reviews?.googlePlaceId || '' });
    registerComplianceRoutes(router, { adminAuth, regulated, store });
    registerGoogleReviewsRoute(router, {
        adminAuth,
        google: createGoogleReviews({ hubUrl, siteKey, hubFetch, placeId: () => siteSettingsStore.read()?.reviews?.googlePlaceId || '' }),
    });
    router.get('/feeds/google-products.xml', createGoogleFeedRoute({
        siteSeed,
        siteSeedPath,
        store,
        getSettings: () => shop.db.getSettings(),
        shopMode,
        featureOn: () => featureStore.isEffective(hubConfig.peek() || configFallback(), 'seo.productFeed'),
        clock,
    }));
    registerWaitlistRoute(router, {
        dataPath: resolvedDataPath,
        getProducts: () => store.getAllProducts(),
        shopMode,
        featureOn: () => waitlistOn(),
        clock,
    });
    mountShopAdmin(router, shop, shopOps, {
        adminAuth,
        ownerAuth: allow(),
        privateDir,
        // A section the owner saves is never overwritten by a later settings spec (unless it forces it).
        onSettingsSaved: (before, after, patch) => settingsSpec.stampEdited(changedShopSections(before, after, patch)),
        settingsLock: (fn) => settingsSpec.locked(fn),
        shopMode,
        productGate: (product) => regulated.productGate(product),
        onModeSaved: () => settingsSpec.stampEdited('shop.mode'),
        // The highest mode the feature tree allows (features.js shopModeCap): a plan without checkout cannot open the shop.
        modeCap: () => shopModeCap(featureStore.resolve(hubConfig.current() || configFallback()).resolved),
    });
    mountEmailRoutes(router, { engine: emailEngine, dataPath: resolvedDataPath, adminAuth, ownerAuth: allow(), settingsSpec, clock, emailState, templates: emailTemplates, store, shop, siteOrigin, testClock: testMode || String(process.env.CMS_EMAIL_TEST_CLOCK || '').trim() === '1', recovery: emailRecovery, attribution: emailAttribution, automations: emailAutomations, featureCheck: (key) => featureGuard.check(key, { record: false }), getSeed: () => siteSeed });
    /** The personal-data registry (server/privacy/registry.js): one export and one erase over every store. */
    const privacy = createPrivacyRegistry({ dataPath: resolvedDataPath, clock });
    privacyHeartbeat = () => privacy.retentionHeartbeat();
    registerBuiltInStores(privacy, { store, shop, events, emailEngine, analyticsEvents, clock });
    const apiV1 = mountApiV1(router, {
        dataPath: resolvedDataPath,
        clock,
        store,
        shop,
        ownerAuth: allow(),
        featureOn: () => featureStore.isEffective(hubConfig.peek() || configFallback(), 'integrations.apiKeys') === true,
        privacy,
    });
    const supportAudit = (entry) => {
        try {
            sso.audit(entry);
        }
        catch (error) {
            console.warn(`[cms] A personal-data action by Asoldi support could not be written to the sign-in audit log (${error?.code || 'error'}).`);
        }
    };
    mountExportRoutes(router, { ownerAuth: allow(), store, shop, clock });
    mountPrivacyRoutes(router, {
        registry: privacy,
        ownerAuth: allow(),
        supportAudit,
        accessLog: privacy.accessLog,
    });
    mountCustomerPrivacyRoutes(router, {
        shop,
        registry: privacy,
        adminAuth,
        ownerAuth: allow(),
        supportAudit,
    });
    /** The generated legal pages (server/legal): terms, privacy and cookies from the site's own data. */
    const legalEffective = async () => {
        let config = hubConfig.peek();
        if (!config) {
            try { config = await hubConfig.get(); } catch { config = hubConfig.peek() || {}; }
        }
        return featureStore.resolve(config || {}).resolved.effective;
    };
    const legalRoutes = siteRoutes || defaultRoutes(siteSeed?.site?.language);
    const legal = createLegalPages({
        dataPath: resolvedDataPath,
        clock,
        clauseSource: createClauseSource({ dataPath: resolvedDataPath, hubUrl, siteKey, fetchImpl: hubFetch, clock }),
        sources: {
            language: () => siteSeed?.site?.language || 'nb',
            siteName: async () => (await hubConfig.get().catch(() => hubConfig.peek() || {})).name || siteSeed.name || '',
            shopSettings: () => shop.db.getSettings(),
            shopMode: () => shopMode.resolve().mode,
            effective: legalEffective,
            providers: async () => (await shop.readyProviders()).map((row) => (typeof row === 'string' ? row : row?.id)).filter(Boolean),
            sections: () => siteSettingsStore.read(),
            retention: () => privacy.list(),
            visitStatistics: async () => (await legalEffective()).has('analytics'),
            enabled: async () => (await legalEffective()).has('site.legalPages'),
            emailActive: () => emailState.active(),
            emailParts: async () => {
                const ctx = await emailState.renderContext();
                const effective = await legalEffective();
                return {
                    newsletter: await emailState.newsletterEffective(),
                    cartReminders: Boolean(ctx.shopSettings?.checkout?.reminderConsent) && ctx.emailSettings.recovery?.enabled !== false,
                    reviewRequests: ctx.emailSettings.reviewRequest?.enabled !== false && effective.has('email.automations.reviewRequest'),
                };
            },
            embeds: () => false,
            links: () => Object.fromEntries(Object.entries(KIND_ROUTE_KEYS).map(([kind, key]) => [kind, buildRoutePath(key, {}, legalRoutes)])),
            // The default path of each legal page: where a seed page of another kind can sit when it took
            // the legal route (the route is then dropped), so its template file still counts as kept.
            defaultLinks: () => Object.fromEntries(Object.entries(KIND_ROUTE_KEYS).map(([kind, key]) => [kind, buildRoutePath(key, {}, defaultRoutes(siteSeed?.site?.language))])),
            // The same files the page router serves before the generated page: an .html page or index, or a file at the path itself.
            publicHtml: (urlPath) => resolvePublicHtml(resolvedPublicPath, urlPath) || exactFileAt(resolvedPublicPath, urlPath),
        },
    });
    mountLegalRoutes(router, { legal, adminAuth, ownerAuth: allow(), siteSettings: siteSettingsStore, settingsSpec, clock });
    storefront.setLegalHandler(async (req, res, next, routeKey) => {
        const kind = Object.keys(KIND_ROUTE_KEYS).find((k) => KIND_ROUTE_KEYS[k] === routeKey);
        const page = kind ? await legal.article(kind) : { status: 'unknown' };
        if (page.status !== 'ok') return next();
        return storefront.renderBodyPage(req, res, { title: page.title, body: page.html, kind: 'legal' });
    });
    async function featureOn(key) {
        let config = hubConfig.peek();
        if (!config) {
            try {
                config = await hubConfig.get();
            }
            catch {
                config = hubConfig.peek() || {};
            }
        }
        return featureStore.isEffective(config || {}, key);
    }
    const changeRequests = createChangeRequests({
        dataPath: resolvedDataPath,
        hubUrl,
        siteKey,
        fetchImpl: hubCredential.hubFetch,
        clock,
        enabled: () => featureOn('changeRequests'),
    });
    const wizards = createWizards({
        dataPath: resolvedDataPath,
        store,
        events,
        enabled: () => featureOn('forms.wizard'),
    });
    mountChangeRequestRoutes(router, changeRequests, { adminAuth });
    mountWizardRoutes(router, wizards, { adminAuth });
    // Pulls posts only when the cached site config, the feature and an enrolled credential all say so.
    // On a site with no hub, peek() builds the fallback config, and that build flips the public analytics switch.
    const blogQueueConfig = () => (hubConfig.linked ? hubConfig.peek() : hubConfig.current());
    const blogPull = createBlogQueuePull({
        hubUrl,
        siteKey,
        store,
        fetchImpl: hubFetch,
        clock,
        queueEnabled: () => blogQueueEnabled(blogQueueConfig()),
        featureOn: () => {
            try {
                return featureStore.isEffective(blogQueueConfig() || {}, 'blog.autoPosts') === true;
            }
            catch {
                return false;
            }
        },
        enrolled: () => hubCredential.enrolledHere() === true,
        knownRoutes: () => knownRoutesFor(siteSeed, store),
    });
    // Timed work (scheduler.js): heartbeat, backup prune, event delivery and compaction, the block log, the seed's
    // settings, local posts, the post pull, and the change-request outbox.
    scheduler.register({ id: 'heartbeat', everyMs: HEARTBEAT_EVERY_MS }, () => sendHeartbeat(), { atBoot: true });
    apiV1.registerJobs(scheduler);
    scheduler.register({ id: 'blog.queuePull', everyMs: SIX_HOURS_MS }, () => blogPull.run(), { atBoot: true, when: () => blogPull.serves() });
    scheduler.register({ id: 'changeRequests.outbox', everyMs: 60 * 1000 }, () => changeRequests.flush(), { when: () => changeRequests.pending() });
    scheduler.register({ id: 'backups.prune', everyMs: 24 * 60 * 60 * 1000 }, ({ now }) => {
        pruneBackupsUnderLock(resolvedDataPath, { now });
    });
    // Delivery runs only while a durable subscriber exists, so a site without one writes nothing every minute.
    scheduler.register({ id: 'events.dispatch', everyMs: 60 * 1000 }, () => events.dispatch(), { when: () => events.hasDurable() });
    scheduler.register({ id: 'events.compact', at: '03:30', tz: 'Europe/Oslo' }, async () => {
        while (events.running())
            await events.running().catch(() => { });
        events.compact();
    });
    scheduler.register({ id: 'features.blocks.prune', at: '03:40', tz: 'Europe/Oslo' }, ({ now }) => {
        featureBlocks.prune({ now });
    });
    scheduler.register({ id: 'settings.seed', everyMs: 5 * 60 * 1000 }, () => {
        applySeedSetup();
    });
    // Each personal-data store's own retention rule (server/privacy/stores.js).
    scheduler.register({ id: 'privacy.retention', at: '04:10', tz: 'Europe/Oslo' }, ({ now }) => privacy.applyRetention(now));
    // Due scheduled posts. A site with none does nothing and writes nothing.
    scheduler.register({ id: 'posts.publishDue', everyMs: 60 * 1000 }, () => store.publishDuePosts(new Date(clock())));
    // Regulated shops: a public product without a valid sign-off goes back to draft. A site that is not regulated does nothing.
    scheduler.register({ id: 'compliance.reconcile', everyMs: 60 * 1000 }, () => regulated.reconcileProducts());
    if (localBlogEnabled(process.env)) {
        // Automatic local posts run only while blog.autoPosts is an effective feature of this site. A site whose plan
        // does not include it says so once per start, naming the key.
        let toldFeatureOff = false;
        let toldPull = false;
        scheduler.register({ id: 'blog.autoPosts', everyMs: SIX_HOURS_MS }, async () => {
            const result = await runLocalBlogOnce({
                store,
                dataPath: resolvedDataPath,
                hubUrl,
                siteKey,
                env: process.env,
                featureOn: async () => (await featureGuard.check('blog.autoPosts', { record: false })).effective,
                pullServes: () => blogQueueEnabled(blogQueueConfig()),
            });
            if (result?.skipped === 'queue-pull' && !toldPull) {
                toldPull = true;
                console.log(`[local-blog] ${siteKey} skipped: this site pulls its posts from the hub, so the local writer stays off.`);
            }
            else if (result?.skipped === 'feature-off' && !toldFeatureOff) {
                toldFeatureOff = true;
                console.log(`[local-blog] ${siteKey} skipped: the feature blog.autoPosts is not on for this site, so no automatic posts are written.`);
            }
            else if (result?.skipped && !['not-due', 'feature-off', 'queue-pull', 'legacy-off'].includes(result.skipped))
                console.log(`[local-blog] ${siteKey} skipped: ${result.skipped}`);
        });
    }
    const partnerLinks = createPartnerLinks({
        dataPath: resolvedDataPath,
        hubUrl,
        siteKey,
        fetchImpl: hubFetch,
        clock,
        // current() and peek() on a linked site never build the fallback config. That fallback
        // sets the public analytics flag, and the scheduler asks this on a request, so an
        // unlinked site must not go through it.
        peekConfig: () => hubConfig.current() || (hubConfig.linked ? hubConfig.peek() : null),
        getConfig: () => hubConfig.get(),
        featureOn: (config) => featureStore.isEffective(config || {}, 'seo.linkNetwork'),
    });
    // Pulled while the site config allows it. When the switch turns off, one run records that and does not call the hub.
    scheduler.register({ id: 'seo.linkNetwork', everyMs: PARTNER_LINKS_EVERY_MS }, () => partnerLinks.pull(), { when: () => partnerLinks.scheduled() });
    scheduler.start({ bootDelayMs });
    // For tests and diagnostics; not part of the HTTP API.
    Object.defineProperty(router, 'cms', { value: Object.freeze({ hubConfig, events, scheduler, featureStore, featureGuard, featureBlocks, settingsSpec, sendHeartbeat, emailEngine, emailState, emailRecovery, emailAutomations, legal, shop, privacy, customerAccess: privacy.accessLog, shopMode, storefront, store, siteEdits, dataPath: resolvedDataPath, changeRequests, wizards, blogQueue: blogPull, partnerLinks, socialProfiles: () => (featureStore.isEffective(hubConfig.peek() || configFallback(), 'social.profiles') ? socialSettings.published() : {}) }) });
    return router;
}
