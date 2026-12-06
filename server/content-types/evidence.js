/**
 * Evidence required to save one entry. Only testimonials ask for a featured review.
 * Other types have no rule. A later type adds its rule here.
 * @param {string} typeKey
 * @param {object} body
 * @param {object[]} reviews Rows from shop.db.list('reviews').
 * @returns {{ ok: true, evidence: { type: 'review', reviewId: string } | null } | { ok: false, status: number, message: string, code: string }}
 */
export function checkContentEvidence(typeKey, body, reviews) {
    if (typeKey !== 'testimonials')
        return { ok: true, evidence: null };
    const given = body && typeof body === 'object' ? body.evidence : null;
    const reviewId = given && typeof given === 'object' && !Array.isArray(given) && typeof given.reviewId === 'string'
        ? given.reviewId.trim()
        : '';
    if (!reviewId) {
        return { ok: false, status: 422, message: 'A testimonial needs a featured review as evidence.', code: 'evidence_required' };
    }
    const list = Array.isArray(reviews) ? reviews : [];
    const review = list.find((row) => row && row.id === reviewId);
    if (!review || review.featured !== true) {
        return { ok: false, status: 422, message: 'Evidence must be a featured review.', code: 'evidence_not_featured' };
    }
    return { ok: true, evidence: { type: 'review', reviewId } };
}
