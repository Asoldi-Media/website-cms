/**
 * Form fields. Every input is controlled (value + onChange; never an uncontrolled default) and is wired to
 * its label, hint and error through ids (aria-describedby, aria-invalid).
 */
import { forwardRef, useId, useState } from 'react';
import { Search, X } from 'lucide-react';
import { t } from '../i18n/index.js';
import { cx } from './cx.js';
import { formatMinor, parseMoneyInput } from './money.js';

const CONTROL = 'cms-focus cms-motion w-full rounded-cms-sm border border-strong bg-surface px-3 text-sm text-fg placeholder:text-muted transition-colors disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-muted';
const INVALID = 'border-danger';

/** Ids for a control and its describing texts. */
export function useFieldIds(id, { hint, error } = {}) {
  const auto = useId();
  const controlId = id || `f${auto.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const hintId = hint ? `${controlId}-hint` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  return { controlId, hintId, errorId, describedBy: [hintId, errorId].filter(Boolean).join(' ') || undefined };
}

/**
 * Field: label, control, hint and error. `children` is a function that receives the props to
 * spread on the control: { id, 'aria-describedby', 'aria-invalid', required }.
 * @param {object} props
 * @param {string} props.label visible label (use hideLabel to keep it for screen readers only)
 * @param {string} [props.hint] help text
 * @param {string} [props.error] error text (marks the control invalid)
 * @param {boolean} [props.required]
 * @param {boolean} [props.hideLabel]
 * @param {string} [props.id]
 * @param {(control: object) => import('react').ReactNode} props.children
 */
export function Field({ label, hint, error, required, hideLabel = false, id, children, className }) {
  const ids = useFieldIds(id, { hint, error });
  const control = { id: ids.controlId, 'aria-describedby': ids.describedBy, 'aria-invalid': error ? true : undefined, required: required || undefined };
  return (
    <div className={cx('space-y-1', className)}>
      <label htmlFor={ids.controlId} className={hideLabel ? 'cms-sr-only' : 'block text-[13px] font-medium text-fg'}>
        {label}
        {required ? <span className="text-danger-text" aria-hidden="true"> *</span> : null}
      </label>
      {children(control)}
      {hint ? <p id={ids.hintId} className="text-xs text-muted">{hint}</p> : null}
      {error ? <p id={ids.errorId} className="text-xs text-danger-text" role="alert">{error}</p> : null}
    </div>
  );
}

/**
 * Input: a labelled text input.
 * @param {object} props
 * @param {string} props.label
 * @param {string} props.value controlled value
 * @param {(value: string, event: Event) => void} props.onChange receives the new string
 * @param {string} [props.type] input type (text, email, url, tel, password)
 * @param {string} [props.hint]
 * @param {string} [props.error]
 * @param {import('react').ReactNode} [props.prefix] text or icon before the value
 * @param {import('react').ReactNode} [props.suffix] text after the value (e.g. "kr")
 */
export const Input = forwardRef(function Input({ label, hint, error, required, hideLabel, id, value, onChange, type = 'text', prefix, suffix, className, inputClassName, ...rest }, ref) {
  return (
    <Field label={label} hint={hint} error={error} required={required} hideLabel={hideLabel} id={id} className={className}>
      {(control) => (
        <div className="relative flex items-center">
          {prefix ? <span className="pointer-events-none absolute left-3 text-sm text-muted">{prefix}</span> : null}
          <input
            ref={ref}
            type={type}
            value={value ?? ''}
            onChange={(e) => onChange?.(e.target.value, e)}
            className={cx(CONTROL, 'h-9', prefix && 'pl-8', suffix && 'pr-10', error && INVALID, inputClassName)}
            {...control}
            {...rest}
          />
          {suffix ? <span className="pointer-events-none absolute right-3 text-sm text-muted">{suffix}</span> : null}
        </div>
      )}
    </Field>
  );
});

/**
 * Textarea: a labelled multi-line input.
 * @param {object} props
 * @param {string} props.label
 * @param {string} props.value
 * @param {(value: string, event: Event) => void} props.onChange
 * @param {number} [props.rows] default 4
 */
export function Textarea({ label, hint, error, required, hideLabel, id, value, onChange, rows = 4, className, ...rest }) {
  return (
    <Field label={label} hint={hint} error={error} required={required} hideLabel={hideLabel} id={id} className={className}>
      {(control) => (
        <textarea rows={rows} value={value ?? ''} onChange={(e) => onChange?.(e.target.value, e)} className={cx(CONTROL, 'py-2 leading-relaxed', error && INVALID)} {...control} {...rest} />
      )}
    </Field>
  );
}

/**
 * Select: a labelled native select.
 * @param {object} props
 * @param {string} props.label
 * @param {string} props.value
 * @param {(value: string, event: Event) => void} props.onChange
 * @param {{value: string, label: string, disabled?: boolean}[]} props.options
 * @param {string} [props.placeholder] first, empty option
 */
export function Select({ label, hint, error, required, hideLabel, id, value, onChange, options = [], placeholder, className, ...rest }) {
  return (
    <Field label={label} hint={hint} error={error} required={required} hideLabel={hideLabel} id={id} className={className}>
      {(control) => (
        <select value={value ?? ''} onChange={(e) => onChange?.(e.target.value, e)} className={cx(CONTROL, 'h-9 pr-8', error && INVALID)} {...control} {...rest}>
          {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>
          ))}
        </select>
      )}
    </Field>
  );
}

/**
 * SearchInput: a search box with a clear button. The label is for screen readers.
 * @param {object} props
 * @param {string} props.label accessible name, e.g. "Søk i ordrer"
 * @param {string} props.value
 * @param {(value: string) => void} props.onChange
 * @param {string} [props.placeholder]
 */
export function SearchInput({ label, value, onChange, placeholder, id, className, ...rest }) {
  const { controlId } = useFieldIds(id);
  return (
    <div className={cx('relative flex items-center', className)} role="search">
      <label htmlFor={controlId} className="cms-sr-only">{label}</label>
      <Search size={16} className="pointer-events-none absolute left-3 text-muted" aria-hidden="true" />
      <input id={controlId} type="search" value={value ?? ''} onChange={(e) => onChange?.(e.target.value)} placeholder={placeholder} className={cx(CONTROL, 'h-9 pl-9 pr-9')} {...rest} />
      {value ? (
        <button type="button" onClick={() => onChange?.('')} aria-label={t('ui.clearSearch')} className="cms-focus absolute right-2 inline-flex h-6 w-6 items-center justify-center rounded-cms-sm text-muted hover:bg-surface-2">
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

/** "1,5" or "1.5" -> 1.5; empty or invalid -> null. */
export function parseNumberInput(text) {
  const raw = String(text ?? '').replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (!raw || !/^-?\d*\.?\d*$/.test(raw) || raw === '-' || raw === '.') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** Clamp a number into [min, max] (either may be undefined). */
export function clampNumber(value, min, max) {
  if (value == null) return value;
  let n = value;
  if (Number.isFinite(min)) n = Math.max(min, n);
  if (Number.isFinite(max)) n = Math.min(max, n);
  return n;
}

/**
 * NumberInput: a number that accepts a decimal comma. Clamped to min/max on blur.
 * @param {object} props
 * @param {string} props.label
 * @param {number|null} props.value
 * @param {(value: number|null) => void} props.onChange
 * @param {number} [props.min]
 * @param {number} [props.max]
 * @param {string} [props.suffix] unit text (e.g. "min", "%")
 */
export function NumberInput({ label, hint, error, required, hideLabel, id, value, onChange, min, max, suffix, className, ...rest }) {
  const [draft, setDraft] = useState(null);
  const shown = draft ?? (value == null ? '' : String(value).replace('.', ','));
  const invalid = draft != null && draft.trim() !== '' && parseNumberInput(draft) == null;
  return (
    <Input
      label={label}
      hint={hint}
      error={error || (invalid ? t('ui.enterNumber') : undefined)}
      required={required}
      hideLabel={hideLabel}
      id={id}
      className={className}
      inputMode="decimal"
      value={shown}
      suffix={suffix}
      onChange={(text) => {
        setDraft(text);
        const n = parseNumberInput(text);
        if (n != null || !text.trim()) onChange?.(n);
      }}
      onBlur={() => {
        const n = clampNumber(parseNumberInput(draft ?? shown), min, max);
        if (draft != null && n !== value) onChange?.(n);
        setDraft(null);
      }}
      {...rest}
    />
  );
}

/**
 * MoneyInput: an amount typed in kroner, stored in minor units (øre). Shows nb-NO formatting
 * ("1 499,50") when not focused.
 * @param {object} props
 * @param {string} props.label
 * @param {number|null} props.valueMinor amount in minor units
 * @param {(minor: number|null) => void} props.onChange
 * @param {string} [props.currency] suffix text, default "kr"
 * @param {boolean} [props.allowNegative]
 */
export function MoneyInput({ label, hint, error, required, hideLabel, id, valueMinor, onChange, currency = 'kr', allowNegative = false, className, ...rest }) {
  const [draft, setDraft] = useState(null);
  const shown = draft ?? (valueMinor == null ? '' : formatMinor(valueMinor));
  const invalid = draft != null && draft.trim() !== '' && parseMoneyInput(draft, { allowNegative }) == null;
  return (
    <Input
      label={label}
      hint={hint}
      error={error || (invalid ? t('ui.enterAmount') : undefined)}
      required={required}
      hideLabel={hideLabel}
      id={id}
      className={className}
      inputMode="decimal"
      value={shown}
      suffix={currency}
      onFocus={() => setDraft(valueMinor == null ? '' : formatMinor(valueMinor))}
      onChange={(text) => {
        setDraft(text);
        const minor = parseMoneyInput(text, { allowNegative });
        if (minor != null || !text.trim()) onChange?.(minor);
      }}
      onBlur={() => setDraft(null)}
      {...rest}
    />
  );
}

/**
 * DateInput: a native date picker (keyboard and screen-reader friendly).
 * @param {object} props
 * @param {string} props.label
 * @param {string} props.value 'YYYY-MM-DD' or ''
 * @param {(value: string) => void} props.onChange
 * @param {string} [props.min]
 * @param {string} [props.max]
 */
export function DateInput(props) {
  return <Input type="date" {...props} />;
}

/**
 * DateRange: from and to dates; `to` cannot be before `from`.
 * @param {object} props
 * @param {string} props.label group label
 * @param {{from: string, to: string}} props.value
 * @param {(value: {from: string, to: string}) => void} props.onChange
 * @param {{id: string, label: string, from: string, to: string}[]} [props.presets] quick ranges
 */
export function DateRange({ label, value, onChange, presets = [], className }) {
  const from = value?.from || '';
  const to = value?.to || '';
  const error = from && to && to < from ? t('ui.endBeforeStart') : undefined;
  return (
    <fieldset className={cx('space-y-2', className)}>
      <legend className="text-[13px] font-medium text-fg">{label}</legend>
      {presets.length ? (
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => {
            const active = p.from === from && p.to === to;
            return (
              <button key={p.id} type="button" aria-pressed={active} onClick={() => onChange?.({ from: p.from, to: p.to })} className={cx('cms-focus rounded-full border px-2.5 py-1 text-xs', active ? 'border-accent bg-accent-soft text-accent-text' : 'border-strong bg-surface text-fg hover:bg-surface-2')}>
                {p.label}
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <DateInput label={t('ui.from')} value={from} max={to || undefined} onChange={(v) => onChange?.({ from: v, to })} />
        <DateInput label={t('ui.to')} value={to} min={from || undefined} error={error} onChange={(v) => onChange?.({ from, to: v })} />
      </div>
    </fieldset>
  );
}
