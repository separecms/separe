Summary:
- Breaking: the knowledge module and its builds are removed: the Knowledge screen, the bases, the compiled entries' outline, builds, knowledge conflicts and gaps in Tasks, their MCP tools and routes. Passages, file text, `get_passages` and search stay in the core.

### Upgrade notes

- **Agents and scripts:** the MCP tools `get_knowledge_outline`, `get_knowledge_entry`, `search_knowledge_base`, `start_knowledge_build` and `get_knowledge_build`, the routes `/v1/projects/:projectId/knowledge…`, the `update_settings` section `knowledge` and the module `knowledge` are gone; a module switch that names `knowledge` answers `400 not_a_module`. Use `search_documents` (with `passages: true`), `get_passages`, `query` and the page tree tools instead ([Passages and file text](docs/guides/passages.md)).
- **Tasks:** the task kind `knowledge_issue` (`kissue:<id>`) is gone, and so are its open tasks.
- **Dashboards:** the purpose and template `knowledge` and the widget `knowledge` are gone. A dashboard defined in code that places `widget('knowledge')` fails to deploy with `unknown_dashboard_widget`: remove it from `separe.dashboard.ts` before you deploy the code. The server removes the widget from dashboards arranged in the Studio.
- **Prompts:** the assistant and custom agents no longer get a knowledge outline in their prompt. Instructions saved from resolved conflicts stay, as ordinary instructions of the dataset.
- **Entries you have:** the upgrade (migration 102) keeps every knowledge entry as an ordinary private document of the type `knowledgeEntry`, which it adds to the project's schema with the same fields. Entries keep their tree, drafts, history and releases; nothing reads them as a knowledge base any more. In a project with documents restricted to chosen people, the upgrade restricts the entries to project admins, because an entry no longer inherits the lists of the restricted documents it cites; share them again as you want them. Delete the type and its entries when you do not need them.
- **A schema managed in code:** add the `knowledgeEntry` type to the code (`get_schema` shows it), or delete the entries first; otherwise the next deploy reports the type as removed.
- **Builds and issues** are deleted with their tables. The knowledge settings and switches are removed from projects, organizations and the server.
- **Snapshots and archives made before the upgrade:** a project snapshot restored with its schema brings back a schema without `knowledgeEntry`; restore it without the schema, or add the type again after the restore. An archive with knowledge entries imports only into a project that has the type.
- **Error codes** removed: `invalid_knowledge_settings`, `knowledge_base_not_found`, `knowledge_entry_not_found`, `knowledge_build_not_found`, `knowledge_build_running`, `knowledge_build_finished`, `knowledge_base_invalid`, `knowledge_issue_value_required` and the build error `knowledge_build_interrupted`.
- **The SDK:** `PROJECT_WIDGETS` of `separe/dashboard` has no `knowledge`.

### Removed

- The `knowledge` module: knowledge bases, the Knowledge screen under Work, the built-in entry type and its outline, freshness badges, builds (planning and writing with the `actions` agent, incremental rebuilds, the stand-in build), conflicts and gaps as tasks and as instructions, the dashboard purpose, template and widget, the prompt segment **Knowledge outline**, the MCP tools, routes, settings section and error codes above.
- Entries no longer inherit the sharing lists of the restricted documents they cite.

### Changed

- Passages and file text have their own guide, [Passages and file text](docs/guides/passages.md), and stay in the core: `get_passages`, `search_documents { passages: true }`, `GET /p/:projectId/v1/passages/:dataset/:id` and `GET /p/:projectId/v1/file-text/:dataset`.
- **`get_passages` says what `joinedKey` means** in its description: a block joined into an earlier passage answers that passage; cite the passage's key.
- Migration `102_knowledge_build_removed` (both engines): adds `knowledgeEntry` to the schema of projects with entries, restricts the entries where restricted documents exist, drops `knowledge_builds` and `knowledge_issues`, and removes the knowledge settings, switches and dashboard widgets.
