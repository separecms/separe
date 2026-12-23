-- The review inbox (TES-771): how a person decided an AI proposal, as JSON. NULL: undecided, or decided before 054.
-- { reason?: text the agent reads (a rejection's reason), appliedPaths?: the fields kept when only some were applied,
--   skippedPaths?, editedPaths?: fields the person changed before approving (written as the person, not as the AI),
--   instructionId?: the proposed instruction a rejection's reason became }. Twin: src/store/postgres/migrations/054_review_decisions.sql.
ALTER TABLE ai_proposals ADD COLUMN decision TEXT;
