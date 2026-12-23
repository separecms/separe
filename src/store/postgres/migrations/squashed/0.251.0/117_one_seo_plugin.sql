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
-- Twin: src/store/sqlite/migrations/117_one_seo_plugin.sql. jsonb rewrites the text (key order, spaces) of the
-- rows it changes; CASE keeps the cast away from text that is not a JSON object.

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
UPDATE meta SET value = ((value::jsonb) - 'seo' - 'geo' - 'og' || jsonb_strip_nulls(jsonb_build_object(
    'seo', CASE WHEN COALESCE((value::jsonb ->> 'seo'), 'true') = 'false' AND COALESCE((value::jsonb ->> 'geo'), 'true') = 'false' AND COALESCE((value::jsonb ->> 'og'), 'true') = 'false' THEN false WHEN (value::jsonb ->> 'seo') = 'true' THEN true END,
    'seo.search', CASE WHEN COALESCE((value::jsonb ->> 'seo'), 'true') = 'false' AND NOT (COALESCE((value::jsonb ->> 'seo'), 'true') = 'false' AND COALESCE((value::jsonb ->> 'geo'), 'true') = 'false' AND COALESCE((value::jsonb ->> 'og'), 'true') = 'false') THEN false END,
    'seo.ai', (value::jsonb -> 'geo'), 'seo.images', (value::jsonb -> 'og'))))::text
WHERE key = 'instance.plugins' AND CASE WHEN value LIKE '{%' THEN (COALESCE((value::jsonb ->> 'seo'), 'true') = 'false' OR (value::jsonb ->> 'geo') IS NOT NULL OR (value::jsonb ->> 'og') IS NOT NULL) ELSE false END;
UPDATE organizations SET settings = jsonb_set(settings::jsonb, '{plugins}', ((settings::jsonb -> 'plugins') - 'seo' - 'geo' - 'og' || jsonb_strip_nulls(jsonb_build_object(
    'seo', CASE WHEN COALESCE((settings::jsonb -> 'plugins' ->> 'seo'), 'true') = 'false' AND COALESCE((settings::jsonb -> 'plugins' ->> 'geo'), 'true') = 'false' AND COALESCE((settings::jsonb -> 'plugins' ->> 'og'), 'true') = 'false' THEN false WHEN (settings::jsonb -> 'plugins' ->> 'seo') = 'true' THEN true END,
    'seo.search', CASE WHEN COALESCE((settings::jsonb -> 'plugins' ->> 'seo'), 'true') = 'false' AND NOT (COALESCE((settings::jsonb -> 'plugins' ->> 'seo'), 'true') = 'false' AND COALESCE((settings::jsonb -> 'plugins' ->> 'geo'), 'true') = 'false' AND COALESCE((settings::jsonb -> 'plugins' ->> 'og'), 'true') = 'false') THEN false END,
    'seo.ai', (settings::jsonb -> 'plugins' -> 'geo'), 'seo.images', (settings::jsonb -> 'plugins' -> 'og')))))::text
WHERE CASE WHEN settings LIKE '{%' THEN jsonb_typeof(settings::jsonb -> 'plugins') = 'object' AND (COALESCE((settings::jsonb -> 'plugins' ->> 'seo'), 'true') = 'false' OR (settings::jsonb -> 'plugins' ->> 'geo') IS NOT NULL OR (settings::jsonb -> 'plugins' ->> 'og') IS NOT NULL) ELSE false END;

-- Projects: the switches and options of the three as rows, then one entry.
CREATE TEMP TABLE seo_projects (id TEXT PRIMARY KEY, plugins JSONB NOT NULL, seo JSONB NOT NULL, search BOOLEAN, ai BOOLEAN, images BOOLEAN);
INSERT INTO seo_projects (id, plugins, seo, search, ai, images)
SELECT id, plugins, CASE WHEN jsonb_typeof(plugins -> 'seo') = 'object' THEN plugins -> 'seo' ELSE '{}' END,
  (plugins -> 'seo' ->> 'enabled')::boolean, (plugins -> 'geo' ->> 'enabled')::boolean, (plugins -> 'og' ->> 'enabled')::boolean
