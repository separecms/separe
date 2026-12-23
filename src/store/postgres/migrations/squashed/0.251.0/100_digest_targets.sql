-- TES-819 (workstreams 4 and 5): a digest's channel targets and its AI summary in the history (src/digest/).
-- A delivery row is a person's copy (target NULL) or a target's (target = its key, `channel:<id>` or
-- `chat:<connection>:<space>`, also stored in user_id so the target's period starts at its last sent copy). `summary`
-- is what became of the copy's AI summary: NULL (none asked), `written`, or the plain line the copy carried instead.
-- A run counts its AI calls and their cost (one call per distinct copy).
-- Twin: src/store/sqlite/migrations/100_digest_targets.sql.
ALTER TABLE digest_deliveries ADD COLUMN target TEXT;
ALTER TABLE digest_deliveries ADD COLUMN summary TEXT;
ALTER TABLE digest_runs ADD COLUMN ai_calls BIGINT NOT NULL DEFAULT 0;
ALTER TABLE digest_runs ADD COLUMN ai_usd DOUBLE PRECISION NOT NULL DEFAULT 0;
