/** Admin payment setup: connect the seller's Stripe or PayPal account through the Asoldi hub. */
import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../i18n/index.js';
import './texts.js';

const API = '/api/cms';

function Pill({ tone, children }) {
  const tones = {
    ok: 'bg-green-500/15 text-green-300 border-green-500/30',
    warn: 'bg-yellow-500/15 text-yellow-200 border-yellow-500/30',
    off: 'bg-white/5 text-gray-400 border-white/10',
  };
  return <span className={`inline-block text-xs px-2 py-0.5 rounded-full border ${tones[tone]}`}>{children}</span>;
}

function stripeState(s, t) {
  if (!s?.available) return { tone: 'off', label: t('payments.unavailable') };
  if (s.ready) return { tone: 'ok', label: t('payments.stripeReady') };
  if (s.connected) return { tone: 'warn', label: s.detailsSubmitted ? t('payments.stripeWaiting') : t('payments.setupIncomplete') };
  return { tone: 'off', label: t('payments.notConnected') };
}

function paypalState(p, t) {
  if (!p?.available) return { tone: 'off', label: t('payments.unavailable') };
  if (p.ready) return { tone: 'ok', label: p.method === 'email' ? t('payments.paypalReadyEmail', { email: p.email }) : t('payments.paypalReady') };
  if (p.connected) return { tone: 'warn', label: t('payments.paypalCannotReceive') };
  if (p.pending) return { tone: 'warn', label: t('payments.paypalPending') };
  return { tone: 'off', label: t('payments.notConnected') };
}

