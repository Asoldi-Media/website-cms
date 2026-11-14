/**
 * GA4, the Meta pixel and script slots. Marketing tools need a privacy URL.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../../api.js';
import { useT } from '../../../i18n/index.js';
import { Checkbox } from '../../../ui/Choice.jsx';
import { Banner, Skeleton } from '../../../ui/Feedback.jsx';
import { Input, Select, Textarea } from '../../../ui/Field.jsx';
import { Card } from '../../../ui/Layout.jsx';
import { SaveBar, useDirty } from '../../../ui/SaveBar.jsx';
import { notify } from '../../../ui/toast-bus.js';
import '../texts.js';

const EMPTY = { id: '', name: '', placement: 'body-end', category: 'analytics', code: '', active: true };

/** Owner form for GA4, the pixel and script slots. @param {{ctx: {isOwner: boolean}}} props */
export function ScriptsPage({ ctx }) {
  const { t } = useT();
  const [state, setState] = useState(null);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => api.get('/admin/settings/integrations', { quiet: true })
    .then((data) => { setState(data); setForm(data.values); setErrors({}); setFailed(false); })
    .catch(() => setFailed(true)), []);
  useEffect(() => { load(); }, [load]);
  const dirty = useDirty(state?.values ?? null, form);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  const patchScript = (index, patch) => set({ scripts: form.scripts.map((script, i) => (i === index ? { ...script, ...patch } : script)) });
  const save = async () => {
    setSaving(true);
    try {
      const saved = await api.put('/admin/settings/integrations', { rev: state.rev, values: form }, { quiet: true });
      setState(saved);
      setForm(saved.values);
      setErrors({});
      notify({ tone: 'success', message: t('integPage.saved') });
    } catch (error) {
      if (error instanceof ApiError && error.status === 400 && error.body?.errors) setErrors(error.body.errors);
      else if (error instanceof ApiError && error.status === 409) {
        notify({ tone: 'warning', message: t('integPage.stale') });
        await load();
      } else notify({ tone: 'danger', message: t('integPage.failed') });
    } finally {
      setSaving(false);
    }
  };
  if (failed) return <Banner tone="danger">{t('integPage.loadFailed')}</Banner>;
  if (!form) return <Skeleton lines={5} label={t('app.loading')} />;
  const owner = ctx.isOwner === true;
  const categories = [
    { value: 'necessary', label: t('integPage.category.necessary') },
    { value: 'analytics', label: t('integPage.category.analytics') },
    { value: 'marketing', label: t('integPage.category.marketing') },
  ];
  const placements = [
    { value: 'head', label: t('integPage.placement.head') },
    { value: 'body-end', label: t('integPage.placement.body') },
  ];
  return (
    <div className="space-y-4" data-page="integrations">
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => { setForm(state.values); setErrors({}); }} />
      {owner ? null : <p className="text-sm text-muted">{t('integPage.readOnly')}</p>}
      {errors.privacyUrl ? <Banner tone="warning">{t('integPage.error.privacyUrl')}</Banner> : null}
      <Card title={t('integPage.title')}>
        <div className="grid gap-4 md:grid-cols-2">
          <Input label={t('integPage.ga4')} value={form.ga4MeasurementId} disabled={!owner} error={errors.ga4MeasurementId ? t('integPage.error.ga4') : undefined} onChange={(value) => set({ ga4MeasurementId: value })} />
          <Input label={t('integPage.pixel')} value={form.metaPixelId} disabled={!owner} error={errors.metaPixelId ? t('integPage.error.pixel') : undefined} onChange={(value) => set({ metaPixelId: value })} />
        </div>
      </Card>
      <Card title={t('integPage.scripts')}>
        <div className="space-y-6">
          {form.scripts.map((script, index) => (
            <div key={`${script.id}-${index}`} className="grid gap-4 md:grid-cols-2">
              <Input label={t('integPage.name')} value={script.name} disabled={!owner} onChange={(value) => patchScript(index, { name: value })} />
              <Select label={t('integPage.category')} value={script.category} disabled={!owner} options={categories} onChange={(value) => patchScript(index, { category: value })} />
              <Select label={t('integPage.placement')} value={script.placement} disabled={!owner} options={placements} onChange={(value) => patchScript(index, { placement: value })} />
              <Checkbox label={t('integPage.active')} checked={script.active !== false} disabled={!owner} onChange={(value) => patchScript(index, { active: value })} />
              <Textarea label={t('integPage.code')} value={script.code} disabled={!owner} onChange={(value) => patchScript(index, { code: value })} />
              {owner ? <button type="button" className="text-sm text-muted" onClick={() => set({ scripts: form.scripts.filter((_, i) => i !== index) })}>{t('integPage.remove')}</button> : null}
            </div>
          ))}
          {owner ? <button type="button" className="text-sm" onClick={() => set({ scripts: [...form.scripts, { ...EMPTY }] })}>{t('integPage.add')}</button> : null}
        </div>
      </Card>
    </div>
  );
}
