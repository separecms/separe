-- One axis of toolsets (TES-713, 0.123, 2026-12-03): a toolset name selects the tools of that toolset only (content,
-- pages, data, releases, media, schema, i18n, collaboration, forms, automations, email, analytics, ai, admin,
-- instance, organizations, a plugin's name, core, all; src/mcp/toolsets.ts TOOLSETS). Policy groups and module names
-- are not toolset names. The custom agents' stored `tools.toolsets` (ai_agents.tools, JSON) are rewritten to the
-- toolsets that hold their tools: each policy group, parent group or module name becomes the toolsets of its tools
-- (the content groups and "content" become content, pages and data), in the order the agent listed them, without
-- duplicates. "plugins" and "plugins.tools" (every plugin's tools) are dropped: name each plugin instead. Every other
-- name (core, all, the toolsets, plugin names, the built-in assistant's "assistant") is kept as it is; an unknown one
-- is reported by the Studio and refused on the next save (422 unknown_toolset). Only agents that hold an old name
-- change. Saved versions (ai_agent_versions) are the history and stay as they were saved.
-- Twin: src/store/sqlite/migrations/036_toolset_names.sql.
WITH names(old, new, rank) AS (VALUES
  ('content', 'content', 0), ('content', 'pages', 1), ('content', 'data', 2),
  ('content.read', 'content', 0), ('content.read', 'pages', 1), ('content.read', 'data', 2),
  ('content.write', 'content', 0), ('content.write', 'pages', 1), ('content.write', 'data', 2),
  ('content.publish', 'content', 0), ('content.publish', 'pages', 1), ('content.publish', 'data', 2),
  ('context', 'content', 0), ('api', 'content', 0), ('profiles', 'content', 0), ('calendar', 'content', 0),
  ('knowledge', 'pages', 0), ('views', 'pages', 0),
  ('media.files', 'media', 0),
  ('structure', 'schema', 0), ('admin.schema', 'schema', 0), ('type_locks', 'schema', 0),
  ('translation', 'i18n', 0),
  ('comments', 'collaboration', 0), ('discussions', 'collaboration', 0), ('notes', 'collaboration', 0), ('reviews', 'collaboration', 0),
  ('admin.discussions', 'collaboration', 0),
  ('automations.read', 'automations', 0), ('automations.write', 'automations', 0), ('automations.manage', 'automations', 0),
  ('automations.run', 'automations', 0),
  ('email.read', 'email', 0), ('email.manage', 'email', 0),
  ('dashboards', 'analytics', 0),
  ('ai.runs', 'ai', 0), ('evals', 'ai', 0), ('admin.agents', 'ai', 0), ('agents', 'ai', 0),
  ('admin.members', 'admin', 0), ('admin.tokens', 'admin', 0), ('admin.datasets', 'admin', 0), ('admin.audit', 'admin', 0),
  ('admin.firewall', 'admin', 0), ('admin.integrations', 'admin', 0), ('firewall', 'admin', 0), ('settings', 'admin', 0),
  ('ops', 'admin', 0), ('ops.backups', 'admin', 0), ('ops.copy', 'admin', 0), ('plugins.config', 'admin', 0),
  ('instance.firewall', 'instance', 0),
  ('plugins', NULL, 0), ('plugins.tools', NULL, 0)
)
UPDATE ai_agents AS a SET tools = jsonb_set(a.tools::jsonb, '{toolsets}', COALESCE((
  SELECT jsonb_agg(s.name ORDER BY s.pos) FROM (
    SELECT CASE WHEN n.old IS NULL THEN e.value ELSE n.new END AS name, MIN(e.pos * 10 + COALESCE(n.rank, 0)) AS pos
    FROM jsonb_array_elements_text(a.tools::jsonb -> 'toolsets') WITH ORDINALITY AS e(value, pos) LEFT JOIN names AS n ON n.old = e.value
    GROUP BY 1
  ) AS s WHERE s.name IS NOT NULL
), '[]'::jsonb))::text
-- CASE keeps the cast away from text that is not a JSON object (the app always writes one). jsonb rewrites the text
-- (key order, spaces), so only agents that hold an old name are touched.
WHERE CASE WHEN a.tools LIKE '{%' THEN jsonb_typeof(a.tools::jsonb -> 'toolsets') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(a.tools::jsonb -> 'toolsets') AS o(value) JOIN names AS n ON n.old = o.value)
  ELSE false END;
