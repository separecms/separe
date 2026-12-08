-- The read cache's change trigger carries the product's name (TES-720, 0.128, 2026-12-04): the trigger tessera_changes
-- becomes separe_changes, its function tessera_notify_change() becomes separe_notify_change(), and the NOTIFY channel
-- becomes separe_changes (src/store/postgres/worker.ts LISTENs on it). The function is renamed in place, so every
-- trigger keeps pointing at it, and then replaced with the new channel; each trigger is renamed in place, so its events
-- (the UPDATE OF column lists of 028, 029 and 031) stay as they are. Only this schema's triggers change.
-- Twin: src/store/sqlite/migrations/037_change_trigger_name.sql.
ALTER FUNCTION tessera_notify_change() RENAME TO separe_notify_change;
CREATE OR REPLACE FUNCTION separe_notify_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('separe_changes', TG_TABLE_SCHEMA);
  RETURN NULL;
END
$$;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE t.tgname = 'tessera_changes' AND c.relnamespace = current_schema()::regnamespace
  LOOP
    EXECUTE format('ALTER TRIGGER tessera_changes ON %I RENAME TO separe_changes', r.relname);
  END LOOP;
END
$$;
