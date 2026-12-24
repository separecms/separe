---
updated: 2026-12-23
---

# HTTP API: operations

Caching, metrics, modules, storage and the database, server backups, the site address, search engines and the firewall.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Caching and metrics](#caching-and-metrics)
- [Server backups](#server-backups)
- [Site address](#site-address)
- [Search engines](#search-engines)
- [Firewall](#firewall)
- [Security log](#security-log) (Sign-ins, Live traffic, blocking)

## Caching and metrics

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/metrics` | S, I, metrics token | instance admin, an `ops` instance token, or `Authorization: Bearer $SEPARE_METRICS_TOKEN` | Instance metrics, as JSON or Prometheus text. |
| GET | `/v1/instance/modules` | S, I | signed in | The modules ([Modules](../../self-hosting/modules.md#categories)). |
| PATCH | `/v1/instance/modules` | S | instance admin | `{ modules: { "<module>": true \| false \| null } }`: a partial change; `null` puts a module back to its default. → the `GET` view. |
| GET | `/v1/instance/doctor` | S, I | instance admin, `ops` instance token | The checks of `separe doctor`, run by the server on itself ([Doctor checks](../../self-hosting/install-and-configure.md#doctor-checks)). |
| GET | `/v1/instance/storage` | S | instance admin | The storage backends ([Storage](../../self-hosting/storage.md)). |
| GET | `/v1/instance/storage/usage` | S | instance admin | Stored bytes per project and source ([Attachments](assets.md#attachments)). |
| GET | `/v1/projects/:projectId/cache` | S, T | `admin` | The project's cache settings and counters. |
| POST | `/v1/projects/:projectId/cache/invalidate` | S, T | `admin` | `{ dataset?, purgeCdn? }`. |

- **GET `/v1/instance/metrics`**: instance metrics as JSON. `?format=prometheus` returns the Prometheus text format (`separe_query_cache_hits_total`, `separe_database_round_trips_total`, `separe_database_wait_seconds_total`, …).

  ```text
  {
    version, uptimeSeconds,
    process: { rss, heapUsed, heapTotal, external, cpuUserMicros, cpuSystemMicros },
    queryCache: {
      enabled, maxEntries, maxBytes, hits, misses, bypasses, stores, evictions, expirations,
      invalidations, tooLarge, entries, bytes,
      anonymous: { entries, bytes },
      hitRatio
    },
    imageTransforms: {
      active, waiting, concurrency, burst, threads, maxQueue, fallbacks, interim,
      background: { pending, active, made, dropped, skipped, failed, maxPending }
    },
    cdnPurge: { sent, failed, pending },
    database: {
      kind,
      readCache: { entries, hits, misses },
      postgres: { roundTrips, statements, batches, deferred, waitMs } | null
    }
  }
  ```

  - `queryCache.anonymous`: the part of the cache held by anonymous results ([Anonymous query budget](querying.md#querying)).
  - `imageTransforms.fallbacks`: the image requests answered with a fallback because their size was not ready in time (`separe_image_transform_fallbacks_total`; [How transforms run](../../guides/images-and-media/images.md#how-transforms-run)).
  - `interim`: AVIF requests answered with WebP while their AVIF was made (`separe_image_transform_interim_total`).
  - `burst` is the pool size during a burst and `threads` the threads of each transform.
  - `background`: the work made ahead of visitors: sizes waiting (`separe_image_transforms_background_pending`), made, dropped because the queue was full, and skipped because the cache was above its share ([Sizes before the first visitor](../../guides/images-and-media/delivery.md#sizes-before-the-first-visitor)).
  - `database.postgres.roundTrips` counts the database calls the server waited for, and `waitMs` the time it waited ([Storage: performance](../../self-hosting/storage.md#performance-and-sizing)).
  - Without a credential: `401 unauthorized`.
- **GET `/v1/projects/:projectId/cache`**: no secrets.

  ```text
  {
    queryCache: {
      enabled, ttlSeconds, timeDependentTtlSeconds, project: <counters>, instance: <counters>
    },
    http: { public: { maxAge, sMaxAge, staleWhileRevalidate }, private },
    purge: { provider, scope, target, sent, failed, lastAt, lastStatus, lastError, lastTags } | null,
    tags
  }
  ```
- **GET `/v1/instance/modules`**:

  ```text
  {
    modules: [{
      name, title, summary, description, whenOff, offSummary, category, requires, docs, defaultOn,
      instanceOnly, manage, settings, enabled, source
    }],
    stored,
    categories: [{ id, title, description }]
  }
  ```

  `source` is `default` or `instance`, and `stored` is the map the server saved. See [Modules](../../self-hosting/modules.md). MCP: `get_instance_status { part: "modules" }`.
- **PATCH `/v1/instance/modules`**: modules left out keep their state. The defaults are `ai`, `forms`, `workspace` and `workspace.discussions` on, the others off.
  - `400 bad_request` for unknown names or a value other than `true`, `false` or `null`. Nothing is changed.
  - `400 not_a_module` for `calendar`, `type_locks`, `preview_links`, `magic_link`, `reach_probe`, `client_details` and `knowledge`: `details.names`, and a `hint` to where each is set ([Not modules](../../self-hosting/modules.md#not-modules)). Nothing is changed.
  - On the host: `separe-server instance on|off` ([CLI](../cli/server.md#instance)). MCP: `update_settings { scope: "instance", section: "modules" }`, which waits for a person's approval.
- **GET `/v1/instance/doctor`**: no secrets. MCP: `get_instance_status { part: "health" }` (with `offline=1`).

  ```text
  { ok, version, where: "server", generatedAt, summary: { ok, warn, fail, skip },
    areas: [{ id, title }],
    checks: [{ id, title, area, status: "ok" | "warn" | "fail" | "skip", message, hint?, why?, docs?,
               screen?: { label, path }, links?: [{ label, path, note? }], call?: { label, method, path },
               commands?: [<command>], details?, ms? }] }
  ```

  - Each field of a check is explained in [The report](../../self-hosting/install-and-configure.md#the-report).

  - `?offline=1` skips outbound calls: SMTP and API key checks, the public URL, the time server and the S3 round trip.
  - `?only=database,email` runs some checks. Unknown ones are `400 unknown_check`.
- **GET `/v1/instance/storage`**: the database password is redacted. S3 credentials are never included. MCP: `get_instance_status { part: "storage" }`.

  ```text
  {
    mode,
    database: {
      kind: "sqlite" | "postgres", location, reachable, latencyMs, migrationsApplied,
      readCache: { entries, hits, misses },
      traffic?: { roundTrips, statements, batches, deferred, waitMs }
    },
    media:
      { kind: "local", location }
      | { kind: "s3", bucket, prefix, endpoint, region, pathStyle, localCacheMb },
    imageTransformCache, analytics, hint?
  }
  ```
- **POST `/v1/projects/:projectId/cache/invalidate`**: drops the project's in-process query cache entries, or one dataset's. Returns `{ dropped, purged, purge }`.
  - With `purgeCdn: true`, it also purges the CDN for the project's public datasets.

Agents reach both routes with [`call_api`](../mcp-tools/call-api.md#call_api-and-describe_api).

### Instance updates

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/updates` | S, I | instance admin, `ops` instance token | The update check ([Upgrading](../../self-hosting/deployment.md#learning-about-new-releases)) and the updater. |
| GET | `/v1/instance/updates/notes` | S, I | instance admin, `ops` instance token | What changes up to a version: highlights, breaking changes and Upgrade notes. |
| POST | `/v1/instance/updates/start` | S | instance admin, a person, step-up | Ask the [updater](../../self-hosting/updater.md) to update to a version. |
| GET | `/v1/instance/updates/notice` | S | any signed-in person | The update that runs now, for the Studio's notice. |

- **GET `/v1/instance/updates`**: the cached daily result of the update check. MCP: `get_instance_status { part: "updates" }`.

  ```text
  {
    enabled, current, source, status: "ok" | "unavailable" | "off", reason, message, checkedAt,
    nextCheckAt, latest, updateAvailable,
    versions: [{
      version, kind: "major" | "minor" | "patch", published, deprecated, url,
      notes: { highlights, security, changed, removed, breaking, fixes } | null
    }],
    summary: { security, highlights } | null,
    notes: "ok" | "unavailable" | "none", currentDeprecated, releaseNotesUrl,
    install: { method: "npm" | "git" | "docker" | "unknown", dir, installer: "server" | "local" | null, hostCommand, steps },
    updater: {
      installed, reachable, version, runner: "docker" | "local" | null, busy,
      job: { id, version, from, requestedBy, requestedAt, finishedAt, phase, outcome, message, hint, error,
             release, backup, failingBefore, newFailures, log: [{ at, text, level? }] } | null,
      history: [{ id, version, from, requestedBy, requestedAt, finishedAt, outcome, message }],
      problem: { code, message, hint } | null, supported, addCommand
    }
  }
  ```

  - `?refresh=1` checks now, at most once a minute. Otherwise `429 rate_limited` with `Retry-After`.
  - `status: "unavailable"` means no update source, and is not an error. `reason` is `not_found`, `http_error`, `network`, `timeout`, `malformed` or `invalid_source`.
  - `status: "off"` means `SEPARE_UPDATE_CHECK=0`.
  - `notes` counts the entries under **Security**, **Changed** and **Removed** of that release; `highlights` are up to five one-line entries, security fixes first; `breaking` and `fixes` list the entries under **Breaking** and **Security**, one line each.
  - `install.steps` are the shell commands that upgrade this installation to `latest`. The server never runs them. The list is empty while no newer release exists.
  - `install.dir` is the npm install or the git checkout. In Docker it is the folder on the host from `SEPARE_INSTALL_DIR`, which the [install script](../../self-hosting/install-script.md#upgrade) writes into `.env`. Without it, `install.dir` is `null` and the steps say `cd <your install folder>`: the container does not know the folder.
  - `install.installer` is `server` or `local` for an install by the [install script](../../self-hosting/install-script.md#upgrade), by `SEPARE_SERVER_IPS` or `SEPARE_INSTALLER=local` in `.env`; `null` for any other install.
  - `install.hostCommand` is `separe-server` when the install script put its [host command](../../self-hosting/install-script.md#the-host-command) on the server (`SEPARE_HOST_COMMAND` in `.env`), else `null`. The steps are then `sudo separe-server upgrade --version v<latest>` and `sudo separe-server doctor`. Without it, an install by the script gets the script's `curl` line, with `--dir` when `install.dir` is known.
  - `updater` describes the [updater](../../self-hosting/updater.md). `installed` is true when `SEPARE_UPDATER_SECRET` is set; `reachable` when it answered its status. `problem` says why it did not (`updater_unreachable`, `updater_unauthorized`, `updater_misconfigured`), with the hint.
  - `updater.job` is the running update, else the last one, with its log. `phase` is `checking`, `updating`, `confirming`, `rolling_back` or `finished`; `outcome` is `updated`, `rolled_back`, `unchanged` or `failed` (`null` while it runs). `history` has the last 20 updates.
  - `updater.supported` is true for a Docker server install by the install script with the host command. `addCommand` is the command that adds the updater (`sudo separe-server upgrade --with updater`), or `null`.
  - `ops` instance tokens get `requestedBy: null`: they see no personal data.
  - `401` without a session. `403 forbidden` for users who are not instance admins.

- **GET `/v1/instance/updates/notes?version=<x.y.z>`**: the releases from the running version up to `version`, newest first, for the dialog before **Update to x.y.z**.

  ```text
  {
    version, current,
    versions: [{ version, kind, published, url, highlights, breaking, security }],
    breaking,
    upgradeNotes: [{ version, notes, url }],
    notes: "ok" | "unavailable" | "none"
  }
  ```

  - `breaking` is true when a release in the span has entries under **Breaking** or **Upgrade notes**.
  - `upgradeNotes` holds the `## Upgrade notes` section (Markdown) of each release's detailed notes, read from the release's tag on GitHub.
  - `400 invalid_version` for a version that is not `x.y.z`. `404 update_unknown_version` for a version the update check does not list.

- **POST `/v1/instance/updates/start`**: `{ "version": "0.201.0", "dryRun"?: true }` asks the updater to update this server. See [Update from the Studio](../../self-hosting/updater.md#update-from-the-studio).
  - Only a person signed in to the Studio who is an instance admin. Agents and tokens get `403 studio_only` ([Agent boundaries](../permissions.md#agent-boundaries)).
  - Without `dryRun`, a step-up confirmation is always needed: `currentPassword` (or `code`, or a passkey) in the body, else `403 reauth_required`.
  - `dryRun: true` answers `200 { dryRun: true, plan: { version, from, release, steps } }` after the updater checked the release. Nothing changes.
  - Otherwise `202 { job }`. Follow the job with `GET /v1/instance/updates`.
  - Errors: `409 updater_not_installed` (with the command that adds it, or the upgrade steps), `400 invalid_version`, `409 update_not_newer`, `422 update_unknown_version`, then the updater's own: `409 update_in_progress`, `429 update_rate_limited`, `422 release_not_found`, `422 release_unverified`, `503 channel_unreachable`, `503 server_unreachable`, `503 updater_unreachable`, `401 updater_unauthorized`.
  - Activity: `instance.update_started`, then `instance.update_finished` with the outcome. Instance admins get an email when it finishes (`server.updates`).

- **GET `/v1/instance/updates/notice`**: `{ update: { version, from, since, phase } | null, updater }`, for every signed-in person. The Studio shows a notice while an update runs. It never names who asked. `updater` is false on a server without the updater (nothing to ask again). `401` without a session.

### File moves

The file moves that wait after a failure, and a retry now. Guide: [When a file move fails](../../guides/access-control/private-content.md#when-a-file-move-fails). MCP: `get_instance_status { part: "file_moves" }`, and `call_api` for the retry.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/file-moves` | S, I | instance admin, `ops` instance token | The moves that wait, on the whole instance. |
| POST | `/v1/instance/file-moves/retry` | S | instance admin | Try waiting moves again now. |

- **GET `/v1/instance/file-moves`**: the same report as the `file_moves` check of `GET /v1/instance/doctor`. No file contents and no document ids.

  ```text
  {
    status: "ok" | "warn" | "fail", message, hint?, maxAttempts,
    summary: { total, waiting, retrying, failed, stillPublic, oldest },
    jobs: [{
      id, projectId, project, datasetId, dataset, state, step, documents, stillPublic, attempts, error,
      createdAt, lastAttemptAt, nextAttemptAt, failedAt
    }]
  }
  ```

  - `state`: `waiting` (new or running), `retrying` (failed; tried again at `nextAttemptAt`), `failed` (the automatic retries are used up).
  - `step`: `queued` (nothing moved), `copied` (copies are being made), `swapped` (the documents use the new files; the old files are still to delete).
  - `stillPublic: true`: a file of a document that became private is, or may be, still reachable at its public URL.
  - `error`: the last error of the storage.
- **POST `/v1/instance/file-moves/retry`**: body `{ ids?: [<job id>], dryRun?: boolean }`. Without `ids`, every waiting move.
  - `dryRun: true` answers `{ dryRun: true, retried: 0, done: 0, message, status: "ok", wouldRetry: [<job>] }` and changes nothing.
  - A real call starts each move's retry schedule again, tries it at once and answers within about 20 seconds: `{ dryRun: false, retried, done, message, status, remaining: [<job>], hint? }`. `remaining` holds the moves that failed again (with `error`) or are still running.
  - `message` says what happened in one sentence, such as "1 file move finished"; `status` is `ok`, or `warn` while moves still wait. It is the `call` of the `file_moves` check.
  - Safe to repeat: a finished move is not done twice.
  - Recorded in the activity log as `visibility.files_retried`.
  - Errors: `404 file_move_not_found` (an id that is not waiting), `400 bad_request`, `403 forbidden` (also for an `ops` instance token).

### Database statistics

Read-only statistics of the server's databases, for instance admins ([Database statistics](../../self-hosting/database.md)). MCP: `get_instance_status { part: "database" }`.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/database` | S, I | instance admin, `ops` instance token | The overview: engine, sizes, totals, migrations. |
| GET | `/v1/instance/database/maintenance` | S, I | instance admin, `ops` instance token | The maintenance actions, the run under way and the last runs. |
| POST | `/v1/instance/database/maintenance` | S | instance admin (heavy actions: [step-up](accounts.md#step-up-confirmation)) | A dry run, or one maintenance action. |

- Every answer has `Cache-Control: no-store`. Measurements are reused for 60 seconds; `?refresh=1` measures again, at most every 5 seconds.
- `401` without a session. `403 forbidden` for everyone who is not an instance admin, including project tokens and organization-scoped credentials.
- No route returns rows. Read them with `sqlite3` or `psql` on the server ([Read the tables](../../self-hosting/database.md#read-the-tables)).
- **GET `/v1/instance/database`**: the database password is `***`. No credentials, file contents or row values.

  ```text
  {
    generatedAt, measuredAt, measureMs, cacheSeconds, engine: "sqlite" | "postgres", engineVersion,
    location:
      { kind: "sqlite", file, directory }
      | { kind: "postgres", url, host, port, database, user, schema, ssl, passwordSet },
    postgres?: {
      version, versionNum, database, user, schema, databaseBytes, schemaBytes, uptimeSeconds, startedAt,
      connections: { total, active, idleInTransaction, max },
      cacheHitRatio, transactions, settings
    },
    databases: [{
      id: "main" | "analytics" | "firewall", label, role, engine, exists, path?, tables, rows,
      dataBytes, indexBytes, bytes,
      files: [{ name, role: "database" | "wal" | "shared memory", path, bytes }],
      sqlite?: {
        version, pageSize, pageCount, freelistCount, freeBytes, usedBytes, journalMode, autoVacuum,
        encoding, analyzed, dbstat, sizeSource, foreignKeys?, synchronous?, busyTimeoutMs?,
        walAutocheckpoint?
      },
      error?
    }],
    bytes: { databases, tables, postgresDatabase? },
    areas: [{ id, label, description, tables, rows, bytes, share }],
    tables: [{
      database, name, area, areaLabel, rows, rowsExact, dataBytes, indexBytes, totalBytes, share,
      indexCount, internal, withoutRowid?, deadRows?, lastAnalyze?, lastVacuum?
    }],
    sizeSource: { main, analytics, firewall },
    totals: {
      documents, revisions, transactions, assets, projects, datasets, users, organizations,
      activityEvents, analyticsRequests
    },
    migrations: { applied, available, pending, latest: { number, name, appliedAt } },
    media:
      { kind: "local", location, bytes, files, truncated }
      | { kind: "s3", bucket, prefix, endpoint, region, localCache, localCacheMb },
    dataDirectory: { path, exists, bytes, files, truncated, entries: [{ name, kind, bytes, files }] },
    imageCache,
    disk: { path, totalBytes, freeBytes },
    backups: {
      lastServerBackup,
      integrity: {
        status: "ok" | "failed" | "unknown", checkedAt,
        source: "backup" | "verify" | "maintenance" | null, backupId, message
      }
    },
    server: { version, node, uptimeSeconds },
    hint?
  }
  ```

  - Each total is `{ rows, exact }`, or `null` when its table does not exist. `assets` adds `bytes`.
  - `tables`: every table of every database, largest first. `rowsExact: false` marks a Postgres estimate (tables over 100,000 rows).
  - `sizeSource` per database: `dbstat` (exact pages), `estimate` (no dbstat), `postgres`, `missing` (not created yet) or `error`.
- **GET `/v1/instance/database/maintenance`**: [Maintenance](../../self-hosting/database.md#maintenance).

  ```text
  {
    engine: "sqlite" | "postgres", running: <run> | null,
    recent: [<run>, …],
    notes: [string],
    targets: [{
      id: "main" | "analytics", label, engine, exists, path, bytes, usedBytes, freeBytes, autoVacuum,
      indexBytes, largestTableBytes, tables,
      postgres: { versionNum, schema, amcheck, deadRows, lastVacuum, lastAnalyze } | null,
      disk: { path, freeBytes, totalBytes } | null,
      tempDisk: { path, freeBytes, sameDisk } | null,
      actions: [{
        id, engine, database, title, description, locks, duration, heavy, readOnly, sql, warning?,
        available,
        unavailable: { code, message, hint, details } | null,
        estimateSeconds, estimateBasis: "last run" | "size", pauses: string | null,
        needs: { stepUp, agents, freeBytes },
        lastRun: { id, status, startedAt, finishedAt, ms, summary } | null,
        cli
      }]
    }]
  }
  ```

  - Actions: SQLite `optimize`, `analyze`, `quick-check`, `integrity-check`, `incremental-vacuum`, `vacuum` (heavy), `reindex` (heavy). Postgres `analyze`, `vacuum`, `integrity-check`, `reindex` (heavy), `vacuum-full` (heavy). `analytics` is SQLite on every engine.
  - `running.elsewhere: true` marks an action of another process (or the CLI); its progress shows there.
  - `pauses`: what waits while a heavy SQLite action runs ("Saving is paused for about … while this runs; the website and reading keep working").
  - `tempDisk`: the folder SQLite writes a vacuum's temporary copy to (`SQLITE_TMPDIR`, `TMPDIR`, `/var/tmp`, `/usr/tmp`, `/tmp`).
  - Postgres sizes come from the catalog's page counts (`pg_class.relpages`), which take no lock on the tables.
  - An `ops` instance token gets the same answer without file paths and process ids (`path`, `disk.path`, `tempDisk.path`, `holder`).
- **POST `/v1/instance/database/maintenance`**: `{ action, database?: "main" | "analytics", dryRun?, confirm?, wait?, currentPassword?, code? }`.
  - `dryRun: true`: `{ dryRun: true, ok, database, engine, action, estimateSeconds, estimateBasis, facts, needs: { stepUp, agents, confirm, freeBytes }, lastRun, problems: [{ code, message, hint, details }], cli }`. Nothing runs and nothing is locked.
  - Otherwise `confirm: true` is required (`400 confirmation_required`). Heavy actions need the [step-up confirmation](accounts.md#step-up-confirmation); agents and tokens get `403 step_up_people_only`.
  - The action runs in the background. The answer is `202 { run }` with `status: "running"`, or `200 { run }` when it finished within `wait` seconds (0 to 60, default 0).

  ```text
  <run> = {
    id, database, engine, action, title,
    status: "running" | "ok" | "problems" | "failed" | "interrupted", startedAt, finishedAt, ms,
    estimateSeconds,
    by: { kind, id, label },
    via, holder, bytesBefore, bytesAfter,
    progress: { done, total, step } | null,
    result: {
      ok, summary, problems?, warnings?, problemsTotal?, warningsTotal?, steps?,
      method?: "amcheck" | "scan", checkpoint?
    } | null,
    error: { code, message } | null
  }
  ```

  - `problems`: a check that ran and found problems (`result.problems`, at most 100). `failed`: the action failed (`error`), or some tables failed or were skipped (`result.problems`). `interrupted`: its process was stopped or went away.
  - The stored runs (`recent`) keep at most 20 problems and 20 warnings each; `problemsTotal` and `warningsTotal` count them all.
  - While a heavy SQLite action holds the main database, every other change answers `503 maintenance_in_progress`. The routes that only read but take a body still answer (GROQ, validation, documents by id, structure resolve, comment counts, calendar plans, embed resolve, preview and integrity checks, automation validate and dry run), as do MCP, this route and `POST /v1/auth/session`. Activity entries and last-used notes wait and are written afterwards.
  - Instance tokens, project tokens, organization admins and "See as another user" (`403 see_as_not_allowed`) run nothing.

## Server backups

Backups of the whole server and the hub for every project's backups. Guide: [Server backups](../../self-hosting/server-backups.md). MCP: `get_server_backups` (`part`: status, archives, restore, projects, history, usage), `run_server_backup`, `verify_server_backup`, `preview_server_backup_retention`, and the `backups` section of `get_settings` / `update_settings` (`scope: "instance"` for the settings, the project scope for one project's switch). CLI: [`separe-server backup server`](../cli/data.md#backup-server).

- Every route needs an instance admin (a session, or an instance admin's personal agent token through MCP). Others get `401` or `403 forbidden`.
- An `ops` [instance token](projects.md#instance-tokens) reads the status and the lists: `GET /v1/instance/backups`, `…/archives`, `…/restore`, `…/overview`, `…/history` and `…/usage`. It never downloads, verifies, runs, deletes or restores, and never changes settings. It sees no people: `actor`, `actorName`, `by`, `requestedBy` and `confirmedBy` are `null` in its answers.
- Restoring replaces the databases at the start of the server. A person starts it from the Studio ([Restore from the Studio](#restore-from-the-studio)) or with the CLI on a stopped server ([Restore](../../self-hosting/server-backups.md#restore)). Agents and tokens cannot restore.
- A [step-up confirmation](accounts.md#step-up-confirmation) is needed for:
  - `PATCH …/settings` with `encrypt`, `encryption` or `includeSecretKey`;
  - adding or changing a target (agents are refused while backups carry the secret key);
  - `POST …/run` while backups carry the secret key and a target is on;
  - downloading an archive with the secret key, and a restore.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/backups` | S, I | instance admin, `ops` instance token | Status, settings, targets, the backup disk, warnings and the restore command. |
| PATCH | `/v1/instance/backups/settings` | S | instance admin | Change settings; set, generate or remove the passphrase. |
| POST | `/v1/instance/backups/settings/preview` | S | instance admin | What a retention keeps and deletes at the next prune. Changes nothing. |
| GET | `/v1/instance/backups/targets` | S | instance admin | `{ targets }`: the server disk and the added targets. |
| POST | `/v1/instance/backups/targets` | S | instance admin | Add a target: `{ name, kind, config, enabled? }` → `201 { target }`. |
| PATCH | `/v1/instance/backups/targets/:id` | S | instance admin | `{ name?, config?, enabled? }`. The server disk (`local`): `enabled` only. |
| DELETE | `/v1/instance/backups/targets/:id` | S | instance admin | Remove a target; its archives stay where they are. |
| POST | `/v1/instance/backups/targets/:id/test` | S | instance admin | Write, read, list and delete a probe: `{ ok, message, ms?, code?, hint?, details? }`. |
| POST | `/v1/instance/backups/run` | S | instance admin | Start a backup now → `202 { run, progress }`. |
| GET | `/v1/instance/backups/archives` | S, I | instance admin, `ops` instance token | `{ archives }`, newest first. |
| POST | `/v1/instance/backups/archives/:id/verify` | S | instance admin | Read it back, check every checksum, open the databases. |
| DELETE | `/v1/instance/backups/archives/:id` | S | instance admin | Delete it from every target. |
| POST | `/v1/instance/backups/archives/:id/download` | S | instance admin | A one-time link for 5 minutes. |
| GET | `/v1/instance/backups/archives/:id/file` | S | instance admin | The file, with `?ticket=` from the route above. |
| GET | `/v1/instance/backups/overview` | S, I | instance admin, `ops` instance token | Every project's backups by organization, and the next runs. |
| PUT | `/v1/instance/backups/projects/:pid` | S | instance admin | Turn a project's backups off or on: `{ enabled, reason? }`. |
| GET | `/v1/instance/backups/history` | S, I | instance admin, `ops` instance token | One timeline of server backups and project snapshots. |
| GET | `/v1/instance/backups/kept` | S, I | instance admin, `ops` instance token | The snapshots of projects deleted for good, of every organization. |
| DELETE | `/v1/instance/backups/kept/:projectId?confirm=<name>` | S | instance admin, people only | Delete those that no organization of the server has. |
| GET | `/v1/instance/backups/usage` | S, I | instance admin, `ops` instance token | Sizes per target and project, the disk, a trend, the next prune. |
| GET | `/v1/instance/backups/restore` | S, I | instance admin, `ops` instance token | The state of a restore from the Studio, and whether Separe can restart itself. |
| POST | `/v1/instance/backups/archives/:id/restore/review` | S | instance admin, people only | Read and check an archive; what it holds and replaces. |
| POST | `/v1/instance/backups/archives/:id/restore` | S | instance admin, people only | Start a restore: `{ confirm, currentPassword?, code?, passphrase?, mode? }` (a step-up confirmation) → `202`. |
| POST | `/v1/instance/backups/restore/cancel` | S | instance admin, people only | Cancel a restore that waits for the next start. |
| POST | `/v1/instance/backups/restore/confirm` | S | instance admin, people only | Keep the restored state (or dismiss a failed restore). |

**GET `/v1/instance/backups`**:

```text
{
  running: { runId, phase, message, files, filesTotal, bytes, startedAt } | null,
  last: { id, status, at, finishedAt, durationMs, bytes, originalBytes, error, hint } | null,
  lastSuccessAt, nextRunAt, schedule, failingStreak,
  settings: {
    frequency, time, weekday, retention, media, s3Media, compression, projectCompression, encrypt,
    includeSecretKey, notify, diskWarnPercent, localEnabled,
    passphrase: { set, source: "env" | "stored" | null, readable }
  },
  environment: {
    backupDir, mode, database, media: "local" | "s3", zstd, compressionInUse, secretKeyIncluded,
    s3Local: boolean | null, s3MediaInUse: "manifest" | "copy" | null
  },
  targets, kinds,
  disk: { path, totalBytes, freeBytes, freePercent, warn, warnPercent },
  warnings: [{ code, message, hint }],
  restore: { command, steps, docs }
}
```

- `phase` is `databases`, `media`, `archive`, `upload`, `prune` or `verify`. Poll this route while `running` is set.
- `s3Local`: the S3 bucket is on this server or its private network (`null` with media in the data directory). `s3MediaInUse`: what the next backup makes of S3 media.
- Warning codes: `not_encrypted`, `passphrase_unreadable`, `failing`, `stale`, `never`, `verify_failed`, `same_disk`, `media_no_copy`, `media_copy_same_disk`, `disk_low`. The two `media_` codes: media in a bucket on this server without a copy off the server ([Media in S3](../../self-hosting/server-backups.md#media-in-s3)).

**PATCH `/v1/instance/backups/settings`**: only the fields sent change.

- `frequency`: `off` (default), `hourly`, `every6h`, `every12h`, `daily` or `weekly`.
- `time`: `"HH:MM"`, UTC (default `"03:00"`). `weekday`: `0` (Sunday) to `6`.
- `retention`: `{ keepLast, keepDaily, keepWeekly, keepMonthly }`. Defaults 7, 7, 4 and 6. `keepLast` is 1 to 1000; the others are at most 3650, 520 and 240.
- `media` (default `true`). `s3Media`: `auto` (default: `copy` when the bucket is on this server, `manifest` otherwise), `manifest` or `copy` ([Media in S3](../../self-hosting/server-backups.md#media-in-s3)).
- `compression`, `projectCompression`: `auto` (default), `zstd`, `gzip` or `none`.
- `encrypt` (default `false`, needs a passphrase), `includeSecretKey` (default `true`), `notify` (default `true`), `diskWarnPercent` (default `10`), `localEnabled` (default `true`).
- `encryption`:
  - `{ "generate": true }` makes a passphrase and returns it once as `passphrase`;
  - `{ "passphrase": "…" }` sets one (at least 12 characters);
  - `{ "passphrase": null }` removes it.

It answers `{ settings, passphrase? }`. Errors: `400 invalid_backup_settings` with a hint, `400 passphrase_required`, `400 weak_passphrase`, `400 secret_key_missing`.

**POST `/v1/instance/backups/settings/preview`**: `{ retention? }` → `{ keep, remove, freesBytes }`, as if one more backup were made now. Without `retention`, the current one.

**GET `/v1/instance/backups/archives`**:

```text
{
  archives: [{
    id, file, createdAt, finishedAt, durationMs,
    source: "schedule" | "manual" | "cli" | "restore" | "adopted", actor, bytes, originalBytes, ratio,
    media, encrypted, secretKey,
    compression: { method, level },
    database, separeVersion,
    targets: [{ id, name, ok, error? }],
    warning,
    verify: { status, at, error } | null,
    protected: { reason, restoreId, at } | null
  }]
}
```

`bytes` is the stored size (compressed and encrypted). `originalBytes` is the size before compression.

`source` `restore` is the safety backup a restore from the Studio makes, and `adopted` an archive found on the server disk after a restore. `protected` is set on a restore's safety backup until the restore is confirmed: the retention never deletes it.

**POST `/v1/instance/backups/archives/:id/verify`**: it reads from the server disk, or downloads from the first target that has the archive.

```text
{
  id, ok, target, entries, problems,
  databases: [{ name, ok, tables, rows, problem? }],
  media, encrypted, secretKey
}
```

**POST `/v1/instance/backups/archives/:id/download`**: `{ url, expiresAt, file, bytes }`.

- The link works once, for the same user.
- An archive with the secret key needs a [step-up confirmation](accounts.md#step-up-confirmation) by a person: `currentPassword` (or `password`), `code`, or a confirmed session. Without it: `403 reauth_required`. A wrong password: `403 invalid_credentials`. Agents: `403 step_up_people_only`.

**GET `/v1/instance/backups/overview`**:

```text
{
  summary: { projects, off, failing, unscheduled, paused },
  groups: [{
    organization: { id, name },
    projects: [{
      id, name, organizationId, archived, enabled, policy, targets, schedules, snapshots, bytes,
      lastSnapshotAt, lastSnapshotKind, lastFailure, status: "ok" | "failing" | "paused" | "unscheduled" | "off",
      settingsUrl
    }]
  }],
  nextRuns: [{ kind: "server" | "project", at, label, projectId }]
}
```

`organizationPolicy` on a project is `{ nextRunAt, lastSuccessAt, error, late }` while its [organization's backup policy](../../guides/organization-backups.md) covers it, else `null`; its own schedules then wait, and the status follows the policy.

The status: `failing` when an active schedule failed its last run, `ok` when at least one schedule is on, `paused` when the project has schedules but every one is turned off, `unscheduled` when it has none, and `off` when an instance admin turned its backups off. Server admin › Health uses the same words.

**PUT `/v1/instance/backups/projects/:pid`**: `{ "enabled": false, "reason": "…" }` turns the project's manual and scheduled snapshots off. They then answer `403 project_backups_disabled`. Safety snapshots and deploys still run.

**GET `/v1/instance/backups/history`**:

- Filters: `kind` (`server`, `project`), `project`, `status` (`running`, `ok`, `error`, `skipped`), `source`, `from` and `to` (dates). A wrong `kind`, `status` or date: `400 bad_request`.
- It is one [page](../http-api.md#paged-lists): `pageSize` default 50, at most 200.
- `sort`: `started` (the default), `status`, `size` or `duration`. Runs without a size or duration sort last.

```text
{
  page, pageSize, total, pages, sort, order,
  items: [{
    id, kind, projectId, projectName, snapshotId, target, targetId, source, actor, actorName, status,
    startedAt, finishedAt, durationMs, bytes, originalBytes, ratio, media, error, hint, encrypted,
    compression, verify, available
  }]
}
```

`target` is the target's name (`Local (server disk)` for the built-in one; server rows list every target that took the archive), and `targetId` is a project row's target id. `actor` is what the run stored: an email, a user id or `token:<label>`. `actorName` is that person's name when they have an account, else `null`.

`skipped` is a project snapshot refused because its backups are off. `available` says whether the backup still exists.

**GET `/v1/instance/backups/kept`** answers like [the organization's list](organizations.md#organization-backups). `organization` is `null` when no record names one, or it was deleted. The DELETE here is for those only, with the same parameters. The snapshots of an organization are deleted through its own route.

**GET `/v1/instance/backups/usage`**:

```text
{
  totals: { serverBytes, serverOriginalBytes, serverArchives, projectBytes, projectSnapshots },
  onServerDisk: { serverArchivesBytes, projectSnapshotsBytes },
  disk,
  targets: [{ id, name, kind, scope: "server" | "project", projectId, bytes, items }],
  projects: [{ projectId, name, bytes, snapshots }],
  trend: [{ day, kind, bytes, runs, failed }],
  nextPrune: {
    server: { archives, bytes },
    projects: [{ projectId, name, schedule, snapshots, bytes }]
  }
}
```

#### Restore from the Studio

A restore runs in two halves: the running server checks the archive and takes a safety backup, and the next start applies it before any database opens. Guide: [Restore from the Studio](../../self-hosting/server-backups.md#restore-from-the-studio).

"People only" means a person signed in to the Studio. API tokens, agent credentials and MCP tools get `403 studio_only` ([Agent boundaries](../permissions.md#agent-boundaries)). Agents read the status (`get_server_backups { part: "restore" }`).

**GET `/v1/instance/backups/restore`**:

```text
{
  maintenance: { reason, restoreId, since, message, retryAfter } | null,
  job: {
    restoreId, phase, message, mode, archiveId, archiveFile, startedAt, by, safetyBackupId, error, code,
    hint, restartAt
  } | null,
  pending: {
    restoreId, mode, archiveId, archiveFile, archiveCreatedAt, requestedBy, requestedAt, passphrase,
    safetyBackupId, attempts
  } | null,
  last: {
    restoreId, status: "ok" | "failed", mode, archiveId, archiveFile, archiveCreatedAt, archiveVersion,
    serverVersion, migrated, requestedBy, requestedAt, appliedAt, durationMs, safetyBackupId, safetyDir,
    warnings, error, code, hint, confirmedAt, confirmedBy
  } | null,
  supervisor: { supervised, canRestart, kind, source, detail, restartCommand },
  confirmText, exitCode: 75, serverVersion
}
```

- `phase`: `verifying`, `backing-up`, `scheduling`, `restarting`, `pending-restart` or `failed`.
- `job` is the restore in this process. `pending` is one waiting for the next start. `last` is the last one applied at a start.
- `passphrase` in `pending` is where it comes from (`stored`, `env`, `typed`), never its value.

**POST `/v1/instance/backups/archives/:id/restore/review`**: `{ passphrase? }`. It reads the whole archive and changes nothing.

```text
{
  archive: {
    id, file, createdAt, separeVersion, bytes, originalBytes, entries, target, encrypted, secretKey,
    database, mode, compression, media
  },
  ok,
  integrity: { ok, problems },
  databases: [{ name, ok, bytes, tables, rows, problem? }],
  counts: { archive: { projects, organizations, users, documents } | null, current: { … } },
  compatibility: { ok, migrate, code, message, hint },
  plan: [{ path, action, detail? }],
  warnings,
  passphrase: { needed, source },
  safetyBackup: { encrypted, media, targets },
  supervisor, confirmText
}
```

- `ok` is false when the archive is damaged or does not fit (`compatibility.code`: `backup_too_new`).
- An encrypted archive uses the stored passphrase. When it does not open the archive: `422 backup_decrypt_failed`. Send `passphrase` then.

**POST `/v1/instance/backups/archives/:id/restore`**

Request body:

```json
{ "confirm": "cms.example.com", "currentPassword": "…", "code": "123456", "mode": "restart" }
```

- `confirm` is the host of the site address (`confirmText`). Otherwise: `400 confirmation_required`.
- The [step-up confirmation](accounts.md#step-up-confirmation): `currentPassword`, or `code` with two-factor authentication, or a confirmed session (`403 reauth_required`, `invalid_credentials`, `invalid_code`).
- `passphrase`: only for an archive the stored passphrase does not open.
- `mode`: `restart` (the default with a supervisor) or `next-start` (the default without one). `restart` without a supervisor: `409 restart_unavailable`.
- It answers `202` with the status. Follow `job.phase`. With `restart`, the server exits with code 75 and its supervisor starts it again.

## Site address

The address of this server, the base domain of project hosts and the first-run wizard. Guides: [Site address](../../self-hosting/site-address.md), [Project hosts](../../self-hosting/project-hosts.md). MCP: `get_instance_status` (`site_address`, `setup`), and `call_api` for the writes and Check from outside.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/site-address` | S | instance admin | The address, where it comes from, the previous one, the server's addresses. |
| POST | `/v1/instance/site-address/check` | S | instance admin | DNS and the token round-trip for an address. Changes nothing. |
| PUT | `/v1/instance/site-address` | S | instance admin | Change the address (with `dryRun`: what it affects, and the checks). |
| DELETE | `/v1/instance/site-address/previous` | S | instance admin | Stop redirecting the previous address now. |
| PUT | `/v1/instance/site-address/base-domain` | S | instance admin | Set the base domain of project hosts, or turn them off. |
| POST | `/v1/instance/site-address/check-outside` | S | instance admin | Check from outside: the probe fetches the check token from the internet. |
| PUT | `/v1/instance/site-address/reach-probe` | S | instance admin | The probe URL of Check from outside, or off. |
| POST | `/v1/reach-probe` | none | – | The reachability probe for other servers, while this server is one (`PUT /v1/instance/site-address/serve-probe`). |
| POST | `/v1/auth/handoff` | none | the ticket | Sign in on the new address with the one-time ticket of a change. |
| GET | `/v1/instance/setup` | S | instance admin | The first-run wizard's state and the server's Getting started checklist. |
| PATCH | `/v1/instance/setup` | S | instance admin | Answer the wizard's site step, finish the wizard, hide the checklist. |
| GET | `/internal/tls/ask` | none | Caddy only | Whether Caddy may get a certificate for `?domain=`. |
| GET | `/.well-known/separe-check/:token` | none | – | The reachability round-trip: the token while it is valid. |

- **GET `/v1/instance/site-address`**:

  ```text
  {
    url, host, source: "env" | "stored" | "default", locked, lockHint,
    previous: { url, until, redirecting } | null,
    pending: { url, since } | null,
    mediaUrl, mediaHosts, serverIps,
    tls: { onDemand, staging },
    updatedAt, updatedBy,
    projectHosts: {
      domain, source: "stored" | "none", locked, lockHint, pattern, wildcard, updatedAt, updatedBy
    },
    reachProbe: { url, enabled, source: "default" | "stored", defaultUrl, updatedAt, updatedBy }
  }
  ```

  - `projectHosts`: the base domain of [project hosts](../http-api.md#project-hosts). `pattern` is `https://<projectId>.<domain>`, `wildcard` the DNS record to create.
  - `reachProbe`: the probe of Check from outside. `url` is `""` when it is off; the default is `https://separe.dev/api/reach/`.

- **POST `/v1/instance/site-address/check`**: `{ url }`, a domain (`https://` is added), an origin or an IP address. Allowed while the address is locked.

  ```text
  {
    url, host, ok, cause, message, hint,
    dns: { a, aaaa, serverIps, matches, skipped? },
    roundTrip: {
      url,
      attempts: [{ family: 4 | 6, address, ok, status?, ms, error?, tested, redirect? }]
    },
    tlsByProxy, warnings
  }
  ```

  - `cause` when it fails: `no_dns`, `wrong_a`, `stale_aaaa`, `cloudflare`, `firewall`, `refused`, `other_server` or `unreachable`. `hint` says what to change.
  - An IPv6 attempt the server cannot make (no IPv6 route, as in a Docker network without IPv6) is `tested: false`, not a failure.
  - A redirect from port 80 is followed once, only to `https://<the same host>/.well-known/separe-check/<the same token>` on port 443. `redirect` is `{ to, status?, ok, trusted?, error? }` (`to` without the token, `trusted`: whether the certificate there is valid).
  - `tlsByProxy: true`: the token came back over HTTPS, so a proxy in front holds the certificate. Change the address with `skipCertificate`. Guide: [Behind a proxy that redirects to HTTPS](../../self-hosting/site-address.md#behind-a-proxy-that-redirects-to-https).
- **Confirmation**: a Studio session confirms a real change with a [step-up confirmation](accounts.md#step-up-confirmation), which also lists the errors. This applies to `PUT /v1/instance/site-address`, `PUT …/base-domain`, `PUT …/reach-probe` and `DELETE …/previous`.
  - Not asked: dry runs, the same value again, a locked setting, agents (MCP tools and `call_api`), and the first-run wizard's site step for 24 hours after the wizard started.
  - Guide: [Confirm a change with your password](../../self-hosting/site-address.md#confirm-a-change-with-your-password).
- **PUT `/v1/instance/site-address`**:

  ```json
  { "url": "cms.example.com", "dryRun": true, "graceDays": 30, "skipChecks": false, "skipCertificate": false }
  ```

  The change itself, from a Studio session:

  ```json
  { "url": "cms.example.com", "graceDays": 30, "currentPassword": "…", "code": "123456" }
  ```

  Response:

  ```text
  → {
    dryRun, changed, from, to, graceDays,
    previous: { url, until } | null,
    affects: [{ id, title, impact, count?, items? }],
    checks,
    certificate: { ok, trusted, staging, issuer, validTo, names, ms } | null,
    assets: { rewritten } | null,
    siteAddress,
    handoff: { ticket, url, expiresAt } | null
  }
  ```

  - The change runs the checks, approves the new host for an on-demand certificate, waits for it (up to 90 s), switches, and stores the old address as `previous` for `graceDays` (default 30, `0` to `365`). A local old address (`localhost`) gets no redirect.
  - Stored asset URLs are rewritten to the new address, unless `SEPARE_MEDIA_URL` is set.
  - The same address again returns `changed: false`.
  - Audited as `instance.site_address_changed`.
  - With the wizard open, its `site` step is marked done.
  - `handoff`: a one-time sign-in for the new address, after a change from a Studio session only (`null` for tokens and agents).
    - `url` is `<new address>/admin/#handoff=<ticket>`. The ticket is in the fragment, which browsers never send to a server.
    - It is valid for 10 minutes, once, for the person who made the change, and only on the new address's host.
    - The answer is `Cache-Control: private, no-store`.
- **POST `/v1/auth/handoff`**, on the new address:

  ```json
  { "ticket": "…" }
  ```

  ```text
  → { user, csrfToken }   plus the session cookie, like POST /v1/auth/login
  ```

  - The session keeps the **Remember me** choice of the session that made the change. Recorded as `auth.login` with `method: "site_address_handoff"`.
  - A ticket is used up when it is presented, also on the wrong host. A cross-origin request gets `403 cross_origin` (like sign-in).
  - Errors: `401 handoff_invalid` (expired, used, unknown, another host, or the account is no longer active). Sign in with the password instead.
- **PUT `/v1/instance/site-address/base-domain`**: turns [project hosts](../http-api.md#project-hosts) on, moves them, or turns them off.

  ```json
  { "baseDomain": "api.example.com", "dryRun": true }
  ```

  ```text
  → {
    dryRun, changed, from, to,
    check: { domain, probe, ok, wildcard, a, aaaa, matches, serverIps, message, hint } | null,
    warnings, siteAddress
  }
  ```

  - `baseDomain`: a host name (`https://` and a leading `*.` are dropped), or `null` (or `"off"`) to turn project hosts off.
  - `check` looks up a random name under the domain: only a wildcard record answers it. A failed check is reported in `warnings` but does not block the change: the record may come later.
  - `warnings` also name projects whose ids are not host names, and a site address under the base domain.
  - Audited as `instance.base_domain_changed`. Errors: `422 invalid_base_domain`.
- **POST `/v1/instance/site-address/check-outside`**: Check from outside, only when asked. `url` is optional; the default is the current address. Guide: [Check from outside](../../self-hosting/site-address.md#check-from-outside).

  ```json
  { "url": "cms.example.com" }
  ```

  ```text
  → {
    url, host, probe, ok, message, checkedAt,
    results: [{ family: 4 | 6, ok: true | false | null, status, tokenMatched, error, ms, title, hint }]
  }
  ```

  - Separe creates a check token and POSTs `{ host, token }` to the probe URL (`reachProbe.url`). The probe fetches `http://<host>/.well-known/separe-check/<token>` over IPv4 and IPv6 ([Reachability probe](#reachability-probe)).
  - `ok` per family: `true` the token came back, `false` it did not, `null` not tested (no record of that family, such as no `AAAA`). The check is `ok` when no family failed and one passed.
  - `error`: `no_address`, `not_public`, `dns`, `timeout`, `refused`, `unreachable`, `reset`, `redirect_refused`, `tls`, `too_large`, `bad_response`, `probe_no_ipv6` (the probe has no IPv6 route: `ok: null`), `rate_limited` (the probe's limit for that address: `ok: null`) or `failed`. `title` and `hint` say what to change; `timeout` is usually a cloud firewall.
  - Only these fields of the probe's answer are kept, an unknown `error` becomes `failed`, and the probe's own error code is kept only when it is a plain code (`[a-z_]`, else `probe_error`). `Retry-After` is read as a number of seconds from 1 to 3600.
  - The probe URL is called like a webhook: private addresses only as for webhooks ([Outbound requests](../../self-hosting/security.md#outbound-requests-ssrf)), 20 seconds, at most 4 KB, and only a `307` or `308` to the same URL with or without a trailing slash is followed.
  - Errors: `409 reach_probe_off`, `422 reach_probe_local` (a local or private address), `422 invalid_site_address`, `429 reach_probe_rate_limited`, `502 reach_probe_unavailable`, `502 reach_probe_refused`.
- **PUT `/v1/instance/site-address/reach-probe`**: the probe URL.

  ```json
  { "url": "https://separe.dev/api/reach/", "currentPassword": "…" }
  ```

  ```text
  → { changed, from, to, reachProbe, siteAddress }
  ```

  - `url`: an `https` URL without credentials or a fragment (`http` only where `SEPARE_ALLOW_PRIVATE_NETWORK` allows private addresses: local probes), `"default"` (or `null`) for the default, `""` or `"off"` to turn Check from outside off. The default is not stored, so a later default applies.
  - Agents call it with `call_api` and `confirm: true`.
  - Audited as `instance.reach_probe_changed`. Errors: `422 invalid_reach_probe`.
- **The previous address** answers `301` (GET, HEAD) or `308` (other methods) to the same path on the new address until `previous.until`. `/healthz` is never redirected.
- **GET and PATCH `/v1/instance/setup`**:

  ```text
  {
    active, startedAt, completedAt,
    steps: [{ id: "site", status: "todo" | "done" | "skipped", summary }],
    checklist
  }
  ```

  - The wizard asks for the setup token, the account and the site address. `site` is its one server step: `done` after a change, `skipped` when the current address is kept.
  - `checklist` is what is left, computed from the server's state on every read:

    ```text
    {
      items: [{ id, title, description, done, detail, href, docs, tools }],
      done, total, complete, dismissed, dismissedAt
    }
    ```

  - Items: `site_address`, `email`, `project` (the first one), `backups` (a server backup schedule). `tools` names the MCP tools for the item. Items are never marked by hand.
  - The Studio shows the checklist to instance admins on the organization dashboard.
  - `PATCH` takes any of these:

    ```json
    { "steps": { "site": "skipped" }, "completed": true, "dismissed": true }
    ```

  - `dismissed` hides the checklist card for the person who asks (`400 bad_request` for a token or an agent). A step other than `site` is `400 bad_request`.

- **GET `/internal/tls/ask`**: Caddy's on-demand TLS asks before it gets a certificate.
  - `200` for the site address, the previous one during its redirect period, a host during a change, the media hosts, the server's own addresses (`SEPARE_IP_CERTIFICATE`, `SEPARE_SERVER_IPS`) and `<projectId>.<base domain>` of an existing project (never an arbitrary label). Else `404`.
  - Requests with proxy headers (`X-Forwarded-For`, `Forwarded`, `X-Forwarded-Host`, `X-Real-IP`) or from a public address get a plain `404 not_found`.
  - The Caddyfile answers `/internal/*` from the internet with `404` too.
- **GET `/.well-known/separe-check/:token`**: answered on any host, before authentication. The token as `text/plain` while it is valid (10 minutes), else `404`.
- `401` without a session. `403 forbidden` for users who are not instance admins, and for API tokens.

### Reachability probe

`POST /v1/reach-probe` makes this server a probe for other servers' Check from outside. It answers only while this server is a probe ([Site address: be a probe for other servers](../../self-hosting/site-address.md#be-a-probe-for-other-servers)); otherwise it is `404 probe_not_served`. No credentials are read or needed.

Request:

```bash
curl -X POST https://cms.example.org/v1/reach-probe \
  -H 'content-type: application/json' \
  -d '{"host":"cms.example.com","token":"Q2xd9aT0bW4kLm1n"}'
```

Response:

```json
{
  "results": [
    { "family": 4, "status": 200, "tokenMatched": true, "error": null, "ms": 41 },
    { "family": 6, "status": null, "tokenMatched": false, "error": "no_address", "ms": 3 }
  ]
}
```

- `host`: a DNS name or an IP literal (IPv6 in brackets), never a URL, port or path. Local and reserved names are refused.
- `token`: 8 to 64 letters, digits, `-` or `_`.
- The body is exactly these two fields, JSON only, at most 1 KB.
- The probe resolves the host once per family (at most 3 seconds) and refuses private and reserved addresses (`not_public`).
- It fetches only `http://<host>/.well-known/separe-check/<token>` on port 80 of the address it checked. It follows one redirect, only to the same path over HTTPS on the same host.
- Limits: 5 seconds per family with the lookup, and the body is read up to 128 bytes.
- Without an IPv6 route of its own, IPv6 is `probe_no_ipv6`. An address checked 20 times in 10 minutes is `rate_limited`.
- The answer never has the body, a header or an address. `Cache-Control: no-store`. Nothing is logged or stored. Rules in full: [Security: Reachability probe](../../self-hosting/security.md#reachability-probe).
- Errors (`{ error: { code, message } }`): `400 bad_request`, `invalid_json` or `no_client_address`, `405 method_not_allowed`, `413 too_large`, `415 unsupported_media_type`, `422 invalid_host` or `invalid_token`, `429 rate_limited` (10 checks per client network in 10 minutes, with `Retry-After`), `503 probe_busy` (16 at once, or the rate-limit table is full; not charged).

## Search engines

What search engines may index on this server. Instance admins only. MCP: `get_settings` and `update_settings` with `scope: "instance"` and `section: "searchEngines"`. Guide: [Security: Search engines](../../self-hosting/security.md#search-engines).

| Method | Path | Description |
|---|---|---|
| GET | `/v1/instance/search-engines` | `{ settings: { hideMedia }, default, source, paths, robotsTxt }`. |
| PATCH | `/v1/instance/search-engines` | `{ hideMedia?, dryRun? }`. |
| GET, HEAD | `/robots.txt` | Public, on every host. The same in both modes. |

- **`paths`**: what each kind of path answers, `{ prefixes, header, crawlable }` for `administration` (always `noindex, nofollow`, not crawlable), `media` (images, thumbnails and share cards: no header, or `noindex` with `hideMedia`) and `files` (always `noindex`, crawlable).
- **`hideMedia`** (default `false`): images, thumbnails and share cards get `X-Robots-Tag: noindex`. They stay crawlable, so link previews keep their images.
- **`/robots.txt`** disallows the route groups of the administration and allows the public paths:

  ```text
  User-agent: *
  Disallow: /files/private/
  Allow: /images/
  Allow: /thumbs/
  Allow: /files/
  Allow: /plugins/
  Disallow: /p/
  Disallow: /mcp
  Disallow: /oauth/
  Disallow: /.well-known/
  Disallow: /admin
  Disallow: /v1/
  ```

- A route with its own `X-Robots-Tag` keeps it: preview links (`noindex, nofollow, noarchive`) and calendar feeds (`noindex`). The server adds what is missing, so a header never has fewer directives.
- A change is recorded as `instance.search_engines_updated`. `dryRun` answers the result without storing it.
- Errors: `422 invalid_search_engine_settings` with `details.field` and a hint; `401` and `403` for anyone but an instance admin.

## Firewall

See [Firewall and bot protection](../../self-hosting/firewall.md). Project routes need `firewall:write` to change and `firewall:write` or `analytics:read` to read; the instance routes need an instance admin session.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/projects/:projectId/firewall` | S, T | read | The firewall settings, status and catalog. |
| PATCH | `/v1/projects/:projectId/firewall` | S, T | `firewall:write` | `{ mode?, presets?, rules?, autoBan?, dryRun? }`. |
| POST | `/v1/projects/:projectId/firewall/test` | S, T | read | Explain the decision for a test request. |
| GET | `/v1/projects/:projectId/firewall/events` | S, T | read, unscoped | Recent firewall events and counters. A role or token limited to some datasets or types gets `403 forbidden`. |
| GET | `/v1/projects/:projectId/firewall/bans` | S, T | read | `{ bans: [{ ip, reason, auto, createdAt, until }] }` |
| POST | `/v1/projects/:projectId/firewall/bans` | S, T | `firewall:write` | `{ ip, seconds?, reason? }` → `201 { ban }`. |
| DELETE | `/v1/projects/:projectId/firewall/bans?ip=` | S, T | `firewall:write` | `{ ok, removed }`. Without `ip`: `400 bad_request`. |
| GET | `/v1/projects/:projectId/firewall/snapshot` | T | any token of the project with `content:read` (or read) | Website rules for [`withSepareFirewall`](../sdk/frameworks.md#withseparefirewall). |
| POST | `/v1/projects/:projectId/firewall/report` | T | project token with `content:read` (instance tokens get `403 forbidden`) | `{ counters, from?, to? }` (≤ 500 entries) → `{ ok, accepted }`. |
| GET, PATCH | `/v1/instance/firewall` | S | instance admin | Instance firewall (all requests). |
| POST | `/v1/instance/firewall/test` | S | instance admin | As the project test, without the website layer. |
| GET | `/v1/instance/firewall/events`, `/v1/instance/firewall/bans` | S | instance admin | |
| POST, DELETE | `/v1/instance/firewall/bans` | S | instance admin | |
| GET | `/v1/instance/firewall/lists` | S | instance admin | The curated user-agent lists in use. |
| POST | `/v1/instance/firewall/lists` | S | instance admin | Update the curated lists without a release ([guide](../../self-hosting/firewall.md#curated-list-updates)). |
| GET | `/v1/instance/firewall/lists/sources` | S | instance admin | Public list sources ([guide](../../self-hosting/firewall.md#public-list-sources)). |
| PUT | `/v1/instance/firewall/lists/sources` | S | instance admin | `{ sources: ["ai-robots-txt", "crawler-user-agents"] }` (`[]` for none, the default) → the same shape as GET. |
| POST | `/v1/instance/firewall/lists/check` | S | instance admin | Check the selected list sources (dry run). |
| POST | `/v1/instance/firewall/lists/apply` | S | instance admin | `{ checkId }` applies exactly what that check showed; `{}` checks and applies in one go. |
| GET | `/v1/instance/firewall/lists/history` | S | instance admin | The activity log of the lists, newest first. |

- **POST `/v1/projects/:projectId/firewall/bans`**: `seconds` is 30 to 2,592,000 (30 days), default 3600. `reason` is at most 200 characters. IPv6 bans cover the /64. `400 invalid_firewall_ban`.
- **POST `/v1/projects/:projectId/firewall/report`**: `counters` is `[{ ruleId, action: "block" | "rate_limit" | "log", count, monitor? }]`. `400 invalid_firewall_report`.
- **GET `/v1/projects/:projectId/firewall`**:

  ```text
  {
    firewall: { mode, presets, rules, autoBan, updatedAt?, updatedBy? },
    status: { mode, enforcing, bans, shared: { backend } },
    catalog: {
      presets,
      lists: { version, source, builtinVersion, updatedAt?, replaced, urlConfigured, names },
      routeGroups, principals, geoip, layers
    },
    canWrite
  }
  ```
- **POST `/v1/projects/:projectId/firewall/test`**: nothing is counted. `settings` tests unsaved changes.

  ```text
  { ip?, userAgent?, path?, method?, principal?, tokenId?, country?, headers?, layer?, settings? }
  → { request, outcome, scopes: [{ scope, mode, enforced, decision, logs, rateLimits, trace }] }
  ```
- **GET `/v1/projects/:projectId/firewall/events`**: query `?limit` (default 100, at most 300), `?action` and `?since=<event id>`. Events are kept in memory, the last 300 per scope.

  ```text
  {
    events: [{
      id, at, layer, action, ruleId, reason, monitor, ip, method, path, userAgent, country?, count?
    }],
    counters: { <ruleId>: { block, rate_limit, log, allow, "monitor:block", "site:block", …, lastAt } }
  }
  ```
- **POST `/v1/instance/firewall/lists/check`**: a dry run. Nothing changes. Audited as `firewall.lists.check`.
  - It downloads the selected sources (and `SEPARE_FIREWALL_LISTS_URL`) through the outbound guard, normalizes them and runs the safety check.
  - The answer:

    ```text
    {
      id, checkedAt, expiresAt, upToDate, selected, normalizerVersion,
      sources: [{
        id, title, status: "ok" | "error",
        version: { url, etag?, sha256, bytes, fetchedAt },
        total?, entries?, merged,
        skipped: { <reason>: <n> },
        error?, kept?
      }],
      custom?,
      counts: { <list>: { added, removed } },
      diff: { <list>: { added: [{ pattern, source, category?, token? }], removed: [...] } },
      skipped: [{ source, name, reason, detail? }],
      skippedTotal, skipReasons
    }
    ```

  - `token` is the ai.robots.txt token of a product-token entry.
  - `skipped` holds the first 300.
- **PATCH `/v1/projects/:projectId/firewall`**: `mode`, `presets` and `rules` replace, `autoBan` merges.
  - `dryRun` validates and returns the result without saving.
  - Errors: `400 invalid_firewall_settings` (`details.errors[]` with paths), `400 firewall_geoip_unavailable`, `400 firewall_self_lockout` (`details.problems[]`).
  - This is the one write of a project's firewall: `PATCH /v1/projects/:id` refuses `settings.firewall` (`400 bad_request`, the hint names this route).
- **GET `/v1/projects/:projectId/firewall/snapshot`**: `{ version, generatedAt, mode, listsVersion, rules, report: { path, intervalSeconds } }`, with presets expanded and user-agent lists inlined.
  - It sends an `ETag`. `If-None-Match` answers `304`.
  - Anonymous callers get `401`.
- **GET, PATCH `/v1/instance/firewall`**: the same shapes as the project firewall.
  - Presets include `protect-sign-in` and `secret-file-probes`. Rules are `cms` only.
  - A `block` rule may carry `ban: { hits, windowSeconds, banSeconds }` (project rules too): it bans an anonymous address after that many blocked requests ([Firewall: Rules](../../self-hosting/firewall.md#rules)).
  - `status.shared` adds the sync statistics of the shared backend: `backend`, `intervalMs`, `syncs`, `skipped`, `errors`, `lastSyncAt` and `lastSyncMs`.
- **GET `/v1/instance/firewall/lists`**: the lists with `added`, `sources`, `sourceEntries` and `categories`.

  ```text
  {
    lists: {
      version, source: "builtin" | "file" | "url" | "api", builtinVersion, url?, updatedAt?, updatedBy?,
      replaced, urlConfigured,
      names: { <list>: <entries> },
      added: { <list>: <entries from public sources> },
      sources: { selected, appliedAt?, appliedBy? }
    }
  }
  ```

  - `?entries=1` adds `lists.lists` with every entry.
  - It also adds `lists.sourceEntries` (the entries from public sources, with `source` and `category`) and `lists.categories` (`{ <list>: { <entry>: <category> } }` for every active entry, built-in ones included).
  - The lists: `ai-training`, `ai-search`, `ai-assistants`, `scrapers` and `tools`.
- **POST `/v1/instance/firewall/lists`**: Audited as `firewall.lists.update`. The body is one of:
  - `{ document }`: a lists document;
  - `{ reset: true }`: back to the built-in lists;
  - `{}`: download `SEPARE_FIREWALL_LISTS_URL`.

  It also takes `dryRun?` and `force?`. The answer is `{ changed, dryRun?, lists, previous?, diff: { <list>: { added, removed } }, note? }`.

  Errors: `400 invalid_firewall_lists` (`details.errors[]`), `409 firewall_lists_outdated`, `400 firewall_lists_url_missing` and `502 firewall_lists_fetch_failed`.
- **GET `/v1/instance/firewall/lists/sources`**: The source ids are `ai-robots-txt` and `crawler-user-agents`.

  ```text
  {
    sources: [{
      id, title, description, url, homepage, licence, licenceUrl, attribution, lists, maxBytes, enabled
    }],
    selected,
    custom: { configured, url? },
    lastCheck,
    applied: { appliedAt, appliedBy?, checkId, selected, versions, added: { <list>: <n> } } | null,
    pending: { checkId, checkedAt, expiresAt, counts } | null,
    lists
  }
  ```
- **PUT `/v1/instance/firewall/lists/sources`**: the lists change only when a check is applied. A pending check is dropped. Invalid sources: `400 invalid_firewall_list_sources`. Audited as `firewall.lists.sources`.
- **POST `/v1/instance/firewall/lists/apply`**: answers `{ changed, upToDate?, checkId, lists, previous?, counts, note? }`. Audited as `firewall.lists.apply`.
  - `409 firewall_lists_check_expired` when the check is older than an hour, not the latest, already applied, or the lists changed since.
  - To undo, send `POST /v1/instance/firewall/lists { "reset": true }`, audited as `firewall.lists.reset`.
- **GET `/v1/instance/firewall/lists/history`**: `{ entries: [{ id, at, action, actor: { kind, id, label }, details }] }` for `firewall.lists.check`, `.apply`, `.reset`, `.sources` and `.update`. `?limit=`: default 20, max 100.

Blocked requests get `403 firewall_blocked` (`details.ruleId`), banned ones `403 firewall_banned` with `Retry-After`, rate-limited ones `429 firewall_rate_limited` with `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`.

## Security log

The events behind **Server admin › Live traffic** (its **Sign-ins** and **Traffic** tabs) ([Sign-ins and live traffic](../../self-hosting/security.md#sign-ins-and-live-traffic)). Every route needs an instance admin session; other callers get `401` or `403`. The traffic, block and ban routes belong to the firewall module (`404 module_disabled` while it is off).

| Method | Path | Description |
|---|---|---|
| GET, PATCH | `/v1/instance/security/settings` | Retention, reverse DNS, traffic recording, the alert on failed sign-ins. |
| GET | `/v1/instance/security/sign-ins` | A page of sign-in events. |
| GET | `/v1/instance/security/sign-ins/summary` | Totals, timeline, top values. |
| GET | `/v1/instance/security/sign-ins/facets` | The values of one dimension (`?dim=`). |
| GET | `/v1/instance/security/sign-ins/export` | `?format=csv`, `ndjson` or `json`. |
| GET | `/v1/instance/security/sign-ins/live` | Server-Sent Events. |
| GET | `/v1/instance/security/events/:id` | One event. |
| GET | `/v1/instance/security/clients/:ip` | One client address or range. |
| GET | `/v1/instance/security/clients/:ip/rdap` | Who holds the network (RDAP). |
| GET | `/v1/instance/firewall/traffic` | A page of security traffic. |
| GET | `/v1/instance/firewall/traffic/summary`, `/facets`, `/export`, `/live` | As for sign-ins. |
| POST | `/v1/instance/firewall/block` | Ban or block a client. |
| POST | `/v1/instance/firewall/unblock` | Lift a ban or a block. |
| POST | `/v1/instance/firewall/allow` | Add a client to the allowed-clients rule. |
| GET | `/v1/instance/firewall/bans/all` | Every ban of every scope. |

**Filters.** The lists, summaries, facets, exports and live streams take the same parameters:

- `range` (`1h`, `24h`, `7d`, `30d`, `90d`, …) or `from` and `to`; `tz` for the chart's days.
- Dimensions, comma-separated, each also as `not.<dim>`: `kind`, `hit`, `result`, `method`, `factor`, `action`, `user`, `account`, `ip`, `country`, `uaClass`, `userAgent`, `status`, `httpMethod`, `path`, `rule`, `scope`. `q` searches the account, address, path and user agent.
- `ip` takes an address (`203.0.113.7`), a range (`203.0.113.0/24`, `2001:db8::/48`) or a prefix (`203.0.113.*`).
- An unknown dimension or a bad value: `400 bad_request` with a hint.

**Paging.** `page`, `pageSize` (default 50, at most 200), `order` (`desc`, the default, or `asc`). `hostNames=false` skips reverse DNS.

**GET `/v1/instance/security/sign-ins`** answers:

```text
{
  events: [{
    id, time, lastTime, count, kind, action, hit, result, method, factor,
    userId, userName?, account, ip, network, hostName, country, userAgent, uaClass,
    ua: { browser, version, os, device, class, bot, label },
    httpMethod, path, status, rule, scope, requestId, sessionId, details,
    label, sentence
  }],
  page, pageSize, total, pages, sort, order, filters, range
}
```

- `kind`: `sign_in`, `firewall`, `probe`, `denied`, `ban`. Sign-ins list `sign_in`; traffic lists the other four.
- `hit`: `person`, `bot`, `agent`, `warning`, `blocked`.
- `result` (sign-ins): `success`, `password`, `unknown_account`, `account_disabled`, `account_inactive`, `two_factor`, `locked`, `rate_limited`, `link_expired`, `link_used`, `link_invalid`, `other_browser`, `address_not_allowed`.
- `count` and `lastTime`: repeats from one client within a minute fold into one event.
- `details`: `remember`, `newDevice`, `newCountry` on sign-ins; `ms`, `bytes`, `group`, `dataset`, `query`, `referer`, `origin`, `reason` on traffic.

**GET `…/summary`** answers `{ range, filters, totals, timeline: [{ time, <series>: n }], top: { ips, countries, accounts | paths, rules, userAgents, … } }`. Sign-in series: `signIns`, `failures` (every other failed result), `lockouts`, `unknownAccounts`; traffic series: the five `hit` values.

**GET `/v1/instance/firewall/traffic?all=true`** lists every request of the analytics request log instead (the analytics module must be on, `503 analytics_unavailable` when it is not recording). Dimensions the request log does not keep are listed in `ignoredFilters`.

**Live streams** (`…/live`) send `welcome`, then `event` for a new event and `update` when a folded event repeats, and `ping` as a heartbeat. At most a few streams per user (`429 too_many_connections`); a stream closes when the caller stops being an instance admin.

**GET `/v1/instance/security/clients/:ip`** (`?account=` adds that account's other addresses):

```text
{
  client: {
    ip, network, hostName, reverseDns, country, city, region, asn,
    counts: { lastHour, last24h, failed24h, failedLastHour, signIns24h, total, byKind },
    firstSeen, lastSeen, network24h: { last24h, failed24h, accounts },
    accounts, accountsTotal, account?: { address, ips, ipsTotal },
    userAgents, lastDecision, firewall: { bans, rules, key, instanceMode }, retentionDays
  }
}
```

A value that is not an address or range: `400 invalid_client_address`.

**GET `/v1/instance/security/clients/:ip/rdap`** asks `https://rdap.org` who holds the network, only when called, and caches the answer for a day: `{ ip, rdap: { network, name, handle, country, owner, abuse, range, registry, source, cached } }`. `404 rdap_not_found` for private and documentation ranges; `502 rdap_unavailable` when the registry does not answer.

**POST `/v1/instance/firewall/block`**:

```json
{ "target": "203.0.113.66", "scope": "instance", "duration": "24h", "reason": "Password spraying", "mode": "enforce", "dryRun": true }
```

- `target`: an address or a range. An IPv6 address bans its /64. A bad target: `400 invalid_block_target`.
- `scope`: `instance` (the default) or a project id (`404 project_not_found`).
- `duration`: `1h`, `24h` (the default), `7d` or `permanent`. A timed block is a ban; `permanent` adds the target to the scope's `blocked-clients` rule. Other values: `400 invalid_block`.
- `mode`: turns the scope's firewall to `enforce` or `monitor` when it is off or monitoring. Without it the mode stays, and the answer's `effective: false` and `warning` say that nothing is refused yet.
- `dryRun: true` changes nothing and answers `200`; a real block answers `201`. Both carry `{ dryRun, plan, preview: { since, securityEvents, requests, … }, mode, effective, warning? }`: what the block would have matched in the last 24 hours.
- A block that would lock out the caller is refused, as any firewall change ([Safety](../../self-hosting/firewall.md#safety)).
- Recorded in Activity: `firewall.ban` for a ban, `firewall.update` for the rule or a mode change.

**POST `/v1/instance/firewall/unblock`** takes `{ target, scope?, dryRun? }` and lifts the ban and removes the target from the `blocked-clients` rule. Nothing to lift: `404 block_not_found`. **POST `/v1/instance/firewall/allow`** takes `{ target, scope?, reason?, dryRun? }` and adds the target to the `allowed-clients` rule, which skips bans and the other rules; it lifts the target's ban too.

**GET `/v1/instance/firewall/bans/all`** answers `{ bans: [{ scope, target, reason, auto, since, until, hits }] }`, newest first.

**PATCH `/v1/instance/security/settings`** takes any of these, and `dryRun`:

- `retentionDays`: 1 to 90 (default 7).
- `reverseDns`, `traffic`: `true` or `false` (default `true`).
- `alerts`: the [alert on failed sign-ins](../../self-hosting/security.md#alert-on-failed-sign-ins), `true` or `false` (default `true`).
- `alertServerFailures`: 5 to 10000 failures on the whole server (default 30).
- `alertAccountFailures`: 3 to 1000 failures against one account (default 15).
- `alertMinutes`: 5 to 60, how long the failures are counted (default 10).

`null` puts a value back to its default. Invalid values: `400 invalid_security_settings`. Recorded in Activity as `instance.security_log_updated`. An alert is recorded as `security.sign_in_alert`, and as `organization.sign_in_alert` in each organization of the account.

The sign-ins of one organization's members are at [`GET /v1/organizations/:oid/sign-ins`](organizations.md#sign-ins-of-members).

An event id that is gone (older than the retention): `404 security_event_not_found`.
