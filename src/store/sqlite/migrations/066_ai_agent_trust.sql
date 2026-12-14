-- Autonomous work (TES-773): an agent's trust per action (trust: JSON { "<tool or policy group>": "propose" | "notify"
-- | "silent" }; the fixed floor and the ask-first list still hold) and its quiet hours (quiet_hours: JSON { from, to,
-- timezone }, the hours in which runs that start without a person wait). NULL: none.
-- Twin: src/store/postgres/migrations/066_ai_agent_trust.sql.
ALTER TABLE ai_agents ADD COLUMN trust TEXT;
ALTER TABLE ai_agents ADD COLUMN quiet_hours TEXT;
