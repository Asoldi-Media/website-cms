/**
 * The checkout's consent boxes, rendered in one place for the legacy cart page and the checkout
 * fragment: the cart reminder box (its text is `checkout.reminderText`), the marketing box (its
 * setting and text are `checkout.marketingConsent`), the soft opt-in notice with its "Nei takk"
 * box (only when the owner chose `consent.mode = "softOptIn"`) and the privacy line.
 *
 * Every box is unticked: consent is never pre-ticked, and a box the buyer ticked earlier is not
 * ticked again on a new page. With the reminder box ticked, a small inline script makes the e-mail
 * field required (the label says so) and, as a progressive enhancement, posts the e-mail to
 * /api/cms/cart/options as JSON when the field loses focus, so a cart left open can still be
 * followed up. The page works the same without the script (the server answers 400 for a ticked box
 * without an e-mail).
 */
import { createHash } from 'crypto';

export const DEFAULT_MARKETING_TEXT = 'Ja takk, send meg nyheter og tilbud på e-post. Jeg kan melde meg av når som helst.';
export const DEFAULT_SOFT_OPT_IN_NOTICE = 'Vi kan sende deg e-post om lignende produkter. Du kan reservere deg her eller i hver e-post.';
export const SOFT_OPT_OUT_LABEL = 'Nei takk';
export const REMINDER_EMAIL_REQUIRED_MESSAGE = 'Skriv inn e-post for å få påminnelse';
const PRIVACY_LINE = 'Vi bruker e-postadressen din til bestillingen og, hvis du har sagt ja, til påminnelser og e-post fra butikken.';

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

/** sha256 of a displayed text, as stored with the evidence. */
export function textHash(text) {
    return `sha256:${createHash('sha256').update(String(text ?? '')).digest('hex')}`;
}

/**
 * Which boxes a checkout shows and the exact text of each, with its hash:
 * { reminder, marketing, softOptIn } where each is null (not shown) or { text, textHash }.
 */
export function consentTexts({ checkout = {}, emailSettings = {}, strings = null } = {}) {
    const marketing = checkout.marketingConsent && checkout.marketingConsent.enabled === true;
    const soft = emailSettings.consent?.mode === 'softOptIn';
    const reminderText = String(checkout.reminderText ?? '').trim();
    const marketingText = String(checkout.marketingConsent?.text || strings?.marketingDefault || DEFAULT_MARKETING_TEXT).trim();
    const softText = String(emailSettings.consent?.softOptInNotice || strings?.softOptInNotice || DEFAULT_SOFT_OPT_IN_NOTICE).trim();
    return {
        reminder: checkout.reminderConsent && reminderText ? { text: reminderText, textHash: textHash(reminderText) } : null,
        marketing: marketing ? { text: marketingText, textHash: textHash(marketingText) } : null,
        softOptIn: soft ? { text: softText, textHash: textHash(softText) } : null,
    };
}

const SCRIPT = `<script>(function(){var cb=document.querySelector('input[name=consent]');var em=document.getElementById('email');if(!cb||!em)return;var lab=document.querySelector('label[for=email]');var base=lab?lab.textContent:'';var was=em.required;
function sync(){if(cb.checked){em.required=true;if(lab)lab.textContent='E-post \\u2013 p\\u00e5krevd for p\\u00e5minnelse';}else{em.required=was;if(lab)lab.textContent=base;}}
var last='';function capture(){var v=(em.value||'').trim();if(!v||(em.validity&&!em.validity.valid))return;var k=v+'|'+(cb.checked?1:0);if(k===last)return;last=k;try{fetch('/api/cms/cart/options',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({email:v,consent:cb.checked}),credentials:'same-origin',keepalive:true}).catch(function(){});}catch(e){}}
cb.addEventListener('change',function(){sync();capture();});em.addEventListener('change',capture);em.addEventListener('blur',capture);sync();})();</script>`;

/** The label the default script writes. Kept as characters so a localized label can be compared. */
const EMAIL_REQUIRED_LABEL = 'E-post \u2013 p\u00e5krevd for p\u00e5minnelse';

/** The default script, or the same script with a JSON-escaped label when the buyer sees another language. */
function consentScript(label) {
    if (!label || label === EMAIL_REQUIRED_LABEL) return SCRIPT;
    return SCRIPT.replace("'E-post \\u2013 p\\u00e5krevd for p\\u00e5minnelse'", JSON.stringify(String(label)));
}

/**
 * The consent HTML for a checkout form. Options: checkout (shop settings.checkout), emailSettings
 * (server/email/settings.js), privacyUrl (the site's privacy page, '' when it has none), strings
 * (marketingDefault, softOptInNotice, softOptOut, privacyLine, privacyLink, emailRequiredLabel).
 * With no strings the Norwegian defaults above are used, unchanged.
 */
export function consentBlock({ checkout = {}, emailSettings = {}, privacyUrl = '', strings = null } = {}) {
    const texts = consentTexts({ checkout, emailSettings, strings });
    const box = (name, text) => `<label class="check"><input type="checkbox" name="${name}" value="1"> <span class="small">${esc(text)}</span></label>`;
    const parts = [];
    if (texts.reminder)
        parts.push(box('consent', texts.reminder.text));
    if (texts.marketing)
        parts.push(box('marketing', texts.marketing.text));
    if (texts.softOptIn)
        parts.push(`<p class="muted small">${esc(texts.softOptIn.text)}</p>${box('softOptOut', strings?.softOptOut || SOFT_OPT_OUT_LABEL)}`);
    if (!parts.length)
        return '';
    const privacyLine = strings?.privacyLine || PRIVACY_LINE;
    const privacyLink = strings?.privacyLink || 'Les mer i personvernerklæringen.';
    const link = /^(\/|https?:\/\/)/.test(String(privacyUrl || '')) ? ` <a href="${esc(privacyUrl)}" target="_blank" rel="noopener">${esc(privacyLink)}</a>` : '';
    parts.push(`<p class="muted small">${esc(privacyLine)}${link}</p>`);
    return `<div data-cms-consent>${parts.join('')}</div>${texts.reminder ? consentScript(strings?.emailRequiredLabel) : ''}`;
}
