-- The notifications module (src/notifications/): admin-defined rules that send chosen activity of the instance, an
-- organization or a project to channels outside Separe. A channel is a destination: a webhook (Google Chat, Slack,
-- Microsoft Teams, Discord or signed JSON), email addresses (through the email pipeline) or SMS numbers (Twilio,
-- Vonage or a generic HTTP gateway). Its credentials and the webhook URL live sealed in `secrets` (src/lib/secrets.ts);
-- `config` has the rest. A rule (`filters`: the activity filter grammar, src/activity/match.ts) names its channels,
-- a message template, a burst window, a per-hour limit and quiet hours. Deliveries are a durable queue
-- (src/lib/queue.ts): one row per message to one channel, `events` the activity ids it carries; rows of one burst
-- share `batch_key` while they wait. A level's rows have organization_id or project_id set (both null: the instance).
-- Twin: src/store/postgres/migrations/072_notification_channels.sql.
CREATE TABLE notification_channels (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('webhook','email','sms')),
  config TEXT NOT NULL DEFAULT '{}',
  secrets TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  paused_at TEXT,
  paused_reason TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_sent_at TEXT,
  last_failed_at TEXT,
  last_error TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX notification_channels_project ON notification_channels (project_id);
CREATE INDEX notification_channels_organization ON notification_channels (organization_id);
CREATE TABLE notification_rules (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  filters TEXT NOT NULL DEFAULT '{}',
  channels TEXT NOT NULL DEFAULT '[]',
  template TEXT,
  batch_seconds INTEGER NOT NULL DEFAULT 0,
  max_per_hour INTEGER,
  quiet_hours TEXT,
  include_private INTEGER NOT NULL DEFAULT 0,
  last_matched_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX notification_rules_project ON notification_rules (project_id);
CREATE INDEX notification_rules_organization ON notification_rules (organization_id);
CREATE TABLE notification_deliveries (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  rule_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','sent','failed','skipped')),
  batch_key TEXT,
  events TEXT NOT NULL DEFAULT '[]',
  event_count INTEGER NOT NULL DEFAULT 1,
  message TEXT NOT NULL,
  test INTEGER NOT NULL DEFAULT 0,
  units INTEGER NOT NULL DEFAULT 0,
  progress TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until INTEGER,
  last_status INTEGER,
  last_error TEXT,
  last_response TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX notification_deliveries_due ON notification_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX notification_deliveries_channel ON notification_deliveries (channel_id, created_at);
CREATE INDEX notification_deliveries_rule ON notification_deliveries (rule_id, created_at);
CREATE INDEX notification_deliveries_batch ON notification_deliveries (batch_key) WHERE status = 'pending';
