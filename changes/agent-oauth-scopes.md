Summary:
- Fixed: **Agents get schema and admin rights over OAuth.** OAuth agents (Claude Code, claude.ai, Cursor) can be granted schema changes and project management: the consent screen offers `schema:write` and `admin` (unticked), and a call that needs a scope the connection lacks answers `403 insufficient_scope` so the client can ask for it.
- Changed: **Agent quickstart for a new project.** The AI coding agents guide covers a server with no project yet: connect, create the project, set up the schema, and the CLI path within one session.

### Added
- **MCP step-up authorization.** An OAuth connection that calls a tool its grant has no scope for, while the person who connected it holds the permission, gets HTTP `403` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="…", resource_metadata="…"` (MCP authorization spec, scope challenge handling). `scope` is what the grant holds plus what the call needs, so a client that re-authorizes with it keeps its other scopes. The JSON-RPC error carries `data.code: "insufficient_scope"`, `details` (`tool`, `required`, `scope`) and a hint. Examples: `upsert_type` without `schema:write`, `create_project` without `admin` on a grant over all projects. A person whose own role lacks the permission, and API tokens, keep the usual tool error.

### Fixed
- **The `/mcp` 401 challenge names every grantable scope** (`content:read content:write content:publish assets:write schema:write admin`). MCP clients authorize with exactly that scope and the consent screen offers only what was asked for, so `schema:write` and `admin` could not be ticked before. The consent screen still preselects read and drafts only; publishing, schema changes and admin stay explicit ticks under **Custom**.

### Changed
- **Docs: AI coding agents.** The guide starts with the three paths: an existing project, no project yet (an OAuth grant over all projects with `admin`, an organization token or an instance admin's personal agent token, then `create_project`), and a local server from scratch (`npm create separe -- --yes`). It says that Claude Code loads MCP servers at start, so a connection added in a session works after a restart, and that the CLI (`separe login`, `separe schema deploy`, `separe documents create`, `separe typegen`) works at once.
- **One wording for the schema owner.** New projects start with a live schema; the first `separe schema deploy` makes code the owner (without `--takeover` while nothing was modeled live). `/llms.txt`, the `get_schema` description, the agent docs, the CLI reference and the skills say the same.
- **Docs: the admin approval option of OAuth grants.** "Ask me before admin changes" is off unless the person ticks it; the reference said it was on by default.
