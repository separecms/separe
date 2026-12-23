---
updated: 2026-12-23
---

# HTTP API: automations, tasks and webhooks

Webhooks and their deliveries, notifications to channels, automations with their runs and incoming hooks, and the approval tasks.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Webhooks](#webhooks)
- [Notifications to channels](#notifications-to-channels)
- [Automations](#automations)
- [Tasks](#tasks)

## Webhooks

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/hooks` | `admin` | `{ hooks }`, never the secret: `secretSet`, `secretHint` (last four characters), `secretError` when it cannot be decrypted. `headers` lists the custom header names only; `headersError` when they cannot be decrypted. |
| POST | `/v1/projects/:projectId/hooks` | `admin` | Create a webhook (body below), optionally from a deploy hook `preset`. `201 { hook, secret }`: the signing secret, shown once. |
| PATCH | `/v1/projects/:projectId/hooks/:id` | `admin` | Any of `name`, `url`, `events`, `filter`, `projection`, `headers`, `includePrivate`, `debounceSeconds`, `enabled`. |
| POST | `/v1/projects/:projectId/hooks/:id/secret` | `admin` | Rotate the signing secret: body `{}` (random) or `{ "secret": "…" }` (16 to 256 characters). Returns `{ hook, secret }` once. |
| DELETE | `/v1/projects/:projectId/hooks/:id` | `admin` | Delete the webhook and its delivery log. |
| GET | `/v1/projects/:projectId/hooks/deliveries` | `admin` | The deliveries of every webhook of the project, newest first, [paged](../http-api.md#paged-lists), with `webhookId` and `webhookName` (the dashboard's Webhook deliveries card). |
| GET | `/v1/projects/:projectId/hooks/:id/deliveries` | `admin` | The deliveries, newest first, [paged](../http-api.md#paged-lists): `{ deliveries, page, pageSize, total, pages, sort, order }`. |
| POST | `/v1/projects/:projectId/hooks/:id/test` | `admin` | Sends a signed test body synchronously; returns `{ status }` or `{ status: 0, error }`. |
| POST | `/v1/projects/:projectId/hooks/deliveries/:deliveryId/retry` | `admin` | Re-queues a delivery now; a delivery that waits (`debounceSeconds`) goes out at once. |

- **PATCH `/v1/projects/:projectId/hooks/:id`**: re-enabling resets the failure counter. These fields are refused with `400 bad_request`: `secret` (rotate it instead), `dataset` (a webhook watches the dataset it was created for) and `preset` (create only).
- **Custom headers are write-only.** Their values are encrypted at rest with `SEPARE_SECRET_KEY`, like the signing secret, and responses list only their names. A webhook has at most 20. `PATCH` merges `headers`:
  - a string value adds or replaces that header (names are case-insensitive);
  - `null` removes one header;
  - `"headers": null` removes them all.

  ```json
  { "headers": { "Authorization": "Bearer new-token", "X-Old": null } }
  ```

Create a webhook:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/hooks" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "Next.js revalidate",
    "dataset": "production",
    "url": "https://www.example.com/api/revalidate",
    "events": ["published", "unpublished", "deleted"],
    "filter": "_type in [\"post\", \"page\"]",
    "projection": "{_id, _type, \"slug\": slug.current}"
  }'
```

The fields of the body:

| Field | Default | Meaning |
|---|---|---|
| `name` | `"Webhook"` | Label. |
| `dataset` | default dataset | Dataset to watch. |
| `url` | required | `http(s)` endpoint. |
| `events` | `published`, `unpublished`, `deleted` | Also `submitted`, the release events, `schedule.failed`, `profile.updated` and the media events. |
| `filter` | none | GROQ-lite condition on the document. |
| `projection` | `{_id, _type, _rev, "slug": slug.current}` | Shape of the body. |
| `headers` | `{}` | Extra request headers. |
| `includePrivate` | `false` | Also deliver changes to private types (submissions only need `submitted`), and the values of [private fields](../schema/fields.md#private-fields). |
| `debounceSeconds` | `0` | Wait this long for more changes, then send one delivery (0 to 3600). |
| `preset` | none | `vercel`, `netlify`, `cloudflare-pages` or `github-dispatch` (with `repo`, `token`, `eventType`). Create only. |
| `secret` | random | HMAC key for `separe-signature`. |

- **`preset`**: fills in a host's deploy hook; fields you send win. See [Webhooks reference: Presets](../webhooks.md#presets).
- **`events`**: also `release.published`, `release.scheduled`, `release.unscheduled`, `release.failed`, `release.archived`, `release.unarchived`, `release.deleted` ([release events](../../guides/releases.md#webhooks-and-cache-invalidation)). Also `schedule.failed` and `profile.updated` ([schedule and profile events](../../guides/webhooks.md#events)), and `asset.created`, `asset.updated`, `asset.replaced` and `asset.deleted` ([media events](../../guides/webhooks.md#media-events)).

Delivery log entries look like this. See [Webhooks](../../guides/webhooks.md) for events, signatures and retries.

```text
{ id, webhookId, webhookName, transactionId, documentId, operation,
  status: "pending" | "succeeded" | "failed", attempts, nextAttemptAt,
  lastStatus, lastError, lastResponse, createdAt, completedAt }
```

## Notifications to channels

The [notifications module](../../guides/notification-channels.md) (`notifications`). The same routes exist at three levels; `<level>` is one of:

- `/v1/projects/:projectId`: project admins (`admin`).
- `/v1/organizations/:organizationId`: organization administrators. A credential limited to some projects reads only.
- `/v1/instance`: instance admins.

Every route answers `404 module_disabled` while the module is off at that level.

Channels:

- `GET <level>/notification-channels`: `{ level, canManage, channels }`. A channel never carries its secrets: `secrets` says per key whether one is set, and `target` shows a webhook URL by its host only.
- `POST <level>/notification-channels`: create a channel. `201 { channel, warnings, signingSecret? }`. `signingSecret` (`webhook` channels and HTTP SMS gateways) is shown once. `dryRun: true` checks without saving.
- `PATCH <level>/notification-channels/:id`: change a channel. Absent fields keep their value; a secret set to `null` is removed; `paused: false` resumes a paused channel; `rotateSecret: true` makes a new signing secret.
- `DELETE <level>/notification-channels/:id`: delete it with its delivery log. `{ deleted, rulesChanged }` lists the rules that lost it.
- `POST <level>/notification-channels/:id/test`: send a `Separe test: …` message now. `{ ok, status, response, error, delivery }`. At most 10 per channel in 10 minutes (`429 rate_limited`).

A field the kind does not have is refused with `422 invalid_notification_channel`, and the kind cannot change. The answer has the kind's name as `kindTitle`.

The channel body:

```text
{ name, enabled?, kind: "slack" | "teams" | "discord" | "google_chat" | "webhook" | "email" | "sms",
  slack, teams, discord:  url (the chat's incoming webhook)
  webhook:      url (any; signed JSON)
  google_chat:  url, or in a project connectionId (chc_…, a chat connection) and space: "spaces/<id>"
                (needs the ai module; the chat app must be in the space);
                threads? (one thread per subject, default true)
  email:        addresses: [...]                              (1–20)
  sms:          provider: "twilio" | "vonage" | "http", numbers: ["+421900123456"] (1–10, E.164),
                sender, dailyCap (1–1000, default 50), shortLinks? (the link as <server>/n/<code>),
                twilio: accountSid, authToken · vonage: apiKey, apiSecret · http: url, token? }
```

A secret field (`url`, `authToken`, `apiSecret`, `token`) may be an environment reference such as `"env:TEAM_CHAT_WEBHOOK"`. The channel is checked with the variable's value and stores the reference, not the value. Only an instance admin may set one: anyone else gets `403 env_reference_forbidden`.

SMS short links:

- `GET /n/:code`: the short link of an SMS channel with `shortLinks: true`. It answers `302` to the delivery's Studio page, which asks for a sign-in like any Studio link.
- The code is the delivery id without its `ndl_` prefix. It works while the delivery is kept (30 days), then `404 short_link_not_found`.
- It never leads off the Studio of this server.

Rules:

- `GET <level>/notification-rules`: `{ level, canManage, rules }`.
- `GET <level>/notification-rules/actions`: the actions a rule can name, grouped by area, each with its sentence and default message; wildcard examples, the filter names and the template placeholders. At the organization and server levels also `projects: [{ id, name }]`, the projects a rule may name in `filters.project`.
- `POST <level>/notification-rules`: create a rule. `201 { rule }`. With `dryRun: true`: `200 { rule, preview, dryRun }`, nothing saved.
- `PATCH <level>/notification-rules/:id`: change a rule; `dryRun: true` previews the changed rule.
- `DELETE <level>/notification-rules/:id`: delete a rule. Its channels stay.

The rule body:

```text
{ name, enabled?, channels: ["nch_…"],
  filters: { action: ["document.published", "forms.*", "*"], docType?, dataset?, actorKind?, actor?,
             project?, outcome?, via?, category? },     (lists; "!value" leaves a value out;
                                                          project: an organization's own projects only)
  template?: { title?, text? } | null,                  (placeholders: {summary} {actor} {where} {url} …)
  batchSeconds? (0–3600), maxPerHour? (1–1000 | null),
  quietHours?: { from: "22:00", to: "07:00", timeZone } | null,
  includePrivate? }
```

The preview: `{ checked, matched, entries: [{ id, ts, action, summary, actor, url }], message, channels: [{ id, name, kind, payload? | text? | subject? }], quietUntil? }`. It checks the level's latest 50 activity entries with the same visibility as delivery.

Deliveries:

- `GET <level>/notification-deliveries?channel=&rule=&status=&page=&pageSize=`: the delivery log, newest first, [paged](../http-api.md#paged-lists). `status` is one or more of `pending`, `sent`, `failed`, `skipped`.
- `POST <level>/notification-deliveries/:id/retry`: send a failed or waiting delivery again now.

Pauses ([what each holds](../../guides/notification-channels.md#pause-rules-digests-or-the-chat-app)):

- `GET <level>/notification-pauses`: `{ level, canManage, parts: { rules, digests, chat } }`, each `{ own, effective }`: this level's pause, and the one in force (possibly a level above). A pause is `{ level, id, until, by, at, reason }` or `null`; `reason` is `upgrade` when an upgrade set it.
- `PUT <level>/notification-pauses`: `{ part: "rules" | "digests" | "chat", paused, until? }` pauses or resumes the part here → `{ changed, part, own, effective }`. `until` is at most a year ahead. Recorded as `notification.paused` and `notification.resumed`.

A delivery:

```text
{ id, channelId, ruleId, status, batchKey, events, eventCount,
  message: { title, subtitle, text, url, facts: [{ label, value }], lines, more, thread },
  test, units, attempts, nextAttemptAt, lastStatus, lastError, lastResponse, createdAt, completedAt }
```

Every write records an activity entry: `notification.channel_created`, `…channel_updated`, `…channel_deleted`, `…channel_tested`, `…channel_paused`, `notification.rule_created`, `…rule_updated`, `…rule_deleted` and `notification.delivery_retried`.

## Automations

Automations and their runs. Guide: [Automations](../../guides/automations.md). Every step and trigger type: [Automation reference](../automations.md).

- Routes need a token or a session (`401` for anonymous callers).
- They answer `Cache-Control: private, no-store`.
- They take bodies of at most 256 KB (`413 payload_too_large`).
- Definitions are validated on every save and dry run (`400 invalid_automation`, `details.issues`).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/automations` | `automations:read` | `{ automations }`. |
| GET | `/v1/projects/:projectId/automations/schema.json` | `automations:read` or `content:read` | JSON Schema 2020-12 of a definition: a discriminated union per trigger and step type; values accept `{ "expr" }` (and `{ "secret" }` where marked). |
| GET | `/v1/projects/:projectId/automations/step-types` | `automations:read` | `{ stepTypes }`: `type`, `group`, `title`, `description`, `sideEffect`, `withSchema`, `outputSchema`, `needs`, `dryRun`, `branches`. |
| GET | `/v1/projects/:projectId/automations/trigger-types` | `automations:read` | `{ triggerTypes }`: `type`, `title`, `description`, `schema`, `scopeSchema` (the fields of `$trigger`). |
| POST | `/v1/projects/:projectId/automations/validate` | `automations:read` | Body: a definition or `{ definition }` → `{ valid, issues: [{ path, code, message, hint?, level }], needs, sideEffects }`. Never saves. Allowed on archived projects. |
| POST | `/v1/projects/:projectId/automations/dry-run` | `automations:write` | Dry run of the saved draft (`{ id }`) or of an unsaved definition (`{ definition }`), plus `sample?`, `documentId?`, `input?`, `ai?` and `perform?` → a run with `dryRun: true`. |
| GET | `/v1/projects/:projectId/automations/:id` | `automations:read` | One automation (`404 not_found`). |
| PUT | `/v1/projects/:projectId/automations/:id` | `automations:write` | `{ definition, ifVersion?, dryRun? }` saves a new draft version (creates the automation when the id is new). |
| DELETE | `/v1/projects/:projectId/automations/:id` | `automations:write` | `{ ok: true, id }`. |
| PATCH | `/v1/projects/:projectId/automations/:id` | `automations:write` | The on/off switch. `{ enabled: true, version? }`: the draft (or that version) becomes active. `{ enabled: false }`: stops new runs (allowed on archived projects). Other fields are `400 bad_request`: the definition changes with `PUT`. |
| POST | `/v1/projects/:projectId/automations/:id/hook-key` | `automations:write` | A new secret key for the incoming hook URL (a lost or leaked key): `{ incoming: { url, key } }`, shown once; the old URL stops working. |
| POST | `/v1/projects/:projectId/automations/:id/hook-secret` | `automations:write` | The signing secret of a signed incoming trigger (`trigger.signature`). |
| DELETE | `/v1/projects/:projectId/automations/:id/hook-secret` | `automations:write` | Removes the signing secret: a trigger with `signature` then refuses every request (`401 hook_signature_unverifiable`). → `{ signing: { secretSet: false, scheme, header } }` |
| GET | `/v1/projects/:projectId/automations/templates` | `automations:read` | `{ templates }`: the [templates](../../guides/automations.md#start-from-a-template) with their params, this project's options and defaults. |
| POST | `/v1/projects/:projectId/automations/templates/:templateId` | `automations:write` | `{ params?, id?, title?, test?, dryRun? }` → `201` a draft automation (off) made from the template; `200` with `dryRun`. |
| GET | `/v1/projects/:projectId/automations/:id/versions` | `automations:read` | `{ versions: [{ version, savedBy, savedAt, definition, note? }] }`, newest first. |
| GET | `/v1/projects/:projectId/automations/:id/diff` | `automations:read` | `?from=&to=` (a version number, `draft` or `active`) → `{ id, from, to, changes, summary }`: what changed, readable. |
| POST | `/v1/projects/:projectId/automations/:id/versions/:version/restore` | `automations:write` | `{ dryRun?, ifVersion? }`: rollback. Saves that version's definition as a new draft version. |
| POST | `/v1/projects/:projectId/automations/:id/run` | `automations:run` | `{ input?, documentId?, documentIds? (≤ 100) }` → `202` run, for `manual`, `mcp` and `schedule` triggers (`409 trigger_not_manual` otherwise; `409 automation_disabled` when not enabled). The answer waits up to 10 s. |
| GET | `/v1/projects/:projectId/automation-runs` | `automations:read` | `{ runs, page, pageSize, total, pages, sort, order }` (runs without `steps`; dry runs included, with `dryRun: true`). Query: `automationId` (one automation's runs), `status=failed,running`, `documentId` and [paging](../http-api.md#paged-lists). |
| GET | `/v1/projects/:projectId/automation-runs/:runId` | `automations:read` | One run (or dry run) with every step (`404 not_found`). |
| POST | `/v1/projects/:projectId/automation-runs/:runId/retry` | `automations:run` | `{ fromStep? }` → `202` new run (`409 run_not_retryable` unless failed, timed out or cancelled). |
| POST | `/v1/projects/:projectId/automation-runs/:runId/cancel` | `automations:run` | Cancel a queued, running or waiting run. Allowed on archived projects. |
| GET | `/v1/projects/:projectId/automation-secrets` | `automations:write` | `{ secrets: [{ name, hint, hosts, createdAt, updatedAt, … }] }`: names, a hint (last characters of long values) and the allowed hosts, never the values. |
| PUT | `/v1/projects/:projectId/automation-secrets/:name` | `automations:write` | `{ value, hosts? }` → `201 { secret: { name }, status: "created" }` or `200 … "updated"`. `{ hosts }` alone changes the hosts of a stored secret and needs `admin`. |
| DELETE | `/v1/projects/:projectId/automation-secrets/:name` | `automations:write` | `{ ok: true }`. Automations that use it fail to enable (`secret_missing`). Refused in an archived project. |
| GET | `/v1/projects/:projectId/automation-alerts` | `automations:read` | The failure alerts. |
| POST | `/v1/projects/:projectId/automation-alerts/:automationId/acknowledge` | `automations:write` | Mark the open alert as acknowledged → the alert. |
| POST | `/p/:projectId/v1/automations/:id/hooks/:key` | none (the key; with `trigger.signature` also the sender's HMAC signature) | Incoming trigger: a JSON body of at most 64 KB → `202 { ok, runId, resumed? }`. |

- **POST `/v1/projects/:projectId/automations/:id/hook-key`**: `409 no_incoming_hook` without an `incoming` trigger or a `waitFor` step on an incoming event.
- **POST `/v1/projects/:projectId/automations/:id/hook-secret`**: sets the signing secret of a [signed incoming hook](../../guides/automations/flows.md#signed-incoming-hooks).
  - `{ "secret": "…" }` sets the sender's own (16 to 512 characters). `{}` makes a new random one.
  - The answer is `{ signing: { secretSet, secret, scheme, header } }`. The secret is shown once, and the old one stops working.
  - Errors: `409 no_incoming_hook` without an `incoming` trigger, `422 invalid_hook_secret`.
- **PUT `/v1/projects/:projectId/automation-secrets/:name`**: the value is encrypted with `SEPARE_SECRET_KEY` (`400 secret_key_missing` without it). Names are `UPPER_SNAKE_CASE`. `hosts` lists the hosts a step may send the secret to: host names, IP addresses, or `*.example.com` for every subdomain. No scheme, port or path; at most 20.

  A Studio session only, as `DELETE` is: tokens and agents get `403 studio_only`.
  - Sent with a value, the hosts need `automations:write`: whoever knows the value can use it anyway.
  - Sent alone (`{ "hosts": [...] }`), they need `admin`. Otherwise an editor could send a secret they cannot read to their own server.
  - A secret whose value is an `http(s)` URL may always go to that URL's own host.

- **GET `/v1/projects/:projectId/automation-alerts`**: the [failure alerts](../../guides/automations/runs-and-security.md#failure-alerts), newest first.

  ```text
  {
    alerts: [{
      automationId, title, state, since, failures, lastRunId, error, lastFailureAt, acknowledgedBy,
      acknowledgedAt, resolvedAt, resolvedRunId, notified
    }]
  }
  ```

  `?state=` is `open,acknowledged` (the default), `resolved`, or any comma list. Anything else is `400 bad_request`.
- **GET `/v1/projects/:projectId/automations`**: each automation:

  ```text
  { id, projectId, title, enabled, draft, draftVersion, activeVersion, hasChanges,
    approval, lastRun, stats, alert, paused, createdBy, createdAt, updatedAt }
  ```

  - `paused` is `{ code, message, at }` when Separe [paused](../../guides/automations/runs-and-security.md#paused-automations) the automation because the person who enabled it was removed or demoted (`run_as_owner_removed`, `run_as_owner_demoted`), or its chosen `runAs.credential` lost a permission the steps need (`run_as_credential_lacks_permission`), else `null`.
  - `alert` is set while a [failure alert](../../guides/automations/runs-and-security.md#failure-alerts) is open, else `null`. It is `{ state: "open" | "acknowledged", since, failures, error, lastRunId, lastFailureAt, acknowledgedBy, acknowledgedAt }`.
  - `error` (`{ code, message, stepId? }`) and `lastRunId` say what failed last, and in which run.
- **GET `/v1/projects/:projectId/automations/templates`**: each template:

  ```text
  { id, kind: "automation" | "team", title, description, category, steps, modules, available, missingModules,
    automation: { id, title, exists }, agents, params: [{ name, kind, title, description?, value, options? }] }
  ```

  - `value` is the default for this project: a document type with the fields the template needs, its field, the first form, the project's languages, the caller's email.
  - `available: false` while a module the template needs is off (`missingModules`).
  - `kind: "team"` templates also install AI agents (off); they need `admin` and the `agents` module.
- **POST `/v1/projects/:projectId/automations/templates/:templateId`**: builds the definition from the params (omitted params take the defaults above).
  - `dryRun: true` saves nothing and returns `{ dryRun: true, definition, validation: { valid, issues, needs, sideEffects }, params }`. `params` are the template's params with the values used and the options for them (a field's options follow the type given), so a form can preview as it changes.
  - Without it, the automation is saved as a draft, off, under `id` (default: the template's id, or a free one next to it). Its first version is noted `From the template “…”`. The answer is `201 { installed: true, automation: { id, title, status, enabled }, definition, validation, next }`.
  - `test` (`{ documentId }`, `{ sample }` or `{ input }`, as the dry-run route) adds `test`: a dry run of the preview or of the saved draft. It never performs steps. `test: {}` runs on the newest published document of the type (or form) the trigger is about.
  - Errors: `404 ai_recipe_not_found`, `422 invalid_template_params` (`details.issues: [{ param, message }]`, `details.params`), `409 automation_exists` for a taken `id`, `403` for a missing module or permission.

  ```bash
  curl -X POST "$SEPARE/v1/projects/$PROJECT/automations/templates/unpublish-after-date" \
    -H "Authorization: Bearer $TOKEN" \
    -H 'Content-Type: application/json' \
    -d '{ "params": { "type": "event", "offset": "P1D" }, "dryRun": true }'
  ```
- **GET `/v1/projects/:projectId/automations/:id/diff`**: `to` defaults to the draft, `from` to the version before `to`. Each change:

  ```text
  { kind: "title" | "description" | "trigger" | "settings" | "runAs" | "step.added" | "step.removed"
      | "step.changed" | "steps.reordered",
    stepId?, summary, fields?: [{ path, before, after }] }
  ```

  - `summary` reads like `2 steps changed, 1 added; the trigger changed` (`No changes` when they are the same).
  - Canvas positions (`ui`) are not changes. `409 no_active_version` for `active` before the first enable; `404 version_not_found`.
- **POST `/v1/projects/:projectId/automations/:id/versions/:version/restore`**: the rollback. Every version stays in the history.
  - The new draft version is noted `Restored from version n`. The active version keeps running until you enable the draft.
  - The answer is `{ restored: true, from, automation, changes, summary }`: the changes against the draft before it.
  - `dryRun: true` saves nothing: `{ dryRun: true, restored: false, from, draftVersion, changes, summary }`.
  - A version equal to the draft answers `restored: false` and saves nothing.
  - `ifVersion` must be the current `draftVersion` (`409 version_mismatch`).
- **GET `/v1/projects/:projectId/automations/step-types`**: includes the [plugin steps](../plugin-api/routes-and-tools.md#automation-steps) (`plugin:<plugin>/<step>`, with `plugin: { name, title }`) of plugins enabled in the project.
- **GET `/v1/projects/:projectId/automations/trigger-types`**: the form and submission triggers are listed only while the `forms` module is on.
- **PUT `/v1/projects/:projectId/automations/:id`**:
  - An `ifVersion` mismatch is `409 version_mismatch`.
  - A definition id other than the URL id is `400 id_mismatch`.
  - `dryRun` validates and previews.
- **PATCH `/v1/projects/:projectId/automations/:id`** with `enabled: true`:
  - It needs every permission the steps use (`403 forbidden`, `details.required`) and every referenced secret.
  - An agent credential enabling external or destructive steps gets `approval: { state: "pending" }`.
  - The first enable of an `incoming` automation returns `incoming: { url, key }` (the key once).
- **POST `/v1/projects/:projectId/automations/dry-run`**: `{ id }` tests the saved draft of that automation. `{ definition }` tests an unsaved definition.
  - `perform: ["stepId"]` performs those steps for real, and needs `automations:run`. It is refused for MCP calls (`403 perform_not_allowed`).
  - `input` is `$trigger.input` (manual, `mcp` and `incoming` triggers), also next to `documentId`.
  - `ai: true` runs `ai.action`, `ai.saved_action`, `ai.classify` and `ai.extract` on the configured model. Their writes stay simulated, and `ai.agent` stays mocked. A real model call costs what it costs in a real run.
  - A trigger filter that does not match ends the run `cancelled` with `error: { code: "trigger_filter_false", message, explain }`. `explain` lists each check of the filter with the values it read ([Why a condition matched](../../guides/automations/runs-and-security.md#why-a-condition-matched)).

- **POST `/v1/projects/:projectId/automation-alerts/:automationId/acknowledge`**: sends nothing. The next successful run resolves the alert.
  - Acknowledging again returns it unchanged.
  - `409 no_open_alert` when there is none. `404 not_found` for an unknown automation.
- **POST `/p/:projectId/v1/automations/:id/hooks/:key`**: a signed request seen before answers `200 { ok, runId, duplicate: true }` (no second run). The same URL resumes this automation's runs that wait in a `waitFor` step for an `incoming` event.
  - `resumed` says how many. `runId` is `null` when the automation has no `incoming` trigger.
  - These all answer the same `404 not_found`: a wrong key, an unknown or disabled automation, an automation with neither an incoming trigger nor an incoming wait, and an unknown or archived project.

### Automation errors

Errors of the automation routes come in the usual envelope; codes marked **run** appear in a run's `error` (and the failed step's `error`) instead of an HTTP response. Validation issue codes (inside `details.issues`) are listed in the [Automation reference](../automations.md#validation-codes).

| Status | Code | When | Hint / what to do |
|---|---|---|---|
| 400 | `invalid_automation` | Saving, enabling or dry-running a definition with errors | Fix every issue with `level: "error"`; `POST …/automations/validate` checks without saving |
| 400 | `id_mismatch` | `PUT …/automations/:id` with a different `definition.id` | Save under the new id and delete the old one to rename |
| 400 | `bad_request` | Malformed JSON or fields: `perform` not a list, `documentIds` over 100, `ifVersion`/`version`/`fromStep` of the wrong type, unknown `status` filter, `page` or `pageSize` not a whole number of at least 1 | The message names the field |
| 400 | `invalid_cursor` | A run cursor that the engine did not return | The run lists page with `page` and `pageSize` ([Paged lists](../http-api.md#paged-lists)) |
| 400 | `invalid_step_type` | `registerStepType` with a name that is not `plugin:<plugin>/<step>`, or without schemas | Plugin step types need full metadata |
| 401 | `unauthorized` | No token or session | |
| 403 | `forbidden` | Missing `automations:read` / `:write` / `:run`; enabling an automation whose steps need permissions you do not have (`details.required`) | Ask for the permission, or have someone who has it enable the automation |
| 401 | `hook_signature_missing` | Incoming hook whose trigger requires a signature: no signature header, or one the scheme cannot read (`details.header`) | Sign the raw body with HMAC-SHA256 and the signing secret, in the scheme's header |
| 401 | `hook_signature_invalid` | Incoming hook: no signature matches the raw body | Sign the exact bytes sent with the current signing secret |
| 401 | `hook_signature_expired` | Incoming hook: the signed timestamp is more than `toleranceSeconds` (default 300) from the server time | Send requests when they are signed; check the sender's clock |
| 401 | `hook_signature_unverifiable` | Incoming hook: the trigger requires a signature but no readable signing secret is set | A member sets one with `POST …/automations/:id/hook-secret` |
| 403 | `perform_not_allowed` | `perform` in a dry run dispatched from MCP | Agents only dry-run; a person can tick "really send" in the Studio |
| 403 | `run_as_scope_wider` | The `runAs.credential` reaches datasets, types or private types the enabler cannot | Pick a credential limited like your role, or ask an admin |
| 403 | `run_as_scope_unsupported` | The enabler's role limits readable types, which a run-as credential cannot carry | Ask an admin to enable it, or set `runAs.credential` |
| 403 | `approval_needs_person` | An agent decides an approval step meant for a person | A person (an assignee, owner or admin) decides it in the Studio under **All tasks**; or set `allowAgents: true` on the approval step |
| 404 | `not_found` | Unknown automation, run, version step or secret; for incoming hooks also a wrong key, a disabled automation, another trigger type or an unknown or archived project (always the same body) | `list_automations` / `GET …/automations` |
| 404 | `version_not_found` | `enable`, `diff` or `restore` with a version that was never saved | `GET …/automations/:id/versions` |
| 409 | `no_active_version` | `diff` with `from` or `to` `active` before the automation was ever enabled | Compare saved versions or the draft |
| 409 | `automation_exists` | Creating from a template under an `id` that is taken | Leave `id` out (Separe picks a free one), or pick another |
| 422 | `invalid_template_params` | Creating from a template with params that do not fit the project (`details.issues: [{ param, message }]`) | Pick from the options `GET …/automations/templates` lists |
| 409 | `version_mismatch` | `ifVersion` is not the current `draftVersion` (`details.current`) | Reload, reapply the change, save with the current version |
| 409 | `automation_disabled` | `run` on an automation that is not enabled | Enable it, or test with a dry run |
| 409 | `trigger_not_manual` | `run` on an automation whose trigger is not `manual`, `mcp` or `schedule` | Dry-run it on a document instead |
| 409 | `run_not_retryable` | `retry` on a run that is not failed, timed out or cancelled (`details.status`) | Run the automation again when it succeeded; wait for or cancel a run that has not ended |
| 409 | `run_finished` | `cancel` on a finished run (`details.status`) | Nothing to cancel |
| 409 | `no_incoming_hook` | `hook-key` or `hook-secret` on an automation without an incoming hook (`hook-secret`: without an `incoming` trigger) | Only `incoming` triggers and `waitFor` steps on incoming events have a hook URL |
| 409 | `dry_run` | `retry` on a dry run | Run the dry run again |
| 409 | `task_closed` | Deciding an automation approval step ([Tasks](#tasks)) that is already approved, rejected, expired or cancelled (`details.status`, `decidedBy`, `decidedAt`) | Nothing to do; the run shows how it continued |
| 409 | `task_cancelled` | **run**: the approval task of a waiting step was cancelled while the run went on (a cancelled branch) | Retry the run from the approval step (a new task is created) |
| 409 | `run_as_missing` | The run-as credential was deleted (**run** too) | Enable again (a new credential is created) or set `runAs.credential` |
| 403 | `automation_paused` | Enabling a [paused](../../guides/automations/runs-and-security.md#paused-automations) automation without `admin`; **run**: a run of a paused automation | A project admin enables it again |
| 409 | `chain_depth_exceeded` | **run**: automations triggered each other more than 3 times | Narrow the trigger filter; keep `ignoreOwnWrites` on |
| 409 | `step_type_exists` | `registerStepType` with a name already registered | |
| 409 | `no_open_alert` | Acknowledging an automation that has no open or acknowledged alert | Alerts open after `settings.alerts.afterFailures` failed runs in a row; a success resolves them |
| 409 | `dry_run_side_effect` | **run**: a [plugin step](../plugin-api/routes-and-tools.md#automation-steps) tried to send a write (`POST`, `PUT`, …) through `ctx.fetch` in a dry run | Return what the step would do when `ctx.dryRun` is true |
| 409 | `run_cancelled` | **run**: the reason a plugin step's `ctx.signal` aborts when its run is cancelled (the run ends `cancelled`) | |
| 409 | `project_archived` | Writes to an archived project (validate, disable and cancel still work) | Unarchive the project |
| 413 | `payload_too_large` | A request body over 256 KB (64 KB for incoming hooks); **run**: a trigger payload, sample or step output over 256 KB; an HTTP or webhook body over 1 MB | Send ids and query the rest |
| 413 | `too_large` | The engine's own 64 KB check on incoming hook bodies | |
| 422 | `invalid_input` | A run step, run input or task decision has an unusable input | The message names the field |
| 422 | `unknown_step_type` | **run**: the step type is not available in the project, usually a plugin step whose plugin was disabled or removed after the automation was saved | The hint names the plugin to enable (Settings › Modules & plugins) |
| 422 | `type_not_allowed` | `run` with documents of a type outside `trigger.types` | |
| 422 | `too_many_documents` | `run` with more than 100 documents | |
| 422 | `trigger_filter_false` | `run` whose input fails `trigger.filter` (in dry runs a note on the run); `details.explain` (in dry runs `error.explain`) has each check and the values it read | Check the filter against the input |
| 422 | `invalid_hook_secret` | `hook-secret` with a secret shorter than 16 or longer than 512 characters, or on several lines | Paste the sender's secret as it is, or send `{}` for a new one |
| 422 | `glossary_violation` | **run**: an `ai.action` translate step with `glossaryCheck: "fail"` whose result breaks the glossary (`details.issues`); nothing was written | Fix the glossary or the source, or use `glossaryCheck: "warn"` and route the draft to a person |
| 422 | `unknown_step` | `perform` or `retry.fromStep` names a step that is not in the version | The hint lists the steps |
| 422 | `run_as_forbidden` | Enabling with a `runAs.credential` that lacks permissions the steps need in the trigger's dataset (`details.required`, `dataset`, `credential`); form triggers need `content:private-fields`. Saving warns with the same code | Grant the permissions to the token, or omit `runAs.credential` to have Separe create the credential |
| 422 | `secret_missing` | Enabling (or running) with a `{ "secret": "NAME" }` that is not set | A person sets it under **Automations › Secrets** |
| 422 | `secret_not_allowed` | A secret flows into a field that must not hold one | Use secrets only in URLs, headers and signing keys |
| 422 | `invalid_secret_name`, `invalid_secret_value` | Secrets API: a name that is not `UPPER_SNAKE_CASE`, an empty or over-long value | |
| 422 | `invalid_secret_hosts` | Secrets API: `hosts` is not an array of host names (a scheme, port or path, more than 20) | `["api.example.com", "*.example.net"]` |
| 422 | `secret_host_not_allowed` | **run**: a step would send a secret to a host the secret does not allow (`details.secret`, `host`, `allowed`); validation warns about literal URLs | Add the host to the secret, or call an allowed host |
| 422 | `no_recipients` | **run**: an `email.send` or `notify` step found nobody to reach (the roles have no members, a value was empty) | Check the roles and values in `to`; test the step on a real document |
| 422 | `expression_error` | **run**: a GROQ expression failed at run time (`details.expr`, `details.pos`) | Test it with the query tool on real data |
| 422 | `value_too_deep` | **run**: a `with` value nested more than 64 levels | |
| 422 | `invalid_cron`, `invalid_schedule`, `invalid_timezone`, `invalid_duration`, `invalid_date` | A schedule, zone, offset or delay the engine cannot use (also in `details.issues`) | The hint shows a valid example |
| 422 | `delay_too_long` | **run**: a delay longer than one year | |
| 422 | `approval_timed_out` | **run**: nobody decided an approval task before its `timeout`, and the step has `onTimeout: "fail"` | Raise `with.timeout`, or use `onTimeout: "reject"` (decision `timed_out`) and handle it in an `if` step |
| 422 | `wait_timed_out` | **run**: no event matched a `waitFor` step before its `timeout`, and the step has `onTimeout: "fail"` | Raise `with.timeout`, or keep `onTimeout: "continue"` and check `$steps.<id>.timedOut` |
| 422 | `bad_jump` | **run**: a step inside a `parallel` branch or a concurrent `forEach` jumped out of it (validation refuses this too) | Jump only within the branch |
| 422 | `foreach_not_array`, `foreach_too_large` | **run**: `forEach` items are not an array, or more than 1,000 | Slice or filter the list |
| 422 | `invalid_url`, `invalid_email` | **run**: an HTTP URL that is not http(s), an email address that is not valid | |
| 422 | `fail` codes | **run**: a `fail` step's own code (default `automation_failed`) | |
| 429 | `automation_queue_full` | More than 10,000 runs wait for this automation | Wait for queued runs to finish |
| 500 | `secret_unreadable` | **run**: a secret cannot be decrypted (`SEPARE_SECRET_KEY` changed) | Set the secret again |
| 400 | `secret_key_missing` | Secrets API (and backup-target credentials) without `SEPARE_SECRET_KEY` on the server | Set `SEPARE_SECRET_KEY` and restart |
| 409 | `llm_not_configured` | **run**: an AI step without an LLM provider | Set up a provider in **Server admin › AI** |
| 403 | `ai_disabled` | **run**: an AI step in a project that may not use the server's models | An instance admin allows the project to use them (`PATCH /v1/projects/:pid/ai`) |
| 402 | `ai_budget_exceeded` | **run**: the project spent its AI budget for the period | Wait for `details.resetsAt` (UTC), or raise `budget.limitUsd` (`0` = unlimited) |
| 502 | `agent_output_invalid` | **run**: the model's answer did not match the labels or the extract schema | Retry, or sharpen the instruction |
| 502 | `http_error`, `http_unreachable` | **run**: the remote side answered 4xx/5xx (`failOnStatus`), or could not be reached | Set `retry` on the step; check the URL |
| 502 | `email_failed` | **run**: no email of the step could be sent | Check the project's email settings, or Server admin › Email; set `retry` |
| 502 | `plugin_step_failed` | A plugin step threw | Set `retry` on the step; the plugin's health is under Settings › Modules & plugins |
| 504 | `step_timeout` | **run**: a step ran longer than its `timeoutSeconds` | |
| – | `run_timeout`, `too_many_steps` | **run**: the whole run exceeded `settings.timeoutSeconds`, or executed more than 1,000 steps (a `next` loop) | End loops with a filter or stop |
| – | `trigger_error`, `trigger_filter_error` | **run** (recorded as a failed run): the trigger or its filter failed to evaluate | Fix `trigger.filter` |
| – | `definition_missing`, `cancelled_on_exit` | **run**: the version a queued run used was deleted; the document stopped matching a `content.matches` trigger with `cancelOnExit` | |

- **`invalid_automation`**: Saving, enabling or dry-running a definition with errors: static validation or the engine's checks (`secret_missing`, `unknown_dataset`, `unknown_credential`, `invalid_input_schema`, cron and zone checks). `details.issues[]` lists `{ path, code, message, hint, level }`.
- **`approval_needs_person`**: An agent credential (API token, MCP) decides an automation approval step ([Tasks](#tasks)) that does not set `allowAgents`, or the token lacks `automations:run`
- **`invalid_input`**: raised in a **run** when:
  - a step got an input it cannot use: a missing id, bad labels, no change in a patch, an approval without assignees, a `waitFor` event type it cannot wait for, or a `forEach` concurrency outside 1–10;
  - `run` input does not match `trigger.input`;
  - a task decision's `input` does not match the task's `form`. `details` lists the issues.
- **`secret_not_allowed`**: raised in a **run** when a secret flows into a field that must not hold one: content, email, variables, or a plugin step field without `x-secret`. It is `403` when a plugin step calls `ctx.secret()` for a secret its `with` does not reference in an `x-secret` field.
- **`plugin_step_failed`**: raised in a **run** when a [plugin step](../plugin-api/routes-and-tools.md#automation-steps) threw. The message, `details.plugin`, `details.step` and `details.code` say what. A plugin's own Separe error keeps its status, and a 4xx is not retried.

A run:

```text
{
  id, automationId, version, projectId,
  status: "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled" | "timed_out", dryRun,
  trigger: { type, summary, documentId? },
  scope,
  steps: [{
    stepId, type, status, attempt, input, output, error, iteration?, startedAt, finishedAt, durationMs,
    dryRun?: "ran" | "simulated" | "skipped"
  }],
  error, waiting, depth, startedAt, finishedAt
}
```

- Secrets in `input` are redacted as `[secret:NAME]`.
- A step's `durationMs` runs from its `startedAt` to its `finishedAt`: a step that waited (`ai.agent`, `approval`, `waitFor`, `delay`) counts the wait.
- A waiting run has `waiting: { stepId, until, reason, kind: "delay" | "approval" | "event", taskId? }`. `approval` waits carry the task id.
- A run with several waiting branches (`parallel`, concurrent `forEach`) shows the earliest.

Save a definition from a file as a new draft version:

```bash
curl -X PUT "$SEPARE/v1/projects/$PROJECT/automations/weekly-digest" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{ \"definition\": $(cat automations/weekly-digest.json), \"ifVersion\": 3 }"
```

List the open approval steps you may decide ([Tasks](#tasks)), then approve one with a comment:

```bash
curl "$SEPARE/v1/projects/$PROJECT/tasks?kind=automation_step&mine=1" \
  -H "Authorization: Bearer $TOKEN"

curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{ \"ids\": [\"step:$TASK\"], \"decision\": \"approve\", \"comment\": \"Checked the prices\" }"
```

## Tasks

One queue for everything that waits for a person: drafts agents wrote, tool calls an agent policy holds for approval, and approval steps of automations. Guide: [AI agents: Tasks](../../guides/ai-agents.md#tasks).

- Routes need a token or session with `content:read` in the project. Anonymous callers get `401`. Write-only tokens have no tasks.
- They answer `Cache-Control: private, no-store`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/tasks` | `content:read` | `{ tasks, open, page, pageSize, total, pages, sort, order }`, newest first. |
| GET | `/v1/projects/:projectId/tasks/:id` | `content:read` | `{ task }`. A task you may not see, or a step while the automations module is off: `404 not_found`. |
| POST | `/v1/projects/:projectId/tasks/decide` | depends on the kind (below) | Decide one or several tasks. See below. |

- **GET `/v1/projects/:projectId/tasks`**: `open` in the answer counts the open tasks. Query:
  - `status`: `open` (the default), `closed` or `all`;
  - `kind`: a comma list of `draft_review`, `publish_review`, `tool_call`, `automation_step`, `publish_waiting`, `schedule_failed`, `ai_call`, `ai_proposal` and `ai_instruction`;
  - `dataset`, and `documentId` (the published id);
  - `mine=1`: only tasks you created or may decide (for `schedule_failed`: the schedules you made);
  - `q`: words in the title, the summary, who asked (`requestedBy.label`), or the document's title or id. Case does not matter;
  - `type`: a comma list of document types. Tasks without a document drop out;
  - `requestedBy`: a comma list of `requestedBy.id` values: the agents, tokens or people that asked;
  - `olderThanDays`: only tasks that have waited at least this many days (`0` to `3650`; anything else is `400 bad_request`);
  - `sort`: `time` (the default), `kind`, `status` or `title`, with `order`;
  - `full=1`: each task's whole record. Without it, `details` leaves out a held call's approval `preview`, an AI proposal's `view` and `refs`, and a draft review's `changes`, `review` and `refs` (`GET …/tasks/:id` always has them);
  - [paging](../http-api.md#paged-lists): `pageSize` defaults to 100.

  Agents see only their own tool calls. Automation steps appear only while the automations module is on: all of them with `automations:read`, otherwise the ones you may decide.

- **POST `/v1/projects/:projectId/tasks/decide`**: the body is `{ ids, decision, comment?, input?, fields?, values?, learn?, revs?, reviewed?, dryRun? }`.
  - `ids`: 1 to 100 task ids. One id decides one task; a repeated id counts once.
  - `decision`: `approve`, `reject`, `cancel`, or `publish` (draft reviews, reviews before publishing and planned publishing that waits).
  - `revs`: `{ "<task id>": "<details.rev>" }`, for draft reviews and planned publishing that waits: the revision you looked at. A draft that changed since answers `409 revision_mismatch`.
  - `reviewed: true`: a person read the whole change at that revision, so the agent's text [counts as the members' own](../../guides/custom-agents.md#a-review-makes-it-your-members-text). For `approve` and `publish` of one draft review, with its `revs` entry (`400 bad_request` otherwise). Only a person signed in to the Studio sends it (`403 human_required`). `details.review` says first whether it will count (`counts`, `reason`), and lists the `texts` that `changes` holds outside its visible text. The `outcome` says whether it did.
  - `input` answers an automation step's form (`invalid_input` when it does not match).
  - `fields`, `values` and `learn` are for AI work (`ai_proposal`, `ai_call`, `ai_instruction`, below). On other kinds they answer `400 bad_request`.
  - `dryRun: true` (or `?dryRun=true`) decides nothing. Each result says what the decision would do (`outcome`, such as `The agent's change stays in the draft. Nothing is published.`) or carries the error it would answer. The Studio's bulk Approve and Reject show this before you confirm.
  - The answer is `{ dryRun?, decision, ok, failed, results: [{ id, ok, task?, outcome?, error? }] }`. `ok` and `failed` count the results. Each task is decided on its own; one failure does not stop the others.
  - A decided draft review's `task.outcome` says what happened, in the same words.
  - `error.status` is the HTTP status that task's failure has.

A task:

```text
{ id, kind, status, title, summary, createdAt, requestedBy: { kind, id, label } | null,
  document?: { id, type, dataset, title }, canDecide, publish?: { canDecide, approval? }, details }
```

- `status` is `open`, `approved`, `rejected`, `failed`, `cancelled` or `expired`.
- `details` is the record of the kind: the agent's change to a draft (below), the request's tool, arguments and result, the automation task, or the failed schedule (`{ schedule, scheduledBy, mine }`).
- A `schedule_failed` task is a single-document schedule that could not run, for example because the draft no longer validates. It is open while the schedule is failed: moving it (it is pending again) or cancelling it closes the task. `requestedBy` is the person who scheduled it, and `summary` holds the error.

Each kind of task, its id, and what approving, rejecting and cancelling it does:

- **`draft_review`** (`review:<dataset>:<documentId>`):
  - **Approve**: Keeps the agent's change in the draft and closes the task; nothing is published. A person needs `content:write` on the type, an agent or token `content:publish`.
  - **Reject**: Undoes the agent's change (`content:write`). What it does is in `details.reject`. When there is nothing it can undo: `409 review_cannot_undo`, and the task stays open.
  - **Publish**: Publishes the whole draft (`content:publish`). It answers what publishing answers, such as `400 validation_failed`.
  - **Cancel**: not available (`400 bad_request`).
  - `details.changes`: what the agent changed, `[{ path, label, before, after, edited? }]`. `edited: true`: somebody changed the field after the agent. `changedFields` has the paths, `changedFieldTitles` the titles.
  - `details.reject`: `{ does, text, reason?, kept? }`. `does` is `undo` (the agent's fields go back), `discard` (the draft holds nothing else), `trash` or `delete` (the agent created the document), or `none` with `reason`: `edited` or `not_recorded`. `kept` lists fields that stay because somebody changed them since.
  - `details.publishes`: the titles of the fields that would go live. `details.problems`: the validation errors that stop it.
  - `details.created`: the agent created the document. `details.recorded: false`: its change was not recorded, so `changes` compares the draft with the published version.
- **`publish_review`** (`publish:<reviewId>`): somebody asked for the [review before publishing](../../guides/approvals.md#review-before-publishing).
  - `details.action` is `unpublish` or `delete` when the request is to take the published document down. **Publish** then approves and does that.
  - **Approve**: The content may be published as it is; nothing goes live. A person with `content:publish` on the type who did not change the draft (`403 review_own_change`, agents and tokens `403 human_required`).
  - **Publish**: Approves and publishes the draft. Not for a version in a release (`details.releaseId`).
  - **Reject**: The draft stays; `comment` (at most 500 characters) reaches whoever asked.
  - **Cancel**: Only whoever asked withdraws it.
  - `details.changes`: what would change, `[{ path, label, before, after }]`. `details.authors`: who changed the draft. `details.note`, `details.problems` and, once decided, `details.comment`.
  - A request whose draft changed is `expired`, with `details.state: "changed"`.
- **`tool_call`** (`call:<approvalId>`):
  - **Approve**: Runs the call as the agent: a person signed in to the Studio who has the tool's permission. Agents and tokens: `403 human_required`.
  - **Reject**: The same person drops it (`comment` is stored as the reason).
  - **Cancel**: Only the agent that asked (`403 forbidden` for others).
  - `details.preview`: [the description of the call](#the-description-of-a-held-call).
- **`automation_step`** (`step:<automationTaskId>`):
  - **Approve**: The run continues with `approved`: an assignee, owner or admin; an agent credential only when the step sets `allowAgents` and it has `automations:run` (`403 approval_needs_person`).
  - **Reject**: The run continues with `rejected`.
  - **Cancel**: not available (`400 bad_request`).
- **`publish_waiting`** (`waiting:schedule:<scheduleId>` or `waiting:release:<dataset>:<releaseId>`): planned publishing that did not run, because [whoever planned it may not publish it](../../guides/releases.md#whose-right-it-runs-with).
  - Only a person who may publish every document of it decides. Agents and tokens: `403 human_required`, with a hint to the tools they may use.
  - **Publish**: Publishes (or unpublishes) it now with that person's right. A release goes live as a whole. The errors are those of publishing, such as `embargoed`.
  - **Cancel** or **Reject**: Takes the plan away. The draft, or the release with its documents, stays.
  - **Approve**: not available (`400 bad_request`).
  - To plan it again, send `details.calendarEntry` to [`POST …/calendar/:dataset/reschedule`](../../guides/calendar.md#move-an-entry).
  - `details`: `{ target: "schedule" | "release", action, plannedFor, timezone, waiting: { since, code, message, hint }, mine }`, with `scheduleId` and `rev`, or `releaseId`, `documents` (those you may see) and `hidden` (how many you may not).
- **`schedule_failed`** (`schedule:<scheduleId>`):
  - **Approve**: not available (`400 bad_request`: move the schedule in the calendar, or make a new one).
  - **Reject**: Cancels the schedule (`content:publish` on the document's type).
  - **Cancel**: Cancels the schedule, like reject.
- **`ai_call`** (`aicall:<approvalId>`):
  - **Approve**: The run runs the held call as its next step, once, with exactly the approved arguments: a person signed in to the Studio who has the tool's permission. Agents and tokens: `403 human_required`.
  - **Reject**: The same person: the run goes on without the call (`comment` reaches the agent). With `learn: true` and a `comment`, the reason also becomes a proposed instruction for the agent (`details.instructionId`, `details.instructionTaskId`).
  - **Cancel**: not available (`400`: cancel the run instead).
  - A call that publishes a document while the run's proposed change to it is undecided: `409 proposal_pending`.
  - `details.preview`: [the description of the call](#the-description-of-a-held-call), with `check`. A question of the agent (`details.reason: "escalation"`) has none.
- **`ai_proposal`** (`aiprop:<proposalId>`):
  - **Approve**: Applies an agent's proposal (autonomy `suggest`) to the draft: a person signed in to the Studio with `content:write` on its type (agents and tokens: `403 human_required`). A schema change (`details.view.kind: "schema"`, from `propose_schema_change` at any autonomy) needs `schema:write` on every type (a rename: `admin`); `input: { "force": true }` when documents would no longer validate.
    - `fields`: the paths to apply, some of `details.view.changes[].path` (unknown paths: `400 bad_request` with `details.fields`). The others stay as they are.
    - `values`: edited values by path, each one of the applied fields (`null` clears it). The agent's fields are written first, marked as an AI write a person approved; the edits are a second write as the person.
    - Not for a schema change (`400`).
  - **Reject**: Discards it. `comment` is stored as the reason (`details.decision.reason`), and the run shows it. With `learn: true` and a `comment`, the reason becomes a proposed instruction titled *Avoid: …* for the agent (`details.decision.instructionId`).
  - **Cancel**: not available (`400`).
  - `details.decision` of a decided proposal: `{ reason?, appliedPaths?, skippedPaths?, editedPaths?, instructionId?, replacedBy?, reverted? }`. A proposal a newer one replaced (`replacedBy`), or whose run was reverted (`reverted`), has the status `cancelled`. `details.run`: the run it came from, `{ id, status, task? }` (the task only for the run's starter and admins). `details.refs`: the documents and images the changes name, as you may see them: `{ <id>: { title, type, url? } }`.
- **`ai_instruction`** (`aiinstr:<instructionId>`): an instruction an agent proposed ([Proposed instructions](../../guides/ai-instructions.md#proposed-instructions)). Project, dataset and agent levels are listed for admins; a preference (level `user`) only for its person, in every project.
  - **Approve**: Accepts it: a person signed in to the Studio (`403 ai_proposal_needs_person` otherwise), an admin for project, dataset and agent instructions. `values` edits it first: `title`, `body`, `activation` and the other fields of an instruction.
  - **Reject**: Deletes it. `comment` goes to the activity log as the reason.
  - **Cancel**: not available (`400`).
  - `details`: `{ instructionId, level, memory, levelLabel, dataset, agent, slug, title, body, activation, reason, via, runId, expiresAt }`.
  - `details`: `{ issueId, issueKind: "conflict" | "gap", base, baseName, dataset, topic, entryId, buildId, fact, values: [{ value, dataset, document, passage?, title, type }], question, sources, resolution, decidedBy, decidedAt }`.

Deciding a request or step that is no longer open: `409 task_closed`. Unknown ids: `404 not_found`.

```bash
# What waits for me
curl "$SEPARE/v1/projects/$PROJECT/tasks?mine=1" -H "Authorization: Bearer $TOKEN"

# Agent drafts of posts that have waited a week or longer (the Studio's All tasks › All uses the same parameters)
curl "$SEPARE/v1/projects/$PROJECT/tasks?kind=draft_review&type=post&olderThanDays=7" -H "Authorization: Bearer $TOKEN"

# Keep an agent's change in the draft ("publish" instead makes the draft live)
curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "ids": ["review:production:hello-world"], "decision": "approve" }'

# Check first: what rejecting two drafts would do (nothing changes)
curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "ids": ["review:production:a1", "review:production:a2"], "decision": "reject", "dryRun": true }'

# Reject two drafts with a reason
curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "ids": ["review:production:a1", "review:production:a2"],
    "decision": "reject",
    "comment": "Off topic"
  }'
```

MCP: `list_tasks`, `decide_task` ([MCP tools: approvals](../mcp-tools/policies.md#approvals)). Scripts: [`separe api` or `fetch`](../sdk/client.md#scripts-and-the-management-api). CLI: `separe api GET tasks` and `separe api POST tasks/decide`.

### The description of a held call

`preview` says what a held call would do. Tasks (`details.preview`), a run's `approvals`, the approvals outside projects and the assistant's `call` events all have it:

```text
{ title, about, effect: "read" | "change" | "destructive", external, dryRun?,
  headline?, consequence?, subject?: { label, to }, points?: [string],
  documents?: [{ id, dataset, title, type, typeTitle }],
  facts: [{ name, label, value }],
  check?: { ok, text, problems: [string] },
  notes?: [string] }
```

- `title` and `about` are the tool's title and the first sentence of what it does. `effect` and `external` say how strong it is.
- `headline` is what will happen, `consequence` what it means. A tool without words of its own has neither.
- `documents` are the first 10 documents the call names. `title` is `null` for one that is gone or that the reader may not read.
- `facts` are the arguments as labelled text of at most 200 characters, in one line.
- `check` is the dry run Separe made before it asked ([The check](../../guides/approvals.md#the-check)). Without `check`, nothing was checked. A problem in a document or private field the reader may not see is named without its details.
- `notes` say what is not in the description: shortened values, documents not listed, arguments the tool does not know.
- It is computed for the reader at each request. A reader who may not see what the call changes gets only `title`, `about`, `effect`, `external` and an empty `facts`.
- Titles and values come from content and from the model. Show them as text.
