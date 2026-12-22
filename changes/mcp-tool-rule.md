Summary:
- Added: **Agents pause notifications as a setting.** `update_settings` pauses rules, digests or the chat app of a project, an organization or the server, in the section `notificationPauses`.
- Added: **Ready HTTP requests for agents.** The server skills list the `call_api` request of each action that has no tool of its own, by area.
- Fixed: **Agents confirm two more destructive calls.** Copying a project to another server and deleting a page of a tree need `confirm: true` in `call_api`.

### Added
- **`notificationPauses`** in `get_settings` and `update_settings`, in every scope while the notifications module is on: `{ part, paused, until? }` ([Sections](docs/reference/mcp-tools/settings.md#sections)).
- **HTTP recipes** in the skills `separe-admin` (`api-recipes`, `api-recipes-content`), `separe-automations` and `separe-i18n`: webhooks, backup schedules, caches, resends, plugin installs, notebooks, discussion categories, the glossary and more.
- **What `?toolsets=all` costs**, measured, in the MCP reference, with the advice to name the toolsets a task needs ([Toolsets](docs/reference/mcp-tools.md#toolsets)).
- **For contributors:** a rule for which actions get an MCP tool, and a test that fails on a write route without a known agent path ([CONTRIBUTING](CONTRIBUTING.md#agent-tools-which-actions-get-a-tool)).

### Changed
- **`POST …/activity/archive/run` declares its dry run**, so `call_api` accepts `dryRun: true` for it.

### Fixed
- **`call_api` asks for `confirm: true`** before `POST …/copy-to-server` and `POST …/tree/:dataset/:type/delete`; a dry run needs none.
- **`describe_api`** no longer says that `PATCH …/hooks/:id` changes the webhook's dataset.
