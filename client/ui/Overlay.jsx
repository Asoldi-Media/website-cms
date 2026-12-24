/**
 * Overlays: Modal, Drawer, ConfirmDialog (+ useConfirm, which replaces window.confirm), Popover,
 * Menu and Tooltip. Modal and Drawer trap focus, close on Escape and give focus back.
 */
import { cloneElement, useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { t } from '../i18n/index.js';
import { cx } from './cx.js';
import { Button, IconButton } from './Button.jsx';
import { useEscape, useOutsidePress, useOverlayFocus } from './focus.js';
import { rovingIndex } from './keys.js';

function Portal({ children }) {
  const target = typeof document !== 'undefined' ? document.body : null;
  return target ? createPortal(children, target) : children;
}

const MODAL_SIZES = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl' };

/**
 * Modal: a dialog over the page.
 * @param {object} props
 * @param {boolean} props.open
 * @param {string} props.title heading, also the dialog's accessible name
 * @param {() => void} props.onClose Escape, the close button and the backdrop call it
 * @param {import('react').ReactNode} [props.footer] actions row
 * @param {'sm'|'md'|'lg'} [props.size] default md
 * @param {'dialog'|'alertdialog'} [props.role] default dialog
 * @param {string} [props.description] text that also becomes aria-describedby
 */
export function Modal({ open, title, onClose, footer, size = 'md', role = 'dialog', description, children }) {
  const ref = useRef(null);
  const titleId = useId();
  const descId = useId();
  useOverlayFocus(ref, open, onClose);
  if (!open) return null;
  return (
    <Portal>
      <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
        <div className="absolute inset-0 bg-overlay" aria-hidden="true" onClick={onClose} />
        <div
          ref={ref}
          role={role}
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description ? descId : undefined}
          tabIndex={-1}
          className={cx('relative z-10 flex max-h-[90vh] w-full flex-col rounded-t-cms bg-surface text-fg shadow-cms-raised sm:rounded-cms', MODAL_SIZES[size] || MODAL_SIZES.md)}
        >
          <div className="flex items-start justify-between gap-3 border-b border-subtle px-4 py-3">
            <h2 id={titleId} className="text-base font-semibold">{title}</h2>
            <IconButton label={t('ui.close')} icon={X} size="sm" onClick={onClose} />
          </div>
          <div className="overflow-y-auto px-4 py-4">
            {description ? <p id={descId} className="mb-3 text-sm text-muted">{description}</p> : null}
            {children}
          </div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-subtle px-4 py-3">{footer}</div> : null}
        </div>
      </div>
    </Portal>
  );
}

/**
 * Drawer: a panel that slides in from the side (order details, filters, mobile navigation).
 * @param {object} props
 * @param {boolean} props.open
 * @param {string} props.title
 * @param {() => void} props.onClose
 * @param {'right'|'left'} [props.side] default right
 * @param {import('react').ReactNode} [props.footer]
 */
export function Drawer({ open, title, onClose, side = 'right', footer, children }) {
  const ref = useRef(null);
  const titleId = useId();
  useOverlayFocus(ref, open, onClose);
  if (!open) return null;
  return (
    <Portal>
      <div className="fixed inset-0 z-50">
        <div className="absolute inset-0 bg-overlay" aria-hidden="true" onClick={onClose} />
        <div
          ref={ref}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          className={cx('absolute top-0 flex h-full w-full max-w-md flex-col bg-surface text-fg shadow-cms-raised', side === 'left' ? 'left-0' : 'right-0')}
        >
          <div className="flex items-center justify-between gap-3 border-b border-subtle px-4 py-3">
            <h2 id={titleId} className="text-base font-semibold">{title}</h2>
            <IconButton label={t('ui.close')} icon={X} size="sm" onClick={onClose} />
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-subtle px-4 py-3">{footer}</div> : null}
        </div>
      </div>
    </Portal>
  );
}

