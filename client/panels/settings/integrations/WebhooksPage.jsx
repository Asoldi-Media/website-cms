/**
 * Outbound webhooks: address, event choice, a secret shown once, a test send and the delivery list.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../../api.js';
import { useT } from '../../../i18n/index.js';
import { Button } from '../../../ui/Button.jsx';
import { Checkbox } from '../../../ui/Choice.jsx';
import { DataTable } from '../../../ui/DataTable.jsx';
import { Banner, EmptyState, Skeleton } from '../../../ui/Feedback.jsx';
import { Input } from '../../../ui/Field.jsx';
import { Card } from '../../../ui/Layout.jsx';
import { ConfirmDialog, Modal } from '../../../ui/Overlay.jsx';
import { SaveBar, useDirty } from '../../../ui/SaveBar.jsx';
import { notify } from '../../../ui/toast-bus.js';
import '../texts.js';

const blankDraft = { url: '', events: [], enabled: true };

function formOf(row) {
  return row ? { url: row.url, events: [...row.events], enabled: row.enabled === true } : blankDraft;
}

function statusKey(status) {
  if (status === 'succeeded') return 'webhooksPage.statusSucceeded';
  if (status === 'retrying') return 'webhooksPage.statusRetrying';
  if (status === 'failed') return 'webhooksPage.statusFailed';
  return 'webhooksPage.statusPending';
}

function errorKey(code) {
  if (code === 'https_only') return 'webhooksPage.error.https';
  if (code === 'blocked_address') return 'webhooksPage.error.address';
  if (code === 'unknown_event') return 'webhooksPage.error.event';
  return 'webhooksPage.error.url';
}

function EventChecks({ types, selected, disabled, onToggle }) {
  return (
    <div className="grid max-h-64 gap-2 overflow-y-auto">
      {types.map((type) => (
        <Checkbox key={type} label={type} checked={selected.includes(type)} disabled={disabled} onChange={() => onToggle(type)} />
      ))}
    </div>
  );
}

/** Owner page for outbound webhooks. @param {{ctx: {isOwner: boolean}}} props */
export function WebhooksPage({ ctx }) {
  const { t, fmt } = useT();
  const owner = ctx.isOwner === true;
  const [failed, setFailed] = useState(false);
  const [denied, setDenied] = useState(false);
  const [rows, setRows] = useState(null);
  const [types, setTypes] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState(blankDraft);
  const [deliveries, setDeliveries] = useState([]);
  const [creating, setCreating] = useState(false);
  const [createForm, setCreateForm] = useState(blankDraft);
  const [secret, setSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removeId, setRemoveId] = useState('');
  const [draftFor, setDraftFor] = useState('');
  const selected = rows?.find((row) => row.id === selectedId) || null;
  if ((selected?.id || '') !== draftFor) {
    setDraftFor(selected?.id || '');
    setDraft(formOf(selected));
  }
  const saved = formOf(selected);
  const dirty = useDirty(selected ? saved : null, selected ? draft : null);

  const loadDeliveries = useCallback((id) => {
    const query = id ? `?webhookId=${encodeURIComponent(id)}` : '';
    return api.get(`/admin/webhooks/deliveries${query}`, { quiet: true })
      .then((data) => setDeliveries(Array.isArray(data.deliveries) ? data.deliveries : []))
      .catch(() => setDeliveries([]));
  }, []);

  const load = useCallback(() => api.get('/admin/webhooks', { quiet: true })
    .then((data) => {
      const list = Array.isArray(data.webhooks) ? data.webhooks : [];
      setRows(list);
      setTypes(Array.isArray(data.eventTypes) ? data.eventTypes : []);
      setFailed(false);
      setDenied(false);
      setSelectedId((current) => (list.some((row) => row.id === current) ? current : (list[0]?.id || '')));
    })
    .catch((error) => {
      if (error instanceof ApiError && error.status === 403) setDenied(true);
      else setFailed(true);
    }), []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (rows) loadDeliveries(selectedId); }, [rows, selectedId, loadDeliveries]);

  const toggle = (type, form, setForm) => {
    setForm((current) => ({
      ...current,
      events: current.events.includes(type) ? current.events.filter((item) => item !== type) : [...current.events, type],
    }));
  };

  const showError = (error) => {
    const code = error instanceof ApiError ? error.body?.code : '';
    notify({ tone: 'danger', message: t(code ? errorKey(code) : 'webhooksPage.failed') });
  };

  const create = async () => {
    setBusy(true);
    try {
      const data = await api.post('/admin/webhooks', createForm, { quiet: true });
      setCreating(false);
      setCreateForm(blankDraft);
      setSecret(data.secret || '');
      await load();
      if (data.webhook?.id) setSelectedId(data.webhook.id);
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      await api.patch(`/admin/webhooks/${selected.id}`, draft, { quiet: true });
      notify({ tone: 'success', message: t('webhooksPage.saved') });
      await load();
    } catch (error) {
      showError(error);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.del(`/admin/webhooks/${removeId}`, { quiet: true });
      setRemoveId('');
      notify({ tone: 'success', message: t('webhooksPage.removed') });
      await load();
    } catch {
      notify({ tone: 'danger', message: t('webhooksPage.failed') });
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async (id) => {
    setBusy(true);
    try {
      const data = await api.post(`/admin/webhooks/${id}/test`, {}, { quiet: true });
      notify({ tone: data.ok ? 'success' : 'danger', message: t(data.ok ? 'webhooksPage.testSent' : 'webhooksPage.testFailed') });
      await loadDeliveries(selectedId);
    } catch {
      notify({ tone: 'danger', message: t('webhooksPage.testFailed') });
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const data = await api.post(`/admin/webhooks/${selected.id}/rotate-secret`, {}, { quiet: true });
      setSecret(data.secret || '');
    } catch {
      notify({ tone: 'danger', message: t('webhooksPage.failed') });
    } finally {
      setBusy(false);
    }
  };

  const redeliver = async (id) => {
    setBusy(true);
    try {
      await api.post(`/admin/webhooks/deliveries/${id}/redeliver`, {}, { quiet: true });
      notify({ tone: 'success', message: t('webhooksPage.redelivered') });
      await loadDeliveries(selectedId);
    } catch {
      notify({ tone: 'danger', message: t('webhooksPage.failed') });
    } finally {
      setBusy(false);
    }
  };

  const copySecret = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      notify({ tone: 'success', message: t('webhooksPage.copied') });
    } catch {
      notify({ tone: 'warning', message: t('webhooksPage.copyFailed') });
    }
  };

  if (failed) return <Banner tone="danger">{t('webhooksPage.loadFailed')}</Banner>;
  if (denied || !owner) return <Banner tone="warning">{t('webhooksPage.readOnly')}</Banner>;
  if (!rows) return <Skeleton lines={4} label={t('app.loading')} />;

  return (
    <div className="space-y-4" data-page="webhooks">
      <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setDraft(formOf(selected))} />
      <Card title={t('webhooksPage.title')} actions={<Button size="sm" variant="primary" onClick={() => setCreating(true)}>{t('webhooksPage.add')}</Button>}>
        <p className="mb-3 text-sm text-muted">{t('webhooksPage.hint')}</p>
        <DataTable
          label={t('webhooksPage.title')}
          columns={[
            { key: 'url', label: t('webhooksPage.url'), primary: true },
            { key: 'enabled', label: t('webhooksPage.enabled'), render: (row) => (row.enabled ? t('webhooksPage.on') : t('webhooksPage.off')) },
            {
              key: 'actions',
              label: t('webhooksPage.actions'),
              render: (row) => (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setSelectedId(row.id)}>{t('webhooksPage.edit')}</Button>
                  <Button size="sm" onClick={() => sendTest(row.id)}>{t('webhooksPage.test')}</Button>
                  <Button size="sm" variant="danger-soft" onClick={() => setRemoveId(row.id)}>{t('webhooksPage.remove')}</Button>
                </div>
              ),
            },
          ]}
          rows={rows}
          empty={<EmptyState title={t('webhooksPage.empty')} />}
        />
      </Card>
      {selected ? (
        <Card title={t('webhooksPage.edit')}>
          <div className="grid gap-4">
            <Input label={t('webhooksPage.url')} value={draft.url} onChange={(value) => setDraft((current) => ({ ...current, url: value }))} />
            <Checkbox label={t('webhooksPage.enabled')} checked={draft.enabled} onChange={(value) => setDraft((current) => ({ ...current, enabled: value }))} />
            <EventChecks types={types} selected={draft.events} onToggle={(type) => toggle(type, draft, setDraft)} />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => sendTest(selected.id)} loading={busy}>{t('webhooksPage.test')}</Button>
              <Button size="sm" onClick={rotate} disabled={busy}>{t('webhooksPage.rotate')}</Button>
            </div>
          </div>
        </Card>
      ) : null}
      <Card title={t('webhooksPage.deliveries')}>
        <DataTable
          label={t('webhooksPage.deliveries')}
          columns={[
            { key: 'at', label: t('webhooksPage.when'), primary: true, render: (row) => fmt.dateTime(row.at) || row.at },
            { key: 'eventType', label: t('webhooksPage.event') },
            { key: 'status', label: t('webhooksPage.status'), render: (row) => t(statusKey(row.status)) },
            { key: 'attempt', label: t('webhooksPage.attempt') },
            {
              key: 'redeliver',
              label: t('webhooksPage.actions'),
              render: (row) => <Button size="sm" onClick={() => redeliver(row.id)}>{t('webhooksPage.redeliver')}</Button>,
            },
          ]}
          rows={deliveries}
          empty={<EmptyState title={t('webhooksPage.deliveriesEmpty')} />}
        />
      </Card>
      <Modal
        open={creating}
        title={t('webhooksPage.add')}
        onClose={() => setCreating(false)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setCreating(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={busy} onClick={create}>{t('common.save')}</Button>
          </>
        )}
      >
        <div className="grid gap-4">
          <Input label={t('webhooksPage.url')} hint={t('webhooksPage.urlHint')} value={createForm.url} onChange={(value) => setCreateForm((current) => ({ ...current, url: value }))} />
          <Checkbox label={t('webhooksPage.enabled')} checked={createForm.enabled} onChange={(value) => setCreateForm((current) => ({ ...current, enabled: value }))} />
          <EventChecks types={types} selected={createForm.events} onToggle={(type) => toggle(type, createForm, setCreateForm)} />
        </div>
      </Modal>
      <Modal
        open={Boolean(secret)}
        title={t('webhooksPage.secretTitle')}
        onClose={() => setSecret('')}
        footer={(
          <>
            <Button variant="secondary" onClick={copySecret}>{t('webhooksPage.copy')}</Button>
            <Button variant="primary" onClick={() => setSecret('')}>{t('ui.close')}</Button>
          </>
        )}
      >
        <p className="mb-3 text-sm text-muted">{t('webhooksPage.secretOnce')}</p>
        <Input label={t('webhooksPage.secret')} value={secret} readOnly onChange={() => {}} />
      </Modal>
      <ConfirmDialog
        open={Boolean(removeId)}
        title={t('webhooksPage.remove')}
        message={t('webhooksPage.confirmRemove')}
        confirmLabel={t('webhooksPage.remove')}
        tone="danger"
        busy={busy}
        onConfirm={remove}
        onCancel={() => setRemoveId('')}
      />
    </div>
  );
}
