/**
 * Menu modifiers. Pure: option groups, whether a selection is allowed, and its extra price.
 * An older product stores a flat extra list; an empty group list is read as one optional group.
 */
import { fromMinor, parseMajor, toMinor } from './money.js';

const MAX_GROUPS = 8;
const MAX_CHOICES = 30;
const MAX_TEXT = 60;

function clean(value, max = MAX_TEXT) {
  if (typeof value === 'string') return value.trim().slice(0, max);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).slice(0, max);
  return '';
}

/** Major-unit price, or blank. Negative and unreadable amounts are blank. */
function choicePrice(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const n = parseMajor(value);
  if (n == null || n < 0) return '';
  return n === 0 ? 0 : n;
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

function unique(base, used) {
  const id = base.slice(0, MAX_TEXT);
  if (!id) return '';
  if (!used.has(id)) {
    used.add(id);
    return id;
  }
  for (let n = 2; n < 10000; n += 1) {
    const tail = `-${n}`;
    const next = `${id.slice(0, MAX_TEXT - tail.length)}${tail}`;
    if (!used.has(next)) {
      used.add(next);
      return next;
    }
  }
  return '';
}

function normalizeChoice(raw, used) {
  let name = '';
  let id = '';
  let price = '';
  if (typeof raw === 'string' || typeof raw === 'number') {
    name = clean(raw);
    id = name;
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    name = clean(raw.name) || clean(raw.id);
    id = clean(raw.id) || name;
    price = choicePrice(raw.price);
  }
  if (!name || !id) return null;
  const choiceId = unique(id, used);
  if (!choiceId) return null;
  return { id: choiceId, name, price };
}

function normalizeGroup(raw, groupIds, choiceIds) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const name = clean(raw.name);
  const mode = typeof raw.mode === 'string' && raw.mode.trim().toLowerCase() === 'one' ? 'one' : 'many';
  const required = flag(raw.required);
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
  const id = unique(clean(raw.id) || name || 'group', groupIds);
  if (!id) return null;
  let min;
  let max;
  if (mode === 'one') {
    min = required ? 1 : bound(raw.min, 0, 0, 1);
    max = 1;
  } else {
    min = bound(raw.min, required ? 1 : 0, 0, MAX_CHOICES);
    if (required) min = Math.max(min, 1);
    max = bound(raw.max, choices.length, 0, MAX_CHOICES);
    if (max < min) max = min;
  }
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
  if (!Array.isArray(raw) || raw.length === 0) {
    const legacy = legacyGroup(legacyExtras);
    return legacy ? [legacy] : [];
  }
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
  return groups;
}

function readId(item) {
  if (typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item))) return clean(item);
  if (item && typeof item === 'object' && !Array.isArray(item)) return clean(item.id);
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
 * `chosen` is the distinct known ids, in the order given.
 */
export function validateSelection(groups, selectedIds) {
  try {
    const normalized = normalize(groups);
    const selected = idList(selectedIds);
    const owner = new Map();
    for (const group of normalized) {
      for (const choice of group.choices) {
        if (!owner.has(choice.id)) owner.set(choice.id, group.id);
      }
    }
    const chosen = [];
    const picked = new Map(normalized.map((group) => [group.id, []]));
    const unknown = [];
    for (const id of selected) {
      const groupId = owner.get(id);
      if (!groupId) {
        unknown.push({ groupId: '', reason: 'unknown' });
        continue;
      }
      picked.get(groupId).push(id);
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
    errors.push(...unknown);
    return { ok: errors.length === 0, errors, chosen };
  } catch {
    return { ok: false, errors: [{ groupId: '', reason: 'unknown' }], chosen: [] };
  }
}

/** Sum of the picked prices, in major units. Each price is converted to minor units first so tenths do not drift. */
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
        if (typeof choice.price !== 'number') continue;
        const part = toMinor(choice.price);
        if (part == null || part < 0) continue;
        minor += part;
      }
    }
    return fromMinor(minor);
  } catch {
    return 0;
  }
}

/** Cart-line fragment for a selection. Sorted, so the order of ids does not change the key. */
export function selectionKey(chosen) {
  try {
    return idList(chosen).sort().join(',');
  } catch {
    return '';
  }
}
