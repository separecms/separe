-- TES-931: what the agent changed in a draft that waits for review, so Approve and Reject act on that change alone
-- (src/agent/draft-change.ts). JSON: { created, fields: { <path>: { before, after: [hashes] } } }. NULL: the draft was
-- proposed before this column existed; its review says that the change is not recorded and Reject refuses to guess.
-- Twin: src/store/postgres/migrations/105_agent_proposal_change.sql.
ALTER TABLE agent_proposals ADD COLUMN change TEXT;
