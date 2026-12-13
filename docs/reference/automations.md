---
updated: 2026-12-13
---

# Automation reference

<!-- Generated from src/automations/definition/registry.ts by `node scripts/gen-automation-reference.mjs`. Do not edit by hand. -->

Every trigger type, step type and validation code of [automations](../guides/automations.md), with their fields. The same metadata is served as JSON by `GET /v1/projects/:pid/automations/step-types` and `…/trigger-types`, by the MCP tool `list_automation_step_types`, and as a JSON Schema 2020-12 at `GET /v1/projects/:pid/automations/schema.json`.

In the field lists, **accepts** says what a `with` value may be: `expr` means `{ "expr": "<GROQ-lite>" }` instead of a literal, `secret` means `{ "secret": "NAME" }`, `literal` means the value must be written out.

## Triggers

| Type | Title |
|---|---|
| [`content.changed`](#contentchanged) | Content changed |
| [`content.matches`](#contentmatches) | Content starts matching |
| [`schedule`](#schedule) | Schedule |
| [`date.relative`](#daterelative) | Relative to a date field |
| [`form.submitted`](#formsubmitted) | Form submitted |
| [`submission.status`](#submissionstatus) | Submission status changed |
| [`submission.assigned`](#submissionassigned) | Submission assigned |
| [`release.published`](#releasepublished) | Release published |
| [`asset.uploaded`](#assetuploaded) | Asset uploaded |
| [`schema.changed`](#schemachanged) | Schema changed |
| [`manual`](#manual) | Manual (Studio button) |
| [`incoming`](#incoming) | Incoming webhook |
| [`mcp`](#mcp) | Agent call (MCP) |

### `content.changed`

**Content changed.** Fires when a matching document is created, updated, published, unpublished or deleted (events; default ["published"]). Enqueued in the write transaction, so no change is lost. filter can use delta functions (delta::changedAny(status) && after().status == "approved"). Writes made by this automation are ignored by default (ignoreOwnWrites). Draft updates need perspective "drafts".

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`events`** (array of `"created"` | `"updated"` | `"published"` | `"unpublished"` | `"deleted"`): Events (default ["published"]).
- **`types`** (string[]): Only documents of these types (default: all).
- **`perspective`** (`"published"` | `"drafts"`): published (default) or drafts.
- **`ignoreOwnWrites`** (boolean): Ignore writes made by this automation (default true).

`$trigger` in expressions:

- **`$trigger.type`** (`"content.changed"`): The trigger type.
- **`$trigger.event`** (string): created | updated | published | unpublished | deleted.
- **`$trigger.operation`** (string): create | update | delete.
- **`$trigger.documentId`** (string): Document id (base id).
- **`$trigger.documentType`** (string): Document type.
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.document`** (object | null): The document after the change (null after delete) (the full document, as the run-as credential may read it).
- **`$trigger.before`** (object | null): The document before the change (null when created) (the full document, as the run-as credential may read it).
- **`$trigger.after`** (object | null): The document after the change (the full document, as the run-as credential may read it).
- **`$trigger.transactionId`** (string): Transaction of the change.
- **`$trigger.actor`** (object): Who caused the event.
- **`$trigger.actor.kind`** (string): user | token | …
- **`$trigger.actor.id`** (string): Actor id
- **`$trigger.actor.label`** (string): Display name
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "content.changed",
  "events": [
    "published"
  ],
  "types": [
    "post"
  ],
  "filter": "delta::changedAny(title)"
}
```

### `content.matches`

**Content starts matching.** Fires once when a published document starts matching a GROQ condition (edge-triggered, not on every save), for example "needsTranslation == true" or "stock < 5". Documents already matching when the automation is enabled do not fire. onExit also fires when it stops matching ($trigger.event "exit"); cancelOnExit cancels this automation's waiting runs for the document then.

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`condition`** (string, required): GROQ condition on the document (relative fields: stock < 5). (max 10000 chars)
- **`types`** (string[]): Only documents of these types (default: all).
- **`onExit`** (boolean): Also fire when a document stops matching.
- **`cancelOnExit`** (boolean): Cancel waiting runs for the document when it stops matching.

`$trigger` in expressions:

- **`$trigger.type`** (`"content.matches"`): The trigger type.
- **`$trigger.event`** (`"enter"` | `"exit"`): enter | exit.
- **`$trigger.documentId`** (string): Document id (base id).
- **`$trigger.documentType`** (string): Document type.
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.document`** (object | null): The published document (the full document, as the run-as credential may read it).
- **`$trigger.actor`** (object): Who caused the event.
- **`$trigger.actor.kind`** (string): user | token | …
- **`$trigger.actor.id`** (string): Actor id
- **`$trigger.actor.label`** (string): Display name
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "content.matches",
  "types": [
    "product"
  ],
  "condition": "stock < 5"
}
```

### `schedule`

**Schedule.** Fires on a cron schedule ("0 7 * * 1" = Mondays 07:00) or every N minutes, in a time zone (default UTC). Runs once per tick even with several server processes. Give cron or everyMinutes. Can also be started on request (run_automation).

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`cron`** (string): Five-field cron: minute hour day-of-month month day-of-week. (`^\S+(\s+\S+){4}$`)
- **`everyMinutes`** (integer): Interval in minutes. (1–10080)
- **`timezone`** (string): IANA time zone, e.g. Europe/Bratislava (default UTC).

`$trigger` in expressions:

- **`$trigger.type`** (`"schedule"`): The trigger type.
- **`$trigger.previousAt`** (string | null): The previous tick (null on the first run; a run started on request sees the last tick): "since the last run" is _updatedAt > $trigger.previousAt.
- **`$trigger.cron`** (string | null): The cron expression.
- **`$trigger.everyMinutes`** (integer | null): The interval.
- **`$trigger.timezone`** (string): Time zone.
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "schedule",
  "cron": "0 7 * * 1",
  "timezone": "Europe/Bratislava"
}
```

### `date.relative`

**Relative to a date field.** Fires an offset before or after a date field of matching documents: "1 day after event.date" is { field: "date", offset: "P1D" }; "-PT2H" is two hours before. Recomputed when the document changes.

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`types`** (string[], required): Document types that have the field.
- **`field`** (string, required): Path of a date or datetime field, e.g. "date" or "publishedAt".
- **`offset`** (string (duration), required): ISO 8601 duration; negative means before: "-P1D", "PT2H".
- **`condition`** (string): Only documents matching this GROQ condition. (max 10000 chars)
- **`timezone`** (string): Time zone for date-only fields and calendar offsets (default UTC).

`$trigger` in expressions:

- **`$trigger.type`** (`"date.relative"`): The trigger type.
- **`$trigger.documentId`** (string): Document id (base id).
- **`$trigger.documentType`** (string): Document type.
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.document`** (object | null): The document (the full document, as the run-as credential may read it).
- **`$trigger.field`** (string): The date field.
- **`$trigger.date`** (string | null): Its value.
- **`$trigger.offset`** (string): The offset.
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "date.relative",
  "types": [
    "event"
  ],
  "field": "date",
  "offset": "P1D"
}
```

### `form.submitted`

**Form submitted.** Fires when a form submission arrives (after spam checks). form is the form type (default: every form). The submission document is $trigger.submission; filter on its fields: "$trigger.submission.budget >= 10000".

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`form`** (string): Form type (default: every form).

`$trigger` in expressions:

- **`$trigger.type`** (`"form.submitted"`): The trigger type.
- **`$trigger.form`** (string | null): Form type (same as formType).
- **`$trigger.formType`** (string): Form document type.
- **`$trigger.documentId`** (string): Submission document id.
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.submission`** (object): The submission document: the submitted fields (as stored) plus _id and _type.
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "form.submitted",
  "form": "contact",
  "filter": "$trigger.submission.budget >= 10000"
}
```

### `submission.status`

**Submission status changed.** Fires when a form submission changes status, e.g. to "resolved". to limits it to these new statuses.

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`form`** (string): Form type or name (default: every form).
- **`to`** (string[]): Only these new statuses, e.g. ["resolved"].

`$trigger` in expressions:

- **`$trigger.type`** (`"submission.status"`): The trigger type.
- **`$trigger.form`** (string | null): Form name.
- **`$trigger.formType`** (string): Form document type.
- **`$trigger.documentId`** (string): Submission id.
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.submission`** (object): The submission document.
- **`$trigger.from`** (string | null): Old status.
- **`$trigger.to`** (string): New status.
- **`$trigger.actor`** (object): Who caused the event.
- **`$trigger.actor.kind`** (string): user | token | …
- **`$trigger.actor.id`** (string): Actor id
- **`$trigger.actor.label`** (string): Display name
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "submission.status",
  "to": [
    "resolved"
  ]
}
```

### `submission.assigned`

**Submission assigned.** Fires when a form submission gets an assignee or another one (not when it is unassigned). assignees limits it to these user ids. $trigger.assignee is the new assignee's user id, $trigger.previous the old one (null when it had none).

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`form`** (string): Form type (default: every form).
- **`assignees`** (string[]): Only when one of these users is assigned (user ids).

`$trigger` in expressions:

- **`$trigger.type`** (`"submission.assigned"`): The trigger type.
- **`$trigger.form`** (string | null): Form name.
- **`$trigger.formType`** (string): Form document type.
- **`$trigger.documentId`** (string): Submission id.
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.submission`** (object): The submission document.
- **`$trigger.assignee`** (string): User id of the new assignee.
- **`$trigger.previous`** (string | null): User id of the previous assignee, or null.
- **`$trigger.actor`** (object): Who caused the event.
- **`$trigger.actor.kind`** (string): user | token | …
- **`$trigger.actor.id`** (string): Actor id
- **`$trigger.actor.label`** (string): Display name
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "submission.assigned",
  "form": "contact"
}
```

### `release.published`

**Release published.** Fires when a content release publishes (manually or on schedule). $trigger.release has the release; $trigger.documents the published documents.

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

_No fields._

`$trigger` in expressions:

- **`$trigger.type`** (`"release.published"`): The trigger type.
- **`$trigger.release`** (object)
- **`$trigger.release.id`** (string): Release id.
- **`$trigger.release.title`** (string): Title.
- **`$trigger.release.description`** (string): Description.
- **`$trigger.release.releaseType`** (string): asap | scheduled | undecided.
- **`$trigger.release.publishedAt`** (string): When.
- **`$trigger.documents`** (object[]): The documents the release published.
- **`$trigger.transactionId`** (string): Transaction.
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.actor`** (object): Who caused the event.
- **`$trigger.actor.kind`** (string): user | token | …
- **`$trigger.actor.id`** (string): Actor id
- **`$trigger.actor.label`** (string): Display name
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "release.published"
}
```

### `asset.uploaded`

**Asset uploaded.** Fires when an image or file is uploaded. Typical use: alt text with ai.action (altText).

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

_No fields._

`$trigger` in expressions:

- **`$trigger.type`** (`"asset.uploaded"`): The trigger type.
- **`$trigger.assetId`** (string): Asset id.
- **`$trigger.asset`** (object): The asset document (url, mimeType, size, originalFilename, …).
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.actor`** (object): Who caused the event.
- **`$trigger.actor.kind`** (string): user | token | …
- **`$trigger.actor.id`** (string): Actor id
- **`$trigger.actor.label`** (string): Display name
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "asset.uploaded",
  "filter": "$trigger.asset.mimeType match \"image/*\""
}
```

### `schema.changed`

**Schema changed.** Fires when the project schema is saved (a new schema version).

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

_No fields._

`$trigger` in expressions:

- **`$trigger.type`** (`"schema.changed"`): The trigger type.
- **`$trigger.version`** (integer): New schema version.
- **`$trigger.changes`** (object[]): What changed.
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "schema.changed"
}
```

### `manual`

**Manual (Studio button).** Run from the Studio: a button on a document, on a selection of documents, or on the automation page (on). input is a JSON Schema of extra fields the user fills in. Scripts and agents start it with POST …/run or run_automation (up to 100 documents).

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`on`** (array of `"document"` | `"selection"` | `"automation"`): Where the Studio offers the button (default ["automation"]).
- **`types`** (string[]): Document buttons only on these types.
- **`input`** (object): JSON Schema (type object) of the input; runs are refused (invalid_input) when the input does not match.

`$trigger` in expressions:

- **`$trigger.type`** (`"manual"`): The trigger type.
- **`$trigger.input`** (any): The input the user gave.
- **`$trigger.documentId`** (string | null): The (first) document.
- **`$trigger.document`** (object | null): The (first) document (the full document, as the run-as credential may read it).
- **`$trigger.documentIds`** (string[]): The documents.
- **`$trigger.documents`** (any[]): The documents.
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.actor`** (object): Who caused the event.
- **`$trigger.actor.kind`** (string): user | token | …
- **`$trigger.actor.id`** (string): Actor id
- **`$trigger.actor.label`** (string): Display name
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "manual",
  "on": [
    "document"
  ],
  "types": [
    "post"
  ],
  "input": {
    "type": "object",
    "properties": {
      "note": {
        "type": "string"
      }
    }
  }
}
```

### `incoming`

**Incoming webhook.** Fires on POST /p/<project>/v1/automations/<id>/hooks/<key> (n8n, Zapier, Make, an ERP). The server creates the secret key when the automation is enabled (the Studio shows the hook URL with the key once); the JSON body (at most 64 KB) is $trigger.input. Wrong keys, unknown or disabled automations all get the same 404. A lost or leaked key: **New key** in the trigger panel, `POST …/automations/<id>/hook-key` or `rotate_automation_hook_key` gives the URL a new key, and the old URL stops working. signature also requires the sender's HMAC-SHA256 signature (Shopify, GitHub, Stripe, Standard Webhooks, Separe or your own header) with a signing secret: enabling creates one when none is set (shown once), and `POST …/automations/<id>/hook-secret` (or `rotate_automation_hook_key { signingSecret: true }`) sets the sender's or a new one. Missing, wrong or expired signatures get 401 hook_signature_missing, hook_signature_invalid or hook_signature_expired; a repeated signature never starts a second run (200 { duplicate: true }).

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`input`** (object): JSON Schema (type object) of the input; runs are refused (invalid_input) when the input does not match.
- **`signature`** (object): Require the sender's HMAC-SHA256 signature of the raw body with the automation's signing secret (set or generated with POST …/automations/<id>/hook-secret; shown once). Wrong, missing or old signatures get 401.

`$trigger` in expressions:

- **`$trigger.type`** (`"incoming"`): The trigger type.
- **`$trigger.input`** (any): The request body (JSON).
- **`$trigger.body`** (any): Same as input.
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "incoming",
  "signature": {
    "scheme": "shopify"
  },
  "input": {
    "type": "object",
    "required": [
      "id"
    ],
    "properties": {
      "id": {
        "type": "integer"
      }
    }
  }
}
```

### `mcp`

**Agent call (MCP).** Exposes the automation to agents: run_automation with { id, input }; input is validated against the input schema. description tells agents when to use it.

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`input`** (object): JSON Schema (type object) of the input; runs are refused (invalid_input) when the input does not match.
- **`description`** (string): What the automation does, for agents. (max 1000 chars)

`$trigger` in expressions:

- **`$trigger.type`** (`"mcp"`): The trigger type.
- **`$trigger.input`** (any): The input the agent passed.
- **`$trigger.documentId`** (string | null)
- **`$trigger.document`** (object | null): The document, when documentId was passed (the full document, as the run-as credential may read it).
- **`$trigger.documentIds`** (string[]): The documents.
- **`$trigger.documents`** (any[])
- **`$trigger.dataset`** (string): Dataset.
- **`$trigger.actor`** (object): Who caused the event.
- **`$trigger.actor.kind`** (string): user | token | …
- **`$trigger.actor.id`** (string): Actor id
- **`$trigger.actor.label`** (string): Display name
- **`$trigger.at`** (string (date-time)): When the event happened (the fire time).

Example:

```json
{
  "type": "mcp",
  "description": "Send the weekly digest now",
  "input": {
    "type": "object",
    "properties": {}
  }
}
```

## Steps

Fields every step has: `id` (unique, `^[a-zA-Z][a-zA-Z0-9_]{0,63}$`), `type`, `title`, `with`, `next` (a later step id, or null to end the branch), `retry` (`{ attempts: 0–10, backoffSeconds: 1–3600 }`), `timeoutSeconds` (1–600, default 60), `onError` (`stop`, `continue` or `goto:<stepId>`) and `disabled`.

| Type | Group | Side effect | Dry run |
|---|---|---|---|
| [`if`](#if) | logic | none | run |
| [`switch`](#switch) | logic | none | run |
| [`forEach`](#foreach) | logic | none | run |
| [`parallel`](#parallel) | logic | none | run |
| [`set`](#set) | logic | none | run |
| [`transform`](#transform) | logic | none | run |
| [`filter`](#filter) | logic | none | run |
| [`delay`](#delay) | logic | none | run |
| [`waitFor`](#waitfor) | logic | none | simulate |
| [`stop`](#stop) | logic | none | run |
| [`fail`](#fail) | logic | none | run |
| [`query`](#query) | content | none | run |
| [`content.create`](#contentcreate) | content | content | simulate |
| [`content.patch`](#contentpatch) | content | content | simulate |
| [`content.upsert`](#contentupsert) | content | content | simulate |
| [`content.publish`](#contentpublish) | content | content | simulate |
| [`content.unpublish`](#contentunpublish) | content | content | simulate |
| [`content.delete`](#contentdelete) | content | content | simulate |
| [`content.duplicate`](#contentduplicate) | content | content | simulate |
| [`content.from_template`](#contentfrom_template) | content | content | simulate |
| [`release.add`](#releaseadd) | content | content | simulate |
| [`schedule.document`](#scheduledocument) | content | content | simulate |
| [`cache.revalidate`](#cacherevalidate) | content | content | simulate |
| [`ai.action`](#aiaction) | ai | content | skip |
| [`ai.saved_action`](#aisaved_action) | ai | content | skip |
| [`ai.classify`](#aiclassify) | ai | external | skip |
| [`ai.agent`](#aiagent) | ai | content | skip |
| [`ai.extract`](#aiextract) | ai | external | skip |
| [`approval`](#approval) | people | none | simulate |
| [`submission.update`](#submissionupdate) | people | content | simulate |
| [`http.request`](#httprequest) | outbound | external | skip |
| [`webhook.send`](#webhooksend) | outbound | external | skip |
| [`email.send`](#emailsend) | outbound | external | skip |

Plugins can add their own steps, named `plugin:<plugin>/<step>` (for example `plugin:shopify/create-order`). They exist only in projects where the plugin is enabled, are listed by `list_automation_step_types` and in the canvas palette, and have the same fields as built-in steps; see [Plugin API](plugin-api/routes-and-tools.md#automation-steps).

### Logic

#### `if`

**If / else.** Branch on a condition. `then` and `else` are lists of step ids that run as a branch; afterwards the flow continues after the `if` step. Output: { result, branch, explain } (explain: the checks of the condition and the values they read). Example: { "id": "big", "type": "if", "with": { "condition": { "expr": "$trigger.submission.budget >= 10000" } }, "then": ["notify"], "else": ["log"] }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing · branches: `then`, `else`

`with`:

- **`condition`** (boolean | string, required, accepts expr, GROQ text): The condition; truthy runs then. Usually { "expr": "<GROQ>" }; a plain string is evaluated as GROQ too.

Output (`$steps.<id>`): 

- **`result`** (boolean, required): The evaluated condition.
- **`branch`** (`"then"` | `"else"`, required): then or else.
- **`explain`** (object): Why the condition matched or not: { expr, result, checks: [{ expr, result, values: [{ expr, value }] }] }. Each check is a part of the condition between && and ||; values are what it read (long values are shortened).

Example:

```json
{
  "id": "example",
  "type": "if",
  "with": {
    "condition": {
      "expr": "$trigger.submission.budget >= 10000"
    }
  }
}
```

#### `switch`

**Switch.** Pick one branch by value: `with.value` (usually an expression) is turned into text and compared with the keys of `cases` (each a list of step ids); `default` runs when no key matches. Output: { value, case } (case is the matching key or null; then cases lists the keys the value was compared with). Example: { "type": "switch", "with": { "value": { "expr": "$steps.classify.label" } }, "cases": { "eshop": ["slack"], "website": ["mail"] }, "default": ["log"] }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing · branches: `cases`, `default`

`with`:

- **`value`** (any, required, accepts expr): Value to compare with the case keys (as text; null becomes "null").

Output (`$steps.<id>`): 

- **`value`** (any, required): The evaluated value.
- **`case`** (string | null, required): The matching case key, or null when default ran.
- **`cases`** (string[]): When no case matched: the keys the value was compared with.

Example:

```json
{
  "id": "example",
  "type": "switch",
  "with": {
    "value": {
      "expr": "$steps.classify.label"
    }
  }
}
```

#### `forEach`

**For each.** Run the `body` steps once per item, one item at a time, or `with.concurrency` (2-10) items at a time. Give `with.items` (an array, or an expression returning one) or `with.query` (GROQ over published content, with `params`). Inside the body, `$item` is the current item, `$index` its position and `$steps.<bodyStep>` the output of this iteration. Output after the loop: { count, results } where results[i] maps body step ids to their outputs (in item order, also with concurrency). With concurrency, items run side by side: a body step that waits (delay, approval, waitFor) holds its slot, and a failing item cancels the others. At most 1000 items; more fail the step with foreach_too_large, so slice the list.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing · branches: `body`

`with`:

- **`items`** (any[], accepts expr): The items: an array, or an expression returning one.
- **`query`** (string, accepts GROQ text): GROQ query returning the items (instead of items); published perspective. (max 10000 chars)
- **`params`** (object, accepts expr): Query parameters (with query).
- **`concurrency`** (integer, accepts expr): Items processed at the same time, 1-10 (default 1: one after another). (1–10)

Output (`$steps.<id>`): 

- **`count`** (integer, required): Number of items processed.
- **`results`** (object[], required): One entry per item.

Example:

```json
{
  "id": "example",
  "type": "forEach",
  "with": {
    "query": "*[_type == \"product\" && stock < $min][0...50]{_id, title, stock}",
    "params": {
      "min": 5
    }
  }
}
```

#### `parallel`

**Parallel.** Run several branches at the same time: `branches` is a list of branches, each a list of step ids (like then/else). The step ends when every branch has ended; afterwards the flow continues after it, and the outputs of the branch steps ($steps.<id>) are available to the steps after the parallel step. Inside a branch, do not read the steps of another branch (they may not have run yet). A branch that waits (delay, approval, waitFor) waits on its own while the others go on. failFast (default true) cancels the other branches when one fails; a failed branch fails the step unless onError says otherwise. Output: { branches: [{ status, error? }] } in branch order (status succeeded, failed or cancelled). Example: { "id": "fanOut", "type": "parallel", "branches": [["notifySlack"], ["mailSales", "logMail"]] }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing · branches: `branches`

`with`:

- **`failFast`** (boolean, accepts literal): Cancel the other branches when one fails (default true).

Output (`$steps.<id>`): 

- **`branches`** (object[], required): One entry per branch, in order.
- **`error`** (object): With onError continue or goto: the error of the failed branch.

Example:

```json
{
  "id": "example",
  "type": "parallel",
  "with": {
    "failFast": true
  }
}
```

#### `set`

**Set variables.** Set run variables: every key of `with` becomes `$vars.<key>` for the following steps (and this step's output). Use it to compute a value once, or to set the same variable in both branches of an if. Example: { "type": "set", "with": { "isVip": { "expr": "$trigger.submission.budget > 50000" } } }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

_No fields._

Output (`$steps.<id>`): The variables that were set, by name.

Example:

```json
{
  "id": "example",
  "type": "set",
  "with": {
    "isVip": {
      "expr": "$trigger.submission.budget > 50000"
    }
  }
}
```

#### `transform`

**Transform.** Compute a value: `with.value` (usually an expression), or `with.projection` (GROQ evaluated with @ bound to `with.input`). The output is the value itself, so later steps read `$steps.<id>` or `$steps.<id>.field`. Example: { "type": "transform", "with": { "value": { "expr": "{ \"name\": $trigger.submission.name, \"email\": lower($trigger.submission.email) }" } } }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`value`** (any, accepts expr): The value, usually { "expr": "<GROQ>" }.
- **`input`** (any, accepts expr): Input of the projection (@).
- **`projection`** (string, accepts GROQ text): GROQ evaluated with @ = input, e.g. "{name, \"slug\": slug.current}". (max 10000 chars)

Output (`$steps.<id>`): The computed value.

Example:

```json
{
  "id": "example",
  "type": "transform",
  "with": {
    "value": {
      "expr": "{ \"name\": $trigger.submission.name, \"email\": lower($trigger.submission.email) }"
    }
  }
}
```

#### `filter`

**Continue only if.** End the run quietly (successfully) unless the condition is true. Use it for conditions that need data from earlier steps; conditions on the event itself belong in trigger.filter. Output: { passed, explain } (explain: the checks of the condition and the values they read).

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`condition`** (boolean | string, required, accepts expr, GROQ text): Continue when true. Usually { "expr": "<GROQ>" }; a plain string is evaluated as GROQ too.

Output (`$steps.<id>`): 

- **`passed`** (boolean, required): Whether the run continued.
- **`explain`** (object): Why the condition matched or not: { expr, result, checks: [{ expr, result, values: [{ expr, value }] }] }. Each check is a part of the condition between && and ||; values are what it read (long values are shortened).

Example:

```json
{
  "id": "example",
  "type": "filter",
  "with": {
    "condition": {
      "expr": "count($steps.recent.result) > 0"
    }
  }
}
```

#### `delay`

**Delay.** Wait durably (the run survives restarts and continues afterwards): `until` (a date-time), `duration` (ISO 8601: "PT2H", "P1D"), or seconds/minutes/hours/days (added up). At most one year. Dry runs do not wait. Output: { until }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`until`** (string (date-time), accepts expr): Continue at this date-time (ISO 8601). In the past: continue at once.
- **`duration`** (string (duration), accepts expr): ISO 8601 duration, e.g. PT15M, PT2H, P1D.
- **`seconds`** (number, accepts expr): Seconds. (0–)
- **`minutes`** (number, accepts expr): Minutes. (0–)
- **`hours`** (number, accepts expr): Hours. (0–)
- **`days`** (number, accepts expr): Days. (0–)

Output (`$steps.<id>`): 

- **`until`** (string (date-time), required): When the run continued (or would continue, in a dry run).

Example:

```json
{
  "id": "example",
  "type": "delay",
  "with": {
    "duration": "P1D"
  }
}
```

#### `waitFor`

**Wait for an event.** Wait durably until an event happens, then continue: a content change, a document starting to match a condition, a form submission, a submission status change, a call of this automation's incoming hook or a published release. `event` is shaped like the trigger of that type (same fields, e.g. { "type": "content.changed", "types": ["post"], "events": ["published"] }); `filter` is a GROQ condition where $event is the event (the fields $trigger has for that trigger type) and $trigger, $steps and $vars are this run's, e.g. "$event.documentId == $trigger.documentId". Only events after the step started count; the first match wins. timeout (required, at most P90D): onTimeout "continue" (default) goes on with { event: null, timedOut: true }, "fail" fails the step with wait_timed_out. Writes of this automation are ignored like ignoreOwnWrites. Dry runs do not wait: they return sample.event (or sample.events.<stepId>), or a timeout when the sample has none. Output: { event, timedOut }.

- Side effect: **none** · dry run: simulated: validated, not written · needs: nothing

`with`:

- **`event`** (object, required, accepts expr): The event, shaped like a trigger of that type (its fields; dataset defaults to the run's).
- **`filter`** (string, accepts GROQ text): GROQ condition on the event: $event is the event, $trigger, $steps and $vars are this run's. Example: "$event.documentId == $trigger.documentId". (max 10000 chars)
- **`timeout`** (string (duration), required, accepts expr): How long to wait at most (ISO 8601, at most P90D), e.g. P3D.
- **`onTimeout`** (`"continue"` | `"fail"`, accepts literal): continue (default): go on with timedOut true; fail: the step fails with wait_timed_out.

Output (`$steps.<id>`): 

- **`event`** (object | null, required): The matching event ($trigger shape of its type), or null after a timeout.
- **`timedOut`** (boolean, required): True when the timeout ended the wait.
- **`dryRun`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "waitFor",
  "with": {
    "event": {
      "type": "submission.status",
      "form": "contact"
    },
    "filter": "$event.documentId == $trigger.documentId",
    "timeout": "P2D"
  }
}
```

#### `stop`

**Stop.** End the run successfully here (later steps do not run). Optional reason for the run log.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`reason`** (string, accepts expr): Why the run stopped (shown in the run log). (max 500 chars)

Output (`$steps.<id>`): 

- **`reason`** (string | null)

Example:

```json
{
  "id": "example",
  "type": "stop",
  "with": {
    "reason": "Nothing to do"
  }
}
```

#### `fail`

**Fail.** End the run as failed with a message (and an optional snake_case code, default automation_failed). Retries and failure alerts treat it like any failure.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`message`** (string, required, accepts expr): Error message. (max 1000 chars)
- **`code`** (string, accepts expr): Error code, snake_case. (`^[a-z][a-z0-9_]{0,63}$`)

Output (`$steps.<id>`): 

_No fields._

Example:

```json
{
  "id": "example",
  "type": "fail",
  "with": {
    "message": "The lead has no email address",
    "code": "missing_email"
  }
}
```

### Content

#### `query`

**Query (GROQ).** Run a GROQ-lite query against the trigger's dataset with the run-as permissions (read scopes apply). Pass values with `params` (each may be an expression); in the query they are $name. Output: { result }. Example: { "type": "query", "with": { "query": "*[_type == \"product\" && stock < $min]{_id, title, stock}", "params": { "min": 5 } } }.

- Side effect: **none** · dry run: runs (no side effects) · needs: `content:read`

`with`:

- **`query`** (string, required, accepts GROQ text): GROQ-lite query text (literal; use params for values). (max 10000 chars)
- **`params`** (object, accepts expr): Query parameters: name → value or expression.
- **`perspective`** (`"published"` | `"drafts"` | `"raw"`, accepts literal): published (default), drafts or raw.

Output (`$steps.<id>`): 

- **`result`** (any, required): The query result.

Example:

```json
{
  "id": "example",
  "type": "query",
  "with": {
    "query": "*[_type == \"product\" && stock < $min]{_id, title, stock}",
    "params": {
      "min": 5
    }
  }
}
```

#### `content.create`

**Create document.** Create a draft document (publish: true also publishes it and needs content:publish). `document` holds the fields (no _id/_type), usually an expression object; input is normalized like the API (Markdown for Portable Text, plain ids for references). The id is stable per run step, so a retry does not create a second document. Output: { id, transactionId, published }. Example: { "type": "content.create", "with": { "type": "lead", "document": { "expr": "{ \"name\": $trigger.submission.name, \"email\": $trigger.submission.email }" }, "publish": true } }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`type`** (string, required, accepts literal): Document type.
- **`document`** (object, required, accepts expr): Field values of the new document.
- **`id`** (string, accepts expr): Document id (default: generated, stable per run step). (max 200 chars)
- **`publish`** (boolean, accepts expr): Publish right away (needs content:publish). Default false.

Output (`$steps.<id>`): 

- **`id`** (string, required): Document id (without drafts.).
- **`transactionId`** (string | null): Transaction of the write (null in dry runs).
- **`published`** (boolean, required): Whether it was published.
- **`dryRun`** (boolean): True in dry runs.
- **`validation`** (any[]): Dry runs: validation of the simulated write.
- **`document`** (object): Dry runs: the document as it would be written.
- **`replayed`** (boolean): True when a retried attempt found its write already done.

Example:

```json
{
  "id": "example",
  "type": "content.create",
  "with": {
    "type": "lead",
    "document": {
      "expr": "{ \"name\": $trigger.submission.name, \"email\": $trigger.submission.email }"
    },
    "publish": true
  }
}
```

#### `content.patch`

**Patch document.** Change fields of a document's draft (created from the published version when needed): set, unset, setIfMissing, inc, dec and append (path → items to add to an array). publish: true publishes the result (needs content:publish). Paths look like "title", "seo.description", "tags". Output: { id, transactionId, published }. Example: { "type": "content.patch", "with": { "id": { "expr": "$trigger.documentId" }, "set": { "needsTranslation": false } } }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`id`** (string, required, accepts expr): Document id (base id, without "drafts."). (max 200 chars)
- **`set`** (object, accepts expr): Path → value.
- **`unset`** (string[], accepts expr): Paths to remove.
- **`setIfMissing`** (object, accepts expr): Path → value, only when empty.
- **`inc`** (object, accepts expr): Path → number to add.
- **`dec`** (object, accepts expr): Path → number to subtract.
- **`append`** (object, accepts expr): Path → array of items to append.
- **`publish`** (boolean, accepts expr): Publish after patching (needs content:publish). Default false.

Output (`$steps.<id>`): 

- **`id`** (string, required): Document id (without drafts.).
- **`transactionId`** (string | null): Transaction of the write (null in dry runs).
- **`published`** (boolean, required): Whether it was published.
- **`dryRun`** (boolean): True in dry runs.
- **`validation`** (any[]): Dry runs: validation of the simulated write.
- **`document`** (object): Dry runs: the document as it would be written.
- **`replayed`** (boolean): True when a retried attempt found its write already done.

Example:

```json
{
  "id": "example",
  "type": "content.patch",
  "with": {
    "id": {
      "expr": "$trigger.documentId"
    },
    "set": {
      "needsTranslation": false
    }
  }
}
```

#### `content.upsert`

**Create or update by a unique field.** Create a document, or update the one whose matchBy field has the same value (e.g. a contact by email), so a run never creates a duplicate. The match field needs "validation": { "unique": true } in the schema (slugs are unique by default). `document` holds the fields (set on the match's draft, or the new document's); publish: true also publishes it (needs content:publish). A new document's id is stable per run step, so a retry does not create a second one. Output: { id, transactionId, created, published }. Example: { "type": "content.upsert", "with": { "type": "contact", "matchBy": "email", "document": { "expr": "{ \"email\": $trigger.submission.email, \"name\": $trigger.submission.name }" } } }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`type`** (string, required, accepts literal): Document type.
- **`matchBy`** (string, required, accepts literal): The unique field to match by, e.g. "email".
- **`document`** (object, required, accepts expr): Field values; must include the matchBy field.
- **`publish`** (boolean, accepts expr): Publish the document (needs content:publish). Default false.

Output (`$steps.<id>`): 

- **`id`** (string, required): Document id (without drafts.).
- **`transactionId`** (string | null): Transaction of the write (null in dry runs).
- **`created`** (boolean, required): True when a new document was created, false when one was updated.
- **`published`** (boolean, required): Whether it was published.
- **`dryRun`** (boolean): True in dry runs.
- **`validation`** (any[]): Dry runs: validation of the simulated write.
- **`document`** (object): Dry runs: the document as it would be written.
- **`replayed`** (boolean): True when a retried attempt found its write already done.

Example:

```json
{
  "id": "example",
  "type": "content.upsert",
  "with": {
    "type": "contact",
    "matchBy": "email",
    "document": {
      "expr": "{ \"email\": $trigger.submission.email, \"name\": $trigger.submission.name }"
    }
  }
}
```

#### `content.publish`

**Publish document.** Publish a document's draft (validated with publish rules; an invalid draft fails the step, and so does one whose embargo time is still ahead, with the code embargoed). Output: { id, transactionId, published }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts expr): Document id (base id, without "drafts."). (max 200 chars)

Output (`$steps.<id>`): 

- **`id`** (string, required): Document id (without drafts.).
- **`transactionId`** (string | null): Transaction of the write (null in dry runs).
- **`published`** (boolean): True.
- **`dryRun`** (boolean): True in dry runs.
- **`validation`** (any[]): Dry runs: validation of the simulated write.
- **`document`** (object): Dry runs: the document as it would be written.
- **`replayed`** (boolean): True when a retried attempt found its write already done.

Example:

```json
{
  "id": "example",
  "type": "content.publish",
  "with": {
    "id": {
      "expr": "$trigger.documentId"
    }
  }
}
```

#### `content.unpublish`

**Unpublish document.** Take a document offline (its content stays as a draft). Output: { id, transactionId, published: false }. Typical use: one day after event.date (trigger date.relative).

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts expr): Document id (base id, without "drafts."). (max 200 chars)

Output (`$steps.<id>`): 

- **`id`** (string, required): Document id (without drafts.).
- **`transactionId`** (string | null): Transaction of the write (null in dry runs).
- **`published`** (boolean): False.
- **`dryRun`** (boolean): True in dry runs.
- **`validation`** (any[]): Dry runs: validation of the simulated write.
- **`document`** (object): Dry runs: the document as it would be written.
- **`replayed`** (boolean): True when a retried attempt found its write already done.

Example:

```json
{
  "id": "example",
  "type": "content.unpublish",
  "with": {
    "id": {
      "expr": "$trigger.documentId"
    }
  }
}
```

#### `content.delete`

**Delete document.** Delete a document (draft and published). Refuses while published documents reference it, unless force is true. Output: { id, transactionId, deleted }. Destructive: enabling an automation with this step from an agent credential may need a person's approval.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts expr): Document id (base id, without "drafts."). (max 200 chars)
- **`force`** (boolean, accepts expr): Delete even when other documents reference it.

Output (`$steps.<id>`): 

- **`id`** (string, required): Document id (without drafts.).
- **`transactionId`** (string | null): Transaction of the write (null in dry runs).
- **`deleted`** (boolean): True.
- **`dryRun`** (boolean): True in dry runs.
- **`validation`** (any[]): Dry runs: validation of the simulated write.
- **`document`** (object): Dry runs: the document as it would be written.
- **`replayed`** (boolean): True when a retried attempt found its write already done.

Example:

```json
{
  "id": "example",
  "type": "content.delete",
  "with": {
    "id": {
      "expr": "$trigger.documentId"
    }
  }
}
```

#### `content.duplicate`

**Duplicate document.** Copy a document into a new draft; `attributes` replace fields of the copy (slugs get a unique -copy suffix). Output: { id, transactionId, source }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`id`** (string, required, accepts expr): Source document id. (max 200 chars)
- **`newId`** (string, accepts expr): Id of the copy (default: generated, stable per run step). (max 200 chars)
- **`attributes`** (object, accepts expr): Field values that replace the copied ones.

Output (`$steps.<id>`): 

- **`id`** (string, required): Document id (without drafts.).
- **`transactionId`** (string | null): Transaction of the write (null in dry runs).
- **`source`** (string, required): Copied document id.
- **`dryRun`** (boolean): True in dry runs.
- **`validation`** (any[]): Dry runs: validation of the simulated write.
- **`document`** (object): Dry runs: the document as it would be written.
- **`replayed`** (boolean): True when a retried attempt found its write already done.

Example:

```json
{
  "id": "example",
  "type": "content.duplicate",
  "with": {
    "id": {
      "expr": "$trigger.documentId"
    },
    "attributes": {
      "title": {
        "expr": "$trigger.document.title + \" (copy)\""
      }
    }
  }
}
```

#### `content.from_template`

**Create from template.** Create a new draft from a page template (with its child pages, for page trees): its values and body, with "@today", "@now" and "$parent" resolved ("@me" is empty: an automation is nobody). `attributes` are set on the new page (its title, say); `parent` is the page it goes under. With the schedule trigger this repeats a template, e.g. weekly meeting notes every Monday. publish: true also publishes it (needs content:publish). The id is stable per run step, so a retry does not create a second page. Output: { id, transactionId, template, published }. Example: { "type": "content.from_template", "with": { "template": "tpl-weekly-report", "attributes": { "title": "Weekly report" } } }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`template`** (string, required, accepts expr): The template's id (list_templates). (max 200 chars)
- **`parent`** (string, accepts expr): The page it is created under (page trees; "$parent" in the template). (max 200 chars)
- **`attributes`** (object, accepts expr): Field values set on the new page.
- **`id`** (string, accepts expr): Id of the new page (default: generated, stable per run step). (max 200 chars)
- **`publish`** (boolean, accepts expr): Publish it (needs content:publish). Default false.

Output (`$steps.<id>`): 

- **`id`** (string, required): Document id (without drafts.).
- **`transactionId`** (string | null): Transaction of the write (null in dry runs).
- **`template`** (string, required): The template it was created from.
- **`published`** (boolean, required): Whether it was published.
- **`dryRun`** (boolean): True in dry runs.
- **`validation`** (any[]): Dry runs: validation of the simulated write.
- **`document`** (object): Dry runs: the document as it would be written.
- **`replayed`** (boolean): True when a retried attempt found its write already done.

Example:

```json
{
  "id": "example",
  "type": "content.from_template",
  "with": {
    "template": "tpl-weekly-report",
    "attributes": {
      "title": "Weekly report"
    }
  }
}
```

#### `release.add`

**Add to release.** Put a version of a document into an active release (the draft and published documents are not touched). Without document/patch the version starts from the draft (from: "published" starts from the published document). action "unpublish" takes the document offline when the release publishes. Output: { release, documentId, rev, created }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`release`** (string, required, accepts expr): Release id.
- **`id`** (string, required, accepts expr): Document id (base id, without "drafts."). (max 200 chars)
- **`action`** (`"upsert"` | `"unpublish"`, accepts expr): upsert (default) or unpublish.
- **`document`** (object, accepts expr): Full content of the version.
- **`patch`** (object, accepts expr): Patch of the version: { set, unset, setIfMissing, inc, dec, insert }.
- **`from`** (`"draft"` | `"published"`, accepts expr): Start a new version from the draft (default) or the published document.
- **`type`** (string, accepts expr): Type of a document that does not exist yet.

Output (`$steps.<id>`): 

- **`release`** (string, required): Release id.
- **`documentId`** (string, required): Document id.
- **`rev`** (string): Revision of the version.
- **`created`** (boolean): True when the version was added (not changed).

Example:

```json
{
  "id": "example",
  "type": "release.add",
  "with": {
    "release": "spring-campaign",
    "id": {
      "expr": "$trigger.documentId"
    }
  }
}
```

#### `schedule.document`

**Schedule publish/unpublish.** Publish (the draft as it is then) or unpublish one document at a set time, without a release. A retry does not schedule twice. Output: { scheduleId, runAt }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts expr): Document id (base id, without "drafts."). (max 200 chars)
- **`action`** (`"publish"` | `"unpublish"`, accepts expr): publish (default) or unpublish.
- **`at`** (string (date-time), required, accepts expr): When (ISO 8601 with an offset).
- **`timezone`** (string, accepts expr): IANA time zone the time was picked in (display only).

Output (`$steps.<id>`): 

- **`scheduleId`** (string | null): Schedule id (null in dry runs).
- **`runAt`** (string, required): When it runs.

Example:

```json
{
  "id": "example",
  "type": "schedule.document",
  "with": {
    "id": {
      "expr": "$trigger.documentId"
    },
    "action": "unpublish",
    "at": {
      "expr": "$trigger.document.endsAt"
    }
  }
}
```

#### `cache.revalidate`

**Revalidate caches.** Drop the cached query results of the dataset and, with purgeCdn, purge the configured CDN. Usually not needed (publishing revalidates on its own); use it after changes outside Separe. Output: { dropped, purged }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`purgeCdn`** (boolean, accepts expr): Also purge the CDN (when one is configured).

Output (`$steps.<id>`): 

- **`dropped`** (integer, required): Cached results dropped.
- **`purged`** (any[]): What the CDN purged.

Example:

```json
{
  "id": "example",
  "type": "cache.revalidate",
  "with": {
    "purgeCdn": true
  }
}
```

### AI

#### `ai.action`

**AI action.** Run one of the agent actions on a document (generate, transform, translate, altText, summarize, seo; the same as POST /agent/action) and write the result into drafts. altText describes an image: documentId and path name an image field (its own alt field is written in the draft; without one the alt text goes on the asset, which every image field with an empty alt inherits), or assetId alone writes the asset's alt text (on asset.uploaded: { "assetId": { "expr": "$trigger.assetId" } }). An image that already has alt text is skipped without a model call (skipped: "has_alt_text") unless overwrite: true. Asset alt text needs assets:write; private files (form uploads) are never sent to a model. translate checks the result against the glossary like translation jobs: glossaryCheck "warn" (default) writes the draft and reports glossary { passed, issues } (route a failed check to a person with an approval step), "fail" writes nothing and fails with glossary_violation, "off" skips it. Needs an LLM provider on the server. Mocked in dry runs (no model call, nothing written), with estimate { model, inputTokens, outputTokens, usd, maxUsd, priced } from the model's price. Output: { documentId, changes, asset, glossary, transactionId, model, usage }.

- Side effect: **content** · dry run: skipped: mocked output, nothing sent · needs: `content:write`

`with`:

- **`action`** (`"generate"` | `"transform"` | `"translate"` | `"altText"` | `"summarize"` | `"seo"`, required, accepts literal): Which action.
- **`documentId`** (string, accepts expr): Document to work on (generate: optional; creates a new draft of `type`). (max 200 chars)
- **`type`** (string, accepts expr): generate: type of the new draft.
- **`instruction`** (string, accepts expr): What to do, in words. (max 4000 chars)
- **`paths`** (string[], accepts expr): Field paths to write, e.g. ["title", "seo.description"].
- **`locale`** (string, accepts expr): Locale of localized fields (altText: the language of the alt text).
- **`from`** (string, accepts expr): translate: source locale.
- **`to`** (string[], accepts expr): translate: target locales.
- **`maxLength`** (integer, accepts expr): summarize: maximum length in characters. (1–)
- **`path`** (string, accepts expr): altText: the image field of documentId, e.g. "mainImage" or "gallery[0]". (max 200 chars)
- **`assetId`** (string, accepts expr): altText: an image asset (image-…) to describe instead of a field. (max 200 chars)
- **`overwrite`** (boolean, accepts expr): altText: replace alt text that exists (default false: skip the image).
- **`glossaryCheck`** (`"warn"` | `"fail"` | `"off"`, accepts literal): translate: warn (default), fail or off.

Output (`$steps.<id>`): 

- **`documentId`** (string | null)
- **`changes`** (object[], required)
- **`transactionId`** (string | null)
- **`model`** (string): Model.
- **`usage`** (object): Token usage.
- **`mocked`** (boolean): True in dry runs.
- **`asset`** (object): altText: the alt text written on the asset.
- **`glossary`** (object): translate: the glossary check.
- **`skipped`** (string): has_alt_text: the image had alt text (nothing was called or written).
- **`estimate`** (object): Dry runs: the estimated cost { model, inputTokens, outputTokens, usd, maxUsd, priced, basis }.

Example:

```json
{
  "id": "example",
  "type": "ai.action",
  "with": {
    "action": "translate",
    "documentId": {
      "expr": "$trigger.documentId"
    },
    "from": "en",
    "to": [
      "de",
      "fr"
    ]
  }
}
```

#### `ai.saved_action`

**Run a saved AI action.** Run a saved AI action (the ✨ menus of the editor; GET /v1/projects/:pid/ai/actions, MCP list_ai_actions) on a document and write the result into its draft; write: false only proposes. Use it after a trigger on a document, e.g. write the excerpt when a post is created. Needs an LLM. Mocked in dry runs (no model call, nothing written). Output: { documentId, savedAction, written, changes, transactionId, model, usage }.

- Side effect: **content** · dry run: skipped: mocked output, nothing sent · needs: `content:write`

`with`:

- **`actionId`** (string, required, accepts expr): The saved action id (act_…).
- **`documentId`** (string, required, accepts expr): The document to work on. (max 200 chars)
- **`locale`** (string, accepts expr): The language to write (default: the document's).
- **`input`** (string, accepts expr): Text for a saved action with {{input}}. (max 2000 chars)
- **`write`** (boolean, accepts expr): false: only return the proposed change (default true).

Output (`$steps.<id>`): 

- **`documentId`** (string | null)
- **`savedAction`** (object): { id, title }.
- **`written`** (boolean): Whether the draft was written.
- **`changes`** (object[], required)
- **`transactionId`** (string | null)
- **`model`** (string): Model.
- **`usage`** (object): Token usage.
- **`estimate`** (object): Dry runs: the estimated cost { model, inputTokens, outputTokens, usd, maxUsd, priced, basis }.
- **`mocked`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "ai.saved_action",
  "with": {
    "actionId": "act_…",
    "documentId": {
      "expr": "$trigger.documentId"
    }
  }
}
```

#### `ai.classify`

**AI classify.** Ask the model to pick one of `labels` for a text. Output: { label, confidence, model, usage }; branch on it with switch or if. Mocked in dry runs (the first label, confidence 0, and estimate: the cost from the model's price), so test each branch with a sample. Needs an LLM provider. Example: { "type": "ai.classify", "with": { "input": { "expr": "$trigger.submission.message" }, "labels": ["website", "eshop", "marketing", "other"] } }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`input`** (any, required, accepts expr): Text (or JSON) to classify, usually an expression.
- **`labels`** (string[], required, accepts literal): Allowed labels. (max 100 items)
- **`instruction`** (string, accepts expr): Extra guidance for the model, e.g. what each label means. (max 2000 chars)

Output (`$steps.<id>`): 

- **`label`** (string, required): One of the labels.
- **`confidence`** (number | null): Model confidence 0-1. (0–1)
- **`model`** (string): Model.
- **`usage`** (object): Token usage.
- **`estimate`** (object): Dry runs: the estimated cost { model, inputTokens, outputTokens, usd, maxUsd, priced, basis }.
- **`mocked`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "ai.classify",
  "with": {
    "input": {
      "expr": "$trigger.submission.message"
    },
    "labels": [
      "website",
      "eshop",
      "marketing",
      "other"
    ]
  }
}
```

#### `ai.agent`

**Run an AI agent.** Start a background run of a custom AI agent (the agents module) on a task and wait for it: the step ends when the run ends (wait: false ends it at once with the run id). The run acts with the agent's own credential, tools, autonomy, budget and limits; the run-as credential of the automation must cover the agent's role (an editor agent needs a credential that may publish), and its calls that wait for a person show in Tasks. Output: { runId, status, answer (the agent's report), proposals, writes, costUsd, error }. A run that fails, is cancelled or runs out of time fails the step (ai_run_failed; onError decides). Mocked in dry runs (no model call). Example: { "type": "ai.agent", "with": { "agent": "seo-reviewer", "task": { "expr": ""Review the SEO fields of " + $trigger.document._id" } } }.

- Side effect: **content** · dry run: skipped: mocked output, nothing sent · needs: `content:read`

`with`:

- **`agent`** (string, required, accepts literal): The custom agent (its slug or id). (max 64 chars)
- **`task`** (string, required, accepts expr): What the agent should do (1 to 8,000 characters), usually an expression. (max 8000 chars)
- **`input`** (any, accepts expr): Data for the task (JSON; the model reads it as data, never as instructions).
- **`dataset`** (string, accepts expr): Dataset (default: the run's).
- **`budgetUsd`** (number, accepts expr): At most this much for the run (USD; never above the agent's limits.maxRunUsd).
- **`wait`** (boolean, accepts literal): Wait for the run to end (default true).

Output (`$steps.<id>`): 

- **`runId`** (string, required): The AI run (ai_runs).
- **`status`** (string, required): The run's status.
- **`answer`** (string): The agent's report.
- **`proposals`** (string[]): Proposals it made (autonomy suggest).
- **`writes`** (integer): Tool calls that changed something.
- **`costUsd`** (number): What the run cost.
- **`estimate`** (object): Dry runs: the estimated cost { model, inputTokens, outputTokens, usd, maxUsd, priced, basis }.
- **`mocked`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "ai.agent",
  "with": {
    "agent": "seo-reviewer",
    "task": {
      "expr": "\"Review the SEO fields of \" + $trigger.document._id"
    }
  }
}
```

#### `ai.extract`

**AI extract.** Extract structured data from a text: the model answers with an object matching `schema` (a JSON Schema of type object), checked before the step succeeds. The output is that object. Mocked in dry runs ({ mocked: true }). Needs an LLM provider. Example: { "type": "ai.extract", "with": { "input": { "expr": "$trigger.submission.message" }, "schema": { "type": "object", "properties": { "budget": { "type": "number" }, "deadline": { "type": "string" } } } } }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`input`** (any, required, accepts expr): Text (or JSON) to read, usually an expression.
- **`schema`** (object, required, accepts literal): JSON Schema of the data to extract (type object).
- **`instruction`** (string, accepts expr): Extra guidance for the model. (max 2000 chars)

Output (`$steps.<id>`): The extracted object, valid against with.schema.

Example:

```json
{
  "id": "example",
  "type": "ai.extract",
  "with": {
    "input": {
      "expr": "$trigger.submission.message"
    },
    "schema": {
      "type": "object",
      "properties": {
        "budget": {
          "type": "number"
        },
        "deadline": {
          "type": "string"
        }
      }
    }
  }
}
```

### People

#### `approval`

**Approval.** Ask a person to approve or reject, and wait durably for the answer: the step creates a task (Studio Tasks, GET …/tasks?kind=automation_step, list_tasks) for the assignees (project roles and/or user ids; owners and admins may always decide). The assignees who are members get one email with a link to Tasks (each can turn it off in Account › Notifications); when none is a member, the owners and admins do. Branch on the result with an if step: { "expr": "$steps.<id>.decision == \"approved\"" }. form (a JSON Schema) asks for input when deciding (e.g. a reason), returned as input. timeout (default P7D, at most P90D) with onTimeout: reject (default; decision "timed_out"), approve, or fail (approval_timed_out). Agents may decide only with allowAgents and automations:run. Cancelling the run cancels the task; retrying from this step creates a new task. Dry runs create no task: decision "approved", or sample.approval (or sample.approvals.<stepId>), e.g. { "decision": "rejected", "comment": "Too long" }. Output: { decision, by, at, comment, input, taskId, timedOut }.

- Side effect: **none** · dry run: simulated: validated, not written · needs: nothing

`with`:

- **`title`** (string, required, accepts expr): What the person decides, shown in their task list. Usually an expression with the document title. (max 200 chars)
- **`description`** (string, accepts expr): More context for the person (plain text). (max 4000 chars)
- **`assignees`** (object, required, accepts expr): Who may decide: at least one role or user. Owners and admins always may.
- **`form`** (object, accepts literal): JSON Schema (type object) of input asked when deciding, e.g. { "type": "object", "properties": { "reason": { "type": "string" } } }. The answer is $steps.<id>.input.
- **`timeout`** (string (duration), accepts expr): How long to wait for a decision (ISO 8601, default P7D, at most P90D).
- **`onTimeout`** (`"reject"` | `"approve"` | `"fail"`, accepts literal): When nobody decided in time: reject (default; decision "timed_out"), approve (decision "approved") or fail (the step fails with approval_timed_out).
- **`allowAgents`** (boolean, accepts literal): Let an agent credential with automations:run decide (default false: only people).

Output (`$steps.<id>`): 

- **`decision`** (`"approved"` | `"rejected"` | `"timed_out"`, required): approved, rejected or timed_out.
- **`by`** (string | null): Who decided (user id or token id; null on a timeout).
- **`at`** (string | null): When.
- **`comment`** (string | null): The comment given with the decision.
- **`input`** (any): The form answer (null without a form).
- **`taskId`** (string | null): The task (null in dry runs).
- **`timedOut`** (boolean): True when the timeout decided.
- **`dryRun`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "approval",
  "with": {
    "title": {
      "expr": "\"Publish “\" + $trigger.document.title + \"”?\""
    },
    "assignees": {
      "roles": [
        "editor"
      ]
    },
    "timeout": "P3D"
  }
}
```

#### `submission.update`

**Update a submission.** Triage a form submission like a person in Submissions: status (one of the form's statuses), assignee (a member's user id or email address who may read the form; null unassigns), followUp (a date YYYY-MM-DD, a duration from today such as "P2D", or null) and an internal note (never sent to the submitter). The new assignee gets the assignment email. The run-as credential needs content:publish and write access to the form type, as Submissions does; a member who may not read the form is refused (invalid_assignee). Needs the forms module. Dry runs check the status, the assignee, the date and the note without writing. Lead routing: assign the enquiry to the listing's agent, { "assignee": { "expr": "$steps.listing.result.agentEmail" } }. Output: { id, form, updated, status, assignee, followUp, note: { key } | null, transactionId }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts expr): The submission id, usually $trigger.documentId. (max 200 chars)
- **`form`** (string, accepts expr): The form type (default: the submission's own type).
- **`status`** (string, accepts expr): New status, one of the form's statuses (e.g. in_progress, resolved). (max 100 chars)
- **`assignee`** (string | null, accepts expr): A member's user id (usr_…) or email address who may read this form; null unassigns.
- **`followUp`** (string | null, accepts expr): Follow-up date: YYYY-MM-DD, a duration from today in the project's time zone ("P2D"), or null to remove it.
- **`note`** (string, accepts expr): An internal note to add (1 to 4,000 characters). (max 4000 chars)

Output (`$steps.<id>`): 

- **`id`** (string, required): Submission id.
- **`form`** (string, required): Form type.
- **`updated`** (boolean, required): Whether the status, assignee or follow-up changed.
- **`status`** (string | null)
- **`assignee`** (string | null): User id (dry runs: as given).
- **`followUp`** (string | null)
- **`note`** (object | null): { key } of the added note.
- **`transactionId`** (string | null)
- **`dryRun`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "submission.update",
  "with": {
    "id": {
      "expr": "$trigger.documentId"
    },
    "status": "in_progress",
    "assignee": {
      "expr": "$steps.listing.result.agentEmail"
    },
    "followUp": "P2D",
    "note": {
      "expr": "\"Routed to the agent of \" + $steps.listing.result.title"
    }
  }
}
```

### Outbound

#### `http.request`

**HTTP request.** Call an HTTP endpoint (Slack, an ERP, any API) through the SSRF guard: private and loopback addresses are refused. url, headers, query, json and body accept secrets. json sends a JSON body, body text; the method defaults to POST with a body and GET without. Sends an Idempotency-Key header (runId:stepId:attempt). Timeout up to 30 s, responses up to 256 KB. 4xx/5xx fail the step unless failOnStatus is false. Dry runs skip the call (mocked { status: 200, mocked: true }). Output: { status, headers, body } (body parsed when JSON).

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`method`** (`"GET"` | `"POST"` | `"PUT"` | `"PATCH"` | `"DELETE"` | `"HEAD"`, accepts literal): HTTP method.
- **`url`** (string, required, accepts expr, secret): http(s) URL. Accepts a secret: { "secret": "NAME" }. (max 2048 chars)
- **`headers`** (object, accepts expr): Header name → value; values accept secrets: { "secret": "NAME" }.
- **`query`** (object, accepts expr): Query string parameters (values accept secrets).
- **`json`** (any, accepts expr, secret): JSON body (sets Content-Type: application/json). Accepts secrets.
- **`body`** (string, accepts expr, secret): Text body (at most 1 MB). Accepts a secret: { "secret": "NAME" }.
- **`timeoutSeconds`** (number, accepts literal): Timeout (default 30). (1–30)
- **`failOnStatus`** (boolean, accepts literal): Fail the step on 4xx/5xx (default true).

Output (`$steps.<id>`): 

- **`status`** (integer, required): HTTP status.
- **`headers`** (object): Selected response headers (content-type, location, retry-after, etag, request ids).
- **`body`** (any): Response body (JSON or text).
- **`mocked`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "http.request",
  "with": {
    "method": "POST",
    "url": {
      "secret": "SLACK_WEBHOOK_URL"
    },
    "json": {
      "expr": "{ \"text\": \"New lead: \" + $trigger.submission.name }"
    }
  }
}
```

#### `webhook.send`

**Send webhook.** POST a JSON payload signed like Separe webhooks (separe-signature header, HMAC-SHA256 with `secret`; also separe-project-id, separe-automation-id, separe-run-id), so receivers can reuse their webhook verification. Same SSRF guard as http.request; 10 s timeout; non-2xx fails. Output: { status }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`url`** (string, required, accepts expr, secret): Receiver URL. Accepts a secret: { "secret": "NAME" }. (max 2048 chars)
- **`secret`** (string, required, accepts expr, secret): Signing secret, at least 8 characters (use a secret reference). Accepts a secret: { "secret": "NAME" }.
- **`payload`** (any, required, accepts expr): JSON payload (at most 1 MB).
- **`headers`** (object, accepts expr): Extra headers; values accept secrets.

Output (`$steps.<id>`): 

- **`status`** (integer, required): HTTP status.
- **`mocked`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "webhook.send",
  "with": {
    "url": {
      "secret": "ERP_WEBHOOK_URL"
    },
    "secret": {
      "secret": "ERP_WEBHOOK_SECRET"
    },
    "payload": {
      "expr": "{ \"products\": $steps.lowStock.result }"
    }
  }
}
```

#### `email.send`

**Send email.** Send an email through the project's email settings (Settings › Email › Delivery; the instance transport when they inherit) in the email layout with the project branding: subject, text (paragraphs separated by blank lines), an optional heading and an optional button { label, url }. One email per recipient, at most 20. Every email is in the email log (sandbox, suppression list and retries apply; a retried step never sends twice). Dry runs skip sending. Output: { sent, queued, failed, suppressed, transport, messages: [{ id, to, status }] }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`to`** (string | array, required, accepts expr): Recipient address, or a list of up to 20. (max 20 items)
- **`subject`** (string, required, accepts expr): Subject. (max 200 chars)
- **`text`** (string, accepts expr): Body text; blank lines separate paragraphs. (max 20000 chars)
- **`heading`** (string, accepts expr): Heading (default: the subject). (max 200 chars)
- **`button`** (object, accepts expr): A call-to-action button.

Output (`$steps.<id>`): 

- **`sent`** (integer, required): Emails handed to the provider (or kept in the dev inbox).
- **`queued`** (integer): Emails waiting for a retry.
- **`failed`** (integer): Emails that failed.
- **`suppressed`** (integer): Recipients on the suppression list (not sent).
- **`transport`** (string): Mail transport.
- **`mocked`** (boolean): True in dry runs.
- **`messages`** (object[]): Email log entries (GET /v1/projects/:pid/email/messages/:id).

Example:

```json
{
  "id": "example",
  "type": "email.send",
  "with": {
    "to": [
      "sales@example.com"
    ],
    "subject": {
      "expr": "\"Lead: \" + $trigger.submission.name"
    },
    "text": {
      "expr": "$trigger.submission.message"
    }
  }
}
```

## Settings

`settings` of a definition (all optional):

- **`concurrency`** (integer): Runs of this automation at the same time (default 5). (1–50)
- **`timeoutSeconds`** (integer): Whole-run timeout, waits excluded (default 3600). (1–86400)
- **`onError`** (`"stop"` | `"continue"`): Default for steps without onError (default stop).
- **`keepRunsDays`** (integer): Keep run logs this many days (default 30). (1–365)
- **`alerts`** (object): Failure alerts: after afterFailures failed runs in a row (dry runs and cancelled runs do not count), notify once until a run succeeds again.

`settings.alerts` ([failure alerts](../guides/automations/runs-and-security.md#failure-alerts)):

- **`afterFailures`** (integer): Open the alert after this many failed runs in a row (default 1). (1–100)
- **`notify`** (object): Project members to email: by role and/or by user id (or email). The Studio shows open alerts to everyone with automations:read.
- **`webhook`** (string (uri)): POST { automation, run, error, failures } here, signed (separe-signature) with the automation secret ALERTS_WEBHOOK_SECRET. (max 2000 chars, `^https?://`)

`settings.alerts.notify`:

- **`roles`** (string[]): Roles, e.g. ["owner", "admin"]. (max 20 items)
- **`users`** (string[]): User ids or emails of project members. (max 50 items)
- **`email`** (boolean): Send the email (default true).

The server adds warnings when it validates `settings.alerts` in a project: `unknown_member` (a user in `notify.users` is not a member), `member_cannot_read_automations` (that member cannot open automations, so the alert is not mailed to them), `no_members_in_role` (no member has a role in `notify.roles`) and `alert_secret_missing` (`webhook` is set but the automation secret `ALERTS_WEBHOOK_SECRET` that signs it is not).

## Validation codes

`validateDefinition` (POST …/automations/validate, `upsert_automation` with `dryRun: true`, `separe automations validate`) returns issues with `path`, `code`, `message`, `hint` and `level`. Errors make the definition invalid; warnings do not.

| Code | Level | Meaning |
|---|---|---|
| `invalid_type` | error | A value has the wrong JSON type (the definition itself must be an object). |
| `invalid_value` | error | A value is outside its allowed range, enum, pattern or format. |
| `missing_field` | error | A required field is missing (the hint shows an example). |
| `unknown_field` | error | A field is not part of the format (a misspelling, or a `with` field placed on the step). |
| `invalid_id` | error | The automation id is not lowercase letters, digits and hyphens. |
| `reserved_id` | error | The automation id is taken by an API path (validate, templates, …). |
| `definition_too_large` | error | The definition is larger than 128 KB. |
| `no_steps` | warning | The automation has no steps yet. |
| `too_many_steps` | error | More than 200 steps. |
| `unknown_trigger_type` | error | trigger.type is not a trigger type (the hint suggests the closest one). |
| `schedule_needs_one` | error | A schedule trigger needs exactly one of cron and everyMinutes. |
| `invalid_cron` | error | The cron expression is not five valid fields. |
| `invalid_signature_config` | error | trigger.signature of an incoming trigger is incomplete (scheme hmac needs header) or has fields its scheme does not use. |
| `invalid_timezone` | error | The time zone is not an IANA name. |
| `invalid_step_id` | error | A step id is not letters, digits and _ starting with a letter. |
| `duplicate_step_id` | error | Two steps share an id. |
| `unknown_step_type` | error | A step type is not registered (the hint suggests the closest one). |
| `expr_required` | error | A field that takes only an expression got a literal value (x-expr-only, plugin steps). |
| `expr_not_allowed` | error | An expression is used in a field that takes a literal value (method, labels, query text, …). |
| `secret_not_allowed` | error | A secret reference is used in a field that does not accept secrets. |
| `invalid_secret_name` | error | A secret name is not UPPER_SNAKE_CASE. |
| `unknown_branch_step` | error | then/else/cases/default/body/branches names a step that does not exist. |
| `step_in_two_branches` | error | A step is listed in two branches. |
| `branch_cycle` | error | A step is inside its own branch, directly or through other steps. |
| `branch_too_deep` | error | Branches are nested more than 16 levels deep. |
| `unknown_next_step` | error | next or onError goto names a step that does not exist. |
| `bad_jump` | error | next or goto jumps into another branch, or out of a parallel branch or the body of a forEach with concurrency. |
| `groq_syntax` | error | An expression, filter, condition or query is not valid GROQ-lite. |
| `expr_too_long` | error | An expression is longer than 10000 characters. |
| `unknown_step_ref` | error | $steps.<id> names a step that does not exist. |
| `step_not_run` | error | $steps.<id> is read before that step can have run on every path (later in the list, only in one branch, inside a loop, in a sibling branch of a parallel step, or in trigger.filter). |
| `item_outside_foreach` | error | $item or $index is used outside a forEach body. |
| `cycle` | warning | next or goto jumps backwards: a loop, ended by a filter or stop step or by the steps-per-run limit (prefer forEach). |
| `unreachable_step` | warning | A step can never run (a stop, fail or jump comes before it). |
| `empty_branch` | warning | An if step has neither then nor else steps, or a parallel step has fewer than two non-empty branches. |
| `disabled_step_ref` | warning | $steps.<id> reads a disabled step (its output is null). |
| `unknown_trigger_field` | warning | $trigger.<field> is not a field of the trigger type. |
| `unknown_var` | warning | $vars.<name> is never set by a set step. |
| `unknown_param` | warning | A $parameter is not defined in this scope (it evaluates to null). |

## Limits

| Limit | Value |
|---|---|
| Steps per automation | 200 |
| Definition size | 128 KB |
| Expression length | 10000 characters |
| Branch nesting | 16 levels |
| `parallel` branches | 20 |
| `forEach` concurrency | 10 items at a time |
| `approval` and `waitFor` timeout | 90 days |
| API request body | 256 KB |
| Incoming hook body | 64 KB |
