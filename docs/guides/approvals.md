---
updated: 2026-12-22
---

# Approvals

Some actions wait for a person to approve or reject them: a tool call that an agent's policy holds, a call that a custom agent's run holds, and an automation's approval step. People decide all of them in the [Inbox](inbox.md), under **Needs you**.

What waits, and who may let it through, is one model: an action needs a number of approvals from certain people. An agent's own policy, the calls that always need a person, and the [approval rules](#approval-rules) are all part of it.

Agent policies are on [Agent policies, AI actions and Tasks](ai-agents.md#agent-policies), the autonomy of custom agents on [Custom AI agents](custom-agents.md#autonomy-and-approvals), and automations on [Automations](automations.md).

**On this page**

- [What makes something wait](#what-makes-something-wait)
- [Approval rules](#approval-rules)
- [Agent calls held by a policy](#agent-calls-held-by-a-policy)
- [What a card says](#what-a-card-says)
- [Approvals outside projects](#approvals-outside-projects)
- [Held calls of agent runs](#held-calls-of-agent-runs)
- [Automation approval steps](#automation-approval-steps)

## What makes something wait

An agent's call waits for a person when at least one of these covers it:

- **The call always needs a person.** Turning modules on, installing plugins, webhooks and a few more wait whatever the settings say ([Always approval](../reference/permissions.md#always-approval)). No rule or policy switches this off.
- **The agent's own policy**, such as **Ask before publishing** on its connection ([Agent policies](ai-agents.md#agent-policies)), or a custom agent's autonomy ([Autonomy and approvals](custom-agents.md#autonomy-and-approvals)).
- **An approval rule with Agents' calls wait**, set for the project, its organization or the server.

Agent drafts, AI proposals and automation approval steps wait for a person by themselves.

Agents never approve. A person approves only what they may do themselves.

## Approval rules

By default, one approval from anyone who may decide a task is enough. A rule asks for more approvals, for approvals from certain roles or people, or makes agents' calls wait.

### Where to set them

Each level has one **Approvals** page:

- **Project**: **Settings › Members › Approvals**. The project's admins change it, every member reads it.
- **Organization**: **Organization settings › Approvals**. The rules hold in every project of the organization and for agents' calls on the organization itself. Its administrators and instance admins read and change them.
- **Server**: **Server admin › Approvals**. The rules hold everywhere on the server. Instance admins read and change them.

The rules of all levels hold together. A lower level can only add rules. It never removes or loosens a rule from above. **Rules from the levels above** on the page lists those that hold there too, with their level.

### Add a rule

1. Open the **Approvals** page of the level.
2. Choose **Two approvers for publishing**, or **Add a rule**.
3. Pick what the rule covers and who approves.
4. Choose **Check which open tasks they cover** to see the effect, then **Save**.

A rule covers a task when every part it sets matches:

- **What it covers**: publishing, schema changes, content changes, other agent calls, agent instructions, automation steps. None ticked covers every kind.
- **Document types** and **Datasets**: none picked covers all. At the organization and the server you type the names.
- **Risk**: high (publishing, schema, deleting), medium (drafts, other calls), low (proposed instructions).

An agent's draft has two decisions: **Content changes** covers **Approve** (the change stays in the draft), **Publishing** covers **Publish**. Each counts its own approvals.

When a call names documents, the rule looks at their types. When the types cannot be told from the call, a rule for any type covers it. Every dataset shares the schema, so a rule for any dataset covers a schema change.

What it asks for:

- **Approvals needed**: 1 to 5 different people.
- **Approved by**: roles and people. Nobody named means anyone who may decide the task. A named person still needs the permission the task uses.
  - In a project: its roles (built-in, its own and its organization's) and its members.
  - At the organization and the server: the built-in roles, **Organization administrator**, **Instance admin**, and people. An organization can also name its own roles. A role that only a project defines never counts for a rule from above.
- **Agents' calls wait**: a call of an agent that the rule covers waits for a person, whatever its connection or autonomy says. Off, the rule only says who approves what waits anyway.
  - It holds calls over MCP and the runs of AI agents. Programs that write over the HTTP API with a token are not held: give them a token without the permission to publish or to change the schema.
  - What the Studio's assistant wants to do is decided by the person in the chat.

When several rules cover a task, it needs the highest count, from people every naming rule allows.

### How approvals count

The server enforces the rules on every approval: the Studio, the HTTP API and `decide_task`.

- The first approvals are recorded and the task stays open, showing **1 of 2 approvals** (on an agent's draft under a publishing rule: **1 of 2 approvals to publish**).
- The last approval decides the task.
- An approval is for what the person saw. When an agent's draft or a proposed instruction changes, its approvals start again.
- An approval counts while the person may still approve. Someone who lost the role no longer counts.
- The same person approving twice gets `409 already_approved`.
- Someone a rule does not name gets `403 approval_rule_forbids`.
- Agents and tokens never count as approvers (`403 human_required`).
- A rejection needs one person and ends the task.

Changing or removing a rule never lets a waiting task through. A person still decides it.

Agents read the rules with `get_settings { section: "approvals" }`. Changing them is Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)). Routes: [HTTP API: approval rules](../reference/http-api/collaboration.md#approval-rules).

## Agent calls held by a policy

A call that the agent's policy or an approval rule covers does not run. Instead:

1. The agent gets `status: "approval_required"` with the request (`approval.id`).
2. The request appears in **All tasks › Requests**, as the task `call:<id>`. The card says what you are deciding ([What a card says](#what-a-card-says)).
3. A person decides:
   - **Approve** runs it as the agent. The agent's permissions and policy are checked again at that moment, and you must be allowed to do the same yourself.
   - **Reject** drops it.

Requests expire after 7 days.

The people who may decide a request get the email **Approval waiting**, with a link to **All tasks › Requests**:

- They are the project's members and its organization's administrators who could approve it themselves: they see the call's dataset and type and have the permission the tool needs. When none of them can, the instance admins get it.
- It names the agent, the tool and the deadline. It never quotes the arguments.
- People turn it off with the `tasks.approval` kind of **Account › Notifications** ([Emails reference](../reference/emails.md#agent-call-waiting)).

A dry run (`dryRun: true`) never waits for approval, because it saves nothing. On a tool without a dry run, `dryRun: true` fails with `400 dry_run_unsupported` and nothing runs.

Agents follow their requests with `list_tasks` (`kind: ["tool_call"]`):

- Each request has the same description as the card, in `details.preview` ([its fields](../reference/http-api/automations-and-webhooks.md#the-description-of-a-held-call)).
- A reader who may not see the arguments gets only what the tool is: `title`, `about`, `effect` and `external`.
- An agent withdraws its own request with `decide_task` and `decision: "cancel"`. It cannot approve or reject (`403 human_required`).

## What a card says

Every call an AI asks a person to decide is described the same way: on the assistant's card, in the Inbox, on the run's page and in a chat channel. Separe writes the description, not the model.

- **What will happen**, in one line: **Publish 1 post now**, **Turn on the automation “Welcome email”**. A tool without a line of its own shows its title and what it does.
- **What it means**, in one sentence: *What readers see changes at once.*
- **How strong it is:** **Reads only**, **Changes data** or **Hard to undo**, **Reaches outside Separe** for email, HTTP and AI calls, and **Dry run**.
- **The documents**, by title and type, with a link.
- **The values**, with the titles of the fields. Text from the call is shown as plain text on one line.
- **Checked:** the result of the dry run Separe made before it asked, with the problems it found ([The check](#the-check)).
- **What is not shown:** the card says when values are shortened, when documents are not listed, and when the call has an argument the tool does not know.
- **The whole call** opens the call as it was made. Secrets stay hidden.

You see only what you may read. A document you may not read shows its id without a title.

### The check

For a call that changes documents or document types, Separe makes the dry run itself and puts the result on the card. You decide once, with the result in front of you.

- It runs for the assistant's cards and for the held calls of agent runs. Calls held by a connection's policy have no check; the agent can make a dry run itself.
- It runs with the access the call would run with, and it refuses what the call would refuse.
- It says what was true when the agent asked. The call is checked again when it runs.
- Only tools whose dry run is known to have no effect are checked: `create_document`, `edit_document`, `mutate`, `publish`, `unpublish`, `discard_draft`, `delete_document`, `run_document_actions`, `add_to_release`, `upsert_documents`, `run_bulk_action`, `restore_revision`, `upsert_type` and `delete_type`. The list is fixed on the server.
- There is no check when a proposed change is applied first (**Apply and publish**): the result would be about the draft as it is now.

## Approvals outside projects

Some calls act on no project: `create_project`, inviting people to an organization, organization settings, or the server's modules and backups. When such a call has to wait, it waits at the organization or at the server.

**Where you find it.** In **Needs you**, like everything else that waits for you:

- in the Inbox of the organization's projects (a server call: of every project), with the name of the organization or **Server**;
- on the Inbox page outside projects: the bell in the top bar of the project list, an organization and Server admin opens it. **Waiting** and **All** pick what it lists;
- on the organization's dashboard, under **Needs your attention**.

**Which level it waits at:**

- **The organization**: the one the call names (`organizationId`, the organization of `projectId`, or the path of a `call_api` call on `/v1/organizations/<organization>/…` or a project transfer). Without one, it is the credential's own organization, or the only organization it can see.
- **The server**: a call of an instance admin's server-wide connection that names no organization, such as `create_organization` or a module tool, or `call_api` on a `/v1/instance/…` route (from any project).
- A call of a project token always waits in its project.

**Who decides:**

- An organization's call: its administrators, and instance admins.
- A server call: instance admins only.
- [Approval rules](#approval-rules) of the organization and the server can ask for more of them, or for certain ones. They never let anyone decide who could not before.
- Nobody else sees the call.

**Approve** runs the call with the agent's own access at that moment. A call that fails then shows **Failed** with the message. **Reject** drops it.

The email **Approval waiting** goes to the people who may decide: the organization's administrators (instance admins when there are none, or too few for the rules), or the instance admins for a server call. It names the agent, the tool and the deadline, and links to the request. It never quotes the arguments. People turn it off with the `tasks.approval` kind of **Account › Notifications** ([Emails reference](../reference/emails.md#agent-call-waiting)).

The agent:

1. It gets the same answer as in a project: `status: "approval_required"` and `approval` with `id`, `scope` (`organization` or `instance`), `organization`, `tool`, `summary`, `expiresAt` and `url`.
2. It follows the request with `list_tasks { id: "call:<id>" }`. An approved call has its result in `details.result`; a failed one has `details.result.error`.
3. It can withdraw it with `decide_task { id: "call:<id>", decision: "cancel" }`. Approving and rejecting need a person (`403 human_required`, with the page in `details.url`).

If nobody could ever decide a call, because there is no active administrator or a rule asks for more people than there are, the call is refused at once with `400 approval_unavailable`. It never waits for nothing.

Over HTTP ([HTTP API: approvals outside projects](../reference/http-api/organizations.md#approvals-outside-projects)):

```http
GET  /v1/inbox/tasks
GET  /v1/inbox/tasks/:id
POST /v1/inbox/tasks/:id/decide
```

## Held calls of agent runs

A custom agent's run holds a call that its ask-first list or the fixed floor covers ([Autonomy and approvals](custom-agents.md#autonomy-and-approvals)).

**A held call** waits in **All tasks** (kind `ai_call`) for 7 days. The card says what it would do and what the dry run found ([What a card says](#what-a-card-says)):

- **Approve**: the run continues and runs the call once, with exactly the arguments you approved.
- **Reject**: the run continues without it; your comment reaches the agent.
- Nobody decides in 7 days: the call expires and the run goes on without it.

**Who may approve:** a person signed in to the Studio who could make the same call themselves:

- every permission the call needs: the tool's own, the policy group it acts in (a `run_document_actions` call that publishes or deletes needs `content:publish`; a schema change `schema:write`), and `content:publish` for a call that deletes;
- in the call's dataset, and for its document type; a call that names no type is decided only by people without type limits.

Agents and API tokens never decide (`403 human_required`).

## Automation approval steps

An `approval` step asks people to approve or reject. The step creates a task in [Tasks](ai-agents.md#tasks) for its assignees. Branch on the result with an `if` step.

```json
{ "id": "approve", "type": "approval",
  "with": {
    "title": { "expr": "\"Publish “\" + $trigger.document.title + \"”?\"" },
    "description": "Check the prices before this goes live.",
    "assignees": { "roles": ["admin"], "users": ["anna@example.com"] },
    "form": { "type": "object", "properties": { "note": { "type": "string" } } },
    "timeout": "P3D",
    "onTimeout": "reject"
  } },
{ "id": "approved", "type": "if", "with": { "condition": { "expr": "$steps.approve.decision == \"approved\"" } }, "then": ["publish"] }
```

The run waits durably for the answer. It survives restarts, and a decision made in any server process resumes it.

The fields:

- **`title`**, **`description`**: what the person decides, shown in their task list. Usually an expression with the document's title.
- **`assignees`**: `roles` and/or `users`. At least one entry. Owners and admins may always decide.
  - `roles`: `owner`, `admin`, `developer`, `editor`, `contributor`, `viewer`, or a custom role's name.
  - `users`: user ids or email addresses.
- **`form`**: an optional JSON Schema of input asked when deciding, for example a reason or a corrected price. The decision is refused (`422 invalid_input`) when the input does not match.
- **`timeout`**: how long to wait, as ISO 8601. Default `P7D`, at most `P90D`.
- **`onTimeout`**: what happens when nobody decided in time.
  - `reject` (default): the decision is `timed_out`.
  - `approve`: the decision is `approved`.
  - `fail`: the step fails with `approval_timed_out`.
- **`allowAgents`**: `true` lets an agent credential with `automations:run` decide. Default `false`: only people.

The output is `{ decision, by, at, comment, input, taskId, timedOut }`.

- `decision` is `approved`, `rejected` or `timed_out`.
- `by` is the user (or token) id.
- `input` is the form answer.

While it waits, the run has `status: "waiting"` and `waiting: { kind: "approval", taskId, until }`. The task's lifecycle follows the run:

- **Cancelling the run**, or disabling or deleting the automation, cancels its open tasks.
- **Retrying from the approval step** creates a new task. The old one stays closed.
- **Dry runs never create a task**, and do not wait. The step answers `approved`, or what `sample.approval` says (`sample.approvals.<stepId>` for one step). Test both branches that way:

  ```json
  { "approval": { "decision": "rejected", "comment": "Too long" } }
  ```

### Who decides

- **A person named in `assignees`** (role, custom role, user id or email): yes, without any `automations:*` permission. A viewer named as assignee can decide too.
- **An owner or admin of the project:** always.
- **Another member:** no, `403 forbidden`. Editors still see the task, with `canDecide: false`.
- **An agent credential** (API token, MCP): only when the step sets `allowAgents` and the token has `automations:run`. Otherwise `403 approval_needs_person`.

A task is decided once. A second decision gets `409 task_closed`. Every decision is in the audit log (`automation.task_decided`).

### Deciding

People decide under **Inbox › All tasks › Automations** in the Studio. The ones waiting for you are in the Inbox's **Needs you** and its count.

Over the [Tasks routes](../reference/http-api/automations-and-webhooks.md#tasks), an approval step is the task `step:<taskId>`:

1. List your open approval steps. No automations permission is needed.

   ```bash
   curl "$SEPARE/v1/projects/$PROJECT/tasks?kind=automation_step&mine=1" -H "Authorization: Bearer $TOKEN"
   ```

2. Decide, with a comment and the form's input:

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d "{ \"ids\": [\"step:$TASK\"], \"decision\": \"approve\",
          \"comment\": \"Prices checked\", \"input\": { \"note\": \"Go\" } }"
   ```

Other ways to decide:

- **CLI** ([common calls](../reference/cli/content.md#common-calls)):

  ```bash
  separe api GET tasks --query kind=automation_step --query mine=1
  separe api POST tasks/decide \
    --data '{ "ids": ["step:<taskId>"], "decision": "reject", "comment": "Too long" }'
  ```

- **Scripts:** `fetch` on the same routes ([SDK: scripts](../reference/sdk/client.md#scripts-and-the-management-api)).
- **Agents:** `list_tasks` and `decide_task`.

Approval steps appear in All tasks only while the automations module is on. The full route list is in the [HTTP API reference](../reference/http-api/automations-and-webhooks.md#automations).

### Example: approve before publishing (against the seed)

The example **Approve before publishing** adds a *Run “Approve before publishing”* button to posts. An admin approves in All tasks, and an approved post is published. Use the demo project from `npm run demo`, and an owner token.

1. Save the definition as `approve.json`. It is the example of the `separe-automations` skill:

   ```json
   {
     "id": "approve-before-publishing",
     "title": "Approve before publishing",
     "description": "Publishes a post only after an admin approved it.",
     "trigger": { "type": "manual", "on": ["document"], "types": ["post"] },
     "steps": [
       { "id": "approve", "type": "approval", "title": "Ask an admin",
         "with": {
           "title": { "expr": "\"Publish “\" + coalesce($trigger.document.title, $trigger.documentId) + \"”?\"" },
           "description": { "expr": "\"Requested by \" + $trigger.actor.id + \". Open the document to review the draft.\"" },
           "assignees": { "roles": ["admin"] },
           "form": { "type": "object", "properties": { "note": { "type": "string", "title": "Note for the author" } } },
           "timeout": "P3D",
           "onTimeout": "reject"
         } },
       { "id": "approved", "type": "if", "title": "Approved?",
         "with": { "condition": { "expr": "$steps.approve.decision == \"approved\"" } },
         "then": ["publish"] },
       { "id": "publish", "type": "content.publish", "title": "Publish the post",
         "with": { "id": { "expr": "$trigger.documentId" } } }
     ]
   }
   ```

2. Save it:

   ```bash
   curl -X PUT "$SEPARE/v1/projects/$PROJECT/automations/approve-before-publishing" -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' -d '{ "definition": '"$(cat approve.json)"' }'
   ```

3. Dry-run it. It approves, then publishes (simulated).

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/automations/dry-run" -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' -d '{ "id": "approve-before-publishing", "documentId": "hello-world" }'
   ```

4. Enable it, and run it. The run answers `202`, with status `"waiting"` and `waiting.taskId`.

   ```bash
   curl -X PATCH "$SEPARE/v1/projects/$PROJECT/automations/approve-before-publishing" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "enabled": true }'

   curl -X POST "$SEPARE/v1/projects/$PROJECT/automations/approve-before-publishing/run" -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' -d '{ "documentId": "hello-world" }'
   ```

5. Decide:

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' -d "{ \"ids\": [\"step:$TASK\"], \"decision\": \"approve\", \"input\": { \"note\": \"Ship it\" } }"
   ```

The run continues with the publish step within a couple of seconds.

When the task opens, each active member the step names (by role, custom role, user id or email) gets one email with a link to All tasks: **Approval waiting: <automation> · <project>**. When the step names no member, the project's owners and admins get it (and when the project has none, its organization's administrators), so the approval does not wait unseen. Each person can turn these emails off in Account › Notifications (**Approvals**), or get them in the [daily digest](../reference/emails.md#daily-digest). The body names the task only for people who may read the run's document; the subject never does ([Emails reference](../reference/emails.md#approval-waiting)).

An approval that waits two days or more and is still open a day before it times out gets one reminder, to the same people: **Approval due tomorrow: <automation> · <project>**. It is never held for the digest, and nobody is reminded once someone decided ([Approval reminder](../reference/emails.md#approval-reminder)).
