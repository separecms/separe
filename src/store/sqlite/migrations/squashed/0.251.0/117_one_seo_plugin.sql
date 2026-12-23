-- TES-892: the plugins `geo` (AI visibility) and `og` (Share images) are parts of `seo`: seo.search, seo.ai, seo.images.
-- What a server stored for them moves; nothing that was off turns on, and nothing that was on turns off.
--   - switches: the server's and the organizations' maps and each project's settings. SEO off with AI visibility or share
--     images on becomes seo.search off; all of them off becomes seo off (a part that was off on its own stays off).
--   - project options: one list. geo: siteName → llmsSiteName, training → aiTraining, search → aiSearch; og: siteName →
--     cardSiteName, appliesTo → cardTypes; the same in the options per site, which merge site by site. An imported
--     project of an older server goes through src/plugins/former.ts, which does the same.
--   - the plugins' stored data: crawler hits, the llms.txt history, installed fonts. Neither had secrets or jobs.
--   - the 12 MCP tools, in the policies of tokens and OAuth codes, AI agents, their templates and waiting approvals.
--   - the toolsets geo and og: seo has the tools of all three, so an agent that did not have one of them gets its tools
--     in `deny`, and may do what it could before.
--   - the dashboard widget, the pinned tools, the Structure's tool items and the schema validator geo.citationReady.
-- Saved agent versions and finished approvals are the history and stay. Share cards on disk render again.
-- Twin: src/store/postgres/migrations/117_one_seo_plugin.sql.

CREATE TEMP TABLE seo_tools (pos INTEGER PRIMARY KEY, toolset TEXT NOT NULL, old TEXT NOT NULL, name TEXT NOT NULL);
INSERT INTO seo_tools (pos, toolset, old, name) VALUES
  (1, 'seo', 'seo_audit', 'seo_audit'),
  (2, 'seo', 'seo_meta', 'seo_meta'),
  (3, 'seo', 'seo_sitemap_check', 'seo_sitemap_check'),
  (4, 'seo', 'seo_settings_check', 'seo_settings_check'),
  (5, 'seo', 'seo_configure', 'seo_configure'),
  (6, 'geo', 'geo_audit', 'seo_ai_audit'),
  (7, 'geo', 'geo_llms_txt', 'seo_llms_txt'),
  (8, 'geo', 'geo_llms_txt_update', 'seo_llms_txt_update'),
  (9, 'geo', 'geo_llms_txt_check_site', 'seo_llms_txt_check'),
  (10, 'geo', 'geo_page', 'seo_ai_page'),
  (11, 'geo', 'geo_robots', 'seo_robots'),
  (12, 'geo', 'geo_crawler_hits', 'seo_crawler_hits'),
  (13, 'og', 'og_templates', 'seo_card_templates'),
  (14, 'og', 'og_preview', 'seo_card_preview'),
  (15, 'og', 'og_regenerate', 'seo_card_regenerate'),
  (16, 'og', 'og_configure', 'seo_card_types'),
  (17, 'og', 'og_install_font', 'seo_card_font');

-- Switches of the server and of the organizations.
UPDATE meta SET value = json_patch(json_remove(value, '$.seo', '$.geo', '$.og'), json_object(
    'seo', CASE WHEN COALESCE(json_extract(value, '$.seo'), 1) = 0 AND COALESCE(json_extract(value, '$.geo'), 1) = 0 AND COALESCE(json_extract(value, '$.og'), 1) = 0 THEN json('false') WHEN json_extract(value, '$.seo') = 1 THEN json('true') END,
    'seo.search', CASE WHEN COALESCE(json_extract(value, '$.seo'), 1) = 0 AND NOT (COALESCE(json_extract(value, '$.seo'), 1) = 0 AND COALESCE(json_extract(value, '$.geo'), 1) = 0 AND COALESCE(json_extract(value, '$.og'), 1) = 0) THEN json('false') END,
    'seo.ai', CASE json_extract(value, '$.geo') WHEN 1 THEN json('true') WHEN 0 THEN json('false') END, 'seo.images', CASE json_extract(value, '$.og') WHEN 1 THEN json('true') WHEN 0 THEN json('false') END))
