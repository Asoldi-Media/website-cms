// Per-language blog posts: stored map, public read, slug ownership and alternate links.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPostPublic, publicPost } from '../server/blog.js';
import { normalizePostV2 } from '../server/posts/model.js';
import { createRegulated, postFingerprint } from '../server/regulated.js';
import { buildPath, defaultRoutes, ROUTE_LANGUAGES } from '../server/routes-map.js';
import {
    POST_LANGUAGES,
    RESERVED_POST_SLUGS,
    checkLocaleSlugs,
    localeSlugOwners,
    localizedPost,
    normalizeTranslations,
    pickTranslation,
    postAlternates,
    sitemapAlternates,
} from '../server/posts/translations.js';

const ORIGIN = 'https://example.invalid';

/** A post with no translations, frozen from the normaliser before the field existed. */
const BARE_POST = Object.freeze({
    id: 'post-rye',
    title: 'Rye loaf',
    slug: 'rye-loaf',
    status: 'published',
    scheduledAt: '',
    publishedAt: '2026-04-01T08:00:00.000Z',
    authorId: 'baker-1',
    authorName: 'Baker One',
    excerpt: 'A dark loaf',
    featuredImage: '',
    blocks: Object.freeze([Object.freeze({ id: 'b1', type: 'text', text: '<p>Warm from the oven.</p>' })]),
    categories: Object.freeze(['Bread']),
    tags: Object.freeze(['Rye']),
    createdAt: '2026-04-01T08:00:00.000Z',
    updatedAt: '2026-04-01T08:00:00.000Z',
    revisions: Object.freeze([]),
});

const BARE_JSON = '{"id":"post-rye","title":"Rye loaf","slug":"rye-loaf","status":"published","scheduledAt":"","publishedAt":"2026-04-01T08:00:00.000Z","authorId":"baker-1","authorName":"Baker One","excerpt":"A dark loaf","featuredImage":"","blocks":[{"id":"b1","type":"text","text":"<p>Warm from the oven.</p>"}],"categories":["bread"],"tags":["rye"],"readingMinutes":1,"createdAt":"2026-04-01T08:00:00.000Z","updatedAt":"2026-04-01T08:00:00.000Z","revisions":[]}';

const BARE_PUBLIC_JSON = '{"id":"post-rye","title":"Rye loaf","slug":"rye-loaf","status":"published","publishedAt":"2026-04-01T08:00:00.000Z","authorName":"Baker One","excerpt":"A dark loaf","featuredImage":"","blocks":[{"id":"b1","type":"text","text":"<p>Warm from the oven.</p>"}],"categories":["bread"],"tags":["rye"],"readingMinutes":1}';

const HOSTILE_HTML = '<p>Warm</p><script>alert(1)</script><img src="https://example.invalid/oven.jpg" onerror="alert(1)"><a href="https://example.invalid/mill" rel="nofollow evil">mill</a>';

function textBlock(text) {
    return { type: 'text', text };
}

test('normalizeTranslations keeps known languages only and bounds every field', () => {
    assert.deepEqual([...POST_LANGUAGES], [...ROUTE_LANGUAGES]);
    const raw = {
        ['__proto__']: { title: 'Pwned', blocks: [textBlock('x')] },
        constructor: { title: 'Constructor', blocks: [textBlock('x')] },
        toString: { title: 'To string', blocks: [textBlock('x')] },
        hasOwnProperty: { title: 'Has own', blocks: [textBlock('x')] },
        fr: { title: 'Pain', blocks: [textBlock('Bonjour')] },
        xx: { title: 'Unknown', blocks: [textBlock('nope')] },
    };
    for (const code of POST_LANGUAGES)
        raw[code] = { title: `Title ${code}`, excerpt: `Note ${code}`, blocks: [textBlock(`<p>${code}</p>`)] };
    raw.en = {
        title: `  ${'a'.repeat(201)}  `,
        excerpt: ` ${'b'.repeat(301)} `,
        slug: ` ${'k'.repeat(150)} `,
        blocks: Array.from({ length: 201 }, (_item, index) => textBlock(`loaf ${index}`)),
    };
    raw.da = { title: '   ', excerpt: 'only a note', blocks: [] };
    raw.de = { title: '', blocks: [null, 'nope'] };
    const map = normalizeTranslations(raw);
    assert.deepEqual(Object.keys(map), ['nb', 'en', 'sv']);
    assert.equal(map.en.title.length, 200);
    assert.equal(map.en.title, 'a'.repeat(200));
    assert.equal(map.en.excerpt.length, 300);
    assert.equal(map.en.slug.length, 120);
    assert.equal(map.en.blocks.length, 200);
    assert.equal(map.en.blocks[0].text.includes('loaf 0'), true);
    assert.equal(map.nb.slug, 'title-nb');
    assert.equal(Object.hasOwn(map, 'fr'), false);
    assert.equal(Object.hasOwn(map, 'xx'), false);
    assert.equal(Object.hasOwn(map, 'da'), false);
    assert.equal(Object.hasOwn(map, 'de'), false);
    assert.equal(Object.hasOwn(map, '__proto__'), false);
    assert.equal(Object.hasOwn(map, 'constructor'), false);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.prototype.admin, undefined);

    const fromNull = Object.create(null);
    fromNull.__proto__ = { title: 'Pwned', blocks: [textBlock('x')] };
    fromNull.en = { title: 'Rye bread', slug: '  Kanel Bolle! ', blocks: [textBlock('<p>Sweet</p>')] };
    const kept = normalizeTranslations(fromNull);
    assert.deepEqual(Object.keys(kept), ['en']);
    assert.equal(kept.en.slug, 'kanel-bolle');
    assert.equal(Object.prototype.admin, undefined);

    const blankTitle = normalizeTranslations({ sv: { title: '   ', blocks: [textBlock('<p>Oven</p>')] } });
    assert.equal(blankTitle.sv.title, '');
    assert.equal(blankTitle.sv.slug, '');
    assert.equal(blankTitle.sv.blocks.length, 1);

    assert.deepEqual(normalizeTranslations(null), {});
    assert.deepEqual(normalizeTranslations(['en']), {});
    assert.deepEqual(normalizeTranslations('en'), {});
    assert.deepEqual(normalizeTranslations(Object.create({ en: { title: 'Inherited', blocks: [textBlock('no')] } })), {});

    const round = normalizePostV2({
        id: 'post-rye',
        title: 'Rye loaf',
        revisions: [{
            n: 1,
            title: 'Old loaf',
            excerpt: '',
            blocks: [],
            categories: [],
            tags: [],
            status: 'draft',
            savedAt: '2026-03-01T00:00:00.000Z',
            savedBy: 'baker-1',
            translations: { en: { title: 'Old', blocks: [textBlock('<p>Old</p>')] } },
        }],
        translations: { en: { title: 'Rye bread', blocks: [textBlock('<p>Hi</p>')] } },
    });
    assert.equal(round.translations.en.title, 'Rye bread');
    assert.equal('translations' in round.revisions[0], false);
    assert.deepEqual(normalizePostV2(round).translations, round.translations);
});

