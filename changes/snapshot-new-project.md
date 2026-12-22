## A new project from a snapshot

Summary:
- Added: an administrator of the organization makes a new project from a snapshot: of a project, of a deleted project, or of one deleted for good whose snapshots remain. It starts with webhooks, automations and scheduled publishing off, and the dialog lists what to set up again

### Added

- **New project from a snapshot** (TES-925). [Guide](../guides/organization-backups.md#a-new-project-from-a-snapshot).
  - In the Studio: the snapshot's page (**New project from it…**), Organization settings › Backups (**New project from a snapshot…**) and Organization settings › Deleted projects (**Deleted for good, with snapshots**).
  - It brings the schema, datasets, documents, drafts, files, comments, discussions, notes, redirects, custom roles and the settings the content needs. Members, tokens, webhooks, automations and their secrets, website addresses, form notifications and AI settings stay behind; automations are off.
  - A dry run says all of it first; the result links to the screens of the new project.
  - Whose a snapshot is comes from the server's records (the project, the activity log, the backup history), never from the files on a target: one organization never reaches another's snapshots. Snapshots of a project deleted for good on the server disk need the activity entry of its deletion, or an instance admin.
  - The organization's quotas of projects and storage are checked before anything is written. The new project appears only when it is whole; one whose making was interrupted is removed by the hourly job.
  - HTTP: `GET /v1/organizations/:oid/project-snapshots`, `GET …/project-snapshots/:source`, `POST …/project-snapshots/:source/:id/new-project` with `dryRun`. Agents preview it with `call_api`; making it is a person's.
  - `separe-server backup restore <id> --new-project [--name] [--organization] [--target]`, and `backup list --project` for a deleted project.

### Changed

- The delete-for-good dialog says that the snapshots it keeps can become a new project.
