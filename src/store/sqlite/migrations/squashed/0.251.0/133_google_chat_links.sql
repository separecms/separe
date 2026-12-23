-- TES-955: a linked Google Chat account counts for the connection it was linked through only, as in Slack and Teams.
-- Its workspace becomes "/<connection id>" (src/chat/service.ts, #scope). A link whose connection is gone is deleted:
-- nothing says whom the person trusted, so no other connection gets it, also when the server has one left. The unique
-- key (platform, workspace, platform_user_id) holds: an account had one link, with workspace ''.
-- A person's threads with the Google Chat connections they are not linked through go, as they do when a person unlinks
-- (the assistant's conversations stay in Separe).
-- Twin: src/store/postgres/migrations/133_google_chat_links.sql.
UPDATE chat_links SET workspace = '/' || connection_id
WHERE platform = 'google_chat' AND workspace = '' AND connection_id IN (SELECT id FROM chat_connections WHERE platform = 'google_chat');
DELETE FROM chat_links WHERE platform = 'google_chat' AND workspace = '';
DELETE FROM chat_threads
WHERE connection_id IN (SELECT id FROM chat_connections WHERE platform = 'google_chat')
  AND NOT EXISTS (SELECT 1 FROM chat_links l WHERE l.user_id = chat_threads.user_id AND l.connection_id = chat_threads.connection_id);