test('translation blocks are sanitized like the post blocks', () => {
    const normal = normalizePostV2({
        id: 'post-rye',
        title: 'Rye loaf',
        blocks: [{ type: 'text', text: HOSTILE_HTML }],
        translations: { en: { title: 'Rye bread', blocks: [{ type: 'text', text: HOSTILE_HTML }] } },
    });
    const block = normal.translations.en.blocks[0].text;
    assert.equal(block, normal.blocks[0].text);
    assert.equal(block.includes('<script'), false);
    assert.equal(block.includes('onerror'), false);
    assert.equal(block.includes('alert'), false);
    assert.equal(block.includes('rel='), false);
    assert.equal(block.includes('Warm'), true);
    assert.equal(block.includes('mill'), true);
    assert.equal(block.includes('https://example.invalid/oven.jpg'), true);

    const pulled = normalizePostV2({
        id: 'post-rye',
        title: 'Rye loaf',
        auto: { itemId: 'item-oven-1', contentHash: 'ab'.repeat(32) },
        blocks: [{ type: 'text', text: HOSTILE_HTML }],
        translations: { en: { title: 'Rye bread', blocks: [{ type: 'text', text: HOSTILE_HTML }] } },
    });
    const pulledBlock = pulled.translations.en.blocks[0].text;
    assert.equal(pulledBlock, pulled.blocks[0].text);
    assert.equal(pulledBlock.includes('rel="nofollow"'), true);
    assert.equal(pulledBlock.includes('evil'), false);
    assert.equal(pulledBlock.includes('<script'), false);
    assert.equal(pulledBlock.includes('onerror'), false);
    assert.equal(normal.blocks[0].text.includes('rel='), false);
});

test('a post without translations normalises byte-identically to before', () => {
    assert.equal(JSON.stringify(normalizePostV2(BARE_POST)), BARE_JSON);
    assert.equal('translations' in normalizePostV2(BARE_POST), false);
    for (const translations of [undefined, null, [], 'nope', {}, 1]) {
        assert.equal(JSON.stringify(normalizePostV2({ ...BARE_POST, translations })), BARE_JSON);
    }
    const titleOnly = { en: { title: 'Rye bread', slug: 'rye-bread', blocks: [] } };
    const blocksOnly = { sv: { title: '', blocks: [textBlock('<p>Oven</p>')] } };
    assert.equal(JSON.stringify(normalizePostV2({ ...BARE_POST, translations: { ...titleOnly, ...blocksOnly } })), BARE_JSON);
    const revision = normalizePostV2({
        ...BARE_POST,
        revisions: [{
            n: 1,
            title: 'Old loaf',
            excerpt: 'stale',
            blocks: [{ type: 'text', text: '<p>Old</p>' }],
            categories: [],
            tags: [],
            status: 'draft',
            savedAt: '2026-03-01T00:00:00.000Z',
            savedBy: 'baker-1',
            translations: { en: { title: 'Old', blocks: [textBlock('<p>Old en</p>')] } },
        }],
    });
    assert.equal('translations' in revision, false);
    assert.equal('translations' in revision.revisions[0], false);
});

