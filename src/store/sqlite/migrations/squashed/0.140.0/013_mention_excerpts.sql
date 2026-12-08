-- The text of a page mention at the time of the mention (TES-482, 0.93): the block a mention of a person is in, as the
-- save that notified wrote it (src/comments/mentions.ts). Twin: src/store/postgres/migrations/013_mention_excerpts.sql.
--
-- `excerpt` is a JSON list of the block's parts: text, and person mentions as { "user": "<id>" } (never a name or an
-- email: names are read by the profile rules when the notifications are listed). At most a few hundred characters.
-- The notification shows it only while the person may still read the page, and the row goes with the document when it
-- is deleted for good. Rows from before have none and show the block's current text, as before.
ALTER TABLE mention_notifications ADD COLUMN excerpt TEXT;
