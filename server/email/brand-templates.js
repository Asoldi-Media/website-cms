/**
 * The system email templates, generated from the site's design tokens.
 *
 * Nine templates (cart-recovery-1..3, welcome, double-opt-in, review-request, winback,
 * back-in-stock, campaign-base) in Norwegian and English, each a 600 px table layout with inline
 * styles, a bulletproof button (a table cell with a background plus an MSO VML fallback), a hidden
 * preheader, the logo (an absolute https image) or the logo text in the accent colour, and a footer
 * with the footer text, the sender block and the unsubscribe link. The copy is product-neutral: it
 * never says what a product does, so a regulated category gets no health claim by default.
 *
 * The tokens come from, in order: the owner's email design settings, the site seed (theme and
 * brand), the shop's checkout accent colour, and the defaults here. Nothing reads a template's class
 * names or ids; colour names in the seed count as weighted evidence (accent, primary, background ...)
 * and a token that fails contrast is replaced by a readable one.
 */

export const GENERATOR_VERSION = 2;

/** Template key -> { kind, marketing }. `marketing` kinds need the unsubscribe link and a sender identity. */
export const SYSTEM_TEMPLATES = Object.freeze({
    'cart-recovery-1': { kind: 'cart-recovery', marketing: true },
    'cart-recovery-2': { kind: 'cart-recovery', marketing: true },
    'cart-recovery-3': { kind: 'cart-recovery', marketing: true },
    welcome: { kind: 'welcome', marketing: true },
    'double-opt-in': { kind: 'double-opt-in', marketing: false },
    'review-request': { kind: 'review-request', marketing: true },
    winback: { kind: 'winback', marketing: true },
    'back-in-stock': { kind: 'back-in-stock', marketing: true },
    'campaign-base': { kind: 'campaign', marketing: true },
});

export const SYSTEM_TEMPLATE_KEYS = Object.freeze(Object.keys(SYSTEM_TEMPLATES));

/** Kinds that are marketing mail (they need an unsubscribe link and a complete sender identity). */
export function isMarketingKind(kind) {
    const k = String(kind || '');
    if (k === 'test' || k === 'double-opt-in')
        return false;
    return true;
}

const DEFAULT_DESIGN = Object.freeze({
    logoUrl: '',
    logoText: '',
    accent: '#1E2A5A',
    accentText: '',
    background: '#F4F4F2',
    surface: '#FFFFFF',
    text: '#151515',
    muted: '#6B6B6B',
    font: 'Arial, Helvetica, sans-serif',
    radius: 8,
    footerText: '',
    addressOverride: '',
});

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const SAFE_FONT_FALLBACK = 'Arial, Helvetica, sans-serif';
const NEAR_BLACK = '#111111';
const WHITE = '#FFFFFF';

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** #rgb or #rrggbb -> '#RRGGBB', or '' when it is neither. */
export function normalizeHex(value) {
    const v = String(value ?? '').trim();
    if (!HEX_RE.test(v))
        return '';
    const h = v.slice(1);
    return `#${(h.length === 3 ? h.split('').map((c) => c + c).join('') : h).toUpperCase()}`;
}

