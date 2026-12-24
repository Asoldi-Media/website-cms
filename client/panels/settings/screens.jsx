/**
 * Settings (#/settings/:section): the settings menu next to one section. The sections the user may
 * open come from the shell (features and rank); the section contents are the shop settings,
 * payments, files and staff panels, moved here unchanged.
 */
import { Link } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { Page } from '../../ui/Layout.jsx';
import { cx } from '../../ui/cx.js';
import '../shared/legacy-panel.css';
import { useLegacyRepair } from '../shared/LegacyPanel.jsx';
import { FeaturesPage } from './FeaturesPage.jsx';
import { GeneralPage } from './GeneralPage.jsx';
import { ApiKeysPage } from './integrations/ApiKeysPage.jsx';
import { MetaPage } from './integrations/MetaPage.jsx';
import { ScriptsPage } from './integrations/ScriptsPage.jsx';
import { WebhooksPage } from './integrations/WebhooksPage.jsx';
import { PrivacyConsentPage } from './PrivacyConsentPage.jsx';
import { LegalPagesPage } from './LegalPagesPage.jsx';
import { PaymentsPanel } from './PaymentsPanel.jsx';
import { ShopFilesPanel, ShopSettingsPanel } from './ShopSettingsPanel.jsx';
import { ShopStatusPage } from './ShopStatusPage.jsx';
import { StaffPanel } from './StaffPanel.jsx';

/**
 * SettingsFrame: the settings heading, the menu (a scrolling row below 1024 px) and the section.
 * @param {object} props
 * @param {{sections: object[]}} props.ctx shell context
 * @param {{id: string, label: string}} props.route the open section
 */
export function SettingsFrame({ ctx, route, children }) {
  const { t } = useT();
  useLegacyRepair();
  return (
    <Page title={t('nav.settings')}>
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:gap-8">
        <nav aria-label={t('settings.menu')} className="min-w-0 lg:sticky lg:top-6 lg:w-52 lg:shrink-0">
          <ul className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
            {ctx.sections.map((section) => (
              <li key={section.id} className="shrink-0">
                <Link
                  to={section.path}
                  aria-current={section.id === route.id ? 'page' : undefined}
                  className={cx('cms-focus block whitespace-nowrap rounded-cms-sm px-2.5 py-1.5 text-[13px] font-medium', section.id === route.id ? 'bg-surface-2 text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg')}
                >
                  {t(section.label)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <section aria-label={t(route.label)} className="cms-legacy min-w-0 flex-1">{children}</section>
      </div>
    </Page>
  );
}

/** Shop settings sections: features, store, shipping, tax, checkout, bookings and test mode. */
export function ShopSettingsScreen({ ctx, route }) {
  return (
    <SettingsFrame ctx={ctx} route={route}>
      <ShopSettingsPanel authHeaders={ctx.authHeaders} setLoading={ctx.setLoading} isOwner={ctx.isOwner} section={route.section} onSaved={ctx.onShopSaved} />
    </SettingsFrame>
  );
}

/** #/settings/payments, also where Stripe and PayPal onboarding return. */
export function PaymentsScreen({ ctx, route }) {
  return (
    <SettingsFrame ctx={ctx} route={route}>
      <PaymentsPanel authHeaders={ctx.authHeaders} loading={ctx.loading} setLoading={ctx.setLoading} isOwner={ctx.isOwner} />
    </SettingsFrame>
  );
}

/** #/settings/files: private files and product import. */
export function FilesScreen({ ctx, route }) {
  return (
    <SettingsFrame ctx={ctx} route={route}>
      <ShopFilesPanel authHeaders={ctx.authHeaders} setLoading={ctx.setLoading} isOwner={ctx.isOwner} />
    </SettingsFrame>
  );
}

/** #/settings/staff */
export function StaffScreen({ ctx, route }) {
  return (
    <SettingsFrame ctx={ctx} route={route}>
      <StaffPanel authHeaders={ctx.authHeaders} loading={ctx.loading} setLoading={ctx.setLoading} canDelete={ctx.rank === 'admin'} showRanks={ctx.effective.has('users.ranks')} />
    </SettingsFrame>
  );
}

/** #/settings/general: site name, contact details, languages. */
export function GeneralScreen({ ctx, route }) {
  return (<SettingsFrame ctx={ctx} route={route}><GeneralPage ctx={ctx} /></SettingsFrame>);
}

/** #/settings/privacy: privacy URL and consent banner text. */
export function PrivacyScreen({ ctx, route }) {
  return (<SettingsFrame ctx={ctx} route={route}><PrivacyConsentPage ctx={ctx} /></SettingsFrame>);
}

/** #/settings/legal: terms, privacy and cookies pages. */
export function LegalScreen({ ctx, route }) {
  return (<SettingsFrame ctx={ctx} route={route}><LegalPagesPage ctx={ctx} /></SettingsFrame>);
}

/** #/settings/integrations: measurement ids and script slots. */
export function IntegrationsScreen({ ctx, route }) {
  return (<SettingsFrame ctx={ctx} route={route}><ScriptsPage ctx={ctx} /></SettingsFrame>);
}

/** #/settings/integrations/meta: Meta purchase reports. */
export function MetaScreen({ ctx, route }) {
  return (<SettingsFrame ctx={ctx} route={route}><MetaPage ctx={ctx} /></SettingsFrame>);
}

/** #/settings/integrations/webhooks: outbound event deliveries. */
export function WebhooksScreen({ ctx, route }) {
  return (<SettingsFrame ctx={ctx} route={route}><WebhooksPage ctx={ctx} /></SettingsFrame>);
}

/** #/settings/integrations/api-keys: keys for a cash register or a stock system. */
export function ApiKeysScreen({ ctx, route }) {
  return (<SettingsFrame ctx={ctx} route={route}><ApiKeysPage ctx={ctx} /></SettingsFrame>);
}

/** #/settings/features: the Funksjoner tree. */
export function FeaturesScreen({ ctx, route }) {
  return (<SettingsFrame ctx={ctx} route={route}><FeaturesPage ctx={ctx} /></SettingsFrame>);
}

/** #/settings/shop-status: open, closed for now, or display only. */
export function ShopStatusScreen({ ctx, route }) {
  return (<SettingsFrame ctx={ctx} route={route}><ShopStatusPage ctx={ctx} /></SettingsFrame>);
}
