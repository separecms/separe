-- TES-819: the digests module (src/digest/): digests an administrator defines for a project or an organization.
-- A digest's `definition` (JSON: sections, recipients, schedule, skipWhenEmpty; src/digest/definition.ts) is rendered
-- for each recipient with their own access at every run. `next_run_at` is the next due time (null while disabled);
-- `lease_until` (epoch ms) holds a run while one process renders it. A run is one row per digest and cut-off: the
-- unique key makes exactly one process send it. A delivery is one row per run and recipient (sent, or skipped and
-- why); a person's last sent delivery of a digest starts their next period. A subscription is a person's own choice:
-- `subscribed` to a digest people opt in to, or `unsubscribed` from any digest (an administrator cannot undo it).
-- The personal daily digest keeps notification_digest (src/digest/personal.ts) and needs none of these.
-- Twin: src/store/postgres/migrations/090_digests.sql.
CREATE TABLE digests (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  definition TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  lease_until INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX digests_project ON digests (project_id);
CREATE INDEX digests_organization ON digests (organization_id);
CREATE INDEX digests_due ON digests (next_run_at) WHERE enabled = 1;
CREATE TABLE digest_runs (
  id TEXT PRIMARY KEY,
  digest_id TEXT NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
  cutoff TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('scheduled','manual')),
  started_by TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  recipients INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (digest_id, cutoff)
);
CREATE INDEX digest_runs_started ON digest_runs (digest_id, started_at);
CREATE TABLE digest_deliveries (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES digest_runs(id) ON DELETE CASCADE,
  digest_id TEXT NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  period_from TEXT,
  period_to TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent','skipped_empty','opted_out','unreachable','failed')),
  email_message_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX digest_deliveries_last ON digest_deliveries (digest_id, user_id, period_to);
CREATE INDEX digest_deliveries_run ON digest_deliveries (run_id);
CREATE INDEX digest_deliveries_created ON digest_deliveries (created_at);
CREATE TABLE digest_subscriptions (
  digest_id TEXT NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('subscribed','unsubscribed')),
  at TEXT NOT NULL,
  PRIMARY KEY (digest_id, user_id)
);
CREATE INDEX digest_subscriptions_user ON digest_subscriptions (user_id);
