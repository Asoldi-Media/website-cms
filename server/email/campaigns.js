/**
 * Newsletter and offer campaigns for one site (docs/email.md, docs/email-gdpr.md).
 *
 * A campaign is a draft in {dataPath}/cms/email/campaigns.json. Its audience is the addresses on
 * the chosen lists that are eligible contacts, each address once. An optional segmentId names a
 * saved segment that only narrows that set. When that id is not stored, or no segment store was
 * given, preview and send answer segment_unavailable and the audience is empty. A stored segment
 * that cannot be read also matches nobody. Nothing else can be added: the body cannot name
 * recipients. Preview returns the count and at most five masked addresses.
 *
 * A campaign row, as the routes return it:
 *   { id, name, subject, preheader, html, listIds, segmentId, status, scheduledAt, sentAt, cancelledAt,
 *     audienceCount, sentCount, skippedCount, expiredCount, refusedCount, failReasons, paused, createdAt, updatedAt }
 *   status is draft, scheduled, sending, sent, failed, cancelled or expired.
 *   sent: at least one mail went out. failed: none went out, and a row was refused or none expired;
 *   failReasons is the relay codes when failed (otherwise []). expired: none went out, none was
 *   refused, and at least one row expired, whatever else was skipped. skippedCount is those other
 *   rows; expiredCount is the rows closed because the send was too late. The clock is the latest of
 *   startedAt (stamped when the campaign turns sending), the due step's dueAt and its retryAt. More
 *   than 24 hours after that, the first stale render closes every open row of the campaign as
 *   expired, for any hold, so nothing goes out a day late. A hub retry time is that clock, so the
 *   mail still goes at the time the hub asked, and a send that starts within the day keeps a full
 *   day for the rest. The owner can schedule an expired campaign again. sent, failed and expired
 *   are kept; copy starts a new draft.
 *   paused is { count, reason } while open rows are held (render_failed, not_allowed, feature_off,
 *   waiting_hub while a hub 429 retry is still ahead, or another hub pause; the reason those rows
 *   share, the most common if they differ), otherwise null.
 *   There is no text field. The text part of the mail is built from the html, and a text field on
 *   the request is ignored.
 *   The list answer also has allowed and reason: that reason is the hub's allowance (local only when
 *   CMS_LOCAL_OPEN is set), not a field of the campaign row.
 *   A campaign may carry codes (the discount setting, see campaign-codes.js). One single-use code is made
 *   per recipient when that mail renders, never at queue time. The row shows the setting, never a code.
 *
 * Send now, or at a time, is refused while the hub's email block says campaigns are not allowed
 * (the reason is returned), while the owner's campaigns switch is off, while another campaign
 * is already sending or scheduled (campaign_running), or on a sent, failed or cancelled campaign
 * (not_draft). An expired campaign can be scheduled again. Delete removes a draft or a cancelled campaign only.
 * The mail is linted through the hub first; a regulated-wording
 * hit refuses and lists the terms. At most 2,000 recipients are queued, as one `campaign` step
 * row each. The step runner sends them with ref = the row id, so a crash and a retry is one
 * delivery. Cancel closes the rows; the next tick sends nothing. Results are the hub's stats.
 *
 * Owner and admin only (rank admin); staff get 403 on every campaign route, reads included.
 * While the engine is off, the routes answer 404 and nothing is written. While the campaigns
 * feature is off, every route answers 404 except cancel, which only stops a send. A site that
 * never opens a campaign gets no file.
 */
import { createHmac } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { isLocalCmsOpenEnvOn } from '../local-open.js';
import { addressMatcher } from '../privacy/match.js';
import { checkClaims } from '../regulated.js';
import { zonedTimeToUtc } from '../scheduler.js';
import { newId } from '../shop/db.js';
import { CODE_ROW_PREFIX, codeFieldsUsed, codeFieldsWithoutValue, codeSpec, draftFromPost, discountIndex, ensureRecipientCode, estimateDelivery, freshCode, HTML_CAP, mergeValuesForCode, sampleCodeValues, sweepExpiredCampaignCodes, SAMPLE_CODE } from './campaign-codes.js';
import { eligibility } from './email-state.js';
import { applySegment } from './segments.js';
import { emailDataDir } from './hub.js';
import { normalizeAddress } from './index.js';
import { CAMPAIGN_KIND, INTENT_CONSENT_KEEP_MS, OPEN_STATUSES, appendIntentRows, campaignIntentRow, closeIntentRows, dropClosedCampaignRows, readIntents, readIntentsStrict, registerCampaignRenderer, retimeOpenCampaignRows } from './jobs.js';
import { maskEmail } from './recovery.js';
import { renderEmail } from './render.js';
import { readEmailSettings } from './settings.js';

/** At most this many recipients in one campaign. */
export const MAX_RECIPIENTS = 2000;
/** At most this many campaigns sending or waiting for their time. */
export const MAX_RUNNING = 1;
/** Preview shows at most this many masked addresses. */
export const PREVIEW_SAMPLES = 5;
const LIST_CAP = 50;
const YEAR_MS = 366 * 24 * 60 * 60_000;
const LOCKED_FIELDS = Object.freeze(['emails', 'recipients', 'contacts', 'members', 'audience']);
const WRITABLE = Object.freeze(['name', 'subject', 'preheader', 'html', 'listIds', 'segmentId', 'codes']);
const TEXT_FIELDS = Object.freeze(['name', 'subject', 'preheader', 'html', 'text']);
/** A campaign is not sent more than a day after the latest of its start, the step's due time and the hub's retry. */
const STALE_HOLD_MS = 24 * 60 * 60 * 1000;
const COPY_SUFFIX = ' (kopi)';
const RUNNING = new Set(['sending', 'scheduled']);

