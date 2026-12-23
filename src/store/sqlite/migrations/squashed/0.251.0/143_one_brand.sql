-- TES-959: the name in a project's emails is the display name of its brand. A stored email name moves to the project's
-- brand when the project has no display name of its own and the name fits its limit (24 UTF-16 units, as
-- src/branding/brand.ts counts: an emoji is two). Then every email name that says the same as the brand goes. A name that
-- could not move stays in the email settings and in the emails: Settings › Email shows it with Remove, like a stored
-- logo address (src/email/settings.ts).
-- Twin: src/store/postgres/migrations/143_one_brand.sql.
UPDATE projects SET settings = json_set(settings, '$.brand', json_set(
  CASE WHEN json_type(settings, '$.brand') = 'object' THEN json_extract(settings, '$.brand') ELSE '{}' END,
  '$.name', (SELECT trim(json_extract(e.settings, '$.branding.name')) FROM email_settings e WHERE e.project_id = projects.id)))
WHERE CASE WHEN json_valid(settings) THEN json_type(settings) = 'object' AND trim(COALESCE(json_extract(settings, '$.brand.name'), '')) = '' ELSE 0 END
  AND EXISTS (SELECT 1 FROM email_settings e WHERE e.project_id = projects.id AND CASE WHEN json_valid(e.settings) THEN
    json_type(e.settings, '$.branding.name') = 'text' AND trim(json_extract(e.settings, '$.branding.name')) <> ''
    AND (length(trim(json_extract(e.settings, '$.branding.name'))) <= 12 OR (length(trim(json_extract(e.settings, '$.branding.name'))) <= 24
      AND json_extract(e.settings, '$.branding.name') NOT GLOB '*[' || char(65536) || '-' || char(1114111) || ']*')) ELSE 0 END);
UPDATE email_settings SET settings = json_remove(settings, '$.branding.name')
WHERE CASE WHEN json_valid(settings) THEN json_type(settings, '$.branding.name') IS NOT NULL AND (trim(COALESCE(json_extract(settings, '$.branding.name'), '')) = ''
  OR trim(json_extract(settings, '$.branding.name')) = (SELECT trim(json_extract(p.settings, '$.brand.name')) FROM projects p WHERE p.id = email_settings.project_id AND json_valid(p.settings))) ELSE 0 END;
