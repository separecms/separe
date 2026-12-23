---
updated: 2026-12-23
---

# MCP: automations, analytics and email

Automations, request analytics, the activity log and email.
How tools are grouped, toolsets, results, errors and paging are on the [MCP tools reference](../mcp-tools.md) page.

**On this page**

- [Automations](#automations)
- [Analytics](#analytics)
- [Activity](#activity)
- [Email](#email)

## Automations

The tools run the [automation routes](../http-api/automations-and-webhooks.md#automations) in-process as the agent. Offered while the automations module is on. See [Automations](../../guides/automations.md) and the [Automation reference](../automations.md).

Groups: `automations.read`, `automations.write`, `automations.manage` and `automations.run`. `automations` covers all four.

| Group | Tool | Permission | Annotations | Arguments |
|---|---|---|---|---|
| `automations.read` | `list_automation_step_types` | `automations:read` | read-only | `types?` |
| `automations.read` | `list_automations` | `automations:read` | read-only | – |
| `automations.read` | `get_automation` | `automations:read` | read-only | `id`, `versions?` |
| `automations.read` | `list_automation_templates` | `automations:read` | read-only | – |
| `automations.write` | `create_automation_from_template` | `automations:write` | open world | `template`, `params?`, `id?`, `title?`, `test?`, `dryRun?` |
| `automations.read` | `get_automation_version_diff` | `automations:read` | read-only | `id`, `fromVersion?`, `toVersion?` |
| `automations.write` | `restore_automation_version` | `automations:write` | | `id`, `version`, `ifVersion?`, `dryRun?` |
| `automations.write` | `test_automation` | `automations:write` | idempotent | `id` or `definition`, `documentId?`, `sample?`, `input?`, `ai?` |
| `automations.write` | `upsert_automation` | `automations:write` | idempotent | `definition`, `ifVersion?`, `dryRun?` |
| `automations.manage` | `set_automation_enabled` | `automations:write` | destructive | `id`, `enabled`, `version?` |
| `automations.manage` | `rotate_automation_hook_key` (confirm) | `automations:write` | destructive | `id`, `signingSecret?`, `secret?`, `clear?` |
| `automations.run` | `run_automation` | `automations:run` | open world | `id`, `input?`, `documentId?`, `documentIds?`, `dryRun?` |
| `automations.read` | `list_automation_runs` | `automations:read` | read-only | `id?`, `status?`, `documentId?`, [paging](../mcp-tools.md#paging) |
| `automations.read` | `get_automation_run` | `automations:read` | read-only | `runId` |
| `automations.run` | `retry_automation_run` | `automations:run` | | `runId`, `fromStep?` |
| `automations.run` | `cancel_automation_run` | `automations:run` | destructive | `runId` |

- **`list_automation_step_types`**: call it first.
  - Without `types`: the format and an index of every step and trigger type (type, title, what it does, side effect), plugin steps (`plugin:<plugin>/<step>`) of enabled plugins included.
  - With `types`: their full definitions (the `with` schema, output, needs, dry-run behaviour, example; for triggers the `$trigger` fields).
- **`list_automation_templates`**: the [templates](../../guides/automations.md#start-from-a-template), each with its steps in words and its params with this project's options and defaults. `available: false` names the modules a template needs.
- **`create_automation_from_template`**: builds the automation from the params (omitted ones take the defaults).
  - `dryRun: true` saves nothing: the definition and its validation, and with `test` a dry run of it.
  - Without it, a draft (off) under `id`, the template's id or a free one next to it. With `test`, a dry run of the saved draft.
  - `422 invalid_template_params` lists each param's problem. A `team` template (agents) needs a project admin.
- **Examples**: the `separe-automations` skill has the definitions as JSON to adapt (`references/examples.md`).
- **`get_automation_version_diff`**: what changed between two versions (a number, `draft` or `active`; default: the draft against the version before it), with a one-line summary.
- **`restore_automation_version`**: rollback. The version's definition becomes a new draft version; the active one keeps running until `set_automation_enabled`. `dryRun: true` shows the changes against the draft first.
- **`list_automations`**: id, title, enabled, trigger type, versions, pending approval, last run, 24-hour counts, a pause and the open or acknowledged [failure alert](../../guides/automations/runs-and-security.md#failure-alerts) (`alert`: state, failures, since, `lastRunId`, error).
- **`get_automation`**: the draft definition and state. `versions: true` adds the saved versions.
- **`test_automation`**: every step's input, output and `dryRun` (`ran`, `simulated`, `skipped`). No `perform`: nothing is ever sent over MCP.
  - `input` is `$trigger.input`, also next to `documentId`.
  - `ai: true` runs the AI steps (except `ai.agent`) on the configured model. Their writes stay simulated.
  - `if` and `filter` outputs have `explain`, and a trigger filter that does not match ends the test with `error.explain` ([Why a condition matched](../../guides/automations/runs-and-security.md#why-a-condition-matched)).
- **`upsert_automation`**: saves a draft version and returns the automation's summary. `409 version_mismatch` when `ifVersion` is stale. `400 invalid_automation` with the issues.
  - `dryRun: true` saves nothing and validates: `valid`, `issues` (path, code, message, hint, level), `needs`, `sideEffects` and the saved automation's current `draftVersion`.
- **`set_automation_enabled`**: turns an automation on or off.
  - `enabled: true` activates the draft, or a `version`. It needs every permission the steps use and every secret they reference.
  - An agent credential enabling external or destructive steps gets `approval.state: "pending"`. The request in All tasks names `set_automation_enabled` with `{ id, enabled, version }` and runs when a person approves. Do not retry.
  - `enabled: false` stops new runs. Runs in progress finish. The definition and the history are kept.
- **`run_automation`**: a real run of an enabled automation (`mcp` and `manual` triggers).
  - `dryRun: true` tests the same run on the saved draft instead, without side effects, as `test_automation` with `id` does. It needs `automations:write`, and the automation need not be enabled.
- **`list_automation_runs`**: newest first, without the trigger payload (`get_automation_run` has it).
- **`get_automation_run`**: every step with its input (secrets redacted), output, error and timings; a retried step's earlier attempts (`retries`) and next one (`retry`), the `onError` that handled a failure (`fallback`); a `waitFor` step's `why`, and a waiting run's `waiting.event.misses` ([Why a wait goes on](../../guides/automations/runs-and-security.md#why-a-wait-goes-on)).
- **`retry_automation_run`**: for failed, timed-out or cancelled runs.
- **`cancel_automation_run`**: cancels the run's open approval tasks too.

Plain route calls have no tool: use `call_api`. Each route is judged in the group of the matching tool, so a policy holds both ways alike.

- Delete an automation (`automations.manage`, needs `confirm: true`):

  ```http
  DELETE /v1/projects/<project>/automations/<id>
  ```

- Secrets: `GET …/automation-secrets` lists names, hints and hosts. Setting and deleting them is [Studio only](../permissions.md#studio-only).
- Failure alerts: `GET …/automation-alerts?state=open,acknowledged,resolved` (`automations.read`) and `POST …/automation-alerts/<automationId>/acknowledge` (`automations.manage`; `409 no_open_alert` when there is none).
- Validation alone, for a credential that may only read: `POST …/automations/validate { definition }` (`automations.read`).

Approvals are for people by default. An agent that meets a waiting run (`waiting.kind: "approval"`) tells the user which task waits, instead of deciding it. It finds the task with `list_tasks` and `kind: ["automation_step"]`, and the id is `step:<waiting.taskId>`. It decides with `decide_task` only when the automation explicitly allows agents and the user asked it to.

## Analytics

Group `analytics`. Offered while the analytics module is on. See [Analytics](../../self-hosting/analytics.md). The settings and alert rules are the `analytics` section of [`get_settings` / `update_settings`](settings.md#settings).

Every read tool takes the [filters](../http-api/activity-and-analytics.md#filters). In the table, "filters" means these arguments:

- `filters`: an object of dimension to value, or to a list of values. A list is OR, different dimensions are AND. The dimensions are those of [`GET …/analytics`](../http-api/activity-and-analytics.md#analytics).
- `exclude`: the same, excluded.
- `range` (such as `7d`, `today`, `yesterday`, `thisMonth` or `lastMonth`), `from`, `to` and `tz`.
- `compare`: `previous` or `yearAgo`.

```json
{
  "filters": { "actorKind": "agent", "status": ["4xx", "5xx"], "ms": "500.." },
  "exclude": { "firewall": "allowed" },
  "range": "7d"
}
```

- `list_activity` takes the same grammar, with `actor` and `actorKind` named alike.
- The request log's own dimensions are `ms` (a range of milliseconds: `"200.."`, `"..50"`, `"100..500"`), `fingerprint`, `requestId`, `error` and `q`.
- An unknown dimension or value is an error with a hint.
- List tools take `page` and `pageSize` and return `{ items, page, pageSize, total, pages }`.
- `approximate` names filters a view could only partly apply.

| Tool | Permission | Annotations | Arguments |
|---|---|---|---|
| `get_analytics_overview` | `analytics:read` | read-only | filters, `detail?` |
| `query_analytics` | `analytics:read` | read-only | `metrics?`, `groupBy?`, `interval?`, `sort?`, `order?`, `series?`, `seriesLimit?`, `page?`, `pageSize?`, filters |
| `get_analytics_usage` | `analytics:read` | read-only | `months?`, `tz?`, `dataset?` |
| `list_analytics_queries` | `analytics:read` | read-only | `fingerprint?`, `detail?`, `dataset?`, `sort?`, `order?`, `q?`, `searchIn?`, `failing?`, `page?`, `pageSize?`, filters |
| `list_analytics_requests` | `analytics:read` | read-only | `id?`, `sort?`, `order?`, `page?`, `pageSize?`, `before?`, `after?`, filters |
| `list_analytics_alerts` | `analytics:read` | read-only | `range?`, `page?`, `pageSize?`, `order?` |

- **`get_analytics_overview`**: a summary by default (three rows of each top list, five recent errors, short rows); `detail: true` returns every row. Start here for "why is my site slow?". Same data as [`GET …/analytics/overview`](../http-api/activity-and-analytics.md#analytics). It returns:
  - traffic, error rate, latency percentiles, cache hit ratio and firewall blocks;
  - the busiest, slowest and failing routes, and frequent, slow and expensive queries;
  - agent usage, top sources, origins, clients, tags and types;
  - `insights` (plain-language findings with hints) and `alerts`.
- **`query_analytics`**: metrics as a paged table, grouped by up to two dimensions (`groupBy`), with the compare period. The endpoints are `groupBy: ["method", "route"]` (sort by `p95` or `errorRate`); the top values of a dimension (origins, clients, tags, sources, types) are `groupBy: [dim]`, with `(none)` for requests without a value and `(other)` past 200 distinct values per hour. `series: true` adds the points over time (one series per top group up to `seriesLimit`); they are most of the answer, so ask for them only to draw or read a trend. As [`GET …/analytics/explore`](../http-api/activity-and-analytics.md#analytics). The Studio's **Requests › Group by** reads the same data.
  - `groupBy: ["file"]`, alone: the busiest files of the media library, with `bytes`, `downloads`, `errors`, `plays` and `origins`, plus `findings` and `missing` ([Media traffic](../../self-hosting/analytics.md#media-traffic)). Files the credential may not see are counted in `unnamed`.
- **`get_analytics_usage`**: usage per month: requests by source, cached share, bytes out and MCP calls, plus documents, assets and asset bytes per dataset from the daily snapshot. `months`: default 13, max 25.
- **`list_analytics_queries`**: GROQ queries by fingerprint (literals replaced), with runs, errors, p50/p95/max, total time, size, cache hit ratio and the number of distinct actors, plus `totalMs` of all queries.
  - `sort`: `count`, `slowest`, `p50`, `p95`, `max`, `avg`, `expensive`, `errors`, `errorRate`, `size`, `cache` or `recent`. `order`: `desc` or `asc`.
  - `search`: matches the query text, a fingerprint prefix and the requests that ran the query. `searchIn`: `all` (the default) or `text`, only the GROQ text.
  - `filters: { actorKind: "agent" }` keeps the queries that kind of actor ran; `dataset` applies to the statistics. Other dimensions match through the sampled request log and are listed in `approximate`.
  - `pageSize`: default 20, max 500.
- **`list_analytics_queries { fingerprint }`**: one query in depth. `range` defaults to `7d`; `dataset` narrows it. Without `detail: true` the series is left out and the recent runs are the five newest, in short rows. It returns:
  - the formatted query and its parameters, with secrets redacted;
  - the numbers with the change against the previous period, series, who ran it (`actors` with `actor` and `actorKind`, and `actorKinds`), datasets, cache behaviour and response sizes;
  - errors with code, message and hint, and recent runs;
  - `recommendations`: level, detail, fix and example.
- **`list_analytics_requests`**: the request log, newest first. Page with `page`, poll with `after` (only newer requests), or page back with `before`.
  - Arguments: filters (`range` defaults to `24h`; e.g. `{ "filters": { "status": "5xx" } }`, `{ "filters": { "ms": "500..", "actor": "tok_…" } }`, `{ "filters": { "requestId": "edge-7f3a91" } }`), `sort?` (`time`, `ms`, `bytes`, `status`), `order?`, `page?`, `pageSize?` (default 20, max 500), `before?` and `after?`.
  - Each request: request id, route template, actual path and query string (secret values redacted), status, timing, `actorKind`, `actor` and `actorLabel`, tag, client, origin, source, document types, and error code and message. Headers and bodies are never stored.
- **`list_analytics_requests { id }`**: one request in depth (`id`: its log id or its `X-Request-Id`), as [`GET …/analytics/requests/:id`](../http-api/activity-and-analytics.md#analytics). `range` says where to look for an `X-Request-Id`, default `7d`. It returns:
  - every field, timing phases, and the error code, message, hint and details (stack traces for admins);
  - the GROQ query (the text of a GET query, or the last logged sample of a POST query's fingerprint), newer and older ids, and related requests (`sameRequestId`, `sameActor`).
- **`list_analytics_alerts`**: alert rules with their state (`ok`, `firing`, `disabled`, `unknown`) and last value, firing alerts, and the fired and resolved history with where each notification went. `range` defaults to `7d`. See [Alerts](../../self-hosting/analytics.md#alerts).
- **Testing the alerts** (`admin`): `call_api` `POST /v1/projects/<project>/analytics/alerts/test` sends a test notification to the alert emails and webhooks. It returns per channel whether it was sent or queued.
- **Erasing analytics** (`admin`): `call_api` `DELETE /v1/projects/<project>/analytics` with `query: { confirm: "<project>" }` and `confirm: true` erases the project's analytics data. Settings and alert rules stay. `dryRun: true` returns the row counts first. Audited as `analytics.erased`.

## Activity

Group `admin.audit`. See [Activity log](../../guides/activity.md).

The filters are the [activity filters](../../guides/activity.md#filters-period-and-paging):

- `filters`: an object of dimension to value or list, for example `{ "via": "mcp", "action": "document.*" }`;
- `exclude`: the same, excluded;
- the dimensions: `actor`, `actorKind`, `via`, `client`, `category`, `action`, `outcome`, `dataset`, `targetType`, `target`, `docType`, `ip` and `q`;
- `actorKind` also takes `admin_as_user`, `project_token`, `organization_token`, `instance_token`, `automation` and `plugin`;
- `range`, `from`, `to`, `tz`, and `archive` (`YYYY-MM`) to search an archived month;
- `savedFilter`: one of your saved filters, by id or name. What you pass is added on top.

An unknown dimension is an error with a hint.

| Tool | Permission | Annotations | Arguments |
|---|---|---|---|
| `list_activity` | `activity:read` | read-only | `scope?`, `organizationId?`, `filters?`, `exclude?`, `range?`, `from?`, `to?`, `tz?`, `archive?`, `savedFilter?`, `document?`, `dataset?`, `archives?`, `facets?`, `facetLimit?`, `after?`, `group?`, `page?`, `pageSize?`, `sort?`, `order?` |
| `get_activity_event` | `activity:read` | read-only | `scope?`, `organizationId?`, `everywhere?`, `id` |

- **`list_activity`**: who did what, where and how, newest first. As [`GET …/activity`](../http-api/activity-and-analytics.md#activity). `pageSize` defaults to 20 (at most 500). `group: "request"` shows one row per request, its other events in `folded`; `filters: { actor: <user id> }` includes what agents did for that person.
  - `scope`: `project` (default), `organization` or `instance`. `document` works in the project scope only (`400 bad_request` elsewhere).
  - Each event: actor, action, category, via, client, outcome, target and its label, document type, revision, changed field paths, summary and redacted details.
  - Draft edits are coalesced (`count`, `firstTs`). Bulk writes and MCP calls list their documents in `details.documents`.
  - `document` returns one document's activity to any reader of it. It then needs read access to that document instead of `activity:read`.
  - `archives: true` lists the archived months. `after` (a `cursor`) tails new events.
  - `facets` (dimension names, e.g. `["actor"]`) answers `{ facets, total, filters, period }` instead of events: the matching events counted per value, as [`GET …/activity/facets`](../http-api/activity-and-analytics.md#activity). `facets.actor` lists who acted and the people agents acted for (`kind: "user"`, `onBehalf`). `facetLimit` is the number of values (default 20, at most 100). With `document`, `archive`, `after` or `group`: `400 bad_request`.
  - `sort`: `time`, `action`, `actor`, `category` or `count`.
- **`get_activity_event`**: one event with its links: the document, the revision (`GET …/data/history/<dataset>/documents/<id>?revision=<rev>`) and the request in analytics. It names the person an agent acted for (`actor.onBehalfOf`) and the credential (`actor.credential`); a failed or denied call keeps the message, hint and HTTP status in `details`.
- **Every matching event**: `list_activity` answers `exportUrl`, a link to `GET …/activity/export?…&format=ndjson` with the same filters. GET it with this credential; `format=csv` or `json` for the other formats. Recorded as `activity.exported`.
  - `403 activity_export_disabled` when the instance turned exports off.
- **Saved filters**: your own saved filters of this project's activity log and analytics are saved views: `list_views`, `upsert_view` and `delete_view` with `kind: "activity"` or `"analytics"`. As [`/v1/views/:kind`](../http-api/datasets.md#saved-views).
  - `kind` is `activity` or `analytics`. `query` holds the list route's parameters, for example `{ "via": "mcp", "not.outcome": "success", "range": "7d" }`.
  - Saving the same name again replaces it. Saving needs read access to that log.
  - Apply an activity filter with `list_activity { savedFilter }`; pass an analytics filter's `query` to the analytics tools.

`scope: "organization"` reads an organization's log (its administrators; an agent credential without admin cannot) and `scope: "instance"` the instance log (instance admins): the same events across projects and organizations. `get_activity_event` takes the same `scope`.

## Email

The tools run the [email routes](../http-api/email.md#email) in-process as the agent. See [Email](../../self-hosting/email.md).

- Groups: `email.read` and `email.manage`. `email` covers both.
- Credentials are write-only: no tool returns them.
- The settings are the `email` section of [`get_settings` / `update_settings`](settings.md#settings).

| Group | Tool | Permission | Annotations | Arguments |
|---|---|---|---|---|
| `email.manage` | `send_test_email` (confirm) | `email:manage` | destructive, open world | `recipient`, `settings?` |
| `email.read` | `list_email_messages` | `email:read` | read-only | `scope?`, `organizationId?`, `everywhere?`, `status?`, `source?`, `q?`, `template?`, `recipient?`, `runId?`, `documentId?`, `organizations?`, `projects?`, `level?`, `type?`, `range?`, `stats?`, [paging](../mcp-tools.md#paging) |
| `email.read` | `get_email_message` | `email:read` | read-only | `scope?`, `organizationId?`, `id` |
| `email.manage` | `set_email_suppression` (confirm to remove) | `admin` | destructive | `address`, `suppressed`, `detail?` |

- **`send_test_email`**: sends the test message now and returns `{ ok, message, transcript, error, steps }`. Report the failing step's `message` and `hint` ([steps](../http-api/email.md#steps-of-a-check)), not the transcript. `settings` tests unsaved changes. It really sends, so ask the user for the address. Without `admin`, it goes only to your own address or a project member's.
- **`list_email_messages`**: the log, newest first, 20 per page by default, with status, source, provider, attempts, and errors with hints. `scope` picks the log: `project` (the default), `organization` (the organization's own mail: invitations, test emails, quota and token notices; its administrators, `organizationId` or the credential's organization) or `instance` (the server's account emails and notices; an instance admin's personal agent token).
  - `template`: one or several templates (the message's tag, such as `submission-assigned`); the answer's `templates` lists the ones in the log with their counts.
  - `recipient`: an address or a part of one (`@example.com`). Admins only, like searching by recipient: others get `403`.
  - `everywhere: true` with `scope: "instance"`: the [message log](../../self-hosting/email.md#message-log) of the whole server, channel messages included. `organizations`, `projects`, `level`, `type` and `range` filter it, and `status` also takes `waiting` and `skipped`. `stats: true` answers the statistics of the same filters.

    ```json
    { "name": "list_email_messages", "arguments": { "scope": "instance", "everywhere": true, "range": "7d", "stats": true } }
    ```
- **`get_email_message`**: delivery events, the transcript, and the body when stored and readable. Form mail needs read access to the submission type. Otherwise the result has `bodyHidden`. Unsubscribe links in bodies are `[redacted]`; an organization invitation's body is never shown to an agent. With `scope: "instance"` and `everywhere: true` it reads any message of the server, also a channel message (`ndl_…`); `sendAgain` is the call that sends it again.
- **Sending again** (`email:manage`): `call_api` `POST /v1/projects/<project>/email/messages/<id>/resend` with `confirm: true` sends the stored body again to the original recipients. Needs body access too.
- **Suppressions** (`email:read`): `call_api` `GET /v1/projects/<project>/email/suppressions` (query `q`) lists hard bounces, complaints and manual entries. Without `admin`, addresses are masked (`j***@example.com`, `masked: true`) and `q` searches by domain only: a `q` with an `@` answers `403`.
- **`set_email_suppression`** (admins only): `suppressed: true` stops sending to an address. `suppressed: false` sends to it again and needs `confirm: true`. Remove an address only when it works again.
- **The domain check** (`email:read`): `call_api` `POST /v1/projects/<project>/email/domain-check` with `body: { domain?, selector? }` looks up SPF, DKIM and DMARC, with plain-language results and the records to add. It reaches outside, so a "writes" approval policy holds it.

**Your own email notifications**: the switches of Account › Notifications for the person the connection acts for ([Emails reference](../emails.md#notification-settings)). They have no tools of their own: `call_api` reaches the account route.

```json
{ "method": "GET", "path": "/v1/auth/notifications" }
{ "method": "PATCH", "path": "/v1/auth/notifications", "body": { "email": { "tasks.approval": false } } }
```

- **What:** the body is the one of [`PATCH /v1/auth/notifications`](../http-api/accounts.md#account-sessions-and-two-factor-authentication): `email`, `digest`, `digestHour` and `timeZone`. Change them only when the person asks.
- **Who:** a credential that acts for a person: a personal agent token or an OAuth connection (account-wide or one project). Project, organization and instance tokens get `403 forbidden`: they act for nobody.
- **Write access:** a change needs at least one permission beyond reading (`content:write`, `admin`, …). A read-only credential gets `403 forbidden` with the hint "a read-only credential cannot change notification settings; use Account › Notifications or a credential with write access".
- **Policy and record:** a change is in the policy group `settings`: "Ask before every change" holds it for a person. Each change is recorded as `user.notifications_updated` with `via: mcp` and the credential.
