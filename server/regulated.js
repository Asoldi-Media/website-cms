/**
 * Regulated-category handling: what may reach public view on a site that sells or writes about regulated goods.
 *
 * Dark by default: nothing here acts unless the site's `compliance` settings section says `regulated: true`
 * (a product or a category can also be flagged by the owner). A site without it behaves exactly as before.
 *
 *  - A regulated product is held (not public) until the owner records a sign-off for its current content.
 *    The sign-off names the person, the time and the legal basis and is tied to a hash of what was signed, so
 *    changing a price, a name or a description makes the old sign-off stop counting.
 *  - On a regulated site every post that would become public waits as pending until an owner approves it.
 *  - Text is checked against a committed lexicon (regulated substances, disease and cure wording). A health claim
 *    passes only word for word from the authorised-claims register; a claim that is one word off is refused.
 *    Terms in the refusal are listed so the writer can fix them.
 *
 * The lexicon is the fallback path of the hub's claims check (the same word lists); it needs no network.
 */
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { htmlToText } from './sanitize.js';

// ----------------------------------------------------------------------------- lexicon

const SUBSTANCES = Object.freeze([
    ['melatonin', ['melatonin', 'melatonine', 'circadin']],
    ['semaglutide', ['semaglutid', 'semaglutide', 'ozempic', 'wegovy', 'rybelsus']],
    ['liraglutide', ['liraglutid', 'liraglutide', 'saxenda', 'victoza']],
    ['botulinum-toxin', ['botulinumtoksin', 'botulinum toxin', 'botox', 'dysport']],
    ['isotretinoin', ['isotretinoin', 'roaccutan', 'accutane']],
    ['finasteride', ['finasterid', 'finasteride', 'propecia']],
    ['sildenafil', ['sildenafil', 'viagra']],
    ['tadalafil', ['tadalafil', 'cialis']],
]);

const DISEASES = Object.freeze([
    'demens', 'demente', 'alzheimer', 'kreft', 'diabetes', 'diabetiker', 'diabetisk', 'depresjon', 'deprimert', 'depressiv',
    'angstlidelse', 'hjerteinfarkt', 'hjerte- og karsykdom', 'hjerte- og karsykdommer', 'høyt blodtrykk', 'hypertensjon',
    'hypertensiv', 'høyt kolesterol', 'osteoporose', 'benskjørhet', 'artrose', 'revmatisme', 'revmatiker', 'astma',
    'astmatiker', 'kols', 'parkinson', 'multippel sklerose', 'migrene', 'epilepsi', 'epileptiker', 'søvnløshet', 'insomni',
    'adhd', 'covid', 'influensa',
    'dementia', 'demented', 'cancer', 'diabetic', 'diabetics', 'depression', 'depressed', 'depressive', 'anxiety disorder',
    'heart attack', 'cardiovascular disease', 'high blood pressure', 'hypertension', 'high cholesterol', 'arthritis',
    'arthritic', 'asthma', 'copd', 'multiple sclerosis', 'migraine', 'epilepsy', 'epileptic', 'insomnia', 'influenza',
]);

const TREAT_WORDING = Object.freeze([
    'helbreder', 'kurerer', 'kurerer sykdom', 'forebygger sykdom', 'forebygger kreft', 'behandler sykdom', 'behandler',
    'lindrer sykdom', 'bot mot', 'mot sykdom', 'beskytter mot sykdom', 'reduserer risikoen for sykdom', 'stopper sykdom',
    'cures', 'heals', 'prevents disease', 'prevents cancer', 'treats disease', 'treats', 'relieves disease',
    'protects against disease', 'reduces the risk of disease', 'remedy for', 'stops disease',
]);

/** Terms that must match a whole word whatever their length. */
const WHOLE_WORD = Object.freeze(['behandler', 'treats']);

