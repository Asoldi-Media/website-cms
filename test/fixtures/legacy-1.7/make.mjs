/**
 * Writes a synthetic CMS 1.7 data directory into the folder given as the first argument. Fixed
 * salts and a fixed clock, so a second run writes the same bytes. Invented shop only. The test
 * writes it into a temporary folder; the files are not kept in the repo (a users or admin file
 * there would look like a real data file to the public-repo scan).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import bcrypt from 'bcryptjs';
import { writePayments as writePayments17 } from './payments-1.7.2.mjs';

if (!process.argv[2])
    throw new Error('Usage: node make.mjs <output folder>');
const ROOT = process.argv[2];
const CMS = join(ROOT, 'cms');
const AT = '2024-06-01T12:00:00.000Z';

function passwordHash(password, n) {
    const salt = `$2a$08$01234567890123456789${String(n).padStart(2, '0')}`;
    if (salt.length !== 29)
        throw new Error(`Bad salt length ${salt.length}`);
    return bcrypt.hashSync(password, salt);
}

function mod11Fails(org) {
    const weights = [3, 2, 7, 6, 5, 4, 3, 2];
    const digits = String(org).split('').map(Number);
    const sum = weights.reduce((total, weight, index) => total + weight * digits[index], 0);
    const check = (11 - (sum % 11)) % 11;
    return check === 10 || check !== digits[8];
}

function vatMajor(amount, rate) {
    const gross = Math.round(Number(amount) * 100);
    const tax = gross - Math.round(gross / (1 + rate / 100));
    return (tax / 100).toFixed(2);
}

function writeJson(path, value) {
    writeFileSync(path, JSON.stringify(value, null, 2));
}

function stamp(index, hours = 0) {
    const at = new Date(Date.UTC(2024, 2, 1, hours, index, 0));
    return at.toISOString();
}

/** Reserved 4000xxxx numbers that use only the digits 0 and 1. */
function phone(n) {
    const tail = (Number(n) >>> 0).toString(2).padStart(4, '0').slice(-4);
    return `4000${tail}`;
}

const categories = [
    { id: 'cat-utstyr', name: 'Utstyr', rate: 25 },
    { id: 'cat-klar', name: 'Klar', rate: 25 },
    { id: 'cat-mat', name: 'Mat', rate: 15 },
    { id: 'cat-drikke', name: 'Drikke', rate: 15 },
].map((row, index) => ({
    id: row.id,
    name: row.name,
    sortOrder: index,
    createdAt: AT,
    updatedAt: AT,
    rate: row.rate,
}));

const products = [];
for (let i = 0; i < 20; i += 1) {
    const category = categories[Math.floor(i / 5)];
    const at = stamp(i);
    products.push({
        id: `prod-${String(i + 1).padStart(2, '0')}`,
        name: `Testvare ${String(i + 1).padStart(2, '0')}`,
        price: 100 + (i + 1) * 25,
        comparePrice: '',
        contactInsteadOfPrice: false,
        description: `Syntetisk vare ${i + 1} fra Testbutikken.`,
        imageUrl: '',
        categoryId: category.id,
        allergens: '',
        subtitle: '',
        included: [],
        bullets: [],
        extraTexts: [],
        extraOptions: i === 0 ? [{ name: 'Gaveeske', price: '20' }] : [],
        cta: '',
        productType: 'normal',
        stockQty: 8 + (i % 5),
        soldOut: false,
        sortOrder: i,
        createdAt: at,
        updatedAt: at,
        rate: category.rate,
    });
}

const STATUSES = ['new', 'confirmed', 'packed', 'shipped', 'completed', 'cancelled'];
const orders = [];
for (let i = 0; i < 30; i += 1) {
    const product = products[i % 20];
    const quantity = (i % 3) + 1;
    let amount = product.price * quantity;
    const additions = [{ name: `MVA ${product.rate} %`, checked: true, price: '' }];
    if (i === 8) {
        amount -= 40;
        additions.push({ name: 'Rabatt', checked: true, price: '-40' });
    }
    additions[0].price = vatMajor(amount, product.rate);
    const at = stamp(i, 8);
    const refunded = i === 5;
    orders.push({
        id: `ord-${String(i + 1).padStart(2, '0')}`,
        customerName: `Test Kunde ${String((i % 15) + 1).padStart(2, '0')}`,
        customerEmail: `kunde${String((i % 15) + 1).padStart(2, '0')}@example.no`,
        customerPhone: phone((i % 15) + 1),
        productId: product.id,
        productName: product.name,
        quantity,
        amount,
        currency: 'NOK',
        purchasedAt: at,
        customNote: refunded ? 'Refundert' : '',
        additions,
        additionalServices: [],
        status: refunded ? 'cancelled' : STATUSES[i % STATUSES.length],
        preset: 'normal',
        bookingFrom: '',
        bookingTo: '',
        shippingAddress: {
            line: 'Eksempelveien 1',
            postal: '0999',
            city: 'Eksempelby',
            country: 'NO',
        },
        createdAt: at,
        updatedAt: at,
    });
}

