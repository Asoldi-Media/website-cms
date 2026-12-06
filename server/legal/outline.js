/**
 * Structure and facts of a rendered legal page, read back from its HTML.
 *
 * The renderers return a title and a body, not a section list. This walks that HTML. Heading text
 * is left out: a heading is its level and its place, and the section id (the same in both
 * languages) names it. Numbers are the integers a reader sees, so "14 dager" and "14 days" are
 * both 14, and "1 000" and "1,000" are both 1000. Words for numbers are not read. An obligation
 * is present when one of its fixed terms is present; the Norwegian and English terms sit side by
 * side in OBLIGATIONS. Seller identity also needs a name, an address and an e-mail in that same
 * paragraph: the org-number label on its own is not enough.
 */

/** The first line of every English legal page. The Norwegian page does not carry it. */
export const GOVERNING_LINE = 'This is a translation. The Norwegian text governs if the two differ.';

/** Fixed terms for each obligation, Norwegian and English side by side. */
const OBLIGATIONS = Object.freeze([
    Object.freeze({ id: 'angrerett', nb: Object.freeze(['angrerett']), en: Object.freeze(['withdrawal']) }),
    // "complaint" alone is inside "Consumer Complaints Board". These phrases are not.
    Object.freeze({ id: 'reklamasjon', nb: Object.freeze(['reklamasjon']), en: Object.freeze(['a complaint', 'the complaint', 'and complaints']) }),
    Object.freeze({ id: 'seller identity', nb: Object.freeze(['org.nr.']), en: Object.freeze(['org. no.']), parts: Object.freeze(['name', 'address', 'email']) }),
    Object.freeze({ id: 'data controller', nb: Object.freeze(['behandlingsansvarlig']), en: Object.freeze(['controller']) }),
    Object.freeze({ id: 'retention', nb: Object.freeze(['hvor lenge vi oppbevarer']), en: Object.freeze(['how long we keep']) }),
    Object.freeze({ id: 'rights of the data subject', nb: Object.freeze(['rettighetene dine']), en: Object.freeze(['your rights']) }),
    Object.freeze({ id: 'necessary cookies', nb: Object.freeze(['de nødvendige']), en: Object.freeze(['the necessary ones']) }),
    Object.freeze({ id: 'consent', nb: Object.freeze(['samtykke']), en: Object.freeze(['consent']) }),
]);

function visibleText(html) {
    return String(html ?? '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&#(\d+);/g, (_, digits) => String.fromCodePoint(Number(digits)))
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/** h2 and h3 in document order. `section` is the enclosing section id. */
function headingsOf(html) {
    const headings = [];
    let section = '';
    const re = /<section\b[^>]*\bid="([^"]+)"[^>]*>|<\/section>|<h([23])\b[^>]*>/gi;
    for (const match of String(html ?? '').matchAll(re)) {
        if (match[1]) {
            section = match[1];
            continue;
        }
        if (match[2]) {
            headings.push({ level: Number(match[2]), position: headings.length, section });
            continue;
        }
        section = '';
    }
    return headings;
}

/** Integers in the text. A space or a comma grouping thousands ("1 000", "1,000") is one number. */
function numbersOf(text) {
    const src = text.replace(/[\u00a0\u202f]/g, ' ');
    const numbers = [];
    const re = /\d{1,3}(?: \d{3})+|\d{1,3}(?:,\d{3})+|\d+/g;
    for (const match of src.matchAll(re)) {
        numbers.push(Number(match[0].replace(/[ ,]/g, '')));
    }
    numbers.sort((a, b) => a - b);
    return numbers;
}

function paragraphsOf(html) {
    const blocks = [];
    for (const match of String(html ?? '').matchAll(/<p\b[^>]*>[\s\S]*?<\/p>/gi)) blocks.push(visibleText(match[0]));
    return blocks.length ? blocks : [visibleText(html)];
}

