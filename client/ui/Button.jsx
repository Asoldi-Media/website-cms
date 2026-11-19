/** Buttons: Button (text, optional icon) and IconButton (icon only, always labelled). */
import { forwardRef } from 'react';
import { Loader2 } from 'lucide-react';
import { cx } from './cx.js';

const VARIANTS = {
  primary: 'bg-accent-strong text-accent-contrast border-transparent hover:opacity-90',
  secondary: 'bg-surface text-fg border-strong hover:bg-surface-2',
  plain: 'bg-transparent text-fg border-transparent hover:bg-surface-2',
  danger: 'bg-danger-text text-accent-contrast border-transparent hover:opacity-90',
  'danger-soft': 'bg-surface text-danger-text border-strong hover:bg-danger-soft',
};

const SIZES = {
  sm: 'h-8 px-2.5 text-[13px] gap-1.5',
  md: 'h-9 px-3.5 text-sm gap-2',
};

/**
 * Button.
 * @param {object} props
 * @param {'primary'|'secondary'|'plain'|'danger'|'danger-soft'} [props.variant] look (default secondary)
 * @param {'sm'|'md'} [props.size] height (default md)
 * @param {boolean} [props.loading] shows a spinner, sets aria-busy and blocks clicks
 * @param {Function} [props.icon] lucide icon component shown before the text
 * @param {boolean} [props.fullWidth] stretch to the container width
 * @param {'button'|'submit'|'reset'} [props.type] default 'button'
 */
export const Button = forwardRef(function Button({ variant = 'secondary', size = 'md', loading = false, icon: Icon, fullWidth = false, type = 'button', className, children, disabled, onClick, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={loading ? (e) => e.preventDefault() : onClick}
      className={cx(
        'cms-focus cms-motion inline-flex items-center justify-center rounded-cms-sm border font-medium whitespace-nowrap transition-colors',
        VARIANTS[variant] || VARIANTS.secondary,
        SIZES[size] || SIZES.md,
        fullWidth && 'w-full',
        (disabled || loading) && 'opacity-60 cursor-not-allowed',
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : Icon ? <Icon size={16} aria-hidden="true" /> : null}
      {children}
    </button>
  );
});

/**
 * IconButton: an icon with an accessible name. `label` is required and becomes aria-label and
 * the tooltip text.
 * @param {object} props
 * @param {string} props.label accessible name (required)
 * @param {Function} props.icon lucide icon component
 * @param {'plain'|'secondary'|'danger-soft'} [props.variant] default plain
 * @param {'sm'|'md'} [props.size] default md
 * @param {boolean} [props.pressed] toggle state, sets aria-pressed
 */
export const IconButton = forwardRef(function IconButton({ label, icon: Icon, variant = 'plain', size = 'md', pressed, className, type = 'button', ...rest }, ref) {
  const box = size === 'sm' ? 'h-8 w-8' : 'h-9 w-9';
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}
      className={cx('cms-focus cms-motion inline-flex items-center justify-center rounded-cms-sm border transition-colors', VARIANTS[variant] || VARIANTS.plain, box, rest.disabled && 'opacity-60 cursor-not-allowed', className)}
      {...rest}
    >
      {Icon ? <Icon size={size === 'sm' ? 16 : 18} aria-hidden="true" /> : null}
    </button>
  );
});
