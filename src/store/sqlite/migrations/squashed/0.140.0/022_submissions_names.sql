-- Submissions (TES-659, 2026-11-28): the forms screen is Submissions, so its identifiers say so. The automation triggers
-- inbox.status and inbox.assigned are submission.status and submission.assigned, the step inbox.update is
-- submission.update, the notification kind and email tag inbox.assigned is submissions.assigned, and an erasure from
-- the Submissions routes is recorded with the reason "api". Saved automations (every version, their trigger type),
-- runs, steps, durable waits, people's notification switches, held digest items and the email log move to the new
-- names. Dashboards keep no stored widget ids (020) and no webhook event names the forms.
-- Twin: src/store/postgres/migrations/022_submissions_names.sql.
UPDATE automation_versions SET definition = replace(replace(replace(definition, 'inbox.status', 'submission.status'), 'inbox.assigned', 'submission.assigned'), 'inbox.update', 'submission.update')
  WHERE definition LIKE '%inbox.%';
UPDATE automations SET trigger_type = 'submission.status' WHERE trigger_type = 'inbox.status';
UPDATE automations SET trigger_type = 'submission.assigned' WHERE trigger_type = 'inbox.assigned';
UPDATE automation_runs SET trigger_type = 'submission.status' WHERE trigger_type = 'inbox.status';
UPDATE automation_runs SET trigger_type = 'submission.assigned' WHERE trigger_type = 'inbox.assigned';
UPDATE automation_runs SET scope = replace(replace(scope, '"inbox.status"', '"submission.status"'), '"inbox.assigned"', '"submission.assigned"')
  WHERE scope LIKE '%"inbox.%';
UPDATE automation_steps SET type = 'submission.update' WHERE type = 'inbox.update';
UPDATE automation_waits SET event_type = 'submission.status' WHERE event_type = 'inbox.status';
UPDATE automation_waits SET spec = replace(spec, 'inbox.status', 'submission.status') WHERE spec LIKE '%inbox.status%';
UPDATE meta SET value = replace(value, '"inbox.assigned"', '"submissions.assigned"') WHERE key LIKE 'notify:%' AND value LIKE '%"inbox.assigned"%';
UPDATE notification_digest SET kind = 'submissions.assigned' WHERE kind = 'inbox.assigned';
UPDATE email_messages SET tag = 'submissions.assigned' WHERE tag = 'inbox.assigned';
UPDATE audit_log SET details = replace(details, '"reason":"inbox"', '"reason":"api"') WHERE action = 'submissions.erased' AND details LIKE '%"reason":"inbox"%';
