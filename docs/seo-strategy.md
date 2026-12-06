# Search on a client site

What this CMS serves for search, and what stays in the Website Maker repository. The notes below are the public rules the head, the sitemap and the pages are built to meet.

## What a result rewards

- Core Web Vitals are judged at the 75th percentile of real users: LCP at most 2.5 seconds, INP at most 200 milliseconds, CLS at most 0.1. They rarely outrank a more relevant page. How the filled page behaves under load is in [performance.md](performance.md).
- The mobile page is what is indexed.
- Local ranking is relevance, distance and prominence. The name, address and phone on the site should match the business profile. Structured data repeats those facts; it does not guarantee a rich result.
- A title of about 50–60 characters and a description of about 120–160 should describe this page and carry its main phrase once.
- A local page should say who runs the business, where it is, and what it offers.

## What this CMS serves

All of the head, sitemap, robots, redirects and host rules stay off until the seed is version 2 and its `seo` object has an integer `version` of at least 1. A version 1 seed drops the block. See [seo.md](seo.md).

| Piece | Where | Switch |
|---|---|---|
| Title, description, canonical, Open Graph, JSON-LD | [seo.md](seo.md) | active `seo` block |
| `sitemap.xml` and `robots.txt` | [seo.md](seo.md) | active `seo` block and a canonical origin |
| Redirects and staging `noindex` | [seo.md](seo.md) | active `seo` block |
| Product feed `GET /api/cms/feeds/google-products.xml` | [seo.md](seo.md) | `seo.productFeed`, off until switched on |
| Agreed phrases and measured keywords | [seo-keywords.md](seo-keywords.md), [analytics-seo.md](analytics-seo.md) | search tabs stay hidden until the hub sends a plain `seo` object |
| Posts pulled from the hub queue | [blog-auto.md](blog-auto.md) | `blog.autoPosts` and `blogQueue.enabled`, off until both are on |
| Local text posts | [local-blog.md](local-blog.md) | `LOCAL_BLOG_ENABLED` and `blog.autoPosts`, off until both are on; skipped while the hub queue is on |
| Partner page | [site-routes.md](site-routes.md) | `linkNetwork.enabled` and `seo.linkNetwork`, off until both are on |

The copy, the keyword research and the publish-time checks live in the Website Maker repository. This CMS serves the seed it is given and the hub blocks named above.
