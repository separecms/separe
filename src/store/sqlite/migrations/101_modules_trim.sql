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
-- Twin: src/store/postgres/migrations/101_modules_trim.sql.

UPDATE projects SET settings = json_set(settings, '$.previewLinks', json_patch(
    CASE WHEN json_type(settings, '$.previewLinks') = 'object' THEN json_extract(settings, '$.previewLinks') ELSE '{}' END, '{"share":"nobody"}'))
WHERE NOT (
  COALESCE((SELECT json_type(m.value, '$.preview_links') FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value)), '') = 'true'
  AND COALESCE((SELECT json_type(o.settings, '$.modules.preview_links') FROM organizations o WHERE o.id = projects.organization_id), '') <> 'false'
  AND COALESCE(json_type(settings, '$.modules.preview_links'), '') <> 'false'
);

INSERT INTO meta (key, value) SELECT 'clientDetails', '{}'
WHERE (SELECT json_type(m.value, '$.client_details') FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value)) = 'true'
ON CONFLICT (key) DO NOTHING;
UPDATE meta SET value = CASE
    WHEN (SELECT json_type(m.value, '$.client_details') FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value)) = 'true'
    THEN json_patch('{"forms":true,"security":true}', value)
    ELSE json_remove(value, '$.forms', '$.security') END
WHERE key = 'clientDetails' AND json_valid(value) AND json_type(value) = 'object';
UPDATE organizations SET settings = json_set(settings, '$.clientDetails', json_patch(
    CASE WHEN json_type(settings, '$.clientDetails') = 'object' THEN json_extract(settings, '$.clientDetails') ELSE '{}' END, '{"forms":false,"security":false}'))
WHERE json_type(settings, '$.modules.client_details') = 'false';
UPDATE projects SET settings = json_set(settings, '$.clientDetails', json_patch(
    CASE WHEN json_type(settings, '$.clientDetails') = 'object' THEN json_extract(settings, '$.clientDetails') ELSE '{}' END, '{"forms":false,"security":false}'))
WHERE json_type(settings, '$.modules.client_details') = 'false';

INSERT INTO meta (key, value) SELECT 'instance.signIn', '{}'
WHERE (SELECT json_type(m.value, '$.magic_link') FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value)) = 'true'
ON CONFLICT (key) DO NOTHING;
UPDATE meta SET value = json_set(value, '$.magic_link', json('true'))
WHERE key = 'instance.signIn' AND json_valid(value) AND json_type(value) = 'object'
  AND (SELECT json_type(m.value, '$.magic_link') FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value)) = 'true';

INSERT INTO meta (key, value) SELECT 'instance.site_address.serve_probe', '{"enabled":true}'
WHERE (SELECT json_type(m.value, '$.reach_probe') FROM meta m WHERE m.key = 'instance.modules' AND json_valid(m.value)) = 'true'
ON CONFLICT (key) DO NOTHING;

UPDATE meta SET value = json_remove(value, '$.type_locks', '$.calendar', '$.preview_links', '$.magic_link', '$.reach_probe', '$.client_details')
WHERE key = 'instance.modules' AND json_valid(value) AND json_type(value) = 'object';
DELETE FROM meta WHERE key = 'instance.modules' AND value = '{}';
UPDATE organizations SET settings = json_remove(settings, '$.modules.type_locks', '$.modules.calendar', '$.modules.preview_links', '$.modules.magic_link', '$.modules.reach_probe', '$.modules.client_details')
WHERE json_type(settings, '$.modules') = 'object';
UPDATE organizations SET settings = json_remove(settings, '$.modules') WHERE json_extract(settings, '$.modules') = '{}';
UPDATE projects SET settings = json_remove(settings, '$.modules.type_locks', '$.modules.calendar', '$.modules.preview_links', '$.modules.magic_link', '$.modules.reach_probe', '$.modules.client_details')
WHERE json_type(settings, '$.modules') = 'object';
UPDATE projects SET settings = json_remove(settings, '$.modules') WHERE json_extract(settings, '$.modules') = '{}';
