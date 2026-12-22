## Suspended organizations

Summary:
- Changed: administrators of a suspended organization can still take access away: revoke tokens, connections, invitations and preview links, and remove members

### Changed

- **A suspended organization can shut people and credentials out** (TES-894, [guide](../guides/organizations.md#suspending-an-organization)). Its administrators revoke organization tokens, agent connections and invitations and remove members, and in its projects they also revoke preview links (`revoke_preview_links` for agents). Everything else still answers `423 organization_suspended`. The Studio shows only these actions there.
- Preview links can be revoked, and members removed, in an archived project too.
- A project of a suspended organization cannot be unarchived until the suspension is lifted.
