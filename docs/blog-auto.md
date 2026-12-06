# Automatic posts

A site can take finished posts from the hub and publish them on its own blog. The pull stays off until it is switched on. Nothing here runs unless three checks all pass:

1. The cached site config has `blogQueue.enabled` set to the boolean `true`. A missing field, an old hub, or the string `"true"` is off.
2. `blog.autoPosts` is in effect for this site.
3. This site's hub credential is enrolled.

The pull reads the cache. It does not call the hub to find out whether the switch is on. While the switch is off it adds no hub calls, and the public pages stay as they were.

## When it runs

The scheduler job `blog.queuePull` runs about every six hours, and once after start. If any check above fails, that tick is skipped and no job state is written. A second run in the same process waits for the one already going. Two processes share the scheduler lock, so they do not pull at the same time.

While the cached site config has `blogQueue.enabled` set to boolean `true`, the local writer (`local-blog-job.js`) does not run and does not call out, even when this site's credential is not enrolled.

## Hub contract

Calls send `x-site-key`. The existing hub credential helper adds `x-site-credential` on the configured hub. No new secret is stored. Every call carries `AbortSignal.timeout` of 15 seconds. The body is read as text, at most 1 MB (1 048 576 bytes, including when the response is read with `text()`), and then parsed. A larger body is a failed pull and stores nothing.

`GET {hub}/api/hub/sites/me/blog-queue`

`200` `{ "items": [ ... ] }` pulls those items. A 200 whose body cannot be read, or whose JSON has no `items` array, fails the pull and is logged. `404` means there is nothing to pull (not an error). A 404 is logged once per day at debug level and no other queue route is tried. `401`, `5xx` and a network failure skip this tick and create nothing. At most 20 items are read. A longer list is logged and the rest is left. HTML is cut at 100 000 characters and the title at 300.

An item:

| Field | Use |
| --- | --- |
| `id` | Stable id. Stored on the post as `auto.itemId`. |
| `status` | `ready` is published. `ready-client` (Asoldi has signed, the client still has to approve) is stored as pending. Anything else is not stored. It is acked `ack-failed` when the id and the hash are valid, and only logged otherwise. |
| `contentHash` | Exactly 64 lowercase hex characters. The ack echoes this string unchanged. Any other value is not stored and is not acked. |
| `title` | Required. |
| `html`, `excerpt`, `slug`, `keyword`, `rel`, `approval`, `createdAt` | `html`, `excerpt` and `slug` are stored. `keyword`, `approval` and `createdAt` are not. |
| `allowedExternalDomains` | Hostnames an https link may use. At most one external link is kept. Without this field, no external link is kept. |
| `rel` | Applied only to that external link. A `rel` written in the HTML is ignored. |

`POST {hub}/api/hub/sites/me/blog-queue/{id}/ack`

`{ "status", "slug", "contentHash" }`. `contentHash` is the item's hash, unchanged. A hash that is not 64 lowercase hex characters is not stored and is not acked. `status` is `published`, `pending-client` or `ack-failed`. `ack-failed` also sends `reason` (at most 200 characters, control characters removed) and `blockedTerms` (at most 20, each 1–80 characters, trimmed, empties and duplicates dropped) when a regulated claims check refused the item. A body that sanitises to nothing is not stored and is acked `ack-failed`. That refusal is logged once and is not retried in silence. An ack that does not land is marked owed on the tombstone (`id`, `contentHash`, `status`, `slug`). The next tick sends owed acks first. What the answer does to an owed ack:

| Answer | Owed ack |
| --- | --- |
| 2xx | cleared |
| 400 | cleared, logged once without any secret (the hub will not take that body) |
| 404 with `{ "code": "not_found" }` (the hub no longer has the item) | cleared |
| 404 without a hub code (a proxy or a broken deploy) | kept |
| 409 | cleared |
| 404 with `{ "code": "disabled" }` (hub paused, or this site is off its allow list) | kept |
| 401, 403 | kept |
| 429 | kept, and no more acks are sent in this tick. A `Retry-After` in seconds (at most 24 hours) is honoured by the next attempt |
| 5xx, 3xx, a network error | kept. A network error also stops the rest of this tick's acks |

