/**
 * The email tick and its step executor.
 *
 * {dataPath}/cms/email/intents.json holds the rows that send mail in steps: { version, items: [{
 *   id, kind, email, status, pausedReason, createdAt, closedAt, closeReason,
 *   steps: [{ i, dueAt, result: 'pending'|'sent'|'skipped_late'|'failed', attempts, retryAt,
 *             sentAt, messageId, lastError }] }] }.
 * A kind's module registers a renderer: { feature, render(intent, step, ctx) } returning
 * { payload } (subject, html, text, to, consent, sender, brand ...), { stop: reason, status? }
 * (close the row; status is converted, recovered, stopped or exhausted, and stopped when omitted),
 * { pause: reason } (pause the row, do not close it) or { skip: 'late' } (skip this step).
 * ctx.update(mutate) writes this row under the lease. The row is read again before render, so a row
 * closed since the run started is not sent. The executor owns everything else:
 *  - it runs under the email lease, and every write of intents.json carries the lease's fence, so a
 *    process that lost its lease cannot overwrite newer state;
 *  - a step goes out with ref = intent id and step = its index, so the hub's dedupe makes a repeat
 *    after a crash a no-op (409 duplicate counts as sent);
 *  - answers: 200 sent; 409 duplicate sent; 409 suppressed stops the row and mirrors the opt-out;
 *    429 keeps the step with retryAt; 401, 403, 404 disabled, 503 and an unreachable hub pause the
 *    row and retry on the next tick (never terminal on their own); other refusals fail the step.
 *  - a renderer's feature that is not effective pauses the row (feature_off) without closing it.
 * At most MAX_STEPS_PER_TICK steps go out per tick. A renderer may also have sent(intent, step, { at,
 * messageId }), called after its step was marked sent (a failure there is logged and changes nothing).
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { StaleLeaseError } from './lease.js';
import { emailDataDir } from './hub.js';

export const MAX_STEPS_PER_TICK = 100;
export const OPEN_STATUSES = Object.freeze(['open', 'abandoned', 'in_sequence', 'paused']);
const STOP_STATUSES = new Set(['converted', 'recovered', 'stopped', 'exhausted']);
/** A closed step row that names an address is kept this long after it closed. */
export const INTENT_CONSENT_KEEP_MS = 90 * 24 * 60 * 60_000;
/** A closed step row with only a hash of an address is kept this long. */
export const INTENT_HASH_KEEP_MS = 30 * 24 * 60 * 60_000;
const PAUSE_STATUSES = new Set([401, 403, 404, 503, 0]);

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

/** {dataPath}/cms/email/intents.json */
export function emailIntentsPath(dataPath) {
    return join(emailDataDir(dataPath), 'intents.json');
}

/**
 * True when a step row is past its keep time. An open row never is. A row with an address goes 90
 * days after it closed. A row with no address but a hash of one goes 30 days after it closed, or
 * after it was made when the close time cannot be read.
 */
export function intentRetentionExpired(row, now) {
    if (!row || typeof row !== 'object' || OPEN_STATUSES.includes(row.status))
        return false;
    const email = clean(row.email, 320);
    const closed = Date.parse(row.closedAt || '');
    if (email)
        return Number.isFinite(closed) && now - closed > INTENT_CONSENT_KEEP_MS;
    // A hash-only row keeps for the hash window; a row with neither address nor hash holds no
    // personal data and goes with the same window.
    const at = Number.isFinite(closed) ? closed : Date.parse(row.createdAt || '');
    return Number.isFinite(at) && now - at > INTENT_HASH_KEEP_MS;
}

/** The stored rows ({ version, items }); a missing or damaged file reads as empty. */
export function readIntents(dataPath) {
    try {
        const file = emailIntentsPath(dataPath);
        if (!existsSync(file))
            return { version: 1, items: [] };
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        return { version: 1, items: Array.isArray(raw?.items) ? raw.items : [] };
    }
    catch {
        return { version: 1, items: [] };
    }
}

