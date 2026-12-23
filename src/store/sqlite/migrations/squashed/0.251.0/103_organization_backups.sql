-- TES-925: the organization backup policy (src/backups/organization.ts). An organization administrator sets the backups of
-- all the organization's projects once. An organization without a row, or with enabled = 0, backs up nothing itself.
--   organization_backup_policies  the schedule (cron, UTC), the targets ("local" or ids of organization_backup_targets),
--                                 the retention, the projects left out ([{ projectId, reason }]) and the last alert sent.
--   organization_backup_targets   where the projects write, each under projects/<project id>/. `secrets` are sealed with
--                                 SEPARE_SECRET_KEY, as in backup_targets.
--   organization_backup_state     per project: its next slot, the last run and the last success. A row belongs to the
--                                 organization the project was in when it was made; the scheduler replaces it after a move.
-- Twin: src/store/postgres/migrations/103_organization_backups.sql.
CREATE TABLE organization_backup_policies (
  organization_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  cron TEXT NOT NULL,
  targets TEXT NOT NULL DEFAULT '[]',
  retention TEXT NOT NULL DEFAULT '{}',
  left_out TEXT NOT NULL DEFAULT '[]',
  last_alert_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE organization_backup_targets (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  config TEXT NOT NULL,
  secrets TEXT NOT NULL DEFAULT '{}',
  encrypt INTEGER NOT NULL DEFAULT 0,
  last_test TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, name)
);
CREATE TABLE organization_backup_state (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  since TEXT NOT NULL,
  next_run_at TEXT,
  last_run_at TEXT,
  last_status TEXT,
  last_error TEXT,
  last_snapshot_id TEXT,
  last_success_at TEXT,
  alerted_at TEXT
);
CREATE INDEX idx_organization_backup_state_due ON organization_backup_state(next_run_at);
CREATE INDEX idx_organization_backup_state_org ON organization_backup_state(organization_id);
