/** Staff ranks. employee cannot delete users, writer is blog-only, member has no modules. */
const RANKS = ['admin', 'employee', 'writer', 'member'];
const STAFF_RANKS = ['employee', 'writer', 'member'];
/** employee, writer, member, or admin. Unknown values use the fallback. */
export function normalizeRank(value, fallback = 'employee') {
    const rank = String(value || '').trim().toLowerCase();
    if (RANKS.includes(rank))
        return rank;
    return STAFF_RANKS.includes(fallback) ? fallback : 'employee';
}
/** Admin languages a user can choose (nb is the default). */
const ADMIN_LANGS = ['nb', 'en'];
/** 'nb' or 'en'; '' when the value is not a supported admin language. */
export function normalizeUserLang(value) {
    const lang = String(value || '').trim().toLowerCase();
    return ADMIN_LANGS.includes(lang) ? lang : '';
}
/** User fields safe to send to the admin UI. No password hash. lang is '' until the user picks one. */
export function publicUser(user) {
    if (!user)
        return null;
    return {
        id: user.id,
        username: user.username,
        name: user.name || '',
        email: user.email || '',
        avatarUrl: user.avatarUrl || '',
        rank: normalizeRank(user.rank),
        lang: normalizeUserLang(user.lang),
        createdAt: user.createdAt,
    };
}
/** Whether a rank may open that admin tab. */
export function canAccessTab(rank, tab) {
    const resolved = normalizeRank(rank, 'member');
    if (resolved === 'admin')
        return true;
    if (resolved === 'member')
        return false;
    if (resolved === 'writer')
        return tab === 'blog';
    return tab !== 'delete-users';
}
/** True only for admin. */
export function canDeleteUsers(rank) {
    return normalizeRank(rank, 'member') === 'admin';
}
export { RANKS, STAFF_RANKS, ADMIN_LANGS };
/**
 * The site owner: rank admin, either the local admin login or an Asoldi support (SSO) session.
 * Every route that changes what the site offers (features, owner settings) uses this check.
 */
export function requireOwner(actor) {
    return Boolean(actor) && normalizeRank(actor.rank, 'member') === 'admin';
}