FROM (SELECT id, CASE WHEN settings LIKE '{%' THEN settings::jsonb -> 'plugins' END AS plugins FROM projects) AS p
WHERE jsonb_typeof(plugins -> 'geo') = 'object' OR jsonb_typeof(plugins -> 'og') = 'object' OR plugins -> 'seo' ->> 'enabled' = 'false';

CREATE TEMP TABLE seo_options (project_id TEXT NOT NULL, src INTEGER NOT NULL, key TEXT NOT NULL, value JSONB NOT NULL);
INSERT INTO seo_options (project_id, src, key, value)
SELECT p.id, s.src, CASE s.name || '.' || e.key WHEN 'geo.siteName' THEN 'llmsSiteName' WHEN 'geo.training' THEN 'aiTraining' WHEN 'geo.search' THEN 'aiSearch'
    WHEN 'og.siteName' THEN 'cardSiteName' WHEN 'og.appliesTo' THEN 'cardTypes' ELSE e.key END, e.value
FROM seo_projects AS p CROSS JOIN (SELECT 1 AS src, 'seo' AS name UNION ALL SELECT 2, 'geo' UNION ALL SELECT 3, 'og') AS s
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(p.plugins -> s.name -> 'options') = 'object' THEN p.plugins -> s.name -> 'options' ELSE '{}' END) AS e(key, value);
UPDATE seo_options SET value = (
  SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(v.value) = 'object' AND v.value -> 'siteName' IS NOT NULL THEN (v.value - 'siteName') || jsonb_build_object('llmsSiteName', v.value -> 'siteName') ELSE v.value END ORDER BY v.pos), '[]')
  FROM jsonb_array_elements(seo_options.value) WITH ORDINALITY AS v(value, pos)
) WHERE src = 2 AND key = 'variants' AND jsonb_typeof(value) = 'array';

CREATE TEMP TABLE seo_sites (project_id TEXT NOT NULL, site TEXT, pos INTEGER NOT NULL, key TEXT NOT NULL, value JSONB NOT NULL);
INSERT INTO seo_sites (project_id, site, pos, key, value)
SELECT o.project_id, e.value ->> 'site', s.src * 10000 + e.pos, CASE s.name || '.' || f.key WHEN 'geo.siteName' THEN 'llmsSiteName' WHEN 'geo.training' THEN 'aiTraining' WHEN 'geo.search' THEN 'aiSearch'
    WHEN 'og.siteName' THEN 'cardSiteName' WHEN 'og.appliesTo' THEN 'cardTypes' ELSE f.key END, f.value
FROM seo_options AS o JOIN (SELECT 1 AS src, 'seo' AS name UNION ALL SELECT 2, 'geo' UNION ALL SELECT 3, 'og') AS s ON s.src = o.src
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.value) = 'array' THEN o.value ELSE '[]' END) WITH ORDINALITY AS e(value, pos)
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(e.value) = 'object' THEN e.value ELSE '{}' END) AS f(key, value) WHERE o.key = 'sites';
DELETE FROM seo_options WHERE key = 'sites' AND project_id IN (SELECT project_id FROM seo_sites);
DELETE FROM seo_options WHERE EXISTS (SELECT 1 FROM seo_options AS l WHERE l.project_id = seo_options.project_id AND l.key = seo_options.key AND l.src > seo_options.src);
INSERT INTO seo_options (project_id, src, key, value)
SELECT project_id, 1, 'sites', jsonb_agg(entry ORDER BY pos) FROM (
  SELECT project_id, MIN(pos) AS pos, jsonb_object_agg(key, value) AS entry FROM (SELECT DISTINCT ON (project_id, site, key) project_id, site, pos, key, value FROM seo_sites ORDER BY project_id, site, key, pos) AS k
  GROUP BY project_id, site
) AS x GROUP BY project_id;

