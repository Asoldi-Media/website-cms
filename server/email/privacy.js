/**
 * What the site tells people about their e-mail address (docs/email-gdpr.md):
 *  - privacyNoticeHtml: the notice for the privacy page (GET /api/cms/email/privacy-notice?lang=nb|en),
 *    filled from the seller block: who is responsible, what the newsletter, cart reminders and review
 *    requests use the address for, who processes it for the shop (PROCESSORS) and the person's rights;
 *  - formPrivacyLine: the short line the forms runtime puts under every bound sign-up form (or in the
 *    template's `legal.privacyNotice` slot), with a link to the site's privacy page.
 * PROCESSORS lists exactly the subprocessors of the table in docs/email-gdpr.md (a test compares them).
 */

/** The subprocessors named in the notice (the same names as the docs/email-gdpr.md table). */
export const PROCESSORS = Object.freeze([
    Object.freeze({ name: 'Brevo', entity: 'Sendinblue SAS', place: { nb: 'Frankrike (EØS)', en: 'France (EEA)' }, role: { nb: 'sender nyhetsbrev og automatiske e-poster fra butikken', en: 'sends the shop\'s newsletters and automatic e-mails' } }),
    Object.freeze({ name: 'Resend', entity: 'Resend, Inc.', place: { nb: 'USA (EUs standard personvernbestemmelser)', en: 'USA (EU standard contractual clauses)' }, role: { nb: 'sender kvitteringer og varsler om bestillinger', en: 'sends receipts and order notices' } }),
    Object.freeze({ name: 'Hostinger', entity: 'Hostinger International Ltd.', place: { nb: 'Litauen (EØS)', en: 'Lithuania (EEA)' }, role: { nb: 'drifter nettsiden og lagrer dataene', en: 'hosts the website and stores the data' } }),
    Object.freeze({ name: 'Stripe', entity: 'Stripe', place: { nb: 'betaling', en: 'payments' }, role: { nb: 'behandler kortbetalinger', en: 'processes card payments' } }),
    Object.freeze({ name: 'PayPal', entity: 'PayPal', place: { nb: 'betaling', en: 'payments' }, role: { nb: 'behandler PayPal-betalinger', en: 'processes PayPal payments' } }),
]);

export const PRIVACY_LANGUAGES = Object.freeze(['nb', 'en']);

const COPY = Object.freeze({
    nb: {
        heading: 'Slik bruker vi e-postadressen din',
        controller: (seller) => `${seller} er ansvarlig for behandlingen av personopplysningene dine.`,
        orgNumber: 'Org.nr.',
        contact: 'Kontakt',
        uses: 'Hva vi bruker e-postadressen til',
        newsletter: 'Nyhetsbrev og tilbud: bare når du har meldt deg på og bekreftet påmeldingen. Du kan melde deg av i hver e-post.',
        cartReminders: 'Påminnelse om handlekurven: bare når du har krysset av for det i kassen, og høyst tre e-poster.',
        reviewRequests: 'Spørsmål om å vurdere det du har kjøpt, etter en bestilling, når du har sagt ja til e-post fra oss.',
        orders: 'Kvitteringer og beskjeder om bestillingen din, fordi vi trenger dem for å levere det du har kjøpt.',
        processors: 'Hvem som behandler opplysningene for oss',
        rights: 'Dine rettigheter',
        rightsText: 'Du kan be om innsyn i, retting og sletting av opplysningene dine, få dem utlevert (dataportabilitet), protestere mot behandlingen og trekke tilbake samtykket ditt når som helst. Du kan også klage til Datatilsynet.',
        more: 'Les hele personvernerklæringen',
    },
    en: {
        heading: 'How we use your e-mail address',
        controller: (seller) => `${seller} is responsible for the processing of your personal data.`,
        orgNumber: 'Org. no.',
        contact: 'Contact',
        uses: 'What we use your e-mail address for',
        newsletter: 'Newsletters and offers: only when you have signed up and confirmed it. You can unsubscribe in every e-mail.',
        cartReminders: 'A reminder about your cart: only when you ticked the box for it at checkout, and at most three e-mails.',
        reviewRequests: 'A request to review what you bought, after an order, when you have said yes to e-mail from us.',
        orders: 'Receipts and messages about your order, because we need them to deliver what you bought.',
        processors: 'Who processes the data for us',
        rights: 'Your rights',
        rightsText: 'You can ask for access to, correction and erasure of your data, receive it in a portable form, object to the processing and withdraw your consent at any time. You can also complain to the Norwegian Data Protection Authority (Datatilsynet).',
        more: 'Read the full privacy policy',
    },
});

