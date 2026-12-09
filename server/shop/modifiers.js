/**
 * Menu modifiers. Pure: option groups, whether a selection is allowed, and its extra price.
 * An older product stores a flat extra list. An empty group list, or one that normalises to
 * nothing (for example [{}]), is read as that one optional group.
 *
 * Prices use the same rounding as pricing: at most 2 decimals, via toMinor (half away from
 * zero on the minor-unit value). A blank or unreadable price stays on the choice and is
 * marked unavailable, so it is never orderable and adds nothing; 0 is a free orderable choice.
 * A price whose minor value is not a safe integer, or whose major is above 10_000_000, is
 * blank (not stored).
 *
 * min and max are clamped to the number of choices. required with max 0 becomes max 1.
 * Mode "one" with min 1 is required.
 *
 * An explicit id is stored trimmed and unchanged, with no de-dupe suffix (a repeat is dropped).
 * Only a name-derived id, the legacy extra name, gets a "-2" suffix, and it is cut at 80
 * characters, the length pricing matches. Display names are cut at 60. Removing the first of
 * two same-named legacy extras renames the second; re-validate stored selections when a group
 * is edited.
 * Names and ids are plain text; the renderer must escape them.
 */
import { fromMinor, parseMajor, toMinor } from './money.js';

const MAX_GROUPS = 8;
const MAX_CHOICES = 30;
const MAX_NAME = 60;
const MAX_ID = 80;
const MAX_MAJOR = 10_000_000;

function trimmed(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

/** Major-unit price at pricing's cents, or blank. Negative, unreadable, unsafe, and over-cap amounts are blank. */
function choicePrice(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const n = parseMajor(value);
  if (n == null || n < 0) return '';
  const minor = toMinor(n);
  if (!Number.isSafeInteger(minor) || minor < 0) return '';
  const major = fromMinor(minor);
  if (major > MAX_MAJOR) return '';
  return major;
}

function bound(value, fallback, lo, hi) {
  let n = value;
  if (typeof n === 'string') {
    if (!n.trim()) return fallback;
    n = Number(n);
  }
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.floor(n)));
}

function flag(value) {
  if (value === true || value === 1) return true;
  return typeof value === 'string' && value.trim().toLowerCase() === 'true';
}

function placeId(raw, used, derived) {
  const full = trimmed(raw);
  if (!full) return '';
  const id = derived ? full.slice(0, MAX_ID) : full;
  if (!used.has(id)) {
    used.add(id);
    return id;
  }
  if (!derived) return '';
  for (let n = 2; n < 10000; n += 1) {
    const tail = `-${n}`;
    const next = `${id.slice(0, MAX_ID - tail.length)}${tail}`;
    if (!used.has(next)) {
      used.add(next);
      return next;
    }
  }
  return '';
}

function normalizeChoice(raw, used) {
  let name = '';
  let idSource = '';
  let derived = true;
  let price = '';
  if (typeof raw === 'string' || typeof raw === 'number') {
    const full = trimmed(raw);
    name = full.slice(0, MAX_NAME);
    idSource = full;
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const explicit = trimmed(raw.id);
    const named = trimmed(raw.name);
    const full = named || explicit;
    name = full.slice(0, MAX_NAME);
    if (explicit) {
      idSource = explicit;
      derived = false;
    } else {
      idSource = named;
    }
    price = choicePrice(raw.price);
  }
  if (!name || !idSource) return null;
  const id = placeId(idSource, used, derived);
  if (!id) return null;
  const choice = { id, name, price };
  if (price === '') choice.unavailable = true;
  return choice;
}

function normalizeGroup(raw, groupIds, choiceIds) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const explicitId = trimmed(raw.id);
  const named = trimmed(raw.name);
  const name = named.slice(0, MAX_NAME);
  const mode = typeof raw.mode === 'string' && raw.mode.trim().toLowerCase() === 'one' ? 'one' : 'many';
  let required = flag(raw.required);
  const choices = [];
  const list = Array.isArray(raw.choices) ? raw.choices : [];
  for (const item of list) {
    if (choices.length >= MAX_CHOICES) break;
    let choice;
    try {
      choice = normalizeChoice(item, choiceIds);
    } catch {
      choice = null;
    }
    if (choice) choices.push(choice);
  }
  if (!choices.length) return null;
  const id = placeId(explicitId || named || 'group', groupIds, !explicitId);
  if (!id) return null;
  let min;
  let max;
  if (mode === 'one') {
    min = required ? 1 : bound(raw.min, 0, 0, 1);
    max = 1;
    if (min >= 1) required = true;
  } else {
    min = bound(raw.min, required ? 1 : 0, 0, MAX_CHOICES);
    if (required) min = Math.max(min, 1);
    max = bound(raw.max, choices.length, 0, MAX_CHOICES);
    // required with max 0 cannot be ordered; max rises to min (at least 1).
    if (max < min) max = min;
  }
  const count = choices.length;
  min = Math.min(min, count);
  max = Math.min(max, count);
  if (max < min) max = min;
  return { id, name, mode, required, min, max, choices };
}

