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
 */

const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
/** What may not stand right before the erased address (its local part would go on). */
const BEFORE = "(?:[\\p{L}\\p{N}._+@-]|[\\p{L}\\p{N}]')";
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
