-- TES-864: what an organization's own AI connection spent in a period (src/ai/log.ts), summed before every call on it
-- when the organization set a spending cap. The cap itself is part of the connection's row (organization.llm:<id>).
-- Twin: src/store/postgres/migrations/125_organization_ai_budget.sql.
CREATE INDEX ai_calls_organization_paid ON ai_calls(organization_id, ts) WHERE paid_by = 'organization';
