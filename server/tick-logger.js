/**
 * Hosting probe for a canary build. Removable: it only records, it changes nothing a visitor or the
 * owner sees.
 *
 * It answers two questions about the host: does it keep this Node process running when the site
 * has no traffic, and how many processes serve the site at the same time?
 *
 *  - once per process start: { kind: 'boot', at, pid, ppid, execArgv, isWorker }
 *  - every 5 minutes:        { kind: 'tick', at, pid, uptime, memory }
 *
 * Lines go to {dataPath}/cms/private/tick-log.jsonl (the shop file routes do not list or delete
 * it). The timer is unref'd, so the probe never keeps a process alive on its own. Writing stops
 * when the file reaches 5 MB. Read the file with scripts/tick-log-report.mjs.
 *
 * To remove: delete this file, its import and call in server/routes.js, the TICK_LOG_FILE checks in
 * server/shop/admin-routes.js, scripts/tick-log-report.mjs and test/tick-logger.test.js.
 */
import cluster from 'node:cluster';
import { appendFileSync, existsSync, mkdirSync, statSync } from 'fs';
import { join } from 'path';

export const TICK_LOG_FILE = 'tick-log.jsonl';
export const TICK_INTERVAL_MS = 5 * 60 * 1000;
export const TICK_LOG_MAX_BYTES = 5 * 1024 * 1024;
const started = new Set();

/** {dataPath}/cms/private/tick-log.jsonl */
export function tickLogPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'private', TICK_LOG_FILE);
}

/**
 * Start the probe for one data folder (once per process; later calls do nothing). `clock`,
 * `every`, `proc` and `isWorker` are for tests. Returns { started, tick, stop }.
 */
export function startTickLogger({ dataPath, clock = () => Date.now(), every = setInterval, cancel = clearInterval, intervalMs = TICK_INTERVAL_MS, proc = process, isWorker = cluster.isWorker, log = console } = {}) {
    const file = tickLogPath(dataPath);
    if (!dataPath || started.has(file))
        return { started: false, tick: () => false, stop: () => { } };
    started.add(file);
    let warned = false;
    function write(row) {
        try {
            mkdirSync(join(String(dataPath), 'cms', 'private'), { recursive: true });
            if (existsSync(file) && statSync(file).size >= TICK_LOG_MAX_BYTES)
                return false;
            appendFileSync(file, `${JSON.stringify(row)}\n`);
            return true;
        }
        catch (error) {
            if (!warned) {
                warned = true;
                log.warn?.(`[cms] The tick log could not be written (${error?.code || 'error'}).`);
            }
            return false;
        }
    }
    write({ kind: 'boot', at: new Date(clock()).toISOString(), pid: proc.pid, ppid: proc.ppid, execArgv: [...(proc.execArgv || [])], isWorker: Boolean(isWorker) });
    const tick = () => {
        const memory = proc.memoryUsage();
        return write({ kind: 'tick', at: new Date(clock()).toISOString(), pid: proc.pid, uptime: Math.round(proc.uptime()), memory: { rss: memory.rss, heapUsed: memory.heapUsed } });
    };
    const timer = every(tick, intervalMs);
    timer?.unref?.();
    return { started: true, tick, stop: () => cancel(timer) };
}
