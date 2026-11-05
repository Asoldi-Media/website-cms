/**
 * axe results against scripts/admin-smoke/axe-pending.json.
 * Inside .cms-legacy the count is distinct node signatures (tag plus sorted class list), so a
 * status select repeated on every row counts once. A node outside .cms-legacy always fails,
 * and a listed count may only shrink.
 */

export const AXE_TAGS = Object.freeze(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']);
const SERIOUS = new Set(['serious', 'critical']);

/** How many different tag+class signatures sit inside .cms-legacy. A node with no signature counts on its own. */
export function distinctInside(nodes) {
  const set = new Set();
  (Array.isArray(nodes) ? nodes : []).forEach((node, index) => {
    if (!node?.legacy) return;
    set.add(node.signature || `#${index}`);
  });
  return set.size;
}

/**
 * @param {{routeId: string, violations: {id: string, impact: string, nodes: {legacy?: boolean, signature?: string}[]}[], pending?: object}} input
 * @returns {{failures: string[], notes: string[], canShrink: {rule: string, count: number, allowed: number}[]}}
 */
export function judgeAxe({ routeId, violations = [], pending = {} }) {
  const failures = [];
  const notes = [];
  const canShrink = [];
  const allowedFor = pending[routeId] || {};
  for (const violation of violations) {
    if (!SERIOUS.has(violation.impact)) continue;
    const nodes = Array.isArray(violation.nodes) ? violation.nodes : [];
    const outside = nodes.filter((n) => !n.legacy).length;
    const inside = distinctInside(nodes);
    const allowed = Number(allowedFor[violation.id] || 0);
    if (outside) failures.push(`${routeId} ${violation.impact} ${violation.id}: ${outside} outside .cms-legacy`);
    if (inside > allowed) failures.push(`${routeId} ${violation.impact} ${violation.id}: ${inside} in .cms-legacy, pending allows ${allowed}`);
    else if (inside > 0 && allowed > 0) notes.push(`${routeId} ${violation.id}: ${inside} pending in a panel moved unchanged (allows ${allowed})`);
    if (allowed > inside) canShrink.push({ rule: violation.id, count: inside, allowed });
  }
  return { failures, notes, canShrink };
}

/** Listed counts that are higher than what a scanned route actually showed. `scanned` is a set of route ids. */
export function shrinkCandidates(pending, observed = {}, scanned = []) {
  const seen = new Set(scanned);
  const out = [];
  for (const [routeId, rules] of Object.entries(pending || {})) {
    if (!seen.has(routeId)) continue;
    for (const [ruleId, max] of Object.entries(rules || {})) {
      const count = Number(observed?.[routeId]?.[ruleId] || 0);
      if (count < Number(max)) out.push({ routeId, rule: ruleId, count, allowed: Number(max) });
    }
  }
  return out;
}

/**
 * Lower listed counts to what was seen. Drops a rule or a route that fell to zero. Never raises
 * a count and never adds a rule that was not already listed.
 * `observed` is `{ "<route id>": { "<rule id>": <distinct signatures inside .cms-legacy> } }`.
 */
export function shrinkPending(pending, observed = {}) {
  const next = {};
  for (const [routeId, rules] of Object.entries(pending || {})) {
    const row = {};
    for (const [ruleId, max] of Object.entries(rules || {})) {
      const seen = observed?.[routeId]?.[ruleId];
      const value = Number.isInteger(seen) ? Math.min(Number(max) || 0, seen) : Number(max) || 0;
      if (value > 0) row[ruleId] = value;
    }
    if (Object.keys(row).length) next[routeId] = row;
  }
  return next;
}

/** Distinct signatures inside .cms-legacy, per route and rule. The same route keeps the higher count. */
export function observeLegacy(routeId, violations, into = {}) {
  const row = into[routeId] || {};
  for (const violation of violations) {
    if (!SERIOUS.has(violation.impact)) continue;
    const inside = distinctInside(violation.nodes);
    row[violation.id] = Math.max(row[violation.id] || 0, inside);
  }
  into[routeId] = row;
  return into;
}

/**
 * Problems in a pending file: route ids the admin does not have, rule ids that are not axe rule ids,
 * counts that are not positive whole numbers, and contrast rows (contrast is fixed in the stylesheet,
 * never listed).
 */
export function pendingFileProblems(pending, routeIds) {
  const problems = [];
  const known = new Set(routeIds);
  if (!pending || typeof pending !== 'object' || Array.isArray(pending)) return ['the pending file is not an object'];
  for (const [routeId, rules] of Object.entries(pending)) {
    if (!known.has(routeId)) problems.push(`unknown route id ${routeId}`);
    if (!rules || typeof rules !== 'object' || Array.isArray(rules) || !Object.keys(rules).length) {
      problems.push(`${routeId}: no rules`);
      continue;
    }
    for (const [rule, count] of Object.entries(rules)) {
      if (!/^[a-z][a-z0-9-]*$/.test(rule)) problems.push(`${routeId}: rule id ${rule}`);
      if (rule === 'color-contrast') problems.push(`${routeId}: color-contrast is fixed in the stylesheet, not listed`);
      if (!Number.isInteger(count) || count < 1) problems.push(`${routeId} ${rule}: count ${count}`);
    }
  }
  return problems;
}
