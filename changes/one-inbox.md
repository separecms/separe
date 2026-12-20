Summary:
- Breaking: one Inbox and one count. The bell opens the Inbox and shows **Needs you**: tasks waiting for you, comment threads waiting for your answer and direct asks until opened. Tasks is the Inbox's **All tasks** tab. The MCP tool `list_comment_notifications` and the routes `…/comments/notifications` are gone: use `list_inbox` and the new `update_inbox`.
- The dashboard's **Needs you** widget, the organization home and `get_project_context` (`inbox.needs`) show the same number.

### Upgrade notes

- **MCP:** `list_comment_notifications` is removed. Read a person's notifications with `list_inbox { tab: "updates", unread?: true }`; each item's `notification` holds the former notice (`reason`, `comment`, `document`, `discussion`, `mention`, `note`). Mark them read with `update_inbox { ids, read: true }` instead of `markRead`. Agents that load single tools by name (`load_tools { names: ["list_comment_notifications"] }`, an agent's tool list) name `list_inbox` and `update_inbox` instead.
- **HTTP:** `GET /v1/projects/:projectId/comments/notifications` and `POST …/comments/notifications/read` are removed (`404`). Use `GET /v1/projects/:projectId/inbox?tab=updates` and `POST /v1/projects/:projectId/inbox/state { ids, read: true }`.
- **Counts:** `GET …/inbox/counts` adds `asks`; `needs` now counts the direct asks too, and `updates` counts the unread updates that are not asks, up to 1000. A client that showed `tasks` or `updates` as a badge shows `needs`.
- **Studio addresses:** `/tasks`, `/tasks?tab=<view>` and `/tasks/<task id>` redirect to the Inbox (`inbox?tab=tasks&view=<view>`, `inbox/tasks/<task id>`); bookmarks keep working. The automation tasks filter is `show=mine|all|closed` (it was `view=`). Links in emails and agent hints point at the new addresses.
- **Notifications about tasks:** `review.waiting` and `review.reminder` are no longer rows in Updates (their task already waits in Needs you). Email and channel delivery of both is unchanged.
- **Dashboard widget data:** the `tasks` widget (`GET /v1/dashboards/project/:projectId/widgets/tasks/data`) answers `{ needs, items }`, the Needs you count and its first items (`id`, `kind`, `title`, `path`), instead of the open task list.

### Changed

- **One count, Needs you:** the length of the Inbox's Needs you list. It counts open tasks you may decide, comment threads waiting for your answer, and direct asks (review requests, agents' questions, page and discussion mentions) until you open them; snoozed and done items do not count. A comment mention counts once, as its thread. The count is per project and no longer stops at 100.
- **The bell** in the top bar links to the Inbox and carries the only badge; when nothing needs you and there are unread updates it shows a dot. Its popover is gone. **Inbox** in the sidebar has no number; `G` `I` opens the Inbox.
- **All tasks** is a tab of the Inbox, with its kinds (AI proposals, Agent drafts, Requests, Automations, Failed schedules) in a **View** menu. Tasks is no longer a sidebar tool; `G` `T` and ⌘K "All tasks" open the tab. The cross-links between the Inbox and Tasks are gone.
- **Updates** has no number; unread rows stay bold. Opening a direct ask in Needs you marks it read.
- The dashboard's tasks widget is **Needs you**, with the same count as the bell; the organization home lists Needs you per project under **Needs your attention**.
- The Inbox's sources (comments, mentions, discussions, notes and the Inbox's own notifications) are one registry in the core (`src/inbox/sources.ts`), so every notification of a person is in one place.

### Added

- MCP tool `update_inbox` `{ ids, read?, done?, snoozeUntil? }` (collaboration toolset, core; a person's credential), with its tier in the agent boundaries.
- `get_project_context` answers `inbox: { needs, unreadUpdates }` for a person (`null` for a project token).
- Docs: [Inbox › The count](docs/guides/inbox.md#the-count) and [Inbox › All tasks](docs/guides/inbox.md#all-tasks).
