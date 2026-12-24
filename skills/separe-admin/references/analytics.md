# Analytics: traffic, alerts and erasing data

Request log, traffic and performance rollups, query and agent analytics, and alerts. Analytics is an optional module; its tools (toolset `analytics`) are offered while it is on. Reading traffic needs `analytics:read`; changing settings, alerts and erasing need `admin`. Guide: [Analytics](../../../docs/self-hosting/analytics.md); for agents: [Analytics for agents](../../../docs/self-hosting/analytics.md#for-agents).

## Filters (every read tool)

Every read tool takes `filters` and `exclude` (objects of dimension to a value or a list) plus `range` (`15m` to `1y`, `today`, `yesterday`, `thisMonth`, `lastMonth`), `from`/`to`, `tz` and `compare` (`previous`, `yearAgo`). It is the grammar of `list_activity` too, with who sent it named alike. Dimensions: `dataset`, `group`, `actorKind` (`anonymous`, `token`, `agent`, `user`), `actor` (token, credential or user id), `source` (`studio`, `website`, `server`, `mcp`, `cli`, `plugin`, `scanner`, `other`; `scanner` is probes for secret files and 404s of addresses Separe never serves, so `exclude: { source: ["studio", "scanner"] }` is what the Studio shows by default), `origin`, `client` (`separe-js/0.32`, `chrome/131`, `claude-code/2`), `tag` (a request tag; `website.blog*` matches a prefix), `method`, `route`, `status` (`5xx`, `error`, `404`), `type` (document type), `tool`, `cache`, `firewall` (`allowed`, `blocked`, `limited`, `logged`; `exclude: { firewall: "allowed" }` is everything the firewall acted on); in the request log only: `ms` (a range of milliseconds: `"500.."` at least 500, `"..50"`, `"100..500"`), `fingerprint`, `requestId`, `error` (a code) and `q` (text). `"(none)"` matches requests without a value. Lists page with `page` and `pageSize`. Read `approximate` in every answer: it names filters that could only be applied to part of the range or of the response, and tell the user. Details: [Filters](../../../docs/reference/http-api/activity-and-analytics.md#filters).

## Read traffic

1. `get_analytics_overview`: insights and firing alerts, plus the top sources, origins, clients, tags and types. Start here for "is the site slow?" or "who is calling the API?".
2. `query_analytics { groupBy: ["origin"] }`: where traffic comes from (group by `origin`, `client`, `tag`, `source` or `type`), and the values to filter on.
3. `query_analytics`: any other question. `groupBy` up to two dimensions, `metrics` (`requests`, `errors`, `errorRate`, `p50`, `p95`, `bytes`, `cacheHitRatio`, …), `sort`, `compare`. "Slowest website pages": `{ groupBy: ["tag"], filters: { source: "website" }, sort: "p95" }`. "Who calls the API": `{ groupBy: ["source", "client"] }`.
   Files: `{ groupBy: ["file"], sort: "bytes" }` gives the busiest files of the media library with data, downloads and websites, and `findings` with a next step (large images without a size, missing files, unknown websites).
4. `query_analytics { groupBy: ["method", "route"], sort: "p95" }`: endpoints with errors and latency, sorted and paged.
5. `get_analytics_usage`: usage per month (requests by source, cached share, bytes, MCP calls) and documents and assets per dataset.
6. `list_analytics_queries`: queries by fingerprint (runs, errors, p50/p95/max, size, cache hits, total time). Sort by any column (`sort: "expensive"`, `"p95"`, `"errorRate"`, `order: "asc"`); filter with `q` (the query text, a fingerprint prefix and the requests that ran it, e.g. a page tag; `searchIn: "text"` for the GROQ text only), `failing: true` or the shared filters (`filters: { actorKind: "agent" }` for the queries agents ran).
7. `list_analytics_queries { fingerprint }`: one query in depth: the formatted query, numbers against the previous period, who ran it (`actors`), errors with their hints, recent runs and `recommendations` (each with a fix and usually a rewritten `example`). To check a fix, run the example and the original through the `query` tool and compare; people use the Studio's **Query** page or the query's detail page under Analytics › Queries.
8. `list_analytics_requests`: the raw request log, newest first (default the last 24 hours): request id, path and query string with secrets redacted, status, timing, `actorKind` and `actor`, tag, client, origin, source, document types, error code and message. Filter only with `filters` / `exclude`: `{ status: "5xx" }`, `{ error: "not_found" }`, `{ requestId }`, `{ ms: "500.." }`, `{ q: "text" }`; to watch for new requests, call it again with `after` = the newest id you have.
9. `list_analytics_requests { id }` (a log id or an `X-Request-Id`): one request in depth: timing phases, error message, hint and details, the GROQ query and related requests. Headers and bodies are never stored.
10. `get_settings { section: "analytics" }`: settings, retention, sampling and the webhook ids an alert can use.

Slow requests: `list_analytics_requests { filters: { ms: "<slowQueryMs>.." }, sort: "ms" }` (every answer has the project's `slowQueryMs`, default 200), and slow endpoints: `query_analytics { groupBy: ["route"], metrics: ["requests", "p50", "p95", "maxMs"], sort: "p95" }`.

How to read a slow site: [Reading a slow site](../../../docs/self-hosting/analytics.md#reading-a-slow-site).

## Debug a failing request

1. Find it: `list_analytics_requests { filters: { status: "error" } }`, or by the id the user saw (`X-Request-Id` response header: `filters: { requestId }`; the `errorId` of a 500: `filters: { q }`). Open it with `list_analytics_requests { id }`.
2. Read `error`, `errorMessage`, `errorHint` and `errorDetails`, the `timing` phases and `query`. `related.sameActor` shows what the same actor did five minutes either side.
3. Headers and bodies are never stored. When you need them, ask the user to reproduce the call, or run it yourself with your own credential (`query` for a GROQ query, `call_api` for a management route).
4. To see whether it is one request or a pattern, group: `query_analytics { groupBy: ["route"], filters: { status: "error" } }`, or `groupBy: ["tool"]` for an agent's failing tools.

## Alerts

1. `list_analytics_alerts`: rules, state, history.
2. `update_settings { section: "analytics", value: { alerts: { rules, email, webhooks } } }`. `alerts` is replaced as a whole, so send the existing rules too.
3. A rule is `{ id, metric, threshold, windowMinutes?, minRequests?, cooldownMinutes?, group?, dataset?, label? }`: `error_rate` takes a share (`0.05` = 5 %), `p95` milliseconds, `server_errors` a count. Good starting points: `server_errors` at least 5 over 5 minutes; `p95` at least 1000 ms over 15 minutes with `group: "query"`. Up to 20 rules, 10 addresses and 5 webhooks.
4. Webhook ids come from `call_api` `GET /v1/projects/<project>/hooks` (create one first if needed; see [project-settings](project-settings.md#webhooks)).
5. `call_api` `POST /v1/projects/<project>/analytics/alerts/test` (body `{}`), then ask the user whether the email or webhook arrived. When the project's email does not deliver (dev inbox or server log; see `get_settings { section: "email" }`), say so.

## When reports fail

`503 analytics_unavailable` means that the analytics database does not answer, `analytics_busy` and `analytics_timeout` that the report was too much at once. The content is not affected. An instance admin sees the reason in `get_instance_status { part: "storage" }` ([Storage](backups-and-storage.md#storage)).

## Settings

`update_settings { section: "analytics", value: { … } }` with `enabled`, `sampleRate` (0–1), `logParams`, `logReads` (false: only writes in the request log), `logAgents` (false: no MCP requests in the request log), `slowQueryMs`. Invalid values return `400 invalid_analytics_settings`; values above the instance's logging limits `400 logging_limit_exceeded`. Client IPs are not set here: they follow section `clientDetails` (`ip`: `truncated`, `hashed` or `none`). Keep the privacy default `logParams: false` unless the user asks otherwise ([Privacy](../../../docs/self-hosting/analytics.md#privacy)).

Retention: how long the request log is kept (1–90 days) changes only with `update_settings { section: "retention", value: { analytics: 14 } }`. The `analytics` section shows `retentionDays` and refuses another value with that hint.

The log also has a size limit for the whole server (`maxLogGb` in the `limits` of the instance section `logging`, 5 GB by default; instance admins). When it cut the log, answers have an `approximate` entry with `filter: "range"` that says since when the log is complete. Do not read missing older requests as no traffic: charts and counts still cover them.

## Erase

Erasing analytics data is [Studio only](../../../docs/reference/permissions.md#agent-boundaries): a person erases it in Analytics › Settings. Give the user `details.url` of the `403 studio_only` answer. Settings and rules stay; recording continues unless `enabled: false` is set in the `analytics` section first (agents may set it).
