-- TES-763 (2026-12-20): the knowledge build is removed, and with it the knowledge module (knowledge bases, the entry
-- type it added to the schema, the outline, builds and the issues they raised). Passages and file text stay in core.
-- What a server of an earlier release left:
--   - Entries: documents of the type knowledgeEntry. A project that holds any and whose stored schema has no type of
--     that name gets the type as an ordinary private document type (the fields it had, a page tree): a new schema
--     version (author "system", change type_added), so the entries stay private, readable and editable.
--   - An entry was held to the access lists of the restricted documents it cited, and nothing does that any more: in a
--     project with restricted documents every entry is restricted to the project admins, who share it again as needed.
--   - The builds and the issues (tasks kissue:<id>) are dropped, with the Inbox state and the approvals of those
--     tasks. The dataset instructions people saved when they resolved an issue stay.
--   - The settings go: settings.knowledge of projects, the switch "knowledge" of the server (meta instance.modules),
--     the organizations and the projects, and the Knowledge bases widget on project dashboards (settings.dashboard).
-- Twin: src/store/sqlite/migrations/102_knowledge_build_removed.sql. The schema keeps its text: the type is appended to
-- the stored {"types":[...]} as text (jsonb would reorder the keys of every type). jsonb rewrites the text (key order,
-- spaces) of the settings it changes; CASE keeps the cast away from text that is not a JSON object.

CREATE TEMP TABLE knowledge_entry_projects AS
SELECT p.id AS project_id, v.version AS version, COALESCE(sv.definition, '{"types":[]}') AS definition
FROM projects AS p
JOIN (SELECT p2.id AS id, COALESCE((SELECT MAX(x.version) FROM schema_versions AS x WHERE x.project_id = p2.id), 0) AS version FROM projects AS p2) AS v ON v.id = p.id
LEFT JOIN schema_versions AS sv ON sv.project_id = p.id AND sv.version = v.version
WHERE EXISTS (SELECT 1 FROM documents AS d JOIN datasets AS ds ON ds.id = d.dataset_id WHERE ds.project_id = p.id AND d.type = 'knowledgeEntry')
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(sv.definition, '{"types":[]}')::jsonb -> 'types') AS t(value) WHERE t.value ->> 'name' = 'knowledgeEntry');
INSERT INTO schema_versions (project_id, version, definition, changes, author, created_at)
SELECT project_id, version + 1,
  CASE
    WHEN definition = '{"types":[]}' THEN '{"types":[' || k.t || ']}'
    WHEN definition LIKE '{"types":[%]}' AND jsonb_typeof(definition::jsonb -> 'types') = 'array' AND (SELECT COUNT(*) FROM jsonb_object_keys(definition::jsonb)) = 1
      THEN left(definition, length(definition) - 2) || ',' || k.t || ']}'
    ELSE jsonb_set(definition::jsonb, '{types}', (definition::jsonb -> 'types') || jsonb_build_array(k.t::jsonb))::text
  END,
  '[{"kind":"type_added","path":"knowledgeEntry","breaking":false}]', 'system', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
FROM knowledge_entry_projects, (SELECT '{"name":"knowledgeEntry","type":"document","title":"Knowledge entry","icon":"book-marked","visibility":"private","description":"One topic of a knowledge base, with the sources it cites (documents of this type were written by the knowledge builds of earlier releases).","tree":{"maxDepth":6},"editor":{"mode":"document","title":"title","body":"body","properties":["slug","tag","summary","critical","citations","builtFrom","builtAt"]},"preview":{"select":{"title":"title","subtitle":"summary"}},"fields":[{"name":"title","type":"string","title":"Title","validation":{"required":true,"max":200}},{"name":"slug","type":"slug","title":"Path segment","description":"The part of the path in the tree this entry adds (support/returns): unique among its siblings.","options":{"source":"title","maxLength":96},"validation":{"required":true}},{"name":"summary","type":"text","title":"Summary","description":"One or two sentences: what the entry answers.","options":{"rows":2},"validation":{"max":300}},{"name":"tag","type":"string","title":"Tag","description":"Core: a topic the knowledge base is for. Peripheral: side material.","options":{"list":[{"value":"core","title":"Core"},{"value":"peripheral","title":"Peripheral"}],"layout":"radio"}},{"name":"body","type":"array","title":"Body","of":[{"type":"block"}]},{"name":"critical","type":"array","title":"Critical facts","description":"Facts an agent is likely to state: exact numbers, deadlines, prices, names.","of":[{"type":"string"}],"validation":{"max":50}},{"name":"citations","type":"array","title":"Citations","description":"The sources this entry states, each with the passage it quotes (get_passages lists the passages of a document).","of":[{"type":"object","name":"knowledgeCitation","title":"Citation","fields":[{"name":"document","type":"string","title":"Document id","validation":{"required":true}},{"name":"dataset","type":"string","title":"Dataset","description":"Left empty: the dataset of the entry."},{"name":"revision","type":"string","title":"Revision","description":"The document revision the text was taken from (its _rev). Left empty: the entry was written after the last change of the source."},{"name":"passage","type":"string","title":"Passage key","description":"The key of the cited passage (body#a1b2, page:3#0)."},{"name":"note","type":"string","title":"Note"}]}],"validation":{"max":100}},{"name":"builtFrom","type":"array","title":"Built from","description":"The source revisions the entry was written from.","of":[{"type":"object","name":"knowledgeSource","title":"Source","fields":[{"name":"document","type":"string","title":"Document id","validation":{"required":true}},{"name":"dataset","type":"string","title":"Dataset","description":"Left empty: the dataset of the entry."},{"name":"revision","type":"string","title":"Revision","description":"The document revision the text was taken from (its _rev). Left empty: the entry was written after the last change of the source."}]}],"validation":{"max":100}},{"name":"builtAt","type":"datetime","title":"Built at","description":"When the entry was last written from its sources."}]}'::text AS t) AS k;
UPDATE projects SET schema_version = (SELECT k.version + 1 FROM knowledge_entry_projects AS k WHERE k.project_id = projects.id), updated_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
WHERE id IN (SELECT project_id FROM knowledge_entry_projects);
DROP TABLE knowledge_entry_projects;

