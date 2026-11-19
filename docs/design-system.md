# Admin design system

Every admin panel is built from the primitives in `client/ui/` and talks to the API through `client/api.js`. Panels move onto them one task at a time (the panel table in the CMS plan); a moved panel has no hex colour classes, no raw `fetch(`, and no `alert(` or `confirm(`.

## Tokens

`client/ui/tokens.css` defines the colours, radius, shadow, font, motion and focus ring as CSS variables. `tailwind.config.js` maps them to classes:

| Class | Use |
|---|---|
| `bg-canvas`, `bg-surface`, `bg-surface-2` | page, cards, subtle fills |
| `text-fg`, `text-muted` | text, secondary text (both at least 4.5:1 on every surface) |
| `border-subtle`, `border-strong` | dividers, input edges (input edges at least 3:1) |
| `bg-accent-strong text-accent-contrast` | primary buttons (white on the strong accent, 5.2:1) |
| `border-accent`, `text-accent` | marks and indicators in the brand orange (never under text) |
| `bg-<tone>-soft text-<tone>-text` | badges and banners for `success`, `warning`, `danger`, `info`, `neutral`, `accent` |
| `rounded-cms`, `rounded-cms-sm`, `shadow-cms`, `font-cms` | shape and type |
| `cms-focus` | the shared 2 px focus ring (keyboard focus only) |

The brand orange `#ff5b00` reaches only 3.1:1 with white text, so filled buttons use `--cms-accent-strong`. A site's own accent (settings `general.adminAccent`) goes through `accentTokens()` in `server/ui/color.js` (under `server/` because the server checks a saved accent with it), which keeps the same contrast rules or returns null (default accent).

## Primitives

Import from `client/ui/index.js`:

- **Actions:** `Button`, `IconButton` (always labelled), `Menu`
- **Layout:** `Page`, `Card`, `Section`, `Stack`, `Tabs` + `TabPanel`
- **Fields** (controlled only, labelled, hint and error wired by id): `Field`, `Input`, `Textarea`, `Select`, `SearchInput`, `NumberInput` (decimal comma), `MoneyInput` (minor units, shows `1 499,50`), `DateInput`, `DateRange`, `Toggle`, `Checkbox` (with mixed state), `Radio`, `RadioGroup`, `Combobox`, `TagPicker`, `ProductPicker`
- **Overlays:** `Modal`, `Drawer`, `ConfirmDialog` and `useConfirm()` (instead of `confirm()`), `Popover`, `Tooltip`. Modal and Drawer move focus inside, trap Tab, close on Escape and return focus.
- **Feedback:** `ToastProvider` + `useToast()` (instead of `alert()`), `Banner`, `EmptyState`, `Skeleton`, `SaveBar` + `useDirty(initial, current)` (leave guard for the router and the browser)
- **Data:** `DataTable` (search, filter chips, sortable headers, server pagination, row selection with a bulk bar, cards below 768 px), `Pagination`, `FilterChips`, `StatusBadge` (never shows a raw enum), `Badge`, `LockBadge`, `KpiTile`, `Sparkline`, `Thumbnail`, `Calendar` (day and week, resource columns, list below 768 px)

Pure helpers behind them are tested on their own: `money.js`, `table-model.js`, `calendar-model.js`, `dirty.js`, `keys.js`, `focus.js`, `toast-bus.js`, and `server/ui/color.js`.

Built-in texts of the primitives (close buttons, pagination, empty tables, calendar controls) come from `client/i18n`, so they follow the admin language; Norwegian is the default. The shell, routes and language are described in [admin-shell.md](admin-shell.md).

## API calls

`client/api.js` is the only place that calls `fetch`:

```js
import { api } from '../api.js';
const orders = await api.get('/shop/admin/orders?page=2');
await api.put('/features', { rev, set: { 'shop.discounts': false } });
```

It adds the session token, sends and parses JSON, and handles errors in one way: 401 signs out (`onUnauthorized`), 403 `feature_off` shows "ikke aktivert" and refreshes the features (`onFeatureOff`), anything else shows a toast and throws `ApiError`. Pass `{ quiet: true }` to handle an error yourself. The shell sets the hooks once with `configureApi()`.

## Gallery (`#/__ui`)

`/admin/#/__ui` renders every primitive with fixed sample data. It is shown only to Asoldi support (SSO) and local sessions (`GET /api/cms/admin/me` returns `support: true`); everyone else gets the normal admin.

Checks:

- `npm test` renders every primitive to HTML and checks names, labels, ids, ARIA references, token contrast and the source rules above (`test/ui-primitives.test.js`, `test/ui-models.test.js`, `test/admin-api.test.js`).
- `npm run build:admin && npm run test:ui-gallery` opens the gallery in Chromium. The keyboard, axe and screenshot checks are shared with `npm run test:admin` (`scripts/admin-smoke/gallery.mjs`): every interactive primitive is operated from the keyboard and the result is checked, overlays trap focus, the focus ring is visible, axe reports no serious or critical violations at 1440 and 390 px (including with an overlay open), and two screenshots stay within 0.1 % of each other (saved to `test-results/ui/`, a `baseline-ui-gallery-1440.png` there is compared too). See [docs/admin-testing.md](docs/admin-testing.md).

On the operator PC the browser check runs in a throwaway container next to the Maker's browser:

```sh
npx vite build --outDir <tmp>/ui-dist --emptyOutDir
docker run --rm --name cms-ui-smoke --network website-maker_appnet \
  -v "<repo>/scripts:/app/scripts:ro" -v "<tmp>/ui-dist:/dist:ro" -v "<tmp>/ui-out:/out" \
  -v website-maker-dev-node-modules:/maker/node_modules:ro -w /app node:20-bookworm-slim \
  node scripts/ui-gallery-smoke.mjs --dist /dist --cdp http://<browser-ip>:9222 \
  --public-host cms-ui-smoke --modules /maker --out /out
```
