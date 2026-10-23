/** Join class names, skipping falsy values. */
export function cx(...parts) {
  return parts.flat(Infinity).filter(Boolean).join(' ');
}

const TONE_SOFT = {
  neutral: 'bg-neutral-soft text-neutral-text',
  info: 'bg-info-soft text-info-text',
  success: 'bg-success-soft text-success-text',
  warning: 'bg-warning-soft text-warning-text',
  danger: 'bg-danger-soft text-danger-text',
  accent: 'bg-accent-soft text-accent-text',
};

/** Classes for a soft tone surface with readable text (badges, banners, chips). */
export function toneClasses(tone) {
  return TONE_SOFT[tone] || TONE_SOFT.neutral;
}

export const TONES = Object.freeze(Object.keys(TONE_SOFT));
