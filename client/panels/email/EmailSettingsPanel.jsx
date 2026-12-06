/** Email settings (#/settings/email): sender, identity, design, signup limits, owner alerts and alert recipients. */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Badge, Banner, Button, Card, Input, NumberInput, SaveBar, Select, Skeleton, Toggle, notify, useDirty } from '../../ui/index.js';
import { lowContrast } from './contrast.js';
import './texts.js';

const PARTS = ['sender', 'identity', 'design', 'signup', 'ownerNotifications'];
const SIGNUP_DEFAULTS = { cooldownDays: 7, maxUnconfirmedSends: 2, alertPerDay: 30, pauseAbovePerDay: 100, minFillSeconds: 3 };
const COLOURS = [
  ['accent', 'email.accent'],
  ['accentText', 'email.accentText'],
  ['background', 'email.background'],
  ['text', 'email.textColour'],
];
const SIGNUP_FIELDS = [
  ['cooldownDays', 'email.cooldownDays', 0, 90],
  ['maxUnconfirmedSends', 'email.maxUnconfirmedSends', 1, 10],
  ['alertPerDay', 'email.alertPerDay', 1, 100000],
  ['pauseAbovePerDay', 'email.pauseAbovePerDay', 1, 100000],
  ['minFillSeconds', 'email.minFillSeconds', 0, 60],
];

function textOrEmpty(value) {
  return value == null ? '' : String(value);
}

function formFrom(settings = {}) {
  const design = settings.design && typeof settings.design === 'object' ? settings.design : {};
  const signup = settings.signup && typeof settings.signup === 'object' ? settings.signup : {};
  const sender = settings.sender || {};
  const identity = settings.identity || {};
  const alerts = settings.ownerNotifications || {};
  return {
    sender: { name: textOrEmpty(sender.name), replyTo: textOrEmpty(sender.replyTo) },
    identity: {
      legalName: textOrEmpty(identity.legalName),
      orgNumber: textOrEmpty(identity.orgNumber),
      address: textOrEmpty(identity.address),
      email: textOrEmpty(identity.email),
    },
    design: {
      accent: textOrEmpty(design.accent),
      accentText: textOrEmpty(design.accentText),
      background: textOrEmpty(design.background),
      text: textOrEmpty(design.text),
      font: textOrEmpty(design.font),
      radius: design.radius == null || design.radius === '' ? null : Number(design.radius),
      footerText: textOrEmpty(design.footerText),
    },
    signup: {
      cooldownDays: signup.cooldownDays ?? SIGNUP_DEFAULTS.cooldownDays,
      maxUnconfirmedSends: signup.maxUnconfirmedSends ?? SIGNUP_DEFAULTS.maxUnconfirmedSends,
      alertPerDay: signup.alertPerDay ?? SIGNUP_DEFAULTS.alertPerDay,
      pauseAbovePerDay: signup.pauseAbovePerDay ?? SIGNUP_DEFAULTS.pauseAbovePerDay,
      minFillSeconds: signup.minFillSeconds ?? SIGNUP_DEFAULTS.minFillSeconds,
    },
    ownerNotifications: {
      checkoutStarted: ['off', 'instant', 'digest'].includes(alerts.checkoutStarted) ? alerts.checkoutStarted : 'off',
      dailyDigest: alerts.dailyDigest === true,
    },
  };
}

function changedBody(saved, form) {
  const body = {};
  if (!saved || !form) return body;
  for (const key of PARTS) {
    if (JSON.stringify(saved[key]) !== JSON.stringify(form[key])) body[key] = form[key];
  }
  return body;
}

function consentModeText(t, mode) {
  if (mode === 'explicit') return t('email.consentExplicit');
  if (mode === 'softOptIn') return t('email.consentSoft');
  return t('email.evidenceEmpty');
}

/** Same shape the hub accepts for an owner address. */
const ADDRESS = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;

function recipientList(body) {
  const rows = Array.isArray(body) ? body : (Array.isArray(body?.recipients) ? body.recipients : null);
  if (!rows) return null;
  return rows
    .map((row) => ({ email: String(row?.email || '').trim(), status: row?.status === 'confirmed' ? 'confirmed' : 'pending' }))
    .filter((row) => row.email);
}

/**
 * Alert addresses (at most three). The owner sends the whole list; a new address stays waiting until the answer says confirmed.
 * @param {object} props
 * @param {Function} props.t
 */
