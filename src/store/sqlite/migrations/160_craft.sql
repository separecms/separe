-- Craft, the second surface of the assistant (src/ai/assistant/craft.ts).
-- surface: where a conversation lives, "assistant" (the panel) or "craft" (the Craft screen); it can move from the panel
-- to Craft, never back.
-- plan: the plan the model keeps in a Craft conversation, JSON { "title", "steps": [{ "id", "title", "status", "note"? }] }
-- (at most 20 steps); NULL without one.
ALTER TABLE ai_threads ADD COLUMN surface TEXT NOT NULL DEFAULT 'assistant';
ALTER TABLE ai_threads ADD COLUMN plan TEXT;
-- "craft" is the slug of a built-in agent now: a custom agent that has it gets another one (its first eight id letters).
UPDATE ai_agents SET slug = 'craft-' || LOWER(SUBSTR(id, 5, 8)) WHERE slug = 'craft' AND kind = 'custom';
