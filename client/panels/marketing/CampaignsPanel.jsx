/** Campaigns: a list, then Mal, Mottakere, Test, Send nå/Planlegg and Resultater. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Banner, Button, Card, Checkbox, EmptyState, Input, Page, SaveBar, Select, Skeleton, StatusBadge, Textarea, useConfirm, useDirty } from '../../ui/index.js';
import { isDirty } from '../../ui/dirty.js';
import './texts.js';

const STEPS = ['mail', 'audience', 'test', 'send', 'results'];
const STEP_KEY = {
  mail: 'campaigns.step.mail',
  audience: 'campaigns.step.audience',
  test: 'campaigns.step.test',
  send: 'campaigns.step.send',
  results: 'campaigns.step.results',
};
const STAT_KEYS = ['sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained', 'unsubscribed', 'failed'];
const COPY_STATUSES = new Set(['sent', 'failed', 'cancelled', 'expired']);
const CLOSED_KEY = {
  sent: 'campaigns.closed.sent',
  failed: 'campaigns.closed.failed',
  cancelled: 'campaigns.closed.cancelled',
  scheduled: 'campaigns.closed.scheduled',
  sending: 'campaigns.closed.sending',
};
const REASON_KEY = {
  free_plan: 'campaigns.reason.free_plan',
  disabled: 'campaigns.reason.disabled',
  paused: 'campaigns.reason.paused',
  hub_paused: 'campaigns.reason.paused',
  hub_unavailable: 'campaigns.reason.unavailable',
  not_provisioned: 'campaigns.reason.unavailable',
};
const EMPTY_MAIL = Object.freeze({ name: '', subject: '', preheader: '', html: '' });
const EMPTY_DRAFT = Object.freeze({
  id: '', listIds: [], status: 'draft', scheduledAt: '', audienceCount: 0, sentCount: 0, skippedCount: 0, refusedCount: 0, expiredCount: 0,
});
const EMPTY_WHEN = Object.freeze({ date: '', time: '' });

function reasonText(t, reason) {
  const key = REASON_KEY[reason];
  return key ? t(key) : t('campaigns.reason.other');
}

/** Relay codes that finish a campaign with nothing sent. The screen shows the sentence, never the code. */
const FAIL_KEY = {
  link_not_allowed: 'campaigns.error.link',
  image_not_allowed: 'campaigns.fail.image',
  sender_identity_missing: 'campaigns.fail.sender',
  bad_recipient: 'campaigns.fail.recipient',
  empty_body: 'campaigns.fail.empty',
  bad_subject: 'campaigns.fail.subject',
  no_consent: 'campaigns.fail.consent',
  too_large: 'campaigns.fail.size',
  quality: 'campaigns.error.quality',
  provider_rejected: 'campaigns.fail.rejected',
};

/** Why open rows are held. A hub code that is not listed still becomes a sentence. */
const PAUSE_KEY = {
  render_failed: 'campaigns.pause.render',
  not_allowed: 'campaigns.reason.other',
  feature_off: 'campaigns.reason.disabled',
  waiting_hub: 'campaigns.pause.waitingHub',
  paused: 'campaigns.reason.paused',
  hub_paused: 'campaigns.reason.paused',
  not_configured: 'campaigns.pause.notConnected',
  unauthorized: 'campaigns.pause.notConnected',
  not_provisioned: 'campaigns.pause.notConnected',
  hub_unavailable: 'campaigns.reason.unavailable',
  hub_unreachable: 'campaigns.reason.unavailable',
  suppressions_unavailable: 'campaigns.reason.unavailable',
  quota_unavailable: 'campaigns.reason.unavailable',
  unavailable: 'campaigns.reason.unavailable',
  provider_unavailable: 'campaigns.reason.unavailable',
  internal: 'campaigns.reason.unavailable',
  not_enabled: 'campaigns.pause.emailOff',
  suspended: 'campaigns.pause.suspended',
  not_entitled: 'campaigns.reason.free_plan',
  dpa_missing: 'campaigns.pause.agreement',
  provider_rejected: 'campaigns.fail.rejected',
  not_started: 'campaigns.pause.notStarted',
};

/** Quality-gate codes from the mail check. The screen shows the sentence, never the English message. */
const QUALITY_KEY = {
  too_large: 'campaigns.quality.tooLarge',
  image_not_absolute: 'campaigns.quality.imageAddress',
  image_host_not_allowed: 'campaigns.quality.imageHost',
  image_alt_missing: 'campaigns.quality.imageAlt',
  link_not_absolute: 'campaigns.quality.linkAddress',
  button_contrast: 'campaigns.quality.contrast',
  unsubscribe_missing: 'campaigns.quality.template',
  sender_block_missing: 'campaigns.quality.template',
  sender_identity_missing: 'campaigns.quality.sender',
  subject_length: 'campaigns.quality.subject',
  text_too_short: 'campaigns.quality.text',
};

function failText(t, code) {
  return t(FAIL_KEY[code] || 'campaigns.fail.other');
}

