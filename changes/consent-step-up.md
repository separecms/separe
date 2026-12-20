Summary:
- When an agent asks for more access (`403 insufficient_scope`), the consent screen opens on **Custom** with the connection's choices and the needed permission ticked, and marks what is newly requested.
- Connecting the same app again replaces its earlier connection: **Account › Connections** lists it once.

### Changed
- **Consent screen of a step-up.** An app you connected before that asks for permissions its connection lacks says *… asks for more access*. The screen opens on **Custom**. Ticked: what the connection has, its projects, datasets and **Ask me before admin changes**, and the permission the refused call needed. Every permission the connection lacks is marked **Newly requested**. This works when the client opens the consent screen itself (it asks for the challenge's scope) and when you reconnect from Claude Code's `/mcp` (it asks for every scope: the permission a call was refused for in the last 30 minutes is ticked). The agent gets exactly what you tick, within your role, and admin connections still ask you to confirm it's you.
- **One connection per app.** Allowing an app you connected before replaces your earlier connection of it once the app has its new tokens; the earlier one works until then. The left column of the consent screen says so (**Replaces your connection**), the activity log records `oauth.grant_replaced`, and the approval's `oauth.request_approved` names the replaced grants. Other apps, and other people's connections of the same app, are not touched.
- `GET /v1/oauth/requests/:id` returns `existing` (the person's connection of the same app) and `stepUp` (`added`, `needed`); with an existing connection, `requested` and `defaults` include what it has.
- First connections are unchanged: read and drafts preselected, publishing, schema changes and admin never.

### Fixed
- A step-up left the earlier, narrower connection next to the new one in **Account › Connections** and in the organization's agent connections, and the consent screen of a step-up looked like a first connection (the recommended preset, nothing about the permission the agent needed).
