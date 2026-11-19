/** Shop admin pages: overview, bookings, customers, subscriptions, reviews, abandoned checkouts. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useT } from '../../i18n/index.js';
import { TIME_ZONE } from '../../i18n/fmt.js';
import { statusLabel } from '../../i18n/status.js';
import { Banner, Button, DataTable, KpiTile, Skeleton, StatusBadge } from '../../ui/index.js';
import { notify } from '../../ui/toast-bus.js';
import { engineActive, rowMayContact } from '../shared/email-admin-rules.js';
import { Badge, Btn, Card, Check, ErrorLine, Field, inputClass, kr, useAction, useLoad, useShopApi, when } from '../shared/shop-ui.jsx';
import './texts.js';

const isoDay = (d) => d.toISOString().slice(0, 10);
const PROVIDER_LABEL = { stripe: 'shopOps.providerStripe', giftcard: 'shopOps.providerGiftcard', reserve: 'shopOps.providerReserve' };
const PROVIDER_BRAND = { paypal: 'PayPal' };

/** A translated text, or the raw value when the dictionary has no text for it (a status a newer server sends). */
const known = (text, key, raw) => (text === key ? String(raw ?? '') : text);
const providerText = (t, provider) => (PROVIDER_LABEL[provider] ? t(PROVIDER_LABEL[provider]) : PROVIDER_BRAND[provider] || provider || t('shopOps.providerManual'));
const bookingStatus = (t, status) => known(t(`shopOps.bookingStatus.${status}`), `shopOps.bookingStatus.${status}`, status);
const subStatus = (t, status) => known(t(`shopOps.subStatus.${status}`), `shopOps.subStatus.${status}`, status);
const reviewStatus = (t, status) => known(t(`shopOps.reviewStatus.${status}`), `shopOps.reviewStatus.${status}`, status);
const every = (t, interval, count) => known(t(`shopOps.every.${interval}`, { count }), `shopOps.every.${interval}`, interval);

function Stat({ label, value, tone = '' }) {
  return (
    <div className="rounded-xl bg-white border border-[#e3e3e3] shadow-sm p-4 hover:border-[#c9cccf]">
      <div className="text-xs text-[#6d7175]">{label}</div>
      <div className={`text-2xl font-semibold ${tone || 'text-[#1a1c1e]'}`}>{value}</div>
    </div>
  );
}