/** The authorised health claims every site may use word for word (a subset of the EU register). */
export const BUILT_IN_CLAIMS = Object.freeze([
    { id: 'creatine-performance', terms: ['kreatin', 'creatine'], texts: ['Kreatin øker fysisk prestasjon ved gjentatte korte perioder med høyintensiv trening', 'Creatine increases physical performance in successive bursts of short-term, high intensity exercise'] },
    { id: 'caffeine-alertness', terms: ['koffein', 'caffeine'], texts: ['Koffein bidrar til økt våkenhet', 'Caffeine helps to increase alertness'] },
    { id: 'vitamin-d-immune', terms: ['vitamin d'], texts: ['Vitamin D bidrar til normal funksjon av immunsystemet', 'Vitamin D contributes to the normal function of the immune system'] },
    { id: 'vitamin-c-immune', terms: ['vitamin c'], texts: ['Vitamin C bidrar til normal funksjon av immunsystemet', 'Vitamin C contributes to the normal function of the immune system'] },
    { id: 'magnesium-fatigue', terms: ['magnesium'], texts: ['Magnesium bidrar til å redusere tretthet og utmattelse', 'Magnesium contributes to a reduction of tiredness and fatigue'] },
]);

/** Words that turn a sentence naming a nutrient into a health claim. */
const CLAIM_VERBS = Object.freeze([
    'bidrar', 'øker', 'reduserer', 'styrker', 'forbedrer', 'fremmer', 'beskytter', 'hjelper', 'støtter', 'senker',
    'contributes', 'increases', 'reduces', 'improves', 'boosts', 'supports', 'helps', 'strengthens', 'protects', 'promotes', 'lowers',
]);

const CLAIM_CLOSE = 0.75;

