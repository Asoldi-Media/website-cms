import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { completeLines, createJsonlFile, jsonlLockPath } from '../server/jsonl-file.js';
import { createEventBus, eventsPath, parseEvents } from '../server/events.js';

const quiet = { warn() {}, log() {}, error() {} };
const CHILD = fileURLToPath(new URL('./_jsonl-slow-append-child.js', import.meta.url));
const DAY = 24 * 60 * 60 * 1000;

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-jsonl-'));
}

async function waitForFile(file, ms = 20_000) {
  const until = Date.now() + ms;
  while (!existsSync(file)) {
    if (Date.now() > until) throw new Error(`${file} never appeared`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

test('jsonl file: completeLines keeps whole lines; an append after a torn last line starts on a new line', () => {
  const root = tempData();
  try {
    assert.equal(completeLines('a\nb\npartial'), 'a\nb\n');
    assert.equal(completeLines('no newline yet'), '');
    const file = path.join(root, 'x.jsonl');
    const jsonl = createJsonlFile(file);
    jsonl.append('{"n":1}');
    appendFileSync(file, '{"n":2,"torn');
    jsonl.append('{"n":3}');
    const lines = readFileSync(file, 'utf8').split('\n');
    assert.deepEqual(lines, ['{"n":1}', '{"n":2,"torn', '{"n":3}', '']);
    assert.equal(existsSync(jsonlLockPath(file)), false, 'the append lock is released');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('events: an event emitted after a torn last line (a process killed mid-append) is kept', () => {
  const root = tempData();
  try {
    const bus = createEventBus({ dataPath: root, log: quiet, autoDispatch: false });
    bus.emit('stock.changed', { productId: 'p1' });
    appendFileSync(eventsPath(root), '{"id":"evt_torn","type":"order.p');
    bus.emit('stock.changed', { productId: 'p2' });
    const events = parseEvents(readFileSync(eventsPath(root), 'utf8'));
    assert.deepEqual(events.map((e) => e.data.productId), ['p1', 'p2']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('events: a slow append that is under way when the outbox is compacted is kept', async () => {
  const root = tempData();
  try {
    const clock = { now: Date.parse('2026-11-01T03:30:00Z') };
    const bus = createEventBus({ dataPath: root, clock: () => clock.now, log: quiet, autoDispatch: false });
    // 20 old events to drop and 5 recent ones to keep.
    clock.now -= 30 * DAY;
    for (let i = 0; i < 20; i += 1) bus.emit('stock.changed', { old: i });
    clock.now += 30 * DAY;
    for (let i = 0; i < 5; i += 1) bus.emit('stock.changed', { recent: i });
    const late = JSON.stringify({ id: 'evt_from_other_process', type: 'order.created', at: new Date(clock.now).toISOString(), data: { orderId: 'o-late' } });
    const ready = path.join(root, 'child-ready');
    // Another process is in the middle of an append (file open, line not written yet) when the compaction swaps the file.
    const child = spawn(process.execPath, [CHILD, eventsPath(root), late, '400', ready], { stdio: 'ignore' });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    await waitForFile(ready);
    const result = bus.compact();
    assert.equal(await exited, 0);
    assert.equal(result.dropped, 20);
    const ids = parseEvents(readFileSync(eventsPath(root), 'utf8')).map((e) => e.id);
    assert.equal(ids.length, 6, 'the 5 recent events and the line of the other process');
    assert.ok(ids.includes('evt_from_other_process'), 'the line written during the compaction is kept');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('feature block log: a slow append that is under way during the prune is kept', async () => {
  const { createFeatureBlocks, featureBlocksPath } = await import('../server/feature-routes.js');
  const root = tempData();
  try {
    const clock = { now: Date.parse('2026-10-01T10:00:00Z') };
    const blocks = createFeatureBlocks({ dataPath: root, clock: () => clock.now, log: quiet, flushDelayMs: 0 });
    for (let i = 0; i < 10; i += 1) blocks.record({ key: 'shop.discounts', route: `GET /old/${i}`, mode: 'log' });
    clock.now += 20 * DAY;
    blocks.record({ key: 'shop.discounts', route: 'GET /recent', mode: 'log' });
    const late = JSON.stringify({ at: new Date(clock.now).toISOString(), key: 'blog', route: 'GET /other-process', mode: 'log' });
    const ready = path.join(root, 'child-ready');
    const child = spawn(process.execPath, [CHILD, featureBlocksPath(root), late, '400', ready], { stdio: 'ignore' });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    await waitForFile(ready);
    const result = blocks.prune({ now: clock.now });
    assert.equal(await exited, 0);
    assert.equal(result.dropped, 10);
    const routes = readFileSync(featureBlocksPath(root), 'utf8').trim().split('\n').map((line) => JSON.parse(line).route);
    assert.deepEqual(routes, ['GET /recent', 'GET /other-process']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('jsonl file: a rewrite leaves a file that shrank since it was read as it is', () => {
  const root = tempData();
  try {
    const file = path.join(root, 'x.jsonl');
    const jsonl = createJsonlFile(file);
    for (let i = 0; i < 3; i += 1) jsonl.append(`{"n":${i}}`);
    const seen = jsonl.read();
    writeFileSync(file, '{"n":9}\n');
    assert.equal(jsonl.rewrite(seen, '{"n":2}\n'), false);
    assert.equal(readFileSync(file, 'utf8'), '{"n":9}\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
