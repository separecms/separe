---
updated: 2026-12-22
---

# Organization backups

An organization administrator sets the backups of all the organization's projects once. Every project is backed up by that policy, a new one from its first day. A project's admin sees the policy, backs up now and restores, but cannot change, pause or add to it.

Without a policy, each project sets its own backups ([Backups and migration](../self-hosting/backups-and-migration.md#5-schedules-and-retention)).

**On this page**

- [Turn the policy on](#turn-the-policy-on)
- [What the policy holds](#what-the-policy-holds)
- [What a project can still do](#what-a-project-can-still-do)
- [See how it goes](#see-how-it-goes)
- [Alerts](#alerts)
- [Restore a project](#restore-a-project)
- [Snapshots of deleted projects](#snapshots-of-deleted-projects)
- [When something changes](#when-something-changes)
- [Several websites on one server](#several-websites-on-one-server)
- [Agents and the API](#agents-and-the-api)
- [See also](#see-also)

## Turn the policy on

You need the organization role **administrator**, or to be an instance admin.

1. Open **Organization settings › Backups › Policy**. On a server with one organization, an instance admin finds it in **Server admin › Project backups**.
2. Add a target with **Add target**, and **Test** it. Use storage off this server, such as an S3 bucket or a Hetzner Storage Box ([Backup targets](../reference/backup-targets.md)).
3. Set the schedule and the retention.
4. Turn on **Back up every project** and click **Save**.

Before anything is saved, the Studio lists the projects the policy covers. For each one it names the project's own schedules and targets that wait from then on.

They are kept. When you turn the policy off, or leave the project out, they work again as they were. The dialog then also names the projects that nothing backs up any more.

## What the policy holds

- **Targets**, one or more. Every backup goes to each of them.
  - The kinds are those of a project: S3-compatible, SFTP and FTP. A local directory and rclone need an instance admin.
  - The credentials belong to the organization. Projects never see them, only a target's name and kind.
  - Each project writes into its own folder, `projects/<projectId>/`, under the target's prefix. A project never lists or restores another project's snapshots.
  - **Encrypt snapshots** works as for a project's target ([Encryption at rest](../self-hosting/backups-and-migration.md#encryption-at-rest)).
- **Server disk**: allowed, with a warning. A lost server or disk loses the websites and their backups together. Use it next to a target off the server, not instead of one.
- **Schedule**: a preset or a cron in UTC, at most once an hour. The projects do not start together: each has its own minute in the hour after the schedule's time, the same one every day.
- **Retention**: applied to each project separately, on each target. It removes only the snapshots the policy made ([Retention](../self-hosting/backups-and-migration.md#retention)).
- **Left out**: projects the policy does not cover, each with a reason. Such a project sets its own backups.

A new project gets its first backup within a day, also with a weekly or monthly schedule.

## What a project can still do

While the policy covers a project, its **Settings › Data › Backups** shows the organization's schedule and targets, the last backup and the next one. The project's admin can:

- **Back up now**: one more snapshot on a target of the policy. The retention does not remove it.
- **Restore** any snapshot, from the policy or from before it.
- Download snapshots, compare them, and copy the project to another Separe server.

The project's own schedules, and its targets except other Separe servers, are read-only. A change answers `403 organization_backup_policy` in the Studio, over the API, over MCP and in the CLI.

Snapshots on the organization's targets, and those of the policy on the server disk, are deleted only by an administrator of the organization.

Two things stay as they are without a policy:

- The server takes safety snapshots before a restore, an import or a promotion.
- An instance admin can turn off the backups of one project. That is above the policy: the project then shows as **Turned off** ([Server backups](../self-hosting/server-backups.md#the-hub-every-projects-backups)).

## See how it goes

**Organization settings › Backups** lists every project, problems first: the last backup, the next one, the size and the error.

- **Failing**: the last backup failed on at least one target. The others were still written. The error names the target.
- **Late**: the next backup should have run some time ago.
- **No schedule**: neither the policy nor a schedule of its own backs the project up.
- **Turned off**: an instance admin turned the project's backups off.
- **First one due**: covered, and not backed up yet.
- **Backed up**: the last backup succeeded.

**Run now** on a row backs that project up at once, for example after you repaired a target. **History** lists every backup of the organization's projects, with filters by result, project and time.

## Alerts

When a backup fails or is late, the organization's administrators get a notification and an email. They hear about a project once, until it is backed up again.

- Each administrator can turn it off in **Account › Notifications** (**Organization backups**).
- A failure is also in the activity log, as `organization.backup.failed`.
- A suspended organization sends no alerts.

## Restore a project

Open the project's **Settings › Data › Backups** and choose **Restore…** on a snapshot. It works as without a policy, with a dry run and a safety snapshot first ([Restore](../self-hosting/backups-and-migration.md#6-restore)).

## A new project from a snapshot

An administrator of the organization makes a new project from a snapshot, in the same organization. The snapshot can be of:

- **a project of the organization**, to try something out on a copy;
- **a deleted project**, in the trash;
- **a project deleted for good**, whose snapshots are still on an organization target or the server disk.

The project the snapshot comes from is not changed.

### Where

- **The snapshot's page** in the project's **Settings › Data › Backups**: the menu › **New project from it…**
- **Organization settings › Backups**: **New project from a snapshot…**, then choose the project and the snapshot.
- **Organization settings › Deleted projects**: **Deleted for good, with snapshots** lists the projects that are gone and still have snapshots, each with **New project…**

The dialog reads the snapshot first and says what comes along, what is off and what stays behind. After it, the same lists link to the screens of the new project.

### What comes along

- The schema, every dataset with its visibility, the documents with their drafts and history, and the files.
- Comments, discussions and notes, with their files. Their authors stay as long as they have an account on the server.
- Redirects, custom roles, and who may open the restricted documents.
- The settings the content needs: languages, websites, URL patterns, the time zone, media, maps, feeds, forms' statuses and retention, dashboards, type locks and the plugins.

### What is off

A copy must not act as the real website:

- **Webhooks**: none come along.
- **Automations**: the module is off in the new project. No flow and no secret comes along.
- **Scheduled publishing**: nothing is scheduled. Releases and document schedules are not in a snapshot.

### What does not come along

- **Members**: whoever makes the project owns it. The organization's administrators can open it too.
- **API tokens**: a website or an agent needs a new token and the new project id.
- **Website addresses**: domains, the preview address and allowed origins are empty. Each website gets a placeholder address on `example.com`.
- **Form notifications**: who gets an email about a submission, and which websites may send one.
- **Notifications and email**: channels, chat connections, digests and the project's email settings.
- **AI**: settings, agents, instructions and approval rules.
- **Snapshots and backup schedules**: the organization's policy backs the new project up like any other.

### Whose snapshots

The server decides from its own records whose a snapshot is, never from the files on a target. A target can be shared, so one organization never reaches another's snapshots.

- **A project of the organization**, live or in the trash: its snapshots, on its targets and the server disk.
- **A project deleted for good**: those the server [keeps a record of](#snapshots-of-deleted-projects).
- **Snapshots on the server disk that no record names**: only an instance admin can use them. They see such projects marked **Unknown organization**.
- **A project's own targets** are gone with the project. Copy a snapshot to an organization target first if you need it later.

### What can stand in the way

- **The organization's quota** of projects or storage is full: `409 quota_exceeded`. It is checked before anything is written.
- **A damaged snapshot**: `422 invalid_snapshot`. Choose another one.
- **The organization is suspended**: `423 organization_suspended`.
- **A file of the snapshot is missing**: the documents come without it, and the result says how many.
- **A setting of the snapshot is not valid any more**: it stays behind, with a warning.

The new project appears only when it is whole. When the server stops halfway, nobody sees what there is, and the hourly job of the trash removes it.

### On the server

`separe-server` makes the project from the command line, also from a project that is deleted:

```bash
npx separe-server backup list --project <deleted project id>
npx separe-server backup restore <snapshot id> --project <project id> --new-project --dry-run
npx separe-server backup restore <snapshot id> --project <project id> --new-project --name "Shop, spring"
```

`--organization <slug>` names the organization when nothing on the server does. `--target <name>` reads the snapshot from that target.

## Snapshots of deleted projects

When a project is [deleted for good](projects.md#delete-for-good), its snapshots stay unless the person has them deleted too. The server writes down each one. While there are any, **Organization settings › Backups** lists them under **Snapshots of deleted projects**: where they are stored, their size, and until when they are kept. An instance admin sees those of every organization in **Server admin › Backups › Projects**.

### When they go

- **Snapshots of a schedule** go when its retention would have removed them, had the backups gone on. With "the last 7" and a daily schedule, the newest one stays 7 more days. With "6 monthly", it stays about 6 months.
- The time the project spent in the trash does not count.
- **Snapshots without an end date** stay until a person deletes them. These are the ones no retention applies to: made with **Back up now**, taken before a restore, or from a schedule that was off.
- The dates are set when the project is deleted for good. A later change of the policy does not move them.
- After a [server restore](../self-hosting/server-backups.md#restore) none of them goes for 7 days.

The server looks every hour and deletes what is due. It deletes only what its record names, in the project's own folder. While a project with the same id exists, for example after a server restore, it touches nothing.

### Delete them earlier

1. Choose the bin in the project's row.
2. Type the project's name and click **Delete snapshots**.

It cannot be undone. A person does this, an administrator of the organization or an instance admin; an agent cannot.

### When a target has a problem

The row says what is wrong, and the record stays:

- **The target does not answer**: the row has the error. A delete that is due, or that you asked for, is tried again every hour until it is done.
- **Not every snapshot was found here**: the target answers, but the files are not there. Check that it still points at the same bucket or folder, and that the disk is mounted.
- **This target was removed from the server**: the files are where they were, and the server cannot reach them. Delete them there yourself.

When the server cannot delete the files, you can take the snapshots off the list instead: open the same dialog and check **Only take what cannot be deleted off the list**. The files stay.

### Projects without a record

A project deleted on a server version that kept no record is looked for once. It uses what the server wrote down itself: the activity log, the history of backups, and the snapshots folder of the server disk.

- What it finds has no end date. Delete it when you do not need it.
- A folder on the server disk that no record names is shown to instance admins only, as **Unknown organization**.
- A target that does not answer is tried again for 30 days.
- **It cannot find** snapshots on a project's own target when the activity entry is gone, and those on an organization target that was deleted.

## When something changes

- **A target fails**: the other targets still get their backup. The project shows as failing, and the next run tries again.
- **You delete a target the policy uses**: refused with `409 backup_target_in_use`. Take it out of the policy first. The files on the target stay, but its snapshots are not listed any more. Those of deleted projects stay on their list, marked as on a removed target.
- **A project is archived**: it stays covered.
- **A project moves to another organization**: the new organization's policy covers it from then on. Snapshots on the old organization's targets stay there, and the project cannot reach them. The transfer's preview says so. Take a snapshot on the server disk first if you need them.
- **A project is deleted**: its backups stop, and it is in no list or alert. When it is [restored](projects.md#deleted-projects), the policy covers it again from the next run. When it is deleted for good, its backups stay until their retention ends, unless the person has them deleted too ([Snapshots of deleted projects](#snapshots-of-deleted-projects)).
- **The organization is suspended**: backups go on. The policy cannot be changed.

## Several websites on one server

The recommended setup for an agency or a company that runs several websites on one server. It survives a lost server, a deleted project and a mistake nobody noticed for weeks.

Two kinds of backups work together:

- **The organization's policy** keeps each website by itself. You restore one website, or one dataset, and the others go on.
- **[Server backups](../self-hosting/server-backups.md)** keep the whole server: accounts, settings, the secret key and every project. You need them when the server is lost.

### Set it up

1. **A target off the server for each organization.** Use a bucket or a storage box at another provider, or at least in another data center. Give it credentials of its own that open nothing else.
2. **Encryption on that target.** Turn on **Encrypt snapshots** and set a passphrase.
3. **A daily policy** with the default retention: the last 7, and 7 daily, 4 weekly and 6 monthly.
4. **The server disk as a second target**, if there is room. It makes a restore of yesterday's content quick.
5. **A daily server backup**, by the instance admin, encrypted and to a target off the server. Use another bucket or folder than the organizations do.
6. **Alerts that reach a person.** Leave **Organization backups** on in **Account › Notifications**, and check that the server [sends email](../self-hosting/email.md).

### Keep these outside the server

Store them in a password manager that at least two people can open:

- the passphrase of the server backups;
- the passphrase of each organization target;
- the server's `SEPARE_SECRET_KEY`;
- the sign-in to the storage provider.

Without the passphrase nobody can read an encrypted backup. A copy on the lost server does not help.

### Try a restore

A backup counts once somebody has restored it. Do this when you set it up, and then every three months:

1. **One website.** Make a [new project from a snapshot](#a-new-project-from-a-snapshot) on the target off the server. Open a few pages and images, then delete the project.
2. **The whole server.** [Restore the newest server backup](../self-hosting/server-backups.md#restore-on-a-new-server-with-docker) on another machine, with the passphrase from the password manager and not from the server. Keep the domain pointed at the real server.
3. **Write down** how long it took and what was missing.

`separe-server doctor` counts the projects a policy covers as backed up. It warns while a policy's only target is the server disk.

## Agents and the API

An agent reads the policy and the state of every project:

```json
{ "tool": "get_organization", "arguments": { "organizationId": "org_…", "backups": true } }
```

It needs a connection of an administrator, or an administrator token of the organization. Credentials are never in the answer. `keptSnapshots` in the answer lists the [snapshots of deleted projects](#snapshots-of-deleted-projects); deleting them is a person's. Changing the policy and its targets is Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

On a covered project, `create_snapshot` still works. It uses the policy's first target.

An agent previews a new project from a snapshot with `call_api`. Making it is a person's:

```json
{ "tool": "call_api", "arguments": { "method": "POST", "path": "/v1/organizations/org_…/project-snapshots/<project id>/<snapshot id>/new-project", "body": { "dryRun": true } } }
```

The routes are in [HTTP API: Organization backups](../reference/http-api/organizations.md#organization-backups).

## See also

- [Backups and migration](../self-hosting/backups-and-migration.md): snapshots, restores and a project's own schedules
- [Backup targets](../reference/backup-targets.md): the kinds and their settings
- [Server backups](../self-hosting/server-backups.md): the whole server
- [Organizations](organizations.md): roles, transfers, suspension
