/**
 * Built-in content types. Every field passes validateFieldDefinition (field-types.js).
 * A field reaches the public site only when `public` is true. Evidence is not a field.
 */
function field(key, type, label, { required = false, isPublic = false } = {}) {
    return Object.freeze({ key, label, type, public: isPublic, required });
}

function definition(key, nb, en, fields) {
    return Object.freeze({
        key,
        label: Object.freeze({ nb, en }),
        public: true,
        fields: Object.freeze(fields),
    });
}

/** Built-in definitions, in the same order as BUILT_IN_CONTENT_TYPES. */
export const BUILT_IN_DEFINITIONS = Object.freeze({
    projects: definition('projects', 'Prosjekter', 'Projects', [
        field('title', 'text', 'Title', { required: true, isPublic: true }),
        field('summary', 'longtext', 'Summary', { isPublic: true }),
        field('url', 'url', 'URL', { isPublic: true }),
        field('image', 'url', 'Image', { isPublic: true }),
        field('completed_on', 'date', 'Completed', { isPublic: true }),
        field('internal_note', 'longtext', 'Internal note'),
    ]),
    team: definition('team', 'Team', 'Team', [
        field('name', 'text', 'Name', { required: true, isPublic: true }),
        field('role', 'text', 'Role', { isPublic: true }),
        field('bio', 'longtext', 'Bio', { isPublic: true }),
        field('photo', 'url', 'Photo', { isPublic: true }),
        field('email', 'text', 'Email'),
    ]),
    testimonials: definition('testimonials', 'Referanser', 'Testimonials', [
        field('quote', 'longtext', 'Quote', { required: true, isPublic: true }),
        field('author', 'text', 'Author', { required: true, isPublic: true }),
        field('role', 'text', 'Role', { isPublic: true }),
    ]),
    services: definition('services', 'Tjenester', 'Services', [
        field('title', 'text', 'Title', { required: true, isPublic: true }),
        field('description', 'longtext', 'Description', { isPublic: true }),
        field('price', 'text', 'Price', { isPublic: true }),
        field('url', 'url', 'URL', { isPublic: true }),
    ]),
    faq: definition('faq', 'Vanlige spørsmål', 'FAQ', [
        field('question', 'text', 'Question', { required: true, isPublic: true }),
        field('answer', 'longtext', 'Answer', { required: true, isPublic: true }),
    ]),
    partners: definition('partners', 'Partnere', 'Partners', [
        field('name', 'text', 'Name', { required: true, isPublic: true }),
        field('url', 'url', 'URL', { isPublic: true }),
        field('logo', 'url', 'Logo', { isPublic: true }),
    ]),
});
