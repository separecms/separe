---
updated: 2026-12-17
---

# Automations

Build rules of the form "when something happens, do these things": email the editors when a post goes live, flag a big quote request, thank people who sign up, remind someone about a page that needs work. You build them in the Studio with forms, no code needed. Every automation is also plain JSON, so AI agents and config-as-code can read, write, test and run the same thing.

For outgoing notifications on every publish without steps, [webhooks](../guides/webhooks.md) may be enough.

> **Optional module.** Automations is off until an instance admin turns it on in **Server admin › Modules & plugins**, with `separe-server instance on automations` on the server, or with the `modules` section of MCP `update_settings` with `scope: "instance"`. While it is off, its screens, routes (`404 module_disabled`) and MCP tools are hidden. See [Optional modules](../self-hosting/modules.md).

Every trigger and step type, with all its fields, is in the generated [Automation reference](../reference/automations.md).

**On this page**

- [Build one in the Studio](#build-one-in-the-studio)
- [Pages](#pages)
- [Concepts](#concepts)
- [A first automation as JSON](#a-first-automation-as-json)
- [For agents](#for-agents)
- [Config as code](#config-as-code)
- [Start from a template](#start-from-a-template)
- [Examples to start from](#examples-to-start-from)

## Build one in the Studio

"When a quote request with a big budget arrives, notify the owners and post it to the team's channel."

1. Open **Automations** (under **More** in the sidebar) and click **New automation**.
2. Give it a name, for example *Flag big quote requests*.
3. Under **What starts it**, pick **A form is submitted**. Click **Create**.
4. Click the trigger on the canvas. Its dialog opens. Pick the form: **Quote requests**.
5. Click **Add step** and pick **If / else**. Under **When**, click **Add a rule**:
   - pick the value to check: **Submission › Budget**;
   - pick how to compare: **is one of**;
   - pick the values: *€15,000–50,000* and *Over €50,000*.
6. Click **Done**. On the canvas, click **Add to then** under the If step and pick **Notify people in the Studio**.
   - **Who:** click **Owner** and **Admin**.
   - **Title:** type `Big quote request from `, then click the value button (`{ }`) and pick **Submission › Company**. The value shows as a chip; each run fills in the company of that submission.
7. Add **Post to a channel** after it, and pick a channel from **Settings › Notifications**.
8. Click **Test**, choose **Submission** and pick a recent submission. Click **Run the test**. Each step says what it would do; nothing is sent.
9. Click **Save**, then switch the automation **On**.

What to know:

- A trigger or a step opens in a dialog with a form made for it: people and roles, documents, fields, a schedule, a date, rules.
- Text fields take values: type `{{` or click the value button. The list shows the values this step can use, in words: the document's fields, the submission's answers, the output of earlier steps.
- Conditions are rules, grouped with *all of*, *any of* or *none of*. **Write it in GROQ** is there when a rule cannot say it.
- Step ids, retries, timeouts and expressions sit under **More options**. Most automations never need them.
- The Demo site has three ready examples: *Flag big quote requests*, *Thank newsletter signups* and *Posts missing a description*.

[Automations in the Studio](automations/studio.md) has every screen.

## Pages

- [Automations in the Studio](automations/studio.md): the canvas and the step dialog, values and rules, testing, turning on and watching runs, running one by hand, tasks and approvals, alerts.
- [Automations: triggers, steps and flow](automations/flows.md): triggers, signed incoming hooks, steps and plugin steps, values in text and rules, expressions, branches and errors, approvals, waiting for events, parallel work and concurrency.
- [Automations: testing, runs and security](automations/runs-and-security.md): validation, dry runs and cost estimates, saving and enabling, runs, failure alerts, run-as and security, secrets, limits and server settings.

## Concepts

- **Automation:** one trigger, a list of steps, and settings. It is stored per project as a versioned JSON definition.
- **Trigger:** what starts a run. A document changes or starts to match rules, a schedule, a date in a document, a form submission, a button, another app calling a webhook, or an AI agent asking.
- **Step:** one thing to do: email people, notify them in the Studio, post to a channel, add a comment, ask for an approval, find, update, create or publish documents, wait, decide, call an AI or an API. Each has an `id`. Later steps read its output as `$steps.<id>`.
- **Values in text:** a text value can hold `{{ $trigger.document.title }}`, filled in at run time. In the Studio these are the chips.
- **Rules:** a condition is a list of rules such as `{ "field": "$trigger.submission.budget", "op": ">=", "value": 10000 }`, grouped with `all`, `any` and `not`.
- **Expression:** for what values and rules cannot say, any value in a step's `with` can be `{ "expr": "<GROQ-lite>" }`. There is no JavaScript.
- **Run:** one execution, stored step by step: input, output, error, attempts. Runs survive restarts. They can be retried from the failed step, and cancelled.
- **Test (dry run):** a run without side effects. Content writes are validated but not saved; emails, messages and calls are skipped.
- **Saved version and the one that is on:** saving creates a new version, and turning an automation on makes a version active. Editing an automation that is on never changes what runs until you turn on the new version.

## A first automation as JSON

The same kind of rule, written as JSON: "When a contact form arrives with a budget of 10,000 or more, create a Lead and tell the sales team."

1. Write the definition, here as `big-leads.json`:

   ```json
   {
     "id": "big-leads",
     "title": "Big leads",
     "trigger": { "type": "form.submitted", "form": "contact",
       "filter": { "all": [{ "field": "$trigger.submission.budget", "op": ">=", "value": 10000 }] } },
     "steps": [
       { "id": "lead", "type": "content.create",
         "with": { "type": "lead", "publish": true,
           "document": { "name": "{{ $trigger.submission.name }}", "email": "{{ $trigger.submission.email }}", "budget": "{{ $trigger.submission.budget }}" } } },
       { "id": "tell", "type": "notify",
         "with": { "to": { "roles": ["editor"] }, "title": "New lead: {{ $trigger.submission.name }}",
           "text": "Budget {{ $trigger.submission.budget }}. The lead is {{ $steps.lead.id }}." } }
     ]
   }
   ```

   - `trigger.filter` decides whether a run starts at all.
   - Steps run in order. `tell` reads the id of the document that `lead` created.
   - `"{{ $trigger.submission.budget }}"` alone keeps the number a number.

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

4. Save it, and turn it on:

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

1. `list_automation_step_types` (the format, step and trigger types, with schemas and examples). Write text values with `{{ … }}` and conditions as rules, so people can change the automation in the Studio's forms. When a [template](#start-from-a-template) is close, `create_automation_from_template` saves the first steps; the skill's examples are close starting points too.
2. Write the JSON. Run `upsert_automation` with `dryRun: true` until there are no errors.
3. `test_automation` on a real document or submission. Show the user what would happen.
4. `upsert_automation`, as a draft. Pass `ifVersion` when editing.
5. `set_automation_enabled` with `enabled: true`, or tell the user that it waits for approval.

When a change goes wrong, `get_automation_version_diff` says what changed between two versions, and `restore_automation_version` rolls back (a new draft version; enable it to make it run).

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

## Start from a template

A template is a ready automation that fits your content model: you pick the document type, field, form, people or channel, preview it, and save it. Nothing runs until you turn it on.

- **Tell the team when something is published**: a notification in the Studio for the people of a role.
- **Post to Slack when something is published**: the title to a webhook URL from a secret (Slack, Teams, Zapier), with retries.
- **Approve before publishing**: a button on documents, an approval by a role (3 days), then publish.
- **Unpublish after a date**: a day after a date field, the document goes offline.
- **Review old content**: every Monday, documents nobody changed in six months get a comment, and a role is told.
- **Weekly digest email**: every week, the titles of the documents changed in the last seven days.
- **Translate on a flag** (the AI module): a yes/no field starts an AI translation, then the flag is cleared.
- **Alt text for new images** (the AI module): AI describes each uploaded image.
- **Email new form submissions**, **Thank people who send a form** and **Remind about unanswered submissions** (the forms module).
- **Research, write, review** (the AI agents module): three AI agents and the automation that runs them. Installing it needs a project admin.

In the Studio: **From a template** in the Automations header, or **New automation**, then **Start from a template…**.

1. Pick a template. One whose module is off says so.
2. Fill in its fields. Each starts with this project's default: the first form, your email, and the document type that fits the template (a type with the field it needs, then a type the template suggests, then the type with the most documents). When nothing tells the types apart, the type is empty and you pick one; a date or other field is filled only when its name says what it is (an end date for *Unpublish after a date*).
3. The preview shows the steps, the validation and a test run on the newest document of the type. Nothing is saved or sent.
4. **Create draft** saves it, and the builder opens. Its first version is noted *From the template "…"*.

Over the API, `GET …/automations/templates` lists them, and `POST …/automations/templates/<id>` with `{ params, dryRun }` previews or creates one ([HTTP API](../reference/http-api/automations-and-webhooks.md#automations)). Over MCP: `list_automation_templates` and `create_automation_from_template`.

## Examples to start from

To have an agent build one, describe what should happen in plain words, for example "when a contact form arrives with a budget over 10k, post it to Slack". The agent maps the sentence to a trigger and steps, starts from the closest example of the `separe-automations` skill, and validates and dry-runs it before it saves.

The skill is served over MCP, with nothing to install. Its examples, as complete JSON:

- **Notify on publish**: `content.changed` for published posts, then `notify` the editors, or `http.request` to Slack.
- **Approve before publishing**: a `manual` button on posts, `approval` by an admin (3 days), then `content.publish`.
- **Unpublish after a date**: `date.relative` one day after `date`, then `content.unpublish`.
- **Weekly digest**: `schedule` on Mondays at 07:00, `query` the new posts, `filter`, then `email.send`.
- **Translate on flag**: `content.matches` `needsTranslation == true`, `ai.action` translate, then `content.patch` clears the flag.
- **Lead routing**: `form.submitted` with a budget of 10k or more, `ai.classify`, `content.create` a lead, then Slack or email.
- **Remind if a lead is not answered**: `form.submitted`, `waitFor` an `submission.status` change (2 days), then `email.send`.

Adjust types, fields and people to your schema, then validate and dry-run.

The recipes in the guides have complete definitions:

- [Real estate](../guides/real-estate.md#automations): listing expiry, the sale date, price history, a district from a map point, viewing requests to the listing's agent.
- [AI product enrichment](../guides/ai-product-enrichment.md#4-build-the-automation): AI drafts for a batch of products after an approval with a cost estimate.
- [Careers](../guides/careers.md#import-from-an-ats): an hourly import from an ATS job board, with closed jobs taken offline.
- [Content review dates](../guides/content-review.md#remind-the-owner): a task for a page's owner on its review date.
