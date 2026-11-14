/**
 * GET /discount/:code puts a code on the cart and sends the visitor back.
 * The return path stays on this site. The caller passes the rate limiter.
 */
import { readCart, writeCart } from './cart.js';
import { codeBlocker, normalizeCode } from './discounts.js';
import { safeReturnPath } from '../forms.js';

/**
 * A storefront page opened with ?code= redirects to the discount route.
 * Returns true when it sent the redirect.
 */
export function discountHandoff(req, res, nextPath) {
    const code = normalizeCode(req.query?.code);
    if (!code) return false;
    // Keep the rest of the query (utm_*, gclid) so the page tracker still sees it after the hop.
    const rest = new URL(req.originalUrl || req.url || '/', 'http://local').searchParams;
    rest.delete('code');
    rest.delete('next');
    const tail = rest.toString();
    const next = safeReturnPath(tail ? `${nextPath}${String(nextPath).includes('?') ? '&' : '?'}${tail}` : nextPath, '/');
    res.redirect(302, `/api/cms/discount/${encodeURIComponent(code)}?next=${encodeURIComponent(next).replace(/%2F/g, '/')}`);
    return true;
}

/**
 * Mount GET /discount/:code.
 * @param {import('express').Router} router
 * @param {{ shop: object, limited: (req: object) => boolean, secure: (req: object) => boolean, fallback: string|(() => string) }} options
 */
export function mountDiscountRoute(router, { shop, limited, secure, fallback }) {
    router.get('/discount/:code', (req, res) => {
        if (limited(req)) return res.status(429).type('text/plain').send('Too many attempts');
        const code = normalizeCode(req.params.code);
        const back = safeReturnPath(req.query?.next, typeof fallback === 'function' ? fallback() : (fallback || '/'));
        const rule = shop.db.list('discounts').find((row) => row && row.method !== 'automatic' && row.code === code);
        const cart = readCart(req, shop.adminSecret);
        if (!rule || codeBlocker(rule, { email: cart.email || '' })) {
            const join = back.includes('?') ? '&' : '?';
            return res.redirect(302, `${back}${join}cms_discount=invalid`);
        }
        if (!cart.codes.includes(code)) cart.codes.push(code);
        writeCart(res, cart, shop.adminSecret, { secure: Boolean(secure(req)) });
        return res.redirect(302, back);
    });
}
