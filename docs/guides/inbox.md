---
updated: 2026-12-20
---

# Inbox

Your Inbox in a project holds what waits for your decision, what happened that concerns you, and the work you started. Open it from **Inbox** in the sidebar, from the bell in the top bar (**Open Inbox**), from **Tasks › Inbox**, or with ⌘K and "Inbox". **All tasks** in its header opens Tasks, the full list of the project's tasks.

Approval rules decide who must approve what in Tasks, and how many people. They are in **Settings › Members › Approval rules**.

**On this page**

- [The three tabs](#the-three-tabs)
- [Snooze, done and read](#snooze-done-and-read)
- [What notifies you](#what-notifies-you)
- [Email or the Inbox only](#email-or-the-inbox-only)
- [Ask for a review](#ask-for-a-review)
- [Follow a saved view](#follow-a-saved-view)
- [Approval rules](#approval-rules)
- [Reminders](#reminders)
- [Agents](#agents)

## The three tabs

**Needs you** lists what waits for your decision:

- the open tasks you may decide: agent drafts, agents' requests and proposals, automation approval steps, failed schedules;
- the comment threads that wait for your answer (with the comments module on).

A task that an approval rule keeps for other people is not listed. Neither is a task you already approved that waits for another approver.

Every "needs you" number is the same count: the open items of this tab, tasks and comment threads together, without the snoozed and the done ones. You see it on **Inbox** in the sidebar, on the **Needs you** tab, in the bell's **Needs you** tab and in the **My work** banner.

**Updates** lists your notifications, newest first. Unread rows are bold. The tab's count is your unread updates; the list says how many items it holds and how many are unread. The bell shows the same list and the unread count:

- mentions and replies in comments, discussions and pages;
- notes you follow;
- review requests, reminders, agents' questions and reports, failed automation runs and saved view matches ([What notifies you](#what-notifies-you)).

**My work** shows what you started that is still in flight:

- your drafts: documents you changed in the last 30 days that are not published as they are;
- your scheduled publishes and unpublishes;
- your agent runs that are running, wait for a person, or failed this week;
- the open tasks you asked for, with their approvals so far.

Each tab has a search and a **Kind** filter. Both stay in the address, so a link opens the same view.

The Inbox is live. A new task, a mention or another person's approval shows in the tab, the sidebar's count and the bell at once, without a reload. A snooze, done or read in one browser tab shows in your other tabs too. If the live connection drops, the Studio checks every minute until it is back.

## Snooze, done and read

Snooze an item when it can wait. It leaves the tab and comes back at the time you pick:

1. Point at the row and choose the clock button.
2. Pick **Later today**, **Tomorrow**, **Next week** or **In a week**.

**Show › Snoozed** lists what you snoozed. **Wake now** brings an item back at once.

**Done** moves an update out of the Inbox. **Show › Done** lists it, and **Move back** returns it.

Opening an update marks it read. **Mark all read** in the list's header marks every open update read. **Mark unread** on a row makes an update bold again, so it waits for you; **Mark read** reads it without opening it. Both work for every kind of update.

The snooze, read and done buttons show when you point at a row or move to it with the keyboard.

Snooze, done and read are yours alone. Nobody else's Inbox changes.

A task is decided in Tasks, not here. Its row opens the view of Tasks where you approve or reject it. In **Tasks › All**, the ⋯ menu of a row also snoozes the task in your Inbox.

## What notifies you

Separe notifies only people who may read what the notification is about. A person who cannot read the dataset, the document or the task never sees it.

- **Needs your decision** (`review.waiting`): a new task waits for you. It goes to everyone who may decide it.
- **Review request** (`review.requested`): someone asks you to review a document.
- **Reminder** (`review.reminder`): a task you may decide expires within a day, or has waited longer than the project's reminder time. Once per task.
- **Agent question** (`agents.escalated`): an AI agent asks for a person. It goes to the people or roles the agent names, else to whoever started the run, else to the project's admins.
- **Agent goal report** (`agents.goals`): a standing goal of an agent found issues. It goes to who set up the goal, else to the project's admins.
- **Agent action** (`agents.run`): an agent acted on its own and reports it. It goes to whoever started the run.
- **Failed automation** (`automations.failed`): an automation run failed after its retries. It goes to who made the automation, else to the project's admins, and only to people who read automations. A person who got the automation's alert email for the same failure gets the Inbox row without a second email.
- **Automation message** (`automations.message`): an automation's **Notify people in the Studio** step names you or your role. Its text is the automation's; people who may not read its document are skipped.
- **Saved view** (`views.matched`): a document entered a view you follow.

These notifications come from the project's [activity log](activity.md): an area records what happened, and the Inbox turns the entry into a notification.

## Email or the Inbox only

The Inbox always shows every notification. Email is your choice per kind, in **Account › Notifications**:

- **Right away**: one email each.
- **In the daily digest**: one email a day at the hour you pick. Reminders always come right away.
- **Off**: the Inbox only.

A task that already sends its own email does not send a second one. These are approval steps of automations, held MCP calls and failed schedules.

## Ask for a review

Ask teammates to review a document. Each one who may read it gets a review request in the Inbox and, by their choice, an email.

Over HTTP:

```http
POST /v1/projects/<project>/inbox/review-requests
{ "documentId": "hello-world", "users": ["editor@example.com"], "note": "Is the intro clear?" }
```

The answer lists who was asked and who was skipped: `not_a_member`, or `cannot_read` for people who may not read the document.

## Follow a saved view

Follow a saved view to hear when a document enters it, such as posts that lose their excerpt:

1. Open the document list and the view.
2. Open the view's menu: the ⋯ of its tab, or the list's ⋯ menu when the type has one view.
3. Choose **Follow view**.

**Unfollow view** in the same menu stops it.

What matches when you follow is not news. Later matches notify you under **Updates**, up to five rows at a time; more become one line. The view's filters run with your own read access.

An agent follows a view for its person with `call_api`:

```http
PUT /v1/projects/<project>/inbox/subscriptions
{ "viewId": "reading-list", "dataset": "production" }
```

Send `"on": false` to stop following. `GET /v1/projects/<project>/inbox/subscriptions` lists the views you follow.

## Approval rules

By default, one approval from anyone who may decide a task is enough. A rule asks for more approvals, or for approvals from certain roles or people.

To add one:

1. Open **Settings › Members › Approval rules**.
2. Choose **Two approvers for publishing**, or **Add a rule**.
3. Pick what the rule covers and who approves.
4. Choose **Check which open tasks they cover** to see the effect, then **Save**.

A rule covers a task when every part it sets matches:

- **Tasks that**: publishing, schema changes, content changes, other agent calls, agent instructions, automation steps, knowledge conflicts and gaps (with the [knowledge module](knowledge.md#conflicts-and-gaps) on). None ticked covers every kind.
- **Document types** and **Datasets**: picked from the project's schema and datasets; none picked covers all.
- **Risk**: high (publish, schema, delete), medium (other changes, knowledge conflicts and gaps), low (agent instructions).

What it asks for:

- **Approved by**: roles (every role of the project: built-in, the project's own and its organization's) and people (picked from the members; an agent may also name an email). Nobody named means anyone who may decide the task. A named person still needs the permission the task uses.
- **Approvals needed**: 1 to 5 different people.

When several rules cover a task, it needs the highest count, from people every naming rule allows.

The server enforces the rules on every approval: the Studio, the HTTP API and `decide_task`.

- The first approvals are recorded and the task stays open, showing **1 of 2 approvals**.
- The last approval decides the task.
- The same person approving twice gets `409 already_approved`.
- Someone a rule does not name gets `403 approval_rule_forbids`.
- Agents and tokens never count as approvers (`403 human_required`).
- A rejection needs one person and ends the task.

Whether an agent's call waits for a person at all is the agent's autonomy, not a rule ([Custom AI agents](custom-agents.md)). Rules only decide who approves and how many.

Everyone reads the rules. Admins change them.

## Reminders

A task that waits longer than the project's reminder time reminds the people it waits for, once. The default is 24 hours; 0 turns waiting reminders off. Tasks that were already open when the Inbox started (the first time it ran for the project, for example after an upgrade) count as the backlog: they get no waiting reminder, only the one before their deadline. Set it under **Approval rules › Reminders**.

A task that expires within a day, such as a held agent call or an approval step with a due time, reminds them too. People who snoozed the task or already approved it are not reminded.

## Agents

An agent that acts for a person reads and works their Inbox:

- `list_inbox` `{ tab?: "needs" | "updates" | "mine", snoozed?, done?, unread?, counts?, page?, pageSize? }` lists a tab, or only the counts.
- `get_settings { section: "approvals" }` reads the approval rules. Changing them is Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

The rest are plain routes, reached with `call_api`:

```text
POST /v1/projects/<project>/inbox/state             { ids, snoozeUntil | done | read }
POST /v1/projects/<project>/inbox/review-requests   { documentId, users, note? }
GET  /v1/projects/<project>/inbox/subscriptions
PUT  /v1/projects/<project>/inbox/subscriptions     { viewId, dataset?, on? }
PATCH /v1/auth/notifications                        { delivery: { "<kind>": "immediate" | "daily" | "off" } }
```

A client that keeps the Inbox open reads it live from `GET /v1/projects/<project>/inbox/events`, a Server-Sent Events stream with the person's counts ([HTTP API: the Inbox](../reference/http-api/collaboration.md#inbox)).

Decide tasks with `decide_task`. The Inbox belongs to a person: a project token gets `403 inbox_people_only`. Use a personal agent token or an OAuth connection. References: [MCP: the Inbox](../reference/mcp-tools/collaboration.md#inbox), [HTTP API: the Inbox](../reference/http-api/collaboration.md#inbox).
