# Local service posts

Local posts stay off until two switches are on. `LOCAL_BLOG_ENABLED` must be `1` or `true`, and the feature `blog.autoPosts` must be effective. Without the environment value the job is not registered. While the feature is off, a check writes nothing. This CMS then asks Asoldi for its own service brief and writes up to 10 text-only posts a month. The town from that brief is mentioned at most twice. No cover image is set. Add one later in the blog editor, from the media library.

While the hub queue is on for this site (`blogQueue.enabled` is the boolean `true`), this writer does not run and does not call out. Those posts are pulled instead ([blog-auto.md](blog-auto.md)).

This does not link to other clients. The brief is only this site.

## Asoldi

`GET {hubUrl}/api/hub/local-blog-brief`

Headers: `Authorization: Bearer <LOCAL_BLOG_TOKEN>` and `X-Site-Key` set to this site’s key (`cms.config.json` or `CMS_SITE_KEY`).

`hubUrl` comes from `CMS_HUB_URL` or `cms.config.json`.

If the brief says Blog is off, or there is nothing real to write about, the job skips. A repeat topic is skipped. The ledger is `cms/local-blog.json` next to `posts.json`.

## Hostinger env

Paste these on the site. The hub cannot write that tab.

- `DEEPSEEK_API_KEY`
- `DEEPSEEK_MODEL` optional, default `deepseek-chat`
- `LOCAL_BLOG_TOKEN`
- `LOCAL_BLOG_ENABLED=1`

`createCmsRoutes` registers the scheduler job `blog.autoPosts`, which calls `runLocalBlogOnce` in `server/local-blog-job.js` about every six hours, and only when `LOCAL_BLOG_ENABLED` is set. It publishes at most one due post per check. The helper `startLocalBlogScheduler` in that file is not what a site runs.

`LOCAL_BLOG_LEGACY_JOB=off` (`0`, `false` and `no` also work, in any case) stops this job before it reads the store, the ledger, the hub or the model: nothing is written and nothing is called. It prepares for removing the job. Unset, empty or any other value changes nothing. The switch is separate from `blogQueue.enabled`; the queue-pull skip still applies on its own.

The first start also writes three published test posts when `posts.json` does not exist yet (`server/test-posts.js`). Each one has a test image in the media library and on the post. An existing posts file is not changed. Monthly posts still have no image.
