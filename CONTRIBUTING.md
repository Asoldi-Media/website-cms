# Contributing

Edit `server/` and `client/` only. They are the source. `npm test` runs the node tests. `npm run lint` checks those two folders. `npm run build:admin` rebuilds `admin-dist/` after a client UI change that HTML sites serve.

Read `docs/ai/layout.md` before moving a module. Read `docs/ai/typescript-revert.md` before introducing a compile step or TypeScript.

## JSDoc

Keep it to one or two lines.

- A file starts with a block that says what the file is for.
- An exported function gets one line when the name does not already say what it returns or what it refuses.
- Contract files (`capabilities.js`, `site-seed.js`, `cms-slot-contract.js`, `slot-map.js`, `forms.js`) name the website-creator file they must match.
- Do not add `@param` or `@returns` lists.
- Do not comment an obvious local.
- Do not put a block comment inside a browser-runtime template string. A backtick there ends the string.

`npm run lint` warns when an exported function has no JSDoc description. Warnings are the reminder. They are not a second type system.

## Website Creator contract

`server/capabilities.js` is the feeler list Step 3 may bind to. `server/cms-slot-contract.js` matches `lib/cms-content/hydrator-contract.js` in website-creator.

Do not rename a purpose, schema key, slot, `data-cms-*` attribute, or `/api/cms` path. Add new ones. Removing or renaming one is a major version.

`cms.site.json` and `createCmsRoutes({ hubUrl, siteKey, dataPath, siteSeed, siteSeedPath, publicPath, adminSecret })` stay as they are.

## Public repo scan

This repo is public. `scripts/security/secret-scan.mjs` refuses secrets, values from local `.env` files, retired secrets, client personal data (e-mail addresses outside `example.*` and test domains, phone numbers), internal planning words (task and area ids, planning branch and batch names) and files that hold secrets or client data. It never prints a matched value.

- `npm run hooks:install` once per clone. `pre-commit` scans the staged lines (with the public rules while the committed `scripts/security/scan-profile.json` says `public`), `commit-msg` the message, and `pre-push` every pushed commit and message (merge commits included) and the message of a pushed annotated tag, then runs `npm test`. A planning word that one pushed commit adds and a later one rewords is still refused, because every commit is published; a release tag at a pushed commit only adds its message.
- `--redact <dir> [--apply]` replaces the secrets in a folder outside the repos with `<redacted:KEY>`; the originals go to `~/.asoldi-secrets/redact-backups` (or `--backup-dir`), never into the folder.
- `npm run scan:public` lists every finding in the tracked files.
- `npm run scan:ratchet` checks the tracked files against `scripts/security/plan-id-offenders.json` and `scripts/security/client-data-offenders.json`. `test/secret-scan.test.js` does the same in `npm test`: a new file with a finding or a higher count fails, a lower count passes. Lower the lists with `node scripts/security/secret-scan.mjs --tracked --ratchet --shrink`; never raise them.
- Test fixtures use `example.com` or `.test` addresses, fixture numbers with `0000`, and values that look fake. A fixture value that must look real goes in `.secret-scan-allowlist.json` as a `fixtureValues` entry (its sha256 and a reason).

The scanner files are the same in asoldi-website, website-cms and website-maker; change them in asoldi-website and copy them. The two cleanup scripts there (`neutralize-plan-ids.mjs`, `scrub-client-data.mjs`) take `--root` to run on this repo.
