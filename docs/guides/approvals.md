---
updated: 2026-12-21
---

# Approvals

Some actions wait for a person to approve or reject them: a tool call that an agent's policy holds, a call that a custom agent's run holds, and an automation's approval step. Each one is a request that people decide in **All tasks**, or, for calls that act on no project, in **Organization settings › Approvals** and **Server admin › Approvals**.

Agent policies are on [Agent policies, AI actions and Tasks](ai-agents.md#agent-policies), the autonomy of custom agents on [Custom AI agents](custom-agents.md#autonomy-and-approvals), and automations on [Automations](automations.md).

**On this page**

- [Agent calls held by a policy](#agent-calls-held-by-a-policy)
- [What a card says](#what-a-card-says)
- [Approvals outside projects](#approvals-outside-projects)
- [Held calls of agent runs](#held-calls-of-agent-runs)
- [Automation approval steps](#automation-approval-steps)

## Agent calls held by a policy

A call to a tool the policy covers does not run. Instead:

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

Every call an AI asks a person to decide is described the same way: on the assistant's card, in **All tasks**, on the run's page, in **Approvals** and in a chat channel. Separe writes the description, not the model.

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

Some calls act on no project: `create_project`, inviting people to an organization, organization settings, or the server's users, modules, firewall and backups. When the connection's policy holds such a call, it waits at the organization or at the server instead of in a project's Inbox.

Where it waits:

- **An organization's call** waits in **Organization settings › Approvals** of that organization. The organization is the one the call names (`organizationId`, the organization of `projectId`, or the path of a `call_api` call on `/v1/organizations/<organization>/…` or a project transfer). Without one, it is the credential's own organization, or the only organization it can see.
- **A server call** waits in **Server admin › Approvals**: a call of an instance admin's server-wide connection that names no organization, such as `create_organization`, a module or firewall tool, or `call_api` on a `/v1/instance/…` route (from any project).
- A call of a project token always waits in its project's Inbox.

Who decides:

- **Organization settings › Approvals**: the organization's administrators, and instance admins.
- **Server admin › Approvals**: instance admins only.
- The card is the one of **All tasks › Requests** ([What a card says](#what-a-card-says)), with **Approve** and **Reject**. **Approve** runs the call with the agent's own access at that moment; a call that fails then shows **Failed** with the message.
- Nobody else sees these queues. Members of the organization get `403 forbidden`, people outside it `404 organization_not_found`.

The email:

- A held call sends **Approval waiting** to the organization's administrators (instance admins when it has none), or to the instance admins for a server call.
- It names the agent, the tool and the deadline, and links to the page. It never quotes the arguments.
- People turn it off with the `tasks.approval` kind of **Account › Notifications** ([Emails reference](../reference/emails.md#agent-call-waiting)).

The agent:

1. It gets the same answer as in a project: `status: "approval_required"` and `approval` with `id`, `scope` (`organization` or `instance`), `organization`, `tool`, `summary`, `expiresAt` and `url`.
2. It follows the request with `list_approvals { id }`. An approved call has its result there; a failed one has `result.error`.
3. It can withdraw it with `decide_approval { id, decision: "cancel" }`. Approving and rejecting need a person (`403 human_required`, with the page in `details.url`).

A connection limited to some projects of the organization does not reach these queues over HTTP: the routes answer `403 forbidden`. It follows its own held calls with `list_approvals`.

If nobody could ever decide a call, because the organization has no active administrator and the server no active instance admin, the call is refused at once with `400 approval_unavailable`. It never waits for nothing.

Over HTTP ([HTTP API: approvals outside projects](../reference/http-api/organizations.md#approvals-outside-projects)):

```http
GET  /v1/organizations/:oid/approvals
POST /v1/organizations/:oid/approvals/:id/decide
GET  /v1/instance/approvals
POST /v1/instance/approvals/:id/decide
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
