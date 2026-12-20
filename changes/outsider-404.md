Summary:
- Breaking: a project you are not in answers `404 not_found` "Project <id> not found" on every route, the delivery API of public projects included; `403` is only for members who lack a permission.

### Changed

- **Callers outside a project** (TES-902). A person who is not a member, a token of another project or an organization token of another organization gets `404 not_found` "Project <id> not found" for every refusal on `/v1/projects/:id/…` and `/p/:id/…`, the same body as for an id that does not exist. On the delivery API of a public project they got `403 forbidden` "This credential has no access to project <id>" before. The published content of public datasets stays readable without a credential.
- **People of the project's organization who are not members of the project** are outside it too: `404`, and **Project not found** in the Studio. The project's members, its tokens, the organization's administrators and tokens and instance admins keep the precise `403` with the permission they lack.
- **Refused writes from outside stay in the activity log.** A write answered with the `404` of an unknown project is a `request.denied` event of the project (`details.status` is `404`), redacted for callers from other organizations as before.
- MCP is unchanged: a `project` the credential cannot reach answers `project_not_allowed`, word for word as for an unknown id; the role matrix now checks it.

### Upgrade notes

- API clients that told "no access" from "no such project" by `403` on `/p/<project>/…` get `404 not_found` for both. Check the credential instead: `GET /v1/projects` (MCP `list_projects`) lists the projects it can use.
- A person of an organization who opens one of its projects without being a member sees **Project not found** instead of **You do not have access**. Add them to the project, or make them an administrator of the organization.
