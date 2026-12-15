Summary:
- Contributors: `scripts/gates.sh --auto` plans what a change needs (the e2e specs it touches, Postgres, a Docker build) and runs only that; a new release tag no longer re-runs most unit tests.

### Changed
- **The gates plan.** `scripts/gates.sh --auto` reads what changed since its last passing run (or the branch's fork point, or the latest tag) and picks the e2e specs from what each spec recorded it uses: the Studio functions its pages ran and the requests it made, kept in a usage map that every e2e run updates. Postgres runs for stores, migrations and changed SQL, `docker build .` for the Dockerfile, the Studio config and dependencies. A change nearly every spec depends on runs the core specs. `--auto --plan` prints the plan with a reason for each item ([CONTRIBUTING § When to run the gates](../../CONTRIBUTING.md#end-to-end-tests)).
- **Fewer re-runs.** Git that server code runs (the doctor's version check reads the tags) is recorded when a test runs it, not assumed for every test that imports it: a release tag re-runs only the tests that read tags, not almost all of them. A version bump no longer re-runs the Studio typecheck or e2e specs that already passed.
