-- TES-889: a channel's kind says what it is: slack, teams, discord, google_chat, webhook (signed JSON), email, sms. The
-- webhook kind's config.format becomes the kind; a chat app channel (config connectionId and space) is a google_chat
-- channel that posts through the project's chat connection.
-- Twin: src/store/sqlite/migrations/114_channel_kinds.sql (SQLite rebuilds the table).
ALTER TABLE notification_channels DROP CONSTRAINT notification_channels_kind_check;
UPDATE notification_channels SET config = (config::jsonb - 'format')::text,
  kind = CASE WHEN kind = 'chat' THEN 'google_chat'
              WHEN kind = 'webhook' AND config::jsonb ->> 'format' IN ('slack','teams','discord','google_chat') THEN config::jsonb ->> 'format'
              ELSE kind END
WHERE kind IN ('webhook', 'chat');
ALTER TABLE notification_channels ADD CONSTRAINT notification_channels_kind_check CHECK (kind IN ('slack','teams','discord','google_chat','webhook','email','sms'));
