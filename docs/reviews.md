# Reviews

On-site reviews stay off until `reviews.onsite` is switched on. Until then `POST /api/cms/reviews` and `GET /api/cms/reviews` are not served. The Google tab stays off until `reviews.google` is switched on.

A review is either about one product or about the business. Older rows have no scope: a row that names a product is read as a product review, and a row that does not is read as a business review. Reading does not rewrite the file.

`POST /api/cms/reviews` still accepts the old form fields (`product`, `rating`, `name`, `email`, `text`) and still answers `{ ok, message }`. A successful answer also includes `googleReviewUrl` (null when the site has no place id). The link is the same for every rating. A review with no product is stored as a business review. An empty honeypot field is ignored; a filled one is refused.

`GET /api/cms/reviews` is public. It lists approved onsite reviews and the real average of all of them for that scope. Google numbers stay in their own block. The public Google block is the place link, with `live: false`: the public list never carries Google review text. The admin Google tab shows live Google data (see below). The public JSON does not include the reviewer's email. The product page keeps the old `rating` object and adds `aggregateRating` only from approved onsite product reviews. A store that only has business reviews does not get `aggregateRating`.

A logged-in customer who bought the product is marked `verifiedBy: "account"`. This version has no signed review cookie of its own. `registerVerifier` is the place a later check can plug in; a test registers a stub that accepts one signed cookie and ignores any other. There is no request-token flow and no scheduler job for review requests.

Rejecting a review requires one of `spam`, `unlawful`, `personal-data` or `not-about-business`. Each real change keeps the previous status, reply, reason and featured flag on `history` (at most 20). Repeating the same change does not add another row. Featuring is refused unless the writer ticked `publishAsReference`. When it is allowed, the review is marked featured and handed to `registerReferenceHook` if one is registered. With no hook, nothing else is stored: there is no testimonial store in this version.

Slot names for a reviews block are exported from `server/view-models/reviews.js` as `REVIEW_SLOT_NAMES`. They are reserved for a later release and are not in the live slot list yet. `fillPage` still fills them when a page already has that markup.

The product form on the public page is unchanged. The API stores `publishAsReference: false` when the field is absent.

## Google tab (live, never stored)

`GET /api/cms/admin/reviews/google` (signed in, feature `reviews.google`) asks the hub (`GET /api/hub/google/reviews`, site key plus site credential) each time the tab opens and answers `{ live: true, mode, rating, count, url, reviews: [{ rating, text, author, publishedAt }] }`, or `{ live: false, reason, url }` with the place link when the hub route is off (404), busy (429, at most 300 calls a day per site), not live yet, unreachable, or the site has no place. Google's terms do not allow review text to be kept: the CMS has no cache, file, store or log line for it, the answer is `Cache-Control: no-store`, and the page keeps it in memory only. `test/reviews-google.test.js` loads the tab 50 times against a stub and scans the data folder and the log for a planted sentence.