function legacyGroup(legacyExtras) {
  if (!Array.isArray(legacyExtras) || legacyExtras.length === 0) return null;
  try {
    return normalizeGroup({
      id: 'extras',
      name: '',
      mode: 'many',
      required: false,
      choices: legacyExtras,
    }, new Set(), new Set());
  } catch {
    return null;
  }
}

function normalize(raw, legacyExtras) {
  const fallback = () => {
    const legacy = legacyGroup(legacyExtras);
    return legacy ? [legacy] : [];
  };
  if (!Array.isArray(raw) || raw.length === 0) return fallback();
  const groups = [];
  const groupIds = new Set();
  const choiceIds = new Set();
  for (const item of raw) {
    if (groups.length >= MAX_GROUPS) break;
    try {
      const group = normalizeGroup(item, groupIds, choiceIds);
      if (group) groups.push(group);
    } catch {
      // One unreadable row does not drop the rest of the menu.
    }
  }
  return groups.length ? groups : fallback();
}

function readId(item) {
  if (typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item))) return trimmed(item);
  if (item && typeof item === 'object' && !Array.isArray(item)) return trimmed(item.id);
  return '';
}

function idList(value) {
  const raw = Array.isArray(value) ? value : (typeof value === 'string' || typeof value === 'number' ? [value] : []);
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    let id;
    try {
      id = readId(item);
    } catch {
      id = '';
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Groups for a menu, at most eight, each with at most thirty choices. Flat extras become one optional group. */
export function normalizeModifierGroups(raw, legacyExtras) {
  try {
    return normalize(raw, legacyExtras);
  } catch {
    return [];
  }
}

/**
 * Whether the picked choice ids satisfy every group.
 * Duplicates count once. An id that is not a choice is refused.
 * An unavailable choice is refused and does not count toward min or max.
 * `chosen` is the distinct orderable ids, in the order given.
 */
export function validateSelection(groups, selectedIds) {
  try {
    const normalized = normalize(groups);
    const selected = idList(selectedIds);
    const byId = new Map();
    for (const group of normalized) {
      for (const choice of group.choices) {
        if (!byId.has(choice.id)) byId.set(choice.id, { groupId: group.id, choice });
      }
    }
    const chosen = [];
    const picked = new Map(normalized.map((group) => [group.id, []]));
    const blocked = [];
    const unknown = [];
    for (const id of selected) {
      const hit = byId.get(id);
      if (!hit) {
        unknown.push({ groupId: '', reason: 'unknown' });
        continue;
      }
      if (hit.choice.unavailable) {
        blocked.push({ groupId: hit.groupId, reason: 'unavailable' });
        continue;
      }
      picked.get(hit.groupId).push(id);
      chosen.push(id);
    }
    const errors = [];
    for (const group of normalized) {
      const n = picked.get(group.id).length;
      let reason = '';
      if (group.mode === 'one' && n > 1) reason = 'one';
      else if (n > group.max) reason = 'max';
      else if (group.required && n === 0) reason = 'required';
      else if (n < group.min) reason = 'min';
      if (reason) errors.push({ groupId: group.id, reason });
    }
    errors.push(...blocked, ...unknown);
    return { ok: errors.length === 0, errors, chosen };
  } catch {
    return { ok: false, errors: [{ groupId: '', reason: 'unknown' }], chosen: [] };
  }
}

/**
 * Sum of the picked prices, in major units. Ignores group rules; callers validate first.
 * Unavailable choices add nothing. Adds the minor units, then converts once.
 * Returns null if that minor total would not be a safe integer.
 */
export function selectionExtraMajor(groups, chosen) {
  try {
    const normalized = normalize(groups);
    const wanted = new Set(idList(chosen));
    let minor = 0;
    const seen = new Set();
    for (const group of normalized) {
      for (const choice of group.choices) {
        if (!wanted.has(choice.id) || seen.has(choice.id)) continue;
        seen.add(choice.id);
        if (choice.unavailable || typeof choice.price !== 'number') continue;
        const part = toMinor(choice.price);
        if (part == null || part < 0 || !Number.isSafeInteger(part)) return null;
        if (part > Number.MAX_SAFE_INTEGER - minor) return null;
        minor += part;
      }
    }
    return fromMinor(minor);
  } catch {
    return 0;
  }
}

/**
 * Cart-line fragment for a selection: JSON of the sorted, de-duplicated ids,
 * so an id that contains a comma cannot collide with two ids.
 * The cart line key must adopt this encoding when it is wired; it still joins ids with commas.
 */
export function selectionKey(chosen) {
  try {
    return JSON.stringify(idList(chosen).sort());
  } catch {
    return '';
  }
}