const adminHash = passwordHash('admin-pass-4000', 0);
const users = [];
for (let i = 0; i < 15; i += 1) {
    const n = String(i + 1).padStart(2, '0');
    const at = stamp(i, 1);
    users.push({
        id: `user-${n}`,
        username: `kunde${n}`,
        passwordHash: passwordHash('test-pass-4000', i + 1),
        name: `Test Kunde ${n}`,
        email: `kunde${n}@example.no`,
        avatarUrl: '',
        rank: 'member',
        createdAt: at,
    });
}

const lists = [
    { id: 'list-nyheter', name: 'Nyheter', slug: 'nyheter', createdAt: AT, updatedAt: AT },
    { id: 'list-tips', name: 'Tips', slug: 'tips', createdAt: AT, updatedAt: AT },
];

const leads = [];
for (let i = 0; i < 10; i += 1) {
    const n = String(i + 1).padStart(2, '0');
    const at = stamp(i, 2);
    const accept = i % 2 === 0;
    leads.push({
        id: `lead-${n}`,
        listId: i % 2 === 0 ? 'list-nyheter' : 'list-tips',
        name: `Lead Person ${n}`,
        email: `lead${n}@example.no`,
        sms: phone(i + 1),
        whatsapp: '',
        language: 'nb',
        signupAt: at,
        marketingAccept: accept,
        marketingAcceptAt: accept ? at : '',
        source: 'nettside',
        formId: 'form-nyheter',
        extra: i === 0 ? { comment: 'Syntetisk notat' } : {},
        createdAt: at,
        updatedAt: at,
    });
}

const submissions = [];
for (let i = 0; i < 6; i += 1) {
    const n = String(i + 1).padStart(2, '0');
    const at = stamp(i, 3);
    submissions.push({
        id: `sub-${n}`,
        formId: 'form-kontakt',
        formLabel: 'Kontakt',
        purpose: 'contact',
        page: '/om-oss',
        name: `Innsender ${n}`,
        email: `innsending${n}@example.no`,
        sms: phone(i + 1),
        subject: `Spor ${n}`,
        message: `Syntetisk melding ${n}.`,
        company: 'Testbutikken AS',
        extra: {},
        read: i % 2 === 0,
        forwarded: false,
        createdAt: at,
    });
}

const posts = [1, 2, 3].map((n) => {
    const at = stamp(n, 4);
    return {
        id: `post-0${n}`,
        title: `Testinnlegg ${n}`,
        slug: `testinnlegg-${n}`,
        status: 'published',
        scheduledAt: '',
        publishedAt: at,
        authorId: 'user-01',
        authorName: 'Test Kunde 01',
        blocks: [{ id: `block-${n}`, type: 'text', text: `Syntetisk innlegg nummer ${n} for Testbutikken.` }],
        createdAt: at,
        updatedAt: at,
    };
});

const settings = {
    orderPreset: 'normal',
    currency: 'nok',
    country: 'NO',
    seller: {
        legalName: 'Testbutikken AS',
        orgNumber: '123456789',
        vatRegistered: true,
        foretaksregisteret: false,
        address: 'Eksempelveien 1',
        postal: '0999',
        city: 'Eksempelby',
        email: 'post@example.no',
        phone: '40001000',
    },
    shipping: {
        zones: [{
            id: 'zone-no',
            name: 'Norge',
            countries: ['NO'],
            methods: [{ id: 'm-post', type: 'flat', name: 'Post', price: 49, enabled: true }],
        }],
    },
};

const analytics = {
    measurementId: 'G-TEST1702',
    propertyId: '000000000',
    domain: 'example.no',
    dnsTxtName: '_asoldi-analytics',
    dnsTxtValue: 'asoldi-site=0123456789abcdef012345',
    verified: false,
    verifiedAt: '',
    lastError: '',
    createdAt: AT,
    updatedAt: AT,
};

