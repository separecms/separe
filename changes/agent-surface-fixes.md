Summary:
- Agents: a one-project connection that calls `create_project` hears to connect again with All my projects; `list_mentionable_people` is a default tool in projects with pages; skills link to the server's public docs pages.

### Changed
- **`list_mentionable_people` in the default tool list** of a project with page trees, Notion-style types or knowledge sources, next to `get_page_tree`, `get_backlinks` and `move_page`: agents writing page text find the people they can @mention without loading the `collaboration` toolset.
- **Skills link to public docs pages.** Skills served at `/v1/skills` and as MCP resources link to `<server>/llms/<path>`, which any agent can open, instead of `separe://docs/<path>`, which only MCP clients that read resources could. The `separe://docs/…` resources stay.

### Fixed
- **A one-project connection asking for `create_project`** (or another tool outside the project) answered that the tool needs another credential. It now says the connection reaches one project only and how to connect again: **All my projects** on the consent screen, and **Manage the project** to create projects.
