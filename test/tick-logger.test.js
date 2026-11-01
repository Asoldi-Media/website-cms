import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTickLogger, tickLogPath, TICK_INTERVAL_MS } from '../server/tick-logger.js';
import { analyzeTickLog, parseTickLog } from '../scripts/tick-log-report.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/tick-log-report.mjs', import.meta.url));
const MINUTE = 60_000;

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-ticks-'));
}

const fakeProcess = (pid) => ({ pid, ppid: 1, execArgv: ['--max-old-space-size=512'], uptime: () => 42.4, memoryUsage: () => ({ rss: 50_000_000, heapUsed: 20_000_000 }) });

test('tick logger: one boot line per process, then a tick every 5 minutes on the fake clock', () => {
  const root = tempData();
  try {
    const clock = { now: Date.parse('2026-11-01T10:00:00Z') };
    let scheduled = null;
    const every = (fn, ms) => {
      scheduled = { fn, ms };
      return { unref() {} };
    };
    const probe = startTickLogger({ dataPath: root, clock: () => clock.now, every, proc: fakeProcess(4242), isWorker: false });
    assert.equal(probe.started, true);
    assert.equal(scheduled.ms, TICK_INTERVAL_MS);
    for (let i = 0; i < 3; i += 1) {
      clock.now += 5 * MINUTE;
      scheduled.fn();
    }
    assert.equal(startTickLogger({ dataPath: root, every, proc: fakeProcess(4242) }).started, false, 'a second router on the same folder adds no boot line');
    const rows = readFileSync(tickLogPath(root), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(rows[0], { kind: 'boot', at: '2026-11-01T10:00:00.000Z', pid: 4242, ppid: 1, execArgv: ['--max-old-space-size=512'], isWorker: false });
    assert.deepEqual(rows.slice(1).map((r) => [r.kind, r.at, r.uptime]), [
      ['tick', '2026-11-01T10:05:00.000Z', 42],
      ['tick', '2026-11-01T10:10:00.000Z', 42],
      ['tick', '2026-11-01T10:15:00.000Z', 42],
    ]);
    assert.deepEqual(rows[1].memory, { rss: 50_000_000, heapUsed: 20_000_000 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tick report: the longest gap and the most processes alive at once', () => {
  const at = (m) => new Date(Date.parse('2026-11-01T00:00:00Z') + m * MINUTE).toISOString();
  const lines = [
    { kind: 'boot', at: at(0), pid: 10, ppid: 1, execArgv: [], isWorker: false },
    { kind: 'tick', at: at(5), pid: 10, uptime: 300 },
    { kind: 'tick', at: at(10), pid: 10, uptime: 600 },
    // The host idles the app: nothing for 47 minutes, then a new process starts.
    { kind: 'boot', at: at(57), pid: 11, ppid: 1, execArgv: [], isWorker: true },
    { kind: 'boot', at: at(58), pid: 12, ppid: 1, execArgv: [], isWorker: true },
    { kind: 'tick', at: at(62), pid: 11, uptime: 300 },
    { kind: 'tick', at: at(63), pid: 12, uptime: 300 },
    { kind: 'tick', at: at(67), pid: 11, uptime: 600 },
  ];
  const text = `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`;
  const { rows, bad } = parseTickLog(text);
  assert.equal(bad, 1);
  const report = analyzeTickLog(rows);
  assert.deepEqual(report.longestGap, { minutes: 47, from: at(10), to: at(57) });
  assert.equal(report.maxSimultaneousPids, 2);
  assert.equal(report.boots, 3);
  assert.equal(report.pids.find((p) => p.pid === 12).isWorker, true);
  assert.equal(analyzeTickLog([]).longestGap, null);

  const root = tempData();
  try {
    const file = path.join(root, 'tick-log.jsonl');
    writeFileSync(file, text);
    const out = spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /Longest gap: 47 min/);
    assert.match(out.stdout, /Most processes at once: 2/);
    const json = JSON.parse(spawnSync(process.execPath, [SCRIPT, file, '--json'], { encoding: 'utf8' }).stdout);
    assert.equal(json.maxSimultaneousPids, 2);
    assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
