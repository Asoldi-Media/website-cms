/**
 * Pure rules for the automations screen and the abandoned-cart list: delay units, step order,
 * which engine modes show the new list, and which rows may offer a contact action.
 */

/** Shortest and longest recovery delay the server accepts (30 minutes, 30 days). */
export const MIN_DELAY_MINUTES = 30;
export const MAX_DELAY_MINUTES = 30 * 24 * 60;

const UNIT_MINUTES = Object.freeze({ minutes: 1, hours: 60, days: 1440 });

/** Modes in which the cart-recovery routes answer. `legacy` and `unknown` keep the old list. */
const ACTIVE_MODES = new Set(['engine', 'local', 'paused']);

/** True when the email engine is on (`engine`, `local` or `paused`). */
export function engineActive(mode) {
  return ACTIVE_MODES.has(String(mode || ''));
}

/**
 * Whether an automation's switch is locked by the feature tree.
 * No node (a site without the tree) is not locked.
 * @returns {{ locked: boolean, node: object|null }}
 */
export function automationLock(nodes, featureKey) {
  const list = nodes instanceof Map ? [...nodes.values()] : Array.isArray(nodes) ? nodes : [];
  const node = list.find((item) => item && item.key === featureKey) || null;
  if (!node) return { locked: false, node: null };
  return { locked: node.effective !== true || Boolean(node.lock), node };
}

/** Whole minutes for an amount and a unit, or null when it is not a whole number of minutes. */
export function delayMinutesFrom(amount, unit) {
  const factor = UNIT_MINUTES[unit];
  if (!factor || amount == null) return null;
  const text = (typeof amount === 'number' ? String(amount) : String(amount)).trim().replace(',', '.');
  if (!text) return null;
  const raw = Number(text);
  if (!Number.isFinite(raw)) return null;
  const product = raw * factor;
  // 2,2 days is 3168 minutes; a float product can land a hair off a whole number.
  const minutes = Math.round(product);
  if (Math.abs(product - minutes) > 1e-9) return null;
  return minutes;
}

/**
 * The amount and unit to show for a stored delay. Days, then hours, then minutes,
 * so 60 is 1 hour and 20160 is 14 days.
 * @returns {{ amount: number, unit: 'minutes'|'hours'|'days' }}
 */
export function delayParts(delayMinutes) {
  const minutes = Number(delayMinutes);
  if (!Number.isInteger(minutes) || minutes <= 0) return { amount: 1, unit: 'hours' };
  if (minutes % 1440 === 0) return { amount: minutes / 1440, unit: 'days' };
  if (minutes % 60 === 0) return { amount: minutes / 60, unit: 'hours' };
  return { amount: minutes, unit: 'minutes' };
}

/**
 * Why a recovery sequence cannot be saved, or null when it is 1 to 3 strictly increasing
 * delays from 30 minutes to 30 days.
 * @param {{ amount: number|string, unit: string }[]} steps
 * @returns {null | { code: 'count'|'range'|'order', index?: number }}
 */
export function stepProblem(steps) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 3) return { code: 'count' };
  let previous = 0;
  for (let index = 0; index < steps.length; index += 1) {
    const delay = delayMinutesFrom(steps[index]?.amount, steps[index]?.unit);
    if (delay == null || delay < MIN_DELAY_MINUTES || delay > MAX_DELAY_MINUTES) return { code: 'range', index };
    if (delay <= previous) return { code: 'order', index };
    previous = delay;
  }
  return null;
}

/**
 * True only when the list says the row may be contacted and the address is not masked.
 * A masked address (`k***@example.com`) never gets a contact action, even if a flag says otherwise.
 */
export function rowMayContact(row) {
  if (!row || row.contactable !== true) return false;
  const email = String(row.email || '');
  if (!email || email.includes('***')) return false;
  return true;
}

/** Discount body for PUT, or null when the step has none. */
export function discountPayload(discount) {
  const type = discount?.type;
  if (!type || type === 'none') return null;
  if (!['percent', 'amount', 'free_shipping'].includes(type)) return null;
  const valid = Number(discount.validDays);
  return {
    type,
    value: type === 'percent' ? Math.min(100, Math.max(1, Math.round(Number(discount.value) || 0))) : type === 'amount' ? Math.max(1, Number(discount.value) || 0) : 0,
    validDays: Number.isInteger(valid) && valid >= 1 ? Math.min(30, valid) : 7,
  };
}

/** One empty discount form. */
export function emptyDiscount() {
  return { type: 'none', value: '', validDays: 7 };
}

/** Form state for a stored recovery step. */
export function stepForm(step, index) {
  const parts = delayParts(step?.delayMinutes ?? (index === 0 ? 60 : 1440));
  const discount = step?.discount;
  return {
    amount: parts.amount,
    unit: parts.unit,
    template: step?.template || `cart-recovery-${index + 1}`,
    discount: discount?.type ? { type: discount.type, value: discount.value ?? '', validDays: discount.validDays ?? 7 } : emptyDiscount(),
  };
}

/** Steps for PUT /email/settings. */
export function stepsPayload(steps) {
  return (Array.isArray(steps) ? steps : []).map((step, index) => ({
    delayMinutes: delayMinutesFrom(step.amount, step.unit),
    template: String(step.template || `cart-recovery-${index + 1}`).trim(),
    discount: discountPayload(step.discount),
  }));
}