function OwnerRecipientsCard({ t }) {
  const [rows, setRows] = useState(null);
  const [mode, setMode] = useState('');
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.get('/email/owner-recipients', { quiet: true })
      .then((data) => {
        if (!live) return;
        setMode(typeof data?.mode === 'string' ? data.mode : '');
        setRows(Array.isArray(data?.recipients) ? data.recipients : []);
      })
      .catch(() => {
        if (!live) return;
        setRows([]);
        setError(t('email.loadFailed'));
      });
    return () => { live = false; };
  }, [t]);

  const off = mode !== '' && mode !== 'engine';

  async function save(emails, { clearDraft = false } = {}) {
    setBusy(true);
    setError('');
    try {
      const answer = await api.put('/email/owner-recipients', { emails }, { quiet: true });
      const next = recipientList(answer);
      if (!next) {
        setError(t('email.saveFailed'));
        return;
      }
      setRows(next);
      if (clearDraft) setDraft('');
    }
    catch {
      setError(t('email.saveFailed'));
    }
    finally {
      setBusy(false);
    }
  }

  function addAddress() {
    const email = draft.trim().toLowerCase();
    const current = rows || [];
    if (current.length >= 3) {
      setError(t('email.recipientsFull'));
      return;
    }
    if (!ADDRESS.test(email)) {
      setError(t('email.recipientsInvalid'));
      return;
    }
    void save([...current.map((row) => row.email), email], { clearDraft: true });
  }

  return (
    <Card title={t('email.recipientsTitle')}>
      <div className="space-y-3">
        <p className="text-sm text-muted">{t('email.recipientsHint')}</p>
        {off ? <Banner tone="info">{t('email.engineOff')}</Banner> : null}
        {error ? <Banner tone="warning">{error}</Banner> : null}
        {!rows ? null : rows.length ? (
          <ul className="space-y-2">
            {rows.map((row) => (
              <li key={row.email} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 break-all">{row.email}</span>
                <Badge tone={row.status === 'confirmed' ? 'success' : 'warning'}>
                  {row.status === 'confirmed' ? t('email.recipientsConfirmed') : t('email.recipientsWaiting')}
                </Badge>
                {off ? null : (
                  <Button size="sm" variant="plain" disabled={busy} onClick={() => { void save(rows.filter((item) => item.email !== row.email).map((item) => item.email)); }}>
                    {t('email.recipientsRemove')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : off ? null : <p className="text-sm text-muted">{t('email.recipientsEmpty')}</p>}
        {off || !rows ? null : (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[16rem] flex-1">
              <Input label={t('email.recipientsAddress')} type="email" value={draft} autoComplete="email" onChange={(value) => { setDraft(value); setError(''); }} />
            </div>
            <Button disabled={busy} onClick={addAddress}>{t('email.recipientsAdd')}</Button>
          </div>
        )}
      </div>
    </Card>
  );
}

/** Read-only for every rank: consent mode, double confirmation and the stored evidence lines. */
function EvidenceList({ t, settings }) {
  const evidence = settings?.evidence && typeof settings.evidence === 'object' ? settings.evidence : {};
  return (
    <Card title={t('email.evidenceTitle')}>
      <div className="space-y-3">
        <p className="text-sm text-muted">{t('email.evidenceHint')}</p>
        <dl className="space-y-2 text-sm">
          <div>
            <dt className="text-muted">{t('email.consentMode')}</dt>
            <dd>{consentModeText(t, settings?.consent?.mode)}</dd>
          </div>
          <div>
            <dt className="text-muted">{t('email.doubleOptIn')}</dt>
            <dd>{settings?.consent?.doubleOptIn ? t('email.yes') : t('email.no')}</dd>
          </div>
          {Object.entries(evidence).map(([key, value]) => (
            <div key={key}>
              <dt className="text-muted">{key}</dt>
              <dd>{String(value ?? '')}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Card>
  );
}

/**
 * Owner form for email settings. A non-owner sees a note and the settings route is not called.
 * @param {object} props
 * @param {{isOwner?: boolean}} props.ctx
 */
export function EmailSettingsPanel({ ctx }) {
  const { t } = useT();
  const isOwner = ctx?.isOwner === true;
  const [settings, setSettings] = useState(null);
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const dirty = useDirty(saved, form);

  useEffect(() => {
    if (!isOwner) return undefined;
    let live = true;
    api.get('/email/settings', { quiet: true })
      .then((data) => {
        if (!live) return;
        const built = formFrom(data);
        setSettings(data);
        setSaved(built);
        setForm(structuredClone(built));
        setLoadError('');
      })
      .catch(() => {
        if (live) setLoadError(t('email.loadFailed'));
      });
    return () => { live = false; };
  }, [isOwner, t]);

  const patch = (part, next) => setForm((current) => (current ? { ...current, [part]: { ...current[part], ...next } } : current));

  const save = async () => {
    if (!form || !isOwner) return;
    const body = changedBody(saved, form);
    if (!Object.keys(body).length) return;
    setSaving(true);
    setSaveError('');
    try {
      const next = await api.put('/email/settings', body, { quiet: true });
      const built = formFrom(next);
      setSettings(next);
      setSaved(built);
      setForm(structuredClone(built));
      notify({ tone: 'success', message: t('email.saved') });
    }
    catch {
      setSaveError(t('email.saveFailed'));
    }
    finally {
      setSaving(false);
    }
  };

  if (!isOwner) return <Banner tone="info">{t('email.onlyOwner')}</Banner>;
  if (loadError && !form) return <Banner tone="danger">{loadError}</Banner>;
  if (!form) return <Skeleton lines={6} />;

  const warn = lowContrast(form.design.accentText, form.design.accent);
  return (
    <div className="space-y-4">
      <SaveBar
        dirty={dirty}
        saving={saving}
        saveLabel={t('email.save')}
        onSave={save}
        onDiscard={() => { setForm(structuredClone(saved)); setSaveError(''); }}
      />
      {saveError ? <Banner tone="danger">{saveError}</Banner> : null}
      <h2 className="text-sm font-semibold">{t('email.settingsTitle')}</h2>

      <Card title={t('email.senderTitle')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label={t('email.senderName')} hint={t('email.senderNameHint')} value={form.sender.name} onChange={(name) => patch('sender', { name })} />
          <Input label={t('email.replyTo')} hint={t('email.replyToHint')} type="email" value={form.sender.replyTo} onChange={(replyTo) => patch('sender', { replyTo })} autoComplete="email" />
        </div>
      </Card>

      <Card title={t('email.identityTitle')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label={t('email.legalName')} value={form.identity.legalName} onChange={(legalName) => patch('identity', { legalName })} />
          <Input label={t('email.orgNumber')} value={form.identity.orgNumber} onChange={(orgNumber) => patch('identity', { orgNumber })} />
          <Input label={t('email.address')} value={form.identity.address} onChange={(address) => patch('identity', { address })} />
          <Input label={t('email.contactEmail')} type="email" value={form.identity.email} onChange={(email) => patch('identity', { email })} autoComplete="email" />
        </div>
      </Card>

      <Card title={t('email.designTitle')}>
        <div className="space-y-3">
          <p className="text-sm text-muted">{t('email.designHint')}</p>
          {warn ? <Banner tone="warning">{t('email.contrastWarning')}</Banner> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            {COLOURS.map(([key, label]) => (
              <Input key={key} label={t(label)} value={form.design[key]} onChange={(value) => patch('design', { [key]: value })} />
            ))}
            <Input label={t('email.font')} value={form.design.font} onChange={(font) => patch('design', { font })} />
            <NumberInput label={t('email.radius')} value={form.design.radius} min={0} max={32} onChange={(radius) => patch('design', { radius })} />
            <Input label={t('email.footerText')} value={form.design.footerText} onChange={(footerText) => patch('design', { footerText })} />
          </div>
        </div>
      </Card>

      <Card title={t('email.signupTitle')}>
        <div className="space-y-3">
          <p className="text-sm text-muted">{t('email.signupHint')}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {SIGNUP_FIELDS.map(([key, label, min, max]) => (
              <NumberInput key={key} label={t(label)} value={form.signup[key]} min={min} max={max} onChange={(value) => patch('signup', { [key]: value })} />
            ))}
          </div>
        </div>
      </Card>

      <Card title={t('email.alertsTitle')}>
        <div className="space-y-3">
          <Select
            label={t('email.checkoutStarted')}
            value={form.ownerNotifications.checkoutStarted}
            onChange={(checkoutStarted) => patch('ownerNotifications', { checkoutStarted })}
            options={[
              { value: 'off', label: t('email.checkoutOff') },
              { value: 'instant', label: t('email.checkoutInstant') },
              { value: 'digest', label: t('email.checkoutDigest') },
            ]}
          />
          <Toggle label={t('email.dailyDigest')} checked={form.ownerNotifications.dailyDigest} onChange={(dailyDigest) => patch('ownerNotifications', { dailyDigest })} />
        </div>
      </Card>

      <EvidenceList t={t} settings={settings} />
      <OwnerRecipientsCard t={t} />
    </div>
  );
}