function pauseText(t, reason) {
  const code = String(reason || '');
  const key = PAUSE_KEY[code] || (code.startsWith('hub_') ? 'campaigns.reason.unavailable' : 'campaigns.pause.other');
  return t(key);
}

function reasonCodes(values) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    const code = String(value ?? '').trim().slice(0, 60);
    if (!code || code.includes('@') || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
    if (out.length >= 10) break;
  }
  return out;
}

function holdOf(paused) {
  if (!paused || typeof paused !== 'object' || !(Number(paused.count) > 0)) return null;
  return { count: Number(paused.count) || 0, reason: String(paused.reason || '') };
}

function HoldLine({ t, paused }) {
  const hold = holdOf(paused);
  if (!hold) return null;
  return (
    <p className="break-words text-sm" data-paused={hold.reason}>
      {t('campaigns.waiting')}
      {' · '}
      {t('campaigns.waitingCount', { count: hold.count })}
      {' · '}
      {pauseText(t, hold.reason)}
    </p>
  );
}

function FailList({ t, status, reasons }) {
  if (status !== 'failed') return null;
  const codes = reasonCodes(reasons);
  if (!codes.length) return null;
  return (
    <ul className="space-y-1">
      {codes.map((code) => <li key={code} className="break-words text-sm" data-fail-reason={code}>{failText(t, code)}</li>)}
    </ul>
  );
}

/** Masked preview rows only. A full address from a bad response is dropped. */
function safeSamples(samples) {
  return (Array.isArray(samples) ? samples : [])
    .map((value) => String(value ?? '').trim())
    .filter((value) => /^\S\*\*\*@\S+$/.test(value))
    .slice(0, 5);
}

/** Wording hits, without an address that a check might have echoed. */
function safeTerms(terms) {
  return (Array.isArray(terms) ? terms : [])
    .map((value) => String(value ?? '').trim().slice(0, 80))
    .filter((value) => value && !value.includes('@'))
    .slice(0, 50);
}

/** `YYYY-MM-DD` plus `HH:mm` as a zone-less clock. The server reads that as Europe/Oslo. */
function scheduleAt(date, time) {
  const day = String(date ?? '').trim();
  const match = /^(\d{2}):(\d{2})/.exec(String(time ?? '').trim());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !match) return '';
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh > 23 || mm > 59) return '';
  return `${day}T${match[1]}:${match[2]}`;
}

