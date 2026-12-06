/* global URL, clearTimeout, console, document, fetch, setTimeout */
// Blog editor: block round trip, approval, the screens and a stored post that stays public.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { bootCms } from './_cms-boot.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { importJsx } from './_jsx.js';
import { ApiError } from '../client/api.js';
import { ROUTES } from '../client/app/routes.js';
import { hasJargon } from '../scripts/jargon-check.mjs';
import { blocksEqual, blocksToHtml, htmlToBlocks, setParser } from '../client/panels/blog/blocks-convert.js';
import {
  approvalView,
  blankPost,
  canPublish,
  filterPosts,
  formFromPost,
  isDirty,
  listQuery,
  payloadFromForm,
  runApproval,
  taxonomyOf,
  validateForm,
} from '../client/panels/blog/posts-model.js';

setParser((html) => parseHTML(`<!doctype html><html><body>${html}</body></html>`).document);

const RAW = '<img src=x onerror=alert(1)>';
const BLOG_ON = { version: 2, setup: { rev: 1, legacyFeatures: { blog: true } } };

function assertClean(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  assert.equal(text.includes('onerror'), false, text);
  assert.equal(text.includes('<script'), false, text);
  assert.equal(text.toLowerCase().includes('javascript:'), false, text);
}

function noWorkflow(body) {
  assert.equal(Object.hasOwn(body, 'revisions'), false);
  assert.equal(Object.hasOwn(body, 'approval'), false);
}

test('v1 text and image blocks round trip, and headings and quotes come back', () => {
  const blocks = [
    { id: 'block-1', type: 'text', text: '<p>Hei <strong>der</strong></p>' },
    { id: 'block-2', type: 'image', url: 'https://example.no/a.jpg', alt: 'Et bilde' },
    { id: 'block-3', type: 'text', text: '<p>Mer tekst</p>' },
  ];
  const back = htmlToBlocks(blocksToHtml(blocks), blocks);
  assert.equal(blocksEqual(blocks, back), true);
  assert.equal(back[0].text, blocks[0].text);
  assert.equal(back[1].url, blocks[1].url);
  assert.equal(back[1].alt, blocks[1].alt);
  assert.equal(back[2].text, blocks[2].text);
  assert.deepEqual(back.map((block) => block.id), ['block-1', 'block-2', 'block-3']);

  const empty = htmlToBlocks(blocksToHtml([
    { id: 'block-1', type: 'text', text: '   ' },
    { id: 'block-2', type: 'image', url: 'https://example.no/a.jpg', alt: 'Bilde' },
  ]), []);
  assert.equal(empty.some((block) => block.type === 'text'), false);
  assert.equal(empty.length, 1);

  const gap = htmlToBlocks('<p>A</p>   <figure><img src="https://example.no/a.jpg" alt="B"></figure>   <p>C</p>', []);
  assert.deepEqual(gap.map((block) => block.type), ['text', 'image', 'text']);
  assert.equal(gap.filter((block) => block.type === 'text' && !String(block.text).trim()).length, 0);

  const rich = [
    { id: 'h', type: 'heading', text: 'Overskrift & mer', level: 2 },
    { id: 'q', type: 'quote', text: 'Et sitat' },
    { id: 'h3', type: 'heading', text: 'Mindre', level: 3 },
  ];
  const richBack = htmlToBlocks(blocksToHtml(rich), rich);
  assert.equal(blocksEqual(rich, richBack), true);
  assert.equal(richBack[0].text, 'Overskrift & mer');
  assert.equal(richBack[1].text, 'Et sitat');
  assert.equal(richBack[2].level, 3);

  const merged = htmlToBlocks('<p>A</p><p>B</p>', []);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].type, 'text');
  assert.equal(merged[0].text.includes('<p>A</p>'), true);
  assert.equal(merged[0].text.includes('<p>B</p>'), true);
});

