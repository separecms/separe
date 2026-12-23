-- TES-864: who paid for an AI call: 'organization' when the organization's AI connection answered (src/ai/connection.ts),
-- NULL for the server's (every call before this migration). A project's budget counts the server's calls only.
-- The connections themselves are rows of `meta` (organization.llm:<organization id>), shaped like the server's.
-- Twin: src/store/postgres/migrations/107_organization_ai.sql.
ALTER TABLE ai_calls ADD COLUMN paid_by TEXT;
