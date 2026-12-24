-- Write scopes of a person's agent credentials (personal agent tokens, connected apps that reach several projects).
-- write_scope as in 151: JSON { "filter", "fields", "locales"? }; NULL = no limit. The person's own limits always apply too.
ALTER TABLE personal_tokens ADD COLUMN write_scope TEXT;
-- The change trigger of personal_tokens names the cached columns (TRACKED_COLUMNS in src/store/read-cache.ts).
DROP TRIGGER separe_changes ON personal_tokens;
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id, user_id, kind, label, token_hash, token_prefix, permissions, projects, datasets, types, agent_policy, rate_limit, created_at, expires_at, project_datasets, organization_id, org_scope, write_scope OR TRUNCATE ON personal_tokens FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
