---
updated: 2026-12-13
---

# Automations

Build rules of the form "when something happens, do these things". You build them visually in the Studio, and every automation is also plain JSON, so AI agents and config-as-code can read, write, test and run the same thing.

Examples:

- a lead form with a big budget creates a Lead and posts to Slack;
- a product running low on stock calls the ERP;
- a post flagged for translation gets translated;
- an event goes offline the day after it happened.

For outgoing notifications on every publish without steps, [webhooks](../guides/webhooks.md) may be enough.

> **Optional module.** Automations is off until an instance admin turns it on in **Server admin › Modules & plugins**, with `separe-server instance on automations` on the server, or with the `modules` section of MCP `update_settings` with `scope: "instance"`. While it is off, its screens, routes (`404 module_disabled`) and MCP tools are hidden. See [Optional modules](../self-hosting/modules.md).

Every trigger and step type, with all its fields, is in the generated [Automation reference](../reference/automations.md).

**On this page**

- [Pages](#pages)
- [Concepts](#concepts)
- [A first automation](#a-first-automation)
- [For agents](#for-agents)
- [Config as code](#config-as-code)
- [Examples to start from](#examples-to-start-from)

## Pages

- [Automations: triggers, steps and flow](automations/flows.md): triggers, signed incoming hooks, steps and plugin steps, expressions, branches and errors, approvals, waiting for events, parallel work and concurrency.
- [Automations: testing, runs and security](automations/runs-and-security.md): validation, dry runs and cost estimates, saving and enabling, runs, failure alerts, run-as and security, secrets, limits and server settings.
- [Automations in the Studio](automations/studio.md): the builder and its views, testing, enabling and watching runs, running one by hand, branches and waits in the builder, tasks and approvals, alerts.

## Concepts

- **Automation:** one trigger, a list of steps, and settings. It is stored per project as a versioned JSON definition.
- **Trigger:** what starts a run. A content change, a document starting to match a condition, a schedule, a date field, a form submission, a button, an incoming webhook, or an agent call.
- **Step:** one unit of work, such as a condition, a query, a content write, an AI call, an HTTP request or an email. Each has an `id`. Later steps read its output as `$steps.<id>`.
- **Expression:** any value in a step's `with` can be `{ "expr": "<GROQ-lite>" }`, computed at run time. There is no separate expression language, and no JavaScript.
- **Run:** one execution, stored step by step: input, output, error, attempts. Runs survive restarts. They can be retried from the failed step, and cancelled.
- **Dry run:** a test run without side effects. Content writes are validated but not saved, and outbound calls are skipped.
- **Draft and active version:** saving creates a new draft version, and enabling makes a version active. Editing a running automation never changes what runs until you enable again.

## A first automation

"When a contact form arrives with a budget of 10,000 or more, create a Lead and post it to Slack."

1. Write the definition, here as `big-leads.json`:

   ```json
   {
     "id": "big-leads",
     "title": "Big leads to Slack",
     "trigger": { "type": "form.submitted", "form": "contact", "filter": "$trigger.submission.budget >= 10000" },
     "steps": [
       { "id": "lead", "type": "content.create",
         "with": { "type": "lead", "publish": true,
           "document": { "expr": "{ \"name\": $trigger.submission.name, \"email\": $trigger.submission.email, \"budget\": $trigger.submission.budget }" } } },
       { "id": "slack", "type": "http.request",
         "with": { "method": "POST", "url": { "secret": "SLACK_WEBHOOK_URL" },
           "json": { "expr": "{ \"text\": \"New lead: \" + $trigger.submission.name + \" (\" + $steps.lead.id + \")\" }" } } }
     ]
   }
   ```

   - `trigger.filter` decides whether a run starts at all.
   - Steps run in order. `slack` reads the id of the document that `lead` created.
   - The Slack URL is a [secret](automations/runs-and-security.md#secrets), never pasted into the definition.

2. Check it:

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/automations/validate" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d @big-leads.json
   ```

3. Test it with a sample submission:

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/automations/dry-run" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "definition": '"$(cat big-leads.json)"',
          "sample": { "submission": { "name": "Ada", "email": "ada@example.com", "budget": 20000 } } }'
   ```

4. Save it, and enable it:

   ```bash
   curl -X PUT "$SEPARE/v1/projects/$PROJECT/automations/big-leads" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "definition": '"$(cat big-leads.json)"' }'

   curl -X PATCH "$SEPARE/v1/projects/$PROJECT/automations/big-leads" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "enabled": true }'
   ```

## For agents

Agents use the same JSON over MCP. The tools are listed in [MCP tools: automations](../reference/mcp-tools/automations-and-analytics.md#automations). The skill `separe-automations` walks through the flow:

1. `list_automation_step_types` (the format, step and trigger types, with schemas and examples). The skill's examples are close starting points.
2. Write the JSON. Run `upsert_automation` with `dryRun: true` until there are no errors.
3. `test_automation` on a real document or submission. Show the user what would happen.
4. `upsert_automation`, as a draft. Pass `ifVersion` when editing.
5. `set_automation_enabled` with `enabled: true`, or tell the user that it waits for approval.

**Approvals.** A run that waits for an approval (`waiting.kind: "approval"`) waits for a person.

- `list_tasks` with `kind: ["automation_step"]` shows the task (id `step:<waiting.taskId>`). The agent tells the user who has to decide.
- Only when the step sets `allowAgents`, and the user asked for it, does the agent decide with `decide_task`.

**Safety.** Over MCP, a dry run never performs side effects.

- To make enabling, deleting and running wait for a person, give the agent a policy with `{ "requireApproval": ["automations.manage", "automations.run"] }`.
- An agent that should only read automations gets a token with the custom permissions `content:read` and `automations:read`.

See [agent policies](../reference/mcp-tools/policies.md#agent-policies).

## Config as code

Keep automations in the site repository, as `automations/<id>.json`. `separe deploy` saves them with the rest of the repository.

1. Write the drafts to `automations/`:

   ```bash
   npx separe pull automations --url https://cms.example.com --project $PROJECT --token $TOKEN
   ```

   A file has `"enabled": true` when its automation is on.

2. Check them and see what would change, for example in CI:

   ```bash
   npx separe deploy --only automations --dry-run
   ```

3. Save the changed drafts. A file with `"enabled": true` also turns its automation on:

   ```bash
   npx separe deploy --only automations
   ```

What to know:

- The deploy validates every file first, and saves nothing when one is invalid.
- It saves only the files that changed, with `ifVersion`. So a change made in the Studio meanwhile is not overwritten.
- `separe.config.*` can ship them too. `automations` is a list of definitions, or a directory (default `automations/`).
- Without `--only`, `separe deploy` deploys the schema, the settings and the dictionary of the repository too.

The [CLI reference](../reference/cli/content.md#deploy) has every option.

## Examples to start from

Separe has no built-in automation templates. A new automation starts empty in the Studio, or an agent builds it from your description.

To have an agent build one, describe what should happen in plain words, for example "when a contact form arrives with a budget over 10k, post it to Slack". The agent maps the sentence to a trigger and steps, starts from the closest example of the `separe-automations` skill, and validates and dry-runs it before it saves.

The skill is served over MCP, with nothing to install. Its examples:

- **Notify on publish**: `content.changed` for published posts, then `http.request` to Slack.
- **Approve before publishing**: a `manual` button on posts, `approval` by an admin (3 days), then `content.publish`.
- **Unpublish after a date**: `date.relative` one day after `date`, then `content.unpublish`.
- **Weekly digest**: `schedule` on Mondays at 07:00, `query` the new posts, `filter`, then `email.send`.
- **Translate on flag**: `content.matches` `needsTranslation == true`, `ai.action` translate, then `content.patch` clears the flag.
- **Lead routing**: `form.submitted` with a budget of 10k or more, `ai.classify`, `content.create` a lead, then Slack or email.
- **Remind if a lead is not answered**: `form.submitted`, `waitFor` an `submission.status` change (2 days), then `email.send`.

Adjust types, fields and addresses to your schema, then validate and dry-run.

The recipes in the guides have complete definitions:

- [Real estate](../guides/real-estate.md#automations): listing expiry, the sale date, price history, a district from a map point, viewing requests to the listing's agent.
- [AI product enrichment](../guides/ai-product-enrichment.md#4-build-the-automation): AI drafts for a batch of products after an approval with a cost estimate.
- [Careers](../guides/careers.md#import-from-an-ats): an hourly import from an ATS job board, with closed jobs taken offline.
- [Content review dates](../guides/content-review.md#remind-the-owner): a task for a page's owner on its review date.
