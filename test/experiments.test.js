import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFileLock } from '../server/file-lock.js';
import { assignVariant, createExperimentStore, normalizeExperiment } from '../server/experiments.js';

const experimentsModule = fileURLToPath(new URL('../server/experiments.js', import.meta.url));

function setup(bus) {
  const root = mkdtempSync(join(tmpdir(), 'cms-experiments-'));
  mkdirSync(join(root, 'cms'), { recursive: true });
  let now = Date.parse('2026-06-01T12:00:00.000Z');
  const emitted = [];
  const events = bus || {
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
    const reweighted = await store.update('headline', {
      variants: [
        { id: 'calm', label: 'See the work', weight: 4 },
        { id: 'bold', label: 'Ask us', weight: 1 },
      ],
    });
    assert.equal(reweighted.ok, false);
    assert.equal(reweighted.code, 'not-draft');
    assert.equal(store.get('headline').variants.find((variant) => variant.id === 'calm').weight, 1);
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
    await Promise.all(Array.from({ length: 8 }, () => store.record(id, 'bold', 'view')));
    await Promise.all(Array.from({ length: 4 }, () => store.record(id, 'bold', 'goal')));
    const after = store.results(id);
    const calm = after.variants.find((variant) => variant.id === 'calm');
    const bold = after.variants.find((variant) => variant.id === 'bold');
    assert.deepEqual({ views: calm.views, goals: calm.goals, rate: calm.rate }, { views: 2, goals: 1, rate: 0.5 });
    assert.equal(bold.views, 9);
    assert.equal(bold.goals, 4);
    assert.equal(bold.rate, 4 / 9);
    assert.ok(bold.rate < 1);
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

function runningPair(id, variants) {
  return {
    id,
    name: 'Names',
    status: 'running',
    variants,
    goal: { type: 'click', key: 'names' },
    startedAt: '2026-06-01T12:00:00.000Z',
    finishedAt: null,
    winnerId: null,
  };
}

test('a variant named toString counts views and goals and round-trips through the file', async () => {
  const { store, root, file, cleanup } = setup();
  try {
    writeFileSync(file, JSON.stringify({
      experiments: [runningPair('names', [
        { id: 'toString', label: 'Plain', weight: 1 },
        { id: 'valueOf', label: 'Other', weight: 1 },
      ])],
      counts: {},
    }), 'utf8');
    assert.equal((await store.record('names', 'toString', 'view')).ok, true);
    assert.equal((await store.record('names', 'toString', 'view')).ok, true);
    assert.equal((await store.record('names', 'toString', 'goal')).ok, true);
    assert.equal((await store.record('names', 'valueOf', 'view')).ok, true);

    const disk = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(disk.counts.names['toString'], { view: 2, goal: 1 });
    assert.deepEqual(disk.counts.names['valueOf'], { view: 1, goal: 0 });
    const again = createExperimentStore({ dataPath: root });
    assert.deepEqual(again.get('names').variants.map((variant) => variant.id), ['toString', 'valueOf']);
    const row = again.results('names').variants.find((variant) => variant.id === 'toString');
    const other = again.results('names').variants.find((variant) => variant.id === 'valueOf');
    assert.deepEqual({ views: row.views, goals: row.goals, rate: row.rate }, { views: 2, goals: 1, rate: 0.5 });
    assert.deepEqual({ views: other.views, goals: other.goals }, { views: 1, goals: 0 });
  } finally {
    cleanup();
  }
});

test('prototype property names are rejected as ids on create', async () => {
  const { store, cleanup } = setup();
  try {
    const banned = [...Object.getOwnPropertyNames(Object.prototype), 'prototype'];
    for (const name of banned) {
      const made = await store.create({
        name: 'Bad',
        id: `row-${banned.indexOf(name)}`,
        variants: [
          { id: name, label: 'A', weight: 1 },
          { id: 'other', label: 'B', weight: 1 },
        ],
        goal: { type: 'click', key: 'bad' },
      });
      assert.equal(made.ok, false, name);
      assert.equal(made.code, 'invalid', name);
    }
    for (const name of ['constructor', 'toString', 'prototype', '__proto__']) {
      const made = await store.create(twoWays({ id: name }));
      assert.equal(made.ok, false, name);
      assert.equal(made.code, 'invalid', name);
    }
    const draft = await store.create(twoWays({ id: 'headline' }));
    assert.equal(draft.ok, true);
    const renamed = await store.update('headline', {
      variants: [
        { id: 'hasOwnProperty', label: 'A', weight: 1 },
        { id: 'bold', label: 'B', weight: 1 },
      ],
    });
    assert.equal(renamed.ok, false);
    assert.deepEqual(store.get('headline').variants.map((variant) => variant.id), ['calm', 'bold']);
    assert.equal(store.list().length, 1);
  } finally {
    cleanup();
  }
});

test('a goal with no view left is refused and the rate stays at or below 1', async () => {
  const { store, file, cleanup } = setup();
  try {
    writeFileSync(file, JSON.stringify({
      experiments: [runningPair('headline', [
        { id: 'calm', label: 'See the work', weight: 1 },
        { id: 'bold', label: 'Ask us', weight: 1 },
      ])],
      counts: {
        headline: {
          calm: { view: 0, goal: 4 },
          bold: { view: 2, goal: 9 },
          spare: { view: 7, goal: 7 },
        },
      },
    }), 'utf8');
    const loaded = store.results('headline');
    const loadedBold = loaded.variants.find((variant) => variant.id === 'bold');
    const loadedCalm = loaded.variants.find((variant) => variant.id === 'calm');
    assert.equal(loaded.variants.length, 2);
    assert.deepEqual({ views: loadedBold.views, goals: loadedBold.goals, rate: loadedBold.rate }, { views: 2, goals: 2, rate: 1 });
    assert.deepEqual({ views: loadedCalm.views, goals: loadedCalm.goals, rate: loadedCalm.rate }, { views: 0, goals: 0, rate: 0 });
    assert.ok(loaded.variants.every((variant) => variant.goals <= variant.views && variant.rate <= 1));

    const early = await store.record('headline', 'calm', 'goal');
    assert.equal(early.ok, false);
    assert.equal(early.reason, 'no-exposure');
    assert.equal(store.results('headline').variants.find((variant) => variant.id === 'calm').goals, 0);

    assert.equal((await store.record('headline', 'bold', 'view')).ok, true);
    for (let i = 0; i < 3; i += 1) assert.equal((await store.record('headline', 'calm', 'view')).ok, true);
    for (let i = 0; i < 3; i += 1) assert.equal((await store.record('headline', 'calm', 'goal')).ok, true);
    const over = await store.record('headline', 'calm', 'goal');
    assert.equal(over.ok, false);
    assert.equal(over.reason, 'no-exposure');

    const after = store.results('headline');
    const calm = after.variants.find((variant) => variant.id === 'calm');
    const bold = after.variants.find((variant) => variant.id === 'bold');
    assert.deepEqual({ views: calm.views, goals: calm.goals, rate: calm.rate }, { views: 3, goals: 3, rate: 1 });
    assert.equal(bold.views, 3);
    assert.equal(bold.goals, 2);
    assert.ok(after.variants.every((variant) => variant.goals <= variant.views && variant.rate <= 1));

    const disk = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(Object.keys(disk.counts.headline).sort(), ['bold', 'calm']);
    assert.equal(disk.counts.headline.bold.goal <= disk.counts.headline.bold.view, true);
    assert.equal(disk.counts.headline.calm.goal <= disk.counts.headline.calm.view, true);
  } finally {
    cleanup();
  }
});

test('a throwing event bus still finishes the experiment', async () => {
  const { store, file, cleanup } = setup({
    emit() {
      throw new Error('bus down');
    },
  });
  try {
    await store.create(twoWays({ id: 'headline' }));
    await store.start('headline');
    const done = await store.finish('headline', 'bold');
    assert.equal(done.ok, true);
    assert.equal(done.experiment.status, 'finished');
    assert.equal(done.experiment.winnerId, 'bold');
    assert.equal(store.get('headline').status, 'finished');
    assert.equal(store.get('headline').winnerId, 'bold');
    const again = await store.finish('headline', 'bold');
    assert.equal(again.ok, false);
    assert.equal(again.code, 'not-running');
    assert.equal(existsSync(`${file}.lock`), false);
  } finally {
    cleanup();
  }
});

test('a weight that is not a finite number is refused on create and on update', async () => {
  const { store, cleanup } = setup();
  try {
    const made = await store.create(twoWays({ id: 'keep' }));
    assert.equal(made.ok, true);
    const before = store.get('keep');
    const badWeights = ['abc', NaN, Infinity, '1e400', {}];
    for (const weight of badWeights) {
      const created = await store.create({
        id: 'refused',
        name: 'Refused',
        variants: [{ id: 'only', label: 'Only', weight }],
        goal: { type: 'click', key: 'only' },
      });
      assert.equal(created.ok, false);
      assert.equal(created.code, 'invalid');
      assert.equal(store.get('refused'), null);
      const updated = await store.update('keep', {
        variants: [{ id: 'only', label: 'Only', weight }],
      });
      assert.equal(updated.ok, false);
      assert.equal(updated.code, 'invalid');
      assert.deepEqual(store.get('keep'), before);
    }
    const accepted = [['blank', null], ['empty', ''], ['zero', 0]];
    for (const [id, weight] of accepted) {
      const created = await store.create({
        id,
        name: 'Unset',
        variants: [{ id: 'only', label: 'Only', weight }],
        goal: { type: 'click', key: 'only' },
      });
      assert.equal(created.ok, true);
      assert.equal(created.experiment.variants[0].weight, 1);
      assert.equal(store.get(id).variants[0].weight, 1);
    }
  } finally {
    cleanup();
  }
});

test('an explicit undefined weight is read as no weight on create and on update', async () => {
  const { store, cleanup } = setup();
  try {
    const created = await store.create({
      name: 'Open',
      variants: [
        { id: 'only', label: 'Only', weight: undefined },
        { id: 'other', label: 'Other' },
      ],
      goal: { type: 'click', key: 'only' },
    });
    assert.equal(created.ok, true);
    assert.deepEqual(created.experiment.variants.map((variant) => variant.weight), [1, 1]);
    assert.deepEqual(store.get(created.experiment.id).variants.map((variant) => variant.weight), [1, 1]);

    const draft = await store.create(twoWays({ id: 'draft' }));
    assert.equal(draft.ok, true);
    const updated = await store.update('draft', {
      variants: [
        { id: 'only', label: 'Only', weight: undefined },
        { id: 'other', label: 'Other' },
      ],
    });
    assert.equal(updated.ok, true);
    assert.deepEqual(updated.experiment.variants.map((variant) => variant.weight), [1, 1]);
    assert.deepEqual(store.get('draft').variants.map((variant) => variant.weight), [1, 1]);
  } finally {
    cleanup();
  }
});

test('an undefined weight beside a refused weight still refuses the experiment', async () => {
  const { store, cleanup } = setup();
  try {
    const made = await store.create(twoWays({ id: 'keep' }));
    assert.equal(made.ok, true);
    const before = store.get('keep');
    const variants = [
      { id: 'only', label: 'Only', weight: undefined },
      { id: 'other', label: 'Other', weight: 'abc' },
    ];
    const created = await store.create({
      id: 'refused',
      name: 'Refused',
      variants,
      goal: { type: 'click', key: 'only' },
    });
    assert.equal(created.ok, false);
    assert.equal(created.code, 'invalid');
    assert.equal(store.get('refused'), null);
    const updated = await store.update('keep', { variants });
    assert.equal(updated.ok, false);
    assert.equal(updated.code, 'invalid');
    assert.deepEqual(store.get('keep'), before);
  } finally {
    cleanup();
  }
});

test('a finish listener that rejects does not raise an unhandled rejection', async () => {
  const { store, cleanup } = setup({
    emit() {
      return Promise.reject(new Error('x'));
    },
  });
  let fired = false;
  const probe = () => { fired = true; };
  process.once('unhandledRejection', probe);
  try {
    await store.create(twoWays({ id: 'headline' }));
    await store.start('headline');
    const done = await store.finish('headline', 'bold');
    assert.equal(done.ok, true);
    assert.equal(done.experiment.winnerId, 'bold');
    assert.equal(store.get('headline').status, 'finished');
    assert.equal(store.get('headline').winnerId, 'bold');
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.equal(fired, false);
  } finally {
    process.removeListener('unhandledRejection', probe);
    cleanup();
  }
});

test('start needs a name and a goal, a weight above one million is refused, and the list stops at 200', async () => {
  const { store, file, cleanup } = setup();
  try {
    const nameless = await store.create({
      name: '   ',
      variants: twoWays().variants,
      goal: { type: 'click', key: 'go' },
    });
    assert.equal(nameless.ok, true);
    assert.equal(nameless.experiment.name, '');
    const noName = await store.start(nameless.experiment.id);
    assert.equal(noName.ok, false);
    assert.equal(noName.reason, 'name');
    assert.equal(store.get(nameless.experiment.id).status, 'draft');

    const goalless = await store.create({
      name: 'Named',
      variants: twoWays().variants,
      goal: null,
    });
    assert.equal(goalless.ok, true);
    assert.equal(goalless.experiment.goal, null);
    const noGoal = await store.start(goalless.experiment.id);
    assert.equal(noGoal.ok, false);
    assert.equal(noGoal.reason, 'goal');
    assert.equal(store.get(goalless.experiment.id).status, 'draft');

    const over = normalizeExperiment({
      id: 'weights',
      name: 'Weights',
      variants: [
        { id: 'a', label: 'A', weight: 1_000_001 },
        { id: 'b', label: 'B', weight: 1 },
      ],
    });
    assert.equal(over.variants[0].weight, 1_000_000);
    const huge = await store.create(twoWays({
      id: 'huge',
      variants: [
        { id: 'calm', label: 'See the work', weight: 1_000_001 },
        { id: 'bold', label: 'Ask us', weight: 1 },
      ],
    }));
    assert.equal(huge.ok, false);
    assert.equal(huge.code, 'invalid');
    assert.equal(store.get('huge'), null);
    const top = await store.create(twoWays({
      id: 'top',
      variants: [
        { id: 'calm', label: 'See the work', weight: 1_000_000 },
        { id: 'bold', label: 'Ask us', weight: 2 },
      ],
    }));
    assert.equal(top.ok, true);
    assert.equal(top.experiment.variants[0].weight, 1_000_000);
    const bumped = await store.update('top', {
      variants: [
        { id: 'calm', label: 'See the work', weight: 2_000_000 },
        { id: 'bold', label: 'Ask us', weight: 2 },
      ],
    });
    assert.equal(bumped.ok, false);
    assert.equal(store.get('top').variants[0].weight, 1_000_000);

    const seeded = Array.from({ length: 199 }, (_, index) => ({
      id: `e${index}`,
      name: `Case ${index}`,
      status: 'draft',
      variants: [
        { id: 'a', label: 'A', weight: 1 },
        { id: 'b', label: 'B', weight: 1 },
      ],
      goal: { type: 'click', key: 'case' },
      startedAt: null,
      finishedAt: null,
      winnerId: null,
    }));
    writeFileSync(file, JSON.stringify({ experiments: seeded, counts: {} }), 'utf8');
    assert.equal(store.list().length, 199);
    const last = await store.create(twoWays({ id: 'last' }));
    assert.equal(last.ok, true);
    const extra = await store.create(twoWays({ id: 'extra' }));
    assert.equal(extra.ok, false);
    assert.equal(extra.code, 'limit');
    assert.equal(store.list().length, 200);
    assert.equal(store.get('extra'), null);
  } finally {
    cleanup();
  }
});

function recordInProcess(root, times) {
  const script = `
    import { createExperimentStore } from ${JSON.stringify(experimentsModule)};
    const store = createExperimentStore({ dataPath: process.argv[1] });
    const times = Number(process.argv[2]);
    for (let i = 0; i < times; i += 1) {
      const result = await store.record('headline', 'calm', 'view');
      if (!result.ok) throw new Error(result.code || 'record failed');
    }
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, root, String(times)], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const errors = [];
  child.stderr.on('data', (chunk) => errors.push(chunk));
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(Buffer.concat(errors).toString() || `recorder exited ${code}`));
    });
  });
  return { child, done };
}

test('two stores recording one file add every view', { timeout: 20_000 }, async () => {
  const { store, root, file, cleanup } = setup();
  const children = [];
  try {
    await store.create(twoWays({ id: 'headline' }));
    await store.start('headline');
    const times = 20;
    const first = recordInProcess(root, times);
    const second = recordInProcess(root, times);
    children.push(first.child, second.child);
    await Promise.all([first.done, second.done]);
    const views = store.results('headline').variants.find((variant) => variant.id === 'calm').views;
    assert.equal(views, times * 2);
    assert.equal(existsSync(`${file}.lock`), false);
  } finally {
    for (const child of children) {
      if (child.exitCode === null) child.kill();
    }
    cleanup();
  }
});

test('a record does not write while the file lock is held', async () => {
  const { store, root, file, cleanup } = setup();
  try {
    await store.create(twoWays({ id: 'headline' }));
    await store.start('headline');
    const held = createFileLock(`${file}.lock`);
    assert.equal(held.tryAcquire(), true);
    try {
      const other = createExperimentStore({ dataPath: root, lockWaitMs: 0 });
      const blocked = await other.record('headline', 'calm', 'view');
      assert.equal(blocked.ok, false);
      assert.equal(blocked.code, 'busy');
      assert.equal(store.results('headline').variants.find((variant) => variant.id === 'calm').views, 0);
    } finally {
      held.release();
    }
    assert.equal((await store.record('headline', 'calm', 'view')).ok, true);
    assert.equal(store.results('headline').variants.find((variant) => variant.id === 'calm').views, 1);
  } finally {
    cleanup();
  }
});
