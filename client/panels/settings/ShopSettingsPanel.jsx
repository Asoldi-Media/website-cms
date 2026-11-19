/** Shop settings and private files for digital products. */
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n/index.js';
import { Btn, Card, Check, ErrorLine, Field, OwnerNote, inputClass, kr, useAction, useLoad, useShopApi, when } from '../shared/shop-ui.jsx';
import './texts.js';

const DAYS = [['mon', 'shopSettings.dayMon'], ['tue', 'shopSettings.dayTue'], ['wed', 'shopSettings.dayWed'], ['thu', 'shopSettings.dayThu'], ['fri', 'shopSettings.dayFri'], ['sat', 'shopSettings.daySat'], ['sun', 'shopSettings.daySun']];
const METHOD_TYPES = [['flat', 'shopSettings.methodFlat'], ['free', 'shopSettings.methodFree'], ['weight', 'shopSettings.methodWeight'], ['pickup', 'shopSettings.methodPickup']];

const hoursText = (ranges = []) => ranges.map(([a, b]) => `${a}-${b}`).join(', ');
const parseHours = (text) => String(text).split(',').map((r) => r.trim().split('-').map((x) => x.trim())).filter(([a, b]) => a && b);

function HoursEditor({ hours, onChange }) {
  const { t } = useT();
  return (
    <div className="grid grid-cols-7 gap-2">
      {DAYS.map(([day, label]) => (
        <Field key={day} label={t(label)}>
          <input className={inputClass} placeholder={t('shopSettings.closed')} defaultValue={hoursText(hours?.[day])} onBlur={(e) => onChange({ ...hours, [day]: parseHours(e.target.value) })} />
        </Field>
      ))}
    </div>
  );
}

const MODULES = [
  ['bookings', 'shopSettings.modBookings', 'shopSettings.modBookingsHint'],
  ['discounts', 'shopSettings.modDiscounts', 'shopSettings.modDiscountsHint'],
  ['giftcards', 'shopSettings.modGiftcards', 'shopSettings.modGiftcardsHint'],
  ['subscriptions', 'shopSettings.modSubscriptions', 'shopSettings.modSubscriptionsHint'],
  ['reviews', 'shopSettings.modReviews', 'shopSettings.modReviewsHint'],
  ['abandoned', 'shopSettings.modAbandoned', 'shopSettings.modAbandonedHint'],
];

