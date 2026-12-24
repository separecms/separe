-- The day and month rows of the agent (MCP) tool calls and of the firewall decisions.
CREATE TABLE mcp_day (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, tool text COLLATE "C" NOT NULL, credential text COLLATE "C" NOT NULL, cred_kind text COLLATE "C" NOT NULL,
  label text COLLATE "C", outcome text COLLATE "C" NOT NULL, n bigint NOT NULL, ms_sum double precision NOT NULL, PRIMARY KEY (project, bucket, tool, credential, outcome)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE mcp_month (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, tool text COLLATE "C" NOT NULL, credential text COLLATE "C" NOT NULL, cred_kind text COLLATE "C" NOT NULL,
  label text COLLATE "C", outcome text COLLATE "C" NOT NULL, n bigint NOT NULL, ms_sum double precision NOT NULL, PRIMARY KEY (project, bucket, tool, credential, outcome)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE firewall_day (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, source text COLLATE "C" NOT NULL, action text COLLATE "C" NOT NULL, rule text COLLATE "C" NOT NULL,
  n bigint NOT NULL, PRIMARY KEY (project, bucket, source, action, rule)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
CREATE TABLE firewall_month (
  project text COLLATE "C" NOT NULL, bucket bigint NOT NULL, source text COLLATE "C" NOT NULL, action text COLLATE "C" NOT NULL, rule text COLLATE "C" NOT NULL,
  n bigint NOT NULL, PRIMARY KEY (project, bucket, source, action, rule)
) WITH (fillfactor = 85, autovacuum_vacuum_scale_factor = 0.05);
