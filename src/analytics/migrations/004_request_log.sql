-- TES-994: what the request log of each project takes, kept with every write and delete of the log (src/analytics/sqlite/request-log.ts),
-- so its size limit needs no scan. `project` is '' for requests outside a project. `cut` is the time (ms) of the newest
-- request the size limit removed, or null. The rows a file has already are counted by the first retention run.
CREATE TABLE IF NOT EXISTS request_log (project TEXT PRIMARY KEY, rows INTEGER NOT NULL, bytes INTEGER NOT NULL, cut INTEGER) WITHOUT ROWID;
