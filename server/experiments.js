/**
 * Split tests stored in {dataPath}/cms/experiments.json.
 *
 * A test is a draft, then running, then finished. Only a draft can be edited.
 * Starting needs a non-empty name, a goal and two to four variants. Finishing
 * with one of those variant ids emits `experiment.finished` once through the
 * injected event bus. The bus runs after the save; if it throws, or returns a
 * promise that rejects, the finish still succeeds, because the result is
 * already on disk.
 * Views and goals are counts per variant while it is running. Rate is goals
 * divided by views and is never above 1: a goal is refused when that variant
 * has no view left to match ({ ok: false, reason: 'no-exposure' }). The caller
 * records one view per visitor, and only then that visitor's goals. This module
 * stores no visitor id, so it cannot drop a second view from the same visitor.
 * A visitor key is used only to pick a variant and is never written. A missing
 * or unreadable file is an empty list. Create refuses a 201st test.
 * Ids that are properties of Object.prototype, plus prototype, are refused when
 * a test is created or updated. Count tables have no prototype, so a file that
 * already uses such an id still adds up.
 * Each change holds experiments.json.lock beside the file so two processes
 * cannot lose a count, and releases it when the change returns.
 *
 * Changes return { ok: true, experiment } or { ok: false, code }.
 * Codes: invalid, duplicate, not-found, not-draft, invalid-variants,
 * not-running, unknown-winner, bad-kind, unknown-variant, no-exposure, limit, busy.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withPathLock, writeJsonAtomic } from './atomic-write.js';
import { acquireWaiting, createFileLock } from './file-lock.js';

const NAME_MAX = 80;
const TEXT_MAX = 200;
const VARIANT_MAX = 4;
const VARIANT_MIN = 2;
const EXPERIMENT_MAX = 200;
const LOCK_WAIT_MS = 3000;
// One weight stops at one million so four of them still sum exactly.
// A larger total biases the 48-bit assignment hash.
const WEIGHT_MAX = 1_000_000;
const STATUSES = new Set(['draft', 'running', 'finished']);
const GOAL_TYPES = new Set(['click', 'view']);
const POLLUTION_IDS = new Set(['__proto__', 'constructor', 'prototype']);

function token(value) {
    return String(value ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}

function cleanId(value) {
    const text = token(value);
    return text && !POLLUTION_IDS.has(text) ? text : '';
}

function rejectedId(value) {
    if (value === undefined || value === null || value === '') return false;
    const text = token(value);
    if (!text) return false;
    return POLLUTION_IDS.has(text) || Object.hasOwn(Object.prototype, text);
}

function idsRejected(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    if (rejectedId(raw.id)) return true;
    if (!Array.isArray(raw.variants)) return false;
    return raw.variants.some((row) => row && typeof row === 'object' && !Array.isArray(row) && rejectedId(row.id));
}

function weightRejected(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.variants)) return false;
    return raw.variants.some((row) => {
        if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.hasOwn(row, 'weight')) return false;
        // Callers write { weight: input.weight } when the input has none. That is not a weight.
        if (row.weight === undefined) return false;
        const n = Number(row.weight);
        // Non-finite weights are refused. Blank, zero and negatives stay for positiveInt.
        if (!Number.isFinite(n)) return true;
        return Math.round(n) > WEIGHT_MAX;
    });
}

function cleanText(value, max) {
    // eslint-disable-next-line no-control-regex
    return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

/** A positive integer up to WEIGHT_MAX. Anything below 1 becomes 1. */
function positiveInt(value) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < 1) return 1;
    return n > WEIGHT_MAX ? WEIGHT_MAX : n;
}

