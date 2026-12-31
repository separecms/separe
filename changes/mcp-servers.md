Module: mcp_servers

Summary:
- Added: **Custom MCP servers.** Give a chat, a partner's or a writer's AI its own MCP address with chosen content, tools and tokens, and nothing else of the project.
- Changed: **A new token is easier to copy and use.** The dialog shows the secret once in one line, and the command for the AI client you choose.

### Added
- **Custom MCP servers** (module `mcp_servers`, off by default). Each server has an address (`/mcp/<address>`), the document types it shows with an optional condition, published content or drafts, and read, draft or publish access ([Custom MCP servers](docs/guides/mcp-servers.md)).
- **Tokens that open one server** (`tsm_…`), with an end date and an optional list of IP addresses. People can also connect with their account, inside what they may do themselves ([Tokens](docs/guides/mcp-servers.md#tokens)).
- **Approvals per server:** publishing, or every change, waits for a person ([Writing and approvals](docs/guides/mcp-servers.md#writing-and-approvals)).
- **MCP tools `list_mcp_servers` and `upsert_mcp_server`.** Agents propose a server, with a dry run that shows what it would show, and turn one off ([MCP: custom MCP servers](docs/reference/mcp-tools/mcp-servers.md)).
- **HTTP routes under `/v1/projects/:projectId/mcp-servers`** for servers, previews, tokens and connections ([HTTP API: MCP servers](docs/reference/http-api/projects.md#mcp-servers)).
- **The permission `mcp:manage`**, held by owners and admins; custom roles can grant it ([Permissions: custom MCP servers](docs/reference/permissions.md#custom-mcp-servers)).
- **The demo** has the servers *Website assistant* and *Draft writer*, and *Customer answers* in the Agent knowledge base ([What the demo shows](docs/getting-started/demo/what-the-demo-shows.md#agents-and-ai)).
- **In the Studio:** **Settings › API › MCP servers** lists the servers with their use. A server has the tabs **Connect**, **Content**, **Abilities** and **About**, and starts from an example ([Give an AI a part of your content](docs/manual/mcp-servers.md)).

### Changed
- **The dialog of a new token** (project, organization, personal, server and MCP server tokens) shows the secret in one line with **Copy**, and one command at a time for Claude Code, Cursor, Codex or another client. The command shows the token shortened; **Copy** gives all of it.
- **Every other secret that is shown once** has the same field and one quiet line under it: signing secrets of webhooks and channels, hook addresses of automations, calendar addresses, the email events address, form tokens and the backup passphrase.

### Fixed
- A refusal at `/mcp` with a character outside ASCII in its message answers `401`. It answered `500`, so the client could not start the sign-in.
