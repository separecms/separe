-- TES-959: the name in a project's emails is the display name of its brand. A stored email name moves to the project's
-- brand when the project has no display name of its own and the name fits its limit (24 UTF-16 units, as
-- src/branding/brand.ts counts: an emoji is two). Then every email name that says the same as the brand goes. A name that
-- could not move stays in the email settings and in the emails: Settings › Email shows it with Remove, like a stored
-- logo address (src/email/settings.ts).
-- Twin: src/store/sqlite/migrations/143_one_brand.sql.
UPDATE projects SET settings = jsonb_set(settings::jsonb, '{brand}',
  CASE WHEN jsonb_typeof(settings::jsonb -> 'brand') = 'object' THEN settings::jsonb -> 'brand' ELSE '{}'::jsonb END
  || jsonb_build_object('name', (SELECT trim(e.settings::jsonb #>> '{branding,name}') FROM email_settings e WHERE e.project_id = projects.id)))::text
WHERE CASE WHEN settings LIKE '{%' THEN trim(COALESCE(settings::jsonb #>> '{brand,name}', '')) = '' ELSE false END
  AND EXISTS (SELECT 1 FROM email_settings e WHERE e.project_id = projects.id AND CASE WHEN e.settings LIKE '{%' THEN
    jsonb_typeof(e.settings::jsonb #> '{branding,name}') = 'string' AND trim(e.settings::jsonb #>> '{branding,name}') <> ''
    AND (length(trim(e.settings::jsonb #>> '{branding,name}')) <= 12 OR (length(trim(e.settings::jsonb #>> '{branding,name}')) <= 24
      AND e.settings::jsonb #>> '{branding,name}' !~ '[\U00010000-\U0010FFFF]')) ELSE false END);
UPDATE email_settings SET settings = (settings::jsonb #- '{branding,name}')::text
WHERE CASE WHEN settings LIKE '{%' THEN settings::jsonb #> '{branding,name}' IS NOT NULL AND (trim(COALESCE(settings::jsonb #>> '{branding,name}', '')) = ''
  OR trim(settings::jsonb #>> '{branding,name}') = (SELECT trim(p.settings::jsonb #>> '{brand,name}') FROM projects p WHERE p.id = email_settings.project_id AND p.settings LIKE '{%')) ELSE false END;