/** Sales, MVA per rate, orders to ship and low stock. */
export function ShopOverviewPanel({ authHeaders, onOpen }) {
  const { t } = useT();
  const api = useShopApi(authHeaders);
  const [range, setRange] = useState({ from: isoDay(new Date(Date.now() - 30 * 86_400_000)), to: isoDay(new Date()) });
  const q = `from=${range.from}&to=${range.to}`;
  const [overview, , overviewError] = useLoad(api, '/shop/admin/overview', null);
  const [report] = useLoad(api, `/shop/admin/reports?${q}`, null);
  const [vat] = useLoad(api, `/shop/admin/reports/vat?${q}`, null);
  const download = async () => {
    const res = await api('GET', `/shop/admin/reports/orders.csv?${q}`, undefined, { raw: true });
    const url = URL.createObjectURL(await res.blob());
    Object.assign(document.createElement('a'), { href: url, download: `ordrer-${range.from}-${range.to}.csv` }).click();
    URL.revokeObjectURL(url);
  };
  const max = Math.max(1, ...(report?.byDay || []).map((d) => d.totalMinor));

  return (
    <div>
      <ErrorLine error={overviewError} />
      {overview && (
        <div className="grid sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
          <button type="button" className="text-left" onClick={() => onOpen('orders')}><Stat label={t('shopOps.toFulfil')} value={overview.toFulfil} tone={overview.toFulfil ? 'text-[#8a6116]' : ''} /></button>
          <button type="button" className="text-left" onClick={() => onOpen('products')}><Stat label={t('shopOps.lowStock')} value={overview.lowStock.length} tone={overview.lowStock.length ? 'text-[#b42318]' : ''} /></button>
          <button type="button" className="text-left" onClick={() => onOpen('bookings')}><Stat label={t('shopOps.upcomingBookings')} value={overview.upcomingBookings} /></button>
          <button type="button" className="text-left" onClick={() => onOpen('reviews')}><Stat label={t('shopOps.pendingReviews')} value={overview.pendingReviews} /></button>
          <button type="button" className="text-left" onClick={() => onOpen('subscriptions')}><Stat label={t('shopOps.activeSubscriptions')} value={overview.activeSubscriptions} /></button>
          <button type="button" className="text-left" onClick={() => onOpen('abandoned')}><Stat label={t('shopOps.abandoned')} value={overview.abandoned} /></button>
        </div>
      )}
      {overview?.lowStock?.length > 0 && (
        <Card title={t('shopOps.lowStock')}>
          {overview.lowStock.map((s) => (
            <div key={`${s.productId}-${s.variantId}`} className="text-sm text-gray-200">{s.name}{s.variantLabel ? ` – ${s.variantLabel}` : ''}: <span className="text-red-300">{t('shopOps.left', { count: s.qty })}</span></div>
          ))}
        </Card>
      )}
      <Card
        title={t('shopOps.sales')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input type="date" className={`${inputClass} w-auto`} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
            <input type="date" className={`${inputClass} w-auto`} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
            <Btn kind="ghost" onClick={download}>{t('shopOps.downloadCsv')}</Btn>
          </div>
        }
      >
        {report && (
          <>
            <div className="grid sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-4">
              <Stat label={t('shopOps.orders')} value={report.orders} />
              <Stat label={t('shopOps.gross')} value={kr(report.grossMinor)} />
              <Stat label={t('shopOps.net')} value={kr(report.netMinor)} />
              <Stat label={t('shopOps.average')} value={kr(report.averageMinor)} />
              <Stat label={t('shopOps.discounts')} value={kr(report.discountMinor)} />
              <Stat label={t('shopOps.refunded')} value={kr(report.refundedMinor)} />
            </div>
            <div className="flex items-end gap-1 h-32 mb-4">
              {report.byDay.map((d) => (
                <div key={d.day} title={`${d.day}: ${kr(d.totalMinor)} (${d.orders})`} className="flex-1 bg-[#FF5B00]/70 rounded-t" style={{ height: `${Math.max(2, (d.totalMinor / max) * 100)}%` }} />
              ))}
              {!report.byDay.length && <p className="text-gray-500 text-sm">{t('shopOps.noSales')}</p>}
            </div>
            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <h4 className="text-sm text-gray-400 mb-2">{t('shopOps.topProducts')}</h4>
                {report.topProducts.map((p) => (
                  <div key={`${p.productId}-${p.name}`} className="flex justify-between text-sm text-gray-200"><span>{p.quantity} × {p.name}</span><span>{kr(p.totalMinor)}</span></div>
                ))}
              </div>
              <div>
                <h4 className="text-sm text-gray-400 mb-2">{t('shopOps.byProvider')}</h4>
                {report.byProvider.map((p) => (
                  <div key={p.provider} className="flex justify-between text-sm text-gray-200"><span>{providerText(t, p.provider)} ({p.orders})</span><span>{kr(p.totalMinor)}</span></div>
                ))}
              </div>
            </div>
          </>
        )}
      </Card>
      {vat && (
        <Card title={t('shopOps.vatTitle')}>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-gray-400 text-left">
                <th className="py-1">{t('shopOps.vatRate')}</th><th className="text-right">{t('shopOps.vatSales')}</th><th className="text-right">{t('shopOps.vatCredit')}</th><th className="text-right">{t('shopOps.vatNet')}</th><th className="text-right">{t('shopOps.vatTax')}</th>
              </tr>
            </thead>
            <tbody>
              {vat.rates.map((r) => (
                <tr key={r.rate} className="text-gray-200 border-t border-white/5">
                  <td className="py-1">{r.rate} %</td><td className="text-right">{kr(r.salesNetMinor)}</td><td className="text-right">{kr(r.creditNetMinor)}</td><td className="text-right">{kr(r.netMinor)}</td><td className="text-right">{kr(r.taxMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-right text-white font-semibold mt-2">{t('shopOps.vatTotal', { amount: kr(vat.taxMinor) })}</p>
        </Card>
      )}
    </div>
  );
}

const BOOKING_TONE = { confirmed: 'green', pending: 'yellow', cancelled: 'red', completed: 'blue', no_show: 'red' };

/** Bookings list with cancel and reschedule. */
export function ShopBookingsPanel({ authHeaders, setLoading }) {
  const { t, fmt } = useT();
  const api = useShopApi(authHeaders);
  const act = useAction(setLoading);
  const [from, setFrom] = useState(isoDay(new Date()));
  const to = isoDay(new Date(Date.parse(from) + 30 * 86_400_000));
  const [rows, reload, error] = useLoad(api, `/shop/admin/bookings?from=${from}&to=${to}`, []);
  const [products] = useLoad(api, '/products', []);
  const [settings] = useLoad(api, '/shop/admin/settings', null);
  const services = products.filter((p) => p.kind === 'booking');
  const staff = settings?.bookings?.staff || [];
  const [form, setForm] = useState({ productId: '', start: '', staffId: '', customerName: '', customerEmail: '', customerPhone: '', note: '', paid: false, force: false });
  const [moving, setMoving] = useState(null);
  const locale = fmt.locale;
  const byDay = useMemo(() => {
    const map = new Map();
    for (const b of rows) {
      const day = new Date(b.start).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: TIME_ZONE });
      map.set(day, [...(map.get(day) || []), b]);
    }
    return [...map.entries()];
  }, [rows, locale]);
  const clock = (value) => new Date(value).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TIME_ZONE });

  const create = () => act(async () => {
    await api('POST', '/shop/admin/bookings', { ...form, start: new Date(form.start).toISOString() });
    setForm((f) => ({ ...f, start: '', customerName: '', customerEmail: '', customerPhone: '', note: '' }));
    await reload();
  });
  const update = (b, patch) => act(async () => {
    await api('PUT', `/shop/admin/bookings/${b.id}`, patch);
    setMoving(null);
    await reload();
  });

  return (
    <div>
      <ErrorLine error={error} />
      <Card title={t('shopOps.newBooking')}>
        <div className="grid md:grid-cols-3 gap-3">
          <Field label={t('shopOps.service')}>
            <select className={inputClass} value={form.productId} onChange={(e) => setForm((f) => ({ ...f, productId: e.target.value }))}>
              <option value="">{t('shopOps.choose')}</option>
              {services.map((p) => <option key={p.id} value={p.id}>{t('shopOps.serviceOption', { name: p.name, minutes: p.booking?.durationMinutes })}</option>)}
            </select>
          </Field>
          <Field label={t('shopOps.time')}><input type="datetime-local" className={inputClass} value={form.start} onChange={(e) => setForm((f) => ({ ...f, start: e.target.value }))} /></Field>
          <Field label={t('shopOps.staffMember')}>
            <select className={inputClass} value={form.staffId} onChange={(e) => setForm((f) => ({ ...f, staffId: e.target.value }))}>
              <option value="">{t('shopOps.anyone')}</option>
              {staff.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label={t('shopOps.name')}><input className={inputClass} value={form.customerName} onChange={(e) => setForm((f) => ({ ...f, customerName: e.target.value }))} /></Field>
          <Field label={t('shopOps.email')}><input className={inputClass} value={form.customerEmail} onChange={(e) => setForm((f) => ({ ...f, customerEmail: e.target.value }))} /></Field>
          <Field label={t('shopOps.phone')}><input className={inputClass} value={form.customerPhone} onChange={(e) => setForm((f) => ({ ...f, customerPhone: e.target.value }))} /></Field>
          <Field label={t('shopOps.note')} className="md:col-span-3"><input className={inputClass} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} /></Field>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 mt-3">
          <div className="flex gap-4">
            <Check label={t('shopOps.paid')} checked={form.paid} onChange={(v) => setForm((f) => ({ ...f, paid: v }))} />
            <Check label={t('shopOps.force')} checked={form.force} onChange={(v) => setForm((f) => ({ ...f, force: v }))} />
          </div>
          <Btn disabled={!form.productId || !form.start} onClick={create}>{t('shopOps.addBooking')}</Btn>
        </div>
        {!services.length && <p className="text-xs text-gray-500 mt-2">{t('shopOps.noServices')}</p>}
      </Card>
      <Card title={t('shopOps.bookings')} actions={<input type="date" className={`${inputClass} w-auto`} value={from} onChange={(e) => setFrom(e.target.value)} />}>
        {!rows.length && <p className="text-gray-500 text-sm">{t('shopOps.noBookings')}</p>}
        {byDay.map(([day, list]) => (
          <div key={day} className="mb-4">
            <h4 className="text-sm text-gray-400 capitalize mb-2">{day}</h4>
            {list.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center gap-3 py-2 border-b border-white/5 text-sm">
                <span className="text-white w-28">{clock(b.start)}–{clock(b.end)}</span>
                <span className="text-gray-200 flex-1 min-w-[160px]">{b.productName}{b.staffName ? ` · ${b.staffName}` : ''}<br /><span className="text-gray-400">{b.customerName} {b.customerPhone} {b.customerEmail}</span>{b.note && <><br /><span className="text-gray-500">{b.note}</span></>}</span>
                <Badge tone={BOOKING_TONE[b.status]}>{bookingStatus(t, b.status)}</Badge>
                {b.paid ? <Badge tone="green">{t('shopOps.isPaid')}</Badge> : <Badge tone="yellow">{t('shopOps.notPaid')}</Badge>}
                {b.orderNumber && <span className="text-xs text-gray-500">{t('shopOps.orderRef', { number: String(b.orderNumber) })}</span>}
                <select className="bg-[#1a1a1a] border border-white/20 text-white rounded px-2 py-1 text-xs" value={b.status} onChange={(e) => update(b, { status: e.target.value })}>
                  {['confirmed', 'pending', 'completed', 'no_show', 'cancelled'].map((s) => <option key={s} value={s}>{bookingStatus(t, s)}</option>)}
                </select>
                {!b.paid && <Btn kind="ghost" className="text-xs" onClick={() => update(b, { paid: true })}>{t('shopOps.markPaid')}</Btn>}
                {moving?.id === b.id ? (
                  <span className="flex gap-2">
                    <input type="datetime-local" className={`${inputClass} w-auto`} value={moving.start} onChange={(e) => setMoving((m) => ({ ...m, start: e.target.value }))} />
                    <Btn className="text-xs" onClick={() => update(b, { start: new Date(moving.start).toISOString() })}>{t('shopOps.move')}</Btn>
                  </span>
                ) : (
                  <Btn kind="ghost" className="text-xs" onClick={() => setMoving({ id: b.id, start: b.start.slice(0, 16) })}>{t('shopOps.move')}</Btn>
                )}
              </div>
            ))}
          </div>
        ))}
      </Card>
    </div>
  );
}

