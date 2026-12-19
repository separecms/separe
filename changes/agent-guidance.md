Summary:
- Added: **Public docs for agents.** Every docs page is Markdown at `/llms/<path>.md` without signing in; `/llms.txt` is a slim index of http links, and `/llms-full.txt` has every page in one file.
- Changed: agents are told which steps are a person's: the setup checklist marks them with the Studio link, and a valid credential in the wrong place hears why (`token_requires_mcp`, `tool_not_granted`).
- Changed: `separe agents mcp --scope project` writes only for the agents the repository uses; `--client all` writes every one.

### Added
- **`GET /llms/<path>`** serves one page of `docs/` as Markdown (links as `/llms/…` addresses) or an image it shows, public and cached like `/v1/skills`; only files inside `docs/`. **`GET /llms-full.txt`** has the orientation, every page of the docs index in full and the skills ([Meta, docs and MCP](docs/reference/http-api/meta-and-mcp.md#meta)).
- **`401 token_requires_mcp`**: a valid personal agent token (`tsu_…`) or an OAuth token issued for MCP, sent to the HTTP API, with a hint to use `/mcp`, `npx separe login` or a project token ([Error codes](docs/reference/http-api/error-codes/general.md)).

### Changed
- **`/llms.txt` is slim** (about half the size): http links to the public pages instead of `separe://docs/…` addresses that work only over MCP, summaries for Getting started and AI agents, titles elsewhere, and each skill as a link to its Markdown. `/llms/ai-coding-agents.md` links to `/llms/…` pages too.
- **The setup checklist marks a person's steps.** `get_project_context { setup: true }` and `GET /v1/projects/:projectId/onboarding` give an item's `person` (`steps` with `tier` `studio` or `approval`, and `url`, the Studio screen) by the agent boundaries: the read token, the CORS origin, invitations, the email transport and connecting an agent. `tools` names only what an agent can do ([Getting started checklist](docs/guides/projects.md#the-checklist-for-scripts-and-agents)).
- **`tool_not_granted` for tools outside projects.** A tool that exists but needs another credential (`create_project` with a project token, the instance and organization tools) answers `403 tool_not_granted` with the reason and `details.credential`, directly and through `call_tool`, instead of `unknown_tool` ([Error codes](docs/reference/http-api/error-codes/ai-and-mcp.md)).
- **Accounts keep their account tools.** A personal agent token, an account connection and an organization token list `list_projects`, `list_organizations` and `create_project` with one project or a default project too ([Toolsets](docs/reference/mcp-tools.md#toolsets)).
- **`separe agents mcp --scope project`** writes a file only for the agents the repository uses: their project file or folder is there, or their program is on `PATH` (on macOS also the Cursor or VS Code app). `--client all` writes every agent's file ([separe agents](docs/reference/cli/login-and-agents.md#agents)).
- **`invalid_token`** is now only for unknown, expired or revoked tokens.
