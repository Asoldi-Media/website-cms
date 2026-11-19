/**
 * Combobox (ARIA 1.2 pattern: an input with a listbox popup), and the two pickers built on it:
 * TagPicker (free tags with suggestions) and ProductPicker (async product search).
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import { t } from '../i18n/index.js';
import { cx } from './cx.js';
import { useFieldIds } from './Field.jsx';
import { comboboxKey } from './keys.js';
import { useOutsidePress } from './focus.js';
import { Thumbnail } from './Thumbnail.jsx';

function matches(option, query) {
  const q = String(query || '').trim().toLowerCase();
  return !q || String(option.label).toLowerCase().includes(q);
}

/**
 * Combobox: type to filter, arrows to move, Enter to choose, Escape to close.
 * @param {object} props
 * @param {string} props.label
 * @param {{value: string, label: string, hint?: string, imageUrl?: string}[]} props.options
 * @param {string|string[]|null} props.value one value, or a list when `multiple`
 * @param {(value: string|string[]|null) => void} props.onChange
 * @param {boolean} [props.multiple] chips for the chosen values
 * @param {(query: string) => void} [props.onQueryChange] for server search (options are then not filtered here)
 * @param {boolean} [props.loading] shows "Søker ..." in the list
 * @param {(query: string) => {value: string, label: string}|null} [props.createOption] offer "Legg til <query>"
 * @param {string} [props.placeholder]
 * @param {string} [props.hint]
 * @param {string} [props.error]
 * @param {(option: object) => import('react').ReactNode} [props.renderOption]
 */
