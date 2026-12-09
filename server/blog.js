/** Blog posts: normalize, decide what is public, and the shape the site reads. */
import { normalizePostV2 } from './posts/model.js';
import { localizedPost } from './posts/translations.js';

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
/**
 * Post fields the public site is allowed to read. No revisions, approval note, stored copy
 * or translation map. `locale` lays one usable translation over the post and adds `language`.
 * A null options argument is the post itself. The site's own language is never overlaid.
 */
export function publicPost(post, opts) {
    if (!post)
        return null;
    const locale = opts?.locale;
    const defaultLocale = opts?.defaultLocale;
    const asked = locale != null && String(locale).trim() !== '';
    const source = asked ? localizedPost(post, locale, defaultLocale) : post;
    const view = {
        id: source.id,
        title: source.title,
        slug: source.slug,
        status: source.status,
        publishedAt: source.publishedAt,
        authorName: source.authorName,
        excerpt: source.excerpt,
        featuredImage: source.featuredImage,
        blocks: source.blocks,
        categories: Array.isArray(source.categories) ? source.categories : [],
        tags: Array.isArray(source.tags) ? source.tags : [],
        readingMinutes: Number.isInteger(source.readingMinutes) && source.readingMinutes >= 1 ? source.readingMinutes : 1,
    };
    if (asked && source !== post && source.language)
        view.language = source.language;
    return view;
}
export { slugify };