/** Lower case, no punctuation, single spaces (letters and digits of any script stay). */
export function normalizeText(value) {
    return String(value ?? '')
        .normalize('NFKC')
        .replace(/\p{Cf}+/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const reCache = new Map();
function boundaryRe(term, whole) {
    const n = normalizeText(term);
    const key = `${whole ? 'w' : 's'}\n${n}`;
    let re = reCache.get(key);
    if (!re) {
        re = new RegExp(whole ? `(?:^| )${escapeRe(n)}(?: |$)` : `(?:^| )${escapeRe(n)}`, 'u');
        reCache.set(key, re);
    }
    return re;
}

let compiled = null;
function lexicon() {
    if (compiled)
        return compiled;
    const whole = new Set(WHOLE_WORD.map(normalizeText));
    const list = [];
    for (const [id, terms] of SUBSTANCES) {
        for (const term of terms)
            list.push({ kind: 'substance', id, term, re: boundaryRe(term, false) });
    }
    for (const term of [...DISEASES, ...TREAT_WORDING]) {
        const n = normalizeText(term);
        list.push({ kind: 'disease', id: term, term, re: boundaryRe(term, n.length <= 5 || whole.has(n)) });
    }
    compiled = list;
    return list;
}

function editDistance(a, b) {
    if (a === b)
        return 0;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i += 1) {
        const cur = [i];
        for (let j = 1; j <= b.length; j += 1)
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = cur;
    }
    return prev[b.length];
}

const similarity = (a, b) => {
    const max = Math.max(a.length, b.length);
    return max ? 1 - editDistance(a, b) / max : 0;
};

/** Plain sentences of a text that may carry markup. */
const CONNECTORS = new Set(['og', 'and', 'samt', '&']);

function sentencesOf(text) {
    return htmlToText(String(text ?? '').replace(/<\/(p|div|li|h[1-6]|blockquote)>|<br\s*\/?>/gi, '. '))
        .split(/(?<=[.!?:;])\s+|\n+/u)
        .map((part) => part.trim())
        .filter(Boolean);
}

/** The authorised wordings (built in plus the site's own register), normalised and ready to compare. */
function registerOf(siteClaims) {
    const out = [];
    for (const claim of BUILT_IN_CLAIMS) {
        for (const text of claim.texts)
            out.push({ text: normalizeText(text), terms: claim.terms });
    }
    for (const text of Array.isArray(siteClaims) ? siteClaims : []) {
        const n = normalizeText(typeof text === 'string' ? text : text?.text);
        if (n)
            out.push({ text: n, terms: [] });
    }
    return out;
}

/**
 * Checks plain or HTML texts. Substance names and disease or cure wording are refused; a health claim passes only
 * when it sits word for word in the authorised register. Returns every hit once, with the term to show the writer.
 * @param {string|string[]} texts
 * @param {{authorisedClaims?: string[]}} [options]
 * @returns {{ok: boolean, hits: {kind: 'substance'|'disease'|'claim', term: string}[], terms: string[]}}
 */
export function checkClaims(texts, { authorisedClaims = [] } = {}) {
    const register = registerOf(authorisedClaims);
    const nutrientTerms = [...new Set(register.flatMap((row) => row.terms).map(normalizeText))];
    const hits = [];
    const seen = new Set();
    const add = (kind, term) => {
        const key = `${kind}\n${term}`;
        if (seen.has(key))
            return;
        seen.add(key);
        hits.push({ kind, term });
    };
    for (const text of Array.isArray(texts) ? texts : [texts]) {
        for (const sentence of sentencesOf(text)) {
            let n = ` ${normalizeText(sentence)} `;
            let authorised = false;
            for (const row of register) {
                const at = n.indexOf(` ${row.text} `);
                if (at >= 0) {
                    authorised = true;
                    n = `${n.slice(0, at + 1)}${n.slice(at + 1 + row.text.length)}`;
                }
            }
            const words = n.trim().split(' ').filter(Boolean);
            const flat = words.join(' ');
            for (const entry of lexicon()) {
                if (entry.re.test(flat))
                    add(entry.kind, entry.term);
            }
            if (authorised) {
                // An authorised wording passes only as the whole sentence: anything left beside it is a further claim.
                const rest = words.filter((w) => !CONNECTORS.has(w));
                if (rest.length)
                    add('claim', sentence.slice(0, 120));
                continue;
            }
            if (!words.length)
                continue;
            // A sentence that is almost an authorised claim, or names a nutrient with a claim verb, is a claim that is not in the register.
            let close = '';
            for (const row of register) {
                const size = row.text.split(' ').length;
                for (let len = Math.max(2, size - 1); len <= size + 1 && !close; len += 1) {
                    for (let i = 0; i + len <= words.length; i += 1) {
                        if (similarity(words.slice(i, i + len).join(' '), row.text) >= CLAIM_CLOSE) {
                            close = words.slice(i, i + len).join(' ');
                            break;
                        }
                    }
                }
                if (close)
                    break;
            }
            if (close) {
                add('claim', close);
                continue;
            }
            const names = nutrientTerms.some((term) => boundaryRe(term, false).test(flat));
            const verb = CLAIM_VERBS.find((word) => boundaryRe(word, true).test(flat));
            if (names && verb)
                add('claim', sentence.slice(0, 120));
        }
    }
    return { ok: hits.length === 0, hits, terms: hits.map((hit) => hit.term) };
}

/** Just the regulated substance hits of a text (a product that names one needs a sign-off). */
export function substanceTerms(texts) {
    const found = [];
    for (const text of Array.isArray(texts) ? texts : [texts]) {
        const flat = normalizeText(htmlToText(String(text ?? '')));
        for (const entry of lexicon()) {
            if (entry.kind === 'substance' && entry.re.test(flat) && !found.includes(entry.term))
                found.push(entry.term);
        }
    }
    return found;
}

// ----------------------------------------------------------------------------- policy

/** The site's compliance settings, normalised. `active` is false for a site that is not regulated (everything is a no-op). */
export function readPolicy(sections) {
    const raw = sections?.compliance && typeof sections.compliance === 'object' ? sections.compliance : {};
    const categories = (Array.isArray(raw.categories) ? raw.categories : []).map((c) => normalizeText(c)).filter(Boolean);
    const claims = (Array.isArray(raw.authorisedClaims) ? raw.authorisedClaims : []).map((c) => String(c ?? '').trim()).filter(Boolean);
    return {
        active: raw.regulated === true,
        approvalRequired: raw.approvalRequired !== false,
        categories,
        authorisedClaims: claims,
    };
}

function productTexts(product) {
    return [product?.name, product?.subtitle, product?.description, ...(Array.isArray(product?.included) ? product.included : [])];
}

/** The text a product shows that a claims check reads (name, subtitle, description, bullet list, category names). */
export function productClaimTexts(product, categoryNames = []) {
    return [...productTexts(product), ...categoryNames];
}

/**
 * Is a product regulated: flagged by the owner, in a category the site lists as regulated, or (on a regulated site)
 * naming a regulated substance.
 * @param {object} product
 * @param {{policy: object, flagged?: Set<string>|string[], categoryNames?: string[]}} context
 */
export function isRegulatedProduct(product, { policy, flagged = [], categoryNames = [] }) {
    if (!product || !policy?.active)
        return false;
    if (new Set(flagged).has(product.id))
        return true;
    const names = categoryNames.map(normalizeText);
    if (policy.categories.length && names.some((name) => policy.categories.includes(name)))
        return true;
    return substanceTerms(productTexts(product)).length > 0;
}

/** Fields a sign-off covers: what the shopper reads and pays. Status, stock and timestamps are not part of it. */
function signedShape(product) {
    return {
        id: product.id,
        name: product.name,
        price: product.price,
        comparePrice: product.comparePrice,
        priceLabel: product.priceLabel,
        contactInsteadOfPrice: Boolean(product.contactInsteadOfPrice),
        description: product.description,
        subtitle: product.subtitle,
        included: product.included,
        categoryIds: product.categoryIds,
        tags: product.tags,
        variants: Array.isArray(product.variants) ? product.variants.map((v) => ({ id: v?.id, name: v?.name, price: v?.price, comparePrice: v?.comparePrice })) : [],
        seo: product.seo ? { title: product.seo.title, description: product.seo.description } : null,
    };
}

function stable(value) {
    if (Array.isArray(value))
        return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object')
        return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
    return JSON.stringify(value === undefined ? null : value);
}

const sha = (text) => createHash('sha256').update(text).digest('hex');

/** Hash of one product's signed content. */
export function productHash(product) {
    return sha(stable(signedShape(product)));
}

/**
 * The hash of the regulated catalogue and one hash per regulated product. Adding, removing or changing a regulated
 * product changes the catalogue hash.
 */
export function catalogHash(regulatedProducts) {
    const products = {};
    for (const product of [...regulatedProducts].sort((a, b) => String(a.id).localeCompare(String(b.id))))
        products[product.id] = productHash(product);
    return { hash: sha(stable(products)), products };
}

// ----------------------------------------------------------------------------- store

const EVENTS_KEPT = 500;
const SIGNOFFS_KEPT = 200;
const LEGAL_BASIS_MAX = 300;

/** {dataPath}/cms/compliance.json */
export function compliancePath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'compliance.json');
}

