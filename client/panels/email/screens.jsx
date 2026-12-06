/**
 * Email settings (#/settings/email) and the email overview (#/marketing/overview).
 */
import { Page } from '../../ui/index.js';
import { SettingsFrame } from '../settings/screens.jsx';
import { EmailOverviewPanel } from './EmailOverviewPanel.jsx';
import { EmailSettingsPanel } from './EmailSettingsPanel.jsx';
import './texts.js';

/**
 * #/settings/email, owner only, inside the settings menu.
 * @param {object} props
 * @param {object} props.ctx
 * @param {object} props.route
 */
export function EmailSettingsScreen({ ctx, route }) {
  return (
    <SettingsFrame ctx={ctx} route={route}>
      <EmailSettingsPanel ctx={ctx} />
    </SettingsFrame>
  );
}

/**
 * #/marketing/overview.
 * @param {object} props
 * @param {object} props.ctx
 * @param {string} props.title
 */
export function EmailOverviewScreen({ ctx, title }) {
  return (
    <Page title={title}>
      <EmailOverviewPanel ctx={ctx} />
    </Page>
  );
}