test('publicPost without a locale is byte-identical and never exposes the translations map', () => {
    const stored = normalizePostV2({
        ...BARE_POST,
        revisions: [{ n: 1, title: 'Old loaf', excerpt: '', blocks: [], categories: [], tags: [], status: 'draft', savedAt: '2026-03-01T00:00:00.000Z', savedBy: 'baker-1' }],
        approval: { state: 'approved', requestedAt: '2026-04-01T00:00:00.000Z', requestedBy: 'baker-1' },
        translations: { en: { title: 'Rye bread', slug: 'rye-bread', excerpt: 'A note', blocks: [textBlock('<p>Warm</p>')] } },
    });
    const view = publicPost(stored);
    assert.equal(JSON.stringify(view), BARE_PUBLIC_JSON);
    assert.equal(JSON.stringify(publicPost(stored)), JSON.stringify(publicPost(normalizePostV2(BARE_POST))));
    assert.equal('translations' in view, false);
    assert.equal('language' in view, false);
    assert.equal('revisions' in view, false);
    assert.equal('approval' in view, false);
    assert.equal(publicPost(null), null);
    assert.equal(publicPost(null, { locale: 'en' }), null);
});

test('publicPost with a locale lays the translation over the post and falls back when none is usable', () => {
    const post = normalizePostV2({
        ...BARE_POST,
        translations: {
            nb: { title: 'Rugbrod', slug: 'rugbrod', excerpt: 'Grovt', blocks: [textBlock('<p>Norsk</p>')] },
            en: { title: 'Rye bread', slug: 'rye-bread', excerpt: '', blocks: [textBlock('<p>English</p>')] },
            de: { title: 'Roggenlaib', slug: 'roggenlaib', blocks: [] },
        },
    });
    const english = publicPost(post, { locale: 'en-GB' });
    assert.equal(english.language, 'en');
    assert.equal(english.title, 'Rye bread');
    assert.equal(english.slug, 'rye-bread');
    assert.equal(english.excerpt, 'A dark loaf');
    assert.equal(english.blocks[0].text.includes('English'), true);
    assert.equal(english.id, 'post-rye');
    assert.equal(english.status, 'published');
    assert.deepEqual(english.categories, ['bread']);
    assert.equal('translations' in english, false);
    assert.equal(Object.keys(english).at(-1), 'language');

    const norwegian = publicPost(post, { locale: 'no' });
    assert.equal(norwegian.language, 'nb');
    assert.equal(norwegian.title, 'Rugbrod');
    assert.equal(norwegian.slug, 'rugbrod');
    assert.equal(norwegian.excerpt, 'Grovt');
    assert.equal(pickTranslation(post, 'nn').title, 'Rugbrod');
    assert.equal(pickTranslation(post, 'en_GB').slug, 'rye-bread');

    const base = publicPost(post);
    assert.deepEqual(publicPost(post, { locale: 'fr' }), base);
    assert.deepEqual(publicPost(post, { locale: 'de' }), base);
    assert.equal(post.translations.de.title, 'Roggenlaib');
    assert.equal(post.translations.de.blocks.length, 0);
    assert.equal(pickTranslation(post, 'de'), null);
    assert.equal(pickTranslation({ title: 'Rye loaf' }, 'en'), null);
    assert.equal(pickTranslation(null, 'en'), null);
    assert.equal(pickTranslation({ translations: null }, 'en-GB'), null);
    assert.equal(pickTranslation({ translations: [] }, 'en'), null);
});

test('localizedPost does not mutate its input', () => {
    const post = {
        id: 'loaf-1',
        title: 'Rugbrod',
        slug: 'rugbrod',
        excerpt: 'Grovt brod',
        blocks: [{ id: 'b1', type: 'text', text: '<p>Varmt</p>' }],
        translations: {
            en: { title: 'Rye bread', excerpt: '', slug: 'rye-bread', blocks: [{ id: 'e1', type: 'text', text: '<p>Warm</p>' }] },
        },
    };
    const before = JSON.stringify(post);
    const next = localizedPost(post, 'en-GB');
    assert.equal(JSON.stringify(post), before);
    assert.notEqual(next, post);
    assert.equal(next.title, 'Rye bread');
    assert.equal(next.excerpt, 'Grovt brod');
    assert.equal(next.slug, 'rye-bread');
    assert.equal(next.language, 'en');
    assert.equal(next.blocks[0].text, '<p>Warm</p>');
    assert.notEqual(next.blocks, post.translations.en.blocks);
    next.title = 'Changed';
    next.blocks.push({ id: 'extra', type: 'text', text: 'nope' });
    assert.equal(post.title, 'Rugbrod');
    assert.equal(post.translations.en.title, 'Rye bread');
    assert.equal(post.translations.en.blocks.length, 1);
    assert.equal(localizedPost(post, 'fr'), post);
});