test('approval, the payload and the list filter', async () => {
  const ranks = ['admin', 'employee', 'writer'];
  const statuses = ['draft', 'scheduled', 'pending', 'published'];
  for (const rank of ranks) {
    for (const status of statuses) {
      const view = approvalView({ status, title: 'A' }, { rank });
      assert.equal(view.canApprove, status === 'pending' && rank === 'admin', `${rank} ${status} approve`);
      assert.equal(view.canReject, status === 'pending' && rank === 'admin', `${rank} ${status} reject`);
      assert.equal(view.canSubmit, status === 'draft' || status === 'scheduled', `${rank} ${status} submit`);
      assert.equal(view.canEdit, !(rank === 'writer' && status === 'pending'), `${rank} ${status} edit`);
      assert.equal(view.showPublicUrl, status === 'published', `${rank} ${status} url`);
    }
  }
  const rejected = approvalView({ status: 'draft', approval: { state: 'rejected', note: 'For kort' } }, { rank: 'admin' });
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.note, 'For kort');
  assert.equal(rejected.showPublicUrl, false);
  assert.equal(approvalView({ status: 'pending' }, { rank: 'writer' }).showPublicUrl, false);

  const stored = {
    title: 'Dagens brod',
    status: 'draft',
    blocks: [{ id: 'block-1', type: 'text', text: '<p>Hei</p>' }],
    revisions: [{ n: 1, title: 'old' }],
    approval: { state: 'pending', requestedAt: '2026-04-01T00:00:00.000Z', requestedBy: 'a' },
  };
  const payload = payloadFromForm(formFromPost(stored), stored.blocks);
  noWorkflow(payload);
  assert.throws(() => noWorkflow({ ...payload, approval: { state: 'pending' } }));
  assert.equal(payload.blocks[0].text, '<p>Hei</p>');
  assert.equal('scheduledAt' in payload, false);
  const scheduled = payloadFromForm({ ...blankPost(), title: 'Senere', status: 'scheduled', scheduledAt: '2026-12-01T09:30' }, []);
  assert.equal(typeof scheduled.scheduledAt, 'string');
  assert.equal(scheduled.scheduledAt.length > 0, true);
  assert.equal('approval' in scheduled, false);

  const blank = blankPost({ name: 'Testforfatter' });
  assert.equal(blank.authorName, 'Testforfatter');
  assert.equal(isDirty(blank, blank), false);
  assert.equal(isDirty(blank, { ...blank, title: 'A' }), true);
  assert.deepEqual(validateForm(blank).map((item) => item.field), ['title']);
  assert.ok(validateForm({ ...blank, title: 'A', excerpt: 'x'.repeat(301) }).some((item) => item.field === 'excerpt'));
  assert.ok(validateForm({ ...blank, title: 'A', status: 'scheduled', scheduledAt: '' }).some((item) => item.field === 'scheduledAt'));
  assert.equal(canPublish({ ...blank, title: 'A' }, null), true);
  assert.equal(canPublish({ ...blank, title: 'A' }, { claims: { regulated: true, signoff: null } }), false);
  assert.equal(canPublish({ ...blank, title: 'A' }, { claims: { regulated: true, signoff: { at: '2026-01-01', by: 'Ada' } } }), true);

  const posts = [
    { id: '1', title: 'Gammelt', status: 'draft', tags: ['ovn'], categories: ['brod'], updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: '2', title: 'Nyere', status: 'pending', tags: ['rug'], categories: ['kaker'], updatedAt: '2026-06-01T00:00:00.000Z' },
  ];
  assert.equal(listQuery({ status: 'nope' }).status, 'all');
  assert.equal(filterPosts(posts, { q: 'rug', status: 'all' })[0].id, '2');
  assert.equal(filterPosts(posts, { status: 'draft' }).length, 1);
  assert.equal(filterPosts(posts, { category: 'brod' })[0].id, '1');
  assert.deepEqual(filterPosts(posts, {}).map((post) => post.id), ['2', '1']);
  assert.deepEqual(taxonomyOf(posts).tags, ['ovn', 'rug']);

  const forbidden = await runApproval({
    approve: async () => { throw new ApiError('Forbidden', { status: 403, body: { message: 'Forbidden' } }); },
  }, { id: 'p', status: 'pending', title: 'Venter' }, 'approve');
  assert.equal(forbidden.post.status, 'pending');
  assert.equal(forbidden.message, 'Forbidden');
  const conflict = await runApproval({
    approve: async () => { throw new ApiError('Only a pending post can be approved', { status: 409 }); },
  }, { id: 'p', status: 'pending' }, 'approve');
  assert.equal(conflict.post.status, 'pending');
  assert.equal(conflict.message, 'Only a pending post can be approved');
});