/** Customers built from orders, with order count and total. */
export function ShopCustomersPanel({ authHeaders, setLoading }) {
  const { t } = useT();
  const api = useShopApi(authHeaders);
  const act = useAction(setLoading);
  const [q, setQ] = useState('');
  const [rows, reload] = useLoad(api, `/shop/admin/customers?q=${encodeURIComponent(q)}`, []);
  const [open, setOpen] = useState(null);
  const show = (c) => act(async () => setOpen(await api('GET', `/shop/admin/customers/${c.id}`)));
  const save = () => act(async () => {
    await api('PUT', `/shop/admin/customers/${open.id}`, { note: open.note, tags: String(open.tagsText ?? open.tags.join(', ')).split(',') });
    await reload();
    window.alert(t('shopOps.saved'));
  });

  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <Card title={t('shopOps.customersTitle', { count: rows.length })} actions={<input className={`${inputClass} w-56`} placeholder={t('shopOps.customerSearch')} value={q} onChange={(e) => setQ(e.target.value)} />}>
        {rows.map((c) => (
          <button key={c.id} type="button" onClick={() => show(c)} className="w-full text-left flex justify-between py-2 border-b border-white/5 text-sm hover:bg-white/5">
            <span className="text-gray-200">{c.name || '—'}<br /><span className="text-gray-400">{c.email}</span></span>
            <span className="text-right text-gray-300">{t('shopOps.orderCount', { count: c.orderIds.length })}<br />{kr(c.totalSpentMinor)}</span>
          </button>
        ))}
        {!rows.length && <p className="text-gray-500 text-sm">{t('shopOps.noCustomers')}</p>}
      </Card>
      {open && (
        <Card title={open.name || open.email} actions={<Btn kind="ghost" onClick={() => setOpen(null)}>{t('ui.close')}</Btn>}>
          <p className="text-sm text-gray-300">{open.email} · {open.phone}</p>
          <p className="text-sm text-gray-400 mb-3">{t('shopOps.customerSummary', { first: when(open.firstOrderAt, false), last: when(open.lastOrderAt, false), total: kr(open.totalSpentMinor) })}</p>
          <Field label={t('shopOps.tags')}><input className={inputClass} value={open.tagsText ?? open.tags.join(', ')} onChange={(e) => setOpen((o) => ({ ...o, tagsText: e.target.value }))} /></Field>
          <Field label={t('shopOps.note')} className="mt-3"><textarea rows={3} className={inputClass} value={open.note} onChange={(e) => setOpen((o) => ({ ...o, note: e.target.value }))} /></Field>
          <Btn className="mt-3" onClick={save}>{t('common.save')}</Btn>
          <h4 className="text-sm text-gray-400 mt-5 mb-2">{t('shopOps.orders')}</h4>
          {open.orders.map((o) => <div key={o.id} className="text-sm text-gray-200">{o.number || o.id} · {when(o.purchasedAt, false)} · {kr(o.totalMinor ?? Math.round((o.amount || 0) * 100))} · {statusLabel('payment', o.paymentStatus)}</div>)}
          {open.bookings.length > 0 && <h4 className="text-sm text-gray-400 mt-4 mb-2">{t('shopOps.bookings')}</h4>}
          {open.bookings.map((b) => <div key={b.id} className="text-sm text-gray-200">{when(b.start)} · {b.productName} · {bookingStatus(t, b.status)}</div>)}
          {open.subscriptions.length > 0 && <h4 className="text-sm text-gray-400 mt-4 mb-2">{t('shopOps.subscriptions')}</h4>}
          {open.subscriptions.map((s) => <div key={s.id} className="text-sm text-gray-200">{s.lines.map((l) => l.name).join(', ')} · {subStatus(t, s.status)}</div>)}
        </Card>
      )}
    </div>
  );
}

