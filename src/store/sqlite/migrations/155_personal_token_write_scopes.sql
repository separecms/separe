-- Write scopes of a person's agent credentials (personal agent tokens, connected apps that reach several projects).
-- write_scope as in 151: JSON { "filter", "fields", "locales"? }; NULL = no limit. The person's own limits always apply too.
ALTER TABLE personal_tokens ADD COLUMN write_scope TEXT;
