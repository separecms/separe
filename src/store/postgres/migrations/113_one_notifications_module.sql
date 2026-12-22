-- TES-889: the modules notifications, digests and chat become one module, notifications. It is on where any of the three was on.
-- What belonged to one that was off there is paused (src/notifications/pause.ts), so an upgrade starts nothing:
--   notifications  the rules, and the automations' messages to channels
--   digests        the defined digests
--   chat           the chat app
-- A pause is stored only where there is something to pause. A digest that named a channel while notifications was off
-- failed to send; its channels are paused themselves, since the digests of that place go on.
-- Pauses of digests (meta digests:paused:<level>[:<id>]) move to the common key notifications:paused:digests:<level>[:<id>].
-- Twin: src/store/sqlite/migrations/113_one_notifications_module.sql.

-- The switches of notifications, digests, chat become the switch of notifications (scripts/merge-modules.mjs; the rule: src/lib/switch-merge.ts).
CREATE TABLE switch_merge (level TEXT NOT NULL, id TEXT NOT NULL, part TEXT NOT NULL, was_on INTEGER NOT NULL, own INTEGER NOT NULL, held INTEGER NOT NULL, base INTEGER NOT NULL, PRIMARY KEY (level, id, part));
INSERT INTO switch_merge (level, id, part, was_on, own, held, base)
SELECT 'instance', '', part, is_on, is_on, CASE WHEN any_on = 1 AND is_on = 0 THEN 1 ELSE 0 END, CASE WHEN any_on = 1 THEN is_on ELSE 1 END FROM (
  SELECT p.*, MAX(is_on) OVER () AS any_on FROM (
    SELECT 'notifications' AS part, COALESCE((SELECT CASE m.value::jsonb -> 'notifications' WHEN 'true'::jsonb THEN 1 WHEN 'false'::jsonb THEN 0 END FROM meta m WHERE m.key = 'instance.modules'), 0) AS is_on UNION ALL
    SELECT 'digests' AS part, COALESCE((SELECT CASE m.value::jsonb -> 'digests' WHEN 'true'::jsonb THEN 1 WHEN 'false'::jsonb THEN 0 END FROM meta m WHERE m.key = 'instance.modules'), 0) AS is_on UNION ALL
    SELECT 'chat' AS part, COALESCE((SELECT CASE m.value::jsonb -> 'chat' WHEN 'true'::jsonb THEN 1 WHEN 'false'::jsonb THEN 0 END FROM meta m WHERE m.key = 'instance.modules'), 0) AS is_on
  ) p
) x;
INSERT INTO switch_merge (level, id, part, was_on, own, held, base)
SELECT 'organization', id, part, was_on, own, CASE WHEN any_own = 1 THEN off ELSE 0 END, CASE WHEN any_own = 1 THEN own ELSE base END FROM (
  SELECT x.*, MAX(own) OVER (PARTITION BY id) AS any_own FROM (
    SELECT y.*, CASE WHEN base = 1 AND off = 0 THEN 1 ELSE 0 END AS own, CASE WHEN above_on = 1 AND off = 0 THEN 1 ELSE 0 END AS was_on FROM (
      SELECT o.id, a.part, a.was_on AS above_on, a.base, CASE WHEN o.settings::jsonb -> 'modules' -> a.part = 'false'::jsonb THEN 1 ELSE 0 END AS off
      FROM organizations o JOIN switch_merge a ON a.level = 'instance'
    ) y
  ) x
) z;
INSERT INTO switch_merge (level, id, part, was_on, own, held, base)
SELECT 'project', id, part, was_on, own, CASE WHEN any_own = 1 THEN off ELSE 0 END, CASE WHEN any_own = 1 THEN own ELSE base END FROM (
  SELECT x.*, MAX(own) OVER (PARTITION BY id) AS any_own FROM (
    SELECT y.*, CASE WHEN base = 1 AND off = 0 THEN 1 ELSE 0 END AS own, CASE WHEN above_on = 1 AND off = 0 THEN 1 ELSE 0 END AS was_on FROM (
      SELECT p.id, a.part, a.was_on AS above_on, a.base, CASE WHEN p.settings::jsonb -> 'modules' -> a.part = 'false'::jsonb THEN 1 ELSE 0 END AS off
      FROM projects p JOIN switch_merge a ON a.level = 'organization' AND a.id = p.organization_id
    ) y
  ) x
) z;