const SUB_TONE = { active: 'green', trialing: 'blue', past_due: 'yellow', canceled: 'red', cancelled: 'red', unpaid: 'red' };

/** Subscriptions with status and cancel. */
export function ShopSubscriptionsPanel({ authHeaders, setLoading, isOwner }) {
  const { t } = useT();
  const api = useShopApi(authHeaders);
  const act = useAction(setLoading);
  const [rows, reload, error] = useLoad(api, '/shop/admin/subscriptions', []);
  const cancel = (s, atPeriodEnd) => act(async () => {
    await api('POST', `/shop/admin/subscriptions/${s.id}/cancel`, { atPeriodEnd });
    await reload();
  }, { confirm: atPeriodEnd ? t('shopOps.endAtPeriodEndConfirm') : t('shopOps.endNowConfirm') });
  return (
    <Card title={t('shopOps.subscriptions')}>
      <ErrorLine error={error} />
      {!rows.length && <p className="text-gray-500 text-sm">{t('shopOps.noSubscriptions')}</p>}
      {rows.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center gap-3 py-2 border-b border-white/5 text-sm">
          <span className="flex-1 min-w-[200px] text-gray-200">{s.lines.map((l) => `${l.quantity} × ${l.name}`).join(', ')}<br /><span className="text-gray-400">{s.name} · {s.email}</span></span>
          <span className="text-gray-300">{every(t, s.interval, Math.max(1, Number(s.intervalCount) || 1))}</span>
          <span className="text-gray-400">{t('shopOps.next', { date: when(s.currentPeriodEnd, false) })}</span>
          <Badge tone={SUB_TONE[s.status]}>{subStatus(t, s.status)}{s.cancelAtPeriodEnd ? ` ${t('shopOps.ending')}` : ''}</Badge>
          <span className="text-xs text-gray-500">{t('shopOps.renewals', { count: s.renewals?.length || 0 })} · {t('shopOps.orderRef', { number: String(s.orderNumber ?? '') })}</span>
          {isOwner && !['canceled', 'cancelled'].includes(s.status) && (
            <>
              {!s.cancelAtPeriodEnd && <Btn kind="ghost" className="text-xs" onClick={() => cancel(s, true)}>{t('shopOps.endAtPeriodEnd')}</Btn>}
              <Btn kind="danger" className="text-xs" onClick={() => cancel(s, false)}>{t('shopOps.endNow')}</Btn>
            </>
          )}
        </div>
      ))}
    </Card>
  );
}

