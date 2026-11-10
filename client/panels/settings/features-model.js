/**
 * The Funksjoner page as data: GET /api/cms/features nodes -> an ordered, nested list of rows with
 * what each row may do. Plain functions, so a node test can read them without a browser.
 *
 * A row is disabled when its parent is off (the owner's pending change counts), locked when the
 * plan or Asoldi decides it (then it carries the lock text), and "waiting" when a feature it
 * requires is not on.
 */

/** The value a row shows: the pending change, else what the owner has saved. */
export function shownValue(node, draft) {
  return Object.prototype.hasOwnProperty.call(draft || {}, node.key) ? draft[node.key] : node.enabled === true;
}

/** Root nodes first, each followed by its children (depth first). Order within a parent follows the payload. */
export function orderedNodes(nodes) {
  const list = Array.isArray(nodes) ? nodes.filter((n) => n && typeof n.key === 'string') : [];
  const byParent = new Map();
  for (const node of list) {
    const parent = node.parent || '';
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(node);
  }
  const known = new Set(list.map((n) => n.key));
  const out = [];
  const walk = (key, depth) => {
    for (const node of byParent.get(key) || []) {
      out.push({ node, depth });
      walk(node.key, depth + 1);
    }
  };
  walk('', 0);
  // A node whose parent is missing from the payload is shown at the top rather than lost.
  for (const node of list) if (node.parent && !known.has(node.parent)) out.push({ node, depth: 0 });
  return out;
}

/**
 * Rows for the page.
 * @param {object[]} nodes payload.nodes
 * @param {Record<string, boolean>} draft pending changes by key
 * @returns {{key: string, depth: number, label: string, hint: string, type: string, checked: boolean, locked: boolean, lockText: string, disabled: boolean, waitingFor: string[], node: object}[]}
 */
export function buildRows(nodes, draft = {}) {
  const rows = orderedNodes(nodes);
  const byKey = new Map(rows.map(({ node }) => [node.key, node]));
  const label = (node) => node.label || node.key;
  const on = (key) => {
    const node = byKey.get(key);
    if (!node) return false;
    if (node.type !== 'bool') return node.effective === true;
    const own = shownValue(node, draft);
    if (!node.canToggle) return node.effective === true;
    return own && (!node.parent || on(node.parent));
  };
  return rows.map(({ node, depth }) => {
    const locked = node.canToggle !== true || !node.entitled;
    const parentOff = Boolean(node.parent) && byKey.has(node.parent) && !on(node.parent);
    return {
      key: node.key,
      depth,
      label: label(node),
      hint: node.hint || '',
      type: node.type,
      checked: shownValue(node, draft),
      locked,
      lockText: locked ? node.lockText || '' : '',
      disabled: locked || parentOff,
      waitingFor: (node.requires || []).filter((key) => !on(key)).map((key) => (byKey.has(key) ? label(byKey.get(key)) : key)),
      node,
    };
  });
}

/** The pending changes that differ from what is saved. */
export function changedKeys(nodes, draft) {
  const byKey = new Map((nodes || []).map((n) => [n.key, n]));
  return Object.fromEntries(Object.entries(draft || {}).filter(([key, value]) => byKey.has(key) && byKey.get(key).canToggle === true && byKey.get(key).enabled !== value));
}
