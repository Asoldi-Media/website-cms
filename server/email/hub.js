/**
 * The email engine's calls to the hub, and the local outbox.
 *
 * createEmailHub: every call goes to the configured hub with x-site-key and the site's emailKey
 * (x-email-key, server/email/key.js); the site credential goes along through hubFetch. Without a
 * committed key nothing is sent ({ status: 0, code: 'not_provisioned' }). A 401 from the hub calls
 * onUnauthorized, so the engine can pull a new key. Answers are { status, body } and a call never
 * throws: an unreachable hub is { status: 0, body: { ok: false, code: 'hub_unreachable' } }.
 *
 * createLocalOutbox: mail of a site without a hub link (or with CMS_LOCAL_OPEN=1) is written to
 * {dataPath}/cms/email/outbox/<id>.json and <id>.html instead of being sent, and listed in the
 * admin. Nothing in the outbox leaves the server.
 */
import { randomBytes } from 'crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { writeFileAtomic, writeJsonAtomic } from '../atomic-write.js';
import { hubTarget } from '../hub-credential.js';
import { addressMatcher } from '../privacy/match.js';

const OUTBOX_KEEP = 200;
const OUTBOX_NAME = /^\d{4}-\d{2}-\d{2}T[\d-]+Z_[a-f0-9]{8}\.json$/;

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** {dataPath}/cms/email */
export function emailDataDir(dataPath) {
    return join(String(dataPath || ''), 'cms', 'email');
}

/** {dataPath}/cms/email/outbox */
export function emailOutboxDir(dataPath) {
    return join(emailDataDir(dataPath), 'outbox');
}

/**
 * Hub client. Options: hubUrl, siteKey, hubFetch (the credential-carrying fetch), key (the
 * emailKey store), onUnauthorized, timeoutMs.
 */
