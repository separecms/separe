-- TES-941: the message log of the whole server (src/email/message-log.ts) reads emails and channel messages by time across
-- all projects, and looks up whether an email channel's delivery has an email (the delivery id is a part of the email's
-- idempotency key: notification:<delivery id>:<address>).
-- Twin: src/store/postgres/migrations/128_message_log.sql.
CREATE INDEX email_messages_created ON email_messages (created_at);
CREATE INDEX email_messages_delivery ON email_messages (substr(idempotency_key, 14, 24)) WHERE source = 'channel';
CREATE INDEX notification_deliveries_created ON notification_deliveries (created_at);
