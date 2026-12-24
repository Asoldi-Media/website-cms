/**
 * Owner page for API keys: create with scopes, show the key once, revoke, and the customer lookup log.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../api.js';
import { useT } from '../../../i18n/index.js';
import { Button } from '../../../ui/Button.jsx';
import { Checkbox } from '../../../ui/Choice.jsx';
import { Banner, Skeleton } from '../../../ui/Feedback.jsx';
import { Input } from '../../../ui/Field.jsx';
import { Card } from '../../../ui/Layout.jsx';
import { useConfirm } from '../../../ui/Overlay.jsx';
import { notify } from '../../../ui/toast-bus.js';
import '../texts.js';

const SCOPES = [
  { id: 'products:read', label: 'apiKeysPage.scope.productsRead' },
  { id: 'products:stock', label: 'apiKeysPage.scope.productsStock' },
  { id: 'orders:read', label: 'apiKeysPage.scope.ordersRead' },
  { id: 'customers:read', label: 'apiKeysPage.scope.customersRead' },
];

function scopeText(t, scopes) {
  const names = SCOPES.filter((scope) => (scopes || []).includes(scope.id)).map((scope) => t(scope.label));
  return names.join(', ');
}

/** @param {{ctx: {isOwner: boolean}}} props */
export function ApiKeysPage({ ctx }) {
  const { t, fmt } = useT();
  const [confirm, confirmElement] = useConfirm();
  const [keys, setKeys] = useState(null);
  const [log, setLog] = useState([]);
  const [failed, setFailed] = useState(false);
  const [label, setLabel] = useState('');
  const [scopes, setScopes] = useState({});
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState('');
  const owner = ctx.isOwner === true;
  const load = useCallback(() => {
    if (!owner) return Promise.resolve();
    return Promise.all([
      api.get('/admin/api-keys', { quiet: true }),
      api.get('/admin/api-keys/access-log', { quiet: true }),
    ]).then(([list, access]) => {
      setKeys(Array.isArray(list.keys) ? list.keys : []);
      setLog(Array.isArray(access.rows) ? access.rows : []);
      setFailed(false);
    }).catch(() => setFailed(true));
  }, [owner]);
  useEffect(() => { load(); }, [load]);
  const chosen = SCOPES.filter((scope) => scopes[scope.id]).map((scope) => scope.id);
  const create = async () => {
    if (!label.trim()) {
      notify({ tone: 'warning', message: t('apiKeysPage.needLabel') });
      return;
    }
    if (!chosen.length) {
      notify({ tone: 'warning', message: t('apiKeysPage.needScope') });
      return;
    }
    setCreating(true);
    try {
      const created = await api.post('/admin/api-keys', { label: label.trim(), scopes: chosen }, { quiet: true });
      setRevealed(String(created.key || ''));
      setLabel('');
      setScopes({});
      await load();
    } catch {
      notify({ tone: 'danger', message: t('apiKeysPage.failed') });
    } finally {
      setCreating(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(revealed);
      notify({ tone: 'success', message: t('apiKeysPage.copied') });
    } catch {
      notify({ tone: 'warning', message: t('apiKeysPage.copyFailed') });
    }
  };
  const revoke = async (row) => {
    const ok = await confirm({
      title: t('apiKeysPage.revokeTitle'),
      message: t('apiKeysPage.revokeMessage'),
      confirmLabel: t('apiKeysPage.revokeConfirm'),
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.del(`/admin/api-keys/${encodeURIComponent(row.id)}`, { quiet: true });
      await load();
    } catch {
      notify({ tone: 'danger', message: t('apiKeysPage.failed') });
    }
  };
  if (!owner) return <p className="text-sm text-muted">{t('apiKeysPage.readOnly')}</p>;
  if (failed) return <Banner tone="danger">{t('apiKeysPage.loadFailed')}</Banner>;
  if (!keys) return <Skeleton lines={4} label={t('app.loading')} />;
  return (
    <div className="space-y-4" data-page="api-keys">
      {confirmElement}
      <Card title={t('apiKeysPage.title')}>
        <div className="grid gap-4">
          <p className="text-sm text-muted">{t('apiKeysPage.hint')}</p>
          {revealed ? (
            <Banner tone="warning">
              <p>{t('apiKeysPage.created')}</p>
              <div className="mt-3 grid gap-2">
                <Input label={t('apiKeysPage.key')} value={revealed} readOnly onChange={() => {}} />
                <div className="flex gap-2">
                  <Button size="sm" onClick={copy}>{t('apiKeysPage.copy')}</Button>
                  <Button size="sm" variant="secondary" onClick={() => setRevealed('')}>{t('ui.close')}</Button>
                </div>
              </div>
            </Banner>
          ) : null}
          <Input label={t('apiKeysPage.label')} value={label} onChange={setLabel} />
          <div className="grid gap-2">
            <p className="text-[13px] font-medium text-fg">{t('apiKeysPage.scopes')}</p>
            {SCOPES.map((scope) => (
              <Checkbox key={scope.id} label={t(scope.label)} checked={scopes[scope.id] === true} onChange={(value) => setScopes((current) => ({ ...current, [scope.id]: value }))} />
            ))}
          </div>
          <div>
            <Button size="sm" loading={creating} onClick={create}>{t('apiKeysPage.create')}</Button>
          </div>
        </div>
      </Card>
      <Card title={t('apiKeysPage.list')}>
        {keys.length ? (
          <ul className="divide-y divide-subtle text-sm">
            {keys.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0">
                  <span className="font-medium">{row.label}</span>
                  <span className="mt-0.5 block text-muted">{scopeText(t, row.scopes)}</span>
                  <span className="mt-0.5 block text-muted">
                    {t('apiKeysPage.lastUsed')}: {row.lastUsedAt ? (fmt.dateTime(row.lastUsedAt) || row.lastUsedAt) : t('apiKeysPage.neverUsed')}
                    {row.revokedAt ? ` · ${t('apiKeysPage.revoked')}` : ''}
                  </span>
                </span>
                {row.revokedAt ? null : <Button size="sm" variant="danger-soft" onClick={() => revoke(row)}>{t('apiKeysPage.revoke')}</Button>}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">{t('apiKeysPage.empty')}</p>}
      </Card>
      <Card title={t('apiKeysPage.log')}>
        {log.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted">
                <th className="py-1 pr-3 font-medium">{t('apiKeysPage.logWhen')}</th>
                <th className="py-1 pr-3 font-medium">{t('apiKeysPage.logKey')}</th>
                <th className="py-1 font-medium">{t('apiKeysPage.logCount')}</th>
              </tr>
            </thead>
            <tbody>
              {log.map((row, index) => (
                <tr key={`${row.at}-${row.keyId}-${index}`} className="border-t border-subtle">
                  <td className="py-1 pr-3">{fmt.dateTime(row.at) || row.at}</td>
                  <td className="py-1 pr-3">{row.keyId}</td>
                  <td className="py-1">{row.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="text-sm text-muted">{t('apiKeysPage.logEmpty')}</p>}
      </Card>
    </div>
  );
}