WHERE key = 'instance.plugins' AND json_valid(value) AND (COALESCE(json_extract(value, '$.seo'), 1) = 0 OR json_extract(value, '$.geo') IS NOT NULL OR json_extract(value, '$.og') IS NOT NULL);
UPDATE organizations SET settings = json_patch(json_remove(settings, '$.plugins.seo', '$.plugins.geo', '$.plugins.og'), json_object('plugins', json_object(
    'seo', CASE WHEN COALESCE(json_extract(settings, '$.plugins.seo'), 1) = 0 AND COALESCE(json_extract(settings, '$.plugins.geo'), 1) = 0 AND COALESCE(json_extract(settings, '$.plugins.og'), 1) = 0 THEN json('false') WHEN json_extract(settings, '$.plugins.seo') = 1 THEN json('true') END,
    'seo.search', CASE WHEN COALESCE(json_extract(settings, '$.plugins.seo'), 1) = 0 AND NOT (COALESCE(json_extract(settings, '$.plugins.seo'), 1) = 0 AND COALESCE(json_extract(settings, '$.plugins.geo'), 1) = 0 AND COALESCE(json_extract(settings, '$.plugins.og'), 1) = 0) THEN json('false') END,
    'seo.ai', CASE json_extract(settings, '$.plugins.geo') WHEN 1 THEN json('true') WHEN 0 THEN json('false') END, 'seo.images', CASE json_extract(settings, '$.plugins.og') WHEN 1 THEN json('true') WHEN 0 THEN json('false') END)))
WHERE json_valid(settings) AND (COALESCE(json_extract(settings, '$.plugins.seo'), 1) = 0 OR json_extract(settings, '$.plugins.geo') IS NOT NULL OR json_extract(settings, '$.plugins.og') IS NOT NULL);

-- Projects: the switches and options of the three as rows, then one entry.
CREATE TEMP TABLE seo_projects (id TEXT PRIMARY KEY, plugins TEXT NOT NULL, seo TEXT NOT NULL, search INTEGER, ai INTEGER, images INTEGER);
INSERT INTO seo_projects (id, plugins, seo, search, ai, images)
SELECT id, settings -> '$.plugins', CASE WHEN json_type(settings, '$.plugins.seo') = 'object' THEN settings -> '$.plugins.seo' ELSE '{}' END,
  json_extract(settings, '$.plugins.seo.enabled'), json_extract(settings, '$.plugins.geo.enabled'), json_extract(settings, '$.plugins.og.enabled')
FROM projects WHERE json_valid(settings) AND (json_type(settings, '$.plugins.geo') = 'object' OR json_type(settings, '$.plugins.og') = 'object' OR json_extract(settings, '$.plugins.seo.enabled') = 0);

CREATE TEMP TABLE seo_options (project_id TEXT NOT NULL, src INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL);
INSERT INTO seo_options (project_id, src, key, value)
SELECT p.id, s.src, CASE s.name || '.' || e.key WHEN 'geo.siteName' THEN 'llmsSiteName' WHEN 'geo.training' THEN 'aiTraining' WHEN 'geo.search' THEN 'aiSearch'
    WHEN 'og.siteName' THEN 'cardSiteName' WHEN 'og.appliesTo' THEN 'cardTypes' ELSE e.key END, p.plugins -> e.fullkey
FROM seo_projects AS p JOIN (SELECT 1 AS src, 'seo' AS name UNION ALL SELECT 2, 'geo' UNION ALL SELECT 3, 'og') AS s
JOIN json_each(p.plugins, '$.' || s.name || '.options') AS e WHERE json_type(p.plugins, '$.' || s.name || '.options') = 'object';
UPDATE seo_options SET value = (
  SELECT json_group_array(json(CASE WHEN json_type(v.value, '$.siteName') IS NULL THEN v.value ELSE json_set(json_remove(v.value, '$.siteName'), '$.llmsSiteName', json(v.value -> '$.siteName')) END))
  FROM (SELECT value FROM json_each(seo_options.value) ORDER BY key) AS v
) WHERE src = 2 AND key = 'variants' AND json_type(value) = 'array';

