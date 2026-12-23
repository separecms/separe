-- TES-982: a media library folder can be private: every file in it and in the folders below it is private too
-- (src/media/visibility.ts). A file's own state is in its document (`_visibility`). Existing folders and files stay public.
-- Twin: src/store/postgres/migrations/149_private_media.sql.
ALTER TABLE asset_folders ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
