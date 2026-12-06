/**
 * The three legal page templates, in Norwegian (nb) and English (en).
 *
 *  - terms (salgsbetingelser): the structure of Forbrukertilsynet's standard terms for consumer purchases of
 *    goods online. It covers the seller's identity (ehandelsloven), the information before the purchase and the
 *    right of withdrawal (angrerettloven), complaints (forbrukerkjøpsloven), delivery, prices with VAT and payment.
 *    Gift card, subscription, booking, digital content and pre-order clauses appear only when that feature is
 *    effective on the site. The withdrawal paragraph is the one the checkout shows (shop/fragments.js), so the two
 *    cannot differ.
 *  - privacy (personvernerklæring): GDPR Art. 13. The controller, the purposes and legal bases per feature, the
 *    recipients (the processors that are in use, and Asoldi's processor clauses when the hub gave them), how long
 *    data is kept (read from the personal-data registry), the rights and the complaint route.
 *  - cookies (informasjonskapsler): the necessary cookies and the consent categories the site uses, with names,
 *    purposes and lifetimes (server/legal/cookie-registry.js).
 *
 * A template is a pure function of the inputs (server/legal/inputs.js) and returns the page body. Nothing here
 * reads a store or a clock. Bump that language in TEMPLATE_VERSION (inputs.js) when its wording changes.
 * English pages open with the governing line from the copy table below; Norwegian pages do not, and stay
 * on their current version.
 *
 * The texts follow the standard terms and the law texts as the product's default (no lawyer has signed them
 * off); the owner may add text of their own to each page, which is printed after the generated sections.
 */
import { storefrontStrings } from '../i18n/index.js';
import { sellerLine, withdrawalParagraph } from '../shop/fragments.js';
import { VISIT_STATISTICS_STORE } from './inputs.js';

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

const pick = (language) => (nb, en) => (language === 'en' ? en : nb);

function section(id, heading, ...parts) {
    const body = parts.flat().filter(Boolean).join('');
    return `<section id="${esc(id)}"><h2>${esc(heading)}</h2>${body}</section>`;
}

const p = (text) => `<p>${esc(text)}</p>`;
const ul = (items) => (items.length ? `<ul>${items.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>` : '');

/** Shared copy. An empty cell is omitted. English pages open with this line; Norwegian pages do not. */
const COPY = Object.freeze({
    governing: Object.freeze({
        nb: '',
        en: p('This is a translation. The Norwegian text governs if the two differ.'),
    }),
});

/** "2 years", "26 months", "90 days" for a period given in days or months. */
export function periodText({ days = null, months = null }, language) {
    const t = pick(language);
    if (Number.isFinite(months) && months > 0) {
        if (months % 12 === 0) {
            const years = months / 12;
            return t(`${years} ${years === 1 ? 'år' : 'år'}`, `${years} ${years === 1 ? 'year' : 'years'}`);
        }
        return t(`${months} måneder`, `${months} months`);
    }
    if (Number.isFinite(days) && days > 0) {
        if (days % 365 === 0) {
            const years = days / 365;
            return t(`${years} år`, `${years} ${years === 1 ? 'year' : 'years'}`);
        }
        if (days % 30 === 0 && days >= 60) {
            const months2 = days / 30;
            return t(`${months2} måneder`, `${months2} months`);
        }
        return t(`${days} dager`, `${days} days`);
    }
    return '';
}

function ownerText(extra) {
    const text = String(extra || '').trim();
    if (!text) return '';
    const paragraphs = text.split(/\n{2,}/).map((part) => `<p>${esc(part.trim()).replace(/\n/g, '<br>')}</p>`);
    return `<section id="egen-tekst" data-owner-text>${paragraphs.join('')}</section>`;
}

function pageHtml(language, parts, extra) {
    return `${COPY.governing[language] ?? ''}${parts.join('')}${ownerText(extra)}`;
}

function contactLine(seller, language) {
    const t = pick(language);
    const bits = [];
    if (seller.email) bits.push(`${t('E-post', 'E-mail')}: ${seller.email}`);
    if (seller.phone) bits.push(`${t('Telefon', 'Phone')}: ${seller.phone}`);
    return bits.join(' · ');
}

// ------------------------------------------------------------------ terms of sale

function deliveryItems(zones, language) {
    const t = pick(language);
    const out = [];
    for (const zone of zones) {
        const where = zone.countries.length ? `${zone.name} (${zone.countries.join(', ')})` : zone.name;
        for (const method of zone.methods) {
            const days = method.estimateMinDays || method.estimateMaxDays
                ? ` · ${t('forventet leveringstid', 'expected delivery time')} ${method.estimateMinDays || 0}${method.estimateMaxDays && method.estimateMaxDays !== method.estimateMinDays ? `–${method.estimateMaxDays}` : ''} ${t('dager', 'days')}`
                : '';
            out.push(`${where}: ${method.name}${days}`);
        }
    }
    return out;
}

