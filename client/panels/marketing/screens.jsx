/**
 * Email routes. #/marketing/email shows the lists; #/marketing/email/templates is the only route
 * that loads the GrapesJS template editor. Both routes render this one screen with the view from
 * the route table (route.view), so switching between them keeps the panel and its unsaved
 * template work mounted.
 */
import { navigate } from '../../app/router.js';
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { EmailMarketingPanel } from './EmailMarketingPanel.jsx';

const PATHS = { lists: '/marketing/email', templates: '/marketing/email/templates' };

/** #/marketing/email, #/marketing/email/templates and #/marketing/email/templates/* */
export function EmailScreen({ ctx, title, route }) {
  const view = route?.view === 'templates' ? 'templates' : 'lists';
  return (
    <LegacyPanel title={title} ownTitle>
      <EmailMarketingPanel {...legacyProps(ctx)} view={view} onView={(next) => navigate(PATHS[next] || PATHS.lists)} />
    </LegacyPanel>
  );
}
