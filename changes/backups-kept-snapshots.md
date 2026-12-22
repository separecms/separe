## Snapshots of projects deleted for good

Summary:
- Added: The snapshots a deleted project leaves are listed with their size and end date, and go when their retention ends.
- Fixed: Snapshots that could not be deleted with a project are tried again every hour, and an incomplete delete leaves no files behind.

### Added
- **Snapshots of deleted projects** (TES-925), in **Organization settings › Backups** and, for every organization, in **Server admin › Backups › Projects** ([guide](../guides/organization-backups.md#snapshots-of-deleted-projects)).
  - The server records each snapshot a project leaves when it is deleted for good. The record does not depend on the activity log.
  - A person deletes them earlier by typing the project's name. A target that was removed or does not answer is shown, and the record stays.
  - API: `GET` and `DELETE /v1/organizations/:oid/backups/kept`, and the same under `/v1/instance/backups/kept`. MCP: `get_organization { backups: true }` and `get_server_backups { part: "kept" }`. Deleting is a person's.
- **Docs: the [recommended setup](../guides/organization-backups.md#several-websites-on-one-server)** for several websites on one server: a target off the server, what to keep outside it, and a restore to try out.

### Changed
- **Snapshots of a deleted project go when their retention ends.** This applies to projects deleted for good from this version on. Snapshots of projects deleted earlier are looked for once and get no end date.
- **A new project from a snapshot** of a project deleted for good uses the same record, so it works after the activity log's retention too.

### Fixed
- **A server without a trash (0 days)**: when the snapshots should go with the project and their target does not answer, the delete is tried again every hour, and the error shows.
- **Deleting a snapshot** reports a file that could not be deleted, and the next try goes on with the files that are left.
