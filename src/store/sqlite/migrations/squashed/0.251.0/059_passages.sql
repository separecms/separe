-- Passages and file text (TES-763, src/knowledge/passages.ts, src/knowledge/file-text.ts): a derived index, never a
-- second source of truth. A document version (or an uploaded file's text) is split into passages at headings and
-- paragraphs, each with where it comes from: the stored id (`drafts.<id>` for a draft, the asset id for a file), the
-- revision it was cut from, the field path, the heading trail, the page of a file and the character offsets in the
-- field's plain text. `passage_key` is stable while the text it starts with stays (a block's _key, a page and its
-- number): citations point at it. `folded` is the text folded for keyword matching (accents and case).
-- search_files records each file asset's extraction: ok, empty (no text), unsupported, too_large or failed.
-- Both tables are derived (src/store/derived-tables.ts: never copied between engines or kept in backups) and are
-- rebuilt from the documents and files: a passage whose revision is not its document's is cut again when read.
-- Twin: src/store/postgres/migrations/059_passages.sql.
CREATE TABLE search_passages (
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  rev TEXT NOT NULL,
  passage_key TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  page INTEGER,
  char_start INTEGER NOT NULL,
  char_end INTEGER NOT NULL,
  text TEXT NOT NULL,
  folded TEXT NOT NULL,
  PRIMARY KEY (dataset_id, source_id, seq)
);
CREATE TABLE search_files (
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL,
  sha1 TEXT NOT NULL,
  status TEXT NOT NULL,
  pages INTEGER,
  chars INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  extracted_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, asset_id)
);
