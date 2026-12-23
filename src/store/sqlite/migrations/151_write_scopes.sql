-- Write scopes: which documents and fields the holder of a role or a project token may change.
-- write_scope: JSON { "filter": string | null, "fields": string[] | null }; NULL = no limit. A value that cannot be
-- read allows no write (src/auth/write-scope.ts), unlike the types column, which has a default.
ALTER TABLE roles ADD COLUMN write_scope TEXT;
ALTER TABLE organization_roles ADD COLUMN write_scope TEXT;
ALTER TABLE api_tokens ADD COLUMN write_scope TEXT;