async function login(base) {
  const res = await fetch(`${base}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  return { Authorization: `Bearer ${data.token}`, 'Content-Type': 'application/json' };
}

async function withCms(fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-posts-ui-'));
  mkdirSync(path.join(root, 'cms'), { recursive: true });
  const cms = await bootCms({ dataPath: root, adminSecret: 'test-secret', siteKey: 'posts-ui', hubUrl: '', siteSeed: BLOG_ON });
  try {
    const headers = await login(cms.base);
    const send = (urlPath, body, method = 'POST') => fetch(`${cms.base}${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    await fn({ base: cms.base, send, headers });
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test('a pasted image handler is gone after the real create route, and a v1 post stays byte-identical', async () => {
  assert.throws(() => assertClean(RAW));
  await withCms(async ({ base, send }) => {
    const nastyForm = { ...blankPost({ name: 'Tester' }), title: 'Farlig bilde', html: RAW, status: 'draft' };
    const nasty = payloadFromForm(nastyForm, []);
    const posted = await send('/admin/posts', nasty);
    assert.equal(posted.status, 201);
    const listRes = await fetch(`${base}/admin/posts`, { headers: { Authorization: (await login(base)).Authorization } });
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    const stored = list.find((post) => post.title === 'Farlig bilde');
    assert.ok(stored);
    assertClean(stored);

    const blocks = [
      { id: 'block-1', type: 'text', text: '<p>Ferskt brod fra ovnen.</p>' },
      { id: 'block-2', type: 'image', url: 'https://example.no/brod.jpg', alt: 'Brod' },
    ];
    const created = await send('/admin/posts', {
      title: 'Dagens brod',
      slug: 'dagens-brod',
      status: 'published',
      excerpt: 'Kort',
      blocks,
    });
    assert.equal(created.status, 201);
    const made = await created.json();
    const beforeRes = await fetch(`${base}/posts/${made.slug}`);
    assert.equal(beforeRes.status, 200);
    const before = await beforeRes.json();
    const form = formFromPost(made);
    const payload = payloadFromForm(form, made.blocks);
    noWorkflow(payload);
    const saved = await send(`/admin/posts/${made.id}`, payload, 'PUT');
    assert.equal(saved.status, 200);
    const afterRes = await fetch(`${base}/posts/${made.slug}`);
    assert.equal(afterRes.status, 200);
    const after = await afterRes.json();
    const pick = (post) => JSON.stringify({ blocks: post.blocks, title: post.title, slug: post.slug });
    assert.equal(pick(after), pick(before));

    const pending = await send('/admin/posts', { title: 'Hemmelig notat', slug: 'hemmelig-notat', status: 'pending', blocks: [{ id: 'b', type: 'text', text: '<p>Skjult</p>' }] });
    assert.equal(pending.status, 201);
    const hidden = await pending.json();
    const secret = await fetch(`${base}/posts/${hidden.slug}`);
    assert.equal(secret.status, 404);
    assert.equal(approvalView(hidden, { rank: 'admin' }).showPublicUrl, false);
    assert.equal(approvalView(hidden, { rank: 'writer' }).showPublicUrl, false);
  });
});

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const nb = read('client/panels/blog/nb.json');
const en = read('client/panels/blog/en.json');

function dictValues(dict) {
  const out = [];
  for (const value of Object.values(dict || {})) {
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object') out.push(...dictValues(value));
  }
  return out;
}

test('blog routes keep their paths and screen', () => {
  const list = ROUTES.find((route) => route.id === 'blog');
  const item = ROUTES.find((route) => route.id === 'blog.item');
  assert.ok(list);
  assert.equal(list.path, '/blog');
  assert.equal(list.screen, 'BlogScreen');
  assert.ok(item);
  assert.equal(item.path, '/blog/:id');
  assert.equal(item.screen, 'BlogScreen');
});

test('blog texts: same keys in both languages, no jargon, no plan word or client name', () => {
  assert.deepEqual(Object.keys(nb).sort(), Object.keys(en).sort());
  assert.ok(Object.keys(nb).length > 0);
  const banned = /wave|asoldi|damian|website maker|website creator|\bplan\b|ws\d/i;
  for (const [file, dict] of [['nb', nb], ['en', en]]) {
    for (const key of Object.keys(dict)) assert.doesNotMatch(key, banned, `${file} key ${key}`);
    for (const value of dictValues(dict)) {
      assert.equal(hasJargon(value), false, value);
      assert.doesNotMatch(value, banned, `${file}: ${value}`);
    }
  }
});

function tags(html, name) {
  const out = [];
  const re = new RegExp(`<${name}(\\s[^>]*)?>`, 'g');
  for (const match of html.matchAll(re)) {
    const attrs = {};
    for (const attr of (match[1] || '').matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)")?/g)) attrs[attr[1]] = attr[2] ?? '';
    out.push({ attrs, index: match.index });
  }
  return out;
}

function textOf(fragment) {
  return fragment.replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, 'x').trim();
}

function audit(html) {
  const problems = [];
  const headings = [...html.matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));
  if (headings.filter((level) => level === 1).length !== 1) problems.push(`h1 count ${headings.filter((level) => level === 1).length}`);
  let prev = 0;
  for (const level of headings) {
    if (level > prev + 1) problems.push(`heading jump ${prev} to ${level}`);
    prev = level;
  }
  const ids = tags(html, '[a-zA-Z][a-zA-Z0-9]*').map((tag) => tag.attrs.id).filter(Boolean);
  const idSet = new Set(ids);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length) problems.push(`duplicate ids: ${[...new Set(dupes)].join(', ')}`);
  for (const match of html.matchAll(/<button(\s[^>]*)?>([\s\S]*?)<\/button>/g)) {
    const attrs = match[1] || '';
    if (!/aria-label="[^"]+"/.test(attrs) && !/aria-labelledby=/.test(attrs) && !textOf(match[2])) {
      const id = /id="([^"]+)"/.exec(attrs)?.[1];
      if (!id || !html.includes(`for="${id}"`)) problems.push(`button without a name: ${attrs.slice(0, 80)}`);
    }
  }
  for (const tag of ['input', 'select', 'textarea']) {
    for (const found of tags(html, tag)) {
      if (found.attrs.type === 'hidden') continue;
      const named = found.attrs['aria-label'] || found.attrs['aria-labelledby'] || (found.attrs.id && html.includes(`for="${found.attrs.id}"`));
      if (!named) problems.push(`${tag} without a label`);
    }
  }
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-activedescendant']) {
    for (const match of html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))) {
      for (const ref of match[1].split(/\s+/)) if (ref && !idSet.has(ref)) problems.push(`${attr} points at a missing id ${ref}`);
    }
  }
  for (const found of tags(html, 'img')) if (!('alt' in found.attrs)) problems.push('img without alt');
  for (const found of tags(html, 'svg')) {
    if (found.attrs.role === 'img' && !found.attrs['aria-label']) problems.push('svg role=img without a label');
    if (!found.attrs.role && found.attrs['aria-hidden'] !== 'true') problems.push('decorative svg not hidden');
  }
  return problems;
}

