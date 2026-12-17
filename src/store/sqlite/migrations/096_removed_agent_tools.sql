-- Agent boundaries, leftovers (TES-856). Stored agent policies and AI agent tool lists stop naming what no longer
-- exists since 0.204, so the Studio's editors show only real tools and groups:
--   - the 39 MCP tools removed in 0.204 (their areas are Studio only: tokens, members, roles, AI agents and their goals,
--     instructions and eval cases, notification channels, chat connections, brand images, irreversible deletes,
--     the firewall and security traffic), and the entry writes:admin.tokens (every change to tokens and connections is
--     Studio only; writes:admin.members still holds update_profile on someone else, so it stays), are dropped from:
--       api_tokens, personal_tokens and organization_tokens .agent_policy and oauth_codes.policy ({ requireApproval });
--       ai_agents .require_approval, .tools.allow, .tools.deny and the keys of .trust;
--       ai_agent_templates.data (.requireApproval, .tools.allow, .tools.deny).
--     A policy left empty becomes NULL (none), like a policy saved empty; trust left empty becomes NULL.
--   - a policy that is exactly the old "Ask me before admin changes" of an OAuth grant (writes:admin.members,
--     writes:admin.tokens, writes:instance, writes:organizations) or the old "Ask before admin changes" preset (with
--     ops.copy, which always waits for a person) becomes the preset as it is now: writes:admin, writes:instance and
--     writes:organizations (src/mcp/policy.ts POLICY_PRESETS.admin), so it keeps asking before admin changes.
-- Saved agent versions (ai_agent_versions) are the history and stay as they were saved. Only rows that hold such a name change.
-- Twin: src/store/postgres/migrations/096_removed_agent_tools.sql.

CREATE TEMP TABLE removed_agent_tools (name TEXT PRIMARY KEY);
INSERT INTO removed_agent_tools (name) VALUES
  ('set_brand_image'), ('create_token'), ('update_token'), ('revoke_token'), ('invite_members'), ('update_members'),
  ('upsert_role'), ('delete_role'), ('set_user_role'), ('upsert_ai_agent'), ('delete_ai_agent'), ('upsert_ai_goal'),
  ('delete_ai_goal'), ('upsert_ai_instruction'), ('delete_ai_instruction'), ('upsert_ai_eval_case'), ('delete_ai_eval_case'), ('upsert_chat_connection'),
  ('test_chat_connection'), ('upsert_notification_channel'), ('delete_notification_channel'), ('test_notification_channel'), ('delete_dataset'), ('restore_snapshot'),
  ('prune_revisions'), ('purge_deleted_document'), ('start_update'), ('delete_server_backup'), ('delete_other_files'), ('get_firewall'),
  ('update_firewall'), ('test_firewall'), ('update_firewall_lists'), ('list_traffic'), ('block_client'), ('unblock_client'),
  ('list_sign_ins'), ('list_user_sign_ins'), ('read_user_ai_preferences'), ('writes:admin.tokens');

-- The old admin presets → the preset as it is now.
UPDATE api_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array' AND json_array_length(agent_policy, '$.requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM json_each(api_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value IN ('writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations')) = 4;
UPDATE api_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array' AND json_array_length(agent_policy, '$.requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM json_each(api_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value IN ('writes:admin', 'writes:instance', 'writes:organizations', 'ops.copy')) = 4;
UPDATE personal_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array' AND json_array_length(agent_policy, '$.requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM json_each(personal_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value IN ('writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations')) = 4;
UPDATE personal_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array' AND json_array_length(agent_policy, '$.requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM json_each(personal_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value IN ('writes:admin', 'writes:instance', 'writes:organizations', 'ops.copy')) = 4;
UPDATE organization_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array' AND json_array_length(agent_policy, '$.requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM json_each(organization_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value IN ('writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations')) = 4;
UPDATE organization_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array' AND json_array_length(agent_policy, '$.requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM json_each(organization_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value IN ('writes:admin', 'writes:instance', 'writes:organizations', 'ops.copy')) = 4;
UPDATE oauth_codes SET policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE json_valid(policy) AND json_type(policy, '$.requireApproval') = 'array' AND json_array_length(policy, '$.requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM json_each(oauth_codes.policy, '$.requireApproval') AS e WHERE e.value IN ('writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations')) = 4;
UPDATE oauth_codes SET policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE json_valid(policy) AND json_type(policy, '$.requireApproval') = 'array' AND json_array_length(policy, '$.requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM json_each(oauth_codes.policy, '$.requireApproval') AS e WHERE e.value IN ('writes:admin', 'writes:instance', 'writes:organizations', 'ops.copy')) = 4;

-- Policies: the removed names out.
UPDATE api_tokens SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_object('requireApproval', json_group_array(k.value)) END
  FROM (SELECT e.value FROM json_each(api_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(api_tokens.agent_policy, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE personal_tokens SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_object('requireApproval', json_group_array(k.value)) END
  FROM (SELECT e.value FROM json_each(personal_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(personal_tokens.agent_policy, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE organization_tokens SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_object('requireApproval', json_group_array(k.value)) END
  FROM (SELECT e.value FROM json_each(organization_tokens.agent_policy, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(agent_policy) AND json_type(agent_policy, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(organization_tokens.agent_policy, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE oauth_codes SET policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_object('requireApproval', json_group_array(k.value)) END
  FROM (SELECT e.value FROM json_each(oauth_codes.policy, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(policy) AND json_type(policy, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(oauth_codes.policy, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));

-- AI agents: the ask-first list, the tools allowed and denied beyond the toolsets, the trust per action.
UPDATE ai_agents SET require_approval = (
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agents.require_approval) AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)
WHERE json_valid(require_approval) AND json_type(require_approval) = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agents.require_approval) AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agents SET tools = json_set(tools, '$.allow', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agents.tools, '$.allow') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(tools) AND json_type(tools, '$.allow') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agents.tools, '$.allow') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agents SET tools = json_set(tools, '$.deny', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agents.tools, '$.deny') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(tools) AND json_type(tools, '$.deny') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agents.tools, '$.deny') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agents SET trust = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_group_object(e.key, e.value) END
  FROM json_each(ai_agents.trust) AS e WHERE e.key NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE json_valid(trust) AND json_type(trust) = 'object'
  AND EXISTS (SELECT 1 FROM json_each(ai_agents.trust) AS o WHERE o.key IN (SELECT name FROM removed_agent_tools));

-- The organizations' agent templates.
UPDATE ai_agent_templates SET data = json_set(data, '$.requireApproval', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agent_templates.data, '$.requireApproval') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(data) AND json_type(data, '$.requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agent_templates.data, '$.requireApproval') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agent_templates SET data = json_set(data, '$.tools.allow', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agent_templates.data, '$.tools.allow') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(data) AND json_type(data, '$.tools.allow') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agent_templates.data, '$.tools.allow') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));
UPDATE ai_agent_templates SET data = json_set(data, '$.tools.deny', json((
  SELECT json_group_array(k.value) FROM (SELECT e.value FROM json_each(ai_agent_templates.data, '$.tools.deny') AS e WHERE e.value NOT IN (SELECT name FROM removed_agent_tools) ORDER BY e.key) AS k
)))
WHERE json_valid(data) AND json_type(data, '$.tools.deny') = 'array'
  AND EXISTS (SELECT 1 FROM json_each(ai_agent_templates.data, '$.tools.deny') AS o WHERE o.value IN (SELECT name FROM removed_agent_tools));

DROP TABLE removed_agent_tools;
