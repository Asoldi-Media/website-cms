/**
 * Saved segments for campaigns (docs/email.md).
 *
 * A segment is a named set of filters in {dataPath}/cms/email/segments.json:
 *   { id, name, filters, createdAt, updatedAt }
 * It stores filters only: no address, no contact name and no contact id. The audience is still
 * the eligible contacts on the campaign's lists; applySegment only keeps the ones that match.
 * There is no consent filter. Eligibility stays with selectAudience.
 *
 * Every write is a read-modify-write under segments.json.lock. A missing file is an empty list.
 * A file that is there and cannot be read is an empty list on read and an error on write, so a
 * damaged file is never replaced with an empty one. A row that is not a plain object is that same
 * unreadable file, and list reports damaged, so a later save cannot drop the row and hide it.
 * A row whose filters are missing, not an object, or refused by normalizeFilters is unreadable:
 * get returns null and list sets damaged. A write is then refused and the file is left unchanged.
 * Only a stored {} means no extra filter.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';
import { acquireWaiting, createFileLock } from '../file-lock.js';
import { newId } from '../shop/db.js';
import { selectAudience } from './campaigns.js';
import { emailDataDir } from './hub.js';
import { normalizeAddress } from './index.js';
import { maskEmail } from './recovery.js';

const MAX_SEGMENTS = 50;
const NAME_MAX = 80;
const TAG_MAX = 20;
const TAG_LEN = 40;
const LIST_MAX = 50;
const LIST_LEN = 80;
const ORDER_MAX = 1000;
const DAY_MAX = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;
const PREVIEW_CAP = 5;
const LOCK_WAIT_MS = 200;
const DROPPED_MAX = 10;
const DROPPED_LEN = 40;
const FILTER_KEYS = new Set(['orders', 'lastOrder', 'tags', 'listIds']);
/** Lower-cased tag text that is never a match, so a prototype name cannot hit a contact. */
const NEVER_TAG = new Set(['__proto__', 'constructor', 'tostring']);

/** The first `max` characters (code points), so a cut never splits a surrogate pair. */
function clip(text, max) {
    // max code points never need more than 2 * max UTF-16 units, so a long input is not copied whole.
    return Array.from(text.slice(0, max * 2)).slice(0, max).join('');
}

function clean(value, max = 80) {
    return clip(String(value ?? '').trim(), max);
}

function cleanName(value) {
    return String(value ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').trim();
}

/** A key named in an error: no controls or bidi overrides, and short enough to print. */
function droppedKey(key) {
    return clip(key.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, ''), DROPPED_LEN);
}

