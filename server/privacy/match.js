/**
 * Whole-address matching for the personal-data export and erase (server/privacy/stores.js, the
 * email engine's local outbox).
 *
 * An address matches only as a whole address: an@example.no matches "an@example.no",
 * "<AN@example.no>", "mailto:an@example.no", "skriv til an@example.no.", "e-post=an@example.no",
 * "?email=an@example.no", "kunde/an@example.no", "{an@example.no}" and "'an@example.no'" but never
 * jan@example.no, j.an@example.no, x+an@example.no, o'an@example.no, an@example.no.example or
 * an@example.noshop.example. Right before the match there may be no letter, digit, full stop,
 * hyphen, underscore, plus or @, and no apostrophe that follows a letter or digit (as in o'neil@):
 * those would go on with the local part. Any other character ends the text before the address.
 * After the match there may be no character that continues the domain (a full stop counts only
 * when a letter or digit follows it). Letters and digits are Unicode-aware, and the comparison
 * ignores case.
 *
 * urlAddressMatcher is that rule for a page address. A character that is not an ASCII letter or
 * digit may also stand as its percent escape, encoded again any number of times (an%40example.no,
 * an%2540example.no). The neighbours are read after percent-decoding, and a percent sign that is
 * still there (a bad escape) is a boundary, not part of the domain. The neighbours are read from
 * a short window next to the match, so the cost does not grow with the number of matches in a
 * long value. Visit statistics use it.
 */

const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
/** What may not stand right before the erased address (its local part would go on). */
const BEFORE = "(?:[\\p{L}\\p{N}._+@-]|[\\p{L}\\p{N}]')";
/** A full stop continues the domain only when a letter or digit follows it. */
const AFTER_DOT = '\\.[\\p{L}\\p{N}]';
/** The rest of what continues a domain. The dash stays at the end of the class so it is literal. */
const AFTER_CORE = '\\p{L}\\p{N}_+@';
/** After the domain in raw text. A percent sign counts here because an escape may follow it. */
const AFTER = `(?:[${AFTER_CORE}%-]|${AFTER_DOT})`;
/** After decoding: a leftover percent sign is punctuation, so it is not in this set. */
const AFTER_DECODED = `(?:[${AFTER_CORE}-]|${AFTER_DOT})`;
const ENDS_BEFORE = new RegExp(`${BEFORE}$`, 'u');
const STARTS_AFTER = new RegExp(`^${AFTER_DECODED}`, 'u');

function source(address) {
    return `(?<!${BEFORE})${String(address).replace(ESCAPE_RE, '\\$&')}(?!${AFTER})`;
}

/**
 * A matcher for one normalized address: { test(text), replace(text, by), equals(text) }.
 * test and replace look for the whole address inside a text; equals compares a field that holds
 * only an address.
 */
export function addressMatcher(address) {
    const normalized = String(address ?? '').trim().toLowerCase();
    if (!normalized)
        return { test: () => false, replace: (text) => text, equals: () => false };
    const once = new RegExp(source(normalized), 'iu');
    const every = new RegExp(source(normalized), 'giu');
    return {
        test: (text) => typeof text === 'string' && once.test(text),
        replace: (text, by) => (typeof text === 'string' ? text.replace(every, by) : text),
        equals: (text) => typeof text === 'string' && text.trim().toLowerCase() === normalized,
    };
}

