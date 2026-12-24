-- The analytics tables on Postgres, in a schema of their own (src/analytics/postgres/schema.ts runs these steps). The same
-- tables and columns as the SQLite steps of the same names in ../../migrations/, except:
--   requests      partitioned by UTC day of `ts` (epoch milliseconds); the server makes the partitions (requests_YYYYMMDD)
--   hist          a histogram as one number: twelve decimal digits per bucket, so histograms add up as numbers do
--   dims_key      in dim_*: a hash of the dimensions, because the dimensions together are too long for an index entry
-- Text compares by its bytes (COLLATE "C"), as on SQLite. Released files are append-only.
CREATE TABLE meta (k text PRIMARY KEY, v text NOT NULL);
-- The last flush each server wrote: one that is sent again after a lost connection is not counted twice.
CREATE TABLE flushes (writer uuid PRIMARY KEY, seq bigint NOT NULL, at bigint NOT NULL);

CREATE SEQUENCE requests_id;
CREATE TABLE requests (
  id bigint NOT NULL, ts bigint NOT NULL, project text COLLATE "C" NOT NULL, dataset text COLLATE "C", method text COLLATE "C" NOT NULL, route text COLLATE "C" NOT NULL,
  grp text COLLATE "C" NOT NULL, status bigint NOT NULL, ms double precision NOT NULL, bytes bigint, cache text COLLATE "C", principal text COLLATE "C" NOT NULL,
  actor text COLLATE "C", actor_label text COLLATE "C", tool text COLLATE "C", fw_action text COLLATE "C", fw_rule text COLLATE "C", ip text COLLATE "C",
  ua text COLLATE "C", fp text COLLATE "C", params text COLLATE "C", error text COLLATE "C", rid text COLLATE "C", path text COLLATE "C", qs text COLLATE "C",
  referer text COLLATE "C", req_bytes bigint, err_message text COLLATE "C", err_hint text COLLATE "C", err_details text COLLATE "C", err_stack text COLLATE "C",
  error_id text COLLATE "C", timing text COLLATE "C", tag text COLLATE "C", client text COLLATE "C", origin text COLLATE "C", source text COLLATE "C", types text COLLATE "C",
  PRIMARY KEY (id, ts)
) PARTITION BY RANGE (ts);
CREATE INDEX requests_rid ON requests (rid) WHERE rid IS NOT NULL;
CREATE INDEX requests_project_id ON requests (project, id);
CREATE INDEX requests_ts ON requests (ts);
CREATE TABLE rollup_minute (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, grp text COLLATE "C" NOT NULL, principal text COLLATE "C" NOT NULL,
  n bigint NOT NULL, s2 bigint NOT NULL, s3 bigint NOT NULL, s4 bigint NOT NULL, s5 bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, nm bigint NOT NULL, fw_block bigint NOT NULL, fw_limit bigint NOT NULL, fw_log bigint NOT NULL,
  hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, grp, principal)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE INDEX rollup_minute_bucket ON rollup_minute (bucket);
CREATE TABLE rollup_hour (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, grp text COLLATE "C" NOT NULL, principal text COLLATE "C" NOT NULL,
  n bigint NOT NULL, s2 bigint NOT NULL, s3 bigint NOT NULL, s4 bigint NOT NULL, s5 bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, nm bigint NOT NULL, fw_block bigint NOT NULL, fw_limit bigint NOT NULL, fw_log bigint NOT NULL,
  hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, grp, principal)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE INDEX rollup_hour_bucket ON rollup_hour (bucket);
