/** Feedback: EmptyState, Skeleton and Banner. */
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { t } from '../i18n/index.js';
import { cx, toneClasses } from './cx.js';

/**
 * EmptyState: what to show when a list has nothing yet, with one clear next step.
 * @param {object} props
 * @param {string} props.title
 * @param {string} [props.text]
 * @param {Function} [props.icon] lucide icon component
 * @param {import('react').ReactNode} [props.action] usually a primary Button
 */
export function EmptyState({ title, text, icon: Icon, action, className }) {
  return (
    <div className={cx('flex flex-col items-center px-6 py-10 text-center', className)}>
      {Icon ? (
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-surface-2 text-muted">
          <Icon size={22} aria-hidden="true" />
        </div>
      ) : null}
      <h2 className="text-base font-semibold text-fg">{title}</h2>
      {text ? <p className="mt-1 max-w-sm text-sm text-muted">{text}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/**
 * Skeleton: grey placeholder lines while data loads (marked busy for screen readers).
 * @param {object} props
 * @param {number} [props.lines] default 3
 * @param {string} [props.label] read by screen readers, default "Laster"
 */
export function Skeleton({ lines = 3, label = t('ui.loading'), className }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className={cx('space-y-2', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="cms-skeleton h-3 rounded-cms-sm bg-surface-2" style={{ width: `${[92, 76, 84, 60, 70][i % 5]}%` }} aria-hidden="true" />
      ))}
      <span className="cms-sr-only">{label}</span>
    </div>
  );
}

const BANNER_ICONS = { info: Info, success: CheckCircle2, warning: AlertTriangle, danger: XCircle, neutral: Info };

/**
 * Banner: a message across a page or card. Danger banners are announced at once (role=alert).
 * @param {object} props
 * @param {'info'|'success'|'warning'|'danger'|'neutral'} [props.tone] default info
 * @param {string} [props.title]
 * @param {import('react').ReactNode} [props.action]
 * @param {() => void} [props.onDismiss] shows a close button
 */
export function Banner({ tone = 'info', title, action, onDismiss, children, className }) {
  const Icon = BANNER_ICONS[tone] || Info;
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cx('flex items-start gap-3 rounded-cms border border-subtle px-4 py-3 text-sm', toneClasses(tone), className)}>
      <Icon size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className={title ? 'mt-0.5' : undefined}>{children}</div> : null}
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
      {onDismiss ? (
        <button type="button" onClick={onDismiss} aria-label={t('ui.close')} className="cms-focus -mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-cms-sm hover:bg-surface">
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
