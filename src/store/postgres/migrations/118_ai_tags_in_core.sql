-- TES-892: the plugin `ai-assets` keeps image generation; alt text, tags and focal points are the core's.
--   - asset_ai_tags: images waiting for AI tags after an upload, and the tags suggested for an editor (src/media/ai-tags.ts).
--   - the plugin's project options uploadTags, maxTags and maxAutoTagsPerDay become settings.media.aiTags (onUpload, max,
--     perDay). Tagging on upload stays on only where it ran: the plugin is on for the project at every level, and it is
--     installed in Server admin or tagged an upload in the last 14 days (a plugin of the config file leaves no other trace).
--   - tags that wait for an editor move; the plugin's waiting tag jobs become waiting images; perLocaleAltText goes.
--   - the plugin's three tools for this are gone: out of the policies of tokens and OAuth codes, AI agents and templates.
-- Twin: src/store/sqlite/migrations/118_ai_tags_in_core.sql.

CREATE TABLE asset_ai_tags (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'done')),
  tags TEXT NOT NULL, -- JSON array: what an editor has not added or dismissed yet
  model TEXT,
  run_as TEXT, -- JSON: the uploader, while the image waits (src/plugins/jobs.ts RunAs)
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until BIGINT, -- epoch ms (src/lib/queue.ts)
  tagged_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (dataset_id, asset_id)
);
CREATE INDEX asset_ai_tags_due ON asset_ai_tags (status, next_attempt_at);
CREATE INDEX asset_ai_tags_day ON asset_ai_tags (project_id, tagged_at);

INSERT INTO asset_ai_tags (id, project_id, dataset_id, asset_id, status, tags, model, tagged_at, created_at)
SELECT 'ait_' || substr(md5(k.project_id || ' ' || k.key), 1, 20), k.project_id, d.id, substr(k.key, length('tags:' || d.name || ':') + 1), 'done', (k.value::jsonb -> 'tags')::text, k.value::jsonb ->> 'model', k.updated_at, k.updated_at
FROM plugin_kv AS k JOIN datasets AS d ON d.project_id = k.project_id AND substr(k.key, 1, length('tags:' || d.name || ':')) = 'tags:' || d.name || ':'
WHERE k.plugin = 'ai-assets' AND CASE WHEN k.value LIKE '{%' THEN jsonb_typeof(k.value::jsonb -> 'tags') = 'array' ELSE false END;
DELETE FROM plugin_kv WHERE plugin = 'ai-assets' AND key LIKE 'tags:%';

INSERT INTO asset_ai_tags (id, project_id, dataset_id, asset_id, status, tags, run_as, attempts, next_attempt_at, created_at)
SELECT 'ait_' || substr(md5(j.id), 1, 20), j.project_id, d.id, j.payload::jsonb ->> 'assetId', 'waiting', '[]', j.run_as, j.attempts, COALESCE(j.next_attempt_at, j.created_at), j.created_at
FROM plugin_jobs AS j JOIN datasets AS d ON d.project_id = j.project_id AND d.name = j.dataset
WHERE j.plugin = 'ai-assets' AND j.name = 'tags' AND j.status = 'pending' AND CASE WHEN j.payload LIKE '{%' THEN jsonb_typeof(j.payload::jsonb -> 'assetId') = 'string' ELSE false END
ON CONFLICT (dataset_id, asset_id) DO NOTHING;
DELETE FROM plugin_jobs WHERE plugin = 'ai-assets' AND name = 'tags';

