/**
 * Email routes. #/marketing/email shows the lists; #/marketing/email/templates is the only route
 * that loads the GrapesJS template editor. Both routes render this one screen with the view from
 * the route table (route.view), so switching between them keeps the panel and its unsaved
 * template work mounted.
 */
import { navigate } from '../../app/router.js';
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { AutomationsPanel } from './AutomationsPanel.jsx';
import { CampaignsPanel } from './CampaignsPanel.jsx';
import { EmailMarketingPanel } from './EmailMarketingPanel.jsx';
import './texts.js';

const PATHS = { lists: '/marketing/email', templates: '/marketing/email/templates', campaigns: '/marketing/campaigns' };

/** #/marketing/automations */
export function AutomationsScreen({ ctx, title }) {
  return <AutomationsPanel title={title} isOwner={ctx.isOwner} />;
}

/** #/marketing/campaigns. Owner only, and only while email campaigns are in effect. */
export function CampaignsScreen({ ctx, title }) {
  return <CampaignsPanel title={title} isOwner={ctx?.isOwner === true} />;
}

/** #/marketing/email, #/marketing/email/templates and #/marketing/email/templates/* */
export function EmailScreen({ ctx, title, route }) {
  const view = route?.view === 'templates' ? 'templates' : 'lists';
  const showCampaigns = ctx?.isOwner === true && ctx?.effective?.has?.('email.campaigns') === true;
  return (
    <LegacyPanel title={title} ownTitle>
      <EmailMarketingPanel {...legacyProps(ctx)} view={view} showCampaigns={showCampaigns} onView={(next) => navigate(PATHS[next] || PATHS.lists)} />
    </LegacyPanel>
  );
}