UPDATE seo_projects SET seo = seo - 'parts' - 'options';
UPDATE seo_projects SET seo = seo || '{"enabled": false}', search = NULL WHERE NOT search AND NOT ai AND NOT COALESCE(images, false);
UPDATE seo_projects SET seo = seo - 'enabled' WHERE NOT search;
UPDATE seo_projects SET seo = seo || jsonb_build_object('parts', jsonb_strip_nulls(jsonb_build_object('search', CASE WHEN NOT search THEN false END, 'ai', ai, 'images', images)))
WHERE NOT search OR ai IS NOT NULL OR images IS NOT NULL;
UPDATE seo_projects SET seo = seo || jsonb_build_object('options', (SELECT jsonb_object_agg(o.key, o.value) FROM seo_options AS o WHERE o.project_id = seo_projects.id))
WHERE EXISTS (SELECT 1 FROM seo_options AS o WHERE o.project_id = seo_projects.id);
UPDATE projects SET settings = jsonb_set(settings::jsonb #- '{plugins,geo}' #- '{plugins,og}', '{plugins,seo}', (SELECT n.seo FROM seo_projects AS n WHERE n.id = projects.id))::text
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
CREATE TEMP TABLE seo_agents (src TEXT NOT NULL, id TEXT NOT NULL, tools JSONB NOT NULL, toolsets JSONB, deny JSONB, PRIMARY KEY (src, id));
INSERT INTO seo_agents (src, id, tools)
SELECT src, id, tools FROM (
  SELECT 'agent' AS src, id, CASE WHEN tools LIKE '{%' THEN tools::jsonb END AS tools FROM ai_agents
  UNION ALL SELECT 'base', id, CASE WHEN template LIKE '{%' THEN template::jsonb -> 'base' -> 'tools' END FROM ai_agents
  UNION ALL SELECT 'template', id, CASE WHEN data LIKE '{%' THEN data::jsonb -> 'tools' END FROM ai_agent_templates
) AS t WHERE jsonb_typeof(tools -> 'toolsets') = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(t.tools -> 'toolsets') = 'array' THEN t.tools -> 'toolsets' ELSE '[]' END) AS e(value) WHERE e.value IN ('seo', 'geo', 'og'));
UPDATE seo_agents SET toolsets = (
  SELECT jsonb_agg(name ORDER BY pos) FROM (SELECT CASE WHEN e.value IN ('geo', 'og') THEN 'seo' ELSE e.value END AS name, MIN(e.pos) AS pos FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(seo_agents.tools -> 'toolsets') = 'array' THEN seo_agents.tools -> 'toolsets' ELSE '[]' END) WITH ORDINALITY AS e(value, pos) GROUP BY 1) AS n
), deny = (
  SELECT COALESCE(jsonb_agg(name ORDER BY pos), '[]') FROM (
    SELECT e.value AS name, e.pos FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(seo_agents.tools -> 'deny') = 'array' THEN seo_agents.tools -> 'deny' ELSE '[]' END) WITH ORDINALITY AS e(value, pos)
    UNION ALL SELECT t.name, 1000 + t.pos FROM seo_tools AS t
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(seo_agents.tools -> 'toolsets') = 'array' THEN seo_agents.tools -> 'toolsets' ELSE '[]' END) AS s(value) WHERE s.value IN (t.toolset, 'all'))
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(seo_agents.tools -> 'allow') = 'array' THEN seo_agents.tools -> 'allow' ELSE '[]' END) AS a(value) WHERE a.value = t.name)
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(seo_agents.tools -> 'deny') = 'array' THEN seo_agents.tools -> 'deny' ELSE '[]' END) AS d(value) WHERE d.value = t.name)
  ) AS n
);
UPDATE seo_agents SET tools = tools || jsonb_build_object('toolsets', toolsets);
UPDATE seo_agents SET tools = tools || jsonb_build_object('deny', deny) WHERE jsonb_array_length(deny) > 0;
UPDATE ai_agents SET tools = (SELECT a.tools::text FROM seo_agents AS a WHERE a.src = 'agent' AND a.id = ai_agents.id) WHERE id IN (SELECT id FROM seo_agents WHERE src = 'agent');
UPDATE ai_agents SET template = jsonb_set(template::jsonb, '{base,tools}', (SELECT a.tools FROM seo_agents AS a WHERE a.src = 'base' AND a.id = ai_agents.id))::text WHERE id IN (SELECT id FROM seo_agents WHERE src = 'base');
UPDATE ai_agent_templates SET data = jsonb_set(data::jsonb, '{tools}', (SELECT a.tools FROM seo_agents AS a WHERE a.src = 'template' AND a.id = ai_agent_templates.id))::text WHERE id IN (SELECT id FROM seo_agents WHERE src = 'template');

