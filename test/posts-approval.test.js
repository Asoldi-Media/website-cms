// Preview links, approval and the scheduled-post job.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isPostPublic } from '../server/blog.js';
import { buildSitemapXml, createSeoSitemap } from '../server/seo-sitemap.js';
import { createStore } from '../server/store.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { bearer, bootCms, listen, postJson } from './_cms-boot.js';

process.env.NODE_ENV = 'test';

const SITEMAP_SEED = {
    version: 2,
    site: { language: 'en' },
    routes: { blogIndex: '/blog', blogPost: '/blog/:slug' },
    seo: { version: 1, canonicalOrigin: 'https://example.com' },
};

const BLOG_ON = { version: 2, setup: { rev: 1, legacyFeatures: { blog: true } } };

function tempDir(prefix) {
    return mkdtempSync(path.join(tmpdir(), prefix));
}

function count(text, needle) {
    return String(text).split(needle).length - 1;
}

function flipPart(token, index) {
    const parts = token.split('.');
    const chars = [...parts[index]];
    chars[0] = chars[0] === 'a' ? 'b' : 'a';
    parts[index] = chars.join('');
    return parts.join('.');
}

async function login(base, username = 'admin', password = TEST_ADMIN_PASSWORD) {
    for (let i = 0; i < 20; i += 1) {
        const res = await postJson(`${base}/admin/login`, { username, password });
        if (res.status === 200 && res.data?.token)
            return bearer(res.data.token);
        await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`login failed for ${username}`);
}