/** Review moderation: approve or hide. */
export function ShopReviewsPanel({ authHeaders, setLoading }) {
  const { t } = useT();
  const api = useShopApi(authHeaders);
  const act = useAction(setLoading);
  const [rows, reload] = useLoad(api, '/shop/admin/reviews', []);
  const [replies, setReplies] = useState({});
  const update = (r, patch) => act(async () => {
    await api('PUT', `/shop/admin/reviews/${r.id}`, patch);
    await reload();
  });
  const remove = (r) => act(async () => {
    await api('DELETE', `/shop/admin/reviews/${r.id}`);
    await reload();
  }, { confirm: t('shopOps.deleteReviewConfirm') });
  return (
    <Card title={t('shopOps.reviews')}>
      <p className="text-xs text-gray-400 mb-3">{t('shopOps.reviewsHelp')}</p>
      {!rows.length && <p className="text-gray-500 text-sm">{t('shopOps.noReviews')}</p>}
      {rows.map((r) => (
        <div key={r.id} className="py-3 border-b border-white/5 text-sm">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="text-yellow-300">{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)}</span>
            <span className="text-white">{r.productName}</span>
            <span className="text-gray-400">{r.name} · {r.email} · {when(r.createdAt, false)}</span>
            {r.verified && <Badge tone="green">{t('shopOps.verified')}</Badge>}
            <Badge tone={{ approved: 'green', pending: 'yellow', rejected: 'red' }[r.status]}>{reviewStatus(t, r.status)}</Badge>
          </div>
          <p className="text-gray-200 mb-2 whitespace-pre-line">{r.text}</p>
          <div className="flex flex-wrap gap-2 items-center">
            {r.status !== 'approved' && <Btn className="text-xs" onClick={() => update(r, { status: 'approved' })}>{t('shopOps.approve')}</Btn>}
            {r.status !== 'rejected' && <Btn kind="ghost" className="text-xs" onClick={() => update(r, { status: 'rejected' })}>{t('shopOps.reject')}</Btn>}
            <input className={`${inputClass} flex-1 min-w-[200px]`} placeholder={t('shopOps.replyPlaceholder')} value={replies[r.id] ?? r.reply ?? ''} onChange={(e) => setReplies((x) => ({ ...x, [r.id]: e.target.value }))} />
            <Btn kind="ghost" className="text-xs" onClick={() => update(r, { reply: replies[r.id] ?? r.reply })}>{t('shopOps.saveReply')}</Btn>
            <Btn kind="danger" className="text-xs" onClick={() => remove(r)}>{t('shopOps.delete')}</Btn>
          </div>
        </div>
      ))}
    </Card>
  );
}

