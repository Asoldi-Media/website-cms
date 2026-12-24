/**
 * #/settings/general (Generelt): the site's name, contact details and social profiles, the languages
 * it offers and the admin's accent colour. One SaveBar; a save carries the revision it was loaded
 * with, so a second person's newer save is never overwritten.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Checkbox } from '../../ui/Choice.jsx';
import { Banner, Skeleton } from '../../ui/Feedback.jsx';
import { Input } from '../../ui/Field.jsx';
import { Card } from '../../ui/Layout.jsx';
import { SaveBar, useDirty } from '../../ui/SaveBar.jsx';
import { notify } from '../../ui/toast-bus.js';
import './texts.js';

const LANGUAGES = ['nb', 'en'];
const SOCIAL = ['facebook', 'instagram', 'linkedin', 'tiktok', 'youtube', 'x'];

/** @param {{ctx: {isOwner: boolean}}} props */
export function GeneralPage({ ctx }) {
  const { t } = useT();
  const [state, setState] = useState(null);
  const [form, setForm] = useState(null);
  const [links, setLinks] = useState(null);
  const [errors, setErrors] = useState({});
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => api.get('/admin/settings/general', { quiet: true })
    .then((data) => {
      setState(data);
      setForm(data.values);
      setLinks(data.social);
      setErrors({});
      setFailed(false);
    })
    .catch(() => setFailed(true)), []);
  useEffect(() => { load(); }, [load]);

  const dirty = useDirty(
    state ? { values: state.values, social: state.social } : null,
    form && links ? { values: form, social: links } : null,
  );
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  const save = async () => {
    setSaving(true);
    try {
      const saved = await api.put('/admin/settings/general', { rev: state.rev, values: form, social: links, socialRev: state.socialRev }, { quiet: true });
      setState(saved);
      setForm(saved.values);
      setLinks(saved.social);
      setErrors({});
      notify({ tone: 'success', message: t('genPage.saved') });
    }
    catch (error) {
      if (error instanceof ApiError && error.status === 400 && error.body?.errors) setErrors(error.body.errors);
      else if (error instanceof ApiError && error.status === 409) {
        notify({ tone: 'warning', message: t('genPage.stale') });
        await load();
      }
      else notify({ tone: 'danger', message: t('genPage.failed') });
    }
    finally {
      setSaving(false);
    }
  };

  if (failed) return <Banner tone="danger">{t('genPage.loadFailed')}</Banner>;
  if (!form || !links) return <Skeleton lines={5} label={t('app.loading')} />;
  const owner = ctx.isOwner === true;
  const error = (field) => (errors[field] ? t(`genPage.error.${errors[field]}`) : undefined);
  const toggleLanguage = (code, on) => set({ languages: on ? [...new Set([...form.languages, code])] : form.languages.filter((l) => l !== code) });
  return (
    <div className="space-y-4" data-page="general">
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => { setForm(state.values); setLinks(state.social); setErrors({}); }} />
      {owner ? null : <p className="text-sm text-muted">{t('genPage.readOnly')}</p>}
      <Card title={t('genPage.site')}>
        <div className="grid gap-4 md:grid-cols-2">
          <Input label={t('genPage.siteName')} value={form.siteName} onChange={(value) => set({ siteName: value })} disabled={!owner} />
          <Input label={t('genPage.contactEmail')} hint={t('genPage.contactEmailHint')} type="email" value={form.contactEmail} onChange={(value) => set({ contactEmail: value })} error={error('contactEmail')} disabled={!owner} />
          <Input label={t('genPage.phone')} hint={t('genPage.phoneHint')} type="tel" value={form.phone} onChange={(value) => set({ phone: value })} disabled={!owner} />
        </div>
      </Card>
      <Card title={t('genPage.social')}>
        <p className="mb-4 text-sm text-muted">{t('genPage.socialHint')}</p>
        <div className="grid gap-4 md:grid-cols-2">
          {SOCIAL.map((net) => (
            <Input key={net} label={t(`genPage.social.${net}`)} type="url" value={links[net] ?? ''} onChange={(value) => setLinks((current) => ({ ...current, [net]: value }))} error={error(net)} disabled={!owner} />
          ))}
        </div>
      </Card>
      <Card title={t('genPage.languages')}>
        <div className="flex flex-wrap gap-6">
          {LANGUAGES.map((code) => (
            <Checkbox key={code} label={t(`genPage.lang.${code}`)} checked={form.languages.includes(code)} onChange={(on) => toggleLanguage(code, on)} disabled={!owner} />
          ))}
        </div>
      </Card>
      <Card title={t('genPage.look')}>
        <div className="max-w-xs">
          <Input label={t('genPage.accent')} hint={t('genPage.accentHint')} value={form.adminAccent} onChange={(value) => set({ adminAccent: value.trim() })} error={error('adminAccent')} disabled={!owner} />
        </div>
      </Card>
    </div>
  );
}
