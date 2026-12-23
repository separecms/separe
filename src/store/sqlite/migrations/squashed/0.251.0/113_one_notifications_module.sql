-- TES-889: the modules notifications, digests and chat become one module, notifications. It is on where any of the three was on.
-- What belonged to one that was off there is paused (src/notifications/pause.ts), so an upgrade starts nothing:
--   notifications  the rules, and the automations' messages to channels
--   digests        the defined digests
--   chat           the chat app
-- A pause is stored only where there is something to pause. A digest that named a channel while notifications was off
-- failed to send; its channels are paused themselves, since the digests of that place go on.
-- Pauses of digests (meta digests:paused:<level>[:<id>]) move to the common key notifications:paused:digests:<level>[:<id>].
-- Twin: src/store/postgres/migrations/113_one_notifications_module.sql.

-- The switches of notifications, digests, chat become the switch of notifications (scripts/merge-modules.mjs; the rule: src/lib/switch-merge.ts).
CREATE TABLE switch_merge (level TEXT NOT NULL, id TEXT NOT NULL, part TEXT NOT NULL, was_on INTEGER NOT NULL, own INTEGER NOT NULL, held INTEGER NOT NULL, base INTEGER NOT NULL, PRIMARY KEY (level, id, part));
INSERT INTO switch_merge (level, id, part, was_on, own, held, base)
SELECT 'instance', '', part, is_on, is_on, CASE WHEN any_on = 1 AND is_on = 0 THEN 1 ELSE 0 END, CASE WHEN any_on = 1 THEN is_on ELSE 1 END FROM (
  SELECT p.*, MAX(is_on) OVER () AS any_on FROM (
    SELECT 'notifications' AS part, COALESCE((SELECT CASE json_type(m.value, '$.notifications') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value)), 0) AS is_on UNION ALL
    SELECT 'digests' AS part, COALESCE((SELECT CASE json_type(m.value, '$.digests') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value)), 0) AS is_on UNION ALL
    SELECT 'chat' AS part, COALESCE((SELECT CASE json_type(m.value, '$.chat') WHEN 'true' THEN 1 WHEN 'false' THEN 0 END FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value)), 0) AS is_on
  ) p
) x;
INSERT INTO switch_merge (level, id, part, was_on, own, held, base)
SELECT 'organization', id, part, was_on, own, CASE WHEN any_own = 1 THEN off ELSE 0 END, CASE WHEN any_own = 1 THEN own ELSE base END FROM (
  SELECT x.*, MAX(own) OVER (PARTITION BY id) AS any_own FROM (
    SELECT y.*, CASE WHEN base = 1 AND off = 0 THEN 1 ELSE 0 END AS own, CASE WHEN above_on = 1 AND off = 0 THEN 1 ELSE 0 END AS was_on FROM (
      SELECT o.id, a.part, a.was_on AS above_on, a.base, CASE WHEN json_type(o.settings, '$.modules.' || a.part) = 'false' THEN 1 ELSE 0 END AS off
      FROM organizations o JOIN switch_merge a ON a.level = 'instance'
    ) y
  ) x
) z;
INSERT INTO switch_merge (level, id, part, was_on, own, held, base)
SELECT 'project', id, part, was_on, own, CASE WHEN any_own = 1 THEN off ELSE 0 END, CASE WHEN any_own = 1 THEN own ELSE base END FROM (
  SELECT x.*, MAX(own) OVER (PARTITION BY id) AS any_own FROM (
    SELECT y.*, CASE WHEN base = 1 AND off = 0 THEN 1 ELSE 0 END AS own, CASE WHEN above_on = 1 AND off = 0 THEN 1 ELSE 0 END AS was_on FROM (
      SELECT p.id, a.part, a.was_on AS above_on, a.base, CASE WHEN json_type(p.settings, '$.modules.' || a.part) = 'false' THEN 1 ELSE 0 END AS off
      FROM projects p JOIN switch_merge a ON a.level = 'organization' AND a.id = p.organization_id
    ) y
  ) x
) z;

