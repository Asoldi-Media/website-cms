/** Owner erase: the destructive button stays off until the typed address matches. */
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Banner, Button, Input, Modal, Textarea } from '../../ui/index.js';
import { eraseConfirmed } from './erase.js';
import './texts.js';

/**
 * @param {object} props
 * @param {boolean} props.open
 * @param {string} props.email the customer's address
 * @param {string} props.customerId
 * @param {() => void} props.onClose
 * @param {() => void} [props.onErased] close the drawer and reload the list
 */
export function EraseDialog({ open, email, customerId, onClose, onErased }) {
  const { t } = useT();
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const [banner, setBanner] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = eraseConfirmed(typed, email);

  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      return undefined;
    }
    if (!open) return undefined;
    setTyped('');
    setReason('');
    setBanner('');
    setBusy(false);
    return undefined;
  }, [open, email]);

  async function submit() {
    if (!eraseConfirmed(typed, email) || busy) return;
    setBusy(true);
    setBanner('');
    const body = { confirm: typed };
    if (reason.trim()) body.reason = reason.trim();
    try {
      const result = await api.post(`/shop/admin/customers/${encodeURIComponent(customerId)}/erase`, body, { quiet: true });
      if (result && result.ok === false) {
        setBanner(result.message || t('customers.eraseIncomplete'));
        return;
      }
      onErased?.();
    } catch (err) {
      setBanner(err?.message || t('customers.eraseFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={t('customers.eraseTitle')}
      description={t('customers.eraseText')}
      onClose={onClose}
      role="alertdialog"
      size="sm"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="danger" disabled={!ready || busy} onClick={() => { void submit(); }}>{t('customers.eraseConfirm')}</Button>
        </>
      )}
    >
      <div className="space-y-3">
        {banner ? <Banner tone="danger">{banner}</Banner> : null}
        <Input label={t('customers.eraseAddress')} value={typed} onChange={setTyped} autoComplete="off" />
        <Textarea label={t('customers.eraseReason')} hint={t('customers.eraseReasonHint')} value={reason} onChange={setReason} rows={2} />
      </div>
    </Modal>
  );
}