-- Entries in a project with restricted documents: restricted to the admins (an entry restricted already keeps its list).
INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at)
SELECT DISTINCT ds.project_id, d.dataset_id, d.base_id, NULL::text, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
FROM documents AS d JOIN datasets AS ds ON ds.id = d.dataset_id
WHERE d.type = 'knowledgeEntry' AND EXISTS (SELECT 1 FROM restricted_documents AS r WHERE r.project_id = ds.project_id AND r.general_access = 'none')
ON CONFLICT (dataset_id, doc_id) DO NOTHING;

-- Builds, issues and the state of their tasks.
DELETE FROM inbox_state WHERE item_id LIKE 'kissue:%';
DELETE FROM task_approvals WHERE task_id LIKE 'kissue:%';
DROP TABLE IF EXISTS knowledge_issues;
DROP TABLE IF EXISTS knowledge_builds;

-- Settings and switches.
UPDATE projects SET settings = ((settings::jsonb - 'knowledge') #- '{modules,knowledge}')::text
WHERE CASE WHEN settings LIKE '{%' THEN settings::jsonb -> 'knowledge' IS NOT NULL OR settings::jsonb -> 'modules' -> 'knowledge' IS NOT NULL ELSE false END;
UPDATE organizations SET settings = (settings::jsonb #- '{modules,knowledge}')::text
WHERE CASE WHEN settings LIKE '{%' THEN settings::jsonb -> 'modules' -> 'knowledge' IS NOT NULL ELSE false END;
UPDATE meta SET value = (value::jsonb - 'knowledge')::text
WHERE key = 'instance.modules' AND CASE WHEN value LIKE '{%' THEN value::jsonb -> 'knowledge' IS NOT NULL ELSE false END;

-- The Knowledge bases widget, from a dashboard of sections and from each tab of a dashboard with tabs (in order).
UPDATE projects AS p SET settings = jsonb_set(p.settings::jsonb, '{dashboard,sections}', (
  SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(s.value -> 'widgets') = 'array' THEN jsonb_set(s.value, '{widgets}', COALESCE((
    SELECT jsonb_agg(w.value ORDER BY w.pos) FROM jsonb_array_elements(s.value -> 'widgets') WITH ORDINALITY AS w(value, pos)
    WHERE (w.value ->> 'widget') IS DISTINCT FROM 'knowledge'
  ), '[]'::jsonb)) ELSE s.value END ORDER BY s.pos), '[]'::jsonb)
  FROM jsonb_array_elements(p.settings::jsonb -> 'dashboard' -> 'sections') WITH ORDINALITY AS s(value, pos)
))::text
WHERE CASE WHEN p.settings LIKE '{%' AND p.settings LIKE '%"widget":%"knowledge"%' THEN jsonb_typeof(p.settings::jsonb -> 'dashboard' -> 'sections') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.settings::jsonb -> 'dashboard' -> 'sections') AS s(value), jsonb_array_elements(CASE WHEN jsonb_typeof(s.value -> 'widgets') = 'array' THEN s.value -> 'widgets' ELSE '[]'::jsonb END) AS w(value) WHERE w.value ->> 'widget' = 'knowledge')
  ELSE false END;
UPDATE projects AS p SET settings = jsonb_set(p.settings::jsonb, '{dashboard,tabs}', (
  SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(t.value -> 'sections') = 'array' THEN jsonb_set(t.value, '{sections}', (
    SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(s.value -> 'widgets') = 'array' THEN jsonb_set(s.value, '{widgets}', COALESCE((
      SELECT jsonb_agg(w.value ORDER BY w.pos) FROM jsonb_array_elements(s.value -> 'widgets') WITH ORDINALITY AS w(value, pos)
      WHERE (w.value ->> 'widget') IS DISTINCT FROM 'knowledge'
    ), '[]'::jsonb)) ELSE s.value END ORDER BY s.pos), '[]'::jsonb)
    FROM jsonb_array_elements(t.value -> 'sections') WITH ORDINALITY AS s(value, pos)
  )) ELSE t.value END ORDER BY t.pos), '[]'::jsonb)
  FROM jsonb_array_elements(p.settings::jsonb -> 'dashboard' -> 'tabs') WITH ORDINALITY AS t(value, pos)
))::text
WHERE CASE WHEN p.settings LIKE '{%' AND p.settings LIKE '%"widget":%"knowledge"%' THEN jsonb_typeof(p.settings::jsonb -> 'dashboard' -> 'tabs') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.settings::jsonb -> 'dashboard' -> 'tabs') AS t(value),
    jsonb_array_elements(CASE WHEN jsonb_typeof(t.value -> 'sections') = 'array' THEN t.value -> 'sections' ELSE '[]'::jsonb END) AS s(value),
    jsonb_array_elements(CASE WHEN jsonb_typeof(s.value -> 'widgets') = 'array' THEN s.value -> 'widgets' ELSE '[]'::jsonb END) AS w(value) WHERE w.value ->> 'widget' = 'knowledge')
  ELSE false END;