function isHex(code) {
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

/** Percent-decode one round. A bad escape stays as it was. Consecutive bytes are one UTF-8 character. */
function percentDecodeOnce(input) {
    const length = input.length;
    let out = '';
    let from = 0;
    const bytes = [];
    const flush = () => {
        if (!bytes.length)
            return;
        out += Buffer.from(bytes).toString('utf8');
        bytes.length = 0;
    };
    let at = input.indexOf('%');
    while (at >= 0) {
        if (at + 2 < length && isHex(input.charCodeAt(at + 1)) && isHex(input.charCodeAt(at + 2))) {
            if (at > from) {
                flush();
                out += input.slice(from, at);
            }
            const byte = parseInt(input.slice(at + 1, at + 3), 16);
            // An ASCII byte is a character by itself, also right after a broken UTF-8 sequence.
            if (byte < 128) {
                flush();
                out += String.fromCharCode(byte);
            }
            else {
                bytes.push(byte);
            }
            from = at + 3;
            at = input.indexOf('%', from);
        }
        else {
            at = input.indexOf('%', at + 1);
        }
    }
    if (from === 0)
        return input;
    flush();
    return out + input.slice(from);
}

/** At most three rounds, so a value cannot hide behind endless encoding. */
function percentDecode(input) {
    let out = input;
    for (let round = 0; round < 3; round++) {
        const next = percentDecodeOnce(out);
        if (next === out)
            break;
        out = next;
    }
    return out;
}

function isAsciiAlnum(code) {
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/** `%`, then `25` once per extra encoding, then the two hex digits: `%40`, `%2540`, `%252540`. */
function encodedByte(byte) {
    return `%(?:25)*${byte.toString(16).padStart(2, '0')}`;
}

function charPattern(ch) {
    const code = ch.codePointAt(0);
    if (code < 128 && isAsciiAlnum(code))
        return ch;
    const literal = ch.replace(ESCAPE_RE, '\\$&');
    const encoded = [...Buffer.from(ch, 'utf8')].map((byte) => encodedByte(byte)).join('');
    return `(?:${encoded}|${literal})`;
}

function patternFor(address) {
    let out = '';
    for (const ch of address)
        out += charPattern(ch);
    return out;
}

/**
 * How much raw text is read on each side of a match. The rules look at no more than two decoded
 * characters on each side. Three rounds of decoding can fold at most 108 raw characters into one
 * character (four UTF-8 bytes of three characters each, every character an escape again, twice
 * over), so two characters need 216. A window cut in the middle of an escape only damages its far
 * end, not the characters next to the match.
 */
const NEIGHBOUR_WINDOW = 256;
/** Three rounds of decoding never reach further than six characters past a percent sign. */
const ESCAPE_REACH = 6;
/** Two characters are at most four UTF-16 units. */
const NEIGHBOUR_UNITS = 4;

function isSurrogate(code) {
    return code >= 0xD800 && code <= 0xDFFF;
}

/**
 * A '+' next to the address is a space only in a query string (the hit starts after the first '?')
 * and only when the address itself is percent-encoded; otherwise it keeps its meaning in the plain
 * rule.
 */
function plusIsSpace(queryAt, start, raw) {
    return queryAt >= 0 && start > queryAt && raw.includes('%');
}

/**
 * The decoded end of the text before a match. When no percent sign stands close enough to the end
 * to change its last two characters, they are read as they are and nothing is decoded. The
 * character before the last is read only before an apostrophe.
 */
function decodedEnd(raw) {
    const last = raw.lastIndexOf('%');
    if (last < 0 || raw.length - 1 - last >= ESCAPE_REACH + NEIGHBOUR_UNITS)
        return raw.slice(-NEIGHBOUR_UNITS);
    const end = raw.length - 1;
    if (end - last > ESCAPE_REACH && raw[end] !== "'" && !isSurrogate(raw.charCodeAt(end)))
        return raw[end];
    return percentDecode(raw);
}

/**
 * The decoded start of the text after a match. Characters before the first percent sign never
 * change, and the second character is read only after a full stop.
 */
function decodedStart(raw) {
    const first = raw.indexOf('%');
    if (first < 0 || first >= NEIGHBOUR_UNITS)
        return raw.slice(0, NEIGHBOUR_UNITS);
    if (first >= 1 && raw[0] !== '.' && !isSurrogate(raw.charCodeAt(0)))
        return raw[0];
    return percentDecode(raw);
}

function whole(text, start, end, queryAt) {
    let before = text.slice(Math.max(0, start - NEIGHBOUR_WINDOW), start);
    const raw = text.slice(start, end);
    let after = text.slice(end, end + NEIGHBOUR_WINDOW);
    if (plusIsSpace(queryAt, start, raw)) {
        if (before.endsWith('+'))
            before = `${before.slice(0, -1)} `;
        if (after.startsWith('+'))
            after = ` ${after.slice(1)}`;
    }
    return !ENDS_BEFORE.test(decodedEnd(before)) && !STARTS_AFTER.test(decodedStart(after));
}

/**
 * A matcher for one address inside a page address: { test, replace, equals, loose }.
 * The address may be written or percent-encoded (also encoded again). test and replace use the
 * raw span; loose is a pre-filter with no boundary check. equals compares a field that holds
 * only the written address.
 */
export function urlAddressMatcher(address) {
    const normalized = String(address ?? '').trim().toLowerCase();
    if (!normalized)
        return { test: () => false, replace: (text) => text, equals: () => false, loose: () => false };
    const body = patternFor(normalized);
    const looseRe = new RegExp(body, 'iu');
    const spanRe = new RegExp(body, 'giu');
    function spans(text) {
        const found = [];
        spanRe.lastIndex = 0;
        const queryAt = text.indexOf('?');
        for (const hit of text.matchAll(spanRe)) {
            const start = hit.index;
            const end = start + hit[0].length;
            if (whole(text, start, end, queryAt))
                found.push([start, end]);
        }
        return found;
    }
    return {
        test: (text) => typeof text === 'string' && spans(text).length > 0,
        replace(text, by) {
            if (typeof text !== 'string')
                return text;
            const hits = spans(text);
            if (!hits.length)
                return text;
            let out = '';
            let at = 0;
            for (const [start, end] of hits) {
                out += text.slice(at, start) + by;
                at = end;
            }
            return out + text.slice(at);
        },
        equals: (text) => typeof text === 'string' && text.trim().toLowerCase() === normalized,
        loose: (text) => typeof text === 'string' && looseRe.test(text),
    };
}