/** The first pending step of an open row, when it is due at `now`. */
export function dueStep(intent, now) {
    if (!OPEN_STATUSES.includes(intent?.status))
        return null;
    const step = (Array.isArray(intent.steps) ? intent.steps : []).find((s) => s?.result === 'pending');
    if (!step)
        return null;
    const dueAt = Date.parse(step.dueAt || '');
    const retryAt = Date.parse(step.retryAt || '');
    if (!Number.isFinite(dueAt) || dueAt > now)
        return null;
    if (Number.isFinite(retryAt) && retryAt > now)
        return null;
    return step;
}

/** How many rows have a step due at `now`, and the oldest due time. */
export function dueSummary(dataPath, now) {
    let count = 0;
    let oldest = '';
    for (const intent of readIntents(dataPath).items) {
        const step = dueStep(intent, now);
        if (!step)
            continue;
        count += 1;
        if (!oldest || step.dueAt < oldest)
            oldest = step.dueAt;
    }
    return { dueSteps: count, oldestDueAt: oldest };
}

/**
 * The executor for one site. deps: dataPath, lease (server/email/lease.js), renderers (Map kind ->
 * renderer), featureCheck(key) -> { effective }, send(payload, mode) -> { status, body },
 * isSuppressed(email, kind), noteSuppressed(email), log.
 */
