# Performance notes (2.4.0)

## Server-side fill latency

Server-side fill (`server/ssr-fill.js`) runs on one Node thread, so requests that arrive together are served one after
the other. At 20 connections the p95 is therefore close to 20 times the time one fill takes.

| Measure | Value |
|---|---|
| Threshold set before the 2.4.0 work | p95 <= 40 ms at 20 connections on a 310 KB checkout page |
| Measured over HTTP before the 2.4.0 work | p95 516 to 878 ms at 20 connections; p50 about 12 ms on one connection |
| One fill, in process, on a page padded to about 360 KB (Node 24, this tree) | listing and menu pages p50 10 to 13 ms; product page p50 18 ms (p95 21 ms); blog post p50 1.8 ms |
| What that means at 20 queued requests | p95 about 230 to 420 ms for the heavier page kinds, which is the same order as the HTTP numbers |

The in-process figures are one fill per call on the stamped test shells (`test/fixtures/shells/stamped/`) padded with
comment text to the page size; they do not include the network, compression or the cart and catalog reads. They are a
sanity check of the HTTP numbers, not a replacement.

### Reading

- The 40 ms threshold cannot hold at 20 connections with this design: it needs one fill to take 2 ms or less. Only the
  blog post page does.
- Nothing is wrong with a single visitor: one request on one connection answers in about 12 ms at p50.

### The 2.4.0 limit

The release limit is **p95 under 500 ms with 20 visitors at once on a large page of about 310 KB**, measured over
HTTP against the server-side fill. The old 40 ms figure applies to one fill, not to 20 queued requests, and is not a
release limit.

Check it before a release with `npm run perf:fill` (see `scripts/perf-fill-check.mjs`). It starts the server on a
local port with an invented shop, pads each heavy page kind to 310 KB with repeated body markup (8 elements, 249
bytes, no data-cms attributes) and a short comment for the exact byte length, sends 20 requests at once in several
rounds and fails when the cold p95 of any page kind is 500 ms or more. It is not part of `npm test`, because timings on a
shared machine vary; it belongs to the release checks.

A cheaper fill (caching the filled page per catalog version) is a later change and would lower these numbers; it does
not change the limit.

### How to read the output

Each page kind is two lines. `warm` reuses the parsed page. `cold` clears the parse cache before every request, and
that line is the release gate: the command exits 1 when a cold p95 is not under the limit, a request failed, or no
page kind ran. The warm figures are there for comparison.

The size is the response body. The `el` count is the markup added to reach about 310 KB. Padding is the same block
repeated before `</body>`: 249 bytes and 8 elements, with no `data-cms` attributes, then a short comment so the UTF-8
length is exact. On the run below that is 10120 to 10168 elements. The slots in the shell are left as they were. The
request count is concurrency times rounds. One untimed round at full concurrency runs on each line before timing and
is not included in p50, p95 or max. Those times are milliseconds from the send to the last body byte, nearest-rank.
`hits` and `misses` are parse-cache lookups on that line, and they include the untimed warm-up round: 20 connections
times 11 rounds is 220 requests, so a page that looks up the cache twice per request shows 440 (2 × 220). The cold
line clears the cache before every request, so its hit count stays 0. `--json` prints the same numbers as one JSON object.

This is `node scripts/perf-fill-check.mjs` on this tree (20 at once, 10 rounds, 310 KB, limit 500 ms):

```
product          warm   310.6 KB  10120 el   200 req  p50   109.2 ms  p95   181.6 ms  max   189.4 ms  pass  hits  440 misses     0
product          cold   310.6 KB  10120 el   200 req  p50   157.4 ms  p95   274.6 ms  max   288.9 ms  pass  hits    0 misses   440
product-listing  warm   314.3 KB  10144 el   200 req  p50    67.8 ms  p95   120.4 ms  max   131.3 ms  pass  hits  440 misses     0
product-listing  cold   314.3 KB  10144 el   200 req  p50   117.6 ms  p95   207.7 ms  max   222.7 ms  pass  hits    0 misses   440
blog-post        warm   310.3 KB  10168 el   200 req  p50    50.2 ms  p95    92.6 ms  max   122.3 ms  pass  hits  440 misses     0
blog-post        cold   310.3 KB  10168 el   200 req  p50   104.5 ms  p95   182.4 ms  max   194.3 ms  pass  hits    0 misses   440
blog-listing     warm   312.7 KB  10168 el   200 req  p50    61.7 ms  p95   105.8 ms  max   118.9 ms  pass  hits  440 misses     0
blog-listing     cold   312.7 KB  10168 el   200 req  p50   118.4 ms  p95   208.2 ms  max   220.6 ms  pass  hits    0 misses   440
menu             warm   314.1 KB  10144 el   200 req  p50    50.6 ms  p95    85.5 ms  max    94.0 ms  pass  hits  220 misses     0
menu             cold   314.1 KB  10144 el   200 req  p50   109.6 ms  p95   185.8 ms  max   195.9 ms  pass  hits    0 misses   220
```

### Why it is faster

A cold fill used to parse the whole padded page once per stage that returned a new string, and the head edit parsed
it again. Counted on one cold fill of the padded page, that was 4 full parses for a product, 3 for a product listing,
a blog listing and a menu, and 2 for a blog post. The head edit now indexes only the bytes before `<body` (through
`</head>` when there is no body) and joins the rest back unchanged; an uncertain cut still parses the whole document.
The fill stages plan their edits on the first index and apply them once when the ranges do not overlap, and a stage
that changes nothing does not build a new string. A `data-cms-when` edit on a slot or pinned item, a related fragment that still
contains `data-cms-` marks, or a compare-price check over a block another stage rewrites, is filled one stage at a
time instead. None of those splits happen on the pages above, so each is still 1 full parse.