export function renderTerms(inputs) {
    const language = inputs.language;
    const t = pick(language);
    const strings = storefrontStrings(language);
    const seller = inputs.seller;
    const shop = inputs.shop;
    const sellerHtml = sellerLine({ name: seller.name, orgNumber: seller.orgNumber, vatRegistered: seller.vatRegistered, foretaksregisteret: seller.foretaksregisteret, address: seller.addressLine, email: seller.email, phone: seller.phone }, strings);
    const parts = [];
    parts.push(section('selger', t('Selger', 'Seller'),
        sellerHtml,
        seller.foretaksregisteret ? p(t('Selger er registrert i Foretaksregisteret.', 'The seller is registered in the Register of Business Enterprises.')) : '',
        contactLine(seller, language) ? p(contactLine(seller, language)) : ''));
    parts.push(section('avtalen', t('Avtalen', 'The agreement'),
        p(t('Avtalen består av disse salgsbetingelsene, bestillingen din og informasjonen vi gir deg før kjøpet. Ved motstrid går informasjonen vi har gitt deg før kjøpet foran disse betingelsene, så langt det ikke strider mot ufravikelige regler for forbrukere.', 'The agreement consists of these terms of sale, your order and the information we give you before the purchase. If they conflict, the information given before the purchase takes precedence over these terms, as far as it does not conflict with mandatory consumer rules.')),
        p(t('Avtalen er inngått når vi har mottatt bestillingen din og du har fått en bekreftelse. Bestillingen innebærer betalingsplikt.', 'The agreement is made when we have received your order and you have received a confirmation. The order obliges you to pay.'))));
    parts.push(section('pris', t('Pris', 'Price'),
        p(shop.pricesIncludeTax
            ? t('Prisene i nettbutikken oppgis i den valutaen som vises, og inkluderer merverdiavgift (MVA) der den gjelder.', 'Prices in the web shop are given in the currency shown and include value added tax (VAT) where it applies.')
            : t('Prisene i nettbutikken oppgis i den valutaen som vises. Merverdiavgift (MVA) legges til der den gjelder, og vises før du betaler.', 'Prices in the web shop are given in the currency shown. Value added tax (VAT) is added where it applies and is shown before you pay.')),
        p(t('Frakt og eventuelle andre kostnader vises som egne linjer og er med i totalprisen før du bestiller. Du betaler ikke for noe som ikke er vist deg før bestillingen.', 'Shipping and any other costs are shown as separate lines and are included in the total price before you order. You do not pay for anything that was not shown to you before the order.'))));
    const payments = inputs.payments;
    parts.push(section('betaling', t('Betaling', 'Payment'),
        payments.length
            ? p(t(`Du kan betale med: ${payments.map((row) => row.name).join(', ')}.`, `You can pay with: ${payments.map((row) => row.name).join(', ')}.`))
            : p(t('Hvilke betalingsmåter som er tilgjengelige, vises i kassen.', 'The available payment methods are shown at checkout.')),
        p(t(`Knappen for å fullføre bestillingen sier «${shop.buttonText}». Når du trykker på den, forplikter du deg til å betale.`, `The button that completes the order says "${shop.buttonText}". When you press it, you commit to pay.`)),
        p(t('Betalingen behandles av betalingsleverandøren. Vi lagrer ikke kortopplysningene dine.', 'The payment is processed by the payment provider. We do not store your card details.'))));
    const delivery = deliveryItems(inputs.shipping.zones, language);
    if (shop.ships) {
        parts.push(section('levering', t('Levering', 'Delivery'),
            delivery.length ? [p(t('Vi leverer til:', 'We deliver to:')), ul(delivery)] : '',
            p(t('Leveringstiden er den som er oppgitt i nettbutikken når du bestiller. Hvis vi ikke leverer innen avtalt tid, kan du sette en rimelig frist for levering, og du kan heve kjøpet hvis varen ikke leveres innen fristen. Se forbrukerkjøpsloven.', 'The delivery time is the one stated in the web shop when you order. If we do not deliver within the agreed time, you can set a reasonable deadline for delivery, and you can cancel the purchase if the goods are not delivered by the deadline. See the Consumer Purchases Act (forbrukerkjøpsloven).')),
            p(t('Risikoen for varen går over til deg når du eller en du har utpekt, har fått varen i hende.', 'The risk for the goods passes to you when you, or someone you have appointed, has received the goods.'))));
    }
    // The withdrawal paragraph is the checkout's own, byte for byte.
    const withdrawal = withdrawalParagraph({ checkout: { withdrawalText: shop.withdrawalText } }, strings);
    const returnsExtra = inputs.returnsDays > 14
        ? p(t(`I tillegg til angreretten gir vi deg ${inputs.returnsDays} dagers returrett fra du mottar varen. Varen må være ubrukt og i original emballasje.`, `In addition to the right of withdrawal, we give you a return period of ${inputs.returnsDays} days from receiving the goods. The goods must be unused and in the original packaging.`))
        : '';
    parts.push(section('angrerett', t('Angrerett', 'Right of withdrawal'),
        withdrawal,
        p(t('Angrefristen er 14 dager. Den løper fra dagen etter at du har mottatt varen. Hvis bestillingen består av flere varer som leveres hver for seg, løper fristen fra dagen etter at du har mottatt den siste.', 'The withdrawal period is 14 days. It runs from the day after you received the goods. If the order consists of several goods delivered separately, the period runs from the day after you received the last one.')),
        p(t('Du melder at du angrer med angreskjemaet eller en annen klar melding til oss, innen fristen. Vi bekrefter at vi har mottatt meldingen.', 'You notify us that you withdraw by using the withdrawal form or another clear statement to us within the period. We confirm that we have received the notice.')),
        p(t('Når du angrer, sender du varen tilbake uten ugrunnet opphold og senest 14 dager etter at du ga beskjed. Du betaler kostnaden ved å sende varen tilbake, med mindre vi har sagt at vi dekker den. Du svarer for verdireduksjon som skyldes mer bruk enn nødvendig for å undersøke varen.', 'When you withdraw, you send the goods back without undue delay and no later than 14 days after you gave notice. You pay the cost of returning the goods unless we have said that we cover it. You are liable for any reduction in value caused by handling beyond what is necessary to inspect the goods.')),
        p(t('Vi betaler tilbake alt du har betalt, inkludert vanlig frakt, senest 14 dager etter at vi fikk beskjed om at du angrer. Vi kan holde tilbake pengene til vi har fått varen tilbake eller du har dokumentert at du har sendt den.', 'We refund everything you have paid, including standard shipping, no later than 14 days after we were told that you withdraw. We may withhold the refund until we have received the goods back or you have shown that you have sent them.')),
        p(t('Angreretten gjelder ikke for alle varer og tjenester, for eksempel varer laget etter dine mål eller varer som raskt kan bli ødelagt. Hvilke unntak som gjelder, står i angrerettloven og i teksten over.', 'The right of withdrawal does not apply to all goods and services, for example goods made to your specifications or goods that may spoil quickly. The exceptions are set out in the Right of Withdrawal Act (angrerettloven) and in the text above.')),
        returnsExtra));
    if (shop.digital) {
        parts.push(section('digitalt', t('Digitale varer', 'Digital goods'),
            p(t('Digitale varer leveres som nedlasting eller lenke til e-postadressen du oppgir. Angrefristen på 14 dager gjelder også digitale varer. Angreretten faller bare bort hvis du uttrykkelig har samtykket til at leveringen starter før fristen er ute, og bekreftet at du da mister angreretten.', 'Digital goods are delivered as a download or a link to the e-mail address you give. The 14-day withdrawal period also applies to digital goods. The right of withdrawal lapses only if you have expressly consented to the delivery starting before the period has ended and confirmed that you then lose the right of withdrawal.'))));
    }
    if (shop.preorder) {
        parts.push(section('forhandsbestilling', t('Forhåndsbestilling', 'Pre-orders'),
            p(t('For varer som ikke er på lager ennå, oppgir vi forventet leveringstid i nettbutikken. Du får beskjed hvis den endres vesentlig, og kan da avbestille.', 'For goods that are not in stock yet, we state the expected delivery time in the web shop. You will be told if it changes significantly and can then cancel.'))));
    }
    if (shop.giftcards) {
        parts.push(section('gavekort', t('Gavekort', 'Gift cards'),
            p(t(`Et gavekort er gyldig i ${shop.giftcardMonths} måneder fra kjøpsdatoen. Verdien kan brukes på varer i nettbutikken og kan ikke byttes mot kontanter, bortsett fra der loven krever det. Du har angrerett på kjøp av gavekort etter reglene over.`, `A gift card is valid for ${shop.giftcardMonths} months from the date of purchase. The value can be used on goods in the web shop and cannot be exchanged for cash, except where the law requires it. You have a right of withdrawal on the purchase of a gift card under the rules above.`))));
    }
    if (shop.subscriptions) {
        parts.push(section('abonnement', t('Abonnement', 'Subscriptions'),
            p(t('Et abonnement fornyes automatisk for hver periode til du sier det opp. Prisen og perioden vises før du bestiller. Du kan si opp når som helst før neste periode starter, og oppsigelsen gjelder fra utløpet av perioden du allerede har betalt for. Angrefristen på 14 dager gjelder fra abonnementet starter.', 'A subscription renews automatically for each period until you cancel it. The price and the period are shown before you order. You can cancel at any time before the next period starts, and the cancellation takes effect at the end of the period you have already paid for. The 14-day withdrawal period runs from the start of the subscription.'))));
    }
    if (shop.bookings) {
        parts.push(section('timebestilling', t('Timebestilling', 'Bookings'),
            p(t(`Du kan avbestille eller flytte en time senest ${shop.cancelHours} timer før den starter. Senere avbestilling eller manglende oppmøte kan bli belastet etter prisen som ble vist da du bestilte. Angreretten gjelder ikke tidsbestemte tjenester som en bestilt time.`, `You can cancel or move a booking no later than ${shop.cancelHours} hours before it starts. Later cancellation or not showing up may be charged at the price shown when you booked. The right of withdrawal does not apply to services for a specific time, such as a booked appointment.`))));
    }
    const complaints = inputs.complaintsEmail || seller.email;
    parts.push(section('reklamasjon', t('Mangler og reklamasjon', 'Defects and complaints'),
        p(t('Hvis varen har en mangel, har du rett til å kreve retting eller omlevering, prisavslag eller å heve kjøpet, og i noen tilfeller erstatning. Reglene står i forbrukerkjøpsloven.', 'If the goods have a defect, you are entitled to demand repair or replacement, a price reduction or to cancel the purchase, and in some cases damages. The rules are in the Consumer Purchases Act (forbrukerkjøpsloven).')),
        p(t('Reklamasjonsfristen er to år fra du mottok varen, og fem år for varer som er ment å vare vesentlig lenger enn to år. Du må si fra innen rimelig tid etter at du oppdaget eller burde ha oppdaget mangelen. Du mister ikke retten til å klage ved å vente i to måneder, men du bør si fra så snart du kan.', 'The complaint period is two years from when you received the goods, and five years for goods intended to last significantly longer than two years. You must notify us within a reasonable time after you discovered or should have discovered the defect. Waiting up to two months is considered in time, but you should tell us as soon as you can.')),
        complaints ? p(t(`Send reklamasjonen til ${complaints}. Du får svar innen rimelig tid.`, `Send the complaint to ${complaints}. You will receive an answer within a reasonable time.`)) : p(t('Kontaktopplysningene til selger står øverst på siden. Du får svar innen rimelig tid.', 'The seller\'s contact details are at the top of this page. You will receive an answer within a reasonable time.'))));
    parts.push(section('personvern', t('Personopplysninger', 'Personal data'),
        p(t('Hvordan vi behandler personopplysningene dine, står i personvernerklæringen.', 'How we process your personal data is described in the privacy policy.')),
        `<p><a href="${esc(inputs.links.privacy)}">${esc(t('Personvernerklæring', 'Privacy policy'))}</a></p>`));
    parts.push(section('klage', t('Tvister', 'Disputes'),
        p(t('Vi vil løse uenighet med deg i minnelighet. Hvis dere ikke blir enige, kan du kontakte Forbrukertilsynet for veiledning og bringe saken inn for Forbrukerklageutvalget. Avtalen er underlagt norsk rett, og du beholder uansett rettighetene du har som forbruker i landet du bor.', 'We want to resolve any disagreement with you amicably. If you cannot agree, you can contact the Norwegian Consumer Authority (Forbrukertilsynet) for guidance and bring the matter before the Consumer Complaints Board (Forbrukerklageutvalget). The agreement is governed by Norwegian law, and you keep the consumer rights you have in the country where you live.'))));
    return { title: t('Salgsbetingelser', 'Terms of sale'), html: pageHtml(language, parts, inputs.extra.terms) };
}

