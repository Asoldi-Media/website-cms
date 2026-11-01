/**
 * Email routes. #/marketing/email shows the lists; #/marketing/email/templates is the only route
 * that loads the GrapesJS template editor.
 */
import { navigate } from '../../app/router.js';
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { EmailMarketingPanel } from './EmailMarketingPanel.jsx';

const PATHS = { lists: '/marketing/email', templates: '/marketing/email/templates' };

function EmailPanel({ ctx, title, view }) {
  return (
    <LegacyPanel title={title} ownTitle>
      <EmailMarketingPanel {...legacyProps(ctx)} view={view} onView={(next) => navigate(PATHS[next] || PATHS.lists)} />
    </LegacyPanel>
  );
}

/** #/marketing/email */
export function EmailScreen(props) {
  return <EmailPanel {...props} view="lists" />;
}

/** #/marketing/email/templates and #/marketing/email/templates/* */
export function EmailTemplatesScreen(props) {
  return <EmailPanel {...props} view="templates" />;
}
