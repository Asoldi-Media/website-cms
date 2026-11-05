# Changelog

## 2.3.0 (unreleased)

- Website forms can bind a terms or privacy checkbox to the new `termsAccept` lead key: the lead records `termsAcceptedAt` and its marketing consent stays unchanged. Each bound form in `cms.site.json` may carry `consentEvidence` (the box, heading and button text the visitor saw). Existing seeds and forms work as before.
- An inbox form whose field map names a consent or terms box keeps the answer as an extra field (`yes` or `no`) on the submission.
- Admin: a new shell with deep links (`#/orders`, `#/settings/payments`, ...), a menu built from the site's features and the user's rank, a top bar and drawer on phones, and panels that load when opened. It opens on `#/home`; Stripe and PayPal onboarding return to `#/settings/payments`. The social sync placeholder is gone. Without `GET /api/cms/features` (404) the menu comes from the hub flags as before; when that request fails for another reason the admin keeps the menu it shows, or offers a retry. `@damianhch/client-cms/ClientCMS` renders the new shell and brings its own stylesheet (`admin-dist/client-cms.css`), which applies only while the admin is mounted, so a React host needs no Tailwind setup for it; existing panels work as they did. While mounted it adds its own `noindex` robots tag, also next to a host page's own robots tag, and on leaving it gives the host its `<html lang>`, title and robots back; pressing Back from the admin to a host page leaves that page's address alone. Collection, content and change-request links (`#/collections/:id`, `#/content/:type/:id`, `#/requests/new`) keep their address ahead of their screens. A module switched off in Funksjoner shows "Ikke aktivert" with a link back there. See [docs/admin-shell.md](docs/admin-shell.md).
- Admin in Norwegian (default) or English: each user picks a language in the user menu, saved with `PUT /api/cms/admin/me { lang }` and returned by `GET /api/cms/admin/me` and the user list. The shell, the home page with its shop overview, every settings page and the shop pages for bookings, customers, subscriptions, reviews and abandoned checkouts are translated; the other panels follow as they are rebuilt. Dates, times and amounts show in the chosen language, dates and times in Oslo time on a 24-hour clock.
- The admin's first load drops from about 2 MB of JavaScript (the email template editor was preloaded on every page) to under 300 KB. The email template editor loads only on its own page and no longer reports usage to its maker.
- `dev-server.mjs` can take its site config from a JSON file (`CMS_DEV_HUB_CONFIG`, local development only). New checks: `npm run test:ui-lint` (admin texts) and `npm run test:admin-shell` (the admin in a browser).

## 2.2.2 (2026-10-23)

- Hub calls carry a site credential next to the site key: 32 random bytes made once in `cms/private/secrets`, sent only to the configured hub. The site enrolls it on its own (the hub checks it by asking the site's domain for `/api/cms/hub-enroll-proof`), and makes a new one after the hub revokes it. Payments, the client admin password from the hub and heartbeat details need an Asoldi hub that accepts the credential. See [docs/security.md](docs/security.md#hub-calls).
- Shop calls to the hub, the hub analytics calls and the Asoldi sign-in check send the credential too.

## 2.2.1 (2026-10-23)

- Asoldi sign-in links are checked with Asoldi before use (needs an Asoldi hub that offers the check). See [docs/security.md](docs/security.md).
- Sites upgraded from 1.7.x keep their admin sessions; the secret and first admin login move into `cms/private/secrets`.
- New admin and staff passwords need at least 8 characters and may not be a common default.
- Sign-in limits keep their counts for real usernames when the table is full, and the shop's own limits use the same client address as sign-ins.
- An Asoldi sign-in completes even when its audit entry cannot be written, and the heartbeat reports an https admin address for public hosts.

## 2.2.0 (2026-10-23)

- Admin: new look, a Pages panel, and a shop menu with Features (Timer, Rabatter, Gavekort, Abonnement, Omtaler, Forlatte kasser). A module a site never set stays on; switching it off in Settings → Features hides it.
- Content: CMS fallback pages for `/blog` and `/products`, post excerpt and featured image, `GET /api/cms/content-pages`, `GET /api/cms/capabilities` and `DELETE /api/cms/leads/:id`.
- Admin access: sessions expire, sign-in attempts are rate limited, and each site keeps its own secrets in its private data folder. See [docs/security.md](docs/security.md).
- Hub: calls send `x-site-key`; the heartbeat reports the package build and how sign-ins reach the site (no addresses).
- `dev-server.mjs` works with Windows paths and opens the admin without a password on 127.0.0.1.

Earlier versions: see the git log.
