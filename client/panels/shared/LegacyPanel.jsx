/**
 * LegacyPanel: a panel moved into the shell without changes, shown inside Page. Panels that bring
 * their own h1 pass ownTitle; the site editor passes bleed. The cms-legacy class shows the panel's
 * old dark utilities on the light canvas (legacy-panel.css) until the panel is rebuilt on client/ui.
 */
import { useEffect } from 'react';
import { Page } from '../../ui/Layout.jsx';
import './legacy-panel.css';
import { acquireLegacyWatch } from './legacy-watch.js';

/**
 * LegacyPanel: Page around an unchanged panel.
 * @param {object} props
 * @param {string} props.title the route title (the h1 unless ownTitle)
 * @param {boolean} [props.ownTitle] the panel renders its own h1
 * @param {boolean} [props.bleed] full width, no padding
 */
export function LegacyPanel({ title, ownTitle = false, bleed = false, children }) {
  useEffect(() => acquireLegacyWatch(), []);
  return (
    <Page title={ownTitle || bleed ? undefined : title} bleed={bleed} className="cms-legacy">
      {children}
    </Page>
  );
}

/** The props every moved panel takes, from the shell context. */
export function legacyProps(ctx) {
  return { authHeaders: ctx.authHeaders, loading: ctx.loading, setLoading: ctx.setLoading, isOwner: ctx.isOwner };
}
