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
-- Twin: src/store/postgres/migrations/102_knowledge_build_removed.sql.

CREATE TEMP TABLE knowledge_entry_projects AS
SELECT p.id AS project_id, v.version AS version, COALESCE(sv.definition, '{"types":[]}') AS definition
FROM projects AS p
JOIN (SELECT p2.id AS id, COALESCE((SELECT MAX(x.version) FROM schema_versions AS x WHERE x.project_id = p2.id), 0) AS version FROM projects AS p2) AS v ON v.id = p.id
LEFT JOIN schema_versions AS sv ON sv.project_id = p.id AND sv.version = v.version
WHERE EXISTS (SELECT 1 FROM documents AS d JOIN datasets AS ds ON ds.id = d.dataset_id WHERE ds.project_id = p.id AND d.type = 'knowledgeEntry')
  AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE(sv.definition, '{"types":[]}'), '$.types') AS t WHERE json_extract(t.value, '$.name') = 'knowledgeEntry');
INSERT INTO schema_versions (project_id, version, definition, changes, author, created_at)
SELECT project_id, version + 1,
  json_set(definition, '$.types[#]', json('{"name":"knowledgeEntry","type":"document","title":"Knowledge entry","icon":"book-marked","visibility":"private","description":"One topic of a knowledge base, with the sources it cites (documents of this type were written by the knowledge builds of earlier releases).","tree":{"maxDepth":6},"editor":{"mode":"document","title":"title","body":"body","properties":["slug","tag","summary","critical","citations","builtFrom","builtAt"]},"preview":{"select":{"title":"title","subtitle":"summary"}},"fields":[{"name":"title","type":"string","title":"Title","validation":{"required":true,"max":200}},{"name":"slug","type":"slug","title":"Path segment","description":"The part of the path in the tree this entry adds (support/returns): unique among its siblings.","options":{"source":"title","maxLength":96},"validation":{"required":true}},{"name":"summary","type":"text","title":"Summary","description":"One or two sentences: what the entry answers.","options":{"rows":2},"validation":{"max":300}},{"name":"tag","type":"string","title":"Tag","description":"Core: a topic the knowledge base is for. Peripheral: side material.","options":{"list":[{"value":"core","title":"Core"},{"value":"peripheral","title":"Peripheral"}],"layout":"radio"}},{"name":"body","type":"array","title":"Body","of":[{"type":"block"}]},{"name":"critical","type":"array","title":"Critical facts","description":"Facts an agent is likely to state: exact numbers, deadlines, prices, names.","of":[{"type":"string"}],"validation":{"max":50}},{"name":"citations","type":"array","title":"Citations","description":"The sources this entry states, each with the passage it quotes (get_passages lists the passages of a document).","of":[{"type":"object","name":"knowledgeCitation","title":"Citation","fields":[{"name":"document","type":"string","title":"Document id","validation":{"required":true}},{"name":"dataset","type":"string","title":"Dataset","description":"Left empty: the dataset of the entry."},{"name":"revision","type":"string","title":"Revision","description":"The document revision the text was taken from (its _rev). Left empty: the entry was written after the last change of the source."},{"name":"passage","type":"string","title":"Passage key","description":"The key of the cited passage (body#a1b2, page:3#0)."},{"name":"note","type":"string","title":"Note"}]}],"validation":{"max":100}},{"name":"builtFrom","type":"array","title":"Built from","description":"The source revisions the entry was written from.","of":[{"type":"object","name":"knowledgeSource","title":"Source","fields":[{"name":"document","type":"string","title":"Document id","validation":{"required":true}},{"name":"dataset","type":"string","title":"Dataset","description":"Left empty: the dataset of the entry."},{"name":"revision","type":"string","title":"Revision","description":"The document revision the text was taken from (its _rev). Left empty: the entry was written after the last change of the source."}]}],"validation":{"max":100}},{"name":"builtAt","type":"datetime","title":"Built at","description":"When the entry was last written from its sources."}]}')),
  '[{"kind":"type_added","path":"knowledgeEntry","breaking":false}]', 'system', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM knowledge_entry_projects;
