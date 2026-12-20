# The automation format

An automation is JSON: one **trigger**, a list of **steps**, optional **settings**. Values in a step's `with` are JSON; text takes values as `{{ $trigger.document.title }}`; conditions are rules (`{ "field", "op", "value" }`); `{ "expr": "<GROQ-lite>" }` is for what those cannot say. The Studio draws the same JSON as a canvas with a form for every step, so what you save is what people see and can change: prefer values in text and rules, which show as chips and rule rows, over expressions, which show as code. Every field: [Automation reference](../../../docs/reference/automations.md); concepts: [Automations](../../../docs/guides/automations.md#concepts).

Do not guess field names: `list_automation_step_types` returns the format, every step type (its `with` schema, output, needs, side effect, dry-run behaviour, an example) and every trigger type with the fields of `$trigger`. Pass `types` to fetch only the ones you need.

## Skeleton

```json
{
  "id": "big-leads",
  "title": "Big leads to Slack",
  "trigger": { "type": "form.submitted", "form": "contact", "filter": { "all": [{ "field": "$trigger.submission.budget", "op": ">=", "value": 10000 }] } },
  "steps": [
    { "id": "lead", "type": "content.create", "title": "Create the lead", "with": { "type": "lead", "document": { "name": "{{ $trigger.submission.name }}" } } },
    { "id": "tell", "type": "notify", "title": "Tell sales", "with": { "to": { "roles": ["editor"] }, "title": "New lead: {{ $trigger.submission.name }}" } }
  ],
  "settings": { "alerts": { "afterFailures": 3, "notify": { "roles": ["admin"] } } }
}
```

## Triggers

