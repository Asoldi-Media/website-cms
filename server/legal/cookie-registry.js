/**
 * The cookies a site may set, for the cookies page.
 *
 * First-party rows are the cookies this CMS writes (necessary ones and the one marketing cookie); their
 * names are the ones server/consent/cookies.js lets through (NECESSARY_COOKIES) and the attribution
 * cookie. Third-party rows come from the tools the owner switched on (the Google tag, the Meta pixel,
 * script slots) and are written by those tools, not by this CMS.
 *
 * `transient` marks a first-party cookie that a visitor's browser does not keep after the shop flow the
 * consent smoke walks (the cart cookies are cleared when the order is placed, the account cookie exists
 * only after a sign-in). The cookies page lists them all; test/legal-pages.test.js compares the
 * non-transient names with the recorded run and refuses a transient mark it cannot explain.
 */
import { ATTR_COOKIE } from '../attribution.js';
import { ATTR_COOKIE as EMAIL_ATTR_COOKIE } from '../email/attribution.js';
import { CONSENT_COOKIE, NECESSARY_COOKIES } from '../consent/cookies.js';

const DAY = 86_400;

/** @type {ReadonlyArray<object>} */
export const FIRST_PARTY_COOKIES = Object.freeze([
    Object.freeze({
        name: CONSENT_COOKIE, category: 'necessary', maxAgeSec: 180 * DAY, when: 'always', transient: false,
        purpose: { nb: 'Husker valgene dine om informasjonskapsler, også et nei.', en: 'Remembers your cookie choices, including a refusal.' },
    }),
    Object.freeze({
        name: 'asoldi_cart', category: 'necessary', maxAgeSec: 30 * DAY, when: 'shop', transient: true,
        purpose: { nb: 'Husker handlekurven din.', en: 'Remembers your cart.' },
    }),
    Object.freeze({
        name: 'asoldi_cart_count', category: 'necessary', maxAgeSec: 30 * DAY, when: 'shop', transient: true,
        purpose: { nb: 'Viser antall varer i handlekurven.', en: 'Shows the number of items in your cart.' },
    }),
    Object.freeze({
        name: 'cms_order_ref', category: 'necessary', maxAgeSec: 3600, when: 'shop', transient: false,
        purpose: { nb: 'Viser bekreftelsen på bestillingen din rett etter kjøpet.', en: 'Shows the confirmation of your order right after the purchase.' },
    }),
    Object.freeze({
        name: 'asoldi_account', category: 'necessary', maxAgeSec: 30 * DAY, when: 'accounts', transient: true,
        purpose: { nb: 'Holder deg innlogget på Min side.', en: 'Keeps you signed in on your account page.' },
    }),
    Object.freeze({
        name: ATTR_COOKIE, category: 'analytics', maxAgeSec: 30 * DAY, when: 'analytics', transient: false,
        purpose: { nb: 'Husker hvilken lenke eller annonse som førte deg hit, så vi ser hva som virker. Bare med samtykke til statistikk.', en: 'Remembers which link or ad brought you here, so we can see what works. Only with your consent to statistics.' },
    }),
    Object.freeze({
        name: EMAIL_ATTR_COOKIE, category: 'marketing', maxAgeSec: 30 * DAY, when: 'email', transient: false,
        purpose: { nb: 'Husker at du kom fra en e-post fra oss, så vi ser om den førte til et kjøp. Bare med samtykke til markedsføring.', en: 'Remembers that you came from an e-mail from us, so we can see whether it led to a purchase. Only with your consent to marketing.' },
    }),
]);

/** Cookies written by a switched-on tool. `tool` names the integration; `party` is who sets it. */
export const THIRD_PARTY_COOKIES = Object.freeze([
    Object.freeze({
        name: '_ga', tool: 'ga4', party: 'Google', category: 'analytics', maxAgeSec: 400 * DAY,
        purpose: { nb: 'Skiller besøkende fra hverandre i Google Analytics.', en: 'Tells visitors apart in Google Analytics.' },
    }),
    Object.freeze({
        name: '_ga_*', tool: 'ga4', party: 'Google', category: 'analytics', maxAgeSec: 400 * DAY,
        purpose: { nb: 'Husker øktens tilstand i Google Analytics.', en: 'Keeps the session state in Google Analytics.' },
    }),
    Object.freeze({
        name: '_fbp', tool: 'meta', party: 'Meta', category: 'marketing', maxAgeSec: 90 * DAY,
        purpose: { nb: 'Lar Meta måle annonser og vise deg relevante annonser.', en: 'Lets Meta measure ads and show you relevant ads.' },
    }),
]);

/** The cookie names the first-party table holds, in table order. */
export function firstPartyNames() {
    return FIRST_PARTY_COOKIES.map((row) => row.name);
}

/** True when every necessary first-party name is one the cookie helper allows (a drift check). */
export function necessaryNamesAllowed() {
    return FIRST_PARTY_COOKIES.filter((row) => row.category === 'necessary').every((row) => NECESSARY_COOKIES.includes(row.name));
}

/**
 * The cookie rows that apply to a site.
 * @param {{ sells?: boolean, accounts?: boolean, analytics?: boolean, email?: boolean, ga4?: boolean, meta?: boolean, scripts?: boolean }} flags
 */
export function cookieRowsFor({ sells = false, accounts = false, analytics = false, email = false, ga4 = false, meta = false, scripts = false } = {}) {
    const applies = { always: true, shop: sells, accounts, analytics, email };
    const firstParty = FIRST_PARTY_COOKIES.filter((row) => applies[row.when]).map((row) => ({ ...row, party: 'first' }));
    const tools = { ga4, meta };
    const thirdParty = THIRD_PARTY_COOKIES.filter((row) => tools[row.tool]).map((row) => ({ ...row }));
    return { firstParty, thirdParty, scripts: Boolean(scripts) };
}