const clean = (value, max) => String(value ?? '').trim().slice(0, max);

function readFile(file) {
    try {
        if (!existsSync(file))
            return {};
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    }
    catch {
        return {};
    }
}

/**
 * The compliance records: product flags, sign-offs and a short event log. Nothing is written until the first change.
 * @param {{dataPath: string, clock?: () => number}} options
 */
export function createComplianceStore({ dataPath, clock = () => Date.now() }) {
    const file = compliancePath(dataPath);
    const read = () => {
        const raw = readFile(file);
        return {
            flagged: [...new Set((Array.isArray(raw.flagged) ? raw.flagged : []).map((id) => clean(id, 80)).filter(Boolean))],
            signoffs: (Array.isArray(raw.signoffs) ? raw.signoffs : []).filter((row) => row && typeof row === 'object'),
            events: (Array.isArray(raw.events) ? raw.events : []).filter((row) => row && typeof row === 'object'),
        };
    };
    const write = (state) => writeJsonAtomic(file, {
        flagged: state.flagged,
        signoffs: state.signoffs.slice(-SIGNOFFS_KEPT),
        events: state.events.slice(-EVENTS_KEPT),
    });
    const stamp = () => new Date(clock()).toISOString();
    return {
        read,
        flagged: () => new Set(read().flagged),
        setFlag(productId, on) {
            const id = clean(productId, 80);
            const state = read();
            const has = state.flagged.includes(id);
            if (Boolean(on) === has)
                return false;
            state.flagged = on ? [...state.flagged, id] : state.flagged.filter((x) => x !== id);
            state.events.push({ at: stamp(), type: on ? 'flag' : 'unflag', productId: id });
            write(state);
            return true;
        },
        /** Record a sign-off for the catalogue as it is now: `{hash, products}` from catalogHash. */
        addSignoff({ catalog, by, legalBasis }) {
            const state = read();
            const row = {
                id: `so_${sha(`${clock()}:${state.signoffs.length}:${catalog.hash}`).slice(0, 16)}`,
                at: stamp(),
                by: { name: clean(by?.name, 120), userId: clean(by?.userId, 80), username: clean(by?.username, 80), rank: clean(by?.rank, 20) },
                legalBasis: clean(legalBasis, LEGAL_BASIS_MAX),
                catalogHash: catalog.hash,
                products: { ...catalog.products },
            };
            state.signoffs.push(row);
            state.events.push({ at: row.at, type: 'signoff', id: row.id, by: row.by.name });
            write(state);
            return row;
        },
        /** True when a sign-off lists this product with exactly this content hash. */
        isSigned(productId, hash) {
            return read().signoffs.some((row) => row.products?.[productId] === hash);
        },
        logEvent(type, data = {}) {
            const state = read();
            state.events.push({ at: stamp(), type: clean(type, 40), ...data });
            write(state);
        },
    };
}

