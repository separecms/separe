-- Locked documents (TES-852, src/sharing/): the general access of a document with a list, for everyone in the project
-- who is not on it. 'none': restricted, only its people and project admins read it (the behaviour of 080). 'view' or
-- 'comment': everyone reads it by their role (and comments with 'comment'), but only its people with edit or full, and
-- project admins, change it: the document is locked. Rows of 080 keep 'none'. The table is in the read cache
-- (src/store/read-cache.ts TRACKED_TABLES). Twin: src/store/postgres/migrations/081_document_lock.sql.
ALTER TABLE restricted_documents ADD COLUMN general_access TEXT NOT NULL DEFAULT 'none' CHECK (general_access IN ('none','view','comment'));
