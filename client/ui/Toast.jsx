/** Toasts: ToastProvider renders messages from useToast() and from api.js (toast-bus.js). */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { t } from '../i18n/index.js';
import { cx, toneClasses } from './cx.js';
import { notify, subscribeToasts } from './toast-bus.js';

const ToastContext = createContext({ show: notify, dismiss: () => {} });

/**
 * ToastProvider: wrap the admin once. Polite messages are announced in a status region; danger
 * messages in an alert region. Each toast closes itself after its timeout, or with its button.
 * @param {object} props
 * @param {number} [props.max] how many toasts are visible at once (default 4)
 */
export function ToastProvider({ max = 4, children }) {
  const [toasts, setToasts] = useState([]);
  const timers = useRef(new Map());
  const dismiss = useCallback((id) => {
    setToasts((list) => list.filter((t) => t.id !== id));
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
  }, []);
  useEffect(() => subscribeToasts((toast) => {
    setToasts((list) => [...list.filter((t) => t.id !== toast.id), toast].slice(-max));
    if (toast.timeoutMs > 0) timers.current.set(toast.id, setTimeout(() => dismiss(toast.id), toast.timeoutMs));
  }), [dismiss, max]);
  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
  }, []);
  const value = useMemo(() => ({ show: notify, dismiss }), [dismiss]);
  const polite = toasts.filter((t) => t.tone !== 'danger');
  const urgent = toasts.filter((t) => t.tone === 'danger');
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 flex-col gap-2">
        <div role="status" aria-live="polite" className="flex flex-col gap-2">
          {polite.map((t) => <ToastItem key={t.id} toast={t} onDismiss={dismiss} />)}
        </div>
        <div role="alert" aria-live="assertive" className="flex flex-col gap-2">
          {urgent.map((t) => <ToastItem key={t.id} toast={t} onDismiss={dismiss} />)}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({ toast, onDismiss }) {
  return (
    <div className={cx('pointer-events-auto flex items-start gap-3 rounded-cms border border-subtle px-3 py-2.5 text-sm shadow-cms-raised', toneClasses(toast.tone === 'info' ? 'neutral' : toast.tone))}>
      <p className="min-w-0 flex-1">{toast.message}</p>
      <button type="button" onClick={() => onDismiss(toast.id)} aria-label={t('ui.closeMessage')} className="cms-focus -mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-cms-sm hover:bg-surface">
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/** useToast() -> { show(message | {tone, message, timeoutMs}), dismiss(id) }. Replaces alert(). */
export function useToast() {
  return useContext(ToastContext);
}
