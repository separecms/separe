-- Preview links of media files: target_kind "files" (target_id: the first file, target_title: its name and how many
-- more), next to "document" and "release".
-- files: the fixed list of a link, JSON [{ "id", "private"?, "gone"? }]. The position in the list is the file's number in
-- the public addresses, so entries are never moved or removed: "gone" marks a file that was deleted. "private" is the
-- choice of whoever made the link to share a file that was private then; a file without it leaves the page when it
-- becomes private. NULL for the other kinds.
-- allow_download: 0 for a link that only shows the files. download_count: files and archives downloaded.
ALTER TABLE preview_links ADD COLUMN files TEXT;
ALTER TABLE preview_links ADD COLUMN allow_download INTEGER NOT NULL DEFAULT 1;
ALTER TABLE preview_links ADD COLUMN download_count INTEGER NOT NULL DEFAULT 0;