function isoOrNull(value) {
    if (typeof value !== 'string') return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function normalizeVariants(list) {
    const variants = [];
    const used = new Set();
    for (const row of Array.isArray(list) ? list : []) {
        if (variants.length >= VARIANT_MAX) break;
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
        let id = cleanId(row.id);
        if (!id || used.has(id)) {
            let n = variants.length + 1;
            do {
                id = `v${n}`;
                n += 1;
            } while (used.has(id));
        }
        used.add(id);
        variants.push({ id, label: cleanText(row.label, TEXT_MAX), weight: positiveInt(row.weight) });
    }
    return variants;
}

function normalizeGoal(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const type = GOAL_TYPES.has(raw.type) ? raw.type : '';
    const key = cleanText(raw.key, TEXT_MAX);
    return type && key ? { type, key } : null;
}

/**
 * One split test in stored form. Unknown fields are dropped. The name is at most
 * 80 characters, there are at most four variants, and each weight is a positive integer.
 * @param {unknown} raw
 * @returns {object|null}
 */
export function normalizeExperiment(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const status = STATUSES.has(raw.status) ? raw.status : 'draft';
    const variants = normalizeVariants(raw.variants);
    let startedAt = null;
    let finishedAt = null;
    let winnerId = null;
    if (status === 'running' || status === 'finished') startedAt = isoOrNull(raw.startedAt);
    if (status === 'finished') {
        finishedAt = isoOrNull(raw.finishedAt);
        const wanted = cleanId(raw.winnerId);
        winnerId = variants.some((variant) => variant.id === wanted) ? wanted : null;
    }
    return {
        id: cleanId(raw.id),
        name: cleanText(raw.name, NAME_MAX),
        status,
        variants,
        goal: normalizeGoal(raw.goal),
        startedAt,
        finishedAt,
        winnerId,
    };
}

function bucket(id, visitorKey, total) {
    const key = visitorKey === undefined || visitorKey === null ? '' : String(visitorKey);
    const digest = createHash('sha256').update(String(id)).update('\0').update(key).digest();
    let n = 0;
    for (let i = 0; i < 6; i += 1) n = (n * 256) + digest[i];
    return n % total;
}

/**
 * The variant id for this visitor. A hash of the experiment id and the visitor key
 * picks a slice of the weight total, so the same visitor always gets the same variant
 * and a heavier variant is chosen more often. The visitor key is not stored.
 * @param {object|null|undefined} experiment
 * @param {unknown} visitorKey
 * @returns {string|null}
 */
export function assignVariant(experiment, visitorKey) {
    const variants = Array.isArray(experiment?.variants) ? experiment.variants : [];
    if (!experiment?.id || !variants.length) return null;
    const weights = variants.map((variant) => positiveInt(variant?.weight));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (!Number.isSafeInteger(total) || total < 1) return null;
    let slot = bucket(experiment.id, visitorKey, total);
    for (let i = 0; i < variants.length; i += 1) {
        slot -= weights[i];
        if (slot < 0) return variants[i]?.id ?? null;
    }
    return variants.at(-1)?.id ?? null;
}

function copyExperiment(exp) {
    return {
        id: exp.id,
        name: exp.name,
        status: exp.status,
        variants: exp.variants.map((variant) => ({ id: variant.id, label: variant.label, weight: variant.weight })),
        goal: exp.goal ? { type: exp.goal.type, key: exp.goal.key } : null,
        startedAt: exp.startedAt,
        finishedAt: exp.finishedAt,
        winnerId: exp.winnerId,
    };
}

function whole(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > Number.MAX_SAFE_INTEGER) return 0;
    return n;
}

/** Views, and goals capped at the views, or zeros when the cell is not a count. */
function storedCell(cell) {
    if (!cell || typeof cell !== 'object' || Array.isArray(cell)) return { view: 0, goal: 0 };
    const view = whole(cell.view);
    return { view, goal: Math.min(whole(cell.goal), view) };
}

/** Counts for the known variants only. Keys never include inherited names or stray ids. */
function pickCounts(source, experiments) {
    const counts = Object.create(null);
    if (!source || typeof source !== 'object' || Array.isArray(source)) return counts;
    for (const exp of experiments) {
        if (!Object.hasOwn(source, exp.id)) continue;
        const rows = source[exp.id];
        if (!rows || typeof rows !== 'object' || Array.isArray(rows)) continue;
        const kept = Object.create(null);
        let size = 0;
        for (const variant of exp.variants) {
            if (!Object.hasOwn(rows, variant.id)) continue;
            const cell = storedCell(rows[variant.id]);
            if (!cell.view && !cell.goal) continue;
            kept[variant.id] = cell;
            size += 1;
        }
        if (size) counts[exp.id] = kept;
    }
    return counts;
}

function emptyState() {
    return { experiments: [], counts: Object.create(null) };
}

