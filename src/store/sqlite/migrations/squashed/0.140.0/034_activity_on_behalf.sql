-- The person an agent acted for (0.121, workstream H, 2026-12-02): an event made through a personal agent credential
-- (a personal access token or an OAuth connection, ids pat_…) or a one-project OAuth grant names the person whose
-- connection it is (behalf_user_id; src/activity/log.ts actorOf). The actor filter matches it too, so "everything done
-- for this person" is one filter (src/activity/filters.ts). Events of personal credentials recorded before this step
-- get the credential's person while the credential exists. request_id is indexed for the grouping of the events of one
-- request (GET …/activity?group=request).
-- Twin: src/store/postgres/migrations/034_activity_on_behalf.sql.
ALTER TABLE audit_log ADD COLUMN behalf_user_id TEXT;
UPDATE audit_log SET behalf_user_id = (SELECT p.user_id FROM personal_tokens p WHERE p.id = audit_log.actor_id)
  WHERE actor_id LIKE 'pat\_%' ESCAPE '\' AND actor_kind IN ('agent', 'token');
CREATE INDEX audit_behalf ON audit_log(behalf_user_id, ts DESC) WHERE behalf_user_id IS NOT NULL;
CREATE INDEX audit_request ON audit_log(request_id) WHERE request_id IS NOT NULL;
