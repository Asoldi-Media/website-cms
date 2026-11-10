/**
 * The shop's calls into cart recovery. Each hook returns its no-op value unless the email
 * engine is on, and a failure is logged and swallowed so the shop request still finishes.
 * `recover` is the exception: a link in mail already sent keeps working after the engine is off.
 * This module imports nothing from the shop, so the shop can import it.
 */

/** The hooks a shop uses before the email engine is wired, and whenever a hook is missing. */
export const NO_EMAIL_HOOKS = Object.freeze({
    cartOptions() { },
    cartChanged() { },
    recover() { return false; },
    checkoutFields() { return {}; },
    checkoutExpired() { return false; },
    orderFields() { return {}; },
});

/**
 * The live hooks. deps: emailState (active()), recovery (server/email/recovery.js),
 * attribution (server/email/attribution.js), log.
 */
export function createEmailHooks({ emailState, recovery, attribution, log = console } = {}) {
    const warn = (error) => log.warn?.(`[cms] Cart recovery: ${error?.message || error}`);
    const on = () => emailState?.active?.() === true;

    return {
        /** Capture point A: an address posted to /cart/options. Sets cart.ri when it stores an intent. */
        cartOptions(cart, body) {
            try {
                if (!on())
                    return;
                const id = recovery.captureOptions(cart, body);
                if (id)
                    cart.ri = id;
            }
            catch (error) {
                warn(error);
            }
        },
        /** Capture point D: the cart changed and the cookie names an open intent. */
        cartChanged(cart) {
            try {
                if (!on())
                    return;
                recovery.captureChange(cart);
            }
            catch (error) {
                warn(error);
            }
        },
        /**
         * The recover link. True when this token belonged to a sent step (the response is already
         * redirected). False leaves the legacy checkout token to the storefront.
         */
        recover(req, res, { save, secure } = {}) {
            try {
                return recovery.restore(req, res, {
                    save,
                    secure: Boolean(secure),
                    cookieHeader: (data) => attribution.cookieHeader(data, { secure: Boolean(secure) }),
                }) === true;
            }
            catch (error) {
                warn(error);
                return false;
            }
        },
        /** intentId and the attribution cookie, copied onto the checkout row. */
        checkoutFields(req, cart) {
            try {
                if (!on())
                    return {};
                const cookie = attribution.readCookie(req);
                return {
                    ...(cart?.ri ? { intentId: cart.ri } : {}),
                    ...(cookie ? { attribution: { email: cookie } } : {}),
                };
            }
            catch (error) {
                warn(error);
                return {};
            }
        },
        /**
         * Capture point C. True when the engine is on, so the shop skips the legacy one-shot
         * reminder even when no intent matched or the capture failed (the engine owns the cart).
         */
        checkoutExpired(info) {
            let engineOn = false;
            try {
                engineOn = on();
                if (!engineOn)
                    return false;
                recovery.checkoutExpired(info);
                return true;
            }
            catch (error) {
                warn(error);
                return engineOn;
            }
        },
        /** Attribution copied onto the order, or {}. */
        orderFields(checkout, email) {
            try {
                if (!on())
                    return {};
                return attribution.orderFields(checkout, email) || {};
            }
            catch (error) {
                warn(error);
                return {};
            }
        },
    };
}