/** The old checkout list, unchanged, for a site whose email engine is off. */
function CheckoutList({ api, t }) {
  const [status, setStatus] = useState('expired');
  const [rows] = useLoad(api, `/shop/admin/checkouts?status=${status}`, []);
  return (
    <Card
      title={t('shopOps.checkouts')}
      actions={
        <select className={`${inputClass} w-auto`} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="expired">{t('shopOps.checkoutExpired')}</option>
          <option value="open">{t('shopOps.checkoutOpen')}</option>
          <option value="paid">{t('shopOps.checkoutPaid')}</option>
          <option value="">{t('shopOps.checkoutAll')}</option>
        </select>
      }
    >
      <p className="text-xs text-gray-400 mb-3">{t('shopOps.checkoutsHelp')}</p>
      {!rows.length && <p className="text-gray-500 text-sm">{t('shopOps.nothing')}</p>}
      {rows.map((c) => (
        <div key={c.ref} className="flex flex-wrap gap-3 py-2 border-b border-white/5 text-sm">
          <span className="text-gray-400 w-40">{when(c.createdAt)}</span>
          <span className="flex-1 min-w-[200px] text-gray-200">{c.items.join(', ')}<br /><span className="text-gray-400">{c.email || t('shopOps.unknownEmail')} · {providerText(t, c.provider)}</span></span>
          <span className="text-white">{kr(c.amountMinor, c.currency)}</span>
          {c.consent ? <Badge tone="blue">{t('shopOps.consent')}</Badge> : <Badge>{t('shopOps.noReminder')}</Badge>}
          {c.reminderSentAt && <Badge tone="green">{t('shopOps.reminded', { date: when(c.reminderSentAt, false) })}</Badge>}
        </div>
      ))}
    </Card>
  );
}

