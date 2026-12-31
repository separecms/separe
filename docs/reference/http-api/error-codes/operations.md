---
updated: 2026-12-31
---

# Error codes: operations

The error codes of backups, snapshots and data operations, server backups, the activity log, notifications to channels, the security log and blocking, database statistics, the site address and email.

Every code, with the page it is on, is listed on [Error codes](../error-codes.md). Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../../http-api.md) page.

**On this page**

- [Backups, snapshots and data ops](#backups-snapshots-and-data-ops)
- [Server backup error codes](#server-backup-error-codes)
- [Activity error codes](#activity-error-codes)
- [Notification error codes](#notification-error-codes)
- [Digest error codes](#digest-error-codes)
- [Security log error codes](#security-log-error-codes)
- [Database statistics error codes](#database-statistics-error-codes)
- [Site address error codes](#site-address-error-codes)
- [Email error codes](#email-error-codes)

## Backups, snapshots and data ops

Export, import, snapshots, backup targets, promotion and migrations. See [Backups and migration](../../../self-hosting/backups-and-migration.md) and [Backup targets](../../backup-targets.md).

| Status | Code | When it happens · what to do |
|---|---|---|
| 400 | `empty_archive` | The uploaded archive is empty or has no documents. Check the export. |
| 400, 415 | `invalid_archive` | Dataset import: the archive cannot be read (not gzip, a broken tar). Re-export it, or send NDJSON to `POST /p/:projectId/v1/import/:dataset`. For a Notion export, see the next row. |
| 422 | `invalid_archive` | Notion import: the export cannot be read safely (not a ZIP, a path outside the archive, a symbolic link, an encrypted, damaged or ZIP64 entry, or no pages). For a dataset archive, see the row above. |
| 422 | `invalid_type` | Notion import: `pageType` is not a document type with a rich-text body. For other imports, see [General](general.md#general-content-and-delivery). |
| 400 | `unsupported_archive` | Neither a Separe export (`manifest.json`) nor a Sanity export (`data.ndjson`), or an export format newer than this server. |
| 400 | `invalid_ndjson` | A line of an NDJSON import is not JSON or not a document with `_id` and `_type` (the message names the line). |
| 422 | `duplicate_id` | The same `_id` appears twice in an import. Remove the duplicate. |
| 422 | `corrupt_asset` | An asset file in the archive does not match its content hash. The archive is damaged; export again. |
| 422 | `invalid_snapshot` | A snapshot manifest that is not a Separe snapshot, is newer than the server, misses a part or fails its checksum. |
| 409 | `target_exists` | Adding a backup target with a name the project already uses. Pick another name or remove the old target. |
| 403 | `organization_backup_policy` | The organization's backup policy covers the project, so its schedules, targets and the policy's snapshots cannot be changed there. |
| 409 | `backup_target_in_use` | Deleting an organization's backup target while its policy uses it. Take it out of the policy first. |
| 409 | `backup_target_gone` | Deleting [snapshots of a deleted project](../../../guides/organization-backups.md#snapshots-of-deleted-projects) on a target the server does not have. Delete the files where they are, then send `forget=true`. |
| 409 | `kept_snapshots_deletable` | `forget=true` for snapshots the server can still delete. Leave it out. |
| 409 | `project_not_covered` | Backing up a project by the organization's policy, which is off or leaves the project out. |
| 409 | `host_key_unconfirmed` | An SFTP target has no confirmed host key. |
| 502 | `host_key_mismatch` | The SFTP server presented a different host key than the pinned one (or none with the configured fingerprint). |
| 503 | `rclone_missing` | Rclone is not installed on the server. The SFTP, FTP and rclone targets need it. |
| 400 | `ssh_key_invalid` | An SFTP `privateKey` that is not a private key (for example the `.pub` file). |
| 400 | `ssh_key_unsupported` | An SFTP `privateKey` encrypted in the OpenSSH format (rclone cannot read it), or an encrypted PEM key without `keyPassphrase`. |
| 400 | `invalid_key` | A backup store object key with characters outside `A-Z a-z 0-9 . _ -`, or a `.`/`..` segment. |
| 400 | `bad_schedule` | A backup schedule that is not `@every <n>m\|h\|d` (at least 5 minutes), a cron macro (`@daily` is 00:00 UTC) or a 5-field UTC cron, or that never fires. |
| 400 | `secret_env_missing` | A target field references `env:NAME` and `NAME` is not set in the server environment. Set it, or store the value directly. |
| 500 | `secret_key_weak` | `SEPARE_SECRET_KEY` is shorter than 16 characters. Use `openssl rand -base64 32`. |
| 500 | `secret_decrypt_failed` | A stored credential cannot be decrypted: `SEPARE_SECRET_KEY` changed since it was saved. Restore the old key, or enter the credential again. |
| 500 | `snapshot_decrypt_failed` | Snapshot data cannot be decrypted: wrong `SEPARE_SECRET_KEY` or passphrase, or a corrupt object. |
| 400 | `invalid_migration` | A migration file that does not default-export `defineMigration({ title, migrate })`, or returns an unknown operation. |
| 500 | `database_schema_unknown` | At start: the database's migrations or schema do not match this version. |
| 500 | `migration_failed` | At start: a schema migration failed (`details.migration`, `details.applied`). |
| 500 | `migration_mismatch` | `separe instance move`: row counts differ after the copy; nothing was committed. Run it again; report it if it repeats. |

- **`database_schema_unknown`**: The database records migrations this version does not have (`details.unknown`), its schema matches no step of a squash record (`details.squash`), or it has applied only the baseline but has another schema (`details.expected`: not made by a release, or changed outside the migrations). It was made by a newer release (upgrade Separe), or changed by hand (restore a backup made by a release), or made by a release older than 0.140.0 (start 0.250.0 on it once, then this version). Nothing was changed. `separe-server database status` shows what it records.
- **`migration_failed`**: It was rolled back, the ones before it stay applied, and the server does not start. Fix the cause in the message and start again, or restore the backup taken before the upgrade ([Database migrations](../../../self-hosting/deployment.md#database-migrations)).

- **`unsupported_archive`**: Upgrade the server, or export with a matching version.
- **`invalid_snapshot`**: use another snapshot. For newer formats, upgrade the server.
- **`host_key_unconfirmed`**: `details` holds the server's `fingerprint`, `keyType` and `hostKey`. Compare the fingerprint with the provider's, then save `details.hostKey` as `config.hostKey`.
- **`organization_backup_policy`**: `details.organization` names the organization. An administrator changes the policy in **Organization settings › Backups**, or leaves the project out. **Back up now** and restoring still work ([Organization backups](../../../guides/organization-backups.md#what-a-project-can-still-do)).
- **`host_key_unconfirmed`, `host_key_mismatch`**: see [Host key verification](../../backup-targets.md#host-key-verification). A connection test answers these (and the other [named target errors](../../backup-targets.md#named-errors), such as `target_auth_failed`) as `{ ok: false, code, hint }`.
- **`rclone_missing`**: install rclone ([rclone.org/install](https://rclone.org/install/)); the Docker image includes it. `separe-server doctor` checks it.
- **`ssh_key_unsupported`**: create a key for backups without a passphrase (`ssh-keygen -t ed25519 -N "" -f separe-backup`), or convert an RSA/ECDSA key to PEM (`ssh-keygen -p -m PEM -f <key>`).
- **`invalid_migration`**: See [Content migrations](../../../self-hosting/backups-and-migration.md).

## Server backup error codes

[Server backups](../../../self-hosting/server-backups.md).

| Status | Code | When it happens · what to do |
|---|---|---|
| 400 | `invalid_backup_settings` | A setting out of range. The hint shows the valid values. |
| 400 | `passphrase_required` | Encryption without a passphrase, or an encrypted archive read without one. |
| 400 | `weak_passphrase` | A server backup passphrase shorter than 12 characters, or the passphrase of an encrypted backup target shorter than 16. |
| 409 | `backup_running` | A backup or a verification runs. Wait for it (`details.runId`). |
| 502 | `backup_upload_failed` | No target could store the archive (`details.targets`). Test the targets. |
| 500 | `backup_copy_failed` | A database copy fails `PRAGMA quick_check`. Run `separe doctor`. |
| 404 | `backup_file_missing` | No target has the archive's file any more. |
| 422 | `backup_decrypt_failed` | A wrong passphrase, or a damaged or truncated archive. |
| 422 | `invalid_backup` | Not a server backup, damaged, or a newer format. Use another copy. |
| 422 | `zstd_unavailable` | A zstd archive read by a Node.js without zstd. Use Node.js 24. |
| 403 | `reauth_required` | Server backups: downloading an archive with the secret key without `password`. For site addresses, see [Site addresses](#site-address-error-codes). |
| 403 | `download_ticket_invalid` | A download link that expired, was used, or belongs to another user. |
| 403 | `project_backups_disabled` | A manual or scheduled snapshot of a project whose backups an instance admin turned off. |
| 409 | `server_running` | CLI restore while a server answers on the port. |
| 403 | `archive_unreadable` | CLI restore of an archive file the command cannot read. Make it readable (`chmod 644`); the Docker image runs as `node`. |
| 500 | `restore_failed` | The restore failed half way. The previous files are back in place. |
| 422 | `backup_too_new` | The archive was made by a newer Separe. Upgrade the server first. |
| 500 | `restore_rollback_failed` | Putting the previous files back failed. `details.safetyDir` holds them. |
| 503 | `maintenance` | A restore runs (`Retry-After`). `/healthz` says when the server is back. |
| 403 | `people_only` | Starting, cancelling or confirming a restore, or asking for or using a sign-in link, without a Studio session. Agents and tokens get `403 studio_only` first ([Agent boundaries](../../permissions.md#agent-boundaries)). |
| 400 | `confirmation_required` | Restore of a server backup: `confirm` is not the host of the site address (`details.expected`). Other destructive calls: [General](general.md#general-content-and-delivery). |
| 409 | `restore_running` | A restore is already in progress. |
| 409 | `restore_pending` | A restore waits for the next start. Restart, or cancel it. |
| 409 | `restart_unavailable` | `mode: "restart"` without a supervisor. Use `next-start`. |
| 409 | `backup_target_missing` | No backup target is on, so no safety backup can be made. |
| 409 | `no_pending_restore` | Cancel, with no restore waiting. |
| 409 | `no_restore` | Confirm, with no restore applied yet. |

The result of a restore applied at a start (`last.code` in the status) can also be:

- **`restore_start_failed`**: the server could not open the restored files (a migration failed). The previous files were put back, and it started on them.
- **`restore_interrupted`**: three starts in a row did not finish the restore. It is not tried again. Check the log and the `pre-restore-*` directories.

- **`passphrase_required`**: set one in **Server admin › Backups › Settings › Encryption**, or give `SEPARE_BACKUP_PASSPHRASE` or `--passphrase-file`. On the server it also means the stored passphrase cannot be read (was `SEPARE_SECRET_KEY` changed?).
- **`project_backups_disabled`**: `details.reason` says why. The hint says who can turn them on again.
- **`server_running`**: stop the server first. `--dry-run` works while it runs.
- **`restore_failed`**: the previous files are back in place. They were also kept in `pre-restore-<time>/`.
- **`maintenance`**: every route except `/healthz`, the Studio's files, `/v1/auth/*` and the restore status answers it while a restore runs.

## Activity error codes

| Status | Code | When it happens · what to do |
|---|---|---|
| 400 | `logging_limit_exceeded` | A setting above the instance's logging limits. `details.setting` and `details.limit` say which; choose a value within the limit. |
| 400 | `invalid_logging_limits` | `PUT /v1/instance/logging` with an unknown key (`maxIp` included: the client details settings decide how addresses are kept) or a value out of range. |
| 400 | `invalid_client_details` | `PATCH …/client-details` with an unknown key, a value out of range (`forms` and `security` booleans, `ip` `truncated`, `hashed` or `none`, `retentionDays` 1–3650), or more than the server allows (an area `true` the server keeps off, a higher `ip` or `retentionDays`). |
| 403 | `activity_export_disabled` | The instance turned activity exports off (`activity.exports`). Read the events instead, or ask an instance admin. |
| 409 | `too_many_saved_filters` | At most 50 saved filters per log and person or token. Delete one with `DELETE /v1/views/:kind/:id`. |
| 400 | `invalid_activity_settings` | `settings.activity` or `PATCH …/activity/settings` with an unknown key or a value out of range (`retentionDays` 7–3650, `archiveMonths` 0–1200, `archiveEnabled` a boolean). `ip` is refused, with a hint to the client details settings, which decide how addresses are kept. |
| 404 | `archive_not_found` | No archived activity for that month (or scope). List the months with `GET …/activity/archives`; recent months are still in the live log. |
| 404 | `archive_missing` | The archive index lists the month but the file is not on this server. A copy may be on the project's backup targets under `activity/`. |
| 500 | `archive_verification_failed` | The archive job could not verify a month's file after writing (count or checksum); the file was truncated back and the events stay in the database. |

- **`invalid_client_details`**: An area, `ip` or `retentionDays` above the instance's (`details.field`, `details.max`; `max: false` for an area the server keeps off). See [Client details](../../../guides/client-details.md#settings-at-three-levels).
- **`archive_verification_failed`**: check the disk. The next run tries again.

## Notification error codes

The [notifications module](../../../guides/notification-channels.md).

| Status | Code | When it happens · what to do |
|---|---|---|
| 422 | `invalid_notification_channel` | A channel body with a missing or wrong field: a URL that is not https, an address that is not an email, a number not in E.164, a missing credential, a field the kind does not have. The `hint` says what to fix. |
| 422 | `invalid_notification_rule` | A rule body with a missing or wrong field: no action, a channel of another level, an unknown placeholder, a value out of range, a project outside the organization (`details.unknown`). |
| 422 | `invalid_activity_filter` | `filters` with an unknown name or a value of the wrong shape. The filter names are in `GET …/notification-rules/actions` (`filters`). |
| 404 | `notification_channel_not_found` | No channel with that id at this level. List them with `GET …/notification-channels`. |
| 409 | `channel_disabled` | An automation's `channel.post` step names a channel that is turned off. Turn the channel on in **Settings › Notifications**, or pick another one. |
| 404 | `notification_rule_not_found` | No rule with that id at this level. List them with `GET …/notification-rules`. |
| 409 | `notifications_paused` | A send, or a chat app's post, while its part (rules, digests or the chat app) is paused here or above (`details.pause`: the level, `until` and `reason`). Resume it with `PUT …/notification-pauses` `{ "part": …, "paused": false }` where the pause was set, or wait until it ends. |
| 404 | `short_link_not_found` | `GET /n/:code`: an SMS short link that does not exist or has expired (deliveries are kept 30 days). Open the Studio and find the change in the activity log. |

A delivery that is skipped or fails says why in its `lastError`:

- **`sms_daily_cap`**: the SMS channel reached its daily cap. Raise `dailyCap`, or wait for the next UTC day.
- **`rate_limited`**: the rule's `maxPerHour` was reached. The entries are counted in the skipped row.

## Digest error codes

[Digests](../../../guides/digests.md) (`…/digests` of a project, an organization or the server).

| Status | Code | Meaning |
|---|---|---|
| 400 | `digest_section_invalid` | A section is not an object, has an unknown field or a bad key, or its `settings` do not fit its source's `settingsSchema` (`details.path`). |
| 400 | `digest_source_unknown` | A section names a source the digest's level does not have (`details.sources` lists them; `list_digest_sources` describes each). |
| 400 | `digest_recipient_not_member` | A named person is not a member of the project or organization, or `as` names someone who does not get the digest. Invite them first, or leave them out. |
| 400 | `digest_schedule_invalid` | A schedule with an unknown field or preset, a value out of range, a cron that runs more than four times a day, or every weekday quiet. |
| 400, 409 | `digest_limit_reached` | More than 12 sections or 500 named people (400), or a 21st digest of a project or organization (409). |
| 404 | `digest_not_found` | No digest with that id at this level. List them with `GET …/digests`. |

## Security log error codes

Server admin › Live traffic (its Sign-ins and Traffic tabs), and blocking a client ([Security log](../operations.md#security-log)).

| Status | Code | When it happens · what to do |
|---|---|---|
| 400 | `invalid_security_settings` | `PATCH /v1/instance/security/settings` with an unknown key or a bad value: `retentionDays` 1–90, `alertMinutes` 5–60, `alertServerFailures` 5–10000, `alertAccountFailures` 3–1000; `reverseDns`, `traffic` and `alerts` `true` or `false`. |
| 400 | `invalid_client_address` | `GET …/clients/:ip` with a value that is not an address or a range. |
| 400 | `invalid_block_target` | A block, unblock or allow `target` that is not an address or a range (`203.0.113.7`, `203.0.113.0/24`, `2001:db8::/48`). |
| 400 | `invalid_block` | A block with a bad `duration` (`1h`, `24h`, `7d`, `permanent`), `scope`, `mode` or `reason` (at most 200 characters). `details.field` names it. |
| 404 | `project_not_found` | The block's `scope` is not `instance` or an existing project id. |
| 404 | `block_not_found` | Unblock: no ban and no `blocked-clients` entry for that target in the scope. `GET /v1/instance/firewall/bans/all` lists the bans. |
| 404 | `security_event_not_found` | The event is gone: older than the log's retention, or a wrong id. |
| 404 | `rdap_not_found` | No registry knows the address: private and documentation ranges are in none. |
| 502 | `rdap_unavailable` | The registry (`https://rdap.org`) did not answer in time. Try again; the server needs outbound HTTPS. |

## Analytics database error codes

The database of the analytics, when it is Postgres ([Keep the analytics in Postgres](../../../self-hosting/analytics.md#keep-the-analytics-in-postgres)). The errors of single reports are in [Errors of the reports](../activity-and-analytics.md#errors-of-the-reports).

- **`503 analytics_unavailable`**: the database does not answer, or refuses the connection. Reports answer it while the content works. The CLI says the reason and exits `1`.
- **`409 analytics_setup_refused`** (CLI): the target of `separe-server analytics setup` cannot be used: an old Postgres, missing rights, another encoding, or a schema of a newer Separe. `details.problems` lists each with its fix.
- **`500 analytics_database_url_invalid`** (start, CLI): `SEPARE_ANALYTICS_DATABASE_URL` is neither `main` nor a `postgres://` URL, or it is `main` while the content is on SQLite.
- **`500 analytics_database_schema_invalid`** (start, CLI): `SEPARE_ANALYTICS_DATABASE_SCHEMA` is no schema name, or it is the schema of the content.
- **`500 analytics_database_in_use`**: the schema holds the analytics of another Separe instance, or the content of one. Nothing is stored in it. Set another schema, or take it over with `separe-server analytics setup`.
- **`409 server_not_started`** (CLI): `setup` found no server data yet, so there is nothing to move. Set `SEPARE_ANALYTICS_DATABASE_URL` and start the server.

## Database statistics error codes

Server admin › Database & storage and `get_instance_status { part: "database" }` ([Database statistics](../../../self-hosting/database.md)).

| Status | Code | When it happens · what to do |
|---|---|---|
| 404 | `database_not_found` | Maintenance: `database` names no database, or the file does not exist yet (`analytics.db` before the first request is recorded). Use `main` or `analytics`. |
| 500 | `database_inspect_failed` | Measuring the databases failed or took longer than two minutes. Try again; run `separe doctor`. |
| 503 | `database_busy` | SQLite: a write found the file locked by another process for longer than the wait allows. Try again (`Retry-After`). |
| 503 | `maintenance_in_progress` | A change while a heavy SQLite maintenance action (full vacuum, rebuild indexes) holds the main database file: saving is paused, reading goes on. |
| 409 | `maintenance_busy` | Maintenance: another action runs on this server (`details.running`), a server backup runs (heavy actions wait for it, `details.reason: "backup"`), a restore runs (`restore`) or waits for the next start (`restore_pending`). |
| 409 | `maintenance_unavailable` | Maintenance: the action does not apply to that database: an action of the other engine, or `incremental-vacuum` on a file without incremental auto-vacuum (`details.reason: "auto_vacuum"`). `hint` names what does. |
| 507 | `insufficient_disk_space` | A full SQLite vacuum without free disk space for about twice the data (`details.requiredBytes`, `freeBytes`, `path`). Free space first. |
| 503 | `database_unavailable` | Maintenance: the database file cannot be read. Run `separe doctor`. |
| 403 | `see_as_not_allowed` | Maintenance while you see Separe as another user. Exit "See as" and run it as yourself. |
| – | `maintenance_failed` | In a run's `error.code`: the action stopped with an error the database gave; `error.message` has it. |
| – | `maintenance_interrupted` | In a run's `error.code`: the process running it was stopped (Ctrl-C, a stop of the container). |
| – | `maintenance_unlocked` | In a run's `error.code`: its lock was cleared with `separe-server database unlock`. |

- **`maintenance_in_progress`**: Nothing was changed; try again after `Retry-After` (`details.action`, `since`, `retryAfter`; anonymous callers get the code, the message and `Retry-After` only). `POST /oauth/token` answers in the OAuth shape instead: `503 { "error": "temporarily_unavailable", "error_description" }`.
- **`maintenance_busy`**: Also a server backup or restore started while a maintenance action runs (`details.reason: "maintenance"`). Wait; `GET /v1/instance/database/maintenance` shows the progress.

## Site address error codes

| Status | Code | When it happens · what to do |
|---|---|---|
| 422 | `invalid_site_address` | The address is not a domain, an origin or an IP address, has a path or credentials, or `graceDays` is out of range. `hint` shows the accepted forms. |
| 409 | `site_address_locked` | A change while `SEPARE_PUBLIC_URL` is set. Remove it from `.env` and restart. |
| 422 | `site_address_unreachable` | The checks failed; nothing changed. `details.cause` names why and `details.check` has the DNS records and the attempts. |
| 502 | `site_address_certificate_failed` | No valid certificate for the new host within 90 seconds; nothing changed. `details.certificate` has the error. Caddy's log says why. |
| 422, 500 | `invalid_base_domain` | The base domain is not a host name with at least two labels (an IP address, a port or a path). `500` at server start for a bad value in the environment. |
| 403 | `reauth_required` | Site addresses: a real change from a Studio session without `currentPassword` (or without `code` when two-factor authentication is on). For archive downloads, see [Server backups](#server-backup-error-codes). |
| 401 | `handoff_invalid` | `POST /v1/auth/handoff` with a ticket that expired (10 minutes), was used, is unknown or belongs to another address, or for an account that is no longer active. Sign in with the email and password. |
| 422 | `invalid_reach_probe` | The probe URL is not an http(s) URL, has credentials or a fragment. Use `"default"`, `""` (off) or a URL such as `https://separe.dev/api/reach/`. |
| 404 | `probe_not_served` | `POST /v1/reach-probe` on a server that is not a probe for other servers. Use another probe, or turn it on with `PUT /v1/instance/site-address/serve-probe { "enabled": true }`. |
| 409 | `reach_probe_off` | Check from outside without a probe URL. Set one with `PUT …/reach-probe`. |
| 422 | `reach_probe_local` | Check from outside for a local or private address, which nobody outside can reach. Give the server a public address first. |
| 429 | `reach_probe_rate_limited` | The probe refused: too many checks. Wait and check again. |
| 502 | `reach_probe_unavailable` | The probe did not answer, or its answer is not a probe's. Try again later, or set another probe URL. |
| 502 | `reach_probe_refused` | The probe answered another status. `details.status` and `details.code` say which; a Separe server answers only while it is a probe (`404 probe_not_served` otherwise). |

- **`reauth_required`**: `details.twoFactor` says whether a code is needed. Send them and try again; agents use the MCP tools.

## Updater error codes

The [updater](../../../self-hosting/updater.md), `POST /v1/instance/updates/start` and `GET /v1/instance/updates/notes`. The updater's own codes pass through unchanged, with its hint.

| Status | Code | When it happens · what to do |
|---|---|---|
| 409 | `updater_not_installed` | No `SEPARE_UPDATER_SECRET`: this install has no updater. The hint has `sudo separe-server upgrade --with updater` for a Docker server install by the script, else the upgrade steps. |
| 503 | `updater_unreachable` | No socket, or nothing answers on it. Check the `updater` container (`docker compose ps updater`, `docker compose logs updater`). |
| 401 | `updater_unauthorized` | The server and the updater have different secrets. Both read `SEPARE_UPDATER_SECRET` from `.env`; recreate both containers. |
| — | `updater_misconfigured` | In `GET /v1/instance/updates` (`updater.problem`) and `separe-server updater`: the secret is shorter than 32 characters. |
| 400 | `invalid_version` | The version is not a release version such as `0.201.0`. |
| 409 | `update_not_newer` | The version is not newer than the running one: the updater never downgrades or reinstalls. Roll back with `sudo separe-server upgrade --rollback`. |
| 422, 404 | `update_unknown_version` | The update check does not list the version. Check again (`?refresh=1`) and pick one of its versions. |
| 409 | `update_in_progress` | An update runs. Wait for it: `GET /v1/instance/updates` shows its progress. |
| 429 | `update_rate_limited` | Three updates in the last 24 hours. Wait, or upgrade on the server. |
| 422 | `release_not_found` | The version is not published on npm, or is deprecated. |
| 422 | `release_unverified` | The release failed a check against the official channel: provenance, the tag, or the installer's checksum. The message names the check. Try again later; report it when it persists. |
| 503 | `channel_unreachable` | The updater could not reach npm, GitHub or separe.dev. Check the server's outbound HTTPS. |
| 503 | `server_unreachable` | The updater got no answer from the server's `/healthz`. |
| 400, 404, 405, 413 | `bad_request`, `not_found`, `method_not_allowed`, `payload_too_large` | The updater refused a request that is not one of its two: another path, method or field, or a body over 4 KB. |

A finished job carries its own code in `updater.job.error`: `installer_failed` (the installer stopped before it switched; nothing changed), `update_rolled_back` (the new version was not healthy and the previous one is back), `rollback_failed` (run `sudo separe-server upgrade --rollback` on the server) or `updater_error`.

## Email error codes

| Status | Code | When it happens · what to do |
|---|---|---|
| 422 | `invalid_email_settings` | A setting of the server, an organization or a project is invalid (`PATCH /v1/instance/email`, `/v1/organizations/:oid/email`, `/v1/projects/:pid/email`); `details.field` names it and `hint` lists the accepted values. |
| 422 | `email_transport_invalid` | `PATCH /v1/instance/email`, `/v1/organizations/:oid/email` or `/v1/projects/:pid/email` with `verify: true`: the SMTP server or the provider refused the setting, and nothing was saved. |
| 409 | `organization_email_locked` | `PATCH /v1/organizations/:oid/email` while an instance admin turned organization transports off (Server admin › Email; `PATCH /v1/instance/email` with `{ "organizations": false }`). |
| 422 | `email_host_blocked` | An organization's SMTP host is a private or loopback address or `localhost` (`details.field: "smtp.host"`). |
| – | `organization_suspended` | Email log, in an entry's `error`: the message belongs to a suspended organization, which sends no email. As an HTTP error: [Organizations](accounts.md#organization-error-codes). |
| 422 | `invalid_email` | A recipient (test email, suppression, a message) is not an email address. |
| 422 | `invalid_domain` | The domain check got something that is not a domain, or there is no From address to take one from. |
| 409 | `email_not_resendable` | Project log: the message is account mail, still queued, or its recipients are masked. |
| 409 | `email_body_not_stored` | The body of the message was not kept. |
| 401 | `invalid_event_signature` | A delivery-event webhook failed its check: wrong or missing signing secret, events token, stale timestamp, or a tampered body. |
| 400 | `invalid_event` | A delivery-event body is not the provider's JSON. |
| 502 | `event_verification_unavailable` | The SNS signing certificate or the subscription URL could not be fetched; SNS retries. |
| – | `email_suppressed`, `email_rate_limited` | In a log entry's `error`: the address is suppressed, or the project hit `rateLimitPerHour` and the message waits. |
| – | `email_demo_seed` | In a log entry's `error`: the demo seed wrote the content that caused this email. The demo sends no email. |
| – | `email_reserved_address` | In a log entry's `error`: the recipient is in a domain reserved for examples and tests (`example.com`, `.test`, `.invalid`). Nothing was sent. |

- **`invalid_email_settings`**: An incomplete server setting (a provider without its key, SMTP without a host, an API provider without `fromAddress`) also lists `details.missing`. A credential with a line break or an environment reference (`env:NAME`) is refused: paste the value itself. So is a link-local `smtp.host`.
- **`email_transport_invalid`**: `details` has `kind`, `stage` (`connect`, `tls`, `auth`, `api`, `smtp`), `cause` (`port_blocked`, `auth_failed`, `tls`, `host_not_found`, `connection_refused`, `private_address`, `rejected`, `unreachable` or `other`), `response` (the server's answer), `smtpCode` or `status`, `steps` (each `{ id, title, status, message, hint? }`: the failing step marked, the later ones `skipped`; [Steps of a check](../email.md#steps-of-a-check)) and `transcript`. See [Check connection and test email](../../../self-hosting/email.md#check-connection-and-test-email). The `hint` names the likely fix:
  - the port and security combination: 587 with STARTTLS, 465 with TLS;
  - an app password for Gmail and Google Workspace;
  - SMTP AUTH for a Microsoft 365 mailbox;
  - an unreachable host or a blocked port;
  - an untrusted certificate.
- **`organization_email_locked`**: `details.reason` is `off`. Projects use the server's transport, or their own in Settings › Email.
- **`email_host_blocked`**: In a log entry's `error`: a project or organization SMTP host that is (or resolves to) a private address. The email is not retried. Use a public mail server, or allow private networks with `SEPARE_ALLOW_PRIVATE_NETWORK=1` on a self-hosted server. A link-local address is blocked on every level, whatever that variable says.
- **`email_not_resendable`**: in the account-email log (`POST /v1/instance/email/messages/:id/resend`), the message did not fail. Only failed account emails can be sent again.
- **`email_body_not_stored`**:
  - Project log: turn on `log.storeBodies` (or use the dev inbox) for future messages.
  - Account emails: bodies of failed ones are kept for one day. Trigger the original action again, such as a new invitation or password reset.