const memory = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  writable: true,
  value: {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  },
});

const dom = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>');
dom.window.history = { replaceState() {}, pushState() {}, back() {}, forward() {} };
dom.window.location = { hash: '#/blog', pathname: '/admin', search: '', href: 'http://localhost/admin#/blog', origin: 'http://localhost' };
globalThis.window = dom.window;
globalThis.document = dom.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.Event = dom.window.Event;
globalThis.MouseEvent = dom.window.MouseEvent;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
if (!globalThis.navigator) globalThis.navigator = { userAgent: 'test' };

const ui = await importJsx(`
  export { PostEditor, ClaimsSlot } from './client/panels/blog/PostEditor.jsx';
  export { PostsPage } from './client/panels/blog/PostsPage.jsx';
  export { BlogScreen, EDITOR_READY } from './client/panels/blog/screens.jsx';
  export { setLang } from './client/i18n/index.js';
  export { createElement as h } from 'react';
  export { createRoot } from 'react-dom/client';
`);

ui.setLang('nb', { remember: false });

const DRAFT = {
  id: 'post-1',
  title: 'Testinnlegg',
  slug: 'testinnlegg',
  status: 'draft',
  excerpt: 'Kort',
  authorName: 'Testforfatter',
  featuredImage: 'https://example.no/brod.jpg',
  blocks: [{ id: 'block-1', type: 'text', text: '<p>Hei</p>' }],
  categories: ['nyheter'],
  tags: ['ovn'],
  readingMinutes: 1,
  updatedAt: '2026-04-02T10:00:00.000Z',
};

