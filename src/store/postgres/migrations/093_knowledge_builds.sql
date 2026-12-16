-- TES-763 (M3): the knowledge builder (src/knowledge/build.ts). A build reads a knowledge base's sources, plans topics
-- from their passages and writes one entry per topic into a content release for review; `report` is what it did (JSON).
-- `run_id` is its AI run (ai_runs: steps, cost), `release_id` the release it wrote (in the base's dataset).
-- An issue is what a build raised for a person (Tasks, kind knowledge_issue): sources that disagree (conflict) or
-- something the sources do not cover (gap). `signature` is the issue's identity for later builds (a dismissed or
-- resolved issue is not raised again while its sources say the same); `data` its facts (JSON), `resolution` the
-- person's choice (JSON: the kept value, the note, the instruction it saved).
-- Twin: src/store/sqlite/migrations/093_knowledge_builds.sql.
CREATE TABLE knowledge_builds (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  base TEXT NOT NULL,
  dataset TEXT NOT NULL,
  run_id TEXT,
  release_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','cancelled')),
  full_build BIGINT NOT NULL DEFAULT 0,
  started_by TEXT,
  report TEXT,
  error TEXT,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX knowledge_builds_base ON knowledge_builds (project_id, base, created_at);
CREATE TABLE knowledge_issues (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  base TEXT NOT NULL,
  dataset TEXT NOT NULL,
  build_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('conflict','gap')),
  topic TEXT NOT NULL,
  entry_id TEXT,
  signature TEXT NOT NULL,
  title TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('open','resolved','dismissed','outdated')),
  resolution TEXT,
  decided_by TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX knowledge_issues_project ON knowledge_issues (project_id, status, created_at);
CREATE INDEX knowledge_issues_signature ON knowledge_issues (project_id, base, signature);