DELETE FROM meta WHERE key = 'instance.modules' AND value = 'null';
UPDATE meta SET value = json_remove(value, '$.notifications', '$.digests', '$.chat') WHERE key = 'instance.modules' AND json_valid(value) AND json_type(value) = 'object';
INSERT INTO meta (key, value) SELECT 'instance.modules', '{}' WHERE (SELECT MAX(own) FROM switch_merge WHERE level = 'instance') = 1 ON CONFLICT (key) DO NOTHING;
UPDATE meta SET value = json_set(value, '$.notifications', json('true')) WHERE key = 'instance.modules' AND json_valid(value) AND json_type(value) = 'object' AND (SELECT MAX(own) FROM switch_merge WHERE level = 'instance') = 1;
DELETE FROM meta WHERE key = 'instance.modules' AND value = '{}';
UPDATE organizations SET settings = json_remove(settings, '$.modules.notifications', '$.modules.digests', '$.modules.chat') WHERE json_type(settings, '$.modules') = 'object';
UPDATE organizations SET settings = json_set(settings, '$.modules.notifications', json('false'))
WHERE json_type(settings, '$.modules') = 'object' AND id IN (SELECT id FROM switch_merge WHERE level = 'organization' GROUP BY id HAVING MAX(own) = 0);
UPDATE organizations SET settings = json_remove(settings, '$.modules') WHERE json_extract(settings, '$.modules') = '{}';
UPDATE projects SET settings = json_remove(settings, '$.modules.notifications', '$.modules.digests', '$.modules.chat') WHERE json_type(settings, '$.modules') = 'object';
UPDATE projects SET settings = json_set(settings, '$.modules.notifications', json('false'))
WHERE json_type(settings, '$.modules') = 'object' AND id IN (SELECT id FROM switch_merge WHERE level = 'project' GROUP BY id HAVING MAX(own) = 0);
UPDATE projects SET settings = json_remove(settings, '$.modules') WHERE json_extract(settings, '$.modules') = '{}';

UPDATE meta SET key = 'notifications:paused:digests:' || substr(key, 16) WHERE key LIKE 'digests:paused:%';

INSERT INTO meta (key, value)
SELECT 'notifications:paused:' || CASE s.part WHEN 'notifications' THEN 'rules' ELSE s.part END || ':' || s.level || CASE WHEN s.id = '' THEN '' ELSE ':' || s.id END, json_object('until', NULL, 'by', NULL, 'at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'reason', 'upgrade')
FROM switch_merge s
WHERE s.held = 1 AND (
  (s.part = 'notifications' AND EXISTS (SELECT 1 FROM notification_channels))
  OR (s.part = 'digests' AND EXISTS (SELECT 1 FROM digests d LEFT JOIN projects p ON p.id = d.project_id
    WHERE s.level = 'instance' OR (s.level = 'organization' AND s.id = COALESCE(p.organization_id, d.organization_id)) OR (s.level = 'project' AND s.id = d.project_id)))
  OR (s.part = 'chat' AND EXISTS (SELECT 1 FROM chat_connections c LEFT JOIN projects p ON p.id = c.project_id
    WHERE s.level = 'instance' OR (s.level = 'organization' AND s.id = COALESCE(p.organization_id, c.organization_id)) OR (s.level = 'project' AND s.id = c.project_id)))
)
ON CONFLICT (key) DO UPDATE SET value = excluded.value;

UPDATE notification_channels SET paused_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), paused_reason = 'Paused by an upgrade: the notifications module was off here, so the digests that name this channel sent nothing to it. Resume it to let them.'
WHERE paused_at IS NULL AND id IN (
  SELECT json_extract(t.value, '$.channel') FROM digests d
  JOIN switch_merge n ON n.part = 'notifications' AND n.was_on = 0 AND n.id = COALESCE(d.project_id, d.organization_id, '')
  JOIN switch_merge g ON g.part = 'digests' AND g.was_on = 1 AND g.level = n.level AND g.id = n.id
  CROSS JOIN json_each(d.definition, '$.targets') t
);

DROP TABLE switch_merge;
