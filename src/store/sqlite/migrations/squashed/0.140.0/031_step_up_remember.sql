-- A remembered confirmation (TES-693, 2026-12-01): "Don't ask again for 1 hour" in the step-up dialog ("Confirm it's
-- you", src/auth/step-up.ts). step_up_until is the end of the window in which this session's sensitive changes need no
-- new password or code (NULL: none). It belongs to the session row, so it ends with the session (sign-out, expiry,
-- revocation), and the server clears it on a password change, a two-factor change, "Sign out everywhere", "Ask me
-- again" and when the instance admin turns the choice off. The column is cached with the session
-- (src/store/read-cache.ts TRACKED_COLUMNS); on SQLite the change triggers are created by the server on every start.
-- Twin: src/store/postgres/migrations/031_step_up_remember.sql.
ALTER TABLE sessions ADD COLUMN step_up_until TEXT;
