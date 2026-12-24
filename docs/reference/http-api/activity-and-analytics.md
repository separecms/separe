---
updated: 2026-12-24
---

# HTTP API: activity and analytics

The activity log of a project, an organization and the server, and the request analytics.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Activity](#activity)
- [Analytics](#analytics)

## Activity

Who did what, where and how: the activity log of a project, an organization or the instance. What is recorded, coalescing, retention, the archive and privacy are explained in the [Activity log guide](../../guides/activity.md). The same routes exist under three bases:

| Base | Who may read |
|---|---|
| `/v1/projects/:projectId/activity` | `activity:read` (project admins; custom roles and tokens can be granted it). |
| `/v1/organizations/:oid/activity` | Organization administrators: the organization's events and its projects'. |
| `/v1/instance/activity` | Instance admins: everything. |

- **`/v1/projects/:projectId/activity`**: dataset-scoped readers see their datasets. Private datasets are seen only by their readers. Type-scoped readers see only their types' content events.
- **`/v1/organizations/:oid/activity`**: an agent credential whose permissions do not include `admin` gets `403 forbidden`. A connection limited to some projects reads only their events (no organization events, no other projects' archives) and cannot change the settings (`403 limited_to_projects`).

| Method | Path (`…` is a base) | Permission | Description |
|---|---|---|---|
| GET | `…/activity` | read | `{ events, page, pageSize, total, pages, sort, order, filters, period, compare?, cursor, group? }`. |
| GET | `…/activity/:id` | read | `{ event, links: { document?: { id, dataset, type, exists, api }, revision?: { id, api }, request?: { requestId, api } } }`. |
| GET | `…/activity/facets` | read | `{ facets: { category, action, via, outcome, actorKind, actor, client, dataset, docType, targetType, ip, project?, organization? }, total, filters, period }`. |
| GET | `…/activity/live` | read | Server-Sent Events with the filters. |
| GET | `…/activity/export` | read | `?format=csv\|ndjson\|json` (default csv) and the filters (or `archive`): every matching event, streamed; `X-Activity-Total`. Recorded as `activity.exported` |
| GET | `…/activity/archives` | read | `{ archives: [{ scope, month, projectId, organizationId, file, events, bytes, sha256, targets, createdAt, updatedAt, download }], settings, filtered }` |
| GET | `…/activity/archives/:month` | read | The month's `.ndjson.gz` (`X-Archive-Sha256`); `?scope=` (a project id, the organization id or `instance`) at the organization and instance level. |
| POST | `…/activity/archive/run` | admin, instance admin | Run the archive job now. |
| GET | `…/activity/settings` | read | `{ settings: { retentionDays, archiveMonths, archiveEnabled, categories, agentReads, ip? }, stored, defaults, limits, level, canManage, backupTargets? }`. |
| PATCH | `…/activity/settings` | admin, organization administrator, instance admin | Change only the keys you send (`null` clears one). |

- **POST `…/activity/archive/run`**: the body is `{ dryRun?, scope? }`. `scope` is for the instance level. Not at the organization level. The answer is the job's report:

  ```text
  { ranAt, dryRun, scopes: [{ scope, cutoff, archiveEnabled, archived, deleted, months, prunedFiles,
    error? }], archived, deleted, vacuum }
  ```

  `deleted` counts events removed without an archive, where `archiveEnabled` is `false`.
- **PATCH `…/activity/settings`**: the body is `{ retentionDays?, archiveMonths?, archiveEnabled?, categories?, agentReads? }`; keys left out keep their value. The answer is as for GET.
  - `archiveEnabled: false` deletes events past the retention period instead of archiving them.
  - `categories` lists the categories this level records (`null`: all). `security` and `access` are always recorded.
  - `agentReads` (projects only) records agents' MCP read calls as `mcp.read` events.
  - `ip` is refused (`400 invalid_activity_settings`): addresses follow the [client details](../../guides/client-details.md#the-ip-address) setting `ip` of the level.
  - `null` for a key puts it back to its default.
  - Invalid values: `400 invalid_activity_settings`. Values above the instance's logging limits: `400 logging_limit_exceeded`.
- **PATCH `…/activity/settings`**: the same keys, merged into the stored settings.
- **GET `…/activity`**:
  - Filters use the one grammar of analytics and the activity log ([Activity: filters](../../guides/activity.md#filters-period-and-paging)): comma lists are OR, different dimensions are AND, `not.<dim>=` excludes, `(none)` means no value, a trailing `*` is a prefix, and `q` is one free-text value. An unknown `not.` dimension or an invalid value is `400 bad_request` with a hint.
  - The filter dimensions: `actor`, `actorKind`, `via`, `client`, `category`, `action` (`document.*` is a prefix), `outcome`, `project` (organization and instance), `organization` (instance), `dataset`, `targetType`, `target`, `docType`, `ip` and `q`.
  - `actorKind` also takes `admin_as_user`, `project_token`, `organization_token`, `instance_token`, `automation` and `plugin` (matched by credential or channel).
  - `ip` is the address as stored, or a prefix ending in `*` (`192.0.2.*`). The per-document route refuses it (`403 forbidden`).
  - `actor=<user id>` also matches the events of agents that acted for that person (`actor.onBehalfOf`).
  - `view=content` (project only): the content changes for a reader without `activity:read` who has `content:read`, as in a [digest's](../../guides/digests.md#sections) **Recent activity** section. Only the category `content`, in the reader's datasets and types, with no IP address, user agent or client, and emails only for a reader who may see member emails. `archive` and another `category` answer `400 bad_request`, as does another `view` value or `view` at the organization or the server.
  - `group=request`: one event per request id (the content or media change, else another change, else a review decision, else the MCP tool call), the request's other events in `event.folded`. `total` and paging count rows. With `after` or `archive`: `400 bad_request`; another value: `400 bad_request`.
- **`actor.onBehalfOf`** on an event: `{ id, name, email?, removed? }`, the person an agent acted for (a personal access token, an OAuth connection or a one-project OAuth grant). `email` only for readers who see member emails; `removed: true` when the account is gone (`name` is then the one the event recorded). Tokens of a project, an organization or the instance act for nobody. The CSV export has the columns `onBehalfOfId` and `onBehalfOfName`.
- **Failures**: a failed or denied MCP call (`mcp.tool`, `mcp.read`) or HTTP write (`request.denied`) has `details.error` (the code), `details.message`, `details.hint` and `details.status` (the HTTP status). Message and hint are cut at 300 characters, with secret-looking values redacted. An MCP call also has `details.tool`, `details.title` and `details.args` (for `call_api`: `method`, `path` and `query` as given, the body as its keys).
- **Callers from outside**: a `request.denied` event of a person or token of another organization has `actor: { kind, id: null, label: "Someone outside this organization" | "A token from outside this organization" }`, no `ip`, `userAgent` or `client`, and `details.outside: true` in the project's and the organization's log. The instance log (`GET /v1/instance/activity`) has a copy with the full identity, `projectId: null` and `details.project`, `details.dataset` ([Refused requests](../../guides/activity.md#refused-requests)).
- **`clientDetails`** on an event: `{ browser, os, device, country, at }`, recorded by [client details](../../guides/client-details.md) (the security area) for entries made in a request. Readers of the log only. The CSV export has the columns `browser`, `os`, `device` and `country`.
- **Period, paging and cursors** of `GET …/activity`:
  - Period: `range`, or `from` and `to`, and `tz`. `compare=previous|yearAgo`, or `compareFrom` and `compareTo`, adds `compare.total`. With none, the whole retained log.
  - Paging: `page`, `pageSize` (≤ 500), `sort` (`time`, `action`, `actor`, `category`, `count`) and `order`.
  - `after=<cursor>` answers `{ events, cursor, more }`: the events created or coalesced since, oldest first.
  - `archive=<YYYY-MM>` searches an archived month. It adds `archive: { month, files, scanned, truncated }`. An unknown month is `404 archive_not_found`.
- **GET `…/activity/:id`**: `event.actor.createdBy` (`{ id, name, email }`) names who created the token behind the event (recorded with the event as `details.tokenCreatedBy`). `event.actor.credential` is `{ type, exists? }`: `personal_token`, `oauth_connection`, `oauth_grant`, `project_token`, `organization_token`, `instance_token`, or `personal` for a personal credential deleted since (`exists: false`). `404 not_found` outside the reader's scope
- **GET `…/activity/facets`**: `[{ value, label?, count }]` per dimension, under the filters, most events first. The top 20; `?dim=` returns one dimension, up to 100 values (`limit`).
  - `actor` (Who) counts every event for its actor and for the person an agent acted for, once per event. Each value adds `kind` (`user`, `agent`, `token`, `system`, `anonymous`) and, for a person agents acted for, `onBehalf` (the agents' share of `count`). People are labelled by their current name (a removed account by the label its events recorded), so a person only agents acted for is there too. A person's `count` equals the `total` of `actor=<their id>`.
  - `total` counts every matching event once.
- **GET `…/activity/live`**: the events:
  - `welcome`: the filters and the `cursor`;
  - `activity`: `data.change` is `created`, `updated` or `backlog`. `id:` is the cursor;
  - `ping`: every 15 s. Credentials are re-checked, with `goaway` when they are gone;
  - `reconnect`: after an hour (`max_age`), or for a reader that stopped reading (`slow_consumer`, more than 1 MB queued).

  `after` or `Last-Event-ID` resumes, with at most 500 events. At most 5 streams per reader, then `429 too_many_connections`.
- **GET `…/activity/archives/:month`**: Narrowed readers get it filtered. Recorded as `activity.exported`. `404 archive_not_found`, `404 archive_missing`
- **Exports and archive downloads** answer `403 activity_export_disabled` for projects and organizations when the instance turned exports off.
- **GET `…/activity/settings`**: `settings` are in effect (bounded by the instance's limits) and `stored` is what this level saved.
  - `limits` is what the instance allows this level: `{ maxRetentionDays, requiredCategories, agentReads, exports }`.
  - `ip` is how this level's events keep addresses: `{ mode, follows: "client_details" }`, `mode` being `truncated`, `hashed` or `none`.
  - `backupTargets` (`[{ id, name, kind }]`) is where this level's archive files are copied.
    - For a project, its backup targets. Only for project admins. Otherwise it is left out.
    - At the organization and instance level, `[]`. Their archives stay in the data folder.

Logging limits (instance admins): the most projects and organizations may log.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/instance/logging` | instance admin | `{ limits, stored, defaults, requestLog }`. |
| PUT | `/v1/instance/logging` | instance admin | Replace the limits (`null` resets them). Recorded as `instance.logging_limits_updated`. |

- **The limits**: `{ activity: { maxRetentionDays, requiredCategories, agentReads, exports }, analytics: { maxRetentionDays, maxLogGb, logParams } }`.
  - `maxLogGb` (1–1000, default `5`) is the size of the request logs of all projects together. Above it the oldest requests of the largest logs are deleted ([The size of the request log](../../self-hosting/analytics.md#the-size-of-the-request-log)).
  - IP addresses are not a limit: the server's client details setting `ip` caps every level. `maxIp` is refused (`400 invalid_logging_limits`).
  - Stored settings above a limit are read as the limit. New ones answer `400 logging_limit_exceeded`.
  - Invalid values: `400 invalid_logging_limits`.
- **`requestLog`**: `{ bytes, limitBytes, completeSince?, limitedBy?, deletesFrom? }`, or `null` while nothing is recorded.
  - `completeSince` and `limitedBy: "size"` are there when the limit deleted requests: the logs of all projects are complete since then.
  - `deletesFrom`: the logs are over the default limit, and requests are deleted from this time on.

Saved filters (the person's or token's own, for the activity log and analytics) are [saved views](datasets.md#saved-views) of the kinds `activity` and `analytics`.

Save a filter under a name. The same name replaces its query (`200`); a new one is `201`:

```bash
curl -X POST "$SEPARE/v1/views/activity?scope=project:$PROJECT" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "name": "Agent writes", "query": { "via": "mcp", "not.outcome": "success", "range": "7d" } }'
```

List them, and delete one:

```bash
curl -s "$SEPARE/v1/views/activity?scope=project:$PROJECT" -H "Authorization: Bearer $ADMIN_TOKEN"
curl -X DELETE "$SEPARE/v1/views/activity/$FILTER_ID" -H "Authorization: Bearer $ADMIN_TOKEN"
```

- **A filter** is `{ id, kind, scope, name, query, createdAt, updatedAt }`. Someone else's filter answers `404 view_not_found`.
- **`PUT /v1/views/activity/:id`** replaces the name and the query of a filter you have.
- **`scope`** is `project:<id>`, `organization:<id>` (activity only) or `instance`. Without it the list returns your filters of every log of that kind.
- **`query`** holds the list route's parameters: dimensions, `not.<dimension>`, `q`, `range` or `from`/`to`, `tz` (analytics also `compare` and `studio`). Unknown keys and invalid values answer `400 bad_request`.
- **Saving** needs `activity:read` or `analytics:read` in the project, organization administrator or instance admin.

Per-document activity (the document's History › Activity tab):

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/activity/documents/:id` | `content:read` and read access to the document (a deleted one: to its type) | `?dataset=` (default: the project default). |

- **GET `/v1/projects/:projectId/activity/documents/:id`**: The list answer for the events of that document, including bulk events that list it. Email addresses, `ip` and `userAgent` are there only for callers with `activity:read`; everyone else gets the actor's name and the time. `404 not_found` for documents the reader cannot read

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
  "$SEPARE/v1/projects/$PROJECT/activity?action=document.*&via=mcp&range=7d&pageSize=20"
```

The response, shortened:

```json
{ "events": [{ "action": "document.edited", "via": "mcp",
    "actor": { "kind": "agent", "label": "Claude Code" },
    "count": 4, "changes": ["excerpt"],
    "summary": "Edited “Pricing” (page) with edit_document", … }],
  "total": 37, "cursor": "2026-11-13T11:20:04.512Z|aud_…", … }
```

## Analytics

Traffic, performance, query and agent statistics of a project. Recording, privacy and retention are explained in the [Analytics guide](../../self-hosting/analytics.md). Every read route (and live and export) takes the filter model of [Filters](#filters):

| Parameter | Values |
|---|---|
| `range` | `15m`, `1h`, `6h`, `24h` (default), `7d`, `30d`, `90d`, `1y`, `today`, `yesterday`, `thisMonth`, `lastMonth`. Or `from` / `to` (ISO 8601 or epoch ms, at most 400 days) |
| `tz` | IANA time zone for the calendar ranges and day and month buckets (default `UTC`; `400 bad_request` for an unknown zone) |
| `compare` | `previous` or `yearAgo`; or `compareFrom` and `compareTo`. Adds the comparison period (`range.compare`, and `compare` in overview, timeseries and explore) |
| `interval` | Chart step in seconds: `60`, `300`, `900`, `3600`, `21600`, `86400` (chosen from the range when omitted; at most 2000 points) |
| `dataset` | Datasets. Readers limited to datasets only see theirs (`403` for another) |
| `group` | Route group: `query`, `documents`, `mutations`, `assets`, `mcp`, `forms`, `routing`, `schema`, `admin`, `auth`, `other` |
| `actorKind` | `anonymous`, `token`, `agent` (MCP credentials), `user` (Studio sessions) |
| `actor` | A user, token or agent credential id |
| `source`, `origin`, `client`, `tag`, `type` | Where requests come from (`studio`, `website`, `server`, `mcp`, `cli`, `plugin`, `other`; an origin; `separe-js/0.32`; a request tag, `website.blog*` for a prefix; a document type) |
| `method`, `route`, `status`, `tool`, `cache`, `firewall` | `GET`…; a route template. |
| `project` | Instance routes only: project ids, `-` for instance traffic |
| `ms`, `fingerprint`, `requestId`, `error`, `q` | The request log only (requests, live, the request export) |

- **`method`, `route`, `status`, `tool`, `cache`, `firewall`**:
  - `status`: `2xx`…`5xx`, `error` or a code;
  - `tool`: an MCP tool;
  - `cache`: `hit`, `miss`, `bypass` or `304`;
  - `firewall`: `allowed`, `blocked`, `limited` or `logged`; `not.firewall=allowed` is every request the firewall acted on.
- **The request log's own dimensions** (one grammar with every other filter):
  - `ms`: the duration as a number range, both ends included: `ms=200..` (at least 200), `ms=..50`, `ms=100..500`. A plain number is `400`;
  - `fingerprint`: a query fingerprint (16 hex characters);
  - `requestId`: the `X-Request-Id`;
  - `error`: an error code such as `not_found`;
  - `q`: text in the path, route, tag, actor label, tool, user agent, error code or message, request id or `errorId`.
  - On the views over the rollups they are listed in `approximate`; facets and `groupBy` do not take them.

Filter rules (the grammar of the [activity log](#activity) too, with `actor` and `actorKind` named alike):

- Comma-separated values are OR, and dimensions are AND.
- `not.<dimension>=` excludes. `(none)` matches requests without a value.
- An unknown dimension or value is `400 bad_request` with a hint.

Every response carries:

- `filters`: normalized, as query parameters;
- `range`: with `tz`, and `compare` when asked;
- `resolution`: `minute`, `hour`, `raw` or `month`;
- `approximate: [{ filter, reason, section? }]`: filters a view could only apply to part of the range, or to a part of the response.

Lists page with `page`, `pageSize` (default 50, max 500), `sort` and `order`, and answer `{ items, page, pageSize, total, pages, sort, order, … }` ([Paged lists](../http-api.md#paged-lists)). The rows are always in `items`.

Recorded requests carry `tag` (`?tag=` or `X-Separe-Tag`, `[A-Za-z0-9._-]{1,75}`; an invalid tag on any API request is `400 invalid_tag`), `client` (`X-Separe-Client: <name>/<version>`, the MCP `clientInfo`, or the User-Agent family), `origin`, `source` and `types`. See [Where requests come from](../../self-hosting/analytics.md#where-requests-come-from).

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/projects/:projectId/analytics/overview` | S, T | `analytics:read` | Traffic, errors, latency, routes, queries and insights. |
| GET | `…/analytics/timeseries` | S, T | `analytics:read` | Metrics per interval. |
| GET | `…/analytics/routes` | S, T | `analytics:read` | Endpoints with their traffic and latency, paged. |
| GET | `…/analytics/queries` | S, T | `analytics:read` | GROQ queries by fingerprint. |
| GET | `…/analytics/queries/:fingerprint` | S, T | `analytics:read` | One query in depth. |
| GET | `…/analytics/requests` | S, T | `analytics:read` | The request log, newest first. |
| GET | `…/analytics/requests/:id` | S, T | `analytics:read` | One request. Headers and bodies are never stored. |
| GET | `…/analytics/agents` | S, T | `analytics:read` | MCP usage by tool and credential. |
| GET | `…/analytics/facets` | S, T | `analytics:read` | `?dim=<dimension>&limit=20` (max 500). |
| GET | `…/analytics/explore` | S, T | `analytics:read` | `?metrics=requests,errors,errorRate,p50,p95,bytes,cacheHitRatio&groupBy=<dim>[,<dim>]&interval=&seriesLimit=10`. |
| GET | `…/analytics/media` | S, T | `analytics:read` | `?list=files\|large\|missing\|origins`: the traffic of the media library's files. |
| GET | `…/analytics/live` | S, T | `analytics:read` | Server-Sent Events. |
| GET | `…/analytics/usage` | S, T | `analytics:read` | `?months=13&tz=` (1 to 25). |
| GET | `…/analytics/export` | S, T | `analytics:read` | Export every matching row. |
| GET | `…/analytics/alerts` | S, T | `analytics:read` | The events page (`items`, `page`, `pageSize`, `total`, `pages`; `order=asc` for oldest first). |
| GET | `…/analytics/settings` | S, T | `analytics:read` | The analytics settings and storage. |
| PATCH | `…/analytics/settings` | S, T | `admin` | Merge `{ enabled?, sampleRate?, retentionDays?, logParams?, slowQueryMs?, alerts? }` into `settings.analytics` (400 `invalid_analytics_settings`; `ip` is refused, see the next item). |
| POST | `…/analytics/alerts/test` | S, T | `admin` | Sends a test notification to the alert channels: `{ email: [{ to, ok, error? }], webhooks: [{ id, queued, reason? }], emailDelivers, emailStatus }`. |
| DELETE | `/v1/projects/:projectId/analytics` | S, T | `admin` | Erases the project's analytics. |
| GET | `/v1/instance/analytics/{overview,timeseries,routes,queries,queries/:fingerprint,requests,agents,alerts,facets,explore,usage,export}` | S, I | instance admin; an `ops` instance token reads every view but `requests` and `export` | The same over every project (`alerts`: `{ range, firing, events }` with `projectName`). |
| GET | `/v1/instance/analytics/live` | S | instance admin | The live stream over every project (`project=` narrows). |
| GET | `/v1/instance/analytics/requests/:id` | S | instance admin | One request of any project, as above. |

- **An `ops` instance token sees no personal data** in the instance views:
  - `queries/:fingerprint`: `actors` of people have `actor: null` and `label: null` (their counts stay), `recent` is `[]`, and `params` values are `null`.
  - `agents`: credentials that act for a person (personal agent tokens) and labels that are emails have `label: null`.
  - `queries`: `q` searches the query text only (`searchIn=text`).
  - The `actor` dimension (`facets?dim=actor`, `explore?groupBy=actor`, an `actor=` filter) answers `403 forbidden` with `details.required: "instance:admin"`.

- **GET `/v1/projects/:projectId/analytics/overview`**:

  ```text
  { range, settings, totals, previous, change, statusMix, groups, actorKinds, datasets,
    routes: { top, slowest, failing }, queries: { distinct, executions, totalMs, top, slowest, expensive },
    agents, firewall, insights, alerts: { firing, recent } }
  ```

  - `range.statsResolution` tells whether routes and queries came from the per-minute statistics (ranges up to 6 hours) or the hourly ones.
  - `totals`: `requests`, `s2`, `s3`, `s4`, `s5`, `errorRate`, `avgMs`, `p50`, `p95`, `p99`, `maxMs`, `bytes`, `cacheHitRatio`, `cacheHits`, `cacheMisses`, `notModified`, `blocked`, `rateLimited` and `logged`. `previous` is the same for the period before.
  - `insights`: `[{ level: info | warning | critical, code, message, hint?, link? }]`. The codes are `no_traffic`, `server_errors`, `client_errors`, `slow_query`, `expensive_query`, `low_cache_hit_ratio`, `latency_regression`, `traffic_spike`, `firewall_activity`, `agent_failures`, `large_images`, `missing_files` and `unknown_websites`.
- **GET `…/analytics/timeseries`**: one point per interval, empty intervals included. `range.resolution` is `minute` or `hour`.

  ```text
  { range, points: [{ t, requests, s2, s3, s4, s5, errors, errorRate, avgMs, p50, p95, p99, bytes, cacheHitRatio,
                      notModified, blocked, rateLimited }], compare? }
  ```
- **GET `…/analytics/routes`**: paged. MCP: `query_analytics { groupBy: ["method", "route"] }` (total time per route: this route through `call_api`).

  ```text
  { items: [{ method, route, group, requests, errors, serverErrors, errorRate, avgMs, p50, p95, p99, maxMs, totalMs,
              bytes, avgBytes, cacheHitRatio }], page, pageSize, total, pages, sort, order }
  ```

  - `sort`: `requests` (the default), `p50`, `p95`, `p99`, `errors`, `errorRate`, `time`, `bytes`, `avgMs` or `route`.
  - Routes are templates (`/p/:pid/:ver/data/query/:dataset`), never raw paths.
  - `range.resolution` is `minute` for ranges up to 6 hours within the last 48 hours, `hour` otherwise.
  - Export every row with `…/analytics/export?view=routes`.
- **GET `…/analytics/queries`**: GROQ queries by fingerprint.

  ```text
  { range, slowQueryMs, totalMs,
    items: [{ fingerprint, project, text, sample, params, datasets, count, errors, avgMs, p50, p95, p99, maxMs, totalMs,
              avgBytes, cacheHitRatio, cacheHits, cacheMisses, uncached, firstSeen, lastSeen, actors }],
    page, pageSize, total, pages, sort, order }
  ```

  - `totalMs` is all query time in the range, the base of a query's share.
  - `sort`: `count` (the default), `errors`, `errorRate`, `p50`, `p95` (or `slowest`), `max`, `avg`, `size` (average bytes), `cache` (hit ratio), `expensive` (total time) or `recent`.
  - `order`: `desc` (the default) or `asc`. Nulls come last.
  - `q` searches the query text, a fingerprint prefix, and the requests that ran the query: route, path, tag, actor and error. Request matches come through the sampled request log. They are listed in `approximate` when it found rows, and those rows have `textMatch: false`.
  - `searchIn=text` searches only the query text (normalized text and sample). `searchIn=all` is the default.
  - One `actorKind` (`anonymous`, `token`, `agent`, `user`) keeps queries that kind of actor ran in the range. The numbers still cover every actor. `actors` in each item is the number of distinct actors.
  - `failing=1` keeps queries with errors.
  - `range.resolution` is as for routes.
  - Paged: `page` and `pageSize`.
  - Dimension filters other than one dataset narrow the list to the fingerprints that matching requests of the request log ran. They are listed in `approximate`.
  - Export every row with `…/analytics/export?view=queries`.
  - An unknown `sort`, `order`, `actorKind` or `searchIn` is `400 bad_request` with a hint.
- **GET `…/analytics/agents`**: MCP usage, hourly.

  ```text
  { range, totals: { calls, ok, errors, denied, approvals, avgMs },
    tools: [{ tool, calls, errors, denied, approvals, avgMs, credentials }],
    credentials: [{ credential, kind, label, calls, errors, denied, approvals, tools, topTools }],
    series: [{ t, ok, error, denied, approval }], list, items, page, pageSize, total, pages, sort, order }
  ```

  - `list=tools` (the default) or `list=credentials` picks what `items` pages.
  - `sort`: `calls` (the default), `errors`, `denied`, `approvals`, `avgMs` or `name`.
  - The `tool` and `actor` filters apply. Others are listed in `approximate` (`section: agents`).
- **GET `…/analytics/export`**: Streams every row that matches the filters, with no page limit.

  ```text
  ?view=requests|routes|queries|agents|explore|timeseries|usage|media|facets&format=csv|ndjson|json
  ```

  - The answer has `Content-Disposition: attachment; filename="separe-<project>-<view>-<from>_<to>.<ext>"`.
  - JSON is `{ filters, range, view, approximate, generatedAt, items }`.
  - `facets` needs `dim`. `explore` takes `groupBy` and `metrics`. `agents` and `media` take `list`.
- **GET `…/analytics/settings`**:

  ```text
  { settings, stored, defaults,
    instance: { enabled, minuteDays, hourDays, maxLogRate, flushMs, minuteStatsHours, alertMs, emailDelivers },
    webhooks: [{ id, name, enabled }], storage: { rows, oldestRequest, erasing, log: { bytes, completeSince, limitedBy } }, emailStatus,
    ip: { mode, follows: "client_details" } }
  ```

  `ip` is how the request log keeps addresses: the project's [client details](../../guides/client-details.md#the-ip-address) setting (`truncated`, `hashed` or `none`), changed with `PATCH /v1/projects/:projectId/client-details`.

  `storage.log` is the size of the project's request log and since when it is complete. `limitedBy` says why it does not reach further: `retention`, or `size` for the server's [size limit](../../self-hosting/analytics.md#the-size-of-the-request-log) (`limits.maxLogGb`). `storage.erasing` is `true` while an erase runs.

  `emailDelivers` and `emailStatus` (`{ mode, ok, provider, inherited, sandbox, message, hint }`) describe the project's email, which alert emails go through ([delivery status](../../self-hosting/email.md#delivery-status)). Not only the server transport.
- **GET `…/analytics/queries/:fingerprint`**: one query in depth. MCP: `list_analytics_queries { fingerprint }`.

  ```text
  { range, slowQueryMs, query: { …the list fields, projects, errorRate, share, formatted, formattedText },
    params: [{ name, value, logged, redacted }], previous,
    change: { count, errorRate, p50, p95, avgBytes, cacheHitRatio },
    series: [{ t, count, ok, errors, avgMs, p50, p95, maxMs, cacheHitRatio }],
    actors: [{ actor, actorKind, label, count, errors, avgMs, lastSeen, share }], actorsInRange,
      actorKinds: [{ actorKind, count, share }], datasets,
    projects, cache: { hits, misses, uncached, errors, hitRatio, sampled, notModified },
    sizes: { sampled, avgBytes, maxBytes, buckets }, errors: [{ code, status, message, hint, count, lastSeen }], recent,
    sources: { sampled, endpoints, origins, clients, tags, sources },
    recommendations: [{ code, level, title, detail, fix, example }] }
  ```

  - `projects` is for the instance only.
  - `sources` says where the query comes from, from the request log. Each list is `[{ key, count, errors, avgMs }]`.
  - `formatted` is the query as last sent, pretty-printed. Parameter values appear only when the project logs them. Secret-looking ones are `[redacted]`.
  - `previous` and `change` compare with the period of the same length before.
  - `cache.notModified` and `sizes` come from the sampled request log.
  - The series is per minute (`range.resolution: minute`) for ranges up to 6 hours, hourly otherwise.
  - `404 not_found` with a hint when the fingerprint did not run in the range.
- **GET `…/analytics/requests`**: the request log.

  ```text
  { items: [{ id, time, project, dataset, method, route, group, status, ms, bytes, cache, actorKind, actor,
    actorLabel, tool,
              firewall, ip, userAgent, fingerprint, params, error, requestId, path, query, referer, requestBytes,
              errorMessage, errorId, tag, client, origin, source, types }],
    page, pageSize, total, pages, sort, order, nextBefore, latestId }
  ```

  - It is paged. `sort` is `time` (the default), `ms`, `bytes` or `status`. Every dimension filter applies.
  - `requestId` is the `X-Request-Id`. `path` and `query` are the actual path and query string, with secret values redacted. `referer` is an origin. `error` is the error code of a 4xx or 5xx.
  - The period is `range` (default `24h`), or `from` and `to`. It applies to `after` and `before` too.
  - Filters: every dimension above, with the request log's own `ms`, `fingerprint`, `requestId`, `error` and `q`. For example `?status=5xx`, `?ms=500..&actor=tok_…`, `?not.firewall=allowed`, `?requestId=edge-7f3a91`.
  - `actorKind` and `actor` name who sent it, as in activity events.
  - Paging: `page` and `pageSize` (default 50, max 500). `before=<id>` pages to older requests. `after=<id>` returns only newer ones, for polling.
  - Export every matching row with `…/analytics/export?view=requests`.
- **GET `…/analytics/requests/:id`**: one request in depth. `404` outside the reader's datasets, or past retention.

  ```text
  { request: { …the list fields, errorHint, errorDetails, stack, timing: [{ name, start, ms }] },
    query: { fingerprint, text, params, source, normalized } | null,
    navigation: { newer, older }, related: { sameRequestId, sameActor } }
  ```

  - `timing` phases: `auth`, `query.parse`, `query.evaluate`, `query.serialize` and `query.cache`, in ms from the start of the request.
  - `query.source` is `request` (the text of a GET query, from its query string) or `sample` (the last logged sample of the fingerprint, for a POST query).
  - `stack`, and the internal message of a 500, are for admins only.
  - Request and response headers and bodies are never stored, so they are not returned.
  - `navigation` takes the list's filters (`?status=5xx&range=7d`), and names the next newer and older request under them.
- **GET `…/analytics/facets`**: the top values of a dimension in the filtered range. MCP: `query_analytics { groupBy: [dim] }`.

  ```text
  { dim, items: [{ value, label, count, share, errors, p95 }], total, requests, excluded, filters, range,
    resolution, approximate }
  ```

  - `label` is always a display name: an actor's or project's name, a readable source, actor kind, route group, status, cache or firewall value. Otherwise it is the value.
  - The dimension's own filter is left out, and named in `excluded`.
  - `dim` is any filter dimension but the request log's own (`ms`, `fingerprint`, `requestId`, `error`, `q`). `project` works on the instance only.
- **GET `…/analytics/explore`**: MCP: `query_analytics`.

  ```text
  { metrics, groupBy, totals, series: [{ key, group, points: [{ t, …metrics }] }],
    table: { items: [{ key, group, labels, …metrics }], page, pageSize, total, pages, sort, order },
    compare: { range, totals, points, groups } | null, filters, range, resolution, approximate }
  ```

  - Metrics: `requests`, `errors`, `errorRate`, `s4`, `s5`, `avgMs`, `p50`, `p95`, `p99`, `maxMs`, `bytes`, `cacheHitRatio`, `notModified`, `blocked` and `rateLimited`.
  - At most two `groupBy` dimensions. `file` stands alone, and only for a project ([Media traffic](#media-traffic)).
  - `sort` is a metric or `key`.
- **GET `…/analytics/media`**: see [Media traffic](#media-traffic). MCP: `query_analytics { groupBy: ["file"] }`.
- **GET `…/analytics/live`**: the events:
  - `welcome`;
  - `request`: a request row. `id:` is its log id;
  - `stats`: every second, `{ requests, rps, errors, errorRate, p95, windowSeconds }` over the last minute;
  - `ping`: every 15 s. Credentials are checked again;
  - `reconnect` or `goaway` at the end.

  It takes the same filters. `after=<id>` or `Last-Event-ID` resumes with the newer logged requests, at most 500. At most 5 streams per user or token, then `429 too_many_connections` with `Retry-After`. `503 analytics_unavailable` while analytics does not record (off, shutting down).
- **GET `…/analytics/usage`**: MCP: `get_analytics_usage`.

  ```text
  { items: [{ month, from, to, current, requests, bySource, cached, cachedShare, bytes, mcpCalls,
              content: [{ dataset, documents, assets, assetBytes, day }] }],
    months, current: { requests, documents, assets, assetBytes, datasets }, range }
  ```

  Content comes from a daily snapshot. The snapshot is also taken on the first read of a day.
- **GET `…/analytics/alerts`**: see [Alerts](../../self-hosting/analytics.md#alerts).

  ```text
  { range, rules: [{ id, label, metric, threshold, windowMinutes, minRequests, cooldownMinutes, group, dataset, enabled,
                     state: ok | firing | disabled | unknown, value, since, checkedAt, notifiedAt }],
    firing, events: [{ id, time, project, rule, label, metric, kind: fired | resolved, value, threshold,
      windowMinutes, notified }],
    channels: { email, webhooks: [{ id, name, enabled }] }, evaluatedEveryMs }
  ```

  - `range` defaults to `7d`. `pageSize` (or `limit`) caps `events`.
  - Dataset-scoped readers only get rules limited to one of their datasets, and `channels: null`.
- **PATCH `…/analytics/settings`**: `alerts` (`{ rules, email, webhooks }`, [configuration](../configuration.md#project-settings)) replaces the stored alerts. Webhook ids must belong to the project. Audited as `analytics.settings_updated`.
- **POST `…/analytics/alerts/test`**: 400 `no_alert_channels` without channels. Audited as `analytics.alert_tested`.
- **DELETE `/v1/projects/:projectId/analytics`**: erases the request log, rollups, route and query statistics, query texts, agent usage, firewall counters, and alert state and history. Settings and rules stay. Audited as `analytics.erased`.
  - `?dryRun=1` returns `{ dryRun: true, rows: { <table>: n }, total, oldestRequest }` without deleting.
  - `?confirm=<projectId>` erases and returns `{ erased: true, rows, total }`. Without it: `400 confirmation_required`.
  - An erase that takes longer than 15 seconds answers `202` with `{ erased: false, erasing: true, rows, total, hint }` and goes on in the background.
- **GET `/v1/instance/analytics/{overview,timeseries,routes,queries,queries/:fingerprint,requests,agents,alerts,facets,explore,usage,export}`**:
  - `project=<id>[,<id>…]` narrows to projects. `not.project=` excludes.
  - `project=-` selects instance-level traffic: sign-in, project lists and unknown project ids.
  - `groupBy=project` and `dim=project` work here.
  - `overview` adds `projects: [{ key, name, requests, errors, p95, … }]`.

Requests to the analytics routes themselves, health checks and the Studio's static files are not recorded.

### Examples

`$ANALYTICS_TOKEN` is a token with only `analytics:read` ([Access](../../self-hosting/analytics.md#access)).

```bash
# Overview of the last 7 days
curl "$SEPARE/v1/projects/$PROJECT/analytics/overview?range=7d" -H "Authorization: Bearer $ANALYTICS_TOKEN"

# The 10 most expensive queries this month
curl "$SEPARE/v1/projects/$PROJECT/analytics/queries?range=30d&sort=expensive&pageSize=10" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"

# Failing queries run by agents, most errors first
curl "$SEPARE/v1/projects/$PROJECT/analytics/queries?range=7d&actorKind=agent&failing=1&sort=errors" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"

# One query in depth, with recommendations
curl "$SEPARE/v1/projects/$PROJECT/analytics/queries/3f2a9c0d1e2b4a5f?range=7d" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"

# Slow requests of one token: at least 500 ms, blocked or rate-limited ones left out
curl "$SEPARE/v1/projects/$PROJECT/analytics/requests?range=24h&ms=500..&actor=$TOKEN_ID&not.firewall=blocked,limited" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"

# Live tail: poll with the newest id you have (the period applies too; default 24h)
curl "$SEPARE/v1/projects/$PROJECT/analytics/requests?range=1h&after=81234" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"

# Find the request a user reported by its X-Request-Id, then open it (timing, error, query, related requests)
curl "$SEPARE/v1/projects/$PROJECT/analytics/requests?range=7d&requestId=edge-7f3a91" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
curl "$SEPARE/v1/projects/$PROJECT/analytics/requests/81234" -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

The request log's period is `range` (default `24h`), or `from` and `to`. It applies to the list, the live tail (`after`) and paging (`before`).

Every export is recorded in the [activity log](../../guides/activity.md) as `analytics.exported`, with the view, the format, the filters and the period.

For long-term storage elsewhere, [export](#export) daily.

### Filters

Every analytics read takes the same filters: overview, timeseries, routes, queries, requests, agents, facets, explore, live, usage and export, on a project and on the instance.

**Time:**

- **`range`**: one of `15m`, `1h`, `6h`, `24h` (default), `7d`, `30d`, `90d`, `1y`, `today`, `yesterday`, `thisMonth`, `lastMonth`. Or **`from`** and **`to`**, as ISO 8601 or epoch milliseconds.
- **`tz`**: an IANA time zone (`Europe/Bratislava`; default `UTC`), for the calendar ranges and for day and month buckets.
- **`interval`**: the chart step in seconds: 60, 300, 900, 3600, 21600 or 86400.
- **`compare`**: `previous` (the period of the same length before) or `yearAgo`. Or **`compareFrom`** and **`compareTo`**. It adds a comparison period:
  - the overview gets `compare.totals` and `compare.change`;
  - the timeseries gets `compare.points`;
  - `explore` gets `compare.totals`, `compare.points` and `compare.groups`.

**Dimensions.** Comma-separated values are OR, different dimensions are AND, and `not.<dimension>` excludes.

- **`project`**: project ids; `-` is instance traffic. Instance analytics only.
- **`dataset`**: a dataset.
- **`group`**: a route group (`query`, `documents`, `mutations`, …).
- **`actorKind`**: `anonymous`, `token`, `agent` or `user`.
- **`actor`**: a user, token or agent credential id.
- **`source`**, **`origin`**, **`client`**, **`tag`**: see [Where requests come from](../../self-hosting/analytics.md#where-requests-come-from). A trailing `*` on a tag matches a prefix: `tag=website.blog*`.
- **`method`**: `GET`, `POST`, ….
- **`route`**: a route template.
- **`status`**: `2xx`, `3xx`, `4xx`, `5xx`, `error` (4xx and 5xx) or a code.
- **`type`**: a document type.
- **`tool`**: an MCP tool.
- **`cache`**: `hit`, `miss`, `bypass` or `304`.
- **`firewall`**: `allowed`, `blocked`, `limited` or `logged`. `not.firewall=allowed` is every request the firewall acted on.

These exist in the request log only (requests, live and the request export):

- **`ms`**: the duration as a range of milliseconds. `ms=200..` is at least 200, `ms=..50` at most 50, `ms=100..500` between (both ends included).
- **`fingerprint`**: a query fingerprint (16 hex characters).
- **`requestId`**: the request id (`X-Request-Id`).
- **`error`**: an error code, such as `not_found`.
- **`q`**: text in the path, route, tag, actor label, tool, user agent, error, request id or 5xx error id.

Rules:

- `(none)` matches requests without a value. `tag=(none)` gives untagged requests, `error=(none)` the ones without an error.
- `q` is one free-text value: it is never split on commas and cannot be excluded.
- On a view over the rollups (overview, charts, explore), a request-log-only dimension is listed in `approximate`; facets and **Group by** do not take them.
- An unknown dimension or value is `400 bad_request`, with a hint.
- A dataset outside your access is `403`.

```bash
# Website traffic of the blog pages, without crawlers, last 7 days compared with the 7 days before
curl -G "$SEPARE/v1/projects/$PROJECT/analytics/overview" \
  -d range=7d -d compare=previous -d source=website,server \
  -d 'tag=website.blog*' -d not.client=gptbot/1 \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

#### What a response says it answered

- **`filters`**: the filters, normalized, as query parameters.
- **`range`**: with `tz` and `compare`.
- **`resolution`**: `minute`, `hour`, `raw` for the request log, or `month` for usage.
- **`approximate`**: filters are never silently ignored. It lists `{ filter, reason, section? }` for every filter a view could apply only to part of the range, or not at all.

When `approximate` is set:

- **A range that starts before the filterable rollups do.** One dataset, route group or actor kind is still exact over the whole history. `explore`, facets and the overview's top sources always read the filterable rollups. So they report such a range even without filters, the overview with `section: "sources"`.
- **The query list narrowed by a dimension.** Queries are matched through the sampled request log (`section: "queries"`).
- **The agent report**, which is kept per tool and credential only (`section: "agents"`).
- **A period of the request log that starts before the log does** (`filter: "range"`). The reason names the retention or the size limit, and the size limit's says since when the log is complete.

#### Errors of the reports

Every analytics report can answer these. A `503` with `Retry-After` is worth a second try.

- **`503 analytics_busy`**: too many reports are in line, or this one waited 30 seconds.
- **`504 analytics_timeout`**: the report took longer than 30 seconds. Ask for a shorter range or fewer filters.
- **`503 analytics_read_failed`**: the reader of the analytics database stopped and was started again.
- **`503 analytics_unavailable`**: the analytics database does not answer (when it is Postgres), the server is shutting down, or its analytics collector is off.

### Paging

Every list pages:

- **`page`** (from 1) and **`pageSize`** (default 50, at most 500);
- **`sort`** and **`order`** (`desc` or `asc`).

Responses have `items`, `page`, `pageSize`, `total`, `pages`, `sort` and `order`.

The sorts per list:

- **`requests`:** `time` (default), `ms`, `bytes`, `status`. Also `after=<id>` (only newer requests, for polling) and `before=<id>` (older).
- **`routes`:** `requests` (default), `p50`, `p95`, `p99`, `errors`, `errorRate`, `time`, `bytes`, `avgMs`, `route`.
- **`queries`:** `count` (default), `slowest`, `p50`, `p95`, `max`, `avg`, `expensive`, `errors`, `errorRate`, `size`, `cache`, `recent`.
- **`agents`:** `calls` (default), `errors`, `denied`, `approvals`, `avgMs`, `name`. With `list=tools` (default) or `list=credentials`.
- **`alerts`:** the event history, by `time`.
- **`explore`:** the table, by any metric or `key`.

### Grouping and facets

`GET …/analytics/explore` answers any question of the traffic, over time and as a paged table, with any filters and a comparison period. The Studio's [grouped requests](../../self-hosting/analytics.md#group-requests-by-a-dimension) read it.

```bash
# Slowest website pages this week: p95 by tag, website traffic only
curl -G "$SEPARE/v1/projects/$PROJECT/analytics/explore" \
  -d range=7d -d source=website -d groupBy=tag \
  -d metrics=requests,p95,errorRate -d sort=p95 \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
# Requests over time stacked by source
curl "$SEPARE/v1/projects/$PROJECT/analytics/explore?range=24h&groupBy=source&metrics=requests" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

- **`metrics`**: `requests`, `errors`, `errorRate`, `s4`, `s5`, `avgMs`, `p50`, `p95`, `p99`, `maxMs`, `bytes`, `cacheHitRatio`, `notModified`, `blocked`, `rateLimited`. The default is requests, errors, errorRate, p50, p95, bytes and cacheHitRatio.
- **`groupBy`**: up to two dimensions. Any dimension but `q`, `project` on the instance, and `file` alone for a project.

It returns:

- **`totals`**;
- **`series`**: one per group for the `seriesLimit` largest groups (default 10), plus `(other)`. One series `all` without `groupBy`;
- **`table`**: `items` with the group values, labels and metrics, paged;
- **`compare`**.

`GET …/analytics/facets?dim=<dimension>&limit=20` returns the top values of one dimension in the filtered range. It feeds the filter suggestions and the overview's top lists. Each value has:

- `value` and `label`. The label is always set: an actor's or project's name; a readable name for sources, actor kinds, route groups, statuses (`404 Not Found`), cache and firewall values; `Untagged` and the like for `(none)`; otherwise the value itself;
- `count`, `share`, `errors` and `p95`.

The dimension's own filter is left out (`excluded`), so a filter bar can offer every value.

### Live

`GET …/analytics/live` is the stream behind the Studio's [Live toggle](../../self-hosting/analytics.md#watch-requests-live): a [Server-Sent Events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events) stream of the traffic as it happens, with the same filters. It comes from the server's memory, not from polling the database.

```bash
curl -N "$SEPARE/v1/projects/$PROJECT/analytics/live?source=website&status=error" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

The events:

- **`welcome`**: once. The filters, the newest logged request id, the stats interval and the stream limit.
- **`request`**: a request log row, the same row as `GET …/analytics/requests`. The SSE `id` is its log id. Rows arrive about a second after the request, when the log is written.
- **`stats`**: every second. `requests`, `rps`, `errors`, `errorRate` and `p95` over the last minute. These count every request, not only the sampled log.
- **`ping`**: every 15 seconds. Your credentials and access are checked again. A revoked token or an ended session ends the stream with `goaway`.
- **`reconnect`**, **`goaway`**: the stream ends. That happens after an hour (reconnect), on shutdown, or for a reader that stopped reading.

What to know:

- `after=<id>`, or the `Last-Event-ID` header that a browser's EventSource sends on reconnect, first sends the logged requests newer than that id.
- Each user or token can keep 5 streams open. A sixth is `429 too_many_connections`.
- Dataset-scoped readers only see their datasets.

### Media traffic

`GET …/analytics/media` is the report behind **Analytics › Media**. What the numbers count is in [Media traffic](../../self-hosting/analytics.md#what-the-numbers-mean). It is a project's report: the instance has none (404).

```bash
# The files that sent the most data this month
curl "$SEPARE/v1/projects/$PROJECT/analytics/media?range=30d&sort=bytes" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

- **`list`**: `files` (the default), `large` (images of 500 KB and more sent without a size), `missing` (addresses without a file) or `origins` (the websites).
- **`sort`**: `requests` (the default), `bytes`, `downloads`, `errors`, `plays`, `large` (the default of that list), `name` or `last`.
- **Filters**: `dataset`, `source` and `origin`. `q` narrows the list by name, address or website. Other filters are not applied, and `approximate` says so.

```text
{ days: { from, to, timezone: "UTC" }, since, recording, counts: "requests_that_reached_separe", mediaHost,
  totals: { requests, bytes, downloads, errors, notModified, plays, files }, previous: { …, change } | null,
  studio, series: [{ t, …counts }], findings, unnamed, other,
  missing: { addresses, requests, unnamed }, lists: { files, large, missing, origins },
  list, items, page, pageSize, total, pages, sort, order, range, filters, approximate }
```

- `since` is the first recorded day, and `mediaHost` the media host when one is set.
- `studio` are the Studio's own requests. They are not in the other numbers unless the filter names `source=studio`.
- `unnamed` are requests for files that were deleted, or that the caller may not see. `other` are those above the daily limit.
- An item of `files` and `large` has `asset`, `dataset`, the counts, `share`, `lastDay`, up to three `origins`, and `large: { requests, bytes }` when there were any.
- An item of `missing` has `address`. The list is empty for a caller who may not see every file of the project, and `missing.unnamed` counts them.
- An item of `origins` has `origin`, `files`, and `known`: whether the project's settings name the website, or `null` when they name none.

### Usage

`GET …/analytics/usage` reports usage per month, like Sanity's project Usage page:

```bash
curl "$SEPARE/v1/projects/$PROJECT/analytics/usage?months=13&tz=Europe/Bratislava" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

- **Per month:** `requests`, `bySource` (studio, website, server, mcp, cli, plugin, other), `cached` and `cachedShare` (answered from the query cache, or with 304), `bytes` out, and `mcpCalls`.
- **Per dataset:** `documents`, `assets` and `assetBytes`, from the last daily snapshot of each month. `current` has today's.

The snapshot is taken once a day per project, and stored with the analytics. A dataset-scoped reader sees its datasets only.

### Export

`GET …/analytics/export` streams **every** row that matches the filters, with no page limit.

```bash
# Every server error of the last 30 days, as CSV
curl -o errors.csv "$SEPARE/v1/projects/$PROJECT/analytics/export?view=requests&range=30d&status=5xx&format=csv" \
  -H "Authorization: Bearer $ANALYTICS_TOKEN"
```

- **`view`**: `requests` (the request log), `routes`, `queries`, `agents` (`list=tools|credentials`), `explore` (the table, with `groupBy` and `metrics`), `timeseries`, `usage`, `media` (`list=files|large|missing|origins`, project only), or `facets` (with `dim`).
- **`format`**:
  - `csv`: a header row (RFC 4180), nested values as `a.b` columns. Cells that start like a formula are prefixed, so spreadsheets keep them as text.
  - `ndjson`: one JSON object per line.
  - `json`: `{ filters, range, view, approximate, generatedAt, items }`.
- **The filename** names the project, the view and the range, such as `separe-<project>-requests-2026-11-06-1200_2026-11-13-1200.csv`.
