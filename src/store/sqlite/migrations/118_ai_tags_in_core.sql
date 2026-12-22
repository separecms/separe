-- TES-892: the plugin `ai-assets` keeps image generation; alt text, tags and focal points are the core's.
--   - asset_ai_tags: images waiting for AI tags after an upload, and the tags suggested for an editor (src/media/ai-tags.ts).
--   - the plugin's project options uploadTags, maxTags and maxAutoTagsPerDay become settings.media.aiTags (onUpload, max,
--     perDay). Tagging on upload stays on only where it ran: the plugin is on for the project at every level, and it is
--     installed in Server admin or tagged an upload in the last 14 days (a plugin of the config file leaves no other trace).
--   - tags that wait for an editor move; the plugin's waiting tag jobs become waiting images; perLocaleAltText goes.
--   - the plugin's three tools for this are gone: out of the policies of tokens and OAuth codes, AI agents and templates.
-- Twin: src/store/postgres/migrations/118_ai_tags_in_core.sql.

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
  lease_until INTEGER, -- epoch ms (src/lib/queue.ts)
  tagged_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (dataset_id, asset_id)
);
CREATE INDEX asset_ai_tags_due ON asset_ai_tags (status, next_attempt_at);
CREATE INDEX asset_ai_tags_day ON asset_ai_tags (project_id, tagged_at);

INSERT INTO asset_ai_tags (id, project_id, dataset_id, asset_id, status, tags, model, tagged_at, created_at)
SELECT 'ait_' || lower(hex(randomblob(10))), k.project_id, d.id, substr(k.key, length('tags:' || d.name || ':') + 1), 'done', k.value -> '$.tags', json_extract(k.value, '$.model'), k.updated_at, k.updated_at
FROM plugin_kv AS k JOIN datasets AS d ON d.project_id = k.project_id AND substr(k.key, 1, length('tags:' || d.name || ':')) = 'tags:' || d.name || ':'
WHERE k.plugin = 'ai-assets' AND json_valid(k.value) AND json_type(k.value, '$.tags') = 'array';
DELETE FROM plugin_kv WHERE plugin = 'ai-assets' AND key LIKE 'tags:%';

INSERT INTO asset_ai_tags (id, project_id, dataset_id, asset_id, status, tags, run_as, attempts, next_attempt_at, created_at)
SELECT 'ait_' || lower(hex(randomblob(10))), j.project_id, d.id, json_extract(j.payload, '$.assetId'), 'waiting', '[]', j.run_as, j.attempts, COALESCE(j.next_attempt_at, j.created_at), j.created_at
FROM plugin_jobs AS j JOIN datasets AS d ON d.project_id = j.project_id AND d.name = j.dataset
WHERE j.plugin = 'ai-assets' AND j.name = 'tags' AND j.status = 'pending' AND json_valid(j.payload) AND json_type(j.payload, '$.assetId') = 'text'
ON CONFLICT (dataset_id, asset_id) DO NOTHING;
DELETE FROM plugin_jobs WHERE plugin = 'ai-assets' AND name = 'tags';

UPDATE projects SET settings = json_patch(settings, json_object('media', json_object('aiTags', json_object(
    'onUpload', CASE WHEN json_extract(settings, '$.plugins."ai-assets".options.uploadTags') IN ('suggest', 'apply')
        AND COALESCE(json_extract(settings, '$.plugins."ai-assets".enabled'), 1) = 1
        AND NOT EXISTS (SELECT 1 FROM organizations AS o WHERE o.id = projects.organization_id AND json_valid(o.settings) AND json_extract(o.settings, '$.plugins."ai-assets"') = 0)
        AND NOT EXISTS (SELECT 1 FROM meta AS m WHERE m.key = 'instance.plugins' AND json_valid(m.value) AND json_extract(m.value, '$."ai-assets"') = 0)
        AND ((json_extract(settings, '$.plugins."ai-assets".enabled') = 1 AND EXISTS (SELECT 1 FROM meta AS m WHERE m.key = 'instance.plugin-settings' AND json_valid(m.value) AND json_extract(m.value, '$."ai-assets".installed') = 1))
          OR EXISTS (SELECT 1 FROM plugin_kv AS k WHERE k.project_id = projects.id AND k.plugin = 'ai-assets' AND k.key >= 'usage:' || strftime('%Y-%m-%d', 'now', '-14 days') AND k.key < 'usage:a' AND json_valid(k.value) AND json_extract(k.value, '$.autoTags') > 0))
      THEN json_extract(settings, '$.plugins."ai-assets".options.uploadTags') END,
    'max', CASE WHEN json_extract(settings, '$.plugins."ai-assets".options.maxTags') BETWEEN 1 AND 15 THEN CAST(ROUND(json_extract(settings, '$.plugins."ai-assets".options.maxTags')) AS INTEGER) END,
    'perDay', CASE WHEN json_extract(settings, '$.plugins."ai-assets".options.maxAutoTagsPerDay') BETWEEN 0 AND 100000 THEN CAST(ROUND(json_extract(settings, '$.plugins."ai-assets".options.maxAutoTagsPerDay')) AS INTEGER) END))))
