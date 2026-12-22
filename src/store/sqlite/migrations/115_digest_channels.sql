-- TES-889: a digest goes to channels only. Each chat space a project's digests named (target {"chat","space"}) becomes a
-- google_chat channel of the project that posts through the same chat connection, and the target names that channel. The
-- digest's history keeps following it, so the period of its next copy goes on from the last one.
-- Twin: src/store/postgres/migrations/115_digest_channels.sql.

CREATE TABLE digest_spaces (project_id TEXT NOT NULL, connection_id TEXT NOT NULL, space TEXT NOT NULL, channel_id TEXT NOT NULL DEFAULT '', PRIMARY KEY (project_id, connection_id, space));
INSERT INTO digest_spaces (project_id, connection_id, space)
SELECT DISTINCT d.project_id, json_extract(t.value, '$.chat'), json_extract(t.value, '$.space') FROM digests d, json_each(d.definition, '$.targets') t
WHERE d.project_id IS NOT NULL AND json_type(t.value, '$.chat') = 'text' AND json_type(t.value, '$.space') = 'text';
UPDATE digest_spaces SET channel_id = 'nch_' || lower(hex(randomblob(10)));

INSERT INTO notification_channels (id, project_id, name, kind, config, created_at, updated_at)
SELECT s.channel_id, s.project_id, substr(COALESCE(c.name, 'Google Chat') || ' ' || s.space, 1, 100), 'google_chat',
  json_object('threads', json('true'), 'connectionId', s.connection_id, 'space', s.space), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM digest_spaces s LEFT JOIN chat_connections c ON c.id = s.connection_id;

UPDATE digests SET definition = json_set(definition, '$.targets', (
  SELECT json_group_array(json(CASE WHEN s.channel_id IS NOT NULL THEN json_object('channel', s.channel_id) ELSE t.value END))
  FROM json_each(digests.definition, '$.targets') t
  LEFT JOIN digest_spaces s ON s.project_id = digests.project_id AND s.connection_id = json_extract(t.value, '$.chat') AND s.space = json_extract(t.value, '$.space')))
WHERE project_id IN (SELECT project_id FROM digest_spaces) AND json_type(definition, '$.targets') = 'array';

UPDATE digest_deliveries SET (user_id, target) = (
  SELECT 'channel:' || s.channel_id, 'channel:' || s.channel_id FROM digests d JOIN digest_spaces s ON s.project_id = d.project_id
  WHERE d.id = digest_deliveries.digest_id AND digest_deliveries.user_id = 'chat:' || s.connection_id || ':' || s.space)
WHERE EXISTS (SELECT 1 FROM digests d JOIN digest_spaces s ON s.project_id = d.project_id
  WHERE d.id = digest_deliveries.digest_id AND digest_deliveries.user_id = 'chat:' || s.connection_id || ':' || s.space);

DROP TABLE digest_spaces;
