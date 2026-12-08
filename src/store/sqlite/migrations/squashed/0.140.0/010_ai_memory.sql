-- AI memory and user preferences (TES-551 M4, 2026-11-25): instructions a person accepted are the only memory
-- (internal/ai-foundation-design.md §7). src/ai/memory.ts; docs/guides/ai-instructions.md#proposed-instructions and
-- docs/guides/ai-assistant.md#your-preferences. Twin: src/store/postgres/migrations/010_ai_memory.sql.
--
-- User-level rows (level user) hold a person's own preferences: scope_id and user_id are the person's id, project_id
-- is null (they apply in every project the person works in). They go with the person (src/ai/memory.ts on account
-- deletion). Pending rows (status pending) are proposals an agent or the assistant made: never in a prompt until a
-- person with the right to edit that level accepts them.
--
-- last_used_at: when the instruction was last part of a compiled prompt or read with read_instruction (written at
-- most every ten minutes per instruction and process). expires_at: after it the instruction is in no prompt; a pending
-- proposal nobody decided is deleted at that time (30 days after it was proposed). proposal: JSON of the proposal
-- { by, byLabel, via, agent?, runId?, threadId?, projectId?, reason?, at, warnings? } (kept after the accept, for the
-- history of where the instruction came from).
ALTER TABLE ai_instructions ADD COLUMN last_used_at TEXT;
ALTER TABLE ai_instructions ADD COLUMN expires_at TEXT;
ALTER TABLE ai_instructions ADD COLUMN proposal TEXT;
CREATE INDEX ai_instructions_user ON ai_instructions (user_id);
CREATE INDEX ai_instructions_status ON ai_instructions (status, expires_at);
