import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { emptyLedger, isPostDue } from '../server/local-blog.js';
import * as job from '../server/local-blog-job.js';

// Read through the module object, so a missing export fails only the test that calls it.
const { legacyBlogJobOff, readLedger, runLocalBlogOnce, startLocalBlogScheduler, writeLedger } = job;

const HUB = 'https://hub.example.invalid';
const SITE = 'site-switch-1';
const DEEPSEEK = 'https://api.deepseek.com/chat/completions';
const now = new Date('2026-10-01T12:00:00.000Z');
const configured = { LOCAL_BLOG_ENABLED: '1', LOCAL_BLOG_TOKEN: 'token-switch', DEEPSEEK_API_KEY: 'test-key' };
const brief = {
  blogEnabled: true,
  hasSubject: true,
  businessName: 'Vindu Demo',
  language: 'Norsk (Norge)',
  places: ['Eksempelby'],
  services: [{ name: 'Vindusvask', description: 'Vask av vinduer.' }],
  contactPath: '/kontakt',
  whatTheyDo: 'Vi vasker vinduer for folk som vil ha det gjort skikkelig.',
  hours: 'Man: 08–16',
};
const body = Array.from({ length: 640 }, (_, i) => (i % 20 === 0 ? 'vindusvask' : 'arbeid')).join(' ');
const draft = {
  title: 'Vindusvask når glassene skal skinne',
  topic: 'vindusvask',
  html: `<h2>Slik foregår jobben</h2><p>${body}</p><h2>Hva du kan forvente</h2><p>Vi kommer gjerne.</p>`,
};

/** Runs `fn` with a fresh temp data dir, removed afterwards. */
async function inTempDir(fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'asoldi-local-blog-switch-'));
  try {
    return await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const ledgerFile = (root) => path.join(root, 'cms', 'local-blog.json');

/** The env with LOCAL_BLOG_LEGACY_JOB set to `value`, or with the key absent when `value` is undefined. */
const withSwitch = (env, value) => (value === undefined ? { ...env } : { ...env, LOCAL_BLOG_LEGACY_JOB: value });

/** A store that records every property read on it and accepts createPost. */
function countingStore(touched) {
  const target = { createPost: (post) => ({ ok: true, post: { slug: `post-${post.title.length}` } }) };
  return new Proxy(target, {
    get(obj, prop) {
      touched.push(String(prop));
      return Reflect.get(obj, prop);
    },
  });
}

/** Counting fake for the hub brief and the model call. Every URL asked for goes into `calls`. */
function fakeFetch(calls) {
  return async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/api/hub/local-blog-brief')) return { ok: true, json: async () => brief };
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(draft) } }] }) };
  };
}

/** One run on the shared fixtures. `log` collects fetch URLs (`calls`) and store property reads (`touched`). */
function runIn(root, log, extra = {}) {
  return runLocalBlogOnce({
    store: countingStore(log.touched),
    dataPath: root,
    hubUrl: HUB,
    siteKey: SITE,
    env: configured,
    fetchImpl: fakeFetch(log.calls),
    now,
    ...extra,
  });
}

const freshLog = () => ({ calls: [], touched: [] });

test('legacyBlogJobOff is true only for off, 0, false and no in any case and with spaces', () => {
  for (const value of ['off', 'OFF', 'Off', ' off ', '\toff\n', '0', ' 0 ', 'false', 'FALSE', ' False', 'no', 'NO', ' No\t']) {
    assert.equal(legacyBlogJobOff({ LOCAL_BLOG_LEGACY_JOB: value }), true, `value ${JSON.stringify(value)}`);
  }
  for (const value of ['of', 'offf', 'none', 'nope', 'no way', 'fals', '00', 'o ff']) {
    assert.equal(legacyBlogJobOff({ LOCAL_BLOG_LEGACY_JOB: value }), false, `value ${JSON.stringify(value)}`);
  }
});

test('unset, empty and unknown values keep the job on', () => {
  assert.equal(legacyBlogJobOff({}), false);
  for (const value of [undefined, '', '   ', 'on', '1', 'true', 'maybe']) {
    assert.equal(legacyBlogJobOff({ LOCAL_BLOG_LEGACY_JOB: value }), false, `value ${JSON.stringify(value)}`);
  }
});

test('with the switch unset runOnce behaves as before', async () => {
  assert.equal(legacyBlogJobOff(configured), false);
  // The key absent and the key empty are both "unset"; both must publish the same way.
  const runs = [];
  for (const env of [configured, withSwitch(configured, '')]) {
    runs.push(await inTempDir(async (root) => {
      const log = freshLog();
      const result = await runIn(root, log, { env });
      return { result, calls: log.calls, posts: readLedger(root, now).posts.length };
    }));
  }
  assert.equal(runs[0].result.ok, true);
  assert.equal(runs[0].result.topic, 'vindusvask');
  assert.deepEqual(runs[0].calls, [`${HUB}/api/hub/local-blog-brief`, DEEPSEEK]);
  assert.equal(runs[0].posts, 1);
  assert.deepEqual(runs[1], runs[0]);
});