async function send(base, method, route, { headers, body } = {}) {
    const res = await fetch(`${base}${route}`, {
        method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try {
        data = JSON.parse(text);
    }
    catch {
        data = null;
    }
    return { status: res.status, text, data, headers: res.headers };
}

function postRow(row) {
    return {
        authorId: 'author-1',
        authorName: 'Baker One',
        excerpt: 'A note.',
        featuredImage: '',
        scheduledAt: '',
        publishedAt: '',
        createdAt: '2026-03-01T00:00:00.000Z',
        updatedAt: '2026-03-01T00:00:00.000Z',
        blocks: [{ id: 'b', type: 'text', text: 'A paragraph.' }],
        categories: [],
        tags: [],
        ...row,
    };
}

async function surfaces(base, rows, root) {
    const out = [];
    out.push(await (await fetch(`${base}/posts`)).text());
    out.push(await (await fetch(`${base}/posts/taxonomy`)).text());
    for (const row of rows) {
        for (const key of [row.slug, row.id])
            out.push(await (await fetch(`${base}/posts/${key}`)).text());
    }
    out.push(buildSitemapXml({ seed: SITEMAP_SEED, store: createStore(root) }));
    return out;
}

test('a preview link shows a draft and a pending post, and a bad token is a missing post', async () => {
    const root = tempDir('cms-posts-preview-');
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'posts.json'), JSON.stringify([
        postRow({ id: 'id-draft-cedar', title: 'title-draft-cedar', slug: 'slug-draft-cedar', status: 'draft', excerpt: 'excerpt-draft-cedar', blocks: [{ id: 'b', type: 'text', text: 'body-draft-cedar' }] }),
        postRow({ id: 'id-pending-birch', title: 'title-pending-birch', slug: 'slug-pending-birch', status: 'pending', excerpt: 'excerpt-pending-birch', blocks: [{ id: 'b', type: 'text', text: 'body-pending-birch' }] }),
        postRow({ id: 'id-published-maple', title: 'Maple loaf', slug: 'slug-published-maple', status: 'published', publishedAt: '2026-05-01T00:00:00.000Z' }),
    ]));
    const cms = await bootCms({ dataPath: root, hubUrl: '', siteSeed: BLOG_ON });
    const app = express();
    app.use(createSeoSitemap({ siteSeed: SITEMAP_SEED, dataPath: root }));
    const sitemap = await listen(app);
    const sitemapBase = `http://127.0.0.1:${sitemap.address().port}`;
    try {
        const headers = await login(cms.base);
        const draftLink = await send(cms.base, 'POST', '/admin/posts/id-draft-cedar/preview-link', { headers });
        const pendingLink = await send(cms.base, 'POST', '/admin/posts/id-pending-birch/preview-link', { headers, body: { hours: 1 } });
        assert.equal(draftLink.status, 200);
        assert.equal(pendingLink.status, 200);
        assert.equal(draftLink.data.url, `/posts/slug-draft-cedar?preview=${draftLink.data.token}`);
        const draftExp = Date.parse(draftLink.data.expiresAt) - Date.now();
        const pendingExp = Date.parse(pendingLink.data.expiresAt) - Date.now();
        assert.ok(Math.abs(draftExp - 24 * 60 * 60 * 1000) < 60_000);
        assert.ok(Math.abs(pendingExp - 60 * 60 * 1000) < 60_000);
        const missing = await send(cms.base, 'GET', '/posts/slug-missing-loaf');
        assert.equal(missing.status, 404);
        for (const link of [draftLink.data, pendingLink.data]) {
            const slug = link.url.split('?')[0].slice('/posts/'.length);
            const res = await send(cms.base, 'GET', `/posts/${slug}?preview=${encodeURIComponent(link.token)}`);
            assert.equal(res.status, 200, slug);
            assert.equal(res.data.slug, slug);
            assert.equal(res.headers.get('cache-control'), 'no-store');
            assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
            assert.equal('revisions' in res.data, false);
            assert.equal('approval' in res.data, false);
        }
        for (const index of [0, 1, 2]) {
            const bad = await send(cms.base, 'GET', `/posts/slug-draft-cedar?preview=${encodeURIComponent(flipPart(draftLink.data.token, index))}`);
            assert.equal(bad.status, missing.status, `part ${index}`);
            assert.equal(bad.text, missing.text, `part ${index}`);
        }
        const crossed = await send(cms.base, 'GET', `/posts/slug-pending-birch?preview=${encodeURIComponent(draftLink.data.token)}`);
        assert.equal(crossed.status, 404);
        assert.equal(crossed.text, missing.text);
        const list = await send(cms.base, 'GET', '/posts');
        const listPreview = await send(cms.base, 'GET', `/posts?preview=${encodeURIComponent(draftLink.data.token)}`);
        assert.equal(listPreview.status, list.status);
        assert.equal(listPreview.text, list.text);
        assert.equal(listPreview.headers.get('cache-control'), list.headers.get('cache-control'));
        assert.equal(listPreview.headers.get('x-robots-tag'), list.headers.get('x-robots-tag'));
        assert.equal(list.text.includes('slug-draft-cedar'), false);
        assert.equal(list.text.includes('body-pending-birch'), false);
        const tax = await send(cms.base, 'GET', '/posts/taxonomy');
        const taxPreview = await send(cms.base, 'GET', `/posts/taxonomy?preview=${encodeURIComponent(draftLink.data.token)}`);
        assert.equal(taxPreview.text, tax.text);
        const mapPlain = await (await fetch(`${sitemapBase}/sitemap.xml`)).text();
        const mapPreview = await (await fetch(`${sitemapBase}/sitemap.xml?preview=${encodeURIComponent(draftLink.data.token)}`)).text();
        assert.equal(mapPreview, mapPlain);
        assert.equal(mapPlain.includes('slug-draft-cedar'), false);
        assert.equal(mapPlain.includes('slug-pending-birch'), false);
        assert.equal(count(mapPlain, 'slug-published-maple'), 1);
        const later = new Date(Date.parse(pendingLink.data.expiresAt) + 60_000).toISOString();
        const ticked = await postJson(`${cms.base}/_test/tick`, { now: later });
        assert.equal(ticked.status, 200, JSON.stringify(ticked.data));
        const expired = await send(cms.base, 'GET', `/posts/slug-pending-birch?preview=${encodeURIComponent(pendingLink.data.token)}`);
        assert.equal(expired.status, 404);
        assert.equal(expired.text, missing.text);
        const still = await send(cms.base, 'GET', `/posts/slug-draft-cedar?preview=${encodeURIComponent(draftLink.data.token)}`);
        assert.equal(still.status, 200);
    }
    finally {
        await new Promise((resolve) => sitemap.close(resolve));
        await cms.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test('pending posts stay off every public route until an employee approves one', async () => {
    const root = tempDir('cms-posts-approve-');
    const rows = [
        postRow({ id: 'id-draft-cedar', title: 'title-draft-cedar', slug: 'slug-draft-cedar', status: 'draft', excerpt: 'excerpt-draft-cedar', categories: ['cat-draft-cedar'], tags: ['tag-draft-cedar'], blocks: [{ id: 'b', type: 'text', text: 'body-draft-cedar' }] }),
        postRow({ id: 'id-pending-birch', title: 'title-pending-birch', slug: 'slug-pending-birch', status: 'pending', excerpt: 'excerpt-pending-birch', categories: ['cat-pending-birch'], tags: ['tag-pending-birch'], blocks: [{ id: 'b', type: 'text', text: 'body-pending-birch' }] }),
        postRow({ id: 'id-pending-alder', title: 'title-pending-alder', slug: 'slug-pending-alder', status: 'pending', excerpt: 'excerpt-pending-alder', categories: ['cat-pending-alder'], tags: ['tag-pending-alder'], blocks: [{ id: 'b', type: 'text', text: 'body-pending-alder' }] }),
        postRow({ id: 'id-future-pine', title: 'title-future-pine', slug: 'slug-future-pine', status: 'scheduled', scheduledAt: '2099-06-01T00:00:00.000Z', excerpt: 'excerpt-future-pine', categories: ['cat-future-pine'], tags: ['tag-future-pine'], blocks: [{ id: 'b', type: 'text', text: 'body-future-pine' }] }),
        postRow({ id: 'id-published-maple', title: 'Maple loaf on the counter', slug: 'slug-published-maple', status: 'published', publishedAt: '2026-05-01T00:00:00.000Z', excerpt: 'excerpt-published-maple', categories: ['cat-published-maple'], tags: ['tag-published-maple'], blocks: [{ id: 'b', type: 'text', text: 'body-published-maple' }] }),
    ];
    const hidden = [
        'id-draft-cedar', 'slug-draft-cedar', 'title-draft-cedar', 'excerpt-draft-cedar', 'cat-draft-cedar', 'tag-draft-cedar', 'body-draft-cedar',
        'id-pending-birch', 'slug-pending-birch', 'title-pending-birch', 'excerpt-pending-birch', 'cat-pending-birch', 'tag-pending-birch', 'body-pending-birch',
        'id-pending-alder', 'slug-pending-alder', 'title-pending-alder', 'excerpt-pending-alder', 'cat-pending-alder', 'tag-pending-alder', 'body-pending-alder',
        'id-future-pine', 'slug-future-pine', 'title-future-pine', 'excerpt-future-pine', 'cat-future-pine', 'tag-future-pine', 'body-future-pine',
    ];
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'posts.json'), JSON.stringify(rows));
    const cms = await bootCms({ dataPath: root, hubUrl: '', siteSeed: BLOG_ON });
    try {
        const before = await surfaces(cms.base, rows, root);
        assert.ok(before.length > 0);
        for (const surface of before) {
            for (const marker of hidden)
                assert.equal(surface.includes(marker), false, marker);
        }
        const list = before[0];
        const sitemap = before[before.length - 1];
        assert.equal(count(list, 'slug-published-maple'), 1);
        assert.equal(count(sitemap, 'slug-published-maple'), 1);
        const bySlug = await send(cms.base, 'GET', '/posts/slug-published-maple');
        const byId = await send(cms.base, 'GET', '/posts/id-published-maple');
        assert.equal(bySlug.status, 200);
        assert.equal(byId.status, 200);
        assert.equal(count(bySlug.text, 'slug-published-maple'), 1);
        assert.equal(count(byId.text, 'id-published-maple'), 1);

        const admin = await login(cms.base);
        const created = await send(cms.base, 'POST', '/admin/users', {
            headers: admin,
            body: { username: 'writer1', password: 'writer-pass-2026', rank: 'writer', name: 'Writer One' },
        });
        assert.equal(created.status, 201, created.text);
        const writer = await login(cms.base, 'writer1', 'writer-pass-2026');
        const writerApprove = await send(cms.base, 'POST', '/admin/posts/id-pending-birch/approve', { headers: writer });
        const writerReject = await send(cms.base, 'POST', '/admin/posts/id-pending-birch/reject', { headers: writer, body: { note: 'no' } });
        const writerPut = await send(cms.base, 'PUT', '/admin/posts/id-pending-birch', { headers: writer, body: { status: 'published' } });
        assert.equal(writerApprove.status, 403);
        assert.equal(writerReject.status, 403);
        assert.equal(writerPut.status, 403);
        assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'posts.json'), 'utf8')).find((post) => post.id === 'id-pending-birch').status, 'pending');

        const draftApprove = await send(cms.base, 'POST', '/admin/posts/id-draft-cedar/approve', { headers: admin });
        assert.equal(draftApprove.status, 409);
        assert.equal(typeof draftApprove.data.message, 'string');
        assert.equal(draftApprove.data.message.length > 0, true);
        assert.equal(JSON.parse(readFileSync(path.join(root, 'cms', 'posts.json'), 'utf8')).find((post) => post.id === 'id-draft-cedar').status, 'draft');

        const approved = await send(cms.base, 'POST', '/admin/posts/id-pending-birch/approve', { headers: admin });
        assert.equal(approved.status, 200, approved.text);
        assert.equal(approved.data.status, 'published');
        const after = await surfaces(cms.base, rows, root);
        assert.ok(after.length > 0);
        const stillHidden = hidden.filter((marker) => !marker.includes('birch'));
        for (const surface of after) {
            for (const marker of stillHidden)
                assert.equal(surface.includes(marker), false, marker);
        }
        assert.equal(count(after[0], 'slug-pending-birch'), 1);
        assert.equal(count(after[after.length - 1], 'slug-pending-birch'), 1);
        assert.equal(count(after[0], 'slug-published-maple'), 1);
        const birchSlug = await send(cms.base, 'GET', '/posts/slug-pending-birch');
        const birchId = await send(cms.base, 'GET', '/posts/id-pending-birch');
        assert.equal(birchSlug.status, 200);
        assert.equal(birchId.status, 200);
        assert.equal(count(birchSlug.text, 'slug-pending-birch'), 1);
        assert.equal(count(birchId.text, 'id-pending-birch'), 1);

        const note = 'note-alder-keep-this-out';
        const rejected = await send(cms.base, 'POST', '/admin/posts/id-pending-alder/reject', { headers: admin, body: { note: `<script>alert(1)</script>${note}` } });
        assert.equal(rejected.status, 200, rejected.text);
        assert.equal(rejected.data.status, 'draft');
        const stored = JSON.parse(readFileSync(path.join(root, 'cms', 'posts.json'), 'utf8')).find((post) => post.id === 'id-pending-alder');
        assert.equal(stored.status, 'draft');
        assert.equal(stored.approval.state, 'rejected');
        assert.equal(stored.approval.note.includes(note), true);
        assert.equal(stored.approval.note.includes('<script'), false);
        const rejectedSurfaces = await surfaces(cms.base, rows, root);
        for (const surface of rejectedSurfaces) {
            assert.equal(surface.includes(note), false);
            assert.equal(surface.includes('slug-pending-alder'), false);
            assert.equal(surface.includes('body-pending-alder'), false);
        }
    }
    finally {
        await cms.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test('publishDuePosts publishes a due post once', async () => {
    const root = tempDir('cms-posts-due-');
    const cmsDir = path.join(root, 'cms');
    mkdirSync(cmsDir, { recursive: true });
    const at = Date.parse('2030-06-01T12:00:00.000Z');
    const file = path.join(cmsDir, 'posts.json');
    writeFileSync(file, JSON.stringify([
        postRow({ id: 'id-due-oak', title: 'Due oak', slug: 'slug-due-oak', status: 'scheduled', scheduledAt: new Date(at).toISOString() }),
        postRow({ id: 'id-later-ash', title: 'Later ash', slug: 'slug-later-ash', status: 'scheduled', scheduledAt: '2030-08-01T00:00:00.000Z' }),
        postRow({ id: 'id-draft-cedar', title: 'Draft cedar', slug: 'slug-draft-cedar', status: 'draft' }),
    ]));
    const store = createStore(root);
    assert.equal(store.publishDuePosts(new Date(at - 60_000)), 0);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).find((post) => post.id === 'id-due-oak').status, 'scheduled');
    assert.equal(store.publishDuePosts(new Date(at + 60_000)), 1);
    const once = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(once.find((post) => post.id === 'id-due-oak').status, 'published');
    assert.equal(once.find((post) => post.id === 'id-due-oak').publishedAt, new Date(at + 60_000).toISOString());
    assert.equal(once.find((post) => post.id === 'id-later-ash').status, 'scheduled');
    assert.equal(once.find((post) => post.id === 'id-draft-cedar').status, 'draft');
    const bytes = readFileSync(file);
    assert.equal(store.publishDuePosts(new Date(at + 60_000)), 0);
    assert.equal(readFileSync(file).equals(bytes), true);
    assert.equal(store.publishDuePosts(new Date(at + 120_000)), 0);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).find((post) => post.id === 'id-due-oak').publishedAt, new Date(at + 60_000).toISOString());

    const bare = tempDir('cms-posts-due-none-');
    assert.equal(createStore(bare).publishDuePosts(new Date(at)), 0);
    assert.equal(existsSync(path.join(bare, 'cms', 'posts.json')), false);

    const httpRoot = tempDir('cms-posts-due-http-');
    const httpDir = path.join(httpRoot, 'cms');
    mkdirSync(httpDir, { recursive: true });
    const httpFile = path.join(httpDir, 'posts.json');
    writeFileSync(httpFile, JSON.stringify([
        postRow({ id: 'id-due-oak', title: 'Due oak', slug: 'slug-due-oak', status: 'scheduled', scheduledAt: new Date(at).toISOString(), publishedAt: '' }),
        postRow({ id: 'id-later-ash', title: 'Later ash', slug: 'slug-later-ash', status: 'scheduled', scheduledAt: '2030-08-01T00:00:00.000Z' }),
    ]));
    const cms = await bootCms({ dataPath: httpRoot, hubUrl: '', siteSeed: BLOG_ON });
    try {
        const early = await send(cms.base, 'GET', '/posts');
        assert.equal(early.text.includes('slug-due-oak'), false);
        assert.equal(JSON.parse(readFileSync(httpFile, 'utf8')).find((post) => post.id === 'id-due-oak').status, 'scheduled');
        const first = await postJson(`${cms.base}/_test/tick`, { now: new Date(at + 60_000).toISOString() });
        assert.equal(first.status, 200, JSON.stringify(first.data));
        assert.equal(first.data.ran.includes('posts.publishDue'), true);
        const publishedAt = JSON.parse(readFileSync(httpFile, 'utf8')).find((post) => post.id === 'id-due-oak').publishedAt;
        assert.equal(publishedAt, new Date(at + 60_000).toISOString());
        const live = await send(cms.base, 'GET', '/posts');
        assert.equal(count(live.text, 'slug-due-oak'), 1);
        const second = await postJson(`${cms.base}/_test/tick`, { now: new Date(at + 120_000).toISOString() });
        assert.equal(second.status, 200, JSON.stringify(second.data));
        const after = JSON.parse(readFileSync(httpFile, 'utf8'));
        assert.equal(after.find((post) => post.id === 'id-due-oak').publishedAt, publishedAt);
        assert.equal(after.find((post) => post.id === 'id-due-oak').status, 'published');
        assert.equal(after.find((post) => post.id === 'id-later-ash').status, 'scheduled');
    }
    finally {
        await cms.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(bare, { recursive: true, force: true });
        rmSync(httpRoot, { recursive: true, force: true });
    }
});

