-- The assistant's conversation titles (TES-815): where the title came from. NULL: the person's first message (the
-- title until the third turn); 'auto': the model wrote a better one after the third turn; 'kept': that attempt failed
-- and the first title stays; 'person': the person renamed it, and it is never replaced. One attempt per conversation.
-- Twin: src/store/postgres/migrations/053_assistant_title.sql.
ALTER TABLE ai_threads ADD COLUMN title_source TEXT;