test('checkLocaleSlugs rejects a duplicate slug on the same blog path and allows it on another path', () => {
    const rye = {
        id: 'post-rye',
        slug: 'rye-loaf',
        translations: {
            nb: { title: 'Annet', slug: 'other-slug', blocks: [textBlock('x')] },
            en: { title: 'Rye', slug: 'rye-loaf', blocks: [textBlock('x')] },
        },
    };
    const oat = {
        id: 'post-oat',
        slug: 'oat-loaf',
        translations: { en: { title: 'Oat', slug: 'Rye-Loaf', blocks: [textBlock('x')] } },
    };
    const bun = {
        id: 'post-bun',
        slug: 'cardamom-bun',
        translations: { sv: { title: 'Bulle', slug: 'rye-loaf', blocks: [textBlock('x')] } },
    };
    assert.deepEqual(checkLocaleSlugs(oat, [rye], { defaultLocale: 'nb' }), {
        ok: false,
        language: 'en',
        slug: 'rye-loaf',
        conflictId: 'post-rye',
    });
    assert.deepEqual(checkLocaleSlugs(bun, [rye], { defaultLocale: 'nb' }), {
        ok: false,
        language: 'sv',
        slug: 'rye-loaf',
        conflictId: 'post-rye',
    });
    assert.deepEqual(checkLocaleSlugs({
        id: 'post-de',
        slug: 'other-loaf',
        translations: { de: { title: 'Brot', slug: 'roggen', blocks: [textBlock('x')] } },
    }, [rye], { defaultLocale: 'nb' }), { ok: true });
    assert.deepEqual(checkLocaleSlugs({ id: 'post-other', slug: 'Rye-Loaf' }, [rye], { defaultLocale: 'nb' }), {
        ok: false,
        language: 'nb',
        slug: 'rye-loaf',
        conflictId: 'post-rye',
    });
    assert.deepEqual(checkLocaleSlugs(rye, [], { defaultLocale: 'nb' }), { ok: true });
    assert.deepEqual(checkLocaleSlugs(oat, [rye, oat], { defaultLocale: 'nb' }).conflictId, 'post-rye');

    const owners = localeSlugOwners([rye, oat], { defaultLocale: 'nb' });
    assert.equal(owners['/blogg/:slug']['rye-loaf'], 'post-rye');
    assert.equal(Object.hasOwn(owners['/blogg/:slug'], 'other-slug'), false);
    assert.equal(owners['/blog/:slug']['rye-loaf'], 'post-rye');
    assert.equal(owners['/blogg/:slug']['oat-loaf'], 'post-oat');
    const nasty = localeSlugOwners([{ id: 'post-proto', slug: '__proto__' }], { defaultLocale: 'nb' });
    assert.equal(Object.hasOwn(nasty['/blogg/:slug'], '__proto__'), true);
    assert.equal(nasty['/blogg/:slug']['__proto__'], 'post-proto');
    assert.equal({}.polluted, undefined);
});

test('checkLocaleSlugs rejects reserved words in any case', () => {
    for (const word of RESERVED_POST_SLUGS) {
        const mixed = `${word.slice(0, 1).toUpperCase()}${word.slice(1).toUpperCase()}`;
        const own = checkLocaleSlugs({ id: 'post-rye', slug: ` ${mixed} ` }, [], { defaultLocale: 'nb' });
        assert.equal(own.ok, false, word);
        assert.equal(own.language, 'nb');
        assert.equal(own.slug, word);
        assert.equal(own.conflictId, null);
        const translated = checkLocaleSlugs({
            id: 'post-rye',
            slug: 'cardamom-bun',
            translations: { en: { slug: mixed, title: 'Rye', blocks: [textBlock('x')] } },
        }, [], { defaultLocale: 'no' });
        assert.equal(translated.ok, false, word);
        assert.equal(translated.language, 'en');
        assert.equal(translated.slug, word);
    }
    assert.deepEqual(checkLocaleSlugs({ id: 'post-rye', slug: 'cardamom-bun' }, [], { defaultLocale: 'nb' }), { ok: true });
    assert.equal(RESERVED_POST_SLUGS.includes('api'), true);
    assert.equal(RESERVED_POST_SLUGS.includes('admin'), true);
    assert.equal(RESERVED_POST_SLUGS.includes('taxonomy'), true);
    assert.equal(RESERVED_POST_SLUGS.includes('blog'), true);
    assert.equal(RESERVED_POST_SLUGS.includes('blogg'), true);
});

function publishedLoaf(extra = {}) {
    return {
        id: 'post-rye',
        status: 'published',
        title: 'Rugbrod',
        slug: 'rugbrød',
        excerpt: 'Grovt',
        blocks: [textBlock('<p>Varmt</p>')],
        translations: {
            de: { title: 'Roggenlaib', slug: 'roggenlaib', excerpt: 'Dunkel', blocks: [textBlock('<p>Warm</p>')] },
            sv: { title: 'Ragbrod', slug: 'ragbrod', blocks: [] },
            en: { title: 'Rye bread', slug: 'rye-bread', excerpt: 'A dark loaf', blocks: [textBlock('<p>Warm</p>')] },
        },
        ...extra,
    };
}

test('postAlternates lists the default language, the usable translations and x-default with absolute hrefs, and nothing for a draft', () => {
    const post = publishedLoaf();
    const opts = { origin: ORIGIN, defaultLocale: 'nb' };
    assert.equal(isPostPublic(post), true);
    assert.deepEqual(postAlternates(post, opts), [
        { hreflang: 'nb', href: 'https://example.invalid/blogg/rugbr%C3%B8d' },
        { hreflang: 'en', href: 'https://example.invalid/blog/rye-bread' },
        { hreflang: 'de', href: 'https://example.invalid/blog/roggenlaib' },
        { hreflang: 'x-default', href: 'https://example.invalid/blogg/rugbr%C3%B8d' },
    ]);
    assert.deepEqual(postAlternates(publishedLoaf({ status: 'draft' }), opts), []);
    assert.deepEqual(postAlternates(publishedLoaf({ status: 'pending' }), opts), []);
    const rows = sitemapAlternates([
        publishedLoaf({ status: 'draft', id: 'post-draft' }),
        post,
    ], opts);
    assert.deepEqual(rows, [{ id: 'post-rye', alternates: postAlternates(post, opts) }]);
});