const seed = {
    version: 1,
    generatedAt: AT,
    site: { name: 'Testbutikken AS', language: 'nb', domain: 'example.no' },
    sourceStep: 'hookup',
    lists: [
        { id: 'list-nyheter', name: 'Nyheter', slug: 'nyheter', description: 'Nyheter fra butikken' },
        { id: 'list-tips', name: 'Tips', slug: 'tips', description: 'Tips og bruk' },
    ],
    forms: [
        {
            id: 'form-nyheter',
            label: 'Nyhetsbrev',
            purpose: 'newsletter',
            destination: { type: 'list', listId: 'list-nyheter' },
            fieldMap: { epost: 'email', navn: 'name' },
            notify: false,
            successMessage: 'Takk.',
            fields: [{ key: 'epost', name: 'epost', type: 'email', label: 'E-post', required: true }],
            pages: ['/'],
            reviewed: true,
        },
        {
            id: 'form-kontakt',
            label: 'Kontakt',
            purpose: 'contact',
            destination: { type: 'inbox', listId: '' },
            fieldMap: { epost: 'email', melding: 'message' },
            notify: false,
            successMessage: 'Takk.',
            fields: [{ key: 'melding', name: 'melding', type: 'textarea', label: 'Melding', required: true }],
            pages: ['/om-oss'],
            reviewed: true,
        },
    ],
    pages: [
        { route: '/', title: 'Hjem', navLabel: 'Hjem', kind: 'home', isTemplate: false, inNav: true },
        { route: '/om-oss', title: 'Om oss', navLabel: 'Om oss', kind: 'about', isTemplate: false, inNav: true },
        { route: '/butikk', title: 'Butikk', navLabel: 'Butikk', kind: 'product-index', isTemplate: false, inNav: true },
        { route: '/butikk/:id', title: 'Produkt', navLabel: 'Produkt', kind: 'product-page', isTemplate: true, inNav: false },
        { route: '/blogg', title: 'Blogg', navLabel: 'Blogg', kind: 'blog-index', isTemplate: false, inNav: true },
        { route: '/blogg/:slug', title: 'Innlegg', navLabel: 'Innlegg', kind: 'blog-post', isTemplate: true, inNav: false },
        { route: '/vilkar', title: 'Vilkar', navLabel: 'Vilkar', kind: 'legal', isTemplate: false, inNav: true },
    ],
};

if (!mod11Fails(settings.seller.orgNumber))
    throw new Error('Org number unexpectedly passes MOD11');
if (products.length !== 20 || categories.length !== 4 || orders.length !== 30 || users.length !== 15)
    throw new Error('Wrong fixture counts');
if (orders.filter((row) => row.customNote === 'Refundert').length !== 1)
    throw new Error('Expected one refunded order');
if (orders.filter((row) => (row.additions || []).some((item) => item.name === 'Rabatt')).length !== 1)
    throw new Error('Expected one discount');
if (!orders.some((row) => row.additions.some((item) => item.name.includes('15'))) || !orders.some((row) => row.additions.some((item) => item.name.includes('25'))))
    throw new Error('Expected both VAT rates');
if (!bcrypt.compareSync('test-pass-4000', users[0].passwordHash))
    throw new Error('Customer password does not match the stored hash');
if (!bcrypt.compareSync('admin-pass-4000', adminHash))
    throw new Error('Admin password does not match the stored hash');

/** CMS 1.7.2 `writePayments`, so the file has exactly the fields that version writes. */
function writePaymentsLike17(dataPath) {
    const RealDate = globalThis.Date;
    class Fixed extends RealDate {
        constructor(...args) {
            super(...(args.length ? args : [AT]));
        }
        static now() {
            return RealDate.parse(AT);
        }
        static parse(value) {
            return RealDate.parse(value);
        }
        static UTC(...args) {
            return RealDate.UTC(...args);
        }
    }
    globalThis.Date = Fixed;
    try {
        writePayments17(dataPath, {
            stripe: { enabled: true, connected: false, accountId: '', status: 'not_started', updatedAt: AT },
            paypal: { enabled: true, connected: true, accountId: 'merchant-example-1702', merchantId: 'merchant-example-1702', status: 'complete', updatedAt: AT },
            createdAt: AT,
            updatedAt: AT,
        });
    }
    finally {
        globalThis.Date = RealDate;
    }
}

mkdirSync(CMS, { recursive: true });
const publicProduct = ({ rate, ...row }) => row;
const publicCategory = ({ rate, ...row }) => row;
writeJson(join(CMS, 'products.json'), products.map(publicProduct));
writeJson(join(CMS, 'categories.json'), categories.map(publicCategory));
writeJson(join(CMS, 'orders.json'), orders);
writeJson(join(CMS, 'users.json'), users);
writeJson(join(CMS, 'admin.json'), { username: 'admin', passwordHash: adminHash });
writeJson(join(CMS, 'settings.json'), settings);
writeJson(join(CMS, 'lists.json'), lists);
writeJson(join(CMS, 'leads.json'), leads);
writeJson(join(CMS, 'submissions.json'), submissions);
writeJson(join(CMS, 'posts.json'), posts);
writeJson(join(CMS, 'analytics.json'), analytics);
writePaymentsLike17(ROOT);
const writtenPayments = JSON.parse(readFileSync(join(CMS, 'payments.json'), 'utf8'));
if (writtenPayments.stripe.livemode !== false || writtenPayments.paypal.livemode !== false)
    throw new Error('1.7.2 payments must store livemode false');
if (typeof writtenPayments.stripe.platformReady !== 'boolean' || typeof writtenPayments.paypal.platformReady !== 'boolean')
    throw new Error('1.7.2 payments must store platformReady');
writeJson(join(ROOT, 'cms.site.json'), seed);
console.log(`Wrote ${ROOT}`);