// ------------------------------------------------------------------ privacy

function purposeRows(inputs, language) {
    const t = pick(language);
    const f = inputs.features;
    const rows = [];
    if (f.forms) {
        rows.push([t('Henvendelser og skjemaer', 'Enquiries and forms'), t('Navn, e-post, telefon og meldingen du skriver', 'Name, e-mail, phone and the message you write'), t('Å svare på henvendelsen din', 'To answer your enquiry'), t('Berettiget interesse (art. 6 nr. 1 bokstav f) eller å gjøre noe på forespørsel før en avtale (bokstav b)', 'Legitimate interest (Art. 6(1)(f)) or steps at your request before an agreement (point b)')]);
    }
    if (inputs.shop.sells) {
        rows.push([t('Bestillinger og levering', 'Orders and delivery'), t('Navn, adresse, e-post, telefon, bestilte varer og betalingsstatus', 'Name, address, e-mail, phone, ordered goods and payment status'), t('Å oppfylle avtalen, levere, gi kvittering og håndtere angrerett og reklamasjon', 'To fulfil the agreement, deliver, issue receipts and handle withdrawal and complaints'), t('Avtale (art. 6 nr. 1 bokstav b)', 'Contract (Art. 6(1)(b))')]);
        rows.push([t('Regnskap', 'Bookkeeping'), t('Ordre- og betalingsopplysninger', 'Order and payment details'), t('Å oppfylle regnskaps- og bokføringsplikt', 'To meet accounting and bookkeeping duties'), t('Rettslig forpliktelse (art. 6 nr. 1 bokstav c)', 'Legal obligation (Art. 6(1)(c))')]);
    }
    if (f.accounts) {
        rows.push([t('Min side', 'Account page'), t('E-post og ordrehistorikk', 'E-mail and order history'), t('Å la deg se bestillingene dine med en engangslenke', 'To let you see your orders with a one-time link'), t('Avtale (art. 6 nr. 1 bokstav b)', 'Contract (Art. 6(1)(b))')]);
    }
    if (f.bookings) {
        rows.push([t('Timebestilling', 'Bookings'), t('Navn, e-post, telefon og tidspunkt', 'Name, e-mail, phone and time'), t('Å gjennomføre timen og sende påminnelser', 'To carry out the appointment and send reminders'), t('Avtale (art. 6 nr. 1 bokstav b)', 'Contract (Art. 6(1)(b))')]);
    }
    if (f.giftcards || f.subscriptions) {
        rows.push([t('Gavekort og abonnement', 'Gift cards and subscriptions'), t('Navn, e-post og kjøpet', 'Name, e-mail and the purchase'), t('Å levere og fornye det du har kjøpt', 'To deliver and renew what you bought'), t('Avtale (art. 6 nr. 1 bokstav b)', 'Contract (Art. 6(1)(b))')]);
    }
    if (inputs.email.active) {
        if (inputs.email.newsletter) rows.push([t('Nyhetsbrev og tilbud', 'Newsletters and offers'), t('E-post og dokumentasjon på samtykket', 'E-mail and proof of your consent'), t('Å sende deg nyhetsbrev og tilbud du har sagt ja til', 'To send you the newsletters and offers you said yes to'), t('Samtykke (art. 6 nr. 1 bokstav a)', 'Consent (Art. 6(1)(a))')]);
        if (inputs.email.cartReminders) rows.push([t('Påminnelse om handlekurv', 'Cart reminders'), t('E-post og innholdet i handlekurven', 'E-mail and the contents of the cart'), t('Å minne deg om en bestilling du ikke fullførte, når du har krysset av for det', 'To remind you of an order you did not complete, when you ticked the box for it'), t('Samtykke (art. 6 nr. 1 bokstav a)', 'Consent (Art. 6(1)(a))')]);
        if (inputs.email.reviewRequests) rows.push([t('Spørsmål om omtale', 'Review requests'), t('E-post og hva du har kjøpt', 'E-mail and what you bought'), t('Å be om din vurdering etter et kjøp', 'To ask for your review after a purchase'), t('Samtykke (art. 6 nr. 1 bokstav a)', 'Consent (Art. 6(1)(a))')]);
    }
    if (f.reviews) {
        rows.push([t('Omtaler', 'Reviews'), t('Navn eller kallenavn, vurdering og tekst', 'Name or nickname, rating and text'), t('Å vise omtaler fra kunder', 'To show reviews from customers'), t('Berettiget interesse (art. 6 nr. 1 bokstav f)', 'Legitimate interest (Art. 6(1)(f))')]);
    }
    if (inputs.visitStatistics.on) {
        rows.push([t('Besøksstatistikk', 'Visit statistics'), t('En døgnnøkkel som ikke kan føres tilbake til deg, enhetstype, hvilken side du så og hvor du kom fra. Ingen informasjonskapsel og ingen lagring i nettleseren din uten samtykke', 'A daily key that cannot be traced back to you, device type, the page you viewed and where you came from. No cookie and no storage in your browser without consent'), t('Å forstå hvordan nettstedet brukes og forbedre det', 'To understand how the website is used and improve it'), t('Berettiget interesse (art. 6 nr. 1 bokstav f)', 'Legitimate interest (Art. 6(1)(f))')]);
    }
    if (inputs.tools.ga4 || inputs.tools.meta || inputs.tools.scripts) {
        rows.push([t('Statistikk og markedsføring med verktøy fra andre', 'Statistics and marketing with tools from others'), t('Nettleser- og bruksdata som verktøyene samler inn, via informasjonskapsler', 'Browser and usage data the tools collect, through cookies'), t('Å måle og forbedre nettstedet og annonser', 'To measure and improve the website and ads'), t('Samtykke (art. 6 nr. 1 bokstav a). Verktøyene lastes først etter at du har sagt ja', 'Consent (Art. 6(1)(a)). The tools load only after you have said yes')]);
    }
    rows.push([t('Drift, sikkerhet og sikkerhetskopier', 'Operation, security and backups'), t('Tekniske data og kopier av nettstedets data', 'Technical data and copies of the website data'), t('Å holde nettstedet i drift og trygt, og å kunne gjenopprette data', 'To keep the website running and safe, and to be able to restore data'), t('Berettiget interesse (art. 6 nr. 1 bokstav f)', 'Legitimate interest (Art. 6(1)(f))')]);
    return rows;
}

