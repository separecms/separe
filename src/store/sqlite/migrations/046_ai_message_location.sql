-- The assistant knows where the person is (TES-776): each message of the person stores the Studio location it was sent
-- from (JSON: { path, screen: { id, label }, params?, selection?: { ids, count }, documentId? }), so the transcript and
-- Server admin › AI › Activity show where each question was asked. NULL for answers and for clients that send none.
-- Twin: src/store/postgres/migrations/046_ai_message_location.sql.
ALTER TABLE ai_messages ADD COLUMN location TEXT;
