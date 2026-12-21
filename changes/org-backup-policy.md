## Organization backups

Summary:
- Added: **One backup policy for a whole organization.** Its administrators set targets, a schedule and a retention once, and every project is backed up, a new one from its first day.
- Added: an overview of every project's backups for organization administrators, and an alert when one fails or is late.

### Added
- **Organization settings › Backups** (TES-925) ([guide](../guides/organization-backups.md)).
  - **Policy**: one or more targets, a schedule, a retention, and projects left out with a reason. Before it is saved, the Studio shows which projects it covers and which of their own schedules and targets wait.
  - **Projects**: the last backup, the next one, the size and the error of every project, problems first, with **Run now**. **History** lists every backup.
  - Each project writes under its own prefix on the shared target. The starts are spread over an hour.
- **A project under a policy** shows it read-only in **Settings › Data › Backups**. Its admins still back up now and restore. Changing its schedules or targets answers `403 organization_backup_policy`. The project's own schedules and targets are kept, and work again when the policy no longer covers it.
- **Alerts**: the organization's administrators get a notification and an email when a backup fails or is late (`organizations.backups`).
- **HTTP**: `/v1/organizations/:oid/backups` with its targets, history and `run`. `GET /v1/projects/:pid/backup/policy` also returns `organization` and `organizationAdmin`.
- **MCP**: `get_organization { backups: true }` returns the policy, without credentials, and the state of every project.
- **Doctor** counts projects covered by a policy, and warns about failing backups and a policy that uses only the server disk.
- **The demo organization** has a policy for the use-case projects. `demo --refresh` leaves an existing policy as it is.

Organizations without a policy work as before: each project sets its own backups.