CREATE TABLE route_hour (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, method text COLLATE "C" NOT NULL, route text COLLATE "C" NOT NULL,
  grp text COLLATE "C" NOT NULL, n bigint NOT NULL, s4 bigint NOT NULL, s5 bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, method, route)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE queries (
  project text COLLATE "C" NOT NULL, fp text COLLATE "C" NOT NULL, text text COLLATE "C" NOT NULL, sample text COLLATE "C" NOT NULL, params text COLLATE "C",
  first_seen bigint NOT NULL, last_seen bigint NOT NULL, PRIMARY KEY (project, fp)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE query_hour (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, fp text COLLATE "C" NOT NULL, n bigint NOT NULL,
  ms_sum double precision NOT NULL, ms_max double precision NOT NULL, bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, bypass bigint NOT NULL,
  errors bigint NOT NULL, hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, fp)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE query_callers (
  project text COLLATE "C" NOT NULL, fp text COLLATE "C" NOT NULL, caller text COLLATE "C" NOT NULL, kind text COLLATE "C" NOT NULL, label text COLLATE "C",
  n bigint NOT NULL, ms_sum double precision NOT NULL, last_seen bigint NOT NULL, PRIMARY KEY (project, fp, caller)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE mcp_hour (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, tool text COLLATE "C" NOT NULL, credential text COLLATE "C" NOT NULL, cred_kind text COLLATE "C" NOT NULL,
  label text COLLATE "C", outcome text COLLATE "C" NOT NULL, n bigint NOT NULL, ms_sum double precision NOT NULL, PRIMARY KEY (project, bucket, tool, credential, outcome)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE route_minute (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, method text COLLATE "C" NOT NULL, route text COLLATE "C" NOT NULL,
  grp text COLLATE "C" NOT NULL, n bigint NOT NULL, s4 bigint NOT NULL, s5 bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, method, route)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE INDEX route_minute_bucket ON route_minute (bucket);
CREATE TABLE query_minute (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, fp text COLLATE "C" NOT NULL, n bigint NOT NULL,
  ms_sum double precision NOT NULL, ms_max double precision NOT NULL, bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, bypass bigint NOT NULL,
  errors bigint NOT NULL, hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, fp)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE INDEX query_minute_bucket ON query_minute (bucket);
CREATE TABLE alert_state (
  project text COLLATE "C" NOT NULL, rule text COLLATE "C" NOT NULL, state text COLLATE "C" NOT NULL, since bigint NOT NULL, value double precision, checked bigint NOT NULL,
  notified bigint, PRIMARY KEY (project, rule)
);
CREATE TABLE alert_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, ts bigint NOT NULL, project text COLLATE "C" NOT NULL, rule text COLLATE "C" NOT NULL, label text COLLATE "C", metric text COLLATE "C" NOT NULL,
  kind text COLLATE "C" NOT NULL, value double precision, threshold double precision NOT NULL, "window" bigint NOT NULL, notified text COLLATE "C"
);
CREATE INDEX alert_events_project ON alert_events (project, ts);
CREATE TABLE firewall_hour (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, source text COLLATE "C" NOT NULL, action text COLLATE "C" NOT NULL, rule text COLLATE "C" NOT NULL,
  n bigint NOT NULL, PRIMARY KEY (project, bucket, source, action, rule)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE query_caller_hour (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, fp text COLLATE "C" NOT NULL, caller text COLLATE "C" NOT NULL,
  kind text COLLATE "C" NOT NULL, label text COLLATE "C", n bigint NOT NULL, ms_sum double precision NOT NULL, errors bigint NOT NULL,
  PRIMARY KEY (project, bucket, dataset, fp, caller)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE INDEX query_caller_hour_fp ON query_caller_hour (project, fp, bucket);
CREATE INDEX query_caller_hour_bucket ON query_caller_hour (bucket);
CREATE TABLE query_error_hour (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, fp text COLLATE "C" NOT NULL, code text COLLATE "C" NOT NULL, status bigint,
  message text COLLATE "C", hint text COLLATE "C", n bigint NOT NULL, last bigint NOT NULL, PRIMARY KEY (project, bucket, dataset, fp, code)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE INDEX query_error_hour_fp ON query_error_hour (project, fp, bucket);
CREATE INDEX requests_fp ON requests (fp, ts) WHERE fp IS NOT NULL;
CREATE TABLE dim_hour (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, grp text COLLATE "C" NOT NULL, principal text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL, origin text COLLATE "C" NOT NULL, client text COLLATE "C" NOT NULL, tag text COLLATE "C" NOT NULL, method text COLLATE "C" NOT NULL,
  route text COLLATE "C" NOT NULL, status bigint NOT NULL, cache text COLLATE "C" NOT NULL, fw text COLLATE "C" NOT NULL, tool text COLLATE "C" NOT NULL,
  caller text COLLATE "C" NOT NULL, types text COLLATE "C" NOT NULL, n bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hist numeric NOT NULL, dims_key uuid NOT NULL, PRIMARY KEY (project, bucket, dims_key)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE dim_minute (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, grp text COLLATE "C" NOT NULL, principal text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL, origin text COLLATE "C" NOT NULL, client text COLLATE "C" NOT NULL, tag text COLLATE "C" NOT NULL, method text COLLATE "C" NOT NULL,
  route text COLLATE "C" NOT NULL, status bigint NOT NULL, cache text COLLATE "C" NOT NULL, fw text COLLATE "C" NOT NULL, tool text COLLATE "C" NOT NULL,
  caller text COLLATE "C" NOT NULL, types text COLLATE "C" NOT NULL, n bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hist numeric NOT NULL, dims_key uuid NOT NULL, PRIMARY KEY (project, bucket, dims_key)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE dim_labels (
  project text COLLATE "C" NOT NULL, dim text COLLATE "C" NOT NULL, value text COLLATE "C" NOT NULL, kind text COLLATE "C", label text COLLATE "C", last bigint NOT NULL,
  PRIMARY KEY (project, dim, value)
);
CREATE TABLE content_daily (
  project text COLLATE "C" NOT NULL, day text COLLATE "C" NOT NULL, dataset text COLLATE "C" NOT NULL, documents bigint NOT NULL, assets bigint NOT NULL,
  asset_bytes bigint NOT NULL, ts bigint NOT NULL, PRIMARY KEY (project, day, dataset)
);
CREATE INDEX requests_project_source ON requests (project, source, id) WHERE source IS NOT NULL;
CREATE INDEX requests_project_tag ON requests (project, tag, id) WHERE tag IS NOT NULL;
CREATE INDEX requests_project_origin ON requests (project, origin, id) WHERE origin IS NOT NULL;
CREATE INDEX requests_project_client ON requests (project, client, id) WHERE client IS NOT NULL;
CREATE INDEX requests_project_ts ON requests (project, ts);
CREATE TABLE rollup_day (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, grp text COLLATE "C" NOT NULL, principal text COLLATE "C" NOT NULL,
  n bigint NOT NULL, s2 bigint NOT NULL, s3 bigint NOT NULL, s4 bigint NOT NULL, s5 bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, nm bigint NOT NULL, fw_block bigint NOT NULL, fw_limit bigint NOT NULL, fw_log bigint NOT NULL,
  hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, grp, principal)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE rollup_month (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, grp text COLLATE "C" NOT NULL, principal text COLLATE "C" NOT NULL,
  n bigint NOT NULL, s2 bigint NOT NULL, s3 bigint NOT NULL, s4 bigint NOT NULL, s5 bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, nm bigint NOT NULL, fw_block bigint NOT NULL, fw_limit bigint NOT NULL, fw_log bigint NOT NULL,
  hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, grp, principal)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE route_day (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, method text COLLATE "C" NOT NULL, route text COLLATE "C" NOT NULL,
  grp text COLLATE "C" NOT NULL, n bigint NOT NULL, s4 bigint NOT NULL, s5 bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, method, route)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE route_month (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, method text COLLATE "C" NOT NULL, route text COLLATE "C" NOT NULL,
  grp text COLLATE "C" NOT NULL, n bigint NOT NULL, s4 bigint NOT NULL, s5 bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, method, route)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE query_day (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, fp text COLLATE "C" NOT NULL, n bigint NOT NULL,
  ms_sum double precision NOT NULL, ms_max double precision NOT NULL, bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, bypass bigint NOT NULL,
  errors bigint NOT NULL, hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, fp)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE query_month (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, fp text COLLATE "C" NOT NULL, n bigint NOT NULL,
  ms_sum double precision NOT NULL, ms_max double precision NOT NULL, bytes bigint NOT NULL, hit bigint NOT NULL, miss bigint NOT NULL, bypass bigint NOT NULL,
  errors bigint NOT NULL, hist numeric NOT NULL, PRIMARY KEY (project, bucket, dataset, fp)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE dim_day (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, grp text COLLATE "C" NOT NULL, principal text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL, origin text COLLATE "C" NOT NULL, client text COLLATE "C" NOT NULL, tag text COLLATE "C" NOT NULL, method text COLLATE "C" NOT NULL,
  route text COLLATE "C" NOT NULL, status bigint NOT NULL, cache text COLLATE "C" NOT NULL, fw text COLLATE "C" NOT NULL, tool text COLLATE "C" NOT NULL,
  caller text COLLATE "C" NOT NULL, types text COLLATE "C" NOT NULL, n bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hist numeric NOT NULL, dims_key uuid NOT NULL, PRIMARY KEY (project, bucket, dims_key)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE dim_month (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, dataset text COLLATE "C" NOT NULL, grp text COLLATE "C" NOT NULL, principal text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL, origin text COLLATE "C" NOT NULL, client text COLLATE "C" NOT NULL, tag text COLLATE "C" NOT NULL, method text COLLATE "C" NOT NULL,
  route text COLLATE "C" NOT NULL, status bigint NOT NULL, cache text COLLATE "C" NOT NULL, fw text COLLATE "C" NOT NULL, tool text COLLATE "C" NOT NULL,
  caller text COLLATE "C" NOT NULL, types text COLLATE "C" NOT NULL, n bigint NOT NULL, ms_sum double precision NOT NULL, ms_max double precision NOT NULL,
  bytes bigint NOT NULL, hist numeric NOT NULL, dims_key uuid NOT NULL, PRIMARY KEY (project, bucket, dims_key)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
