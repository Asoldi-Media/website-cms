/** Earlier copies of a post: newest first, at most 20. */

export const MAX_REVISIONS = 20;

const COMPARED = ['title', 'excerpt', 'blocks', 'categories', 'tags', 'status'];

function sameContent(prev, next) {
    for (const field of COMPARED) {
        const left = prev[field];
        const right = next[field];
        if (left === right)
            continue;
        if (JSON.stringify(left ?? null) !== JSON.stringify(right ?? null))
            return false;
    }
    return true;
}

function iso(now) {
    if (now instanceof Date)
        return now.toISOString();
    if (typeof now === 'number' && Number.isFinite(now))
        return new Date(now).toISOString();
    const parsed = Date.parse(String(now ?? ''));
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
}

/**
 * Revision list after a save. The previous content is kept only when title, excerpt, blocks,
 * categories, tags or status changed. An identical save adds nothing. Newest first, at most 20.
 * @param {object|null|undefined} prev
 * @param {object|null|undefined} next
 * @param {{now?: Date|number|string, by?: string}} [meta]
 * @returns {object[]}
 */
export function pushRevision(prev, next, { now, by } = {}) {
    const previous = Array.isArray(prev?.revisions) ? prev.revisions.slice(0, MAX_REVISIONS) : [];
    if (!prev || !next || sameContent(prev, next))
        return previous;
    const n = previous.reduce((max, row) => Math.max(max, Number(row?.n) || 0), 0) + 1;
    const revision = {
        n,
        title: prev.title,
        excerpt: prev.excerpt,
        blocks: Array.isArray(prev.blocks) ? prev.blocks.map((block) => ({ ...block })) : [],
        categories: Array.isArray(prev.categories) ? [...prev.categories] : [],
        tags: Array.isArray(prev.tags) ? [...prev.tags] : [],
        status: prev.status,
        savedAt: iso(now),
        savedBy: String(by || ''),
    };
    return [revision, ...previous].slice(0, MAX_REVISIONS);
}
