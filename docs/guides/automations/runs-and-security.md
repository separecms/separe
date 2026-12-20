---
updated: 2026-12-20
---

# Automations: testing, runs and security

Check an automation before it runs, try it with a dry run, enable it, watch its runs and alerts, and keep it safe with run-as, secrets and limits.

The concepts, a first automation, agents and config as code are on [Automations](../automations.md). Every trigger and step type, with all its fields, is in the generated [Automation reference](../../reference/automations.md).

**On this page**

- [Validation](#validation)
- [Dry runs](#dry-runs)
- [Why a condition matched](#why-a-condition-matched)
- [Saving, versions and enabling](#saving-versions-and-enabling)
- [Runs](#runs)
- [Failure alerts](#failure-alerts)
- [Run-as and security](#run-as-and-security)
- [Secrets](#secrets)
- [Limits](#limits)
- [Server settings](#server-settings)

## Validation

Validation is static: no data is read. It runs on every save. You can also run it alone, with `POST …/automations/validate`, `upsert_automation` with `dryRun: true`, or, for the files of a repository:

```bash
npx separe deploy --only automations --dry-run
```

It checks:

- the format: required fields, types, unknown fields, ids, and every step's `with` against its schema;
- step types and trigger types, with "did you mean" hints;
- branches: referenced steps exist, a step belongs to one branch, and no step is inside itself;
- jumps: targets exist, and stay in the same branch or the main sequence. A backward jump is a warning (`cycle`). Nothing jumps out of a `parallel` branch or a concurrent `forEach`;
- `parallel`: a branch reading the steps of another branch (`step_not_run`);
- `waitFor`: the event against the schema of its trigger type, and `$event` in the filter;
- `approval` and `waitFor` timeouts of at most 90 days;
- the GROQ syntax of every expression, filter, condition and query;
- `$steps.<id>` used before that step can have run on every path (an error), and `$item` outside a loop;
- `$trigger.<field>` that the trigger does not have, and `$vars` that are never set (warnings);
- secret names, cron, time zones and durations;
- [limits](#limits).

Each issue has a `path` (`steps[2].with.url`), a `code`, a `message`, usually a `hint`, and a `level` (`error` or `warning`). The result also lists the permissions the steps need (`needs`), and their side effects (`sideEffects`). All codes are in the [reference](../../reference/automations.md#validation-codes).

## Dry runs

A dry run runs the automation with a real or sample event. It reports every step's input, output, and what happened.

- Start it with a document (`documentId`). Content and date triggers build `$trigger` from it.
- Or start it with a `sample` `$trigger` payload.
- Add `input` for the input of a manual, `mcp` or `incoming` run. It becomes `$trigger.input`, also next to a document.

What each kind of step does in a dry run:

- **Ran** (really executed): logic steps and `query`. Also `parallel`, and `forEach` with concurrency: the branches and items run as in a real run.
- **Simulated:**
  - content writes, `release.add`, `schedule.document` and `cache.revalidate` are validated against the schema and permissions, and not saved;
  - `delay` does not wait;
  - `approval` creates no task, and answers `approved` or `sample.approval` (per step: `sample.approvals.<stepId>`);
  - `waitFor` does not wait, and returns `sample.event`, or a timeout without one (per step: `sample.events.<stepId>`).
- **Skipped:** `ai.action`, `ai.classify`, `ai.extract`, `ai.agent`, `http.request`, `webhook.send` and `email.send`. Nothing is called or sent. The output is mocked (`mocked: true`). `ai.classify` returns its first label, and `http.request` status 200.

Because AI steps are mocked, test each branch that depends on one with a `sample`. A mocked AI step's input is what the model would receive.

### AI steps on the model

To see what the model really answers, ask for it:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/automations/dry-run" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "id": "lead-routing", "documentId": "<submission id>", "ai": true }'
```

- `ai.action`, `ai.saved_action`, `ai.classify` and `ai.extract` then call the configured model. The branches after them follow the real answer.
- Their writes stay simulated: an `ai.action` returns the changes it would make, and saves nothing.
- `ai.agent` stays mocked.
- Each call costs what it costs in a real run, and is in the AI log.

In the Studio, it is the **Run AI steps on the model** switch in the **Test** panel. Over MCP, it is `ai: true` on `test_automation`.

### Cost estimates

A dry run says what its skipped AI steps would cost for real. Each one's output has `estimate`, and the run has the total in `aiEstimate`:

```json
"aiEstimate": { "usd": 0.0042, "maxUsd": 0.0113, "inputTokens": 1180, "outputTokens": 95, "priced": true, "steps": 3 }
```

- **The price** is the main model's price per million tokens in [Server AI](../ai.md). OpenRouter fills it in from its catalog; set it by hand for other providers. Without a price, `usd` is `null` and `priced` is `false`.
- **The size** comes from the step's real input: the document an `ai.action` reads, the text of `ai.classify` and `ai.extract`, an image for `altText`. Tokens are counted at four characters each, so dense text (code, JSON, Asian scripts) costs more than shown.
- **`maxUsd`** is the cost with the longest answer and one retry.
- **`ai.agent`** has no expected cost, because the agent decides how many calls it makes. Its `maxUsd` is its budget.
- **Loops** add up: a `forEach` over 50 products counts 50 estimates.

The Studio's **Test** panel shows the total above the steps. A [translation job's](../localization.md#translation-workflow) dry run has the same estimate.

Dry runs are stored like runs (`dryRun: true`), and readable with `GET …/automation-runs/:runId` for 7 days.

**Test again.** A dry run's page has **Test again**: it tests the saved draft once more with the same document or trigger data, after you fix something. It keeps the steps you let perform (`perform`) and, when the test ran its AI steps on the model (`ai`), runs them on the model again; a dry run's `run` says both. A dry run cannot be retried (`409 dry_run`).

In the Studio, "really send" on a single step performs that one step for real. In the API, it is `perform: ["stepId"]`. That needs `automations:run`, and it is never available to agents over MCP.

## Why a condition matched

`if` and `filter` steps say why they went the way they did. Their output has `explain`:

```json
{
  "result": false,
  "branch": "else",
  "explain": {
    "expr": "$trigger.submission.budget >= 10000 && defined($trigger.submission.email)",
    "result": false,
    "checks": [
      { "expr": "$trigger.submission.budget >= 10000", "result": false, "values": [{ "expr": "$trigger.submission.budget", "value": 2500 }] },
      { "expr": "defined($trigger.submission.email)", "result": true, "values": [{ "expr": "$trigger.submission.email", "value": "ada@example.com" }] }
    ]
  }
}
```

- **Checks** are the parts of the condition between `&&` and `||` (and inside `!`).
- **Values** are what each check read: fields, parameters and function results. Literals are not repeated. Long values are shortened.
- A check whose result is not `true` or `false` (for example `null` for a missing field) counts as false.
- At most 20 checks are listed (`truncated: true` after that).

A `switch` that runs `default` lists the keys it compared the value with (`cases`).

The trigger filter explains itself too:

- A dry run whose event does not match ends `cancelled`, with `error: { code: "trigger_filter_false", message, explain }`.
- `POST …/run` answers `422 trigger_filter_false` with `details.explain`.

In the Studio, a step's details on the run page and in the **Test** panel show the checks, each with its result and values.

## Saving, versions and enabling

- **Save:** `PUT /v1/projects/:pid/automations/:id` with `{ definition, ifVersion? }` saves a new draft version.
  - `ifVersion` (the `draftVersion` you read) turns a concurrent edit into `409 version_mismatch`, instead of overwriting it.
  - `dryRun: true` validates without saving.
- **Enable:** `PATCH …/:id` with `{ enabled: true }` makes the draft (or `{ enabled: true, version }`) the active version.
  - You need every permission the steps use, and every referenced secret must exist.
  - The active version keeps running while you edit the draft. `hasChanges` tells you that the draft differs.
  - The first enable of an `incoming` automation returns its hook URL and key once (`incoming: { url, key }`).
- **New hook key:** `POST …/:id/hook-key` gives the hook URL a new secret key, returned once (`incoming: { url, key }`). The old URL stops working at once. Use it for a lost or leaked key.
- **Disable:** `PATCH …/:id` with `{ enabled: false }` stops new runs. Runs in progress finish, or can be cancelled. It works on an archived project too.
- **Versions:** `GET …/:id/versions` lists the saved versions, with who saved them, when and a note (*From the template "…"*, *Restored from version 3*).
- **What changed:** `GET …/:id/diff?from=3&to=draft` says it in words: the trigger, each step added, removed or changed with its fields before and after, the order and the settings. The summary reads like `1 step changed, 1 added; the trigger changed`.
- **Roll back:** `POST …/:id/versions/3/restore` saves version 3 as a new draft version. Nothing is lost: every version stays. The active version keeps running until you enable the draft. `dryRun: true` shows what would change first.

## Runs

List the project's runs, or one automation's with `automationId`:

```http
GET /v1/projects/:pid/automation-runs?automationId=lead-routing&status=failed&documentId=…
```

A run has:

- a status: `queued`, `running`, `waiting`, `succeeded`, `failed`, `cancelled` or `timed_out`;
- its trigger, and the version it used;
- every step, with input, output, error, attempts and timings.

Act on runs:

- **Start:** `POST /v1/projects/:pid/automations/:id/run` starts a `manual`, `mcp` or `schedule` automation on request. Others answer `409 trigger_not_manual`.
- **Retry:** `POST /v1/projects/:pid/automation-runs/:runId/retry` retries a failed run from the failed step, or from `{ fromStep }`. Fix the definition first.
  - The new run uses the active version. The steps that ran before `fromStep` keep their outputs and do not run again; `fromStep` and the steps after it run.
  - A step inside a branch of an `if` or a `switch` keeps the branch: the `if` is not decided again, and the run goes on from that step in the same branch. A step inside a `forEach` or a `parallel` branch runs the whole `forEach` or `parallel` again.
  - The new run has `retryOf: { runId, stepId }`, and the steps it kept from the old run have `kept: true` (the run page marks them *Kept* and links the run it retries).
  - To find the cause, open the run: each step has its input, output and error, and `if` and `filter` steps say [why their condition matched](#why-a-condition-matched).
  - A `waitFor` step says why it is still waiting, or why it timed out ([Why a wait goes on](#why-a-wait-goes-on)).
- **Cancel:** `POST …/cancel` cancels a queued, running or waiting run, with its open approval tasks.

**Waiting runs.** A waiting run says what it waits for: `waiting: { stepId, until, reason, kind, taskId? }`. `kind` is `delay` (also a retry backoff), `approval` (with the task id) or `event`. Waits survive restarts. The run resumes at `until` in any process, or as soon as its task is decided or its event arrives.

**Retries and fallbacks.** A step with `retry` that failed and is tried again shows it:

- `retry: { at, next, of }` while the next attempt waits (attempt `next` of `of`, at `at`);
- `retries: [{ attempt, error, startedAt, finishedAt, durationMs }]`: the attempts that failed before the last one (at most 10);
- `fallback: { onError: "continue" }` or `{ onError: "goto", to }` on a failed step whose `onError` let the run go on.

**At least once.** Each step runs at least once, and carries an idempotency key (`runId:stepId:attempt`). Content steps and `http.request` (`Idempotency-Key` header) honour it.

Runs are kept `settings.keepRunsDays` days (default 30).

### Why a wait goes on

A `waitFor` step keeps the events of its type that its `filter` turned down. While the run waits, `waiting.event` has:

- `type` and `filter`: what the step waits for;
- `misses: { count, last: { at, summary, explain } }`: how many events of that type arrived and did not match, and the checks of the filter on the last one, as in [Why a condition matched](#why-a-condition-matched).

When the step ends, its output has `why`:

- `result: "matched"`: the event that woke it, with the filter's checks (`explain`) and how many events it turned down before;
- `result: "timed_out"`: no event matched before the timeout; the message says whether none of that type arrived or the filter turned them down. With `onTimeout: "fail"`, the error's `details.misses` has the same.

In a dry run, `why.result` is `no_sample` without a sample event, or `filter_false` when the filter turns the sample event down (the step then times out, as a real run would).

### While the module is off

The automations module can be off for the whole server, an organization or one project ([Optional modules](../../self-hosting/modules.md)). Automations are kept but nothing runs:

- **Runs:** queued and waiting runs stay as they are. They continue when the module is on again. A run whose delay ended meanwhile continues at once.
- **Schedules:** a tick that comes due while the module is off is skipped. The schedule moves on to its next time, so turning the module on starts no burst of missed ticks. `$trigger.previousAt` of the next run is the last tick that ran, so a digest still covers the whole gap.
- **Date-relative triggers:** a `date.relative` time that passes while the module is off is skipped, and does not fire later.
- **Events:** content, form, submission, release, asset and schema events start no run.

A project that turns the module off never holds up the automations of other projects on the server.

## Failure alerts

`settings.alerts` tells people when an automation keeps failing:

```json
"settings": {
  "alerts": {
    "afterFailures": 3,
    "notify": { "roles": ["owner", "admin"], "users": ["usr_…", "ops@example.com"], "email": true },
    "webhook": "https://ops.example.com/hooks/separe"
  }
}
```

- **`afterFailures`** (default: `1`): The alert opens on this many failed runs in a row (1 to 100).
- **`notify.roles`**: Project members with these roles get an email, when they can open automations (`automations:read`).
- **`notify.users`**: Project members with these user ids (or emails) get an email, when they can open automations. Validation warns about a member who cannot (`member_cannot_read_automations`).
- **`notify.email`** (default: `true`): `false` keeps the alert in the Studio and the API only.
- **`webhook`**: An `https://` URL that receives a signed `POST` when the alert opens.

Every failed or timed-out run (not only those that open an alert, and never a dry run) is also the activity entry `automation.run.failed`, with the automation, the run, the failed step and the error code in its details. The [Notifications module](../notification-channels.md) turns it into a chat message, an SMS or an email to anyone, with a rule on that entry.

People who are not members of the project are never emailed. Each member can turn alert emails off for themselves in Account › Notifications (**Automation alerts**). A failed run is also an item in the [Inbox](../inbox.md) of who made the automation; a person who got the alert email for that run gets the Inbox item without its email, so one failure is one email. The email links to the failed run ([Emails reference](../../reference/emails.md#automation-failure-alert)).

### How an alert behaves

1. A run that ends `failed` or `timed_out` adds one to the automation's streak. A `succeeded` run ends the streak. Dry runs and cancelled runs do not count.
2. On the `afterFailures`-th failure in a row, the alert **opens**, and notifies **once**: the email (through the project's [email settings](../../self-hosting/email.md), logged with source `alert`) and the webhook. Further failures only raise its `failures` count.
3. Someone can **acknowledge** it, to say they are on it. Acknowledging sends nothing. Use the Studio, or `POST /v1/projects/:pid/automation-alerts/:automationId/acknowledge` (agents: `call_api`).
4. The next successful run **resolves** it. A later streak opens it again, and notifies again.

### Reading alerts

`GET /v1/projects/:pid/automation-alerts` lists open and acknowledged alerts, with the failure count, the last failed run and its error, and what was notified. Filter with `?state=open`, `acknowledged`, `resolved`, or a comma list.

Each automation (`GET …/automations/:id` and the list) carries `alert` while an alert is open or acknowledged, and `null` otherwise:

```text
alert: { state, since, failures, error, lastRunId, lastFailureAt, acknowledgedBy, acknowledgedAt }
```

`error` and `lastRunId` tell what failed last, and in which run. Agents use `list_automations`, then `get_automation_run` with `lastRunId` to find the failing step.

### The alert webhook

1. Set the automation secret **`ALERTS_WEBHOOK_SECRET`**, under **Automations › Secrets**, or with `PUT /v1/projects/:pid/automation-secrets/ALERTS_WEBHOOK_SECRET` ([Secrets](#secrets)).
2. Set `settings.alerts.webhook` to your `https://` URL.
3. Verify the signature on your side, as for [project webhooks](../webhooks.md).

Without that secret, the webhook is not sent. Validation warns (`alert_secret_missing`), and the alert's `notified.webhook` says `secret_missing`.

The webhook's host must be one of the secret's [allowed hosts](#allowed-hosts), or `notified.webhook` says `secret_host_not_allowed` and nothing is sent.

The webhook receives:

```json
{
  "_operation": "automation.alert",
  "project": { "id": "p1", "name": "Site" },
  "automation": { "id": "lead-routing", "title": "Lead routing", "url": "https://cms.example.com/admin/p/p1/production/automations/lead-routing" },
  "run": { "id": "run_…", "status": "failed", "version": 4, "trigger": "form.submitted", "startedAt": "…", "finishedAt": "…" },
  "error": { "code": "http_error", "message": "HTTP 503 from erp.example.com", "stepId": "erp" },
  "failures": 3,
  "since": "…"
}
```

- **The signature** is signed like [project webhooks](../webhooks.md), keyed with `ALERTS_WEBHOOK_SECRET`:

  ```text
  Separe-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">
  ```

- **Headers.** The request also carries `Separe-Project-Id`, `Separe-Automation-Id`, `Separe-Run-Id` and an `Idempotency-Key`.
- **The SSRF guard.** It goes through the SSRF guard. Private addresses are refused, unless `SEPARE_ALLOW_PRIVATE_NETWORK` allows them.
- **Delivery.** It follows no redirects, and waits 10 seconds at most. It is sent once, without retries. The result is on the alert (`notified.webhook`).

## Run-as and security

Every automation runs under an **agent credential**. That is `runAs.credential`, or one created on first enable with the saver's permissions, narrowed to what the steps need (`needs`). An automation never gets more than the person or agent who set it up, and there is no implicit admin.

- **Scopes apply.** Private types, dataset scopes and type scopes apply as for any token. A step outside them fails with `403`.
  - Triggers and `waitFor` steps skip events on documents the run-as credential cannot read: a change to a private type starts no run of an automation whose credential has no grant for it.
  - Form triggers, and a `waitFor` on a form event, never skip a submission without a record. When the credential cannot read it, the [run-as check](#paused-automations) runs at once and the event is evaluated again. The check gives the credential the permission, or pauses the automation with the reason. A credential that still cannot read the submission fails the run with `form_submissions_forbidden`.
- **A chosen `runAs.credential` holds what the steps need.** Enabling refuses a token that lacks a permission the steps need in the trigger's dataset (`422 run_as_forbidden`, with `details.required`, `details.dataset` and `details.credential`). Form triggers, a `waitFor` on one and `submission.update` need `content:private-fields`. Saving the definition warns about it first. Grant the permission to the token, or omit `runAs.credential` and Separe creates the run-as credential on enable.
- **A chosen `runAs.credential` is no wider than you.** It may not reach datasets, document types or private types that the person or agent who enables the automation cannot (`403 run_as_scope_wider`).
- **Approval to enable.** Enabling an automation with external or destructive steps from an agent credential can require a person's approval, as a request in All tasks.
  - The automation then shows `approval.state: "pending"`.
  - It becomes `"approved"` when a person approves the request (the automation is enabled then), or enables the automation themselves (the request is closed).
  - It becomes `"rejected"` when the request is rejected or expires. An agent that asks again after a rejection queues a new request.
  - When the agent's MCP policy already queued the `set_automation_enabled` call, approving that one request is enough.
- **SSRF guard.** `http.request` and `webhook.send` go through the SSRF guard. Private, loopback and link-local addresses are refused.
- **Redirects.** `GET` and `HEAD` requests follow up to three redirects. A redirect to another origin drops the request's headers except `Accept`, `Accept-Language` and `User-Agent`, so a secret in `Authorization` or an API-key header never reaches another host.
- **Redacted logs.** Run logs redact secrets (`[secret:NAME]`), and fields of types the viewer cannot read.
- **Incoming hooks.** Hook URLs carry a secret key. A wrong key, an unknown or disabled automation, and an archived project all get the same `404`. The firewall rate-limits hook calls. A trigger with `signature` also checks the sender's HMAC, in constant time, with a timestamp window and replay protection ([Signed incoming hooks](flows.md#signed-incoming-hooks)).
- **Limits.** Automation-triggered automations are limited in depth (default 3), and every automation has a run-rate limit.
- **Audit.** Saving, enabling, disabling, deleting and manual runs are recorded in the audit log.
- **Archived projects.** Saving, enabling, deleting an automation and writing or deleting a secret are refused (`409 project_archived`). Reading, validating, disabling and cancelling still work.

### Permissions

| Permission | Allows |
|---|---|
| `automations:read` | List and read automations, versions, runs, failure alerts; step types; validate |
| `automations:write` | Save, delete, enable and disable automations; dry runs; acknowledge failure alerts |
| `automations:run` | Start runs, retry and cancel them; `perform` in dry runs |

- Owners and admins have all three. Editors have `automations:read` and `automations:run`. Viewers have none.
- Reading the JSON Schema of the format needs only `content:read`.

See [Permissions](../../reference/permissions.md).

### Paused automations

The run-as credential is limited to the permissions of the person who enabled the automation. When that person leaves, Separe pauses the automation instead of letting the credential keep working.

Separe checks every minute, before each run, and when a form trigger or a wait meets a submission its credential cannot read. It pauses an automation when the person who enabled it:

- is no longer a member of the project, or their account is disabled (`run_as_owner_removed`);
- lost a permission the steps need, for example after a change from admin to viewer (`run_as_owner_demoted`).

It also pauses an automation whose chosen `runAs.credential` lost a permission the steps need in the trigger's dataset (`run_as_credential_lacks_permission`). Separe never changes a token it did not create: grant the permission to the token, or let Separe create the run-as credential by removing `runAs.credential`, then enable the automation again.

The same check gives a credential Separe created a permission the steps need that it lacks, when the person who enabled the automation holds it: `content:private-fields` for a credential of an older release with a form trigger. It records `automation.enabled` with `runAsAdded` in the activity log.

When that person does not hold `content:private-fields`, the check pauses the automation instead (`run_as_owner_demoted`). The message says that reading form submissions needs it. Without the pause, a form trigger would start no runs and the other runs would fail with `form_submissions_forbidden`. A submission that arrives before the first check after a server start runs the check itself, so it is never dropped without a record.

A paused automation:

- is disabled, with `paused: { code, message, at }` on the automation;
- loses the run-as credential Separe created for it (a chosen `runAs.credential` stays);
- cancels its queued runs, and fails a run that was about to start (`automation_paused`);
- opens its [failure alert](#failure-alerts) with the reason, and emails every project owner and admin;
- records `automation.paused` in the [activity log](../activity.md).

To resume it, a project admin opens the automation, reviews its steps and enables it. The new run-as credential is bound to that admin. Anyone else gets `403 automation_paused`.

Automations enabled by a project token (not by a person) have nobody to check, and are paused only when their chosen credential lacks a permission (`run_as_credential_lacks_permission`).

## Secrets

Secrets are referenced as `{ "secret": "SLACK_WEBHOOK_URL" }`, in fields that accept them: URLs, headers and signing keys.

Set them under **Automations › Secrets** in the Studio, or over the API with `automations:write`:

```bash
# A URL secret: it may be sent to its own host
curl -X PUT "$SEPARE/v1/projects/$PROJECT/automation-secrets/SLACK_WEBHOOK_URL" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "value": "https://hooks.slack.com/services/…" }'

# An API key, with the hosts it may be sent to
curl -X PUT "$SEPARE/v1/projects/$PROJECT/automation-secrets/ERP_API_KEY" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "value": "sk_live_…", "hosts": ["erp.example.com"] }'

# List: names and hints only
curl "$SEPARE/v1/projects/$PROJECT/automation-secrets" -H "Authorization: Bearer $TOKEN"

# Delete
curl -X DELETE "$SEPARE/v1/projects/$PROJECT/automation-secrets/SLACK_WEBHOOK_URL" \
  -H "Authorization: Bearer $TOKEN"
```

- **Stored encrypted** per project, with the server's [secret key](../../self-hosting/install-and-configure.md#the-secret-key).
- **Write-only.** No API, export, run log or MCP response returns a value. An echoed value is scrubbed from step outputs.
- **Missing secrets.** Saving warns about a missing secret. Enabling refuses it (`secret_missing`), with the `PUT` to run in the hint.
- **Contained.** Secrets cannot flow into content, emails or variables (`secret_not_allowed`).
- **Names** are `UPPER_SNAKE_CASE`.
- **People only.** There are no MCP tools for secrets. A person sets them.
- **Archived projects.** Writing and deleting secrets is refused (`409 project_archived`).

### Allowed hosts

Each secret lists the hosts it may be sent to. A step that would send it anywhere else fails with `secret_host_not_allowed`, before anything is sent. This covers `http.request`, `webhook.send` (the signing secret too), the [alert webhook](#the-alert-webhook) and `ctx.fetch` of [plugin steps](flows.md#plugin-steps) after they read a secret.

- **A URL secret goes to its own host.** A secret whose value is an `http(s)` URL, such as a Slack webhook URL, may always be sent to that URL's host. It needs no list.
- **Everything else needs a list.** An API key in a header only goes to the hosts you name: `erp.example.com`, an IP address, or `*.example.com` for every subdomain.
- **Validation warns.** Saving or validating an automation warns (`secret_host_not_allowed`) when a step with a literal URL uses a secret that does not allow its host.
- **Who can change the list.** Setting the hosts together with the value needs `automations:write`: whoever knows the value can use it anyway. Changing the hosts of a stored secret without its value needs `admin`, so an editor cannot send a secret they cannot read to their own server.

In the Studio, **Automations › Secrets** shows each secret's hosts, and warns about secrets without any. **Replace** sets a new value and hosts; an admin can change only the hosts.

## Limits

| Limit | Value |
|---|---|
| Steps per automation | 200 |
| Definition size | 128 KB |
| Expression length | 10,000 characters |
| Branch nesting | 16 levels |
| `forEach` items | 1,000 |
| Steps executed per run | 1,000 (ends `next` loops) |
| Trigger payload and step output | 256 KB |
| Chain of automations triggering automations | 3 |
| Runs per automation per minute | 60 (later events wait) |
| Queued runs per automation | 10,000 (`automation_queue_full`) |
| API request body | 256 KB (`413 payload_too_large`) |
| Incoming hook body | 64 KB |
| Run timeout | `settings.timeoutSeconds`, default 3,600 (waits excluded) |
| Concurrent runs | `settings.concurrency`, default 5 |
| Approval and `waitFor` timeout | 90 days (approval default 7 days) |
| `forEach` concurrency | 10 items at a time |
| `parallel` branches | 20 |

## Server settings

| Variable | Default | Meaning |
|---|---|---|
| `SEPARE_SECRET_KEY` | generated in `<data>/secret.key` | Encrypts automation secrets (and other stored credentials). |
| `SEPARE_ALLOW_PRIVATE_NETWORK` | on for a loopback public URL | `1` lets HTTP and webhook steps reach private addresses. |

Keep `SEPARE_SECRET_KEY` stable. A new key makes stored secrets unreadable.

All settings: [Configuration](../../reference/configuration.md#environment-variables). Errors: [HTTP API: automation errors](../../reference/http-api/automations-and-webhooks.md#automation-errors).