function channel(n) {
    const c = n / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a hex colour. */
export function luminance(hex) {
    const h = normalizeHex(hex).slice(1);
    if (!h)
        return 0;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio of two hex colours (1 to 21). */
export function contrastRatio(a, b) {
    const la = luminance(a);
    const lb = luminance(b);
    const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
    return (hi + 0.05) / (lo + 0.05);
}

/** White or near-black, whichever reads better on `background`. */
export function readableTextOn(background) {
    return contrastRatio(WHITE, background) >= contrastRatio(NEAR_BLACK, background) ? WHITE : NEAR_BLACK;
}

function pickColor(colors, names) {
    if (!colors || typeof colors !== 'object')
        return '';
    const lower = new Map(Object.entries(colors).map(([k, v]) => [k.toLowerCase().replace(/[-_ ]/g, ''), v]));
    for (const name of names) {
        const hex = normalizeHex(lower.get(name));
        if (hex)
            return hex;
    }
    return '';
}

function safeFont(value) {
    const font = String(value ?? '').replace(/[^A-Za-z0-9 ,'"-]/g, '').trim().slice(0, 160);
    return font.length >= 3 ? font : '';
}

function firstFont(stack) {
    const first = String(stack || '').split(',')[0].replace(/["']/g, '').trim();
    return first || 'Arial';
}

/**
 * The resolved design tokens. `design` is settings.design; `seed` the site seed; `shopAccent` the
 * shop's checkout accent colour; `siteName` the fallback logo text.
 */
export function resolveDesign({ design = {}, seed = null, shopAccent = '', siteName = '' } = {}) {
    const own = design && typeof design === 'object' ? design : {};
    const colors = seed?.theme?.colors || {};
    const brandColors = seed?.brand?.colors || {};
    const accent = normalizeHex(own.accent) || pickColor(brandColors, ['accent', 'primary', 'brand']) || pickColor(colors, ['accent', 'primary', 'brand', 'main', 'cta', 'button']) || normalizeHex(shopAccent) || DEFAULT_DESIGN.accent;
    const background = normalizeHex(own.background) || pickColor(colors, ['background', 'bg', 'page', 'canvas']) || DEFAULT_DESIGN.background;
    const surface = normalizeHex(own.surface) || pickColor(colors, ['surface', 'card', 'panel']) || DEFAULT_DESIGN.surface;
    let text = normalizeHex(own.text) || pickColor(colors, ['text', 'foreground', 'fg', 'ink', 'body']) || DEFAULT_DESIGN.text;
    if (contrastRatio(text, surface) < 4.5)
        text = readableTextOn(surface);
    let muted = normalizeHex(own.muted) || pickColor(colors, ['muted', 'textmuted', 'subtle']) || DEFAULT_DESIGN.muted;
    if (contrastRatio(muted, surface) < 4.5)
        muted = text;
    let accentText = normalizeHex(own.accentText);
    if (!accentText || contrastRatio(accentText, accent) < 4.5)
        accentText = readableTextOn(accent);
    const fontStack = safeFont(own.font) || safeFont(seed?.theme?.fonts?.body) || DEFAULT_DESIGN.font;
    const font = /arial|helvetica|sans-serif|serif|georgia|verdana|tahoma|trebuchet/i.test(fontStack) && fontStack.includes(',') ? fontStack : `${fontStack}, ${SAFE_FONT_FALLBACK}`;
    const radiusRaw = Number(own.radius ?? parseFloat(String(seed?.theme?.radius ?? '')));
    const radius = Number.isFinite(radiusRaw) ? Math.max(0, Math.min(32, Math.round(radiusRaw))) : DEFAULT_DESIGN.radius;
    const logoUrl = /^https:\/\/[^\s"'<>]+$/i.test(String(own.logoUrl || '')) ? String(own.logoUrl) : /^https:\/\/[^\s"'<>]+$/i.test(String(seed?.brand?.logo || '')) ? String(seed.brand.logo) : '';
    const logoText = String(own.logoText || seed?.brand?.logoText || seed?.brand?.name || siteName || '').trim().slice(0, 60);
    return {
        logoUrl,
        logoText,
        accent,
        accentText,
        background,
        surface,
        text,
        muted,
        font,
        radius,
        footerText: String(own.footerText ?? '').trim().slice(0, 200),
        addressOverride: String(own.addressOverride ?? '').trim().slice(0, 200),
        // The link colour must read on the surface; otherwise links use the text colour.
        link: contrastRatio(accent, surface) >= 4.5 ? accent : text,
    };
}

/* ------------------------------------------------------------------ copy */

const COPY = {
    nb: {
        hi: 'Hei {{firstName}},',
        hiPlain: 'Hei,',
        cart: [
            { subject: 'Du la igjen noe i handlekurven', preheader: 'Varene dine venter på deg.', heading: 'Handlekurven din venter', intro: 'Du la noen varer i handlekurven hos {{shopName}}, men fullførte ikke bestillingen. Her er det du valgte:', button: 'Gå tilbake til handlekurven', outro: 'Trykk på knappen for å fortsette der du slapp. Har du spørsmål, svar på denne e-posten.' },
            { subject: 'Handlekurven din står fortsatt klar', preheader: 'Vi har lagret varene dine en stund til.', heading: 'Fortsatt interessert?', intro: 'Varene du valgte hos {{shopName}} står fortsatt i handlekurven din:', button: 'Fullfør bestillingen', outro: 'Trykk på knappen for å åpne handlekurven igjen. Har du spørsmål, svar på denne e-posten.' },
            { subject: 'Siste påminnelse om handlekurven din', preheader: 'Dette er den siste meldingen om denne handlekurven.', heading: 'Siste påminnelse', intro: 'Dette er den siste påminnelsen om varene du la i handlekurven hos {{shopName}}:', button: 'Åpne handlekurven', outro: 'Vi sender ikke flere meldinger om denne handlekurven. Har du spørsmål, svar på denne e-posten.' },
        ],
        discount: 'Bruk koden {{discountCode}} {{discountText}}. Gyldig til {{discountExpires}}.',
        cartTotal: 'Totalt: {{cartTotal}}',
        welcome: { subject: 'Velkommen til {{shopName}}', preheader: 'Fint å ha deg med.', heading: 'Velkommen!', intro: 'Takk for at du ble med hos {{shopName}}. Vi sender deg bare meldinger du har sagt ja til, og du kan melde deg av når som helst.', button: 'Besøk {{shopName}}', outro: 'Har du spørsmål, svar på denne e-posten.' },
        doi: { subject: 'Bekreft påmeldingen din', preheader: 'Ett klikk gjenstår.', heading: 'Bekreft påmeldingen din', intro: 'Du har bedt om å få e-post fra {{shopName}}. Trykk på knappen for å bekrefte at det var deg, så er du påmeldt.', button: 'Bekreft påmeldingen', outro: 'Hvis du ikke har bedt om dette, kan du se bort fra denne e-posten. Da skjer det ingenting.' },
        review: { subject: 'Hvordan var bestillingen din?', preheader: 'Fortell oss hva du syntes.', heading: 'Hvordan var det?', intro: 'Takk for bestillingen {{orderNumber}} hos {{shopName}}. Vi setter pris på en kort tilbakemelding om {{productName}}.', googleLead: 'Du kan også dele erfaringen din offentlig:', googleButton: 'Skriv en omtale på Google', outro: 'Tilbakemeldingen din hjelper andre kunder og oss.' },
        winback: { subject: 'Det er en stund siden sist', preheader: 'Vi har savnet deg hos {{shopName}}.', heading: 'Det er en stund siden sist', intro: 'Din forrige bestilling hos {{shopName}} var {{lastOrderDate}}. Sist kjøpte du {{lastProductName}}. Se hva som er nytt hos oss.', button: 'Se hva som er nytt', outro: 'Har du spørsmål, svar på denne e-posten.' },
        stock: { subject: '{{productName}} er tilbake på lager', preheader: 'Du ba om å få beskjed.', heading: 'Nå er den tilbake', intro: 'Du ba om å få beskjed når {{productName}} er tilbake på lager hos {{shopName}}. Den kan bestilles nå, så lenge lageret rekker.', button: 'Se produktet', outro: 'Du får bare én melding om dette produktet.' },
        campaign: { subject: 'Nyhetsbrev fra {{shopName}}', preheader: 'Siste nytt fra {{shopName}}.', heading: 'Overskrift', intro: 'Skriv teksten din her. Erstatt dette utkastet med din egen melding til kundene.', button: 'Les mer', outro: 'Takk for at du følger {{shopName}}.' },
        footerTail: 'Du får denne e-posten fordi du har gitt {{shopName}} din e-postadresse.',
        unsubscribe: 'Meld deg av',
        preferences: 'Endre innstillinger',
        sentBy: 'Avsender',
        orgNr: 'Org.nr.',
        year: '© {{year}}',
    },
    en: {
        hi: 'Hello {{firstName}},',
        hiPlain: 'Hello,',
        cart: [
            { subject: 'You left something in your cart', preheader: 'Your items are waiting for you.', heading: 'Your cart is waiting', intro: 'You added some items to your cart at {{shopName}} but did not finish the order. Here is what you chose:', button: 'Return to your cart', outro: 'Press the button to continue where you left off. If you have a question, reply to this email.' },
            { subject: 'Your cart is still ready', preheader: 'We have kept your items a little longer.', heading: 'Still interested?', intro: 'The items you chose at {{shopName}} are still in your cart:', button: 'Complete your order', outro: 'Press the button to open your cart again. If you have a question, reply to this email.' },
            { subject: 'A last reminder about your cart', preheader: 'This is the last message about this cart.', heading: 'A last reminder', intro: 'This is the last reminder about the items you added to your cart at {{shopName}}:', button: 'Open your cart', outro: 'We will not send more messages about this cart. If you have a question, reply to this email.' },
        ],
        discount: 'Use the code {{discountCode}} {{discountText}}. Valid until {{discountExpires}}.',
        cartTotal: 'Total: {{cartTotal}}',
        welcome: { subject: 'Welcome to {{shopName}}', preheader: 'Good to have you with us.', heading: 'Welcome!', intro: 'Thank you for joining {{shopName}}. We only send what you said yes to, and you can unsubscribe at any time.', button: 'Visit {{shopName}}', outro: 'If you have a question, reply to this email.' },
        doi: { subject: 'Confirm your subscription', preheader: 'One click left.', heading: 'Confirm your subscription', intro: 'You asked to receive email from {{shopName}}. Press the button to confirm that it was you, and you are subscribed.', button: 'Confirm subscription', outro: 'If you did not ask for this, ignore this email and nothing will happen.' },
        review: { subject: 'How was your order?', preheader: 'Tell us what you thought.', heading: 'How was it?', intro: 'Thank you for order {{orderNumber}} at {{shopName}}. We would appreciate short feedback about {{productName}}.', googleLead: 'You can also share your experience publicly:', googleButton: 'Write a review on Google', outro: 'Your feedback helps other customers and us.' },
        winback: { subject: 'It has been a while', preheader: 'We have missed you at {{shopName}}.', heading: 'It has been a while', intro: 'Your last order at {{shopName}} was on {{lastOrderDate}}. Last time you bought {{lastProductName}}. See what is new with us.', button: 'See what is new', outro: 'If you have a question, reply to this email.' },
        stock: { subject: '{{productName}} is back in stock', preheader: 'You asked us to let you know.', heading: 'It is back', intro: 'You asked to be told when {{productName}} is back in stock at {{shopName}}. It can be ordered now, while stock lasts.', button: 'View the product', outro: 'You will get one message about this product only.' },
        campaign: { subject: 'News from {{shopName}}', preheader: 'The latest from {{shopName}}.', heading: 'Headline', intro: 'Write your text here. Replace this draft with your own message to your customers.', button: 'Read more', outro: 'Thank you for following {{shopName}}.' },
        footerTail: 'You receive this email because you gave {{shopName}} your email address.',
        unsubscribe: 'Unsubscribe',
        preferences: 'Change preferences',
        sentBy: 'Sender',
        orgNr: 'Org. no.',
        year: '© {{year}}',
    },
};

/** 'nb' or 'en' for a site language code. */
export function copyLanguage(code) {
    const c = String(code || 'nb').toLowerCase().split(/[-_]/)[0];
    return ['nb', 'no', 'nn'].includes(c) ? 'nb' : c === 'en' ? 'en' : 'en';
}

/* ------------------------------------------------------------------ html pieces */

function button(href, label, d) {
    const w = Math.max(160, Math.min(300, 60 + label.length * 9));
    const arc = Math.round((d.radius / 44) * 100);
    return `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${href}" style="height:44px;v-text-anchor:middle;width:${w}px;" arcsize="${Math.min(50, arc)}%" stroke="f" fillcolor="${d.accent}"><w:anchorlock/><center style="color:${d.accentText};font-family:${esc(firstFont(d.font))},Arial,sans-serif;font-size:16px;font-weight:bold;">${label}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px 0;"><tr><td align="center" bgcolor="${d.accent}" style="background-color:${d.accent};border-radius:${d.radius}px;"><a href="${href}" target="_blank" style="display:inline-block;padding:12px 24px;font-family:${esc(d.font)};font-size:16px;font-weight:bold;line-height:20px;color:${d.accentText};background-color:${d.accent};text-decoration:none;border-radius:${d.radius}px;">${label}</a></td></tr></table><!--<![endif]-->`;
}

function header(d, siteName) {
    const name = esc(d.logoText || siteName || '');
    if (d.logoUrl)
        return `<img src="${esc(d.logoUrl)}" alt="${name || 'Logo'}" width="160" style="display:block;border:0;max-width:160px;height:auto;">`;
    return `<span style="font-family:${esc(d.font)};font-size:22px;font-weight:bold;letter-spacing:1px;color:${d.link};">${name}</span>`;
}

function footer(d, copy, unsubscribeField = 'unsubscribeUrl') {
    const p = `font-family:${esc(d.font)};font-size:12px;line-height:18px;color:${d.muted};margin:0 0 6px 0;`;
    const address = d.addressOverride ? esc(d.addressOverride) : '{{senderAddress}}';
    const unsub = /^[A-Za-z][A-Za-z0-9_]*$/.test(unsubscribeField) ? unsubscribeField : 'unsubscribeUrl';
    // Comments mark the pieces a relayed mail drops. Footer text and the year stay outside them, so removing the comments leaves the previous bytes.
    return `<p style="${p}">${d.footerText ? `${esc(d.footerText)}<br>` : ''}<!--cms:footer-tail-->${esc(copy.footerTail)}<!--/cms:footer-tail--></p>
<!--cms:footer-sender--><p style="${p}">${esc(copy.sentBy)}: {{senderLegalName}}{{#if senderPersonalName}} · {{senderPersonalName}}{{/if}}{{#if senderOrgNumber}} · ${esc(copy.orgNr)} {{senderOrgNumber}}{{/if}}<br>${address} · {{senderEmail}}</p><!--/cms:footer-sender-->
<p style="${p}"><!--cms:footer-links--><a href="{{${unsub}}}" style="color:${d.link};text-decoration:underline;">${esc(copy.unsubscribe)}</a> · <a href="{{preferencesUrl}}" style="color:${d.link};text-decoration:underline;">${esc(copy.preferences)}</a> · <!--/cms:footer-links-->${esc(copy.year)}</p>`;
}

function wrap({ d, copy, siteName, preheader, body, unsubscribeField = 'unsubscribeUrl' }) {
    return `<!doctype html>
<html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="X-UA-Compatible" content="IE=edge"><title>{{subject}}</title></head>
<body style="margin:0;padding:0;background-color:${d.background};">
<span data-preheader="1" style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${d.background}" style="background-color:${d.background};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:${d.surface};border-radius:${d.radius}px;">
<tr><td style="padding:24px 32px 8px 32px;">${header(d, siteName)}</td></tr>
<tr><td style="padding:8px 32px 24px 32px;font-family:${esc(d.font)};font-size:16px;line-height:24px;color:${d.text};">
${body}
</td></tr>
<tr><td style="padding:16px 32px 24px 32px;border-top:1px solid ${d.background};">
${footer(d, copy, unsubscribeField)}
</td></tr></table></td></tr></table>
</body></html>`;
}

function h1(text, d) {
    return `<h1 style="margin:0 0 16px 0;font-family:${esc(d.font)};font-size:24px;line-height:30px;font-weight:bold;color:${d.text};">${esc(text)}</h1>`;
}

function p(text, d, { muted = false } = {}) {
    return `<p style="margin:0 0 16px 0;font-family:${esc(d.font)};font-size:${muted ? 14 : 16}px;line-height:${muted ? 21 : 24}px;color:${muted ? d.muted : d.text};">${text}</p>`;
}

function bodyFor(key, copy, d) {
    const hi = p(esc(copy.hi), d);
    const out = (c) => p(esc(c.outro), d, { muted: true });
    const btn = (href, label) => `<div style="margin:8px 0 20px 0;">${button(href, label, d)}</div>`;
    if (key.startsWith('cart-recovery-')) {
        const c = copy.cart[Number(key.slice(-1)) - 1];
        const discount = `{{#if discountCode}}${p(esc(copy.discount), d)}{{/if}}`;
        return { c, html: `${h1(c.heading, d)}${hi}${p(esc(c.intro), d)}
{{cartLines}}
${p(esc(copy.cartTotal), d)}
${discount}
${btn('{{recoveryUrl}}', esc(c.button))}
${out(c)}` };
    }
    if (key === 'welcome') {
        const c = copy.welcome;
        return { c, html: `${h1(c.heading, d)}${hi}${p(esc(c.intro), d)}
{{#if discountCode}}${p(esc(copy.discount), d)}{{/if}}
${btn('{{shopUrl}}', esc(c.button))}
${out(c)}` };
    }
    if (key === 'double-opt-in') {
        const c = copy.doi;
        return { c, html: `${h1(c.heading, d)}${p(esc(copy.hiPlain), d)}${p(esc(c.intro), d)}
${btn('{{confirmUrl}}', esc(c.button))}
${out(c)}` };
    }
    if (key === 'review-request') {
        const c = copy.review;
        return { c, html: `${h1(c.heading, d)}${hi}${p(esc(c.intro), d)}
{{reviewButtons}}
{{#if googleReviewUrl}}${p(esc(c.googleLead), d)}${btn('{{googleReviewUrl}}', esc(c.googleButton))}{{/if}}
${out(c)}` };
    }
    if (key === 'winback') {
        const c = copy.winback;
        return { c, html: `${h1(c.heading, d)}${hi}${p(esc(c.intro), d)}
{{#if discountCode}}${p(esc(copy.discount), d)}{{/if}}
${btn('{{shopUrl}}', esc(c.button))}
${out(c)}` };
    }
    if (key === 'back-in-stock') {
        const c = copy.stock;
        return { c, html: `${h1(c.heading, d)}${hi}${p(esc(c.intro), d)}
${btn('{{productUrl}}', esc(c.button))}
${out(c)}` };
    }
    const c = copy.campaign;
    return { c, html: `${h1(c.heading, d)}${hi}${p(esc(c.intro), d)}
${btn('{{shopUrl}}', esc(c.button))}
${out(c)}` };
}

const NAMES = {
    nb: { 'cart-recovery-1': 'Handlekurv, første påminnelse', 'cart-recovery-2': 'Handlekurv, andre påminnelse', 'cart-recovery-3': 'Handlekurv, siste påminnelse', welcome: 'Velkomst', 'double-opt-in': 'Bekreft påmelding', 'review-request': 'Be om omtale', winback: 'Tilbake igjen', 'back-in-stock': 'Tilbake på lager', 'campaign-base': 'Kampanje (grunnmal)' },
    en: { 'cart-recovery-1': 'Cart, first reminder', 'cart-recovery-2': 'Cart, second reminder', 'cart-recovery-3': 'Cart, last reminder', welcome: 'Welcome', 'double-opt-in': 'Confirm subscription', 'review-request': 'Review request', winback: 'Win-back', 'back-in-stock': 'Back in stock', 'campaign-base': 'Campaign (base)' },
};

/**
 * One generated system template: { key, name, kind, subject, preheader, html, version, system }.
 * `design` is resolved tokens (resolveDesign); `language` a site language code.
 */
export function generateSystemTemplate(key, { design, language = 'nb', siteName = '', unsubscribeField = '' } = {}) {
    const meta = SYSTEM_TEMPLATES[key];
    if (!meta)
        throw new Error(`Unknown system template: ${key}`);
    const lang = copyLanguage(language);
    const copy = COPY[lang];
    const d = design || resolveDesign({ siteName });
    const { c, html } = bodyFor(key, copy, d);
    // Only the back-in-stock mail may point its unsubscribe link at the CMS. Every other key, and this key without that field, stays as generated.
    const field = key === 'back-in-stock' && unsubscribeField ? unsubscribeField : 'unsubscribeUrl';
    return {
        key,
        name: NAMES[lang][key],
        kind: meta.kind,
        subject: c.subject,
        preheader: c.preheader,
        html: wrap({ d, copy, siteName, preheader: c.preheader, body: html, unsubscribeField: field }),
        system: true,
        version: GENERATOR_VERSION,
    };
}

/** All nine system templates. */
export function generateSystemTemplates(options = {}) {
    return SYSTEM_TEMPLATE_KEYS.map((key) => generateSystemTemplate(key, options));
}
