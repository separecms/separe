-- The documents a background AI run was handed (TES-772, "Delegate to an agent…"): a JSON list of base document ids
-- of its dataset, named in the run's task as its context. The editor shows a run chip while a run on the open document
-- is active. NULL: a run started without documents.
-- Twin: src/store/postgres/migrations/051_ai_run_documents.sql.
ALTER TABLE ai_runs ADD COLUMN documents TEXT;
