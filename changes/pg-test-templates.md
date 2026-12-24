Summary:
- Changed: the unit tests on Postgres write nothing to the disk: each test file gets a copy of one migrated database, dropped when it ends.

### Changed

- **Unit tests on Postgres** (`npm run test:pg`, for contributors): each test file has a database of its own, a copy of a template that is migrated once per run, and the runner drops it when the file ends. The throwaway server keeps its data in memory. A server of your own in `SEPARE_TEST_PG_URL` needs a role that may create databases ([Tests and database engines](../CONTRIBUTING.md#tests-and-database-engines)).
