import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BUILT_IN_CONTENT_TYPES, createContentTypesStore } from '../server/content-types-store.js';
import { BUILT_IN_DEFINITIONS } from '../server/content-types/built-in.js';
import { definitionFor } from '../server/content-types/definitions.js';
import { contentEntriesPath, createEntriesStore } from '../server/content-types/entries.js';
import { validateFieldDefinition } from '../server/field-types.js';
import { createShopDb } from '../server/shop/db.js';
import { TEST_ADMIN_PASSWORD } from './_admin.js';
import { bearer, bootCms, postJson } from './_cms-boot.js';

const CONTENT_TYPE_ROWS = [
  { key: 'projects', label: '', builtIn: true, enabled: true },
  { key: 'team', label: '', builtIn: true, enabled: true },
  { key: 'testimonials', label: '', builtIn: true, enabled: true },
  { key: 'services', label: '', builtIn: true, enabled: true },
  { key: 'faq', label: '', builtIn: true, enabled: true },
  { key: 'partners', label: '', builtIn: true, enabled: true },
];

const FIELD_SPEC = {
  projects: ['title:text:required:public', 'summary:longtext:optional:public', 'url:url:optional:public', 'image:url:optional:public', 'completed_on:date:optional:public', 'internal_note:longtext:optional:private'],
  team: ['name:text:required:public', 'role:text:optional:public', 'bio:longtext:optional:public', 'photo:url:optional:public', 'email:text:optional:private'],
  testimonials: ['quote:longtext:required:public', 'author:text:required:public', 'role:text:optional:public'],
  services: ['title:text:required:public', 'description:longtext:optional:public', 'price:text:optional:public', 'url:url:optional:public'],
  faq: ['question:text:required:public', 'answer:longtext:required:public'],
  partners: ['name:text:required:public', 'url:url:optional:public', 'logo:url:optional:public'],
};

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-content-'));
}

function specOf(definition) {
  return definition.fields.map((field) => `${field.key}:${field.type}:${field.required ? 'required' : 'optional'}:${field.public ? 'public' : 'private'}`);
}

function rejectedFields(definition) {
  return (definition.fields || []).filter((field) => !validateFieldDefinition(field).ok);
}

async function login(base) {
  const res = await postJson(`${base}/admin/login`, { username: 'admin', password: TEST_ADMIN_PASSWORD });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.token;
}

function client(base, token) {
  return async function request(method, urlPath, body) {
    const headers = token ? bearer(token) : {};
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data };
  };
}

test('built-in definitions cover the six content types and reject one planted invalid field', () => {
  assert.equal(BUILT_IN_CONTENT_TYPES.length, 6);
  assert.deepEqual(Object.keys(BUILT_IN_DEFINITIONS), [...BUILT_IN_CONTENT_TYPES]);
  let rejected = 0;
  const countRejected = (definition) => {
    const found = rejectedFields(definition);
    rejected += found.length;
    return found;
  };
  for (const key of BUILT_IN_CONTENT_TYPES) {
    const definition = BUILT_IN_DEFINITIONS[key];
    assert.equal(definition.public, true, key);
    assert.equal(typeof definition.label.nb, 'string');
    assert.ok(definition.label.nb);
    assert.equal(typeof definition.label.en, 'string');
    assert.ok(definition.label.en);
    assert.deepEqual(specOf(definition), FIELD_SPEC[key], key);
    assert.deepEqual(countRejected(definition), [], key);
  }
  assert.equal(rejected, 0);
  const planted = { fields: [{ key: 'title', label: 'Title', type: 'markdown', public: true }] };
  assert.equal(countRejected(planted).length, 1);
  const once = validateFieldDefinition(planted.fields[0]);
  assert.equal(once.ok, false);
  assert.equal(once.errors.filter((error) => error === 'Invalid type').length, 1);
});