The flag is cleared only when the tombstone still has the status and hash that were sent. An ack that became owed during the await survives. The post is left in place and is not created a second time. An item with no title, or a status other than `ready` / `ready-client`, is not stored. When the id and the hash are ones the hub accepts, it is acked `ack-failed`; otherwise it is only logged.

The `published` ack of a post stored pending is decided from the tombstone, not from the edit that published it. At the start of each tick, every pulled post that is published now while its tombstone status is not `published` gets the tombstone status `published` and an owed ack `{ "status": "published", "slug", "contentHash" }` with the same hash. This covers pending, then draft, then published; a scheduled time that came due; a restored revision; a publish while the pull gate was off; and an ack that met a hub `disabled` 404. When the client publishes through the editor, the same mark is written at once (also while the gate is off, with no hub call), and the ack goes out after the answer to the editor. A slow or unreachable hub does not delay that answer. The hub counts a pending-client item in its approval backlog (three of them stop automatic posts for the site) until it gets this ack.

The slug of a pulled post is at most 120 characters (the hub refuses more than 180), also when the CMS builds it from the title.

The same hash only acks. A new hash updates the post only when the post is unchanged since the pull (the stored fingerprint from `postFingerprint`). A post the client edited is left as it is and only acked. A draft is never moved to published. The slug is kept on an update. A post the client deleted is not created again: the item id, content hash, pull time and fingerprint are kept in `cms/blog-queue-tombstones.json` for 365 days, and the item is acked with its last status. A later delivery the claims check refuses does not replace that record. The refused hash is stored beside it as `refusedHash`, later pulls ack `ack-failed` for that hash, and the deleted post stays deleted. An item is marked refused only when no post was ever stored.

`PUT {hub}/api/hub/sites/me/blog-settings`

`{ "cadence": 0 | 1 | 2 | 3 }`. The number is how many posts per week the editor chose, as a JSON number. The hub decides which items are ready. A successful write is also kept on this site (`cms/blog-auto.json`).

The editor's list reads and writes this through `GET` and `PUT /api/cms/admin/blog/auto` as `postsPerWeek`, and only when the feature is in effect. Signed-out calls get 401. PUT is the site owner only (403 for other staff). The feature being off, or the site not being enrolled, is 404 and does not call the hub. The switch being off is `{ "enabled": false, "postsPerWeek": null }` for GET and 404 for PUT, still with no hub call. A value other than 0, 1, 2 or 3 is 400 and does not call the hub. GET calls `GET {hub}/api/hub/sites/me/blog-settings` and answers 200 `{ "enabled": true, "postsPerWeek" }` with that `cadence`. When the call fails, the answer is the last cadence saved on this site (`cms/blog-auto.json`), or `null` when none has been saved, so the 0-3 control stays on screen.

## HTML

`server/seo-sanitize.js` keeps `h2`, `h3`, `p`, `ul`, `ol`, `li`, `a`, `strong` and `em`. A link stays only when the href is a route this site serves (a route key the seed names, a seed page, or a path from `listContentRoutes`; no `..`, no scheme, no query string kept) or `https` on a hostname in `allowedExternalDomains` (no userinfo, no port other than 443). Without that field, no external link is kept. Other tags are removed. The contents of `script` and `style` are removed with the tag. An open `<a>` is closed at every tag other than `a`, `strong` and `em`. An open `strong` or `em` ends when a block tag starts, so it cannot wrap the next paragraph. `h2` and `h3` become heading blocks. The heading text is stored escaped, and the page renders it as a heading. Paragraphs and lists become text blocks. The item's `rel` is applied to the first external link only, limited to `noopener`, `noreferrer`, `nofollow`, `sponsored` and `ugc`. A client edit of a pulled post uses the rich-text tags plus `rel` on links, so `br`, `h4`, tables, `b` and `i` stay. Ordinary rich text does not keep `rel`.

The stored marker is `auto: { itemId, contentHash }`. A save from the editor cannot set or clear it. It is not part of the public post.

## Regulated sites

A site whose compliance section says it is regulated keeps the usual post rule. A `ready` item is still handed in as published, and the rule stores it as pending until someone approves it. Until then it is not on the blog and not in `/sitemap.xml`.

## Time

`publishedAt` is the UTC instant of the site clock. The page shows that instant in the site's language. The value on disk does not shift with the time zone.