test('postAlternates refuses an origin with credentials, a path or a non-http scheme', () => {
    const post = publishedLoaf();
    const refused = [
        'https://user:pass@example.invalid',
        'https://baker@example.invalid',
        'https://example.invalid/oven',
        'https://example.invalid/oven/',
        'https://example.invalid?oven=1',
        'https://example.invalid#loaf',
        'ftp://example.invalid',
        'file:///tmp/oven',
        'javascript:alert(1)',
        '//example.invalid',
        'not a url',
        '',
    ];
    for (const origin of refused)
        assert.deepEqual(postAlternates(post, { origin, defaultLocale: 'nb' }), [], origin);
    assert.deepEqual(postAlternates(post, { origin: 'http://example.invalid', defaultLocale: 'nb' })[0], {
        hreflang: 'nb',
        href: 'http://example.invalid/blogg/rugbr%C3%B8d',
    });
});

test('alternates are stable in order and skip a language with no usable translation', () => {
    const post = publishedLoaf({
        translations: {
            da: { title: '  ', blocks: [] },
            de: { title: 'Roggenlaib', slug: 'roggenlaib', blocks: [textBlock('<p>Warm</p>')] },
            sv: { title: 'Ragbrod', slug: 'ragbrod', excerpt: 'a note and nothing else', blocks: [] },
            en: { title: 'Rye bread', slug: 'rye-bread', blocks: [textBlock('<p>Warm</p>')] },
        },
    });
    const opts = { origin: ORIGIN, defaultLocale: 'nb' };
    const once = postAlternates(post, opts);
    const twice = postAlternates(post, opts);
    assert.deepEqual(twice, once);
    assert.deepEqual(once.map((row) => row.hreflang), ['nb', 'en', 'de', 'x-default']);
    assert.equal(once.some((row) => row.hreflang === 'sv'), false);
    assert.equal(once.some((row) => row.hreflang === 'da'), false);
    assert.equal(once.at(-1).href, once[0].href);
    for (const row of once)
        assert.equal(row.href.startsWith(`${ORIGIN}/`), true);

    const englishFirst = postAlternates({
        ...post,
        translations: {
            ...post.translations,
            nb: { title: 'Rugbrod', slug: 'rugbrod', blocks: [textBlock('<p>Norsk</p>')] },
        },
    }, { ...opts, defaultLocale: 'en-GB' });
    assert.deepEqual(englishFirst.map((row) => row.hreflang), ['en', 'nb', 'de', 'x-default']);
    assert.equal(englishFirst[0].href, 'https://example.invalid/blog/rugbr%C3%B8d');
    assert.equal(englishFirst[1].href, 'https://example.invalid/blogg/rugbrod');
    assert.equal(englishFirst.at(-1).href, englishFirst[0].href);
    assert.equal(buildPath('blogPost', { slug: 'rye-bread' }, defaultRoutes('en')), '/blog/rye-bread');

    const filtered = postAlternates(post, { ...opts, languages: ['de', 'sv', 'en-GB'] });
    assert.deepEqual(filtered.map((row) => row.hreflang), ['en', 'de', 'x-default']);
    assert.equal(filtered.at(-1).href, 'https://example.invalid/blogg/rugbr%C3%B8d');

    const skipping = postAlternates(post, {
        ...opts,
        pathFor(language, slug) {
            if (language === 'de')
                return '';
            return buildPath('blogPost', { slug }, defaultRoutes(language));
        },
    });
    assert.equal(skipping.some((row) => row.hreflang === 'de'), false);
    assert.equal(skipping.at(-1).hreflang, 'x-default');
});

/** Hash of a post with no translations, from the fingerprint shape before translations were included. */
const BARE_FINGERPRINT = '86ddd5f5f389ecddcef0a01659399f30350b83e73372a576cb9379b1849b0b63';

const FINGERPRINT_POST = Object.freeze({
    title: 'Rye loaf',
    excerpt: 'A dark loaf',
    blocks: Object.freeze([Object.freeze({ type: 'text', text: '<p>Warm from the oven.</p>' })]),
    categories: Object.freeze(['bread']),
    tags: Object.freeze(['rye']),
});

function regulatedGate() {
    return createRegulated({
        sections: () => ({ compliance: { regulated: true } }),
        compliance: {},
        store: {},
    });
}

