/**
 * Technical details for Asoldi's staff only. A client never sees them: the disclosure renders
 * nothing unless the signed-in session is Asoldi support or a local session (actor.support from
 * GET /admin/me). The jargon check skips what is inside it, so a request example or the name of a
 * technical call belongs here and nowhere else.
 */
import { createContext, useContext } from 'react';
import { useT } from '../i18n/index.js';

const SupportContext = createContext(false);

/** Tells the screens below whether the signed-in session is allowed to see technical details. */
export function SupportProvider({ value, children }) {
  return <SupportContext.Provider value={value === true}>{children}</SupportContext.Provider>;
}

/** True for an Asoldi support or local session. */
export function useSupport() {
  return useContext(SupportContext);
}

/**
 * SupportDisclosure: a closed "Teknisk informasjon" block for staff. Nothing is rendered for a client.
 * @param {object} props
 * @param {string} [props.title] default "Teknisk informasjon (kun for Asoldi)"
 */
export function SupportDisclosure({ title, children }) {
  const { t } = useT();
  if (!useSupport()) return null;
  return (
    <details data-support="true" className="rounded-cms-sm border border-subtle bg-surface-2 px-3 py-2 text-sm text-muted">
      <summary className="cms-focus cursor-pointer font-medium text-fg">{title || t('support.title')}</summary>
      <div className="mt-2 space-y-2">{children}</div>
    </details>
  );
}
