/** Website routes: the site editor (#/site?route=/om-oss), pages, media and forms. */
import { useState } from 'react';
import { navigate, toHash } from '../../app/router.js';
import { Page } from '../../ui/index.js';
import { LegacyPanel } from '../shared/LegacyPanel.jsx';
import { FormsPage } from './FormsPage.jsx';
import { InboxPage } from './InboxPage.jsx';
import { MediaPage } from './MediaPage.jsx';
import { PagesPage } from './PagesPage.jsx';
import { SiteEditorPanel } from './SiteEditorPanel.jsx';
import { WizardBuilder } from './WizardBuilder.jsx';
import './texts.js';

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
export function PagesScreen({ title }) {
  return (
    <Page title={title}>
      <PagesPage onOpenPage={(pageRoute) => navigate(toHash('/site', { route: pageRoute }))} />
    </Page>
  );
}

/** #/site/media */
export function MediaScreen({ ctx, title }) {
  return (
    <Page title={title}>
      <MediaPage actor={ctx.actor} />
    </Page>
  );
}

/** #/site/forms: website forms, the inbox and the wizard. */
export function FormsScreen({ ctx, title }) {
  const [formFilter, setFormFilter] = useState('');
  return (
    <Page title={title}>
      <div className="min-w-0 space-y-8">
        <FormsPage
          siteName={ctx.siteName}
          selectedId={formFilter}
          onSelectForm={(id) => setFormFilter((current) => (current === id ? '' : id))}
        />
        <InboxPage formFilter={formFilter} onClearFilter={() => setFormFilter('')} />
        <WizardBuilder authHeaders={ctx.authHeaders} enabled={ctx.effective?.has?.('forms.wizard') === true} />
      </div>
    </Page>
  );
}