export function Combobox({ label, options = [], value, onChange, multiple = false, onQueryChange, loading = false, createOption, placeholder, hint, error, renderOption, id, className }) {
  const ids = useFieldIds(id, { hint, error });
  const listId = `${ids.controlId}-list`;
  const optionId = (i) => `${ids.controlId}-opt-${i}`;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [focused, setFocused] = useState(false);
  const wrap = useRef(null);
  const input = useRef(null);
  const chosen = multiple ? (Array.isArray(value) ? value : []) : value == null || value === '' ? [] : [value];
  const labelOf = (v) => options.find((o) => o.value === v)?.label ?? v;
  const filtered = useMemo(() => {
    const base = onQueryChange ? options : options.filter((o) => matches(o, query));
    const list = multiple ? base.filter((o) => !chosen.includes(o.value)) : base;
    const created = createOption && query.trim() && !options.some((o) => o.label.toLowerCase() === query.trim().toLowerCase()) ? createOption(query.trim()) : null;
    return created ? [...list, { ...created, created: true }] : list;
  }, [options, query, multiple, chosen, createOption, onQueryChange]);
  useOutsidePress([wrap], () => setOpen(false), open);
  useEffect(() => {
    if (active >= filtered.length) setActive(filtered.length ? filtered.length - 1 : -1);
  }, [filtered.length, active]);

  const choose = (option) => {
    if (!option) return;
    if (multiple) {
      onChange?.([...chosen, option.value]);
      setQuery('');
      onQueryChange?.('');
    }
    else {
      onChange?.(option.value);
      setQuery('');
      onQueryChange?.('');
      setOpen(false);
    }
  };
  const remove = (v) => onChange?.(multiple ? chosen.filter((x) => x !== v) : null);
  const onKeyDown = (event) => {
    if (event.key === 'Backspace' && multiple && !query && chosen.length) {
      remove(chosen[chosen.length - 1]);
      return;
    }
    const next = comboboxKey({ open, active, count: filtered.length }, event.key, { altKey: event.altKey });
    if (!next) return;
    if (event.key !== 'Tab') event.preventDefault();
    if (event.key === 'Escape' && !open && query) {
      setQuery('');
      onQueryChange?.('');
    }
    setOpen(next.open);
    setActive(next.active);
    if (next.select != null) {
      choose(filtered[next.select]);
      if (multiple) setOpen(true);
    }
  };
  // Single choice: the chosen label shows while the field is not being edited; while focused the
  // person types a new query and the current choice is the placeholder.
  const editing = focused || open;
  const shownValue = !multiple && !editing && chosen.length ? labelOf(chosen[0]) : query;
  const shownPlaceholder = multiple ? (chosen.length ? '' : placeholder) : editing && chosen.length ? labelOf(chosen[0]) : placeholder;

  return (
    <div ref={wrap} className={cx('space-y-1', className)}>
      <label htmlFor={ids.controlId} className="block text-[13px] font-medium text-fg">{label}</label>
      <div className={cx('cms-focus-within relative flex min-h-9 flex-wrap items-center gap-1 rounded-cms-sm border bg-surface px-2 py-1', error ? 'border-danger' : 'border-strong')}>
        {multiple ? chosen.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-full bg-surface-2 py-0.5 pl-2 pr-1 text-xs text-neutral-text">
            {labelOf(v)}
            <button type="button" onClick={() => remove(v)} aria-label={t('ui.remove', { name: labelOf(v) })} className="cms-focus inline-flex h-4 w-4 items-center justify-center rounded-full hover:bg-surface">
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        )) : null}
        <input
          ref={input}
          id={ids.controlId}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && active >= 0 && filtered[active] ? optionId(active) : undefined}
          aria-describedby={ids.describedBy}
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          value={shownValue}
          placeholder={shownPlaceholder}
          onChange={(e) => {
            setQuery(e.target.value);
            onQueryChange?.(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => {
            setFocused(true);
            if (!multiple) setQuery('');
          }}
          onBlur={() => {
            setFocused(false);
            setOpen(false);
            setActive(-1);
            if (!multiple) setQuery('');
          }}
          onClick={() => setOpen(true)}
          onKeyDown={onKeyDown}
          className="min-w-[6rem] flex-1 bg-transparent px-1 py-1 text-sm text-fg outline-none placeholder:text-muted"
        />
        <ChevronDown size={16} className="pointer-events-none mr-1 text-muted" aria-hidden="true" />
        {open ? (
          <ul id={listId} role="listbox" aria-label={label} aria-multiselectable={multiple || undefined} className="absolute left-0 right-0 top-full z-40 mt-1 max-h-64 overflow-y-auto rounded-cms border border-subtle bg-surface py-1 shadow-cms-raised">
            {loading ? <li role="presentation" className="px-3 py-2 text-sm text-muted">{t('ui.searching')}</li> : null}
            {!loading && !filtered.length ? <li role="presentation" className="px-3 py-2 text-sm text-muted">{t('ui.noMatches')}</li> : null}
            {filtered.map((o, i) => {
              const selected = chosen.includes(o.value);
              return (
                <li
                  key={`${o.value}-${i}`}
                  id={optionId(i)}
                  role="option"
                  aria-selected={selected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(o)}
                  onMouseEnter={() => setActive(i)}
                  className={cx('flex cursor-pointer items-center gap-2 px-3 py-2 text-sm text-fg', i === active && 'bg-surface-2')}
                >
                  {renderOption ? renderOption(o) : <span className="min-w-0 flex-1 truncate">{o.created ? t('ui.addNew', { name: o.label }) : o.label}</span>}
                  {selected ? <Check size={14} className="text-accent-text" aria-hidden="true" /> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      {hint ? <p id={ids.hintId} className="text-xs text-muted">{hint}</p> : null}
      {error ? <p id={ids.errorId} className="text-xs text-danger-text" role="alert">{error}</p> : null}
    </div>
  );
}

/** Normalise a typed tag: trimmed, single spaces, at most 40 characters. */
export function normalizeTag(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/**
 * TagPicker: choose existing tags or add new ones.
 * @param {object} props
 * @param {string} props.label
 * @param {string[]} props.value
 * @param {(tags: string[]) => void} props.onChange
 * @param {string[]} [props.suggestions] existing tags
 * @param {boolean} [props.allowNew] default true
 */
export function TagPicker({ label, value = [], onChange, suggestions = [], allowNew = true, hint, placeholder = t('ui.tagPlaceholder'), className }) {
  const options = useMemo(() => [...new Set([...suggestions, ...value])].map((t) => ({ value: t, label: t })), [suggestions, value]);
  return (
    <Combobox
      label={label}
      hint={hint}
      placeholder={placeholder}
      multiple
      options={options}
      value={value}
      onChange={(tags) => onChange?.([...new Set(tags.map(normalizeTag).filter(Boolean))])}
      createOption={allowNew ? (q) => (normalizeTag(q) ? { value: normalizeTag(q), label: normalizeTag(q) } : null) : undefined}
      className={className}
    />
  );
}

/**
 * ProductPicker: search products on the server and choose one or more.
 * @param {object} props
 * @param {string} props.label
 * @param {string[]} props.value product ids
 * @param {(ids: string[]) => void} props.onChange
 * @param {(query: string) => Promise<{id: string, name: string, imageUrl?: string}[]>} props.search
 * @param {{id: string, name: string}[]} [props.known] already-loaded products, for chip labels
 * @param {boolean} [props.multiple] default true
 */
export function ProductPicker({ label, value = [], onChange, search, known = [], multiple = true, hint, className }) {
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const cache = useRef(new Map(known.map((p) => [p.id, p])));
  const listId = useId();
  const run = async (query) => {
    const n = ++seq.current;
    setLoading(true);
    try {
      const rows = (await search?.(query)) || [];
      if (n !== seq.current) return;
      for (const p of rows) cache.current.set(p.id, p);
      setResults(rows);
    }
    catch {
      if (n === seq.current) setResults([]);
    }
    finally {
      if (n === seq.current) setLoading(false);
    }
  };
  useEffect(() => {
    run('');
    // Load the first page once.
  }, []);
  const ids = Array.isArray(value) ? value : [];
  const options = [...results, ...ids.filter((id) => !results.some((p) => p.id === id)).map((id) => cache.current.get(id) || { id, name: id })]
    .map((p) => ({ value: p.id, label: p.name, imageUrl: p.imageUrl }));
  return (
    <Combobox
      id={`pp${listId.replace(/[^a-zA-Z0-9_-]/g, '')}`}
      label={label}
      hint={hint}
      placeholder={t('ui.productSearch')}
      multiple={multiple}
      options={options}
      value={multiple ? ids : ids[0] ?? null}
      onChange={(v) => onChange?.(multiple ? v : v == null ? [] : [v])}
      onQueryChange={run}
      loading={loading}
      renderOption={(o) => (
        <>
          <Thumbnail src={o.imageUrl} alt="" size="sm" />
          <span className="min-w-0 flex-1 truncate">{o.label}</span>
        </>
      )}
      className={className}
    />
  );
}
