/** Badges: Badge (tone + text), StatusBadge (enum -> label and tone), LockBadge (feature locks). */
import { Lock } from 'lucide-react';
import { t } from '../i18n/index.js';
import { cx, toneClasses } from './cx.js';

/**
 * Badge: a small label on a soft tone background.
 * @param {object} props
 * @param {'neutral'|'info'|'success'|'warning'|'danger'|'accent'} [props.tone] default neutral
 * @param {boolean} [props.dot] leading dot
 */
export function Badge({ tone = 'neutral', dot = false, children, className, ...rest }) {
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', toneClasses(tone), className)} {...rest}>
      {dot ? <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

/**
 * StatusBadge: renders an enum value through a status map, never the raw value.
 * @param {object} props
 * @param {string} props.status enum value, e.g. 'partially_refunded'
 * @param {Record<string, {label: string, tone?: string}>} props.map value -> label and tone
 * @param {string} [props.fallback] label for an unknown value (default 'Ukjent')
 */
export function StatusBadge({ status, map, fallback = t('ui.unknown'), className }) {
  const entry = map?.[status];
  return (
    <Badge tone={entry?.tone || 'neutral'} dot className={className} data-status={status}>
      {entry?.label || fallback}
    </Badge>
  );
}

/**
 * LockBadge: why a feature cannot be used here ("Inkludert i Tier 3", "Styres av Asoldi").
 * @param {object} props
 * @param {string} props.text lock text from GET /api/cms/features (node.lockText)
 */
export function LockBadge({ text, className }) {
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full bg-neutral-soft px-2 py-0.5 text-xs font-medium text-neutral-text', className)}>
      <Lock size={12} aria-hidden="true" />
      {text}
    </span>
  );
}
