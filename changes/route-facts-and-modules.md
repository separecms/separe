Summary:
- A suspended organization refuses its administrators' changes to notification channels, digests, client details and approvals too. The instance admin can still change it.
- The server does not start when a route or a settings section lacks its module or agent tier, so a gap in the permissions cannot ship unnoticed.

### Changed

- **Suspended organizations are read-only at every place.** These writes of an organization's administrators answer `423 organization_suspended` as well:
  - notification channels, rules and deliveries, digests and client details;
  - decisions about the organization's waiting agent calls.

  The instance admin still changes the organization and lifts the suspension.
- **Route facts.** A route declares its module, dry run and what it answers while saving is paused or the project is read-only where it is registered (`src/server/route-facts.ts`). Agent tiers stay in one table, `src/auth/agent-boundaries.ts`.
- **Optional modules.** Each module is one definition in `src/modules/`: its routes, MCP tools, hooks, jobs, widgets, kinds of tasks, settings and doctor checks. The core loops over the list and registers no module by name.
- An unknown path under the prefix of a module that is off, or of an archived project, answers `404 not_found` instead of `module_disabled` or `project_archived`.
- The hint of an unknown task id lists every form of id.

### Fixed

- `GET /v1/projects/:pid/structure/versions/:v` with a version that is not a whole number answers `400 bad_request` on both databases. On Postgres it answered `500`.

### Security

- An agent's write to a route without an agent tier is refused, and such a route or settings section stops the server from starting.
