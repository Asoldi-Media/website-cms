/**
 * The admin's route table. Plain data, so node tests can read it without a browser.
 *
 * Each route has:
 *  - path: hash path; ':name' is a parameter and a trailing '*' matches the rest;
 *  - group: the sidebar group (GROUPS) or 'settings' for the settings menu;
 *  - label: i18n key of the route's title;
 *  - feature: feature-tree key, or keys of which any one must be effective (none: always on);
 *  - tab: what server/ranks.js canAccessTab checks for the signed-in rank;
 *  - owner: only the site owner (rank admin) may open it;
 *  - nav: listed in the sidebar or the settings menu (detail routes are not);
 *  - load + screen: the lazily loaded panel group module and the component it exports;
 *  - pending: registered ahead of its screen, so a deep link keeps its address; the shell shows
 *    "Ikke aktivert" (coming in a later version) until the screen lands;
 *  - section / view: which part of a shared screen the route shows (settings section, email view);
 *  - redirect: 'group' sends a group root ('/settings') to the first route the user may open there.
 * Panel groups load on demand; each is its own chunk (vite.config.js manualChunks).
 */

const load = Object.freeze({
  home: () => import('../panels/home/screens.jsx'),
  orders: () => import('../panels/orders/screens.jsx'),
  products: () => import('../panels/products/screens.jsx'),
  shop: () => import('../panels/shop/screens.jsx'),
  bookings: () => import('../panels/bookings/screens.jsx'),
  customers: () => import('../panels/customers/screens.jsx'),
  blog: () => import('../panels/blog/screens.jsx'),
  marketing: () => import('../panels/marketing/screens.jsx'),
  site: () => import('../panels/site/screens.jsx'),
  analytics: () => import('../panels/analytics/screens.jsx'),
  settings: () => import('../panels/settings/screens.jsx'),
  reviews: () => import('../panels/reviews/screens.jsx'),
  requests: () => import('../panels/requests/screens.jsx'),
  email: () => import('../panels/email/screens.jsx'),
});

/** Sidebar groups in menu order; settings sits at the bottom of the sidebar. */
export const GROUPS = Object.freeze([
  { id: 'home', label: 'nav.home' },
  { id: 'orders', label: 'nav.orders' },
  { id: 'products', label: 'nav.products' },
  { id: 'customers', label: 'nav.customers' },
  { id: 'bookings', label: 'nav.bookings' },
  { id: 'content', label: 'nav.content' },
  { id: 'reviews', label: 'nav.reviews' },
  { id: 'marketing', label: 'nav.marketing' },
  { id: 'site', label: 'nav.site' },
  { id: 'analytics', label: 'nav.analytics' },
  { id: 'requests', label: 'nav.requests' },
  { id: 'settings', label: 'nav.settings' },
]);

const EMAIL = ['email.newsletter', 'email.campaigns'];

function route(path, fields) {
  return Object.freeze({ path, nav: false, owner: false, feature: null, ...fields });
}

