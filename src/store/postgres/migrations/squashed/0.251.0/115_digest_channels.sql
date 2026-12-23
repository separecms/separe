-- TES-889: a digest goes to channels only. Each chat space a project's digests named (target {"chat","space"}) becomes a
-- google_chat channel of the project that posts through the same chat connection, and the target names that channel. The
-- digest's history keeps following it, so the period of its next copy goes on from the last one.
-- Twin: src/store/sqlite/migrations/115_digest_channels.sql.

CREATE TABLE digest_spaces (project_id TEXT NOT NULL, connection_id TEXT NOT NULL, space TEXT NOT NULL, channel_id TEXT NOT NULL DEFAULT '', PRIMARY KEY (project_id, connection_id, space));
INSERT INTO digest_spaces (project_id, connection_id, space)
SELECT DISTINCT d.project_id, t.value ->> 'chat', t.value ->> 'space' FROM digests d
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(d.definition::jsonb -> 'targets') = 'array' THEN d.definition::jsonb -> 'targets' ELSE '[]'::jsonb END) AS t(value)
WHERE d.project_id IS NOT NULL AND jsonb_typeof(t.value -> 'chat') = 'string' AND jsonb_typeof(t.value -> 'space') = 'string';
UPDATE digest_spaces SET channel_id = 'nch_' || substr(md5(random()::text || clock_timestamp()::text || project_id || connection_id || space), 1, 20);

INSERT INTO notification_channels (id, project_id, name, kind, config, created_at, updated_at)
SELECT s.channel_id, s.project_id, substr(COALESCE(c.name, 'Google Chat') || ' ' || s.space, 1, 100), 'google_chat',
  json_build_object('threads', true, 'connectionId', s.connection_id, 'space', s.space)::text, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
FROM digest_spaces s LEFT JOIN chat_connections c ON c.id = s.connection_id;

UPDATE digests SET definition = jsonb_set(definition::jsonb, '{targets}', (
  SELECT jsonb_agg(CASE WHEN s.channel_id IS NOT NULL THEN jsonb_build_object('channel', s.channel_id) ELSE t.value END ORDER BY t.n)
  FROM jsonb_array_elements(digests.definition::jsonb -> 'targets') WITH ORDINALITY AS t(value, n)
  LEFT JOIN digest_spaces s ON s.project_id = digests.project_id AND s.connection_id = t.value ->> 'chat' AND s.space = t.value ->> 'space'))::text
WHERE project_id IN (SELECT project_id FROM digest_spaces) AND CASE WHEN jsonb_typeof(definition::jsonb -> 'targets') = 'array' THEN jsonb_array_length(definition::jsonb -> 'targets') > 0 ELSE false END;

UPDATE digest_deliveries SET (user_id, target) = (
  SELECT 'channel:' || s.channel_id, 'channel:' || s.channel_id FROM digests d JOIN digest_spaces s ON s.project_id = d.project_id
  WHERE d.id = digest_deliveries.digest_id AND digest_deliveries.user_id = 'chat:' || s.connection_id || ':' || s.space)
WHERE EXISTS (SELECT 1 FROM digests d JOIN digest_spaces s ON s.project_id = d.project_id
  WHERE d.id = digest_deliveries.digest_id AND digest_deliveries.user_id = 'chat:' || s.connection_id || ':' || s.space);

DROP TABLE digest_spaces;
