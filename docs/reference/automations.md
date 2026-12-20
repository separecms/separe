---
updated: 2026-12-20
---

# Automation reference

<!-- Generated from src/automations/definition/registry.ts by `node scripts/gen-automation-reference.mjs`. Do not edit by hand. -->

Every trigger type, step type and validation code of [automations](../guides/automations.md), with their fields. The same metadata is served as JSON by `GET /v1/projects/:pid/automations/step-types` and `…/trigger-types`, by the MCP tool `list_automation_step_types`, and as a JSON Schema 2020-12 at `GET /v1/projects/:pid/automations/schema.json`.

In the field lists, **accepts** says what a `with` value may be: `values` means text may hold placeholders such as `"Published: {{ $trigger.document.title }}"` (a value that is one placeholder and nothing else keeps its type: a list stays a list), `expr` means `{ "expr": "<GROQ-lite>" }` instead of a literal, `secret` means `{ "secret": "NAME" }`, `condition` means a condition (below), and `literal` means the value must be written out.

## Conditions

Trigger filters, `content.matches` and `date.relative` conditions, and the conditions of `if`, `filter`, `waitFor` and `content.find` take a condition object, the shape the Studio's condition builder writes, or GROQ-lite text. A condition object is a rule or a group:

```json
{ "all": [
  { "field": "$trigger.document.category", "op": "==", "value": "news" },
  { "any": [ { "field": "$trigger.document.stock", "op": "<", "value": 5 }, { "not": { "field": "$trigger.document.tags", "op": "notEmpty" } } ] }
] }
```

`field` is an expression (in document conditions, a field of the document itself: `stock`, `seo.description`). `value` may hold placeholders. Text compares without case; references compare by id. The operators:

- `==`: is
- `!=`: is not
- `contains`: contains
- `notContains`: does not contain
- `startsWith`: starts with
- `endsWith`: ends with
- `empty`: is empty (no value)
- `notEmpty`: is not empty (no value)
- `>`: is more than
- `>=`: is at least
- `<`: is less than
- `<=`: is at most
- `in`: is one of (a list of values)
- `notIn`: is none of (a list of values)
- `before`: is before
- `after`: is after
- `olderThan`: is more than … ago (a duration such as `P7D`)
- `newerThan`: is within the last … (a duration such as `P7D`)
- `changed`: changed (no value)

`changed` holds when the field differs between `$trigger.before` and the document after a content change.

## Triggers

