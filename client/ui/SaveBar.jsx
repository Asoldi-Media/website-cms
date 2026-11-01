/** SaveBar: the sticky "unsaved changes" bar. Pair it with useDirty(initial, current). */
import { Button } from './Button.jsx';
import { t } from '../i18n/index.js';
import { cx } from './cx.js';

export { useDirty, isDirty, confirmLeave, registerLeaveGuard, hasUnsavedWork } from './dirty.js';

/**
 * SaveBar: shown while `dirty` is true. Save and Discard are the only actions.
 * @param {object} props
 * @param {boolean} props.dirty from useDirty(initial, current)
 * @param {boolean} [props.saving] save in progress
 * @param {() => void} props.onSave
 * @param {() => void} props.onDiscard reset the form to its initial value
 * @param {string} [props.message] default "Ulagrede endringer"
 * @param {string} [props.saveLabel] default "Lagre"
 * @param {string} [props.discardLabel] default "Forkast"
 */
export function SaveBar({ dirty, saving = false, onSave, onDiscard, message = t('ui.unsaved'), saveLabel = t('common.save'), discardLabel = t('ui.discard'), className }) {
  if (!dirty && !saving) return null;
  return (
    <div role="region" aria-label={t('ui.saveChanges')} className={cx('sticky top-0 z-30 -mx-4 mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-subtle bg-fg px-4 py-2.5 text-surface md:-mx-6 md:px-6', className)}>
      <p className="text-sm font-medium">{message}</p>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" onClick={onDiscard} disabled={saving}>{discardLabel}</Button>
        <Button size="sm" variant="primary" onClick={onSave} loading={saving}>{saveLabel}</Button>
      </div>
    </div>
  );
}