test('a post without translations keeps the previous fingerprint, and a translation edit is a new one', () => {
    assert.equal(postFingerprint(FINGERPRINT_POST), BARE_FINGERPRINT);
    assert.equal(postFingerprint({ ...FINGERPRINT_POST, id: 'post-rye', status: 'published' }), BARE_FINGERPRINT);
    assert.equal(postFingerprint({ ...FINGERPRINT_POST, translations: {} }), BARE_FINGERPRINT);
    assert.equal(postFingerprint({ ...FINGERPRINT_POST, translations: null }), BARE_FINGERPRINT);

    const approved = {
        ...FINGERPRINT_POST,
        status: 'published',
        approval: { state: 'approved' },
        translations: {
            en: { title: 'Rye bread', excerpt: 'A note', slug: 'rye-bread', blocks: [{ type: 'text', text: '<p>Warm.</p>' }] },
        },
    };
    assert.notEqual(postFingerprint(approved), BARE_FINGERPRINT);
    const edited = {
        ...approved,
        translations: { en: { ...approved.translations.en, title: 'Rye bread edited' } },
    };
    assert.notEqual(postFingerprint(edited), postFingerprint(approved));
    const gate = regulatedGate();
    assert.equal(gate.postGate(approved, approved).post.status, 'published');
    const demoted = gate.postGate(edited, approved);
    assert.equal(demoted.ok, true);
    assert.equal(demoted.post.status, 'pending');
});

test('a disease word in a translation is refused like the same word in the post', () => {
    const gate = regulatedGate();
    const sentence = 'This cures cancer';
    const main = gate.postGate({ title: sentence, status: 'pending', blocks: [] }, null);
    const viaTitle = gate.postGate({
        title: 'Oven notes',
        status: 'pending',
        blocks: [{ type: 'text', text: 'Warm bread.' }],
        translations: { en: { title: sentence, excerpt: '', slug: 'oven-notes', blocks: [{ type: 'text', text: 'Warm bread.' }] } },
    }, null);
    assert.equal(main.ok, false);
    assert.equal(main.code, 'claims-blocked');
    assert.equal(viaTitle.ok, false);
    assert.equal(viaTitle.code, 'claims-blocked');
    assert.deepEqual(viaTitle.terms.sort(), main.terms.sort());

    const viaExcerpt = gate.postGate({
        title: 'Oven notes',
        status: 'pending',
        blocks: [],
        translations: { en: { title: 'Oven notes', excerpt: sentence, slug: 'oven-notes', blocks: [{ type: 'text', text: 'Warm.' }] } },
    }, null);
    assert.equal(viaExcerpt.ok, false);
    assert.deepEqual(viaExcerpt.terms.sort(), main.terms.sort());

    const viaBlock = gate.postGate({
        title: 'Oven notes',
        status: 'pending',
        blocks: [],
        translations: { sv: { title: 'Ugn', excerpt: '', slug: 'ugn', blocks: [{ type: 'text', text: `<p>${sentence}.</p>` }] } },
    }, null);
    assert.equal(viaBlock.ok, false);
    assert.deepEqual(viaBlock.terms.sort(), main.terms.sort());

    const viaSlug = gate.postGate({
        title: 'Oven notes',
        status: 'pending',
        blocks: [],
        translations: { da: { title: 'Ovn', excerpt: '', slug: 'cancer', blocks: [{ type: 'text', text: 'Warm.' }] } },
    }, null);
    assert.equal(viaSlug.ok, false);
    assert.ok(viaSlug.terms.includes('cancer'));

    const draft = gate.postGate({
        title: 'Oven notes',
        status: 'draft',
        blocks: [],
        translations: { en: { title: sentence, excerpt: '', slug: 'oven', blocks: [{ type: 'text', text: 'x' }] } },
    }, null);
    assert.equal(draft.ok, true);
    assert.equal(draft.post.status, 'draft');
});

test('a default-language translation is not served, and is dropped when the language is known', () => {
    const post = {
        id: 'post-rye',
        title: 'Rye loaf',
        slug: 'rye-loaf',
        excerpt: 'A dark loaf',
        status: 'published',
        blocks: [textBlock('<p>Warm from the oven.</p>')],
        translations: {
            nb: { title: 'Rugbrod', slug: 'rugbrod', excerpt: 'Grovt', blocks: [textBlock('<p>Norsk</p>')] },
            en: { title: 'Rye bread', slug: 'rye-bread', excerpt: '', blocks: [textBlock('<p>English</p>')] },
        },
    };
    const own = publicPost(post, { locale: 'nb', defaultLocale: 'nb' });
    assert.equal(own.title, 'Rye loaf');
    assert.equal(own.slug, 'rye-loaf');
    assert.equal('language' in own, false);
    assert.equal(pickTranslation(post, 'no', 'nb'), null);
    assert.equal(pickTranslation(post, 'nn', 'no'), null);
    assert.equal(localizedPost(post, 'nb', 'nb'), post);
    const english = publicPost(post, { locale: 'en', defaultLocale: 'no' });
    assert.equal(english.title, 'Rye bread');
    assert.equal(english.slug, 'rye-bread');
    assert.equal(english.language, 'en');

    const map = normalizeTranslations({
        nb: { title: 'Rugbrod', slug: 'rugbrod', blocks: [textBlock('<p>Norsk</p>')] },
        en: { title: 'Rye bread', slug: 'rye-bread', blocks: [textBlock('<p>English</p>')] },
    }, { defaultLocale: 'no' });
    assert.deepEqual(Object.keys(map), ['en']);
    assert.equal(normalizeTranslations({
        en: { title: 'Rye bread', blocks: [textBlock('<p>English</p>')] },
    }, { defaultLocale: 'fr' }).en.title, 'Rye bread');
});

