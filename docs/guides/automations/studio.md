---
updated: 2026-12-24
---

# Automations in the Studio

Build, test, turn on and watch automations in the Studio's builder, and decide approval tasks. Every trigger and step has its own form; no code is needed.

In the Studio: [Automate a routine task](../../manual/automations.md), [The Inbox and tasks](../../manual/inbox.md).

The concepts, a first automation, agents and config as code are on [Automations](../automations.md). Every trigger and step type, with all its fields, is in the generated [Automation reference](../../reference/automations.md).

## In the Studio

**Automations** is in the **Work** section of the sidebar, with the automations module on and `automations:read`.

What each of the three permissions allows is under [Permissions](runs-and-security.md#permissions).

The list shows each automation's:

- trigger, in words, and an on/off switch;
- last run, and runs and failures in the last 24 hours (*Never ran* until the first run);
- *Draft changes*, when the saved draft differs from the active version;
- *Approval pending*: enabling waits for an admin;
- *Failing*: a [failure alert](#alerts-in-the-studio) is open.

Its **Runs** tab is the project-wide run history. **Secrets** holds the encrypted values that steps use. **Tasks**, in the header, appears when approval tasks wait for you and opens them in the Inbox's **All tasks**.

**New automation** asks for a name and what starts it. **From a template** starts from a ready one. New automations are saved off. To have an agent build one from a description, see [Examples to start from](../automations.md#examples-to-start-from).

### Build an automation

![The "Route big leads" automation, made from the Lead routing example, open on the canvas: a form trigger, an AI classify step, a create step and an if step that branches to Slack or email](../../images/studio-automation-canvas.png)

The steps are in the manual: [Automate a routine task](../../manual/automations.md). What the builder does:

- **The id** follows the name. **Change the id** in the **New automation** dialog sets another one. The id cannot change later.
- **What starts it** groups the triggers: content (a document changes, starts to match rules, a release, a file), forms, time (a date in a document, a schedule) and other (the content model, a Run button, another app, an AI agent).
- **The trigger's dialog** holds its details, for example the document types and what happens to them, or the form. **Only start when…** takes rules, for example *Status is Published*. A schedule has no event to test, so its dialog leaves it out.
- **Add step** opens a palette that groups the steps by what they do: **Tell people**, **Work with content**, **Decide and wait**, **AI**, **Connect other apps** and **Advanced**. It has a search. The new step opens in [its dialog](#the-step-dialog).
- **Branches** come from **If / else**, **Choose a path by value**, **For each item** and **Run side by side**.
  - On the canvas, drag from a branch handle (`then`, `else`, a path, `each item`, `branch 1`) to a step, or click the dashed **Add to …** placeholder under an empty branch.
  - Dragging from a step's bottom handle sets what comes next.
  - [Parallel branches, waits and approvals](#parallel-branches-waits-and-approvals-in-the-builder) has the details for those steps.
- **The check in the header** says *Valid*, or the number of problems. A step with a problem shows it on its node, in words (*Fill in subject*). Clicking a problem opens the step at that field.
- **Save** (`⌘S`) makes a version every time. The **Versions** tab says what changed between them, and restores and turns on older ones.

### The step dialog

Clicking a trigger or a step opens it in a dialog. The form is made for that step:

- **People and roles** (*Who*, *To*): role toggles, members from a list, and for emails also addresses. **Insert value** adds a person from the event, for example the person who made the change.
- **Text** (*Subject*, *Title*, *Message*, the text an AI step sorts or reads): type, and add values as chips. Type `{{` or click the value button (`{ }`), then pick a value: the document's fields, the submission's answers, earlier steps' results, remembered values and, inside **For each**, the current item. Click a chip to change or remove it. An expression or data that an agent stored there opens as it is, with a button to type text instead.
- **Documents:** *The document that started it*, *The current item* (in a loop), a document you pick, or one from a value.
- **Types, fields, forms, statuses, releases, channels, locales, time zones:** pickers with this project's choices.
- **Field values** (**Update fields**, **Create a document**): a row per field, with an editor that fits the field (text, a number, yes/no, a date, a choice).
- **Rules** (**If / else**, **Continue only if**, **Find documents**, *Only start when…*): **Add a rule**, then pick a value, how to compare (*is*, *contains*, *is empty*, *is after*, *is more than … ago*, *changed*, and more) and what to compare with. A value with known choices, such as an approval's decision or a field with a list, offers them. With several rules, the list above them says whether all, any or none must be true. **Add a group** nests rules with a list of their own. **Write it in GROQ** switches to an expression; **Use rules instead** switches back.
- **A schedule:** every hour, day, weekday, week or month at a time, or a cron line; the sentence under it says when it runs.
- **Durations:** a number and a unit.

**If / else** shows under its rules what happens next: the steps when they are true, and otherwise. Click a step to open it, or add one.

The side of the dialog has:

- what the step does and, after a test, what it did
- **Values you can use**, by the step they come from. A click puts one into the field you were in last; the line above the list names it. After a test the list shows the values the test had.

**More options** holds what most automations never need:

- **If it fails:** stop the run, carry on, or go to another step; **Try again** a number of times; **Give up after** a number of seconds.
- **Step id**, which other steps use to read its output (`$steps.<id>`). Renaming it updates the steps that read it.
- **Use expressions**: a mode menu on every field for a GROQ expression or a secret.

The footer has **Delete**, **Duplicate** and **Skip in runs**.

### The builder's views

The builder has four tabs: **Steps**, **Settings**, **Runs** and **Versions**.

- **Steps** is the canvas: the trigger (*When …*) and a node per step, with its name and a line in words of what it does (*Email editors*, *If Budget is one of …*, *Wait 3 days*).
  - Dashed edges show where a branch rejoins the main flow.
  - Select a node for **Add after**, **Duplicate**, **Skip in runs** and **Delete**. `Delete` and `Backspace` delete too.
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

The **Versions** tab lists every version with who saved it, when, and its note (*From the template "…"*, *Restored from version 2*).

- The selected version is compared with the working draft or the version that is on. First in words: the steps added, removed and changed, with each changed field before and after, the trigger, the order and the settings. Then line by line, side by side. A version with no differences says so; **Show the JSON** shows it anyway.
- **Restore as new draft** saves the selected version as a new version, after you confirm. Nothing is lost: every version stays in the list. Unsaved changes in the builder are dropped.
- **Enable vN** makes a version the one that runs.
- The selected version is in the address (`/automations/<id>/versions?version=<n>`).

### Test it

**Test** runs what is on the screen, saved or not. **Try it with** takes a **Document**, a **Submission**, or **Sample data**: the event as JSON.

Each step shows its status on the canvas, and in a list with what it received and what it gave back. Changes to content are simulated. Emails, notifications, channel posts, webhooks and API calls are not sent: they show *not sent*, with an example result.

- **If / else** and **Continue only if** steps say why they went the way they did: each rule, its result, and the values it read ([Why a condition matched](runs-and-security.md#why-a-condition-matched)). A trigger rule that does not match says the same above the steps.
- **Run AI steps for real** (shown when the automation has AI steps and AI is on) asks the configured model for real, so the branches follow its real answers. It costs what a real run costs. Their writes stay simulated. Off, the AI steps are mocked, and their input shows what the model would receive.
- Under **Do it for real**, tick a step only when you want that one thing to happen for real. The panel warns before emails and calls go out. It needs `automations:run`.

### Turn it on and watch runs

Switch the automation **On** in the header. Unsaved edits are saved first.

- The saved version becomes the one that runs. Later saves wait until you turn them on: a banner offers **Compare** and **Turn on the changes** while they differ.
- Switching it off lets a running step finish and cancels the runs that wait or have not started.
- Automations with external or destructive steps may need an admin's approval first. The list and the builder show *Approval pending*.
- Turning on an automation started by another app (**Another app calls a webhook**) for the first time shows its URL with the secret key once, with a copy button. Afterwards, the trigger's dialog shows the URL with `:key` in its place. **New key** there replaces a lost or leaked key; the old URL stops working.
- Schedules show their next run under the name.

The **Runs** tab, per automation and project-wide on the Automations page, lists runs with their status, what started them (*Blog post published*) and duration. Filter them by status or document.

- Open one for its page (`/automations/<id>/runs/<run>`, titled by its start, such as *Run of Dec 14, 10:25 PM*). Open runs refresh every 1.5 seconds. Its back link returns to the list with its filters and page, which are in the list's address (`runs.status`, `runs.doc`, `runs.page`). The page has three parts:
  - **The header:** the status, *Dry run* for a test, the actions, and the run in one sentence: what started it, the document, when, how long and how many steps. A failed run's error sits under it and names the failed step; the name takes you to the step.
  - **Steps:** the main column, a timeline. Each step shows its status, its time and a bar for when it ran within the run. A step opens in place to its input, output, error, attempts and timing. A failed step is red, open, and shows its error in its row.
  - **Beside the steps:** the trigger and the details. The trigger shows the document once, **What changed** (each field before and after, for a content change), the input of a manual run and the rest of the trigger's data. The details are the version, the start, end and duration, and the run's id with a copy button.
- Inputs, outputs and the trigger's data read as a list: each value under its label, documents as links with their titles, dates and links in words, secrets by their names, long text shortened (**Show all**) and nested values indented. **JSON** shows the raw value as a tree for developers, and the choice is remembered. The trigger's list leaves out what the page shows above it (the document, what changed, the input); its JSON has everything. On the run's page, the copy button copies the JSON.
- A retry is a new run, and its page opens.
- **Retry the run** from the start, from the failed step, or from any step after you fix the definition. The step where the run failed also has **Retry from here**, which asks first. A **Stop** or **Fail** step ends a run on purpose, so it has none: running it again would end the run again.
- A step that was retried shows it: *Retry 3 of 4 at 10:42* while the next attempt waits, then *2 failed attempts*, with each attempt's error under **Attempts**.
- A failed step whose error setting let the run go on has a warning icon and shows *Continued* or *Went to …*: the step failed, and the automation is set to carry on.
- A **Wait for something to happen** step says why: the event that matched with the rules' checks, or why it timed out. While the run waits, the notice says how many events of that type the rules turned down, and **Why the last one did not match** shows the checks.
- A test run (the flask icon) has **Test again** instead: it tests the saved draft once more with the same document or trigger data, the same steps performed and, when the test ran them, the AI steps on the model again. It needs `automations:write`.
- **Cancel** a running or waiting one.
- Both need `automations:run`.

### Run one by hand

- A **Manual** trigger with `on: ["document"]` adds **Run “…”** to the document editor's `⋯` menu (in the header), for the trigger's types. The dialog asks for the trigger's `input` fields, and shows the run as it happens.
- With `on: ["automation"]`, **Run now…** in the builder's `⋯` menu does the same, without a document.
- the command palette (<kbd>⌘</kbd> <kbd>K</kbd>) lists the enabled manual automations that run without a document (`on` includes `"automation"`, or no `on`). Type `run` or the automation's name, press <kbd>Enter</kbd>, fill in its inputs and start it. Only people with `automations:run` see them.

### Parallel branches, waits and approvals in the builder

- **Run side by side** (`parallel`) starts with two branches.
  - On the canvas, they are drawn side by side under the step. The edge to the step after the branches leaves from the bottom-right handle of the parallel or if step, and runs around the branches.
  - Add a branch with the columns button in the node's toolbar, or with **Add branch** in the step's dialog. Remove one with its `×`. Its steps stay, and move to the main flow.
  - Move a step between branches by dragging from a branch handle on the canvas.
  - **Fail fast** (on by default) cancels the other branches when one fails.
  - A step in one branch cannot read the outputs of a sibling branch, because they may not have run yet. So completion offers only the steps before the parallel step. The steps after it read every branch's outputs.
- **Wait for something to happen** (`waitFor`):
  - **Wait for** picks the event (content changed or started matching, a form submitted, a submission status, an incoming webhook, a release published), and shows the same fields as that trigger.
  - **Only when** takes rules on the event and the run's values, for example *Event › Document id is* the chip *Document id* of the trigger.
  - **Timeout** is a number and a unit (or an ISO 8601 duration with **ISO**), at most 90 days.
  - **On timeout** continues (`$steps.<id>.timedOut` is `true`), or fails the run.
- **Approval:**
  - A **Task title** (what to decide, with values: *Publish* plus the chip *Document › Title*) and a **Description**.
  - **Who decides** toggles roles (owners, admins, editors, viewers, and the project's custom roles, matched by name), and adds people from the member list. Owners and admins can always decide.
  - **Form when deciding** adds questions to the decision dialog: text, long text, number, yes/no, choice or date, each optionally required. Or switch to **JSON Schema** for anything else. The answers are `$steps.<id>.input`.
  - **Timeout** (default 7 days, at most 90), **On timeout** (reject, approve or fail), and **Allow agents** (an agent credential with `automations:run` may decide).
  - Branch on the decision with an **If / else** after it: the rule *Decision is approved*.
- **For each item** has **Items at the same time** (1 to 10; 1 runs them one after another). Results keep the item order.
- **Plugin steps** appear in the palette under their plugin's title, after the built-in groups. Their dialog has a form like the built-in steps: labels, pickers for documents, types, languages and dates, lists of small forms, and **More options**, from what the plugin describes and what its schema allows. A plugin step whose plugin is turned off in the project shows "This step type is not registered" in its dialog. Turn the plugin on under **Settings › Modules & plugins**.

### Tasks and approvals

An **Approval** step creates a task, and the run waits. An assignee needs no `automations:*` permission.

The Inbox's **All tasks** lists them in its **Automations** view, next to agent drafts and agent requests. The view is shown while the automations module is on. The ones you may decide are also in your [Inbox](../inbox.md) under **Needs you**, and the bell shows that count. **Show** picks:

- **For me:** open tasks you may decide, because you are an assignee, an owner or an admin.
- **All open** (with `automations:read`): every open task.
- **Closed:** approved, rejected, expired and cancelled tasks, with who decided, when, and their comment.

Each task shows its automation (a link to the run, with `automations:read`), the document it is about (a link to the editor), when it is due, and who may decide.

**Approve** and **Reject** open the decision dialog, where the decision can still be switched. It has the task's form, whose required questions must be answered to approve, and a comment. After you confirm, the run continues with your decision.

Deciding a task that someone else decided first says so (`409 task_closed`).

Other places:

- **A task link** (`…/tasks/<taskId>`, also behind **Open task** in a waiting run) highlights that task, even when it is closed or not yours.
- **The document editor** shows a card under its header for each open task about that document that you may decide, with **Approve**, **Reject** and **Open in All tasks**. It asks the server for just that document's tasks (`GET …/tasks?kind=automation_step&mine=1&documentId=<id>`). `list_tasks` takes `documentId` too.
- **Run history.** A waiting run says what it waits for: *Waiting for approval: <title>* with **Open task**, *Waiting for <event> until <time>*, or the delay's end. Runs waiting for an approval have a shield next to their status in the list.

### Alerts in the Studio

The automation's **Settings** view has an **Alerts** section. It writes `settings.alerts` ([Failure alerts](runs-and-security.md#failure-alerts)).

- **After this many failed runs in a row** (default 1).
- **Notify**: roles and people, who see the alert in the Studio.
- **Send an email too** is on, unless you switch it off (`notify.email: false`).
- **Webhook URL** is optional. It is signed with the automation secret `ALERTS_WEBHOOK_SECRET`. While the secret is missing, the section warns and offers **Add the secret**, because the webhook is not sent without it.

While an alert is open:

- the automations list shows a banner with each failing automation, how many runs failed in a row and since when, and the last error (from `alert.error`);
- the banner has **Last run** (opens the run from `alert.lastRunId`) and **Acknowledge** (`automations:write`);
- the row has a *Failing* badge, and *Acknowledged* after that;
- the builder shows the same banner.

Acknowledging stops the banner. The alert resolves with the next successful run.
