/** Gift cards: list, issue, balance change with a reason, and resend. */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Badge, Banner, Button, Card, DataTable, EmptyState, Input, Modal, Page, SaveBar, Textarea, useConfirm as useAsk, useDirty, useToast } from '../../ui/index.js';
import { adjustmentPayload, adjustmentProblem, canIssue, emptyIssue, filterGiftcards, issuePayload } from './giftcard-form.js';
import './texts.js';

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * #/marketing/giftcards. Staff can read the list. Only the owner can issue, adjust or resend.
 * @param {object} props
 * @param {string} props.title
 * @param {boolean} [props.isOwner]
 */
export function GiftcardsPage({ title, isOwner = false }) {
  const { t, fmt } = useT();
  const toast = useToast();
  const [ask, askElement] = useAsk();
  const blankIssue = useMemo(() => emptyIssue(), []);
  const blankAdjust = useMemo(() => ({ amount: '', reason: '' }), []);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [query, setQuery] = useState('');
  const [issue, setIssue] = useState(blankIssue);
  const [issueInitial, setIssueInitial] = useState(blankIssue);
  const [issueError, setIssueError] = useState('');
  const [adjustCard, setAdjustCard] = useState(null);
  const [adjust, setAdjust] = useState(blankAdjust);
  const [adjustError, setAdjustError] = useState({ amount: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const issueDirty = useDirty(issueInitial, issue);
  const adjustDirty = useDirty(blankAdjust, adjustCard ? adjust : blankAdjust);

  useEffect(() => {
    let live = true;
    setError('');
    api.get('/shop/admin/giftcards', { quiet: true }).then((body) => {
      if (!live) return;
      if (!Array.isArray(body)) {
        setRows([]);
        setError(t('giftcardPage.loadFailed'));
        return;
      }
      setRows(body);
    }).catch((err) => {
      if (!live) return;
      setRows([]);
      setError(err?.message || t('giftcardPage.loadFailed'));
    });
    return () => { live = false; };
  }, [tick, t]);

  const list = Array.isArray(rows) ? rows : [];
  const shown = filterGiftcards(list, query);
  const state = error ? 'error' : rows === null ? 'loading' : list.length ? 'list' : 'empty';

  function setIssueField(key, value) {
    setIssueError('');
    setIssue((form) => ({ ...form, [key]: value }));
  }

  async function issueCard() {
    if (!isOwner || busy) return;
    if (!canIssue(issue)) {
      setIssueError(t('giftcardPage.amountRequired'));
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const card = await api.post('/shop/admin/giftcards', issuePayload(issue), { quiet: true });
      const next = emptyIssue();
      setIssue(next);
      setIssueInitial(copy(next));
      const text = t('giftcardPage.issued', { code: card?.code || '' });
      setNotice({ tone: 'success', text });
      toast.show({ tone: 'success', message: text });
      setTick((n) => n + 1);
    } catch (err) {
      setNotice({ tone: 'danger', text: err?.message || t('giftcardPage.saveFailed') });
    } finally {
      setBusy(false);
    }
  }

  function openAdjust(card) {
    setAdjust(copy(blankAdjust));
    setAdjustError({ amount: '', reason: '' });
    setAdjustCard(card);
  }

  async function closeAdjust() {
    if (adjustDirty) {
      const ok = await ask({
        title: t('giftcardPage.leaveTitle'),
        message: t('giftcardPage.leaveText'),
        confirmLabel: t('giftcardPage.leaveConfirm'),
        tone: 'danger',
      });
      if (!ok) return;
    }
    setAdjustCard(null);
  }

  async function saveAdjust() {
    if (!adjustCard || !isOwner || busy) return;
    const problem = adjustmentProblem(adjust.amount, adjust.reason);
    if (problem.amount || problem.reason) {
      setAdjustError({
        amount: problem.amount ? t('giftcardPage.amountInvalid') : '',
        reason: problem.reason ? t('giftcardPage.reasonRequired') : '',
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api.put(`/shop/admin/giftcards/${adjustCard.id}`, adjustmentPayload(adjust.amount, adjust.reason), { quiet: true });
      setAdjustCard(null);
      setAdjust(copy(blankAdjust));
      setTick((n) => n + 1);
    } catch (err) {
      setNotice({ tone: 'danger', text: err?.message || t('giftcardPage.saveFailed') });
    } finally {
      setBusy(false);
    }
  }

  async function toggle(card) {
    if (!isOwner) return;
    setNotice(null);
    try {
      await api.put(`/shop/admin/giftcards/${card.id}`, { active: !card.active }, { quiet: true });
      setTick((n) => n + 1);
    } catch (err) {
      setNotice({ tone: 'danger', text: err?.message || t('giftcardPage.saveFailed') });
    }
  }

  async function resend(card) {
    if (!isOwner) return;
    const ok = await ask({
      title: t('giftcardPage.resendTitle'),
      message: t('giftcardPage.resendText', { email: card.recipientEmail || '' }),
      confirmLabel: t('giftcardPage.resend'),
    });
    if (!ok) return;
    setNotice(null);
    try {
      await api.post(`/shop/admin/giftcards/${card.id}/resend`, {}, { quiet: true });
      const text = t('giftcardPage.resent');
      setNotice({ tone: 'success', text });
      toast.show({ tone: 'success', message: text });
    } catch (err) {
      setNotice({ tone: 'danger', text: err?.message || t('giftcardPage.saveFailed') });
    }
  }

  const columns = [
    { key: 'code', label: t('giftcardPage.colCode'), primary: true, render: (row) => <span className="break-all font-mono">{row.code || '–'}</span> },
    {
      key: 'who',
      label: t('giftcardPage.colWho'),
      render: (row) => (
        <span className="break-words">
          {row.recipientName || '–'}
          {row.recipientEmail ? <span className="text-muted">{` · ${row.recipientEmail}`}</span> : null}
        </span>
      ),
    },
    {
      key: 'source',
      label: t('giftcardPage.colSource'),
      hideOnMobile: true,
      render: (row) => (row.orderNumber ? t('giftcardPage.fromOrder', { number: row.orderNumber }) : t('giftcardPage.manual')),
    },
    {
      key: 'balance',
      label: t('giftcardPage.colBalance'),
      render: (row) => t('giftcardPage.balanceOf', { balance: fmt.money(row.balanceMinor, row.currency), initial: fmt.money(row.initialMinor, row.currency) }),
    },
    { key: 'expires', label: t('giftcardPage.colExpires'), hideOnMobile: true, render: (row) => (row.expiresAt ? fmt.date(row.expiresAt) : '–') },
    {
      key: 'status',
      label: t('giftcardPage.colStatus'),
      render: (row) => <Badge tone={row.active ? 'success' : 'neutral'}>{row.active ? t('giftcardPage.active') : t('giftcardPage.blocked')}</Badge>,
    },
    {
      key: 'actions',
      label: t('giftcardPage.colActions'),
      render: (row) => (isOwner ? (
        <div data-id={row.id} className="flex max-w-full flex-wrap gap-1">
          <Button size="sm" data-action="adjust" onClick={() => openAdjust(row)}>{t('giftcardPage.adjust')}</Button>
          <Button size="sm" data-action="toggle" onClick={() => { void toggle(row); }}>{row.active ? t('giftcardPage.block') : t('giftcardPage.unblock')}</Button>
          {row.recipientEmail ? <Button size="sm" data-action="resend" onClick={() => { void resend(row); }}>{t('giftcardPage.resend')}</Button> : null}
        </div>
      ) : null),
    },
  ];

  return (
    <Page title={title}>
      <div data-marketing="giftcards" data-state={state} className="min-w-0 max-w-full space-y-4">
        {askElement}
        {isOwner ? null : <Banner tone="warning">{t('giftcardPage.ownerOnly')}</Banner>}
        {notice ? <Banner tone={notice.tone}>{notice.text}</Banner> : null}
        {error ? <Banner tone="danger">{error}</Banner> : null}
        {isOwner ? (
          <Card title={t('giftcardPage.issueTitle')} className="min-w-0">
            <div className="min-w-0 space-y-3">
            <SaveBar dirty={issueDirty} saving={busy} onSave={() => { void issueCard(); }} onDiscard={() => { setIssue(copy(issueInitial)); setIssueError(''); }} />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input label={t('giftcardPage.amount')} type="number" min="1" value={issue.amount} error={issueError} onChange={(value) => setIssueField('amount', value)} />
              <Input label={t('giftcardPage.recipientName')} value={issue.recipientName} onChange={(value) => setIssueField('recipientName', value)} />
              <Input label={t('giftcardPage.recipientEmail')} type="email" value={issue.recipientEmail} onChange={(value) => setIssueField('recipientEmail', value)} />
              <Input label={t('giftcardPage.message')} value={issue.message} onChange={(value) => setIssueField('message', value)} />
            </div>
            <Button variant="primary" data-action="issue" disabled={!canIssue(issue) || busy} onClick={() => { void issueCard(); }}>{t('giftcardPage.issue')}</Button>
            <p className="text-xs text-muted">{t('giftcardPage.issueHint')}</p>
            </div>
          </Card>
        ) : null}
        {error ? null : (
          <DataTable
            label={t('giftcardPage.listLabel')}
            columns={columns}
            rows={shown}
            loading={rows === null}
            search={{ label: t('giftcardPage.searchLabel'), placeholder: t('giftcardPage.searchPlaceholder'), value: query, onChange: setQuery }}
            empty={query
              ? <p className="px-4 py-8 text-center text-sm text-muted">{t('giftcardPage.noMatches')}</p>
              : <EmptyState title={t('giftcardPage.emptyTitle')} text={t('giftcardPage.emptyText')} />}
          />
        )}
        <Modal
          open={Boolean(adjustCard)}
          title={t('giftcardPage.adjustTitle')}
          onClose={() => { void closeAdjust(); }}
          footer={adjustCard ? (
            <>
              <Button variant="secondary" onClick={() => { void closeAdjust(); }}>{t('common.cancel')}</Button>
              <Button variant="primary" data-action="save-adjust" loading={busy} disabled={!isOwner} onClick={() => { void saveAdjust(); }}>{t('giftcardPage.adjustSave')}</Button>
            </>
          ) : null}
        >
          {adjustCard ? (
            <div className="min-w-0 space-y-3">
              <SaveBar dirty={adjustDirty} saving={busy} onSave={() => { void saveAdjust(); }} onDiscard={() => { setAdjust(copy(blankAdjust)); setAdjustError({ amount: '', reason: '' }); }} />
              <Input
                label={t('giftcardPage.adjustAmount')}
                hint={t('giftcardPage.adjustHint')}
                value={adjust.amount}
                error={adjustError.amount}
                onChange={(value) => { setAdjustError({ amount: '', reason: adjustError.reason }); setAdjust((form) => ({ ...form, amount: value })); }}
              />
              <Textarea
                label={t('giftcardPage.reason')}
                required
                value={adjust.reason}
                error={adjustError.reason}
                onChange={(value) => { setAdjustError({ amount: adjustError.amount, reason: '' }); setAdjust((form) => ({ ...form, reason: value })); }}
              />
            </div>
          ) : null}
        </Modal>
      </div>
    </Page>
  );
}
