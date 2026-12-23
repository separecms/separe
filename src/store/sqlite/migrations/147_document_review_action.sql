-- TES-973: what a document review lets happen: 'publish' (the draft goes live), 'unpublish' or 'delete' (the published
-- version is taken down; content_key is then the hash of the published version, src/inbox/document-reviews.ts).
-- Twin: src/store/postgres/migrations/147_document_review_action.sql.
ALTER TABLE document_reviews ADD COLUMN action TEXT NOT NULL DEFAULT 'publish';