CREATE TEMP TABLE seo_sites (project_id TEXT NOT NULL, site TEXT, pos INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL);
INSERT INTO seo_sites (project_id, site, pos, key, value)
SELECT o.project_id, json_extract(e.value, '$.site'), s.src * 10000 + e.key, CASE s.name || '.' || f.key WHEN 'geo.siteName' THEN 'llmsSiteName' WHEN 'geo.training' THEN 'aiTraining' WHEN 'geo.search' THEN 'aiSearch'
    WHEN 'og.siteName' THEN 'cardSiteName' WHEN 'og.appliesTo' THEN 'cardTypes' ELSE f.key END, e.value -> f.fullkey
FROM seo_options AS o JOIN (SELECT 1 AS src, 'seo' AS name UNION ALL SELECT 2, 'geo' UNION ALL SELECT 3, 'og') AS s ON s.src = o.src
JOIN json_each(o.value) AS e JOIN json_each(e.value) AS f WHERE o.key = 'sites' AND json_type(o.value) = 'array' AND e.type = 'object';
DELETE FROM seo_options WHERE key = 'sites' AND project_id IN (SELECT project_id FROM seo_sites);
DELETE FROM seo_options WHERE EXISTS (SELECT 1 FROM seo_options AS l WHERE l.project_id = seo_options.project_id AND l.key = seo_options.key AND l.src > seo_options.src);
INSERT INTO seo_options (project_id, src, key, value)
SELECT project_id, 1, 'sites', json_group_array(json(entry)) FROM (
  SELECT project_id, MIN(pos) AS pos, json_group_object(key, json(value)) AS entry FROM (SELECT project_id, site, MIN(pos) AS pos, key, value FROM seo_sites GROUP BY project_id, site, key)
  GROUP BY project_id, site ORDER BY project_id, pos
) GROUP BY project_id;

UPDATE seo_projects SET seo = json_remove(seo, '$.parts', '$.options');
UPDATE seo_projects SET seo = json_set(seo, '$.enabled', json('false')), search = NULL WHERE search = 0 AND ai = 0 AND COALESCE(images, 0) = 0;
UPDATE seo_projects SET seo = json_remove(seo, '$.enabled') WHERE search = 0;
UPDATE seo_projects SET seo = json_set(seo, '$.parts', json_patch('{}', json_object('search', CASE search WHEN 0 THEN json('false') END,
  'ai', CASE ai WHEN 1 THEN json('true') WHEN 0 THEN json('false') END, 'images', CASE images WHEN 1 THEN json('true') WHEN 0 THEN json('false') END)))
WHERE search = 0 OR ai IS NOT NULL OR images IS NOT NULL;
UPDATE seo_projects SET seo = json_set(seo, '$.options', (SELECT json_group_object(o.key, json(o.value)) FROM seo_options AS o WHERE o.project_id = seo_projects.id))
WHERE EXISTS (SELECT 1 FROM seo_options AS o WHERE o.project_id = seo_projects.id);
UPDATE projects SET settings = json_set(json_remove(settings, '$.plugins.geo', '$.plugins.og'), '$.plugins.seo', json((SELECT n.seo FROM seo_projects AS n WHERE n.id = projects.id)))
WHERE id IN (SELECT id FROM seo_projects);

-- The plugins' data.
UPDATE plugin_kv SET value = REPLACE(value,
    '"siteName":', '"llmsSiteName":') WHERE plugin = 'geo' AND key = 'llms-history';
UPDATE plugin_kv SET plugin = 'seo' WHERE plugin IN ('geo', 'og');

