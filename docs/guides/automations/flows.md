---
updated: 2026-12-22
---

# Automations: triggers, steps and flow

What starts an automation and what it does: triggers and signed incoming hooks, steps and plugin steps, values in text and rules, expressions, branches, approvals, waiting for events and parallel work.

The concepts, a first automation, agents and config as code are on [Automations](../automations.md). Every trigger and step type, with all its fields, is in the generated [Automation reference](../../reference/automations.md).

**On this page**

- [Triggers](#triggers)
- [Signed incoming hooks](#signed-incoming-hooks)
- [Steps](#steps)
- [Plugin steps](#plugin-steps)
- [Values in text and rules](#values-in-text-and-rules)
- [Expressions](#expressions)
- [Flow: branches, jumps and errors](#flow-branches-jumps-and-errors)
- [Approvals: waiting for a person](#approvals-waiting-for-a-person)
- [Waiting for events](#waiting-for-events)
- [Parallel work](#parallel-work)
- [Concurrency in forEach](#concurrency-in-foreach)

## Triggers

Every trigger takes `type`, an optional `dataset` (default: the project's default dataset), and an optional `filter`: [rules](#values-in-text-and-rules) or a GROQ condition on `$trigger`. In the Studio it is *Only start when…*.

A `schedule` has no event to test: its `filter` can read only the time (`$trigger.at`, `$trigger.previousAt`). The Studio hides *Only start when…* for schedules. A filter that a schedule already has still applies, and the Studio shows it until it is removed. Validation warns about a rule on a field a schedule does not have (`unknown_trigger_field`).

- **`content.changed`:** a matching document is created, updated, published, unpublished or deleted (`events`, default `["published"]`). `filter` may use `delta::changedAny(status)`, `before()` and `after()`. Use it to notify on publish, or react to status changes.
- **`content.matches`:** a document **starts** matching `condition` (rules on its own fields, such as `{ "field": "stock", "op": "<", "value": 5 }`, or GROQ). It is edge-triggered: once, not on every save. With `onExit`, also when it stops. Use it for low stock, or "needs translation" flags.
- **`schedule`:** a five-field `cron` (`"0 7 * * 1"`; day of week `0` and `7` are Sunday) or `everyMinutes`, in a `timezone` (default UTC). Use it for digests and clean-ups.
  - `$trigger.at` is the tick, and `$trigger.previousAt` the tick before it (`null` the first time). So a digest can select `_updatedAt > $trigger.previousAt`.
  - A run started on request sees the last tick, and does not move it.
- **`date.relative`:** an `offset` before or after a date `field` of matching documents. `"P1D"` is one day after, `"-PT2H"` two hours before. Use it to unpublish past events, or for reminders.
- **`form.submitted`:** a form submission arrives, after spam checks. Use it for lead routing.
- **`submission.status`:** a submission changes status (`to: ["resolved"]`). Use it for follow-up emails.
- **`submission.assigned`:** a submission gets an assignee, or another one (not when it is unassigned). `assignees` limits it to some user ids. `$trigger.assignee` is the new assignee's user id, `$trigger.previous` the old one. Use it to tell the assignee in chat, or to start a reminder.
- **`release.published`**, **`asset.uploaded`**, **`schema.changed`:** the matching events. Use them for deploy hooks, or alt text.
- **`manual`:** a Studio button on a document, a selection or the automation page (`on`), with optional `input` fields. Use it for one-off operations that editors start.
- **`incoming`:** a `POST` with a JSON body (at most 64 KB) to the hook URL below. Use it for n8n, Zapier, Make, an ERP, a shop or an ATS. With `signature`, the sender must also sign each request ([Signed incoming hooks](#signed-incoming-hooks)).

  ```http
  POST /p/<project>/v1/automations/<id>/hooks/<key>
  ```

- **`mcp`:** an agent calls `run_automation`. `input` is a JSON Schema that the input must match. Use it for agent-triggered workflows.

`$trigger` holds the event: `document`, `before`, `after`, `submission`, `release`, `asset`, `input`, `actor`, `at` and so on, depending on the type. The [reference](../../reference/automations.md#triggers) lists the fields of each.

The three form triggers, a `waitFor` on one of them and the `submission.update` step read submissions, so the automation needs `content:private-fields` ([Form submissions](../../reference/permissions.md#form-submissions)). Validation adds it, and the credential made on enable has it. A credential made before the permission existed gets it in the run-as check, which runs every minute and before each run, when the person who enabled the automation holds it. When that person does not hold it, the check [pauses the automation](runs-and-security.md#paused-automations) (`run_as_owner_demoted`) and the project's owners and admins are told. A project admin enables it again, and the new credential has the permission. A submission the credential cannot read runs the check at once, so the first submissions after a server start are not dropped either.

A chosen `runAs.credential` is never changed by Separe. Enabling refuses it without `content:private-fields` in the trigger's dataset (`422 run_as_forbidden`), and the check pauses the automation when the token loses it later (`run_as_credential_lacks_permission`).

Writes made by an automation are tagged with it. By default, an automation ignores its own writes (`ignoreOwnWrites`), so "on update, patch the document" does not loop.

## Signed incoming hooks

The hook URL's key proves that the caller knows the URL. A signature proves more: the body came from the sender, unchanged, and recently. Shops, ATS and payment services sign their webhooks with HMAC-SHA256 and a shared secret. Ask for that signature with `signature` on the trigger:

```json
{ "type": "incoming", "signature": { "scheme": "shopify" } }
```

**Schemes.** Pick the sender's convention:

- `separe`: `separe-signature: t=<unix>,v1=<hex>`, signed over `<t>.<body>`. The same as [Separe webhooks](../webhooks.md), so one Separe project can call another.
- `stripe`: `stripe-signature`, the same form as `separe`.
- `standard`: [Standard Webhooks](https://www.standardwebhooks.com/) (Svix, Resend, Clerk and others): `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64>`, signed over `<id>.<timestamp>.<body>`. A `whsec_` secret is the base64 of the key.
- `github`: `x-hub-signature-256: sha256=<hex>`, signed over the body.
- `shopify`: `x-shopify-hmac-sha256: <base64>`, signed over the body.
- `hmac`: your own header. Set `header`, and optionally `encoding` (`hex` or `base64`), `prefix` (such as `sha256=`) and `timestampHeader`. With a timestamp header, the signed text is `<timestamp>.<body>`.

For example, a sender that puts a base64 signature in `X-Signature` and the time in `X-Timestamp`:

```json
{ "type": "incoming", "signature": { "scheme": "hmac", "header": "X-Signature", "encoding": "base64", "timestampHeader": "X-Timestamp" } }
```

**The signing secret.**

- **Created on enable.** Enabling the automation creates a random secret when it has none. The answer shows it once, with the hook URL's key. GitHub and your own senders take this secret.
- **The sender's own.** Shopify and Stripe make the secret themselves. Paste it in **Signing secret** in the trigger panel, or send it:

  ```http
  POST /v1/projects/<project>/automations/<id>/hook-secret
  { "secret": "<the sender's secret>" }
  ```

- **Rotate.** The same call without `secret` makes a new random one. The answer shows it once (`signing.secret`), and the old secret stops working at once.
- **Remove.** `DELETE …/automations/<id>/hook-secret`. A trigger with `signature` then refuses every request (`401 hook_signature_unverifiable`).
- **Agents.** `rotate_automation_hook_key` with `signingSecret: true`, and `secret` or `clear: true`. It needs `confirm: true`.
- **Never read back.** No API, MCP tool, export or log returns the secret after that one answer. It is encrypted with `SEPARE_SECRET_KEY` when the server has one. `get_automation` says only whether one is set: `incoming.signature.secretSet`.

**Checks.** The URL's key is checked first; a wrong key still gets the generic `404`. Then:

- **The raw body is signed.** The signature covers the exact bytes received, before JSON parsing. A sender that reformats the JSON after signing fails.
- **Constant-time comparison.** Signatures are compared with `timingSafeEqual`, so the response time says nothing about how close a guess was.
- **A timestamp window.** Schemes with a timestamp (`separe`, `stripe`, `standard`, and `hmac` with `timestampHeader`) refuse a request more than `toleranceSeconds` (default 300, from 30 to 3600) from the server clock, in either direction. Seconds and milliseconds both work.
- **Replays.** A signed request counts once: the same body with the same signature (and timestamp, where the scheme signs one), however its header is written. A repeated request gets `200` with `duplicate: true` and the first run's id (`null` when it started none), so a sender's retries are harmless. Requests are remembered for 90 days, independent of how long runs are kept, including requests the trigger filter refused, so a replay cannot wake waiting runs again. A new signing secret starts the list over. `github`, `shopify` and `hmac` without `timestampHeader` sign no time: a request older than 90 days would verify again, so rotate their secret when that matters; two deliveries with exactly the same body start one run.
- **Several signatures.** Senders that rotate keys may send more than one signature (`separe`, `stripe`, `standard`). One match is enough.

**Errors.** Each is `401` with a `hint`:

- `hook_signature_missing`: no signature header, or one the scheme cannot read.
- `hook_signature_invalid`: no signature matches the body.
- `hook_signature_expired`: the signed timestamp is outside the window.
- `hook_signature_unverifiable`: the trigger asks for a signature, but no secret is set, it cannot be decrypted after `SEPARE_SECRET_KEY` changed, or a `standard` secret is not a valid `whsec_` key.

A secret you send must be 16 to 512 characters on one line, and for `standard` a `whsec_` secret must be base64 of a key of at least 16 bytes (`422 invalid_hook_secret`).

## Steps

The step types, by what they do (the Studio's palette groups them the same way):

- **Tell people:** `email.send` (people, roles and addresses), `notify` (a notification in the Studio's Inbox, and an email or chat message as each person's settings say), `channel.post` (a notification channel from **Settings › Notifications**: Slack, Microsoft Teams, Google Chat, Discord, an email list or SMS), `comment.add` (a comment on a document, as the automation) and [`approval`](#approvals-waiting-for-a-person) (a task in All tasks; the run waits for the decision).
- **Work with content:** `content.find` (documents of a type that match rules, sorted and limited: `documents`, `count`, `first`), `content.patch` (update fields), `content.create`, [`content.upsert`](#create-or-update-by-a-unique-field), `content.publish`, `content.unpublish`, `content.delete`, `content.duplicate`, [`content.from_template`](../notion-style-pages/templates.md#repeat-a-template) (a page from a template; with the `schedule` trigger, a repeating template), `release.add`, `schedule.document`, [`submission.update`](#triage-a-submission) (assign and update a form submission).
- **Decide and wait:** `if`, `filter`, `switch`, `forEach` (one item at a time, or [concurrently](#concurrency-in-foreach)), [`parallel`](#parallel-work), `delay`, [`waitFor`](#waiting-for-events), `stop`, `fail`.
- **AI:** `ai.action` (generate, transform, translate, summarize, seo, [altText](#alt-text-for-images)), `ai.saved_action`, `ai.classify`, `ai.extract`, and (the `agents` module) `ai.agent`: see [Run an AI agent](#run-an-ai-agent). Translations are [checked against the glossary](#translations-and-the-glossary), and dry runs [estimate the cost](runs-and-security.md#cost-estimates).
- **Connect other apps:** `http.request`, `webhook.send`.
- **Advanced:** `set` (remember values as `$vars`), `transform`, `query` (GROQ), `cache.revalidate`.

Every step has `id`, `type` and `with`. Optionally it has `title`, `next`, `retry`, `timeoutSeconds`, `onError` and `disabled`. Each step type declares:

- a **side effect**: `none`, `content` (writes documents) or `external` (calls out);
- the **permissions** that the run-as credential needs (`needs`);
- what a **dry run** does with it.

The [reference](../../reference/automations.md#steps) has every field, output and example.

**`email.send`** sends through the project's [email settings](../../self-hosting/email.md), so the sandbox, suppressions and retries apply.

- Every email is in the [email log](../../self-hosting/email.md#the-email-log), with a link back to the run.
- The step's output lists the log entries (`messages: [{ id, to, status }]`).
- A retried step never sends the same email twice. The log deduplicates by the step and recipient.
- `to` is `{ "roles": [...], "users": [...], "emails": [...] }`: the members of roles, members by id, and addresses (each may be a value such as `{{ $trigger.submission.email }}`). At most 50 recipients; none at run time fails the step (`no_recipients`).

**`notify`** tells members in the Studio's Inbox (kind `automations.message`), with a link to the trigger's document. Each person also gets an email or a chat message, as their [notification settings](../inbox.md#email-or-the-inbox-only) say. Members who may not read the document are skipped.

**`channel.post`** posts through a project or organization [notification channel](../notification-channels.md). A turned-off channel fails the step (`409 channel_disabled`).

There is no inline JavaScript step. Custom code lives in a reviewed, versioned [plugin step](#plugin-steps).

### Create or update by a unique field

`content.upsert` creates a document, or updates the one whose `matchBy` field has the same value. A form that is sent twice by the same person then keeps one contact.

```json
{ "id": "contact", "type": "content.upsert", "with": {
  "type": "contact", "matchBy": "email",
  "document": { "expr": "{ \"email\": $trigger.submission.email, \"name\": $trigger.submission.name }" } } }
```

- The match field needs `"validation": { "unique": true }` in the schema (slugs are unique by default).
- The fields in `document` are set on the matching document's draft, or on the new document. `publish: true` publishes it.
- The match is a document of the same language (`_lang`), a shared site (`_sites`) and never a template. Put `_lang` or `_sites` in `document` when the type has a language per document or sites.
- The output is `{ id, transactionId, created, published }`: `created` is `false` when a document was updated.
- A retry never creates a second document: a new document's id is stable per run step.

### Run an AI agent

The `ai.agent` step starts a background run of a [custom agent](../custom-agents.md) and waits for it. It needs the `agents` [module](../../self-hosting/modules.md#ai-agents-agents).

```json
{ "id": "review", "type": "ai.agent", "with": { "agent": "seo-reviewer", "task": { "expr": "\"Review the SEO fields of \" + $trigger.document._id" } } }
```

- **`with`**: `agent` (its slug or id), `task` (usually an expression), `input?` (data for the task), `dataset?`, `budgetUsd?`, `wait?` (default `true`).
- **Output**: `{ runId, status, answer, proposals, writes, costUsd }`. `answer` is the agent's report.
- **Waiting**: the step waits durably until the run ends, like an approval; a restart does not start a second run.
- **Failure**: a run that fails, is cancelled or stops at a limit fails the step with `ai_run_failed`; `onError` decides what follows.
- **Permissions**: the run starts as the automation's run-as credential, which must cover the agent's role. Validation adds the role's permissions to what the automation needs, so the credential made on enable has them.
- **Held calls**: calls of the run that need a person wait in All tasks (kind `ai_call`); the step waits with them.
- **Schedules**: an automation with a `schedule` trigger and one `ai.agent` step runs an agent on a timetable. `wait: false` ends the step at once with the run id.

### Alt text for images

`ai.action` with `action: "altText"` describes an image and writes the alt text. Name the image in one of two ways.

An image field of a document, with `documentId` and `path`:

```json
{ "id": "alt", "type": "ai.action", "with": { "action": "altText", "documentId": { "expr": "$trigger.documentId" }, "path": "mainImage" } }
```

- A field with its own alt field (`alt`, `altText`, `alternativeText`) gets the text in the document's draft.
- A field without one gets it on the asset. Every image field with an empty `alt` inherits the asset's alt text ([Alt text](../images-and-media/images.md#alt-text)).

An asset, with `assetId`, for example on every upload:

```json
{ "trigger": { "type": "asset.uploaded", "filter": "$trigger.asset.mimeType match \"image/*\"" },
  "steps": [{ "id": "alt", "type": "ai.action", "with": { "action": "altText", "assetId": { "expr": "$trigger.assetId" } } }] }
```

- **Language.** `locale` picks the language (default: the project's default). Other languages go into the asset's `altTextI18n`.
- **Existing alt text is kept.** An image with alt text in that language is skipped without a model call (`skipped: "has_alt_text"`). `overwrite: true` replaces it.
- **Permissions.** Alt text on an asset is media metadata, live at once. The run-as credential needs `assets:write`. Validation adds it to what an `altText` step needs, so the credential made on enable has it. A credential without it fails before the model is called.
- **Private files.** Form uploads and other private files are never sent to a model (`ai_private_media`). Files of a private dataset go only when the project allows it (Settings › AI › Advanced).
- **Output.** `asset: { id, altText, locale, written }` for the asset, or `changes` for the draft.

### Translations and the glossary

`ai.action` with `action: "translate"` puts the project's [glossary](../localization.md#glossary) in its prompt. Then it checks the result the way a translation job does:

- a glossary term in the source must appear as its preferred translation;
- a "do not translate" term must appear unchanged.

`glossaryCheck` decides what a broken rule does:

- `warn` (default): the draft is written, and the output says what broke. Send it to a person with an [approval](#approvals-waiting-for-a-person):

  ```json
  { "id": "ok", "type": "if", "with": { "condition": { "expr": "$steps.translate.glossary.passed" } }, "then": ["publish"], "else": ["review"] }
  ```

- `fail`: nothing is written, and the step fails with `422 glossary_violation` and the issues. `onError` decides what follows.
- `off`: no check.

The output has `glossary: { checked, passed, issues }`.

- Each issue names `documentId`, `path`, `locale`, `term`, `code` (`glossary_term_missing` or `glossary_untranslatable_changed`) and `message`.
- `checked` is `false` while the `translation` module is off.

### Triage a submission

`submission.update` works on a form submission the way a person does in [Submissions](../forms/submissions.md#work-on-submissions-as-a-team). It needs the `forms` module.

```json
{ "id": "route", "type": "submission.update", "with": {
  "id": { "expr": "$trigger.documentId" },
  "status": "in_progress",
  "assignee": { "expr": "$steps.listing.result.agentEmail" },
  "followUp": "P2D",
  "note": "Assigned to the listing's agent." } }
```

- **`id`**: the submission, usually `$trigger.documentId` of a `form.submitted` trigger. `form` is its type (default: the submission's own).
- **`status`**: one of the form's statuses.
- **`assignee`**: a member's user id or email address; `null` unassigns. The member must be able to read the form (`422 invalid_assignee`). The new assignee gets the assignment email.
- **`followUp`**: a date (`2026-12-01`), a duration from today in the project's time zone (`"P2D"`), or `null`.
- **`note`**: an internal note, never sent to the submitter. A retried step adds it once. Submissions shows the automation as the note's author (`automation: { id, title }` on the note).
- **Permissions.** The run-as credential needs `content:publish`, `content:private-fields` and write access to the form type, like a person in Submissions.
- **Dry runs** check the status, the assignee, the date and the note, and write nothing.
- **Output**: `{ id, form, updated, status, assignee, followUp, note, transactionId }`.

The [real estate guide](../real-estate.md#viewing-requests-to-the-agent) routes a viewing request to the listing's agent with it.

## Plugin steps

Server plugins add step types named **`plugin:<plugin>/<step>`**.

```json
{ "id": "slug", "type": "plugin:automation-step-example/slugify", "with": { "text": { "expr": "$trigger.document.title" } } }
```

They work like built-in steps: a `with` schema, an output, side effects, needed permissions and a dry-run behaviour.

- `list_automation_step_types` (`GET /v1/projects/:pid/automations/step-types`) lists them all, with `group` and `plugin: { name, title }`.
- The Studio shows them in the step palette, under the plugin's title, with the step's `summary`.
- Their dialog has a form built from the step's schema: labels, pickers and **More options** as the plugin describes them, and the best controls the schema allows where it does not ([Forms for plugin steps](../../reference/plugin-api/routes-and-tools.md#forms-for-plugin-steps)).

What to know:

- **Per project.** A plugin step exists only in projects where its plugin is turned on (**Settings › Modules & plugins**). Elsewhere, validation, saving and dry runs answer `unknown_step_type`, with a hint to turn the plugin on. A run whose plugin was turned off after saving fails with the same code.
- **Secrets** go only into fields that the step marks as accepting them (`x-secret` in its schema). The reference and `list_automation_step_types` show which. The plugin can read only those secrets.
- **Outbound calls** from a plugin step go through the same SSRF guard as `http.request`.
- **Dry runs** follow the step's `dryRun`:
  - `run`: no side effects;
  - `simulate`: the step knows it is a dry run, and sends no writes;
  - `skip`: a mocked output.
- **Failures are isolated.** A step that throws fails with `plugin_step_failed`, and a slow one with `step_timeout`. The step's `retry` and `onError` apply.
- **No direct access to content.** Plugin steps return data for later `content.*` steps, which write with the run-as credential.

To write one, read [Plugins: automation steps](../../reference/plugin-api/routes-and-tools.md#automation-steps). The example plugin [`examples/plugins/automation-step-example`](../../../examples/plugins/automation-step-example/README.md) adds *Slugify text* and *Post to a chat webhook*.

## Values in text and rules

Most values need no expression.

**Values in text.** Any text value can hold placeholders, filled in when the step runs:

```json
{ "subject": "New request from {{ $trigger.submission.company }}", "to": { "roles": ["owner"] } }
```

- A placeholder starts with `$` (`$trigger`, `$steps.<id>`, `$vars`, `$item`, `$index`), or is a function call on one, such as `{{ upper($trigger.document.title) }}`.
- A value that is only one placeholder keeps its type: `"{{ $steps.find.documents }}"` is a list, `"{{ $trigger.submission.budget }}"` a number.
- A missing value becomes empty text.
- `\{{` writes two braces.

In the Studio, placeholders are the chips of a text field.

**Rules.** A condition is a rule or a group of rules:

```json
{ "all": [
  { "field": "$trigger.submission.budget", "op": ">=", "value": 10000 },
  { "any": [
    { "field": "$trigger.submission.country", "op": "in", "value": ["SK", "CZ"] },
    { "field": "$trigger.submission.email", "op": "endsWith", "value": ".sk" }
  ] }
] }
```

- `field` is the value to check, `op` how to compare, and `value` what to compare with (it may hold placeholders).
- Operators: `==` `!=` `contains` `notContains` `startsWith` `endsWith` `empty` `notEmpty` `>` `>=` `<` `<=` `in` `notIn` `before` `after` `olderThan` `newerThan` `changed`.
- `olderThan` and `newerThan` take a duration (`"P7D"`); `changed` compares the document before and after the change.
- Groups are `all`, `any` and `not`.
- In `content.find` `where` and `content.matches` `condition`, `field` is a field of the document itself (`"description"`, `"stock"`).
- A rule that is incomplete fails validation (`invalid_condition`).

Where rules cannot say it, a condition can still be GROQ text.

## Expressions

For what values and rules cannot say, a value in `with` can be an expression object:

```json
{ "subject": { "expr": "\"Lead: \" + $trigger.submission.name" }, "to": ["sales@example.com"] }
```

Expressions are [GROQ-lite](../../reference/groq-lite.md), the language of queries and webhook filters. They are evaluated with these parameters:

| Parameter | Contents |
|---|---|
| `$trigger` | The event (fields per trigger type) |
| `$steps.<id>` | The output of a step that already ran |
| `$vars.<name>` | Variables from `set` steps |
| `$item`, `$index` | The current item and its position inside a `forEach` body |
| `$automation`, `$run` | Automation id and version; run id and attempt |
| `$identity` | The run-as credential |

`*[...]` queries inside expressions read the dataset with the run-as permissions.

Examples:

- **A field of the event**: `$trigger.document.title`
- **A string**: `"Order " + $trigger.input.orderId`
- **A number as text**: `string($trigger.submission.budget)`
- **A count**: `count($steps.recent.result) > 0`
- **A fallback**:

  ```groq
  coalesce($trigger.document.title, $trigger.documentId)
  ```

- **A condition**:

  ```groq
  $trigger.submission.budget >= 10000 && $steps.classify.label == "eshop"
  ```

- **An object**:

  ```groq
  { "name": $trigger.submission.name, "segment": $steps.classify.label }
  ```

- **A query**:

  ```groq
  *[_type == "product" && stock < 5]{_id, title, stock}
  ```

- **A list as text**:

  ```groq
  array::join($steps.recent.result[].title, "\n")
  ```

What to know:

- Inside JSON, the quotes of GROQ string literals are escaped: `{ "expr": "$x == \"eshop\"" }`.
- Some fields take only literal values, such as an HTTP `method`, the `labels` of `ai.classify`, or the text of a `query`. The reference marks them, and the validator says so (`expr_not_allowed`).
- A `query` step takes its values through `params`, read as `$name` in the query.

## Flow: branches, jumps and errors

The definition is a list of steps with explicit branches.

```json
{ "id": "isEshop", "type": "if", "with": { "condition": { "expr": "$steps.classify.label == \"eshop\"" } },
  "then": ["slack"], "else": ["mailSales"] }
```

- **The main sequence** is every step that is not listed in a branch, in list order.
- **Branching steps:**
  - `if` runs the step ids in `then` or `else`;
  - `switch` runs `cases.<value>` or `default`;
  - `forEach` runs `body` once per item;
  - `parallel` runs every list of `branches` at the same time.

  Afterwards, the flow continues after the branching step.
- **Jumps.** `next: "<id>"` jumps to another step of the same branch, or of the main sequence. `next: null` ends the branch.
  - A backward jump makes a loop. The validator warns (`cycle`), and the run ends it with a `filter` or `stop` step, or at the steps-per-run limit.
  - Prefer `forEach` for repeated work.
- **Ending a run.** `stop` ends the run successfully, and `fail` ends it as failed. `filter` stops it quietly, unless its condition holds.
- **Errors.** On an error, a step retries (`retry: { attempts, backoffSeconds }`), then follows `onError`:
  - `stop` (the default, from `settings.onError`);
  - `continue`;
  - `goto:<stepId>`, to a handler step.

**Which outputs a step can read.** A step can read `$steps.<id>` only when that step ran on **every** path to it.

- A step that runs only in the `then` branch is not available after the `if`. Read it inside the branch, or `set` the same variable in both branches and read `$vars.<name>`.
- After a `forEach`, read `$steps.<loop>.results`.
- After a `parallel` step, the steps of every branch are available, but not inside a sibling branch.

## Approvals: waiting for a person

An `approval` step asks people to approve or reject. The step creates a task in [Tasks](../ai-agents.md#tasks) for its assignees. Branch on the result with an `if` step.

The step's fields and output, dry runs, who decides, deciding in the Studio, over HTTP, the CLI and MCP, and an example against the seed are on [Approvals](../approvals.md#automation-approval-steps).

## Waiting for events

A `waitFor` step pauses the run until an event happens:

- a content change, or a document starting to match a condition;
- a form submission, or a submission status change;
- a call of this automation's incoming hook;
- a published release.

It is the step version of a trigger. `event` has the same fields as the trigger of that type, and `filter` picks the event this run waits for.

```json
{ "id": "answered", "type": "waitFor",
  "with": {
    "event": { "type": "submission.status", "form": "contact" },
    "filter": "$event.documentId == $trigger.documentId",
    "timeout": "P2D"
  } }
```

The fields:

- **`event`**: `{ "type": … }`, plus that trigger type's fields. `dataset` defaults to the run's.
  - `content.changed`: `types`, `events`, `perspective`;
  - `content.matches`: `condition`, `types`, `onExit`;
  - `form.submitted`: `form`;
  - `submission.status`: `form`, `to`;
  - `incoming`, `release.published`.
- **`filter`**: a GROQ condition. `$event` is the event, with the fields that `$trigger` has for that trigger type (`$event.documentId`, `$event.document`, `$event.to`, `$event.input`, …). `$trigger`, `$steps` and `$vars` are this run's.
- **`timeout`**: required. At most `P90D`.
- **`onTimeout`**:
  - `continue` (default): go on with `{ event: null, timedOut: true }`;
  - `fail`: the step fails with `wait_timed_out`.

The output is `{ event, timedOut }`. Later steps read the event as `$steps.<id>.event`. While it waits, the run has `waiting: { kind: "event", until }`.

What to know:

- Only events after the step started count, and the first matching event wins.
- Writes of the same automation are ignored, as with `ignoreOwnWrites` on triggers. `ignoreOwnWrites: false` in a `content.changed` event turns that off.
- Events are matched in the commit that causes them, like triggers, so nothing is lost. A project with no waiting steps pays nothing for it.
- `content.matches` fires when a document starts matching in a change made after the step started. With `onExit`, also when it stops.
- `incoming` waits for a `POST` to this automation's hook URL (`/p/<project>/v1/automations/<id>/hooks/<key>`).
  - The key is created when an automation with such a step is enabled, even without an `incoming` trigger.
  - The response says how many waiting runs it resumed: `202 { ok, runId, resumed }`.
- Dry runs do not wait. The step returns `sample.event` (or `sample.events.<stepId>`), or a timeout when the sample has none.

### Example: remind if a lead is not answered (against the seed)

The example **Remind if a lead is not answered** waits two days after a contact form for anyone to change the submission's status. Otherwise it emails sales. In the demo project, its `lead` form is `contact`.

1. Save the definition as `lead-reminder.json`. It is the example of the `separe-automations` skill:

   ```json
   {
     "id": "lead-reminder",
     "title": "Remind about unanswered leads",
     "trigger": { "type": "form.submitted", "form": "contact" },
     "steps": [
       { "id": "answered", "type": "waitFor", "title": "Wait for an answer",
         "with": {
           "event": { "type": "submission.status", "form": "contact" },
           "filter": "$event.documentId == $trigger.documentId",
           "timeout": "P2D"
         } },
       { "id": "unanswered", "type": "if", "title": "Still unanswered?",
         "with": { "condition": { "expr": "$steps.answered.timedOut" } },
         "then": ["remind"] },
       { "id": "remind", "type": "email.send", "title": "Remind sales",
         "with": {
           "to": ["sales@example.com"],
           "subject": { "expr": "\"Unanswered lead: \" + coalesce($trigger.submission.name, $trigger.documentId)" },
           "text": { "expr": "\"Nobody has answered this lead for two days.\\n\\nMessage: \" + coalesce($trigger.submission.message, \"(none)\")" }
         } }
     ]
   }
   ```

2. Dry-run it without `sample.event`. The wait times out, so the reminder email runs (skipped in the dry run).

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/automations/dry-run" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "definition": '"$(cat lead-reminder.json)"',
          "sample": { "documentId": "lead-1", "submission": { "name": "Ada" } } }'
   ```

3. Dry-run it with an answer. No email runs.

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/automations/dry-run" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "definition": '"$(cat lead-reminder.json)"',
          "sample": { "documentId": "lead-1", "submission": { "name": "Ada" },
                      "events": { "answered": { "documentId": "lead-1", "to": "in_progress" } } } }'
   ```

4. Change `sales@example.com` to your address, then save and enable it.

## Parallel work

A `parallel` step runs several branches at the same time. `branches` is a list of branches, each a list of step ids:

```json
{ "id": "fanOut", "type": "parallel", "branches": [["notifySlack"], ["mailSales", "logMail"]] },
{ "id": "notifySlack", "type": "http.request", "with": { "url": { "secret": "SLACK_WEBHOOK_URL" }, "json": { "text": "New lead" } } },
{ "id": "mailSales", "type": "email.send", "with": { "to": ["sales@example.com"], "subject": "New lead" } },
{ "id": "logMail", "type": "set", "with": { "mailed": { "expr": "$steps.mailSales.sent" } } },
{ "id": "done", "type": "transform", "with": { "value": { "expr": "$steps.notifySlack.status" } } }
```

- **The step ends when every branch has ended.** Then the flow continues after it, and the outputs of every branch's steps are available (`$steps.notifySlack` in `done` above).
- **Sibling branches.** Inside a branch, the steps of another branch are not available, because they may not have run yet. Validation reports such a reference as `step_not_run`.
- **No jumps out.** A branch cannot jump out of itself with `next` or `goto` (`bad_jump`). Jump only within the branch.
- **Waits.** A branch that waits (`delay`, `approval`, `waitFor`) waits on its own, while the others go on. The run is `waiting` only when every branch has ended or waits, and it shows the earliest wait.
- **Failures.** `with.failFast` (default `true`) cancels the other branches when one fails, with their open approval tasks. A failed branch fails the step. With `onError: "continue"` or `goto:<step>`, the flow goes on, and the step's output carries `error`.
- **Stopping.** `stop`, or a `filter` that stops, inside a branch ends the whole run successfully, and cancels the other branches.
- **The output** is `{ branches: [{ status, error? }] }` in branch order. The status is `succeeded`, `failed` or `cancelled`.

The branches share the run: its lease, its timeout and the steps-per-run limit. Variables set with `set` in two branches at once keep the last write.

## Concurrency in forEach

`forEach` processes one item at a time by default. `with.concurrency` (1 to 10) runs that many items side by side:

```json
{ "id": "each", "type": "forEach", "with": { "query": "*[_type == \"post\" && !defined(seo.description)][0...50]{_id}", "concurrency": 5 }, "body": ["seo"] },
{ "id": "seo", "type": "ai.action", "with": { "action": "seo", "documentId": { "expr": "$item._id" } } }
```

- `results` stays in item order, whatever order the items finish in.
- Inside an item, `$item`, `$index` and `$steps.<bodyStep>` are that item's.
- An item that waits (a `delay`, an `approval`, a `waitFor`) keeps its slot until it ends.
- A failing item cancels the other items, and fails the `forEach`. Then `onError` applies, like a failure in a sequential loop.
- The body cannot jump out of the loop with `next` or `goto`.

Limits such as the 1,000 steps per run count the whole run, not each item.
