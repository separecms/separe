Summary:
- Inbox: one place per person for Needs you, Updates and My work, with snooze, done and read; the bell is its Updates, and the Tasks badge counts the same tasks as Needs you.
- Approval rules: ask for two approvers for publishing or schema changes, or approvals from given roles or people; enforced on every approval (Studio, HTTP, `decide_task`), with a dry run, and reminders for tasks that wait or expire.
- Notifications for review requests, new tasks, reminders, agents' questions and goal reports, failed automation runs and saved view matches, each by email right away, in the daily digest or off.

### Added
- **Inbox** (`/p/<project>/<dataset>/inbox`, the bell's **Open Inbox**, **Tasks › My Inbox**, ⌘K). **Needs you** lists the open tasks you may decide and the comment threads waiting for your answer; **Updates** your notifications (unread rows bold); **My work** your unpublished drafts, scheduled publishes, agent runs and the tasks you asked for. Snooze any item (later today, tomorrow, next week, in a week), mark updates done, read or unread; **Show** lists the snoozed and done ones. Search and a kind filter in the list header.
- **Approval rules** in **Settings › Members › Approval rules**: a rule covers tasks by what they do (publishing, schema changes, content changes, agent calls and instructions, automation steps), document types, datasets and risk, and asks for 1 to 5 approvals from anyone who may decide them or from named roles and people. A covered task shows **1 of 2 approvals**; the last approval decides it. Agents and tokens never count. **Check which open tasks they cover** is the dry run. Agents: `update_settings { section: "approvals" }`; HTTP: `GET`/`PUT /v1/projects/<project>/approval-rules`.
- **Reminders**: a task that waits longer than the project's reminder time (24 hours by default) or expires within a day reminds the people it waits for, once.
- **Notification kinds** in **Account › Notifications**: `review.waiting`, `review.requested`, `review.reminder`, `agents.escalated`, `agents.goals`, `automations.failed`, `views.matched`; each right away, in the daily digest (except reminders) or off. The Inbox shows them whatever the choice. They come from the activity log: `automation.run.failed`, `ai.agent.escalated`, `ai.goal.issues_found` and `ai.agent.acted` (as `agents.run`) notify their people, within each person's read access.
- **Review requests**: `POST /v1/projects/<project>/inbox/review-requests` and `send_review_request` ask members to review a document.
- **Saved view subscriptions**: `PUT /v1/projects/<project>/inbox/subscriptions` and `set_view_subscription` notify a person when a document enters a view they follow.
- MCP tools `list_inbox`, `update_inbox`, `send_review_request`, `set_view_subscription`, `get_notification_preferences`, `update_notification_preferences` (toolset `collaboration`); `list_tasks` and `GET …/tasks` carry `approval` on covered tasks.
- **Tasks › All** rows have a ⋯ menu: open, snooze in your Inbox, copy the link.
- Demo: demo@example.com's Inbox has an update of every kind, one read and one snoozed, follows the view *Reading list*, and the project has the rule *Two people approve publishing policies*.
- Error codes `inbox_people_only`, `invalid_snooze`, `invalid_approval_rules`, `already_approved`, `approval_rule_forbids`. Activity actions `project.approval_rules_updated`, `task.approval_recorded`, `document.review_requested`.

### Changed
- **Tasks**: the review inbox tab is **AI review**; open items no longer carry a "Waiting" chip. The sidebar's Tasks badge counts the tasks that wait for you (a task you already approved, or one a rule keeps for other people, is not counted), the same as the Inbox's Needs you.
- The bell lists the Inbox's notifications with the mentions and replies, says how many items wait for your decision, and opens the Inbox; unread rows are bold instead of tinted.