-- Tool names, as text: the server writes these columns with JSON.stringify, and a quoted name in a text is escaped.
UPDATE api_tokens SET agent_policy = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(agent_policy,
    '"geo_audit"', '"seo_ai_audit"'),
    '"geo_llms_txt"', '"seo_llms_txt"'),
    '"geo_llms_txt_update"', '"seo_llms_txt_update"'),
    '"geo_llms_txt_check_site"', '"seo_llms_txt_check"'),
    '"geo_page"', '"seo_ai_page"'),
    '"geo_robots"', '"seo_robots"'),
    '"geo_crawler_hits"', '"seo_crawler_hits"'),
    '"og_templates"', '"seo_card_templates"'),
    '"og_preview"', '"seo_card_preview"'),
    '"og_regenerate"', '"seo_card_regenerate"'),
    '"og_configure"', '"seo_card_types"'),
    '"og_install_font"', '"seo_card_font"')
WHERE agent_policy LIKE '%"geo_%' OR agent_policy LIKE '%"og_%';
UPDATE personal_tokens SET agent_policy = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(agent_policy,
    '"geo_audit"', '"seo_ai_audit"'),
    '"geo_llms_txt"', '"seo_llms_txt"'),
    '"geo_llms_txt_update"', '"seo_llms_txt_update"'),
    '"geo_llms_txt_check_site"', '"seo_llms_txt_check"'),
    '"geo_page"', '"seo_ai_page"'),
    '"geo_robots"', '"seo_robots"'),
    '"geo_crawler_hits"', '"seo_crawler_hits"'),
    '"og_templates"', '"seo_card_templates"'),
    '"og_preview"', '"seo_card_preview"'),
    '"og_regenerate"', '"seo_card_regenerate"'),
    '"og_configure"', '"seo_card_types"'),
    '"og_install_font"', '"seo_card_font"')
WHERE agent_policy LIKE '%"geo_%' OR agent_policy LIKE '%"og_%';
UPDATE organization_tokens SET agent_policy = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(agent_policy,
    '"geo_audit"', '"seo_ai_audit"'),
    '"geo_llms_txt"', '"seo_llms_txt"'),
    '"geo_llms_txt_update"', '"seo_llms_txt_update"'),
    '"geo_llms_txt_check_site"', '"seo_llms_txt_check"'),
    '"geo_page"', '"seo_ai_page"'),
    '"geo_robots"', '"seo_robots"'),
    '"geo_crawler_hits"', '"seo_crawler_hits"'),
    '"og_templates"', '"seo_card_templates"'),
    '"og_preview"', '"seo_card_preview"'),
    '"og_regenerate"', '"seo_card_regenerate"'),
    '"og_configure"', '"seo_card_types"'),
    '"og_install_font"', '"seo_card_font"')
WHERE agent_policy LIKE '%"geo_%' OR agent_policy LIKE '%"og_%';
UPDATE oauth_codes SET policy = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(policy,
    '"geo_audit"', '"seo_ai_audit"'),
    '"geo_llms_txt"', '"seo_llms_txt"'),
    '"geo_llms_txt_update"', '"seo_llms_txt_update"'),
    '"geo_llms_txt_check_site"', '"seo_llms_txt_check"'),
    '"geo_page"', '"seo_ai_page"'),
    '"geo_robots"', '"seo_robots"'),
    '"geo_crawler_hits"', '"seo_crawler_hits"'),
    '"og_templates"', '"seo_card_templates"'),
    '"og_preview"', '"seo_card_preview"'),
    '"og_regenerate"', '"seo_card_regenerate"'),
    '"og_configure"', '"seo_card_types"'),
    '"og_install_font"', '"seo_card_font"')
WHERE policy LIKE '%"geo_%' OR policy LIKE '%"og_%';
UPDATE ai_agents SET require_approval = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(require_approval,
    '"geo_audit"', '"seo_ai_audit"'),
    '"geo_llms_txt"', '"seo_llms_txt"'),
    '"geo_llms_txt_update"', '"seo_llms_txt_update"'),
    '"geo_llms_txt_check_site"', '"seo_llms_txt_check"'),
    '"geo_page"', '"seo_ai_page"'),
    '"geo_robots"', '"seo_robots"'),
    '"geo_crawler_hits"', '"seo_crawler_hits"'),
    '"og_templates"', '"seo_card_templates"'),
    '"og_preview"', '"seo_card_preview"'),
    '"og_regenerate"', '"seo_card_regenerate"'),
    '"og_configure"', '"seo_card_types"'),
    '"og_install_font"', '"seo_card_font"')
