# Privacy by default: analytics, cookies and embeds

From 2.3.0 every site starts with the least it can do without asking. Nothing here needs a setting.

## The visit tracker stores nothing in the browser

The script at `/api/cms/analytics/collect.js` writes no `localStorage` key and no cookie, and it sends no visitor id, session id or user agent. The server makes them:

- **Visitor key**: `HMAC(daySalt, ipHash + browser family + siteKey)`, 32 hex characters. The day salt is a random value in `cms/private/analytics-day-salt.json`. It changes at midnight in Oslo and the file is overwritten, so yesterday's keys cannot be linked to today's and a visitor counts once per day. `ipHash` is the site's salted address hash ([personal-data.md](personal-data.md)); the address itself is never written.
- **Session key**: the visitor key plus a counter that moves on after 30 minutes without an event. The counters are in memory; a restart can merge two visits of one visitor on the same day.
- **Device class**: `desktop`, `mobile` or `tablet`, stored on each event instead of the user agent. Rows written before 2.3.0 keep their `ua` and still count by it.
- **Time**: the server's clock, not the browser's.

Ids or a user agent in a payload from an older script are replaced, not stored. The script also removes the `asoldi_vid`, `asoldi_sid` and `asoldi_sid_at` keys an earlier version left in a visitor's browser.

Unique visitors are now per day by design; pageviews and visits match the old tracker.

### What the hub receives

`POST {hub}/api/hub/analytics/collect` carries the same events with the server-made `visitorId` and `sessionId`. The hub reads a device class from its `ua` field, so that field holds the class word (`mobile`, `tablet` or `desktop`) and no user agent leaves the site. The hub accepts these and the older payloads without change.

## Cookies

`cms_consent` records the visitor's choice: `{"v":1,"analytics":false,"marketing":false,"embeds":["www.youtube.com"]}` (180 days, first-party, readable by the embed script). It is a necessary cookie.

Every other cookie goes through `setVisitorCookie(res, req, name, value, { category })` in `server/consent/cookies.js`. It writes nothing when the category is `analytics` or `marketing` and the visitor has not granted it. A site may write the necessary cookies without asking: `cms_consent`, the cart (`asoldi_cart`, `asoldi_cart_count`) the customer account (`asoldi_account`) and the order reference after checkout (`cms_order_ref`). `setVisitorCookie` refuses the `necessary` category for any other name. `test/consent-baseline.test.js` fails when any other server file writes a cookie directly (`Set-Cookie`, `res.cookie(`, `document.cookie =`).

New cookies for attribution or experiments must use the helper.

## Embeds wait for a click

When a page is served, every cross-origin `iframe` is replaced by a placeholder that makes no request:

```html
<span data-cms-embed data-cms-embed-host="youtube.com" data-src="https://www.youtube.com/embed/..." ...>
  YouTube - [Vis innhold fra youtube.com] - [ ] Husk valget for youtube.com - Om informasjonskapsler
</div>
```

- Frames are found by origin, never by template markup. Same-origin frames, relative addresses, `srcdoc` frames and payment providers (`PAYMENT_HOST` in `server/consent/hosts.js`) are left alone, as are frames inside comments, scripts and styles.
- `class`, `style`, size and the attributes in `EMBED_ATTRS` are kept and put back on the frame after the click. The text follows the page's `<html lang>` (Norwegian, or English for `en`).
- The link to the cookies page appears when the site has a legal page whose route names cookies or privacy.
- `/api/cms/consent-embeds.js` swaps the frame in on a click. With "Husk valget" ticked it posts the host to `POST /api/cms/consent/embeds`, which adds it to `cms_consent`; later visits load that host at once.
- The editor (`?asoldi-edit=1`) is not rewritten. A page without such a frame is served byte for byte as before.

## Publish-time scan

`scanThirdParty(html, { siteHost })` in `server/consent/scan.js` lists what a page would request from other hosts: `script`, `iframe`, `font`, `stylesheet` and `pixel` entries with the host, the address and whether the host is a known tracker. Payment frames and the site's own host are not listed. A page that loads nothing from other hosts gives `[]`. It is meant for a publish gate to show as a warning; no gate calls it yet (the site maker's publish guard is to call it after the vendor sync) and it never blocks. It reads markup only: inline loader snippets (script bodies), third-party `<img>` that is not a tracking pixel, `srcset`, video/audio sources, `object`/`embed` and `url()` in style attributes are not listed. A frame is found by its `src`, or, when that is not an http(s) address (`about:blank`, a `data:` URL), by the first http(s) address in a `data-*` attribute; numeric character references in addresses are decoded.

`server/consent/hosts.js` holds the tracker host pattern, copied from the site maker's import step so both sides agree on what a tracker is.

## Meta conversions

A paid order can be sent to Meta when the feature `integrations.metaCapi` is switched on. It is off until then, and the registry default is off. The marketing choice in this banner is what allows the purchase to be sent. The e-mail checkbox is a different consent and is not read for it. See [meta-capi.md](meta-capi.md).

## Checks

- `npm test` (`test/consent-baseline.test.js`): the tracker in a fake browser, the keys, the cookie helper and its grep, the embed rewrite and runtime, the scan, and the served page. Set `CMS_TEST_HUB_DIR` to a hub checkout to also run the hub ingest check.
- `node scripts/consent-baseline-smoke.mjs [--preset <id>]`: Playwright on every preset site (0 `localStorage` keys, only necessary cookies, no request to the embed hosts before a click, old keys removed). `--shots <dir> --label before|after` saves screenshots at 1440 and 390 px; `--root <folder>` serves another checkout for the "before" shots.