- `{ "type": "form.submitted", "form": "contact", "filter": { "all": [{ "field": "$trigger.submission.budget", "op": ">=", "value": 10000 }] } }`. `filter` is a condition on `$trigger` (rules, or GROQ text); when it is false no run starts.
- Content: `content.changed` (events), `content.matches` (fires once when a document starts matching a `condition`), `date.relative` (`field` and `offset` like `"P1D"`).
- Also `schedule`, `manual` (a button, `on: ["document"]` with `types`; `on: ["automation"]` is also offered in the Studio's ⌘K palette), `incoming` (an HTTP call), `mcp` (an agent starts it) and `submission.assigned` (a submission gets an assignee: `$trigger.assignee`, `$trigger.previous`).
- `incoming`: enabling returns the hook URL with its secret key once. Hand it to the user for the calling tool; never put it in content. A lost or leaked key: `rotate_automation_hook_key` (confirm) gives a new one and the old URL stops working.

- **Signed `incoming` hooks** (shops, ATS, payment services): `"signature": { "scheme": "shopify" }` (or `github`, `stripe`, `standard`, `separe`, or `hmac` with `header`, `encoding`, `prefix`, `timestampHeader`). Enabling creates a signing secret and returns it once; a sender that makes its own secret (Shopify, Stripe) needs it set: ask the user to paste it under **Signing secret** in the trigger panel, or call `rotate_automation_hook_key` with `signingSecret: true` and `secret` only when the user gives it to you for that purpose. Never repeat a secret back in a message. Wrong or old signatures get `401 hook_signature_invalid` / `hook_signature_expired`; a repeated request starts no second run.

Guides: [Triggers](../../../docs/guides/automations/flows.md#triggers), [Signed incoming hooks](../../../docs/guides/automations/flows.md#signed-incoming-hooks).

## Steps and flow

- Steps run in list order. `if` lists step ids in `then`/`else`, `switch` in `cases`/`default`, `forEach` in `body`; those steps run only in that branch.
- `parallel` lists `branches` (a list of step-id lists) that run at the same time; their outputs are available after the parallel step, never in a sibling branch.
- `next: "<id>"` jumps forward; jumps never go backwards and never leave a parallel branch.
- **Waiting**: `delay` waits for a time, `approval` for a person's decision (a task in the Inbox), `waitFor` for an event (`{ "event": { "type": "submission.status", "form": "contact" }, "filter": "$event.documentId == $trigger.documentId", "timeout": "P2D" }`). Waits are durable. Give `approval` and `waitFor` a timeout and handle it (`decision == "timed_out"`, `timedOut`).
- **Loops**: `forEach` with `with.concurrency` (1-10) processes several items at once; results stay in item order.
- **Find, then act on each**: `content.find` (`{ type, where, sort, limit }`) gives `documents`, `count` and `first`; a `forEach` with `items: "{{ $steps.find.documents }}"` reads each one as `$item`.
- **Tell people**: `notify` (a Studio notification, and an email as their settings say), `channel.post` (a notification channel from Settings › Notifications: Slack, Teams, Google Chat, Discord, an email list or SMS; `{ channel, title, text?, url? }`), `comment.add` (`{ documentId?, text }`, a comment as the automation) and `email.send`.
- **One document per key**: `content.upsert` (`{ type, matchBy, document }`) creates the document or updates the one whose unique `matchBy` field (an email) has the same value, so repeated forms or webhooks never create duplicates. The field needs `"validation": { "unique": true }`.
- **A repeating page template** (weekly meeting notes): a `schedule` trigger (`{ "cron": "30 8 * * 1", "timezone": "Europe/Bratislava" }`) and the step `content.from_template` (`{ template, parent?, attributes?, publish? }`). The template's `"@today"` becomes the day; `"@me"` stays empty (an automation is nobody). Find the id with `list_templates { type }`. Guide: [Repeat a template](../../../docs/guides/notion-style-pages/templates.md#repeat-a-template).

Guide: [Flow: branches, jumps and errors](../../../docs/guides/automations/flows.md#flow-branches-jumps-and-errors).

## Values in text, rules and people

- **Values in text**: any text value can hold `{{ <expression> }}`, for example `"Published: {{ $trigger.document.title }}"`. A value that is only one placeholder keeps its type (a number, a list, an object): `"{{ $steps.find.documents }}"`. `\{{` writes the braces themselves. The Studio shows each placeholder as a chip.
- **Rules**: a condition (`if`, `filter`, a trigger's `filter`, `content.matches` `condition`, `content.find` `where`, `waitFor` `filter`) is `{ "field": "<expression>", "op": "<op>", "value": … }`, or groups `{ "all": [ … ] }`, `{ "any": [ … ] }`, `{ "not": … }`. Operators: `==` `!=` `contains` `notContains` `startsWith` `endsWith` `empty` `notEmpty` `>` `>=` `<` `<=` `in` `notIn` `before` `after` `olderThan` `newerThan` `changed`. `value` may hold placeholders; `olderThan`/`newerThan` take a duration (`"P7D"`). In `content.find` `where` and `content.matches` `condition`, `field` is the document's own field (`"description"`). GROQ text still works where a rule cannot say it.
- **People**: `email.send` and `notify` take `to: { "roles": ["editor"], "users": ["<user id or {{ … }}>"], "emails": ["a@example.com", "{{ $trigger.submission.email }}"] }` (`notify` has no `emails`). Roles and people come from the project's members.

## Expressions

- Expressions read `$trigger`, `$steps.<id>` (outputs of steps that already ran on every path), `$vars.<name>` (every key of a `set` step's `with`), `$item` and `$index` (inside `forEach`).
- Quotes inside GROQ strings are escaped in JSON: `{ "expr": "$steps.classify.label == \"eshop\"" }`.

Guide: [Expressions](../../../docs/guides/automations/flows.md#expressions).

## Secrets

`{ "secret": "SLACK_WEBHOOK_URL" }` in URL and header fields. Never put a secret value into a definition, a document or a message. If a secret does not exist, ask the user to add it under Automations › Secrets. Guide: [Secrets](../../../docs/guides/automations/runs-and-security.md#secrets).

## Side effects

- Content steps write documents with the automation's run-as permissions; `http.request`, `webhook.send` and `email.send` call out. Keep definitions to what the user asked for.
- `email.send` goes through the project's email settings and lands in the email log (`list_email_messages` with `runId`). While building, ask the user to turn on the email sandbox (`update_settings` with section `email` and `sandbox`) so test runs only reach them.
- AI steps (`ai.classify` and others) use the server LLM and cost money. `test_automation` mocks them and returns what they would cost: `estimate` on each step and `aiEstimate` (`usd`, `maxUsd`, `priced`) on the run. Tell the user the figure before they enable an automation that runs AI over many items; `priced: false` means the model has no price in Server admin › AI.
- **Alt text**: `ai.action` with `{ "action": "altText", "documentId": …, "path": "mainImage" }` (an image field) or `{ "action": "altText", "assetId": { "expr": "$trigger.assetId" } }` (on `asset.uploaded`). An image field with its own `alt` field gets it in the draft; otherwise the asset gets it (needs `assets:write`). Images that have alt text are skipped unless `overwrite: true`.
- **Translations** (`ai.action` translate) are checked against the glossary: `glossaryCheck` `warn` (default; read `$steps.<id>.glossary.passed` and send failures to an `approval`), `fail` (`glossary_violation`, nothing written) or `off`.
- **Submission triage**: `submission.update` (`{ id, status?, assignee?, followUp?, note? }`, the forms module) assigns and updates a form submission like a person in Submissions. `assignee` is a member's user id or email address; `followUp` a date or `"P2D"`. The run-as credential needs `content:publish` and the form type.
- `ai.agent` (the agents module) starts a background run of a custom agent (`{ agent, task, input?, dataset?, budgetUsd?, wait? }`) and waits for it; its output is `{ runId, status, answer, proposals, writes, costUsd }`, and a failed run fails the step (`ai_run_failed`). The run-as credential must cover the agent's role. A schedule trigger with one `ai.agent` step runs an agent on a timetable. Dry runs mock it. See [Custom AI agents](../../../docs/guides/custom-agents.md#automations-and-schedules).

## Plugin steps

Types named `plugin:<plugin>/<step>` come from server plugins enabled in the project (`list_automation_step_types` lists them with `plugin: { name, title }`). Use them like built-in steps; secrets go only into the fields their schema marks as accepting secrets. If validation says `unknown_step_type` with "Enable the plugin …", ask an admin to enable it (Settings › Modules & plugins, or `update_settings { section: "plugins", value: { "<name>": true } }`); do not swap in a different step silently. Guide: [Plugin steps](../../../docs/guides/automations/flows.md#plugin-steps).

## Validation issues you will meet

`upsert_automation` with `dryRun: true` returns issues with `level`, a `path` and usually a `hint`. Fix every `error`:

| Code | Meaning |
|---|---|
| `step_not_run` | `$steps.x` is read before step `x` ran on every path. Move the step, or read it inside the same branch. |
| `unknown_trigger_field` | A misspelt `$trigger` field, such as `submision`. |
| `groq_syntax` | Usually unescaped quotes. |
| `unknown_field` | With the hint "Put … inside with": a `with` field written on the step itself. |
| `unknown_step_type` | A typo, or a plugin step whose plugin is off. |
| `alert_secret_missing` | A warning: the alert webhook's secret `ALERTS_WEBHOOK_SECRET` is not set yet. |
| `invalid_condition` | A rule without a `field`, an unknown `op`, or an operator without the value it needs. |
| `value_not_allowed` | A value outside the field's choices (an unknown role, event or status). |

Also read `needs` (permissions the steps use; `publish: true` adds `content:publish`) and `sideEffects`.

## Automations as code

For automations kept in a repository, each automation is a JSON file in `automations/` (`<id>.json`; another folder: `automations` in `separe.config.ts`). A file with `"enabled": true` turns the automation on. The user deploys them with the other parts of the repository:

```bash
npx separe pull automations     # the server's automations as files, once
npx separe deploy --dry-run     # validates every file and shows what would change
npx separe deploy               # saves them
```

A test run of a saved automation is the MCP tool `test_automation`, or `npx separe api POST automations/dry-run --data '{"id": "<id>"}'`. People decide approval tasks in the Studio's Inbox, or over HTTP: `npx separe api GET tasks --query kind=automation_step` lists them and `npx separe api POST tasks/decide --data '{"ids": ["<taskId>"], "decision": "approve"}'` decides one. Reference: [CLI: deploy](../../../docs/reference/cli/content.md#deploy); guide: [Config as code](../../../docs/guides/automations.md#config-as-code).
