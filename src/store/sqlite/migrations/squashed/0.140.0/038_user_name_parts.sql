-- Names like WordPress's user edit (owner, 2026-12-04): an account may store its name in parts. name_parts is JSON
-- (src/identity/names.ts NameParts): { firstName?, middleName?, lastName?, nickname?, display }, where display is how
-- the name is shown (firstLast, lastFirst, firstMiddleLast, lastFirstMiddle, first, last, nickname). users.name stays the
-- display name everything reads; the server derives it from the parts when they are saved. NULL: the account has a
-- single name only (every account before this migration), and nothing is derived or split.
-- Twin: src/store/postgres/migrations/038_user_name_parts.sql.
ALTER TABLE users ADD COLUMN name_parts TEXT;
