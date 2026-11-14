/**
 * Reviews desk: every review, the ones waiting, the Google link, and the ones the writer
 * allowed to be used as a reference. Featuring hands the text to a hook when one is registered.
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Badge } from '../../ui/Badge.jsx';
import { Button } from '../../ui/Button.jsx';
import { Select, Textarea } from '../../ui/Field.jsx';
import { Card } from '../../ui/Layout.jsx';
import { Tabs } from '../../ui/Tabs.jsx';
import './texts.js';

const REASONS = [
  ['spam', 'reviewsPage.reasonSpam'],
  ['unlawful', 'reviewsPage.reasonUnlawful'],
  ['personal-data', 'reviewsPage.reasonPersonalData'],
  ['not-about-business', 'reviewsPage.reasonNotAboutBusiness'],
];

const STATUS_KEY = {
  pending: 'reviewsPage.pending',
  approved: 'reviewsPage.approved',
  rejected: 'reviewsPage.rejected',
};

/** True when the writer did not allow this review to be used as a reference. */
export function featureReferenceDisabled(review) {
  return review?.publishAsReference !== true || review?.status !== 'approved' || review?.featured === true;
}

/** "Fremhev som referanse". Disabled until the writer ticked the box on the way in. */
export function ReferenceButton({ review, onFeature, label }) {
  const disabled = featureReferenceDisabled(review);
  return (
    <Button type="button" variant="secondary" disabled={disabled} data-feature-reference={disabled ? 'off' : 'on'} onClick={() => onFeature?.(review)}>
      {label}
    </Button>
  );
}

function shown(rows, tab) {
  if (tab === 'pending') return rows.filter((row) => row.status === 'pending');
  if (tab === 'references') return rows.filter((row) => row.publishAsReference === true);
  if (tab === 'google') return rows.filter((row) => row.source === 'google' || row.via === 'google');
  return rows;
}

function ReviewCard({ row, onSave }) {
  const { t } = useT();
  const [reason, setReason] = useState('');
  const [reply, setReply] = useState(row.reply || '');
  const [busy, setBusy] = useState(false);
  const run = async (body) => {
    setBusy(true);
    try {
      await onSave(row, body);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={row.name || row.id} actions={<Badge tone={row.status === 'approved' ? 'success' : row.status === 'rejected' ? 'danger' : 'warning'}>{t(STATUS_KEY[row.status] || 'reviewsPage.pending')}</Badge>}>
      <p className="text-sm text-fg">{row.text}</p>
      <p className="mt-1 text-xs text-muted">
        {row.scope === 'business' ? t('reviewsPage.business') : t('reviewsPage.product')}
        {row.rating ? ` · ${row.rating}` : ''}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {row.verified ? <Badge tone="info">{t('reviewsPage.verified')}</Badge> : null}
        {row.featured ? <Badge tone="accent">{t('reviewsPage.featured')}</Badge> : null}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || row.status === 'approved'} onClick={() => run({ status: 'approved' })}>{t('reviewsPage.approve')}</Button>
        <ReferenceButton review={row} label={t('reviewsPage.feature')} onFeature={() => run({ featured: true })} />
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
        <Select
          label={t('reviewsPage.reason')}
          value={reason}
          onChange={setReason}
          placeholder={t('reviewsPage.reasonPlaceholder')}
          options={REASONS.map(([value, key]) => ({ value, label: t(key) }))}
        />
        <Button variant="danger-soft" disabled={busy || !reason} onClick={() => run({ status: 'rejected', rejectReason: reason })}>{t('reviewsPage.reject')}</Button>
      </div>
      <div className="mt-3 space-y-2">
        <Textarea label={t('reviewsPage.reply')} value={reply} onChange={setReply} rows={2} />
        <Button disabled={busy} onClick={() => run({ reply })}>{t('reviewsPage.saveReply')}</Button>
      </div>
    </Card>
  );
}

/** The four tabs and the actions on each review. */
export function ReviewsPage({ tab = 'all', onTab }) {
  const { t } = useT();
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [googleUrl, setGoogleUrl] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let gone = false;
    api.get('/shop/admin/reviews', { quiet: true }).then((data) => {
      if (!gone) setRows(Array.isArray(data) ? data : []);
    }).catch(() => {
      if (!gone) setError(t('reviewsPage.loadFailed'));
    });
    return () => { gone = true; };
  }, [tick, t]);
  useEffect(() => {
    if (tab !== 'google') return undefined;
    let gone = false;
    api.get('/reviews?source=google', { quiet: true }).then((data) => {
      if (!gone) setGoogleUrl(data?.aggregate?.google?.url || '');
    }).catch(() => {});
    return () => { gone = true; };
  }, [tab]);
  const save = async (row, body) => {
    await api.put(`/shop/admin/reviews/${encodeURIComponent(row.id)}`, body, { quiet: true });
    setTick((n) => n + 1);
  };
  const list = shown(rows, tab);
  const tabs = [
    { id: 'all', label: t('reviewsPage.tabAll') },
    { id: 'pending', label: t('reviewsPage.tabPending') },
    { id: 'google', label: t('reviewsPage.tabGoogle') },
    { id: 'references', label: t('reviewsPage.tabReferences') },
  ];
  return (
    <div className="space-y-4">
      <Tabs tabs={tabs} value={tab} onChange={(id) => onTab?.(id)} label={t('reviewsPage.tabs')} />
      {error ? <p className="text-sm text-danger-text">{error}</p> : null}
      {tab === 'google' ? (
        googleUrl
          ? <p><a className="text-sm text-accent" href={googleUrl}>{t('reviewsPage.googleLink')}</a></p>
          : <p className="text-sm text-muted">{t('reviewsPage.googleEmpty')}</p>
      ) : null}
      {list.length ? list.map((row) => <ReviewCard key={row.id} row={row} onSave={save} />) : <p className="text-sm text-muted">{t('reviewsPage.empty')}</p>}
    </div>
  );
}
