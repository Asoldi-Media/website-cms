/** Automations: welcome, win-back, review requests and the abandoned-cart sequence. */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Banner, Button, Card, Input, LockBadge, NumberInput, Page, SaveBar, Select, Skeleton, Toggle, useDirty } from '../../ui/index.js';
import { notify } from '../../ui/toast-bus.js';
import {
  MAX_DELAY_MINUTES,
  automationLock,
  delayMinutesFrom,
  delayParts,
  discountPayload,
  emptyDiscount,
  engineActive,
  stepForm,
  stepProblem,
  stepsPayload,
} from '../shared/email-admin-rules.js';
import './texts.js';

const TEMPLATE_FALLBACK = [
  ['cart-recovery-1', 'automations.tplCart1'],
  ['cart-recovery-2', 'automations.tplCart2'],
  ['cart-recovery-3', 'automations.tplCart3'],
  ['welcome', 'automations.tplWelcome'],
  ['review-request', 'automations.tplReview'],
  ['winback', 'automations.tplWinback'],
];

const ERROR_KEY = { order: 'automations.errorOrder', range: 'automations.errorRange', count: 'automations.errorCount' };

const FEATURE = {
  welcome: 'email.automations.welcome',
  winback: 'email.automations.winback',
  reviewRequest: 'email.automations.reviewRequest',
  recovery: 'email.automations.abandonedCart',
};

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function discountForm(discount) {
  if (!discount?.type) return emptyDiscount();
  return { type: discount.type, value: discount.value ?? 0, validDays: discount.validDays ?? 7 };
}

function formFrom(settings = {}, views = {}) {
  const welcome = views.welcome?.settings || settings.welcome || {};
  const winback = views.winback?.settings || settings.winback || {};
  const review = views.reviewRequest?.settings || settings.reviewRequest || {};
  const recovery = settings.recovery || {};
  const steps = Array.isArray(recovery.steps) && recovery.steps.length ? recovery.steps.slice(0, 3) : [{ delayMinutes: 60 }, { delayMinutes: 1440 }];
  return {
    welcome: { enabled: welcome.enabled === true, discount: discountForm(welcome.discount) },
    winback: {
      enabled: winback.enabled === true,
      afterDays: winback.afterDays ?? 90,
      maxPerDay: winback.maxPerDay ?? 20,
      repeatAfterDays: winback.repeatAfterDays ?? 180,
      discount: discountForm(winback.discount),
    },
    reviewRequest: { enabled: review.enabled !== false, googleReviewUrl: review.googleReviewUrl || '' },
    recovery: { enabled: recovery.enabled !== false, steps: steps.map(stepForm) },
  };
}

function pausedLine(t, reason) {
  const key = `automations.paused.${reason || 'other'}`;
  const text = t(key);
  return text === key ? t('automations.paused.other') : text;
}

function lockLabel(t, lang, node) {
  if (node?.state === 'notEntitled' || node?.lock === 'plan') return t('locked.notEntitled');
  if (node?.state === 'locked' || node?.lock) return lang === 'nb' && node.lockText ? node.lockText : t('locked.agency');
  return t('automations.locked');
}

function templateOptions(t, templates, current) {
  const rows = (Array.isArray(templates) ? templates : [])
    .filter((row) => row && row.id)
    .map((row) => ({ value: String(row.id), label: String(row.name || row.id) }));
  const have = new Set(rows.map((row) => row.value));
  for (const [id, key] of TEMPLATE_FALLBACK) {
    if (!have.has(id)) rows.push({ value: id, label: t(key) });
  }
  if (current && !rows.some((row) => row.value === current)) rows.push({ value: current, label: current });
  return rows;
}

function addStep(steps) {
  const last = steps[steps.length - 1];
  const lastMin = delayMinutesFrom(last?.amount, last?.unit) || 60;
  const next = Math.min(MAX_DELAY_MINUTES, lastMin + 1440);
  if (next <= lastMin) return steps;
  const parts = delayParts(next);
  return [...steps, { amount: parts.amount, unit: parts.unit, template: `cart-recovery-${steps.length + 1}`, discount: emptyDiscount() }];
}

