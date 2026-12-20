-- TES-888: six switches leave the Modules page. Each stored switch moves to the setting that owns it now, so it keeps
-- its effect:
--   preview_links    core. Settings › Preview links › Who can share (projects.settings.previewLinks.share): a project
--                    where the module was off (for the server, its organization or the project) gets "nobody"; the
--                    others keep the default, "editors" (the people with preview:share, as before).
--   client_details   the client details settings. The forms and security areas are off by default now: where the module
--                    was on for the server, the server's areas are on unless it had turned one off; an organization or a
--                    project that had turned the module off turns both areas off.
--   magic_link       Server admin › Sign-in methods: meta instance.signIn { "magic_link": true } where it was on.
--   reach_probe      Server admin › Site address: meta instance.site_address.serve_probe { "enabled": true } where it was on.
--   type_locks       core: locks are always in effect (a stored false no longer unlocks locked types).
--   calendar         core: the Calendar is always available (a stored false no longer hides it).
-- Then the six names leave instance.modules, organizations.settings.modules and projects.settings.modules.
-- Twin: src/store/sqlite/migrations/101_modules_trim.sql.

UPDATE projects SET settings = jsonb_set(settings::jsonb, '{previewLinks}',
    CASE WHEN jsonb_typeof(settings::jsonb -> 'previewLinks') = 'object' THEN settings::jsonb -> 'previewLinks' ELSE '{}'::jsonb END || '{"share":"nobody"}'::jsonb)::text
WHERE NOT (
  COALESCE((SELECT m.value::jsonb -> 'preview_links' FROM meta m WHERE m.key = 'instance.modules'), 'null'::jsonb) = 'true'::jsonb
  AND COALESCE((SELECT o.settings::jsonb #> '{modules,preview_links}' FROM organizations o WHERE o.id = projects.organization_id), 'null'::jsonb) <> 'false'::jsonb
  AND COALESCE(settings::jsonb #> '{modules,preview_links}', 'null'::jsonb) <> 'false'::jsonb
);

INSERT INTO meta (key, value) SELECT 'clientDetails', '{}'
WHERE (SELECT m.value::jsonb -> 'client_details' FROM meta m WHERE m.key = 'instance.modules') = 'true'::jsonb
ON CONFLICT (key) DO NOTHING;
UPDATE meta SET value = (CASE
    WHEN (SELECT m.value::jsonb -> 'client_details' FROM meta m WHERE m.key = 'instance.modules') = 'true'::jsonb
    THEN '{"forms":true,"security":true}'::jsonb || value::jsonb
    ELSE value::jsonb - 'forms' - 'security' END)::text
WHERE key = 'clientDetails' AND CASE WHEN key = 'clientDetails' THEN jsonb_typeof(value::jsonb) = 'object' ELSE false END;
UPDATE organizations SET settings = jsonb_set(settings::jsonb, '{clientDetails}',
    CASE WHEN jsonb_typeof(settings::jsonb -> 'clientDetails') = 'object' THEN settings::jsonb -> 'clientDetails' ELSE '{}'::jsonb END || '{"forms":false,"security":false}'::jsonb)::text
WHERE settings::jsonb #> '{modules,client_details}' = 'false'::jsonb;
UPDATE projects SET settings = jsonb_set(settings::jsonb, '{clientDetails}',
    CASE WHEN jsonb_typeof(settings::jsonb -> 'clientDetails') = 'object' THEN settings::jsonb -> 'clientDetails' ELSE '{}'::jsonb END || '{"forms":false,"security":false}'::jsonb)::text
WHERE settings::jsonb #> '{modules,client_details}' = 'false'::jsonb;

INSERT INTO meta (key, value) SELECT 'instance.signIn', '{}'
WHERE (SELECT m.value::jsonb -> 'magic_link' FROM meta m WHERE m.key = 'instance.modules') = 'true'::jsonb
ON CONFLICT (key) DO NOTHING;
UPDATE meta SET value = (value::jsonb || '{"magic_link":true}'::jsonb)::text
WHERE key = 'instance.signIn' AND CASE WHEN key = 'instance.signIn' THEN jsonb_typeof(value::jsonb) = 'object' ELSE false END
  AND (SELECT m.value::jsonb -> 'magic_link' FROM meta m WHERE m.key = 'instance.modules') = 'true'::jsonb;

INSERT INTO meta (key, value) SELECT 'instance.site_address.serve_probe', '{"enabled":true}'
WHERE (SELECT m.value::jsonb -> 'reach_probe' FROM meta m WHERE m.key = 'instance.modules') = 'true'::jsonb
ON CONFLICT (key) DO NOTHING;

UPDATE meta SET value = (value::jsonb - 'type_locks' - 'calendar' - 'preview_links' - 'magic_link' - 'reach_probe' - 'client_details')::text
WHERE key = 'instance.modules' AND CASE WHEN key = 'instance.modules' THEN jsonb_typeof(value::jsonb) = 'object' ELSE false END;
DELETE FROM meta WHERE key = 'instance.modules' AND value = '{}';
UPDATE organizations SET settings = jsonb_set(settings::jsonb, '{modules}', (settings::jsonb -> 'modules') - 'type_locks' - 'calendar' - 'preview_links' - 'magic_link' - 'reach_probe' - 'client_details')::text
WHERE jsonb_typeof(settings::jsonb -> 'modules') = 'object';
UPDATE organizations SET settings = (settings::jsonb - 'modules')::text WHERE settings::jsonb -> 'modules' = '{}'::jsonb;
UPDATE projects SET settings = jsonb_set(settings::jsonb, '{modules}', (settings::jsonb -> 'modules') - 'type_locks' - 'calendar' - 'preview_links' - 'magic_link' - 'reach_probe' - 'client_details')::text
WHERE jsonb_typeof(settings::jsonb -> 'modules') = 'object';
UPDATE projects SET settings = (settings::jsonb - 'modules')::text WHERE settings::jsonb -> 'modules' = '{}'::jsonb;
