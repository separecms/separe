-- Organization agent templates (TES-551 M6, 0.132, workstream E, 2026-12-04; design §5.3: "as copies, not links"). An
-- organization's administrators define custom agents its projects can copy (src/ai/agent-templates.ts). data: the agent
-- fields a copy takes (JSON: icon, role, tools, autonomy, requireApproval, budget, limits, instructions).
-- instructions_locked: the copies' instructions are binding (the M1 lock rule): a project cannot change, replace or
-- delete them while the template exists and stays locked; it takes the template's newer text with "update from
-- template". ai_agents.template: where a copy came from (JSON: templateId, organizationId, slug, version), NULL for an
-- agent made in the project. Twin: src/store/postgres/migrations/042_ai_agent_templates.sql.
CREATE TABLE ai_agent_templates (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  instructions_locked INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, slug)
);
ALTER TABLE ai_agents ADD COLUMN template TEXT;
