// Posts v2: stored shape, the public read, and the posts file migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isPostPublic, normalizePost, publicPost, publishDuePost } from '../server/blog.js';
import { approve, approvalNote, reject, submitForApproval } from '../server/posts/approval.js';
import { previewLifetimeHours, signPreviewToken, verifyPreviewToken } from '../server/posts/preview.js';
import { pushRevision } from '../server/posts/revisions.js';
import { featureRegistry } from '../server/features.js';
import { normalizeBlockV2, normalizePostV2, normalizeTaxonomy, readingMinutes } from '../server/posts/model.js';
import { migration, reverse } from '../server/migrations/2.4.0-posts.js';
import { createStore } from '../server/store.js';
import { buildSitemapXml } from '../server/seo-sitemap.js';
import { bootCms } from './_cms-boot.js';

const KEPT = ['title', 'slug', 'status', 'scheduledAt', 'publishedAt', 'createdAt', 'updatedAt', 'authorId', 'authorName', 'excerpt', 'featuredImage'];

function tempDir(prefix) {
    return mkdtempSync(path.join(tmpdir(), prefix));
}

function ctxFor(root) {
    const cmsDir = path.join(root, 'cms');
    const ctx = {
        dataPath: root,
        cmsDir,
        writes: 0,
        readJson(rel, fallback) {
            const file = path.join(cmsDir, rel);
            if (!existsSync(file))
                return fallback;
            try {
                return JSON.parse(readFileSync(file, 'utf8'));
            }
            catch {
                return fallback;
            }
        },
        writeJson(rel, value) {
            ctx.writes += 1;
            writeFileSync(path.join(cmsDir, rel), JSON.stringify(value, null, 2));
        },
    };
    return ctx;
}

function v1Slugify(value) {
    return String(value || '').toLowerCase().trim().replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '') || 'post';
}

/** The pre-v2 normaliser, copied here so a later change to the live one cannot hide a broken read. */
function v1Post(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const title = String(raw.title || '').trim();
    const statusRaw = String(raw.status || 'draft').trim().toLowerCase();
    const status = statusRaw === 'published' || statusRaw === 'scheduled' ? statusRaw : 'draft';
    const blocks = (Array.isArray(raw.blocks) ? raw.blocks : []).map((block, index) => {
        if (!block || typeof block !== 'object')
            return null;
        const type = String(block.type || '').trim() === 'image' ? 'image' : 'text';
        const id = String(block.id || `block-${index}`);
        if (type === 'image') {
            return { id, type: 'image', url: String(block.url || '').trim(), alt: String(block.alt || '').trim() };
        }
        return { id, type: 'text', text: String(block.text || block.html || block.content || '') };
    }).filter(Boolean);
    return {
        id: String(raw.id || ''),
        title,
        slug: String(raw.slug || v1Slugify(title)),
        status,
        publishedAt: String(raw.publishedAt || '').trim(),
        excerpt: String(raw.excerpt || '').trim().slice(0, 300),
        blocks,
    };
}

function publicFields(row) {
    const post = v1Post(row);
    return {
        title: post.title,
        slug: post.slug,
        publishedAt: post.publishedAt,
        excerpt: post.excerpt,
        blocks: post.blocks,
    };
}

function comparePayload(before, after) {
    return ['title', 'slug', 'publishedAt', 'excerpt', 'blocks'].filter((field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]));
}

