---
updated: 2026-12-24
---

# CLI: datasets, backups and the database

The commands that copy, back up and migrate the data of a project, and look after the server's database: datasets, snapshots and server backups, content migrations, and the database's status and maintenance.

How to run the CLI, the options every command takes, the targets and the overview of every command are on the [CLI reference](../cli.md).

**On this page**

- [JSON results](#json-results)
- [Where they run](#where-they-run)
- [dataset](#dataset)
- [backup](#backup)
- [migration](#migration)
- [database](#database)

## JSON results

With `--json`, the commands that write a file or remove something print what they did:

- **`dataset export`**: `{ file, bytes }`. On this machine's data also `datasets` (`{ name, documents, drafts }` each) and the numbers `assets` and `missingAssets`. With `--put`, `uploaded: true` instead of `file`.
- **`backup show --out`**: `{ id, file, bytes }`.
- **`backup delete`**: `{ deleted: { id, target } }`. `target` is there when the command names one.
- **`backup targets remove`**: `{ removed: { name } }`.
- **`backup schedule remove`**: `{ removed: { id } }`.

The other subcommands print the server's answer. Errors: [Output for scripts and agents](../cli.md#output-for-scripts-and-agents).

## Where they run

`dataset`, `backup` and `migration` work in two ways:

- **Over HTTP**, with `--url`, `--project` and `--token`: the same routes the Studio uses, on a running server ([HTTP API: backups and data ops](../http-api/datasets.md#backups-and-data-ops)). The client CLI (`separe`, the `separe` package) runs these:
  - `separe dataset list|export|import|promote`
  - `separe backup create|list|show|delete|restore|prune|send`
  - `separe migration rename-field`
  - Over HTTP a token meets the [agent boundaries](../permissions.md#agent-boundaries): `backup delete`, `backup prune` and `backup restore` (except `--dry-run`) answer `studio_only`, and `dataset promote` waits for a person's approval in the project's Inbox.
- **On this machine's data directory**, without `--url`, as the instance admin. Only where the server is installed (`separe-server`). These run only there:
  - `separe backup targets`, `separe backup schedule` and `separe backup server`
  - `separe migration run` (with or without `--url`: it loads the migration module with the server's engine)
  - `separe migration import-acf` (no server needed, but the engine)

The client CLI refuses the server-only parts with `server_only` and names the command to run instead ([The separe command](../cli.md#the-separe-command)).

**The server and the project come from the flags only.** These commands never take the server from `separe.config.*` or `SEPARE_URL`, so a server's own environment cannot send a maintenance command to another server. The token comes from `--token`, `SEPARE_TOKEN` or the stored login. Without `--url`, they work on this machine's data; `--project` can be left out when the data directory has one project.

Commands that write content on this machine's data (`backup restore`, `dataset import`, `dataset promote`, `migration run`, `migration rename-field`) work while a server runs on the same database ([Remote and local targets](../cli.md#remote-and-local-targets)).

## dataset

Lists, exports, imports and promotes datasets. Guide: [Backups and migration](../../self-hosting/backups-and-migration.md).

```bash
npx separe-server dataset list --project $PROJECT
npx separe-server dataset export production --project $PROJECT --out production.tar.gz
# A selection of documents, with the documents they reference
npx separe-server dataset export production --project $PROJECT --ids post-1,post-2 --references direct \
  --out posts.tar.gz
# The plan: create, update, unchanged, skip, error
npx separe-server dataset import posts.tar.gz --project $OTHER --dataset production --dry-run
npx separe-server dataset import site.tar.gz --project $PROJECT --dataset production \
  --source-dataset production --schema --settings --as archive
npx separe-server dataset promote --project $PROJECT --from staging --to production --dry-run
# The same over HTTP, from a website
npx separe dataset export production --url https://cms.example.com --project $PROJECT --token $ADMIN_TOKEN \
  --out production.tar.gz
```

Subcommands:

- **`list`**: the project's datasets and their visibility.
- **`export [<dataset>]`**: writes a `.tar.gz` of one dataset (the argument or `--dataset`), or of the project.
  - A project export holds the settings, custom roles and the datasets in `--datasets a,b`, or all.
  - `--no-assets`, `--no-drafts`, `--types a,b`.
  - `--with-comments`: also the comments of the exported documents, with their attachments and reactions (private; off by default; needs Comments) ([Export with comments](../../self-hosting/backups-and-migration.md#export-with-comments)).
  - A selection of one dataset: `--ids a,b` (document ids and asset ids), `--query '<GROQ-lite>'` (every `_id` in its result) and `--references direct` (the documents they reference). It holds only the media its documents use. Over HTTP, it is sent as `POST …/export` ([Export a selection](../../self-hosting/backups-and-migration.md#export-a-selection)).
  - The file is created with mode `0600`: an export holds drafts, private types and form entries. `backup show --out` writes its file the same way.
  - `--out <file>`, or `--put <presigned URL>`. A folder (`--out backups/`) gets the default file name, `separe-<dataset>-<date>.tar.gz`. A failed `PUT` stops with `upload_failed`.
- **`import <file>`**: imports a Separe or Sanity export (`.tar.gz`) or NDJSON into one dataset, through the write pipeline, with a plan per item ([Import an archive](../../self-hosting/backups-and-migration.md#import-an-archive)). It prints one line per item and exits `1` when an item fails.
  - `--dataset <name>`: where the documents go (default: the project's default dataset). `--source-dataset <name>`: the dataset of a project archive.
  - `--conflict skip` (the default), `overwrite` (a safety snapshot first; asks first, or takes `--yes`, [Confirmations](../cli.md#confirmations)) or `newIds`.
  - `--as draft` (the default), `published` or `archive` (each version as the archive has it).
  - `--schema` and `--settings` also apply the archive's schema, and its settings and custom roles (admin).
  - `--no-comments` leaves an archive's comments out (an admin's import puts them back by default). `--allow-remote-assets` downloads a Sanity export's assets referenced by URL.
  - `--dry-run`: the plan only.
  - **A Notion export** (`.zip`, Markdown & CSV) is detected from the file ([Notion exports](#notion-exports)).
- **`promote`**: copies one dataset to another and takes a safety snapshot of the target dataset.
  - `--from <dataset> --to <dataset>`.
  - `--mode published` (the default) or `all`.
  - `--delete-missing` (asks first, or `--yes`), `--ids a,b`, `--dry-run`.
  - The managed redirects go along, merged with the target's, except with `--ids`. `--no-redirects` leaves them behind.
  - The summary prints the redirects created, updated and in conflict, and the drafts left behind.
  - Imports, promotions and restores make the image sizes in the background.

Permissions over HTTP: the token is an admin token of the project. Exporting one dataset (or a selection) needs only `content:read` on it. An import needs `content:write`, and `admin` with `--schema` or `--settings`.

![separe-server dataset export: the datasets, documents, drafts and asset files exported and the archive written](../../images/cli-dataset-export.webp)

### Notion exports

`dataset import` detects a Notion export (a `.zip`, **Markdown & CSV** with subpages) from the file. Guide: [Migrating from Notion](../../guides/migrating/notion.md#import-an-export).

```text
separe dataset import Export-7f3a.zip --project <id> --dataset handbook [--dry-run]
       [--page-type <type>] [--as published] [--conflict overwrite] [--columns <JSON | @file.json>] [--json]
```

- **`--dry-run`**: prints the mapping report and writes nothing. Run it first.
- **`--page-type <type>`**: the type of the pages. Default `notionPage`.
- **`--as published`**: publishes what is imported. Default `draft`: drafts.
- **`--columns`**: sets the kind of a column: `{"Tasks": {"Owner": "person", "Score": "formula"}}`.
- **`--conflict overwrite`**: replaces pages that changed in Notion and were edited in Separe since the last import. Default `skip`: they are skipped as conflicts.
- **`--dataset`**: defaults to the project's default dataset, also with `--url` (it then reads the project, which needs `content:read`).
- The archive flags (`--schema`, `--settings`, `--source-dataset`, `--allow-remote-assets`) are refused for a Notion export, and so are `--conflict newIds` and `--as archive`.
- Importing the same export again changes nothing. Edits made in Separe stay.

## backup

Snapshots of a project, their targets and schedules, and backups of the whole server.

```bash
npx separe-server backup create --project $PROJECT --label "before redesign" [--target offsite]
npx separe-server backup list --project $PROJECT [--target offsite --rescan]
# What a snapshot holds; how it differs from the live content; the archive itself
npx separe-server backup show <id> --project $PROJECT
npx separe-server backup show <id> --project $PROJECT --against live
npx separe-server backup show <id> --project $PROJECT --out snapshot.tar.gz
# Preview, then restore (a safety snapshot is taken first)
npx separe-server backup restore <id> --project $PROJECT --dry-run
npx separe-server backup restore <id> --project $PROJECT --datasets production --yes
# A new project from it, also from a snapshot of a deleted project
npx separe-server backup restore <id> --project $PROJECT --new-project --dry-run
npx separe-server backup delete <id> --project $PROJECT --yes
npx separe-server backup prune --project $PROJECT --target offsite --keep-last 7 --keep-weekly 4 --yes

# Send a snapshot to another Separe server and restore it there
npx separe-server backup send --project $PROJECT --target production-server --datasets production --dry-run

# Over HTTP, from a website
npx separe backup create --url https://cms.example.com --project $PROJECT --token $ADMIN_TOKEN --label "before redesign"

# Backup targets and schedules (on the server)
npx separe-server backup targets list --project $PROJECT
npx separe-server backup targets add --project $PROJECT --name offsite --kind s3 \
  --config '{"bucket":"acme-backups","region":"eu-central-1","accessKeyId":"AKIA…","secretAccessKey":"env:AWS_SECRET_ACCESS_KEY"}' \
  --encrypt
npx separe-server backup targets test offsite --project $PROJECT
npx separe-server backup targets remove offsite --project $PROJECT
npx separe-server backup schedule list --project $PROJECT
npx separe-server backup schedule add --project $PROJECT --name nightly --cron "0 3 * * *" --target offsite \
  --keep-daily 14
npx separe-server backup schedule run <id> --project $PROJECT
npx separe-server backup schedule remove <id> --project $PROJECT
```

**Snapshots**: `create`, `list`, `show`, `delete`, `restore` and `prune` work on the `local` target, or on `--target <name>`.

- `create` takes `--label` and `--datasets`.
- `list` takes `--rescan`.
- `show <id>`: what the snapshot holds: its datasets, documents and assets.
  - `--against live|<id>`: how it differs from the live content or from another snapshot: schema changes, and per dataset the documents added, changed, removed and unchanged.
  - `--out <file>`: writes the snapshot's archive (mode `0600`). A folder gets `snapshot-<id>.tar.gz`.
- `restore` takes `--datasets`, `--ids`, `--no-schema`, `--settings` and `--no-redirects` (leave the datasets' redirects as they are; by default a restore of whole datasets puts back the snapshot's). `--dry-run` previews it.
- `restore <id> --new-project` makes a new project from the snapshot, in the organization of the project it comes from ([A new project from a snapshot](../../guides/organization-backups.md#a-new-project-from-a-snapshot)). Server CLI only.
  - `--project <id>` can be a deleted project, also one deleted for good. `list --project <id>` lists its snapshots.
  - `--name` (default: the project's name with "(restored)"), `--organization <id or slug>` when nothing on the server names it, `--target`, `--dry-run`, `--json`.
  - It takes no `--datasets`, `--ids` or `--settings`: the new project gets the whole snapshot.
- `prune` takes `--keep-last`, `--keep-hourly`, `--keep-daily`, `--keep-weekly` and `--keep-monthly`, whole numbers of at least 0.

`delete`, `prune` and `restore` need a [confirmation](../cli.md#confirmations). Only `restore` and `send` take `--dry-run`. `show <id>` and `list` say what a `delete` would remove.

**`send`**: sends a snapshot to another Separe server through a `separe` target, and restores it there.

- `--target`, `--datasets`.
- `--snapshot <id>`. The default is a new snapshot.
- `--no-schema`, `--no-settings`, `--dry-run`.

**`targets list|add|test|remove`**: remote backup targets. See [Backup targets](../backup-targets.md). Server CLI only; over HTTP the same is `/v1/projects/:projectId/targets` (`separe api GET targets`).

- `--name`.
- `--kind`: `local`, `s3`, `sftp`, `ftp`, `rclone` or `separe`. WebDAV, SMB, Azure and other services go through `rclone` ([recipes](../backup-targets.md#rclone-recipes)).
- `--config '<json>'` or `--config @target.json`. Secrets may be `env:NAME`, allowed by `SEPARE_TARGET_ENV_ALLOW`.
- `--encrypt`.

While the [organization's backup policy](../../guides/organization-backups.md) covers the project, `targets add` (except `--kind separe`), `targets remove`, `schedule add`, `schedule run` and `schedule remove` stop with `organization_backup_policy`. `create` without `--target` uses the policy's first target.

**`schedule list|add|run|remove`**: snapshot schedules. Server CLI only; over HTTP the same is `/v1/projects/:projectId/schedules` (`separe api GET schedules`).

- `--name`.
- `--cron`: `@every 6h`, a 5-field cron in UTC such as `"0 3 * * *"` (03:00), or a macro (`@daily` is 00:00 UTC).
- `--target`, `--datasets`, and retention flags as for `prune`.

### backup server

Backups of the whole server ([Server backups](../../self-hosting/server-backups.md)). In the Studio: Server admin › Services › Backups. Server CLI only.

```bash
npx separe-server backup server create
npx separe-server backup server list
npx separe-server backup server status
npx separe-server backup server verify [<id|file>] [--passphrase-file pass.txt]
npx separe-server backup server restore <id|file> --dry-run
npx separe-server backup server restore <id|file> --yes [--passphrase-file pass.txt]
```

- **`create`**: backs up now and waits. It works while the server runs. It prints the size, the original size, the time, the targets, the archive's file name and, on the Server disk target, its path (`path` with `--json`; in Docker `/data/backups/server/<file>`).
- **`list`**: the archives, newest first, after the Server disk folder. The table has the id, the file, the size and notes: `before upgrade`, `encrypted`, `no media`, and the result of the last check.
- **`status`**: the schedule, the last and next run, the targets and warnings.
- **`verify`**: without an argument it verifies the newest archive. An id reads the archive from its target. A path checks a file without a server or a database. Either way it checks every checksum and opens each database. Exit code `1` when damaged.
- **`restore`**: with the server stopped. It needs a [confirmation](../cli.md#confirmations); `--dry-run` previews it.
  - It checks the whole archive first, then moves the current files to `<data>/pre-restore-<time>/`.
  - The archive is a path, a file name in `SEPARE_BACKUP_DIR/server/`, or a backup id. `403 archive_unreadable` when the file cannot be read. In Docker, mount an archive from the host into the container ([Restore on a new server with Docker](../../self-hosting/server-backups.md#restore-on-a-new-server-with-docker)).
  - It records the restored archive's own run as finished, never as interrupted. An archive that no target of this server holds (one from another server) stays in the history only, marked as not on this server: `list`, `status` and `doctor` do not count it. An archive another target of this server holds stays listed, also when you restore it from a downloaded copy.
  - `409 server_running` while a server answers on the port. `--force` skips that check.
  - `restore_pending` while a [restore from the Studio](../../self-hosting/server-backups.md#restore-from-the-studio) waits for the next start.
  - `422 backup_too_new` for an archive from a newer Separe. An older one is migrated when the server starts.
  - When it fails half way, it puts the previous files back.
  - On a running server, use the Studio: **Restore…** on the archive backs up the current state and restarts the server.

The passphrase of an encrypted archive comes from `--passphrase-file <file>` or `SEPARE_BACKUP_PASSPHRASE`.

Advanced flag:

- **`create --upgrade`**: the backup before an upgrade. The databases only, marked **Before upgrade**, with a copy on this machine for the rollback (`file:`, or `localFile` with `--json`). The install script uses it.

## migration

Content migrations: `defineMigration()` modules, field renames and ACF imports. It is not [`database status`](#schema-migrations), which shows the schema migrations of the database.

```bash
npx separe-server migration run migrations/split-name.mjs --project $PROJECT --datasets production --dry-run
npx separe-server migration run migrations/split-name.mjs --url https://cms.example.com --project $PROJECT \
  --token $TOKEN
npx separe migration rename-field --project $PROJECT --type post --from body --to content --dry-run
npx separe-server migration import-acf acf-export.json --out schema.ts
```

- **`run <file>`**: runs a `defineMigration()` module ([Migrations as code](../../self-hosting/backups-and-migration.md#9-migrations-as-code)) through the normal write pipeline, after a snapshot. Server CLI only, also with `--url`.
  - It runs against `--datasets a,b`. The default is the project's default dataset, or `production` over HTTP.
  - `--dry-run` reports the mutations.
  - It freezes each dataset from the snapshot to the last batch, so nobody else writes to it meanwhile. With `--url`, the freeze is held over HTTP ([operation freeze](../http-api/datasets.md#operation-freeze)) and ended when the run finishes, fails or is interrupted (Ctrl+C, `SIGTERM`). The token needs `admin` for the freeze and the snapshot.
  - Exits `1` when a document fails.
  - `--json`: the run of one dataset is one object. With several datasets it is `{ datasets: [ … ] }`, one object per dataset, also when a later dataset fails.
- **`rename-field`**: `--type`, `--from`, `--to`, `--datasets`, `--no-schema` (leave the schema alone) and `--dry-run`. `--from` is a field name or a path (`seo.title`, `"steps[].title"`, `"sections[hero].title"`), and `--type` may be a reusable group ([Renaming a field](../../self-hosting/backups-and-migration.md#10-renaming-a-field)). It renames the field in the documents and the schema. Both CLIs run it.
- **`import-acf <export.json>`**: converts an ACF (WordPress Advanced Custom Fields) field group export to types ([Migrating from WordPress](../../guides/migrating/wordpress.md)). It needs no running server, but the server's engine ([why](../cli.md#the-engine-is-not-in-the-separe-package)):

  ```bash
  npx -p @separecms/server separe-server migration import-acf export.json --out schema.ts
  ```

  The output is `defineType` code by default, or JSON with a `.json` file or `--json`. `--out <file>` writes it to a file (default: standard output). It prints the mapping, and what was not imported.

## database

The server's databases: the schema migrations, the maintenance actions of Server admin › Database & storage › Maintenance ([Maintenance](../../self-hosting/database.md#maintenance)), and the full-text search index. Server CLI only.

It opens the database of `SEPARE_DATA_DIR` or `SEPARE_DATABASE_URL`, takes the same lock as the server, and records each run in the server's history and activity log. One action runs at a time per server: a running server's action, or another CLI's, makes this one stop with `maintenance_busy`.

```bash
npx separe-server database status [--project <id>] [--json]
npx separe-server database optimize [--database main|analytics] [--dry-run] [--json]
npx separe-server database check [--quick] [--database main|analytics] [--dry-run] [--json]
npx separe-server database vacuum [--incremental | --full] [--database main|analytics] [--dry-run] [--yes] [--json]
npx separe-server database reindex [--database main|analytics] [--dry-run] [--yes] [--json]
npx separe-server database rebuild-search [--project <id> [--dataset <name>]] [--json]
npx separe-server database unlock [--json]
```

- **`status`**: read-only; it never migrates. It prints three parts:
  - **The schema migrations**: applied, pending on the next start, and unknown to this version ([Schema migrations](#schema-migrations)).
  - **Maintenance**: every action of each database with what it locks, an estimate, whether it can run now, and its last run.
  - **The search index**: per project, the engine and its features (typos, words inside words; on Postgres without `pg_trgm` it says what is missing), and per dataset the state (`ready`, `building`, `indexing`, `stale`, `failed` or `not_built`), documents, rows and when it was built. `--project <id>` shows one project.
  - When the next start would migrate the database, or refuses it, `status` prints only the migrations: maintenance and the search index follow once the server has started on it.
- **`optimize`**: refreshes the planner statistics where needed. SQLite: also folds the write-ahead log into the file. Postgres: `ANALYZE`.
- **`check`**: the integrity check. SQLite: `integrity_check` and the foreign keys. Postgres: `amcheck`, or a scan of every table. `--quick` runs SQLite's `quick_check`.
- **`vacuum`**:
  - SQLite: rewrites the file without free pages. Heavy; it needs about twice the data free on disk, and refuses with `insufficient_disk_space` otherwise. `--incremental` returns free pages only.
  - Postgres: `VACUUM (ANALYZE)`, online. `--full` runs `VACUUM FULL`, which is heavy and takes each table offline while it is rewritten.
- **`reindex`**: rebuilds every database index, one table at a time. Heavy. On PostgreSQL 12 and later it runs `CONCURRENTLY`.
- **`rebuild-search`**: rebuilds the [full-text search](../../guides/search.md) index from the documents, and waits until it is done. Without flags, every dataset of every project; `--project` one project, and `--dataset` (with `--project`) one dataset. Searches keep working during the rebuild, and a running server uses the new index at once. Every write updates the index, so run it only after restoring a database by hand. Agents use the MCP tool `refresh_search_index`; scripts `POST /v1/projects/:pid/search/reindex` and `GET /v1/projects/:pid/search/status`.
- **`unlock`**: clears a stuck maintenance lock and "saving paused" (a process that hangs, a host that is gone). It refuses while the holder still runs on this host, or another host's lock has not expired. Recorded as `database.maintenance_unlocked` ([A stuck lock](../../self-hosting/database.md#a-stuck-lock-or-saving-paused)).

Options:

- `--database`: `main` (default) is `separe.db` or the Postgres schema. `analytics` is `analytics.db`, or the schema of the analytics in Postgres.
- `--dry-run`: the estimate and what stands in the way. Exits `1` when the action cannot run now.
- `--yes`: runs a heavy action without the question ([Confirmations](../cli.md#confirmations)).
- `--json`: the run record, the dry run, or the status: `{ migrations, …maintenance, search }`.

Advanced flag:

- **`unlock --force`**: clear the lock anyway, while the holder still runs on this host or another host's lock has not expired. It warns that the action may still run.

Exit codes:

- `1`: another action runs on the server (`maintenance_busy`), a check found problems, an action failed, or `status` found migrations this version does not know.
- `130` (Ctrl-C) or `143` (SIGTERM): the run was interrupted. It is recorded and the lock is released.

A heavy SQLite action pauses saving while it runs. The question says for how long. A database that cannot be opened stops with `database_unavailable` and a `Next:` line.

### Schema migrations

`database status` starts with the schema migrations of the server's database. It is not [`migration`](#migration), which changes content.

```bash
npx separe-server database status
docker compose exec separe separe-server database status
```

It opens the database read-only and migrates nothing, so it works while the server runs. Migrations run only when the server starts ([Database migrations](../../self-hosting/deployment.md#database-migrations)). It prints:

- **Applied:** each migration the database has recorded, with the time it ran.
- **Pending:** the migrations of this version that the next start applies.
- **Squashed baseline:** when this version folds older migrations into a new baseline, the next start records it, after running any squashed files the database still lacks.
- **Unknown:** migrations this version does not have. The server then refuses to start (`database_schema_unknown`).
- **Schema:** a database that has applied only `000_baseline.sql` must have that baseline's schema. One that does not is refused.

With `--json`, `migrations` is `{ database, engine, state, applied, pending, squashes, unknown, baseline }`. `state` is `current`, `pending`, `empty` or `unknown`. `baseline` is `matches` or `differs` when only the baseline is applied, else `null`.

Exit code `1` when the server would refuse the database.