WHERE require_approval LIKE '%"geo_%' OR require_approval LIKE '%"og_%';
UPDATE ai_agents SET tools = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(tools,
    '"geo_audit"', '"seo_ai_audit"'),
    '"geo_llms_txt"', '"seo_llms_txt"'),
    '"geo_llms_txt_update"', '"seo_llms_txt_update"'),
    '"geo_llms_txt_check_site"', '"seo_llms_txt_check"'),
    '"geo_page"', '"seo_ai_page"'),
    '"geo_robots"', '"seo_robots"'),
    '"geo_crawler_hits"', '"seo_crawler_hits"'),
    '"og_templates"', '"seo_card_templates"'),
    '"og_preview"', '"seo_card_preview"'),
    '"og_regenerate"', '"seo_card_regenerate"'),
    '"og_configure"', '"seo_card_types"'),
    '"og_install_font"', '"seo_card_font"')
WHERE tools LIKE '%"geo_%' OR tools LIKE '%"og_%';
UPDATE ai_agents SET trust = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(trust,
    '"geo_audit"', '"seo_ai_audit"'),
    '"geo_llms_txt"', '"seo_llms_txt"'),
    '"geo_llms_txt_update"', '"seo_llms_txt_update"'),
    '"geo_llms_txt_check_site"', '"seo_llms_txt_check"'),
    '"geo_page"', '"seo_ai_page"'),
    '"geo_robots"', '"seo_robots"'),
    '"geo_crawler_hits"', '"seo_crawler_hits"'),
    '"og_templates"', '"seo_card_templates"'),
    '"og_preview"', '"seo_card_preview"'),
    '"og_regenerate"', '"seo_card_regenerate"'),
    '"og_configure"', '"seo_card_types"'),
    '"og_install_font"', '"seo_card_font"')
WHERE trust LIKE '%"geo_%' OR trust LIKE '%"og_%';
UPDATE ai_agents SET template = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(template,
    '"geo_audit"', '"seo_ai_audit"'),
    '"geo_llms_txt"', '"seo_llms_txt"'),
    '"geo_llms_txt_update"', '"seo_llms_txt_update"'),
    '"geo_llms_txt_check_site"', '"seo_llms_txt_check"'),
    '"geo_page"', '"seo_ai_page"'),
    '"geo_robots"', '"seo_robots"'),
    '"geo_crawler_hits"', '"seo_crawler_hits"'),
    '"og_templates"', '"seo_card_templates"'),
    '"og_preview"', '"seo_card_preview"'),
    '"og_regenerate"', '"seo_card_regenerate"'),
    '"og_configure"', '"seo_card_types"'),
    '"og_install_font"', '"seo_card_font"')
WHERE template LIKE '%"geo_%' OR template LIKE '%"og_%';
UPDATE ai_agent_templates SET data = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(data,
    '"geo_audit"', '"seo_ai_audit"'),
    '"geo_llms_txt"', '"seo_llms_txt"'),
    '"geo_llms_txt_update"', '"seo_llms_txt_update"'),
    '"geo_llms_txt_check_site"', '"seo_llms_txt_check"'),
    '"geo_page"', '"seo_ai_page"'),
    '"geo_robots"', '"seo_robots"'),
    '"geo_crawler_hits"', '"seo_crawler_hits"'),
    '"og_templates"', '"seo_card_templates"'),
    '"og_preview"', '"seo_card_preview"'),
    '"og_regenerate"', '"seo_card_regenerate"'),
    '"og_configure"', '"seo_card_types"'),
    '"og_install_font"', '"seo_card_font"')
WHERE data LIKE '%"geo_%' OR data LIKE '%"og_%';
UPDATE agent_approvals SET args = REPLACE(args, '"siteName":', '"llmsSiteName":') WHERE status = 'pending' AND tool = 'geo_llms_txt_update';
UPDATE agent_approvals SET tool = (SELECT name FROM seo_tools WHERE old = agent_approvals.tool) WHERE status = 'pending' AND tool IN (SELECT old FROM seo_tools WHERE toolset <> 'seo');