function plain(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function has(object, key) {
    return plain(object) && Object.hasOwn(object, key);
}

function bad(field) {
    return { ok: false, code: 'bad_value', field };
}

function intIn(value, min, max) {
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function readOrders(value) {
    if (!plain(value))
        return bad('orders');
    const out = {};
    if (has(value, 'min')) {
        if (!intIn(value.min, 0, ORDER_MAX))
            return bad('orders.min');
        out.min = value.min;
    }
    if (has(value, 'max')) {
        if (!intIn(value.max, 0, ORDER_MAX))
            return bad('orders.max');
        out.max = value.max;
    }
    if (out.min !== undefined && out.max !== undefined && out.min > out.max)
        return bad('orders');
    return { ok: true, value: out.min === undefined && out.max === undefined ? null : out };
}

function readLastOrder(value) {
    if (!plain(value))
        return bad('lastOrder');
    const within = has(value, 'withinDays');
    const older = has(value, 'olderThanDays');
    if (within && older)
        return bad('lastOrder');
    if (!within && !older)
        return { ok: true, value: null };
    if (within) {
        if (!intIn(value.withinDays, 1, DAY_MAX))
            return bad('lastOrder.withinDays');
        return { ok: true, value: { withinDays: value.withinDays } };
    }
    if (!intIn(value.olderThanDays, 1, DAY_MAX))
        return bad('lastOrder.olderThanDays');
    return { ok: true, value: { olderThanDays: value.olderThanDays } };
}

function readTagList(value, field) {
    if (!Array.isArray(value) || value.length > TAG_MAX)
        return bad(field);
    const out = [];
    const seen = Object.create(null);
    for (const item of value) {
        if (typeof item !== 'string')
            return bad(field);
        const tag = item.trim().toLowerCase();
        if (!tag || tag.length > TAG_LEN)
            return bad(field);
        if (!Object.hasOwn(seen, tag)) {
            seen[tag] = true;
            out.push(tag);
        }
    }
    return { ok: true, values: out };
}

function readTags(value) {
    if (!plain(value))
        return bad('tags');
    const out = {};
    if (has(value, 'any')) {
        const any = readTagList(value.any, 'tags.any');
        if (!any.ok)
            return any;
        out.any = any.values;
    }
    if (has(value, 'all')) {
        const all = readTagList(value.all, 'tags.all');
        if (!all.ok)
            return all;
        out.all = all.values;
    }
    if (out.any === undefined && out.all === undefined)
        return { ok: true, value: null };
    return { ok: true, value: out };
}

function readListIds(value) {
    if (!Array.isArray(value) || value.length > LIST_MAX)
        return bad('listIds');
    const out = [];
    const seen = Object.create(null);
    for (const item of value) {
        if (typeof item !== 'string')
            return bad('listIds');
        const id = item.trim();
        if (!id || id.length > LIST_LEN)
            return bad('listIds');
        if (!Object.hasOwn(seen, id)) {
            seen[id] = true;
            out.push(id);
        }
    }
    return { ok: true, value: out };
}

/**
 * Unknown keys are dropped when a known key remains. A body whose keys are all unknown is refused
 * ({ ok:false, code:'unknown_keys', field:'filters', dropped, droppedMore? }) so it cannot be stored
 * as {}. dropped is the first 10 keys, each printable and at most 40 characters. droppedMore is
 * true only when some keys were left out. A value that is present and not valid refuses the whole
 * body ({ ok:false, code:'bad_value', field }); it is never clamped or omitted. {} is kept: no extra filter.
 */
export function normalizeFilters(raw) {
    if (!plain(raw))
        return bad('filters');
    const filters = {};
    if (has(raw, 'orders')) {
        const orders = readOrders(raw.orders);
        if (!orders.ok)
            return orders;
        if (orders.value)
            filters.orders = orders.value;
    }
    if (has(raw, 'lastOrder')) {
        const lastOrder = readLastOrder(raw.lastOrder);
        if (!lastOrder.ok)
            return lastOrder;
        if (lastOrder.value)
            filters.lastOrder = lastOrder.value;
    }
    if (has(raw, 'tags')) {
        const tags = readTags(raw.tags);
        if (!tags.ok)
            return tags;
        if (tags.value)
            filters.tags = tags.value;
    }
    if (has(raw, 'listIds')) {
        const listIds = readListIds(raw.listIds);
        if (!listIds.ok)
            return listIds;
        filters.listIds = listIds.value;
    }
    const unknown = Object.keys(raw).filter((key) => !FILTER_KEYS.has(key));
    if (unknown.length && !Object.keys(raw).some((key) => FILTER_KEYS.has(key))) {
        const dropped = unknown.slice(0, DROPPED_MAX).map(droppedKey);
        const refused = { ok: false, code: 'unknown_keys', field: 'filters', dropped };
        if (unknown.length > DROPPED_MAX)
            refused.droppedMore = true;
        return refused;
    }
    return { ok: true, filters };
}

function orderCount(row) {
    const n = row?.orderCount;
    return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

/** Milliseconds since the last order, or null when the contact has no order. */
function orderAge(row, now) {
    if (!(orderCount(row) > 0))
        return null;
    const at = Date.parse(row?.lastOrderAt || '');
    if (!Number.isFinite(at) || !Number.isFinite(now))
        return null;
    return now - at;
}

function ordersMatch(row, orders) {
    const count = orderCount(row);
    if (orders.min !== undefined && count < orders.min)
        return false;
    if (orders.max !== undefined && count > orders.max)
        return false;
    return true;
}

function lastOrderMatch(row, rule, now) {
    const age = orderAge(row, now);
    if (age === null)
        return false;
    if (rule.withinDays !== undefined)
        return age <= rule.withinDays * DAY_MS;
    if (rule.olderThanDays !== undefined)
        return age >= rule.olderThanDays * DAY_MS;
    return false;
}

function tagSet(row) {
    const set = Object.create(null);
    const tags = Array.isArray(row?.tags) ? row.tags : [];
    for (const tag of tags) {
        if (typeof tag !== 'string')
            continue;
        const key = tag.trim().toLowerCase();
        if (key)
            set[key] = true;
    }
    return set;
}

function tagHit(tag, have) {
    return !NEVER_TAG.has(tag) && Object.hasOwn(have, tag);
}

function tagsMatch(row, tags) {
    const have = tagSet(row);
    if (Array.isArray(tags.any) && !tags.any.some((tag) => tagHit(tag, have)))
        return false;
    if (Array.isArray(tags.all) && !tags.all.every((tag) => tagHit(tag, have)))
        return false;
    return true;
}

function indexCustomers(customers) {
    const byEmail = Object.create(null);
    for (const row of Array.isArray(customers) ? customers : []) {
        const email = normalizeAddress(row?.email);
        if (email && !Object.hasOwn(byEmail, email))
            byEmail[email] = row;
    }
    return byEmail;
}

function indexLeads(leads) {
    const byEmail = Object.create(null);
    for (const lead of Array.isArray(leads) ? leads : []) {
        const email = normalizeAddress(lead?.email);
        const listId = clean(lead?.listId, LIST_LEN);
        if (!email || !listId)
            continue;
        let lists = byEmail[email];
        if (!lists) {
            lists = Object.create(null);
            byEmail[email] = lists;
        }
        lists[listId] = true;
    }
    return byEmail;
}

function listsMatch(email, listIds, byEmail) {
    const lists = byEmail[email];
    if (!lists)
        return false;
    return listIds.some((id) => Object.hasOwn(lists, id));
}

function matches(row, email, filters, leadsByEmail, now) {
    if (filters.orders && !ordersMatch(row, filters.orders))
        return false;
    if (filters.lastOrder && !lastOrderMatch(row, filters.lastOrder, now))
        return false;
    if (filters.tags && !tagsMatch(row, filters.tags))
        return false;
    if (filters.listIds && !listsMatch(email, filters.listIds, leadsByEmail))
        return false;
    return true;
}

/**
 * The subset of `people` (already chosen by selectAudience) whose customer row matches every
 * filter, in the same order. Empty filters keep every person who has a customer row. A person
 * with no customer row is dropped. The result is only addresses that were in `people`.
 */
export function applySegment({ people, customers, leads, segment, now } = {}) {
    const normalized = normalizeFilters(plain(segment?.filters) ? segment.filters : null);
    if (!normalized.ok)
        return [];
    const filters = normalized.filters;
    const rows = indexCustomers(customers);
    const leadsByEmail = filters.listIds ? indexLeads(leads) : null;
    const at = Number(now);
    const out = [];
    for (const person of Array.isArray(people) ? people : []) {
        const email = normalizeAddress(person?.email);
        if (!email || !Object.hasOwn(rows, email))
            continue;
        if (!matches(rows[email], email, filters, leadsByEmail, at))
            continue;
        out.push(person);
    }
    return out;
}

/** Count and at most five masked addresses: the list audience, then the segment.
 *  Without a suppressed function the preview is empty, so a missing opt-out check cannot let anyone through.
 */
export function previewSegment({ leads, customers, listIds, segment, now, suppressed } = {}) {
    if (typeof suppressed !== 'function')
        return { count: 0, samples: [] };
    const people = selectAudience({ leads, customers, listIds, suppressed });
    const matched = applySegment({ people, customers, leads, segment, now });
    const samples = [];
    for (const person of matched) {
        if (samples.length >= PREVIEW_CAP)
            break;
        const masked = maskEmail(person?.email);
        if (masked)
            samples.push(masked);
    }
    return { count: matched.length, samples };
}

/** {dataPath}/cms/email/segments.json */
export function emailSegmentsPath(dataPath) {
    return join(emailDataDir(dataPath), 'segments.json');
}

function toStored(row) {
    const id = clean(row?.id, NAME_MAX);
    const name = cleanName(row?.name);
    if (!id || !name)
        return null;
    // A missing or non-object value is not the empty marker. Only a stored {} is.
    if (!plain(row.filters))
        return null;
    const normalized = normalizeFilters(row.filters);
    if (!normalized.ok)
        return null;
    return {
        id,
        name: clip(name, NAME_MAX),
        filters: normalized.filters,
        createdAt: clean(row.createdAt, 40),
        updatedAt: clean(row.updatedAt, 40),
    };
}

/** Normalized rows, or null when any row cannot be stored. Callers must not drop that row. */
function storedItems(items) {
    const out = [];
    for (const row of Array.isArray(items) ? items : []) {
        const stored = toStored(row);
        if (!stored)
            return null;
        out.push(stored);
    }
    return out;
}

/**
 * Segments of one site. deps: dataPath, clock. Answers { ok:true, ... } or { ok:false, code, field? }.
 */
export function createSegmentStore({ dataPath, clock = () => Date.now() } = {}) {
    const file = emailSegmentsPath(dataPath);
    const lock = createFileLock(`${file}.lock`, { staleMs: 30_000, clock: () => Date.now() });

    function read() {
        try {
            return readOrThrow();
        }
        catch (error) {
            return error?.damaged === true
                ? { version: 1, items: [], damaged: true }
                : { version: 1, items: [] };
        }
    }

    function readOrThrow() {
        if (!existsSync(file))
            return { version: 1, items: [] };
        let raw;
        try {
            raw = JSON.parse(readFileSync(file, 'utf8'));
        }
        catch (error) {
            throw Object.assign(new Error('The segment file could not be read.'), { code: 'segments_unreadable', cause: error });
        }
        if (!plain(raw) || !Array.isArray(raw.items))
            throw Object.assign(new Error('The segment file could not be read.'), { code: 'segments_unreadable' });
        // Dropping the row here would let the next save rewrite the file without it.
        if (raw.items.some((row) => !plain(row)))
            throw Object.assign(new Error('The segment file could not be read.'), { code: 'segments_unreadable', damaged: true });
        return { version: 1, items: raw.items };
    }

    function write(data) {
        const items = storedItems(data?.items);
        if (items === null)
            throw Object.assign(new Error('The segment file could not be read.'), { code: 'segments_unreadable' });
        writeJsonAtomic(file, { version: 1, items });
    }

    function change(fn) {
        let held = false;
        try {
            held = acquireWaiting(lock, { waitMs: LOCK_WAIT_MS, stepMs: 5 });
        }
        catch {
            held = false;
        }
        if (!held)
            return { ok: false, code: 'busy' };
        try {
            const data = readOrThrow();
            if (storedItems(data.items) === null)
                return { ok: false, code: 'unreadable' };
            return fn(data);
        }
        catch (error) {
            if (error?.code === 'segments_unreadable')
                return { ok: false, code: 'unreadable' };
            throw error;
        }
        finally {
            lock.release();
        }
    }

    function parseBody(body, partial) {
        if (!plain(body))
            return bad('body');
        const out = { ok: true };
        if (!partial || has(body, 'name')) {
            if (has(body, 'name') && typeof body.name !== 'string')
                return bad('name');
            const name = cleanName(has(body, 'name') ? body.name : '');
            if (!name)
                return { ok: false, code: 'missing_name', field: 'name' };
            if (Array.from(name).length > NAME_MAX)
                return bad('name');
            out.name = name;
        }
        if (!partial || has(body, 'filters')) {
            const normalized = normalizeFilters(has(body, 'filters') ? body.filters : {});
            if (!normalized.ok)
                return normalized;
            out.filters = normalized.filters;
        }
        return out;
    }

    function create(body) {
        const parsed = parseBody(body, false);
        if (!parsed.ok)
            return parsed;
        return change((data) => {
            if (data.items.length >= MAX_SEGMENTS)
                return { ok: false, code: 'limit' };
            const at = new Date(clock()).toISOString();
            const row = { id: newId('seg_'), name: parsed.name, filters: parsed.filters, createdAt: at, updatedAt: at };
            data.items.push(row);
            write(data);
            return { ok: true, segment: toStored(row) };
        });
    }

    function update(id, body) {
        const parsed = parseBody(body, true);
        if (!parsed.ok)
            return parsed;
        const key = clean(id, NAME_MAX);
        if (!key)
            return { ok: false, code: 'not_found' };
        return change((data) => {
            const row = data.items.find((item) => clean(item?.id, NAME_MAX) === key);
            if (!row)
                return { ok: false, code: 'not_found' };
            if (parsed.name !== undefined)
                row.name = parsed.name;
            if (parsed.filters !== undefined)
                row.filters = parsed.filters;
            row.updatedAt = new Date(clock()).toISOString();
            write(data);
            const segment = toStored(row);
            return segment ? { ok: true, segment } : { ok: false, code: 'bad_segment' };
        });
    }

    function remove(id) {
        const key = clean(id, NAME_MAX);
        if (!key)
            return { ok: false, code: 'not_found' };
        return change((data) => {
            const next = data.items.filter((item) => clean(item?.id, NAME_MAX) !== key);
            if (next.length === data.items.length)
                return { ok: false, code: 'not_found' };
            data.items = next;
            write(data);
            return { ok: true, id: key };
        });
    }

    function get(id) {
        const key = clean(id, NAME_MAX);
        const row = read().items.find((item) => clean(item?.id, NAME_MAX) === key);
        if (!row)
            return { ok: false, code: 'not_found' };
        const segment = toStored(row);
        return segment ? { ok: true, segment } : null;
    }

    function list() {
        const data = read();
        const items = [];
        let damaged = data.damaged === true;
        for (const row of data.items) {
            const segment = toStored(row);
            if (!segment) {
                damaged = true;
                continue;
            }
            items.push(segment);
        }
        return damaged ? { ok: true, items, damaged: true } : { ok: true, items };
    }

    return { create, update, remove, get, list };
}
