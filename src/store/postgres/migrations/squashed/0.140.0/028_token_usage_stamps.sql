-- Token usage stamps do not drop the read cache (TES-680, 2026-11-30): a token's last_used_at changes once a minute per
-- token in use, and the change trigger of its table (000_baseline.sql) sent NOTIFY for it, which emptied the whole admin
-- read cache of every server process (src/store/read-cache.ts). The triggers of the token tables now fire on the cached
-- columns only: every column but last_used_at, the same lists as TRACKED_COLUMNS in src/store/read-cache.ts
-- (test/read-cache.test.ts checks both). The process that stamps a token drops that token's own cache entries.
-- Twin: src/store/sqlite/migrations/028_token_usage_stamps.sql.
DROP TRIGGER tessera_changes ON api_tokens;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, project_id, label, token_hash, token_prefix, permissions, datasets, created_by, created_at, expires_at, rate_limit, types, agent_policy, origin, role, agent_id, acts_as_agent_id OR TRUNCATE ON api_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

DROP TRIGGER tessera_changes ON personal_tokens;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, user_id, kind, label, token_hash, token_prefix, permissions, projects, datasets, types, agent_policy, rate_limit, created_at, expires_at, project_datasets, organization_id, org_scope OR TRUNCATE ON personal_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

DROP TRIGGER tessera_changes ON organization_tokens;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, organization_id, label, role, token_hash, token_prefix, created_by, created_at, expires_at, agent_policy, rate_limit OR TRUNCATE ON organization_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

DROP TRIGGER tessera_changes ON oauth_grants;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, client_id, user_id, project_id, api_token_id, personal_token_id, resource, created_at OR TRUNCATE ON oauth_grants FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

DROP TRIGGER tessera_changes ON oauth_clients;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, secret_hash, name, redirect_uris, grant_types, auth_method, scope, client_uri, logo_uri, software_id, software_version, source, registered_ip, created_at, updated_at OR TRUNCATE ON oauth_clients FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();
