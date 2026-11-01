/** "Endre passord" from the user menu: current and new password, checked by the CMS. */
import { useState } from 'react';
import { useT } from '../i18n/index.js';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Field.jsx';
import { Modal } from '../ui/Overlay.jsx';
import { notify } from '../ui/toast-bus.js';
import { authErrorKey, changePassword } from './session.js';

/**
 * PasswordDialog: change the signed-in user's password.
 * @param {object} props
 * @param {boolean} props.open
 * @param {() => void} props.onClose
 */
export function PasswordDialog({ open, onClose }) {
  const { t } = useT();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => {
    setCurrent('');
    setNext('');
    setError('');
    onClose();
  };
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    const result = await changePassword(current, next);
    setBusy(false);
    if (!result.ok) {
      setError(t(authErrorKey('password', result.status)));
      return;
    }
    notify({ tone: 'success', message: t('password.saved') });
    close();
  };
  return (
    <Modal open={open} title={t('password.title')} onClose={close} size="sm">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Input label={t('password.current')} type="password" value={current} onChange={setCurrent} autoComplete="current-password" required />
        <Input label={t('password.new')} type="password" value={next} onChange={setNext} autoComplete="new-password" hint={t('password.rule')} required />
        {error ? <p role="alert" className="text-sm text-danger-text">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={close}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!current || !next}>{t('common.save')}</Button>
        </div>
      </form>
    </Modal>
  );
}
