---
updated: 2026-12-14
---

# Automations in the Studio

Build, test, enable and watch automations in the Studio's builder, and decide approval tasks.

The concepts, a first automation, agents and config as code are on [Automations](../automations.md). Every trigger and step type, with all its fields, is in the generated [Automation reference](../../reference/automations.md).

## In the Studio

**Automations** is in the **Work** section of the sidebar, with the automations module on and `automations:read`.

What each of the three permissions allows is under [Permissions](runs-and-security.md#permissions).

The list shows each automation's:

- trigger, and an **Enabled** switch;
- last run, and runs and failures in the last 24 hours (*Never ran* until the first run);
- *Draft changes*, when the saved draft differs from the active version;
- *Approval pending*: enabling waits for an admin;
- *Failing*: a [failure alert](#alerts-in-the-studio) is open.

Its **Runs** tab is the project-wide run history. **Secrets** holds the encrypted values that steps use. **Tasks**, in the header, appears when approval tasks wait for you.

**New automation** starts empty: there are no templates to pick. New automations are saved disabled. To have an agent build one from a description, see [Examples to start from](../automations.md#examples-to-start-from).

### Build an automation

![The "Route big leads" automation, made from the Lead routing example, open on the canvas: a form trigger, an AI classify step, a create step and an if step that branches to Slack or email](../../images/studio-automation-canvas.png)

1. Click **New automation**. To start from a ready one, click **From a template** in the page header (or **From a template…** in the New automation dialog) ([Start from a template](../automations.md#start-from-a-template)): the templates open as cards in a wide dialog. Pick one, fill in its settings, check the preview and its test run, and click **Create draft**; **All templates** goes back to the cards. Otherwise pick the **Trigger**: what starts a run. A trigger that needs settings (a schedule, a date, a condition) starts from its example.
2. Give it a title. The id is derived from it, and cannot change later. Agents and the API use it. Click **Create automation**.
3. The builder opens on its **Steps** tab: the canvas. Click the trigger to set what starts a run, for example **Content changed** with types `post` and events `published`.
4. Click **Add step**. The palette is grouped like the canvas colours steps, and searchable. Pick a step, and its form opens in the side panel. A field takes a fixed value, an expression or a secret:
   - an **expression** is GROQ evaluated when the step runs, for example `"Published: " + $trigger.document.title`. Type `$` (or press `Ctrl+Space`) to complete `$trigger` fields, earlier steps' outputs (`$steps.<id>.…`), `$vars` and, inside a **For each**, `$item`. The braces button lists the same, plus GROQ functions;
   - a **secret** is picked from the project's secrets (**New secret…** adds one), and never appears in run logs;
   - fields marked literal in the step type (document types, GROQ query text, timeouts) take fixed values only.
   - a long text field, such as the body of **Send email**, is a text box that grows and keeps line breaks. A blank line starts a new paragraph.
5. Branch with **If**, **Switch**, **For each** or **Parallel**.
   - On the canvas, drag from a branch handle (`then`, `else`, a case, `each item`, `branch 1`) to a step, or click the dashed **Add to …** placeholder under an empty branch.
   - Dragging from a step's bottom handle sets `next`.
   - [Parallel branches, waits and approvals](#parallel-branches-waits-and-approvals-in-the-builder) has the details for those step types.
6. Watch the validation status in the header, and the **Problems** bar. A step with a problem shows the first one on its node, in red for an error. Clicking a problem opens the step, and focuses the field.
7. Click **Save draft** (`⌘S`). Every save is a version. The **Versions** tab says what changed between them, and restores and enables older ones.

### The builder's views

The builder has four tabs: **Steps**, **Settings**, **Runs** and **Versions**.

- **Steps** is the canvas: the trigger and a node per step, coloured by group (logic, content, AI, people, outbound, plugins).
  - Dashed edges show where a branch rejoins the main flow.
  - Select a node for **Add after**, **Duplicate**, **Disable** and **Delete**. `Delete` and `Backspace` delete too.
  - Dragging saves positions in `ui.positions`. **Tidy up** lays the steps out again. Definitions without positions, for example written by an agent, are laid out automatically.
  - Zoom-to-fit sits in a corner. A minimap joins it from eight steps on.
  - With the keyboard: `Tab` moves between the nodes, `Enter` opens one, `Alt+↑`/`Alt+↓` moves the selected step within its branch, and `Delete` removes it.
  - Hover or click a line between two steps for its actions. The line's tooltip says what it means.
    - **Insert a step here** (`+`) puts the new step on the line: between the two steps, at the head of a branch, or at the start of the flow. On a jump (`next`), the step before flows into the new step, which jumps on. The new step sits right under the step before it, and the steps below move down to make room.
    - **Remove the connection** changes what the line means in the definition. A jump goes away, and the flow continues with the step that follows. A plain line ends the flow, or the branch, after the step before it (`next: null`). The steps after it stay where they are, unconnected, with a *can never run* problem until you connect them again.
    - The lines into a branch, out of a branch and from the trigger have no remove action: they are not a field of the definition. Move or delete the step instead.
    - With the keyboard: `Tab` reaches the lines too. `Enter` selects one, `Enter` again inserts a step there, and `Delete` removes it.
  - Below 768 px, an indented outline of the same steps stands in for the canvas.
- **Settings**: title, description, concurrency, run timeout, error handling, run retention, the run-as credential, and [Alerts](#alerts-in-the-studio).

**Edit as JSON**, in the `⋯` menu, opens the raw definition in a side sheet. It is the same JSON agents write with `upsert_automation`. Paste a definition there to replace the steps: edits that parse update the canvas at once, and the validation sits beside them.

The side panel is the selected step's form, generated from its JSON Schema (a sheet on narrow screens). Durations get a number and a unit. Its **Flow** tab sets `next`, error handling, retries and the timeout.

The **Versions** tab lists every version with who saved it, when, and its note (*From the template "…"*, *Restored from version 2*).

- The selected version is compared with the working draft or the active version. First in words: the steps added, removed and changed, with each changed field before and after, the trigger, the order and the settings. Then line by line, side by side. A version with no differences says so; **Show the JSON** shows it anyway.
- **Restore as new draft** saves the selected version as a new draft version, after you confirm. Nothing is lost: every version stays in the list. Unsaved changes in the builder are dropped.
- **Enable vN** makes a version active. Until then, runs keep using the active version.
- The selected version is in the address (`/automations/<id>/versions?version=<n>`).

### Test it

1. Click **Test**.
2. Choose a document, or a form submission, or edit the sample `$trigger` payload.
3. Click **Run dry run**.

Each step shows its status on the canvas, and in a timeline with its resolved input and its output. Content steps are simulated. External steps (email, HTTP, webhooks, AI) are skipped, with a mocked output.

- **If** and **Continue only if** steps say why they went the way they did: each check of the condition, its result, and the values it read ([Why a condition matched](runs-and-security.md#why-a-condition-matched)). A trigger filter that does not match says the same above the steps.
- **Run AI steps on the model** (shown when the automation has AI steps and AI is on) asks the configured model for real, so the branches follow its real answers. It costs what a real run costs. Their writes stay simulated. Off, the AI steps are mocked, and their input shows what the model would receive.
- Tick **Really perform** for a step only when you want that one side effect for real. The panel warns before external calls. Performing needs `automations:run`.

### Enable it and watch runs

Switch **Enabled** on. Unsaved edits are saved first.

- The draft becomes the active version. Later edits stay in the draft until you enable again. A banner offers **Compare** and **Enable draft** while they differ.
- Automations with external or destructive steps may need an admin's approval first. The list and the builder show *Approval pending*.
- Enabling an **Incoming webhook** automation for the first time shows its URL with the secret key once, with a copy button. Afterwards, the trigger panel shows the URL with `:key` in its place. **New key** there replaces a lost or leaked key; the old URL stops working.
- Schedules show their next run.

The **Runs** tab, per automation and project-wide on the Automations page, lists runs with their status, trigger and duration. Filter them by status or document id.

- Open one for its page (`/automations/<id>/runs/<run>`, titled by its start, such as *Run of Dec 14, 10:25 PM*): the status, version, start, end and duration, the run's id, the trigger and its input, what a waiting run waits for, and the step timeline with each step's input, output, error, attempts and timing. Open runs refresh every 1.5 seconds. Its back link returns to the list with its filters and page, which are in the list's address (`runs.status`, `runs.doc`, `runs.page`).
- A retry is a new run, and its page opens.
- **Retry the run** from the start, from the failed step, or from any step after you fix the definition. The step where the run failed also has **Retry from here**, which asks first. A **Stop** or **Fail** step ends a run on purpose, so it has none: running it again would end the run again.
- A step that was retried shows it: *Retry 3 of 4 at 10:42* while the next attempt waits, then *2 failed attempts*, with each attempt's error under **Attempts**.
- A failed step whose `onError` let the run go on has a warning icon and shows *Continued* or *Went to …*: the step failed, and the automation is set to carry on.
- A **Wait for** step says why: the event that matched with the filter's checks, or why it timed out. While the run waits, the notice says how many events of that type the filter turned down, and **Why the last one did not match** shows the checks.
- A test run (the flask icon) has **Test again** instead: it tests the saved draft once more with the same document or trigger data, the same steps performed and, when the test ran them, the AI steps on the model again. It needs `automations:write`.
- **Cancel** a running or waiting one.
- Both need `automations:run`.

### Run one by hand

- A **Manual** trigger with `on: ["document"]` adds **Run “…”** to the document editor's `⋯` menu (next to Publish), for the trigger's types. The dialog asks for the trigger's `input` fields, and shows the run as it happens.
- With `on: ["automation"]`, **Run now…** in the builder's `⋯` menu does the same, without a document.
- the command palette (<kbd>⌘</kbd> <kbd>K</kbd>) lists the enabled manual automations that run without a document (`on` includes `"automation"`, or no `on`). Type `run` or the automation's name, press <kbd>Enter</kbd>, fill in its inputs and start it. Only people with `automations:run` see them.

### Parallel branches, waits and approvals in the builder

- **Parallel** starts with two branches.
  - On the canvas, they are drawn side by side under the step. The edge to the step after the branches leaves from the bottom-right handle of the parallel or if step, and runs around the branches.
  - Add a branch with the columns button in the node's toolbar, or with **Add branch** in the side panel. Remove one with its `×`. Its steps stay, and move to the main flow.
  - Move a step between branches by dragging from a branch handle on the canvas.
  - **Fail fast** (on by default) cancels the other branches when one fails.
  - A step in one branch cannot read the outputs of a sibling branch, because they may not have run yet. So completion offers only the steps before the parallel step. The steps after it read every branch's outputs.
- **Wait for an event** (`waitFor`):
  - **Wait for** picks the event (content changed or started matching, a form submitted, a submission status, an incoming webhook, a release published), and shows the same fields as that trigger.
  - The **Filter** is GROQ on `$event` and the run scope. Type `$event.` to complete the event's fields, for example `$event.documentId == $trigger.documentId`.
  - **Timeout** is a number and a unit (or an ISO 8601 duration with **ISO**), at most 90 days.
  - **On timeout** continues (`$steps.<id>.timedOut` is `true`), or fails the run.
- **Approval:**
  - A **Task title** (what to decide; an expression such as `"Publish " + $trigger.document.title + "?"` works) and a **Description**.
  - **Who decides** toggles roles (owners, admins, editors, viewers, and the project's custom roles, matched by name), and adds people from the member list. Owners and admins can always decide.
  - **Form when deciding** adds questions to the decision dialog: text, long text, number, yes/no, choice or date, each optionally required. Or switch to **JSON Schema** for anything else. The answers are `$steps.<id>.input`.
  - **Timeout** (default 7 days, at most 90), **On timeout** (reject, approve or fail), and **Allow agents** (an agent credential with `automations:run` may decide).
  - Branch on the decision with an **If** after it: `$steps.<id>.decision == "approved"`.
- **For each** has **Items at the same time** (1 to 10; 1 runs them one after another). Results keep the item order.
- **Plugin steps** appear in the palette under their plugin's title, after the built-in groups. A plugin step whose plugin is turned off in the project shows "This step type is not registered" in the side panel. Turn the plugin on under **Settings › Modules & plugins**.

### Tasks and approvals

An **Approval** step creates a task, and the run waits. An assignee needs no `automations:*` permission.

**Tasks** (under **More** in the sidebar) lists them on its **Automations** tab, next to agent drafts and agent requests. The tab is shown while the automations module is on. The ones you may decide are also in your [Inbox](../inbox.md) under **Needs you**; **Inbox** in the sidebar shows that count. It refreshes every minute, and when the window regains focus.

- **For me:** open tasks you may decide, because you are an assignee, an owner or an admin.
- **All open** (with `automations:read`): every open task.
- **Closed:** approved, rejected, expired and cancelled tasks, with who decided, when, and their comment.

Each task shows its automation (a link to the run, with `automations:read`), the document it is about (a link to the editor), when it is due, and who may decide.

To decide:

1. Click **Approve** or **Reject**. The decision dialog opens.
2. You can still switch the decision. Answer the task's form (required questions must be answered to approve), and add a comment.
3. Confirm. The run continues with your decision.

Deciding a task that someone else decided first says so (`409 task_closed`).

Other places:

- **A task link** (`…/tasks/<taskId>`, also behind **Open task** in a waiting run) highlights that task, even when it is closed or not yours.
- **The document editor** shows a card under its header for each open task about that document that you may decide, with **Approve**, **Reject** and **Open in Tasks**. It asks the server for just that document's tasks (`GET …/tasks?kind=automation_step&mine=1&documentId=<id>`). `list_tasks` takes `documentId` too.
- **Run history.** A waiting run says what it waits for: *Waiting for approval: <title>* with **Open task**, *Waiting for <event> until <time>*, or the delay's end. Runs waiting for an approval have a shield next to their status in the list.

### Alerts in the Studio

The automation's **Settings** view has an **Alerts** section. It writes `settings.alerts` ([Failure alerts](runs-and-security.md#failure-alerts)).

1. Switch it on.
2. Set **After this many failed runs in a row** (default 1).
3. Set **Notify**: roles and people, who see the alert in the Studio.
4. Leave **Send an email too** on, unless you switch it off (`notify.email: false`).
5. Optionally, set a **Webhook URL**. It is signed with the automation secret `ALERTS_WEBHOOK_SECRET`. While the secret is missing, the section warns and offers **Add the secret**, because the webhook is not sent without it.

While an alert is open:

- the automations list shows a banner with each failing automation, how many runs failed in a row and since when, and the last error (from `alert.error`);
- the banner has **Last run** (opens the run from `alert.lastRunId`) and **Acknowledge** (`automations:write`);
- the row has a *Failing* badge, and *Acknowledged* after that;
- the builder shows the same banner.

Acknowledging stops the banner. The alert resolves with the next successful run.
