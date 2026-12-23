-- Preview links, leftovers (TES-561). A project token stored with an explicit permission list that was the editor
-- role's list in an earlier release (read, write, publish and assets; then also automations:read and automations:run;
-- then also discussions:read and discussions:write) and no role showed as a custom list, and lacked what the editor
-- role gained since: with the preview links module on, it could not share a preview or start an AI agent of the
-- editor role (403 ai_agent_exceeds_starter: preview:share). Such a token becomes the editor role, with the role's
-- list as it is now (src/auth/permissions.ts ROLE_PERMISSIONS.editor), as a token created with that list today is.
-- Other lists stay custom; tokens with a role already follow their role, and the credentials an automation made for
-- itself (automations.run_as_owned) keep exactly what its steps need.
-- Twin: src/store/sqlite/migrations/097_old_editor_tokens.sql.

UPDATE api_tokens SET role = 'editor', permissions = '["content:read","content:write","content:publish","assets:write","automations:read","automations:run","discussions:read","discussions:write","preview:share"]'
WHERE role IS NULL AND agent_id IS NULL AND id NOT IN (SELECT run_as FROM automations WHERE run_as_owned = 1 AND run_as IS NOT NULL)
  AND CASE WHEN permissions LIKE '[%' THEN jsonb_array_length(permissions::jsonb) = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(permissions::jsonb) AS e(value) WHERE e.value IN ('content:read', 'content:write', 'content:publish', 'assets:write')) = 4
  ELSE false END;
UPDATE api_tokens SET role = 'editor', permissions = '["content:read","content:write","content:publish","assets:write","automations:read","automations:run","discussions:read","discussions:write","preview:share"]'
WHERE role IS NULL AND agent_id IS NULL AND id NOT IN (SELECT run_as FROM automations WHERE run_as_owned = 1 AND run_as IS NOT NULL)
  AND CASE WHEN permissions LIKE '[%' THEN jsonb_array_length(permissions::jsonb) = 6
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(permissions::jsonb) AS e(value) WHERE e.value IN ('content:read', 'content:write', 'content:publish', 'assets:write', 'automations:read', 'automations:run')) = 6
  ELSE false END;
UPDATE api_tokens SET role = 'editor', permissions = '["content:read","content:write","content:publish","assets:write","automations:read","automations:run","discussions:read","discussions:write","preview:share"]'
WHERE role IS NULL AND agent_id IS NULL AND id NOT IN (SELECT run_as FROM automations WHERE run_as_owned = 1 AND run_as IS NOT NULL)
  AND CASE WHEN permissions LIKE '[%' THEN jsonb_array_length(permissions::jsonb) = 8
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(permissions::jsonb) AS e(value) WHERE e.value IN ('content:read', 'content:write', 'content:publish', 'assets:write', 'automations:read', 'automations:run', 'discussions:read', 'discussions:write')) = 8
  ELSE false END;
