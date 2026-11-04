/**
 * Whole-address matching for the personal-data export and erase (server/privacy/stores.js, the
 * email engine's local outbox).
 *
 * An address matches only as a whole address: an@example.no matches "an@example.no",
 * "<AN@example.no>", "mailto:an@example.no" and "skriv til an@example.no." but never
 * jan@example.no, j.an@example.no, an@example.no.example or an@example.noshop.example. Before the
 * match there may be no character that can be part of an address's local part; after it no
 * character that continues the domain (a full stop counts only when a letter or digit follows it).
 * Letters and digits are Unicode-aware, and the comparison ignores case.
 */

const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
/** Characters that can stand in an address right before the erased one (its local part would go on). */
const BEFORE = '[\\p{L}\\p{N}!#$%&*+/=?^_`{|}~.@-]';
/** After the domain: a letter, digit, hyphen or underscore, or a full stop followed by one, continues it. */
const AFTER = '(?:[\\p{L}\\p{N}_%+@-]|\\.[\\p{L}\\p{N}])';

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
