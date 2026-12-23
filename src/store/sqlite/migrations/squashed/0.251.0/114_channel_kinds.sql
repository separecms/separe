-- TES-889: a channel's kind says what it is: slack, teams, discord, google_chat, webhook (signed JSON), email, sms. The
-- webhook kind's config.format becomes the kind; a chat app channel (config connectionId and space) is a google_chat
-- channel that posts through the project's chat connection.
-- Twin: src/store/postgres/migrations/114_channel_kinds.sql (Postgres replaces the CHECK constraint).
--
-- SQLite cannot change a CHECK constraint: the table is rebuilt (foreign keys are off while migrations run).

CREATE TABLE notification_channels_rebuilt (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('slack','teams','discord','google_chat','webhook','email','sms')),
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
INSERT INTO notification_channels_rebuilt (id, organization_id, project_id, name, kind, config, secrets, enabled, paused_at, paused_reason, consecutive_failures, last_sent_at,
  last_failed_at, last_error, created_by, created_at, updated_at)
  SELECT id, organization_id, project_id, name,
  CASE WHEN kind = 'chat' THEN 'google_chat'
       WHEN kind = 'webhook' AND json_extract(config, '$.format') IN ('slack','teams','discord','google_chat') THEN json_extract(config, '$.format')
       ELSE kind END,
  json_remove(config, '$.format'), secrets, enabled, paused_at, paused_reason, consecutive_failures, last_sent_at,
  last_failed_at, last_error, created_by, created_at, updated_at FROM notification_channels;
DROP TABLE notification_channels;
ALTER TABLE notification_channels_rebuilt RENAME TO notification_channels;
CREATE INDEX notification_channels_project ON notification_channels (project_id);
CREATE INDEX notification_channels_organization ON notification_channels (organization_id);