/**
 * ConfirmDialog: asks before a destructive or important action.
 * @param {object} props
 * @param {boolean} props.open
 * @param {string} props.title
 * @param {string} [props.message]
 * @param {string} [props.confirmLabel] default "Bekreft"
 * @param {string} [props.cancelLabel] default "Avbryt"
 * @param {'primary'|'danger'} [props.tone] default primary
 * @param {boolean} [props.busy] confirm button shows a spinner
 * @param {() => void} props.onConfirm
 * @param {() => void} props.onCancel
 */
export function ConfirmDialog({ open, title, message, confirmLabel = t('ui.confirm'), cancelLabel = t('common.cancel'), tone = 'primary', busy = false, onConfirm, onCancel }) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      size="sm"
      role="alertdialog"
      description={message}
      footer={(
        <>
          <Button variant="secondary" onClick={onCancel} data-autofocus>{cancelLabel}</Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} loading={busy} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      )}
    />
  );
}

/**
 * useConfirm(): [confirm, element]. `await confirm({ title, message, confirmLabel, tone })`
 * resolves true or false. Render `element` once in the component.
 */
export function useConfirm() {
  const [state, setState] = useState(null);
  const confirm = useCallback((options) => new Promise((resolve) => {
    setState({ ...(typeof options === 'string' ? { title: options } : options), resolve });
  }), []);
  const close = (answer) => {
    state?.resolve(answer);
    setState(null);
  };
  const element = (
    <ConfirmDialog
      open={Boolean(state)}
      title={state?.title || ''}
      message={state?.message}
      confirmLabel={state?.confirmLabel}
      cancelLabel={state?.cancelLabel}
      tone={state?.tone}
      onConfirm={() => close(true)}
      onCancel={() => close(false)}
    />
  );
  return [confirm, element];
}

/**
 * Popover: a small dialog anchored to its trigger. `trigger` receives the props for the button.
 * @param {object} props
 * @param {string} props.label accessible name of the popover
 * @param {(props: object) => import('react').ReactNode} props.trigger renders the trigger button
 * @param {'start'|'end'} [props.align] default start
 * @param {(close: () => void) => import('react').ReactNode} props.children content (gets close)
 * @param {(open: boolean, action: string) => boolean} [props.reduce] next open state for toggle, escape, outside, close and window-blur
 * @param {boolean} [props.closeOnWindowBlur] a click into an iframe blurs the window; that click is not an outside press
 */