// ----------------------------------------------------------------------------- the gate

/** A finding the routes answer with (422), the same shape for products and posts. */
function refusal(result) {
    return { ok: false, code: 'claims-blocked', error: `The text uses wording a regulated site may not publish: ${result.terms.join(', ')}`, terms: result.terms, hits: result.hits };
}

/** Title, excerpt, slug and block text of each translation. Empty when the post has none, so older fingerprints stay put. */
function translationRows(post) {
    const map = post?.translations;
    if (!map || typeof map !== 'object' || Array.isArray(map))
        return [];
    const rows = [];
    for (const code of Object.keys(map)) {
        const entry = map[code];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            continue;
        rows.push({
            code,
            title: entry.title || '',
            excerpt: entry.excerpt || '',
            slug: entry.slug || '',
            blocks: (Array.isArray(entry.blocks) ? entry.blocks : []).map((block) => (block && typeof block === 'object'
                ? { type: block.type, text: String(block.text ?? ''), url: block.url ?? '', alt: block.alt ?? '', level: block.level ?? null }
                : { type: undefined, text: '', url: '', alt: '', level: null })),
        });
    }
    return rows;
}

/** Fingerprint of what a reader sees in a post. Used to tell an edit from a plain save. */
export function postFingerprint(post) {
    const input = {
        title: post?.title || '',
        excerpt: post?.excerpt || '',
        blocks: (post?.blocks || []).map((b) => ({ type: b.type, text: b.text ?? '', url: b.url ?? '', alt: b.alt ?? '', level: b.level ?? null })),
        categories: post?.categories || [],
        tags: post?.tags || [],
    };
    const rows = translationRows(post);
    if (rows.length) {
        const translations = Object.create(null);
        for (const row of rows)
            translations[row.code] = { title: row.title, excerpt: row.excerpt, slug: row.slug, blocks: row.blocks };
        input.translations = translations;
    }
    return sha(stable(input));
}

function postTexts(post) {
    const texts = [post?.title, post?.excerpt, ...(post?.categories || []), ...(post?.tags || []), ...(post?.blocks || []).flatMap((b) => [b.text, b.alt])];
    for (const row of translationRows(post))
        texts.push(row.title, row.excerpt, row.slug, ...row.blocks.flatMap((b) => [b.text, b.alt]));
    return texts;
}

/**
 * The regulated rules the routes and the store call. `sections` reads the site settings, `listCategories` the
 * category rows ({id, name}), `store` is the CMS store.
 */
