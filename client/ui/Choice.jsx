/** Choices: Toggle (switch), Checkbox (with indeterminate), Radio and RadioGroup. All controlled. */
import { useEffect, useRef } from 'react';
import { cx } from './cx.js';
import { useFieldIds } from './Field.jsx';

/**
 * Toggle: an on/off switch (role="switch").
 * @param {object} props
 * @param {string} props.label visible label
 * @param {boolean} props.checked
 * @param {(checked: boolean) => void} props.onChange
 * @param {string} [props.hint] help text under the label
 * @param {boolean} [props.disabled]
 */
export function Toggle({ label, checked, onChange, hint, disabled = false, id, className }) {
  const ids = useFieldIds(id, { hint });
  return (
    <div className={cx('flex items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <label htmlFor={ids.controlId} className={cx('text-sm font-medium', disabled ? 'text-muted' : 'text-fg')}>{label}</label>
        {hint ? <p id={ids.hintId} className="text-xs text-muted">{hint}</p> : null}
      </div>
      <button
        id={ids.controlId}
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        aria-describedby={ids.describedBy}
        disabled={disabled}
        onClick={() => onChange?.(!checked)}
        className={cx(
          'cms-focus cms-motion relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors',
          checked ? 'border-transparent bg-accent-strong' : 'border-strong bg-surface-2',
          disabled && 'cursor-not-allowed opacity-50',
        )}
      >
        <span className={cx('cms-motion inline-block h-4 w-4 rounded-full bg-surface shadow-cms transition-transform', checked ? 'translate-x-6' : 'translate-x-1')} aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Checkbox: a native checkbox with a label. `indeterminate` shows the mixed state (select all).
 * @param {object} props
 * @param {string} props.label
 * @param {boolean} props.checked
 * @param {(checked: boolean) => void} props.onChange
 * @param {boolean} [props.indeterminate]
 * @param {boolean} [props.hideLabel] keep the label for screen readers only (table rows)
 * @param {string} [props.hint]
 */
export function Checkbox({ label, checked, onChange, indeterminate = false, hideLabel = false, hint, disabled, id, className }) {
  const ids = useFieldIds(id, { hint });
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate) && !checked;
  }, [indeterminate, checked]);
  return (
    <div className={cx('flex items-start gap-2', className)}>
      <input
        ref={ref}
        id={ids.controlId}
        type="checkbox"
        checked={Boolean(checked)}
        aria-checked={indeterminate && !checked ? 'mixed' : undefined}
        aria-describedby={ids.describedBy}
        disabled={disabled}
        onChange={(e) => onChange?.(e.target.checked)}
        className="cms-focus mt-0.5 h-4 w-4 shrink-0 rounded border-strong accent-[var(--cms-accent-strong)]"
      />
      <div className="min-w-0">
        <label htmlFor={ids.controlId} className={hideLabel ? 'cms-sr-only' : cx('text-sm', disabled ? 'text-muted' : 'text-fg')}>{label}</label>
        {hint ? <p id={ids.hintId} className="text-xs text-muted">{hint}</p> : null}
      </div>
    </div>
  );
}

/**
 * Radio: one native radio button with a label (use inside RadioGroup).
 * @param {object} props
 * @param {string} props.name group name
 * @param {string} props.value
 * @param {boolean} props.checked
 * @param {(value: string) => void} props.onChange
 * @param {string} props.label
 * @param {string} [props.hint]
 */
export function Radio({ name, value, checked, onChange, label, hint, disabled, id }) {
  const ids = useFieldIds(id, { hint });
  return (
    <div className="flex items-start gap-2">
      <input id={ids.controlId} type="radio" name={name} value={value} checked={Boolean(checked)} disabled={disabled} aria-describedby={ids.describedBy} onChange={() => onChange?.(value)} className="cms-focus mt-0.5 h-4 w-4 shrink-0 accent-[var(--cms-accent-strong)]" />
      <div className="min-w-0">
        <label htmlFor={ids.controlId} className={cx('text-sm', disabled ? 'text-muted' : 'text-fg')}>{label}</label>
        {hint ? <p id={ids.hintId} className="text-xs text-muted">{hint}</p> : null}
      </div>
    </div>
  );
}

/**
 * RadioGroup: a labelled group of radios (native arrow-key behaviour).
 * @param {object} props
 * @param {string} props.label group label (legend)
 * @param {string} props.name
 * @param {string} props.value selected value
 * @param {(value: string) => void} props.onChange
 * @param {{value: string, label: string, hint?: string, disabled?: boolean}[]} props.options
 * @param {'column'|'row'} [props.direction]
 */
export function RadioGroup({ label, name, value, onChange, options = [], direction = 'column', className }) {
  return (
    <fieldset className={cx('space-y-2', className)}>
      <legend className="mb-1 text-[13px] font-medium text-fg">{label}</legend>
      <div role="radiogroup" aria-label={label} className={cx('flex gap-2', direction === 'row' ? 'flex-row flex-wrap gap-x-4' : 'flex-col')}>
        {options.map((o) => (
          <Radio key={o.value} name={name} value={o.value} checked={o.value === value} onChange={onChange} label={o.label} hint={o.hint} disabled={o.disabled} />
        ))}
      </div>
    </fieldset>
  );
}
