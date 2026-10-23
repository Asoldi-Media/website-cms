/** Money in minor units (øre) for MoneyInput: parse what a person types, format nb-NO. */

const NBSP = /[\s\u00a0\u202f]/g;

/**
 * Parse a typed amount into minor units. Accepts "1 499,50", "1499.5", "1.499,50", "kr 99",
 * "99,-". Returns null for empty or invalid text. Never uses floating point for the result.
 */
export function parseMoneyInput(text, { allowNegative = false } = {}) {
  let raw = String(text ?? '').replace(NBSP, '').replace(/kr\.?|nok/gi, '').replace(/,-$/, '').trim();
  if (!raw) return null;
  let sign = 1;
  if (raw.startsWith('-')) {
    if (!allowNegative) return null;
    sign = -1;
    raw = raw.slice(1);
  }
  if (!/^[\d.,]+$/.test(raw)) return null;
  const lastComma = raw.lastIndexOf(',');
  const lastDot = raw.lastIndexOf('.');
  const decimalAt = Math.max(lastComma, lastDot);
  let whole = raw;
  let fraction = '';
  // The last separator is a decimal mark only when 1-2 digits follow it; otherwise it groups thousands.
  if (decimalAt !== -1 && raw.length - decimalAt - 1 <= 2) {
    whole = raw.slice(0, decimalAt);
    fraction = raw.slice(decimalAt + 1);
  }
  // Thousands separators must split whole groups of three digits ("1.499", "12,345").
  if (/[.,]/.test(whole) && !/^\d{1,3}([.,]\d{3})+$/.test(whole)) return null;
  whole = whole.replace(/[.,]/g, '');
  if (!/^\d*$/.test(whole) || !/^\d{0,2}$/.test(fraction) || (!whole && !fraction)) return null;
  const minor = Number(whole || '0') * 100 + Number((fraction + '00').slice(0, 2));
  return Number.isSafeInteger(minor) ? sign * minor : null;
}

/** Minor units -> "1 499,50" (nb-NO grouping and decimal comma, always two decimals). */
export function formatMinor(minor, { currency = '' } = {}) {
  if (minor == null || !Number.isFinite(Number(minor))) return '';
  const value = Math.round(Number(minor));
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  const text = `${sign}${whole},${String(abs % 100).padStart(2, '0')}`;
  return currency ? `${text}\u00a0${currency}` : text;
}