function DiscountFields({ t, step, discount, disabled, onChange }) {
  const type = discount?.type || 'none';
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Select
        label={t('automations.discount', { step })}
        value={type}
        disabled={disabled}
        onChange={(value) => onChange({ ...discount, type: value })}
        options={[
          { value: 'none', label: t('automations.discountNone') },
          { value: 'percent', label: t('automations.discountPercent') },
          { value: 'amount', label: t('automations.discountAmount') },
          { value: 'free_shipping', label: t('automations.discountShipping') },
        ]}
      />
      {type === 'percent' || type === 'amount' ? (
        <NumberInput
          label={t('automations.discountValue', { step })}
          value={discount.value === '' || discount.value == null ? null : Number(discount.value)}
          disabled={disabled}
          min={0}
          suffix={type === 'percent' ? '%' : undefined}
          onChange={(value) => onChange({ ...discount, value })}
        />
      ) : null}
      {type !== 'none' ? (
        <NumberInput
          label={t('automations.discountDays', { step })}
          value={discount.validDays == null ? null : Number(discount.validDays)}
          disabled={disabled}
          min={1}
          max={30}
          onChange={(value) => onChange({ ...discount, validDays: value })}
        />
      ) : null}
    </div>
  );
}

function Counts({ t, counts }) {
  if (!counts) return null;
  return <p className="text-xs text-muted">{t('automations.counts', counts)}</p>;
}

/**
 * #/marketing/automations
 * @param {object} props
 * @param {string} props.title
 * @param {boolean} [props.isOwner]
 */