export function createStepExecutor({ dataPath, lease, renderers, featureCheck, send, isSuppressed = () => false, noteSuppressed = () => { }, log = console }) {
    const file = emailIntentsPath(dataPath);

    /** Apply `mutate(intent)` to one row under the fence. Throws StaleLeaseError when the lease is no longer current. */
    function updateIntent(held, id, mutate) {
        return lease.fenced(held, () => {
            const data = readIntents(dataPath);
            const intent = data.items.find((row) => row?.id === id);
            if (!intent)
                return null;
            mutate(intent);
            writeJsonAtomic(file, data);
            return intent;
        });
    }

    function stepOf(intent, i) {
        return (intent.steps || []).find((s) => s.i === i);
    }

    function pause(held, id, reason, at) {
        return updateIntent(held, id, (intent) => {
            intent.status = 'paused';
            intent.pausedReason = reason;
            intent.updatedAt = at;
        });
    }

    /**
     * Send every due step (oldest first, at most MAX_STEPS_PER_TICK). Resolves { sent, failed,
     * paused, stopped, retry }. A stale lease stops the run (StaleLeaseError is rethrown).
     */
    async function run(held, { now, mode }) {
        const at = new Date(now).toISOString();
        const result = { sent: 0, failed: 0, paused: 0, stopped: 0, retry: 0 };
        const due = readIntents(dataPath).items
            .map((intent) => ({ intent, step: dueStep(intent, now) }))
            .filter((row) => row.step)
            .sort((a, b) => (a.step.dueAt < b.step.dueAt ? -1 : a.step.dueAt > b.step.dueAt ? 1 : 0))
            .slice(0, MAX_STEPS_PER_TICK);
        for (const { intent, step } of due) {
            held.refresh?.();
            // A row closed after this run listed it is not sent.
            const fresh = readIntents(dataPath).items.find((row) => row?.id === intent.id);
            const freshStep = fresh ? dueStep(fresh, now) : null;
            if (!fresh || !freshStep || freshStep.i !== step.i)
                continue;
            const renderer = renderers.get(fresh.kind);
            // A kind this version has no renderer for waits for the version that has one.
            if (!renderer)
                continue;
            if (renderer.feature) {
                const check = await featureCheck(renderer.feature);
                if (!check?.effective) {
                    if (fresh.status !== 'paused' || fresh.pausedReason !== 'feature_off') {
                        pause(held, fresh.id, 'feature_off', at);
                        result.paused += 1;
                    }
                    continue;
                }
            }
            if (isSuppressed(fresh.email, fresh.kind)) {
                updateIntent(held, fresh.id, (row) => {
                    row.status = 'stopped';
                    row.closeReason = 'unsubscribed';
                    row.closedAt = at;
                });
                result.stopped += 1;
                continue;
            }
            const ctx = { now, mode, update: (mutate) => updateIntent(held, fresh.id, mutate) };
            let rendered;
            try {
                rendered = await renderer.render(fresh, freshStep, ctx);
            }
            catch (error) {
                if (error instanceof StaleLeaseError)
                    throw error;
                log.warn?.(`[cms] Email ${fresh.kind} ${fresh.id} could not be built: ${error?.message || error}`);
                pause(held, fresh.id, 'render_failed', at);
                result.paused += 1;
                continue;
            }
            if (rendered?.pause) {
                const reason = clean(rendered.pause, 60) || 'paused';
                // Already paused for this reason: leave the row, so a later tick can age it out.
                if (fresh.status !== 'paused' || fresh.pausedReason !== reason) {
                    pause(held, fresh.id, reason, at);
                    result.paused += 1;
                }
                continue;
            }
            if (rendered?.stop) {
                const statusName = STOP_STATUSES.has(rendered.status) ? rendered.status : 'stopped';
                updateIntent(held, fresh.id, (row) => {
                    row.status = statusName;
                    row.closeReason = clean(rendered.stop, 60);
                    row.closedAt = at;
                    row.updatedAt = at;
                });
                result.stopped += 1;
                continue;
            }
            if (rendered?.skip) {
                updateIntent(held, fresh.id, (row) => {
                    const s = stepOf(row, freshStep.i);
                    if (s && s.result === 'pending')
                        s.result = `skipped_${clean(rendered.skip, 20)}`;
                });
                continue;
            }
            // Count the attempt before the call, so a crash after it is visible on the next tick.
            updateIntent(held, fresh.id, (row) => {
                const s = stepOf(row, freshStep.i);
                if (s) {
                    s.attempts = (Number(s.attempts) || 0) + 1;
                    s.lastAttemptAt = at;
                }
                if (row.status === 'paused' || row.status === 'open' || row.status === 'abandoned')
                    row.status = 'in_sequence';
                row.pausedReason = '';
            });
            const payload = { ...(rendered?.payload || {}), kind: fresh.kind, ref: fresh.id, step: freshStep.i };
            let answer;
            try {
                answer = await send(payload, mode);
            }
            catch (error) {
                answer = { status: 0, body: { ok: false, code: error?.code || 'send_failed' } };
            }
            const status = Number(answer?.status) || 0;
            const code = clean(answer?.body?.code, 60);
            if (status === 200 || (status === 409 && code === 'duplicate')) {
                updateIntent(held, fresh.id, (row) => {
                    const s = stepOf(row, freshStep.i);
                    if (s) {
                        s.result = 'sent';
                        s.sentAt = at;
                        s.messageId = clean(answer?.body?.messageId, 80);
                        s.retryAt = '';
                        s.lastError = '';
                    }
                    // A row the renderer already closed stays closed; only an open row becomes done.
                    if (OPEN_STATUSES.includes(row.status) && !(row.steps || []).some((x) => x.result === 'pending')) {
                        row.status = 'done';
                        row.closedAt = at;
                        row.closeReason = 'sent';
                    }
                });
                result.sent += 1;
                if (typeof renderer.sent === 'function') {
                    try {
                        await renderer.sent(intent, step, { at, messageId: clean(answer?.body?.messageId, 80) });
                    }
                    catch (error) {
                        log.warn?.(`[cms] Email ${intent.kind} ${intent.id} was sent, but its follow-up failed: ${error?.message || error}`);
                    }
                }
            }
            else if (status === 409 && code === 'suppressed') {
                noteSuppressed(fresh.email);
                updateIntent(held, fresh.id, (row) => {
                    row.status = 'stopped';
                    row.closeReason = 'unsubscribed';
                    row.closedAt = at;
                });
                result.stopped += 1;
            }
            else if (status === 429) {
                const retryAt = Date.parse(answer?.body?.retryAt || '');
                updateIntent(held, fresh.id, (row) => {
                    const s = stepOf(row, freshStep.i);
                    if (s) {
                        s.retryAt = new Date(Number.isFinite(retryAt) ? retryAt : now + 15 * 60_000).toISOString();
                        s.lastError = code || 'quota';
                    }
                });
                result.retry += 1;
            }
            else if (PAUSE_STATUSES.has(status) || status >= 500) {
                updateIntent(held, fresh.id, (row) => {
                    row.status = 'paused';
                    row.pausedReason = code || `hub_${status || 'unreachable'}`;
                    const s = stepOf(row, freshStep.i);
                    if (s)
                        s.lastError = code || String(status);
                });
                result.paused += 1;
                // The hub is not taking mail now: the rest waits for the next tick.
                break;
            }
            else {
                updateIntent(held, fresh.id, (row) => {
                    const s = stepOf(row, freshStep.i);
                    if (s) {
                        s.result = 'failed';
                        s.lastError = code || String(status);
                    }
                    if (!(row.steps || []).some((x) => x.result === 'pending')) {
                        row.status = 'stopped';
                        row.closeReason = 'refused';
                        row.closedAt = at;
                    }
                });
                result.failed += 1;
            }
        }
        return result;
    }

    /** Remove every row of an address (personal-data erase) under the fence. Returns the count. */
    function eraseEmail(held, email) {
        const address = clean(email, 320).toLowerCase();
        if (!address)
            return 0;
        return lease.fenced(held, () => {
            const data = readIntents(dataPath);
            const kept = data.items.filter((row) => clean(row?.email, 320).toLowerCase() !== address);
            const removed = data.items.length - kept.length;
            if (removed)
                writeJsonAtomic(file, { ...data, items: kept });
            return removed;
        });
    }

    /** Remove the rows intentRetentionExpired names, under the fence. Returns the count. */
    function removeExpired(held, now) {
        return lease.fenced(held, () => {
            const data = readIntents(dataPath);
            const kept = data.items.filter((row) => !intentRetentionExpired(row, now));
            const removed = data.items.length - kept.length;
            if (removed)
                writeJsonAtomic(file, { ...data, items: kept });
            return removed;
        });
    }

    return { run, eraseEmail, removeExpired, updateIntent, isStale: (error) => error instanceof StaleLeaseError };
}

