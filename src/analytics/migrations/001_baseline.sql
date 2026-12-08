-- TES-555: the schema of analytics.db at 0.102 (the tables, indexes and the one dropped table of every earlier
-- release, idempotent so files made before the version runner reach version 1 unchanged). Released files are
-- append-only: a change is the next NNN_<topic>.sql in this folder (src/store/side-migrations.ts).
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, project TEXT NOT NULL, dataset TEXT, method TEXT NOT NULL, route TEXT NOT NULL, grp TEXT NOT NULL,
  status INTEGER NOT NULL, ms REAL NOT NULL, bytes INTEGER, cache TEXT, principal TEXT NOT NULL, actor TEXT, actor_label TEXT, tool TEXT,
  fw_action TEXT, fw_rule TEXT, ip TEXT, ua TEXT, fp TEXT, params TEXT, error TEXT,
  rid TEXT, path TEXT, qs TEXT, referer TEXT, req_bytes INTEGER, err_message TEXT, err_hint TEXT, err_details TEXT, err_stack TEXT, error_id TEXT, timing TEXT,
  tag TEXT, client TEXT, origin TEXT, source TEXT, types TEXT);
CREATE INDEX IF NOT EXISTS requests_rid ON requests(rid);
CREATE INDEX IF NOT EXISTS requests_project_id ON requests(project, id);
CREATE INDEX IF NOT EXISTS requests_ts ON requests(ts);
CREATE TABLE IF NOT EXISTS rollup_minute (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, grp TEXT NOT NULL, principal TEXT NOT NULL,
  n INTEGER NOT NULL, s2 INTEGER NOT NULL, s3 INTEGER NOT NULL, s4 INTEGER NOT NULL, s5 INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL,
  hit INTEGER NOT NULL, miss INTEGER NOT NULL, nm INTEGER NOT NULL, fw_block INTEGER NOT NULL, fw_limit INTEGER NOT NULL, fw_log INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, grp, principal)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS rollup_minute_bucket ON rollup_minute(bucket);
CREATE TABLE IF NOT EXISTS rollup_hour (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, grp TEXT NOT NULL, principal TEXT NOT NULL,
  n INTEGER NOT NULL, s2 INTEGER NOT NULL, s3 INTEGER NOT NULL, s4 INTEGER NOT NULL, s5 INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL,
  hit INTEGER NOT NULL, miss INTEGER NOT NULL, nm INTEGER NOT NULL, fw_block INTEGER NOT NULL, fw_limit INTEGER NOT NULL, fw_log INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, grp, principal)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS rollup_hour_bucket ON rollup_hour(bucket);