function hasEmail(hay) {
    return /[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/.test(hay);
}

/** A 4-digit postcode is a year when a year word (or ©) sits immediately before it. */
function yearMarkBefore(text, index) {
    const before = text.slice(0, index).replace(/[\s\u00a0]+$/u, '');
    return before.endsWith('©') || /(?:^|[\s·,;:()«»-])(?:since|siden|year|år|copyright)$/iu.test(before);
}

/**
 * A street number ("Eksempelveien 1") or a postcode followed by a capitalised place name.
 * Read on the original-case text. "since 2024 in Bergen" and "© 2024 Example AS" are neither.
 */
function hasAddress(text) {
    const hay = String(text ?? '');
    if (/[\p{L}]{3,}\s+\d{1,3}\b/u.test(hay)) return true;
    const re = /\b\d{4}\s+\p{Lu}\p{L}+/gu;
    for (const match of hay.matchAll(re)) {
        if (!yearMarkBefore(hay, match.index)) return true;
    }
    return false;
}

/** Words of the seller section's own labels. They are not the seller's name. */
const SELLER_LABEL_WORDS = new Set(['selger', 'seller', 'org', 'nr', 'no']);

/** The seller line puts the seller's name, not the section's own label, before the org-number label. */
function hasNameBefore(hay, labels) {
    let at = -1;
    for (const label of labels) {
        const found = hay.indexOf(label);
        if (found >= 0 && (at < 0 || found < at)) at = found;
    }
    if (at < 0) return false;
    const words = hay.slice(0, at).match(/[\p{L}]{2,}/gu) || [];
    return words.some((word) => !SELLER_LABEL_WORDS.has(word));
}

function sellerIdentity(html, row) {
    const labels = [...row.nb, ...row.en];
    const want = new Set(row.parts);
    for (const block of paragraphsOf(html)) {
        const hay = block.toLowerCase();
        if (!labels.some((label) => hay.includes(label))) continue;
        if (want.has('name') && !hasNameBefore(hay, labels)) continue;
        if (want.has('email') && !hasEmail(hay)) continue;
        if (want.has('address') && !hasAddress(block)) continue;
        return true;
    }
    return false;
}

function obligationsOf(html) {
    const hay = visibleText(html).toLowerCase();
    const found = [];
    for (const row of OBLIGATIONS) {
        if (row.parts) {
            if (sellerIdentity(html, row)) found.push(row.id);
            continue;
        }
        const terms = [...row.nb, ...row.en];
        if (terms.some((term) => hay.includes(term))) found.push(row.id);
    }
    return found;
}

/**
 * Headings, numbers and obligations of one rendered legal page.
 * @param {string} html
 * @returns {{ headings: Array<{level: number, position: number, section: string}>, numbers: number[], obligations: string[] }}
 */
export function legalOutline(html) {
    const text = visibleText(html);
    return { headings: headingsOf(html), numbers: numbersOf(text), obligations: obligationsOf(html) };
}

function asRender(value) {
    if (typeof value === 'string') return { html: value, kind: '' };
    return { html: String(value?.html ?? ''), kind: String(value?.kind ?? '') };
}

function headingKey(heading, headings) {
    let sub = 0;
    for (const other of headings) {
        if (other === heading) break;
        if (other.section === heading.section && other.level === heading.level) sub += 1;
    }
    return `${heading.level}:${heading.section}:${sub}`;
}

/** Indexes kept by a longest common subsequence, so one removed heading is one difference. */
function lcsKept(a, b) {
    const n = a.length;
    const m = b.length;
    const dp = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    const keepA = new Set();
    const keepB = new Set();
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            keepA.add(i);
            keepB.add(j);
            i += 1;
            j += 1;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) i += 1;
        else j += 1;
    }
    return { keepA, keepB };
}

function sectionDiffs(nbHeadings, enHeadings, kind) {
    const a = nbHeadings.map((heading) => headingKey(heading, nbHeadings));
    const b = enHeadings.map((heading) => headingKey(heading, enHeadings));
    const { keepA, keepB } = lcsKept(a, b);
    const diffs = [];
    nbHeadings.forEach((heading, index) => {
        if (!keepA.has(index)) diffs.push({ kind, code: 'section', section: heading.section });
    });
    enHeadings.forEach((heading, index) => {
        if (!keepB.has(index)) diffs.push({ kind, code: 'section', section: heading.section, extra: true });
    });
    return diffs;
}

function multisetMinus(left, right) {
    const counts = new Map();
    for (const value of right) counts.set(value, (counts.get(value) || 0) + 1);
    const out = [];
    for (const value of left) {
        const have = counts.get(value) || 0;
        if (have > 0) counts.set(value, have - 1);
        else out.push(value);
    }
    return out;
}

function numberDiffs(nbNumbers, enNumbers, kind) {
    const missing = multisetMinus(nbNumbers, enNumbers);
    const extra = multisetMinus(enNumbers, nbNumbers);
    const diffs = [];
    const count = Math.max(missing.length, extra.length);
    for (let i = 0; i < count; i += 1) {
        diffs.push({ kind, code: 'number', nb: missing[i] ?? null, en: extra[i] ?? null });
    }
    return diffs;
}

function obligationDiffs(nbList, enList, kind) {
    const diffs = [];
    const ids = [];
    for (const id of [...nbList, ...enList]) if (!ids.includes(id)) ids.push(id);
    for (const obligation of ids) {
        const inNb = nbList.includes(obligation);
        const inEn = enList.includes(obligation);
        if (inNb !== inEn) diffs.push({ kind, code: 'obligation', obligation, nb: inNb, en: inEn });
    }
    return diffs;
}

function governingCount(html) {
    const text = visibleText(html);
    let count = 0;
    let from = 0;
    while (from <= text.length) {
        const at = text.indexOf(GOVERNING_LINE, from);
        if (at < 0) break;
        count += 1;
        from = at + GOVERNING_LINE.length;
    }
    return count;
}

/**
 * Differences between the Norwegian render and the English render of one legal page.
 * Empty means the same sections in the same order, the same numbers, the same obligations,
 * the governing line once in English and not at all in Norwegian.
 * @param {{html: string, kind?: string}|string} nb
 * @param {{html: string, kind?: string}|string} en
 * @returns {Array<object>}
 */
export function compareLegalRenders(nb, en) {
    const left = asRender(nb);
    const right = asRender(en);
    const kind = left.kind || right.kind;
    const a = legalOutline(left.html);
    const b = legalOutline(right.html);
    const diffs = [
        ...sectionDiffs(a.headings, b.headings, kind),
        ...numberDiffs(a.numbers, b.numbers, kind),
        ...obligationDiffs(a.obligations, b.obligations, kind),
    ];
    const nbLine = governingCount(left.html);
    const enLine = governingCount(right.html);
    if (nbLine !== 0 || enLine !== 1) diffs.push({ kind, code: 'governing', nb: nbLine, en: enLine });
    return diffs;
}
