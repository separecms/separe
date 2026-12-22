## Organization guards

Summary:
- Changed: administrators of a suspended organization can still take access away: revoke tokens, connections, invitations and preview links, and remove members
- Added: a spending cap an organization sets on its own AI connection

### Added

- **A spending cap on an organization's AI connection** (TES-864, [guide](../guides/ai/projects.md#spending-cap)). Its administrators set a limit per day, week or month in **Organization settings › AI › Connections**, where a bar shows the spend against it.
  - Only calls the organization's key paid for count, in its projects and its digests. At the cap they answer `402 ai_budget_exceeded` with `details.scope: "organization"`, and the server's connection does not take over.
  - A project's own budget holds on the organization's connection as well; the stricter one stops the call.
  - HTTP: `budget` in `PATCH /v1/organizations/:oid/ai`, `usage` in its `GET`. Changing it is a person's.
  - Migration `125_organization_ai_budget` adds an index to the AI log.

### Changed

- **A suspended organization can shut people and credentials out** (TES-894, [guide](../guides/organizations.md#suspending-an-organization)). Its administrators revoke organization tokens, agent connections and invitations and remove members, and in its projects they also revoke preview links (`revoke_preview_links` for agents). Everything else still answers `423 organization_suspended`. The Studio shows only these actions there.
- Preview links can be revoked, and members removed, in an archived project too.
- A project of a suspended organization cannot be unarchived until the suspension is lifted.
