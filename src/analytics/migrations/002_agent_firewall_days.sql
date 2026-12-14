-- TES-508: day and month rows (UTC) of the agent (MCP) tool calls and of the firewall decisions, like the other hourly
-- rollups' (src/analytics/store.ts, TIER_FAMILIES): an overview over months reads whole months and days from them and
-- only the hours at the edges per hour.
CREATE TABLE IF NOT EXISTS mcp_day (project TEXT NOT NULL, bucket INTEGER NOT NULL, tool TEXT NOT NULL, credential TEXT NOT NULL, cred_kind TEXT NOT NULL, label TEXT, outcome TEXT NOT NULL,
  n INTEGER NOT NULL, ms_sum REAL NOT NULL, PRIMARY KEY (project, bucket, tool, credential, outcome)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mcp_month (project TEXT NOT NULL, bucket INTEGER NOT NULL, tool TEXT NOT NULL, credential TEXT NOT NULL, cred_kind TEXT NOT NULL, label TEXT, outcome TEXT NOT NULL,
  n INTEGER NOT NULL, ms_sum REAL NOT NULL, PRIMARY KEY (project, bucket, tool, credential, outcome)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS firewall_day (project TEXT NOT NULL, bucket INTEGER NOT NULL, source TEXT NOT NULL, action TEXT NOT NULL, rule TEXT NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (project, bucket, source, action, rule)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS firewall_month (project TEXT NOT NULL, bucket INTEGER NOT NULL, source TEXT NOT NULL, action TEXT NOT NULL, rule TEXT NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (project, bucket, source, action, rule)) WITHOUT ROWID;

-- The hours the file has rolled up already (before the watermark, meta tiers_until): the new rows start with the same
-- invariant as the others (each day and month row is the sum of its hours before the watermark). A file without a
-- watermark gets them from its first roll-up, which starts at its oldest hour.
INSERT INTO mcp_day (project, bucket, tool, credential, cred_kind, label, outcome, n, ms_sum)
  SELECT project, (bucket / 86400) * 86400 AS u, tool, credential, max(cred_kind), max(label), outcome, sum(n), sum(ms_sum) FROM mcp_hour
  WHERE bucket < (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'tiers_until') GROUP BY project, u, tool, credential, outcome;
INSERT INTO mcp_month (project, bucket, tool, credential, cred_kind, label, outcome, n, ms_sum)
  SELECT project, CAST(strftime('%s', bucket, 'unixepoch', 'start of month') AS INTEGER) AS u, tool, credential, max(cred_kind), max(label), outcome, sum(n), sum(ms_sum) FROM mcp_hour
  WHERE bucket < (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'tiers_until') GROUP BY project, u, tool, credential, outcome;
INSERT INTO firewall_day (project, bucket, source, action, rule, n)
  SELECT project, (bucket / 86400) * 86400 AS u, source, action, rule, sum(n) FROM firewall_hour
  WHERE bucket < (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'tiers_until') GROUP BY project, u, source, action, rule;
INSERT INTO firewall_month (project, bucket, source, action, rule, n)
  SELECT project, CAST(strftime('%s', bucket, 'unixepoch', 'start of month') AS INTEGER) AS u, source, action, rule, sum(n) FROM firewall_hour
  WHERE bucket < (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'tiers_until') GROUP BY project, u, source, action, rule;
