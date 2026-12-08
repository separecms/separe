-- Project notes (TES-586, 2026-11-23): who follows a note, its reminders and the notifications of the notes module
-- (src/notes/service.ts; docs/guides/notes.md). The notes and notebooks themselves are documents of the built-in
-- private types separe.note and separe.notebook (src/notes/model.ts); these tables hold the per-person state around them.
-- Twin: src/store/postgres/migrations/007_notes.sql.
--
-- note_subscribers: one row per note and person who hears about its changes, comments and reminders (the author from
-- the start). Kept while the note is in the Trash; removed with the note when it is deleted for good.
CREATE TABLE note_subscribers (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, note_id, user_id)
);
CREATE INDEX note_subscribers_user ON note_subscribers (user_id, project_id);

-- note_reminders: a date and time at which a note notifies its subscribers once (`sent_at`). The reminder job reads
-- the due rows (src/notes/reminders.ts), so a reminder survives a restart. Deleting the note cancels its reminders.
CREATE TABLE note_reminders (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL,
  at TEXT NOT NULL,
  text TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX note_reminders_due ON note_reminders (sent_at, at);
CREATE INDEX note_reminders_note ON note_reminders (dataset_id, note_id);

-- note_notifications: a person's notices about notes they follow, in the Studio's bell: `reason` updated (rapid edits
-- coalesce into one unread row: `count`), comment (`comment_id`) or reminder (`reminder_id`). No text is stored; the
-- excerpt is read from the note when the notices are listed, and only while the person may still read it.
-- `note_created_at` tells this note from an earlier one with the same id. `emailed_at`: when an email went out for it.
CREATE TABLE note_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL,
  note_created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  comment_id TEXT,
  reminder_id TEXT,
  actor_kind TEXT,
  actor_id TEXT,
  agent TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  read_at TEXT,
  emailed_at TEXT
);
CREATE INDEX note_notifications_user ON note_notifications (user_id, project_id, created_at);
CREATE INDEX note_notifications_note ON note_notifications (dataset_id, note_id);