test('a site with no posts stays dark, including the new routes', async () => {
    const bare = tempDir('cms-posts-bare-');
    const bareStore = createStore(bare);
    assert.equal(bareStore.getAllPosts().filter((post) => isPostPublic(post)).length, 0);
    assert.equal(bareStore.publishDuePosts(new Date('2030-01-01T00:00:00.000Z')), 0);
    assert.equal(existsSync(path.join(bare, 'cms', 'posts.json')), false);

    const empty = tempDir('cms-posts-empty-');
    mkdirSync(path.join(empty, 'cms'), { recursive: true });
    const emptyFile = path.join(empty, 'cms', 'posts.json');
    writeFileSync(emptyFile, '[]\n');
    const emptyCms = await bootCms({ dataPath: empty, hubUrl: '', siteSeed: BLOG_ON });
    const off = tempDir('cms-posts-off-');
    const offCms = await bootCms({ dataPath: off, hubUrl: '' });
    try {
        const none = await send(emptyCms.base, 'GET', '/posts');
        assert.equal(none.status, 200);
        assert.deepEqual(none.data, []);
        const beforeTick = readFileSync(emptyFile);
        const ticked = await postJson(`${emptyCms.base}/_test/tick`, { now: '2031-01-01T00:00:00.000Z' });
        assert.equal(ticked.status, 200);
        assert.deepEqual((await send(emptyCms.base, 'GET', '/posts')).data, []);
        assert.equal(readFileSync(emptyFile).equals(beforeTick), true);

        rmSync(path.join(off, 'cms', 'posts.json'), { force: true });
        const offList = await send(offCms.base, 'GET', '/posts');
        assert.equal(offList.status, 404);
        assert.deepEqual(offList.data, { message: 'Blog is not enabled' });

        const neighbour = await send(offCms.base, 'PUT', '/admin/posts/missing-loaf', { body: { title: 'Nope' } });
        assert.equal(neighbour.status, 401);
        const routes = [
            ['POST', '/admin/posts/missing-loaf/preview-link'],
            ['POST', '/admin/posts/missing-loaf/submit'],
            ['POST', '/admin/posts/missing-loaf/approve'],
            ['POST', '/admin/posts/missing-loaf/reject'],
            ['GET', '/admin/posts/missing-loaf/revisions'],
            ['POST', '/admin/posts/missing-loaf/revisions/1/restore'],
        ];
        for (const [method, route] of routes) {
            const res = await send(offCms.base, method, route, { body: method === 'GET' ? undefined : {} });
            assert.equal(res.status, neighbour.status, route);
        }
        const headers = await login(offCms.base);
        const missingPut = await send(offCms.base, 'PUT', '/admin/posts/missing-loaf', { headers, body: { title: 'Nope' } });
        assert.equal(missingPut.status, 404);
        for (const [method, route] of routes) {
            const res = await send(offCms.base, method, route, { headers, body: method === 'GET' ? undefined : {} });
            assert.equal(res.status, missingPut.status, route);
        }
    }
    finally {
        await emptyCms.close();
        await offCms.close();
        rmSync(bare, { recursive: true, force: true });
        rmSync(empty, { recursive: true, force: true });
        rmSync(off, { recursive: true, force: true });
    }
});

