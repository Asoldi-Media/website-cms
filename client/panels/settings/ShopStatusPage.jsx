/**
 * #/settings/shop-status (Butikkstatus): whether the shop is open, closed for now ("kommer snart")
 * or only shows its products. The plan decides which choices exist (`allowed` from the server); a
 * choice the plan does not offer is shown disabled with the reason. The owner saves with the bar.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { RadioGroup } from '../../ui/Choice.jsx';
import { Banner, Skeleton } from '../../ui/Feedback.jsx';
import { Card } from '../../ui/Layout.jsx';
import { SaveBar, useDirty } from '../../ui/SaveBar.jsx';
import { notify } from '../../ui/toast-bus.js';
import './texts.js';

const MODES = ['sell', 'closed', 'display'];

/** @param {{ctx: {isOwner: boolean}}} props */
export function ShopStatusPage({ ctx }) {
  const { t } = useT();
  const [state, setState] = useState(null);
  const [mode, setMode] = useState('');
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => api.get('/shop/admin/mode', { quiet: true })
    .then((data) => {
      setState(data);
      setMode(data.mode);
      setFailed(false);
    })
    .catch(() => setFailed(true)), []);
  useEffect(() => { load(); }, [load]);

  const dirty = useDirty(state?.mode ?? null, mode);
  const save = async () => {
    setSaving(true);
    try {
      const saved = await api.put('/shop/admin/mode', { mode }, { quiet: true });
      setState(saved);
      setMode(saved.mode);
      notify({ tone: 'success', message: t('shopStatus.saved') });
    }
    catch (error) {
      notify({ tone: 'danger', message: error instanceof ApiError && error.status === 403 ? t('shopStatus.ownerOnly') : t('shopStatus.failed') });
    }
    finally {
      setSaving(false);
    }
  };

  if (failed) return <Banner tone="danger">{t('shopStatus.loadFailed')}</Banner>;
  if (!state) return <Skeleton lines={4} label={t('app.loading')} />;
  const owner = ctx.isOwner === true;
  const allowed = Array.isArray(state.allowed) ? state.allowed : MODES;
  const options = MODES.map((value) => {
    const offered = allowed.includes(value) || value === state.mode;
    return { value, label: t(`shopStatus.mode.${value}`), hint: offered ? t(`shopStatus.modeHint.${value}`) : t('shopStatus.notInPlan'), disabled: !owner || !offered };
  });
  return (
    <div className="space-y-4" data-page="shop-status">
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setMode(state.mode)} />
      {owner ? null : <p className="text-sm text-muted">{t('shopStatus.readOnly')}</p>}
      <Card title={t('shopStatus.title')}>
        <RadioGroup label={t('shopStatus.title')} name="shop-mode" value={mode} onChange={setMode} options={options} />
      </Card>
    </div>
  );
}