const PENDING = {
  ...DRAFT,
  id: 'post-2',
  title: 'Venterom',
  slug: 'venterom',
  status: 'pending',
  featuredImage: '',
  approval: { state: 'pending', requestedAt: '2026-04-02T08:00:00.000Z', requestedBy: 'Testforfatter' },
};

function later(ms = 20) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(pred) {
  for (let i = 0; i < 50; i += 1) {
    if (pred()) return true;
    await later();
  }
  return false;
}

let root = null;
function mount(node) {
  if (root) {
    root.unmount();
    root = null;
  }
  const app = document.getElementById('app');
  app.replaceChildren();
  root = ui.createRoot(app);
  root.render(node);
  return root;
}

function buttons(name) {
  return [...document.querySelectorAll('button')].filter((button) => button.textContent.trim() === name);
}

const ctx = {
  path: '/blog',
  actor: { rank: 'admin', name: 'Testforfatter', username: 'test' },
  authHeaders: () => ({}),
  loading: false,
  setLoading() {},
  isOwner: true,
};

function editorLoad(post, extra = []) {
  return async () => ({ post, posts: post ? [post, ...extra] : extra });
}

const quiet = { revisions: async () => [] };

let turn = Promise.resolve();
function alone(name, fn) {
  test(name, async () => {
    const wait = turn;
    let release;
    turn = new Promise((resolve) => { release = resolve; });
    await wait;
    try {
      await fn();
    } finally {
      release();
    }
  });
}

