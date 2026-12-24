## Limits on changes: roles and tokens for some documents and some fields

Summary:
- A custom role, an organization role or a project token can be limited to some documents (one website, one office, a person's own listings) and to some fields.

### Added
- **Limit on changes** in the role and token forms: pick a field and its value, the person named in a field, a website, or write a filter. The form says in one sentence what the role can change, how many documents match and what new documents start with ([Limit a role to some documents, fields or languages](../docs/guides/access-control/members.md#limit-a-role-to-some-documents-fields-or-languages)).
- `writeScope: { filter, fields }` on roles, organization roles and project tokens, also in the settings file and archives. `POST /v1/projects/:projectId/roles/check` answers what a limit would allow before it is saved.
- The limit holds on every way to write content: the editor, actions, bulk actions, imports, history, the Trash, releases, schedules (checked again when they are due), sharing, AI actions and MCP tools. It hides nothing: people read what they read before.
- In the Studio, documents and fields outside the limit are read-only and say why. New documents and copies start inside the limit. Bulk actions skip what is outside and list it.
- `GET /v1/projects/:projectId` and MCP `get_project_context` return the limits as `scope.writeScopes` and the types to create as `scope.create`. A document's info has `writeScope`: what the caller may do with it.
- An agent's waiting call runs with the agent's access, so a person with a limit approves it only when the agent may change nothing more than they may. Drafts and proposals inside the limit are theirs to decide.
- Error codes `document_out_of_scope`, `field_not_writable`, `publish_out_of_scope`, `invalid_write_filter` and `write_scope_not_available`.
- Share images keep to the limit: a page's own picture needs its SEO field, and **Redraw** needs a page inside the limit. Plugins ask with `ctx.can(permission, { id })`.
- The demo has a *Journal editor*, a *Search editor* and, in the Real estate project, a *Broker*.

### Changed
- What is inside a read-only object or image field is read-only in the editor too.