test('taxonomy, reading time and blocks are normalised', () => {
    assert.deepEqual(normalizeTaxonomy('bread'), []);
    assert.deepEqual(normalizeTaxonomy(null), []);
    assert.deepEqual(
        normalizeTaxonomy([' Bread ', 'bread', 'BREAD', 'Hello World', 'hello-world']),
        ['bread', 'hello-world'],
    );
    assert.equal(normalizeTaxonomy(Array.from({ length: 15 }, (_n, i) => `tag${i}`)).length, 12);
    assert.equal(normalizeTaxonomy(['a'.repeat(50)])[0], 'a'.repeat(40));

    const words = Array.from({ length: 201 }, () => 'loaf').join(' ');
    assert.equal(readingMinutes([]), 1);
    assert.equal(readingMinutes([{ type: 'text', text: '' }]), 1);
    assert.equal(readingMinutes([{ type: 'text', text: `<p>${words}</p>` }]), 2);

    const heading = normalizeBlockV2({ type: 'heading', id: 'h1', text: 'Oven notes', level: 3 });
    assert.deepEqual(heading, { id: 'h1', type: 'heading', text: 'Oven notes', level: 3 });
    const hostile = normalizeBlockV2({ type: 'heading', level: 2, text: '&lt;img src=x onerror=alert(1)&gt;' });
    assert.equal(hostile.text.includes('<img'), false);
    assert.match(hostile.text, /&lt;img/);
    assert.equal(normalizeBlockV2({ type: 'heading', text: 'Oven notes', level: 4 }).level, 2);
    assert.deepEqual(
        normalizeBlockV2({ type: 'quote', id: 'q1', text: 'Warm bread' }),
        { id: 'q1', type: 'quote', text: 'Warm bread' },
    );
    const text = normalizeBlockV2({ type: 'text', id: 't1', text: '<p>Hi</p><script>alert(1)</script>' });
    assert.equal(text.text.includes('<script'), false);
    assert.equal(text.text.includes('alert'), false);
    assert.equal(text.text.includes('Hi'), true);
    assert.equal(normalizeBlockV2({ type: 'image', url: 'javascript:alert(1)', alt: 'x' }), null);
    assert.equal(normalizeBlockV2({ type: 'video', url: 'https://example.com/a.mp4' }), null);
    assert.equal(normalizeBlockV2({ type: 'image', id: 'i1', url: 'https://example.com/a.jpg', alt: 'A' }).url, 'https://example.com/a.jpg');
    assert.equal(normalizeBlockV2({ type: 'image', url: '/uploads/a.jpg', alt: 'A' }).url, '/uploads/a.jpg');

    const pending = normalizePostV2({ id: '1', title: 'Wait', status: 'PENDING', readingMinutes: 50, blocks: [] });
    assert.equal(pending.status, 'pending');
    assert.equal(pending.readingMinutes, 1);
    assert.deepEqual(pending.categories, []);
    assert.equal(normalizePostV2({ id: '1', title: 'Wait', status: 'nope' }).status, 'draft');
    assert.equal(normalizePost({ id: '1', title: 'Wait', status: 'pending' }).status, 'pending');
    const due = publishDuePost({ id: '1', title: 'Wait', status: 'pending', blocks: [] });
    assert.equal(due.status, 'pending');
    assert.equal(isPostPublic(due), false);

    const exposed = publicPost({
        id: '1',
        title: 'T',
        slug: 't',
        status: 'published',
        publishedAt: '',
        authorName: 'Baker One',
        excerpt: '',
        featuredImage: '',
        blocks: [],
        categories: ['bread'],
        tags: ['rye'],
        readingMinutes: 2,
        revisions: [{ text: 'old' }],
        approvalNote: 'looks good',
        v1Copy: { title: 'old' },
    });
    assert.deepEqual(exposed.categories, ['bread']);
    assert.deepEqual(exposed.tags, ['rye']);
    assert.equal(exposed.readingMinutes, 2);
    assert.equal('revisions' in exposed, false);
    assert.equal('approvalNote' in exposed, false);
    assert.equal('v1Copy' in exposed, false);
});

