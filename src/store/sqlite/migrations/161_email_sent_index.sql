-- The hourly sending limit counts a project's sent messages since a time before every email (EmailStore.sentSince).
-- Partial: queued, failed and suppressed messages have no sent_at.
CREATE INDEX email_messages_sent ON email_messages (project_id, sent_at) WHERE sent_at IS NOT NULL;
