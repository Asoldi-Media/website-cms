/** Owner import of historic orders: a check first, then the real import. Nothing is sent until a button is pressed. */
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Banner, Button, Modal, Textarea } from '../../ui/index.js';
import './texts.js';

/**
 * @param {object} props
 * @param {boolean} props.open
 * @param {() => void} props.onClose
 * @param {() => void} [props.onDone] called after a real import so the list can reload
 */
export function ImportDialog({ open, onClose, onDone }) {
  const { t } = useT();
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [banner, setBanner] = useState('');
  const [busy, setBusy] = useState(false);

  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      return undefined;
    }
    if (!open) return undefined;
    setText('');
    setResult(null);
    setBanner('');
    setBusy(false);
    return undefined;
  }, [open]);

  async function onFile(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const content = typeof file.text === 'function' ? await file.text() : '';
    setText(content);
    setResult(null);
  }

  async function send(dryRun) {
    const csv = text;
    if (!csv.trim() || busy) return;
    setBusy(true);
    setBanner('');
    try {
      const path = dryRun ? '/shop/admin/orders/import?dryRun=1' : '/shop/admin/orders/import';
      const answer = await api.post(path, csv, { quiet: true, headers: { 'Content-Type': 'text/csv' } });
      setResult(answer && typeof answer === 'object' ? answer : {});
      if (!dryRun) onDone?.();
    } catch (err) {
      setBanner(err?.message || t('customers.importFailed'));
    } finally {
      setBusy(false);
    }
  }

  const invalid = Array.isArray(result?.invalid) ? result.invalid : [];

  return (
    <Modal
      open={open}
      title={t('customers.importTitle')}
      description={t('customers.importHint')}
      onClose={onClose}
      size="lg"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="secondary" disabled={!text.trim() || busy} onClick={() => { void send(true); }}>{t('customers.importCheck')}</Button>
          <Button variant="primary" disabled={!result || busy} onClick={() => { void send(false); }}>{t('customers.importNow')}</Button>
        </>
      )}
    >
      <div className="space-y-3">
        {banner ? <Banner tone="danger">{banner}</Banner> : null}
        <label className="block text-[13px] font-medium text-fg">
          {t('customers.importFile')}
          <input type="file" accept=".csv,text/csv" className="mt-1 block w-full text-sm" onChange={(event) => { void onFile(event); }} />
        </label>
        <Textarea label={t('customers.importPaste')} value={text} rows={6} onChange={(value) => { setText(value); setResult(null); }} />
        {result ? (
          <div className="space-y-1 text-sm">
            <p>{t('customers.added')} {Number(result.imported) || 0}</p>
            <p>{t('customers.skipped')} {Number(result.duplicates) || 0}</p>
            <p>{t('customers.invalid')} {invalid.length}</p>
            {invalid.length ? (
              <ul className="list-disc space-y-1 pl-5 text-muted">
                {invalid.slice(0, 10).map((row, index) => (
                  <li key={`${row.row}-${index}`}>{t('customers.importRow', { row: row.row, message: row.message })}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