export function Popover({ label, trigger, align = 'start', children, className, reduce, closeOnWindowBlur = false }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef(null);
  const triggerRef = useRef(null);
  const reduceRef = useRef(reduce);
  reduceRef.current = reduce;
  const dispatch = useCallback((action) => {
    setOpen((current) => {
      const decide = reduceRef.current;
      if (typeof decide === 'function') return Boolean(decide(current, action));
      return action === 'toggle' ? !current : false;
    });
  }, []);
  const close = useCallback((action = 'close') => {
    dispatch(action);
    triggerRef.current?.focus?.();
  }, [dispatch]);
  useEscape(() => close('escape'), open);
  useOutsidePress([wrap], () => dispatch('outside'), open);
  useEffect(() => {
    if (!open || !closeOnWindowBlur) return undefined;
    const onBlur = () => dispatch('window-blur');
    globalThis.window?.addEventListener('blur', onBlur);
    return () => globalThis.window?.removeEventListener('blur', onBlur);
  }, [open, closeOnWindowBlur, dispatch]);
  return (
    <div ref={wrap} className={cx('relative inline-block', className)}>
      {trigger({ ref: triggerRef, 'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-controls': open ? id : undefined, onClick: () => dispatch('toggle') })}
      {open ? (
        <div id={id} role="dialog" aria-label={label} className={cx('absolute z-40 mt-1 min-w-[14rem] rounded-cms border border-subtle bg-surface p-3 text-fg shadow-cms-raised', align === 'end' ? 'right-0' : 'left-0')}>
          {typeof children === 'function' ? children(() => close('close')) : children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Menu: a button that opens a list of actions (role="menu"; arrows, Home, End, Escape).
 * @param {object} props
 * @param {string} props.label trigger text and the menu's accessible name
 * @param {{id: string, label: string, onSelect: () => void, tone?: 'danger', disabled?: boolean}[]} props.items
 * @param {Function} [props.icon] lucide icon for an icon-only trigger (label stays the name)
 * @param {'start'|'end'} [props.align] default end
 */
export function Menu({ label, items = [], icon, align = 'end', className }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const triggerRef = useRef(null);
  const itemRefs = useRef([]);
  const wrap = useRef(null);
  const close = useCallback((focusTrigger = true) => {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus?.();
  }, []);
  useEscape(() => close(true), open);
  useOutsidePress([wrap], () => close(false), open);
  const disabled = items.map((it, i) => (it.disabled ? i : -1)).filter((i) => i >= 0);
  const openMenu = (index) => {
    setOpen(true);
    setTimeout(() => itemRefs.current[index]?.focus?.(), 0);
  };
  const onTriggerKey = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openMenu(rovingIndex(-1, items.length, 'ArrowDown', { orientation: 'vertical', disabled }) ?? 0);
    }
    else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu(rovingIndex(items.length, items.length, 'ArrowUp', { orientation: 'vertical', disabled }) ?? 0);
    }
  };
  const onMenuKey = (event) => {
    const current = itemRefs.current.findIndex((el) => el === event.target);
    const next = rovingIndex(current, items.length, event.key, { orientation: 'vertical', disabled });
    if (next != null) {
      event.preventDefault();
      itemRefs.current[next]?.focus?.();
    }
    else if (event.key === 'Tab') {
      close(false);
    }
  };
  const Trigger = icon ? IconButton : Button;
  return (
    <div ref={wrap} className={cx('relative inline-block', className)}>
      <Trigger
        ref={triggerRef}
        label={icon ? label : undefined}
        icon={icon}
        variant="secondary"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : openMenu(0))}
        onKeyDown={onTriggerKey}
      >
        {icon ? null : label}
      </Trigger>
      {open ? (
        <div id={menuId} role="menu" aria-label={label} onKeyDown={onMenuKey} className={cx('absolute z-40 mt-1 min-w-[12rem] rounded-cms border border-subtle bg-surface py-1 text-fg shadow-cms-raised', align === 'end' ? 'right-0' : 'left-0')}>
          {items.map((item, i) => (
            <button
              key={item.id}
              ref={(el) => { itemRefs.current[i] = el; }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={item.disabled}
              aria-disabled={item.disabled || undefined}
              onClick={() => {
                close(true);
                item.onSelect?.();
              }}
              className={cx('cms-focus flex w-full items-center px-3 py-2 text-left text-sm hover:bg-surface-2 focus:bg-surface-2', item.tone === 'danger' ? 'text-danger-text' : 'text-fg', item.disabled && 'opacity-50')}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Tooltip: a short description shown on hover and keyboard focus (role="tooltip"). The child
 * must be a single focusable element; it gets aria-describedby.
 * @param {object} props
 * @param {string} props.text
 * @param {import('react').ReactElement} props.children
 */
export function Tooltip({ text, children }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  useEscape(() => setOpen(false), open);
  const child = cloneElement(children, {
    'aria-describedby': [children.props['aria-describedby'], id].filter(Boolean).join(' '),
    onMouseEnter: (e) => { setOpen(true); children.props.onMouseEnter?.(e); },
    onMouseLeave: (e) => { setOpen(false); children.props.onMouseLeave?.(e); },
    onFocus: (e) => { setOpen(true); children.props.onFocus?.(e); },
    onBlur: (e) => { setOpen(false); children.props.onBlur?.(e); },
  });
  return (
    <span className="relative inline-flex">
      {child}
      <span id={id} role="tooltip" className={cx('pointer-events-none absolute bottom-full left-1/2 z-40 mb-1 w-max max-w-[16rem] -translate-x-1/2 rounded-cms-sm bg-fg px-2 py-1 text-xs text-surface shadow-cms-raised', open ? 'block' : 'hidden')}>
        {text}
      </span>
    </span>
  );
}