test('entries stay empty until the first write, sort by position then created time, and a stored spec wins', () => {
  const root = tempDir();
  try {
    const store = createEntriesStore({ dataPath: root, clock: () => Date.parse('2026-04-01T00:00:00.000Z') });
    assert.deepEqual(store.list('projects'), []);
    assert.equal(store.get('projects', 'missing'), null);
    assert.deepEqual(store.reorder('projects', ['a']), { ok: true, entries: [] });
    assert.equal(existsSync(contentEntriesPath(root)), false, 'reading writes nothing');
    const projects = BUILT_IN_DEFINITIONS.projects;
    const invalid = store.create('projects', projects, { values: { summary: 'No title' } });
    assert.equal(invalid.status, 422);
    assert.deepEqual(invalid.errors.filter((error) => error.field === 'title'), [{ field: 'title', error: 'required' }]);
    assert.equal(existsSync(contentEntriesPath(root)), false, 'a rejected entry writes nothing');
    const created = store.create('projects', projects, { values: { title: 'Harbour', extra: 'nope', summary: 'Hi <script>alert(1)</script>', url: 'https://example.no/a?b=1&c=2' } });
    assert.equal(created.ok, true);
    assert.equal('extra' in created.entry.values, false);
    assert.equal(created.entry.values.url, 'https://example.no/a?b=1&c=2');
    assert.equal(created.entry.values.summary.includes('<script'), false);
    assert.equal(created.entry.values.summary.includes('alert'), false);
    assert.equal(created.entry.values.summary.includes('Hi'), true);
    const second = store.create('projects', projects, { values: { title: 'Second' } });
    store.reorder('projects', [second.entry.id, created.entry.id]);
    assert.deepEqual(store.list('projects').map((row) => row.values.title), ['Second', 'Harbour']);

    const tied = tempDir();
    try {
      mkdirSync(path.join(tied, 'cms'), { recursive: true });
      const file = contentEntriesPath(tied);
      writeFileSync(file, JSON.stringify({
        v: 1,
        entries: {
          projects: [
            { id: 'b', values: { title: 'Later' }, position: 2, createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z' },
            { id: 'a', values: { title: 'Earlier' }, position: 2, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            { id: 'c', values: { title: 'Top' }, position: 1, createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' },
          ],
        },
      }));
      const before = readFileSync(file, 'utf8');
      assert.deepEqual(createEntriesStore({ dataPath: tied }).list('projects').map((row) => row.id), ['c', 'a', 'b']);
      assert.equal(readFileSync(file, 'utf8'), before, 'listing does not rewrite the file');
    } finally {
      rmSync(tied, { recursive: true, force: true });
    }

    const types = createContentTypesStore({ dataPath: root });
    assert.equal(definitionFor(types, 'projects').fields.length, FIELD_SPEC.projects.length);
    assert.equal(definitionFor(types, 'events'), null);
    types.applySpec([{
      key: 'projects',
      label: { nb: 'Arbeid', en: 'Work' },
      public: true,
      fields: [{ key: 'title', label: 'Title', type: 'text', required: true, public: true }],
    }]);
    assert.equal(definitionFor(types, 'projects').fields.length, 1);
    assert.equal(definitionFor(types, 'nope'), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('public routes hide private fields and the content-type list stays the six built-in rows', async () => {
  const root = tempDir();
  const cms = await bootCms({ dataPath: root, hubUrl: '' });
  try {
    const token = await login(cms.base);
    const api = client(cms.base, token);
    const pub = client(cms.base);
    assert.equal(existsSync(contentEntriesPath(root)), false);
    rmSync(path.join(root, 'cms', 'posts.json'), { force: true });
    const posts = await pub('GET', '/posts');
    assert.equal(posts.status, 404);
    assert.deepEqual(posts.data, { message: 'Blog is not enabled' });
    const types = await api('GET', '/admin/content-types');
    assert.deepEqual(types.data.types, CONTENT_TYPE_ROWS);
    const empty = await pub('GET', '/content/projects');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.data, []);
    const unknown = await pub('GET', '/content/not-a-type');
    assert.equal(unknown.status, 404);
    assert.deepEqual(unknown.data, { message: 'Not found' });
    assert.equal((await pub('GET', '/content/projects/missing')).status, 404);
    assert.deepEqual((await pub('GET', '/content/projects/missing')).data, { message: 'Not found' });
    assert.equal((await api('GET', '/admin/content/not-a-type')).status, 404);
    assert.equal((await pub('GET', '/admin/content/projects')).status, 401);
    assert.equal(existsSync(contentEntriesPath(root)), false, 'GET does not create the entries file');

    const project = await api('POST', '/admin/content/projects', {
      values: {
        title: 'Harbour walk',
        summary: 'A path. <script>alert(1)</script>',
        url: 'https://example.no/a?b=1&c=2',
        image: 'https://example.no/walk.jpg',
        completed_on: '2026-03-15',
        internal_note: 'only-the-office-sees-this',
      },
    });
    assert.equal(project.status, 201, JSON.stringify(project.data));
    const team = await api('POST', '/admin/content/team', {
      values: { name: 'Ada Nord', role: 'Guide', bio: 'Walks the harbour.', photo: 'https://example.no/ada.jpg', email: 'ada@example.no' },
    });
    assert.equal(team.status, 201, JSON.stringify(team.data));
    const listed = await pub('GET', '/content/projects');
    assert.equal(listed.status, 200);
    assert.deepEqual(Object.keys(listed.data[0]).sort(), ['completed_on', 'id', 'image', 'summary', 'title', 'url']);
    assert.equal(listed.data[0].url, 'https://example.no/a?b=1&c=2');
    assert.equal(listed.data[0].summary.includes('<script'), false);
    assert.equal(listed.data[0].summary.includes('alert'), false);
    assert.equal(JSON.stringify(listed.data).includes('internal_note'), false);
    assert.equal(JSON.stringify(listed.data).includes('only-the-office-sees-this'), false);
    const detail = await pub('GET', `/content/projects/${project.data.id}`);
    assert.deepEqual(detail.data, listed.data[0]);
    const adminProjects = await api('GET', '/admin/content/projects');
    assert.equal(adminProjects.data[0].values.internal_note, 'only-the-office-sees-this');
    const adminTeam = await api('GET', '/admin/content/team');
    assert.equal(adminTeam.data[0].values.email, 'ada@example.no');
    const publicTeam = await pub('GET', '/content/team');
    assert.deepEqual(Object.keys(publicTeam.data[0]).sort(), ['bio', 'id', 'name', 'photo', 'role']);
    assert.equal(JSON.stringify(publicTeam.data).includes('ada@example.no'), false);
    assert.deepEqual((await api('GET', '/admin/content-types')).data.types, CONTENT_TYPE_ROWS);

    const renamed = await api('PUT', `/admin/content/projects/${project.data.id}`, {
      values: {
        title: 'Harbour path',
        summary: 'A path.',
        url: 'https://example.no/a?b=1&c=2',
        image: 'https://example.no/walk.jpg',
        completed_on: '2026-03-15',
        internal_note: 'only-the-office-sees-this',
      },
    });
    assert.equal(renamed.status, 200);
    assert.equal((await pub('GET', `/content/projects/${project.data.id}`)).data.title, 'Harbour path');
    const removed = await api('DELETE', `/admin/content/team/${team.data.id}`);
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.data, { ok: true });
    assert.equal((await pub('GET', `/content/team/${team.data.id}`)).status, 404);

    const missing = await api('POST', '/admin/content/faq', { values: {} });
    assert.equal(missing.status, 422);
    assert.deepEqual(missing.data.errors.map((error) => error.field).sort(), ['answer', 'question']);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a spec-only events type is served by the generic path until it is switched off', async () => {
  const root = tempDir();
  createContentTypesStore({ dataPath: root }).applySpec([
    {
      key: 'events',
      label: { nb: 'Hendelser', en: 'Events' },
      public: true,
      enabled: true,
      fields: [
        { key: 'title', label: 'Title', type: 'text', required: true, public: true },
        { key: 'when', label: 'When', type: 'date', public: true },
        { key: 'notes', label: 'Notes', type: 'longtext', public: false },
      ],
    },
    {
      key: 'briefs',
      label: { nb: 'Notater', en: 'Briefs' },
      public: false,
      fields: [{ key: 'title', label: 'Title', type: 'text', required: true, public: true }],
    },
  ]);
  const cms = await bootCms({ dataPath: root, hubUrl: '' });
  try {
    const api = client(cms.base, await login(cms.base));
    const pub = client(cms.base);
    const first = await api('POST', '/admin/content/events', {
      values: { title: 'Opening', when: '2026-04-01', notes: 'Private <script>alert(1)</script> line' },
    });
    const second = await api('POST', '/admin/content/events', {
      values: { title: 'Follow-up', when: '2026-05-01', notes: 'Also private' },
    });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(second.status, 201, JSON.stringify(second.data));
    const list = await pub('GET', '/content/events');
    assert.equal(list.status, 200);
    assert.deepEqual(list.data.map((row) => row.title), ['Opening', 'Follow-up']);
    assert.deepEqual(Object.keys(list.data[0]).sort(), ['id', 'title', 'when']);
    assert.equal(JSON.stringify(list.data).includes('notes'), false);
    assert.equal(JSON.stringify(list.data).includes('Private'), false);
    const one = await pub('GET', `/content/events/${first.data.id}`);
    assert.deepEqual(one.data, list.data[0]);
    const admin = await api('GET', '/admin/content/events');
    assert.equal(admin.data[0].values.notes.includes('<script'), false);
    assert.equal(admin.data[0].values.notes.includes('alert'), false);
    assert.equal(admin.data[0].values.notes.includes('Private'), true);
    const brief = await api('POST', '/admin/content/briefs', { values: { title: 'Internal' } });
    assert.equal(brief.status, 201);
    assert.equal((await pub('GET', '/content/briefs')).status, 404);
    assert.deepEqual((await pub('GET', '/content/briefs')).data, { message: 'Not found' });
    const off = await api('PUT', '/admin/content-types', { set: { events: false } });
    assert.equal(off.status, 200);
    assert.equal(off.data.types.find((row) => row.key === 'events').enabled, false);
    assert.equal((await pub('GET', '/content/events')).status, 404);
    assert.deepEqual((await pub('GET', '/content/events')).data, { message: 'Not found' });
    assert.equal((await pub('GET', `/content/events/${first.data.id}`)).status, 404);
    assert.deepEqual((await pub('GET', `/content/events/${first.data.id}`)).data, { message: 'Not found' });
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('testimonials require a featured review and the public payload is quote, author and role', async () => {
  const root = tempDir();
  const db = createShopDb(root);
  db.upsert('reviews', { id: 'rev-featured-01', status: 'approved', featured: true, name: 'Ada Nord', text: 'Clear from start to finish.' });
  db.upsert('reviews', { id: 'rev-plain-01', status: 'approved', featured: false, name: 'Bo Holm', text: 'It was fine.' });
  const cms = await bootCms({ dataPath: root, hubUrl: '' });
  try {
    const api = client(cms.base, await login(cms.base));
    const pub = client(cms.base);
    const values = { quote: 'They delivered the workshop on time.', author: 'Ada Nord', role: 'Guest' };
    const none = await api('POST', '/admin/content/testimonials', { values });
    assert.equal(none.status, 422);
    assert.equal(none.data.code, 'evidence_required');
    const plain = await api('POST', '/admin/content/testimonials', { values, evidence: { reviewId: 'rev-plain-01' } });
    assert.equal(plain.status, 422);
    assert.equal(plain.data.code, 'evidence_not_featured');
    const missingReview = await api('POST', '/admin/content/testimonials', { values, evidence: { reviewId: 'rev-missing-01' } });
    assert.equal(missingReview.status, 422);
    assert.equal(missingReview.data.code, 'evidence_not_featured');
    const saved = await api('POST', '/admin/content/testimonials', { values, evidence: { reviewId: 'rev-featured-01' } });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    assert.deepEqual(saved.data.evidence, { type: 'review', reviewId: 'rev-featured-01' });
    const list = await pub('GET', '/content/testimonials');
    assert.equal(list.status, 200);
    const expectedKeys = ['author', 'id', 'quote', 'role'];
    assert.deepEqual(Object.keys(list.data[0]).sort(), expectedKeys);
    const planted = { ...list.data[0], reviewId: 'rev-featured-01' };
    assert.throws(() => assert.deepEqual(Object.keys(planted).sort(), expectedKeys));
    const text = JSON.stringify(list.data);
    assert.equal(text.includes('rev-featured-01'), false);
    assert.equal(text.includes('evidence'), false);
    assert.equal(text.includes('Clear from start to finish'), false);
    assert.equal(list.data[0].quote, values.quote);
    assert.equal(list.data[0].author, values.author);
    assert.equal(list.data[0].role, values.role);
    const unchanged = await api('PUT', `/admin/content/testimonials/${saved.data.id}`, {
      values: { quote: 'Changed', author: 'Ada Nord', role: 'Guest' },
    });
    assert.equal(unchanged.status, 422);
    assert.equal(unchanged.data.code, 'evidence_required');
    assert.equal((await pub('GET', `/content/testimonials/${saved.data.id}`)).data.quote, values.quote);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the 201st entry of a type is refused and another type still accepts one', async () => {
  const root = tempDir();
  const cms = await bootCms({ dataPath: root, hubUrl: '' });
  try {
    const api = client(cms.base, await login(cms.base));
    mkdirSync(path.join(root, 'cms'), { recursive: true });
    const rows = Array.from({ length: 200 }, (_, index) => ({
      id: `faq-${index}`,
      values: { question: `Question ${index}`, answer: `Answer ${index}` },
      position: index,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }));
    writeFileSync(contentEntriesPath(root), JSON.stringify({ v: 1, entries: { faq: rows } }));
    const refused = await api('POST', '/admin/content/faq', { values: { question: 'One more', answer: 'No room' } });
    assert.equal(refused.status, 422);
    assert.equal(refused.data.code, 'limit');
    assert.equal((await api('GET', '/admin/content/faq')).data.length, 200);
    const other = await api('POST', '/admin/content/services', { values: { title: 'Still open' } });
    assert.equal(other.status, 201, JSON.stringify(other.data));
    assert.equal((await api('GET', '/admin/content/faq')).data.length, 200);
  } finally {
    await cms.close();
    rmSync(root, { recursive: true, force: true });
  }
});