export const EMAIL_TICK_EVERY_MS = 5 * 60_000;
/** The daily email jobs (Oslo time): the morning one (08:00) and the late-morning one (10:00). */
export const EMAIL_DAILY_SLOTS = Object.freeze(['08:00', '10:00']);

/** The scheduler id of a daily slot: email.daily.0800, email.daily.1000. */
export function emailDailyJobId(slot) {
    return `email.daily.${String(slot).replace(':', '')}`;
}

/**
 * The scheduler jobs:
 *  - `email.tick` every 5 minutes (and the scheduler's catch-up at boot and on the first request
 *    after an idle gap), only while the engine has work to do (engine.wantsTick()). The hub's wake
 *    runs the same tick.
 *  - `email.daily.0800` and `email.daily.1000` (Oslo time) run the handlers a kind's module adds
 *    with engine.registerDaily(slot, handler); without a handler, or while the tick has no work, the
 *    job is not due.
 * A site whose email is off writes nothing for any of them.
 */
export function registerEmailJobs(scheduler, engine) {
    scheduler.register({ id: 'email.tick', everyMs: EMAIL_TICK_EVERY_MS }, ({ now }) => engine.tick({ now, source: 'scheduler' }), { when: () => engine.wantsTick() });
    for (const slot of EMAIL_DAILY_SLOTS) {
        scheduler.register({ id: emailDailyJobId(slot), at: slot, tz: 'Europe/Oslo' }, ({ now }) => engine.runDaily(slot, { now }), { when: () => engine.hasDaily(slot) && engine.wantsTick() });
    }
}