export function createRegulated({ sections, compliance, store, listCategories = () => [], clock = () => Date.now() }) {
    const policy = () => readPolicy(sections());
    const categoryNameOf = (product) => {
        const byId = new Map((listCategories() || []).map((c) => [String(c.id), String(c.name || '')]));
        const ids = Array.isArray(product?.categoryIds) && product.categoryIds.length ? product.categoryIds : (product?.categoryId ? [product.categoryId] : []);
        return ids.map((id) => byId.get(String(id))).filter(Boolean);
    };
    const regulatedProduct = (product, pol = policy()) => isRegulatedProduct(product, { policy: pol, flagged: compliance.flagged(), categoryNames: categoryNameOf(product) });

    function catalog(pol = policy()) {
        const products = store.getAllProducts().filter((p) => regulatedProduct(p, pol));
        return { ...catalogHash(products), regulated: products };
    }

    /** May this (candidate) product be public. `{ok:true}`, or a refusal with a code. Draft products are never refused. */
    function productGate(candidate) {
        const pol = policy();
        if (!pol.active || !candidate || candidate.status !== 'active')
            return { ok: true };
        const names = categoryNameOf(candidate);
        const regulated = regulatedProduct(candidate, pol);
        if (!regulated)
            return { ok: true };
        const checked = checkClaims(productClaimTexts(candidate, names), { authorisedClaims: pol.authorisedClaims });
        // A regulated substance named in the product itself is what the sign-off covers; disease and unlisted claim wording is not.
        const blocking = { ...checked, hits: checked.hits.filter((h) => h.kind !== 'substance') };
        blocking.terms = blocking.hits.map((h) => h.term);
        blocking.ok = blocking.hits.length === 0;
        if (!blocking.ok)
            return refusal(blocking);
        if (!pol.approvalRequired)
            return { ok: true };
        if (!compliance.isSigned(candidate.id, productHash(candidate)))
            return { ok: false, code: 'signoff-required', error: 'A regulated product needs a recorded sign-off from the owner before it is published.' };
        return { ok: true };
    }

    /** Set every public regulated product without a valid sign-off back to draft. Returns the ids held. */
    function reconcileProducts() {
        const pol = policy();
        if (!pol.active || !pol.approvalRequired)
            return [];
        const held = [];
        for (const product of store.getAllProducts()) {
            if (product.status !== 'active' || !regulatedProduct(product, pol))
                continue;
            if (compliance.isSigned(product.id, productHash(product)))
                continue;
            const result = store.updateProduct(product.id, { status: 'draft' });
            if (result?.ok) {
                held.push(product.id);
                compliance.logEvent('hold', { productId: product.id });
            }
        }
        return held;
    }

    /**
     * The post rule. Returns `{ok:true, post}` (possibly moved to pending) or a refusal.
     * `meta.approved` is set only by the approve route, after it has checked the person.
     */
    function postGate(next, previous, meta = {}) {
        const pol = policy();
        if (!pol.active || !next)
            return { ok: true, post: next };
        const wantsPublic = next.status === 'scheduled' || next.status === 'published';
        const live = next.status !== 'draft';
        if (live) {
            const checked = checkClaims(postTexts(next), { authorisedClaims: pol.authorisedClaims });
            if (!checked.ok)
                return refusal(checked);
        }
        if (!wantsPublic || meta.approved === true)
            return { ok: true, post: next };
        const unchanged = previous && previous.status === next.status && postFingerprint(previous) === postFingerprint(next);
        const approved = previous?.approval?.state === 'approved';
        if (unchanged && (approved || next.status === 'published') && previous.status !== 'pending')
            return { ok: true, post: next };
        return {
            ok: true,
            post: {
                ...next,
                status: 'pending',
                publishedAt: previous?.status === 'published' ? previous.publishedAt : '',
                approval: { state: 'pending', requestedAt: new Date(clock()).toISOString(), requestedBy: String(meta.by || previous?.approval?.requestedBy || '') },
            },
        };
    }

    /**
     * A scheduled post nobody approved never goes public on a regulated site: it is read as pending (and saved so on
     * the next read). Returns the pending version, or null when the post is not held.
     */
    function holdPost(post) {
        if (!policy().active || post?.status !== 'scheduled' || post?.approval?.state === 'approved')
            return null;
        return { ...post, status: 'pending', approval: { state: 'pending', requestedAt: new Date(clock()).toISOString(), requestedBy: String(post?.approval?.requestedBy || 'compliance') } };
    }

    return { policy, regulatedProduct, catalog, productGate, reconcileProducts, postGate, holdPost, categoryNameOf, compliance };
}

// ----------------------------------------------------------------------------- routes

/** The signed-in person who may confirm: the site owner's own login. Not a staff rank, not Asoldi support. */
export function isConfirmingOwner(req) {
    return req.actor?.rank === 'admin' && !req.admin?.sso;
}

