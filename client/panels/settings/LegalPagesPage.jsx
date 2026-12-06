/**
 * Legal pages: terms of sale, privacy and cookies, generated from the site's own data. Shows the versions, the
 * addresses, the check for the publish gate, and lets the owner switch to the owner's own addresses or add text.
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

const KIND_LABEL = { terms: 'legalPage.kind.terms', privacy: 'legalPage.kind.privacy', cookies: 'legalPage.kind.cookies' };
const URL_FIELD = { terms: 'termsUrl', privacy: 'privacyUrl', cookies: 'cookiesUrl' };

function formOf(state) {
  return { settings: { ...state.settings }, extra: { ...state.extra } };
}

/** Owner form for the legal pages. @param {{ctx: {isOwner: boolean}}} props */
export function LegalPagesPage({ ctx }) {
  const { t } = useT();
  const [state, setState] = useState(null);
  const [form, setForm] = useState(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const apply = (data) => { setState(data); setForm(formOf(data)); };
  const load = useCallback(() => api.get('/admin/legal', { quiet: true })
    .then((data) => { apply(data); setFailed(false); })
    .catch(() => setFailed(true)), []);
  useEffect(() => { load(); }, [load]);
  const dirty = useDirty(state ? formOf(state) : null, form);
  const setSetting = (patch) => setForm((current) => ({ ...current, settings: { ...current.settings, ...patch } }));
  const setExtra = (patch) => setForm((current) => ({ ...current, extra: { ...current.extra, ...patch } }));
  const save = async () => {
    setSaving(true);
    try {
      apply(await api.put('/admin/legal', form, { quiet: true }));
      notify({ tone: 'success', message: t('legalPage.saved') });
    } catch (error) {
      notify({ tone: 'danger', message: error instanceof ApiError && error.status === 400 ? t('legalPage.invalid') : t('legalPage.failed') });
    } finally {
      setSaving(false);
    }
  };
  const regenerate = async () => {
    setBusy(true);
    try {
      apply(await api.post('/admin/legal/regenerate', {}, { quiet: true }));
      notify({ tone: 'success', message: t('legalPage.regenerated') });
    } catch {
      notify({ tone: 'danger', message: t('legalPage.failed') });
    } finally {
      setBusy(false);
    }
  };
  if (failed) return <Banner tone="danger">{t('legalPage.loadFailed')}</Banner>;
  if (!form || !state) return <Skeleton lines={5} label={t('app.loading')} />;
  const owner = ctx.isOwner === true;
  const external = form.settings.mode === 'external';
  const check = state.check;
  return (
    <div className="space-y-4" data-page="legal">
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setForm(formOf(state))} />
      {owner ? null : <p className="text-sm text-muted">{t('legalPage.readOnly')}</p>}
      {state.enabled ? null : <Banner tone="warning">{t('legalPage.featureOff')}</Banner>}
      {check.status === 'pass' ? null : (
        <Banner tone={check.blocking ? 'danger' : 'warning'}>{t('legalPage.check.missing', { pages: check.missing.concat(check.unreachable).map((kind) => t(KIND_LABEL[kind])).join(', ') })}</Banner>
      )}
      {state.sellerMissing.length ? <Banner tone="warning">{t('legalPage.sellerMissing')}</Banner> : null}
      <Card title={t('legalPage.title')}>
        <div className="grid gap-4 md:grid-cols-2">
          <Select label={t('legalPage.mode')} value={form.settings.mode} disabled={!owner} onChange={(value) => setSetting({ mode: value })} options={[
            { value: 'generated', label: t('legalPage.mode.generated') },
            { value: 'external', label: t('legalPage.mode.external') },
          ]} />
          <Input label={t('legalPage.returnsDays')} value={String(form.settings.returnsDays)} disabled={!owner || external} onChange={(value) => setSetting({ returnsDays: Number(value) || 0 })} />
          <Input label={t('legalPage.complaintsEmail')} value={form.settings.complaintsEmail} disabled={!owner || external} onChange={(value) => setSetting({ complaintsEmail: value })} />
        </div>
      </Card>
      {state.kinds.filter((row) => row.templatePageKept).map((row) => (
        <Banner key={`kept-${row.kind}`} tone="warning">{t('legalPage.templateKept', { path: row.templatePageKept })}</Banner>
      ))}
      {state.kinds.map((row) => (
        <Card key={row.kind} title={t(KIND_LABEL[row.kind])}>
          <div className="grid gap-4" data-legal-kind={row.kind}>
            {external ? (
              <Input label={t('legalPage.externalUrl')} value={form.settings[URL_FIELD[row.kind]]} disabled={!owner} onChange={(value) => setSetting({ [URL_FIELD[row.kind]]: value })} />
            ) : row.applicable ? (
              <>
                <p className="text-sm">{t('legalPage.version', { version: row.version, path: row.path })}</p>
                <Textarea label={t('legalPage.extra')} hint={t('legalPage.extraHint')} value={form.extra[row.kind]} disabled={!owner} onChange={(value) => setExtra({ [row.kind]: value })} />
              </>
            ) : (
              <p className="text-sm text-muted">{t('legalPage.notApplicable')}</p>
            )}
          </div>
        </Card>
      ))}
      <Card title={t('legalPage.clauses')}>
        <p className="text-sm">{t(state.clauses.inUse ? 'legalPage.clauses.inUse' : state.clauses.cached ? 'legalPage.clauses.cached' : 'legalPage.clauses.none')}</p>
        {owner && !external && state.enabled ? <button type="button" className="btn" disabled={busy} onClick={regenerate}>{t('legalPage.regenerate')}</button> : null}
      </Card>
    </div>
  );
}