UPDATE projects SET schema_version = (SELECT k.version + 1 FROM knowledge_entry_projects AS k WHERE k.project_id = projects.id), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id IN (SELECT project_id FROM knowledge_entry_projects);
DROP TABLE knowledge_entry_projects;

-- Entries in a project with restricted documents: restricted to the admins (an entry restricted already keeps its list).
INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at)
SELECT DISTINCT ds.project_id, d.dataset_id, d.base_id, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM documents AS d JOIN datasets AS ds ON ds.id = d.dataset_id
WHERE d.type = 'knowledgeEntry' AND EXISTS (SELECT 1 FROM restricted_documents AS r WHERE r.project_id = ds.project_id AND r.general_access = 'none')
ON CONFLICT (dataset_id, doc_id) DO NOTHING;

-- Builds, issues and the state of their tasks.
DELETE FROM inbox_state WHERE item_id LIKE 'kissue:%';
DELETE FROM task_approvals WHERE task_id LIKE 'kissue:%';
DROP TABLE IF EXISTS knowledge_issues;
DROP TABLE IF EXISTS knowledge_builds;

-- Settings and switches.
UPDATE projects SET settings = json_remove(settings, '$.knowledge', '$.modules.knowledge')
WHERE json_valid(settings) AND (json_type(settings, '$.knowledge') IS NOT NULL OR json_type(settings, '$.modules.knowledge') IS NOT NULL);
UPDATE organizations SET settings = json_remove(settings, '$.modules.knowledge')
WHERE json_valid(settings) AND json_type(settings, '$.modules.knowledge') IS NOT NULL;
UPDATE meta SET value = json_remove(value, '$.knowledge')
WHERE key = 'instance.modules' AND json_valid(value) AND json_type(value, '$.knowledge') IS NOT NULL;

-- The Knowledge bases widget, from a dashboard of sections and from each tab of a dashboard with tabs (in order).
UPDATE projects SET settings = json_set(settings, '$.dashboard.sections', json((
  SELECT json_group_array(json(CASE WHEN json_type(s.value, '$.widgets') = 'array' THEN json_set(s.value, '$.widgets', json((
    SELECT json_group_array(json(w.value)) FROM (SELECT e.value FROM json_each(s.value, '$.widgets') AS e WHERE json_extract(e.value, '$.widget') IS NOT 'knowledge' ORDER BY e.key) AS w
  ))) ELSE s.value END))
  FROM (SELECT e.value FROM json_each(projects.settings, '$.dashboard.sections') AS e ORDER BY e.key) AS s
)))
WHERE json_valid(settings) AND json_type(settings, '$.dashboard.sections') = 'array'
  AND EXISTS (SELECT 1 FROM json_tree(projects.settings, '$.dashboard') AS j WHERE j.key = 'widget' AND j.atom = 'knowledge');
UPDATE projects SET settings = json_set(settings, '$.dashboard.tabs', json((
  SELECT json_group_array(json(CASE WHEN json_type(t.value, '$.sections') = 'array' THEN json_set(t.value, '$.sections', json((
    SELECT json_group_array(json(CASE WHEN json_type(s.value, '$.widgets') = 'array' THEN json_set(s.value, '$.widgets', json((
      SELECT json_group_array(json(w.value)) FROM (SELECT e.value FROM json_each(s.value, '$.widgets') AS e WHERE json_extract(e.value, '$.widget') IS NOT 'knowledge' ORDER BY e.key) AS w
    ))) ELSE s.value END))
    FROM (SELECT e.value FROM json_each(t.value, '$.sections') AS e ORDER BY e.key) AS s
  ))) ELSE t.value END))
  FROM (SELECT e.value FROM json_each(projects.settings, '$.dashboard.tabs') AS e ORDER BY e.key) AS t
)))
WHERE json_valid(settings) AND json_type(settings, '$.dashboard.tabs') = 'array'
  AND EXISTS (SELECT 1 FROM json_tree(projects.settings, '$.dashboard') AS j WHERE j.key = 'widget' AND j.atom = 'knowledge');
