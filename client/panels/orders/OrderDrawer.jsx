/** Order detail: lines, customer, shipping, refund, documents, note and cancel. */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { statusMap } from '../../i18n/status.js';
import { Banner, Button, Checkbox, Drawer, Input, Section, Select, StatusBadge, useConfirm } from '../../ui/index.js';
import { kr, when } from '../shared/shop-ui.jsx';
import { cancelRequest, noteRequest, orderErrorText, refundRequest, resendRequest, shipRequest } from './order-requests.js';
import './texts.js';

const CARRIERS = ['Posten', 'Bring', 'PostNord', 'Helthjem', 'DHL', 'UPS', 'FedEx', 'GLS'];

function emptyShip() {
  return { carrier: '', trackingNumber: '', trackingUrl: '', notify: true };
}

function emptyRefund() {
  return { lines: {}, shipping: false, amount: '', restock: true, reason: '' };
}

function lineLabel(line) {
  return `${line.name || ''}${line.variantLabel ? ` – ${line.variantLabel}` : ''}`;
}

function addressLine(address) {
  if (!address) return '';
  return [address.line, address.postal, address.city, address.country].filter(Boolean).join(', ');
}

function refundReady(form) {
  const lines = Object.values(form.lines || {}).some((quantity) => Number(quantity) > 0);
  return lines || Boolean(form.shipping) || String(form.amount ?? '') !== '';
}

function carrierOptions(t) {
  return [
    ...CARRIERS.map((name) => ({ value: name, label: name })),
    { value: 'Annet', label: t('orders.carrierOther') },
  ];
}

/**
 * The order drawer. Actions post the same bodies as the previous drawer and then show the order
 * the server returned. A refused refund shows the server's message.
 * @param {object} props
 * @param {object|null} props.order
 * @param {boolean} props.open
 * @param {boolean} [props.isOwner]
 * @param {() => void} props.onClose
 * @param {(order: object) => void} [props.onChanged]
 */
