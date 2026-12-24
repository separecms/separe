---
updated: 2026-12-24
---

# Server backups

Back up the whole Separe server on a schedule: every database, the media, the settings and the secret key. Restore it from the Studio, or on a new server with one command.

Server backups are in the Server admin sidebar under **Services › Backups** on every server. The page is also the hub for every project's own backups. Nothing runs on a schedule until you choose a frequency.

**On this page**

- [Server backups or project snapshots](#server-backups-or-project-snapshots)
- [Turn it on](#turn-it-on)
- [What is in a backup](#what-is-in-a-backup)
- [Schedule and retention](#schedule-and-retention)
- [Compression](#compression)
- [Encryption and the secret key](#encryption-and-the-secret-key)
- [Targets](#targets)
- [Back up now, verify, download](#back-up-now-verify-download)
- [Restore](#restore)
  - [Restore from the Studio](#restore-from-the-studio)
  - [When Separe can restart itself](#when-separe-can-restart-itself)
  - [Restore with the command line](#restore-with-the-command-line)
  - [Restore on a new server with Docker](#restore-on-a-new-server-with-docker)
- [The hub: every project's backups](#the-hub-every-projects-backups)
- [Failures and alerts](#failures-and-alerts)
- [Agents, HTTP and CLI](#agents-http-and-cli)
- [The archive format](#the-archive-format)
- [Errors](#errors)

## Server backups or project snapshots

Servers with several websites use both: [the recommended setup](../guides/organization-backups.md#several-websites-on-one-server).

Separe has two kinds of backup.

- **Server backup** (this page): one archive of everything on the server. That is users, organizations, every project, tokens, settings, analytics, the activity archive, media and the secret key. Use it for disaster recovery: a lost disk, a broken server, moving to a new machine. It is restored as a whole: from the Studio, which restarts the server, or with a command while the server is stopped.
- **Project snapshot** ([Backups and migration](backups-and-migration.md#3-snapshots)): one project's content, schema and settings, made by project admins. Use it to undo a mistake: restore one dataset or a few documents from the Studio while the server runs.

Keep both: snapshots for everyday undo, server backups for the day the server is gone.

## Turn it on

1. Open **Server admin › Backups › Settings**.
2. Choose a **Frequency**. It is **Off (manual only)** until you do; **Daily** at 03:00 UTC suits most servers. Agents use `update_settings` with `scope: "instance"`, `section: "backups"` and `value: { "frequency": "daily" }`.
3. Check the retention.
4. Turn on encryption. A generated passphrase is shown once: save it in a password manager.
5. Add a target off the server, such as an S3 bucket or a Hetzner Storage Box (SFTP).
6. Open **Server** and press **Back up now**.

Backups are not a module: the page, the routes and the agent tools are always there. With the frequency **Off**, nothing runs on a schedule.

## What is in a backup

Always in:

- **The databases**, copied consistently while the server runs:
  - SQLite: `separe.db`, `analytics.db` and `firewall-shared.db`. Each copy is taken in one read transaction, so writes go on and the copy is one point in time.
  - Not [analytics in Postgres](analytics.md#keep-the-analytics-in-postgres): back up that schema with the tools of your database. They are no part of the content, so a server also comes back without them.
  - Postgres: a logical copy of every table into an SQLite file of the same schema, read in one `REPEATABLE READ` transaction. No `pg_dump` is needed.
  - Everything in them comes back with a restore: users, projects, content, history, [comments](../guides/comments.md) and [discussions](../guides/discussions.md). The files of comments and discussion posts come with the media (below).
- **The configuration**: the `SEPARE_*` environment with passwords, keys, tokens and URL credentials replaced by `REDACTED`.
- **The activity archive**: monthly files of activity older than its retention.

Optional:

- **Media** (on by default). The uploaded files. Off makes backups fast and small: databases, settings and the secret only.
  - Media in S3: see [Media in S3](#media-in-s3).
- **The secret key**, only in an encrypted archive. See [Encryption and the secret key](#encryption-and-the-secret-key).

Never in, because the server rebuilds them: `cache/` (image variants, share images, plugin caches), project snapshots in `snapshots/` (they have their own targets), `upgrades/` and the backup directory itself.

### Media in S3

With media in S3, the **S3 media** setting (`s3Media`) decides what an archive holds:

- **Automatic** (`auto`, the default): a full copy when the bucket is on this server, a list when it is elsewhere.
- **A list of the objects** (`manifest`): fast and small. The files stay only in the bucket.
- **A full copy of the files** (`copy`): the archive holds every file.

The bucket counts as on this server when the S3 endpoint is:

- `localhost`, a loopback, private or link-local address;
- `host.docker.internal`;
- a host name without a dot, such as `s3` or `minio` (a service on the Compose network).

The [install script](install-script.md)'s `--with storage` runs the bucket on the same server (`s3:9000`), so its backups make a full copy.

A bucket somewhere else (Hetzner Object Storage, R2, AWS) is its own copy: use its versioning or replication. The **Server** page shows where the bucket is and what backups make.

**Keep a copy off the server.** A full copy on the server disk is lost with the server, together with the bucket. Add a [target](#targets) off this server. Until then, the **Server** page, `get_server_backups` and `separe-server doctor` warn:

- `media_no_copy`: the bucket is on this server and the archives hold no files (a list only, or media off). *Fix:* set **S3 media** to **Automatic** or **A full copy of the files**, and add a target off this server.
- `media_copy_same_disk`: the archives hold the files but sit only on the server disk. The page shows it as **same_disk**. *Fix:* add a target off this server.

## Schedule and retention

**Frequency**: off (manual only, the default), every hour, every 6 hours, every 12 hours, daily or weekly.

- **Daily** and **weekly** run at a time of day, in UTC. Weekly also takes a day.
- **Every hour** uses the minute of that time.
- **Every 6 and 12 hours** count from that time: 01:15 with every 6 hours is 01:15, 07:15, 13:15 and 19:15.

The **Server** page shows the next run.

**Retention** runs after each backup and deletes older archives from every target:

- **Keep the last** N backups (default 7, at least 1).
- **Also one a day for** N days (default 7).
- **One a week for** N weeks (default 4).
- **One a month for** N months (default 6).

An archive kept by any rule stays. The settings page previews the result before you save: how many archives the next prune keeps, how many it deletes and the space that frees.

## Compression

Each file in the archive is compressed on its own:

- **`auto`** (default): zstd when this Node.js has it (Node.js 24 does), else gzip.
- **`zstd`** (level 3) or **`gzip`** (level 6).
- **`none`**: no compression.

`auto` picks the best this server can do, so the Studio has no choice for it. Another value is set over the API (`compression` in `PATCH /v1/instance/backups/settings`), and **Backups › Settings** then says which one is in use.

Media that are compressed already (JPEG, PNG, WebP, AVIF, video, audio, PDF, ZIP …) are stored as they are. Databases, JSON and SVG are compressed. Compression runs before encryption.

The archive list and the history show the stored size, the original size and the ratio. A demo-sized server (an 82 MB analytics database, 3 MB of content) makes a 15 MB archive with zstd in under a second, 16 MB with gzip.

**Project snapshots** take the same values in `projectCompression`: how the documents of every project snapshot are compressed. Copies to another Separe server always use gzip.

## Encryption and the secret key

Encryption covers the whole archive: AES-256-GCM in 64 KiB chunks, with a key derived from a passphrase (scrypt). A changed, truncated or reordered archive fails to decrypt.

Turn it on in **Settings › Encryption**:

- **Turn on** generates a passphrase and shows it once. Save it now, away from the server.
- **Set my own…** takes one of at least 12 characters.
- **`SEPARE_BACKUP_PASSPHRASE`** in the environment overrides both and makes the page read-only for it.

The stored passphrase is sealed with the secret key, so scheduled backups can encrypt. A restore needs it from your records. Without it, nobody can read the archive.

**The secret key** (`SEPARE_SECRET_KEY` or `<data>/secret.key`) unlocks stored credentials: backup-target keys, email and AI provider keys, plugin secrets and two-factor secrets.

> **Without encryption, archives do not contain the secret key.** A restore on a new server then cannot read those credentials: keep the key apart yourself. The Backups pages warn about this until encryption is on.

With encryption on, the key is in the archive unless you turn off **Include the secret key**. Turning encryption on or off, changing the passphrase or **Include the secret key**, adding or changing a target, and **Back up now** while archives carry the key and a target is on also ask you to confirm it's you. Agents cannot change these while the key travels with the archives. Downloading an archive that contains the key asks you to confirm it's you ([step-up confirmation](security.md#step-up-confirmation): your password, a two-factor code or a link sent by email).

## Targets

Every backup goes to each target that is on:

- **Server disk** (built in): `SEPARE_BACKUP_DIR`, default `<data>/backups/server/`. It is on the same disk as the data, so add a second target.
- **Local directory**: another disk or a mounted NAS. It cannot be inside the data directory.
- **S3-compatible**: AWS S3, Cloudflare R2, Backblaze B2, MinIO, Wasabi, Hetzner Object Storage and others.
- **SFTP**: a Hetzner Storage Box, a Synology or QNAP NAS, any SSH server. Password or private key.
- **FTP / FTPS**: an FTP server, encrypted with TLS by default.
- **rclone (advanced)**: WebDAV (Nextcloud, ownCloud), SMB (Windows shares, NAS), Azure Blob, Google Drive and 70 more through an rclone remote configured on the server ([recipes](../reference/backup-targets.md#rclone-recipes)).

Server backups and project snapshots use the same target kinds, fields and form ([Backup targets](../reference/backup-targets.md)). Server targets may reach the local network, such as a NAS; project targets need `SEPARE_ALLOW_PRIVATE_NETWORK=1` for that. Credentials are sealed with the secret key and never shown again. When you edit a target, leave a password empty to keep it.

SFTP, FTP and rclone targets run rclone, which the Docker image includes. On other installs, install rclone; `separe-server doctor` checks it.

**Test** writes, reads, lists and deletes a small object. A failure names its cause, such as a wrong password, a refused connection or a host that does not resolve, with what to check.

**A Hetzner Storage Box over SFTP:**

1. In Hetzner's console, turn on SSH support for the Storage Box.
2. **Add target** › Type **SFTP**:
   - Host: `uXXXXX.your-storagebox.de`
   - Port: `23`
   - User: `uXXXXX`
   - Password: the Storage Box password, or **Sign in with › Private key** and paste a key whose public half is in the Storage Box's `.ssh/authorized_keys`
   - Folder: `backups/separe`
3. Press **Test**. The first test shows the server's host key fingerprint. Compare it with the one in Hetzner's documentation, then press **Trust this key**. Every later connection must present the same key.

**A Synology NAS**: turn on SFTP (Control Panel › File Services › FTP › SFTP), give a user write access to a shared folder, and add an SFTP target with the NAS address. For an SMB share instead, use the [SMB recipe](../reference/backup-targets.md#smb-windows-share-nas).

Each archive has a small `.json` summary next to it, so you can see what an archive holds without downloading it.

## Back up now, verify, download

The **Server** page shows:

- the last backup, the last success and the next run;
- **Back up now**, with the progress (phase, files, bytes) while it runs. One backup runs at a time, also across processes: a backup that another process runs (a second server on the same Postgres database, or `separe-server backup server create`) shows here and blocks a second one;
- the archives: time, what started it, encrypted, secret key, media, stored and original size, the targets that hold it and the last verification.

Each archive's menu:

- **Verify** reads the archive back from a target and checks every entry's SHA-256. It then opens each database in a temporary directory with `PRAGMA quick_check`. The result is recorded on the archive.
- **Download…** gives a one-time link valid for 5 minutes. For an archive with the secret key, confirm it's you first.
- **Restore…** puts the whole server back to that archive ([Restore from the Studio](#restore-from-the-studio)).
- **Delete…** removes it from every target.

## Restore

A restore replaces everything on the server with the archive: content, media, users, organizations, tokens, settings and sign-ins. There are two ways:

- **From the Studio**, on a running server. The server checks the archive, backs up the current state and restarts to apply it.
- **With the command line**, on a new server or when the Studio does not start. The server is stopped while it runs.

Both use the same code: the archive is checked first, and the replaced files are kept in `<data>/pre-restore-<time>/`.

A project somebody deleted? It can be [restored in the Studio](../guides/projects.md#deleted-projects) for 90 days, without a backup.

Only one project to put back? Restore one of its [project snapshots](backups-and-migration.md#3-snapshots) instead. That replaces nothing else, and the server keeps running. **Backups › Projects** links to each project's backups.

### Restore from the Studio

1. Open **Server admin › Backups**.
2. Open the archive's menu and choose **Restore…**.
3. Read the review. The server reads the whole archive first, so this takes a moment for a large one. The review shows:
   - whether the archive is intact: every checksum is compared;
   - whether it fits this server: an archive from a newer Separe is refused, and an older one is migrated when the server starts;
   - what it holds: the date, the Separe version, the size, the databases, the media and whether the secret key is inside;
   - projects, organizations, users and documents in the backup and now;
   - what is replaced, file by file;
   - warnings, for example a missing secret key.
4. An encrypted archive opens with the stored passphrase. If it was made with another one, type that passphrase.
5. Choose **Continue**.
6. Type the server's address (for example `cms.example.com`) and confirm it's you: your password, a two-factor code when it is on, or **Email me a confirmation link** (open it in the same browser; the dialog goes on by itself). An account without a password uses the link ([step-up confirmation](security.md#step-up-confirmation)).
7. Choose **Restore and restart**.
8. Wait. The dialog shows each step: **Verifying the archive**, **Backing up the current state**, **Preparing the restore**, **Restarting**, then **Waiting for the server to come back**.
9. Sign in again if you are asked to. The restore replaced the sign-ins with the ones in the backup, so use the password the backup has.
10. Check the content. Projects that were deleted when the backup was made are in **Server admin › Deleted projects**; none of them is deleted for good for 7 days. Then, on the **Backups** page, choose **Keep the restored state**. To go back instead, choose **Undo: restore the safety backup…**.

What happens:

- **Checks first.** The server reads the whole archive and checks every checksum and database. A damaged archive or a wrong passphrase changes nothing.
- **Maintenance mode.** From here on, the API and the Studio answer `503 maintenance` with `Retry-After`. `/healthz` still answers `200`, with `maintenance` set. Other people in the Studio see a waiting screen that reloads when the server is back.
- **A safety backup.** A server backup of the current state is made with your settings and stored on your targets. It is marked **kept: before restore**: the retention never deletes it until you choose **Keep the restored state**.
- **The marker.** The server writes `<data>/restore-pending.json`: the archive, who asked and when. A passphrase in it is sealed with the secret key, never in plain text.
- **The restart.** The server exits with code `75`. Its supervisor starts it again ([When Separe can restart itself](#when-separe-can-restart-itself)).
- **At the start**, before any database opens, Separe applies the restore with the same code as the command line. Then it runs the migrations, records the result and starts normally.
- **On failure**, it puts the previous files back and starts on them. This also happens when the server cannot start on the restored files, for example when a migration fails. The **Backups** page shows the error and a hint.
- **The activity log** records the request, the start, and the result (`backups.server.restore.finished` or `.failed`).

Who can do it: instance admins signed in to the Studio. API tokens, agents and MCP tools cannot start a restore. Agents can follow one with `get_server_backups { part: "restore" }`.

### When Separe can restart itself

A restore from the Studio restarts the server by exiting. Something has to start it again:

- **Docker Compose** (the [install script](install-script.md) and the repository's `docker-compose.yml`): `restart: unless-stopped` starts the container again after any exit. The file sets `SEPARE_SUPERVISED=docker`.
- **systemd**: `Restart=on-failure` starts the service again, because exit code `75` counts as a failure. `Restart=always` works too. The unit that `separe-server init --with systemd` writes sets `SEPARE_SUPERVISED=systemd`. For a unit without that line, Separe asks systemd for its `Restart=` setting. Or add the line yourself:

  ```ini
  Environment=SEPARE_SUPERVISED=systemd
  ```

- **Coolify, Dokploy, Easypanel and CapRover** start a container again when it exits. Add `SEPARE_SUPERVISED=docker` to the application's environment. On managed platforms, set it only where the data directory survives the restart ([Hosting platforms](platforms/README.md#environment-variables)).

Without a supervisor, for example `npm start` in a terminal or `docker run` without `--restart`, Separe does not restart itself. The Studio then offers **Restore on the next start**:

1. The server checks the archive, makes the safety backup and writes the marker, as above.
2. It stays in maintenance mode until it restarts.
3. Restart it yourself. The dialog shows the command when it knows it, and waits for the server.
4. To change your mind, choose **Cancel the restore** on the **Backups** page.

The **Backups** page says when a restore waits for a restart. A stopped server applies the restore whenever it starts next.

If the server does not come back within two minutes, the dialog says so. It may still be restoring a large archive. Check the log, and start the server if it is stopped: it applies the restore when it starts.

`SEPARE_SUPERVISED=0` turns the restart off ([Configuration](../reference/configuration.md#server)).

### Restore with the command line

Use it on a new server, or when the Studio does not start. The server must be stopped.

1. Stop the server:

   ```bash
   sudo systemctl stop separe
   ```

2. See what the restore would do. This checks the whole archive and changes nothing:

   ```bash
   npx separe-server backup server restore separe-20261115-030000-a1b2c3.tar.enc --dry-run
   ```

3. Restore:

   ```bash
   npx separe-server backup server restore separe-20261115-030000-a1b2c3.tar.enc --yes
   ```

4. Start the server and check it.
5. Delete the safety copy when you are sure.

What it does:

- It reads the whole archive first and checks every checksum. A damaged archive or a wrong passphrase changes nothing.
- It moves the current files to `<data>/pre-restore-<time>/`. That covers the databases, `secret.key`, `blobs/` and the activity archive. On Postgres, the current database is copied there first.
- It puts the archive's files in place. On Postgres, every table is replaced in one transaction.
- S3 copies are uploaded when missing.
- An archive with a list of the S3 objects only says so: the plan reads "the media files are not in this archive", with a warning. The restore does not bring back files the bucket no longer has.
- When something fails half way, it puts the previous files back.
- It records the restored archive's own backup run as finished, so it never shows as an interrupted or failed backup.
- It registers the archives on the server disk again, so the archive list shows the restored archive and those made after it.
- An archive that no target of this server holds, such as one mounted from another server, stays in the history only, marked as not on this server (`notOnThisServer` in its details). The archive list, **Last** in the status and `separe-server doctor` do not count it, so a moved server says it has no backup of its own until it makes one. The same holds for the other archives the restored database knew from the old server's disk. An archive that another target of this server holds (Server disk off, a remote target on), restored on the same server from a downloaded copy, stays one of its archives.

Notes:

- **A newer archive** (made by a newer Separe) is refused with `422 backup_too_new`. Upgrade first. An older one is migrated when the server starts.
- **The passphrase** of an encrypted archive comes from `SEPARE_BACKUP_PASSPHRASE` or `--passphrase-file <file>`.
- **The archive** is a path, a file name in `SEPARE_BACKUP_DIR/server/`, or a backup id. Download an archive from a remote target first (the Studio's **Download…**, or any S3, SFTP or rclone client). The user the command runs as must be able to read the file; otherwise it stops with `403 archive_unreadable`.
- **SQLite and Postgres**: an archive from either restores into either. The Postgres target is the server's `SEPARE_DATABASE_URL` and `SEPARE_DATABASE_SCHEMA`.
- **A running server** answering on its port is refused with `409 server_running`. `--dry-run` works while it runs.
- **A restore from the Studio waiting for the next start** is refused with `restore_pending`. Start the server to apply it, or delete `<data>/restore-pending.json` to cancel it.
- **The secret key**: if the archive has one and `SEPARE_SECRET_KEY` is set to another value, the command warns. Set the variable to the restored key, or remove it so `secret.key` is used.

Docker, with an archive that is already in the data volume (`/data/backups/server/`):

```bash
docker compose stop separe
# The plan
docker compose run --rm --no-deps separe \
  backup server restore /data/backups/server/<file> --dry-run

# Restore
docker compose run --rm --no-deps separe \
  backup server restore /data/backups/server/<file> --yes
docker compose start separe
```

The image runs `separe-server` itself, so the command starts with `backup`. An encrypted archive needs the passphrase: add `-e SEPARE_BACKUP_PASSPHRASE=…` after `run`.

An archive from somewhere else, such as another server: see the next section.

### Restore on a new server with Docker

Use this to move Separe to a new machine, or to bring it back after the old one is gone. The steps assume the [install script](install-script.md) (Separe in `/opt/separe`). The data directory is a Docker volume, so the archive is mounted into the container for the restore. It is not copied into the volume.

1. Install Separe on the new server with the [install script](install-script.md). Use the same options as on the old server, such as `--with storage`. You do not need to finish the setup in the Studio: the restore brings the old accounts back.
2. Copy the archive to the new server, for example to `/root/`. Download it from a target first if it is not on your computer (the Studio's **Download…**, or any S3, SFTP or rclone client).
3. Make the archive readable. The container runs as the user `node`, not as root:

   ```bash
   chmod 644 /root/separe-<time>-<id>.tar
   ```

4. Stop Separe:

   ```bash
   cd /opt/separe
   sudo docker compose stop separe
   ```

5. See what the restore would do. This mounts the archive read-only and changes nothing:

   ```bash
   sudo docker compose run --rm --no-deps \
     -v /root/separe-<time>-<id>.tar:/restore/separe-<time>-<id>.tar:ro \
     separe backup server restore /restore/separe-<time>-<id>.tar --dry-run
   ```

   An encrypted archive (`.tar.enc`) needs the passphrase: add `-e SEPARE_BACKUP_PASSPHRASE=…` after `run`.

6. Restore. Use the same command with `--yes`:

   ```bash
   sudo docker compose run --rm --no-deps \
     -v /root/separe-<time>-<id>.tar:/restore/separe-<time>-<id>.tar:ro \
     separe backup server restore /restore/separe-<time>-<id>.tar --yes
   ```

7. Give the new server the old server's secret key. Open `/opt/separe/.env` and set `SEPARE_SECRET_KEY` to the old server's value (the install script asked you to keep it in a password manager). The key in `.env` wins over a key in the archive. Without it, see the next paragraph.
8. Start Separe. `up -d` creates the container again, so it reads the changed `.env`:

   ```bash
   sudo docker compose up -d separe
   ```

9. Check the server:

   ```bash
   sudo docker compose exec separe separe-server doctor
   ```

10. When everything works, delete the safety copy. On a new server it holds the empty install:

    ```bash
    sudo docker compose exec separe sh -c 'rm -rf /data/pre-restore-*'
    ```

**Without the old secret key.** An encrypted archive brings its key along: read it from the volume and put it in `.env` (step 7):

```bash
sudo docker compose run --rm --no-deps --entrypoint cat separe /data/secret.key
```

An archive that is not encrypted has no key. Without the old key, Separe cannot read what it stored sealed: the email provider's key or SMTP password, AI provider keys, the credentials of backup targets, plugin and automation secrets, single sign-on client secrets and two-factor sign-in. Enter those again in the Studio, and people set up two-factor sign-in again. The restore warns about this. Content, media and accounts are not affected.

**The site address** comes back with the archive. Point the domain's DNS at the new server ([Site address](site-address.md)).

## The hub: every project's backups

**Services › Backups** also shows the project snapshots of every project.

**Projects** lists every project, grouped by organization:

- its targets and schedules (with retention);
- its snapshot count, stored size and last snapshot;
- its last failure and a status: scheduled, failing, no schedule or turned off;
- a link to the project's own backup settings.

The switch turns a project's backups **off**, with a reason. While a project is off:

- manual and scheduled snapshots are refused (`403 project_backups_disabled`), and schedules skip their slots;
- safety snapshots before restores, imports and promotes still run, and so do copies to another server;
- the project's admins see that backups are off, and why, in **Settings › Data › Backups**;
- server backups still include the project.

**History** is one timeline of every backup: server archives and project snapshots (scheduled, manual, safety, deploy, migration).

- Each row shows the result, what started it and who, the target, the stored and original size, how long it took, and errors with their hint.
- Filter by kind, result, project and dates. The list is paged.

**Space** shows:

- totals: server archives, their original size, project snapshots, and what the next prune frees;
- the backup disk: free space, what backups use on it, and a warning below a threshold (default 10% free, under **Settings › Alerts**);
- the bytes written per day for 30 days, with failed days marked;
- the biggest projects, the size per target, and what retention deletes next.

## Failures and alerts

- **Emails.** A failed server backup emails every instance admin, once per failing streak, with a link to the backup history. Turn it off for everyone under **Settings › Alerts**, or for yourself under Account › Notifications (**Server alerts**). It is logged in Server admin › Email as a server notice ([Emails reference](../reference/emails.md#server-backup-failed)).
- **Warnings.** The **Server** page warns when backups are not encrypted, failing or stale, when there are none, when verification failed, when the archives are only on the server disk, when media in a bucket on this server have no copy elsewhere ([Media in S3](#media-in-s3)), and when the disk is low.
- **Doctor.** `separe-server doctor` checks `server_backups`. It skips the check while there is no schedule and no backup yet. It warns when there is no successful backup, the last one failed, or the last success is older than twice the schedule's interval. It also warns when the media are in a bucket on this server without a copy off the server (`details.media`: `media_no_copy` or `media_copy_same_disk`).
- **Restarts.** A running backup writes a heartbeat every 2 seconds. When its process stops, any server process marks it failed once the heartbeat is 2 minutes old. A second process that starts while a backup runs leaves it alone.
- **Before upgrades.** The [install script](install-script.md#upgrade) and `separe-server upgrade` back up the databases with a server archive before they upgrade (**Before upgrade** in History). It has no media, follows the encryption and targets of the backup settings, and the retention counts it like any other archive.

## Agents, HTTP and CLI

MCP tools for an instance admin's agent token ([MCP tools](../reference/mcp-tools/instance.md#server-backups)):

- `get_server_backups` with `part`: `status` (default), `archives`, `restore` (the state of a restore from the Studio, and whether Separe can restart itself), `projects`, `history` and `usage`;
- `run_server_backup` and `verify_server_backup`;
- `get_settings` and `update_settings` with `scope: "instance"` and `section: "backups"`: the settings. `preview_server_backup_retention` shows what a retention deletes;
- `update_settings` on one project with `section: "backups"` and `value: { enabled, reason? }`: that project's backups switch.

Restoring, deleting and downloading archives, and the backup targets, are Studio only: agents get `403 studio_only` with the Studio screen in `details.url` ([Agent boundaries](../reference/permissions.md#agent-boundaries)). A person restores in the Studio or with the command line. The passphrase is set by a person too.

HTTP routes are under `/v1/instance/backups` for instance admins ([HTTP API](../reference/http-api/operations.md#server-backups)). Targets are managed there too (MCP: `call_api`).

The CLI ([CLI](../reference/cli/data.md#backup-server)):

```bash
npx separe-server backup server create
npx separe-server backup server create --upgrade
npx separe-server backup server list
npx separe-server backup server status
npx separe-server backup server verify [<id|file>]
npx separe-server backup server restore <id|file> --dry-run
```

`create` prints the archive's file name and, when the Server disk target holds it, its path: `<backup dir>/server/<file>`, in Docker `/data/backups/server/<file>` (`path` in `--json`). `list` names the Server disk folder and notes the archives made before an upgrade (`before upgrade`); `--json` has `path` and `source` (`upgrade`) for each.

`--upgrade` makes the backup before an upgrade: the databases only, marked **Before upgrade**, with a copy on this machine (`localFile` in `--json`) for the rollback.

## The archive format

One `.tar` file per backup, `.tar.enc` when encrypted. A plain archive opens with `tar` and `zstd -d` or `gunzip`.

Entries:

- `separe-backup.json`: first. The format, id, time and Separe version.
- `db/separe.db.zst`, `db/analytics.db.zst`, `db/firewall-shared.db.zst`; on Postgres `db/postgres.sqlite.zst` instead of the first. No `analytics.db` when the analytics are in Postgres.
- `config/env.json.zst`: the redacted environment.
- `secret/secret.key.zst`: encrypted archives only.
- `media/blobs/…`: media files (`media/s3-manifest.json` and `media/s3/…` for S3).
- `files/archive/…`: the activity archive.
- `manifest.json`: last. Every entry with its compression, original and stored size and SHA-256. Also the database kind, where the analytics were, media, the compression method and level, encryption and whether the secret key is inside.

The encrypted form wraps the whole tar: a `SEPAREBK` header with the scrypt parameters and salt, then AES-256-GCM chunks.

## Errors

- `409 backup_running`: one backup runs at a time. Wait for it.
- `400 invalid_backup_settings`: a setting out of range. The hint says which values work.
- `400 passphrase_required`: encryption without a passphrase, or an encrypted archive read without one.
- `400 weak_passphrase`: fewer than 12 characters.
- `422 backup_decrypt_failed`: a wrong passphrase or a damaged archive.
- `422 invalid_backup`: not a server backup, damaged, or a newer format.
- `502 backup_upload_failed`: no target could store the archive. Test the targets.
- `404 backup_file_missing`: no target has the archive's file any more.
- `403 reauth_required`: downloading an archive with the secret key needs your password.
- `403 download_ticket_invalid`: the download link expired, was used, or belongs to someone else.
- `403 project_backups_disabled`: an instance admin turned this project's backups off.
- `409 server_running`, `500 restore_failed`: restore errors; see [Restore](#restore).
- `403 archive_unreadable`: the command cannot read the archive file. Make it readable (`chmod 644`); in Docker it runs as `node`.
- `422 backup_too_new`: the archive was made by a newer Separe. Upgrade the server first.
- `503 maintenance`: a restore runs. Wait for the time in `Retry-After`.
- `403 studio_only`: a token or an agent tried to start, cancel or confirm a restore, or to delete or download an archive. A person does that in the Studio.
- `400 confirmation_required`: the typed address is not the server's (`details.expected`).
- `409 restart_unavailable`: no supervisor restarts Separe. Restore on the next start instead.
- `409 restore_running`, `409 restore_pending`: a restore is in progress, or waits for the next start.

The full list with every status: [HTTP API: server backup error codes](../reference/http-api/error-codes/operations.md#server-backup-error-codes).
