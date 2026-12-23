-- A release's summary (TES-770): what the release adds, changes and removes, in words people read before it publishes.
-- Drafted by the AI from the release's versions ("Write summary") or written by hand, then edited and stored here
-- (JSON: { text, unreadable, draftedAt, draftedBy, model, updatedAt, updatedBy }). NULL: no summary.
-- Twin: src/store/postgres/migrations/050_release_summary.sql.
ALTER TABLE releases ADD COLUMN summary TEXT;
