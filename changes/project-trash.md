## Deleted projects can be restored

Summary:
- Added: a deleted project can be restored for 90 days, exactly as it was, by an administrator of its organization or an instance admin (Organization settings and Server admin › Deleted projects). Its website and API stop at once
- Added: **Delete for good** removes a deleted project at any time, with its snapshots if you want; how long projects are kept is a setting of the server (0 = delete at once)
- Breaking: `DELETE /v1/projects/:projectId` moves the project to the deleted projects instead of removing its data, and the activity event of a delete is `project.trashed`

### Upgrade notes

- **`DELETE /v1/projects/:projectId` keeps the data for 90 days.** The project answers `404` at once, as before, but its content and files stay on the server. A script that must remove the data calls `DELETE /v1/organizations/:oid/deleted-projects/:id?confirm=<name>` afterwards, in the session of an administrator. To delete at once on the whole server, set **Server admin › Deleted projects** to 0 days.
- **The activity event `project.deleted` means deleted for good.** A delete that can be undone is `project.trashed`, and a restore is `project.restored`. Change notification rules, exports and alerts that wait for `project.deleted`.
- **An organization with deleted projects cannot be deleted** (`409 organization_has_deleted_projects`). Delete them for good first.
- **Erasure requests** need **Delete for good**, with the project's snapshots.

### Added

- **Deleted projects** (TES-925). [Guide](../guides/projects.md#deleted-projects).
  - The delete dialog says until when the project can be restored, and the message after it offers **Undo**.
  - Organization settings › Deleted projects and Server admin › Deleted projects: who deleted it, when, days left, its space, **Restore** and **Delete for good**.
  - A restore brings back content, drafts, history, media, members, tokens, webhooks, settings, plugins and backups. What was due in the meantime does not run late; the restore lists it.
  - An hourly job deletes projects whose days are over. It leaves their snapshots and names them in the activity log.
  - The organization's backup policy leaves deleted projects out and covers a restored one again. Delete for good offers to delete the backups on the organization's targets too.
  - Agents: `list_projects` with `deleted: true` for organization administrators. Restoring and deleting are a person's in the Studio.
  - `separe-server project list --deleted`.
  - `GET /v1/instance/storage/usage` counts the files of deleted projects apart (`deleted`).
- Error codes `project_trash_busy`, `project_deleting`, `snapshots_not_deleted`, `project_delete_unfinished`, `organization_has_deleted_projects`.

### Changed

- Deleting a project for good also removes its media files from the storage.
- After a server restore, no deleted project is deleted for good for 7 days.
- Migration `104_project_trash.sql`: `projects.deleted_at`, `deleted_by` and `purge_started_at`.
