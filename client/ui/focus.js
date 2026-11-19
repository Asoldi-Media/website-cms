/** Keyboard focus helpers: focusable lookup, Tab trap, Escape, and focus return for overlays. */
import { useEffect, useRef } from 'react';

export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

/** Focusable elements inside a container, in DOM order, skipping hidden ones. */
export function getFocusable(container) {
  if (!container?.querySelectorAll) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.getAttribute?.('aria-hidden') === 'true') return false;
    if (el.closest?.('[inert]')) return false;
    return !(el.offsetParent === null && typeof el.getClientRects === 'function' && el.getClientRects().length === 0);
  });
}

/**
 * Keep Tab and Shift+Tab inside `container`. Returns the element that should get focus, or
 * null when the browser may move focus itself. Calls event.preventDefault() when it wraps.
 */
export function trapTab(event, container, active = globalThis.document?.activeElement) {
  if (event.key !== 'Tab') return null;
  const items = getFocusable(container);
  if (!items.length) {
    event.preventDefault();
    return container;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const inside = items.includes(active);
  if (event.shiftKey && (active === first || !inside)) {
    event.preventDefault();
    return last;
  }
  if (!event.shiftKey && (active === last || !inside)) {
    event.preventDefault();
    return first;
  }
  return null;
}

/**
 * Modal focus handling for an open overlay: moves focus inside on open (the element marked
 * data-autofocus, else the first focusable, else the container), traps Tab, closes on Escape,
 * and returns focus to the element that had it before. `onClose` may be undefined.
 */
export function useOverlayFocus(ref, open, onClose) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const doc = globalThis.document;
    const previous = doc?.activeElement;
    const container = ref.current;
    const target = container?.querySelector?.('[data-autofocus]') || getFocusable(container)[0] || container;
    target?.focus?.();
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeRef.current?.();
        return;
      }
      const next = trapTab(event, ref.current, doc.activeElement);
      next?.focus?.();
    };
    container?.addEventListener('keydown', onKey);
    return () => {
      container?.removeEventListener('keydown', onKey);
      if (previous && typeof previous.focus === 'function' && doc.contains?.(previous)) previous.focus();
    };
  }, [open, ref]);
}

/** Calls handler on Escape anywhere while active (popovers, menus). */
export function useEscape(handler, active = true) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') handlerRef.current?.(event);
    };
    globalThis.document?.addEventListener('keydown', onKey);
    return () => globalThis.document?.removeEventListener('keydown', onKey);
  }, [active]);
}

/** Calls handler on a pointer press outside every given ref while active. */
export function useOutsidePress(refs, handler, active = true) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    if (!active) return undefined;
    const onDown = (event) => {
      const inside = refs.some((r) => r.current && r.current.contains(event.target));
      if (!inside) handlerRef.current?.(event);
    };
    globalThis.document?.addEventListener('mousedown', onDown);
    globalThis.document?.addEventListener('touchstart', onDown);
    return () => {
      globalThis.document?.removeEventListener('mousedown', onDown);
      globalThis.document?.removeEventListener('touchstart', onDown);
    };
    // refs is a stable list of ref objects from the caller.
  }, [active]);
}
