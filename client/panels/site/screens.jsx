/** Website routes: the site editor (#/site?route=/om-oss), pages, media and forms. */
import { navigate, toHash } from '../../app/router.js';
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { MediaPanel } from '../shared/MediaPanel.jsx';
import { GeneralPanel } from './GeneralPanel.jsx';
import { PagesPanel } from './PagesPanel.jsx';
import { SiteEditorPanel } from './SiteEditorPanel.jsx';
import { WizardBuilder } from './WizardBuilder.jsx';

/** Links the editor's lock notes still give with the old tab names. */
const OLD_TABS = { blog: '/blog', ecommerce: '/products', pages: '/site/pages', media: '/site/media', forms: '/site/forms', website: '/site' };

/** #/site and #/site?route=/path (full width, as before) */
export function SiteEditorScreen({ ctx, title, query }) {
  return (
    <LegacyPanel title={title} bleed>
      <SiteEditorPanel authHeaders={ctx.authHeaders} actor={ctx.actor} catalogType={ctx.catalogType} openRoute={query?.route || ''} onOpenTab={(tab) => navigate(OLD_TABS[tab] || '/home')} />
    </LegacyPanel>
  );
}

/** #/site/pages: opening a page goes to the editor on that route. */
export function PagesScreen({ ctx, title }) {
  return (
    <LegacyPanel title={title} ownTitle>
      <PagesPanel authHeaders={ctx.authHeaders} onOpenPage={(pageRoute) => navigate(toHash('/site', { route: pageRoute }))} />
    </LegacyPanel>
  );
}

/** #/site/media */
export function MediaScreen({ ctx, title }) {
  return (
    <LegacyPanel title={title} ownTitle>
      <MediaPanel authHeaders={ctx.authHeaders} actor={ctx.actor} />
    </LegacyPanel>
  );
}

/** #/site/forms: website forms and the inbox. */
export function FormsScreen({ ctx, title }) {
  return (
    <LegacyPanel title={title} ownTitle>
      <GeneralPanel {...legacyProps(ctx)} siteName={ctx.siteName} start="forms" />
      <WizardBuilder authHeaders={ctx.authHeaders} enabled={ctx.effective?.has?.('forms.wizard') === true} />
    </LegacyPanel>
  );
}