-- Toolsets of AI agents, of the template values they took, and of the templates.
CREATE TEMP TABLE seo_agents (src TEXT NOT NULL, id TEXT NOT NULL, tools TEXT NOT NULL, toolsets TEXT, deny TEXT, PRIMARY KEY (src, id));
INSERT INTO seo_agents (src, id, tools)
SELECT src, id, tools FROM (
  SELECT 'agent' AS src, id, tools FROM ai_agents WHERE json_valid(tools)
  UNION ALL SELECT 'base', id, json_extract(template, '$.base.tools') FROM ai_agents WHERE json_valid(template) AND json_type(template, '$.base.tools') = 'object'
  UNION ALL SELECT 'template', id, json_extract(data, '$.tools') FROM ai_agent_templates WHERE json_valid(data) AND json_type(data, '$.tools') = 'object'
) AS t WHERE json_type(tools, '$.toolsets') = 'array' AND EXISTS (SELECT 1 FROM json_each(t.tools, '$.toolsets') AS e WHERE e.value IN ('seo', 'geo', 'og'));
UPDATE seo_agents SET toolsets = (
  SELECT json_group_array(name) FROM (SELECT CASE WHEN e.value IN ('geo', 'og') THEN 'seo' ELSE e.value END AS name, MIN(e.key) AS pos FROM json_each(seo_agents.tools, '$.toolsets') AS e GROUP BY 1 ORDER BY 2)
), deny = (
  SELECT json_group_array(name) FROM (
    SELECT e.value AS name, e.key AS pos FROM json_each(seo_agents.tools, '$.deny') AS e
    UNION ALL SELECT t.name, 1000 + t.pos FROM seo_tools AS t
    WHERE NOT EXISTS (SELECT 1 FROM json_each(seo_agents.tools, '$.toolsets') AS s WHERE s.value IN (t.toolset, 'all'))
      AND NOT EXISTS (SELECT 1 FROM json_each(seo_agents.tools, '$.allow') AS a WHERE a.value = t.name)
      AND NOT EXISTS (SELECT 1 FROM json_each(seo_agents.tools, '$.deny') AS d WHERE d.value = t.name)
    ORDER BY 2
  )
);
UPDATE seo_agents SET tools = json_set(tools, '$.toolsets', json(toolsets));
UPDATE seo_agents SET tools = json_set(tools, '$.deny', json(deny)) WHERE json_array_length(deny) > 0;
UPDATE ai_agents SET tools = (SELECT a.tools FROM seo_agents AS a WHERE a.src = 'agent' AND a.id = ai_agents.id) WHERE id IN (SELECT id FROM seo_agents WHERE src = 'agent');
UPDATE ai_agents SET template = json_set(template, '$.base.tools', json((SELECT a.tools FROM seo_agents AS a WHERE a.src = 'base' AND a.id = ai_agents.id))) WHERE id IN (SELECT id FROM seo_agents WHERE src = 'base');
UPDATE ai_agent_templates SET data = json_set(data, '$.tools', json((SELECT a.tools FROM seo_agents AS a WHERE a.src = 'template' AND a.id = ai_agent_templates.id))) WHERE id IN (SELECT id FROM seo_agents WHERE src = 'template');

-- The assistant's own personas load toolsets by name.
UPDATE meta SET value = json_set(value, '$.list', json((
  SELECT json_group_array(json(CASE WHEN json_type(p.value, '$.toolsets') = 'array' THEN json_set(p.value, '$.toolsets', json((
    SELECT json_group_array(name) FROM (SELECT CASE WHEN e.value IN ('geo', 'og') THEN 'seo' ELSE e.value END AS name, MIN(e.key) AS pos FROM json_each(p.value, '$.toolsets') AS e GROUP BY 1 ORDER BY 2)
  ))) ELSE p.value END)) FROM (SELECT value FROM json_each(meta.value, '$.list') ORDER BY key) AS p
)))
WHERE key = 'instance.personas' AND json_valid(value) AND json_type(value, '$.list') = 'array'
  AND EXISTS (SELECT 1 FROM json_tree(meta.value, '$.list') AS j WHERE j.atom IN ('geo', 'og') AND j.path LIKE '%.toolsets');
