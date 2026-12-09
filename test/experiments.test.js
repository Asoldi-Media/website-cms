import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assignVariant, createExperimentStore, normalizeExperiment } from '../server/experiments.js';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'cms-experiments-'));
  mkdirSync(join(root, 'cms'), { recursive: true });
  let now = Date.parse('2026-06-01T12:00:00.000Z');
  const emitted = [];
  const events = {
    emit(type, data) {
      emitted.push({ type, data });
    },
  };
  const store = createExperimentStore({ dataPath: root, clock: () => now, events });
  return {
    root,
    store,
    emitted,
    file: join(root, 'cms', 'experiments.json'),
    setNow(ms) { now = ms; },
    cleanup() { rmSync(root, { recursive: true, force: true }); },
  };
}

function twoWays(extra = {}) {
  return {
    name: 'Headline',
    variants: [
      { id: 'calm', label: 'See the work', weight: 1 },
      { id: 'bold', label: 'Ask us', weight: 1 },
    ],
    goal: { type: 'click', key: 'headline' },
    ...extra,
  };
}

test('normalizeExperiment clamps variants, weights and name', () => {
  const raw = {
    id: 'headline',
    name: `  ${'H'.repeat(90)}  `,
    status: 'nope',
    note: 'drop this',
    variants: [
      { id: 'calm', label: 'See the work', weight: 0, color: 'red' },
      { id: 'bold', label: 'Ask us', weight: 2.2 },
      { id: 'loud', label: 'Call now', weight: '3' },
      { id: 'soft', label: 'Read more', weight: -4 },
      { id: 'extra', label: 'Fifth', weight: 9 },
      null,
    ],
    goal: { type: 'view', key: 'headline', secret: 'no' },
    startedAt: '2026-06-01T12:00:00.000Z',
    finishedAt: '2026-06-02T12:00:00.000Z',
    winnerId: 'calm',
  };
  const out = normalizeExperiment(raw);
  assert.equal(out.name, 'H'.repeat(80));
  assert.equal(out.status, 'draft');
  assert.deepEqual(out.variants.map((variant) => variant.id), ['calm', 'bold', 'loud', 'soft']);
  assert.deepEqual(out.variants.map((variant) => variant.weight), [1, 2, 3, 1]);
  assert.equal(out.variants[0].color, undefined);
  assert.deepEqual(out.goal, { type: 'view', key: 'headline' });
  assert.equal(out.note, undefined);
  assert.equal(out.startedAt, null);
  assert.equal(out.finishedAt, null);
  assert.equal(out.winnerId, null);
  assert.equal(normalizeExperiment(null), null);
  assert.equal(normalizeExperiment(['headline']), null);

  const heavy = normalizeExperiment({
    id: 'weights',
    name: 'Weights',
    variants: [
      { id: 'a', label: 'A', weight: 2.6 },
      { id: 'b', label: 'B', weight: '0' },
    ],
  });
  assert.equal(heavy.variants[0].weight, 3);
  assert.equal(heavy.variants[1].weight, 1);
});

test('only a draft can be edited and a start needs two valid variants', async () => {
  const { store, file, cleanup } = setup();
  try {
    const blank = await store.create({ name: 'Empty', variants: [null, 'nope'], goal: { type: 'click', key: 'empty' } });
    assert.equal(blank.ok, true);
    const blocked = await store.start(blank.experiment.id);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'invalid-variants');
    assert.equal(store.get(blank.experiment.id).status, 'draft');

    const made = await store.create(twoWays({ id: 'headline', note: 'not stored' }));
    assert.equal(made.ok, true);
    assert.equal(made.experiment.note, undefined);
    const disk = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(disk.experiments.some((row) => Object.hasOwn(row, 'note')), false);

    const renamed = await store.update('headline', { name: 'Harbor headline' });
    assert.equal(renamed.ok, true);
    assert.equal(store.get('headline').name, 'Harbor headline');
    assert.deepEqual(store.get('headline').variants.map((variant) => variant.id), ['calm', 'bold']);

    const cut = await store.update('headline', {
      variants: [{ id: 'calm', label: 'See the work', weight: 1 }],
    });
    assert.equal(cut.ok, true);
    const tooFew = await store.start('headline');
    assert.equal(tooFew.ok, false);
    assert.equal(tooFew.code, 'invalid-variants');
    assert.equal(store.get('headline').status, 'draft');

    const restored = await store.update('headline', { variants: twoWays().variants });
    assert.equal(restored.ok, true);
    const running = await store.start('headline');
    assert.equal(running.ok, true);
    assert.equal(running.experiment.status, 'running');
    assert.equal(running.experiment.startedAt, '2026-06-01T12:00:00.000Z');

    const edited = await store.update('headline', { name: 'Changed after start' });
    assert.equal(edited.ok, false);
    assert.equal(edited.code, 'not-draft');
    assert.equal(store.get('headline').name, 'Harbor headline');
    assert.equal((await store.start('headline')).code, 'not-draft');
    assert.equal((await store.update('missing', { name: 'Nope' })).code, 'not-found');
  } finally {
    cleanup();
  }
});

