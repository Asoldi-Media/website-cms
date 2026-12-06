/** Blog posts: normalize, decide what is public, and the shape the site reads. */
import { normalizePostV2 } from './posts/model.js';

/** Lower-case slug. Text with no word characters becomes "post". */
function slugify(value) {
    return String(value || '')
        .toLowerCase()
        .trim()
        .replace(/[^\w]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'post';
}
/** One stored post. Unknown status becomes draft. Pending is kept. */
export function normalizePost(raw) {
    return normalizePostV2(raw);
}
/** Published, or a scheduled post whose time has arrived. Pending and draft are never public. */
export function isPostPublic(post, now = new Date()) {
    if (!post)
        return false;
    if (post.status === 'published')
        return true;
    if (post.status === 'scheduled' && post.scheduledAt) {
        const when = new Date(post.scheduledAt);
        return !Number.isNaN(when.getTime()) && when.getTime() <= now.getTime();
    }
    return false;
}
/** Flip a due scheduled post to published. */
export function publishDuePost(post, now = new Date(), { hold = null } = {}) {
    const next = normalizePost(post);
    if (!next)
        return null;
    // `hold` (regulated sites) may answer a post to keep back, as the version that waits for approval.
    const held = hold ? hold(next) : null;
    if (held)
        return held;
    if (next.status === 'scheduled' && isPostPublic(next, now)) {
        next.status = 'published';
        next.publishedAt = next.publishedAt || now.toISOString();
        next.updatedAt = now.toISOString();
    }
    return next;
}
/** Post fields the public site is allowed to read. No revisions, approval note or stored copy. */
export function publicPost(post) {
    if (!post)
        return null;
    return {
        id: post.id,
        title: post.title,
        slug: post.slug,
        status: post.status,
        publishedAt: post.publishedAt,
        authorName: post.authorName,
        excerpt: post.excerpt,
        featuredImage: post.featuredImage,
        blocks: post.blocks,
        categories: Array.isArray(post.categories) ? post.categories : [],
        tags: Array.isArray(post.tags) ? post.tags : [],
        readingMinutes: Number.isInteger(post.readingMinutes) && post.readingMinutes >= 1 ? post.readingMinutes : 1,
    };
}
export { slugify };