-- The assistant's own personas load toolsets by name.
UPDATE meta SET value = jsonb_set(value::jsonb, '{list}', (
  SELECT jsonb_agg(CASE WHEN jsonb_typeof(p.value -> 'toolsets') = 'array' THEN jsonb_set(p.value, '{toolsets}', COALESCE((
    SELECT jsonb_agg(name ORDER BY pos) FROM (SELECT CASE WHEN e.value IN ('geo', 'og') THEN 'seo' ELSE e.value END AS name, MIN(e.pos) AS pos FROM jsonb_array_elements_text(p.value -> 'toolsets') WITH ORDINALITY AS e(value, pos) GROUP BY 1) AS n
  ), '[]')) ELSE p.value END ORDER BY p.pos) FROM jsonb_array_elements(meta.value::jsonb #> '{list}') WITH ORDINALITY AS p(value, pos)
))::text
WHERE key = 'instance.personas' AND CASE WHEN value LIKE '{%' THEN jsonb_typeof(meta.value::jsonb #> '{list}') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(meta.value::jsonb #> '{list}') = 'array' THEN meta.value::jsonb #> '{list}' ELSE '[]' END) AS p(value) CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.value -> 'toolsets') = 'array' THEN p.value -> 'toolsets' ELSE '[]' END) AS s(value) WHERE s.value IN ('geo', 'og'))
  ELSE false END;
UPDATE organizations SET settings = jsonb_set(settings::jsonb, '{personas,list}', (
  SELECT jsonb_agg(CASE WHEN jsonb_typeof(p.value -> 'toolsets') = 'array' THEN jsonb_set(p.value, '{toolsets}', COALESCE((
    SELECT jsonb_agg(name ORDER BY pos) FROM (SELECT CASE WHEN e.value IN ('geo', 'og') THEN 'seo' ELSE e.value END AS name, MIN(e.pos) AS pos FROM jsonb_array_elements_text(p.value -> 'toolsets') WITH ORDINALITY AS e(value, pos) GROUP BY 1) AS n
  ), '[]')) ELSE p.value END ORDER BY p.pos) FROM jsonb_array_elements(organizations.settings::jsonb #> '{personas,list}') WITH ORDINALITY AS p(value, pos)
))::text
WHERE CASE WHEN settings LIKE '{%' THEN jsonb_typeof(organizations.settings::jsonb #> '{personas,list}') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(organizations.settings::jsonb #> '{personas,list}') = 'array' THEN organizations.settings::jsonb #> '{personas,list}' ELSE '[]' END) AS p(value) CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.value -> 'toolsets') = 'array' THEN p.value -> 'toolsets' ELSE '[]' END) AS s(value) WHERE s.value IN ('geo', 'og'))
  ELSE false END;
UPDATE projects SET settings = jsonb_set(settings::jsonb, '{personas,list}', (
  SELECT jsonb_agg(CASE WHEN jsonb_typeof(p.value -> 'toolsets') = 'array' THEN jsonb_set(p.value, '{toolsets}', COALESCE((
    SELECT jsonb_agg(name ORDER BY pos) FROM (SELECT CASE WHEN e.value IN ('geo', 'og') THEN 'seo' ELSE e.value END AS name, MIN(e.pos) AS pos FROM jsonb_array_elements_text(p.value -> 'toolsets') WITH ORDINALITY AS e(value, pos) GROUP BY 1) AS n
  ), '[]')) ELSE p.value END ORDER BY p.pos) FROM jsonb_array_elements(projects.settings::jsonb #> '{personas,list}') WITH ORDINALITY AS p(value, pos)
))::text
WHERE CASE WHEN settings LIKE '{%' THEN jsonb_typeof(projects.settings::jsonb #> '{personas,list}') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(projects.settings::jsonb #> '{personas,list}') = 'array' THEN projects.settings::jsonb #> '{personas,list}' ELSE '[]' END) AS p(value) CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.value -> 'toolsets') = 'array' THEN p.value -> 'toolsets' ELSE '[]' END) AS s(value) WHERE s.value IN ('geo', 'og'))
  ELSE false END;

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