| Type | Title |
|---|---|
| [`content.changed`](#contentchanged) | A document changes |
| [`content.matches`](#contentmatches) | A document starts to match |
| [`date.relative`](#daterelative) | A date in a document comes |
| [`schedule`](#schedule) | On a schedule |
| [`form.submitted`](#formsubmitted) | A form is submitted |
| [`submission.status`](#submissionstatus) | A submission's status changes |
| [`submission.assigned`](#submissionassigned) | A submission is assigned |
| [`release.published`](#releasepublished) | A release is published |
| [`asset.uploaded`](#assetuploaded) | A file is uploaded |
| [`schema.changed`](#schemachanged) | The content model changes |
| [`manual`](#manual) | Someone clicks Run |
| [`incoming`](#incoming) | Another app calls a webhook |
| [`mcp`](#mcp) | An AI agent asks |

### `content.changed`

**A document changes.** Fires when a matching document is created, updated, published, unpublished or deleted (events; default ["published"]). Enqueued in the write transaction, so no change is lost. The filter can use the "changed" operator ({ "field": "$trigger.document.status", "op": "changed" }) or delta functions in GROQ. Writes made by this automation are ignored by default (ignoreOwnWrites). Draft updates need perspective "drafts".

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`events`** (array of `"created"` | `"updated"` | `"published"` | `"unpublished"` | `"deleted"`): Events (default ["published"]).
- **`types`** (string[]): Only documents of these types (default: all).
- **`perspective`** (`"published"` | `"drafts"`): published (default) or drafts: drafts also fire on every saved edit.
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
  "filter": {
    "all": [
      {
        "field": "$trigger.document.category",
        "op": "==",
        "value": "news"
      }
    ]
  }
}
```

### `content.matches`

**A document starts to match.** Fires once when a published document starts matching a condition on its own fields (edge-triggered, not on every save), for example { "all": [{ "field": "stock", "op": "<", "value": 5 }] } (or GROQ "stock < 5"). Documents already matching when the automation is enabled do not fire. onExit also fires when it stops matching ($trigger.event "exit"); cancelOnExit cancels this automation's waiting runs for the document then.

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`types`** (string[]): Only documents of these types (default: all).
- **`condition`** (object | string | boolean, required): The condition on the document's own fields. A condition object { "all": [{ "field": "$trigger.document.category", "op": "==", "value": "news" }] } (all / any / not groups of rules; ops == != contains notContains startsWith endsWith empty notEmpty > >= < <= in notIn before after olderThan newerThan changed), or GROQ text.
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
  "condition": {
    "all": [
      {
        "field": "stock",
        "op": "<",
        "value": 5
      }
    ]
  }
}
```

### `date.relative`

**A date in a document comes.** Fires an offset before or after a date field of matching documents: "1 day after event.date" is { field: "date", offset: "P1D" }; "-PT2H" is two hours before. Recomputed when the document changes.

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`types`** (string[], required): Document types that have the field.
- **`field`** (string, required): Path of a date or datetime field, e.g. "date" or "publishedAt".
- **`offset`** (string (duration), required): ISO 8601 duration; negative means before: "-P1D", "PT2H".
- **`condition`** (object | string | boolean): Only documents matching this condition (their own fields). A condition object { "all": [{ "field": "$trigger.document.category", "op": "==", "value": "news" }] } (all / any / not groups of rules; ops == != contains notContains startsWith endsWith empty notEmpty > >= < <= in notIn before after olderThan newerThan changed), or GROQ text.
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

### `schedule`

**On a schedule.** Fires on a cron schedule ("0 7 * * 1" = Mondays 07:00) or every N minutes, in a time zone (default UTC). Runs once per tick even with several server processes. Give cron or everyMinutes. Can also be started on request (run_automation).

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`cron`** (string): Five-field cron: minute hour day-of-month month day-of-week. (`^\S+(\s+\S+){4}$`)
- **`everyMinutes`** (integer): Interval in minutes. (1–10080)
- **`timezone`** (string): IANA time zone, e.g. Europe/Bratislava (default UTC).

`$trigger` in expressions:

- **`$trigger.type`** (`"schedule"`): The trigger type.
- **`$trigger.previousAt`** (string | null): The previous tick (null on the first run): "since the last run" is _updatedAt > $trigger.previousAt.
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

### `form.submitted`

**A form is submitted.** Fires when a form submission arrives (after spam checks). form is the form type (default: every form). The submission document is $trigger.submission; filter on its fields: { "all": [{ "field": "$trigger.submission.budget", "op": ">=", "value": 10000 }] }.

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
  "filter": {
    "all": [
      {
        "field": "$trigger.submission.budget",
        "op": ">=",
        "value": 10000
      }
    ]
  }
}
```

### `submission.status`

**A submission's status changes.** Fires when a form submission changes status, e.g. to "resolved". to limits it to these new statuses.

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

**A submission is assigned.** Fires when a form submission gets an assignee or another one (not when it is unassigned). assignees limits it to these user ids. $trigger.assignee is the new assignee's user id, $trigger.previous the old one (null when it had none).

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

**A release is published.** Fires when a content release publishes (manually or on schedule). $trigger.release has the release; $trigger.documents the published documents.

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

**A file is uploaded.** Fires when an image or file is uploaded. Typical use: alt text with ai.action (altText).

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
  "filter": {
    "all": [
      {
        "field": "$trigger.asset.mimeType",
        "op": "startsWith",
        "value": "image/"
      }
    ]
  }
}
```

### `schema.changed`

**The content model changes.** Fires when the project schema is saved (a new schema version).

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

**Someone clicks Run.** Run from the Studio: a button on a document, on a selection of documents, or on the automation page (on). input is a JSON Schema of extra fields the user fills in. Scripts and agents start it with POST …/run or run_automation (up to 100 documents).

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

**Another app calls a webhook.** Fires on POST /p/<project>/v1/automations/<id>/hooks/<key> (n8n, Zapier, Make, an ERP). The server creates the secret key when the automation is enabled (the Studio shows the hook URL with the key once); the JSON body (at most 64 KB) is $trigger.input. Wrong keys, unknown or disabled automations all get the same 404. A lost or leaked key: **New key** in the trigger dialog, `POST …/automations/<id>/hook-key` or `rotate_automation_hook_key` gives the URL a new key, and the old URL stops working. signature also requires the sender's HMAC-SHA256 signature (Shopify, GitHub, Stripe, Standard Webhooks, Separe or your own header) with a signing secret: enabling creates one when none is set (shown once), and `POST …/automations/<id>/hook-secret` (or `rotate_automation_hook_key { signingSecret: true }`) sets the sender's or a new one. Missing, wrong or expired signatures get 401 hook_signature_missing, hook_signature_invalid or hook_signature_expired; a repeated signature never starts a second run (200 { duplicate: true }).

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`input`** (object): JSON Schema (type object) of the input; runs are refused (invalid_input) when the input does not match.
- **`signature`** (object): Require the sender's HMAC-SHA256 signature of the raw body with the automation's signing secret. Wrong, missing or old signatures get 401.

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

**An AI agent asks.** Exposes the automation to agents: run_automation with { id, input }; input is validated against the input schema. description tells agents when to use it.

Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):

- **`description`** (string): What the automation does, for agents. (max 1000 chars)
- **`input`** (object): JSON Schema (type object) of the input; runs are refused (invalid_input) when the input does not match.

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

| Type | In the Studio | Side effect | Dry run |
|---|---|---|---|
| [`email.send`](#emailsend) | Send an email | external | skip |
| [`notify`](#notify) | Notify people in the Studio | external | skip |
| [`channel.post`](#channelpost) | Post to a channel | external | skip |
| [`comment.add`](#commentadd) | Add a comment | content | simulate |
| [`approval`](#approval) | Ask for approval | none | simulate |
| [`content.patch`](#contentpatch) | Update fields | content | simulate |
| [`content.create`](#contentcreate) | Create a document | content | simulate |
| [`content.find`](#contentfind) | Find documents | none | run |
| [`content.publish`](#contentpublish) | Publish | content | simulate |
| [`content.unpublish`](#contentunpublish) | Unpublish | content | simulate |
| [`content.duplicate`](#contentduplicate) | Duplicate a document | content | simulate |
| [`content.delete`](#contentdelete) | Delete a document | content | simulate |
| [`content.upsert`](#contentupsert) | Create or update a document | content | simulate |
| [`content.from_template`](#contentfrom_template) | Create from a page template | content | simulate |
| [`schedule.document`](#scheduledocument) | Schedule publishing | content | simulate |
| [`release.add`](#releaseadd) | Add to a release | content | simulate |
| [`submission.update`](#submissionupdate) | Update a submission | content | simulate |
| [`if`](#if) | If / else | none | run |
| [`filter`](#filter) | Continue only if | none | run |
| [`delay`](#delay) | Wait | none | run |
| [`waitFor`](#waitfor) | Wait for something to happen | none | simulate |
| [`forEach`](#foreach) | For each item | none | run |
| [`switch`](#switch) | Choose a path by value | none | run |
| [`parallel`](#parallel) | Run side by side | none | run |
| [`stop`](#stop) | Stop here | none | run |
| [`ai.saved_action`](#aisaved_action) | Run a saved AI action | content | skip |
| [`ai.action`](#aiaction) | AI writing action | content | skip |
| [`ai.classify`](#aiclassify) | Sort into a category | external | skip |
| [`ai.extract`](#aiextract) | Extract data with AI | external | skip |
| [`ai.agent`](#aiagent) | Run an AI agent | content | skip |
| [`http.request`](#httprequest) | Call a webhook or API | external | skip |
| [`webhook.send`](#webhooksend) | Send a signed webhook | external | skip |
| [`set`](#set) | Remember values | none | run |
| [`transform`](#transform) | Compute a value | none | run |
| [`query`](#query) | Query with GROQ | none | run |
| [`fail`](#fail) | Stop with an error | none | run |
| [`cache.revalidate`](#cacherevalidate) | Clear caches | content | simulate |

Plugins can add their own steps, named `plugin:<plugin>/<step>` (for example `plugin:shopify/create-order`). They exist only in projects where the plugin is enabled, are listed by `list_automation_step_types` and in the canvas palette, and have the same fields as built-in steps; see [Plugin API](plugin-api/routes-and-tools.md#automation-steps).

### Logic

#### `if`

**If / else.** Branch on a condition. `then` and `else` are lists of step ids that run as a branch; afterwards the flow continues after the `if` step. Output: { result, branch, explain }. Example: { "id": "big", "type": "if", "with": { "condition": { "all": [{ "field": "$trigger.submission.budget", "op": ">=", "value": 10000 }] } }, "then": ["notify"], "else": ["log"] }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing · branches: `then`, `else`

`with`:

- **`condition`** (object | string | boolean, required, accepts condition): Run the "then" steps when it holds, else the "else" steps. A condition object { "all": [{ "field": "$trigger.document.category", "op": "==", "value": "news" }] } (all / any / not groups of rules; ops == != contains notContains startsWith endsWith empty notEmpty > >= < <= in notIn before after olderThan newerThan changed), or GROQ text.

Output (`$steps.<id>`): 

- **`result`** (boolean, required): The evaluated condition.
- **`branch`** (`"then"` | `"else"`, required): then or else.
- **`explain`** (object): Why the condition matched or not: { expr, result, checks: [{ expr, result, values: [{ expr, value }] }] }. Each check is one rule (or a part of a GROQ condition between && and ||); values are what it read.

Example:

```json
{
  "id": "example",
  "type": "if",
  "with": {
    "condition": {
      "all": [
        {
          "field": "$trigger.submission.budget",
          "op": ">=",
          "value": 10000
        }
      ]
    }
  }
}
```

#### `filter`

**Continue only if.** End the run quietly (successfully) unless the condition holds. Use it for conditions that need data from earlier steps; conditions on the event itself belong in trigger.filter. Output: { passed, explain }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`condition`** (object | string | boolean, required, accepts condition): Continue when it holds. A condition object { "all": [{ "field": "$trigger.document.category", "op": "==", "value": "news" }] } (all / any / not groups of rules; ops == != contains notContains startsWith endsWith empty notEmpty > >= < <= in notIn before after olderThan newerThan changed), or GROQ text.

Output (`$steps.<id>`): 

- **`passed`** (boolean, required): Whether the run continued.
- **`explain`** (object): Why the condition matched or not: { expr, result, checks: [{ expr, result, values: [{ expr, value }] }] }. Each check is one rule (or a part of a GROQ condition between && and ||); values are what it read.

Example:

```json
{
  "id": "example",
  "type": "filter",
  "with": {
    "condition": {
      "all": [
        {
          "field": "$steps.find.count",
          "op": ">",
          "value": 0
        }
      ]
    }
  }
}
```

#### `delay`

**Wait.** Wait durably (the run survives restarts and continues afterwards): `duration` (ISO 8601: "PT2H", "P1D"), `until` (a date-time, e.g. a date field), or seconds/minutes/hours/days (added up). At most one year. Dry runs do not wait. Output: { until }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`duration`** (string (duration), accepts values, expr): How long, e.g. PT15M, PT2H, P1D.
- **`until`** (string (date-time), accepts values, expr): Or continue at this date and time (in the past: at once).
- **`seconds`** (number, accepts values, expr): Seconds. (0–)
- **`minutes`** (number, accepts values, expr): Minutes. (0–)
- **`hours`** (number, accepts values, expr): Hours. (0–)
- **`days`** (number, accepts values, expr): Days. (0–)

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

**Wait for something to happen.** Wait durably until an event happens, then continue: a content change, a document starting to match a condition, a form submission, a submission status change, a call of this automation's incoming hook or a published release. `event` is shaped like the trigger of that type; `filter` is a condition where $event is the event and $trigger, $steps and $vars are this run's, e.g. { "all": [{ "field": "$event.documentId", "op": "==", "value": "{{ $trigger.documentId }}" }] }. Only events after the step started count; the first match wins. timeout (required, at most P90D): onTimeout "continue" (default) goes on with { event: null, timedOut: true }, "fail" fails the step. Dry runs do not wait. Output: { event, timedOut }.

- Side effect: **none** · dry run: simulated: validated, not written · needs: nothing

`with`:

- **`event`** (object, required, accepts values, expr): The event, shaped like a trigger of that type.
- **`filter`** (object | string | boolean, accepts condition): Only this event: $event is the event. A condition object { "all": [{ "field": "$trigger.document.category", "op": "==", "value": "news" }] } (all / any / not groups of rules; ops == != contains notContains startsWith endsWith empty notEmpty > >= < <= in notIn before after olderThan newerThan changed), or GROQ text.
- **`timeout`** (string (duration), required, accepts values, expr): How long to wait at most (at most P90D).
- **`onTimeout`** (`"continue"` | `"fail"`, accepts literal): continue (default): go on; fail: the step fails with wait_timed_out.

Output (`$steps.<id>`): 

- **`event`** (object | null, required): The matching event, or null after a timeout.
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
    "filter": {
      "all": [
        {
          "field": "$event.documentId",
          "op": "==",
          "value": "{{ $trigger.documentId }}"
        }
      ]
    },
    "timeout": "P2D"
  }
}
```

#### `forEach`

**For each item.** Run the `body` steps once per item, one at a time, or `with.concurrency` (2-10) at a time. `with.items` is a list (usually a placeholder: "{{ $steps.find.documents }}") or `with.query` GROQ over published content. Inside the body, `$item` is the current item, `$index` its position and `$steps.<bodyStep>` the output of this iteration. Output after the loop: { count, results }. At most 1000 items.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing · branches: `body`

`with`:

- **`items`** (any[], accepts values, expr): The list, usually a value from an earlier step.
- **`query`** (string, accepts GROQ text): GROQ query returning the items (instead of items). (max 10000 chars)
- **`params`** (object, accepts values, expr): Query parameters (with query).
- **`concurrency`** (integer, accepts values, expr): Items processed at the same time, 1-10 (default 1: one after another). (1–10)

Output (`$steps.<id>`): 

- **`count`** (integer, required): Number of items processed.
- **`results`** (object[], required): One entry per item.

Example:

```json
{
  "id": "example",
  "type": "forEach",
  "with": {
    "items": "{{ $steps.find.documents }}"
  }
}
```

#### `switch`

**Choose a path by value.** Pick one branch by value: `with.value` (usually a placeholder) is turned into text and compared with the keys of `cases` (each a list of step ids); `default` runs when no key matches. Output: { value, case }. Example: { "type": "switch", "with": { "value": "{{ $steps.classify.label }}" }, "cases": { "eshop": ["slack"], "website": ["mail"] }, "default": ["log"] }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing · branches: `cases`, `default`

`with`:

- **`value`** (any, required, accepts values, expr): The value to compare with the paths (as text).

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
    "value": "{{ $steps.classify.label }}"
  }
}
```

#### `parallel`

**Run side by side.** Run several branches at the same time: `branches` is a list of branches, each a list of step ids. The step ends when every branch has ended; afterwards the flow continues after it. A branch that waits waits on its own. failFast (default true) cancels the other branches when one fails. Output: { branches: [{ status, error? }] }.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing · branches: `branches`

`with`:

- **`failFast`** (boolean, accepts literal): Cancel the other paths when one fails (default true).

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

#### `stop`

**Stop here.** End the run successfully here (later steps do not run). Optional reason for the run log.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`reason`** (string, accepts values, expr): Why the run stopped (shown in the run log). (max 500 chars)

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

#### `set`

**Remember values.** Set run variables: every key of `with` becomes `$vars.<key>` for the following steps. Use it to compute a value once, or to set the same variable in both branches of an if. Example: { "type": "set", "with": { "greeting": "Hello {{ $trigger.submission.name }}" } }.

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
    "greeting": "Hello {{ $trigger.submission.name }}"
  }
}
```

#### `transform`

**Compute a value.** Compute a value: `with.value` (an expression or text with placeholders), or `with.projection` (GROQ evaluated with @ bound to `with.input`). The output is the value itself, so later steps read `$steps.<id>` or `$steps.<id>.field`.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`value`** (any, accepts values, expr): The value.
- **`input`** (any, accepts values, expr): Input of the projection (@).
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

#### `fail`

**Stop with an error.** End the run as failed with a message (and an optional snake_case code, default automation_failed). Retries and failure alerts treat it like any failure.

- Side effect: **none** · dry run: runs (no side effects) · needs: nothing

`with`:

- **`message`** (string, required, accepts values, expr): Error message. (max 1000 chars)
- **`code`** (string, accepts values, expr): Error code, snake_case. (`^[a-z][a-z0-9_]{0,63}$`)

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

#### `content.patch`

**Update fields.** Change fields of a document's draft (created from the published version when needed): set (field → value), unset, setIfMissing, inc, dec and append (field → items to add to a list). publish: true publishes the result (needs content:publish). Paths look like "title", "seo.description", "tags". Text fields take placeholders: "Published: {{ $trigger.document.title }}". Output: { id, transactionId, published }. Example: { "type": "content.patch", "with": { "id": "{{ $trigger.documentId }}", "set": { "needsTranslation": false } } }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`id`** (string, required, accepts values, expr): The document to change. (max 200 chars)
- **`set`** (object, accepts values, expr): Field → new value.
- **`publish`** (boolean, accepts values, expr): Publish after changing (needs content:publish). Default false.
- **`unset`** (string[], accepts values, expr): Fields to clear.
- **`setIfMissing`** (object, accepts values, expr): Field → value, only when the field is empty.
- **`inc`** (object, accepts values, expr): Field → number to add.
- **`dec`** (object, accepts values, expr): Field → number to subtract.
- **`append`** (object, accepts values, expr): Field → list of items to add.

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
    "id": "{{ $trigger.documentId }}",
    "set": {
      "needsTranslation": false
    }
  }
}
```

#### `content.create`

**Create a document.** Create a draft document (publish: true also publishes it and needs content:publish). `document` holds the fields (no _id/_type); input is normalized like the API (Markdown for Portable Text, plain ids for references). Text fields take placeholders: "Published: {{ $trigger.document.title }}". The id is stable per run step, so a retry does not create a second document. Output: { id, transactionId, published }. Example: { "type": "content.create", "with": { "type": "lead", "document": { "name": "{{ $trigger.submission.name }}", "email": "{{ $trigger.submission.email }}" } } }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`type`** (string, required, accepts literal): Document type.
- **`document`** (object, required, accepts values, expr): Field values of the new document.
- **`publish`** (boolean, accepts values, expr): Publish right away (needs content:publish). Default false.
- **`id`** (string, accepts values, expr): Document id (default: generated, stable per run step). (max 200 chars)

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
      "name": "{{ $trigger.submission.name }}",
      "email": "{{ $trigger.submission.email }}"
    },
    "publish": true
  }
}
```

#### `content.find`

**Find documents.** Find documents of a type (published, or drafts) that match `where` (a condition object on the document's own fields: { "all": [{ "field": "stock", "op": "<", "value": 5 }] }; values may hold placeholders), sorted by a field, at most `limit` (default 20, at most 1000). Read scopes of the run-as credential apply. Output: { documents, count, first } (first: the first document or null).

- Side effect: **none** · dry run: runs (no side effects) · needs: `content:read`

`with`:

- **`type`** (string, required, accepts literal): Document type.
- **`where`** (object | string | boolean, accepts condition): Only documents that match (fields of the document itself). A condition object { "all": [{ "field": "$trigger.document.category", "op": "==", "value": "news" }] } (all / any / not groups of rules; ops == != contains notContains startsWith endsWith empty notEmpty > >= < <= in notIn before after olderThan newerThan changed), or GROQ text.
- **`orderBy`** (string, accepts literal): Sort by this field (e.g. "_updatedAt"). (max 200 chars)
- **`order`** (`"desc"` | `"asc"`, accepts literal): asc or desc (default desc).
- **`limit`** (integer, accepts values, expr): At most this many (default 20, at most 1000). (1–1000)
- **`drafts`** (boolean, accepts literal): Include drafts (their newest version); default: published only.

Output (`$steps.<id>`): 

- **`documents`** (object[], required): The documents found.
- **`count`** (integer, required): How many were found.
- **`first`** (object | null): The first document, or null.

Example:

```json
{
  "id": "example",
  "type": "content.find",
  "with": {
    "type": "product",
    "where": {
      "all": [
        {
          "field": "stock",
          "op": "<",
          "value": 5
        }
      ]
    },
    "orderBy": "stock",
    "order": "asc",
    "limit": 50
  }
}
```

#### `content.publish`

**Publish.** Publish a document's draft (validated with publish rules; an invalid draft fails the step, and so does one whose embargo time is still ahead, with the code embargoed). Output: { id, transactionId, published }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts values, expr): The document to publish. (max 200 chars)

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
    "id": "{{ $trigger.documentId }}"
  }
}
```

#### `content.unpublish`

**Unpublish.** Take a document offline (its content stays as a draft). Output: { id, transactionId, published: false }. Typical use: one day after an event's date (trigger date.relative).

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts values, expr): The document to take offline. (max 200 chars)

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
    "id": "{{ $trigger.documentId }}"
  }
}
```

#### `content.duplicate`

**Duplicate a document.** Copy a document into a new draft; `attributes` replace fields of the copy (slugs get a unique -copy suffix). Output: { id, transactionId, source }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`id`** (string, required, accepts values, expr): The document to copy. (max 200 chars)
- **`attributes`** (object, accepts values, expr): Fields of the copy to change.
- **`newId`** (string, accepts values, expr): Id of the copy (default: generated). (max 200 chars)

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
    "id": "{{ $trigger.documentId }}",
    "attributes": {
      "title": "{{ $trigger.document.title }} (copy)"
    }
  }
}
```

#### `content.delete`

**Delete a document.** Delete a document (draft and published). Refuses while published documents reference it, unless force is true. Output: { id, transactionId, deleted }. Destructive: enabling an automation with this step from an agent credential may need a person's approval.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts values, expr): The document to delete. (max 200 chars)
- **`force`** (boolean, accepts values, expr): Delete even when other documents reference it.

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
    "id": "{{ $trigger.documentId }}"
  }
}
```

#### `content.upsert`

**Create or update a document.** Create a document, or update the one whose matchBy field has the same value (e.g. a contact by email), so a run never creates a duplicate. The match field needs "validation": { "unique": true } in the schema (slugs are unique by default). `document` holds the fields; publish: true also publishes it. A new document's id is stable per run step. Output: { id, transactionId, created, published }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`type`** (string, required, accepts literal): Document type.
- **`matchBy`** (string, required, accepts literal): The unique field to match by, e.g. "email".
- **`document`** (object, required, accepts values, expr): Field values; must include the matchBy field.
- **`publish`** (boolean, accepts values, expr): Publish the document (needs content:publish). Default false.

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
      "email": "{{ $trigger.submission.email }}",
      "name": "{{ $trigger.submission.name }}"
    }
  }
}
```

#### `content.from_template`

**Create from a page template.** Create a new draft from a page template (with its child pages, for page trees): its values and body, with "@today", "@now" and "$parent" resolved ("@me" is empty: an automation is nobody). `attributes` are set on the new page (its title, say); `parent` is the page it goes under. publish: true also publishes it. The id is stable per run step. Output: { id, transactionId, template, published }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`template`** (string, required, accepts values, expr): The template's id (list_templates). (max 200 chars)
- **`attributes`** (object, accepts values, expr): Field values set on the new page.
- **`parent`** (string, accepts values, expr): The page it is created under. (max 200 chars)
- **`publish`** (boolean, accepts values, expr): Publish it (needs content:publish). Default false.
- **`id`** (string, accepts values, expr): Id of the new page (default: generated). (max 200 chars)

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

#### `schedule.document`

**Schedule publishing.** Publish (the draft as it is then) or unpublish one document at a set time, without a release. A retry does not schedule twice. Output: { scheduleId, runAt }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts values, expr): The document. (max 200 chars)
- **`action`** (`"publish"` | `"unpublish"`, accepts values, expr): publish (default) or unpublish.
- **`at`** (string (date-time), required, accepts values, expr): When (ISO 8601 with an offset), e.g. a date field of the document.
- **`timezone`** (string, accepts values, expr): IANA time zone the time was picked in (display only).

Output (`$steps.<id>`): 

- **`scheduleId`** (string | null): Schedule id (null in dry runs).
- **`runAt`** (string, required): When it runs.

Example:

```json
{
  "id": "example",
  "type": "schedule.document",
  "with": {
    "id": "{{ $trigger.documentId }}",
    "action": "unpublish",
    "at": "{{ $trigger.document.endsAt }}"
  }
}
```

#### `release.add`

**Add to a release.** Put a version of a document into an active release (the draft and published documents are not touched). Without document/patch the version starts from the draft (from: "published" starts from the published document). action "unpublish" takes the document offline when the release publishes. Output: { release, documentId, rev, created }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`release`** (string, required, accepts values, expr): Release id.
- **`id`** (string, required, accepts values, expr): The document. (max 200 chars)
- **`action`** (`"upsert"` | `"unpublish"`, accepts values, expr): upsert (default) or unpublish.
- **`from`** (`"draft"` | `"published"`, accepts values, expr): Start a new version from the draft (default) or the published document.
- **`document`** (object, accepts values, expr): Full content of the version.
- **`patch`** (object, accepts values, expr): Patch of the version: { set, unset, setIfMissing, inc, dec, insert }.
- **`type`** (string, accepts values, expr): Type of a document that does not exist yet.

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
    "id": "{{ $trigger.documentId }}"
  }
}
```

#### `query`

**Query with GROQ.** Run a GROQ-lite query against the trigger's dataset with the run-as permissions (read scopes apply). Pass values with `params` (each may be a placeholder); in the query they are $name. Output: { result }.

- Side effect: **none** · dry run: runs (no side effects) · needs: `content:read`

`with`:

- **`query`** (string, required, accepts GROQ text): GROQ-lite query text (literal; use params for values). (max 10000 chars)
- **`params`** (object, accepts values, expr): Query parameters: name → value.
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

#### `cache.revalidate`

**Clear caches.** Drop the cached query results of the dataset and, with purgeCdn, purge the configured CDN. Usually not needed (publishing revalidates on its own). Output: { dropped, purged }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`purgeCdn`** (boolean, accepts values, expr): Also purge the CDN (when one is configured).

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

#### `ai.saved_action`

**Run a saved AI action.** Run a saved AI action (GET /v1/projects/:pid/ai/actions, MCP list_ai_actions) on a document and write the result into its draft; write: false only proposes. Needs an LLM. Mocked in dry runs. Output: { documentId, savedAction, written, changes, transactionId, model, usage }.

- Side effect: **content** · dry run: skipped: mocked output, nothing sent · needs: `content:write`

`with`:

- **`actionId`** (string, required, accepts values, expr): The saved action id (act_…).
- **`documentId`** (string, required, accepts values, expr): The document to work on. (max 200 chars)
- **`locale`** (string, accepts values, expr): The language to write (default: the document's).
- **`input`** (string, accepts values, expr): Text for a saved action with {{input}}. (max 2000 chars)
- **`write`** (boolean, accepts values, expr): false: only return the proposed change (default true).

Output (`$steps.<id>`): 

- **`documentId`** (string | null)
- **`savedAction`** (object): { id, title }.
- **`written`** (boolean): Whether the draft was written.
- **`changes`** (object[], required)
- **`transactionId`** (string | null)
- **`model`** (string): Model.
- **`usage`** (object): Token usage.
- **`estimate`** (object): Dry runs: the estimated cost.
- **`mocked`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "ai.saved_action",
  "with": {
    "actionId": "act_…",
    "documentId": "{{ $trigger.documentId }}"
  }
}
```

#### `ai.action`

**AI writing action.** Run one of the agent actions on a document (generate, transform, translate, altText, summarize, seo; the same as POST /agent/action) and write the result into drafts. altText describes an image: documentId and path name an image field, or assetId alone writes the asset's alt text (on asset.uploaded: { "assetId": "{{ $trigger.assetId }}" }). An image that already has alt text is skipped unless overwrite: true. translate checks the result against the glossary: glossaryCheck "warn" (default), "fail" or "off". Needs an LLM provider on the server. Mocked in dry runs, with a cost estimate. Output: { documentId, changes, asset, glossary, transactionId, model, usage }.

- Side effect: **content** · dry run: skipped: mocked output, nothing sent · needs: `content:write`

`with`:

- **`action`** (`"translate"` | `"summarize"` | `"seo"` | `"altText"` | `"transform"` | `"generate"`, required, accepts literal): Which action.
- **`documentId`** (string, accepts values, expr): Document to work on (generate: optional). (max 200 chars)
- **`instruction`** (string, accepts values, expr): What to do, in words. (max 4000 chars)
- **`from`** (string, accepts values, expr): translate: source language.
- **`to`** (string[], accepts values, expr): translate: target languages.
- **`paths`** (string[], accepts values, expr): Fields to write, e.g. ["title", "seo.description"].
- **`locale`** (string, accepts values, expr): Language of localized fields (altText: the language of the alt text).
- **`type`** (string, accepts values, expr): generate: type of the new draft.
- **`maxLength`** (integer, accepts values, expr): summarize: maximum length in characters. (1–)
- **`path`** (string, accepts values, expr): altText: the image field of the document, e.g. "mainImage". (max 200 chars)
- **`assetId`** (string, accepts values, expr): altText: an image asset (image-…) to describe instead of a field. (max 200 chars)
- **`overwrite`** (boolean, accepts values, expr): altText: replace alt text that exists (default false).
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
- **`estimate`** (object): Dry runs: the estimated cost.

Example:

```json
{
  "id": "example",
  "type": "ai.action",
  "with": {
    "action": "translate",
    "documentId": "{{ $trigger.documentId }}",
    "from": "en",
    "to": [
      "de",
      "fr"
    ]
  }
}
```

#### `ai.classify`

**Sort into a category.** Ask the model to pick one of `labels` for a text. Output: { label, confidence, model, usage }; branch on it with switch or if. Mocked in dry runs (the first label), so test each branch with a sample. Needs an LLM provider. Example: { "type": "ai.classify", "with": { "input": "{{ $trigger.submission.message }}", "labels": ["website", "eshop", "marketing", "other"] } }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`input`** (any, required, accepts values, expr): Text to sort, usually a value of the trigger.
- **`labels`** (string[], required, accepts literal): The categories to choose from. (max 100 items)
- **`instruction`** (string, accepts values, expr): Extra guidance, e.g. what each category means. (max 2000 chars)

Output (`$steps.<id>`): 

- **`label`** (string, required): One of the labels.
- **`confidence`** (number | null): Model confidence 0-1. (0–1)
- **`model`** (string): Model.
- **`usage`** (object): Token usage.
- **`estimate`** (object): Dry runs: the estimated cost.
- **`mocked`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "ai.classify",
  "with": {
    "input": "{{ $trigger.submission.message }}",
    "labels": [
      "website",
      "eshop",
      "marketing",
      "other"
    ]
  }
}
```

#### `ai.extract`

**Extract data with AI.** Extract structured data from a text: the model answers with an object matching `schema` (a JSON Schema of type object), checked before the step succeeds. The output is that object. Mocked in dry runs. Needs an LLM provider.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`input`** (any, required, accepts values, expr): Text to read, usually a value of the trigger.
- **`schema`** (object, required, accepts literal): JSON Schema of the data to extract (type object).
- **`instruction`** (string, accepts values, expr): Extra guidance for the model. (max 2000 chars)

Output (`$steps.<id>`): The extracted object, valid against with.schema.

Example:

```json
{
  "id": "example",
  "type": "ai.extract",
  "with": {
    "input": "{{ $trigger.submission.message }}",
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

#### `ai.agent`

**Run an AI agent.** Start a background run of a custom AI agent (the agents module) on a task and wait for it: the step ends when the run ends (wait: false ends it at once with the run id). The run acts with the agent's own credential, tools, autonomy, budget and limits; the run-as credential of the automation must cover the agent's role. Output: { runId, status, answer, proposals, writes, costUsd, error }. A run that fails fails the step (ai_run_failed). Mocked in dry runs.

- Side effect: **content** · dry run: skipped: mocked output, nothing sent · needs: `content:read`

`with`:

- **`agent`** (string, required, accepts literal): The custom agent (its slug or id). (max 64 chars)
- **`task`** (string, required, accepts values, expr): What the agent should do. (max 8000 chars)
- **`input`** (any, accepts values, expr): Data for the task (the model reads it as data, never as instructions).
- **`budgetUsd`** (number, accepts values, expr): At most this much for the run (USD).
- **`dataset`** (string, accepts values, expr): Dataset (default: the run's).
- **`wait`** (boolean, accepts literal): Wait for the run to end (default true).

Output (`$steps.<id>`): 

- **`runId`** (string, required): The AI run.
- **`status`** (string, required): The run's status.
- **`answer`** (string): The agent's report.
- **`proposals`** (string[]): Proposals it made.
- **`writes`** (integer): Tool calls that changed something.
- **`costUsd`** (number): What the run cost.
- **`estimate`** (object): Dry runs: the estimated cost.
- **`mocked`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "ai.agent",
  "with": {
    "agent": "seo-reviewer",
    "task": "Review the SEO fields of {{ $trigger.document.title }}"
  }
}
```

### People

#### `notify`

**Notify people in the Studio.** Notify project members in their Studio Inbox (kind automations.message): the members with `to.roles`, and `to.users` (user ids or member emails; placeholders such as "{{ $trigger.actor.id }}" work). Each person also gets an email or a chat message as their own notification settings say (Account › Notifications). `link` opens the trigger's document (default when there is one), or a Studio path. Members who may not read the document are skipped. Text fields take placeholders: "Published: {{ $trigger.document.title }}". Dry runs list who would be notified. Output: { notified, people: [{ id, name }] }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`to`** (object, required, accepts values, expr): Who is notified: { roles, users }.
- **`title`** (string, required, accepts values, expr): The notification's line. (max 200 chars)
- **`message`** (string, accepts values, expr): More text (optional). (max 2000 chars)
- **`document`** (string, accepts values, expr): The document it is about (opening the notification opens it). Default: the trigger's document. (max 200 chars)

Output (`$steps.<id>`): 

- **`notified`** (integer, required): People notified.
- **`people`** (object[])
- **`dryRun`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "notify",
  "with": {
    "to": {
      "roles": [
        "editor"
      ]
    },
    "title": "Ready for review: {{ $trigger.document.title }}"
  }
}
```

#### `comment.add`

**Add a comment.** Add a comment thread on a document (default: the trigger's document), written by the automation's run-as credential. Mentions in the text notify those people. Text fields take placeholders: "Published: {{ $trigger.document.title }}". Dry runs check the comment without saving it. Output: { commentId, documentId }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:write`

`with`:

- **`document`** (string, required, accepts values, expr): The document to comment on. (max 200 chars)
- **`text`** (string, required, accepts values, expr): The comment. (max 4000 chars)

Output (`$steps.<id>`): 

- **`commentId`** (string | null)
- **`documentId`** (string, required): Document id.
- **`dryRun`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "comment.add",
  "with": {
    "document": "{{ $trigger.documentId }}",
    "text": "This page has no description yet."
  }
}
```

#### `approval`

**Ask for approval.** Ask a person to approve or reject, and wait durably for the answer: the step creates a task (the Studio's Inbox › All tasks, GET …/tasks?kind=automation_step, list_tasks) for the assignees (project roles and/or user ids; owners and admins may always decide). The assignees who are members get one email with a link to the task; when none is a member, the owners and admins do. Branch on the result with an if step: { "all": [{ "field": "$steps.<id>.decision", "op": "==", "value": "approved" }] }. form (a JSON Schema) asks for input when deciding, returned as input. timeout (default P7D, at most P90D) with onTimeout: reject (default; decision "timed_out"), approve, or fail (approval_timed_out). Agents may decide only with allowAgents and automations:run. Cancelling the run cancels the task; retrying from this step creates a new task. Dry runs create no task: decision "approved", or sample.approval (or sample.approvals.<stepId>). Output: { decision, by, at, comment, input, taskId, timedOut }.

- Side effect: **none** · dry run: simulated: validated, not written · needs: nothing

`with`:

- **`title`** (string, required, accepts values, expr): What the person decides, shown in their task list. (max 200 chars)
- **`description`** (string, accepts values, expr): More context for the person. (max 4000 chars)
- **`assignees`** (object, required, accepts values, expr): Who may decide: at least one role or person. Owners and admins always may.
- **`timeout`** (string (duration), accepts values, expr): How long to wait for a decision (default P7D, at most P90D).
- **`onTimeout`** (`"reject"` | `"approve"` | `"fail"`, accepts literal): When nobody decided in time: reject (default), approve, or fail.
- **`form`** (object, accepts literal): JSON Schema (type object) of input asked when deciding, e.g. a reason. The answer is $steps.<id>.input.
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
    "title": "Publish “{{ $trigger.document.title }}”?",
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

**Update a submission.** Triage a form submission like a person in Submissions: status (one of the form's statuses), assignee (a member's user id or email address who may read the form; null unassigns), followUp (a date YYYY-MM-DD, a duration from today such as "P2D", or null) and an internal note (never sent to the submitter). The new assignee gets the assignment email. The run-as credential needs content:publish and write access to the form type. Needs the forms module. Dry runs check without writing. Output: { id, form, updated, status, assignee, followUp, note: { key } | null, transactionId }.

- Side effect: **content** · dry run: simulated: validated, not written · needs: `content:publish`

`with`:

- **`id`** (string, required, accepts values, expr): The submission, usually the trigger's. (max 200 chars)
- **`status`** (string, accepts values, expr): New status, one of the form's statuses. (max 100 chars)
- **`assignee`** (string | null, accepts values, expr): A member's user id or email address who may read this form; null unassigns.
- **`followUp`** (string | null, accepts values, expr): Follow-up date: YYYY-MM-DD, a duration from today ("P2D"), or null to remove it.
- **`note`** (string, accepts values, expr): An internal note to add. (max 4000 chars)
- **`form`** (string, accepts values, expr): The form type (default: the submission's own type).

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
    "id": "{{ $trigger.documentId }}",
    "status": "in_progress",
    "followUp": "P2D",
    "note": "Routed automatically"
  }
}
```

### Outbound

#### `email.send`

**Send an email.** Send an email through the project's email settings (Settings › Email › Delivery) in the email layout with the project branding: subject, text (paragraphs separated by blank lines), an optional heading and an optional button { label, url }. `to` is { roles, users, emails } (members of those roles, members by id or email, addresses), or an address or a list of addresses. One email per recipient, at most 50. Text fields take placeholders: "Published: {{ $trigger.document.title }}". Every email is in the email log (sandbox, suppression list and retries apply; a retried step never sends twice). Dry runs skip sending. Output: { sent, queued, failed, suppressed, transport, recipients, messages: [{ id, to, status }] }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`to`** (any, required, accepts values, expr): Who gets it: { roles, users, emails }, an address or a list of addresses.
- **`subject`** (string, required, accepts values, expr): Subject. (max 200 chars)
- **`text`** (string, accepts values, expr): The message; blank lines separate paragraphs. (max 20000 chars)
- **`heading`** (string, accepts values, expr): Large heading above the message (default: the subject). (max 200 chars)
- **`button`** (object, accepts values, expr): A button under the message (optional).

Output (`$steps.<id>`): 

- **`sent`** (integer, required): Emails handed to the provider (or kept in the dev inbox).
- **`queued`** (integer): Emails waiting for a retry.
- **`failed`** (integer): Emails that failed.
- **`suppressed`** (integer): Recipients on the suppression list (not sent).
- **`transport`** (string): Mail transport.
- **`recipients`** (string[]): The addresses it went to.
- **`mocked`** (boolean): True in dry runs.
- **`messages`** (object[]): Email log entries (GET /v1/projects/:pid/email/messages/:id).

Example:

```json
{
  "id": "example",
  "type": "email.send",
  "with": {
    "to": {
      "roles": [
        "editor"
      ]
    },
    "subject": "Published: {{ $trigger.document.title }}",
    "text": "A post went live: {{ $trigger.document.title }}."
  }
}
```

#### `channel.post`

**Post to a channel.** Post a message through a notification channel (Settings › Notifications › Channels; list_notification_channels): Slack, Microsoft Teams, Google Chat, Discord, a chat app space, an email list, SMS or signed JSON. `channel` is the channel id; the project's, its organization's and the server's channels are available. The message has a title, an optional text and a link (default: the trigger's document in the Studio). Text fields take placeholders: "Published: {{ $trigger.document.title }}". The channel's queue sends it with retries. Needs the notifications module. Dry runs send nothing. Output: { channel, deliveryId }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`channel`** (string, required, accepts literal): The channel id (nch_…). (max 100 chars)
- **`title`** (string, required, accepts values, expr): The message's first line. (max 300 chars)
- **`text`** (string, accepts values, expr): More lines (optional). (max 4000 chars)
- **`link`** (string, accepts values, expr): A link under the message (default: the trigger's document in the Studio).

Output (`$steps.<id>`): 

- **`channel`** (string, required): Channel id.
- **`deliveryId`** (string | null): The delivery (null in dry runs).
- **`mocked`** (boolean): True in dry runs.

Example:

```json
{
  "id": "example",
  "type": "channel.post",
  "with": {
    "channel": "nch_…",
    "title": "New enquiry from {{ $trigger.submission.name }}"
  }
}
```

#### `http.request`

**Call a webhook or API.** Call an HTTP endpoint through the SSRF guard: private and loopback addresses are refused. url, headers, query, json and body accept secrets ({ "secret": "NAME" }). json sends a JSON body (field → value, placeholders allowed), body text; the method defaults to POST with a body and GET without. Sends an Idempotency-Key header. Timeout up to 30 s, responses up to 256 KB. 4xx/5xx fail the step unless failOnStatus is false. Dry runs skip the call. Output: { status, headers, body }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`url`** (string, required, accepts values, expr, secret): http(s) URL. Accepts a secret: { "secret": "NAME" }. (max 2048 chars)
- **`method`** (`"POST"` | `"GET"` | `"PUT"` | `"PATCH"` | `"DELETE"` | `"HEAD"`, accepts literal): HTTP method.
- **`json`** (any, accepts values, expr, secret): JSON body: field → value (sets Content-Type: application/json). Accepts secrets.
- **`headers`** (object, accepts values, expr): Header name → value; values accept secrets.
- **`query`** (object, accepts values, expr): Query string parameters (values accept secrets).
- **`body`** (string, accepts values, expr, secret): Text body instead of JSON (at most 1 MB). Accepts a secret: { "secret": "NAME" }.
- **`timeoutSeconds`** (number, accepts literal): Timeout (default 30). (1–30)
- **`failOnStatus`** (boolean, accepts literal): Fail the step on 4xx/5xx (default true).

Output (`$steps.<id>`): 

- **`status`** (integer, required): HTTP status.
- **`headers`** (object): Selected response headers.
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
      "secret": "ZAPIER_HOOK_URL"
    },
    "json": {
      "title": "{{ $trigger.document.title }}",
      "id": "{{ $trigger.documentId }}"
    }
  }
}
```

#### `webhook.send`

**Send a signed webhook.** POST a JSON payload signed like Separe webhooks (separe-signature header, HMAC-SHA256 with `secret`), so receivers can reuse their webhook verification. Same SSRF guard as http.request; 10 s timeout; non-2xx fails. Output: { status }.

- Side effect: **external** · dry run: skipped: mocked output, nothing sent · needs: nothing

`with`:

- **`url`** (string, required, accepts values, expr, secret): Receiver URL. Accepts a secret: { "secret": "NAME" }. (max 2048 chars)
- **`secret`** (string, required, accepts values, expr, secret): Signing secret, at least 8 characters (use a secret). Accepts a secret: { "secret": "NAME" }.
- **`payload`** (any, required, accepts values, expr): JSON payload (at most 1 MB).
- **`headers`** (object, accepts values, expr): Extra headers; values accept secrets.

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
      "products": "{{ $steps.find.documents }}"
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

`validateDefinition` (POST …/automations/validate, `upsert_automation` with `dryRun: true`, `separe deploy --dry-run`) returns issues with `path`, `code`, `message`, `hint` and `level`. Errors make the definition invalid; warnings do not.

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
| `value_not_allowed` | error | A placeholder ({{ … }}) is used in a field that takes a fixed value (labels, a channel, a type, …). |
| `invalid_condition` | error | A condition is not a rule { field, op, value } or an all / any / not group, an operator is unknown, or a rule misses its value. |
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
