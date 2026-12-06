# Analytics search block

The two search tabs stay off until they are switched on. `GET /api/cms/analytics/overview` needs the `analytics` feature (otherwise 403). The tabs themselves appear only when that answer's `seo` field is a plain object. The CMS does not store the block and does not keep a previous one, so a hub that omits it leaves the tabs hidden.

`GET /api/cms/analytics/overview` (signed in, same analytics gate as before) adds one field, `seo`, taken from the hub analytics answer.

`seo` is `null` when the hub omits it, sends a blank value (`null`, `false`, `0`, `""`), or the hub call fails. Every other field of the overview is unchanged, and the analytics page keeps the same tabs it has today. The CMS does not call a new hub route and does not store the block: it is not a personal-data store, and a later request with no block does not keep the previous one.

A plain object opens two tabs. An array or a text value is sent to the browser as `null`, so the tabs stay hidden.

Before a plain object is sent to the browser it is cut to the fields below. Any other key is dropped, including a name, a note or an e-mail planted on the block, on a keyword, on an assistant or on a report.

- Top: `cadenceDays` (finite number), `lastRunAt`, `nextRunAt`, `locationLabel` (strings), `keywords`, `reports` (arrays).
- Each keyword: `keyword` (string), `google`, `aiOverview`, `chatgpt`, `googleAiMode`, `maps`. `chatgpt` and `googleAiMode` are the assistant checks. `null` stays `null`. A row that is not an object is dropped.
- `google`: `position`, `previousPosition`, `delta` (finite number or `null`), `depth` (finite number), `url` (string).
- `aiOverview`: `shown`, `cited` (boolean or `null`), `url` (string).
- Each assistant: `mentioned`, `cited` (boolean or `null`), `url` (string).
- `maps`: `position` (finite number or `null`).
- Each report: `id`, `kind`, `periodFrom`, `periodTo`, `createdAt` (strings), `summary` (strings only), `keywords` (same shape as above), `traffic`, `commerce`.
- `traffic` and `commerce`: only `visits`, `uniqueVisitors`, `pageviews`, `bounceRate`, `sessions`, `orders`, `revenue`, `conversionRate`, `aov`, `unitsSold`, `customers`, and only when the value is a finite number or a boolean. `commerce: null` stays null. A string such as `customerEmail` does not reach the browser.

Dates and times are shown in Europe/Oslo. A Google position that is missing, not a finite number, or 0 or below is "Ikke blant de {depth} første" (depth is 10 or 20; anything else counts as 20). A real position is drawn as #N. The change column uses the previous and current position, not a signed number: "Opp N" when it moved up, "Ned N" when it moved down, "Uendret" when it is the same, "Ny" when there is a position and no previous one, "Ute av topp {depth}" when the previous position is gone, and a dash only when both are missing. AI overview is Vist, Ikke vist, or Ukjent, plus Sitert or not. ChatGPT and Google AI mode are Nevnt / Sitert, or Ikke sjekket when the hub sends `null`. Each keyword row is marked as a spot check (stikkprøve): the AI figures are a sample, not a full count.

The Google og AI tab also shows the last measurement (Sist målt), the next measurement (Neste måling), the place (`locationLabel`) and the cadence when `cadenceDays` is a whole number from 1 to 366. Seven days is shown as "Hver uke".

Rapporter lists the reports in the order the hub sent them (newest first). At most 6 are drawn. The open report shows its summary lines, the same keyword rows, then traffic and sales. Rates (`bounceRate`, `conversionRate`) are percents from 0 to 100 with one decimal, as the hub computes them, and are shown as they are (0.8 is 0,8%). Money (`revenue`, `aov`) is kroner. Other numbers are plain counts. The bounce label is Avvisningsrate.

Only `http` and `https` URLs without a username or password are shown, as the original trimmed text (Norwegian letters stay as written), and only when they are at most 300 characters. Anything else, including `javascript:`, is dropped. Keywords are capped at 100 on screen.

The texts live in `client/panels/analytics/nb.json` and `en.json`.