/** Every admin route. Order matters: the first match wins ('/orders/abandoned' before '/orders/:id'). */
export const ROUTES = Object.freeze([
  route('/home', { id: 'home', group: 'home', label: 'nav.home', tab: 'home', nav: true, load: load.home, screen: 'HomeScreen' }),

  route('/orders', { id: 'orders', group: 'orders', label: 'nav.ordersAll', feature: 'shop', tab: 'orders', nav: true, load: load.orders, screen: 'OrdersScreen' }),
  route('/orders/abandoned', { id: 'orders.abandoned', group: 'orders', label: 'nav.abandoned', feature: 'email.automations.abandonedCart', tab: 'orders', nav: true, load: load.orders, screen: 'AbandonedScreen' }),
  route('/orders/:id', { id: 'orders.item', group: 'orders', label: 'nav.orders', feature: 'shop', tab: 'orders', load: load.orders, screen: 'OrdersScreen' }),

  route('/products', { id: 'products', group: 'products', label: 'nav.products', feature: 'shop', tab: 'products', nav: true, load: load.products, screen: 'ProductsScreen' }),
  route('/products/new', { id: 'products.new', group: 'products', label: 'nav.products', feature: 'shop', tab: 'products', load: load.products, screen: 'ProductsScreen' }),
  route('/products/:id', { id: 'products.item', group: 'products', label: 'nav.products', feature: 'shop', tab: 'products', load: load.products, screen: 'ProductsScreen' }),
  // A collection opens the product list until collections have their own screen.
  route('/collections/:id', { id: 'collections.item', group: 'products', label: 'nav.products', feature: 'shop', tab: 'products', load: load.products, screen: 'ProductsScreen' }),

  route('/customers', { id: 'customers', group: 'customers', label: 'nav.customers', feature: 'shop', tab: 'customers', nav: true, load: load.customers, screen: 'CustomersScreen' }),
  route('/customers/:id', { id: 'customers.item', group: 'customers', label: 'nav.customers', feature: 'shop', tab: 'customers', load: load.customers, screen: 'CustomersScreen' }),

  // The older list (create, reschedule, paid, finished statuses) stays beside the calendar.
  route('/bookings/legacy', { id: 'bookings-legacy', group: 'bookings', label: 'nav.bookings', feature: 'shop.bookings', tab: 'bookings', load: load.shop, screen: 'BookingsScreen' }),
  route('/bookings', { id: 'bookings', group: 'bookings', label: 'nav.bookings', feature: 'shop.bookings', tab: 'bookings', nav: true, load: load.bookings, screen: 'BookingsScreen' }),

  route('/blog', { id: 'blog', group: 'content', label: 'nav.blog', feature: 'blog', tab: 'blog', nav: true, load: load.blog, screen: 'BlogScreen' }),
  route('/blog/:id', { id: 'blog.item', group: 'content', label: 'nav.blog', feature: 'blog', tab: 'blog', load: load.blog, screen: 'BlogScreen' }),
  // Content types (#/content/:type and #/content/:type/:id).
  route('/content/:type/*', { id: 'content.entry', group: 'content', label: 'nav.content', feature: 'content', tab: 'content', pending: true }),

  route('/reviews', { id: 'reviews', group: 'reviews', label: 'nav.reviews', feature: 'reviews.onsite', tab: 'reviews', nav: true, load: load.reviews, screen: 'ReviewsScreen' }),

  route('/marketing', { id: 'marketing', group: 'marketing', label: 'nav.marketing', tab: 'marketing', redirect: 'group' }),
  route('/marketing/discounts', { id: 'marketing.discounts', group: 'marketing', label: 'nav.discounts', feature: 'shop.discounts', tab: 'marketing', nav: true, load: load.shop, screen: 'DiscountsScreen' }),
  route('/marketing/giftcards', { id: 'marketing.giftcards', group: 'marketing', label: 'nav.giftcards', feature: 'shop.giftcards', tab: 'marketing', nav: true, load: load.shop, screen: 'GiftcardsScreen' }),
  route('/marketing/subscriptions', { id: 'marketing.subscriptions', group: 'marketing', label: 'nav.subscriptions', feature: 'shop.subscriptions', tab: 'marketing', nav: true, load: load.shop, screen: 'SubscriptionsScreen' }),
  route('/marketing/email', { id: 'marketing.email', group: 'marketing', label: 'nav.email', feature: EMAIL, tab: 'marketing', nav: true, load: load.marketing, screen: 'EmailScreen', view: 'lists' }),
  route('/marketing/campaigns', { id: 'marketing.campaigns', group: 'marketing', label: 'nav.campaigns', feature: 'email.campaigns', tab: 'marketing', owner: true, nav: true, load: load.marketing, screen: 'CampaignsScreen' }),
  route('/marketing/automations', { id: 'marketing.automations', group: 'marketing', label: 'nav.automations', feature: 'email.automations', tab: 'marketing', nav: true, load: load.marketing, screen: 'AutomationsScreen' }),
  route('/marketing/overview', { id: 'marketing.overview', group: 'marketing', label: 'nav.emailOverview', feature: EMAIL, tab: 'marketing', nav: true, load: load.email, screen: 'EmailOverviewScreen' }),
  // The only routes that load the GrapesJS email editor. Both email routes use one screen, so moving
  // between the lists and the templates keeps the panel (and unsaved template work) mounted.
  route('/marketing/email/templates/*', { id: 'marketing.email.templates', group: 'marketing', label: 'nav.email', feature: EMAIL, tab: 'marketing', load: load.marketing, screen: 'EmailScreen', view: 'templates' }),

  route('/site', { id: 'site', group: 'site', label: 'nav.siteEditor', feature: 'site.editor', tab: 'site', nav: true, load: load.site, screen: 'SiteEditorScreen' }),
  route('/site/pages', { id: 'site.pages', group: 'site', label: 'nav.pages', feature: 'site', tab: 'site', nav: true, load: load.site, screen: 'PagesScreen' }),
  // Writers have always had the media library next to the blog, so it is a blog tab for the rank check.
  route('/site/media', { id: 'site.media', group: 'site', label: 'nav.media', feature: 'site.media', tab: 'blog', nav: true, load: load.site, screen: 'MediaScreen' }),
  route('/site/forms', { id: 'site.forms', group: 'site', label: 'nav.forms', feature: 'forms', tab: 'site', nav: true, load: load.site, screen: 'FormsScreen' }),

  route('/analytics', { id: 'analytics', group: 'analytics', label: 'nav.analytics', feature: 'analytics', tab: 'analytics', nav: true, load: load.analytics, screen: 'AnalyticsScreen' }),

  // Change requests (#/requests/new?ref=<element>, from the site editor).
  route('/requests/new', { id: 'requests.new', group: 'requests', label: 'nav.requests', feature: 'changeRequests', tab: 'requests', load: load.requests, screen: 'RequestsScreen', view: 'new' }),
  route('/requests', { id: 'requests', group: 'requests', label: 'nav.requests', feature: 'changeRequests', tab: 'requests', nav: true, load: load.requests, screen: 'RequestsScreen', view: 'list' }),

  route('/settings', { id: 'settings', group: 'settings', label: 'nav.settings', tab: 'settings', redirect: 'group' }),
  route('/settings/general', { id: 'settings.general', group: 'settings', label: 'settings.general', tab: 'settings', nav: true, load: load.settings, screen: 'GeneralScreen' }),
  route('/settings/privacy', { id: 'settings.privacy', group: 'settings', label: 'settings.privacy', feature: 'site.consent', tab: 'settings', nav: true, load: load.settings, screen: 'PrivacyScreen' }),
  route('/settings/legal', { id: 'settings.legal', group: 'settings', label: 'settings.legal', feature: 'site.legalPages', tab: 'settings', nav: true, load: load.settings, screen: 'LegalScreen' }),
  route('/settings/email', { id: 'settings.email', group: 'settings', label: 'settings.email', feature: 'email', tab: 'settings', owner: true, nav: true, load: load.email, screen: 'EmailSettingsScreen' }),
  route('/settings/integrations', { id: 'settings.integrations', group: 'settings', label: 'settings.integrations', feature: 'integrations.scripts', tab: 'settings', nav: true, load: load.settings, screen: 'IntegrationsScreen' }),
  route('/settings/integrations/meta', { id: 'settings.integrations.meta', group: 'settings', label: 'settings.meta', feature: 'integrations.metaCapi', tab: 'settings', nav: true, load: load.settings, screen: 'MetaScreen' }),
  route('/settings/integrations/webhooks', { id: 'settings.integrations.webhooks', group: 'settings', label: 'settings.webhooks', feature: 'integrations.webhooks', tab: 'settings', nav: true, load: load.settings, screen: 'WebhooksScreen' }),
  route('/settings/integrations/api-keys', { id: 'settings.integrations.apiKeys', group: 'settings', label: 'settings.apiKeys', feature: 'integrations.apiKeys', tab: 'settings', owner: true, nav: true, load: load.settings, screen: 'ApiKeysScreen' }),
  route('/settings/features', { id: 'settings.features', group: 'settings', label: 'settings.features', tab: 'settings', nav: true, load: load.settings, screen: 'FeaturesScreen' }),
  route('/settings/shop-status', { id: 'settings.shopStatus', group: 'settings', label: 'settings.shopStatus', feature: 'shop', tab: 'settings', nav: true, load: load.settings, screen: 'ShopStatusScreen' }),
  route('/settings/store', { id: 'settings.store', group: 'settings', label: 'settings.store', feature: 'shop', tab: 'settings', nav: true, load: load.settings, screen: 'ShopSettingsScreen', section: 'store' }),
  route('/settings/payments', { id: 'settings.payments', group: 'settings', label: 'settings.payments', feature: 'shop.payments', tab: 'settings', nav: true, load: load.settings, screen: 'PaymentsScreen' }),
  route('/settings/shipping', { id: 'settings.shipping', group: 'settings', label: 'settings.shipping', feature: 'shop.shipping', tab: 'settings', nav: true, load: load.settings, screen: 'ShopSettingsScreen', section: 'shipping' }),
  route('/settings/tax', { id: 'settings.tax', group: 'settings', label: 'settings.tax', feature: 'shop', tab: 'settings', nav: true, load: load.settings, screen: 'ShopSettingsScreen', section: 'tax' }),
  route('/settings/checkout', { id: 'settings.checkout', group: 'settings', label: 'settings.checkout', feature: 'shop.checkout', tab: 'settings', nav: true, load: load.settings, screen: 'ShopSettingsScreen', section: 'checkout' }),
  route('/settings/bookings', { id: 'settings.bookings', group: 'settings', label: 'settings.bookings', feature: 'shop.bookings', tab: 'settings', nav: true, load: load.settings, screen: 'ShopSettingsScreen', section: 'bookings' }),
  route('/settings/files', { id: 'settings.files', group: 'settings', label: 'settings.files', feature: 'shop', tab: 'settings', nav: true, load: load.settings, screen: 'FilesScreen' }),
  route('/settings/test', { id: 'settings.test', group: 'settings', label: 'settings.test', feature: 'shop.checkout', tab: 'settings', owner: true, nav: true, load: load.settings, screen: 'ShopSettingsScreen', section: 'test' }),
  route('/settings/staff', { id: 'settings.staff', group: 'settings', label: 'settings.staff', feature: 'users', tab: 'settings', nav: true, load: load.settings, screen: 'StaffScreen' }),
]);
