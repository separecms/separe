-- TES-633 (0.101): the collaboration settings are fixed defaults now (src/comments/attachments.ts ATTACHMENT_LIMITS:
-- 25 MB and 10 files of the safe kinds; reactions always on; email delivery is each person's choice in Account ›
-- Notifications; anyone with discussions:write starts discussions; a new note is personal; a reminder for a day alone is
-- at 09:00). Server admin › Collaboration and Settings › Collaboration are gone, and so are their stored values.
-- Twin: src/store/postgres/migrations/018_collaboration_settings.sql.
DELETE FROM meta WHERE key = 'instance.collaboration';
UPDATE projects SET settings = json_remove(settings, '$.collaboration') WHERE json_extract(settings, '$.collaboration') IS NOT NULL;