export function AutomationsPanel({ title, isOwner = false }) {
  const { t, lang } = useT();
  const [status, setStatus] = useState(null);
  const [nodes, setNodes] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [counts, setCounts] = useState({});
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState('');
  const [testTo, setTestTo] = useState('');
  const dirty = useDirty(saved, form);
  const active = engineActive(status?.mode);
  const problem = form ? stepProblem(form.recovery.steps) : null;
  const showProblem = Boolean(tried && problem);

  useEffect(() => {
    let live = true;
    if (!isOwner) return undefined;
    (async () => {
      const emailStatus = await api.get('/email/status', { quiet: true }).catch(() => ({ mode: 'legacy', reason: '' }));
      const settings = await api.get('/email/settings', { quiet: true });
      const on = engineActive(emailStatus?.mode);
      const views = {};
      if (on) {
        for (const key of ['welcome', 'winback', 'reviewRequest']) {
          views[key] = await api.get(`/email/automations/${key}`, { quiet: true }).catch((error) => (error?.code === 'disabled' ? null : Promise.reject(error)));
        }
      }
      const features = await api.get('/features', { quiet: true }).catch(() => null);
      const listed = await api.get('/email-templates', { quiet: true }).catch(() => null);
      if (!live) return;
      const built = formFrom(settings, views);
      setStatus(emailStatus || { mode: 'legacy', reason: '' });
      setNodes(Array.isArray(features?.nodes) ? features.nodes : []);
      setTemplates(Array.isArray(listed?.templates) ? listed.templates : []);
      setCounts({
        welcome: views.welcome?.counts || null,
        winback: views.winback?.counts || null,
        reviewRequest: views.reviewRequest?.counts || null,
      });
      setSaved(built);
      setForm(structuredClone(built));
    })().catch((error) => {
      if (live) setLoadError(error instanceof ApiError ? error.message : t('automations.engineOffText'));
    });
    return () => { live = false; };
  }, [isOwner, t]);

  const patch = (key, next) => setForm((current) => (current ? { ...current, [key]: { ...current[key], ...next } } : current));

  const save = async () => {
    if (!form || !isOwner) return;
    setTried(true);
    setSaveError('');
    if (stepProblem(form.recovery.steps)) return;
    setSaving(true);
    try {
      if (active) {
        if (!same(form.welcome, saved.welcome)) {
          await api.put('/email/automations/welcome', { enabled: form.welcome.enabled, discount: discountPayload(form.welcome.discount) }, { quiet: true });
        }
        if (!same(form.winback, saved.winback)) {
          await api.put('/email/automations/winback', {
            enabled: form.winback.enabled,
            afterDays: Math.round(Number(form.winback.afterDays)),
            maxPerDay: Math.round(Number(form.winback.maxPerDay)),
            repeatAfterDays: Math.round(Number(form.winback.repeatAfterDays)),
            discount: discountPayload(form.winback.discount),
          }, { quiet: true });
        }
        if (!same(form.reviewRequest, saved.reviewRequest)) {
          await api.put('/email/automations/reviewRequest', {
            enabled: form.reviewRequest.enabled,
            googleReviewUrl: String(form.reviewRequest.googleReviewUrl || '').trim(),
          }, { quiet: true });
        }
      }
      if (!same(form.recovery, saved.recovery)) {
        await api.put('/email/settings', {
          recovery: { enabled: form.recovery.enabled === true, steps: stepsPayload(form.recovery.steps) },
        }, { quiet: true });
      }
      const frozen = structuredClone(form);
      setSaved(frozen);
      setForm(structuredClone(frozen));
      setTried(false);
      notify({ tone: 'success', message: t('automations.saved') });
    }
    catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      setSaveError(code === 'invalid_steps' ? t('automations.errorOrder') : (error?.message || t('automations.errorCount')));
    }
    finally {
      setSaving(false);
    }
  };

  const sendTest = async (automation, templateId) => {
    setTesting(automation);
    try {
      const body = { automation };
      const to = testTo.trim();
      if (to) body.to = to;
      if (templateId) body.templateId = templateId;
      await api.post('/email/test-send', body, { quiet: true });
      notify({ tone: 'success', message: t('automations.testSent') });
    }
    catch (error) {
      notify({ tone: 'danger', message: error?.message || t('automations.errorCount') });
    }
    finally {
      setTesting('');
    }
  };

  const cardLock = (id) => automationLock(nodes, FEATURE[id]);
  const editable = (id) => isOwner && active && !cardLock(id).locked;

  const header = (id) => {
    const lock = cardLock(id);
    return (
      <div className="flex flex-wrap items-center gap-2">
        <a href="#/marketing/email/templates" className="text-sm font-medium text-accent-text underline underline-offset-2">{t('automations.editTemplate')}</a>
        {editable(id) ? (
          <Button size="sm" loading={testing === id} onClick={() => sendTest(id, id === 'recovery' ? form.recovery.steps[0]?.template : '')}>{t('automations.sendTest')}</Button>
        ) : null}
        {lock.locked ? <LockBadge text={lockLabel(t, lang, lock.node)} /> : null}
      </div>
    );
  };

  return (
    <Page title={title} subtitle={t('automations.intro')}>
      {isOwner && form ? (
        <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => { setForm(structuredClone(saved)); setTried(false); setSaveError(''); }} />
      ) : null}
      {!isOwner ? <Banner tone="info" title={t('automations.staffOnly')} /> : null}
      {loadError ? <Banner tone="danger" title={t('automations.engineOffTitle')}>{loadError}</Banner> : null}
      {isOwner && status && !active ? (
        <Banner tone="warning" title={t('automations.engineOffTitle')}>{t('automations.engineOffText')}</Banner>
      ) : null}
      {active && status?.mode === 'paused' ? (
        <Banner tone="warning" title={t('automations.pausedTitle')}>{pausedLine(t, status.reason)}</Banner>
      ) : null}
      {saveError ? <p role="alert" className="text-sm text-danger-text">{saveError}</p> : null}
      {isOwner && !form && !loadError ? <Skeleton lines={6} /> : null}
      {form ? (
        <div className="space-y-4">
          {isOwner && active ? (
            <Input label={t('automations.testTo')} hint={t('automations.testHint')} type="email" value={testTo} onChange={setTestTo} autoComplete="email" />
          ) : null}

          <Card title={t('automations.welcomeTitle')} actions={header('welcome')}>
            <div className="space-y-3">
              <p className="text-sm text-muted">{t('automations.welcomeHint')}</p>
              <Counts t={t} counts={counts.welcome} />
              <Toggle label={t('automations.enabled')} checked={form.welcome.enabled} disabled={!editable('welcome')} onChange={(enabled) => patch('welcome', { enabled })} />
              <DiscountFields t={t} step={1} discount={form.welcome.discount} disabled={!editable('welcome')} onChange={(discount) => patch('welcome', { discount })} />
            </div>
          </Card>

          <Card title={t('automations.winbackTitle')} actions={header('winback')}>
            <div className="space-y-3">
              <p className="text-sm text-muted">{t('automations.winbackHint')}</p>
              <Counts t={t} counts={counts.winback} />
              <Toggle label={t('automations.enabled')} checked={form.winback.enabled} disabled={!editable('winback')} onChange={(enabled) => patch('winback', { enabled })} />
              <div className="grid gap-3 sm:grid-cols-3">
                <NumberInput label={t('automations.afterDays')} value={form.winback.afterDays} disabled={!editable('winback')} min={14} max={730} onChange={(afterDays) => patch('winback', { afterDays })} />
                <NumberInput label={t('automations.maxPerDay')} value={form.winback.maxPerDay} disabled={!editable('winback')} min={1} max={500} onChange={(maxPerDay) => patch('winback', { maxPerDay })} />
                <NumberInput label={t('automations.repeatAfterDays')} value={form.winback.repeatAfterDays} disabled={!editable('winback')} min={30} max={730} onChange={(repeatAfterDays) => patch('winback', { repeatAfterDays })} />
              </div>
              <DiscountFields t={t} step={1} discount={form.winback.discount} disabled={!editable('winback')} onChange={(discount) => patch('winback', { discount })} />
            </div>
          </Card>

          <Card title={t('automations.reviewTitle')} actions={header('reviewRequest')}>
            <div className="space-y-3">
              <p className="text-sm text-muted">{t('automations.reviewHint')}</p>
              <Counts t={t} counts={counts.reviewRequest} />
              <Toggle label={t('automations.enabled')} checked={form.reviewRequest.enabled} disabled={!editable('reviewRequest')} onChange={(enabled) => patch('reviewRequest', { enabled })} />
              <Input
                label={t('automations.googleUrl')}
                hint={t('automations.googleHint')}
                type="url"
                value={form.reviewRequest.googleReviewUrl}
                disabled={!editable('reviewRequest')}
                onChange={(googleReviewUrl) => patch('reviewRequest', { googleReviewUrl })}
              />
            </div>
          </Card>

          <Card title={t('automations.recoveryTitle')} actions={header('recovery')}>
            <div className="space-y-4">
              <p className="text-sm text-muted">{t('automations.recoveryHint')}</p>
              <Toggle label={t('automations.enabled')} checked={form.recovery.enabled} disabled={!isOwner || cardLock('recovery').locked} onChange={(enabled) => patch('recovery', { enabled })} />
              {form.recovery.steps.map((step, index) => {
                const n = index + 1;
                const delayError = showProblem && problem?.index === index ? t(ERROR_KEY[problem.code]) : undefined;
                return (
                  <div key={n} className="space-y-3 border-t border-subtle pt-3">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <NumberInput
                        label={t('automations.delay', { step: n })}
                        value={step.amount == null ? null : Number(step.amount)}
                        disabled={!isOwner || cardLock('recovery').locked}
                        min={0}
                        error={delayError}
                        onChange={(amount) => patch('recovery', { steps: form.recovery.steps.map((item, at) => (at === index ? { ...item, amount } : item)) })}
                      />
                      <Select
                        label={t('automations.unit', { step: n })}
                        value={step.unit}
                        disabled={!isOwner || cardLock('recovery').locked}
                        onChange={(unit) => patch('recovery', { steps: form.recovery.steps.map((item, at) => (at === index ? { ...item, unit } : item)) })}
                        options={[
                          { value: 'minutes', label: t('automations.unitMinutes') },
                          { value: 'hours', label: t('automations.unitHours') },
                          { value: 'days', label: t('automations.unitDays') },
                        ]}
                      />
                      <Select
                        label={t('automations.template', { step: n })}
                        value={step.template}
                        disabled={!isOwner || cardLock('recovery').locked}
                        onChange={(template) => patch('recovery', { steps: form.recovery.steps.map((item, at) => (at === index ? { ...item, template } : item)) })}
                        options={templateOptions(t, templates, step.template)}
                      />
                    </div>
                    <DiscountFields
                      t={t}
                      step={n}
                      discount={step.discount}
                      disabled={!isOwner || cardLock('recovery').locked}
                      onChange={(discount) => patch('recovery', { steps: form.recovery.steps.map((item, at) => (at === index ? { ...item, discount } : item)) })}
                    />
                    {form.recovery.steps.length > 1 ? (
                      <Button size="sm" variant="plain" disabled={!isOwner || cardLock('recovery').locked} onClick={() => patch('recovery', { steps: form.recovery.steps.filter((_, at) => at !== index) })}>{t('automations.removeStep', { step: n })}</Button>
                    ) : null}
                  </div>
                );
              })}
              {showProblem && problem?.index == null ? <p role="alert" className="text-sm text-danger-text">{t(ERROR_KEY[problem.code])}</p> : null}
              {form.recovery.steps.length < 3 ? (
                <Button size="sm" disabled={!isOwner || cardLock('recovery').locked} onClick={() => patch('recovery', { steps: addStep(form.recovery.steps) })}>{t('automations.addStep')}</Button>
              ) : null}
            </div>
          </Card>
        </div>
      ) : null}
    </Page>
  );
}
