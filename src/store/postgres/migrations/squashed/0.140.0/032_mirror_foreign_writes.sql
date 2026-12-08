-- Document mirrors follow other processes' writes (2026-12-02). A server answers content reads from an in-memory mirror
-- of each dataset; a commit by another process (the server CLI in local mode, a second server during a deploy) went
-- unseen, and an edit then built a draft from the stale copy. Every content commit inserts one row into transactions,
-- so a row there is the signal: NOTIFY separe_documents with "<schema> t <dataset id>". Each server's connection
-- LISTENs, ignores its own connection's notifications (by backend pid) and drops the mirrors of the datasets named
-- (src/store/document-changes.ts). A move of a dataset's public content version (the ETag of public reads, cached by
-- the read cache, whose trigger skips that column) sends "<schema> v <dataset id>". pg_notify folds equal payloads of
-- one transaction into one notification.
--
-- separe_assert_revisions: a commit checks, inside its transaction and under the write lock, that the documents it
-- writes still have the revisions its mirror held ({"id": "rev" or null for absent}); the first that differs raises
-- SQLSTATE SP409 and nothing is written (src/store/sqlite/content-store.ts answers 409 revision_mismatch).
-- Twin: src/store/sqlite/migrations/032_mirror_foreign_writes.sql.
CREATE FUNCTION separe_notify_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('separe_documents', TG_TABLE_SCHEMA || ' t ' || NEW.dataset_id);
  RETURN NULL;
END $$;
CREATE TRIGGER separe_documents AFTER INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION separe_notify_transaction();

CREATE FUNCTION separe_notify_content_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('separe_documents', TG_TABLE_SCHEMA || ' v ' || NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER separe_content_version AFTER UPDATE OF content_version ON datasets FOR EACH ROW EXECUTE FUNCTION separe_notify_content_version();

CREATE FUNCTION separe_assert_revisions(ds TEXT, expected TEXT) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE stale TEXT;
BEGIN
  SELECT e.key INTO stale FROM json_each_text(expected::json) AS e
    LEFT JOIN documents AS d ON d.dataset_id = ds AND d.id = e.key
    WHERE d.rev IS DISTINCT FROM e.value LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'separe_stale_document %', stale USING ERRCODE = 'SP409';
  END IF;
  RETURN 0;
END $$;
