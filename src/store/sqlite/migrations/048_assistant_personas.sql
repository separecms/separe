-- The assistant's personas (TES-777): the persona of a conversation (how the assistant answers; the person's choice,
-- and their last choice is their default) and the persona each message of the person was sent with, so the
-- transcript marks a switch. NULL on rows from before personas and on answers.
-- Twin: src/store/postgres/migrations/048_assistant_personas.sql.
ALTER TABLE ai_threads ADD COLUMN persona TEXT;
ALTER TABLE ai_messages ADD COLUMN persona TEXT;