test('nb own slugs stay on /blogg, and sv, en and da slugs share /blog', () => {
    const rye = { id: 'post-rye', slug: 'rye-loaf' };
    const swedish = {
        id: 'post-sv',
        slug: 'knekkebrod',
        translations: { sv: { title: 'Knekke', slug: 'rye-loaf', blocks: [textBlock('x')] } },
    };
    assert.deepEqual(checkLocaleSlugs(swedish, [rye], { defaultLocale: 'nb' }), { ok: true });
    const english = { id: 'post-en', slug: 'cardamom-bun' };
    const danish = {
        id: 'post-da',
        slug: 'kanel',
        translations: { da: { title: 'Kanel', slug: 'cardamom-bun', blocks: [textBlock('x')] } },
    };
    assert.deepEqual(checkLocaleSlugs(danish, [english], { defaultLocale: 'en' }), {
        ok: false,
        language: 'da',
        slug: 'cardamom-bun',
        conflictId: 'post-en',
    });
    assert.deepEqual(checkLocaleSlugs(swedish, [english], { defaultLocale: 'en' }), { ok: true });
    const swedishBun = {
        id: 'post-sv-bun',
        slug: 'kanelbulle',
        translations: { sv: { title: 'Bulle', slug: 'cardamom-bun', blocks: [textBlock('x')] } },
    };
    assert.deepEqual(checkLocaleSlugs(swedishBun, [english], { defaultLocale: 'en' }), {
        ok: false,
        language: 'sv',
        slug: 'cardamom-bun',
        conflictId: 'post-en',
    });
    assert.deepEqual(checkLocaleSlugs({ id: 'post-new', slug: 'fresh-loaf' }, [], {}), {
        ok: false,
        language: '',
        slug: 'fresh-loaf',
        conflictId: null,
    });
    const wide = localeSlugOwners([{ id: 'post-a', slug: 'rye-loaf' }], {});
    assert.equal(wide['/blogg/:slug']['rye-loaf'], 'post-a');
    assert.equal(wide['/blog/:slug']['rye-loaf'], 'post-a');
});

test('a punctuation-only translation slug is dropped and an explicit post slug is kept', () => {
    const dropped = normalizeTranslations({
        en: { title: 'Rye bread', slug: '!!!', blocks: [textBlock('<p>Warm</p>')] },
    });
    assert.equal(dropped.en.slug, '');
    const fromTitle = normalizeTranslations({
        en: { title: '???', blocks: [textBlock('<p>Warm</p>')] },
    });
    assert.equal(fromTitle.en.slug, '');
    const explicit = normalizeTranslations({
        en: { title: 'Rye bread', slug: ' post ', blocks: [textBlock('<p>Warm</p>')] },
    });
    assert.equal(explicit.en.slug, 'post');
    const titled = normalizeTranslations({
        sv: { title: 'Post', blocks: [textBlock('<p>Warm</p>')] },
    });
    assert.equal(titled.sv.slug, 'post');
});

test('localizedPost recomputes reading time from the translation blocks', () => {
    const words = Array.from({ length: 201 }, () => 'loaf').join(' ');
    const post = {
        title: 'Rye loaf',
        slug: 'rye-loaf',
        excerpt: 'A dark loaf',
        readingMinutes: 1,
        blocks: [textBlock('<p>Short.</p>')],
        translations: {
            en: { title: 'Rye bread', excerpt: '', slug: 'rye-bread', blocks: [textBlock(`<p>${words}</p>`)] },
        },
    };
    const next = localizedPost(post, 'en');
    assert.equal(next.readingMinutes, 2);
    assert.equal(post.readingMinutes, 1);
    assert.equal(publicPost(post, { locale: 'en' }).readingMinutes, 2);
});

test('publicPost accepts a null options argument', () => {
    const post = normalizePostV2(BARE_POST);
    assert.equal(JSON.stringify(publicPost(post, null)), BARE_PUBLIC_JSON);
    assert.equal(JSON.stringify(publicPost(post, undefined)), BARE_PUBLIC_JSON);
});

test('postAlternates accepts one trailing slash and a capitalised host', () => {
    const post = publishedLoaf();
    assert.equal(postAlternates(post, { origin: 'https://example.invalid/', defaultLocale: 'nb' })[0].href, 'https://example.invalid/blogg/rugbr%C3%B8d');
    assert.equal(postAlternates(post, { origin: 'https://Example.Invalid', defaultLocale: 'nb' })[0].href, 'https://example.invalid/blogg/rugbr%C3%B8d');
    assert.equal(postAlternates(post, { origin: 'HTTPS://Example.Invalid/', defaultLocale: 'nb' })[0].href, 'https://example.invalid/blogg/rugbr%C3%B8d');
    assert.deepEqual(postAlternates(post, { origin: 'https://example.invalid//', defaultLocale: 'nb' }), []);
    assert.deepEqual(postAlternates(post, { origin: 'https://example.invalid/oven/', defaultLocale: 'nb' }), []);
});

