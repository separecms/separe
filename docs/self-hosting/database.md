---
updated: 2026-12-24
---

# Database statistics

**Server admin › Database & storage** shows what is inside the server's databases. You see the engine and its version, where the data lives, how big each part is, and every table with its rows and size. **Maintenance** runs optimize, integrity checks, vacuum and index rebuilds, one at a time.

The Studio never shows the rows of a table. To read them, use `sqlite3` or `psql` on the server ([Read the tables](#read-the-tables)).

Instance admins open it in the Studio. Their agents use `get_instance_status` (parts `database` and `maintenance`) and `call_api` `POST /v1/instance/database/maintenance`. On the server, the same maintenance runs [from the command line](#from-the-command-line).

**On this page**

- [Opening it](#opening-it)
- [The overview](#the-overview)
- [How sizes are measured](#how-sizes-are-measured)
- [Read the tables](#read-the-tables)
- [Maintenance](#maintenance)
- [Agents and the API](#agents-and-the-api)

## Opening it

In the Studio, go to **Server admin**, then **Monitoring › Database**. It has two pages:

- **Overview**: `/admin/instance/database`
- **Maintenance**: `/admin/instance/database/maintenance`

Only instance admins see the page. Project admins, project tokens and organization administrators get `403`.

## The overview

The overview has these parts, top to bottom.

**Stat cards**

- **Engine**: SQLite or PostgreSQL, the version, and where the database is.
- **Database size**: every database file together, and the number of tables.
- **Documents**: documents in all projects, with revisions, projects and users.
- **Media**: the size of the media originals, and the number of assets. With S3, the bucket.

**Size by area**

A bar splits the size of all tables, indexes included, by the part of Separe that owns them. The five largest areas have their own colour; the rest are **Other areas**. The legend lists every area with its tables and size.

The areas:

- **Content**: documents, projects, datasets, releases, routes, redirects, translations, schema versions.
- **History**: revisions and transactions.
- **Identity**: users, sessions, roles, tokens, OAuth, organizations.
- **Activity**: the activity log and its archives.
- **Analytics**: every table of the analytics, in `analytics.db` or in Postgres. The days of the request log are one table.
- **AI**, **Automations**, **Email**, **Webhooks**, **Backups**, **Plugins**, **Forms**: their own tables.
- **Firewall**: firewall settings and lists, and every table of `firewall-shared.db`.
- **System**: migrations, settings and SQLite's own tables.
- **Other**: tables no area claims, for example a plugin's.

**Databases**

One block per database:

- **Main database**: `separe.db` on SQLite, or your Postgres schema with `SEPARE_DATABASE_URL`.
- **Analytics**: the request log and rollups, in `analytics.db` or [in Postgres](analytics.md#keep-the-analytics-in-postgres), with the command that moves them.
- **Firewall shared state**: `firewall-shared.db`, rate limits and bans that several server processes share.

For SQLite you see each file with its size: the database, its write-ahead log (`-wal`) and its shared memory file (`-shm`). Then tables and rows, data and index bytes, pages and free pages, the journal mode, auto-vacuum, foreign keys and the `synchronous` setting.

For Postgres you see the connection with the password replaced by `***`, the database and schema, the user, the size of the whole database and of this schema, connections in use, the cache hit ratio, the uptime, and a few settings (`shared_buffers`, autovacuum, data checksums).

A database that does not exist yet says so. The server creates `analytics.db` and `firewall-shared.db` when it first needs them.

**Health**

Short facts with a status:

- **Integrity**: the last check of the database files. Every server backup checks its copies with `PRAGMA quick_check`, **Verify** checks an archive again, and [Maintenance](#maintenance) runs a quick or full integrity check of the main database. The newest of those is shown. Without any of them, the status is unknown.
- **Migrations**: how many are applied, the latest one, and any pending. Pending ones are a warning that names them: restart the server to apply them.
- **Free space inside the file** (SQLite): free pages left by deletes. New databases return them with incremental auto-vacuum.
- **Write-ahead log** (SQLite): its size. Over 256 MB is a warning.
- **Query planner statistics** (SQLite): whether `ANALYZE` has run. SQLite does not record when.
- **Cache hit ratio** and **Connections** (Postgres): below 90% and above 80% of `max_connections` are warnings.
- **Disk**: free space on the disk of the data directory. Below 10% is a warning.
- **Last server backup**: when it ran and whether it passed.

**Sizes by table**

The ten largest tables, largest first. **Show all tables** lists every table of every database. Each table shows:

- its name, its area, and its database when that is not the main one;
- its rows (a `≈` marks a Postgres estimate);
- its size, data and indexes together, and its share of all tables.

**Data directory**

The largest entries of `SEPARE_DATA_DIR` with their sizes: the databases, `blobs/`, `cache/`, `backups/`, `upgrades/`.

**Quick links**

- **Server backup**: **Back up now** starts a server backup, as on Server admin › Backups.
- **Project snapshots**: every project's backups, in Server admin › Backups › Projects.
- **Health checks**: Server admin › Health, the checks of `separe doctor`.
- **Move to Postgres or S3**: the [Storage](storage.md) guide.
- **Maintenance**: opens the [Maintenance](#maintenance) page.

**Measure again** at the top measures now. Otherwise a measurement is reused for a minute.

## How sizes are measured

**SQLite**

- Sizes come from SQLite's `dbstat` table. It reads every page of the file once. The result is exact: the bytes of each table and each index, counted in pages.
- Row counts come from the same pass. For a normal table, each cell on a leaf page is a row. A `WITHOUT ROWID` table also keeps rows on interior pages, and those count too.
- Without `dbstat` (a SQLite built without it), rows are counted with `COUNT(*)` and sizes are estimated from the average length of up to 200 rows per table, scaled to the pages in use. The list then says the sizes are estimated. Node's SQLite has `dbstat`, so this is rare.
- File sizes (`separe.db`, `-wal`, `-shm`) are what the file system reports. They include free pages, so they can be larger than the tables together.

**Postgres**

- **Data** is `pg_table_size`: the table, its TOAST data and its free space map.
- **Indexes** is `pg_indexes_size`.
- Rows are exact (`COUNT(*)`) for tables that the statistics put under 100,000 rows, all counted in one round trip. Larger tables show the planner's estimate (`reltuples`), marked `≈`.
- Only the schema Separe uses is listed. The whole database's size is shown separately.
- The page never waits for a lock. A table that another session holds exclusively, or waits to (a `VACUUM FULL`, a plain `REINDEX`, a schema change), is not read while it is locked:
  - its sizes come from the catalog's page counts (`pg_class.relpages`, as of its last VACUUM or ANALYZE);
  - its rows are the estimate;
  - the asset totals wait for the next measurement.

**Files and caching**

- The data directory and local media are walked once per measurement. The walk stops after 200,000 entries; the totals then say "at least".
- Measuring runs in a worker thread, so the server keeps answering while it reads a large database. It takes about a quarter of a second per GB on a warm disk.
- A measurement is reused for 60 seconds. **Measure again** (or `refresh=1`) measures now, at most every 5 seconds.

## Read the tables

The Studio and the API show sizes, never rows. Rows hold content, personal data and secrets, so you read them on the server, with the database's own client.

**SQLite**

Open the file read-only, in the data directory (`SEPARE_DATA_DIR`):

```bash
sqlite3 -readonly /var/lib/separe/separe.db
```

Then list the tables and read a few rows:

```sql
.tables
.schema users
SELECT id, email, created_at FROM users LIMIT 10;
```

`analytics.db` and `firewall-shared.db` sit next to `separe.db` and open the same way.

**Postgres**

Connect with the URL of `SEPARE_DATABASE_URL`:

```bash
psql "$SEPARE_DATABASE_URL"
```

Read in a read-only transaction, so nothing changes by mistake. Set the schema when Separe uses its own (`SEPARE_DATABASE_SCHEMA`, here `separe`):

```sql
BEGIN READ ONLY;
SET search_path TO separe;
\dt
\d users
SELECT id, email, created_at FROM users LIMIT 10;
COMMIT;
```

Change data only through Separe: the Studio, the API, MCP and the CLI keep history, webhooks and caches right.

## Maintenance

**Server admin › Database & storage › Maintenance** runs maintenance on two databases:

- **Main database**: `separe.db` on SQLite, or the tables of Separe's schema on Postgres.
- **Analytics**: the request log and its rollups, in `analytics.db` or in Postgres. Its actions are the ones of its own engine, whatever the content uses. The [size limit of the request log](analytics.md#the-size-of-the-request-log) keeps it from growing; in SQLite, a full vacuum shrinks the file.

`firewall-shared.db` holds rate-limit counters that rebuild as the server runs. It has no maintenance.

Only instance admins see the page. Each action shows what it does, what it locks, roughly how long it takes, and its last run.

### Run an action

1. Open **Server admin › Database & storage › Maintenance**.
2. Pick the action and press **Run…** (a check says **Check…**).
3. Read the confirmation: what it locks, the estimate, what waits while it runs, and any warning.
4. Confirm. A heavy action asks **Confirm it's you** first, with your password, a two-factor code or a link by email.

While it runs, the page shows its progress. When it has finished, a notice says how it went, and **Recent runs** keeps the result.

One action runs at a time per server. That holds for every process of the server and for the CLI: a second one answers `409 maintenance_busy`. Every run is in the activity log as `database.maintenance`.

**While a heavy SQLite action runs, saving is paused.** A full vacuum or a rebuild of the indexes holds the lock of the whole database file for the whole run. During that time:

- Reading keeps working: the website, the Studio's lists and documents, GROQ queries and the API's reads.
- Saving pauses first, then the action waits one second before it takes the lock, so changes already on their way are saved normally.
- Every new change is refused at once with `503 maintenance_in_progress` and a `Retry-After` header. Nothing is half-saved. Try again when the action has finished.
- Signing in and signing out are changes too. **Stay signed in** still works, and nobody is signed out while the run lasts.
- Requests that only read but are sent as POST still answer: GROQ queries, validation, documents by id, search, the rows and the export of views, page-tree lookups, comment counts, calendar plans, embed previews, preview checks, integrity checks, automation checks and dry runs, and MCP (its tools that write answer `maintenance_in_progress`).
- Background jobs (scheduled publishing, webhooks, automations, backups) wait and catch up afterwards.
- **Activity entries and small notes wait in memory** and are written when the action ends: activity log entries, API usage counts, "last seen" and "last used" times. Repeated notes of the same session or token are kept once.
  - A server that crashes during the run loses what waited.
  - A server that stops normally writes it first, if the file is free.
- With the analytics as the target, only the request statistics wait (kept in memory, written afterwards); saving content goes on.

The confirmation says how long, for example: "Saving is paused for about 40 seconds while this runs; the website and reading keep working."

The light actions never hold the lock for long: they work in small steps (one table, or 4 MB of free pages, at a time) and let waiting saves in between.

### SQLite actions

**Optimize** (light)

- Refreshes the query planner's statistics where they are out of date, then folds the write-ahead log into the file.
- Runs `PRAGMA optimize=0x10002` and `PRAGMA wal_checkpoint(TRUNCATE)`.
- Locks: short locks on the whole file. A save waits a moment; reading goes on. Takes seconds.
- The statistics come from a sample of rows (`PRAGMA analysis_limit=1000`), which keeps each step short.

**Analyze** (light)

- Rebuilds the planner statistics of every table and index. Useful after a large import or delete.
- Runs `ANALYZE` table by table, from a sample of rows, with a short pause between tables.
- Locks: a short lock on the whole file per table. A save waits a moment; reading goes on.

**Quick check** (light, read-only)

- Reads every page and checks the structure of the file. It does not check that indexes match their tables.
- Runs `PRAGMA quick_check` on a read-only connection. Locks nothing.

**Integrity check** (light, read-only)

- Reads every page, checks that every index matches its table, and lists rows whose foreign keys point nowhere.
- Runs `PRAGMA integrity_check` and `PRAGMA foreign_key_check` on a read-only connection. Locks nothing.
- Lists at most 100 problems. The result's status is **Found problems** when there are any.

**Return free pages** (light)

- Gives the free pages inside the file back to the disk.
- Runs `PRAGMA incremental_vacuum(1024)` again and again, 4 MB of free pages at a time, with a short pause in between. Only for files with incremental auto-vacuum. New Separe databases have it; `analytics.db` does not, and the page says so.

**Vacuum (full)** (heavy)

- Rewrites the whole file without free pages and with its tables and indexes in order.
- Runs `VACUUM`, then a checkpoint.
- Locks: the whole file, for the whole run. Saving is paused (see above); reading goes on.
- Takes about a minute per 2 GB. Run it in a quiet hour, after a backup.
- Needs free disk space of about twice the data: once for a temporary copy, once for the write-ahead log that copies it back. Separe checks first and refuses with `507 insufficient_disk_space` when there is not enough.
- SQLite writes the temporary copy to the first of these folders that exists and is writable: `SQLITE_TMPDIR`, `TMPDIR`, `/var/tmp`, `/usr/tmp`, `/tmp`. Separe checks that folder; when it is on another disk than the database, both disks are checked. Point `SQLITE_TMPDIR` at a disk with room if `/var/tmp` is small.

**Rebuild indexes** (heavy)

- Rebuilds every index from its table, one table at a time. Fixes an index that the integrity check reports as wrong.
- Runs `REINDEX` table by table.
- Locks: the whole file, for the whole run. Saving is paused (see above); reading goes on.

### Postgres actions

They cover the tables of Separe's schema only, never other schemas of the database. Autovacuum already vacuums and analyzes on its own. These actions are for after a large import or delete, or to check.

**Analyze** (light)

- Refreshes the planner statistics of every table from a sample of rows.
- Runs `ANALYZE` table by table. Reads and writes go on. Takes seconds.

**Vacuum and analyze** (light)

- Marks the space of deleted and updated rows for reuse, and refreshes the statistics. It does not shrink the files.
- Runs `VACUUM (ANALYZE)` table by table. Reads and writes go on.

**Integrity check** (light, read-only)

- With the `amcheck` extension: `bt_index_check()` on every B-tree index, and `verify_heapam()` on every table (PostgreSQL 14 and later).
- Without `amcheck`: reads every table in full on a sequential scan (a page that cannot be read fails) and lists invalid indexes.
- The result says which method ran.
- `amcheck`'s functions run only for superusers and for roles granted `EXECUTE` on them. Owning the tables is not enough. When the role may not run them, the check falls back to the scan and says how to grant it.

Install `amcheck` once, as a superuser:

```sql
CREATE EXTENSION amcheck;
```

**Rebuild indexes** (heavy)

- Rebuilds every index, one table at a time.
- On PostgreSQL 12 and later it runs `REINDEX TABLE CONCURRENTLY`: reads and writes go on. It needs free space for a second copy of the table's indexes.
- Earlier versions run a plain `REINDEX TABLE`, which closes each table to writes while it runs.
- It waits for every transaction older than itself, such as a long query or a `pg_dump`. When old transactions are open, the result says so.
- When the rebuild of a table fails, that table is reported, and the invalid `*_ccnew` (or `*_ccold`) indexes it left are dropped with `DROP INDEX CONCURRENTLY`, the toast table's too. If one remains, drop it, then run it again. The integrity check lists invalid indexes, and a rebuild that has to skip one reports it.

**Vacuum full** (heavy)

- Rewrites every table and its indexes into new files without dead space, and gives the space back to the disk.
- Runs `VACUUM (FULL, ANALYZE)` table by table.
- **It takes each table offline while it is rewritten.** Reads and writes of that table wait, so the website and the Studio wait too. Plain vacuum is enough in almost every case.
- Needs free space on the database server for a copy of the largest table. Separe cannot see that disk; the page shows the size of the largest table.

Rewrites and plain rebuilds wait at most 5 seconds for a table's lock, then skip that table and report it. Other actions wait up to 30 seconds. A busy table never makes every query behind it wait. After two tables in a row that waited too long, the action stops and says why.

A table the database role may not maintain (it does not own it, or lacks the `MAINTAIN` privilege on PostgreSQL 17) is skipped by Postgres with a warning. Separe counts it as a problem: the run reports "N of M tables" and fails.

The actions use a connection of their own, with session settings and statements that cannot run inside a transaction (`VACUUM`, `REINDEX CONCURRENTLY`). Point `SEPARE_DATABASE_URL` at Postgres directly or at a pooler in session mode, not at a transaction-mode pooler such as PgBouncer in `pool_mode = transaction`.

### Who may run what

- **Instance admins** run every action in the Studio. Heavy actions (full vacuum, rebuild indexes, Postgres vacuum full) need **Confirm it's you**.
- **Agents** of instance admins run the light actions over MCP with `confirm: true`. Heavy actions are refused with `403 step_up_people_only`, like every other step-up change.
- **`ops` instance tokens** read the actions and their last runs, without file paths or process ids. They run nothing.
- **"See as another user"** runs nothing: `403 see_as_not_allowed`.
- The **CLI on the server** runs everything without a confirmation, like other server commands.

### From the command line

On the server, `separe-server database` runs the same actions with the same lock. It records each run in the server's history and activity log. It exits with 0 when the run passed, and with 1 when it failed, found problems, or another action is running (`maintenance_busy`).

See every action, its estimate and its last run:

```bash
separe-server database status
```

Check the main database:

```bash
separe-server database check
```

The quick check of the analytics:

```bash
separe-server database check --quick --database analytics
```

Optimize and analyze:

```bash
separe-server database optimize
separe-server database optimize
```

See what a full vacuum needs before you run it (`--dry-run` works with every action):

```bash
separe-server database vacuum --dry-run
```

Heavy actions ask on a terminal, and say how long saving is paused. Scripts and cron pass `--yes`:

```bash
separe-server database vacuum --yes
separe-server database reindex --yes
```

What `vacuum` runs:

- **SQLite:** the full vacuum. `vacuum --incremental` returns free pages only.
- **Postgres:** `VACUUM (ANALYZE)`. `vacuum --full` is `VACUUM FULL`. There is no `--incremental` (`maintenance_unavailable`).

`--database analytics` runs an action on the analytics instead of the main database. `--json` prints the result as JSON.

`separe-server database status` is read-only and not maintenance. It lists the schema migrations the database has applied and the ones the next start applies ([Deployment: database migrations](deployment.md#database-migrations)).

Ctrl-C (or stopping the container) ends the command: the run is recorded as interrupted and the lock is released. An interrupted SQLite vacuum rolls back; nothing is lost.

In Docker, run them in the container:

```bash
docker compose exec separe separe-server database check
```

Every option is in the [CLI reference](../reference/cli/data.md#database).

### When a process stops in the middle

The lock belongs to the process that runs the action. When that process is gone (a crash, a kill), the lock is free at once for every process on the same machine, and its run shows as **Interrupted**. The server also clears it when it starts. A process that is still running keeps the lock, however long its action takes.

A process that hangs, or a pid the system gave to another program, keeps the lock at most once more as long as the lock it took. On Linux the lock also records when its process started, so a reused pid is told apart at once.

Server backups and restores wait while a maintenance action runs (`409 maintenance_busy`); a scheduled backup runs at the next check after it. Maintenance waits for a running backup (heavy actions only) and for a restore that waits for the next start.

### A stuck lock or "saving paused"

When saving stays paused although nothing runs (a process on another host that is gone, a process that hangs), clear the lock on the server:

```bash
separe-server database unlock
```

It refuses while the holder still runs on this host, or while another host's lock has not expired. Stop that process first, or force it:

```bash
separe-server database unlock --force
```

`--force` warns that the action may still be running; run `separe-server database check` when it has stopped. The run goes into the history as interrupted, and the unlock is in the activity log as `database.maintenance_unlocked`.

### Without Separe

The same statements work with the database's own tools. Back up first:

```bash
separe backup server create
```

SQLite:

```bash
sqlite3 /var/lib/separe/separe.db 'PRAGMA integrity_check;'
```

Postgres (strip Separe's own parameters, such as `statement_timeout` and `pipeline`, from the URL if `psql` rejects them):

```bash
psql "$SEPARE_DATABASE_URL" -c 'VACUUM (ANALYZE);'
```

## Agents and the API

**MCP**

`get_instance_status { part: "database" }` is read-only and for instance admins' personal agent tokens (and `ops` instance tokens). It is annotated `readOnlyHint` and `idempotentHint`.

- It returns the overview, with `tables`: every table and its size, largest first.
- `refresh: true` measures again.
- It never returns rows. See [MCP tools](../reference/mcp-tools/instance.md#storage-email-and-ai).

Maintenance has two tools:

- `get_instance_status { part: "maintenance" }`: the actions of each database, with estimates, what stands in the way and the last runs. Read-only.
- `call_api` `POST /v1/instance/database/maintenance`: runs a light action (body `{ action, database? }`; `database` is `main` or `analytics`). Call it with `dryRun: true` first, then with `confirm: true`. It waits up to `wait` seconds (default 30, at most 60) and returns `{ run }`. A longer run comes back with status `running`: poll the `maintenance` part. Heavy actions are refused with `403 step_up_people_only`.

**HTTP**

- `GET /v1/instance/database`: the overview, with the size of every table.
- `GET /v1/instance/database/maintenance`: the maintenance actions and the last runs.
- `POST /v1/instance/database/maintenance`: a dry run, or one action.

The answers and errors are in the [HTTP API reference](../reference/http-api/operations.md#database-statistics). `GET /v1/instance/storage` is a different check: it names the backends and tests that the database answers ([Storage](storage.md#checking-the-storage-of-an-instance)).