test('createPost and updatePost store pending, categories and tags', () => {
    const root = tempDir('cms-posts-store-');
    try {
        const store = createStore(root);
        const created = store.createPost({
            title: 'Rye notes',
            status: 'pending',
            categories: ['Rye Bread', 'rye-bread'],
            tags: ['Morning'],
        }, { name: 'Baker One' });
        assert.equal(created.ok, true);
        assert.equal(created.post.status, 'pending');
        assert.deepEqual(created.post.categories, ['rye-bread']);
        assert.deepEqual(created.post.tags, ['morning']);
        const updated = store.updatePost(created.post.id, { tags: ['Oven', 'oven'] });
        assert.equal(updated.ok, true);
        assert.equal(updated.post.status, 'pending');
        assert.deepEqual(updated.post.tags, ['oven']);
        assert.equal(store.getPostById(created.post.id).status, 'pending');
        assert.equal(isPostPublic(store.getPostById(created.post.id)), false);
    }
    finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('pending, draft and future posts stay off every public read', async () => {
    const root = tempDir('cms-posts-public-');
    const rows = [
        {
            id: 'id-draft-cedar',
            title: 'title-draft-cedar',
            slug: 'slug-draft-cedar',
            status: 'draft',
            excerpt: 'excerpt-draft-cedar',
            categories: ['cat-draft-cedar'],
            tags: ['tag-draft-cedar'],
            blocks: [{ id: 'b', type: 'text', text: 'body-draft-cedar' }],
        },
        {
            id: 'id-pending-birch',
            title: 'title-pending-birch',
            slug: 'slug-pending-birch',
            status: 'pending',
            excerpt: 'excerpt-pending-birch',
            categories: ['cat-pending-birch'],
            tags: ['tag-pending-birch'],
            blocks: [{ id: 'b', type: 'text', text: 'body-pending-birch' }],
        },
        {
            id: 'id-future-pine',
            title: 'title-future-pine',
            slug: 'slug-future-pine',
            status: 'scheduled',
            scheduledAt: '2099-06-01T00:00:00.000Z',
            excerpt: 'excerpt-future-pine',
            categories: ['cat-future-pine'],
            tags: ['tag-future-pine'],
            blocks: [{ id: 'b', type: 'text', text: 'body-future-pine' }],
        },
        {
            id: 'id-due-oak',
            title: 'Due oak loaf',
            slug: 'slug-due-oak',
            status: 'scheduled',
            scheduledAt: '2020-01-01T00:00:00.000Z',
            publishedAt: '',
            categories: ['cat-due-oak'],
            tags: ['tag-due-oak'],
            blocks: [{ id: 'b', type: 'text', text: 'The oak bake is ready.' }],
        },
        {
            id: 'id-published-maple',
            title: 'Maple loaf on the counter',
            slug: 'slug-published-maple',
            status: 'published',
            publishedAt: '2026-05-01T00:00:00.000Z',
            excerpt: 'A public note.',
            categories: ['cat-published-maple'],
            tags: ['tag-published-maple'],
            blocks: [{ id: 'b', type: 'text', text: 'Public body.' }],
        },
    ].map((row) => ({
        authorId: 'author-1',
        authorName: 'Baker One',
        excerpt: 'A note.',
        featuredImage: '',
        scheduledAt: '',
        publishedAt: '',
        createdAt: '2026-03-01T00:00:00.000Z',
        updatedAt: '2026-03-01T00:00:00.000Z',
        ...row,
    }));
    const hiddenMarkers = [
        'id-draft-cedar', 'slug-draft-cedar', 'title-draft-cedar', 'excerpt-draft-cedar', 'cat-draft-cedar', 'tag-draft-cedar', 'body-draft-cedar',
        'id-pending-birch', 'slug-pending-birch', 'title-pending-birch', 'excerpt-pending-birch', 'cat-pending-birch', 'tag-pending-birch', 'body-pending-birch',
        'id-future-pine', 'slug-future-pine', 'title-future-pine', 'excerpt-future-pine', 'cat-future-pine', 'tag-future-pine', 'body-future-pine',
    ];
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'posts.json'), JSON.stringify(rows));
    const cms = await bootCms({
        dataPath: root,
        hubUrl: '',
        siteSeed: { version: 2, setup: { rev: 1, legacyFeatures: { blog: true } } },
    });
    try {
        const surfaces = [];
        const listRes = await fetch(`${cms.base}/posts`);
        const listText = await listRes.text();
        surfaces.push(listText);
        const list = JSON.parse(listText);
        assert.equal(list.filter((post) => post.slug === 'slug-published-maple').length, 1);
        assert.equal(listText.split('slug-published-maple').length - 1, 1);

        const taxRes = await fetch(`${cms.base}/posts/taxonomy`);
        assert.equal(taxRes.status, 200);
        surfaces.push(await taxRes.text());

        const missingRes = await fetch(`${cms.base}/posts/slug-missing-loaf`);
        const missingText = await missingRes.text();
        assert.equal(missingRes.status, 404);
        const hidden = new Set(['slug-draft-cedar', 'slug-pending-birch', 'slug-future-pine']);
        for (const row of rows) {
            for (const key of [row.slug, row.id]) {
                const res = await fetch(`${cms.base}/posts/${key}`);
                const body = await res.text();
                surfaces.push(body);
                if (hidden.has(row.slug)) {
                    assert.equal(res.status, missingRes.status, key);
                    assert.equal(body, missingText, key);
                }
                else {
                    assert.equal(res.status, 200, key);
                }
            }
        }

        const xml = buildSitemapXml({
            seed: {
                version: 2,
                site: { language: 'en' },
                routes: { blogIndex: '/blog', blogPost: '/blog/:slug' },
                seo: { canonicalOrigin: 'https://example.com' },
            },
            store: createStore(root),
        });
        surfaces.push(xml);
        assert.equal(xml.includes('/blog/slug-published-maple'), true);

        const denominator = surfaces.length;
        assert.ok(denominator > 0);
        for (const surface of surfaces) {
            for (const marker of hiddenMarkers)
                assert.equal(surface.includes(marker), false, marker);
        }

        const stored = JSON.parse(readFileSync(path.join(root, 'cms', 'posts.json'), 'utf8'));
        assert.equal(stored.find((post) => post.id === 'id-pending-birch').status, 'pending');
        assert.equal(stored.find((post) => post.id === 'id-draft-cedar').status, 'draft');
        assert.equal(stored.find((post) => post.id === 'id-future-pine').status, 'scheduled');
    }
    finally {
        await cms.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test('the posts migration keeps each row, is idempotent, and restores the original bytes', () => {
    const root = tempDir('cms-posts-migrate-');
    const cmsDir = path.join(root, 'cms');
    mkdirSync(cmsDir, { recursive: true });
    const rows = [
        {
            id: 'post-clean',
            title: 'Harbor rye morning',
            slug: 'harbor-rye-clean',
            status: 'published',
            scheduledAt: '',
            publishedAt: '2026-04-01T08:00:00.000Z',
            authorId: 'author-1',
            authorName: 'Baker One',
            excerpt: 'A short note from the oven.',
            featuredImage: '/uploads/harbor-rye.jpg',
            blocks: [{ id: 'block-0', type: 'text', text: 'Fresh rye cools on the rack.' }],
            createdAt: '2026-04-01T07:00:00.000Z',
            updatedAt: '2026-04-01T08:00:00.000Z',
        },
        {
            id: 'post-script',
            title: 'Night rise',
            slug: 'night-rise',
            status: 'published',
            scheduledAt: '',
            publishedAt: '2026-04-02T08:00:00.000Z',
            authorId: 'author-1',
            authorName: 'Baker One',
            excerpt: 'The dough rests.',
            featuredImage: '',
            blocks: [{ id: 'block-0', type: 'text', text: '<p>Rye rises overnight.</p><script>alert(1)</script>' }],
            createdAt: '2026-04-02T07:00:00.000Z',
            updatedAt: '2026-04-02T08:00:00.000Z',
        },
        {
            id: 'post-image',
            title: 'Loaf on the peel',
            slug: 'loaf-on-the-peel',
            status: 'published',
            scheduledAt: '',
            publishedAt: '2026-04-03T08:00:00.000Z',
            authorId: 'author-1',
            authorName: 'Baker One',
            excerpt: 'Out of the oven.',
            featuredImage: '',
            blocks: [
                { id: 'block-0', type: 'text', text: 'The loaf on the peel.' },
                { id: 'block-1', type: 'image', url: 'https://example.com/loaf.jpg', alt: 'Round loaf' },
            ],
            createdAt: '2026-04-03T07:00:00.000Z',
            updatedAt: '2026-04-03T08:00:00.000Z',
        },
        {
            id: 'post-draft',
            title: 'Unsent note',
            slug: 'unsent-note',
            status: 'draft',
            scheduledAt: '',
            publishedAt: '',
            authorId: 'author-1',
            authorName: 'Baker One',
            excerpt: 'Not ready.',
            featuredImage: '',
            blocks: [{ id: 'block-0', type: 'text', text: 'Still in the notebook.' }],
            createdAt: '2026-04-04T07:00:00.000Z',
            updatedAt: '2026-04-04T08:00:00.000Z',
        },
        {
            id: 'post-later',
            title: 'Saturday bake',
            slug: 'saturday-bake',
            status: 'scheduled',
            scheduledAt: '2026-12-01T06:00:00.000Z',
            publishedAt: '',
            authorId: 'author-1',
            authorName: 'Baker One',
            excerpt: 'Plan for Saturday.',
            featuredImage: '',
            blocks: [{ id: 'block-0', type: 'text', text: 'Plan for Saturday.' }],
            createdAt: '2026-04-05T07:00:00.000Z',
            updatedAt: '2026-04-05T08:00:00.000Z',
        },
    ];
    const postsFile = path.join(cmsDir, 'posts.json');
    const copyFile = path.join(cmsDir, 'posts.v1-copy.json');
    const original = Buffer.from(`${JSON.stringify(rows)}\n`);
    writeFileSync(postsFile, original);
    const ctx = ctxFor(root);
    try {
        const first = migration.run(ctx);
        assert.equal(first.changed, 5);
        assert.equal(ctx.writes, 1);
        assert.equal(readFileSync(copyFile).equals(original), true);
        const stored = ctx.readJson('posts.json', null);
        assert.equal(stored.length, 5);
        for (const before of rows) {
            const after = stored.find((row) => row.id === before.id);
            for (const key of KEPT)
                assert.equal(after[key], before[key], `${before.id} ${key}`);
            assert.deepEqual(after.categories, []);
            assert.deepEqual(after.tags, []);
            assert.equal(Number.isInteger(after.readingMinutes) && after.readingMinutes >= 1, true);
            assert.deepEqual(after.blocks.map((block) => block.type), before.blocks.map((block) => block.type));
        }
        const script = stored.find((row) => row.id === 'post-script');
        assert.equal(script.blocks[0].text.includes('Rye rises overnight'), true);
        assert.equal(script.blocks[0].text.includes('<script'), false);
        assert.equal(script.blocks[0].text.includes('alert'), false);
        const image = stored.find((row) => row.id === 'post-image');
        assert.equal(image.blocks[0].text, 'The loaf on the peel.');
        assert.equal(image.blocks[1].url, 'https://example.com/loaf.jpg');
        assert.equal(image.blocks[1].alt, 'Round loaf');
        const cleanBefore = rows[0];
        const cleanAfter = stored.find((row) => row.id === 'post-clean');
        for (const key of Object.keys(cleanBefore))
            assert.deepEqual(cleanAfter[key], cleanBefore[key], key);
        assert.deepEqual(comparePayload(publicFields(cleanBefore), publicFields(cleanAfter)), []);
        const dropped = { ...cleanAfter };
        delete dropped.slug;
        assert.equal(comparePayload(publicFields(cleanBefore), publicFields(dropped)).length, 1);

        const pretty = readFileSync(postsFile);
        const old = new Date('2020-01-01T00:00:00.000Z');
        utimesSync(postsFile, old, old);
        utimesSync(copyFile, old, old);
        ctx.writes = 0;
        const second = migration.run(ctx);
        assert.equal(second.changed, 0);
        assert.equal(ctx.writes, 0);
        assert.equal(readFileSync(postsFile).equals(pretty), true);
        assert.equal(readFileSync(copyFile).equals(original), true);
        assert.equal(statSync(postsFile).mtimeMs, old.getTime());

        assert.deepEqual(reverse(ctx), { restored: true });
        assert.equal(readFileSync(postsFile).equals(original), true);

        const bare = tempDir('cms-posts-nocopy-');
        mkdirSync(path.join(bare, 'cms'), { recursive: true });
        assert.deepEqual(reverse(ctxFor(bare)), { restored: false });
        writeFileSync(path.join(bare, 'cms', 'posts.json'), '{"nope":true}');
        assert.deepEqual(migration.run(ctxFor(bare)), { changed: 0 });
        assert.equal(existsSync(path.join(bare, 'cms', 'posts.v1-copy.json')), false);
        rmSync(bare, { recursive: true, force: true });
    }
    finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('category and tag filters and taxonomy counts use public posts only', async () => {
    const root = tempDir('cms-posts-tax-');
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    const base = {
        authorId: 'author-1',
        authorName: 'Baker One',
        excerpt: 'A note.',
        featuredImage: '',
        scheduledAt: '',
        publishedAt: '2026-05-01T00:00:00.000Z',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
        blocks: [{ id: 'b', type: 'text', text: 'Fresh bread.' }],
    };
    writeFileSync(path.join(root, 'cms', 'posts.json'), JSON.stringify([
        { ...base, id: 'p1', title: 'Oat', slug: 'oat-loaf', status: 'published', categories: ['bread'], tags: ['rye'] },
        { ...base, id: 'p2', title: 'Seed', slug: 'seed-loaf', status: 'published', categories: ['bread'], tags: ['wheat'] },
        { ...base, id: 'p3', title: 'Bun', slug: 'bun', status: 'published', categories: ['pastry'], tags: ['rye'] },
        { ...base, id: 'p4', title: 'Secret', slug: 'secret-loaf', status: 'draft', categories: ['bread'], tags: ['rye'] },
        { ...base, id: 'p5', title: 'Waiting', slug: 'waiting-loaf', status: 'pending', categories: ['bread'], tags: ['rye'] },
    ]));
    const cms = await bootCms({
        dataPath: root,
        hubUrl: '',
        siteSeed: { version: 2, setup: { rev: 1, legacyFeatures: { blog: true } } },
    });
    try {
        const bread = await (await fetch(`${cms.base}/posts?category=Bread`)).json();
        assert.deepEqual(bread.map((post) => post.slug).sort(), ['oat-loaf', 'seed-loaf']);
        const rye = await (await fetch(`${cms.base}/posts?tag=rye`)).json();
        assert.deepEqual(rye.map((post) => post.slug).sort(), ['bun', 'oat-loaf']);
        const both = await (await fetch(`${cms.base}/posts?category=bread&tag=rye`)).json();
        assert.deepEqual(both.map((post) => post.slug), ['oat-loaf']);
        const taxonomy = await (await fetch(`${cms.base}/posts/taxonomy`)).json();
        assert.deepEqual(taxonomy.categories.find((row) => row.slug === 'bread'), { slug: 'bread', count: 2 });
        assert.deepEqual(taxonomy.categories.find((row) => row.slug === 'pastry'), { slug: 'pastry', count: 1 });
        assert.equal(taxonomy.categories.some((row) => row.slug === 'secret-loaf'), false);
        assert.equal(taxonomy.categories.length, 2);
        assert.deepEqual(taxonomy.tags.find((row) => row.slug === 'rye'), { slug: 'rye', count: 2 });
        assert.deepEqual(taxonomy.tags.find((row) => row.slug === 'wheat'), { slug: 'wheat', count: 1 });
        assert.equal(taxonomy.tags.length, 2);
    }
    finally {
        await cms.close();
        rmSync(root, { recursive: true, force: true });
    }
});

const PUBLIC_POST_KEYS = Object.freeze([
    'authorName', 'blocks', 'categories', 'excerpt', 'featuredImage', 'id', 'publishedAt', 'readingMinutes', 'slug', 'status', 'tags', 'title',
]);

test('revisions stay bounded, an unchanged save adds none, and publicPost is an exact allow-list', () => {
    const root = tempDir('cms-posts-revisions-');
    try {
        const store = createStore(root);
        const created = store.createPost({ title: 'Loaf 0', status: 'draft', excerpt: 'Warm' }, { id: 'baker-1', name: 'Baker One' });
        assert.equal(created.ok, true);
        assert.deepEqual(created.post.revisions, []);
        const same = store.updatePost(created.post.id, { featuredImage: '/uploads/loaf.jpg' }, { id: 'baker-1' });
        assert.equal(same.post.revisions.length, 0);
        for (let i = 1; i <= 25; i += 1) {
            const updated = store.updatePost(created.post.id, { title: `Loaf ${i}` }, { id: 'baker-1' });
            assert.equal(updated.ok, true);
        }
        const post = store.getPostById(created.post.id);
        assert.equal(post.revisions.length, 20);
        assert.deepEqual(post.revisions.map((row) => row.n), Array.from({ length: 20 }, (_n, i) => 25 - i));
        assert.equal(post.revisions[0].title, 'Loaf 24');
        assert.equal(post.revisions[0].savedBy, 'baker-1');
        assert.equal(post.revisions[19].title, 'Loaf 5');
        assert.equal(post.revisions[19].n, 6);
        const untouched = store.updatePost(post.id, { title: 'Loaf 25', excerpt: 'Warm' }, { id: 'baker-1' });
        assert.equal(untouched.post.revisions.length, 20);
        assert.equal(untouched.post.revisions[0].n, 25);

        const restored = store.restorePostRevision(post.id, 6, { id: 'baker-2' });
        assert.equal(restored.ok, true);
        assert.equal(restored.post.title, 'Loaf 5');
        assert.equal(restored.post.status, 'draft');
        assert.equal(restored.post.revisions[0].title, 'Loaf 25');
        assert.equal(restored.post.revisions[0].n, 26);
        assert.equal(restored.post.revisions[0].savedBy, 'baker-2');
        assert.equal(store.restorePostRevision(post.id, 99, { id: 'baker-2' }).ok, false);

        const noisy = [];
        for (let n = 1; n <= 25; n += 1) {
            noisy.push({
                n,
                title: `Old ${n}`,
                excerpt: 'x',
                blocks: [{ type: 'text', text: '<p>Rye</p><script>alert(1)</script>' }],
                categories: ['Rye'],
                tags: ['Morning'],
                status: 'draft',
                savedAt: '2026-04-01T00:00:00.000Z',
                savedBy: 'baker-1',
            });
        }
        const round = normalizePostV2({
            id: 'p',
            title: 'Now',
            status: 'pending',
            revisions: noisy,
            approval: { state: 'rejected', requestedAt: '2026-04-02T00:00:00.000Z', requestedBy: 'baker-1', note: '<script>alert(1)</script>Send it back' },
            plantedExtra: 'nope',
        });
        assert.equal(round.revisions.length, 20);
        assert.equal(round.revisions[0].n, 25);
        assert.equal(round.revisions[19].n, 6);
        assert.equal(round.revisions[0].blocks[0].text.includes('<script'), false);
        assert.equal(round.revisions[0].blocks[0].text.includes('Rye'), true);
        assert.deepEqual(round.revisions[0].categories, ['rye']);
        assert.equal(round.approval.state, 'rejected');
        assert.equal(round.approval.note.includes('<script'), false);
        assert.equal(round.approval.note.includes('Send it back'), true);
        assert.equal('plantedExtra' in round, false);
        const again = normalizePostV2(round);
        assert.deepEqual(again, round);

        const direct = pushRevision(
            { title: 'A', excerpt: '', blocks: [], categories: [], tags: [], status: 'draft', revisions: [] },
            { title: 'A', excerpt: '', blocks: [], categories: [], tags: [], status: 'draft' },
            { now: '2026-05-01T00:00:00.000Z', by: 'baker-1' },
        );
        assert.deepEqual(direct, []);

        const exposed = publicPost({
            ...round,
            revisions: round.revisions,
            approval: round.approval,
            plantedExtra: 'still-nope',
            approvalNote: 'hidden',
        });
        assert.deepEqual(Object.keys(exposed).sort(), [...PUBLIC_POST_KEYS]);
    }
    finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('preview tokens last at most a week and fail closed when the signature or the clock is wrong', () => {
    assert.equal(previewLifetimeHours(undefined), 24);
    assert.equal(previewLifetimeHours(0), 24);
    assert.equal(previewLifetimeHours('3'), 3);
    assert.equal(previewLifetimeHours(24 * 7), 24 * 7);
    assert.equal(previewLifetimeHours(24 * 9), 24 * 7);
    const secret = 'preview-secret';
    const now = Date.parse('2026-06-01T00:00:00.000Z');
    const token = signPreviewToken({ secret, postId: 'post-a', expiresAt: now + 60_000 });
    assert.deepEqual(verifyPreviewToken({ secret, token, now }), { ok: true, postId: 'post-a' });
    assert.deepEqual(verifyPreviewToken({ secret, token, now: now + 60_000 }), { ok: false, reason: 'expired' });
    assert.equal(verifyPreviewToken({ secret, token, now: now + 59_000 }).ok, true);
    assert.equal(verifyPreviewToken({ secret: 'other-secret', token, now }).reason, 'bad-signature');
    const parts = token.split('.');
    assert.equal(parts.length, 3);
    for (const index of [0, 1, 2]) {
        const flipped = parts.map((part, i) => (i === index ? `${part.slice(0, -1)}${part.endsWith('a') ? 'b' : 'a'}` : part));
        const verdict = verifyPreviewToken({ secret, token: flipped.join('.'), now });
        assert.equal(verdict.ok, false, `part ${index}`);
        assert.equal(verdict.reason === 'bad-signature' || verdict.reason === 'malformed', true);
    }
    assert.equal(verifyPreviewToken({ secret, token: 'not-a-token', now }).reason, 'malformed');
});

test('approval moves draft and scheduled posts, and only a pending post can be approved or rejected', () => {
    const now = new Date('2026-06-01T12:00:00.000Z');
    const draft = { id: 'p', title: 'Rye', status: 'draft', scheduledAt: '', publishedAt: '' };
    const submitted = submitForApproval(draft, { now, by: 'writer-1' });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.post.status, 'pending');
    assert.deepEqual(submitted.post.approval, {
        state: 'pending',
        requestedAt: now.toISOString(),
        requestedBy: 'writer-1',
    });
    assert.equal(submitForApproval(submitted.post, { now, by: 'writer-1' }).ok, false);
    assert.equal(approve(draft, { now, by: 'admin-1' }).ok, false);
    const published = approve(submitted.post, { now, by: 'admin-1' });
    assert.equal(published.ok, true);
    assert.equal(published.post.status, 'published');
    assert.equal(published.post.publishedAt, now.toISOString());
    assert.equal(published.post.approval.state, 'approved');
    const later = submitForApproval({ ...draft, status: 'scheduled', scheduledAt: '2026-07-01T00:00:00.000Z' }, { now, by: 'writer-1' });
    const scheduled = approve(later.post, { now, by: 'admin-1' });
    assert.equal(scheduled.post.status, 'scheduled');
    assert.equal(scheduled.post.publishedAt, '');
    const rejected = reject(submitted.post, { now, by: 'admin-1', note: `<b>${'n'.repeat(400)}</b>` });
    assert.equal(rejected.ok, true);
    assert.equal(rejected.post.status, 'draft');
    assert.equal(rejected.post.approval.state, 'rejected');
    assert.equal(rejected.post.approval.note.length <= 300, true);
    assert.equal(rejected.post.approval.note.includes('<b>'), false);
    assert.equal(approvalNote(rejected.post.approval.note), rejected.post.approval.note);
    assert.equal(reject(draft, { now, by: 'admin-1', note: 'no' }).ok, false);
});

test('blog posts are entitled on every tier and automatic posts from tier 2', () => {
    const tree = JSON.parse(readFileSync(new URL('../server/feature-tree.json', import.meta.url), 'utf8'));
    const registry = featureRegistry();
    const tiers = (tree.tiers || []).filter((row) => Number.isInteger(row.tier));
    const problems = [];
    assert.ok(tiers.length >= 3, 'the feature tree lists the three paid tiers');
    for (const tier of tiers) {
        const entitled = registry.resolveFeatures({ tierId: tier.id }).entitled;
        if (!entitled.has('blog'))
            problems.push(`${tier.id} (tier ${tier.tier}) does not entitle blog`);
        if (!entitled.has('blog.posts'))
            problems.push(`${tier.id} (tier ${tier.tier}) does not entitle blog.posts`);
        const auto = entitled.has('blog.autoPosts');
        if (tier.tier >= 2 && !auto)
            problems.push(`${tier.id} (tier ${tier.tier}) does not entitle blog.autoPosts`);
        if (tier.tier < 2 && auto)
            problems.push(`${tier.id} (tier ${tier.tier}) entitles blog.autoPosts`);
    }
    assert.deepEqual(problems, [], `feature tree tiers do not match the blog entitlement rules (${problems.join('; ')}). The feature tree was not changed.`);
});

test('GET /posts with no posts file and the blog off is a 404', async () => {
    const root = tempDir('cms-posts-dark-');
    const cms = await bootCms({ dataPath: root, hubUrl: '' });
    try {
        rmSync(path.join(root, 'cms', 'posts.json'), { force: true });
        const res = await fetch(`${cms.base}/posts`);
        assert.equal(res.status, 404);
        assert.deepEqual(await res.json(), { message: 'Blog is not enabled' });
    }
    finally {
        await cms.close();
        rmSync(root, { recursive: true, force: true });
    }
});
