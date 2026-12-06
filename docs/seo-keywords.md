# Agreed keywords

The Website Maker repository researches the phrases a site should be found for and keeps the agreed list. This CMS does not research phrases, does not call a keyword vendor, and does not store that list or its call log.

What this CMS stores and serves:

- Each product and each post can keep an `seo` object (title, description, image, `noindex`). The content head uses a post or product `seo.title` and `seo.description` when they are set. See [seo.md](seo.md).
- The hub content bank may include `seo.keywordPlan` with `primary`, `local` and `secondary` phrases. Analytics goals take at most five of those, in that order, as the map keywords (`phrasesFromKeywordPlan` in `server/analytics-insights.js`). Raw rows are not stored.
- The analytics search tabs show the keywords the hub measured. This CMS does not edit that list. The tabs stay hidden until the hub sends a plain `seo` object. See [analytics-seo.md](analytics-seo.md).

The `analytics` feature must be on before `GET /api/cms/analytics/overview` answers. There is no separate keyword-research switch on this CMS.