test('assignVariant is stable per visitor and follows the weights within a margin over 1000 keys', async () => {
  const { store, file, cleanup } = setup();
  try {
    const made = await store.create(twoWays({
      id: 'headline',
      variants: [
        { id: 'calm', label: 'See the work', weight: 1 },
        { id: 'bold', label: 'Ask us', weight: 3 },
      ],
    }));
    assert.equal(made.ok, true);
    const experiment = store.get('headline');
    const counts = { calm: 0, bold: 0 };
    for (let i = 0; i < 1000; i += 1) {
      const key = `guest-${i}`;
      const first = assignVariant(experiment, key);
      assert.equal(assignVariant(experiment, key), first);
      assert.equal(store.assignVariant(experiment, key), first);
      assert.ok(first === 'calm' || first === 'bold');
      counts[first] += 1;
    }
    // 8 percentage points: a flat split or an always-first pick cannot pass, a real hash does.
    assert.ok(Math.abs(counts.calm - 250) <= 80, JSON.stringify(counts));
    assert.ok(Math.abs(counts.bold - 750) <= 80, JSON.stringify(counts));

    const other = { ...experiment, id: 'other-headline' };
    let collided = 0;
    for (let i = 0; i < 32; i += 1) {
      if (assignVariant(experiment, `guest-${i}`) === assignVariant(other, `guest-${i}`)) collided += 1;
    }
    assert.ok(collided < 32);

    const saved = readFileSync(file, 'utf8');
    assert.equal(saved.includes('guest-'), false);
    assert.equal(assignVariant(experiment, ''), assignVariant(experiment, ''));
  } finally {
    cleanup();
  }
});

test('record and results count views and goals per variant', async () => {
  const { store, cleanup } = setup();
  try {
    const made = await store.create(twoWays({ id: 'headline' }));
    const id = made.experiment.id;
    assert.equal((await store.record(id, 'calm', 'view')).code, 'not-running');
    assert.equal(store.results(id).variants[0].views, 0);

    await store.start(id);
    assert.equal((await store.record(id, 'calm', 'view')).ok, true);
    assert.equal((await store.record(id, 'calm', 'view')).ok, true);
    assert.equal((await store.record(id, 'calm', 'goal')).ok, true);
    assert.equal((await store.record(id, 'bold', 'view')).ok, true);
    assert.equal((await store.record(id, 'calm', 'click')).code, 'bad-kind');
    assert.equal((await store.record(id, 'missing', 'view')).code, 'unknown-variant');

    const before = store.results(id);
    await Promise.all(Array.from({ length: 20 }, () => store.record(id, 'bold', 'goal')));
    const after = store.results(id);
    const calm = after.variants.find((variant) => variant.id === 'calm');
    const bold = after.variants.find((variant) => variant.id === 'bold');
    assert.deepEqual({ views: calm.views, goals: calm.goals, rate: calm.rate }, { views: 2, goals: 1, rate: 0.5 });
    assert.equal(bold.views, 1);
    assert.equal(bold.goals, 20);
    assert.equal(bold.rate, 20);
    assert.equal(before.variants.find((variant) => variant.id === 'bold').goals, 0);
    assert.equal(store.results('missing'), null);
  } finally {
    cleanup();
  }
});

test('finish emits experiment.finished once and rejects an unknown winner', async () => {
  const { store, emitted, setNow, cleanup } = setup();
  try {
    await store.create(twoWays({ id: 'headline' }));
    await store.start('headline');
    const rejected = await store.finish('headline', 'nobody');
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'unknown-winner');
    assert.equal(store.get('headline').status, 'running');
    assert.equal(store.get('headline').winnerId, null);
    assert.equal(emitted.length, 0);

    setNow(Date.parse('2026-06-08T12:00:00.000Z'));
    const [first, second] = await Promise.all([
      store.finish('headline', 'bold'),
      store.finish('headline', 'calm'),
    ]);
    const ok = [first, second].filter((result) => result.ok);
    assert.equal(ok.length, 1);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].type, 'experiment.finished');
    assert.equal(emitted[0].data.experimentId, 'headline');
    assert.ok(emitted[0].data.winnerId === 'bold' || emitted[0].data.winnerId === 'calm');
    assert.equal(store.get('headline').status, 'finished');
    assert.equal(store.get('headline').winnerId, emitted[0].data.winnerId);
    assert.equal(store.get('headline').finishedAt, '2026-06-08T12:00:00.000Z');
    assert.equal(store.get('headline').startedAt, '2026-06-01T12:00:00.000Z');

    const again = await store.finish('headline', store.get('headline').winnerId);
    assert.equal(again.ok, false);
    assert.equal(emitted.length, 1);
    assert.equal((await store.record('headline', 'calm', 'view')).code, 'not-running');
    assert.equal(JSON.stringify(emitted).includes('guest-'), false);
  } finally {
    cleanup();
  }
});

test('a corrupt store file reads as empty', async () => {
  const { store, file, cleanup } = setup();
  try {
    assert.deepEqual(store.list(), []);
    assert.equal(store.get('headline'), null);
    assert.equal(store.results('headline'), null);

    writeFileSync(file, '{', 'utf8');
    assert.doesNotThrow(() => store.list());
    assert.deepEqual(store.list(), []);
    assert.equal(store.get('headline'), null);
    assert.equal(store.results('headline'), null);
    assert.equal((await store.record('headline', 'calm', 'view')).ok, false);
    assert.equal((await store.finish('headline', 'calm')).ok, false);

    writeFileSync(file, '"nope"', 'utf8');
    assert.deepEqual(store.list(), []);
    const made = await store.create(twoWays({ id: 'headline' }));
    assert.equal(made.ok, true);
    assert.equal(store.list().length, 1);
    assert.equal(store.get('headline').name, 'Headline');
  } finally {
    cleanup();
  }
});
