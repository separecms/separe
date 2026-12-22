## One approval model

Summary:
- Added: **approval rules for the organization and the server.** They hold in every project below, can make agents' calls wait, and a lower level can only add to them
- Changed: agent calls that wait at an organization or the server are in the Inbox (Needs you) of the people who decide them; the separate queues are gone
- Breaking: the routes `/v1/organizations/:oid/approvals` and `/v1/instance/approvals` and the MCP tools `list_approvals` and `decide_approval` are replaced by `/v1/inbox/tasks`, `list_tasks` and `decide_task`

### Upgrade notes

- **HTTP.** Replace `GET /v1/organizations/:oid/approvals` and `GET /v1/instance/approvals` with `GET /v1/inbox/tasks`, and `POST …/approvals/:id/decide` with `POST /v1/inbox/tasks/:id/decide`. The answers are `{ tasks, open }` and `{ task }`; a waiting call has `status: "open"` instead of `pending`, and its `tool`, `args`, `result` and `expiresAt` are in `details`.
- **MCP.** Replace `list_approvals { id }` with `list_tasks { id: "call:<id>" }`, `list_approvals` with `list_tasks { scope: "organization" }` (or `"instance"`), and `decide_approval { id }` with `decide_task { id: "call:<id>", decision: "cancel" }`. Agents that list their tools again pick this up by themselves.
- Calls that wait now keep waiting, with the same people and the same deadline. Existing project rules keep their meaning, and no new rule is set.

### Added

- **Approval rules at three levels** ([Approval rules](../guides/approvals.md#approval-rules)). **Approvals** in Settings › Members, Organization settings and Server admin edits the rules of that level and lists the ones from above. Routes: `GET`, `PUT /v1/organizations/:oid/approval-rules` and `/v1/instance/approval-rules`; agents read them with `get_settings { section: "approvals" }` in every scope.
- **Agents' calls wait** (`hold` on a rule): the calls of agents a rule covers wait for a person, whatever their connection's policy or autonomy says.
- **Several approvers outside projects.** A rule can ask for two instance admins before an agent creates an organization. A rule that asks for more people than there are refuses the call at once (`400 approval_unavailable`).
- **An Inbox outside projects.** The bell on the project list, an organization and Server admin opens the agent calls that wait there.

### Changed

- The pages **Approval rules** (project) and **Approvals** (organization, server) are one screen, **Approvals**.
- Needs you and its count include the calls that wait at an organization or the server you administer. `GET …/inbox/counts` has them in `outside`.
- An approval counts only while its giver may still approve.
- A proposed instruction that changes starts its approvals again.
- A connection limited to some projects gets `403 forbidden` for the calls outside projects over HTTP, its own included; it follows them over MCP.
- Migration `110_agent_call_approvals`.

### Removed

- The routes `/v1/organizations/:oid/approvals…` and `/v1/instance/approvals…`, and the MCP tools `list_approvals` and `decide_approval`.

### Fixed

- Closing a dialog, a side panel or a question with Esc returns the focus to the button that opened it, also when a menu opened it.
