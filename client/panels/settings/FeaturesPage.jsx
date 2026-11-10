/**
 * #/settings/features (Funksjoner): the feature tree as a nested list of switches. A parent that is
 * off disables its children, a row the plan or Asoldi decides shows why, and every change waits in
 * the SaveBar until the owner saves them together (one PUT with the tree's revision).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { LockBadge } from '../../ui/Badge.jsx';
import { Toggle } from '../../ui/Choice.jsx';
import { Banner, Skeleton } from '../../ui/Feedback.jsx';
import { Card } from '../../ui/Layout.jsx';
import { SaveBar, useDirty } from '../../ui/SaveBar.jsx';
import { notify } from '../../ui/toast-bus.js';
import { buildRows, changedKeys } from './features-model.js';
import './texts.js';

const NO_CHANGES = Object.freeze({});

/**
 * @param {object} props
 * @param {{isOwner: boolean, actor: {support?: boolean, editUrl?: string}, onShopSaved?: () => void}} props.ctx
 */
export function FeaturesPage({ ctx }) {
  const { t, lang } = useT();
  const [tree, setTree] = useState(null);
  const [types, setTypes] = useState(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState(NO_CHANGES);
  const [typeDraft, setTypeDraft] = useState(NO_CHANGES);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => Promise.all([
    api.get('/features', { quiet: true }),
    api.get('/admin/content-types', { quiet: true }).catch(() => ({ types: [] })),
  ]).then(([features, content]) => {
    setTree(features);
    setTypes(Array.isArray(content?.types) ? content.types : []);
    setDraft(NO_CHANGES);
    setTypeDraft(NO_CHANGES);
    setFailed(false);
  }).catch(() => setFailed(true)), []);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => (tree ? buildRows(tree.nodes, draft, lang) : []), [tree, draft, lang]);
  const pendingTree = useMemo(() => (tree ? changedKeys(tree.nodes, draft) : NO_CHANGES), [tree, draft]);
  const pendingTypes = useMemo(() => Object.fromEntries(Object.entries(typeDraft).filter(([key, value]) => (types || []).some((row) => row.key === key && row.enabled !== value))), [types, typeDraft]);
  const dirty = useDirty(NO_CHANGES, { ...pendingTree, ...Object.fromEntries(Object.entries(pendingTypes).map(([key, value]) => [`type:${key}`, value])) });
  const contentOn = tree?.effective?.content === true;

  const save = async () => {
    setSaving(true);
    try {
      if (Object.keys(pendingTree).length) await api.put('/features', { rev: tree.rev, set: pendingTree });
      if (Object.keys(pendingTypes).length) await api.put('/admin/content-types', { set: pendingTypes });
      notify({ tone: 'success', message: t('featPage.saved') });
      await load();
      ctx.onShopSaved?.();
    }
    catch (error) {
      if (error instanceof ApiError && error.status === 409) notify({ tone: 'warning', message: t('featPage.stale') });
      await load();
    }
    finally {
      setSaving(false);
    }
  };
  const discard = () => {
    setDraft(NO_CHANGES);
    setTypeDraft(NO_CHANGES);
  };

  if (failed) return <Banner tone="danger">{t('featPage.loadFailed')}</Banner>;
  if (!tree || !types) return <Skeleton lines={5} label={t('app.loading')} />;
  const owner = ctx.isOwner === true;
  return (
    <div className="space-y-4" data-page="features">
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={discard} />
      <p className="text-sm text-muted">{owner ? t('featPage.intro') : t('featPage.readOnly')}</p>
      {ctx.actor?.support && ctx.actor?.editUrl ? (
        <p className="text-sm"><a className="cms-focus rounded-cms-sm font-medium text-info-text hover:underline" href={ctx.actor.editUrl} target="_blank" rel="noreferrer noopener">{t('featPage.editAtAsoldi')}</a></p>
      ) : null}
      <Card padded={false}>
        <ul className="divide-y divide-[var(--cms-border)]" aria-label={t('featPage.list')}>
          {rows.map((row) => (
            <li key={row.key} data-feature={row.key} data-depth={row.depth} className="px-4 py-3" style={{ paddingLeft: `${16 + row.depth * 24}px` }}>
              {row.type === 'bool' ? (
                <Toggle
                  label={row.label}
                  hint={row.hint}
                  checked={row.locked ? row.node.effective === true : row.checked}
                  disabled={!owner || row.disabled}
                  onChange={(value) => setDraft((current) => ({ ...current, [row.key]: value }))}
                />
              ) : (
                <div>
                  <p className="text-sm font-medium">{row.label}</p>
                  {row.hint ? <p className="text-xs text-muted">{row.hint}</p> : null}
                </div>
              )}
              <div className="mt-1.5 flex flex-wrap gap-2">
                {row.locked ? <LockBadge text={row.lockText || (row.node.lock === 'plan' ? t('featPage.planLock') : t('featPage.managed'))} /> : null}
                {!row.locked && row.waitingFor.length ? <span className="text-xs text-warning-text">{t('featPage.requires', { names: row.waitingFor.join(', ') })}</span> : null}
              </div>
            </li>
          ))}
        </ul>
      </Card>
      {contentOn && types.length ? (
        <Card title={t('featPage.contentTypes')} data-page="content-types">
          <ul className="space-y-3">
            {types.map((row) => (
              <li key={row.key}>
                <Toggle
                  label={row.label || t(`featPage.type.${row.key}`)}
                  checked={Object.prototype.hasOwnProperty.call(typeDraft, row.key) ? typeDraft[row.key] : row.enabled}
                  disabled={!owner}
                  onChange={(value) => setTypeDraft((current) => ({ ...current, [row.key]: value }))}
                />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
