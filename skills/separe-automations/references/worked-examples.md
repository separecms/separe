# Worked examples

Two requests taken from a sentence to an enabled automation: the steps every automation goes through (map, look up, write, validate, dry-run, save, enable), shown on real definitions. Format details: [format](format.md); runs and failures: [runs-and-failures](runs-and-failures.md). More examples against the demo project: [Automations guide](../../../docs/guides/approvals.md#example-approve-before-publishing-against-the-seed).

## Big leads to Slack

> "When a contact form has a budget over 10k, create a lead and post to Slack."

**1. Map the sentence.** "contact form" → trigger `form.submitted` with `form: "contact"`. "budget over 10k" → `filter`. "create a lead" → `content.create` of type `lead` (check the fields with `get_schema`). "post to Slack" → `http.request` to a Slack incoming-webhook URL kept as a secret.

**2. Look up the parts.** `list_automation_step_types` with `types: ["form.submitted", "content.create", "http.request"]`. The trigger's `$trigger` has `submission` (the form fields), `form` and `submissionId`.

**3. Write the JSON.**

```json
{
  "id": "big-leads",
  "title": "Big leads to Slack",
  "trigger": { "type": "form.submitted", "form": "contact", "filter": "$trigger.submission.budget > 10000" },
  "steps": [
    { "id": "lead", "type": "content.create", "title": "Create the lead",
      "with": { "type": "lead", "publish": true,
        "document": { "expr": "{ \"name\": $trigger.submission.name, \"email\": $trigger.submission.email, \"budget\": $trigger.submission.budget }" } } },
    { "id": "slack", "type": "http.request", "title": "Post to Slack",
      "with": { "method": "POST", "url": { "secret": "SLACK_WEBHOOK_URL" },
        "json": { "expr": "{ \"text\": \"New lead: \" + $trigger.submission.name + \" (budget \" + string($trigger.submission.budget) + \")\" }" } } }
  ]
}
```

**4. Validate.** `upsert_automation` with the definition and `dryRun: true`. Fix every issue with `level: "error"`; each has a `path` and usually a `hint`. Typical ones:
- `step_not_run`: `$steps.x` is read before step `x` ran on every path. Move the step, or read it inside the same branch.
- `unknown_trigger_field`: a misspelt `$trigger` field, e.g. `submision`.
- `groq_syntax`: usually unescaped quotes.
- `unknown_field` with the hint "Put … inside with": a `with` field written on the step itself.

Also read `needs` (permissions the steps use; `publish: true` adds `content:publish`) and `sideEffects`.

**5. Dry-run on a real submission.** Find one: `list_submissions` for the contact form, pick one with a large budget, and pass its fields as the sample. Content triggers take `documentId` instead.

`test_automation` with `{ "definition": …, "sample": { "form": "contact", "documentId": "<submission id>", "submission": { "name": "Ada", "email": "ada@example.com", "budget": 25000 } } }`

Check each step: `lead` should be `simulated` (validated against the lead schema, not saved), `slack` `skipped` (nothing is sent over MCP). AI steps are mocked too (`ai.classify` returns its first label), so dry-run each branch with a matching sample. Read the step inputs: is the Slack text what the user wants? Is the lead complete? Also dry-run a sample under the threshold and confirm the filter stops it. Show the user the result in plain words.

**6. Save the draft.** `upsert_automation` with the definition. When you change an existing automation, pass `ifVersion` (the `draftVersion` from `get_automation`) so you never overwrite someone's edit; on `version_mismatch`, read it again and reapply your change. `invalid_automation` returns the same issues as validation.

**7. Enable.** Only when the user asked for it: `set_automation_enabled` with `id` and `enabled: true`. Enabling needs every permission the steps use and every secret they reference (`secret_missing` names the one to add). If the result has `approval.state: "pending"` or the call returns `approval_required`, a person must approve it (external or destructive steps under your policy); tell the user and do not retry. Then explain what will happen from now on, and that the `SLACK_WEBHOOK_URL` secret must exist.

## Approval before publishing

> "Before a post goes live, an admin has to approve it. If they reject it, tell the author why."

**1. Map the sentence.** "before a post goes live" → the author asks for it: a `manual` trigger with a button on posts (`on: ["document"]`, `types: ["post"]`). "an admin has to approve" → an `approval` step with `assignees: { roles: ["admin"] }`. "tell the author why" → a `form` asking for a reason, and an `email.send` in the rejected branch. "goes live" → `content.publish` in the approved branch. Start from the example **Approve before publishing** ([examples](examples.md#approve-before-publishing)), which has the first half.

**2. Look up the parts.** `list_automation_step_types` with `types: ["manual", "approval", "if", "content.publish", "email.send"]`. The approval output is `{ decision, by, at, comment, input, taskId, timedOut }`; `decision` is `approved`, `rejected` or `timed_out`.

**3. Write the JSON.**

```json
{
  "id": "approve-before-publishing",
  "title": "Approve before publishing",
  "trigger": { "type": "manual", "on": ["document"], "types": ["post"] },
  "steps": [
    { "id": "approve", "type": "approval", "title": "Ask an admin",
      "with": {
        "title": { "expr": "\"Publish “\" + coalesce($trigger.document.title, $trigger.documentId) + \"”?\"" },
        "assignees": { "roles": ["admin"] },
        "form": { "type": "object", "properties": { "reason": { "type": "string", "title": "Reason (shown to the author)" } } },
        "timeout": "P3D"
      } },
    { "id": "approved", "type": "if", "with": { "condition": { "expr": "$steps.approve.decision == \"approved\"" } },
      "then": ["publish"], "else": ["tellAuthor"] },
    { "id": "publish", "type": "content.publish", "with": { "id": { "expr": "$trigger.documentId" } } },
    { "id": "tellAuthor", "type": "email.send",
      "with": { "to": ["author@example.com"], "subject": { "expr": "\"Not published: \" + $trigger.document.title" },
        "text": { "expr": "coalesce($steps.approve.input.reason, $steps.approve.comment, \"Nobody approved it within three days.\")" } } }
  ]
}
```

Ask the user for the author's address (or read it from the document, e.g. `$trigger.document.author->email`, when the schema has it).

**4. Validate.** `upsert_automation` with `dryRun: true`. Typical issues: an `assignees` without roles or users, a `timeout` over `P90D`, `$steps.approve` read before the approval step.

**5. Dry-run both branches.** A dry run creates no task and does not wait. `test_automation` with `{ "definition": …, "documentId": "<a real post id>" }` answers `approved` (the `publish` step is `simulated`). Then with a sample that rejects: `{ "sample": { "documentId": "<post id>", "document": { "title": "Spring sale" }, "approval": { "decision": "rejected", "input": { "reason": "Prices are wrong" } } } }`: `tellAuthor` is `skipped` (nothing sent) and its input shows the email. Show the user both.

**6. Save and enable.** `upsert_automation`, then `set_automation_enabled` with `enabled: true` when the user agrees (an `email.send` step may need a person's approval to enable under your policy).

**7. While it runs.** A run started from the button waits with `waiting: { kind: "approval", taskId }`. `list_tasks` with `kind: ["automation_step"]` shows the task as `step:<taskId>` (with `documentId`, every task about one document). **Do not decide it yourself**: tell the user that an admin decides it in the Studio (Inbox › All tasks). `decide_task` works only when the approval step sets `allowAgents: true`, otherwise it answers `approval_needs_person`; even then, decide only when the user explicitly asks you to, and pass their reason as `comment`.

