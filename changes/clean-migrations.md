## Fewer migrations

Summary:
- Changed: A new database is made from one clean schema file instead of 60 migrations. Existing databases upgrade as before, with all their data

### Changed
- **One clean baseline for new databases.** `000_baseline.sql` is the final schema of every migration so far, on SQLite and Postgres. The old files stay in `squashed/0.251.0/`: a database of an earlier release runs those it lacks on the next start, and is then recorded as being on the new baseline.

### Upgrade notes
- **Nothing to do for a database of 0.140.0 or later**, which includes every version on npm. The log of the first start has one line that says the database was recognized.
- **A database older than 0.140.0** (made from a source checkout) is refused with `database_schema_unknown` and stays as it is. Start Separe 0.250.0 on it once, then this version.
