/**
 * Privacy page and the consent banner text. The public buttons stay fixed.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Banner, Skeleton } from '../../ui/Feedback.jsx';
import { Input, Select, Textarea } from '../../ui/Field.jsx';
import { Card } from '../../ui/Layout.jsx';
import { SaveBar, useDirty } from '../../ui/SaveBar.jsx';
import { notify } from '../../ui/toast-bus.js';
import './texts.js';

/** Owner form for the privacy URL and the banner copy. @param {{ctx: {isOwner: boolean}}} props */
export function PrivacyConsentPage({ ctx }) {
  const { t } = useT();
  const [state, setState] = useState(null);
  const [form, setForm] = useState(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => api.get('/admin/settings/consent', { quiet: true })
    .then((data) => { setState(data); setForm(data.values); setFailed(false); })
    .catch(() => setFailed(true)), []);
  useEffect(() => { load(); }, [load]);
  const dirty = useDirty(state?.values ?? null, form);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  const setText = (lang, patch) => set({ text: { ...form.text, [lang]: { ...form.text[lang], ...patch } } });
  const save = async () => {
    setSaving(true);
    try {
      const saved = await api.put('/admin/settings/consent', { rev: state.rev, values: form }, { quiet: true });
      setState(saved);
      setForm(saved.values);
      notify({ tone: 'success', message: t('privacyPage.saved') });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        notify({ tone: 'warning', message: t('privacyPage.stale') });
        await load();
      } else notify({ tone: 'danger', message: t('privacyPage.failed') });
    } finally {
      setSaving(false);
    }
  };
  if (failed) return <Banner tone="danger">{t('privacyPage.loadFailed')}</Banner>;
  if (!form) return <Skeleton lines={5} label={t('app.loading')} />;
  const owner = ctx.isOwner === true;
  return (
    <div className="space-y-4" data-page="privacy">
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setForm(state.values)} />
      {owner ? null : <p className="text-sm text-muted">{t('privacyPage.readOnly')}</p>}
      <Card title={t('privacyPage.title')}>
        <div className="grid gap-4 md:grid-cols-2">
          <Select label={t('privacyPage.mode')} value={form.enabled} disabled={!owner} onChange={(value) => set({ enabled: value })} options={[
            { value: 'auto', label: t('privacyPage.mode.auto') },
            { value: 'on', label: t('privacyPage.mode.on') },
            { value: 'off', label: t('privacyPage.mode.off') },
          ]} />
          <Input label={t('privacyPage.version')} value={String(form.version)} disabled={!owner} onChange={(value) => set({ version: Number(value) || 1 })} />
          <Input label={t('privacyPage.privacyUrl')} value={form.privacyUrl} disabled={!owner} onChange={(value) => set({ privacyUrl: value })} />
        </div>
      </Card>
      <Card title={t('privacyPage.text')}>
        <div className="grid gap-4">
          <Input label={t('privacyPage.textNbTitle')} value={form.text.nb.title} disabled={!owner} onChange={(value) => setText('nb', { title: value })} />
          <Textarea label={t('privacyPage.textNbBody')} value={form.text.nb.body} disabled={!owner} onChange={(value) => setText('nb', { body: value })} />
          <Input label={t('privacyPage.textEnTitle')} value={form.text.en.title} disabled={!owner} onChange={(value) => setText('en', { title: value })} />
          <Textarea label={t('privacyPage.textEnBody')} value={form.text.en.body} disabled={!owner} onChange={(value) => setText('en', { body: value })} />
        </div>
      </Card>
    </div>
  );
}