/**
 * Admin routes of the compliance tools.
 *   GET  /admin/compliance                  state for the editors and the banner
 *   POST /admin/compliance/claims-check     { texts: string[] } -> the check result
 *   PUT  /admin/compliance/products/:id     { regulated: boolean } flag one product
 *   POST /admin/compliance/signoff          { catalogHash, legalBasis } (owner only)
 */
export function registerComplianceRoutes(router, { adminAuth, regulated, store }) {
    const send = (res, status, body) => res.status(status).json(body);
    router.get('/admin/compliance', adminAuth, (_req, res) => {
        const pol = regulated.policy();
        if (!pol.active)
            return send(res, 200, { regulated: false });
        const cat = regulated.catalog(pol);
        const state = regulated.compliance.read();
        return send(res, 200, {
            regulated: true,
            approvalRequired: pol.approvalRequired,
            categories: pol.categories,
            catalogHash: cat.hash,
            products: cat.regulated.map((p) => ({ id: p.id, name: p.name, status: p.status, signed: regulated.compliance.isSigned(p.id, productHash(p)), flagged: state.flagged.includes(p.id) })),
            latestSignoff: state.signoffs.length ? state.signoffs[state.signoffs.length - 1] : null,
        });
    });
    router.post('/admin/compliance/claims-check', adminAuth, (req, res) => {
        const pol = regulated.policy();
        const texts = Array.isArray(req.body?.texts) ? req.body.texts.map((t) => String(t ?? '').slice(0, 20000)).slice(0, 50) : [];
        if (!pol.active)
            return send(res, 200, { regulated: false, ok: true, hits: [], terms: [] });
        return send(res, 200, { regulated: true, ...checkClaims(texts, { authorisedClaims: pol.authorisedClaims }) });
    });
    router.put('/admin/compliance/products/:id', adminAuth, (req, res) => {
        if (!regulated.policy().active)
            return send(res, 409, { code: 'not-regulated', message: 'This site is not set up as regulated.' });
        if (!store.getProductById(req.params.id))
            return send(res, 404, { message: 'Product not found' });
        if (typeof req.body?.regulated !== 'boolean')
            return send(res, 400, { message: 'regulated must be true or false' });
        // Taking a product out of regulation is the owner's decision, like the sign-off itself.
        if (req.body.regulated === false && !isConfirmingOwner(req))
            return send(res, 403, { message: 'Forbidden' });
        regulated.compliance.setFlag(req.params.id, req.body.regulated);
        regulated.reconcileProducts();
        return send(res, 200, { id: req.params.id, regulated: req.body.regulated });
    });
    router.post('/admin/compliance/signoff', adminAuth, (req, res) => {
        const pol = regulated.policy();
        if (!pol.active)
            return send(res, 409, { code: 'not-regulated', message: 'This site is not set up as regulated.' });
        if (!isConfirmingOwner(req))
            return send(res, 403, { message: 'Forbidden' });
        const basis = clean(req.body?.legalBasis, LEGAL_BASIS_MAX);
        if (!basis)
            return send(res, 400, { code: 'legal-basis-required', message: 'Say on what legal basis the products may be sold.' });
        const cat = regulated.catalog(pol);
        if (String(req.body?.catalogHash || '') !== cat.hash)
            return send(res, 409, { code: 'catalog-changed', message: 'The products changed since you opened them. Read them again before you confirm.', catalogHash: cat.hash });
        const blocked = [];
        for (const product of cat.regulated) {
            const checked = checkClaims(productClaimTexts(product, regulated.categoryNameOf(product)), { authorisedClaims: pol.authorisedClaims });
            const hits = checked.hits.filter((h) => h.kind !== 'substance');
            if (hits.length)
                blocked.push({ id: product.id, terms: hits.map((h) => h.term) });
        }
        if (blocked.length)
            return send(res, 422, { code: 'claims-blocked', message: 'Some products use wording that cannot be signed off.', products: blocked });
        const row = regulated.compliance.addSignoff({
            catalog: cat,
            by: { name: req.actor?.name || req.actor?.username, userId: req.actor?.userId, username: req.actor?.username, rank: req.actor?.rank },
            legalBasis: basis,
        });
        return send(res, 201, { id: row.id, at: row.at, by: row.by, legalBasis: row.legalBasis, catalogHash: row.catalogHash, products: Object.keys(row.products) });
    });
}
