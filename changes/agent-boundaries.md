Summary:
- Breaking: Agent boundaries. Every write route and MCP tool has one of three tiers. Agents act within their role and policy (`agent`), some changes always wait for a person (`approval`), and credentials, people, secrets, AI agent governance and irreversible deletes are made in the Studio only (`studio`, `403 studio_only`). The MCP write tools of the Studio-only areas are removed.

### Added
- **Agent boundaries** ([Permissions › Agent boundaries](docs/reference/permissions.md#agent-boundaries)). One table in the server sorts every write route and MCP tool into three tiers:
  - `agent`: runs by role and agent policy.
  - `approval`: always waits for a person in Tasks or Approvals, whatever the policy.
  - `studio`: refused to agents.
  An agent is every caller that is not a person signed in to the Studio: API tokens of every kind, MCP and OAuth connections, the AI assistant, custom AI agents and `call_api`. The `separe-server` CLI keeps its commands.
- **`403 studio_only`** with `details.url` (the Studio screen where a person makes the change), `details.area` and a hint that tells the agent to hand the change to the person. The no-reads areas also refuse agent reads: the firewall, security traffic, sign-ins, sessions and other people's AI preferences.
- **Held HTTP calls.** A token's request to an approval-tier route answers `202` with the held call (`status: "approval_required"`, the approval's id). A person approves it in Tasks, and the call runs then. A credential without the permission the call needs is refused at once. **`403 approval_required`** answers an in-process call that was not held.
- **The approval floor reason `boundary`** for AI agents and the assistant. Its card says "Always waits for a person".

### Changed
- **Studio only for agents:**
  - Brand images and names, organization and project names, the look of emails.
  - AI provider keys, email transport and credentials, chat connections, notification channels, backup targets, social embed tokens and secret plugin settings.
  - Tokens, members, invitations, roles, agent policies and approval rules, sign-in methods and two-factor policies, and project transfers.
  - AI agents, their tools, autonomy, budgets, goals and eval cases. AI instructions and personas. Resuming paused agents. Pausing them and `propose_instruction` stay with agents.
  - Deleting a dataset, a project or an organization, restoring and deleting snapshots, pruning revisions and snapshots, purging the Trash, deleting other files (their dry runs stay), erasing analytics, deleting and downloading server backups, and starting a server update.
- **Always approval:** modules on or off, plugin install, uninstall and settings without secrets, webhooks, CORS origins, `promote_dataset`, `import_project_settings` and its route, copying to another server, and the plugin tools `og_configure`, `og_install_font`, `seo_configure` and `geo_llms_txt_update`. Their dry runs run at once.
- **`update_settings`** has a tier per section. Brand, the project name, email transport, AI providers and governance, personas, two-factor, sessions, sign-in, the embeds token, approval rules and security are Studio only. Modules, plugins and CORS wait for approval. The rest stays with agents.
- **The client CLI.** Over HTTP with a token, a held change stops the command with `approval_required` and the Tasks link. `separe demo website` creates the website's tokens only where the server is installed. Over HTTP it stops with `studio_only` before it downloads anything.
- **Tool budget.** The MCP surface drops to 272 tools.

### Removed
- **MCP tools:**
  - People and access: `create_token`, `update_token`, `revoke_token`, `invite_members`, `update_members`, `upsert_role`, `delete_role`, `set_user_role`.
  - AI governance: `upsert_ai_agent`, `delete_ai_agent`, `upsert_ai_goal`, `delete_ai_goal`, `upsert_ai_instruction`, `delete_ai_instruction`, `upsert_ai_eval_case`, `delete_ai_eval_case`, `read_user_ai_preferences`.
  - Channels and brand: `upsert_notification_channel`, `delete_notification_channel`, `test_notification_channel`, `upsert_chat_connection`, `test_chat_connection`, `set_brand_image`.
  - Irreversible and server: `delete_dataset`, `restore_snapshot`, `prune_revisions`, `purge_deleted_document`, `delete_other_files`, `delete_server_backup`, `start_update`.
  - Firewall and security: `get_firewall`, `update_firewall`, `test_firewall`, `update_firewall_lists`, the `instance_firewall_*` tools, `list_traffic`, `list_sign_ins`, `list_user_sign_ins`, `block_client`, `unblock_client`.

### Upgrade notes
- **Agents and scripts that changed Studio-only areas** get `403 studio_only`, or `Unknown tool` for a removed MCP tool. A person makes those changes in the Studio: the error's `details.url` links to the screen. The server CLI (`separe-server`, on the server's machine) keeps its commands for operators.
- **Scripts that use a token for modules, plugins, webhooks, CORS or settings imports** get `202` with a held call. Each one waits for a person in the project's Tasks (or the organization's or the server's Approvals). Make these changes as a person, or approve the held calls.
- **`separe demo website --url … --token …`** stops with `studio_only`. Run `npx separe-server demo website` where the server is installed, or create the website's three tokens in the Studio.
- **Agent policies:** nothing to change. The tiers apply on top of every policy. A policy cannot let an agent past a Studio-only area or an approval.