/** Payment setup admin tab. */
export function PaymentsPanel({ authHeaders, loading, setLoading }) {
  const { t } = useT();
  const [payments, setPayments] = useState(null);
  const [error, setError] = useState('');
  const [paypalEmail, setPaypalEmail] = useState('');
  const [showEmail, setShowEmail] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`${API}/payments`, { headers: authHeaders() });
    if (!res.ok) return;
    setPayments(await res.json());
  }, [authHeaders]);

  useEffect(() => {
    load();
    if (new URLSearchParams(window.location.search).has('payments')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [load]);

  const post = async (path, body) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API}${path}`, {
        method: path === '/payments' ? 'PUT' : 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === 'paypal_partner_missing' || data.code === 'paypal_partner_not_approved') setShowEmail(true);
        setError(res.status === 403 ? t('payments.ownerOnly') : data.message || t('payments.failed'));
        return null;
      }
      return data;
    } finally {
      setLoading(false);
    }
  };

  const connectStripe = async () => {
    const data = await post('/payments/stripe/connect');
    if (data?.url) window.location.href = data.url;
  };

  const connectPaypal = async () => {
    const data = await post('/payments/paypal/connect');
    if (data?.url) window.location.href = data.url;
    else if (data) load();
  };

  const savePaypalEmail = async (e) => {
    e.preventDefault();
    const data = await post('/payments/paypal/connect', { email: paypalEmail });
    if (data) {
      setShowEmail(false);
      load();
    }
  };

  const disconnect = async (provider) => {
    if (!window.confirm(provider === 'stripe' ? t('payments.confirmDisconnectStripe') : t('payments.confirmDisconnectPaypal'))) return;
    const data = await post('/payments/disconnect', { provider });
    if (data) setPayments(data);
  };

  const toggle = async (provider, enabled) => {
    const data = await post('/payments', { [provider]: { enabled } });
    if (data) setPayments(data);
  };

  if (!payments) return <p className="text-gray-400">{t('payments.loading')}</p>;

  if (!payments.linked) {
    return (
      <p className="text-gray-400 text-sm">
        {t('payments.notLinked')}
      </p>
    );
  }

  const s = payments.stripe;
  const p = payments.paypal;
  const sState = stripeState(s, t);
  const pState = paypalState(p, t);

  return (
    <div className="space-y-6">
      <p className="text-gray-400 text-sm">
        {t('payments.intro')}
      </p>
      {!payments.hubReachable && <p className="text-yellow-300 text-sm">{t('payments.hubUnreachable')}</p>}

      <section className="rounded-xl bg-[#2a2a2a] border border-white/10 p-6 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-lg font-medium text-white">{t('payments.stripeTitle')}</h2>
          <Pill tone={sState.tone}>{sState.label}</Pill>
        </div>
        {s.mode === 'test' && <p className="text-xs text-yellow-300">{t('payments.stripeTestMode')}</p>}
        {s.connected && s.displayName && <p className="text-sm text-gray-300">{t('payments.account', { name: s.email ? `${s.displayName} (${s.email})` : s.displayName })}</p>}
        {s.connected && !s.ready && s.currentlyDue > 0 && <p className="text-sm text-yellow-200">{t('payments.stripeDue', { count: s.currentlyDue })}</p>}
        <div className="flex flex-wrap gap-2">
          {s.available && !s.ready && (
            <button type="button" disabled={loading} onClick={connectStripe} className="px-4 py-2 rounded-lg bg-[#635bff] text-white font-medium disabled:opacity-50">
              {s.connected ? t('payments.stripeFinish') : t('payments.stripeConnect')}
            </button>
          )}
          {s.ready && (
            <a href="https://dashboard.stripe.com" target="_blank" rel="noreferrer" className="px-4 py-2 rounded-lg bg-white/10 text-white text-sm">
              {t('payments.stripeOpen')}
            </a>
          )}
          {s.connected && (
            <button type="button" disabled={loading} onClick={() => disconnect('stripe')} className="px-4 py-2 rounded-lg text-sm text-gray-300 hover:text-white">
              {t('payments.disconnect')}
            </button>
          )}
        </div>
        {s.ready && (
          <label className="flex items-center gap-2 text-white text-sm">
            <input type="checkbox" checked={!!s.enabled} disabled={loading} onChange={(e) => toggle('stripe', e.target.checked)} />
            {t('payments.stripeShow')}
          </label>
        )}
      </section>

      <section className="rounded-xl bg-[#2a2a2a] border border-white/10 p-6 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-lg font-medium text-white">PayPal</h2>
          <Pill tone={pState.tone}>{pState.label}</Pill>
        </div>
        {p.mode === 'sandbox' && p.available && <p className="text-xs text-yellow-300">{t('payments.paypalTestMode')}</p>}
        <div className="flex flex-wrap gap-2">
          {p.available && p.loginAvailable && !p.ready && (
            <button type="button" disabled={loading} onClick={connectPaypal} className="px-4 py-2 rounded-lg bg-[#ffc439] text-black font-medium disabled:opacity-50">
              {p.pending ? t('payments.paypalContinue') : t('payments.paypalLogin')}
            </button>
          )}
          {p.available && !p.ready && (
            <button type="button" onClick={() => setShowEmail((v) => !v)} className="px-4 py-2 rounded-lg bg-white/10 text-white text-sm">
              {p.loginAvailable ? t('payments.paypalUseEmail') : t('payments.paypalConnectEmail')}
            </button>
          )}
          {p.connected && (
            <button type="button" disabled={loading} onClick={() => disconnect('paypal')} className="px-4 py-2 rounded-lg text-sm text-gray-300 hover:text-white">
              {t('payments.disconnect')}
            </button>
          )}
        </div>
        {showEmail && p.available && !p.ready && (
          <form onSubmit={savePaypalEmail} className="flex flex-wrap gap-2">
            <input
              type="email"
              required
              value={paypalEmail}
              onChange={(e) => setPaypalEmail(e.target.value)}
              placeholder={t('payments.paypalEmailPlaceholder')}
              className="flex-1 min-w-[240px] px-4 py-2 rounded-lg bg-[#1a1a1a] border border-white/20 text-white"
            />
            <button type="submit" disabled={loading} className="px-4 py-2 rounded-lg bg-[#FF5B00] text-white font-medium disabled:opacity-50">{t('common.save')}</button>
          </form>
        )}
        {p.ready && (
          <label className="flex items-center gap-2 text-white text-sm">
            <input type="checkbox" checked={!!p.enabled} disabled={loading} onChange={(e) => toggle('paypal', e.target.checked)} />
            {t('payments.paypalShow')}
          </label>
        )}
      </section>

      {error && <p className="text-red-400 text-sm">{error}</p>}
      <button type="button" onClick={load} className="text-sm text-gray-400 hover:text-white">{t('payments.refresh')}</button>
    </div>
  );
}