CREATE TEMP TABLE ai_tag_projects (id TEXT PRIMARY KEY, organization_id TEXT, plugin JSONB NOT NULL);
INSERT INTO ai_tag_projects (id, organization_id, plugin)
SELECT id, organization_id, plugin FROM (SELECT id, organization_id, CASE WHEN settings LIKE '{%' THEN settings::jsonb -> 'plugins' -> 'ai-assets' END AS plugin FROM projects) AS p
WHERE jsonb_typeof(plugin -> 'options') = 'object';
UPDATE projects SET settings = jsonb_set(settings::jsonb, '{media}', COALESCE(settings::jsonb -> 'media', '{}') || jsonb_build_object('aiTags', n.tags))::text
FROM (
  SELECT t.id, jsonb_strip_nulls(jsonb_build_object(
    'onUpload', CASE WHEN t.plugin -> 'options' ->> 'uploadTags' IN ('suggest', 'apply')
        AND COALESCE(t.plugin ->> 'enabled', 'true') = 'true'
        AND NOT EXISTS (SELECT 1 FROM organizations AS o WHERE o.id = t.organization_id AND CASE WHEN o.settings LIKE '{%' THEN o.settings::jsonb -> 'plugins' ->> 'ai-assets' = 'false' ELSE false END)
        AND NOT EXISTS (SELECT 1 FROM meta AS m WHERE m.key = 'instance.plugins' AND CASE WHEN m.value LIKE '{%' THEN m.value::jsonb ->> 'ai-assets' = 'false' ELSE false END)
        AND ((t.plugin ->> 'enabled' = 'true' AND EXISTS (SELECT 1 FROM meta AS m WHERE m.key = 'instance.plugin-settings' AND CASE WHEN m.value LIKE '{%' THEN m.value::jsonb -> 'ai-assets' ->> 'installed' = 'true' ELSE false END))
          OR EXISTS (SELECT 1 FROM plugin_kv AS k WHERE k.project_id = t.id AND k.plugin = 'ai-assets' AND k.key COLLATE "C" >= 'usage:' || to_char((now() AT TIME ZONE 'UTC') - interval '14 days', 'YYYY-MM-DD') AND k.key COLLATE "C" < 'usage:a' AND CASE WHEN k.value LIKE '{%' THEN (k.value::jsonb ->> 'autoTags')::numeric > 0 ELSE false END))
      THEN t.plugin -> 'options' ->> 'uploadTags' END,
    'max', CASE WHEN jsonb_typeof(t.plugin -> 'options' -> 'maxTags') = 'number' THEN CASE WHEN (t.plugin -> 'options' ->> 'maxTags')::numeric BETWEEN 1 AND 15 THEN ROUND((t.plugin -> 'options' ->> 'maxTags')::numeric)::integer END END,
    'perDay', CASE WHEN jsonb_typeof(t.plugin -> 'options' -> 'maxAutoTagsPerDay') = 'number' THEN CASE WHEN (t.plugin -> 'options' ->> 'maxAutoTagsPerDay')::numeric BETWEEN 0 AND 100000 THEN ROUND((t.plugin -> 'options' ->> 'maxAutoTagsPerDay')::numeric)::integer END END)) AS tags
  FROM ai_tag_projects AS t
) AS n WHERE n.id = projects.id AND n.tags <> '{}';
UPDATE projects SET settings = (settings::jsonb #- '{plugins,ai-assets,options,uploadTags}' #- '{plugins,ai-assets,options,maxTags}' #- '{plugins,ai-assets,options,maxAutoTagsPerDay}' #- '{plugins,ai-assets,options,perLocaleAltText}')::text
WHERE id IN (SELECT id FROM ai_tag_projects);
DROP TABLE ai_tag_projects;

CREATE TEMP TABLE removed_agent_tools (name TEXT PRIMARY KEY);
INSERT INTO removed_agent_tools (name) VALUES ('ai_assets_describe_image'), ('ai_assets_suggest_tags'), ('ai_assets_suggest_hotspot');

-- Policies: the removed names out.
UPDATE api_tokens AS x SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_build_object('requireApproval', jsonb_agg(e.value ORDER BY e.pos))::text END
  FROM jsonb_array_elements(x.agent_policy::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN x.agent_policy LIKE '{%' THEN jsonb_typeof(x.agent_policy::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.agent_policy::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE personal_tokens AS x SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_build_object('requireApproval', jsonb_agg(e.value ORDER BY e.pos))::text END
  FROM jsonb_array_elements(x.agent_policy::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN x.agent_policy LIKE '{%' THEN jsonb_typeof(x.agent_policy::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.agent_policy::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE organization_tokens AS x SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_build_object('requireApproval', jsonb_agg(e.value ORDER BY e.pos))::text END
  FROM jsonb_array_elements(x.agent_policy::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN x.agent_policy LIKE '{%' THEN jsonb_typeof(x.agent_policy::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.agent_policy::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE oauth_codes AS x SET policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_build_object('requireApproval', jsonb_agg(e.value ORDER BY e.pos))::text END
  FROM jsonb_array_elements(x.policy::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN x.policy LIKE '{%' THEN jsonb_typeof(x.policy::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.policy::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;

-- AI agents: the ask-first list, the tools allowed and denied beyond the toolsets, the trust per action.
UPDATE ai_agents AS a SET require_approval = COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(a.require_approval::jsonb) WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb)::text
WHERE CASE WHEN a.require_approval LIKE '[%' THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(a.require_approval::jsonb) AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agents AS a SET tools = jsonb_set(a.tools::jsonb, '{allow}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(a.tools::jsonb -> 'allow') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN a.tools LIKE '{%' THEN jsonb_typeof(a.tools::jsonb -> 'allow') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(a.tools::jsonb -> 'allow') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agents AS a SET tools = jsonb_set(a.tools::jsonb, '{deny}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(a.tools::jsonb -> 'deny') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN a.tools LIKE '{%' THEN jsonb_typeof(a.tools::jsonb -> 'deny') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(a.tools::jsonb -> 'deny') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agents AS a SET trust = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_object_agg(e.key, e.value)::text END
  FROM jsonb_each(a.trust::jsonb) AS e(key, value) WHERE e.key NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN a.trust LIKE '{%' THEN EXISTS (SELECT 1 FROM jsonb_object_keys(a.trust::jsonb) AS o(key) WHERE o.key IN (SELECT name FROM removed_agent_tools))
  ELSE false END;

-- The organizations' agent templates.
UPDATE ai_agent_templates AS t SET data = jsonb_set(t.data::jsonb, '{requireApproval}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(t.data::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN t.data LIKE '{%' THEN jsonb_typeof(t.data::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.data::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agent_templates AS t SET data = jsonb_set(t.data::jsonb, '{tools,allow}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(t.data::jsonb -> 'tools' -> 'allow') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN t.data LIKE '{%' THEN jsonb_typeof(t.data::jsonb -> 'tools' -> 'allow') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.data::jsonb -> 'tools' -> 'allow') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agent_templates AS t SET data = jsonb_set(t.data::jsonb, '{tools,deny}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(t.data::jsonb -> 'tools' -> 'deny') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN t.data LIKE '{%' THEN jsonb_typeof(t.data::jsonb -> 'tools' -> 'deny') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.data::jsonb -> 'tools' -> 'deny') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;

DROP TABLE removed_agent_tools;
