---
name: separe-automations
description: Build, test and run Separe automations ("when X happens, do Y") over MCP - the JSON definition with a trigger and steps, values in text ({{ $trigger… }}), condition rules, recipients, GROQ expressions, branches, loops, waits and approvals, plugin steps, secrets, validation, dry runs on real documents, enabling, runs, retries and failure alerts. Use when the user asks for a workflow, rule, notification, approval step, scheduled job, form follow-up, Slack or email message, or any "whenever … then …" behaviour, or asks why an automation failed or what a waiting run waits for. Triggers include notify, channel.post, comment.add, content.find, list_automation_step_types, list_automation_templates, create_automation_from_template, get_automation_version_diff, restore_automation_version, test_automation, upsert_automation, set_automation_enabled, form.submitted, submission.assigned, content.changed, content.upsert, content.from_template, approval, forEach, $trigger, $steps, secret_host_not_allowed.
metadata:
  audience: server
  separe-version: ">=0.93.0"
---

# Separe automations

> **Audience:** server skill, for an agent connected to a Separe server over MCP. Map of skills, packages and agent surfaces: [Ecosystem](../../docs/getting-started/ecosystem.md).

An automation is JSON: one **trigger**, a list of **steps**, optional **settings**. The Studio draws the same JSON as a canvas, so what you save is what people see. Automations are an optional module: their tools appear only while it is on for the project. Guide: [Automations](../../docs/guides/automations.md); every field: [Automation reference](../../docs/reference/automations.md).

## When to Apply

- The user describes a rule: "when a form arrives …", "every Monday …", "before a post goes live …", "if a lead is not answered in two days …".
- Building, changing, enabling or disabling an automation; adding an approval step or a failure alert.
- A run failed, waits, or did something unexpected; an alert is open.
- Automations kept as code in a repository: JSON files in `automations/`, deployed with `separe deploy`.

## Global Rules

1. **Check access first.** `get_project_context`: you need `automations:read` to look, `automations:write` to save, dry-run and enable, `automations:run` to start runs. Without them, say what is missing (`whoami` shows your permissions).
2. **Never guess the format.** `list_automation_step_types` (with `types`) for every trigger and step you use; `get_schema` for the document types the automation reads or writes; `list_automations` so you do not build a duplicate; the [examples](references/examples.md) for a close starting point.
3. **Always validate and dry-run before saving; never enable without the user's go-ahead.** Dry-run every branch with a matching sample, on real documents or submissions.
4. **Write it so people can edit it.** Text with `{{ … }}` values, conditions as rules and recipients as `{ roles, users, emails }` show as forms in the Studio; a GROQ `expr` shows as code. Use an expression only for what values and rules cannot say ([format](references/format.md#values-in-text-rules-and-people)).
5. **Least side effects.** No extra emails, webhooks or publishing the user did not ask for. Draft content (`publish: false`) unless they want it live. Turn on the email sandbox while testing.
6. **A dry run over MCP never sends anything**, and you cannot opt into real sends. If the user wants to test a real send, they tick "really send" for one step in the Studio. `ai: true` on `test_automation` asks the model for real (it costs money; writes stay simulated): use it only when the user wants to see real AI answers.
7. **Approvals are for people.** Never decide an approval task unless the step allows agents and the user asked you to.
8. **Secrets by name only.** `{ "secret": "NAME" }`; never put a secret value into a definition, document or message. Missing secrets are added by a person under Automations › Secrets, together with the hosts each may be sent to (a URL secret goes to its own host); a step that sends a secret elsewhere fails with `secret_host_not_allowed`.
9. **Run-as is bounded.** Automations act with their run-as credential, never more than the person or agent who set them up. `needs` from validation tells you what the steps require.
10. **`approval_required` on save or enable means a person must approve it.** Tell the user and do not retry.
11. **`run_automation` performs real steps.** Use it only when the user asks; test with `test_automation`, or with `run_automation` and `dryRun: true` (the saved draft, nothing performed).
12. **When unsure, read the docs** with `search_docs` and `read_docs`.
13. **Modules decide what exists.** Automations need the `automations` module; form triggers (`form.submitted`, `submission.status`, `submission.assigned`) and the `submission.update` step the `forms` module; AI steps the `ai` module. While one is off, its triggers and steps are not offered, and an AI step in a saved automation fails with `module_disabled`: tell the user which module an admin would turn on (`get_project_context` shows the state of every module), do not work around it.

**Toolsets.** The automation tools are not in the core set: connect with `/mcp?toolsets=core,automations`. Any tool your permissions allow can also be called by name; `get_project_context` lists the toolsets ([Toolsets](../../docs/reference/mcp-tools.md#toolsets)).

## Quick Reference

- [format](references/format.md) - the definition: triggers, steps, values in text, rules and recipients, branches, parallel, waits, loops, expressions, secrets, side effects, plugin steps, validation codes, automations as code
- [examples](references/examples.md) - eight definitions to adapt: publishing, approvals, dates, schedules, translation, form leads, an enquiry assigned to a listing's agent
- [worked-examples](references/worked-examples.md) - two requests taken all the way: a form lead posted to Slack, and approval before publishing with a rejected branch
- [runs-and-failures](references/runs-and-failures.md) - changing a saved automation safely, comparing and restoring versions, runs, waiting runs and why they wait, cancelling, retries, failure alerts, approval tasks

## How to Use

1. **Map the sentence** to a trigger, a filter and steps; check the parts with `list_automation_step_types` and the content types with `get_schema` ([format](references/format.md)).
2. **A template first:** `list_automation_templates` lists ready automations with this project's types, forms and defaults. When one fits, `create_automation_from_template` with `dryRun: true` and `test: {}` previews it (definition, validation, a dry run on the newest matching document); without `dryRun` it saves a draft. Then go on at step 5. Otherwise **write the JSON**, starting from an [example](references/examples.md) when one is close: notify on publish, approve before publishing, unpublish after a date, weekly digest, translate on flag, lead routing, remind if a lead is not answered. Change its id, title, types, fields and addresses to the project's.
3. **`upsert_automation` with `dryRun: true`**: fix every issue with `level: "error"`, read `needs` and `sideEffects`.
4. **`test_automation`** with a real sample per branch (`input` for manual and mcp triggers); content steps come back `simulated`, outgoing calls `skipped`, AI steps mocked with a cost `estimate` (the run's `aiEstimate` is the total). Show the user the step inputs and the estimated AI cost in plain words. `if` and `filter` outputs have `explain` (each check of the condition with the values it read): use it to say why a branch ran, and a test that ends `trigger_filter_false` has `error.explain`.
5. **`upsert_automation`** (with `ifVersion` when changing one), then **`set_automation_enabled`** with `enabled: true` only when the user agrees. Explain what will happen from now on and which secrets must exist.
6. For runs, failures and alerts read [runs-and-failures](references/runs-and-failures.md); for a full walk-through read [worked-examples](references/worked-examples.md).
