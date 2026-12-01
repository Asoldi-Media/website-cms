# Asoldi CMS (website-cms)

Client CMS for each live site (`/admin` + `/api/cms`): users, shop, blog, media, analytics, email, site editor. Hub flags come from asoldi.com. Per-site data is on that Hostinger disk (`~/.asoldi-cms-data/<siteKey>`), not in Git.

Product overview: [CONTEXT.md](CONTEXT.md). Edit rules: [CONTRIBUTING.md](CONTRIBUTING.md).

Sibling repos:

- `../website-maker` — binds HTML + `cms.site.json` (Step 3). Does not patch this software.
- `../asoldi-website` — hub flags + CMS fleet trigger.

---

## Constraints

**Source** is `server/` and `client/`. `npm run build:admin` writes `admin-dist/`. Do not hand-edit `admin-dist/`.

**Do not rename** a purpose, schema key, slot, `data-cms-*` attribute, or `/api/cms` path. Add new ones. Feelers: [server/capabilities.js](server/capabilities.js). Slot contract must match Maker `lib/cms-content/hydrator-contract.js`.

**No TypeScript / extra compile step** for the package runtime. [docs/ai/layout.md](docs/ai/layout.md), [docs/ai/typescript-revert.md](docs/ai/typescript-revert.md).

**Maker vendor copy** (`website-maker/templates/hostinger-node-cms/vendor/client-cms`) is a ship snapshot, not source.

**`.env`** is local secrets. Do not commit or print values.

---

## Docs

| Topic | File |
|---|---|
| Package | [CONTEXT.md](CONTEXT.md) |
| Edit rules | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Layout | [docs/ai/layout.md](docs/ai/layout.md) |
| Local posts | [docs/local-blog.md](docs/local-blog.md) |
| Hub contract | [../website-maker/docs/cms-contract.md](../website-maker/docs/cms-contract.md) |

`npm test` · `npm run lint`
