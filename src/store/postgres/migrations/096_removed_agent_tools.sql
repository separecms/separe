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
-- Twin: src/store/sqlite/migrations/096_removed_agent_tools.sql. jsonb rewrites the text (key order, spaces) of the
-- rows it changes; CASE keeps the cast away from text that is not a JSON object or array (the app always writes one).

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
WHERE CASE WHEN agent_policy LIKE '{%' THEN jsonb_typeof(agent_policy::jsonb -> 'requireApproval') = 'array' AND jsonb_array_length(agent_policy::jsonb -> 'requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(agent_policy::jsonb -> 'requireApproval') AS e(value) WHERE e.value IN ('writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations')) = 4
  ELSE false END;
UPDATE api_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE CASE WHEN agent_policy LIKE '{%' THEN jsonb_typeof(agent_policy::jsonb -> 'requireApproval') = 'array' AND jsonb_array_length(agent_policy::jsonb -> 'requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(agent_policy::jsonb -> 'requireApproval') AS e(value) WHERE e.value IN ('writes:admin', 'writes:instance', 'writes:organizations', 'ops.copy')) = 4
  ELSE false END;
UPDATE personal_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE CASE WHEN agent_policy LIKE '{%' THEN jsonb_typeof(agent_policy::jsonb -> 'requireApproval') = 'array' AND jsonb_array_length(agent_policy::jsonb -> 'requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(agent_policy::jsonb -> 'requireApproval') AS e(value) WHERE e.value IN ('writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations')) = 4
  ELSE false END;
UPDATE personal_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE CASE WHEN agent_policy LIKE '{%' THEN jsonb_typeof(agent_policy::jsonb -> 'requireApproval') = 'array' AND jsonb_array_length(agent_policy::jsonb -> 'requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(agent_policy::jsonb -> 'requireApproval') AS e(value) WHERE e.value IN ('writes:admin', 'writes:instance', 'writes:organizations', 'ops.copy')) = 4
  ELSE false END;
UPDATE organization_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE CASE WHEN agent_policy LIKE '{%' THEN jsonb_typeof(agent_policy::jsonb -> 'requireApproval') = 'array' AND jsonb_array_length(agent_policy::jsonb -> 'requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(agent_policy::jsonb -> 'requireApproval') AS e(value) WHERE e.value IN ('writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations')) = 4
  ELSE false END;
UPDATE organization_tokens SET agent_policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE CASE WHEN agent_policy LIKE '{%' THEN jsonb_typeof(agent_policy::jsonb -> 'requireApproval') = 'array' AND jsonb_array_length(agent_policy::jsonb -> 'requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(agent_policy::jsonb -> 'requireApproval') AS e(value) WHERE e.value IN ('writes:admin', 'writes:instance', 'writes:organizations', 'ops.copy')) = 4
  ELSE false END;
UPDATE oauth_codes SET policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE CASE WHEN policy LIKE '{%' THEN jsonb_typeof(policy::jsonb -> 'requireApproval') = 'array' AND jsonb_array_length(policy::jsonb -> 'requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(policy::jsonb -> 'requireApproval') AS e(value) WHERE e.value IN ('writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations')) = 4
  ELSE false END;
UPDATE oauth_codes SET policy = '{"requireApproval":["writes:admin","writes:instance","writes:organizations"]}'
WHERE CASE WHEN policy LIKE '{%' THEN jsonb_typeof(policy::jsonb -> 'requireApproval') = 'array' AND jsonb_array_length(policy::jsonb -> 'requireApproval') = 4
  AND (SELECT COUNT(DISTINCT e.value) FROM jsonb_array_elements_text(policy::jsonb -> 'requireApproval') AS e(value) WHERE e.value IN ('writes:admin', 'writes:instance', 'writes:organizations', 'ops.copy')) = 4
  ELSE false END;

-- Policies: the removed names out.
UPDATE api_tokens AS x SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_build_object('requireApproval', jsonb_agg(e.value ORDER BY e.pos))::text END
  FROM jsonb_array_elements(x.agent_policy::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN x.agent_policy LIKE '{%' THEN jsonb_typeof(x.agent_policy::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.agent_policy::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE personal_tokens AS x SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_build_object('requireApproval', jsonb_agg(e.value ORDER BY e.pos))::text END
  FROM jsonb_array_elements(x.agent_policy::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN x.agent_policy LIKE '{%' THEN jsonb_typeof(x.agent_policy::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.agent_policy::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE organization_tokens AS x SET agent_policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_build_object('requireApproval', jsonb_agg(e.value ORDER BY e.pos))::text END
  FROM jsonb_array_elements(x.agent_policy::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN x.agent_policy LIKE '{%' THEN jsonb_typeof(x.agent_policy::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.agent_policy::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE oauth_codes AS x SET policy = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_build_object('requireApproval', jsonb_agg(e.value ORDER BY e.pos))::text END
  FROM jsonb_array_elements(x.policy::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN x.policy LIKE '{%' THEN jsonb_typeof(x.policy::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.policy::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;

-- AI agents: the ask-first list, the tools allowed and denied beyond the toolsets, the trust per action.
UPDATE ai_agents AS a SET require_approval = COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(a.require_approval::jsonb) WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb)::text
WHERE CASE WHEN a.require_approval LIKE '[%' THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(a.require_approval::jsonb) AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agents AS a SET tools = jsonb_set(a.tools::jsonb, '{allow}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(a.tools::jsonb -> 'allow') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN a.tools LIKE '{%' THEN jsonb_typeof(a.tools::jsonb -> 'allow') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(a.tools::jsonb -> 'allow') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agents AS a SET tools = jsonb_set(a.tools::jsonb, '{deny}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(a.tools::jsonb -> 'deny') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN a.tools LIKE '{%' THEN jsonb_typeof(a.tools::jsonb -> 'deny') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(a.tools::jsonb -> 'deny') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agents AS a SET trust = (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE jsonb_object_agg(e.key, e.value)::text END
  FROM jsonb_each(a.trust::jsonb) AS e(key, value) WHERE e.key NOT IN (SELECT name FROM removed_agent_tools)
)
WHERE CASE WHEN a.trust LIKE '{%' THEN EXISTS (SELECT 1 FROM jsonb_object_keys(a.trust::jsonb) AS o(key) WHERE o.key IN (SELECT name FROM removed_agent_tools))
  ELSE false END;

-- The organizations' agent templates.
UPDATE ai_agent_templates AS t SET data = jsonb_set(t.data::jsonb, '{requireApproval}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(t.data::jsonb -> 'requireApproval') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN t.data LIKE '{%' THEN jsonb_typeof(t.data::jsonb -> 'requireApproval') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.data::jsonb -> 'requireApproval') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agent_templates AS t SET data = jsonb_set(t.data::jsonb, '{tools,allow}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(t.data::jsonb -> 'tools' -> 'allow') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN t.data LIKE '{%' THEN jsonb_typeof(t.data::jsonb -> 'tools' -> 'allow') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.data::jsonb -> 'tools' -> 'allow') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;
UPDATE ai_agent_templates AS t SET data = jsonb_set(t.data::jsonb, '{tools,deny}', COALESCE((
  SELECT jsonb_agg(e.value ORDER BY e.pos) FROM jsonb_array_elements(t.data::jsonb -> 'tools' -> 'deny') WITH ORDINALITY AS e(value, pos)
  WHERE (e.value #>> '{}') NOT IN (SELECT name FROM removed_agent_tools)
), '[]'::jsonb))::text
WHERE CASE WHEN t.data LIKE '{%' THEN jsonb_typeof(t.data::jsonb -> 'tools' -> 'deny') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(t.data::jsonb -> 'tools' -> 'deny') AS o(value) WHERE o.value IN (SELECT name FROM removed_agent_tools))
  ELSE false END;

DROP TABLE removed_agent_tools;
