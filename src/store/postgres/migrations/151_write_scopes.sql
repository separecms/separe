-- Write scopes: which documents and fields the holder of a role or a project token may change.
-- write_scope: JSON { "filter": string | null, "fields": string[] | null }; NULL = no limit. A value that cannot be
-- read allows no write (src/auth/write-scope.ts), unlike the types column, which has a default.
ALTER TABLE roles ADD COLUMN write_scope TEXT;
ALTER TABLE organization_roles ADD COLUMN write_scope TEXT;
ALTER TABLE api_tokens ADD COLUMN write_scope TEXT;
-- The change trigger of api_tokens names the cached columns (TRACKED_COLUMNS in src/store/read-cache.ts).
DROP TRIGGER separe_changes ON api_tokens;
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id, project_id, label, token_hash, token_prefix, permissions, datasets, created_by, created_at, expires_at, rate_limit, types, agent_policy, origin, role, agent_id, acts_as_agent_id, write_scope OR TRUNCATE ON api_tokens FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