export function OrderDrawer({ order, open, isOwner = false, onClose, onChanged }) {
  const { t } = useT();
  const [confirm, confirmElement] = useConfirm();
  const [local, setLocal] = useState(null);
  const [ship, setShip] = useState(emptyShip);
  const [refund, setRefund] = useState(emptyRefund);
  const [note, setNote] = useState('');
  const [banner, setBanner] = useState(null);
  const [busy, setBusy] = useState(false);
  const shown = order && local?.id === order.id ? local : order;

  useEffect(() => { setLocal(null); }, [order]);

  function applyResult(next) {
    if (!next || typeof next !== 'object' || !next.id) return;
    setLocal(next);
    onChanged?.(next);
  }

  async function run(fn) {
    setBusy(true);
    setBanner(null);
    try {
      await fn();
    } catch (err) {
      setBanner({ tone: 'danger', text: orderErrorText(err) || t('orders.actionFailed') });
    } finally {
      setBusy(false);
    }
  }

  async function doShip() {
    await run(async () => {
      const req = shipRequest(shown, ship);
      applyResult(await api.post(req.path, req.body, { quiet: true }));
      setShip(emptyShip());
    });
  }

  async function doRefund() {
    if (!refundReady(refund)) return;
    const ok = await confirm({
      title: t('orders.refundConfirmTitle'),
      message: t('orders.refundConfirmText'),
      confirmLabel: t('orders.refund'),
      tone: 'danger',
    });
    if (!ok) return;
    await run(async () => {
      const req = refundRequest(shown, refund);
      const data = await api.post(req.path, req.body, { quiet: true });
      applyResult(data?.order);
      setRefund(emptyRefund());
    });
  }

  async function doResend(kind) {
    await run(async () => {
      const req = resendRequest(shown, kind);
      const entry = await api.post(req.path, req.body, { quiet: true });
      applyResult(await api.get(`/orders/${shown.id}`, { quiet: true }));
      if (entry?.ok) setBanner({ tone: 'success', text: t('orders.resendOk') });
      else setBanner({ tone: 'danger', text: entry?.error ? String(entry.error) : t('orders.resendFailed') });
    });
  }

  async function doNote() {
    const text = note.trim();
    if (!text) return;
    await run(async () => {
      const req = noteRequest(shown, text);
      applyResult(await api.post(req.path, req.body, { quiet: true }));
      setNote('');
    });
  }

  async function doCancel() {
    const ok = await confirm({
      title: t('orders.cancelTitle'),
      message: t('orders.cancelText'),
      confirmLabel: t('orders.cancelOrder'),
      tone: 'danger',
    });
    if (!ok) return;
    await run(async () => {
      const req = cancelRequest(shown);
      applyResult(await api.post(req.path, req.body, { quiet: true }));
    });
  }

  const lines = shown?.lines || [];
  const cur = shown?.currency || 'nok';
  const paid = ['paid', 'partially_refunded'].includes(shown?.paymentStatus);
  const physical = lines.filter((line) => line.kind === 'physical' && line.quantity - (line.fulfilledQty || 0) - (line.refundedQty || 0) > 0);
  const refundable = (shown?.totalMinor || 0) - (shown?.refundedMinor || 0);
  const delivery = addressLine(shown?.shippingAddress);

  return (
    <>
      {confirmElement}
      <Drawer open={Boolean(open && shown)} title={shown ? t('orders.drawerTitle', { number: shown.number || shown.id }) : ''} onClose={onClose}>
        {shown ? (
          <div className="min-w-0 space-y-5">
            {banner?.text ? <Banner tone={banner.tone || 'info'}>{banner.text}</Banner> : null}
            <div className="space-y-2">
              <p className="text-sm text-muted">{when(shown.purchasedAt)}{shown.paymentProvider ? ` · ${shown.paymentProvider}` : ''}</p>
              <div className="flex flex-wrap gap-2">
                <StatusBadge status={shown.paymentStatus} map={statusMap('payment')} />
                <StatusBadge status={shown.fulfillment?.status} map={statusMap('fulfilment')} />
                <StatusBadge status={shown.status} map={statusMap('order')} />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <section className="min-w-0">
                <h3 className="text-sm font-semibold">{t('orders.customer')}</h3>
                <p className="mt-1 break-words text-sm">{shown.customerName || '–'}</p>
                {shown.customerEmail ? <p className="break-words text-sm text-muted">{shown.customerEmail}</p> : null}
                {shown.customerPhone ? <p className="text-sm text-muted">{shown.customerPhone}</p> : null}
              </section>
              <section className="min-w-0">
                <h3 className="text-sm font-semibold">{t('orders.delivery')}</h3>
                <p className="mt-1 text-sm">{shown.shippingMethod?.name || '–'}</p>
                <p className="break-words text-sm text-muted">{delivery || '–'}</p>
              </section>
            </div>

            <div className="space-y-3">
              {lines.map((line) => (
                <div key={line.key} className="min-w-0 border-b border-subtle pb-2 text-sm">
                  <div className="font-medium break-words">{lineLabel(line)}</div>
                  {line.booking?.start ? <div className="text-xs text-muted">{when(line.booking.start)}{line.booking.staffName ? ` · ${line.booking.staffName}` : ''}</div> : null}
                  {line.sku ? <div className="text-xs text-muted">{line.sku}</div> : null}
                  <div className="text-muted">{t('orders.lineMeta', { qty: line.quantity, total: kr(line.lineTotalMinor, cur) })}</div>
                </div>
              ))}
              <div className="space-y-1 text-sm">
                {shown.discountMinor > 0 ? <div className="flex justify-between gap-3"><span>{t('orders.discount')}</span><span>{kr(shown.discountMinor, cur)}</span></div> : null}
                <div className="flex justify-between gap-3"><span>{t('orders.shippingCost')}</span><span>{kr(shown.shippingMinor, cur)}</span></div>
                {(shown.taxLines || []).map((tax) => (
                  <div key={tax.rate} className="flex justify-between gap-3 text-muted"><span>{t('orders.vat', { rate: tax.rate })}</span><span>{kr(tax.taxMinor, cur)}</span></div>
                ))}
                <div className="flex justify-between gap-3 font-semibold"><span>{t('orders.total')}</span><span>{kr(shown.totalMinor, cur)}</span></div>
                {(shown.giftcardPayments || []).map((card) => (
                  <div key={card.id || card.last4} className="flex justify-between gap-3 text-muted"><span>{t('orders.giftcard')}{card.last4 ? ` …${card.last4}` : ''}</span><span>-{kr(card.amountMinor, cur)}</span></div>
                ))}
                {shown.refundedMinor > 0 ? <div className="flex justify-between gap-3"><span>{t('orders.refundedSum')}</span><span>-{kr(shown.refundedMinor, cur)}</span></div> : null}
              </div>
            </div>

            {physical.length > 0 && shown.status !== 'cancelled' ? (
              <Section title={t('orders.shipTitle')}>
                <div className="grid gap-3">
                  <Select label={t('orders.carrier')} value={ship.carrier} placeholder={t('orders.carrierChoose')} options={carrierOptions(t)} onChange={(value) => setShip((form) => ({ ...form, carrier: value }))} />
                  <Input label={t('orders.trackingNumber')} value={ship.trackingNumber} onChange={(value) => setShip((form) => ({ ...form, trackingNumber: value }))} />
                  <Input label={t('orders.trackingUrl')} hint={t('orders.trackingHint')} value={ship.trackingUrl} onChange={(value) => setShip((form) => ({ ...form, trackingUrl: value }))} />
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <Checkbox label={t('orders.notifyCustomer')} checked={ship.notify} onChange={(checked) => setShip((form) => ({ ...form, notify: checked }))} />
                  <Button variant="primary" disabled={busy} onClick={doShip}>{t('orders.markShipped')}</Button>
                </div>
              </Section>
            ) : null}

            {paid && isOwner ? (
              <Section title={t('orders.refundTitle')} description={t('orders.refundUpTo', { amount: kr(refundable, cur) })}>
                <div className="space-y-2">
                  {lines.filter((line) => line.quantity - (line.refundedQty || 0) > 0).map((line) => {
                    const left = line.quantity - (line.refundedQty || 0);
                    return (
                      <Input
                        key={line.key}
                        label={lineLabel(line)}
                        hint={t('orders.ofQty', { count: left })}
                        value={refund.lines[line.key] || ''}
                        inputMode="numeric"
                        onChange={(value) => setRefund((form) => ({ ...form, lines: { ...form.lines, [line.key]: value } }))}
                      />
                    );
                  })}
                </div>
                <div className="mt-3 grid gap-3">
                  <Input label={t('orders.freeAmount')} hint={t('orders.freeAmountHint')} value={refund.amount} onChange={(value) => setRefund((form) => ({ ...form, amount: value }))} />
                  <Input label={t('orders.reason')} hint={t('orders.reasonHint')} value={refund.reason} onChange={(value) => setRefund((form) => ({ ...form, reason: value }))} />
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-2">
                    {shown.shippingMinor > 0 ? <Checkbox label={t('orders.refundShipping')} checked={refund.shipping} onChange={(checked) => setRefund((form) => ({ ...form, shipping: checked }))} /> : null}
                    <Checkbox label={t('orders.restock')} checked={refund.restock} onChange={(checked) => setRefund((form) => ({ ...form, restock: checked }))} />
                  </div>
                  <Button variant="danger" disabled={busy || !refundReady(refund)} onClick={doRefund}>{t('orders.refund')}</Button>
                </div>
              </Section>
            ) : null}

            <div className="flex flex-wrap gap-2">
              {shown.number ? <Button variant="secondary" disabled={busy} onClick={() => doResend('order')}>{t('orders.resendReceipt')}</Button> : null}
              {(shown.fulfillment?.shipments || []).length > 0 ? <Button variant="secondary" disabled={busy} onClick={() => doResend('shipped')}>{t('orders.resendTracking')}</Button> : null}
              {(shown.refunds || []).length > 0 ? <Button variant="secondary" disabled={busy} onClick={() => doResend('credit-note')}>{t('orders.resendCredit')}</Button> : null}
              {!paid && shown.status !== 'cancelled' && shown.paymentStatus !== 'refunded' ? <Button variant="danger" disabled={busy} onClick={doCancel}>{t('orders.cancelOrder')}</Button> : null}
            </div>

            {(shown.fulfillment?.shipments || []).length > 0 ? (
              <section>
                <h3 className="text-sm font-semibold">{t('orders.shipments')}</h3>
                <div className="mt-2 space-y-1 text-sm">
                  {shown.fulfillment.shipments.map((item) => (
                    <div key={item.id} className="break-words">
                      {when(item.at)} · {item.carrier || t('orders.unknownCarrier')} {item.trackingNumber}
                      {item.trackingUrl && /^https?:/i.test(item.trackingUrl) ? <a href={item.trackingUrl} target="_blank" rel="noreferrer" className="ml-2 text-accent-text underline">{t('orders.track')}</a> : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {(shown.refunds || []).length > 0 ? (
              <section>
                <h3 className="text-sm font-semibold">{t('orders.refunds')}</h3>
                <div className="mt-2 space-y-1 text-sm">
                  {shown.refunds.map((item) => (
                    <div key={item.id} className="break-words">{when(item.at)} · {kr(item.amountMinor, cur)} · {item.creditNoteNumber}{item.reason ? ` · ${item.reason}` : ''}</div>
                  ))}
                </div>
              </section>
            ) : null}

            {(shown.documents || []).length > 0 ? (
              <section>
                <h3 className="text-sm font-semibold">{t('orders.documents')}</h3>
                <div className="mt-2 space-y-1 text-sm">
                  {shown.documents.map((item, index) => (
                    <div key={`${item.kind}-${index}`} className="break-words">
                      {when(item.at)} · {item.kind} {item.number} · {item.ok ? t('orders.sent') : t('orders.failed')}
                      {item.error ? ` (${item.error})` : ''}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            <section>
              <h3 className="text-sm font-semibold">{t('orders.log')}</h3>
              <div className="mt-2 space-y-1 text-sm">
                {(shown.events || []).slice().reverse().map((item, index) => (
                  <div key={`${item.at}-${index}`} className="break-words">
                    <span className="text-muted">{when(item.at)}</span> {item.text}{item.by ? ` · ${item.by}` : ''}
                  </div>
                ))}
              </div>
              <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
                <Input className="min-w-0 flex-1" label={t('orders.note')} value={note} onChange={setNote} />
                <Button variant="secondary" disabled={busy || !note.trim()} onClick={doNote}>{t('orders.addNote')}</Button>
              </div>
            </section>
          </div>
        ) : null}
      </Drawer>
    </>
  );
}