UPDATE organizations SET settings = json_set(settings, '$.personas.list', json((
  SELECT json_group_array(json(CASE WHEN json_type(p.value, '$.toolsets') = 'array' THEN json_set(p.value, '$.toolsets', json((
    SELECT json_group_array(name) FROM (SELECT CASE WHEN e.value IN ('geo', 'og') THEN 'seo' ELSE e.value END AS name, MIN(e.key) AS pos FROM json_each(p.value, '$.toolsets') AS e GROUP BY 1 ORDER BY 2)
  ))) ELSE p.value END)) FROM (SELECT value FROM json_each(organizations.settings, '$.personas.list') ORDER BY key) AS p
)))
WHERE json_valid(settings) AND json_type(settings, '$.personas.list') = 'array'
  AND EXISTS (SELECT 1 FROM json_tree(organizations.settings, '$.personas.list') AS j WHERE j.atom IN ('geo', 'og') AND j.path LIKE '%.toolsets');
UPDATE projects SET settings = json_set(settings, '$.personas.list', json((
  SELECT json_group_array(json(CASE WHEN json_type(p.value, '$.toolsets') = 'array' THEN json_set(p.value, '$.toolsets', json((
    SELECT json_group_array(name) FROM (SELECT CASE WHEN e.value IN ('geo', 'og') THEN 'seo' ELSE e.value END AS name, MIN(e.key) AS pos FROM json_each(p.value, '$.toolsets') AS e GROUP BY 1 ORDER BY 2)
  ))) ELSE p.value END)) FROM (SELECT value FROM json_each(projects.settings, '$.personas.list') ORDER BY key) AS p
)))
WHERE json_valid(settings) AND json_type(settings, '$.personas.list') = 'array'
  AND EXISTS (SELECT 1 FROM json_tree(projects.settings, '$.personas.list') AS j WHERE j.atom IN ('geo', 'og') AND j.path LIKE '%.toolsets');

-- Widgets, pins, the Structure's tool items and the validator.
UPDATE projects SET settings = REPLACE(settings, '"geo.ai-visibility"', '"seo.ai-visibility"') WHERE settings LIKE '%"geo.ai-visibility"%';
UPDATE organizations SET settings = REPLACE(settings, '"geo.ai-visibility"', '"seo.ai-visibility"') WHERE settings LIKE '%"geo.ai-visibility"%';
UPDATE digests SET definition = REPLACE(definition, '"geo.ai-visibility"', '"seo.ai-visibility"') WHERE definition LIKE '%"geo.ai-visibility"%';
UPDATE saved_views SET name = 'tool:seo/ai', config = REPLACE(config, '"tool:geo/geo"', '"tool:seo/ai"') WHERE kind = 'pin' AND name = 'tool:geo/geo';
UPDATE saved_views SET name = 'tool:seo/share-images', config = REPLACE(config, '"tool:og/share-images"', '"tool:seo/share-images"') WHERE kind = 'pin' AND name = 'tool:og/share-images';
UPDATE structure_versions SET structure = REPLACE(REPLACE(REPLACE(REPLACE(structure,
    '"plugin":"geo","tool":"geo"', '"plugin":"seo","tool":"ai"'),
    '"tool":"geo","plugin":"geo"', '"tool":"ai","plugin":"seo"'),
    '"plugin":"og","tool":"share-images"', '"plugin":"seo","tool":"share-images"'),
    '"tool":"share-images","plugin":"og"', '"tool":"share-images","plugin":"seo"')
WHERE structure LIKE '%"plugin":"geo"%' OR structure LIKE '%"plugin":"og"%';
UPDATE schema_versions SET definition = REPLACE(definition, '"geo.citationReady"', '"seo.citationReady"') WHERE definition LIKE '%"geo.citationReady"%';

DROP TABLE seo_tools;
DROP TABLE seo_projects;
DROP TABLE seo_options;
DROP TABLE seo_sites;
DROP TABLE seo_agents;
