/**
 * Unsaved-changes tracking for SaveBar: isDirty, useDirty, and the leave guards that the
 * hash router (app/router.js, admin shell) and the browser's beforeunload consult.
 */
import { useEffect, useMemo, useRef } from 'react';

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** True when current differs from initial (deep, key order ignored, undefined keys ignored). */
export function isDirty(initial, current) {
  return stable(initial) !== stable(current);
}

const guards = new Set();

/** Register a guard: fn() returns true when leaving would lose work. Returns an unregister function. */
export function registerLeaveGuard(fn) {
  guards.add(fn);
  return () => guards.delete(fn);
}

/** True when any registered guard reports unsaved work. */
export function hasUnsavedWork() {
  for (const guard of guards) {
    try {
      if (guard()) return true;
    }
    catch {
      return true;
    }
  }
  return false;
}

/**
 * Ask before leaving when work is unsaved. `ask(message)` shows the question (ConfirmDialog in
 * the app; injected so the router can await it). Resolves true when leaving is fine.
 */
export async function confirmLeave(ask, message = 'Du har endringer som ikke er lagret. Vil du forlate siden?') {
  if (!hasUnsavedWork()) return true;
  return Boolean(await ask(message));
}

/** beforeunload handler: blocks the browser close/reload prompt while work is unsaved. */
export function beforeUnloadHandler(event) {
  if (!hasUnsavedWork()) return undefined;
  event.preventDefault();
  event.returnValue = '';
  return '';
}

let unloadHolders = 0;

/**
 * Hold the shared beforeunload listener: it is added when the first holder arrives and removed
 * only when the last one leaves, so one form unmounting never drops the prompt of another that
 * is still dirty. Returns the release function (safe to call twice).
 */
export function holdBeforeUnload(target = typeof window === 'undefined' ? null : window) {
  if (!target) return () => {};
  if (unloadHolders === 0) target.addEventListener('beforeunload', beforeUnloadHandler);
  unloadHolders += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    unloadHolders -= 1;
    if (unloadHolders === 0) target.removeEventListener('beforeunload', beforeUnloadHandler);
  };
}

/**
 * useDirty(initial, current) -> true while current differs from initial. While dirty, the page
 * holds a leave guard (router) and a beforeunload prompt (browser). After a save, set `initial`
 * to the saved value; the guard then releases.
 */
export function useDirty(initial, current) {
  const dirty = useMemo(() => isDirty(initial, current), [initial, current]);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    const unregister = registerLeaveGuard(() => dirtyRef.current);
    const releaseUnload = holdBeforeUnload();
    return () => {
      unregister();
      releaseUnload();
    };
  }, []);
  return dirty;
}
