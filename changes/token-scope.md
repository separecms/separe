## Module permissions no longer read content

Summary:
- Breaking: **Module permissions read only their own area.** A token or custom role with only `analytics:read`, `email:read`, `automations:*` or another module permission reads content like an anonymous visitor; add `content:read` to read drafts, private datasets or the schema.

### Upgrade notes
- List the project's tokens (**Settings › API › Tokens**, `GET /v1/projects/:projectId/tokens` or MCP `list_tokens`) and custom roles. Find custom permission lists without `content:read`, `content:write`, `content:publish`, `assets:write`, `schema:write` or `admin`.
- Add `content:read` to such a credential when it also reads content: queries with `drafts` or `raw`, private datasets, history, the schema, the project, exports, assets, search, or the MCP tools `query`, `get_document` and `get_project_context`. The same holds when it enables automations whose steps read content, shares preview links, or should see activity events of private datasets.
- Tokens keep their permissions for life: make a new token with the new list, switch the client to it, then revoke the old one. Custom roles are changed in place.
- A credential that reads only analytics, the email log, automations or the activity log of public datasets needs no change.

### Security
- **A token with only a module permission read every dataset in its scope.** Any permission other than `content:create` and `dictionary:register` included `content:read`. A monitoring token with `analytics:read` could query drafts and private datasets, fetch documents and history, read the schema, export datasets and run the MCP read tools. Now only `content:write`, `content:publish`, `assets:write`, `schema:write` and `admin` include `content:read` ([Permissions: how permissions combine](docs/reference/permissions.md#how-permissions-combine)).

### Changed
- **Without `content:read`**, a credential gets the published documents of public datasets, as anonymous visitors do, and `403 forbidden` with `required: "content:read"` for everything else. Drafts and private datasets answer `403` to every caller that sent a credential, not `401`.
- **MCP:** a credential with only module permissions keeps its module tools, `whoami`, `list_projects`, `call_api`, `call_tool`, `describe_api` and `get_settings`. The server instructions leave out the content model, and its content tools answer `403 forbidden`, not `write_only_token` ([MCP: connecting](docs/reference/mcp-tools/connecting.md#serverdiscover)).
- **Search every project** (`GET /v1/search`, `search_everywhere`) leaves out the private datasets the caller cannot read, also from `skipped`.