export function createEmailHub({ hubUrl, siteKey, hubFetch = (...args) => globalThis.fetch(...args), key, onUnauthorized = () => { }, timeoutMs = 20_000 } = {}) {
    const hub = hubTarget(hubUrl);
    const linked = Boolean(hub && clean(siteKey));

    async function call(method, path, body = undefined, { query = null } = {}) {
        if (!linked)
            return { status: 0, body: { ok: false, code: 'not_linked' } };
        const auth = key?.headers?.() || {};
        if (!auth['x-email-key'])
            return { status: 0, body: { ok: false, code: 'not_provisioned' } };
        const qs = query && Object.keys(query).length ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '' && v !== null)).toString()}` : '';
        let response;
        try {
            response = await hubFetch(`${hub.base}${path}${qs}`, {
                method,
                headers: { Accept: 'application/json', 'x-site-key': clean(siteKey), ...auth, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: AbortSignal.timeout(timeoutMs),
            });
        }
        catch {
            return { status: 0, body: { ok: false, code: 'hub_unreachable' } };
        }
        let data;
        try {
            data = await response.json();
        }
        catch {
            data = {};
        }
        if (response.status === 401) {
            try {
                onUnauthorized();
            }
            catch { /* the call's answer still goes back */ }
        }
        const answer = isPlainObject(data) || Array.isArray(data) ? data : {};
        if (response.status === 404 && answer?.code === 'disabled')
            return { status: 404, body: { ok: false, code: 'disabled' } };
        return { status: response.status, body: answer };
    }

    return {
        linked,
        call,
        send: (payload) => call('POST', '/api/hub/email/send', payload),
        contacts: ({ upsert = [], remove = [] } = {}) => call('POST', '/api/hub/email/contacts', { upsert, remove }),
        eraseContact: (email) => call('DELETE', '/api/hub/email/contacts', { email }),
        quota: () => call('GET', '/api/hub/email/quota'),
        suppressions: (since = '') => call('GET', '/api/hub/email/suppressions', undefined, { query: { since } }),
        stats: (query = {}) => call('GET', '/api/hub/email/stats', undefined, { query }),
        lint: (body) => call('POST', '/api/hub/email/lint', body),
        ownerRecipients: () => call('GET', '/api/hub/email/owner-recipients'),
        setOwnerRecipients: (body) => call('PUT', '/api/hub/email/owner-recipients', body),
        ownerNotify: (body) => call('POST', '/api/hub/email/owner-notify', body),
        createCampaign: (body) => call('POST', '/api/hub/email/campaigns', body),
        addCampaignRecipients: (id, body) => call('POST', `/api/hub/email/campaigns/${encodeURIComponent(id)}/recipients`, body),
        startCampaign: (id) => call('POST', `/api/hub/email/campaigns/${encodeURIComponent(id)}/start`, {}),
        cancelCampaign: (id) => call('POST', `/api/hub/email/campaigns/${encodeURIComponent(id)}/cancel`, {}),
        getCampaign: (id) => call('GET', `/api/hub/email/campaigns/${encodeURIComponent(id)}`),
    };
}

/** The local outbox of a site without a hub link. */
export function createLocalOutbox({ dataPath, clock = () => Date.now() } = {}) {
    const dir = emailOutboxDir(dataPath);

    function names() {
        try {
            return existsSync(dir) ? readdirSync(dir).filter((name) => OUTBOX_NAME.test(name)).sort() : [];
        }
        catch {
            return [];
        }
    }

    function prune() {
        const all = names();
        for (const name of all.slice(0, Math.max(0, all.length - OUTBOX_KEEP))) {
            rmSync(join(dir, name), { force: true });
            rmSync(join(dir, name.replace(/\.json$/, '.html')), { force: true });
        }
    }

    /** Write one message; resolves like a hub send: { status: 200, body: { ok, messageId, mode: 'local' } }. */
    function write(payload = {}) {
        const at = new Date(clock()).toISOString();
        const id = `${at.replace(/[:.]/g, '-')}_${randomBytes(4).toString('hex')}`;
        const messageId = `local_${id}`;
        const row = {
            messageId,
            at,
            kind: clean(payload.kind, 40),
            ref: clean(payload.ref, 120),
            step: Number.isFinite(Number(payload.step)) ? Number(payload.step) : null,
            to: clean(payload.to?.email ?? payload.to, 320).toLowerCase(),
            subject: clean(payload.subject, 300),
            text: String(payload.text ?? '').slice(0, 100_000),
        };
        writeJsonAtomic(join(dir, `${id}.json`), row);
        if (typeof payload.html === 'string' && payload.html)
            writeFileAtomic(join(dir, `${id}.html`), payload.html.slice(0, 200 * 1024));
        prune();
        return { status: 200, body: { ok: true, messageId, mode: 'local' } };
    }

    /** The newest messages first (without their HTML). */
    function list(limit = 50) {
        const out = [];
        for (const name of names().reverse().slice(0, Math.max(1, Math.min(OUTBOX_KEEP, limit)))) {
            try {
                out.push(JSON.parse(readFileSync(join(dir, name), 'utf8')));
            }
            catch { /* a damaged file is skipped */ }
        }
        return out;
    }

    /**
     * Delete every message to or mentioning `email` as a whole address (personal-data erase; an
     * erase of an@example.no leaves mail to jan@example.no alone). Returns the count.
     */
    function erase(email) {
        const address = clean(email, 320).toLowerCase();
        if (!address)
            return 0;
        const match = addressMatcher(address);
        let removed = 0;
        for (const name of names()) {
            const jsonPath = join(dir, name);
            const htmlPath = jsonPath.replace(/\.json$/, '.html');
            let hit;
            try {
                hit = match.test(readFileSync(jsonPath, 'utf8')) || (existsSync(htmlPath) && match.test(readFileSync(htmlPath, 'utf8')));
            }
            catch {
                hit = false;
            }
            if (!hit)
                continue;
            rmSync(jsonPath, { force: true });
            rmSync(htmlPath, { force: true });
            removed += 1;
        }
        return removed;
    }

    return { write, list, erase, dir };
}