CREATE TABLE IF NOT EXISTS route_hour (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, grp TEXT NOT NULL,
  n INTEGER NOT NULL, s4 INTEGER NOT NULL, s5 INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hit INTEGER NOT NULL, miss INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, method, route)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS queries (project TEXT NOT NULL, fp TEXT NOT NULL, text TEXT NOT NULL, sample TEXT NOT NULL, params TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  PRIMARY KEY (project, fp)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS query_hour (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, fp TEXT NOT NULL,
  n INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hit INTEGER NOT NULL, miss INTEGER NOT NULL, bypass INTEGER NOT NULL, errors INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, fp)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS query_callers (project TEXT NOT NULL, fp TEXT NOT NULL, caller TEXT NOT NULL, kind TEXT NOT NULL, label TEXT, n INTEGER NOT NULL, ms_sum REAL NOT NULL, last_seen INTEGER NOT NULL,
  PRIMARY KEY (project, fp, caller)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mcp_hour (project TEXT NOT NULL, bucket INTEGER NOT NULL, tool TEXT NOT NULL, credential TEXT NOT NULL, cred_kind TEXT NOT NULL, label TEXT, outcome TEXT NOT NULL,
  n INTEGER NOT NULL, ms_sum REAL NOT NULL, PRIMARY KEY (project, bucket, tool, credential, outcome)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS route_minute (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, grp TEXT NOT NULL,
  n INTEGER NOT NULL, s4 INTEGER NOT NULL, s5 INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hit INTEGER NOT NULL, miss INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, method, route)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS route_minute_bucket ON route_minute(bucket);
CREATE TABLE IF NOT EXISTS query_minute (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, fp TEXT NOT NULL,
  n INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hit INTEGER NOT NULL, miss INTEGER NOT NULL, bypass INTEGER NOT NULL, errors INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, fp)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS query_minute_bucket ON query_minute(bucket);
CREATE TABLE IF NOT EXISTS alert_state (project TEXT NOT NULL, rule TEXT NOT NULL, state TEXT NOT NULL, since INTEGER NOT NULL, value REAL, checked INTEGER NOT NULL, notified INTEGER,
  PRIMARY KEY (project, rule)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS alert_events (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, project TEXT NOT NULL, rule TEXT NOT NULL, label TEXT, metric TEXT NOT NULL, kind TEXT NOT NULL,
  value REAL, threshold REAL NOT NULL, window INTEGER NOT NULL, notified TEXT);
CREATE INDEX IF NOT EXISTS alert_events_project ON alert_events(project, ts);
CREATE TABLE IF NOT EXISTS firewall_hour (project TEXT NOT NULL, bucket INTEGER NOT NULL, source TEXT NOT NULL, action TEXT NOT NULL, rule TEXT NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (project, bucket, source, action, rule)) WITHOUT ROWID;
DROP TABLE IF EXISTS request_captures;

CREATE TABLE IF NOT EXISTS query_caller_hour (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, fp TEXT NOT NULL, caller TEXT NOT NULL, kind TEXT NOT NULL, label TEXT,
  n INTEGER NOT NULL, ms_sum REAL NOT NULL, errors INTEGER NOT NULL, PRIMARY KEY (project, bucket, dataset, fp, caller)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS query_caller_hour_fp ON query_caller_hour(project, fp, bucket);
CREATE INDEX IF NOT EXISTS query_caller_hour_bucket ON query_caller_hour(bucket);
CREATE TABLE IF NOT EXISTS query_error_hour (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, fp TEXT NOT NULL, code TEXT NOT NULL, status INTEGER, message TEXT, hint TEXT,
  n INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (project, bucket, dataset, fp, code)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS query_error_hour_fp ON query_error_hour(project, fp, bucket);
CREATE INDEX IF NOT EXISTS requests_fp ON requests(fp, ts) WHERE fp IS NOT NULL;

CREATE TABLE IF NOT EXISTS dim_hour (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, grp TEXT NOT NULL, principal TEXT NOT NULL,
  source TEXT NOT NULL, origin TEXT NOT NULL, client TEXT NOT NULL, tag TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, status INTEGER NOT NULL, cache TEXT NOT NULL, fw TEXT NOT NULL,
  tool TEXT NOT NULL, caller TEXT NOT NULL, types TEXT NOT NULL, n INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, grp, principal, source, origin, client, tag, method, route, status, cache, fw, tool, caller, types)) WITHOUT ROWID;
DROP INDEX IF EXISTS dim_hour_bucket;
CREATE TABLE IF NOT EXISTS dim_minute (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, grp TEXT NOT NULL, principal TEXT NOT NULL,
  source TEXT NOT NULL, origin TEXT NOT NULL, client TEXT NOT NULL, tag TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, status INTEGER NOT NULL, cache TEXT NOT NULL, fw TEXT NOT NULL,
  tool TEXT NOT NULL, caller TEXT NOT NULL, types TEXT NOT NULL, n INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, grp, principal, source, origin, client, tag, method, route, status, cache, fw, tool, caller, types)) WITHOUT ROWID;
DROP INDEX IF EXISTS dim_minute_bucket;
CREATE TABLE IF NOT EXISTS dim_labels (project TEXT NOT NULL, dim TEXT NOT NULL, value TEXT NOT NULL, kind TEXT, label TEXT, last INTEGER NOT NULL, PRIMARY KEY (project, dim, value)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS content_daily (project TEXT NOT NULL, day TEXT NOT NULL, dataset TEXT NOT NULL, documents INTEGER NOT NULL, assets INTEGER NOT NULL, asset_bytes INTEGER NOT NULL, ts INTEGER NOT NULL,
  PRIMARY KEY (project, day, dataset)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS requests_project_source ON requests(project, source, id);
CREATE INDEX IF NOT EXISTS requests_project_tag ON requests(project, tag, id);
CREATE INDEX IF NOT EXISTS requests_project_origin ON requests(project, origin, id);
CREATE INDEX IF NOT EXISTS requests_project_client ON requests(project, client, id);
CREATE INDEX IF NOT EXISTS requests_project_ts ON requests(project, ts);

CREATE TABLE IF NOT EXISTS rollup_day (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, grp TEXT NOT NULL, principal TEXT NOT NULL,
  n INTEGER NOT NULL, s2 INTEGER NOT NULL, s3 INTEGER NOT NULL, s4 INTEGER NOT NULL, s5 INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL,
  hit INTEGER NOT NULL, miss INTEGER NOT NULL, nm INTEGER NOT NULL, fw_block INTEGER NOT NULL, fw_limit INTEGER NOT NULL, fw_log INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, grp, principal)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS rollup_month (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, grp TEXT NOT NULL, principal TEXT NOT NULL,
  n INTEGER NOT NULL, s2 INTEGER NOT NULL, s3 INTEGER NOT NULL, s4 INTEGER NOT NULL, s5 INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL,
  hit INTEGER NOT NULL, miss INTEGER NOT NULL, nm INTEGER NOT NULL, fw_block INTEGER NOT NULL, fw_limit INTEGER NOT NULL, fw_log INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, grp, principal)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS route_day (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, grp TEXT NOT NULL,
  n INTEGER NOT NULL, s4 INTEGER NOT NULL, s5 INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hit INTEGER NOT NULL, miss INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, method, route)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS route_month (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, grp TEXT NOT NULL,
  n INTEGER NOT NULL, s4 INTEGER NOT NULL, s5 INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hit INTEGER NOT NULL, miss INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, method, route)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS query_day (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, fp TEXT NOT NULL,
  n INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hit INTEGER NOT NULL, miss INTEGER NOT NULL, bypass INTEGER NOT NULL, errors INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, fp)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS query_month (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, fp TEXT NOT NULL,
  n INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hit INTEGER NOT NULL, miss INTEGER NOT NULL, bypass INTEGER NOT NULL, errors INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, fp)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS dim_day (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, grp TEXT NOT NULL, principal TEXT NOT NULL,
  source TEXT NOT NULL, origin TEXT NOT NULL, client TEXT NOT NULL, tag TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, status INTEGER NOT NULL, cache TEXT NOT NULL, fw TEXT NOT NULL,
  tool TEXT NOT NULL, caller TEXT NOT NULL, types TEXT NOT NULL, n INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, grp, principal, source, origin, client, tag, method, route, status, cache, fw, tool, caller, types)) WITHOUT ROWID;
DROP INDEX IF EXISTS dim_day_bucket;
CREATE TABLE IF NOT EXISTS dim_month (project TEXT NOT NULL, bucket INTEGER NOT NULL, dataset TEXT NOT NULL, grp TEXT NOT NULL, principal TEXT NOT NULL,
  source TEXT NOT NULL, origin TEXT NOT NULL, client TEXT NOT NULL, tag TEXT NOT NULL, method TEXT NOT NULL, route TEXT NOT NULL, status INTEGER NOT NULL, cache TEXT NOT NULL, fw TEXT NOT NULL,
  tool TEXT NOT NULL, caller TEXT NOT NULL, types TEXT NOT NULL, n INTEGER NOT NULL, ms_sum REAL NOT NULL, ms_max REAL NOT NULL, bytes INTEGER NOT NULL, hist TEXT NOT NULL,
  PRIMARY KEY (project, bucket, dataset, grp, principal, source, origin, client, tag, method, route, status, cache, fw, tool, caller, types)) WITHOUT ROWID;
DROP INDEX IF EXISTS dim_month_bucket;