test('with the switch off runOnce skips with legacy-off before any fetch, store read or ledger write', async () => {
  for (const value of ['off', '0', 'False']) {
    await inTempDir(async (root) => {
      const log = freshLog();
      let asked = 0;
      const result = await runIn(root, log, {
        env: withSwitch(configured, value),
        featureOn: async () => { asked += 1; return true; },
        pullServes: () => { asked += 1; return false; },
      });
      assert.deepEqual(result, { ok: false, skipped: 'legacy-off' }, `value ${JSON.stringify(value)}`);
      assert.deepEqual(log, freshLog());
      assert.equal(asked, 0);
      assert.equal(existsSync(ledgerFile(root)), false);
      assert.equal(existsSync(path.join(root, 'cms')), false);
    });
  }
});

test('the switch is read on every call', async () => {
  const env = { ...configured };
  const first = await inTempDir((root) => runIn(root, freshLog(), { env }));
  assert.equal(first.ok, true);
  env.LOCAL_BLOG_LEGACY_JOB = 'off';
  const second = await inTempDir((root) => runIn(root, freshLog(), { env }));
  assert.deepEqual(second, { ok: false, skipped: 'legacy-off' });
  env.LOCAL_BLOG_LEGACY_JOB = '';
  const third = await inTempDir((root) => runIn(root, freshLog(), { env }));
  assert.equal(third.ok, true);
});

test('a plain object with a numeric or boolean off value turns the job off', () => {
  assert.equal(legacyBlogJobOff({ LOCAL_BLOG_LEGACY_JOB: 0 }), true);
  assert.equal(legacyBlogJobOff({ LOCAL_BLOG_LEGACY_JOB: false }), true);
  assert.equal(legacyBlogJobOff({ LOCAL_BLOG_LEGACY_JOB: null }), false);
});

test('the switch wins over LOCAL_BLOG_ENABLED and over a due ledger', async () => {
  assert.equal(isPostDue(emptyLedger(now), now), true);
  await inTempDir(async (root) => {
    writeLedger(root, emptyLedger(now));
    const before = readFileSync(ledgerFile(root), 'utf8');
    // The same setup with the switch unset publishes, so the skip below comes from the switch.
    const control = await inTempDir((dir) => runIn(dir, freshLog()));
    assert.equal(control.ok, true);
    const log = freshLog();
    const result = await runIn(root, log, { env: withSwitch(configured, 'off') });
    assert.deepEqual(result, { ok: false, skipped: 'legacy-off' });
    assert.deepEqual(log, freshLog());
    assert.equal(readFileSync(ledgerFile(root), 'utf8'), before);
  });
});

test('queue-pull still skips when the switch is unset and pullServes is true', async () => {
  assert.equal(legacyBlogJobOff(configured), false);
  await inTempDir(async (root) => {
    const log = freshLog();
    const result = await runIn(root, log, { pullServes: () => true });
    assert.deepEqual(result, { ok: false, skipped: 'queue-pull' });
    assert.deepEqual(log, freshLog());
    assert.equal(existsSync(ledgerFile(root)), false);
  });
});

test('startLocalBlogScheduler does not start with the switch off and does start without it', () => {
  const made = [];
  const realTimeout = globalThis.setTimeout;
  const realInterval = globalThis.setInterval;
  const fakeTimer = (kind) => (_fn, ms) => {
    made.push({ kind, ms });
    return { unref() {} };
  };
  globalThis.setTimeout = fakeTimer('timeout');
  globalThis.setInterval = fakeTimer('interval');
  try {
    const off = startLocalBlogScheduler({ env: withSwitch(configured, 'off'), siteKey: 'site-switch-off' });
    assert.deepEqual(off, { started: false, skipped: 'legacy-off' });
    assert.deepEqual(made, []);
    const on = startLocalBlogScheduler({ env: configured, siteKey: 'site-switch-on' });
    assert.deepEqual(on, { started: true });
    assert.deepEqual(made.map((timer) => timer.kind), ['timeout', 'interval']);
    assert.equal(made[1].ms, 6 * 60 * 60 * 1000);
  } finally {
    globalThis.setTimeout = realTimeout;
    globalThis.setInterval = realInterval;
  }
});

test('the switch does not change the other skip reasons when it is not off', async () => {
  const notDue = {
    month: '2026-10',
    posts: [{ topic: 'vindusvask', slug: 'post-0', createdAt: now.toISOString() }],
    lastSkip: null,
  };
  assert.equal(isPostDue(notDue, now), false);
  const cases = [
    { env: { LOCAL_BLOG_ENABLED: '0' }, expect: { ok: false, skipped: 'disabled' } },
    { featureOn: async () => false, expect: { ok: false, skipped: 'feature-off' } },
    { env: { LOCAL_BLOG_ENABLED: '1' }, featureOn: async () => true, expect: { ok: false, skipped: 'not-configured' } },
    { ledger: notDue, expect: { ok: true, skipped: 'not-due' } },
  ];
  for (const value of [undefined, 'on']) {
    for (const { ledger, expect, env = configured, ...extra } of cases) {
      await inTempDir(async (root) => {
        if (ledger) writeLedger(root, ledger);
        const log = freshLog();
        const result = await runIn(root, log, { ...extra, env: withSwitch(env, value) });
        assert.deepEqual(result, expect, `${expect.skipped} with switch ${JSON.stringify(value)}`);
        assert.equal(log.calls.length, 0);
      });
    }
  }
});
