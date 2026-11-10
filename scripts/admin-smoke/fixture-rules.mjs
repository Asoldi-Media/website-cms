/**
 * Public-data rules for a preset: example domains, no phone numbers, no real organisation number.
 */

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => strings(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => strings(item, out));
  return out;
}

/** True when a 9-digit organisation number passes MOD11 (a real one would). */
export function mod11Valid(value) {
  const weights = [3, 2, 7, 6, 5, 4, 3, 2];
  const digits = String(value).split('').map(Number);
  const sum = weights.reduce((total, weight, i) => total + weight * digits[i], 0);
  const mod = sum % 11;
  if (mod === 1) return false;
  const check = mod === 0 ? 0 : 11 - mod;
  return digits[8] === check;
}

/** Problems in preset text: bad email domains, phone-like numbers, a real org number, a foreign URL. */
export function dataProblems(value) {
  const problems = [];
  for (const text of strings(value)) {
    for (const email of text.match(/[^\s@]+@[^\s@]+/g) || []) {
      const domain = email.split('@')[1].replace(/[>,.)]+$/, '');
      const ok = domain === 'example.com' || domain === 'example.no' || domain === 'example.org' || domain.endsWith('.test');
      if (!ok) problems.push(`email ${email}`);
    }
    for (const url of text.match(/https?:\/\/[^\s]+/g) || []) {
      const host = new URL(url).hostname;
      if (host !== 'example.com' && host !== 'example.no' && !host.endsWith('.test')) problems.push(`url ${url}`);
    }
    if (/^\d{9}$/.test(text) && mod11Valid(text)) problems.push(`org number ${text} passes MOD11`);
    if (!/^\d{9}$/.test(text)) {
      for (const phone of text.match(/(?:\+47[\s]?)?(?:\d[\s]?){8,}/g) || []) problems.push(`phone ${phone}`);
    }
  }
  return problems;
}
