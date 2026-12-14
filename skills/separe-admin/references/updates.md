# Updates and upgrades

Learning about new Separe releases and upgrading a server safely. Guide: [Upgrading](../../../docs/self-hosting/deployment.md#upgrading). References: [`get_instance_status { part: "updates" }`](../../../docs/reference/mcp-tools/instance.md#instance-status), [`GET /v1/instance/updates`](../../../docs/reference/http-api/operations.md#instance-updates), [`separe-server upgrade`](../../../docs/reference/cli/server.md#upgrade).

## Is there a new release?

- `get_instance_status { part: "updates" }` (instance admins and ops instance tokens; toolset `instance`) returns the cached daily check: `current`, `latest`, `updateAvailable`, `versions` (newest first, each with `kind` (`major`, `minor` or `patch`), the release notes `url` and `notes` with highlights and the `security` count), `summary` across them (`security`, `highlights`), and `install` (`method` and the exact `steps` for this server). `refresh: true` checks now; within a minute of the last check it answers `429 rate_limited`: use the cached answer instead.
- `status: "unavailable"` means no update source (not checked yet, or the registry is unreachable or answered with an error). It is not a problem: say so in one line and move on. `status: "off"` means the admin set `SEPARE_UPDATE_CHECK=0`; respect it.
- The check is one anonymous request a day to the npm registry, with no instance id and no telemetry. Say this when the user asks what the server sends.

## Telling the user

1. Lead with security: when `summary.security` is true, say the span has security fixes and the upgrade should not wait.
2. Then the highlights, with the release notes `url` for the rest. Websites follow the server's minor: `npm install separe@<version>` after the server upgrade.
3. Then the steps from `install.steps`, as they are.

## Upgrading

The server never upgrades itself: a web process must not rewrite its own code. Upgrades are host operations, or a request to the optional updater, a separate service that runs the host's upgrade command.

- **With the updater** (`updater.installed` and `updater.reachable` in `get_instance_status { part: "updates" }`; Docker installs by the install script): read what changes first with `call_api` `GET /v1/instance/updates/notes?version=<x.y.z>` (breaking changes and the Upgrade notes) and tell the user. Then `start_update { version, dryRun: true }`: the updater checks the release against the official channel and returns the plan. Without `dryRun`, `start_update` always waits for a person's approval (Server admin › Approvals), whatever your policy: say where it waits and do not retry. After the approval, follow `updater.job` (`phase`, `outcome`, `log`) with `get_instance_status { part: "updates" }`. The server restarts during the update, so calls fail for a minute. A failed update is rolled back by the updater (`outcome: "rolled_back"`); `rollback_failed` needs the user on the host: `sudo separe-server upgrade --rollback` ([Update from the Studio](../../../docs/self-hosting/updater.md)).
- **No updater** (`updater.installed: false`): `updater.addCommand`, when set, is the command that adds it on the host (`sudo separe-server upgrade --with updater`). Mention it once; it is optional.

- **npm install** (`install.method: "npm"`), on a host you can run commands on: `npx separe-server upgrade --dry-run --json` shows the plan (changelog span, backup path, `npm install` arguments, pending migrations). Show it, and run `npx separe-server upgrade --yes --json` only after the user agreed. It backs up the databases first (a server backup archive, "Before upgrade"; a plain copy when the archive fails) and stops when the backup fails. Then the server needs a restart (`--restart <unit>` when the user asks for it), and `npx separe-server doctor --json` afterwards.
- An unreleased build: `--to ./separe-server-<version>.tgz`.
- **Database migrations** run when the new version starts, each in its own transaction, and keep the data (append-only). `npx separe-server database status --json` (read-only, works while the server runs; in Docker, run it inside the container) lists the migrations `applied` and `pending`; `state: "unknown"` (exit code 1) means the server will refuse the database: stop and tell the user, do not upgrade. The upgrade's own result says the same in `result.migrations` (`state`, `stamps`, `unknown`, `summary`). Until the restart, `doctor --only migrations` and Server admin › Health warn "Restart the server to apply N migration(s)": a warning, not a failure. A start that fails with `migration_failed` was rolled back: report the message and hint, and offer the backup taken before the upgrade ([Database migrations](../../../docs/self-hosting/deployment.md#database-migrations)).
- **Rollback** (`npx separe-server upgrade --rollback --dry-run`, then `--rollback --yes`) is destructive: every change since the upgrade is lost. Only on the user's explicit request, with the server stopped.
- **git checkout or Docker:** `npx separe-server upgrade` prints the steps and changes nothing; hand them to the user or run them only when asked, a backup first.
- **A hosting platform** (Coolify, Dokploy, Easypanel, CapRover, Fly.io, Render, Railway, DigitalOcean App Platform): the user points the platform at the new release tag or image and redeploys, after a backup. Give them the platform's steps ([Hosting platforms: Updates](../../../docs/self-hosting/platforms/README.md#updates) and the platform's page); you cannot deploy for them.

`start_update` errors: `updater_not_installed`, `updater_unreachable`, `update_not_newer`, `update_unknown_version`, `update_in_progress`, `update_rate_limited` (three a day), `release_not_found`, `release_unverified` (a release check failed: do not work around it). Pass the hint on.

Errors come as `{ error: { code, message, hint } }`: `upgrade_backup_failed` (nothing changed), `upgrade_not_newer` (use `--rollback`), `update_source_unavailable` (pass `--to`), `confirmation_required` (you forgot `--yes`, or the user has not agreed yet), `passphrase_required` (a rollback of an encrypted archive: the user passes `--passphrase-file`).
