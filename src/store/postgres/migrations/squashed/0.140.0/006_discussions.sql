-- Project discussions (feat/discussions, TES-585, 2026-11-23): a forum per project, the `discussions` module
-- (src/discussions/service.ts; docs/guides/discussions.md). Twin: src/store/sqlite/migrations/006_discussions.sql.
--
-- A discussion is a thread of the comments engine anchored to the project instead of a document: its posts are rows of
-- `comments` (and their files, reactions and notifications the rows of comment_attachments, comment_reactions and
-- comment_notifications), with dataset_id NULL, document_type '~discussion' (never a type name) and document_id the
-- discussion's id. `discussions` holds what a thread on a document does not have: the title, the category, pinned,
-- locked and the answer. No second message or attachment store.
--
-- The posts and files of a discussion have no dataset.
ALTER TABLE comments ALTER COLUMN dataset_id DROP NOT NULL;
ALTER TABLE comment_attachments ALTER COLUMN dataset_id DROP NOT NULL;

-- The posts of a discussion, in order.
CREATE INDEX comments_discussion ON comments (project_id, document_id, created_at);

-- discussion_categories: optional, per project, managed by project admins. `color`: a name from the Studio's palette.
CREATE TABLE discussion_categories (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'gray',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX discussion_categories_project ON discussion_categories (project_id, position);

-- discussions: one row per thread. `thread_id`: its first post (comments.id, the post that holds the opening text).
-- `last_activity_at`: the newest live post. Pinned and locked by project admins; `answer_id`: the reply marked as the
-- answer (the author or an admin). The Trash is `deleted_at` (the posts stay as they are; the retention job deletes the
-- discussion with its posts after the Trash days). `author_id`: the person, or the project token without a person.
CREATE TABLE discussions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category_id TEXT REFERENCES discussion_categories(id) ON DELETE SET NULL,
  author_kind TEXT NOT NULL,
  author_id TEXT NOT NULL,
  agent TEXT,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  last_activity_at TEXT NOT NULL,
  pinned_at TEXT,
  pinned_by TEXT,
  locked_at TEXT,
  locked_by TEXT,
  answer_id TEXT,
  answered_at TEXT,
  answered_by TEXT,
  deleted_at TEXT,
  deleted_by TEXT
);
CREATE INDEX discussions_project ON discussions (project_id, last_activity_at);

-- discussion_people: a person and a discussion. `following` 1: they get a notification (and an email, by their
-- switches) for every new reply; the author and everyone who replies follow on their own, unless they unfollowed
-- (`following` 0 is kept, so a later reply does not follow them again). `read_at`: when they last read it (unread:
-- a live post by someone else after it). `posted_at`: when they last wrote in it (the "Mine" filter, and "Waiting for
-- me": a mention or, in a discussion they started, a reply after it).
CREATE TABLE discussion_people (
  discussion_id TEXT NOT NULL REFERENCES discussions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  following INTEGER NOT NULL DEFAULT 0,
  followed_at TEXT,
  read_at TEXT,
  posted_at TEXT,
  PRIMARY KEY (discussion_id, user_id)
);
CREATE INDEX discussion_people_user ON discussion_people (user_id, project_id);
