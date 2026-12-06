/**
 * Google reviews for the admin Google tab: live from the Asoldi hub, never kept.
 *
 *   GET /admin/reviews/google
 *     200 { live: true, mode, rating, count, url, reviews: [{ rating, text, author, publishedAt }] }
 *     200 { live: false, reason, url }   the tab shows the place link only
 *
 * Google's terms do not allow review text to be kept. So this module has no cache, no file, no store and no
 * log line that carries a review: the hub's answer is shaped and passed on, `Cache-Control: no-store` is
 * set, and a failed call is reported by its class only. When the hub route is off, not yet deployed, too busy
 * (it allows 300 calls a day per site) or the site is not linked, the answer is the place link, as before.
 */
import { googleReviewUrl } from './reviews.js';

export const GOOGLE_REVIEWS_HUB_PATH = '/api/hub/google/reviews';
const TIMEOUT_MS = 8000;
const MAX_REVIEWS = 5;

const cut = (value, max) => String(value ?? '').slice(0, max);

/** The tab's shape from the hub's answer. Unknown fields are dropped. Returns null when the answer is not a live one. */
export function shapeLive(body) {
    if (!body || body.ok !== true || body.live !== true)
        return null;
    const rating = Number(body.rating);
    const count = Number(body.count);
    const url = String(body.url || '');
    return {
        live: true,
        mode: body.mode === 'auto' ? 'auto' : 'shadow',
        rating: Number.isFinite(rating) ? rating : null,
        count: Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0,
        url: /^https:\/\//.test(url) ? cut(url, 500) : '',
        reviews: (Array.isArray(body.reviews) ? body.reviews : []).slice(0, MAX_REVIEWS).map((row) => ({
            rating: Math.min(5, Math.max(0, Math.round(Number(row?.rating) || 0))),
            text: cut(row?.text, 2000),
            author: cut(row?.author, 120),
            publishedAt: cut(row?.publishedAt, 40),
        })),
    };
}

/**
 * @param {{hubUrl: string, siteKey: string, hubFetch?: Function, placeId?: () => string}} options
 */
export function createGoogleReviews({ hubUrl, siteKey, hubFetch = (...a) => globalThis.fetch(...a), placeId = () => '' }) {
    const base = String(hubUrl || '').trim().replace(/\/+$/, '');
    const link = () => googleReviewUrl(placeId()) || '';
    const degraded = (reason) => ({ live: false, reason, url: link() });
    /** One live read. Nothing of the answer is kept after it returns. */
    async function load() {
        if (!base || !siteKey)
            return degraded('not_linked');
        let res;
        try {
            res = await hubFetch(`${base}${GOOGLE_REVIEWS_HUB_PATH}`, {
                method: 'GET',
                headers: { Accept: 'application/json', 'x-site-key': siteKey },
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
        }
        catch {
            return degraded('unavailable');
        }
        if (res.status === 404)
            return degraded('disabled');
        if (res.status === 429)
            return degraded('rate_limited');
        if (!res.ok)
            return degraded('unavailable');
        let body;
        try {
            body = await res.json();
        }
        catch {
            return degraded('unavailable');
        }
        const live = shapeLive(body);
        if (!live)
            return degraded(body?.ok === true && typeof body.reason === 'string' ? cut(body.reason, 40).replace(/[^a-z_]/g, '') || 'unavailable' : 'unavailable');
        return { ...live, url: live.url || link() };
    }
    return { load };
}

/** Admin route. The page is public to nobody: only a signed-in person reads Google text, and the answer is never cached. */
export function registerGoogleReviewsRoute(router, { adminAuth, google }) {
    router.get('/admin/reviews/google', adminAuth, async (_req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json(await google.load());
    });
}