/** Today's Oslo wall clock, as `YYYY-MM-DD` and `HH:mm`. */
function osloNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Oslo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${hour}:${get('minute')}` };
}

/** True when the Oslo wall clock is strictly later than now. */
function inTheFuture(date, time, now = new Date()) {
  const stamp = scheduleAt(date, time);
  if (!stamp) return false;
  const current = osloNow(now);
  return stamp > `${current.date}T${current.time}`;
}

function statEntries(stats) {
  if (!stats || typeof stats !== 'object') return [];
  return STAT_KEYS.filter((key) => Number.isFinite(Number(stats[key]))).map((key) => ({ key, value: Number(stats[key]) }));
}

function qualityText(t, errors) {
  const seen = new Set();
  const sentences = [];
  for (const row of Array.isArray(errors) ? errors : []) {
    const key = QUALITY_KEY[String(row?.code || '')] || 'campaigns.error.quality';
    if (seen.has(key)) continue;
    seen.add(key);
    sentences.push(t(key));
  }
  return sentences.join(' ') || t('campaigns.error.quality');
}

function problemText(t, error, where = '') {
  const code = error?.code || '';
  const body = error?.body && typeof error.body === 'object' ? error.body : {};
  if (code === 'campaigns_not_allowed') return reasonText(t, body.reason);
  if (code === 'campaigns_disabled' || code === 'feature_off') return t('campaigns.reason.disabled');
  if (code === 'too_many') return t('campaigns.error.tooMany', { count: Number(body.count) || 0, limit: Number(body.limit) || 0 });
  if (code === 'empty_audience') return t('campaigns.error.empty');
  if (code === 'missing_subject') return t('campaigns.error.subject');
  if (code === 'missing_name') return t('campaigns.error.name');
  if (code === 'missing_lists') return t('campaigns.error.lists');
  if (code === 'bad_time') return t('campaigns.error.time');
  if (code === 'campaign_running') return t('campaigns.error.running');
  if (code === 'link_not_allowed') return t('campaigns.error.link');
  if (code === 'lint_failed') return t('campaigns.error.lint');
  if (code === 'no_origin') return t('campaigns.error.origin');
  if (code === 'bad_recipient') return t('campaigns.error.recipient');
  if (code === 'test_recipient') return t('campaigns.error.testRecipient');
  if (code === 'not_enabled') return t('campaigns.error.notEnabled');
  if (code === 'suspended') return t('campaigns.error.suspended');
  if (code === 'not_entitled') return t('campaigns.error.notEntitled');
  if (code === 'not_draft') return t(where === 'send' ? 'campaigns.error.finished' : 'campaigns.error.notDraft');
  if (code === 'not_found') return t('campaigns.error.notFound');
  if (code === 'paused') return t('campaigns.error.paused');
  if (code === 'legacy') return t('campaigns.error.legacy');
  if (code === 'not_sending') return t('campaigns.error.notSending');
  if (code === 'stale') return t('campaigns.error.stale');
  if (code === 'busy') return t('campaigns.error.busy');
  if (code === 'disabled') return t('automations.engineOffText');
  if (code === 'quality') return qualityText(t, body.errors);
  if (code === 'network') return t('error.network');
  if (code === 'suppressed') return t('campaigns.error.suppressed');
  if (code === 'empty_body') return t('campaigns.error.emptyBody');
  if (code === 'image_not_allowed') return t('campaigns.error.image');
  return t('campaigns.error.generic');
}

function statusMap(t) {
  return {
    draft: { label: t('campaigns.status.draft'), tone: 'neutral' },
    sending: { label: t('campaigns.status.sending'), tone: 'info' },
    scheduled: { label: t('campaigns.status.scheduled'), tone: 'warning' },
    sent: { label: t('campaigns.status.sent'), tone: 'success' },
    failed: { label: t('campaigns.status.failed'), tone: 'danger' },
    expired: { label: t('campaigns.status.expired'), tone: 'warning' },
    cancelled: { label: t('campaigns.status.cancelled'), tone: 'neutral' },
  };
}

function SendForm({ t, status, scheduledAt, when, busy, sendBlocked, future, past, today, onDate, onTime, onSend, onSchedule }) {
  const waited = status === 'expired' && !scheduledAt;
  return (
    <div className="space-y-3">
      {waited ? <p className="text-sm text-muted">{t('campaigns.expiredNow')}</p> : null}
      {status === 'expired' ? <p className="text-sm text-muted">{t('campaigns.expiredHint')}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" loading={busy} disabled={sendBlocked} onClick={onSend}>{t('campaigns.sendNow')}</Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label={t('campaigns.date')} type="date" min={today} value={when.date} disabled={busy} onChange={onDate} />
        <Input label={t('campaigns.time')} hint={t('campaigns.timeHint')} type="time" value={when.time} disabled={busy} onChange={onTime} />
      </div>
      {past ? <p role="alert" className="break-words text-sm text-danger-text">{t('campaigns.error.future')}</p> : null}
      <Button variant="secondary" loading={busy} disabled={sendBlocked || !future} onClick={onSchedule}>{status === 'expired' ? t('campaigns.reschedule') : t('campaigns.schedule')}</Button>
    </div>
  );
}

/**
 * #/marketing/campaigns
 * While campaigns stay off, nothing is sent and the campaign keeps its status. When they are
 * switched on again, a send more than 24 hours past its time expires instead of going out; within
 * those 24 hours it goes out late. Cancel is offered only if this screen was already open when
 * campaigns were switched off; a fresh load with campaigns off shows only the banner.
 * @param {object} props
 * @param {string} props.title
 * @param {boolean} [props.isOwner]
 */
export function CampaignsPanel({ title, isOwner = false }) {
  const { t, fmt } = useT();
  const [confirm, confirmElement] = useConfirm();
  const [ready, setReady] = useState(false);
  const [gate, setGate] = useState('');
  const [loadError, setLoadError] = useState('');
  const [items, setItems] = useState([]);
  const [lists, setLists] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [allowed, setAllowed] = useState(true);
  const [reason, setReason] = useState('');
  const [phase, setPhase] = useState('list');
  const [step, setStep] = useState('mail');
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [mail, setMail] = useState(EMPTY_MAIL);
  const [savedMail, setSavedMail] = useState(EMPTY_MAIL);
  const [preview, setPreview] = useState(null);
  const [testTo, setTestTo] = useState('');
  const [testNote, setTestNote] = useState(false);
  const [when, setWhen] = useState(EMPTY_WHEN);
  const [terms, setTerms] = useState([]);
  const [error, setError] = useState('');
  const [stats, setStats] = useState([]);
  const [busy, setBusy] = useState(false);
  const [featureOff, setFeatureOff] = useState(false);
  const [staff, setStaff] = useState(false);
  const draftRef = useRef(EMPTY_DRAFT);
  const itemsRef = useRef([]);
  const sendLock = useRef(false);
  const mailRef = useRef(EMPTY_MAIL);
  const savedMailRef = useRef(EMPTY_MAIL);
  const testToRef = useRef('');
  const whenRef = useRef(EMPTY_WHEN);
  const previewGen = useRef(0);
  const viewGen = useRef(0);
  const stepHeading = useRef(null);
  const tail = useRef(Promise.resolve());
  draftRef.current = draft;
  itemsRef.current = items;
  const dirty = useDirty(savedMail, mail);

  const noteProblem = (err, { allowStaff = true, where = '' } = {}) => {
    if (err?.code === 'feature_off') {
      setFeatureOff(true);
      setError('');
      const runningNow = [...itemsRef.current, draftRef.current].some((row) => row?.status === 'sending' || row?.status === 'scheduled');
      if (!runningNow) setGate('feature');
      return;
    }
    if (allowStaff && err?.status === 403 && !err.code) {
      setStaff(true);
      setError('');
      return;
    }
    setError(problemText(t, err, where));
  };

  const sendable = draft.status === 'draft' || draft.status === 'expired';
  const at = scheduleAt(when.date, when.time);
  const today = osloNow().date;
  const future = inTheFuture(when.date, when.time);
  const past = Boolean(at) && !future;
  // While campaigns stay off, nothing is sent and the campaign keeps its status. When they are
  // switched on again, a send more than 24 hours past its time expires instead of going out; within
  // those 24 hours it goes out late. Cancel is offered only if this screen was already open; a fresh load shows only the banner.
  const showCancel = draft.status === 'sending' || (draft.status === 'scheduled' && !featureOff);

  const currentView = (gen, id) => gen === viewGen.current && draftRef.current.id === id;

  useLayoutEffect(() => {
    if (phase !== 'wizard') return;
    stepHeading.current?.focus();
  }, [step, phase]);

  useEffect(() => {
    if (!isOwner) return undefined;
    let live = true;
    (async () => {
      try {
        const data = await api.get('/email/campaigns', { quiet: true });
        const [listData, templateData] = await Promise.all([
          api.get('/lists', { quiet: true }).catch(() => []),
          api.get('/email-templates', { quiet: true }).catch(() => null),
        ]);
        if (!live) return;
        setItems(Array.isArray(data?.items) ? data.items : []);
        setAllowed(data?.allowed !== false);
        setReason(String(data?.reason || ''));
        setLists(Array.isArray(listData) ? listData : []);
        setTemplates(Array.isArray(templateData?.templates) ? templateData.templates : []);
        setGate('');
      }
      catch (err) {
        if (!live) return;
        if (err?.code === 'feature_off') {
          setFeatureOff(true);
          setGate('feature');
        }
        else if (err?.status === 403 && !err.code) setStaff(true);
        else if (err?.code === 'disabled' || err?.status === 404) setGate('engine');
        else setLoadError(problemText(t, err));
      }
      finally {
        if (live) setReady(true);
      }
    })();
    return () => { live = false; };
  }, [isOwner, t]);

  useEffect(() => {
    if (phase !== 'wizard' || step !== 'audience' || !draft.id) return undefined;
    let live = true;
    const id = draft.id;
    const gen = ++previewGen.current;
    api.post(`/email/campaigns/${id}/preview`, {}, { quiet: true }).then((view) => {
      if (!live || gen !== previewGen.current || draftRef.current.id !== id) return;
      setPreview({ count: Number(view?.count) || 0, samples: safeSamples(view?.samples) });
    }).catch((err) => { if (live && draftRef.current.id === id) noteProblem(err); });
    return () => { live = false; };
  }, [phase, step, draft.id, t]);

  const updateMail = (patch) => {
    const next = { ...mailRef.current, ...patch };
    mailRef.current = next;
    setMail(next);
  };

  const rememberAllowance = (data) => {
    if (data && data.allowed !== undefined) setAllowed(data.allowed !== false);
    if (data && data.reason !== undefined) setReason(String(data.reason || ''));
  };

  const hydrate = (row, meta) => {
    const nextMail = { name: row?.name || '', subject: row?.subject || '', preheader: row?.preheader || '', html: row?.html || '' };
    mailRef.current = nextMail;
    savedMailRef.current = nextMail;
    setMail(nextMail);
    setSavedMail(nextMail);
    const next = {
      id: row?.id || '',
      listIds: Array.isArray(row?.listIds) ? row.listIds : [],
      status: row?.status || 'draft',
      scheduledAt: row?.scheduledAt || '',
      audienceCount: Number(row?.audienceCount) || 0,
      sentCount: Number(row?.sentCount) || 0,
      skippedCount: Number(row?.skippedCount) || 0,
      refusedCount: Number(row?.refusedCount) || 0,
      expiredCount: Number(row?.expiredCount) || 0,
      failReasons: Array.isArray(row?.failReasons) ? row.failReasons : [],
      paused: holdOf(row?.paused),
    };
    draftRef.current = next;
    setDraft(next);
    rememberAllowance(meta);
  };

  const persistMail = async () => {
    const current = mailRef.current;
    const name = current.name.trim();
    if (!name) {
      setError(t('campaigns.error.name'));
      return false;
    }
    const gen = viewGen.current;
    const id = draftRef.current.id;
    const listIds = draftRef.current.listIds || [];
    setError('');
    try {
      const fields = { name, subject: current.subject, preheader: current.preheader, html: current.html };
      const data = id
        ? await api.put(`/email/campaigns/${id}`, fields, { quiet: true })
        : await api.post('/email/campaigns', { ...fields, listIds }, { quiet: true });
      if (!currentView(gen, id)) return false;
      hydrate(data.campaign, data);
      return true;
    }
    catch (err) {
      if (!currentView(gen, id)) return false;
      noteProblem(err);
      return false;
    }
  };

  const saveMail = async () => {
    setBusy(true);
    try {
      return await persistMail();
    }
    finally {
      setBusy(false);
    }
  };

  const changeWhen = (patch) => {
    const next = { ...whenRef.current, ...patch };
    whenRef.current = next;
    setWhen(next);
    if (inTheFuture(next.date, next.time)) {
      const futureText = t('campaigns.error.future');
      setError((current) => (current === futureText ? '' : current));
    }
  };

  const clearWhen = () => {
    whenRef.current = EMPTY_WHEN;
    setWhen(EMPTY_WHEN);
  };

  const toggleList = (listId, on) => {
    const current = draftRef.current;
    if (!current.id || current.status !== 'draft') return undefined;
    const listIds = on
      ? [...new Set([...current.listIds, listId])].slice(0, 50)
      : current.listIds.filter((id) => id !== listId);
    const next = { ...current, listIds };
    draftRef.current = next;
    setDraft(next);
    const id = current.id;
    const gen = ++previewGen.current;
    const job = tail.current.then(async () => {
      await api.put(`/email/campaigns/${id}`, { listIds }, { quiet: true });
      const view = await api.post(`/email/campaigns/${id}/preview`, {}, { quiet: true });
      if (gen !== previewGen.current || draftRef.current.id !== id) return;
      setPreview({ count: Number(view?.count) || 0, samples: safeSamples(view?.samples) });
    }).catch((err) => { if (draftRef.current.id === id) noteProblem(err); });
    tail.current = job.catch(() => {});
    return job;
  };

  const goNext = async () => {
    if (step === 'mail') {
      if (draftRef.current.status !== 'draft') {
        setError('');
        setStep('audience');
        return;
      }
      if (await saveMail()) setStep('audience');
      return;
    }
    if (step === 'audience') {
      if (!draftRef.current.listIds.length) {
        setError(t('campaigns.error.lists'));
        return;
      }
      setError('');
      setStep('test');
      return;
    }
    if (step === 'test') setStep('send');
  };

  const sendTest = async () => {
    if (busy || sendLock.current) return;
    setBusy(true);
    setError('');
    setTestNote(false);
    const id = draftRef.current.id;
    const gen = viewGen.current;
    try {
      if (draftRef.current.status === 'draft' && isDirty(savedMailRef.current, mailRef.current)) {
        const saved = await persistMail();
        if (!saved || !currentView(gen, id)) return;
      }
      const to = testToRef.current.trim();
      const body = { campaignId: id };
      if (to) body.to = to;
      await api.post('/email/test-send', body, { quiet: true });
      if (!currentView(gen, id)) return;
      setTestNote(true);
    }
    catch (err) {
      if (!currentView(gen, id)) return;
      if (err?.code) noteProblem(err, { allowStaff: false });
      else setError(t('campaigns.error.generic'));
    }
    finally {
      setBusy(false);
    }
  };

  const loadResults = async (id, gen = viewGen.current) => {
    try {
      const data = await api.get(`/email/campaigns/${id}/results`, { quiet: true });
      if (!currentView(gen, id)) return;
      setStats(statEntries(data?.stats));
      if (data?.status) {
        const next = { ...draftRef.current, status: data.status };
        draftRef.current = next;
        setDraft(next);
      }
    }
    catch (err) {
      if (!currentView(gen, id)) return;
      noteProblem(err);
    }
  };

  const reloadCampaign = async (id, gen) => {
    try {
      const data = await api.get(`/email/campaigns/${id}`, { quiet: true });
      if (!currentView(gen, id) || !data?.campaign) return;
      hydrate(data.campaign, data);
      setItems((rows) => rows.map((item) => (item.id === id ? { ...item, status: data.campaign.status } : item)));
    }
    catch {
      /* the refusal is already on screen */
    }
  };

  const submitSend = async (scheduled, { gen, id }) => {
    if (!allowed || featureOff) return;
    const stamp = scheduled ? scheduleAt(whenRef.current.date, whenRef.current.time) : '';
    if (scheduled && (!stamp || !inTheFuture(whenRef.current.date, whenRef.current.time))) {
      setError(t('campaigns.error.future'));
      return;
    }
    setBusy(true);
    setError('');
    setTerms([]);
    try {
      if (draftRef.current.status === 'draft' && isDirty(savedMailRef.current, mailRef.current)) {
        const saved = await persistMail();
        if (!saved || !currentView(gen, id)) return;
      }
      const result = await api.post(`/email/campaigns/${id}/send`, stamp ? { at: stamp } : {}, { quiet: true });
      if (!currentView(gen, id)) return;
      const next = {
        ...draftRef.current,
        status: result?.status || draftRef.current.status,
        scheduledAt: result?.scheduledAt || '',
        audienceCount: Number(result?.count) || draftRef.current.audienceCount,
        expiredCount: 0,
        failReasons: [],
        paused: null,
      };
      draftRef.current = next;
      setDraft(next);
      setStep('results');
      await loadResults(next.id, gen);
    }
    catch (err) {
      if (!currentView(gen, id)) return;
      if (err?.code === 'regulated') {
        const found = safeTerms(err.body?.terms);
        if (found.length) setTerms(found);
        else setError(t('campaigns.regulatedText'));
      }
      else noteProblem(err, { where: 'send' });
      if (err?.code === 'not_draft') await reloadCampaign(id, gen);
    }
    finally {
      setBusy(false);
    }
  };

  const runSend = async (scheduled) => {
    if (sendLock.current || !allowed || featureOff) return;
    const stamp = scheduled ? scheduleAt(whenRef.current.date, whenRef.current.time) : '';
    if (scheduled && (!stamp || !inTheFuture(whenRef.current.date, whenRef.current.time))) {
      setError(t('campaigns.error.future'));
      return;
    }
    sendLock.current = true;
    const gen = viewGen.current;
    const id = draftRef.current.id;
    try {
      if (!scheduled) {
        const ok = await confirm({
          title: t('campaigns.confirmSendTitle'),
          message: t('campaigns.confirmSend'),
          confirmLabel: t('ui.confirm'),
        });
        if (!ok || !currentView(gen, id)) return;
      }
      await submitSend(scheduled, { gen, id });
    }
    finally {
      sendLock.current = false;
    }
  };

  const cancelSend = async (gen, id) => {
    setBusy(true);
    setError('');
    try {
      await api.post(`/email/campaigns/${id}/cancel`, {}, { quiet: true });
      // The list row is keyed by id, so it is updated even when the owner has moved on.
      setItems((rows) => rows.map((row) => (row.id === id ? { ...row, status: 'cancelled', paused: null } : row)));
      if (!currentView(gen, id)) return;
      const next = { ...draftRef.current, status: 'cancelled', paused: null };
      draftRef.current = next;
      setDraft(next);
    }
    catch (err) {
      if (!currentView(gen, id)) return;
      noteProblem(err);
    }
    finally {
      setBusy(false);
    }
  };

  const askCancel = async () => {
    if (sendLock.current) return;
    sendLock.current = true;
    const gen = viewGen.current;
    const id = draftRef.current.id;
    try {
      const ok = await confirm({
        title: t('campaigns.confirmCancelTitle'),
        message: t('campaigns.confirmCancel'),
        confirmLabel: t('ui.confirm'),
        tone: 'danger',
      });
      if (!ok || !currentView(gen, id)) return;
      await cancelSend(gen, id);
    }
    finally {
      sendLock.current = false;
    }
  };

  const showList = async () => {
    viewGen.current += 1;
    previewGen.current += 1;
    setPhase('list');
    setStep('mail');
    setTerms([]);
    setError('');
    setTestNote(false);
    try {
      const data = await api.get('/email/campaigns', { quiet: true });
      setItems(Array.isArray(data?.items) ? data.items : []);
      setFeatureOff(false);
      setGate('');
      rememberAllowance(data);
    }
    catch (err) {
      noteProblem(err);
    }
  };

  const openRow = (row, stepOverride) => {
    const gen = ++viewGen.current;
    previewGen.current += 1;
    setError('');
    setTerms([]);
    setTestNote(false);
    setStats([]);
    setPreview(null);
    clearWhen();
    setPhase('wizard');
    const nextStep = stepOverride || (row.status === 'draft' ? 'mail' : 'results');
    hydrate(row, { allowed, reason });
    setStep(nextStep);
    if (row.status === 'draft') {
      api.get(`/email/campaigns/${row.id}`, { quiet: true }).then((data) => {
        if (!currentView(gen, row.id)) return;
        hydrate(data?.campaign || row, data);
      }).catch((err) => {
        if (!currentView(gen, row.id)) return;
        noteProblem(err);
      });
      return;
    }
    loadResults(row.id, gen);
  };

  const copyCampaign = async (row) => {
    const sourceId = row?.id;
    if (!sourceId || sendLock.current) return;
    sendLock.current = true;
    setBusy(true);
    setError('');
    // A copy answer that arrives after the owner opened another campaign must not take over the screen.
    const gen = viewGen.current;
    const stillHere = () => gen === viewGen.current;
    try {
      const data = await api.post(`/email/campaigns/${sourceId}/copy`, {}, { quiet: true });
      const created = data?.campaign;
      if (!created?.id) {
        if (stillHere()) setError(t('campaigns.error.generic'));
        return;
      }
      setItems((rows) => [...rows.filter((item) => item.id !== created.id), created]);
      if (stillHere()) openRow(created, 'mail');
    }
    catch (err) {
      if (stillHere()) noteProblem(err);
    }
    finally {
      sendLock.current = false;
      setBusy(false);
    }
  };

  const startNew = () => {
    viewGen.current += 1;
    previewGen.current += 1;
    draftRef.current = EMPTY_DRAFT;
    mailRef.current = EMPTY_MAIL;
    savedMailRef.current = EMPTY_MAIL;
    testToRef.current = '';
    whenRef.current = EMPTY_WHEN;
    setDraft(EMPTY_DRAFT);
    setMail(EMPTY_MAIL);
    setSavedMail(EMPTY_MAIL);
    setPreview(null);
    setTerms([]);
    setError('');
    setStats([]);
    setTestTo('');
    setWhen(EMPTY_WHEN);
    setTestNote(false);
    setStep('mail');
    setPhase('wizard');
  };

  if (!isOwner || staff) {
    return <Page title={title}><Banner tone="info" title={t('campaigns.staffOnly')} /></Page>;
  }

  const rows = [...items].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const canAct = allowed && !featureOff && !gate;
  const sendBlocked = !canAct || preview?.count === 0;
  const notices = (
    <>
      {gate === 'engine' ? <Banner tone="warning" title={t('automations.engineOffTitle')}>{t('automations.engineOffText')}</Banner> : null}
      {gate === 'feature' || featureOff ? <Banner tone="warning" title={t('campaigns.refusedTitle')}>{t('campaigns.reason.disabled')}</Banner> : null}
      {loadError ? <Banner tone="danger">{loadError}</Banner> : null}
      {ready && !gate && !allowed ? (
        <div data-reason={reason}>
          <Banner tone="warning" title={t('campaigns.refusedTitle')}>{reasonText(t, reason)}</Banner>
        </div>
      ) : null}
      {terms.length ? (
        <Banner tone="danger" title={t('campaigns.regulatedTitle')}>
          <p>{t('campaigns.regulatedText')}</p>
          <ul className="mt-1 list-disc pl-5">
            {terms.map((term, index) => <li key={`${term}-${index}`} className="break-words">{term}</li>)}
          </ul>
        </Banner>
      ) : null}
      {error ? <p role="alert" className="break-words text-sm text-danger-text">{error}</p> : null}
      {testNote ? <Banner tone="success">{t('automations.testSent')}</Banner> : null}
    </>
  );
  const sendForm = (
    <SendForm
      t={t}
      status={draft.status}
      when={when}
      busy={busy}
      sendBlocked={sendBlocked}
      future={future}
      past={past && error !== t('campaigns.error.future')}
      scheduledAt={draft.scheduledAt}
      today={today}
      onDate={(date) => changeWhen({ date })}
      onTime={(time) => changeWhen({ time })}
      onSend={() => runSend(false)}
      onSchedule={() => runSend(true)}
    />
  );

  return (
    <Page title={title} subtitle={t('campaigns.intro')}>
      <div data-campaigns-panel="" data-allowed={allowed ? 'true' : 'false'} className="min-w-0 space-y-4">
        {!ready ? <Skeleton lines={5} /> : null}
        {ready ? notices : null}
        {ready && !gate && phase === 'list' ? (
          <Card title={t('nav.campaigns')} actions={canAct && rows.length ? <Button variant="primary" onClick={startNew}>{t('campaigns.new')}</Button> : null}>
            {rows.length ? (
              <ul className="divide-y divide-subtle">
                {rows.map((row) => (
                  <li key={row.id} className="flex flex-wrap items-center gap-2 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-words font-medium">{row.name}</p>
                      <p className="text-sm text-muted">{t('campaigns.count', { count: Number(row.audienceCount) || 0 })}</p>
                      <HoldLine t={t} paused={row.paused} />
                      <FailList t={t} status={row.status} reasons={row.failReasons} />
                    </div>
                    <StatusBadge status={row.status} map={statusMap(t)} />
                    {canAct && COPY_STATUSES.has(row.status) ? <Button size="sm" onClick={() => copyCampaign(row)}>{t('campaigns.copy')}</Button> : null}
                    {canAct && row.status === 'expired' ? <Button size="sm" aria-label={t('campaigns.rescheduleName', { name: row.name })} onClick={() => openRow(row, 'send')}>{t('campaigns.reschedule')}</Button> : null}
                    <Button size="sm" aria-label={t('campaigns.openName', { name: row.name })} onClick={() => openRow(row)}>{t('campaigns.open')}</Button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title={t('campaigns.emptyTitle')} text={t('campaigns.emptyText')} action={canAct ? <Button variant="primary" onClick={startNew}>{t('campaigns.new')}</Button> : null} />
            )}
          </Card>
        ) : null}
        {ready && !gate && phase === 'wizard' ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button size="sm" variant="plain" onClick={showList}>{t('campaigns.backToList')}</Button>
            </div>
            <nav aria-label={t('campaigns.steps')} className="flex flex-wrap gap-2">
              {STEPS.map((id) => (
                <Button
                  key={id}
                  size="sm"
                  variant={step === id ? 'primary' : 'secondary'}
                  aria-current={step === id ? 'step' : undefined}
                  disabled={!draft.id && id !== 'mail'}
                  onClick={() => { if (draft.id || id === 'mail') { setError(''); setStep(id); } }}
                >
                  {t(STEP_KEY[id])}
                </Button>
              ))}
            </nav>
            {showCancel ? <Button variant="danger" loading={busy} onClick={askCancel}>{t('campaigns.cancel')}</Button> : null}
            {draft.status === 'draft' && canAct ? (
              <SaveBar
                dirty={dirty}
                saving={busy}
                onSave={saveMail}
                onDiscard={() => {
                  const next = { ...savedMailRef.current };
                  mailRef.current = next;
                  setMail(next);
                  setError('');
                }}
              />
            ) : null}
            {step === 'mail' ? (
              <Card title={t('campaigns.step.mail')} titleRef={stepHeading}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input label={t('campaigns.name')} value={mail.name} required disabled={draft.status !== 'draft' || busy || !canAct} onChange={(name) => updateMail({ name })} />
                  <Select
                    label={t('campaigns.template')}
                    value=""
                    disabled={draft.status !== 'draft' || busy || !canAct}
                    placeholder={t('campaigns.templateNone')}
                    options={templates.map((row) => ({ value: row.id, label: row.name || row.id }))}
                    onChange={(id) => {
                      const picked = templates.find((row) => row.id === id);
                      if (!picked) return;
                      updateMail({ subject: picked.subject || '', preheader: picked.preheader || '', html: picked.html || '' });
                    }}
                  />
                  <Input label={t('campaigns.subject')} value={mail.subject} disabled={draft.status !== 'draft' || busy || !canAct} onChange={(subject) => updateMail({ subject })} />
                  <Input label={t('campaigns.preheader')} value={mail.preheader} disabled={draft.status !== 'draft' || busy || !canAct} onChange={(preheader) => updateMail({ preheader })} />
                  <div className="sm:col-span-2">
                    <Textarea label={t('campaigns.html')} hint={t('campaigns.htmlHint')} rows={8} value={mail.html} disabled={draft.status !== 'draft' || busy || !canAct} onChange={(html) => updateMail({ html })} />
                  </div>
                </div>
              </Card>
            ) : null}
            {step === 'audience' ? (
              <Card title={t('campaigns.step.audience')} titleRef={stepHeading}>
                <div className="space-y-3">
                  {lists.length ? lists.map((list) => (
                    <Checkbox key={list.id} label={list.name || list.id} checked={draft.listIds.includes(list.id)} disabled={draft.status !== 'draft' || busy || !canAct} onChange={(on) => toggleList(list.id, on)} />
                  )) : <p className="text-sm text-muted">{t('campaigns.noLists')}</p>}
                  {preview ? (
                    <div>
                      <p data-audience-count={String(preview.count)} aria-live="polite" className="text-sm font-medium">{t('campaigns.count', { count: preview.count })}</p>
                      {preview.samples.length ? (
                        <div className="mt-2">
                          <p className="text-xs text-muted">{t('campaigns.samples')}</p>
                          <ul className="mt-1 space-y-1">
                            {preview.samples.map((sample) => <li key={sample} className="break-all text-sm">{sample}</li>)}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </Card>
            ) : null}
            {step === 'test' ? (
              <Card title={t('campaigns.step.test')} titleRef={stepHeading}>
                <div className="space-y-3">
                  <Input label={t('automations.testTo')} hint={t('automations.testHint')} type="email" autoComplete="email" value={testTo} disabled={busy} onChange={(value) => { testToRef.current = value; setTestTo(value); }} />
                  {canAct ? <Button variant="primary" loading={busy} disabled={!draft.id} onClick={sendTest}>{t('automations.sendTest')}</Button> : null}
                </div>
              </Card>
            ) : null}
            {step === 'send' && canAct ? (
              <Card title={t('campaigns.step.send')} titleRef={stepHeading}>
                <div className="space-y-3">
                  {sendable ? sendForm : (CLOSED_KEY[draft.status] ? <p className="text-sm text-muted">{t(CLOSED_KEY[draft.status])}</p> : null)}
                  {COPY_STATUSES.has(draft.status) ? <Button onClick={() => copyCampaign(draft)}>{t('campaigns.copy')}</Button> : null}
                </div>
              </Card>
            ) : null}
            {step === 'results' ? (
              <Card title={t('campaigns.step.results')} titleRef={stepHeading}>
                <div className="space-y-3">
                  <StatusBadge status={draft.status} map={statusMap(t)} />
                  <HoldLine t={t} paused={draft.paused} />
                  <FailList t={t} status={draft.status} reasons={draft.failReasons} />
                  {draft.scheduledAt && draft.status !== 'expired' ? <p className="break-words text-sm text-muted">{fmt.dateTime(draft.scheduledAt)}</p> : null}
                  {Number(draft.expiredCount) > 0 ? <p className="text-sm">{t('campaigns.expiredCount', { count: Number(draft.expiredCount) })}</p> : null}
                  {canAct && COPY_STATUSES.has(draft.status) ? <Button onClick={() => copyCampaign(draft)}>{t('campaigns.copy')}</Button> : null}
                  {draft.status === 'expired' && canAct ? sendForm : null}
                  {stats.length ? (
                    <dl className="grid grid-cols-2 gap-3">
                      {stats.map((row) => (
                        <div key={row.key} className="min-w-0">
                          <dt className="text-xs text-muted">{t(`campaigns.stat.${row.key}`)}</dt>
                          <dd className="text-lg font-semibold">{fmt.number(row.value)}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : <p className="text-sm text-muted">{t('campaigns.noStats')}</p>}
                </div>
              </Card>
            ) : null}
            {canAct && (step === 'mail' || step === 'audience' || step === 'test') ? (
              <div className="flex flex-wrap gap-2">
                {step !== 'mail' ? <Button disabled={busy} onClick={() => setStep(STEPS[STEPS.indexOf(step) - 1])}>{t('campaigns.prev')}</Button> : null}
                <Button variant="primary" loading={busy} onClick={goNext}>{t('campaigns.next')}</Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {confirmElement}
      </div>
    </Page>
  );
}
