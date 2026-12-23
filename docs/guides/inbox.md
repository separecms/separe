---
updated: 2026-12-23
---

# Inbox

Your Inbox in a project holds what needs you, what happened that concerns you, the work you started, and every task of the project. Open it from the bell in the top bar, from **Inbox** in the sidebar, with `G` `I`, or with ⌘K and "Inbox".

In the Studio: [Ask for a review and approve](../manual/review.md), [The Inbox and tasks](../manual/inbox.md).

[Approval rules](approvals.md#approval-rules) decide who must approve a task, how many people, and which calls of agents wait. They are in **Settings › Members › Approvals**.

**On this page**

- [The tabs](#the-tabs)
- [The count](#the-count)
- [All tasks](#all-tasks)
- [Outside projects](#outside-projects)
- [Snooze, done and read](#snooze-done-and-read)
- [What notifies you](#what-notifies-you)
- [Email or the Inbox only](#email-or-the-inbox-only)
- [Ask for a review](#ask-for-a-review)
- [Follow a saved view](#follow-a-saved-view)
- [Approval rules](#approval-rules)
- [Reminders](#reminders)
- [Agents](#agents)

## The tabs

**Needs you** lists what waits for you:

- the open tasks you may decide: agent drafts, agents' requests and proposals, automation approval steps, planned publishing that waits, failed schedules;
- agents' calls that act on an organization or the server you administer ([Outside projects](#outside-projects));
- the comment threads that wait for your answer (with comments on);
- direct asks until you open them: review requests, agents' questions, and mentions of you in a page or a discussion.

A task that an approval rule keeps for other people is not listed. Neither is a task you already approved that waits for another approver. A mention in a comment is listed once, as its thread that waits for your answer.

**Updates** lists your notifications, newest first. Unread rows are bold; the tab has no number:

- mentions and replies in comments, discussions and pages;
- notes you follow;
- review requests, agents' questions and reports, failed automation runs and saved view matches ([What notifies you](#what-notifies-you)).

**My work** shows what you started that is still in flight:

- your drafts: documents you changed in the last 30 days that are not published as they are;
- your scheduled publishes and unpublishes;
- your agent runs that are running, wait for a person, or failed this week;
- the open tasks you asked for, with their approvals so far.

**All tasks** lists every open task of the project, also those for other people ([All tasks](#all-tasks)).

Each tab has a search and a **Kind** filter. Both stay in the address, so a link opens the same view.

The Inbox is live. A new task, a mention or another person's approval shows in the tab and on the bell at once, without a reload. A snooze, done or read in one browser tab shows in your other tabs too. If the live connection drops, the Studio checks every minute until it is back.

## The count

The Inbox has one number: **Needs you**. It is the length of the Needs you list:

- the tasks waiting for you;
- the comment threads waiting for your answer;
- the direct asks you have not opened yet.

Snoozed and done items do not count. The count is per project; calls that wait at an organization count in each of its projects, calls that wait at the server in every project.

You see the same number on the bell in the top bar, on the **Needs you** tab, and in the dashboard's **Needs you** widget. The organization's home lists it per project under **Needs your attention**.

When nothing needs you and you have unread updates, the bell shows a dot instead of a number. The sidebar's **Inbox** has no number.

## All tasks

**All tasks** is the project's one queue of what waits for a person. Pick a view with **View**:

- **All**: every open task, with a search and filters (kind, who asked, document type, how long it has waited). Select several to approve or reject them together.
- **AI proposals**: what AI agents propose and ask for, held agent calls and proposed instructions.
- **Agent drafts**: what agents changed in drafts. Keep the change, undo it, or publish the draft ([Agent drafts](ai-agents.md#agent-drafts)).
- **Reviews before publishing**: documents that go live, or come down, only after an approval, and drafts a contributor asked about ([Review before publishing](approvals.md#review-before-publishing)).
- **Requests**: agent tool calls that wait for an approval.
- **Automations**: approval steps of automations (with the automations module on). **Show** picks **For me**, **All open** or **Closed**.
- **Planned publishing**: what did not go live at its time. Either [whoever planned it may not publish it](releases.md#whose-right-it-runs-with), or the document has errors.

`G` `T` opens All tasks. An automation task has its own address, `inbox/tasks/<task id>`, which opens it highlighted in **Automations**. The addresses `/tasks?tab=<view>` and `/tasks/<task id>` open the matching view too.

## Outside projects

An agent's call that acts on no project, such as creating one, waits for the administrators of the organization or the server ([Approvals outside projects](approvals.md#approvals-outside-projects)).

You find it in **Needs you** of the organization's projects; a call on the server, in every project. On the pages outside projects (the project list, an organization, Server admin) the bell opens an Inbox with only these calls and shows how many wait. **Waiting** lists what you may decide, **All** also the closed ones.

Administrators of an organization and instance admins have this bell.

## Snooze, done and read

Snooze an item when it can wait. It leaves the tab and comes back at the time you pick:

1. Point at the row and choose the clock button.
2. Pick **Later today**, **Tomorrow**, **Next week** or **In a week**.

**Show › Snoozed** lists what you snoozed. **Wake now** brings an item back at once.

**Done** moves an update out of the Inbox. **Show › Done** lists it, and **Move back** returns it.

Opening an update marks it read. **Mark all read** in the list's header marks every open update read. **Mark unread** on a row makes an update bold again, so it waits for you; **Mark read** reads it without opening it. Both work for every kind of update.

The snooze, read and done buttons show when you point at a row or move to it with the keyboard.

Snooze, done and read are yours alone. Nobody else's Inbox changes.

Opening a review request, an agent's question or a mention marks it read, and it leaves Needs you. It stays in Updates.

A task is decided in **All tasks**. Its row in Needs you opens the view where you approve or reject it. In **All tasks › All**, the ⋯ menu of a row also snoozes the task in your Inbox.

## What notifies you

Separe notifies only people who may read what the notification is about. A person who cannot read the dataset, the document or the task never sees it.

- **Needs your decision** (`review.waiting`): a new task waits for you. It goes to everyone who may decide it.
- **Reminder** (`review.reminder`): a task you may decide expires within a day, or has waited longer than the project's reminder time. Once per task.
- **Review request** (`review.requested`): someone asks you to review a document.
- **Review decisions** (`review.decided`): someone approved or rejected the review you requested before publishing.

The first two are about a task, which already waits in Needs you. They reach you by email or in a chat channel, and are not listed in Updates.
- **Agent question** (`agents.escalated`): an AI agent asks for a person. It goes to the people or roles the agent names, else to whoever started the run, else to the project's admins.
- **Agent goal report** (`agents.goals`): a standing goal of an agent found issues. It goes to who set up the goal, else to the project's admins.
- **Agent action** (`agents.run`): an agent acted on its own and reports it. It goes to whoever started the run.
- **Failed automation** (`automations.failed`): an automation run failed after its retries. It goes to who made the automation, else to the project's admins, and only to people who read automations. A person who got the automation's alert email for the same failure gets the Inbox row without a second email.
- **Automation message** (`automations.message`): an automation's **Notify people in the Studio** step names you or your role. Its text is the automation's; people who may not read its document are skipped.
- **Saved view** (`views.matched`): a document entered a view you follow.
- **Sign-in alert** (`server.signins`, `organizations.signins`): many sign-ins failed in a short time. It goes to instance admins, and to an organization's administrators about their members ([Alert on failed sign-ins](../self-hosting/security.md#alert-on-failed-sign-ins)). An instance admin sees it in every project.

These notifications come from the project's [activity log](activity.md): an area records what happened, and the Inbox turns the entry into a notification.

## Email or the Inbox only

The Inbox shows every notification except the two about tasks ([What notifies you](#what-notifies-you)). Email is your choice per kind, in **Account › Notifications**:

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

A rule asks for more approvals, or for approvals from certain people, before a task is decided. The project's rules are in **Settings › Members › Approvals**; the organization and the server can have their own, which hold too. What a rule covers and how approvals count: [Approval rules](approvals.md#approval-rules).

## Reminders

A task that waits longer than the project's reminder time reminds the people it waits for, once. The switch **Remind about waiting tasks** under **Settings › Members › Approvals** turns it on and off. It is on by default, after 24 hours. Another number set over the [HTTP API](../reference/http-api/collaboration.md#approval-rules) (`remindAfterHours`, 0 is off) holds, and the page names it. Tasks that were already open when the Inbox started (the first time it ran for the project, for example after an upgrade) count as the backlog: they get no waiting reminder, only the one before their deadline.

A task that expires within a day, such as a held agent call or an approval step with a due time, reminds them too. People who snoozed the task or already approved it are not reminded.

## Agents

An agent that acts for a person reads and works their Inbox:

- `list_inbox` `{ tab?: "needs" | "updates" | "mine", snoozed?, done?, unread?, counts?, page?, pageSize? }` lists a tab, or only the counts. `counts.needs` is the Studio's one number.
- `update_inbox` `{ ids, read?, done?, snoozeUntil? }` marks items read or unread, done, or snoozed (`null` wakes them).
- `get_project_context` answers `inbox: { needs, unreadUpdates }` for a person.
- `get_settings { section: "approvals" }` reads the approval rules. Changing them is Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

The rest are plain routes, reached with `call_api`:

```text
POST /v1/projects/<project>/inbox/review-requests   { documentId, users, note? }
GET  /v1/projects/<project>/inbox/subscriptions
PUT  /v1/projects/<project>/inbox/subscriptions     { viewId, dataset?, on? }
PATCH /v1/auth/notifications                        { delivery: { "<kind>": "immediate" | "daily" | "off" } }
```

A client that keeps the Inbox open reads it live from `GET /v1/projects/<project>/inbox/events`, a Server-Sent Events stream with the person's counts ([HTTP API: the Inbox](../reference/http-api/collaboration.md#inbox)).

Decide tasks with `decide_task`. The Inbox belongs to a person: a project token gets `403 inbox_people_only`. Use a personal agent token or an OAuth connection. References: [MCP: the Inbox](../reference/mcp-tools/collaboration.md#inbox), [HTTP API: the Inbox](../reference/http-api/collaboration.md#inbox).
