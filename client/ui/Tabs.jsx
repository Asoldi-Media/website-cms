/** Tabs: an ARIA tablist with roving focus (arrow keys, Home, End). */
import { useId, useRef } from 'react';
import { cx } from './cx.js';
import { rovingIndex } from './keys.js';

/**
 * Tabs. Controlled: the parent keeps `value` (often a ?tab= query in the hash route).
 * @param {object} props
 * @param {{id: string, label: string, count?: number, disabled?: boolean}[]} props.tabs
 * @param {string} props.value selected tab id
 * @param {(id: string) => void} props.onChange
 * @param {string} props.label accessible name of the tab list
 * @param {string} [props.idBase] prefix for tab/panel ids (pair with TabPanel)
 */
export function Tabs({ tabs, value, onChange, label, idBase, className }) {
  const autoId = useId();
  const base = idBase || autoId;
  const refs = useRef([]);
  const current = Math.max(0, tabs.findIndex((t) => t.id === value));
  // Only the selected tab's panel is in the page, so only that tab sets aria-controls.
  const onKeyDown = (event) => {
    const next = rovingIndex(current, tabs.length, event.key, { orientation: 'horizontal', disabled: tabs.map((t, i) => (t.disabled ? i : -1)).filter((i) => i >= 0) });
    if (next == null || next === current) return;
    event.preventDefault();
    onChange(tabs[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className={cx('flex gap-1 overflow-x-auto border-b border-subtle', className)}>
      {tabs.map((tab, i) => {
        const selected = i === current;
        return (
          <button
            key={tab.id}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="tab"
            id={`${base}-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={selected ? `${base}-panel-${tab.id}` : undefined}
            tabIndex={selected ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => onChange(tab.id)}
            className={cx(
              'cms-focus cms-motion -mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors',
              selected ? 'border-accent font-semibold text-fg' : 'border-transparent text-muted hover:text-fg',
              tab.disabled && 'opacity-50',
            )}
          >
            {tab.label}
            {Number.isFinite(tab.count) ? <span className="rounded-full bg-surface-2 px-1.5 text-xs text-neutral-text">{tab.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * TabPanel: the content of one tab, labelled by its tab.
 * @param {object} props
 * @param {string} props.idBase same idBase as Tabs
 * @param {string} props.id tab id
 */
export function TabPanel({ idBase, id, children, className }) {
  return (
    <div role="tabpanel" id={`${idBase}-panel-${id}`} aria-labelledby={`${idBase}-tab-${id}`} tabIndex={0} className={cx('cms-focus pt-4', className)}>
      {children}
    </div>
  );
}