const LINE = Object.freeze({
    nb: { text: 'Vi bruker e-postadressen din bare til å sende deg e-posten du ber om, og du kan melde deg av når som helst.', linkText: 'Les mer i personvernerklæringen.' },
    en: { text: 'We use your e-mail address only to send you the e-mail you ask for, and you can unsubscribe at any time.', linkText: 'Read more in the privacy policy.' },
});

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

/** 'nb' or 'en' for a requested language (anything else gives `fallback`, then 'nb'). */
export function privacyLanguage(value, fallback = 'nb') {
    const lang = clean(value, 10).toLowerCase();
    if (PRIVACY_LANGUAGES.includes(lang))
        return lang;
    const other = clean(fallback, 10).toLowerCase();
    return PRIVACY_LANGUAGES.includes(other) ? other : 'nb';
}

/** A link target the notice may use: a site path or an https address; '' otherwise. */
export function safePrivacyHref(value) {
    const href = clean(value, 500);
    return /^\/(?!\/)/.test(href) || /^https:\/\//i.test(href) ? href : '';
}

/**
 * The privacy notice snippet. Options: lang ('nb' | 'en'), identity (resolveIdentity: legalName,
 * orgNumber, email), siteName, privacyUrl, parts ({ newsletter, cartReminders, reviewRequests }).
 */
export function privacyNoticeHtml({ lang = 'nb', identity = null, siteName = '', privacyUrl = '', parts = {} } = {}) {
    const language = privacyLanguage(lang);
    const copy = COPY[language];
    const id = identity || {};
    const seller = clean(id.legalName, 200) || clean(siteName, 200) || (language === 'en' ? 'The shop' : 'Butikken');
    const facts = [
        clean(id.orgNumber, 40) ? `${esc(copy.orgNumber)} ${esc(id.orgNumber)}` : '',
        clean(id.email, 320) ? `${esc(copy.contact)}: <a href="mailto:${esc(id.email)}">${esc(id.email)}</a>` : '',
    ].filter(Boolean);
    const uses = [
        parts.newsletter !== false ? copy.newsletter : '',
        parts.cartReminders ? copy.cartReminders : '',
        parts.reviewRequests ? copy.reviewRequests : '',
        copy.orders,
    ].filter(Boolean);
    const processors = PROCESSORS.map((p) => `<li>${esc(p.name)} (${esc(p.entity)}, ${esc(p.place[language])}): ${esc(p.role[language])}</li>`).join('');
    const href = safePrivacyHref(privacyUrl);
    return [
        `<section class="cms-privacy-notice" lang="${language}">`,
        `<h2>${esc(copy.heading)}</h2>`,
        `<p>${esc(copy.controller(seller))}${facts.length ? ` ${facts.join(' · ')}` : ''}</p>`,
        `<h3>${esc(copy.uses)}</h3>`,
        `<ul>${uses.map((u) => `<li>${esc(u)}</li>`).join('')}</ul>`,
        `<h3>${esc(copy.processors)}</h3>`,
        `<ul>${processors}</ul>`,
        `<h3>${esc(copy.rights)}</h3>`,
        `<p>${esc(copy.rightsText)}</p>`,
        href ? `<p><a href="${esc(href)}">${esc(copy.more)}</a></p>` : '',
        '</section>',
    ].join('');
}

/** The short line under a sign-up form: { text, linkText } in 'nb' or 'en'. */
export function formPrivacyLine({ lang = 'nb' } = {}) {
    return { ...LINE[privacyLanguage(lang)] };
}

/**
 * The forms runtime's privacy option for a site seed, or null when no form needs it: the bound
 * sign-up forms (a list destination, with the newsletter purpose or a marketing box) and the line.
 */
export function formsPrivacyConfig({ forms = [], language = 'nb', privacyUrl = '' } = {}) {
    const ids = (Array.isArray(forms) ? forms : [])
        .filter((form) => form && form.destination?.type === 'list' && (form.purpose === 'newsletter' || Object.values(form.fieldMap || {}).includes('marketingAccept')))
        .map((form) => clean(form.id, 120))
        .filter(Boolean);
    if (!ids.length)
        return null;
    const line = formPrivacyLine({ lang: language });
    return { forms: ids, text: line.text, linkText: line.linkText, href: safePrivacyHref(privacyUrl) };
}
