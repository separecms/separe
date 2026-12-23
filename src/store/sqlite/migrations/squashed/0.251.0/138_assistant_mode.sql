-- TES-945: how the assistant acts in a conversation (src/ai/assistant/mode.ts): 'do' lets it make safe changes without
-- a click, chosen by the person in the Studio; NULL: it asks before every change.
-- Twin: src/store/postgres/migrations/138_assistant_mode.sql.
ALTER TABLE ai_threads ADD COLUMN mode TEXT;
