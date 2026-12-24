## Analytics in Postgres

Module: analytics

Summary:
- Added: the analytics can be stored in Postgres, in the database of the content or in one of its own. SQLite stays the default.
- Added: `separe-server analytics setup` moves the analytics between SQLite and Postgres with their history.

### Added
- **Postgres as a second database for the analytics.** Set `SEPARE_ANALYTICS_DATABASE_URL` to `main` (the Postgres of the content, in a schema of its own) or to a `postgres://` URL. It works with the content on SQLite and on Postgres, from Postgres 14, without an extension ([Keep the analytics in Postgres](../docs/self-hosting/analytics.md#keep-the-analytics-in-postgres)).
  - The request log has a partition for each day, so old days go at once and the disk space comes back.
  - Several servers' counts are added up without lost updates, and a write that is sent twice counts once.
- **The content does not depend on that database.** While it does not answer, the server starts and works, counts in memory, and stores the counts when it is back. What did not fit is counted and shown.
- **`separe-server analytics status` and `analytics setup --to sqlite|main|postgres`**, with `--dry-run` and `--json`. The setup checks the target, creates the database and the tables, copies the counts and statistics, and writes `.env` ([CLI](../docs/reference/cli/server.md#separe-server-analytics)).
- **`--analytics`** for `separe-server init`, the key `analytics` in its config file, a question in the wizard when Postgres is chosen, and `--analytics` for the install script.
- **The state of the analytics database** in Server admin › Database & storage, `GET /v1/instance/storage`, MCP `get_instance_status { part: "storage" }`, the `analytics` check of `separe-server doctor`, and the metrics (`separe_analytics_available` and others).
- **Maintenance and size statistics** of the analytics on Postgres: the same page, CLI and MCP tools as for the content.

### Changed
- **Server backups** do not contain analytics that are in Postgres. The backup page, the manifest and a restore say so.
- A media file opens in the Studio also when its traffic cannot be read.

### Fixed
- An analytics reader without access to any dataset no longer sees requests that belong to no dataset.
- A request with an impossible `Content-Length` no longer makes the request log unreadable.
- The most used tools of an agent are listed in a stable order when several were called equally often.
