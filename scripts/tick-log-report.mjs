#!/usr/bin/env node
/**
 * Report on a tick log written by server/tick-logger.js (a copy read off the canary site).
 *
 *   node scripts/tick-log-report.mjs <tick-log.jsonl> [--json]
 *
 * Prints the longest gap between two signs of life (any process: a boot or a tick), the most
 * processes alive at the same time (a process counts from its first line to its last; a boot
 * line starts a new process even when its pid was seen before), the process starts and each
 * process's span. Read-only.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Rows of a tick log (bad lines are counted, not fatal). */
export function parseTickLog(text) {
  const rows = [];
  let bad = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      const at = Date.parse(row?.at);
      if (!Number.isFinite(at) || !Number.isInteger(row?.pid)) throw new Error('row');
      rows.push({ ...row, atMs: at });
    } catch {
      bad += 1;
    }
  }
  rows.sort((a, b) => a.atMs - b.atMs);
  return { rows, bad };
}

function minutes(ms) {
  return Math.round((ms / 60000) * 10) / 10;
}

/**
 * One span per process: a boot line starts a new span for its pid (the host may give a later
 * process an earlier pid), and so does a tick whose uptime is lower than the last tick of that pid
 * (a restart whose boot line is missing). Ticks belong to the open span of their pid.
 */
function processSpans(rows) {
  const spans = [];
  const open = new Map();
  const start = (row) => {
    const span = { pid: row.pid, firstMs: row.atMs, lastMs: row.atMs, ticks: 0, boots: 0, isWorker: null, ppid: null, lastUptime: null };
    spans.push(span);
    open.set(row.pid, span);
    return span;
  };
  for (const row of rows) {
    let span = open.get(row.pid);
    if (row.kind === 'boot') {
      span = start(row);
      span.boots = 1;
      span.isWorker = row.isWorker === true;
      span.ppid = row.ppid ?? null;
      continue;
    }
    const uptime = Number.isFinite(row.uptime) ? row.uptime : null;
    if (!span || (uptime !== null && span.lastUptime !== null && uptime < span.lastUptime)) span = start(row);
    span.lastMs = row.atMs;
    if (row.kind === 'tick') span.ticks += 1;
    if (uptime !== null) span.lastUptime = uptime;
  }
  return spans;
}

/**
 * { longestGap: { minutes, from, to } | null, maxSimultaneousPids, at, boots, processes,
 *   pids: [{ pid, ppid, first, last, ticks, isWorker }] (one row per process span), from, to, lines }
 */
export function analyzeTickLog(rows) {
  let longestGap = null;
  for (let i = 1; i < rows.length; i += 1) {
    const gap = rows[i].atMs - rows[i - 1].atMs;
    if (!longestGap || gap > longestGap.ms) longestGap = { ms: gap, from: rows[i - 1].at, to: rows[i].at };
  }
  const spans = processSpans(rows);
  // Sweep: +1 at a span's first line, -1 at its last. At the same moment an end comes before a
  // start, so a process that stops when the next one starts is not counted twice; a span of one
  // line ends just after it, so it still counts at its own moment.
  const edges = [];
  for (const span of spans) {
    edges.push({ at: span.firstMs, delta: 1 });
    edges.push({ at: span.lastMs > span.firstMs ? span.lastMs : span.firstMs + 0.5, delta: -1 });
  }
  edges.sort((a, b) => a.at - b.at || a.delta - b.delta);
  let alive = 0;
  let maxSimultaneousPids = 0;
  let at = null;
  for (const edge of edges) {
    alive += edge.delta;
    if (alive > maxSimultaneousPids) {
      maxSimultaneousPids = alive;
      at = new Date(edge.at).toISOString();
    }
  }
  return {
    lines: rows.length,
    from: rows[0]?.at || null,
    to: rows.at(-1)?.at || null,
    longestGap: longestGap ? { minutes: minutes(longestGap.ms), from: longestGap.from, to: longestGap.to } : null,
    maxSimultaneousPids,
    at,
    boots: rows.filter((r) => r.kind === 'boot').length,
    processes: spans.length,
    pids: spans.map((s) => ({ pid: s.pid, ppid: s.ppid, first: new Date(s.firstMs).toISOString(), last: new Date(s.lastMs).toISOString(), ticks: s.ticks, isWorker: s.isWorker })),
  };
}

function main(argv) {
  const file = argv.find((a) => !a.startsWith('--'));
  if (!file) throw new Error('Usage: node scripts/tick-log-report.mjs <tick-log.jsonl> [--json]');
  const { rows, bad } = parseTickLog(readFileSync(path.resolve(file), 'utf8'));
  const report = { ...analyzeTickLog(rows), badLines: bad };
  if (argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  console.log(`Lines: ${report.lines} (${report.badLines} unreadable), ${report.from || '-'} to ${report.to || '-'}`);
  console.log(`Longest gap: ${report.longestGap ? `${report.longestGap.minutes} min (${report.longestGap.from} to ${report.longestGap.to})` : 'none (fewer than 2 lines)'}`);
  console.log(`Most processes at once: ${report.maxSimultaneousPids}${report.at ? ` (at ${report.at})` : ''}`);
  console.log(`Process starts: ${report.boots} (processes seen: ${report.processes})`);
  for (const p of report.pids) console.log(`  pid ${p.pid}${p.ppid != null ? ` (parent ${p.ppid})` : ''}${p.isWorker ? ' worker' : ''}: ${p.first} to ${p.last}, ${p.ticks} ticks`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(error?.message || error);
    process.exit(2);
  }
}