WHERE json_valid(settings) AND (json_type(settings, '$.plugins."ai-assets".options.uploadTags') IS NOT NULL OR json_type(settings, '$.plugins."ai-assets".options.maxTags') IS NOT NULL OR json_type(settings, '$.plugins."ai-assets".options.maxAutoTagsPerDay') IS NOT NULL);
UPDATE projects SET settings = json_remove(settings, '$.media.aiTags') WHERE json_valid(settings) AND settings -> '$.media.aiTags' = '{}';
UPDATE projects SET settings = json_remove(settings, '$.plugins."ai-assets".options.uploadTags', '$.plugins."ai-assets".options.maxTags', '$.plugins."ai-assets".options.maxAutoTagsPerDay', '$.plugins."ai-assets".options.perLocaleAltText')
WHERE json_valid(settings) AND json_type(settings, '$.plugins."ai-assets".options') = 'object';

CREATE TEMP TABLE removed_agent_tools (name TEXT PRIMARY KEY);
INSERT INTO removed_agent_tools (name) VALUES ('ai_assets_describe_image'), ('ai_assets_suggest_tags'), ('ai_assets_suggest_hotspot');

-- Policies: the removed names out.
UPDATE api_tokens SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_object('requireApproval', json_group_array(k.value)) END
  FROM (SELECT e.value FROM json_each(api_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(api_tokens.agent_policy, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE personal_tokens SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_object('requireApproval', json_group_array(k.value)) END
  FROM (SELECT e.value FROM json_each(personal_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(personal_tokens.agent_policy, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE organization_tokens SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_object('requireApproval', json_group_array(k.value)) END
  FROM (SELECT e.value FROM json_each(organization_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(organization_tokens.agent_policy, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE oauth_codes SET policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_object('requireApproval', json_group_array(k.value)) END
  FROM (SELECT e.value FROM json_each(oauth_codes.policy, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(policy) AND json_type(policy, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(oauth_codes.policy, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));

-- AI agents: the ask-first list, the tools allowed and denied beyond the toolsets, the trust per action.
UPDATE ai_agents SET require_approval = (
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agents.require_approval) AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(require_approval) AND json_type(require_approval) = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agents.require_approval) AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agents SET tools = json_set(tools, '$.allow', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agents.tools, '$.allow') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(tools) AND json_type(tools, '$.allow') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agents.tools, '$.allow') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agents SET tools = json_set(tools, '$.deny', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agents.tools, '$.deny') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(tools) AND json_type(tools, '$.deny') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agents.tools, '$.deny') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agents SET trust = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_group_object(e.key, e.value) END
  FROM json_each(ai_agents.trust) AS e WHERE e.key NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE json_valid(trust) AND json_type(trust) = 'object'
  AND EXISTS (SELECT 1 FROM json_each(ai_agents.trust) AS o WHERE o.key IN (SELECT name FROM removed_agent_tools));

-- The organizations' agent templates.
UPDATE ai_agent_templates SET data = json_set(data, '$.requireApproval', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agent_templates.data, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(data) AND json_type(data, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agent_templates.data, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agent_templates SET data = json_set(data, '$.tools.allow', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agent_templates.data, '$.tools.allow') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(data) AND json_type(data, '$.tools.allow') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agent_templates.data, '$.tools.allow') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agent_templates SET data = json_set(data, '$.tools.deny', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agent_templates.data, '$.tools.deny') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(data) AND json_type(data, '$.tools.deny') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agent_templates.data, '$.tools.deny') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));

DROP TABLE removed_agent_tools;
