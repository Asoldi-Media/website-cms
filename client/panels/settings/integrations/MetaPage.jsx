/**
 * Meta Conversions API: pixel id, access key and test code. The key is write-only.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../../api.js';
import { useT } from '../../../i18n/index.js';
import { Button } from '../../../ui/Button.jsx';
import { Checkbox } from '../../../ui/Choice.jsx';
import { Banner, Skeleton } from '../../../ui/Feedback.jsx';
import { Input } from '../../../ui/Field.jsx';
import { Card } from '../../../ui/Layout.jsx';
import { SaveBar, useDirty } from '../../../ui/SaveBar.jsx';
import { notify } from '../../../ui/toast-bus.js';
import '../texts.js';

function blank(values = {}) {
  return { metaPixelId: values.metaPixelId || '', testEventCode: values.testEventCode || '', capiToken: '', clearToken: false };
}

/** Owner form for the Meta purchase report. @param {{ctx: {isOwner: boolean}}} props */
export function MetaPage({ ctx }) {
  const { t, fmt } = useT();
  const [state, setState] = useState(null);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [deliveries, setDeliveries] = useState([]);
  const owner = ctx.isOwner === true;
  const loadDeliveries = useCallback(() => {
    if (!owner) return Promise.resolve();
    return api.get('/admin/settings/integrations/meta/deliveries', { quiet: true })
      .then((data) => setDeliveries(Array.isArray(data.deliveries) ? data.deliveries : []))
      .catch(() => setDeliveries([]));
  }, [owner]);
  const load = useCallback(() => api.get('/admin/settings/integrations/meta', { quiet: true })
    .then((data) => {
      setState(data);
      setForm(blank(data.values));
      setErrors({});
      setFailed(false);
    })
    .catch(() => setFailed(true)), []);
  useEffect(() => { load(); loadDeliveries(); }, [load, loadDeliveries]);
  const dirty = useDirty(state ? blank(state.values) : null, form);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  const save = async () => {
    setSaving(true);
    try {
      const saved = await api.put('/admin/settings/integrations/meta', { rev: state.rev, values: form }, { quiet: true });
      setState(saved);
      setForm(blank(saved.values));
      setErrors({});
      notify({ tone: 'success', message: t('metaPage.saved') });
    } catch (error) {
      if (error instanceof ApiError && error.status === 400 && error.body?.errors) setErrors(error.body.errors);
      else if (error instanceof ApiError && error.status === 409) {
        notify({ tone: 'warning', message: t('metaPage.stale') });
        await load();
      } else notify({ tone: 'danger', message: t('metaPage.failed') });
    } finally {
      setSaving(false);
    }
  };
  const sendTest = async () => {
    setSending(true);
    try {
      await api.post('/admin/settings/integrations/meta/test', {}, { quiet: true });
      notify({ tone: 'success', message: t('metaPage.testSent') });
      await loadDeliveries();
    } catch (error) {
      if (error instanceof ApiError && error.body?.errors?.testEventCode)
        notify({ tone: 'warning', message: t('metaPage.testNeedsCode') });
      else notify({ tone: 'danger', message: t('metaPage.testFailed') });
    } finally {
      setSending(false);
    }
  };
  const statusText = (status) => (status === 'sent' ? t('metaPage.statusSent') : t('metaPage.statusFailed', { status: status || '' }));
  if (failed) return <Banner tone="danger">{t('metaPage.loadFailed')}</Banner>;
  if (!form) return <Skeleton lines={4} label={t('app.loading')} />;
  return (
    <div className="space-y-4" data-page="meta-capi">
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => { setForm(blank(state.values)); setErrors({}); }} />
      {owner ? null : <p className="text-sm text-muted">{t('metaPage.readOnly')}</p>}
      {errors.privacyUrl ? <Banner tone="warning">{t('metaPage.error.privacyUrl')}</Banner> : null}
      <Card title={t('metaPage.title')}>
        <div className="grid gap-4">
          <p className="text-sm text-muted">{t('metaPage.hint')}</p>
          <Input label={t('metaPage.pixel')} value={form.metaPixelId} disabled={!owner} error={errors.metaPixelId ? t('metaPage.error.pixel') : undefined} onChange={(value) => set({ metaPixelId: value })} />
          <Input label={t('metaPage.token')} type="password" value={form.capiToken} disabled={!owner} autoComplete="off" hint={state.values.tokenSet ? t('metaPage.tokenSet') : undefined} error={errors.capiToken ? t('metaPage.error.token') : undefined} onChange={(value) => set({ capiToken: value, clearToken: false })} />
          {owner && state.values.tokenSet ? <Checkbox label={t('metaPage.tokenClear')} checked={form.clearToken} onChange={(value) => set({ clearToken: value, capiToken: '' })} /> : null}
          <Input label={t('metaPage.testCode')} value={form.testEventCode} disabled={!owner} error={errors.testEventCode ? t('metaPage.error.testCode') : undefined} onChange={(value) => set({ testEventCode: value })} />
          {owner ? (
            <div>
              <Button size="sm" loading={sending} disabled={!state.values.testEventCode} onClick={sendTest}>{t('metaPage.sendTest')}</Button>
              {state.values.testEventCode ? null : <p className="mt-2 text-sm text-muted">{t('metaPage.testNeedsCode')}</p>}
            </div>
          ) : null}
        </div>
      </Card>
      {owner ? (
        <Card title={t('metaPage.deliveries')}>
          {deliveries.length ? (
            <ul className="divide-y divide-subtle text-sm">
              {deliveries.map((row, index) => (
                <li key={`${row.at}-${row.event}-${index}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 py-2">
                  <span className="min-w-0 break-words">{fmt.dateTime(row.at) || row.at} · {row.event}</span>
                  <span className="text-muted">{statusText(row.status)}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">{t('metaPage.deliveriesEmpty')}</p>}
        </Card>
      ) : null}
    </div>
  );
}