alone('the editor shows submit or approve from the rank, one heading, and an empty claims slot', async () => {
  mount(ui.h(ui.PostEditor, { ctx, id: 'post-1', load: editorLoad(DRAFT), actions: quiet }));
  assert.equal(await waitFor(() => document.body.textContent.includes('Testinnlegg') && buttons('Send til godkjenning').length === 1), true);
  assert.equal(buttons('Godkjenn').length, 0);
  assert.equal(buttons('Avvis').length, 0);
  assert.equal((document.getElementById('app').innerHTML.match(/<h1\b/g) || []).length, 1);
  assert.equal([...document.querySelectorAll('a')].some((a) => a.textContent.includes('Se på nettstedet')), false);
  const slot = document.querySelector('[data-slot="claims"]');
  assert.equal(slot.innerHTML.trim(), '');
  assert.deepEqual(audit(document.getElementById('app').innerHTML), []);

  const held = { ...DRAFT, claims: { regulated: true, signoff: null } };
  mount(ui.h(ui.PostEditor, { ctx, id: 'post-1', load: editorLoad(held), actions: quiet }));
  assert.equal(await waitFor(() => document.querySelector('[data-slot="claims"]')?.textContent.includes('Venter på signatur')), true);
  const published = [...document.querySelectorAll('option')].find((option) => option.value === 'published');
  assert.equal(published.hasAttribute('disabled'), true);

  const signed = { ...DRAFT, claims: { regulated: true, signoff: { at: '2026-04-01', by: 'Ada' } } };
  mount(ui.h(ui.PostEditor, { ctx, id: 'post-1', load: editorLoad(signed), actions: quiet }));
  assert.equal(await waitFor(() => document.querySelector('[data-slot="claims"]')?.textContent.includes('Signert')), true);
  const open = [...document.querySelectorAll('option')].find((option) => option.value === 'published');
  assert.equal(open.hasAttribute('disabled'), false);

  mount(ui.h(ui.PostEditor, { ctx, id: 'post-2', load: editorLoad(PENDING), actions: quiet }));
  assert.equal(await waitFor(() => buttons('Godkjenn').length === 1 && buttons('Avvis').length === 1), true);
  assert.equal(buttons('Send til godkjenning').length, 0);
  assert.equal(document.querySelector('[data-status="pending"]') != null, true);
  assert.equal([...document.querySelectorAll('a')].some((a) => a.textContent.includes('Se på nettstedet')), false);

  const writer = { ...ctx, actor: { rank: 'writer', name: 'Testforfatter', username: 'writer' } };
  mount(ui.h(ui.PostEditor, { ctx: writer, id: 'post-2', load: editorLoad(PENDING), actions: quiet }));
  assert.equal(await waitFor(() => document.body.textContent.includes('Venterom')), true);
  assert.equal(buttons('Godkjenn').length, 0);
  assert.equal(buttons('Avvis').length, 0);
  const status = [...document.querySelectorAll('select')].find((el) => [...el.options].some((option) => option.value === 'pending'));
  assert.equal(status.disabled, true);
  assert.equal(status.value, 'pending');

  const publishedPost = { ...DRAFT, id: 'post-3', status: 'published', slug: 'ute' };
  mount(ui.h(ui.PostEditor, { ctx, id: 'post-3', load: editorLoad(publishedPost), actions: quiet }));
  assert.equal(await waitFor(() => [...document.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/blog/ute')), true);
  assert.equal(buttons('Godkjenn').length, 0);
});

alone('a failed approve keeps the post pending and shows the server message', async () => {
  const pending = { id: 'post-2', status: 'pending', title: 'Venterom' };
  const denied = await runApproval({
    approve: async () => { throw new ApiError('Forbidden', { status: 403, body: { message: 'Forbidden' } }); },
  }, pending, 'approve');
  assert.equal(denied.post.status, 'pending');
  assert.equal(denied.message, 'Forbidden');

  const actions = {
    revisions: async () => [],
    approve: async () => { throw new ApiError('Forbidden', { status: 403, body: { message: 'Forbidden' } }); },
  };
  mount(ui.h(ui.PostEditor, { ctx, id: 'post-2', load: editorLoad(PENDING), actions }));
  assert.equal(await waitFor(() => buttons('Godkjenn').length === 1), true);
  buttons('Godkjenn')[0].click();
  assert.equal(await waitFor(() => document.querySelector('[role="alert"]')?.textContent.includes('Forbidden')), true);
  assert.ok(document.querySelector('[data-status="pending"]'));
  assert.equal(document.querySelector('[data-status="published"]'), null);

  const again = {
    revisions: async () => [],
    approve: async () => { throw new ApiError('Only a pending post can be approved', { status: 409 }); },
  };
  mount(ui.h(ui.PostEditor, { ctx, id: 'post-2', load: editorLoad(PENDING), actions: again }));
  assert.equal(await waitFor(() => buttons('Godkjenn').length === 1), true);
  buttons('Godkjenn')[0].click();
  assert.equal(await waitFor(() => document.body.textContent.includes('Only a pending post can be approved')), true);
  assert.ok(document.querySelector('[data-status="pending"]'));
  assert.equal(document.querySelector('[data-status="published"]'), null);
});

alone('the list shows a waiting badge, and an empty list shows the empty state', async () => {
  mount(ui.h(ui.PostsPage, {
    load: async () => [
      { id: 'a', title: 'Utkast om brod', status: 'draft', authorName: 'Testforfatter', categories: ['brod'], tags: ['ovn'], updatedAt: '2026-04-01T10:00:00.000Z' },
      { id: 'b', title: 'Venterom', status: 'pending', authorName: 'Testforfatter', categories: [], tags: [], updatedAt: '2026-04-02T10:00:00.000Z' },
    ],
  }));
  assert.equal(await waitFor(() => document.body.textContent.includes('Venterom') && document.body.textContent.includes('Utkast om brod')), true);
  assert.ok(document.querySelector('[data-status="pending"]'));
  assert.ok(document.querySelector('[data-status="draft"]'));
  assert.match(document.body.textContent, /Venter på godkjenning/);

  mount(ui.h(ui.PostsPage, { load: async () => [] }));
  assert.equal(await waitFor(() => document.body.textContent.includes('Ingen innlegg ennå')), true);
});

function Marker({ title, children }) {
  return ui.h('section', { 'data-legacy': 'blog' }, title, children);
}

function Quiet() {
  return ui.h('p', null, 'previous form');
}

function ListStub() {
  return ui.h('p', { 'data-screen': 'posts' }, 'list');
}

function EditorStub({ id }) {
  return ui.h('p', { 'data-screen': 'post-editor' }, id || 'new');
}

function BoomEditor() {
  throw new Error('editor broke');
}

alone('blog routes render the list or the editor, and legacy wins when forced or the editor throws', async () => {
  assert.equal(ui.EDITOR_READY, true);
  const screen = (extra) => ui.h(ui.BlogScreen, {
    ctx,
    title: 'Blogg',
    Legacy: Marker,
    Panel: Quiet,
    List: ListStub,
    ...extra,
  });

  mount(screen({ route: { path: '/blog' }, params: {}, query: {} }));
  await later();
  assert.ok(document.querySelector('[data-screen="posts"]'));
  assert.equal(document.querySelector('[data-legacy]'), null);

  mount(screen({ route: { path: '/blog/new' }, params: {}, Editor: EditorStub }));
  await later();
  assert.equal(document.querySelector('[data-screen="post-editor"]')?.textContent, 'new');

  mount(screen({ route: { path: '/blog/:id' }, params: { id: 'post-1' }, Editor: EditorStub }));
  await later();
  assert.equal(document.querySelector('[data-screen="post-editor"]')?.textContent, 'post-1');

  mount(screen({ route: { path: '/blog' }, params: {}, query: { legacy: '1' } }));
  await later();
  assert.ok(document.querySelector('[data-legacy="blog"]'));
  assert.equal(document.querySelector('[data-screen="posts"]'), null);

  memory.set('cms.blog.legacy', '1');
  mount(screen({ route: { path: '/blog/:id' }, params: { id: 'post-1' }, query: {}, Editor: EditorStub }));
  await later();
  assert.ok(document.querySelector('[data-legacy="blog"]'));
  memory.delete('cms.blog.legacy');

  const report = console.error;
  console.error = (...args) => {
    const text = args.map((part) => (part instanceof Error ? part.message : String(part))).join(' ');
    if (text.includes('editor broke') || text.includes('The above error')) return;
    report(...args);
  };
  try {
    mount(screen({ route: { path: '/blog/new' }, params: {}, query: {}, Editor: BoomEditor }));
    assert.equal(await waitFor(() => document.querySelector('[data-legacy="blog"]')), true);
  } finally {
    console.error = report;
  }
  assert.equal(document.querySelector('[data-screen="post-editor"]'), null);
});

test.after(() => {
  if (root) root.unmount();
});
