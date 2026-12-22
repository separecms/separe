-- TES-935: what a person's review of an agent's draft settled (src/ai/content-reviews.ts): one row per write whose text
-- a signed-in person approved at exactly the revision they saw. The origin judge (src/ai/content-origin.ts) counts such
-- a write as the members' own. Written by the draft review only, never by an import, a copy or a request's content.
-- Twin: src/store/postgres/migrations/126_content_reviews.sql.
CREATE TABLE content_reviews (
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  rev TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, document_id, transaction_id)
);
CREATE INDEX content_reviews_user ON content_reviews(user_id);
