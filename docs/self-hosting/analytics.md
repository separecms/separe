---
updated: 2026-12-25
---

# Analytics

See how a project's API is used: how many requests it gets and from whom, how fast it answers, which GROQ queries are frequent or slow, what fails, what the [firewall](firewall.md) blocked, and what AI agents do over MCP. Use it when the website feels slow, something fails, or you want to know who calls the API.

The data stays on your server. Read it in the Studio under **Analytics** (the sidebar's Insights section), over HTTP, or through an agent. For process metrics in Prometheus, read [Performance and caching: monitoring](performance-and-caching.md#monitoring) instead.

> **Optional module.** Analytics is off until an instance admin turns it on in **Server admin › Modules & plugins**, with `separe-server instance on analytics` on the server, or with the `modules` section of MCP `update_settings` with `scope: "instance"`. While it is off, its screens, routes (`404 module_disabled`) and MCP tools are hidden. See [Optional modules](modules.md).

**On this page**

- [What is recorded](#what-is-recorded)
- [Where requests come from](#where-requests-come-from)
- [The Studio](#the-studio)
- [Requests: browsing and debugging](#requests-browsing-and-debugging)
- [Media traffic](#media-traffic)
- [Request ids](#request-ids)
- [What is redacted](#what-is-redacted)
- [Reading a slow site](#reading-a-slow-site)
- [The query detail page](#the-query-detail-page)
- [Query fingerprints](#query-fingerprints)
- [Agents and MCP](#agents-and-mcp)
- [Settings](#settings)
- [Alerts](#alerts)
- [Erasing analytics data](#erasing-analytics-data)
- [Instance analytics](#instance-analytics)
- [Privacy](#privacy)
- [Access](#access)
- [API and export](#api-and-export)
- [For agents](#for-agents)
- [Storage, retention and overhead](#storage-retention-and-overhead)
- [Keep the analytics in Postgres](#keep-the-analytics-in-postgres)
- [Firewall integration](#firewall-integration)

## What is recorded

Separe records every request to the project's API: queries, documents, writes, images and files, forms, routing, the MCP endpoint and the management API. It keeps:

- **Rollups**, per minute and per hour, by dataset, route group and actor kind. Every request counts. Kept 30 days per minute, 13 months per hour.
  - Requests, status classes (2xx–5xx), a latency histogram (p50, p95, p99) and bytes sent.
  - Query cache hits and misses, 304 responses, firewall blocks and rate limits.
- **Filterable rollups**, per minute and per hour, by every [filter](../reference/http-api/activity-and-analytics.md#filters) dimension. Kept 48 hours per minute, 13 months per hour.
  - The dimensions: dataset, route group, actor kind, [source, origin, client, tag](#where-requests-come-from), method, route, status, cache, firewall action, MCP tool, actor and document types.
  - Every request counts. Origin, client, tag, actor and types keep at most 200 values per project and hour. Later new values count as `(other)`.
  - They answer filtered views over the whole 13 months.
- **Day and month rows** of the hourly rollups, routes, queries, filterable rollups, agent tool calls and firewall decisions (UTC days and months). The numbers are the same as summing the hours.
  - Totals, lists and breakdowns over a long range read whole months and days from them, and only the range's edges per hour.
  - Charts by day read the day rows when their days are UTC days: in the time zone `UTC`, or in one that is at UTC+0 when the range starts.
  - In any other time zone a chart by day sums the hours, because a day there starts at another hour than a UTC day. So do charts in steps under a day.
- **Routes**, per hour and route template (`GET /p/:pid/:ver/data/query/:dataset`): requests, errors, latency percentiles, total time, bytes and the cache hit ratio. Also per minute, for ranges up to 6 hours. Kept 13 months per hour, 48 hours per minute.
- **Queries**, per hour and [fingerprint](#query-fingerprints): runs, errors, latency percentiles, total time, result size, the cache hit ratio, who ran it, a sample text, and first and last seen. Also per minute, for ranges up to 6 hours. Kept 13 months per hour, 48 hours per minute.
- **Agents**, per hour, MCP tool and credential: calls by outcome (ok, error, denied by permissions or policy, sent for approval) and time. Kept 13 months.
- **The request log**: one row per request, sampled. Kept 7 days by default (configurable), within a [size limit](#the-size-of-the-request-log). A row has:
  - the time, the [request id](#request-ids), the dataset, the method and the route template;
  - the actual path and query string, with secret values [redacted](#what-is-redacted);
  - the status, the duration and a timing breakdown, the response and request size, and the cache status;
  - who sent it (`actorKind`, and `actor` with its label), the MCP tool, and the firewall action and rule;
  - the client IP (by the [privacy](#privacy) setting), the user agent, the referer's origin, and the query fingerprint;
  - the request's [tag, client, origin, source and document types](#where-requests-come-from);
  - for 4xx and 5xx, the error code, message, hint and details. For 5xx, also the error id the client got, and the server stack trace.
- **Media traffic**, per UTC day, file and source, and per website that shows the file: requests, data, downloads and errors. Kept 13 months. See [Media traffic](#media-traffic).
- **A content snapshot**, once a day per project and dataset: documents, assets and asset bytes, for [usage](../reference/http-api/activity-and-analytics.md#usage). Kept 13 months.

**Never recorded:** tokens, cookies, passwords and other credentials (replaced by `[redacted]`), the referer's path, and GROQ parameter values in the request log unless you turn them on. Request and response headers and bodies are never stored.

**Actor kinds** (`actorKind`):

- **anonymous**: websites and visitors without a token;
- **token**: API tokens on the REST API;
- **agent**: any credential on the MCP endpoint: agent tokens, OAuth clients, personal agent tokens;
- **user**: people signed in to the Studio.

**Route groups** are `query`, `documents`, `mutations`, `assets`, `mcp`, `forms`, `routing`, `schema`, `admin`, `auth` and `other`.

Health checks, the Studio's static files and the analytics API itself are not recorded. Requests to unknown project ids, sign-in and project lists count as instance traffic, visible to instance admins.

## Where requests come from

Tag your requests to see them by page or screen. With the SDK:

```ts
const client = createClient({ projectId, dataset: 'production', requestTagPrefix: 'website' })
await client.fetch(query, params, { tag: 'blog.post' }) // recorded as website.blog.post
```

Over HTTP, add `&tag=website.blog.post` to the query URL, or send the header:

```http
X-Separe-Tag: website.blog.post
```

Every request also records where it came from. So you can tell the website from the Studio, a script from an agent, and one page of the website from another.

- **`tag`**: `?tag=` or the `X-Separe-Tag` header, set by the caller. Examples: `website.blog.post`, `studio.desk.list`.
  - Sanity's rule: 1 to 75 letters, digits, `.`, `_` and `-`.
  - An invalid tag is refused with `400 invalid_tag`, also while analytics is off.
  - The SDK's `tag` and `requestTagPrefix` options set it, so a website can tag each page.
- **`client`**: the `X-Separe-Client: <name>/<version>` header, which the SDK, the Studio and the CLI send. Else the MCP client of the credential (its `clientInfo` from `initialize`, or `io.modelcontextprotocol/clientInfo` in a request's `_meta`). Else the User-Agent's family.
  - Stored as name and major version. Before 1.0, name and minor: `0.32`.
  - Examples: `separe-js/0.32`, `separe-studio/0.32`, `claude-code/2`, `chrome/131`, `curl/8`, `node`.
- **`origin`**: the `Origin` header, else the origin of the `Referer`. Scheme, host and port only, never a path. Example: `https://www.example.com`.
- **`source`**: derived. Example: `website`.
  - `studio`: the client is `separe-studio`. For requests that cannot send the header, such as the Studio's live stream: a `studio.*` tag on the CMS's own origin, or a Studio page as Referer. Or a browser on the CMS's own address.
  - `cli`: the client is `separe-cli`.
  - `mcp`: the `/mcp` endpoint.
  - `plugin`: an in-process call by a plugin or automation job.
  - `website`: a browser on another origin. It is named by its browser family when it sends no client header.
  - `server`: an SDK, script or tool without an Origin.
  - `scanner`: a probe for a secret file or a script this server never serves (`.env`, `.git/`, `.aws/`, `*.php`, `/cgi-bin/`, `.DS_Store`, …). Also an anonymous request for an address Separe never serves (outside the API, the media and the Studio), without an Origin and without a Separe client. The probe list is the one of the [Secret-file probes](firewall.md#presets) firewall preset.
  - `other`: crawlers, and browsers opening a URL directly.
- **`types`**: the document types the request touched, at most 5. Examples: `post`, `page`.
  - The `_type` comparisons of a GROQ filter: `_type == "post"`, `_type in ["a", "b"]`, also with `$parameters`.
  - The `_type` of documents read by id, or written.

## The Studio

While the module is on:

- **Analytics** in the sidebar's **Insights** section (`/p/<project>/<dataset>/analytics`) shows it to everyone with the [`analytics:read`](#access) permission.
- Instance admins have the same page across every project under **Server admin › Analytics**.
- The project dashboard has a small card with the last 7 days (requests, error rate, p95), which opens Analytics.

The project's [firewall](firewall.md) is under **Settings › Firewall**.

### The filter bar

One filter bar sits above every tab. Everything in it is in the URL, so a link reproduces the view, with the tab, the page and the sort.

- **Period:** a preset (last 15 minutes to last 12 months; today, yesterday, this month, last month), or a custom from and to, with times.
  - The **time zone** next to it (your browser's, or any other) is used for the presets, for day and month buckets, and for every time shown on the page.
  - URL: `range`, or `from` and `to`, and `tz`.
- **vs:** compare with the previous period of the same length, or the same period a year ago. Tiles, grouped request tables and the latency chart show the change. URL: `compare=previous|yearAgo`.
- **Search:** text in the path, route, tag or error. On **Queries**, see the search scope there. `/` jumps to it. URL: `q`.
- **Studio and scanners hidden:** two sources are left out by default, so every tab is about websites, apps and agents:
  - the Studio's own requests (editors and admins clicking around);
  - [scanner traffic](#where-requests-come-from): probes for secret files and 404s of addresses Separe never serves. They are not in **Errors** either, so real failures stand out.
  - The menu on the button shows either again. The URL keeps it as `studio=show` and `scanner=show`.
  - A source filter that names one (`source=scanner`) always shows it, and one request's page opens whatever its source.
  - The project dashboard's API card counts without the Studio too.
- **Filter:** any dimension: source, origin, client, tag, endpoint (route template), method, status (class or exact code), document type, dataset, route group, actor kind, who (one user, token or agent), MCP tool, cache result, firewall action, and on the instance page, the project.
  - The menu suggests the values seen in the current period, with their counts. You can also type one. A tag ending in `*` matches a prefix: `website.blog*`.
  - Choose **Is** or **Is not**. Several values of one dimension are alternatives. Different dimensions all apply.
  - Each filter is a chip. Click it to change it, and × to remove it. **Clear all** removes every filter, and keeps the period.
  - URL: the dimension's name (`source=website,mcp`), and `not.<dimension>` (`not.status=2xx`).

- **Saved:** your saved filters. Pick one to apply it, or save the current filters, search, period and comparison under a name. Only you see them; agents use them with MCP (`list_views` with `kind: "analytics"`). See [Saved filters](../guides/activity.md#saved-filters).

Every value in a table, a chart's top list or a request's page is a link back into the filters. Click to narrow every tab to it, and Alt-click to exclude it.

Analytics and the [activity log](../guides/activity.md#filters-period-and-paging) share one filter grammar, and the same names where they mean the same thing:

- **Who:** `actor` (a user, token or agent credential id), in both.
- **Kind of actor:** `actorKind`, in both. Analytics knows `anonymous`, `token`, `agent` and `user`; Activity has more kinds (system, automation, plugin, …).
- **Channel:** `source` here (where a request came from: studio, website, server, mcp, cli, plugin), `via` in Activity (how a change was made: studio, api, mcp, cli, automation, plugin, webhook, chat, system).

Filters are never silently ignored. When the server could apply a filter to only part of the period, a note above the view says which and why. That happens for a period that reaches back before the filterable rollups, or past the request log's retention.

**Export** (top right, on every tab) downloads exactly the current view, with its filters, as CSV, NDJSON or JSON. It has every matching row, not only the page on screen (`GET …/analytics/export`, see [API and export](#api-and-export)).

### Tabs

There are five tabs: **Overview**, **Requests**, **Queries**, **Media** and **Usage**. The instance page has no **Media**: files belong to a project.

- **Overview:**
  - insights: plain-language findings, such as "Query 3f2a… is slow: p95 412 ms over 1,204 runs", with a link;
  - health: requests, error rate, p95 latency, throughput, query cache hits and firing alerts, each against the comparison period;
  - charts of requests by source (Studio, website, server, MCP, CLI, plugins), errors and latency percentiles. A period without grouped statistics says so in the source chart. The totals, errors and latency still cover it;
  - the top endpoints, origins, clients, tags and document types. Click one to filter. **All endpoints** and **Details** open **Requests** grouped by that dimension;
  - the latest errors, the slowest and most frequent queries, and what the firewall blocked;
  - the alerts that are firing, with a link to the [alert rules](#alerts);
  - on the instance page, requests per project.
- **Requests:** every view of the requests. The log, the requests [grouped by a dimension](#group-requests-by-a-dimension), or the log [live](#watch-requests-live). See [Requests: browsing and debugging](#requests-browsing-and-debugging).
- **Queries:** one row per query ([fingerprint](#query-fingerprints)), with a highlighted one-line preview, and runs, errors, p50, p95, max, result size, the cache hit ratio and the share of all query time.
  - **Frequent**, **Slowest**, **Most expensive** and **Failing** are presets of sort and filter.
  - **Search in** sets what the search box searches. **Everywhere** (the default) searches the query text, a fingerprint prefix, and the requests that ran the query, by path, tag, actor or error. So `website.blog` finds the queries the blog pages run. Rows found only through their requests say *matched its requests*. **Query text** searches only the GROQ text. URL: `searchIn=text`.
  - → shows the formatted query in place. Enter opens the [query's page](#the-query-detail-page).
- **Media:** the files that websites and apps ask for. See [Media traffic](#media-traffic).
- **Usage:** like Sanity's project usage page. Requests per calendar month (in your time zone) by source, month over month, the cached share, data sent and MCP calls, and the documents, assets and asset storage per dataset. The filter bar offers the time zone instead of the period and comparison, which do not apply to calendar months.

**Settings** (the last tab, `…/analytics/settings`) has two sections:

- **Recording:** the [recording and privacy settings](#settings), the storage, and [erasing analytics data](#erasing-analytics-data).
- **Alerts** (`…/analytics/settings/alerts`): what is firing, the [alert rules](#alerts) and their channels, a test alert, and the history of fired and resolved alerts.

Everyone with `analytics:read` sees them. Project admins change them.

**Tables.** Every list is a table with server paging: first, previous, page numbers, next and last, rows per page (25 to 500), and the total.

- Headers sort. Click again to reverse. The header stays in view while the table scrolls.
- Keyboard: Tab enters a table at one row. ↑ ↓ (or `j` `k`) move, Home and End jump, and Enter opens.
- On phones, tables keep their less important columns for wider screens, and scroll sideways inside their own box.

## Requests: browsing and debugging

**Analytics › Requests** (and **Server admin › Analytics › Requests** for instance admins) lists the requests of the selected period, newest first, a page at a time.

- Sort by time, status, duration or size.
- On the first page, sorted by time, new requests come in every 15 seconds.
- Every filter of the [filter bar](#the-filter-bar) applies (status, method, endpoint, source, client, origin, tag, who, …).
- The status buttons above the table (2xx to 5xx, **Errors**) are shortcuts for `status`.
- **Slow**, next to them, shows the requests at or above the slow threshold, slowest first. The threshold is the project's [`slowQueryMs`](#settings) (200 ms by default; the instance page uses the default), the same one **Queries** uses. Its tooltip says the threshold. URL: `ms=200..&sort=ms`.

The request log has dimensions of its own. They are [filters](../reference/http-api/activity-and-analytics.md#filters) like any other, in the URL under the same names as in the API.

- **Duration**, in the **Filter** menu: `ms`.
  - Presets: **≥ 100 ms** (`ms=100..`), **≥ 500 ms** (`ms=500..`) and **≥ 1 s** (`ms=1000..`).
  - **Custom range:** at least, at most, or both, in milliseconds (`ms=100..500`, `ms=..50`).
  - The chip reads "Duration ≥ 500 ms"; click it to change the range.
- **More** has the others:
  - **Error code** (`not_found`, `internal_error`, …): `error`.
  - **Request id** (or a request's **Related** tab): `requestId`.
  - **One query** (from a query's page): `fingerprint`.

Their chips sit with the other filters. Click one to change or remove it. Another tab drops them, because the rollups behind it do not keep them.

Rows are dense: the time (with the date when the page spans days), status, method and the actual path with its query string, source, client, origin, tag, document types, duration, size and who sent it. Narrower screens keep the first columns.

Keyboard: `j` / `k` (or the arrow keys inside the table) move between rows, `Enter` opens one, and `/` jumps to the search.

### Group requests by a dimension

To see which endpoints, sites, clients, pages, agents or tools make the traffic:

1. Open **Analytics › Requests**.
2. Set **Group by** to a dimension.
3. Click a row to open the request log of that group. The group becomes a filter, so the other tabs keep it.

**Group by** takes any of these:

- **Endpoint** (the route template), **Method**, **Status** and **Route group**;
- **Source**, **Origin**, **Client** and **Tag** ([Where requests come from](#where-requests-come-from));
- **Document type** and **Dataset**;
- **Actor kind**, **Who** (one user, token or agent credential) and **MCP tool**;
- **Cache** and **Firewall**;
- **Project**, on the instance page.

A grouped view shows:

- the totals of the period;
- a chart of requests over time, stacked by the eight largest groups, with the rest as Other;
- a table of every group: requests, errors, error rate, p50, p95, the slowest request (max), data sent and the cache hit ratio. With **vs** set, each cell also shows the change.

Every column sorts. To find slow endpoints, group by **Endpoint** and sort by **p95**. Sorted by a latency column, a row opens that endpoint's requests slowest first.

The group is in the URL:

```text
/p/<project>/<dataset>/analytics/requests?groupBy=route&range=7d
```

**Nothing (the log)** goes back to the request log. The filters of **More** apply to the log only, so choosing a group removes them.

The same numbers over HTTP, where you can also group by two dimensions and pick the metrics ([Grouping and facets](../reference/http-api/activity-and-analytics.md#grouping-and-facets)):

```bash
curl "$SEPARE/v1/projects/$PROJECT/analytics/explore?range=7d&groupBy=route" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

### Watch requests live

1. Open **Analytics › Requests**, with **Group by** set to **Nothing (the log)**.
2. Turn on **Live**.

Requests now appear as they arrive. It is a stream from the server, not polling.

- The filters apply. The period does not: the filter bar offers only the time zone.
- Sparklines show requests per second, errors and p95 over the last minute.
- **Pause** holds new rows (the button counts them) until **Resume**. **Clear** empties the list.
- A row opens the request's page.
- The view keeps the newest 500 requests.

The toggle is in the URL as `live=1`. The stream itself is [`GET …/analytics/live`](../reference/http-api/activity-and-analytics.md#live).

### A request's page

A row opens `…/requests/<id>`, a page of its own. It is shareable. **Newer** and **Older** step through the list with the same filters. `k` and `j` do the same, and `Esc` goes back.

- **Summary:** the method, the actual path and route template, the status, the duration, the time with milliseconds and your time zone, who sent it, the project and dataset, and the request id with a copy button.
  - **Copy as** gives the request as `curl`, or as a JavaScript `fetch()` call, with `$SEPARE_TOKEN` (or `process.env.SEPARE_TOKEN`) where your own token goes. A stored secret is never put in. A write is copied with an empty JSON body, because bodies are not stored.
- **Overview:** every recorded field.
- **Timing:** a waterfall of the phases measured on the server: authentication, and for queries, parsing, evaluation and serializing the result (or the cache lookup on a hit). The rest is the route handler and writing the response.
- **Request:** the URL and its query parameters, with secret values [redacted](#what-is-redacted). Headers and bodies are never stored; the page shows their sizes.
- **Error** (4xx, 5xx): the code, message, hint and details as the client got them. For 5xx, the error id and, for admins, the stack trace.
- **Query** (query routes): the GROQ text, formatted and highlighted, its parameters, a link to the query's statistics in **Queries**, and **Open in the Query playground**. A [GraphQL](../guides/graphql.md) request shows the GROQ query it runs. The text comes from the query string (GET), or else from a sample of the fingerprint (POST).
- **Related:** requests with the same request id (`sameRequestId`), and what the same actor did five minutes either side (`sameActor`).

## Media traffic

**Analytics › Media** answers three questions: which files are asked for, how much data they cost, and which websites show them.

1. Open **Analytics** in the sidebar, then **Media**.
2. Choose the period. The filters for source, origin (website) and dataset work here too.
3. Pick a list: **Busiest files**, **Large without a size**, **Missing files** or **Websites**.

A file opens its page in the media library. Its **Traffic** tab has the last 90 days of that file. **Export** downloads the whole list.

The search box narrows the list by file name, address or website. The totals above it do not change.

### What the numbers mean

They are the requests that **reached Separe**. A browser keeps a file it has shown, and a CDN answers for files it has. Neither asks Separe again, so a file is shown more often than its number says. When a [media host](install-and-configure.md) is set (`SEPARE_MEDIA_URL`), the page names it and says so in a notice.

- **Requests:** one per answer. An answer "not modified" (304) is a request without data. So is a `HEAD` request.
- **Data:** the size of the answers. A visitor who stops a download early still counts in full.
- **Downloads:** requests with `?dl` that got the file.
- **Errors:** answers from 400 up. A wrong size or a refused parameter counts for its file.
- **Video starts:** requests for a video from its first byte. This is an estimate: some players ask twice, and a browser may load the start of a video nobody plays.
- **Parts of a file:** a player that seeks or buffers asks for a later part. That adds data, and no request.
- **Thumbnails** (`/thumbs`) count with their file, and earlier versions with the version in use.
- **The Studio's own previews** are not counted. The page says how many there were.

The days are whole UTC days, whatever the time zone of the page. A period of a few hours shows the days it touches.

### Findings

The page and the overview point at what is worth a change. Each finding opens its list.

- **`large_images`**: large images (500 KB and more) were sent whole, 20 MB or more in the period. Ask for the width the page shows, such as `?w=1200&auto=format`. See [Image delivery](../guides/images-and-media/delivery.md).
- **`missing_files`**: websites still ask for a file that does not exist, five times or more. Restore the file from the Trash, or change the page that links to it.
- **`unknown_websites`**: a website that is not in the project's settings shows its files, 100 times or more. It needs at least one public website in the settings to compare with: a site, a preview address or a CORS origin.

### Who sees the name of a file

The numbers need [`analytics:read`](#access). The name of a file also needs the right to see that file in the media library:

- Files of a dataset you may not read, private files without the grant for them, and deleted files are counted together, without a name.
- The addresses of missing files are shown only to people who may see every file of the project. An address can be the one of a deleted private file. Others get the number.

### In the media library

People who read analytics also get, in **Media**:

- the sort **Requests in 90 days** (under **Display**);
- **Usage › Used, no request in 90 days**: files that documents use, that are at least 90 days old, and that nobody but the Studio asked for.

A notice says how many days the numbers cover while that is less than 90. Do not delete a file only because it is in that list.

### Limits

- **Names per day:** a finished day keeps its 1,000 busiest files, its 100 most requested missing addresses and 2,000 pairs of a file and a website. The rest is counted as `(other)`.
- **Unknown addresses:** a scan of random addresses fills only the list of missing files, which is limited while the day runs too.
- **Private files:** a signed address is never kept.
- **No visitors:** there is no IP address, user agent or visitor in these numbers. A website is its address only, such as `https://www.example.com`.

## Request ids

Every response carries an `X-Request-Id` header.

- Send your own, and Separe uses it. It takes 1–128 letters, digits, `.`, `_`, `:` or `-`, for example your proxy's or your website's correlation id. Otherwise Separe makes one.
- The request log stores it. A user who reports "it failed" can give you the id from their browser's network tab, and you find the request with `requestId=<id>`, or with the search box.

A 500 response also carries an `errorId` in its body. The search box and `q=` find that too, and the server log has the same id. The body of a 500 response:

```json
{ "error": { "code": "internal_error", "details": { "errorId": "…" } } }
```

## What is redacted

The request log never stores headers or bodies. It stores the path, the query string and, for errors, the message and stack trace. Before they are stored, secrets in them are replaced by `[redacted]`:

- **Query parameters** named like `password`, `token`, `secret`, `key`, `apiKey`, `accessToken`, `clientSecret`, `privateKey`, `signature`, `sig`, `ticket`, `code`, `session`, `credential`, `hash`, `challenge`, `auth`, `cookie`, or ending in `Token`, `Secret`, `Password`, `ApiKey`, `SecretKey`, `AuthKey`, `SessionKey`, `SigningKey`, `AuthCode` or `PasswordConfirm`. GROQ parameters (`$name`) follow the same rule.
- **Path segments** that are secrets by their route, such as the key of an incoming automation hook.
- **Values that look like credentials, anywhere:** Separe tokens and OAuth client credentials (`tsk_…`, `tso_…`, `tsc_…`, `tss_…`, …), JWTs (signed or not), `Bearer …`, well-known third-party keys (Stripe `sk_live_…`, `sk-…` API keys, GitHub `ghp_…`, Slack `xoxb-…`), and `token=`, `sig=` and similar parameters inside URLs.
- **Values that are a credential as a whole:** `Basic …` credentials, and generated secrets: 32 or more base64 characters that mix upper case, lower case and digits. Slugs, hex digests, UUIDs and Separe ids stay readable.

The rules are broad on purpose, so a harmless parameter such as `hasPassword` is redacted too. A name that only contains such a word, such as `author` or `passage`, stays readable.

The parameter list of a [query's detail page](#the-query-detail-page) follows the same rules. The [activity log](../guides/activity.md#privacy) redacts its details by them too. There, `key`, `session` and `credential` are identifiers (a block's key, a session's public id, the credential an agent used) and stay readable.

To see the headers and bodies of a failing call, reproduce it yourself: **Copy as** on the request's page gives it as `curl` or `fetch()`, to run with your own token.

## Reading a slow site

1. Open **Overview** for the last 24 hours. If the p95 tile went up, the latency chart shows when. Click a point of the chart to open the slow requests of that time bucket, or **Slow requests** above it for the whole period.
2. Read the insights. `slow_query`, `expensive_query` and `low_cache_hit_ratio` point at queries. `server_errors` and `client_errors` point at failing routes.
3. On **Queries**, choose **Most expensive** (runs × time). The top entries are where the server spends its time. A query with many runs and a low cache hit ratio usually has a parameter that changes on every request, or runs on a dataset that is written to constantly.
4. Open the query. Its recommendations name what to change. **Who ran it** tells you which website, token or agent sends it. The latency chart shows whether it got slower after a deploy.
5. Fix it:
   - filter by `_type` first;
   - slice the result (`[0...20]`);
   - project only the fields you use;
   - avoid `->` dereferences inside long lists;
   - pass changing values as `$params`, instead of building the query string.
6. Then cache it on the website: Next.js `revalidate`, or CDN `s-maxage` ([Performance and caching](performance-and-caching.md)).

On **Requests**, grouped by **Endpoint**:

- A high p95 on `/images/:pid/:dataset/:file` means image transforms are being generated. They are cached afterwards.
- 404s on `(unmatched)` from scanners are hidden with the [scanner source](#the-filter-bar). Show them with `scanner=show`, and block them with the [Secret-file probes](firewall.md#presets) preset.

## The query detail page

Opening a query shows everything known about it for the selected range (`…/analytics/queries/<fingerprint>`). Server admin › Analytics has the same page across projects, with a breakdown by project.

- **The query:** pretty-printed and highlighted, with projections and long filters one entry per line.
  - **As sent** shows the last text exactly as a caller sent it, with comments.
  - **Fingerprint** shows the normalized text, with `?` for literals.
  - Formatting only changes whitespace, so the formatted text means the same query.
  - Below it are the **parameters** the query uses: the last value when the project logs parameter values, `[redacted]` for secrets by the rules of [What is redacted](#what-is-redacted) (a secret field inside an object parameter is replaced on its own), and "value not logged" otherwise.
- **Key numbers**, with the change against the previous period of the same length: runs, error rate, p50, p95 (max), average result size, cache hits, total time and its share of all query time, and who ran it.
- **Recommendations**, most important first. Each has what was found, the fix and usually a rewritten query that you can copy or try in the playground ([below](#recommendations)).
- **Charts:** runs (succeeded and failed), and p50 / p95 latency per minute, hour or day.
- **Who ran it** (token, agent credential, website without a token, Studio user; `actors` with `actor` and `actorKind` in the API), with runs, failures and average time. Also **datasets**, and **projects** on the instance page.
- **Cache behaviour:** hits, misses (the query was evaluated), runs with the cache off, and failures. Also how many logged runs were answered `304 Not Modified`, because the website already had the result.
- **Response sizes:** a distribution of the logged runs' result sizes, with the average and the largest.
- **Errors** by code, with the HTTP status, the latest message and hint, the count, and when it last happened.
- **Recent runs** from the request log (time, who, dataset, cache, duration, size, status). Each opens the request log, filtered to this query.

**Open in Query playground** opens the query with its logged parameter values. Redacted and unlogged ones become `null` placeholders to fill in.

### Recommendations

Levels are `critical`, `warning` and `info`. Agents get the same list from `list_analytics_queries { fingerprint }`.

- **`parse_error`**: the query does not parse, and every run fails with 400 `query_parse_error`. Fix the syntax the message points at.
- **`failing_runs`**: at least 0.5 % of runs fail (any failure, for rarely run queries). Follow the most frequent error's hint.
- **`no_projection`**: the query returns whole documents. Project only the fields the caller uses.
- **`no_type_filter`**: the document filter has no `_type` (or `_id`) condition. Start the filter with `_type == "…" &&`.
- **`unbounded_list`**: a list of documents without a slice. Slice (`[0...20]`), and paginate.
- **`deref_in_list`**: `->` inside the projection of a long or unbounded list. Slice first, and dereference only the fields you need (`author->name`).
- **`subquery_per_item`**: a `*[…]` inside the projection of a list, which runs once per result. Slice both, filter the inner query by type, or fetch related documents in a second query.
- **`literal_values`**: the filter compares with literal strings or numbers. Pass values as `$params`: the same text, and safe with user input.
- **`slow`**: p95 at or above the project's slow query threshold (`slowQueryMs`). Apply the shape fixes, then a website cache.
- **`latency_spread`**: p95 is at least 4× p50 (and 20 ms or more). Usually cache hits against misses. Make the evaluation cheaper, or keep it cached longer.
- **`large_response`**: results average 100 KB or more. Use smaller projections and slices, and load details where needed.
- **`low_cache_hit_ratio`**: mostly anonymous (website) runs, under 50 % answered from the query cache. Use stable parameters, fewer writes, and a website cache (ETag / 304, `revalidate`).
- **`cache_bypassed`**: almost every run bypassed the query cache. Turn the project's query cache on (`settings.cache.query`).

## Query fingerprints

Queries that differ only in literal values share a fingerprint. So a website that asks for 500 different slugs shows up as one query:

A query as sent:

```groq
*[_type == "post" && slug.current == "hello"][0...10]{_id, "slug": slug.current}
```

Its fingerprint text:

```text
*[_type == "post" && slug.current == ?][?...?]{_id, "slug": slug.current}
```

- Strings and numbers become `?`. Lists of literals collapse to one `?` (`_id in [?]`).
- Parameters keep their names (`$slug`).
- Document types (`_type == "post"`, `_type in ["post", "page"]`) and projection keys (`"slug":`) stay, because they change what the query does.
- The fingerprint id is the first 16 hex characters of the SHA-1 of the normalized text. It is stable across releases, unless the normalization changes.

Queries from the HTTP query endpoint (GET and POST) and the MCP `query` tool are counted. Each has its cache status (`hit`, `miss`, or `bypass` when the cache is off) and its errors (parse errors, budget exceeded, permission errors).

## Agents and MCP

To see what agents do:

1. Open **Analytics › Requests**.
2. Set **Group by** to **MCP tool**. Each tool has its calls, errors and latency.
3. Or group by **Who**, and filter **Source** to **MCP (agents)**, to see each credential: project tokens, OAuth clients such as "Claude Desktop", and personal agent tokens.

The request log shows the tool of each `/mcp` request, so you can also filter the log by `tool`.

Every MCP `tools/call` is also counted per tool and credential with its outcome. The overview's `agents` and `GET …/analytics/agents` report them:

- **ok:** the tool ran.
- **error:** the tool failed (validation, not found, conflict, …).
- **denied:** the credential lacks the permission, or the [agent policy](../guides/ai-agents.md) denies the tool.
- **approval:** the call was queued for a person (policy `requireApproval`).

```bash
curl "$SEPARE/v1/projects/$PROJECT/analytics/agents?range=7d" -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

A steady stream of denials means an agent keeps trying something it may not do. The overview then shows the `agent_failures` insight.

## Settings

Change them in one of these places:

- **Analytics › Settings**: the **Recording** section, and the rules in its **Alerts** section. Sampling, the slow query threshold, **Log reads** and **Log agents' requests** are under **Advanced**, which opens by itself when one is not the default;
- `PATCH /v1/projects/:projectId/analytics/settings`, which merges;
- `settings.analytics` in `PATCH /v1/projects/:projectId`, which replaces.

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/analytics/settings" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "sampleRate": 0.25, "logParams": false }'
```

How long the request log is kept is set in one place only: [Data retention](../reference/http-api/documents.md#data-retention) (Studio: **Settings › Data retention**). The settings routes above show `retentionDays` and accept the value in effect. Another value is `400` with a hint.

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/retention" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "analytics": 14 }'
```

`$ADMIN_TOKEN` is a token with `admin`. `$ANALYTICS_TOKEN`, in the read examples on this page, is a token with only `analytics:read` ([Access](#access)).

- **`enabled`** (default: `true`): Off: nothing new is recorded for the project. Stored data ages out.
- **`sampleRate`** (default: `1`): Share of requests written to the request log (0–1).
- **`retentionDays`** (default: `7`): Days the request log is kept (1–90). Set it on Data retention only (above).
- **`logParams`** (default: `false`): Store GROQ parameter values with the request log and query samples.
- **`logReads`** (default: `true`): Write reads (GET, HEAD, OPTIONS and GROQ queries) to the request log. Off: only writes are logged one by one.
- **`logAgents`** (default: `true`): Write agents' requests (MCP and agent credentials) to the request log. The statistics count them either way.
- **`slowQueryMs`** (default: `200`): p95 at which a query counts as slow (insights, highlighting). 1–60000.
- **`alerts`** (default: none): Alert rules and channels. See [Alerts](#alerts). Replaced as a whole when you send it.

Rollups, routes and query statistics always count every request, whatever `sampleRate`, `logReads` and `logAgents` are. So charts stay exact.

The instance can cap these settings: the longest request log retention, the size of all request logs together, the most identifying IP mode and whether parameter values may be stored ([logging limits](../guides/activity.md#what-is-recorded-settings-and-limits)). A value above a limit answers `400 logging_limit_exceeded`. A stored value above a limit set later is read as the limit. `GET …/analytics/settings` returns the limits as `limits`.

An unknown field or a value out of range answers `400 invalid_analytics_settings`.

An organization or a project can turn the whole [module](modules.md#turn-modules-on-or-off) off for itself. For one project:

```http
PATCH /v1/projects/:pid/modules
content-type: application/json

{ "modules": { "analytics": false } }
```

## Alerts

Alerts tell you when something goes wrong.

1. Open **Analytics › Settings › Alerts** (`…/analytics/settings/alerts`). It lists the rules with their state (OK, Firing, Off, Not checked yet) and their current value.
2. Click **Add rule**, and set the rule in the editor.
3. Add email addresses, and tick webhooks below.
4. Save.
5. Click **Send a test alert** to check that notifications arrive.

The same section lists what is firing now, and the history of fired and resolved alerts for the last 7, 30 or 90 days. The **Overview** tab shows firing alerts too.

Over HTTP, save the rules and channels. `alerts` is replaced as a whole:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/analytics/settings" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "alerts": {
        "rules": [
          { "id": "five-hundreds", "metric": "server_errors", "threshold": 5,
            "windowMinutes": 5, "label": "Server errors" },
          { "id": "slow-queries", "metric": "p95", "threshold": 800,
            "windowMinutes": 15, "group": "query" }
        ],
        "email": ["ops@example.com"],
        "webhooks": ["wh_8d2f…"] } }'
```

Read the state of every rule, the firing alerts and the history of the last 7 days:

```bash
curl "$SEPARE/v1/projects/$PROJECT/analytics/alerts" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

Send a test notification to every channel:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/analytics/alerts/test" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

### Rules

Each project has up to 20 rules. A rule watches one value over a window of the per-minute rollups:

| `metric` | Value | `threshold` |
|---|---|---|
| `error_rate` | Share of requests answered with 4xx or 5xx | A share: `0.05` = 5 % |
| `p95` | p95 latency in ms | Milliseconds |
| `server_errors` | Number of 5xx responses | A count |

- `id` is 1–40 characters of `a-z`, `0-9`, `_` and `-`, unique in the project. `label` is shown in notifications, and `enabled: false` turns a rule off.
- A rule **fires** when the value over the last `windowMinutes` (1–1440, default 5) is at or above the threshold. It **resolves** when the value drops below.
- `minRequests` (default 20) makes `error_rate` and `p95` ignore quiet windows. So one failed request at night is not an alert.
- `group` and `dataset` narrow a rule to one route group (for example `query`), or one dataset.
- A firing rule notifies once. It is not repeated while it keeps firing.
- Servers that share the analytics database, such as the old and the new one during a restart, send an alert once: the first to record the change sends it. If it stops before the notification is queued, another server, or the same one after its restart, sends it 5 minutes later. An alert that waited for more than an hour stays in the history without a notification.
- `cooldownMinutes` (0–10080, default 60) is the least time between two notifications of the same rule. A rule that resolves and fires again within the cooldown is recorded in the history, but sends nothing, and resolves quietly.

Rules are evaluated in the background, never on the request path, about every 30 seconds. Their state and history are stored with the analytics.

### Channels

- **Email:** up to 10 addresses.
  - Sent through the project's [email settings](email.md): its own provider, else the transport it inherits from its organization or the server.
  - Logged in the [email log](email.md#the-email-log) with source `analytics`.
  - Without a delivering transport, only the envelope reaches the server log, or the dev inbox keeps them.
- **Webhooks:** up to 5 of the project's [webhooks](../guides/webhooks.md), by id.
  - Alerts go through the same outbox as document events. They are signed with the webhook secret (`separe-signature`), retried with backoff, and listed in the webhook's delivery log.
  - The `separe-operation` header and the body's `_operation` are `alert.fired`, `alert.resolved` or `alert.test`.

The body of a webhook delivery:

```json
{
  "_operation": "alert.fired",
  "alert": {
    "project": "p1a2b3c4",
    "projectName": "Demo site",
    "rule": "five-hundreds",
    "label": "Server errors",
    "metric": "server_errors",
    "value": 12,
    "threshold": 5,
    "windowMinutes": 5,
    "kind": "fired",
    "time": "2026-11-07T10:31:22.394Z",
    "url": "https://cms.example.com/admin/p/p1a2b3c4/production/analytics"
  }
}
```

## Erasing analytics data

Data ages out by itself ([Storage, retention and overhead](#storage-retention-and-overhead)). To delete everything recorded for a project now, for example after a test with real visitor IPs, or on a data subject request:

1. As a project admin, open **Analytics › Settings › Erase analytics data**.
2. The dialog shows how many rows would go. Type the project id to confirm.

Over HTTP:

```bash
# What would be erased (row counts per table)
curl -X DELETE "$SEPARE/v1/projects/$PROJECT/analytics?dryRun=1" -H "Authorization: Bearer $ADMIN_TOKEN"
# Erase: the confirmation is the project id
curl -X DELETE "$SEPARE/v1/projects/$PROJECT/analytics?confirm=$PROJECT" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

- Without `dryRun` or the project id in `confirm`, the answer is `400 confirmation_required`.
- Erasing deletes the request log, rollups, route and query statistics, query texts and samples, agent usage, firewall counters, and the alert history and state.
- Settings and alert rules stay, and new requests are recorded again right away. To stop that, turn recording off first (`enabled: false`).
- The erase is written to the audit log as `analytics.erased`, with the row counts.
- It cannot be undone.
- A large project can take longer than 15 seconds. Then the answer is `202` with `erasing: true`, and the erase goes on in the background, also after a restart. Requests of the project are not recorded until it is done. **Analytics › Settings** shows **Erasing** meanwhile, and `GET …/analytics/settings` has `storage.erasing`.

## Instance analytics

Instance admins open **Server admin › Analytics** (`/admin/instance/analytics`). It shows the same tabs and filters as a project's Analytics page, over every request the server answered: all projects, sign-in, MCP and the management API.

- The overview adds **By project**: requests, p95 and error rate per project.
- Click a project, or use the project picker at the top (the `project` filter), to narrow every tab to it.
- **Instance traffic only** shows sign-in, project lists, and requests to unknown project ids.
- Alerts firing in any project, and the latest fired and resolved ones, are listed on the overview.
- Settings and alert rules are per project, in each project's **Analytics › Settings**.

The same data is available over `GET /v1/instance/analytics/*` ([HTTP API reference](../reference/http-api/activity-and-analytics.md#analytics)).

## Privacy

Client IPs follow the project's [client details](../guides/client-details.md#the-ip-address) setting `ip`, the one IP policy of the project (else its organization's, else the server's). It works whether client details are recorded or not. The analytics settings show it as *Follows Client details*, with a link, and `GET …/analytics/settings` returns it as `ip: { mode, follows: "client_details" }`.

- **Truncated** (default): the network only, `203.0.113.0` (IPv4 /24) or `2001:db8:85a3::` (IPv6 /48). A rough origin, without identifying a person.
- **Hashed**: `h:` and a keyed hash that changes every day. It counts repeat visitors within a day, not across days. The address cannot be recovered: the key is a secret of this server (for the activity log, derived from the [secret key](install-and-configure.md#the-secret-key)), never a fixed value. Form submissions use a stable hash within the project instead, so repeat senders stand out there.
- **Not kept**: nothing.

The full address is never kept. `ip` in the analytics settings is refused with `400 invalid_analytics_settings` and a hint to the client details route.

What else to know:

- **The client IP** is taken with the same rules as rate limits and the firewall (`SEPARE_TRUSTED_PROXIES`, see [Trusted proxies](security.md#trusted-proxies)).
- **Parameter values** stay off by default in the request log's `params`, because websites often pass search terms or emails as `$params`.
- **GET queries** carry their parameters in the query string, which the request log keeps, with secret-looking values [redacted](#what-is-redacted). A website that puts personal data in GET query parameters should send those queries as POST.
- **The referer** is stored as its origin only, and so is the request's [origin](#where-requests-come-from). Page paths come from request tags, which a website sets itself.
- **No geolocation, no tracking.** There is no IP geolocation, and no tracking of visitors across requests.
- **Tags, clients and sources** hold no secrets, and are always recorded.
- **Its own database.** Analytics is stored apart from the content, in the file `analytics.db` or [in Postgres](#keep-the-analytics-in-postgres). You can delete it without touching the content.

## Access

- **Project owners and admins:** everything. That includes settings, alert rules, test alerts, erasing the data, and stack traces of 5xx errors.
- **Custom roles and API tokens with `analytics:read`:**
  - all read routes and the read MCP tools, including the alert state and history, and request pages without stack traces;
  - a credential limited to datasets only sees requests and queries of those datasets, and only alert rules limited to one of them, without channels (alert addresses and webhooks), in the Alerts section and in `GET …/analytics/settings` alike.
- **Editors, viewers and other tokens:** nothing (403). The navigation item is hidden.
- **Instance admins:** also the instance-wide views (`/v1/instance/analytics/*` and **Server admin › Analytics**): every project, plus instance traffic.

`analytics:read` reads analytics only. It does not include `content:read`: with this permission alone, a token reads content only as an anonymous visitor does (published documents of public datasets). Add `content:read` when the tool also reads drafts, private datasets or the schema.

To give a monitoring tool or an analyst agent analytics without write access, create a token with just `analytics:read`. Use **Settings › API › Tokens**, or HTTP. The secret is shown once.

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/tokens" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "label": "Monitoring", "permissions": ["analytics:read"] }'
```

The response:

```json
{ "token": { "id": "tok_…", "permissions": ["analytics:read"], "…": "…" }, "secret": "tsk_…" }
```

## API and export

The routes, with examples, and what every read takes are in [HTTP API: activity and analytics](../reference/http-api/activity-and-analytics.md#analytics): [filters](../reference/http-api/activity-and-analytics.md#filters), [paging](../reference/http-api/activity-and-analytics.md#paging), [grouping and facets](../reference/http-api/activity-and-analytics.md#grouping-and-facets), the [live feed](../reference/http-api/activity-and-analytics.md#live), [usage](../reference/http-api/activity-and-analytics.md#usage) and [exports](../reference/http-api/activity-and-analytics.md#export).

## For agents

The MCP tools are in the policy group `analytics`. The read tools are listed for credentials with `analytics:read`. The others need `admin`.

Every read tool takes:

- the [filters](../reference/http-api/activity-and-analytics.md#filters) as `filters`, such as `{ "source": "website", "tag": "website.blog*" }`, and `exclude`, such as `{ "source": "studio" }`;
- `range`, `from`, `to`, `tz` and `compare`;
- list tools also take `page` and `pageSize`.

The tools:

- **`get_analytics_overview`**: "Why is my site slow?", "is anything failing?", "who uses the API?". Totals with the change against the previous period, breakdowns (also by source, origin, client, tag and type), top and slowest routes and queries, agent usage, `insights` with hints, and the alerts firing now.
- **`query_analytics`**: any question. `metrics` by up to two `groupBy` dimensions, over time and as a table, with `filters`, `exclude` and `compare` ([Grouping and facets](../reference/http-api/activity-and-analytics.md#grouping-and-facets)).
- **`query_analytics { groupBy: ["origin"] }`** (or `client`, `tag`, `type`, …): the top values of a dimension. Where the traffic comes from, and values for filters.
- **`query_analytics { groupBy: ["file"] }`**: the busiest files with data, downloads, errors and websites, and the [findings](#findings). `file` stands alone, not with a second dimension.
- **`get_analytics_usage`**: usage per month (requests by source, cached share, bytes, MCP calls), and documents and assets per dataset.
- **`list_analytics_queries`**: the query list by fingerprint, sorted by any column (`sort: p95`, `expensive`, `errorRate`, …, `order`), filtered by `q`, `failing` and the shared filters (`filters: { actorKind: "agent" }`).
- **`list_analytics_queries { fingerprint }`**: one query in depth. The formatted text, parameters (secrets redacted), numbers against the previous period, who ran it (`actors`), cache, sizes, errors, recent runs, and `recommendations` with fixes.
- **`list_analytics_requests`**: the request log with the shared `filters` and `exclude` (`{ status: "5xx" }`, `{ ms: "500.." }`, `{ fingerprint }`, `{ requestId }`, `{ error }`, `{ actor }`, …), paged. `after` polls for newer requests.
- **`list_analytics_requests { id }`**: one request in depth, by log id or `X-Request-Id`. The fields, timing phases, error details (the stack trace for admins), the query, newer and older ids, and related requests. Headers and bodies are not stored.
- **`list_analytics_alerts`**: alert rules with their state and value, firing alerts, and the fired and resolved history.
- **`get_settings { section: "analytics" }`**: the settings, defaults, instance limits, and the webhooks an alert can go to.
- **`update_settings { section: "analytics" }`** (admin): change settings, including `alerts` (rules and channels).
- **Test the alerts** (admin): `call_api` `POST /v1/projects/<project>/analytics/alerts/test`.
- **Erase** (admin): `call_api` `DELETE /v1/projects/<project>/analytics` with `query: { confirm: "<project>" }`. Destructive: `dryRun: true` counts, then `confirm: true`.

An agent that has `analytics:read` and `content:read` can find a slow query, read the content model, and propose a cheaper query in one conversation. A typical exchange:

1. `get_analytics_overview` gives a `slow_query` insight with a fingerprint.
2. `list_analytics_queries { fingerprint }`. Its `actors` show the website's read token, and the recommendations say `unbounded_list` and `no_projection`.
3. The agent runs the rewritten example with the `query` tool, compares the size and time, and proposes the change.

## Storage, retention and overhead

Analytics is stored in `analytics.db` in the data directory, or [in Postgres](#keep-the-analytics-in-postgres). It is separate from the content, so recording never waits for content writes.

- Requests are counted in memory as they finish. They are written in one transaction about once per second, and on shutdown. Nothing is written to disk on the request path.
- The request log keeps at most 500 rows per project per second, after sampling, and has a [size limit](#the-size-of-the-request-log) for the whole server. Rollups count every request.
- Compaction runs every 10 minutes in the background (the `analytics-compaction` job). It deletes what is past its retention ([What is recorded](#what-is-recorded)): request log rows, minute rollups, per-minute statistics, and hourly data with its day and month rows. The alert history goes after 13 months, and the data of deleted projects at once.
- In SQLite, rows are deleted in small steps, and the server answers requests between them. A large clean-up takes longer that way, and one that a restart interrupts goes on after the start.
- A report over a year does not hold up the API: SQLite is read in a thread of its own, Postgres over connections of its own. Reports are answered one after the other. Two people who ask for the same report at once share one answer.
  - A report that takes longer than 30 seconds ends with `504 analytics_timeout`.
  - More than 50 reports in line, or 30 seconds in it, answer `503 analytics_busy`.
  - The thread of SQLite starts with the first report and stops after 5 minutes without one.
- While the module is off, existing analytics are still compacted once an hour by the `analytics-retention` job. So no request log row outlives its retention.
- After each compaction, the hours that have ended are added to the day and month rows. A request counted late for an hour that is already in them is added there too.
  - History that has no day and month rows yet is rolled up two days at a time, with the server free between steps. Until then, reports read the hourly rows, with the same results.
  - Measured times are in [Benchmarks: analytics](../reference/benchmarks.md#analytics).
- Each query also keeps, per hour, who ran it, and its errors by code (with the latest message and hint), for the query detail page.
- The filterable rollups are written in the same transaction, from the same counters. Their cap of 200 values per project and hour means a scanner sending random tags cannot grow the file without bound.
- The `analytics-snapshot` job checks every hour and stores the day's content snapshot for [usage](../reference/http-api/activity-and-analytics.md#usage) once. The first usage read of a day stores it too.
- The `analytics-alerts` job evaluates the [alert rules](#alerts). While the module is off for the server, the three jobs of the module do nothing. Only `analytics-retention` keeps running.
- [Media traffic](#media-traffic) is counted in memory in the same way. Which file an address belongs to is looked up when the counts are written, not while the request waits.
- A crash loses at most the last second of counts.

**Overhead on the delivery path.** The analytics code takes about 2 % of the server's CPU on a cached query (a CPU profile under `npm run bench`: 1,000 documents, 16 keep-alive connections, an Apple M4 Pro, about 19,900 simple queries per second with analytics on).

### The size of the request log

The request logs of all projects together take at most 5 GB by default, about 5 million requests. An instance admin changes the limit in **Server admin › Activity › Limits**, from 1 to 1,000 GB ([Limits](../guides/activity.md#limits)).

When the logs grow over the limit:

- The oldest requests of the projects with the largest logs are deleted first. A project with little traffic keeps its log for its full retention.
- Rollups, charts, counts and the query statistics stay complete.
- The size is an estimate from the rows, with their indexes. It is counted as rows are written and deleted, so checking it costs nothing.

How far back the log reaches:

- **The request log** shows a note above a period that starts before the log does, with the date and the reason. The API and the MCP tools say the same in `approximate`.
- **Analytics › Settings** shows the size of the project's log and, when the limit cut it, since when it is complete. `GET …/analytics/settings` has it in `storage.log`.
- **Server admin › Activity › Limits** shows the size of all logs. `GET /v1/instance/logging` has it in `requestLog`.

To keep a longer log within the same size, turn off **reads** or lower the sample rate ([Settings](#settings)).

**A server whose log is already larger than the default limit** keeps everything for 24 hours after it starts with the limit. The server log and the Limits page say from when on requests are deleted. Save a higher limit before then to keep them. Any other size than the default applies as soon as you save it.

**The SQLite file does not shrink by itself.** SQLite reuses the space of deleted rows for new ones, so `analytics.db` stays as large as it once was and stops growing. To give the space back to the disk, run a full vacuum of `analytics.db` in a quiet hour. Counting goes on in memory meanwhile, and is written when it is done:

```bash
separe-server database vacuum --database analytics --dry-run
separe-server database vacuum --database analytics --yes
```

The same action is in **Server admin › Database & storage › Maintenance** ([Vacuum (full)](database.md#maintenance)).

### Demo history

The demo project (`separe demo`) comes with about six months of synthetic history. It is generated straight into the rollups and the request log.

- The last 31 days are in full detail, and the months before per hour. So [usage](../reference/http-api/activity-and-analytics.md#usage) shows several months, and every grouped view and filter covers the whole range, exactly as recorded traffic would.
- The traffic: a website with a daily rhythm, Studio editors, an MCP agent, form posts, bots, a slow query after a "deploy", and a short burst of server errors.
- Every request has a source, client, origin, tag and types: the example website on `http://localhost:3000` (`website.*` tags), the Studio (`studio.*` tags), the CLI, scripts with the read token, MCP clients, a plugin's job and crawlers.
- Its queries cover what the [recommendations](#recommendations) look for: whole documents, unbounded lists, subqueries per result, and a public search that rarely hits the cache.
- [Media traffic](#media-traffic) covers 100 days: a few busy pictures, downloads of the PDFs, a website that shows a picture of the demo, and a deleted picture that pages still ask for.
- Two of the queries fail on purpose, with the server's real errors: an agent's unfinished query (400 `query_parse_error`), and a reporting export that sometimes runs over the evaluation budget (422 `query_too_expensive`).

## Keep the analytics in Postgres

Analytics is stored in SQLite by default, also when the content is in Postgres. It can be in a Postgres database instead. Every combination of the two works, and the Studio, the API and the MCP tools show the same numbers.

**Stay on SQLite** when the server has a lasting disk. It is the right choice for most servers: there is nothing to run, and the size limit keeps the file small.

**Use Postgres** when one of these is true:

- The server has no lasting disk, so a deploy would empty the analytics.
- The request log is large (tens of GB). Postgres deletes a day of it at once and gives the disk space back.
- Reports read many days of the request log. Postgres reads only the days in question.
- You already run, back up and monitor Postgres.

**Which Postgres:**

- **`main`**: the database of the content, in a schema of its own. Nothing else to run. The analytics share its memory, disk and connections.
- **A database of its own**: for high traffic. A busy request log then does not slow down the content.

It needs Postgres 14 or newer, a database with the encoding UTF8, and a user that may create a schema. It uses no extension.

### Set it up

Run the setup on the server, in the directory with the `.env` file. Look at the plan first:

```bash
npx separe-server analytics setup --to main --dry-run
```

Then run it, and restart Separe:

```bash
npx separe-server analytics setup --to main
```

For another Postgres, put the URL into the environment of the command, so the password does not end up in the shell history:

```bash
read -rs SEPARE_ANALYTICS_DATABASE_URL && export SEPARE_ANALYTICS_DATABASE_URL
npx separe-server analytics setup --to postgres
```

Paste the URL (`postgres://user:password@host:5432/analytics`) and press Enter; it is not shown. Without the variable, the command asks for the URL. `--to postgres://…` works too, but a shell keeps it in its history.

What the setup does:

1. It checks the connection, the version, the rights and the free connections.
2. It creates the database when it is missing and the user may, then the schema and the tables.
3. It copies the counts and statistics: the charts, routes, queries, usage, media traffic and the alert history.
4. It writes `SEPARE_ANALYTICS_DATABASE_URL` into `.env`. Other lines stay as they are.

What to know before:

- **The request log is not copied.** It starts empty in the new database. The old one stays where it was.
- **Restart soon after the setup.** What the running server counts between the copy and the restart goes into the old database only.
- **The same command can run again.** It asks before it replaces numbers that are in the target already. `--no-history` copies nothing.
- **`analytics.db` is not deleted.** Delete it by hand when you do not need it any more. `separe-server doctor` reminds you.

With Docker Compose, run it in a container of its own. The container cannot write the `.env` file of the host, so it prints the line to add:

```bash
docker compose run --rm separe analytics setup --to main
```

A new server is set up in one go with `separe-server init --analytics main`, or with `--analytics` of the [install script](install-script.md). All flags: [CLI: analytics](../reference/cli/server.md#separe-server-analytics).

### See the state

```bash
npx separe-server analytics status
```

It shows where the analytics are, how large they are, and whether the database answers. The same is in **Server admin › Database & storage**, in the check `analytics` of [`separe-server doctor`](install-and-configure.md#separe-doctor), in `GET /v1/instance/storage` and in the [metrics](performance-and-caching.md#monitoring).

### When the database does not answer

The content is not affected. The server starts and works without the analytics database.

- **Counting goes on in memory**, and is stored when the database answers again. Separe looks for it every 1 to 30 seconds.
- **The memory is limited:** 32 MB of request log and 200,000 rows of counts. Counts of the same minute, route or query share a row, so this usually lasts for hours.
- **When it is full, the request log goes first**, oldest requests first. Counts go last. What is missing is counted, and shown in the status, `doctor` and the Studio.
- **A restart meanwhile loses** what waits in memory.
- **Reports answer** `503 analytics_unavailable`.

### Go back to SQLite

The same command moves the counts and statistics back:

```bash
npx separe-server analytics setup --to sqlite
```

Restart Separe. The command prints the SQL statement that removes the old schema from Postgres.

### Size and backups

- **Disk:** Postgres needs more than SQLite: about one and a half times as much for the request log, and about twice as much for the counts. The [size limit](#the-size-of-the-request-log) applies to the request log on both.
- **Connections:** up to 5 for each Separe server. A connection pooler works, also in transaction mode.
- **Retention:** the request log has a partition for each UTC day. A day past the retention, or over the size limit, is dropped at once. The space is free right away, without a vacuum.
- **Backups:** the [server backup](server-backups.md#what-is-in-a-backup) does not contain analytics that are in Postgres. Back up the schema with the tools of your database, for example:

  ```bash
  pg_dump --schema separe_analytics "$SEPARE_ANALYTICS_DATABASE_URL" > analytics.sql
  ```

  With `main`, the schema is in the database of `SEPARE_DATABASE_URL`.

- **One schema for each Separe server.** Separe refuses the schema of another instance. Two instances in one database need two schemas: set `SEPARE_ANALYTICS_DATABASE_SCHEMA`.
- **Certificates:** `SEPARE_DATABASE_CA` is used for this connection too.

Measured times of both: [Benchmarks: analytics](../reference/benchmarks.md#analytics).

## Firewall integration

When the [firewall](firewall.md) blocks, rate-limits or logs a request, the decision and the rule are recorded with it. They show in:

- the **Blocked** tile, the firewall chart and its top rules on the overview;
- the request log filter `firewall`.

Blocks that happen on the website (`withSepareFirewall`, `createSiteFirewall`) are reported in batches, and shown as "at the website". Rules in monitor mode count as `log`.
