-- Remote carets and selections (TES-434 leftovers, 2026-11-25): where a person's caret or selection is inside a
-- Portable Text field, so the others see it in their editor (src/live/presence.ts; docs/guides/collaboration.md).
-- Twin: src/store/postgres/migrations/017_presence_selection.sql.
--
-- JSON text { "anchor": { "block", "child"?, "offset" }, "focus": { … } }: block and span keys and an offset, so it
-- survives edits elsewhere in the text. Set only with a path (the Portable Text field); NULL otherwise. Validated and
-- capped by the heartbeat; never history, gone with the row.
ALTER TABLE presence ADD COLUMN selection TEXT;