test('revisions can be listed without blocks and restored over HTTP', async () => {
    const root = tempDir('cms-posts-restore-');
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    writeFileSync(path.join(root, 'cms', 'posts.json'), '[]\n');
    const cms = await bootCms({ dataPath: root, hubUrl: '', siteSeed: BLOG_ON });
    try {
        const headers = await login(cms.base);
        const created = await send(cms.base, 'POST', '/admin/posts', { headers, body: { title: 'First loaf', status: 'draft' } });
        assert.equal(created.status, 201, created.text);
        const updated = await send(cms.base, 'PUT', `/admin/posts/${created.data.id}`, { headers, body: { title: 'Second loaf' } });
        assert.equal(updated.status, 200);
        const listed = await send(cms.base, 'GET', `/admin/posts/${created.data.id}/revisions`, { headers });
        assert.equal(listed.status, 200);
        assert.equal(listed.data.length, 1);
        assert.deepEqual(Object.keys(listed.data[0]).sort(), ['n', 'savedAt', 'savedBy', 'status', 'title']);
        assert.equal(listed.data[0].title, 'First loaf');
        assert.equal('blocks' in listed.data[0], false);
        const restored = await send(cms.base, 'POST', `/admin/posts/${created.data.id}/revisions/${listed.data[0].n}/restore`, { headers });
        assert.equal(restored.status, 200, restored.text);
        assert.equal(restored.data.title, 'First loaf');
        assert.equal(restored.data.revisions[0].title, 'Second loaf');
    }
    finally {
        await cms.close();
        rmSync(root, { recursive: true, force: true });
    }
});