function pausedLine(t, reason) {
  const key = `abandoned.paused.${reason || 'other'}`;
  const text = t(key);
  return text === key ? t('abandoned.paused.other') : text;
}

function intentStatusMap(t) {
  return {
    open: { label: t('abandoned.statusOpen'), tone: 'info' },
    abandoned: { label: t('abandoned.statusAbandoned'), tone: 'warning' },
    in_sequence: { label: t('abandoned.statusSequence'), tone: 'info' },
    paused: { label: t('abandoned.statusPaused'), tone: 'warning' },
    done: { label: t('abandoned.statusDone'), tone: 'success' },
    stopped: { label: t('abandoned.statusStopped'), tone: 'neutral' },
    exhausted: { label: t('abandoned.statusExhausted'), tone: 'neutral' },
    recovered: { label: t('abandoned.statusRecovered'), tone: 'success' },
    converted: { label: t('abandoned.statusConverted'), tone: 'success' },
  };
}

function stepsSent(row) {
  const steps = Array.isArray(row?.steps) ? row.steps : [];
  const sent = steps.filter((step) => step?.result === 'sent').length;
  return `${sent} / ${steps.length}`;
}

function providerLabel(t, provider) {
  const text = providerText(t, provider);
  return text && /[a-z]+_[a-z]/.test(text) ? t('shopOps.providerManual') : text;
}