const RETENTION_LABEL = {
    leads: { nb: 'Henvendelser og kontakter', en: 'Enquiries and contacts' },
    submissions: { nb: 'Skjemasvar', en: 'Form submissions' },
    customers: { nb: 'Kunderegister', en: 'Customer register' },
    orders: { nb: 'Bestillinger', en: 'Orders' },
    checkouts: { nb: 'Påbegynte bestillinger', en: 'Started checkouts' },
    shop: { nb: 'Timer, gavekort, abonnement og omtaler', en: 'Bookings, gift cards, subscriptions and reviews' },
    email: { nb: 'E-postutsendelser og avmeldinger', en: 'E-mail sends and opt-outs' },
    backups: { nb: 'Sikkerhetskopier', en: 'Backups' },
    events: { nb: 'Hendelseslogg', en: 'Event log' },
    'analytics-events': { nb: 'Besøksstatistikk', en: 'Visit statistics' },
};

function retentionSentence(entry, language) {
    const t = pick(language);
    const period = periodText({ days: entry.days, months: entry.months }, language);
    if (entry.id === 'orders') return t('Så lenge regnskaps- og bokføringsreglene krever det (normalt fem år etter regnskapsårets slutt). Deretter fjernes opplysninger som kan knyttes til deg.', 'As long as the accounting and bookkeeping rules require (normally five years after the end of the financial year). After that, details that can be linked to you are removed.');
    if (entry.action === 'delete' && period) return t(`Slettes etter ${period}.`, `Deleted after ${period}.`);
    if (entry.action === 'expire' && period) return t(`Utløper etter ${period}. En sletting når kopiene først når de utløper.`, `Expire after ${period}. An erasure reaches the copies only when they expire.`);
    if (entry.action === 'pseudonymize') return t('Oppbevares så lenge regnskapsreglene krever det, uten e-postadressen din.', 'Kept as long as the accounting rules require, without your e-mail address.');
    if (entry.action === 'redact' && period) return t(`Opplysninger som kan knyttes til deg fjernes etter ${period}.`, `Details that can be linked to you are removed after ${period}.`);
    return t('Oppbevares så lenge det er nødvendig for formålet.', 'Kept for as long as necessary for the purpose.');
}