test('a translated image url, alt text and block type count for approval and for the claims check', () => {
    const gate = regulatedGate();
    const image = { type: 'image', url: '/uploads/loaf.jpg', alt: 'A loaf', text: '' };
    const approved = {
        ...FINGERPRINT_POST,
        status: 'published',
        approval: { state: 'approved' },
        translations: { en: { title: 'Rye bread', excerpt: '', slug: 'rye-bread', blocks: [image] } },
    };
    const swapped = { ...approved, translations: { en: { ...approved.translations.en, blocks: [{ ...image, url: '/uploads/other.jpg' }] } } };
    assert.notEqual(postFingerprint(swapped), postFingerprint(approved), 'an image swap in a translation changes the fingerprint');
    const retyped = { ...approved, translations: { en: { ...approved.translations.en, blocks: [{ ...image, type: 'heading', level: 2 }] } } };
    assert.notEqual(postFingerprint(retyped), postFingerprint(approved), 'a block type or level change changes the fingerprint');
    assert.equal(gate.postGate(swapped, approved).post.status, 'pending', 'an approved post goes back to pending');
    const claim = gate.postGate({
        title: 'Oven notes',
        status: 'pending',
        blocks: [],
        translations: { en: { title: 'Oven notes', excerpt: '', slug: 'oven-notes', blocks: [{ ...image, alt: 'This cures cancer' }] } },
    }, null);
    assert.equal(claim.ok, false, 'a claim in a translated image alt text is refused like one in the post');
});

test('a Swedish and an English translation slug on different posts collide on the path the link builder gives both', () => {
    const published = (id, translations) => ({
        id,
        status: 'published',
        title: id,
        slug: `${id}-own`,
        blocks: [textBlock('<p>x</p>')],
        translations,
    });
    const swedish = published('post-b', { sv: { title: 'Svenska', slug: 'foo', blocks: [textBlock('<p>x</p>')] } });
    const english = published('post-c', { en: { title: 'English', slug: 'foo', blocks: [textBlock('<p>x</p>')] } });
    const opts = { origin: ORIGIN, defaultLocale: 'nb' };
    const svHref = postAlternates(swedish, opts).find((row) => row.hreflang === 'sv').href;
    const enHref = postAlternates(english, opts).find((row) => row.hreflang === 'en').href;
    assert.equal(svHref, 'https://example.invalid/blog/foo');
    assert.equal(svHref, enHref);
    assert.deepEqual(checkLocaleSlugs(english, [swedish], { defaultLocale: 'nb' }), {
        ok: false,
        language: 'en',
        slug: 'foo',
        conflictId: 'post-b',
    });
    assert.deepEqual(checkLocaleSlugs(swedish, [english], { defaultLocale: 'nb' }), {
        ok: false,
        language: 'sv',
        slug: 'foo',
        conflictId: 'post-c',
    });
    const owners = localeSlugOwners([swedish, english], { defaultLocale: 'nb' });
    assert.equal(owners['/blog/:slug'].foo, 'post-b');
    assert.equal(Object.hasOwn(owners['/blogg/:slug'], 'foo'), false);
});

test('a site whose own language is sv keeps its own slugs on /blog beside English translation slugs', () => {
    const own = { id: 'post-own', status: 'published', title: 'Eget', slug: 'foo', blocks: [textBlock('<p>x</p>')] };
    const english = {
        id: 'post-en',
        status: 'published',
        title: 'Other',
        slug: 'other',
        blocks: [textBlock('<p>x</p>')],
        translations: { en: { title: 'English', slug: 'foo', blocks: [textBlock('<p>x</p>')] } },
    };
    const opts = { origin: ORIGIN, defaultLocale: 'sv' };
    assert.equal(postAlternates(own, opts)[0].href, 'https://example.invalid/blog/foo');
    assert.equal(postAlternates(english, opts).find((row) => row.hreflang === 'en').href, 'https://example.invalid/blog/foo');
    assert.deepEqual(checkLocaleSlugs(english, [own], { defaultLocale: 'sv' }), {
        ok: false,
        language: 'en',
        slug: 'foo',
        conflictId: 'post-own',
    });
    assert.deepEqual(checkLocaleSlugs(own, [english], { defaultLocale: 'sv' }), {
        ok: false,
        language: 'sv',
        slug: 'foo',
        conflictId: 'post-en',
    });
    const owners = localeSlugOwners([own], { defaultLocale: 'sv' });
    assert.equal(owners['/blog/:slug'].foo, 'post-own');
    assert.equal(Object.hasOwn(owners['/blogg/:slug'], 'foo'), false);
});

test('an nb slug and an sv slug on different posts sit on different paths, and the check agrees with the link builder', () => {
    const published = (id, language) => ({
        id,
        status: 'published',
        title: id,
        slug: `${id}-own`,
        blocks: [textBlock('<p>x</p>')],
        translations: { [language]: { title: id, slug: 'foo', blocks: [textBlock('<p>x</p>')] } },
    });
    const norwegian = published('post-nb', 'nb');
    const swedish = published('post-sv', 'sv');
    const opts = { origin: ORIGIN, defaultLocale: 'en' };
    const nbHref = postAlternates(norwegian, opts).find((row) => row.hreflang === 'nb').href;
    const svHref = postAlternates(swedish, opts).find((row) => row.hreflang === 'sv').href;
    assert.equal(nbHref, 'https://example.invalid/blogg/foo');
    assert.equal(svHref, 'https://example.invalid/blog/foo');
    assert.notEqual(nbHref, svHref);
    assert.deepEqual(checkLocaleSlugs(swedish, [norwegian], { defaultLocale: 'en' }), { ok: true });
    assert.deepEqual(checkLocaleSlugs(norwegian, [swedish], { defaultLocale: 'en' }), { ok: true });
});