/** KPI row and intent list while the email engine is on. */
function AbandonedEngine({ api, status, onLegacy }) {
  const { t, fmt } = useT();
  const [report, setReport] = useState(null);
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    Promise.all([
      api('GET', '/email/reports'),
      api('GET', '/email/recovery/intents'),
    ]).then(([reports, intents]) => {
      if (!live) return;
      setReport(reports);
      setList(intents);
    }).catch((err) => {
      if (!live) return;
      if (/not found/i.test(err?.message || '')) onLegacy();
      else setError(err?.message || '');
    });
    return () => { live = false; };
  }, [api, onLegacy, t]);

  const recovery = report?.recovery || null;
  const currency = (list?.items || []).find((row) => row.currency)?.currency || 'nok';
  const rate = Number(recovery?.recoveryRate) || 0;
  const copy = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      notify({ tone: 'success', message: t('abandoned.copied') });
    }
    catch {
      notify({ tone: 'warning', message: t('abandoned.copyFailed') });
    }
  };
  const columns = [
    { key: 'email', label: t('abandoned.email'), primary: true },
    { key: 'status', label: t('abandoned.status'), render: (row) => <StatusBadge status={row.status} map={intentStatusMap(t)} /> },
    { key: 'steps', label: t('abandoned.steps'), render: (row) => stepsSent(row) },
    { key: 'provider', label: t('abandoned.provider'), render: (row) => providerLabel(t, row.provider) },
    { key: 'amount', label: t('abandoned.amount'), render: (row) => fmt.money(row.totalMinor || 0, row.currency || currency) },
    { key: 'when', label: t('abandoned.when'), render: (row) => fmt.dateTime(row.abandonedAt || row.createdAt) || '–' },
    {
      key: 'action',
      label: t('abandoned.actions'),
      render: (row) => (rowMayContact(row) && row.recoverUrl ? (
        <Button size="sm" className="max-w-full text-left" style={{ whiteSpace: 'normal', height: 'auto' }} onClick={() => copy(row.recoverUrl.startsWith('/') ? `${window.location.origin}${row.recoverUrl}` : row.recoverUrl)}>{t('abandoned.copyLink')}</Button>
      ) : null),
    },
  ];

  return (
    <div className="min-w-0 space-y-4 text-fg">
      {status?.mode === 'paused' ? <Banner tone="warning" title={t('abandoned.pausedTitle')}>{pausedLine(t, status.reason)}</Banner> : null}
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <a href="#/marketing/automations" className="text-sm font-medium text-accent-text underline underline-offset-2">{t('abandoned.settingsLink')}</a>
      </div>
      {!recovery ? <Skeleton lines={3} /> : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          <div data-kpi="abandoned" data-value={String(recovery.abandoned)} className="min-w-0"><KpiTile label={t('abandoned.kpiAbandoned')} value={fmt.number(recovery.abandoned)} /></div>
          <div data-kpi="contactable" data-value={String(recovery.emailable)} className="min-w-0"><KpiTile label={t('abandoned.kpiContactable')} value={fmt.number(recovery.emailable)} /></div>
          <div data-kpi="contacted" data-value={String(recovery.contacted)} className="min-w-0"><KpiTile label={t('abandoned.kpiContacted')} value={fmt.number(recovery.contacted)} /></div>
          <div data-kpi="recovered" data-value={String(recovery.recovered)} className="min-w-0"><KpiTile label={t('abandoned.kpiRecovered')} value={fmt.number(recovery.recovered)} /></div>
          <div data-kpi="revenue" data-value={String(recovery.recoveredRevenueMinor)} className="min-w-0"><KpiTile label={t('abandoned.kpiRevenue')} value={fmt.money(recovery.recoveredRevenueMinor, currency)} /></div>
          <div data-kpi="rate" data-value={String(recovery.recoveryRate)} className="min-w-0"><KpiTile label={t('abandoned.kpiRate')} value={`${fmt.number(rate * 100, { maximumFractionDigits: 1 })} %`} /></div>
        </div>
      )}
      {!list ? <Skeleton lines={4} /> : (
        <DataTable
          label={t('abandoned.list')}
          columns={columns}
          rows={list.items || []}
          empty={<p className="px-4 py-8 text-center text-sm text-muted">{t('abandoned.empty')}</p>}
        />
      )}
    </div>
  );
}

/** Abandoned checkouts. With the engine off this is the old list plus a banner and no actions. */
export function ShopAbandonedPanel({ authHeaders }) {
  const { t } = useT();
  const api = useShopApi(authHeaders);
  const [engineMode, setEngineMode] = useState('pending');
  const [engineStatus, setEngineStatus] = useState(null);
  const showLegacy = useCallback(() => setEngineMode('legacy'), []);
  useEffect(() => {
    let live = true;
    api('GET', '/email/status').then((emailStatus) => {
      if (!live) return;
      setEngineStatus(emailStatus);
      setEngineMode(engineActive(emailStatus?.mode) ? 'live' : 'legacy');
    }).catch(() => {
      if (live) setEngineMode('legacy');
    });
    return () => { live = false; };
  }, [api]);
  if (engineMode === 'live') {
    return <AbandonedEngine api={api} status={engineStatus} onLegacy={showLegacy} />;
  }
  return (
    <>
      {engineMode === 'legacy' ? <div className="mb-3"><Banner tone="warning" title={t('abandoned.legacyTitle')}>{t('abandoned.legacyText')}</Banner></div> : null}
      <CheckoutList api={api} t={t} />
    </>
  );
}