/** Seller details, MVA, shipping zones, checkout and booking settings. `section` shows one settings page. */
export function ShopSettingsPanel({ authHeaders, setLoading, isOwner, section = 'all', onSaved }) {
  const { t } = useT();
  const api = useShopApi(authHeaders);
  const act = useAction(setLoading);
  const [saved, reload, error] = useLoad(api, '/shop/admin/settings', null);
  const [s, setS] = useState(null);
  useEffect(() => {
    if (saved) setS(structuredClone(saved));
  }, [saved]);
  if (!s) return <ErrorLine error={error} />;

  const sec = (key, patch) => setS((x) => ({ ...x, [key]: { ...x[key], ...patch } }));
  const show = (name) => section === 'all' || section === name;
  const save = (...keys) => act(async () => {
    const body = Object.fromEntries(keys.map((k) => [k, s[k]]));
    const next = await api('PUT', '/shop/admin/settings', body);
    setS(structuredClone(next));
    onSaved?.(next);
    await reload();
  });
  const zones = s.shipping.zones;
  const setZone = (i, patch) => sec('shipping', { zones: zones.map((z, j) => (j === i ? { ...z, ...patch } : z)) });
  const setMethod = (zi, mi, patch) => setZone(zi, { methods: zones[zi].methods.map((m, j) => (j === mi ? { ...m, ...patch } : m)) });
  const SaveBtn = ({ keys }) => <Btn className="mt-4" disabled={!isOwner} onClick={() => save(...keys)}>{t('common.save')}</Btn>;

  return (
    <div>
      <OwnerNote isOwner={isOwner} />
      {show('features') && (
        <Card title={t('shopSettings.featuresTitle')}>
          <p className="text-sm text-[#6d7175] mb-3">{t('shopSettings.featuresIntro')}</p>
          <div className="grid sm:grid-cols-2 gap-3">
            {MODULES.map(([key, label, hint]) => (
              <div key={key} className="rounded-lg border border-[#e3e3e3] p-3">
                <Check label={t(label)} checked={s.modules?.[key]} onChange={(v) => sec('modules', { [key]: v })} />
                <p className="text-xs text-[#6d7175] mt-1 ml-6">{t(hint)}</p>
              </div>
            ))}
          </div>
          <SaveBtn keys={['modules']} />
        </Card>
      )}
      {show('store') && <Card title={t('shopSettings.sellerTitle')}>
        <div className="grid md:grid-cols-3 gap-3">
          <Field label={t('shopSettings.legalName')}><input className={inputClass} value={s.seller.legalName} onChange={(e) => sec('seller', { legalName: e.target.value })} /></Field>
          <Field label={t('shopSettings.orgNumber')}><input className={inputClass} value={s.seller.orgNumber} onChange={(e) => sec('seller', { orgNumber: e.target.value })} /></Field>
          <Field label={t('shopSettings.sellerEmail')}><input className={inputClass} value={s.seller.email} onChange={(e) => sec('seller', { email: e.target.value })} /></Field>
          <Field label={t('shopSettings.address')}><input className={inputClass} value={s.seller.address} onChange={(e) => sec('seller', { address: e.target.value })} /></Field>
          <Field label={t('shopSettings.postal')}><input className={inputClass} value={s.seller.postal} onChange={(e) => sec('seller', { postal: e.target.value })} /></Field>
          <Field label={t('shopSettings.city')}><input className={inputClass} value={s.seller.city} onChange={(e) => sec('seller', { city: e.target.value })} /></Field>
          <Field label={t('shopSettings.phone')}><input className={inputClass} value={s.seller.phone} onChange={(e) => sec('seller', { phone: e.target.value })} /></Field>
        </div>
        <div className="flex gap-4 mt-3">
          <Check label={t('shopSettings.vatRegistered')} checked={s.seller.vatRegistered} onChange={(v) => sec('seller', { vatRegistered: v })} />
          <Check label={t('shopSettings.foretaksregisteret')} checked={s.seller.foretaksregisteret} onChange={(v) => sec('seller', { foretaksregisteret: v })} />
        </div>
        <SaveBtn keys={['seller']} />
      </Card>}

      {show('tax') && <Card title={t('shopSettings.taxTitle')}>
        <div className="flex flex-wrap gap-4 mb-3">
          <Check label={t('shopSettings.pricesIncludeTax')} checked={s.tax.pricesIncludeTax} onChange={(v) => sec('tax', { pricesIncludeTax: v })} />
          <Check label={t('shopSettings.exportZeroRated')} checked={s.tax.exportZeroRated} onChange={(v) => sec('tax', { exportZeroRated: v })} />
        </div>
        <table className="w-full text-sm mb-2">
          <thead><tr className="text-xs text-gray-400 text-left"><th>{t('shopSettings.country')}</th><th>{t('shopSettings.taxClass')}</th><th>{t('shopSettings.rate')}</th><th /></tr></thead>
          <tbody>
            {s.tax.rates.map((r, i) => (
              <tr key={i}>
                <td className="pr-2 py-1"><input className={inputClass} value={r.country} onChange={(e) => sec('tax', { rates: s.tax.rates.map((x, j) => (j === i ? { ...x, country: e.target.value.toUpperCase() } : x)) })} /></td>
                <td className="pr-2">
                  <select className={inputClass} value={r.taxClass} onChange={(e) => sec('tax', { rates: s.tax.rates.map((x, j) => (j === i ? { ...x, taxClass: e.target.value } : x)) })}>
                    {s.tax.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </td>
                <td className="pr-2"><input type="number" min="0" max="100" className={inputClass} value={r.rate} onChange={(e) => sec('tax', { rates: s.tax.rates.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)) })} /></td>
                <td><Btn kind="ghost" className="text-xs" onClick={() => sec('tax', { rates: s.tax.rates.filter((_, j) => j !== i) })}>{t('shopSettings.remove')}</Btn></td>
              </tr>
            ))}
          </tbody>
        </table>
        <Btn kind="ghost" className="text-xs" onClick={() => sec('tax', { rates: [...s.tax.rates, { country: s.country, taxClass: 'standard', rate: 25 }] })}>{t('shopSettings.addRate')}</Btn>
        <p className="text-xs text-gray-500 mt-2">{t('shopSettings.taxHelp')}</p>
        <SaveBtn keys={['tax']} />
      </Card>}

      {show('shipping') && <Card title={t('shopSettings.shippingTitle')}>
        {zones.map((z, zi) => (
          <div key={z.id || zi} className="rounded-lg border border-white/10 p-4 mb-3">
            <div className="grid md:grid-cols-3 gap-3 mb-3">
              <Field label={t('shopSettings.zone')}><input className={inputClass} value={z.name} onChange={(e) => setZone(zi, { name: e.target.value })} /></Field>
              <Field label={t('shopSettings.zoneCountries')} className="md:col-span-2"><input className={inputClass} value={z.countries.join(', ')} onChange={(e) => setZone(zi, { countries: e.target.value.split(/[,\s]+/).filter(Boolean).map((c) => c.toUpperCase()) })} /></Field>
            </div>
            {z.methods.map((m, mi) => (
              <div key={m.id || mi} className="grid md:grid-cols-7 gap-2 mb-2 items-end">
                <Field label={t('shopSettings.methodType')}>
                  <select className={inputClass} value={m.type} onChange={(e) => setMethod(zi, mi, { type: e.target.value })}>
                    {METHOD_TYPES.map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
                  </select>
                </Field>
                <Field label={t('shopSettings.name')} className="md:col-span-2"><input className={inputClass} value={m.name} onChange={(e) => setMethod(zi, mi, { name: e.target.value })} /></Field>
                {m.type === 'flat' && <Field label={t('shopSettings.price')}><input type="number" min="0" className={inputClass} value={m.price} onChange={(e) => setMethod(zi, mi, { price: e.target.value })} /></Field>}
                {m.type === 'weight' && (
                  <Field label={t('shopSettings.weightTiers')}>
                    <input className={inputClass} defaultValue={m.tiers.map((tier) => `${tier.upToGrams}:${tier.price}`).join(', ')} onBlur={(e) => setMethod(zi, mi, { tiers: e.target.value.split(',').map((x) => x.split(':').map((y) => y.trim())).filter(([g]) => g).map(([g, p]) => ({ upToGrams: Number(g), price: Number(p) })) })} />
                  </Field>
                )}
                {m.type === 'pickup' && <Field label={t('shopSettings.pickupAddress')}><input className={inputClass} value={m.pickupAddress} onChange={(e) => setMethod(zi, mi, { pickupAddress: e.target.value })} /></Field>}
                {m.type === 'free' && <Field label={t('shopSettings.minAmount')}><input type="number" min="0" className={inputClass} value={m.minAmount} onChange={(e) => setMethod(zi, mi, { minAmount: e.target.value })} /></Field>}
                {['flat', 'weight'].includes(m.type) && <Field label={t('shopSettings.freeOver')}><input type="number" min="0" className={inputClass} value={m.freeOver} onChange={(e) => setMethod(zi, mi, { freeOver: e.target.value })} /></Field>}
                <Field label={t('shopSettings.days')}>
                  <div className="flex gap-1">
                    <input type="number" min="0" className={inputClass} value={m.estimateMinDays} onChange={(e) => setMethod(zi, mi, { estimateMinDays: e.target.value })} />
                    <input type="number" min="0" className={inputClass} value={m.estimateMaxDays} onChange={(e) => setMethod(zi, mi, { estimateMaxDays: e.target.value })} />
                  </div>
                </Field>
                <div className="flex gap-2 items-center">
                  <Check label={t('shopSettings.on')} checked={m.enabled} onChange={(v) => setMethod(zi, mi, { enabled: v })} />
                  <Btn kind="ghost" className="text-xs" onClick={() => setZone(zi, { methods: z.methods.filter((_, j) => j !== mi) })}>{t('shopSettings.remove')}</Btn>
                </div>
              </div>
            ))}
            <div className="flex gap-2 mt-2">
              <Btn kind="ghost" className="text-xs" onClick={() => setZone(zi, { methods: [...z.methods, { type: 'flat', name: 'Posten', price: 99, freeOver: 0, minAmount: 0, tiers: [], estimateMinDays: 2, estimateMaxDays: 5, pickupAddress: '', enabled: true }] })}>{t('shopSettings.addMethod')}</Btn>
              <Btn kind="danger" className="text-xs" onClick={() => sec('shipping', { zones: zones.filter((_, j) => j !== zi) })}>{t('shopSettings.deleteZone')}</Btn>
            </div>
          </div>
        ))}
        <Btn kind="ghost" className="text-xs" onClick={() => sec('shipping', { zones: [...zones, { name: t('shopSettings.newZone'), countries: [], methods: [] }] })}>{t('shopSettings.addZone')}</Btn>
        <SaveBtn keys={['shipping']} />
      </Card>}

      {show('checkout') && <Card title={t('shopSettings.checkoutTitle')}>
        <div className="grid md:grid-cols-3 gap-3">
          <Field label={t('shopSettings.buttonText')} hint={t('shopSettings.buttonTextHint')}><input className={inputClass} value={s.checkout.buttonText} onChange={(e) => sec('checkout', { buttonText: e.target.value })} /></Field>
          <Field label={t('shopSettings.termsUrl')}><input className={inputClass} value={s.checkout.termsUrl} onChange={(e) => sec('checkout', { termsUrl: e.target.value })} /></Field>
          <Field label={t('shopSettings.holdMinutes')}><input type="number" min="30" max="1440" className={inputClass} value={s.checkout.holdMinutes} onChange={(e) => sec('checkout', { holdMinutes: e.target.value })} /></Field>
          <Field label={t('shopSettings.lowStockAt')}><input type="number" min="0" className={inputClass} value={s.checkout.lowStockAt} onChange={(e) => sec('checkout', { lowStockAt: e.target.value })} /></Field>
          <Field label={t('shopSettings.maxQuantity')}><input type="number" min="1" className={inputClass} value={s.checkout.maxQuantity} onChange={(e) => sec('checkout', { maxQuantity: e.target.value })} /></Field>
          <Field label={t('shopSettings.accentColor')}><input type="color" className="h-10 w-full rounded" value={s.checkout.accentColor} onChange={(e) => sec('checkout', { accentColor: e.target.value })} /></Field>
          <Field label={t('shopSettings.termsText')} className="md:col-span-3"><textarea rows={2} className={inputClass} value={s.checkout.termsText} onChange={(e) => sec('checkout', { termsText: e.target.value })} /></Field>
          <Field label={t('shopSettings.withdrawalText')} className="md:col-span-3"><textarea rows={3} className={inputClass} value={s.checkout.withdrawalText} onChange={(e) => sec('checkout', { withdrawalText: e.target.value })} /></Field>
          <Field label={t('shopSettings.reminderText')} className="md:col-span-2"><input className={inputClass} value={s.checkout.reminderText} onChange={(e) => sec('checkout', { reminderText: e.target.value })} /></Field>
          <div className="self-end"><Check label={t('shopSettings.reminderConsent')} checked={s.checkout.reminderConsent} onChange={(v) => sec('checkout', { reminderConsent: v })} /></div>
          <Field label={t('shopSettings.numberStart')}><input type="number" min="1" className={inputClass} value={s.orders.numberStart} onChange={(e) => sec('orders', { numberStart: e.target.value })} /></Field>
          <Field label={t('shopSettings.prefix')}><input className={inputClass} value={s.orders.prefix} onChange={(e) => sec('orders', { prefix: e.target.value })} /></Field>
          <Field label={t('shopSettings.giftcardMonths')} hint={t('shopSettings.giftcardMonthsHint')}><input type="number" min="1" className={inputClass} value={s.giftcards.validityMonths} onChange={(e) => sec('giftcards', { validityMonths: e.target.value })} /></Field>
        </div>
        <SaveBtn keys={['checkout', 'orders', 'giftcards']} />
      </Card>}

      {show('test') && <Card title={t('shopSettings.testTitle')}>
        <p className="text-sm text-gray-400 mb-3">{t('shopSettings.testHelp')}</p>
        <Check label={t('shopSettings.testMode')} checked={s.orders.testMode} onChange={(v) => sec('orders', { testMode: v })} />
        <div className="flex flex-wrap gap-2">
          <SaveBtn keys={['orders']} />
          <Btn kind="danger" className="mt-4" disabled={!isOwner} onClick={() => act(async () => {
            const n = await api('POST', '/shop/admin/test-data/clear');
            window.alert(t('shopSettings.testCleared', { orders: n.orders, bookings: n.bookings, giftcards: n.giftcards, subscriptions: n.subscriptions, customers: n.customers }));
          }, { confirm: t('shopSettings.testClearConfirm') })}>{t('shopSettings.testClear')}</Btn>
        </div>
      </Card>}

      {show('bookings') && <Card title={t('shopSettings.bookingsTitle')}>
        <div className="grid md:grid-cols-4 gap-3 mb-4">
          <Field label={t('shopSettings.payMode')}>
            <select className={inputClass} value={s.bookings.payMode} onChange={(e) => sec('bookings', { payMode: e.target.value })}>
              <option value="prepay">{t('shopSettings.payPrepay')}</option>
              <option value="reserve">{t('shopSettings.payReserve')}</option>
              <option value="both">{t('shopSettings.payBoth')}</option>
            </select>
          </Field>
          <Field label={t('shopSettings.slotStep')}><input type="number" min="5" className={inputClass} value={s.bookings.slotStepMinutes} onChange={(e) => sec('bookings', { slotStepMinutes: e.target.value })} /></Field>
          <Field label={t('shopSettings.minNotice')}><input type="number" min="0" className={inputClass} value={s.bookings.minNoticeMinutes} onChange={(e) => sec('bookings', { minNoticeMinutes: e.target.value })} /></Field>
          <Field label={t('shopSettings.maxDaysAhead')}><input type="number" min="1" className={inputClass} value={s.bookings.maxDaysAhead} onChange={(e) => sec('bookings', { maxDaysAhead: e.target.value })} /></Field>
          <Field label={t('shopSettings.cancelHours')}><input type="number" min="0" className={inputClass} value={s.bookings.cancelHours} onChange={(e) => sec('bookings', { cancelHours: e.target.value })} /></Field>
          <Field label={t('shopSettings.location')} className="md:col-span-3"><input className={inputClass} value={s.bookings.location} onChange={(e) => sec('bookings', { location: e.target.value })} /></Field>
        </div>
        <h4 className="text-sm text-gray-400 mb-2">{t('shopSettings.hours')}</h4>
        <HoursEditor hours={s.bookings.hours} onChange={(hours) => sec('bookings', { hours })} />
        <Field label={t('shopSettings.closedDates')} className="mt-3"><input className={inputClass} defaultValue={s.bookings.closedDates.join(', ')} onBlur={(e) => sec('bookings', { closedDates: e.target.value.split(/[,\s]+/).filter(Boolean) })} /></Field>
        <h4 className="text-sm text-gray-400 mt-4 mb-2">{t('shopSettings.staff')}</h4>
        {s.bookings.staff.map((st, i) => (
          <div key={st.id || i} className="rounded-lg border border-white/10 p-3 mb-2">
            <div className="flex flex-wrap gap-3 items-end mb-2">
              <Field label={t('shopSettings.name')}><input className={inputClass} value={st.name} onChange={(e) => sec('bookings', { staff: s.bookings.staff.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} /></Field>
              <Check label={t('shopSettings.staffActive')} checked={st.active} onChange={(v) => sec('bookings', { staff: s.bookings.staff.map((x, j) => (j === i ? { ...x, active: v } : x)) })} />
              <Check label={t('shopSettings.staffOwnHours')} checked={Boolean(st.hours)} onChange={(v) => sec('bookings', { staff: s.bookings.staff.map((x, j) => (j === i ? { ...x, hours: v ? structuredClone(s.bookings.hours) : null } : x)) })} />
              <Btn kind="ghost" className="text-xs" onClick={() => sec('bookings', { staff: s.bookings.staff.filter((_, j) => j !== i) })}>{t('shopSettings.remove')}</Btn>
            </div>
            {st.hours && <HoursEditor hours={st.hours} onChange={(hours) => sec('bookings', { staff: s.bookings.staff.map((x, j) => (j === i ? { ...x, hours } : x)) })} />}
          </div>
        ))}
        <Btn kind="ghost" className="text-xs" onClick={() => sec('bookings', { staff: [...s.bookings.staff, { name: '', active: true, hours: null }] })}>{t('shopSettings.addStaff')}</Btn>
        <SaveBtn keys={['bookings']} />
      </Card>}
    </div>
  );
}

/** Private files that digital products deliver after payment. */
export function ShopFilesPanel({ authHeaders, setLoading, isOwner }) {
  const { t, fmt } = useT();
  const api = useShopApi(authHeaders);
  const act = useAction(setLoading);
  const [files, reloadFiles] = useLoad(api, '/shop/admin/files', []);
  const [audit] = useLoad(api, isOwner ? '/shop/admin/audit' : '', []);
  const [preview, setPreview] = useState(null);
  const [csv, setCsv] = useState('');
  const fileRef = useRef(null);
  const upload = (file) => act(async () => {
    const data = new FormData();
    data.append('file', file);
    const saved = await api('POST', '/shop/admin/files', data);
    await reloadFiles();
    window.alert(t('shopFiles.uploaded', { name: saved.name }));
  });
  const removeFile = (f) => act(async () => {
    await api('DELETE', `/shop/admin/files/${encodeURIComponent(f.file)}`);
    await reloadFiles();
  }, { confirm: t('shopFiles.deleteConfirm') });
  const exportCsv = async () => {
    const res = await api('GET', '/shop/admin/products/export.csv', undefined, { raw: true });
    const url = URL.createObjectURL(await res.blob());
    Object.assign(document.createElement('a'), { href: url, download: 'produkter.csv' }).click();
    URL.revokeObjectURL(url);
  };
  const runImport = (dryRun) => act(async () => {
    const result = await api('POST', `/shop/admin/products/import${dryRun ? '?dryRun=1' : ''}`, csv, { contentType: 'text/csv' });
    setPreview({ ...result, dryRun });
  });

  return (
    <div>
      <OwnerNote isOwner={isOwner} />
      <Card title={t('shopFiles.filesTitle')} actions={isOwner && <Btn onClick={() => fileRef.current?.click()}>{t('shopFiles.upload')}</Btn>}>
        <input ref={fileRef} type="file" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        <p className="text-xs text-gray-400 mb-3">{t('shopFiles.filesHelp')}</p>
        {!files.length && <p className="text-gray-500 text-sm">{t('shopFiles.none')}</p>}
        {files.map((f) => (
          <div key={f.file} className="flex justify-between py-1 text-sm text-gray-200 border-b border-white/5">
            <span className="font-mono">{f.file}</span>
            <span className="flex gap-3 items-center">{t('shopFiles.size', { size: fmt.number(f.size / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })} {isOwner && <Btn kind="danger" className="text-xs" onClick={() => removeFile(f)}>{t('shopFiles.delete')}</Btn>}</span>
          </div>
        ))}
      </Card>
      <Card title={t('shopFiles.csvTitle')} actions={<Btn kind="ghost" onClick={exportCsv}>{t('shopFiles.downloadCsv')}</Btn>}>
        <p className="text-xs text-gray-400 mb-2">{t('shopFiles.csvHelp')}</p>
        <input type="file" accept=".csv,text/csv" className="text-sm text-gray-300 mb-2" onChange={async (e) => setCsv(await e.target.files?.[0]?.text() || '')} />
        <textarea rows={5} className={`${inputClass} font-mono text-xs`} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={t('shopFiles.csvPlaceholder')} />
        <div className="flex gap-2 mt-2">
          <Btn kind="ghost" disabled={!csv.trim()} onClick={() => runImport(true)}>{t('shopFiles.preview')}</Btn>
          <Btn disabled={!csv.trim() || !isOwner || !preview?.dryRun} onClick={() => runImport(false)}>{t('shopFiles.import')}</Btn>
        </div>
        {preview && (
          <div className="text-sm text-gray-200 mt-3">
            <p>
              {t(preview.dryRun ? 'shopFiles.previewResult' : 'shopFiles.importResult', { format: preview.format, created: preview.created, updated: preview.updated })}
              {preview.newCategories?.length ? ` ${t('shopFiles.newCategories', { list: preview.newCategories.join(', ') })}` : null}
            </p>
            {preview.errors?.map((e, i) => <p key={i} className="text-yellow-200 text-xs">{typeof e === 'string' ? e : JSON.stringify(e)}</p>)}
          </div>
        )}
      </Card>
      {isOwner && (
        <Card title={t('shopFiles.auditTitle')}>
          {!audit.length && <p className="text-gray-500 text-sm">{t('shopFiles.auditNone')}</p>}
          {audit.slice(0, 50).map((a, i) => (
            <div key={`${a.at}-${i}`} className="text-sm text-gray-300"><span className="text-gray-500">{when(a.at)}</span> {a.action} · {a.by}{a.sections ? ` · ${a.sections.join(', ')}` : ''}{a.amountMinor ? ` · ${kr(a.amountMinor)}` : ''}</div>
          ))}
        </Card>
      )}
    </div>
  );
}