DELETE FROM meta WHERE key = 'instance.modules' AND value = 'null';
UPDATE meta SET value = (value::jsonb - 'notifications' - 'digests' - 'chat')::text WHERE key = 'instance.modules' AND CASE WHEN key = 'instance.modules' THEN jsonb_typeof(value::jsonb) = 'object' ELSE false END;
INSERT INTO meta (key, value) SELECT 'instance.modules', '{}' WHERE (SELECT MAX(own) FROM switch_merge WHERE level = 'instance') = 1 ON CONFLICT (key) DO NOTHING;
UPDATE meta SET value = jsonb_set(value::jsonb, '{notifications}', 'true'::jsonb)::text WHERE key = 'instance.modules' AND CASE WHEN key = 'instance.modules' THEN jsonb_typeof(value::jsonb) = 'object' ELSE false END AND (SELECT MAX(own) FROM switch_merge WHERE level = 'instance') = 1;
DELETE FROM meta WHERE key = 'instance.modules' AND value = '{}';
UPDATE organizations SET settings = jsonb_set(settings::jsonb, '{modules}', (settings::jsonb -> 'modules') - 'notifications' - 'digests' - 'chat')::text WHERE jsonb_typeof(settings::jsonb -> 'modules') = 'object';
UPDATE organizations SET settings = jsonb_set(settings::jsonb, '{modules,notifications}', 'false'::jsonb)::text
WHERE jsonb_typeof(settings::jsonb -> 'modules') = 'object' AND id IN (SELECT id FROM switch_merge WHERE level = 'organization' GROUP BY id HAVING MAX(own) = 0);
UPDATE organizations SET settings = (settings::jsonb - 'modules')::text WHERE settings::jsonb -> 'modules' = '{}'::jsonb;
UPDATE projects SET settings = jsonb_set(settings::jsonb, '{modules}', (settings::jsonb -> 'modules') - 'notifications' - 'digests' - 'chat')::text WHERE jsonb_typeof(settings::jsonb -> 'modules') = 'object';
UPDATE projects SET settings = jsonb_set(settings::jsonb, '{modules,notifications}', 'false'::jsonb)::text
WHERE jsonb_typeof(settings::jsonb -> 'modules') = 'object' AND id IN (SELECT id FROM switch_merge WHERE level = 'project' GROUP BY id HAVING MAX(own) = 0);
UPDATE projects SET settings = (settings::jsonb - 'modules')::text WHERE settings::jsonb -> 'modules' = '{}'::jsonb;

UPDATE meta SET key = 'notifications:paused:digests:' || substr(key, 16) WHERE key LIKE 'digests:paused:%';

INSERT INTO meta (key, value)
SELECT 'notifications:paused:' || CASE s.part WHEN 'notifications' THEN 'rules' ELSE s.part END || ':' || s.level || CASE WHEN s.id = '' THEN '' ELSE ':' || s.id END, json_build_object('until', NULL, 'by', NULL, 'at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'reason', 'upgrade')::text
FROM switch_merge s
WHERE s.held = 1 AND (
  (s.part = 'notifications' AND EXISTS (SELECT 1 FROM notification_channels))
  OR (s.part = 'digests' AND EXISTS (SELECT 1 FROM digests d LEFT JOIN projects p ON p.id = d.project_id
    WHERE s.level = 'instance' OR (s.level = 'organization' AND s.id = COALESCE(p.organization_id, d.organization_id)) OR (s.level = 'project' AND s.id = d.project_id)))
  OR (s.part = 'chat' AND EXISTS (SELECT 1 FROM chat_connections c LEFT JOIN projects p ON p.id = c.project_id
    WHERE s.level = 'instance' OR (s.level = 'organization' AND s.id = COALESCE(p.organization_id, c.organization_id)) OR (s.level = 'project' AND s.id = c.project_id)))
)
ON CONFLICT (key) DO UPDATE SET value = excluded.value;

UPDATE notification_channels SET paused_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), paused_reason = 'Paused by an upgrade: the notifications module was off here, so the digests that name this channel sent nothing to it. Resume it to let them.'
WHERE paused_at IS NULL AND id IN (
  SELECT t.value ->> 'channel' FROM digests d
  JOIN switch_merge n ON n.part = 'notifications' AND n.was_on = 0 AND n.id = COALESCE(d.project_id, d.organization_id, '')
  JOIN switch_merge g ON g.part = 'digests' AND g.was_on = 1 AND g.level = n.level AND g.id = n.id
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(d.definition::jsonb -> 'targets') = 'array' THEN d.definition::jsonb -> 'targets' ELSE '[]'::jsonb END) AS t(value)
);

DROP TABLE switch_merge;