function clean(value, max = 300) {
    return String(value ?? '').trim().slice(0, max);
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function fail(status, code, extra = {}) {
    return { status, body: { ok: false, code, ...extra } };
}

function ok(body, status = 200) {
    return { status, body: { ok: true, ...body } };
}

/** Send is allowed on a draft or an expired campaign. Sending or scheduled is campaign_running; every other status, including cancelled, is not_draft. */
function refuseSend(status) {
    if (status === 'draft' || status === 'expired')
        return null;
    return fail(409, RUNNING.has(status) ? 'campaign_running' : 'not_draft');
}

/** {dataPath}/cms/email/campaigns.json */
export function emailCampaignsPath(dataPath) {
    return join(emailDataDir(dataPath), 'campaigns.json');
}

/**
 * Addresses on `listIds` whose contact is eligible, one row per address (the first list wins).
 * `suppressed` drops an address the opt-out mirror blocks even when the contact row does not say so yet.
 * Returns [{ email, name }], sorted.
 */
export function selectAudience({ leads = [], customers = [], listIds = [], suppressed = () => false } = {}) {
    const wanted = new Set((Array.isArray(listIds) ? listIds : []).map((id) => clean(id, 80)).filter(Boolean));
    const byEmail = new Map();
    for (const row of Array.isArray(customers) ? customers : []) {
        const email = normalizeAddress(row?.email);
        if (email && !byEmail.has(email))
            byEmail.set(email, row);
    }
    const seen = new Set();
    const out = [];
    for (const lead of Array.isArray(leads) ? leads : []) {
        if (!wanted.has(clean(lead?.listId, 80)))
            continue;
        const email = normalizeAddress(lead?.email);
        if (!email || seen.has(email))
            continue;
        seen.add(email);
        const row = byEmail.get(email);
        if (!row || eligibility(row) !== 'eligible')
            continue;
        try {
            if (suppressed(email))
                continue;
        }
        catch {
            continue;
        }
        out.push({ email, name: clean(row.name, 120) });
    }
    out.sort((a, b) => a.email.localeCompare(b.email, 'nb'));
    return out;
}

/**
 * Campaigns of one site. deps: dataPath, clock, engine, emailState, customers (shop/customers.js),
 * store (lists and leads), segments (saved filters, optional), shop, featureCheck(key) -> { effective }, getSeed().
 */
export function createEmailCampaigns({ dataPath, clock = () => Date.now(), engine, emailState, customers, store, segments = null, shop = null, featureCheck = async () => ({ effective: true }), getSeed = () => null } = {}) {
    const file = emailCampaignsPath(dataPath);

    function read() {
        try {
            return readOrThrow();
        }
        catch {
            return { version: 1, items: [] };
        }
    }

    /** Like read, but a file that is there and unreadable is an error. Erase, export and every write through withCampaigns use this, so a damaged file can neither hide an address nor be overwritten. */
    function readOrThrow() {
        if (!existsSync(file))
            return { version: 1, items: [] };
        let raw;
        try {
            raw = JSON.parse(readFileSync(file, 'utf8'));
        }
        catch (error) {
            throw Object.assign(new Error('The campaign file could not be read.'), { code: 'campaigns_unreadable', cause: error });
        }
        if (!isPlainObject(raw) || !Array.isArray(raw.items))
            throw Object.assign(new Error('The campaign file could not be read.'), { code: 'campaigns_unreadable' });
        return { version: 1, items: raw.items.filter((row) => row && typeof row === 'object') };
    }

    function write(data) {
        const items = Array.isArray(data?.items) ? data.items : [];
        for (const row of items) {
            if (row && Object.prototype.hasOwnProperty.call(row, 'text'))
                delete row.text;
        }
        writeJsonAtomic(file, { version: 1, items });
    }

    function withCampaigns(fn) {
        try {
            // A file that is there and unreadable must not be replaced with an empty list.
            return engine.lease.unfenced(() => fn(readOrThrow()));
        }
        catch (error) {
            if (error?.code === 'write_busy')
                return fail(409, 'busy');
            if (error?.code === 'campaigns_unreadable')
                return fail(500, 'campaigns_unreadable');
            throw error;
        }
    }

    function allowance() {
        // The outbox stands in for the hub only while CMS_LOCAL_OPEN is set. A site with no hub link is not one.
        if (isLocalCmsOpenEnvOn())
            return { allowed: true, reason: 'local' };
        const block = engine.status().emailConfig?.campaigns;
        return { allowed: block?.allowed === true, reason: clean(block?.reason, 40) };
    }

    /**
     * The list audience, then the saved segment when segmentId is set.
     * { people, reason? }. reason segment_unavailable: no store, or the id is not stored.
     * A row that cannot be read (get returns null) is an empty audience with no reason.
     */
    function audienceFor(listIds, segmentId) {
        const leads = store?.getAllLeads?.() || [];
        const rows = customers?.all?.() || [];
        const people = selectAudience({
            leads,
            customers: rows,
            listIds,
            suppressed: (email) => engine.isSuppressed?.(email, CAMPAIGN_KIND) === true,
        });
        const id = clean(segmentId, 80);
        if (!id)
            return { people };
        if (typeof segments?.get !== 'function')
            return { people: [], reason: 'segment_unavailable' };
        const found = segments.get(id);
        if (found === null)
            return { people: [] };
        if (!found?.ok || !found.segment)
            return { people: [], reason: 'segment_unavailable' };
        return { people: applySegment({ people, customers: rows, leads, segment: found.segment, now: clock() }) };
    }

    function origin() {
        const fromShop = clean(shop?.origin?.() || '', 300).replace(/\/$/, '');
        if (/^https?:\/\//i.test(fromShop))
            return fromShop;
        const domain = clean(getSeed?.()?.site?.domain || '', 200).toLowerCase();
        return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) ? `https://${domain}` : '';
    }

    function intentId(campaignId, email) {
        return `c_${createHmac('sha256', engine.secrets.deriveKey('campaign')).update(`${campaignId}\n${email}`).digest('hex').slice(0, 24)}`;
    }

    /** The id of one recipient's code row: a keyed hash of the campaign and the address, so a retry finds the same row. */
    function codeRowId(campaignId, email) {
        return `${CODE_ROW_PREFIX}${createHmac('sha256', engine.secrets.deriveKey('campaign-code')).update(`${campaignId}\n${email}`).digest('hex').slice(0, 24)}`;
    }

    /** The stored code setting when it is valid, else null. Only the setting, never a code. */
    function storedCodes(row) {
        const checked = codeSpec(row?.codes);
        return checked.ok ? checked.spec : null;
    }

    /** A 422 when the mail uses a code field that the campaign has no setting for, else null. */
    function codesMissing(row) {
        const fields = codeFieldsWithoutValue(row);
        return fields.length ? fail(422, 'codes_missing', { fields, message: 'The mail uses a code field, but the campaign has no codes setting.' }) : null;
    }

    /**
     * The discount rows as read for one tick of sends. Reading and rewriting the discounts file for every
     * recipient would cost more with each row made, so a tick reads it once and ensureRecipientCode keeps the
     * index up to date as it writes. It is dropped at the end of the tick (sweep) and after a few seconds
     * whatever happens, so an edit made in the admin is not hidden for long.
     */
    const INDEX_MAX_AGE_MS = 5_000;
    let rowsRead = null;
    function currentIndex() {
        const db = shop?.db;
        if (rowsRead && rowsRead.index.db === db && Date.now() - rowsRead.at < INDEX_MAX_AGE_MS)
            return rowsRead.index;
        const index = discountIndex(db);
        rowsRead = index ? { index, at: Date.now() } : null;
        return index;
    }

    /** One recipient's code merge values, made now. { ok: true, values } or { ok: false, error }. */
    function codeValuesFor(campaign, email, now) {
        const checked = codeSpec(campaign.codes);
        if (!checked.ok)
            return { ok: false, error: 'bad_codes' };
        const currency = String(shop?.db?.getSettings?.()?.currency || 'nok').toLowerCase();
        const made = ensureRecipientCode({ shop, campaignId: campaign.id, email, spec: checked.spec, now, currency, rowId: codeRowId, freshCode, index: currentIndex() });
        if (!made.ok)
            return made;
        const values = mergeValuesForCode(made.discount);
        return values.discountCode ? { ok: true, values } : { ok: false, error: 'code_failed' };
    }

    function consentFor(row) {
        const evidence = isPlainObject(row?.emailState?.evidence) ? row.emailState.evidence : {};
        return { basis: 'consent', grade: clean(evidence.grade, 40), at: clean(evidence.at, 40), textHash: clean(evidence.textHash, 90) };
    }

    async function featureOn() {
        try {
            return (await featureCheck('email.campaigns'))?.effective !== false;
        }
        catch {
            return false;
        }
    }

    async function gate({ feature = true } = {}) {
        if (typeof emailState?.active !== 'function' || !emailState.active())
            return fail(404, 'disabled', { message: 'Not found' });
        if (feature && !(await featureOn()))
            return fail(404, 'feature_off', { message: 'Not found' });
        return null;
    }

    /** Why one open row is held, or ''. A hub 429 (quota or recipient_rate) whose retry is still ahead is waiting_hub. */
    function holdReason(row, now) {
        if (!row || row.kind !== CAMPAIGN_KIND || !OPEN_STATUSES.includes(row.status))
            return '';
        if (row.status === 'paused' || clean(row.pausedReason, 60))
            return clean(row.pausedReason, 60) || 'paused';
        const step = (Array.isArray(row.steps) ? row.steps : []).find((item) => item?.result === 'pending');
        const retryAt = Date.parse(step?.retryAt || '');
        const errorText = clean(step?.lastError, 60);
        if (step && Number.isFinite(retryAt) && retryAt > now && (errorText === 'quota' || errorText === 'recipient_rate'))
            return 'waiting_hub';
        return '';
    }

    /** campaignId -> Map(reason -> count), from one read of the intent rows. */
    function pauseCounts(intents, now = clock()) {
        const byCampaign = new Map();
        for (const row of intents) {
            const reason = holdReason(row, now);
            if (!reason || !row.campaignId)
                continue;
            let counts = byCampaign.get(row.campaignId);
            if (!counts) {
                counts = new Map();
                byCampaign.set(row.campaignId, counts);
            }
            counts.set(reason, (counts.get(reason) || 0) + 1);
        }
        return byCampaign;
    }

    function pauseFromCounts(counts) {
        if (!counts?.size)
            return null;
        let reason = '';
        let best = 0;
        let count = 0;
        for (const [name, n] of [...counts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
            count += n;
            if (n > best) {
                best = n;
                reason = name;
            }
        }
        return { count, reason };
    }

    /** { count, reason } while open rows of this campaign are held, otherwise null. `pauses` is pauseCounts of one read. */
    function heldPause(campaignId, pauses) {
        const counts = pauses || pauseCounts(readIntents(dataPath).items);
        return pauseFromCounts(counts.get(campaignId));
    }

    function copyName(name) {
        return `${clean(name, 120 - COPY_SUFFIX.length)}${COPY_SUFFIX}`;
    }

    function publicRow(row, pauses) {
        const codes = storedCodes(row);
        return {
            id: clean(row.id, 80),
            name: clean(row.name, 120),
            subject: clean(row.subject, 150),
            preheader: clean(row.preheader, 200),
            html: String(row.html || '').slice(0, HTML_CAP),
            listIds: Array.isArray(row.listIds) ? row.listIds.map((id) => clean(id, 80)).filter(Boolean).slice(0, LIST_CAP) : [],
            segmentId: clean(row.segmentId, 80),
            ...(codes ? { codes } : {}),
            status: clean(row.status, 20),
            scheduledAt: clean(row.scheduledAt, 40),
            sentAt: clean(row.sentAt, 40),
            cancelledAt: clean(row.cancelledAt, 40),
            audienceCount: Number(row.audienceCount) || 0,
            sentCount: Number(row.sentCount) || 0,
            skippedCount: Number(row.skippedCount) || 0,
            expiredCount: Number(row.expiredCount) || 0,
            refusedCount: Number(row.refusedCount) || 0,
            failReasons: row.status === 'failed' && Array.isArray(row.failReasons) ? row.failReasons.map((item) => clean(item, 60)).filter(Boolean) : [],
            paused: heldPause(row.id, pauses),
            createdAt: clean(row.createdAt, 40),
            updatedAt: clean(row.updatedAt, 40),
        };
    }

    function summary(row, pauses) {
        const full = publicRow(row, pauses);
        delete full.html;
        delete full.preheader;
        return full;
    }

    function parseInput(input, { partial = false } = {}) {
        const body = isPlainObject(input) ? { ...input } : {};
        delete body.text;
        const locked = LOCKED_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(body, field));
        if (locked.length)
            return { error: fail(400, 'audience_locked', { fields: locked }) };
        const unknown = Object.keys(body).filter((field) => !WRITABLE.includes(field));
        if (unknown.length)
            return { error: fail(400, 'unknown_fields', { fields: unknown }) };
        const value = {};
        if (!partial || body.name !== undefined) {
            if (body.name !== undefined && typeof body.name !== 'string')
                return { error: fail(400, 'bad_value', { field: 'name' }) };
            const name = clean(body.name, 120);
            if (!name)
                return { error: fail(400, 'missing_name') };
            value.name = name;
        }
        if (body.subject !== undefined) {
            if (typeof body.subject !== 'string')
                return { error: fail(400, 'bad_value', { field: 'subject' }) };
            value.subject = clean(body.subject, 150);
        }
        if (body.preheader !== undefined) {
            if (typeof body.preheader !== 'string')
                return { error: fail(400, 'bad_value', { field: 'preheader' }) };
            value.preheader = clean(body.preheader, 200);
        }
        if (body.html !== undefined) {
            if (typeof body.html !== 'string')
                return { error: fail(400, 'bad_value', { field: 'html' }) };
            value.html = body.html.slice(0, HTML_CAP);
        }
        if (!partial || body.listIds !== undefined) {
            if (!Array.isArray(body.listIds))
                return { error: fail(400, 'missing_lists') };
            value.listIds = [...new Set(body.listIds.map((id) => clean(id, 80)).filter(Boolean))].slice(0, LIST_CAP);
        }
        if (body.segmentId !== undefined) {
            if (typeof body.segmentId !== 'string')
                return { error: fail(400, 'bad_value', { field: 'segmentId' }) };
            const segmentId = body.segmentId.trim();
            if (segmentId.length > 80)
                return { error: fail(400, 'bad_value', { field: 'segmentId' }) };
            value.segmentId = segmentId;
        }
        // null takes the codes setting off again; anything else must be a valid setting.
        if (body.codes !== undefined) {
            if (body.codes === null) {
                value.codes = null;
            }
            else {
                const checked = codeSpec(body.codes);
                if (!checked.ok)
                    return { error: fail(400, 'bad_value', { field: 'codes' }) };
                value.codes = checked.spec;
            }
        }
        return { value };
    }

    const osloWall = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2}|[+-]\d{2}\d{2})$/i;
    const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/;

    function osloParts(ms) {
        const parts = Object.fromEntries(osloWall.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
        return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day), hh: Number(parts.hour), mm: Number(parts.minute) };
    }

    function sameOsloWall(ms, y, m, d, hh, mm) {
        const wall = osloParts(ms);
        return wall.y === y && wall.m === m && wall.d === d && wall.hh === hh && wall.mm === mm;
    }

    /**
     * A time with a zone is that instant, and an impossible calendar day is refused (Date.parse would
     * roll 2027-02-30 into March). A time with no zone and no offset is Europe/Oslo.
     * The repeated hour when the clocks go back is the first one: 2027-10-31T02:30 is 00:30Z.
     */
    function zonedInstant(match) {
        const y = Number(match[1]);
        const m = Number(match[2]);
        const d = Number(match[3]);
        const hh = Number(match[4]);
        const mm = Number(match[5]);
        const ss = Number(match[6] || 0);
        const frac = match[7] ? Number(match[7].padEnd(3, '0').slice(0, 3)) : 0;
        const zone = match[8];
        if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59)
            return NaN;
        let offsetMin = 0;
        if (zone.toUpperCase() !== 'Z') {
            const sign = zone[0] === '-' ? -1 : 1;
            const digits = zone.slice(1).replace(':', '');
            const zh = Number(digits.slice(0, 2));
            const zm = Number(digits.slice(2, 4) || '0');
            if (!Number.isFinite(zh) || !Number.isFinite(zm) || zh > 23 || zm > 59)
                return NaN;
            offsetMin = sign * (zh * 60 + zm);
        }
        const utc = Date.UTC(y, m - 1, d, hh, mm, ss, frac) - offsetMin * 60_000;
        const back = new Date(utc + offsetMin * 60_000);
        if (back.getUTCFullYear() !== y || back.getUTCMonth() + 1 !== m || back.getUTCDate() !== d || back.getUTCHours() !== hh || back.getUTCMinutes() !== mm || back.getUTCSeconds() !== ss || back.getUTCMilliseconds() !== frac)
            return NaN;
        return utc;
    }

    function scheduleInstant(at) {
        const zoned = WITH_ZONE.exec(at);
        if (zoned)
            return zonedInstant(zoned);
        const match = WALL_CLOCK.exec(at);
        if (!match)
            return NaN;
        const y = Number(match[1]);
        const m = Number(match[2]);
        const d = Number(match[3]);
        const hh = Number(match[4]);
        const mm = Number(match[5]);
        const ss = Number(match[6] || 0);
        const frac = match[7] ? Number(match[7].padEnd(3, '0').slice(0, 3)) : 0;
        if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59)
            return NaN;
        const later = zonedTimeToUtc({ y, m, d, hh, mm }, 'Europe/Oslo');
        const earlier = later - 60 * 60 * 1000;
        const utc = sameOsloWall(earlier, y, m, d, hh, mm) ? earlier : later;
        if (!sameOsloWall(utc, y, m, d, hh, mm))
            return NaN;
        return utc + ss * 1000 + frac;
    }

    function dueTime(at, now) {
        if (at === undefined || at === null || at === '')
            return { dueAt: now, future: false };
        if (typeof at !== 'string')
            return { error: true };
        const parsed = scheduleInstant(at.trim());
        if (!Number.isFinite(parsed))
            return { error: true };
        if (parsed > now + YEAR_MS)
            return { error: true };
        if (parsed <= now)
            return { dueAt: now, future: false };
        return { dueAt: parsed, future: true };
    }

    async function buildMail(campaign, person, { now, kind, mode, codeValues = {} }) {
        const ctx = await emailState.renderContext();
        const template = await emailState.templateFor('campaign-base', ctx);
        const base = origin();
        const name = clean(person?.name, 120);
        const html = String(campaign.html || '').trim() ? String(campaign.html).slice(0, HTML_CAP) : template.html;
        const hubFooter = (mode ?? engine.mode().mode) === 'engine';
        const mail = renderEmail({
            subject: clean(campaign.subject, 150) || template.subject,
            preheader: clean(campaign.preheader, 200),
            html,
            kind: 'campaign',
        }, {
            kind,
            now,
            identity: ctx.identity,
            design: ctx.design,
            imageHosts: engine.status().emailConfig?.imageHosts || null,
            hubFooter,
            values: {
                firstName: name.split(/\s+/)[0] || '',
                fullName: name,
                shopName: ctx.name,
                shopUrl: base,
                email: person?.email || '',
                preheader: clean(campaign.preheader, 200),
                ...codeValues,
            },
        });
        return { mail, ctx, base };
    }

    function localClaims(mail) {
        const checked = checkClaims([mail.subject, mail.text, String(mail.html || '').replace(/<[^>]+>/g, ' ')]);
        return checked.ok ? { ok: true } : { ok: false, code: 'regulated', terms: checked.terms };
    }

    async function lintMail(mail) {
        // The hub is the authority while it is sending the mail. A local site, or one with no hub, checks the wording here and makes no call.
        if (engine.mode().mode !== 'engine' || !engine.hub?.linked)
            return localClaims(mail);
        const answer = await engine.hub.lint({ kind: 'campaign', subject: mail.subject, html: mail.html, text: mail.text });
        const body = isPlainObject(answer?.body) ? answer.body : {};
        const terms = (Array.isArray(body.terms) ? body.terms : []).map((term) => clean(term, 80)).filter(Boolean).slice(0, 50);
        if (terms.length)
            return { ok: false, code: 'regulated', terms };
        const links = Array.isArray(body.links) ? body.links : [];
        if (links.some((link) => link && link.ok === false))
            return { ok: false, code: 'link_not_allowed' };
        // A hub that did not check the wording is not a pass: the local list still applies.
        if (body.claimsChecked !== true) {
            const checked = localClaims(mail);
            if (!checked.ok)
                return checked;
        }
        if (Number(answer?.status) === 200 && body.ok !== false)
            return { ok: true };
        return { ok: false, code: 'lint_failed' };
    }

    async function list() {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const allow = allowance();
        const pauses = pauseCounts(readIntents(dataPath).items);
        return ok({ allowed: allow.allowed, reason: allow.reason, items: read().items.map((row) => summary(row, pauses)) });
    }

    async function create(input) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const parsed = parseInput(input);
        if (parsed.error)
            return parsed.error;
        const now = new Date(clock()).toISOString();
        return withCampaigns((data) => {
            const row = {
                id: newId('cmp_'),
                name: parsed.value.name,
                subject: parsed.value.subject || '',
                preheader: parsed.value.preheader || '',
                html: parsed.value.html || '',
                listIds: parsed.value.listIds || [],
                segmentId: parsed.value.segmentId || '',
                ...(parsed.value.codes ? { codes: parsed.value.codes } : {}),
                status: 'draft',
                scheduledAt: '',
                sentAt: '',
                cancelledAt: '',
                audienceCount: 0,
                createdAt: now,
                updatedAt: now,
            };
            data.items.push(row);
            write(data);
            const allow = allowance();
            return { status: 201, body: { ok: true, campaign: publicRow(row, new Map()), allowed: allow.allowed, reason: allow.reason } };
        });
    }

    async function copy(id) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const key = clean(id, 80);
        return withCampaigns((data) => {
            const source = data.items.find((item) => item?.id === key);
            if (!source)
                return fail(404, 'not_found');
            const now = new Date(clock()).toISOString();
            const row = {
                id: newId('cmp_'),
                name: copyName(source.name),
                subject: clean(source.subject, 150),
                preheader: clean(source.preheader, 200),
                html: String(source.html || '').slice(0, HTML_CAP),
                listIds: Array.isArray(source.listIds) ? source.listIds.map((item) => clean(item, 80)).filter(Boolean).slice(0, LIST_CAP) : [],
                segmentId: clean(source.segmentId, 80),
                ...(storedCodes(source) ? { codes: storedCodes(source) } : {}),
                status: 'draft',
                scheduledAt: '',
                sentAt: '',
                cancelledAt: '',
                audienceCount: 0,
                createdAt: now,
                updatedAt: now,
            };
            data.items.push(row);
            write(data);
            const allow = allowance();
            return { status: 201, body: { ok: true, campaign: publicRow(row, new Map()), allowed: allow.allowed, reason: allow.reason } };
        });
    }

    async function get(id) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const row = read().items.find((item) => item?.id === clean(id, 80));
        if (!row)
            return fail(404, 'not_found');
        const allow = allowance();
        const pauses = pauseCounts(readIntents(dataPath).items);
        return ok({ campaign: publicRow(row, pauses), allowed: allow.allowed, reason: allow.reason });
    }

    async function update(id, input) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const parsed = parseInput(input, { partial: true });
        if (parsed.error)
            return parsed.error;
        return withCampaigns((data) => {
            const row = data.items.find((item) => item?.id === clean(id, 80));
            if (!row)
                return fail(404, 'not_found');
            if (row.status !== 'draft')
                return fail(409, 'not_draft');
            Object.assign(row, parsed.value, { updatedAt: new Date(clock()).toISOString() });
            if (row.codes === null)
                delete row.codes;
            write(data);
            const allow = allowance();
            return ok({ campaign: publicRow(row), allowed: allow.allowed, reason: allow.reason });
        });
    }

    async function remove(id) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        return withCampaigns((data) => {
            const key = clean(id, 80);
            const row = data.items.find((item) => item?.id === key);
            if (!row)
                return fail(404, 'not_found');
            if (row.status !== 'draft' && row.status !== 'cancelled')
                return fail(409, 'not_draft');
            data.items = data.items.filter((item) => item?.id !== key);
            write(data);
            return ok({ id: key });
        });
    }

    async function preview(id) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const row = read().items.find((item) => item?.id === clean(id, 80));
        if (!row)
            return fail(404, 'not_found');
        const audience = audienceFor(row.listIds, row.segmentId);
        return ok({
            count: audience.people.length,
            samples: audience.people.slice(0, PREVIEW_SAMPLES).map((person) => maskEmail(person.email)).filter(Boolean),
            ...(audience.reason ? { reason: audience.reason } : {}),
            // The code is a sample only: no discount row is made by a preview.
            ...(storedCodes(row) ? { sampleCode: SAMPLE_CODE } : {}),
        });
    }

    async function send(id, { at, now = clock() } = {}) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const allow = allowance();
        if (!allow.allowed)
            return fail(409, 'campaigns_not_allowed', { reason: allow.reason });
        if (readEmailSettings(dataPath).campaigns?.enabled === false)
            return fail(409, 'campaigns_disabled', { reason: 'disabled' });
        const current = engine.mode();
        if (current.mode !== 'engine' && current.mode !== 'local')
            return fail(409, current.mode === 'legacy' ? 'legacy' : 'paused', { reason: current.reason });
        const timing = dueTime(at, now);
        if (timing.error)
            return fail(400, 'bad_time');
        const key = clean(id, 80);
        const existing = read().items.find((item) => item?.id === key);
        if (!existing)
            return fail(404, 'not_found');
        const blockedSend = refuseSend(existing.status);
        if (blockedSend)
            return blockedSend;
        if (!clean(existing.subject, 150))
            return fail(400, 'missing_subject');
        if (!Array.isArray(existing.listIds) || !existing.listIds.length)
            return fail(400, 'missing_lists');
        const unsetCodes = codesMissing(existing);
        if (unsetCodes)
            return unsetCodes;
        const early = audienceFor(existing.listIds, existing.segmentId);
        if (early.reason)
            return fail(409, early.reason);
        if (!early.people.length)
            return fail(409, 'empty_audience');
        if (early.people.length > MAX_RECIPIENTS)
            return fail(409, 'too_many', { count: early.people.length, limit: MAX_RECIPIENTS });
        if (read().items.filter((item) => RUNNING.has(item.status)).length >= MAX_RUNNING)
            return fail(409, 'campaign_running');
        // The check and the lint see the sample code, so a mail made of the code fields is judged as it will read.
        const codes = storedCodes(existing);
        const built = await buildMail(existing, { name: '', email: '' }, { now, kind: 'campaign', codeValues: codes ? sampleCodeValues(codes, now) : {} });
        if (!built.base)
            return fail(409, 'no_origin');
        if (!built.mail.check.ok)
            return fail(422, 'quality', { errors: built.mail.check.errors });
        const lint = await lintMail(built.mail);
        if (!lint.ok)
            return fail(lint.code === 'regulated' || lint.code === 'link_not_allowed' ? 422 : 502, lint.code, lint.terms ? { terms: lint.terms } : {});
        const seenAt = existing.updatedAt;
        return withCampaigns((data) => {
            const row = data.items.find((item) => item?.id === key);
            if (!row || row.updatedAt !== seenAt)
                return fail(409, 'stale');
            const blockedNow = refuseSend(row.status);
            if (blockedNow)
                return blockedNow;
            if (data.items.filter((item) => RUNNING.has(item.status)).length >= MAX_RUNNING)
                return fail(409, 'campaign_running');
            const audience = audienceFor(row.listIds, row.segmentId);
            if (audience.reason)
                return fail(409, audience.reason);
            const people = audience.people;
            if (!people.length)
                return fail(409, 'empty_audience');
            if (people.length > MAX_RECIPIENTS)
                return fail(409, 'too_many', { count: people.length, limit: MAX_RECIPIENTS });
            const isoNow = new Date(now).toISOString();
            const dueAt = new Date(timing.dueAt).toISOString();
            const wanted = new Set(people.map((person) => person.email));
            // A crash can leave rows from the previous audience. Close the ones this send no longer includes.
            closeIntentRows(dataPath, (intent) => intent?.kind === CAMPAIGN_KIND && intent.campaignId === row.id && !wanted.has(normalizeAddress(intent.email)), { at: isoNow, reason: 'audience' });
            // An expired campaign's rows are already closed. Drop them so the same recipients can be queued again.
            if (row.status === 'expired')
                dropClosedCampaignRows(dataPath, row.id);
            // Open rows left by a crash keep their old due time. The new schedule replaces it, sooner or later.
            retimeOpenCampaignRows(dataPath, row.id, timing.dueAt);
            appendIntentRows(dataPath, people.map((person) => campaignIntentRow({
                id: intentId(row.id, person.email),
                email: person.email,
                campaignId: row.id,
                dueAt: timing.dueAt,
                now,
            })));
            row.status = timing.future ? 'scheduled' : 'sending';
            row.scheduledAt = timing.future ? dueAt : '';
            row.startedAt = timing.future ? '' : isoNow;
            row.sentAt = '';
            row.cancelledAt = '';
            row.audienceCount = people.length;
            row.sentCount = 0;
            row.skippedCount = 0;
            row.expiredCount = 0;
            row.refusedCount = 0;
            row.failReasons = [];
            delete row.reason;
            row.updatedAt = isoNow;
            write(data);
            return ok({ id: row.id, status: row.status, count: people.length, scheduledAt: row.scheduledAt });
        });
    }

    async function cancel(id, now = clock()) {
        const blocked = await gate({ feature: false });
        if (blocked)
            return blocked;
        return withCampaigns((data) => {
            const row = data.items.find((item) => item?.id === clean(id, 80));
            if (!row)
                return fail(404, 'not_found');
            if (!RUNNING.has(row.status) && row.status !== 'cancelled')
                return fail(409, 'not_sending');
            const already = row.status === 'cancelled';
            const iso = new Date(now).toISOString();
            if (!already) {
                row.status = 'cancelled';
                row.cancelledAt = iso;
                row.updatedAt = iso;
                write(data);
            }
            const stopped = closeIntentRows(dataPath, (intent) => intent?.kind === CAMPAIGN_KIND && intent.campaignId === row.id, { at: iso, reason: 'cancelled' });
            return ok({ id: row.id, status: 'cancelled', already, stopped });
        });
    }

    async function results(id) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const row = read().items.find((item) => item?.id === clean(id, 80));
        if (!row)
            return fail(404, 'not_found');
        const answer = await engine.hub.stats({ campaignId: row.id });
        const stats = Number(answer?.status) === 200 && isPlainObject(answer.body) ? answer.body : null;
        return ok({ id: row.id, status: row.status, stats });
    }

    async function testSend(id, { to = '', actorEmail = '', now = clock() } = {}) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const row = read().items.find((item) => item?.id === clean(id, 80));
        if (!row)
            return fail(404, 'not_found');
        const address = normalizeAddress(to || actorEmail);
        if (!address)
            return fail(400, 'bad_recipient');
        const unsetCodes = codesMissing(row);
        if (unsetCodes)
            return unsetCodes;
        // A test mail shows the sample code; it makes no discount row.
        const codes = storedCodes(row);
        const built = await buildMail(row, { name: '', email: '' }, { now, kind: 'test', codeValues: codes ? sampleCodeValues(codes, now) : {} });
        if (!built.base)
            return fail(409, 'no_origin');
        if (!built.mail.check.ok)
            return fail(422, 'quality', { errors: built.mail.check.errors });
        const answer = await engine.sendRendered({ to: address, subject: built.mail.subject, html: built.mail.html, text: built.mail.text });
        return { status: answer.status || 502, body: answer.body || { ok: false } };
    }

    /** The site's language for a draft's copy: 'en' when the e-mail settings say so, else 'nb'. */
    async function localeOf() {
        try {
            return (await emailState.renderContext())?.emailSettings?.language === 'en' ? 'en' : 'nb';
        }
        catch {
            return 'nb';
        }
    }

    /**
     * A draft campaign from a published post. It goes through create, so every check of a new campaign
     * applies. Errors are { ok: false, error }: post_not_found, or the draft's own reason.
     */
    async function createFromPost({ postId = '', slug = '' } = {}) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const id = clean(postId, 80);
        const key = clean(slug, 200);
        const post = id ? store?.getPostById?.(id) : key ? store?.getPostBySlug?.(key) : null;
        if (!post)
            return { ok: false, error: 'post_not_found' };
        const made = draftFromPost(post, { origin: origin(), locale: await localeOf() });
        if (!made.ok)
            return { ok: false, error: made.error };
        return create({ name: made.draft.name, subject: made.draft.subject, preheader: made.draft.preheader, html: made.draft.html, listIds: [] });
    }

    /** The best-case time of a send to this campaign's audience. Sends nothing and writes nothing. */
    async function estimate(id) {
        const blocked = await gate();
        if (blocked)
            return blocked;
        const row = read().items.find((item) => item?.id === clean(id, 80));
        if (!row)
            return fail(404, 'not_found');
        const audience = audienceFor(row.listIds, row.segmentId);
        const count = audience.people.length;
        const timing = estimateDelivery({ count, now: clock(), holdMs: STALE_HOLD_MS });
        if (!timing.ok)
            return fail(409, timing.error);
        return ok({
            count,
            ticks: timing.ticks,
            minutes: timing.minutes,
            finishAt: timing.finishAt,
            withinHold: timing.withinHold,
            bestCase: timing.bestCase,
            ...(audience.reason ? { reason: audience.reason } : {}),
        });
    }

    /** Record why a step could not be built, on the step, as a failed send does. */
    function noteStepError(ctx, step, reason) {
        ctx.update((intentRow) => {
            const current = (intentRow.steps || []).find((item) => item?.i === step?.i);
            if (current)
                current.lastError = reason;
        });
    }

    async function render(intent, step, ctx) {
        const campaign = read().items.find((item) => item?.id === intent?.campaignId);
        if (!campaign || campaign.status === 'cancelled')
            return { stop: 'cancelled' };
        if (!RUNNING.has(campaign.status))
            return { pause: 'not_started' };
        // Any hold, not a mark on the row. The latest of the real start, the due time and the hub's
        // retry, so a late start keeps its tail and a 429 still sends when the hub said.
        let since = NaN;
        for (const value of [campaign.startedAt, step?.dueAt, step?.retryAt]) {
            const parsed = Date.parse(value || '');
            if (Number.isFinite(parsed) && !(since >= parsed))
                since = parsed;
        }
        if (Number.isFinite(since) && ctx.now - since > STALE_HOLD_MS) {
            // Under the write lock like every other intents.json writer (lease.js); a busy lock pauses the row and the next tick retries.
            engine.lease.unfenced(() => closeIntentRows(dataPath, (row) => row?.kind === CAMPAIGN_KIND && row.campaignId === campaign.id, { at: new Date(ctx.now).toISOString(), reason: 'expired' }));
            return { stop: 'expired' };
        }
        // The hub no longer allows this kind: pause the row and do not call it, so other mail keeps moving.
        if (!allowance().allowed)
            return { pause: 'not_allowed' };
        const row = customers?.get?.(intent.email);
        if (!row || eligibility(row) !== 'eligible' || engine.isSuppressed?.(intent.email, CAMPAIGN_KIND))
            return { stop: 'not_eligible' };
        // Leave "scheduled" before the build, so a mail that cannot be built is not still waiting on the clock.
        if (campaign.status === 'scheduled') {
            withCampaigns((data) => {
                const current = data.items.find((item) => item?.id === campaign.id);
                if (current?.status === 'scheduled') {
                    current.status = 'sending';
                    current.startedAt = new Date(ctx.now).toISOString();
                    current.updatedAt = current.startedAt;
                    write(data);
                }
                return null;
            });
        }
        // A mail that uses a code field gets its recipient's own code. The mail is built and checked with the sample
        // code first, so a mail that cannot be sent leaves no discount row; a campaign that uses no code field makes none.
        let codeValues = {};
        if (codeFieldsUsed(campaign).length) {
            const spec = storedCodes(campaign);
            // The send is refused up front for this; a campaign edited or damaged since then must not send an empty code either.
            if (!spec) {
                noteStepError(ctx, step, 'codes_missing');
                throw Object.assign(new Error('the mail uses a code field, but the campaign has no valid codes setting'), { code: 'codes_missing' });
            }
            const trial = await buildMail(campaign, row, { now: ctx.now, kind: 'campaign', mode: ctx.mode, codeValues: sampleCodeValues(spec, ctx.now) });
            if (!trial.base)
                throw Object.assign(new Error('the site has no address yet'), { code: 'no_origin' });
            if (!trial.mail.check.ok)
                throw Object.assign(new Error('the campaign mail does not pass the quality check'), { code: 'quality' });
            // This recipient's own code, made only now that the mail is going to them. A retry finds the same row.
            const made = codeValuesFor(campaign, intent.email, ctx.now);
            if (!made.ok) {
                // The step keeps the reason, as a failed send does. The mail is not sent without its code.
                noteStepError(ctx, step, made.error);
                throw Object.assign(new Error('the campaign code could not be made'), { code: made.error });
            }
            codeValues = made.values;
        }
        const built = await buildMail(campaign, row, { now: ctx.now, kind: 'campaign', mode: ctx.mode, codeValues });
        if (!built.base)
            throw Object.assign(new Error('the site has no address yet'), { code: 'no_origin' });
        if (!built.mail.check.ok)
            throw Object.assign(new Error('the campaign mail does not pass the quality check'), { code: 'quality' });
        const name = clean(row.name, 120);
        return {
            payload: {
                to: { email: intent.email, ...(name ? { name } : {}) },
                subject: built.mail.subject,
                html: built.mail.html,
                text: built.mail.text,
                consent: consentFor(row),
                sender: built.ctx.identity,
                campaignId: campaign.id,
            },
        };
    }

    function tally(campaignId, intents) {
        let sent = 0;
        let skipped = 0;
        let refused = 0;
        let expired = 0;
        let open = false;
        const reasons = new Set();
        for (const row of intents) {
            if (row?.campaignId !== campaignId)
                continue;
            const steps = Array.isArray(row.steps) ? row.steps : [];
            const pending = steps.some((step) => step?.result === 'pending');
            if (OPEN_STATUSES.includes(row.status) && pending) {
                open = true;
                continue;
            }
            if (steps.some((step) => step?.result === 'sent') || row.status === 'done' || row.closeReason === 'sent') {
                sent += 1;
                continue;
            }
            if (row.closeReason === 'expired') {
                expired += 1;
                continue;
            }
            if (steps.some((step) => step?.result === 'failed') || row.closeReason === 'refused') {
                refused += 1;
                for (const step of steps) {
                    const errorText = clean(step?.lastError, 60);
                    if (errorText)
                        reasons.add(errorText);
                }
                continue;
            }
            skipped += 1;
        }
        return { open, sent, skipped, refused, expired, failReasons: [...reasons].sort() };
    }

    function intentsOrNull() {
        try {
            return readIntentsStrict(dataPath).items;
        }
        catch {
            return null;
        }
    }

    /** A running campaign with nothing left to send is finished, so a skipped or refused last row cannot block the next one. A damaged intent file is left alone. */
    function finish(at) {
        if (!existsSync(file))
            return;
        const running = read().items.filter((row) => RUNNING.has(row?.status));
        if (!running.length)
            return;
        const intents = intentsOrNull();
        if (!intents)
            return;
        if (!running.some((row) => !tally(row.id, intents).open))
            return;
        withCampaigns((data) => {
            const again = intentsOrNull();
            if (!again)
                return null;
            let changed = false;
            for (const row of data.items) {
                if (!RUNNING.has(row?.status))
                    continue;
                const latest = tally(row.id, again);
                if (latest.open)
                    continue;
                const status = latest.sent > 0 ? 'sent' : (latest.expired > 0 && latest.refused === 0 ? 'expired' : 'failed');
                row.status = status;
                row.sentAt = at;
                row.updatedAt = at;
                row.sentCount = latest.sent;
                row.skippedCount = latest.skipped;
                row.expiredCount = latest.expired;
                row.refusedCount = latest.refused;
                row.failReasons = status === 'failed' ? latest.failReasons : [];
                delete row.reason;
                changed = true;
            }
            if (changed)
                write(data);
            return null;
        });
    }

    function sent(_intent, _step, info) {
        finish(info?.at || new Date(clock()).toISOString());
    }

    /**
     * Removes the campaign code rows that ended more than 30 days ago (campaign-codes.js), with the tick's index when it
     * holds one. It runs at the end of a tick, after the tick's recipients, and it cannot fail the tick: a failure is
     * logged with its error code only, never the message, since a message can quote a row.
     */
    function sweepCodes(now, index) {
        try {
            sweepExpiredCampaignCodes({ shop, now, index });
        }
        catch (error) {
            const reason = /^[A-Z0-9_]{1,40}$/.test(String(error?.code ?? '')) ? error.code : 'error';
            console.warn(`[cms] The campaign code sweep failed (${reason}).`);
        }
    }

    function sweep(info) {
        // The end of a tick: the next one reads the discount rows again. The tick's own index, when it is for this db,
        // goes to the code sweep, which drops the rows it removes from it.
        const held = rowsRead && rowsRead.index.db === shop?.db ? rowsRead.index : null;
        rowsRead = null;
        sweepCodes(Math.min(Number.isFinite(info?.now) ? info.now : clock(), clock()), held);
        finish(info?.at || new Date(clock()).toISOString());
    }

    function expired(now) {
        if (!existsSync(file))
            return [];
        return read().items.filter((row) => {
            if (!row || (row.status !== 'sent' && row.status !== 'cancelled' && row.status !== 'failed' && row.status !== 'expired'))
                return false;
            const at = Date.parse(row.updatedAt || row.sentAt || row.cancelledAt || '');
            return Number.isFinite(at) && now - at > INTENT_CONSENT_KEEP_MS;
        });
    }

    function mentions(row, match) {
        return TEXT_FIELDS.some((field) => match.test(row?.[field]));
    }

    function eraseAddress(address) {
        if (!existsSync(file))
            return 0;
        const match = addressMatcher(address);
        return engine.lease.unfenced(() => {
            const data = readOrThrow();
            let changed = 0;
            for (const row of data.items) {
                // Replace the address in each text field. A newline or a tab is a boundary the JSON text would hide.
                // Deleting the campaign would stop a send that only mentioned the address.
                if (!row || !mentions(row, match))
                    continue;
                let rowChanged = false;
                for (const field of TEXT_FIELDS) {
                    const next = match.replace(row[field], '[e-post]');
                    if (next !== row[field]) {
                        row[field] = next;
                        rowChanged = true;
                    }
                }
                if (rowChanged)
                    changed += 1;
            }
            if (changed)
                write(data);
            return changed;
        });
    }

    if (typeof engine.onErase === 'function')
        engine.onErase((address) => eraseAddress(address));
    if (typeof engine.onExport === 'function')
        engine.onExport((address) => {
            if (!existsSync(file))
                return [];
            const match = addressMatcher(address);
            const items = readOrThrow().items.filter((row) => mentions(row, match));
            const pauses = pauseCounts(readIntents(dataPath).items);
            return items.map((row) => publicRow(row, pauses));
        });
    if (typeof engine.onRetentionCandidates === 'function')
        engine.onRetentionCandidates((now) => expired(now).map((row) => ({ ref: clean(row.id, 80), email: '' })));
    if (typeof engine.onRetention === 'function') {
        engine.onRetention((now) => {
            const gone = new Set(expired(now).map((row) => row.id));
            if (!gone.size)
                return 0;
            return engine.lease.unfenced(() => {
                const data = read();
                const kept = data.items.filter((row) => !gone.has(row.id));
                const removed = data.items.length - kept.length;
                if (removed)
                    write({ items: kept });
                return removed;
            });
        });
    }
    registerCampaignRenderer(engine, { render, sent, sweep });

    return { list, create, copy, get, update, remove, preview, send, cancel, results, testSend, allowance, audienceFor, createFromPost, estimate };
}
