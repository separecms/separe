-- The one Inbox (TES-771, src/inbox/): a person's notifications that are not comments, page mentions or notes, and the
-- person's own state of every Inbox item. Twin: src/store/postgres/migrations/062_inbox.sql.
--
-- inbox_notifications: one row per person and event (dedupe_key: a retried event or a second reminder never notifies
-- twice). `kind` is a notification kind of src/email/notifications.ts (agents.escalated, automations.failed,
-- review.requested, review.waiting, review.reminder, views.matched, ...). `subject` (JSON): what the row shows and
-- where it leads: { title, text?, path, documentId?, type?, taskId?, runId?, agentId?, automationId?, viewId? }; it is
-- checked again against the person's access when the Inbox lists it. `actor`: who caused it, as "<kind>:<id>".
CREATE TABLE inbox_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  subject TEXT NOT NULL,
  actor TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE UNIQUE INDEX inbox_notifications_one ON inbox_notifications (user_id, project_id, dedupe_key);
CREATE INDEX inbox_notifications_user ON inbox_notifications (user_id, project_id, created_at);

-- inbox_state: a person's snooze and done of any Inbox item, keyed by the item's id (a task id such as aiprop:..., or a
-- notification id of any source: cnt_..., mnt_..., inb_..., a note notice). A snoozed item comes back at
-- `snoozed_until`; a done update leaves the Inbox (it stays in the source's own list). Rows of decided tasks and
-- deleted notifications are removed by the Inbox job after 30 days.
CREATE TABLE inbox_state (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  snoozed_until TEXT,
  done_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id, item_id)
);
