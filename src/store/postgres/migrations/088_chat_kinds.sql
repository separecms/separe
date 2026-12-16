-- Chat channels (TES-833): two allowed values. ai_runs.trigger gets 'chat' (an assistant turn asked from a team chat,
-- so the runs list filters by it), and notification_channels.kind gets 'chat' (the notifications module posts through a
-- chat connection's app, config { connectionId, space }).
-- Twin: src/store/sqlite/migrations/088_chat_kinds.sql (SQLite rebuilds the two tables).
ALTER TABLE ai_runs DROP CONSTRAINT ai_runs_trigger_check;
ALTER TABLE ai_runs ADD CONSTRAINT ai_runs_trigger_check CHECK (trigger IN ('studio','mcp','api','automation','schedule','chat'));
ALTER TABLE notification_channels DROP CONSTRAINT notification_channels_kind_check;
ALTER TABLE notification_channels ADD CONSTRAINT notification_channels_kind_check CHECK (kind IN ('webhook','email','sms','chat'));
