Summary:
- Added: the AI assistant outside projects. **✦ Ask** opens on the project list, organization screens, Account and Server admin, on the server's model, with tools that follow your role: documentation for everyone, organization settings for their administrators, the server's settings for instance admins. Every change waits for your click on Run.

### Added

- **The assistant outside projects** ([guide](../docs/guides/ai-assistant.md#outside-projects)): the same panel, conversations and Run/Cancel cards on every screen outside projects. The panel shows **Server** or **Project** next to its name, and the chip shows the screen (for example *Server admin › Modules & plugins*).
  - It runs on the server's model (Server admin › AI) and needs the `ai` module on for the server. Without a model, an instance admin sees the assistant with a link to set one up; everyone else does not see it.
  - Its tools follow the person's role: everyone gets the documentation, their projects and organizations; organization administrators the tools of the organizations they administer; instance admins the server's settings, modules, firewall, AI (secrets masked), site address, email, backups (list and back up now), updates (check), users, organizations and the health checks.
  - No tool for what cannot be undone: deleting users or organizations, restoring a backup, purging, creating or revoking tokens. `call_api` refuses deletions and restore, purge, erase, wipe and reset paths (`403 assistant_irreversible`). The assistant says where to do them in the Studio.
  - No project budget; each call is in the AI log without a project, with its cost.
  - ⌘K offers **Ask <name>** outside projects too.
- **HTTP API:** `GET /v1/ai/assistant/status`, `POST /v1/ai/assistant` (a streamed turn), `POST /v1/ai/assistant/calls/:id/run|cancel` and `GET|PATCH|DELETE /v1/ai/assistant/conversations[/:id]` for signed-in people. `GET /v1/instance/ai/conversations` takes `scope=instance|project`.

### Changed

- **Inside a project the assistant does not change the server's settings:** a tool call with `scope: "instance"` is `403 assistant_instance_scope`, and the panel tells instance admins to open the assistant in Server admin.
- Activity `ai.assistant_message` has `details.scope` (`project` or `instance`).
- The database allows conversations, runs, held calls and AI log rows without a project (migration `047_assistant_instance_scope`).
