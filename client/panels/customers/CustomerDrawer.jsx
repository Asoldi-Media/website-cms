/** One customer: contact, tags, note, orders, bookings, subscriptions, e-mail and owner privacy actions. */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Link } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { statusMap } from '../../i18n/status.js';
import { Banner, Button, Drawer, SaveBar, Section, StatusBadge, TagPicker, Textarea, useDirty } from '../../ui/index.js';
import { CustomerEmailSection } from '../email/CustomerEmailSection.jsx';
import { kr, when } from '../shared/shop-ui.jsx';
import { EraseDialog } from './EraseDialog.jsx';
import './texts.js';

function savedForm(customer) {
  return {
    note: customer?.note || '',
    tags: Array.isArray(customer?.tags) ? [...customer.tags] : [],
  };
}

function addressText(address) {
  if (!address) return '';
  if (typeof address === 'string') return address;
  return [address.line, address.postal, address.city, address.country].filter(Boolean).join(', ');
}

function orderMoney(order) {
  if (Number.isFinite(Number(order?.totalMinor))) return Number(order.totalMinor);
  if (order?.amount != null) return Math.round(Number(order.amount) * 100);
  return 0;
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * The customer drawer. Tags and the note are saved with PUT. The e-mail section reads the privacy answer.
 * @param {object} props
 * @param {object|null} props.customer
 * @param {boolean} props.open
 * @param {boolean} [props.isOwner]
 * @param {() => void} props.onClose
 * @param {(customer: object) => void} [props.onChanged]
 * @param {() => void} [props.onErased]
 */
export function CustomerDrawer({ customer, open, isOwner = false, onClose, onChanged, onErased }) {
  const { t } = useT();
  const [form, setForm] = useState(() => savedForm(customer));
  const [initial, setInitial] = useState(() => savedForm(customer));
  const [saveError, setSaveError] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);
  const [eraseOpen, setEraseOpen] = useState(false);
  const dirty = useDirty(initial, form);

  useEffect(() => {
    const next = savedForm(customer);
    setInitial(next);
    setForm(next);
    setSaveError('');
    setEraseOpen(false);
  }, [customer]);

  async function save() {
    if (!customer?.id || saving) return;
    setSaving(true);
    setSaveError('');
    const next = { note: form.note, tags: [...form.tags] };
    try {
      const saved = await api.put(`/shop/admin/customers/${encodeURIComponent(customer.id)}`, next, { quiet: true });
      const applied = savedForm({ note: saved?.note ?? next.note, tags: saved?.tags || next.tags });
      setInitial(applied);
      setForm(applied);
      onChanged?.(saved);
    } catch (err) {
      setSaveError(err?.message || t('customers.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function downloadData() {
    if (!customer?.id) return;
    setActionError('');
    try {
      const data = await api.post(`/shop/admin/customers/${encodeURIComponent(customer.id)}/export`, {}, { quiet: true });
      saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'kunde.json');
    } catch (err) {
      setActionError(err?.message || t('customers.downloadFailed'));
    }
  }

  const orders = customer?.orders || [];
  const bookings = customer?.bookings || [];
  const subscriptions = customer?.subscriptions || [];
  const address = addressText(customer?.address);

  return (
    <>
      <Drawer open={Boolean(open && customer)} title={customer ? (customer.name || customer.email || '') : ''} onClose={onClose}>
        {customer ? (
          <div className="min-w-0 space-y-5">
            <SaveBar dirty={dirty} saving={saving} onSave={() => { void save(); }} onDiscard={() => { setForm(initial); setSaveError(''); }} />
            {saveError ? <Banner tone="danger">{saveError}</Banner> : null}
            <section className="min-w-0">
              <h3 className="text-sm font-semibold">{t('customers.contact')}</h3>
              <p className="mt-1 break-words text-sm">{customer.name || '–'}</p>
              <p className="break-words text-sm text-muted">{customer.email || '–'}</p>
              {customer.phone ? <p className="text-sm text-muted">{customer.phone}</p> : null}
              {address ? <p className="break-words text-sm text-muted">{address}</p> : null}
            </section>
            <Section title={t('customers.details')}>
              <TagPicker label={t('customers.tags')} value={form.tags} onChange={(tags) => setForm((current) => ({ ...current, tags }))} />
              <Textarea label={t('customers.note')} value={form.note} rows={3} onChange={(note) => setForm((current) => ({ ...current, note }))} />
            </Section>
            <Section title={t('customers.orders')}>
              {orders.length ? orders.map((order) => (
                <div key={order.id || order.number} className="min-w-0 break-words text-sm">
                  <Link to={`/orders/${encodeURIComponent(order.id || order.number || '')}`} className="font-medium text-accent-text underline underline-offset-2">{order.number || order.id}</Link>
                  <span className="text-muted"> · {when(order.purchasedAt)} · {kr(orderMoney(order), order.currency)}</span>
                </div>
              )) : <p className="text-sm text-muted">{t('customers.noOrders')}</p>}
            </Section>
            <Section title={t('customers.bookings')}>
              {bookings.length ? bookings.map((booking) => (
                <div key={booking.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-0 break-words">{when(booking.start)} · {booking.productName || '–'}</span>
                  <StatusBadge status={booking.status} map={statusMap('booking')} />
                </div>
              )) : <p className="text-sm text-muted">{t('customers.noBookings')}</p>}
            </Section>
            <Section title={t('customers.subscriptions')}>
              {subscriptions.length ? subscriptions.map((sub) => (
                <div key={sub.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-0 break-words">{(sub.lines || []).map((line) => line.name).filter(Boolean).join(', ') || '–'}</span>
                  <StatusBadge status={sub.status} map={statusMap('subscription')} />
                </div>
              )) : <p className="text-sm text-muted">{t('customers.noSubscriptions')}</p>}
            </Section>
            {open && customer.id ? (
              <CustomerEmailSection
                ctx={{ isOwner, rank: isOwner ? 'admin' : 'employee' }}
                customerId={customer.id}
                consentText={typeof customer.consent?.marketing?.text === 'string' ? customer.consent.marketing.text : ''}
              />
            ) : null}
            {isOwner ? (
              <Section title={t('customers.privacy')}>
                {actionError ? <Banner tone="danger">{actionError}</Banner> : null}
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => { void downloadData(); }}>{t('customers.download')}</Button>
                  <Button variant="danger" onClick={() => setEraseOpen(true)}>{t('customers.erase')}</Button>
                </div>
              </Section>
            ) : null}
          </div>
        ) : null}
      </Drawer>
      {isOwner && customer ? (
        <EraseDialog
          open={eraseOpen}
          email={customer.email || ''}
          customerId={customer.id}
          onClose={() => setEraseOpen(false)}
          onErased={() => {
            setEraseOpen(false);
            onErased?.();
          }}
        />
      ) : null}
    </>
  );
}
