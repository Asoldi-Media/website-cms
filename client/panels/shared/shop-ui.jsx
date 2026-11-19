/** Small shared UI pieces and the admin API hook for the shop pages. Texts and formats follow the admin language. */
import { useCallback, useEffect, useState } from 'react';
import { getLang, t, useT } from '../../i18n/index.js';
import { TIME_ZONE, localeFor, money } from '../../i18n/fmt.js';
import './texts.js';

export const API = '/api/cms';
export const inputClass = 'w-full px-3 py-2 rounded-lg bg-white border border-[#c9cccf] text-[#1a1c1e] text-sm placeholder:text-[#8c9196] focus:outline-none focus:border-[#FF5B00] focus:ring-2 focus:ring-[#FF5B00]/20';

/** fetch wrapper: JSON in/out, throws Error(message) on non-2xx. */
export function useShopApi(authHeaders) {
  return useCallback(
    async (method, path, body, { raw = false, contentType } = {}) => {
      const headers = { ...authHeaders() };
      let payload;
      if (body instanceof FormData) payload = body;
      else if (typeof body === 'string') {
        payload = body;
        headers['Content-Type'] = contentType || 'text/plain';
      } else if (body !== undefined) {
        payload = JSON.stringify(body);
        headers['Content-Type'] = 'application/json';
      }
      const res = await fetch(`${API}${path}`, { method, headers, body: payload });
      if (raw) return res;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || t('shopUi.requestFailed', { status: String(res.status) }));
      return data;
    },
    [authHeaders]
  );
}

/** Loads `path` on mount and whenever deps change; returns [data, reload, error]. */
export function useLoad(api, path, initial, deps = []) {
  const [data, setData] = useState(initial);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api('GET', path));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [api, path, ...deps]);
  useEffect(() => {
    reload();
  }, [reload]);
  return [data, reload, error];
}

/** Minor units as a formatted amount in the admin language ('129,50 kr' / 'NOK 129.50'). */
export function kr(minor, currency = 'nok') {
  return money(Number(minor) || 0, String(currency || 'nok').toUpperCase(), getLang());
}

/** An ISO date in the admin language and Oslo time, with (24-hour clock) or without the time. */
export function when(value, withTime = true) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const locale = localeFor(getLang());
  return withTime
    ? d.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23', timeZone: TIME_ZONE })
    : d.toLocaleDateString(locale, { timeZone: TIME_ZONE });
}

/** Panel card with a title and optional actions. */
export function Card({ title, actions, children, className = '' }) {
  return (
    <div className={`rounded-xl bg-white border border-[#e3e3e3] shadow-sm p-5 mb-4 ${className}`}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          {title && <h3 className="text-[#1a1c1e] font-semibold">{title}</h3>}
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}

/** Button in the admin style; kind picks the colour. */
export function Btn({ kind = 'primary', className = '', ...props }) {
  const look = {
    primary: 'bg-[#FF5B00] text-white hover:bg-[#e55200]',
    ghost: 'bg-white text-[#1a1c1e] border border-[#c9cccf] hover:bg-[#f6f6f7]',
    danger: 'bg-white text-[#b42318] border border-[#f3c1bc] hover:bg-[#fff5f4]',
  }[kind];
  return <button type="button" {...props} className={`px-3 py-2 rounded-lg text-sm font-medium disabled:opacity-50 ${look} ${className}`} />;
}

/** Labelled form field with an optional hint. */
export function Field({ label, hint, children, className = '' }) {
  return (
    <label className={`block ${className}`}>
      <span className="block text-xs font-medium text-[#6d7175] mb-1">{label}</span>
      {children}
      {hint && <span className="block text-xs text-gray-500 mt-1">{hint}</span>}
    </label>
  );
}

/** Checkbox with a label. */
export function Check({ label, checked, onChange, disabled }) {
  return (
    <label className="flex items-center gap-2 text-sm text-[#1a1c1e]">
      <input type="checkbox" checked={Boolean(checked)} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** Small status pill. */
export function Badge({ tone = 'gray', children }) {
  const look = {
    gray: 'bg-[#f1f2f4] text-[#4a4a4a]',
    green: 'bg-[#e7f6ee] text-[#0b7a43]',
    yellow: 'bg-[#fff6e0] text-[#8a6116]',
    red: 'bg-[#fff0ee] text-[#b42318]',
    blue: 'bg-[#eef4ff] text-[#1f5196]',
  }[tone];
  return <span className={`inline-block px-2 py-0.5 rounded text-xs ${look}`}>{children}</span>;
}

/** Red error line; renders nothing without an error. */
export function ErrorLine({ error }) {
  return error ? <p className="text-red-400 text-sm mb-3">{error}</p> : null;
}

/** Notice shown to staff that only the owner can change this. */
export function OwnerNote({ isOwner }) {
  const { t } = useT();
  return isOwner ? null : <p className="text-[#8a6116] text-xs mb-3">{t('shopUi.ownerOnly')}</p>;
}

/** Runs an action with loading + alert on failure; returns the result or null. */
export function useAction(setLoading) {
  return useCallback(
    async (fn, { confirm: question } = {}) => {
      if (question && !window.confirm(question)) return null;
      setLoading(true);
      try {
        return await fn();
      } catch (err) {
        window.alert(err.message || t('shopUi.failed'));
        return null;
      } finally {
        setLoading(false);
      }
    },
    [setLoading]
  );
}