function startable(variants) {
    if (!Array.isArray(variants) || variants.length < VARIANT_MIN || variants.length > VARIANT_MAX) return false;
    const seen = new Set();
    for (const variant of variants) {
        if (!variant?.id || seen.has(variant.id)) return false;
        seen.add(variant.id);
        if (!Number.isInteger(variant.weight) || variant.weight < 1) return false;
    }
    return true;
}

/**
 * The split-test store for one site. `clock` returns milliseconds. `events` is the
 * event bus (`emit(type, data)`); it may be omitted. Each change holds
 * `{dataPath}/cms/experiments.json.lock` and releases it afterwards. `lockWaitMs`
 * is how long to wait for that lock (default 3s); past that the change is refused
 * with code `busy` and nothing is written.
 * @param {object} options
 * @param {string} options.dataPath
 * @param {() => number} [options.clock]
 * @param {{ emit?: (type: string, data: object) => unknown }|null} [options.events]
 * @param {number} [options.lockWaitMs]
 */
export function createExperimentStore({ dataPath, clock = () => Date.now(), events = null, lockWaitMs = LOCK_WAIT_MS } = {}) {
    if (typeof dataPath !== 'string' || !dataPath) throw new Error('A data path is required.');
    const file = join(dataPath, 'cms', 'experiments.json');
    const lock = createFileLock(`${file}.lock`);
    const waitMs = Number.isFinite(Number(lockWaitMs)) ? Number(lockWaitMs) : LOCK_WAIT_MS;

    function stamp() {
        const ms = Number(clock());
        return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
    }

    function newId() {
        const ms = Number(clock());
        const part = Number.isFinite(ms) ? Math.trunc(ms).toString(36) : '0';
        return `exp_${part}_${randomBytes(4).toString('hex')}`;
    }

    function read() {
        try {
            const raw = JSON.parse(readFileSync(file, 'utf8'));
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyState();
            const experiments = [];
            const seen = new Set();
            for (const row of Array.isArray(raw.experiments) ? raw.experiments : []) {
                const exp = normalizeExperiment(row);
                if (!exp?.id || seen.has(exp.id)) continue;
                seen.add(exp.id);
                experiments.push(exp);
            }
            return { experiments, counts: pickCounts(raw.counts, experiments) };
        } catch {
            return emptyState();
        }
    }

    function write(state) {
        writeJsonAtomic(file, {
            experiments: state.experiments.map(copyExperiment),
            counts: pickCounts(state.counts, state.experiments),
        });
    }

    function change(fn) {
        return withPathLock(file, async () => {
            let held = false;
            try {
                held = acquireWaiting(lock, { waitMs, stepMs: 5 });
            } catch {
                held = false;
            }
            if (!held) return { ok: false, code: 'busy' };
            try {
                const state = read();
                const out = fn(state);
                if (out.save) write(state);
                if (out.emit && typeof events?.emit === 'function') {
                    try {
                        const emitted = events.emit('experiment.finished', out.emit);
                        // Do not await. The finish is already saved, so a later rejection is ignored.
                        if (emitted && typeof emitted.then === 'function' && typeof emitted.catch === 'function') {
                            emitted.catch(() => {});
                        }
                    } catch {
                        // The finish is already saved. A bus error must not fail the caller.
                    }
                }
                return out.result;
            } finally {
                lock.release();
            }
        });
    }

    function find(state, id) {
        const key = typeof id === 'string' ? cleanId(id) : '';
        return key ? state.experiments.find((row) => row.id === key) || null : null;
    }

    function fail(code) {
        return { save: false, result: { ok: false, code } };
    }

    function create(raw) {
        return change((state) => {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('invalid');
            if (idsRejected(raw) || weightRejected(raw)) return fail('invalid');
            const exp = normalizeExperiment({ ...raw, status: 'draft', startedAt: null, finishedAt: null, winnerId: null });
            if (!exp) return fail('invalid');
            if (!exp.id) {
                do {
                    exp.id = newId();
                } while (state.experiments.some((row) => row.id === exp.id));
            } else if (state.experiments.some((row) => row.id === exp.id)) {
                return fail('duplicate');
            }
            if (state.experiments.length >= EXPERIMENT_MAX) return fail('limit');
            state.experiments.push(exp);
            return { save: true, result: { ok: true, experiment: copyExperiment(exp) } };
        });
    }

    function update(id, patch) {
        return change((state) => {
            const exp = find(state, id);
            if (!exp) return fail('not-found');
            if (exp.status !== 'draft') return fail('not-draft');
            if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return fail('invalid');
            if (idsRejected({ variants: patch.variants }) || weightRejected({ variants: patch.variants })) return fail('invalid');
            const next = normalizeExperiment({
                ...exp,
                ...patch,
                id: exp.id,
                status: 'draft',
                startedAt: null,
                finishedAt: null,
                winnerId: null,
            });
            state.experiments[state.experiments.findIndex((row) => row.id === exp.id)] = next;
            delete state.counts[exp.id];
            return { save: true, result: { ok: true, experiment: copyExperiment(next) } };
        });
    }

    function get(id) {
        const exp = find(read(), id);
        return exp ? copyExperiment(exp) : null;
    }

    function list() {
        return read().experiments.map(copyExperiment);
    }

    function start(id) {
        return change((state) => {
            const exp = find(state, id);
            if (!exp) return fail('not-found');
            if (exp.status !== 'draft') return fail('not-draft');
            if (!exp.name) return { save: false, result: { ok: false, code: 'invalid', reason: 'name' } };
            if (!exp.goal) return { save: false, result: { ok: false, code: 'invalid', reason: 'goal' } };
            if (!startable(exp.variants)) return fail('invalid-variants');
            exp.status = 'running';
            exp.startedAt = stamp();
            exp.finishedAt = null;
            exp.winnerId = null;
            state.counts[exp.id] = Object.create(null);
            return { save: true, result: { ok: true, experiment: copyExperiment(exp) } };
        });
    }

    function finish(id, winnerId) {
        return change((state) => {
            const exp = find(state, id);
            if (!exp) return fail('not-found');
            if (exp.status !== 'running') return fail('not-running');
            const winner = cleanId(winnerId);
            if (!winner || !exp.variants.some((variant) => variant.id === winner)) return fail('unknown-winner');
            exp.status = 'finished';
            exp.winnerId = winner;
            exp.finishedAt = stamp();
            return {
                save: true,
                result: { ok: true, experiment: copyExperiment(exp) },
                emit: { experimentId: exp.id, winnerId: winner, finishedAt: exp.finishedAt },
            };
        });
    }

    function record(id, variantId, kind) {
        return change((state) => {
            if (kind !== 'view' && kind !== 'goal') return fail('bad-kind');
            const exp = find(state, id);
            if (!exp) return fail('not-found');
            if (exp.status !== 'running') return fail('not-running');
            const variant = cleanId(variantId);
            if (!variant || !exp.variants.some((row) => row.id === variant)) return fail('unknown-variant');
            let table = Object.hasOwn(state.counts, exp.id) ? state.counts[exp.id] : null;
            if (!table || typeof table !== 'object' || Array.isArray(table)) table = Object.create(null);
            const cell = Object.hasOwn(table, variant) ? storedCell(table[variant]) : { view: 0, goal: 0 };
            if (kind === 'goal' && cell.goal >= cell.view) {
                return { save: false, result: { ok: false, code: 'no-exposure', reason: 'no-exposure' } };
            }
            if (cell[kind] < Number.MAX_SAFE_INTEGER) cell[kind] += 1;
            table[variant] = cell;
            state.counts[exp.id] = table;
            return { save: true, result: { ok: true } };
        });
    }

    function results(id) {
        const state = read();
        const exp = find(state, id);
        if (!exp) return null;
        const table = Object.hasOwn(state.counts, exp.id) ? state.counts[exp.id] : null;
        return {
            id: exp.id,
            status: exp.status,
            winnerId: exp.winnerId,
            variants: exp.variants.map((variant) => {
                const cell = table && typeof table === 'object' && Object.hasOwn(table, variant.id)
                    ? storedCell(table[variant.id])
                    : { view: 0, goal: 0 };
                const views = cell.view;
                const goals = cell.goal;
                return { id: variant.id, label: variant.label, views, goals, rate: views > 0 ? goals / views : 0 };
            }),
        };
    }

    return { create, update, get, list, start, finish, record, results, assignVariant };
}