export function renderPrivacy(inputs) {
    const language = inputs.language;
    const t = pick(language);
    const seller = inputs.seller;
    const parts = [];
    parts.push(section('ansvarlig', t('Behandlingsansvarlig', 'Controller'),
        p(t(`${seller.name || inputs.siteName} er ansvarlig for behandlingen av personopplysningene på dette nettstedet.`, `${seller.name || inputs.siteName} is responsible for the processing of personal data on this website.`)),
        seller.orgNumber || seller.addressLine ? p([seller.orgNumber ? `${t('Org.nr.', 'Org. no.')} ${seller.orgNumber}` : '', seller.addressLine].filter(Boolean).join(' · ')) : '',
        contactLine(seller, language) ? p(contactLine(seller, language)) : ''));
    const rows = purposeRows(inputs, language);
    parts.push(section('formal', t('Hva vi behandler, hvorfor og på hvilket grunnlag', 'What we process, why and on what basis'),
        `<table><thead><tr><th>${esc(t('Bruk', 'Use'))}</th><th>${esc(t('Opplysninger', 'Data'))}</th><th>${esc(t('Formål', 'Purpose'))}</th><th>${esc(t('Rettslig grunnlag', 'Legal basis'))}</th></tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
        p(t('Du er ikke pliktig til å gi oss opplysninger, men uten dem kan vi ikke svare deg, levere bestillingen eller gi deg tjenesten du ber om.', 'You are not obliged to give us any data, but without it we cannot answer you, deliver the order or give you the service you ask for.'))));
    const procRows = inputs.processors.map((row) => `<li><strong>${esc(row.name)}</strong> (${esc(row.entity)}, ${esc(row.region[language])}): ${esc(row.role[language])}</li>`).join('');
    const clauses = inputs.clauses && inputs.clauses.show ? inputs.clauses : null;
    const clauseHtml = clauses
        ? clauses.clauses.map((clause) => `<h3>${esc(clause.title)}</h3>${clause.paragraphs.map(p).join('')}`).join('')
            + (clauses.subprocessors.length ? `<p>${esc(t('Asoldi bruker disse underleverandørene:', 'Asoldi uses these sub-processors:'))}</p><ul>${clauses.subprocessors.map((sub) => `<li><strong>${esc(sub.name)}</strong> (${esc(sub.entity)}, ${esc(sub.region)}${sub.transfer ? `; ${esc(sub.transfer)}` : ''}): ${esc(sub.role)}</li>`).join('')}</ul>` : '')
        : '';
    parts.push(section('mottakere', t('Hvem vi deler opplysninger med', 'Who we share data with'),
        p(t('Vi selger ikke personopplysningene dine. Vi bruker disse databehandlerne, som behandler opplysninger bare etter vår instruks:', 'We do not sell your personal data. We use these processors, who process data only on our instructions:')),
        procRows ? `<ul>${procRows}</ul>` : '',
        clauseHtml,
        p(t('Der en leverandør er utenfor EØS, skjer overføringen på grunnlag av EUs standardkontraktsvilkår eller en tilsvarende garanti. Vi gir opplysninger til myndigheter bare når loven krever det.', 'Where a provider is outside the EEA, the transfer is based on the EU standard contractual clauses or an equivalent safeguard. We disclose data to authorities only when the law requires it.'))));
    const retentionIds = new Set(inputs.retention.map((entry) => entry.id));
    // Visit statistics get their own sentence below, and only where the CMS runs the deletion; never a table row.
    const retentionList = inputs.retention.filter((entry) => RETENTION_LABEL[entry.id] && entry.id !== VISIT_STATISTICS_STORE);
    const vs = inputs.visitStatistics;
    parts.push(section('lagring', t('Hvor lenge vi oppbevarer opplysningene', 'How long we keep the data'),
        retentionList.length
            ? `<table><thead><tr><th>${esc(t('Hva', 'What'))}</th><th>${esc(t('Oppbevaring', 'Retention'))}</th></tr></thead><tbody>${retentionList.map((entry) => `<tr data-store="${esc(entry.id)}"><td>${esc(RETENTION_LABEL[entry.id][language])}</td><td>${esc(retentionSentence(entry, language))}</td></tr>`).join('')}</tbody></table>`
            : '',
        vs.on && vs.months ? `<p data-visit-statistics-retention>${esc(t(`Besøksstatistikken slettes etter ${periodText({ months: vs.months }, language)}.`, `Visit statistics are deleted after ${periodText({ months: vs.months }, language)}.`))}</p>` : '',
        retentionIds.size === 0 ? p(t('Vi oppbevarer opplysninger bare så lenge det er nødvendig for formålet eller loven krever det.', 'We keep data only as long as necessary for the purpose or as the law requires.')) : ''));
    if (inputs.features.reviews) {
        parts.push(section('omtaler', t('Slik verifiserer vi omtaler', 'How we verify reviews'),
            p(t('Omtaler kontrolleres før de vises. Vi viser om en omtale kommer fra en kunde som har logget inn på Min side. En omtale uten slik bekreftelse vises som ubekreftet. Vi avviser omtaler som er useriøse, ulovlige, inneholder personopplysninger om andre eller ikke handler om virksomheten, og vi fjerner eller endrer ikke omtaler for å gjøre dem mer positive. Du kan be om å få din omtale slettet.', 'Reviews are checked before they are shown. We show whether a review comes from a customer who has signed in to the account page. A review without such confirmation is shown as unverified. We reject reviews that are spam, unlawful, contain personal data about others or are not about the business, and we do not remove or change reviews to make them more positive. You can ask for your review to be deleted.')),
            inputs.features.reviewsGoogle ? p(t('Omtaler fra Google hentes fra Googles egen tjeneste og vises slik Google har publisert dem.', 'Reviews from Google are fetched from Google\'s own service and shown as Google published them.')) : ''));
    }
    parts.push(section('rettigheter', t('Rettighetene dine', 'Your rights'),
        p(t('Du har rett til innsyn i opplysningene vi har om deg, til å få dem rettet eller slettet, til å begrense eller protestere mot behandlingen, til å få dem utlevert i et vanlig format (dataportabilitet), og til å trekke tilbake et samtykke når som helst. Å trekke tilbake et samtykke påvirker ikke behandlingen før du trakk det tilbake.', 'You have the right to access the data we hold about you, to have it corrected or erased, to restrict or object to the processing, to receive it in a common format (data portability), and to withdraw a consent at any time. Withdrawing a consent does not affect the processing before you withdrew it.')),
        seller.email ? p(t(`Send forespørselen til ${seller.email}. Vi svarer senest innen en måned.`, `Send your request to ${seller.email}. We answer within one month at the latest.`)) : p(t('Send forespørselen til kontaktadressen over. Vi svarer senest innen en måned.', 'Send your request to the contact address above. We answer within one month at the latest.')),
        p(t('Du kan klage til Datatilsynet (datatilsynet.no) hvis du mener at vi behandler personopplysningene dine i strid med regelverket.', 'You can complain to the Norwegian Data Protection Authority (Datatilsynet, datatilsynet.no) if you believe we process your personal data in breach of the rules.'))));
    parts.push(section('kapsler', t('Informasjonskapsler', 'Cookies'),
        p(t('Hvilke informasjonskapsler vi bruker og hvordan du endrer valgene dine, står på siden om informasjonskapsler.', 'Which cookies we use and how you change your choices is described on the cookies page.')),
        `<p><a href="${esc(inputs.links.cookies)}">${esc(t('Informasjonskapsler', 'Cookies'))}</a></p>`));
    parts.push(section('endringer', t('Endringer', 'Changes'),
        p(t('Vi oppdaterer denne erklæringen når behandlingen endres. Versjonsnummeret og datoen nederst viser siste endring.', 'We update this policy when the processing changes. The version number and the date at the bottom show the latest change.'))));
    return { title: t('Personvernerklæring', 'Privacy policy'), html: pageHtml(language, parts, inputs.extra.privacy) };
}

// ------------------------------------------------------------------ cookies

const CATEGORY_LABEL = {
    necessary: { nb: 'Nødvendige', en: 'Necessary' },
    analytics: { nb: 'Statistikk', en: 'Statistics' },
    marketing: { nb: 'Markedsføring', en: 'Marketing' },
};

function lifetimeText(maxAgeSec, language) {
    const t = pick(language);
    if (maxAgeSec < 86_400) {
        const hours = Math.round(maxAgeSec / 3600);
        return t(`${hours} ${hours === 1 ? 'time' : 'timer'}`, `${hours} ${hours === 1 ? 'hour' : 'hours'}`);
    }
    const days = Math.round(maxAgeSec / 86_400);
    if (days >= 360) {
        const months = Math.round(days / 30);
        return t(`${months} måneder`, `${months} months`);
    }
    return t(`${days} dager`, `${days} days`);
}

export function renderCookies(inputs) {
    const language = inputs.language;
    const t = pick(language);
    const rows = inputs.cookies;
    const parts = [];
    parts.push(section('om', t('Om informasjonskapsler', 'About cookies'),
        p(t('En informasjonskapsel (cookie) er en liten tekstfil som nettleseren din lagrer. Vi bruker de nødvendige for at nettstedet skal virke. Alle andre bruker vi bare hvis du har sagt ja. Du kan si nei og likevel bruke hele nettstedet.', 'A cookie is a small text file your browser stores. We use the necessary ones for the website to work. We use all others only if you have said yes. You can say no and still use the whole website.'))));
    for (const category of ['necessary', 'analytics', 'marketing']) {
        const list = rows.filter((row) => row.category === category);
        if (!list.length) continue;
        const table = `<table><thead><tr><th>${esc(t('Navn', 'Name'))}</th><th>${esc(t('Hvem setter den', 'Set by'))}</th><th>${esc(t('Formål', 'Purpose'))}</th><th>${esc(t('Varighet', 'Lifetime'))}</th></tr></thead><tbody>${list.map((row) => `<tr data-cookie="${esc(row.name)}" data-party="${row.party === 'first' ? 'first' : 'third'}"><td><code>${esc(row.name)}</code></td><td>${esc(row.party === 'first' ? t('Dette nettstedet', 'This website') : row.party)}</td><td>${esc(row.purpose[language])}</td><td>${esc(lifetimeText(row.maxAgeSec, language))}</td></tr>`).join('')}</tbody></table>`;
        parts.push(section(`kategori-${category}`, CATEGORY_LABEL[category][language], table,
            category === 'necessary' ? p(t('Disse trengs for at nettstedet skal virke og krever ikke samtykke.', 'These are needed for the website to work and do not require consent.')) : ''));
    }
    if (inputs.tools.scripts) {
        parts.push(section('andre-verktoy', t('Andre verktøy på dette nettstedet', 'Other tools on this website'),
            p(t('Eieren har lagt til egne verktøy som kan sette informasjonskapsler. De lastes først etter at du har sagt ja til kategorien de hører til. Navnene og varigheten bestemmes av leverandøren av verktøyet.', 'The owner has added tools of their own that may set cookies. They load only after you have said yes to the category they belong to. The names and lifetimes are decided by the tool\'s provider.'))));
    }
    if (inputs.embeds) {
        parts.push(section('innebygd', t('Innebygd innhold', 'Embedded content'),
            p(t('Innhold fra andre, for eksempel kart og videoer, lastes først når du trykker på knappen for å vise det. Da kan leverandøren sette egne informasjonskapsler.', 'Content from others, for example maps and videos, loads only when you press the button to show it. The provider can then set cookies of its own.'))));
    }
    parts.push(section('valg', t('Endre valgene dine', 'Change your choices'),
        p(t('Du kan endre eller trekke tilbake valget ditt når som helst. Valget lagres i 180 dager.', 'You can change or withdraw your choice at any time. The choice is stored for 180 days.')),
        `<p><button type="button" data-cms-slot="consent.open">${esc(t('Endre samtykke', 'Change consent'))}</button></p>`,
        `<p><a href="${esc(inputs.links.privacy)}">${esc(t('Personvernerklæring', 'Privacy policy'))}</a></p>`));
    return { title: t('Informasjonskapsler', 'Cookies'), html: pageHtml(language, parts, inputs.extra.cookies) };
}

export const RENDERERS = Object.freeze({ terms: renderTerms, privacy: renderPrivacy, cookies: renderCookies });
