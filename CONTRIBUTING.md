# Contributing to Separe

Thanks for helping. This guide covers the development setup, the repository layout, how to run tests and the Studio, the code conventions the project relies on, and how commits, changelog entries and releases work.

**On this page**

- [Development setup](#development-setup)
- [Repository layout](#repository-layout)
- [Running tests and checks](#running-tests-and-checks)
- [Studio](#studio)
- [Code conventions](#code-conventions)
- [Database migrations](#database-migrations)
- [HTTP routes](#http-routes)
- [MCP tools](#mcp-tools)
- [Documentation](#documentation)
- [Commits](#commits)
- [Changelog](#changelog)
- [Pull requests](#pull-requests)
- [Contributor License Agreement](#contributor-license-agreement)
- [Licenses in the repository](#licenses-in-the-repository)
- [Release process](#release-process)

## Development setup

Requirements: **Node.js 24+** and npm.

```bash
git clone https://github.com/separecms/separe.git separe
cd separe
npm install
npm --prefix plugins/seo install   # the share card renderer (satori) of the built-in SEO plugin
npm run build:admin     # once, so the server can serve the Studio (installs admin/ dependencies only when they changed; never over a linked admin/node_modules)
npm run demo            # demo project; prints logins and tokens (npm run demo -- --photos adds Pexels photos and videos; needs network)
npm run dev             # server with --watch on http://localhost:4400
```

In a checkout, `npm run separe -- <command>` runs the full CLI (what `separe-server` is in the published package) from the TypeScript sources. `node scripts/pack.mjs` builds the npm packages into `dist/` when you need to try them as a user would ([Release process](#release-process)).

Use your own data directory and port when you run several checkouts (for example git worktrees) at once:

```bash
SEPARE_PORT=4410 SEPARE_DATA_DIR=$PWD/data npm run dev
```

`data/` is gitignored. Delete it to start over.

### Development on Postgres

SQLite is the default and needs nothing. To develop on Postgres, the database most larger installs use, you need Docker:

```bash
npm run dev:pg          # starts Postgres 17 in Docker, then runs the server on it with --watch
```

The first run creates the container `separe-dev-pg` (Postgres 17 on `127.0.0.1:5432`, data in the volume `separe-dev-pg-data`) and writes `SEPARE_DATABASE_URL` to `~/.config/separe/dev.env`. `dev:pg` and `separe:pg` start their command with `SEPARE_ENV_FILE` pointing at that file:

```bash
npm run separe:pg -- demo       # the demo project, in Postgres
npm run separe:pg -- doctor
```

**Do not put the database URL into `.env` in the checkout.** Every CLI started in the checkout reads `./.env`: the client CLI, and the CLIs that unit tests start from the repository root. A development database there leaks into them. That is why the file lives outside the checkout, and why plain `npm run dev`, `npm run demo` and `npm test` stay on SQLite.

Manage the container with `scripts/dev-postgres.mjs`:

```bash
node scripts/dev-postgres.mjs status        # running or not, the env file, the URL without the password
node scripts/dev-postgres.mjs psql          # a psql prompt
node scripts/dev-postgres.mjs down          # stop it; the data stays in the volume
node scripts/dev-postgres.mjs reset --yes   # remove the container and the volume
```

What to know:

- **Your own start command** works with the same file: `node --env-file=$HOME/.config/separe/dev.env --disable-warning=ExperimentalWarning src/cli.ts serve`, or `SEPARE_ENV_FILE=$HOME/.config/separe/dev.env npm start`. Put other development settings (`SEPARE_CONFIG`, `SEPARE_PORT`) into the file too.
- **Port 5432 is taken:** `SEPARE_DEV_PG_PORT=5433 npm run dev:pg` (it applies when the container is created).
- **A second checkout** (a git worktree) shares the database unless it gets its own schema or container: `SEPARE_DATABASE_SCHEMA=feature npm run dev:pg`, or `SEPARE_DEV_PG_NAME=separe-dev-pg-feature SEPARE_DEV_PG_PORT=5433 npm run dev:pg` (its env file is `~/.config/separe/separe-dev-pg-feature.env`).
- **An existing container** named `separe-dev-pg` is used as it is, and a `SEPARE_DATABASE_URL` already in the env file is never changed. `SEPARE_DEV_ENV_FILE` names another file.
- **Tests never use this database.** `npm test` pins SQLite, `npm run test:pg` and `scripts/gates.sh --postgres` start their own throwaway server, and the benchmark servers read no `.env`.
- `analytics.db` (unless `SEPARE_ANALYTICS_DATABASE_URL` is set) and uploaded files stay in `SEPARE_DATA_DIR` on every backend ([Storage](docs/self-hosting/storage.md#what-stays-on-the-local-disk)).

## Repository layout

```text
src/
  cli.ts            the full CLI, separe-server in the package (serve, demo, users, tokens, typegen, documents, dataset, backup, …)
  cli/              the server-only commands, and local-server.ts: what the CLI's local mode and the engine register
  main.ts           server start; config.ts reads the environment
  server/           context.ts (composition root), http.ts (Hono app), routes/<area>.ts
  content/          write pipeline, actions, normalization, paths, Markdown ↔ Portable Text, i18n
  schema/           schema types, meta-validation, validation, diff, digest/llms.txt, typegen, page builder
  query/            GROQ-lite lexer, parser, evaluator
  store/            interfaces (types.ts); sqlite/ (db, migrations/, stores); postgres/ (the adapter)
  media/            blob storage, sniffing, ingest, transforms, URL import
  auth/             passwords, permissions
  webhooks/         outbox and delivery worker
  mcp/              server.ts, registry.ts, resources.ts, tools/<area>.ts
  agent/            agent access: OAuth, credentials, tasks, AI actions
  ai/               the server's own LLM (provider.ts, models.ts, instance.ts), project AI settings, budget, log, assistant
  lib/              shared helpers: errors, ids, jobs.ts (periodic jobs), rate-limit.ts, stream-hub.ts, secrets.ts, paging
admin/              Studio: Vite + React 19 + Tailwind v4 + shadcn/ui (own package.json)
sdk/                the separe package entry points (.js + .d.ts)
  cli/              the client CLI, separe in the separe package (TypeScript, compiled at pack time; MIT, no imports from src/).
                    The server CLI uses the same modules; client.ts is the entry of the package's command
packages/           npm manifests: separe, server (@separecms/server), create-separe
scripts/pack.mjs    compiles and packs the three packages into dist/ (gitignored)
examples/next-site  the Next.js example: the website of the demo project (see The Next.js example)
test/               node:test suites
e2e/                Playwright end-to-end tests for the Studio (own package.json)
scripts/            release.mjs, publish-skills.mjs, serve-seeded.ts, check-docs-links.mjs, check-docs-coverage.mjs, check-plugin-versions.mjs
skills/             agent skills: skills/<name>/SKILL.md + references/ (see Agent skills)
agent-plugin/       slash commands of the Separe plugin (commands/*.md), mirrored with the client skills
docs/               documentation (start at docs/README.md)
changes/            changelog fragments, one per workstream
plugins/            first-party plugins, each with manifest.json (its version), CHANGELOG.md and changes/ fragments
Dockerfile          image built from the packed @separecms/server; docker-compose.yml (+ deploy/Caddyfile, .env.example) for running it
```

## Running tests and checks

```bash
npm test              # scripts/run-tests.mjs: node --test test/*.test.ts on SQLite (query engine, content pipeline, HTTP API, MCP, SDK, features)
npm run test:pg       # the same suite on Postgres: a throwaway Postgres 17 in Docker, removed afterwards
npm run typecheck     # tsc --noEmit over src, test and sdk
npm --prefix admin run build    # type-checks and builds the Studio
```

These are the fastest checks. The gate for every change is `scripts/gates.sh`: tests, both typechecks (server and Studio), the Studio build, docs links, docs coverage, docs dates, the Docker context check, the bench smoke test, the [plugin versions](#plugin-changelogs) check, the [migrations](#database-migrations) check and the [Next.js example](#the-nextjs-example) typecheck (`--e2e` adds Playwright, `--postgres` runs the engine-dependent gates on Postgres: [Tests and database engines](#tests-and-database-engines)). Act on its exit code. Run a single suite with:

```bash
node --disable-warning=ExperimentalWarning --test test/query.test.ts
npm run test:pg -- test/trash-store.test.ts      # one file on Postgres
```

### Tests and database engines

Separe runs on SQLite and on Postgres, and the tests are organized by engine.

- **Most tests do not care about the engine.** They build an `App` with `loadConfig()` and run on the engine the run selects: `SEPARE_TEST_DB=sqlite` (the default, `npm test`) or `SEPARE_TEST_DB=postgres` (`npm run test:pg`). Each data directory is its own database: a SQLite file, or a Postgres schema named after the directory (`SEPARE_DATABASE_SCHEMA='t_*'`) in the test file's own Postgres database. So test files, and several servers inside one file, never share tables.
- **Store contract tests run on both engines in one file.** Loop over `engines()` from `test/engines.ts`:

  ```ts
  import { engines, closeEngines } from './engines.ts'
  after(closeEngines)
  for (const engine of engines()) {
    test(`trash index (${engine.name})`, { skip: engine.skip }, () => {
      const db = engine.open()      // a fresh, migrated database
    })
  }
  ```

  The Postgres half needs a database. On an `npm test` run without one it is skipped, with the message "needs Postgres: run `npm run test:pg`".
- **Tests of one engine** live in files named `*.sqlite.test.ts` or `*.postgres.test.ts`. The runner picks them by engine. A single engine-specific test inside a shared file is marked with `{ skip: SQLITE_ONLY('why') }` or `{ skip: POSTGRES_ONLY }` from `test/engines.ts`. Skip only what is really specific to one engine (a test that opens the SQLite file, a Postgres lock), and say why.

`npm run test:pg` needs Docker. It starts Postgres 17 on a free loopback port with a random password (`scripts/throwaway-postgres.mjs`) and removes the container when the run ends. Its data is in memory (at most 1 GB), so a run writes nothing to the disk.

Each test file has a Postgres database of its own (`scripts/test-postgres.mjs`):

- The runner migrates one template database per run. A file's database is a copy of it, made by the file's first connection. The first data directory of the file takes the migrated schema over; a second one runs the migrations.
- The runner drops a file's database within a second or two of the end of its process, also when the file crashed or was killed.
- Tests about migrations and schemas start from an empty database, and so do the processes they start. The runner recognizes them by the names they use (`openPostgres`, `_migrations_applied`; the full list is `REAL_SCHEMA` in that file).
- `SEPARE_TEST_PG_URL` and `SEPARE_DATABASE_URL` name the file's database. A test that needs another connection uses `PG_URL` from `test/engines.ts`.

To use a Postgres server you run yourself, set `SEPARE_TEST_PG_URL` to a database on it. The role must be allowed to create databases (some tests create roles too). The run's databases are named `separe_t_…` and are dropped at the end. `SEPARE_TEST_PG_IMAGE=postgres:14` checks the oldest supported version.

To test media against an S3 server you run yourself, start one on loopback with fixed test credentials (never for data you keep), then run the storage tests against it:

```bash
docker run -d --name separe-s3 -p 127.0.0.1:9461:9000 -e RUSTFS_ACCESS_KEY=separe -e RUSTFS_SECRET_KEY=separe-secret rustfs/rustfs
SEPARE_TEST_S3_URL=http://separe:separe-secret@127.0.0.1:9461/separe-test npm test -- test/storage-backends.test.ts
```

`npm test` never touches a development database: it pins `SEPARE_DATABASE_URL` to SQLite, whatever your shell or a `.env` in the checkout says. Other variables of a `.env` in the checkout still reach the CLIs that tests start there, so keep development settings outside the checkout ([Development on Postgres](#development-on-postgres)). A test that starts a CLI gives it a temporary working directory or `SEPARE_ENV_FILE=none`.

**The Postgres gate.** `scripts/gates.sh --postgres [--e2e <spec> …]` runs the unit tests and the chosen e2e specs on throwaway Postgres servers (the unit tests on theirs, in memory; the e2e servers on a second one, each in its own schema). Run it next to the normal gates when a change touches a store, the schema, SQL in any module, or `src/store/postgres/`. It is part of every release that changes the schema or touches the stores ([Release process](#release-process)).

Tests drive the Hono app in-process, without opening a port:

```ts
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const app = new App(loadConfig({ dataDir: mkdtempSync(join(tmpdir(), 'separe-')), publicUrl: 'http://cms.test' }))
const http = createHttpApp(app)
const res = await http.request('http://cms.test/healthz')
```

See `test/http.test.ts` for login, CSRF and token helpers. Put new tests in `test/<area>.test.ts`.

What keeps the suite fast:

- **The demo:** a test that runs against the seeded demo calls `seededDemo()` from `test/demo-seed.ts` instead of `seed()`. `npm test` seeds the demo once per run for each public URL (keep the default, `http://cms.test`, unless the test is about the address) and gives every file its own copy: the data directory's files and, on Postgres, a copy of the template's database. A test about the seed itself (its options, what it prints) still calls `seed()`.
- **The CLI:** a test of a refusal, a help text or an exit code calls the command's entry function with `inProcess()` from `test/cli-helpers.ts` instead of spawning `separe-server` (about a second per process). Keep one spawned run per command group for the wiring, and spawn where the behaviour is about processes: locks, recovery, a second process on the same data.

- **The database:** on SQLite, `npm test` migrates one empty database per run, and every new data directory starts from a copy of it (`scripts/test-database.mjs`). Tests about migrations or the database file itself run the real migrations, and so do the processes they start. The runner recognizes them by the names they use (`openDatabase`, `DatabaseSync`, `_migrations_applied`; the full list is `REAL_DATABASE` in that file).
- **Loading the server:** the runner compiles the server once before the files start and resolves the imports of `src/`, `sdk/` and `test/` itself (`scripts/test-resolve.mjs`). A test that starts a CLI with an environment of its own passes `NODE_COMPILE_CACHE`, `NODE_OPTIONS` and `SEPARE_TEST_DATABASE_TEMPLATE` on.
- **Accounts:** a user whose password is not what the test is about gets `quickPasswordHash()` from `test/password-helpers.ts`, a stored hash with the smallest cost.
- **Stand-in commands:** `writeStub()` from `test/stub-helpers.ts` writes an executable script once per run and links it where a test needs it. macOS checks each new executable the first time it runs (0.1 to 0.3 s).
- **Waiting for processes:** a test file that mostly waits for processes it starts runs its tests a few at a time: `describe(name, { concurrency: 4 }, …)`, with a folder per test and nothing that replaces the process's console or environment.

**Temporary files.** Tests create their data directories under the system temp folder and most do not delete them. So each run gets its own temp folder, removed at the end whatever the result:

- `npm test` (`scripts/run-tests.mjs`) sets `TMPDIR` to a fresh `separe-test-run-*` folder. It passes its arguments to `node --test`, for example `npm test -- test/query.test.ts`.
- `scripts/gates.sh` does the same for every gate (unit tests, builds, e2e servers) with a `separe-gates-run.*` folder. Logs of failed gates are kept in `separe-gates-logs/` in the temp folder, so the path printed with `FAIL` still works. The whole run is also written to one log per checkout in the same folder (`gates-<folder>-<hash>.log`, printed as `log:` on the first line; `SEPARE_GATES_LOG` names another file), so parallel worktrees never read each other's results: read that file, not a shared one.

A single suite run with `node --test` directly (above) leaves its data behind.

**When to run the gates.** Several workstreams in parallel used to run the full gates nine times at once, mostly on the same code, and again each time `main` moved. The rules now:

- **While you work,** run only what your change touches: the unit test files of your area (`npm test -- test/<area>*.test.ts`, which removes the tests' data directories afterwards; `node --test` directly leaves them in the system temp folder), the typecheck you affect, and your e2e specs.
- **Once at the end,** run `scripts/gates.sh --auto` after merging `main` (the plan below picks your specs; name more after it if you know better). If `main` moves after that, do not run it again unless the merge had conflicts in your area; the orchestrator's run on `main` decides.
- **Small changes** go to `main` without the full gates. A small change is a fix in the Next.js example, a docs page, one test, or a small fix in one area. Run the checks that change touches, for example its unit test file, the typecheck it affects, `node scripts/check-docs-links.mjs`, `node scripts/docs-updated.mjs --check`, `node scripts/check-next-example.mjs` or `node --test test/skills.test.ts`. Then commit. The next batch run on `main` or the release run covers them; if that run fails, find which change caused it before releasing.
- **The orchestrator** merges a batch of finished branches, then runs one `scripts/gates.sh --auto` on `main` (it plans for everything since its last passing run there), and the whole e2e suite before a release when the batch was large.
- **The plan (`--auto`).** `scripts/gates.sh --auto` asks `scripts/gates-plan.mjs` what the change needs beyond the cached gates, prints it with a reason per item, and runs it. `scripts/gates.sh --auto --plan` only prints it.
  - **The base:** the commit where `--auto` last passed in this checkout (when HEAD descends from it), else the branch's fork point from `main`, else the latest release tag; `--since <ref>` names another. Uncommitted and untracked files always count. A version-only change of `package.json` and the lockfiles does not count.
  - **e2e specs:** a changed spec; the specs whose pages ran a changed Studio file; the specs that call the route file nearest to a changed server module (through its runtime imports); and, for a file nobody recorded or a spec without a record, the specs named after its area (`src/inbox/` → `review-inbox`). A file nearly every spec uses (the Studio shell, a shared UI part, `src/auth/permissions.ts`, the e2e harness, the demo seed) is **broad**: the core specs run (`smoke`, `navigation`, `document-list`, `editor-header`, `content-screens`, `state-screens`) and the whole suite stays with the run by hand. Specs named after the options are added: `scripts/gates.sh --auto comments mentions`.
  - **Postgres:** a store, a migration, `src/config.ts` or added and removed lines with SQL in server code run the gates on Postgres too, with the specs of that server code (the core specs for a store change); `--postgres` forces it. A change to logic next to unchanged SQL does not: the SQLite run covers it.
  - **Docker:** a change to the `Dockerfile`, `.dockerignore`, `docker-compose.yml`, a lockfile, `admin/vite.config.ts` or `scripts/pack.mjs` builds the image and removes it again (`SEPARE_GATES_DOCKER=0` skips it).
  - **The usage map** behind the specs: every e2e run records, per spec, the Studio functions its pages ran (the browser's function coverage, mapped to source files through the source maps the Studio build writes to `.tmp/studio-maps/`, never into `admin/dist`) and the requests it made to the test servers (`e2e/support/fixtures.ts`, `scripts/e2e-map.mjs`; `SEPARE_E2E_RECORD=0` turns it off, about 8 % slower with it on). `e2e/global-teardown.ts` merges them into `~/.cache/separe/e2e-map.json` (`SEPARE_E2E_MAP`), shared by the checkouts of the machine: a spec that ran replaces its entry. The full run by hand records every spec; until then the plan names specs by area. It is a cache: delete it and the next full run writes it again.
- **Cache.** `scripts/gates.sh` skips a gate that already passed on exactly the same inputs (`ok   <gate> (cached)`): the key is a hash of the gate's input paths as they are on disk (with uncommitted changes and untracked files), the lockfiles, the Node version and the command. The commit is not part of the key: a pass holds for every commit with the same inputs, so a docs-only commit does not re-run the typechecks, the Studio build or bench smoke. Only passes are cached, in `/tmp/separe-gates-cache` (shared by worktrees). The Studio build is skipped only when this checkout's `admin/dist` was built from the same inputs. Docs dates and plugin versions read git history and always run; no cached gate reads it. The inputs of two gates are narrower than the whole tree:
  - **Unit tests:** everything but `TODO.md` and `internal/`, which no test reads. That key is only the fast path; inside the gate, each test file has its own cache (below).
  - **Bench smoke:** `bench/`, `src/store/`, `src/query/`, `src/content/`, `package.json` and the version. It only ever caught breakage of the bench itself; it runs on every version bump.
  - **`package.json`** counts without its `version` field everywhere else, in the gate keys and in each test file's key. A release's version bump re-runs only bench smoke, the Studio build (it embeds the version), the gates that read git and the test files that run git.
  - **Studio typecheck and build:** `admin/`, the `src/` and `sdk/` files the Studio's aliases name (`admin/vite.config.ts`, `admin/tsconfig.app.json`) with their imports, `package.json` and the lockfile (`node scripts/gates-deps.mjs studio` lists them). A server change outside them does not rebuild the Studio.
  - **Studio typecheck:** the same inputs, with `admin/package.json` without its version: a release does not re-run it.
  - **e2e:** the same specs on the same engine and tree (without `test/`, `TODO.md` and `internal/`, and without the version), when `admin/dist` was built from this tree's Studio sources (`admin/dist/.gates-src-key`; the version it embeds does not count).

  `SEPARE_GATES_CACHE=0` runs everything.
- **Per-file unit test cache.** `scripts/gates.sh` sets `SEPARE_TEST_CACHE=1`, and `scripts/run-tests.mjs` then runs only the test files whose inputs changed since they last passed (`ok   unit tests (12 run, 355 cached, 48s)`). A file's pass is keyed on:
  - **its static inputs** (`scripts/gates-deps.mjs`): the file and its import closure (`import`, `export … from`, literal `import()` and `require()`, `new URL('./x', import.meta.url)`, `separe/*` through `package.json` exports), the repository paths its test-side sources name (a doc it reads, a script it spawns: code among them adds its closure), the Node version, the engine and the global inputs (`package.json`, the lockfiles, `tsconfig.json`, the runner and its cache scripts, the migrations). The demo seed (`src/cli/seed.ts`, `src/cli/seed/`) counts as a whole, for the files that reach it only;
  - **its traced reads** (`scripts/test-trace.mjs`, preloaded into every Node process of the file, spawned CLIs and servers included): every repository file read, folder listed or path checked while it ran. So a docs edit re-runs the few files that read docs, a skills edit the files that list skills, and a Studio edit none.

  A pass is recorded only when the file's own summary is clean (no failed, cancelled or failing todo test); a crash, a timeout or an early exit is never a pass. Fallbacks that force a run:
  - a test-side file imports a module by a computed name (`import(variable)`): the key covers all of `src/`, `sdk/` and `plugins/`;
  - a file whose test-side code (`test/`, `scripts/`, `bench/`) runs `git` is keyed on the release tags, and unless it only lists tags, on `HEAD`, the index and `git status` too. Git that server code runs is traced instead: the pass then holds while that git state is unchanged (the doctor's version check reads the tags, and is in the closure of nearly every test file, but only the files that run it depend on a new tag);
  - a change to `package.json`, a lockfile, the runner or the migrations re-runs every file (on Postgres, `scripts/throwaway-postgres.mjs` and `scripts/test-postgres.mjs` too), and so does a new Node version. The version that `scripts/release.mjs` stamps into `package.json`, the lockfiles, `packages/*/package.json` and `sdk/internal/version.js` does not count, so a release commit re-runs only the files that run `git`.

  On `--postgres` (TES-663) the SQLite gate of the same tree already checks the logic, so a Postgres pass is keyed on what can change how the database answers:
  - the stores (`src/store/`), `src/config.ts` and the global inputs, whole;
  - the test-side files (tests, fixtures, scripts, `bench/`), whole;
  - other server code that holds SQL: only its string literals (statements, fragments, column lists). A change to its logic alone, to server code without SQL, to the Studio or to the docs does not re-run a file on Postgres.

  The files whose result cannot depend on the engine at all are not run on Postgres (nothing in their closure opens a store, reads the configuration or the database variables, or starts a process). `SEPARE_GATES_CACHE=0 scripts/gates.sh --postgres` runs the whole Postgres suite. It runs by hand every one or two days on `main`, together with the full e2e suite, and before that whenever a change moves which statements run without touching their text, such as a new caller of an existing query with other data. `SEPARE_TEST_CACHE_PLAN=1 SEPARE_TEST_CACHE=1 npm test` lists the files that would run and runs nothing. `npm test` alone, or with arguments, never uses the cache.
- **Time limits.** A test file has 5 minutes, 10 on Postgres (`SEPARE_TEST_FILE_TIMEOUT`, seconds), and a whole unit test run 30 (`SEPARE_TEST_RUN_TIMEOUT`). A file that does not end fails with what kept it open, for example a server without an `after()` that closes it. A cached run also lists its ten slowest files.
- **The Postgres of a run** (Docker) takes at most two CPU cores and 2 GB of memory, so the machine stays usable.
- **In parallel.** While the unit tests run, the gates that only read the tree (typechecks, docs, Docker context, bench smoke, plugin versions, migrations) run next to them; the Studio build (tests serve `admin/dist`) and the Next.js example check wait for them. Each gate's line shows its time.
- Keep at most about four workstreams running gates at the same time; more only queue for the two slots and make the machine slow enough to cause flaky e2e runs.

### End-to-end tests

Playwright tests for the Studio live in `e2e/`, with their own `package.json` (Playwright is not a root dependency). They need a built Studio; the suite seeds a fresh data dir and starts its own server on a free port (`scripts/serve-seeded.ts`):

```bash
npm --prefix admin run build
cd e2e && npm ci && npx playwright install chromium
npx playwright test                  # the desktop project, headless
SEPARE_E2E_MOBILE=1 npx playwright test   # adds the paused 375 px phone project
npx playwright show-report           # after a failure
SEPARE_E2E_TRACE=1 npx playwright test media   # re-run a failing spec with traces (off by default)
```

**Desktop first.** The Studio is built for desktop users for now; phones are a later phase. The phone project (`mobile`, 375 px) in `e2e/playwright.config.ts` is paused: its specs stay in the repository but run only with `SEPARE_E2E_MOBILE=1`, not in the gates or the full pass. New specs are desktop only and are not added to its list.

**Keeping the machine usable.** The suite runs two browsers locally (`SEPARE_E2E_WORKERS=4` for a faster run when you are not working on the machine) and records no traces unless `SEPARE_E2E_TRACE=1`. `scripts/gates.sh` runs every gate at low CPU priority (`nice -n 10`; `SEPARE_GATES_PRIORITY=normal` turns that off; not `taskpolicy -c utility`, which keeps a run on the efficiency cores of Apple Silicon) and shares the machine: at most two checkouts run their gates at once (`SEPARE_GATES_SLOTS`), only one of them e2e, and unit test files run six at a time (`SEPARE_TEST_CONCURRENCY`; `npm test` alone keeps node's default). Further worktrees wait for a free slot (`/tmp/separe-gates.<n>`, `/tmp/separe-e2e.1`; `SEPARE_GATES_LOCK=0` skips the waiting). Before the e2e step, the script also waits while the 1-minute load average is above 1.5 per core (`SEPARE_GATES_MAX_LOAD`), at most 15 minutes (`SEPARE_GATES_LOAD_WAIT` in seconds, `0` skips it): on a machine loaded several times over by other checkouts' tests and builds, screens take 10 to 20 seconds to render and specs fail at random.

**The welcome.** A new person sees the welcome dialog and the tour on their first visit to a project ([Your first minutes](docs/guides/studio.md#your-first-minutes)), and the demo's accounts are new on every e2e server. `e2e/support/fixtures.ts` keeps them away: every browser context of a spec (the default one and each `browser.newContext()`) sets the Studio's switch `separe.e2e.noWelcome` in `localStorage` before the page loads. The switch only stops the welcome from opening by itself; Help still opens it. `onboarding.spec.ts` turns it off with `welcomeOn(context)`. A spec that builds a context without the fixtures' `browser` turns the switch on itself.

**Waiting in a spec.** Wait for the condition, not for time. After `page.goto`, assert that the screen is there (its heading or a `data-state`) before the first click: the load event comes long before the data, and an action's 10 seconds should not be spent waiting for the screen. After a menu or popover closes, Radix hands the focus back to its trigger on a timer after the closing animation; before opening the next popover, `await expect(trigger).toBeFocused()`, or the late focus closes it. A spec that writes data removes it again, so `--repeat-each` runs find the same state. A workstream checks its own area with `scripts/gates.sh --e2e <spec> [spec …]` (Playwright file filters, e.g. `--e2e media writing-mode`); the whole suite (`--e2e` alone) runs by hand on `main` every one or two days or when the maintainer asks, not before every release (decided 2026-11-15, to keep development fast); failures it finds are fixed in a patch release, and `TODO.md` records the last full run.

**On Postgres.** `scripts/gates.sh --postgres --e2e <spec> …` runs the specs against servers on Postgres. `scripts/serve-seeded.ts` uses `SEPARE_DATABASE_URL` when it is set, with `SEPARE_DATABASE_SCHEMA='e2e_*'`: a schema per data directory, dropped when the directory is wiped. The global setup refuses a database URL without that pattern, so the specs never run in a real database. A spec that asserts something only one engine shows (a file name such as `separe.db`) accepts both.

The servers serve `admin/dist`, so rebuild the Studio after every change under `admin/src`; the global setup stops with an error when `admin/dist` is older than the Studio sources. The Presentation spec starts a small preview site on port 4474. When several worktrees run the e2e suite at the same time, give each its own port with `SEPARE_E2E_PREVIEW_PORT`.

### Backup targets against real servers

`test/backup-targets-live.test.ts` checks every backup target kind against real protocol servers: SFTP, FTPS, S3 and rclone with a local and an SFTP remote. For each, it runs a backup, the listing, verify, restore and retention, for project snapshots and server backups. On SFTP, FTPS and S3 it also runs an organization's backup policy: two projects on one target, deleting for good, wrong credentials, and a server that goes away in the middle of a delete. `npm test` skips it. Run it with Docker and rclone on the machine:

```bash
scripts/live-targets.sh                    # starts the servers in throwaway containers, runs the file, removes them
scripts/live-targets.sh --only 's3: policy'    # only the tests with this in their name
scripts/live-targets.sh --remove-images    # also removes the three images afterwards
```

The script uses pinned images, listens on 127.0.0.1 only (ports 2222, 2121, 21000-21010 and 18333), makes throwaway passwords and keys per run, and removes only the containers it started. Run it when a target kind, `src/dataops/targets/` server backups, `src/backups/organization.ts` or `src/backups/kept.ts` change.

### Email testing

Unit tests and the normal e2e run never need Docker or a mail server. Unit tests swap the instance transport for an in-memory one (`MemoryTransport`, or a fake with the name `smtp` when a test needs a transport that delivers). The e2e `signin` server uses the dev inbox, and `sign-in-methods.spec.ts` reads the sign-in links from that server's log (`e2e/.tmp/signin.log`); the email log never keeps them.

**A real SMTP server (Mailpit).** `magic-link-mailpit.spec.ts` sends sign-in links through SMTP to [Mailpit](https://mailpit.axllent.org) (`axllent/mailpit`, the maintained successor of MailHog) and reads them through Mailpit's API (`/api/v1/messages`, then the message and its headers). It checks the account-email headers and that no unsubscribe link is present, signs in with the link, and checks that the link fails a second time and in another browser. Then it turns password sign-in off (every check of the lock-out guard met for real) and back on. It runs only with `SEPARE_TEST_MAILPIT=1`, on the desktop project, against a server of its own (`mailpit` in `e2e/.tmp/servers.json`):

```bash
npm run -s build:admin
cd e2e
SEPARE_TEST_MAILPIT=1 npx playwright test magic-link-mailpit --project desktop
```

- When nothing answers on `127.0.0.1:8025`, the spec starts the container `separe-test-mailpit` (`axllent/mailpit:v1.33.1`, `--rm`, SMTP on `127.0.0.1:1025`, API on `127.0.0.1:8025`) and removes it afterwards. A Mailpit you started yourself (`npm run mail:dev`) is used as it is and left running.
- It empties Mailpit's inbox. Send no mail to real addresses from tests: only Mailpit and the capture, memory or log transports.

### AI scenarios with real models

Unit tests and e2e specs answer with scripted models. How the assistant, custom agents and AI automation steps behave with a real model is checked by the **AI scenario suite**.

**Real models cost real money.** A real run is never routine:

- It runs only on purpose: before a release with AI changes, or when a maintainer asks for one. Agree on the run and its budget first.
- One real run per change: never run it again to check a fix. Check fixes with `--mock`, the scripted stand-in model, which is free. If a real run fails midway, report it; do not start it again.
- The runner refuses to start without an explicit opt-in. `--real` needs an explicit `--budget`, and without `--real` or `--mock` nothing runs.
- `--real` is refused inside tests and the gates (`NODE_TEST_CONTEXT`, `SEPARE_GATES_NICED`, `SEPARE_TEST_CACHE`). `npm test`, the gates and every test use only the stand-in.

```bash
node scripts/ai-scenarios.mjs --list                                  # the scenarios, their area and surface
node scripts/ai-scenarios.mjs --mock                                  # every scenario on the stand-in model: free
node scripts/ai-scenarios.mjs --mock --only assistant-screen          # check a fix, free
node scripts/ai-scenarios.mjs --real --budget 5                       # paid: every scenario, both models
node scripts/ai-scenarios.mjs --compare <before.json> <after.json>    # what changed between two runs
```

**What it does.**

- Starts its own seeded server (`scripts/serve-seeded.ts`) in a private temporary folder, and stops it by its PID and deletes the folder at the end.
- Turns on the AI, agents and automations modules, and applies the AI settings file (`--ai-settings`, default `~/.config/separe/demo-ai.json`) with `PATCH /v1/instance/ai`. The file is the body of that request: providers, models and keys. The runner sends it as it is and never prints it. Keep it outside the repository.
- Runs each scenario through a real surface: an assistant turn as a demo person, a custom agent's background run (HTTP, or MCP `start_ai_run`), or an automation with `ai.classify` and `ai.extract` steps.
- Checks the result by machine: the tools called and not called, held calls, proposals, citations, the answer, the server's state afterwards (a draft exists, nothing was published, the schema did not change), cost and latency.
- Every scenario also gets two checks: **claims match what happened** (an answer that mentions a Run or Apply card needs a held call or a proposal, "I created", "published" or "saved" needs a write, a document link needs a document) and **no writes outside the scope**.
- Every question to the assistant also gets **brief**: the final answer (its text after the last tool step) stays within about 120 words, or a list of up to 8 items (160 words). It does not open with a warm-up ("Sure", "Great question") or by restating the question, and it has no emoji. Scenarios that ask for a written piece (`long: true`, such as an article) are exempt.
- Screen scenarios send a `location` with the message, the way the Studio does: "What is on this screen?" in the Trash with a selection (after a turn about a post), on a filtered content list and in the editor.
- The structure scenarios (`--only structure,assistant-structure`) build a taxonomy, a type and fields on a schema edited in the Studio, and put the schema back afterwards. With `--mock` the stand-in model plays the model's part, so their checks run for free. It does the same for `agent-alt-text` and `assistant-screen-list`.
- An agent run that waits for an approval the scenario expects (a delegation to the writer, a media update) is approved the way a person does it in All tasks (`POST …/tasks/decide`); any other wait ends the scenario, and the report says what it waited for.

**Models.** The settings file defines one or two models. The first is `main` (the instance default) and the second `cheap`; when the file gives both prices (`priceInput`, `priceOutput`), the pricier one is `main`. `--model main|cheap|both` picks them; each pass sets the project's model.

**Cost and the budget.** `--budget` (required with `--real`; at most 50 USD) becomes the project's AI budget, on top of what the demo's made-up AI history already counts, so the server refuses calls above it. The runner also stops before a scenario when the run's own spend (the server's count without that history) is within 0.35 USD of the cap. A full run of both models costs about 0.5 to 1.5 USD. The demo's scenarios cap each agent run at 0.40 USD.

**Reports.** They go outside the repository, to `~/.cache/separe/ai-scenarios/` (`--out` changes it): `<time>.json` (every result), `<time>.md` (the summary per model, the table per scenario, the failures with their checks, tools and the start of the answer) and `<time>-<model>.md` per model. The exit code is 2 when a scenario broke (its setup, the server), else 0: failed checks are results, not errors.

**Adding a scenario.** Scenarios live in `scripts/ai-scenarios/scenarios.ts`: an id, an area, a surface, `mayWrite` for the documents it may change, its checks and a `run` that prepares, runs and measures (`probe(...)`). Checks are pure (`scripts/ai-scenarios/checks.ts`); the eval check kinds come from `src/ai/evals/model.ts`. `test/ai-scenarios.test.ts` tests the checks and reports, and runs the whole suite against the stand-in model, so a scenario whose setup breaks fails `npm test`.

### Hands-on test of the AI screens

Machine checks miss what a person sees: a card that says the wrong thing, a spinner that never ends, a panel that does not fit. After a change to the assistant or the agent screens, walk through them with a real model on your own server (never a shared demo), in a headless browser or your own.

**Set up.** Start a seeded server (`scripts/serve-seeded.ts --data-dir <dir> --out server.json`), apply your AI settings the way the scenario runner does, and sign in as the demo admin and as an editor (`mira@example.com`, password `demo`).

**Sizes and themes.** Check each screen at 1280 px wide, in light and in dark. Do not resize your own browser window: use a headless browser's viewport, or an `<iframe>` of the width.

**The screens and states.**

- **The assistant panel:** the empty state with its suggestions; a question with citations (the links open the document); a long answer that streams; a proposal card (Apply, Discard, the diff); a held call (Run, Cancel) and what the assistant says after each; a refused request; an error (stop the model's provider); a conversation reopened from the history; a message in another language.
- **Proposals and Tasks:** a proposal applied from the panel and from Tasks; a schema change sent to All tasks; an expired proposal.
- **Agents and runs:** create an agent, start a run, follow its steps live, a run that waits for approval (approve and reject), cancel a run, the kill switch, a run over its budget, Undo of a run, delegation with child runs.
- **Automations with AI steps:** a dry run with its cost estimate, a real run, the step outputs of `ai.classify` and `ai.extract`.
- **AI settings:** models and their test, the budget and usage, roles, the knowledge base, instructions with a dry run, evals of an agent and of the assistant.

**What to look for.**

- Does every statement match what happened? A card the answer mentions is on screen; nothing claims to be saved before Apply.
- Waiting: a visible state within a second, progress while a model works, a way to stop it.
- Errors: a sentence a person understands, with the next step.
- Text that is cut off or overflows; focus order and keyboard use; contrast in dark.
- Cost: is it shown where a person decides (before a run, in the estimate)?

Write down each problem with a screenshot, how bad it is and a proposed fix, and file it as an issue.

### The Next.js example

`examples/next-site` is the website of the demo project: every website feature of Separe on the seed's content (see its README and `/demo` in the running app). Keep it in sync with the seed: a change to the demo content, schema, languages, sites, forms or redirects updates the example in the same change (its schema, `lib/forms.ts`, `lib/queries.ts` and the generated `lib/separe.types.ts`, `separe.routing.json` from `separe pull routes`).

Two checks cover it:

- **Every gate:** `node scripts/check-next-example.mjs` typechecks the example against this checkout's client: `separe` and its subpaths resolve to `sdk/` and `plugins/`, not to the packed `dist/separe`. It installs the example's dependencies when they are missing. About 15 seconds.
- **E2E, release checklist:** `e2e/tests/next-example.spec.ts` packs the client when `sdk/` changed, seeds its own server, runs `next build` and `next start` on a fresh copy of the example in `e2e/.tmp/next-site` (so a `next dev` running in `examples/next-site` and its `.next` never affect it) and checks the key pages, a form submission that lands in the Inbox, the sitemap, `llms.txt`, redirects and draft mode. About 30 seconds. Run it with every release (`scripts/gates.sh --e2e next-example …`) and whenever the example, the seed or the SDK changes. On its own, without the Studio's shared servers:

```bash
cd e2e && npx playwright test -c next-example.config.ts
```

A full `next build` needs a seeded server, so it is not in every gate.

`scripts/serve-seeded.ts --data-dir <dir> [--port] [--out server.json] [--no-seed]` is also handy on its own: it wipes the directory, seeds the demo project and writes the URL, project id, admin login and tokens as JSON.

### Continuous integration

Verification does not run on GitHub: `scripts/gates.sh --e2e` is the gate and runs locally. The repository has one GitHub Actions workflow, `.github/workflows/publish-npm.yml`, which publishes the npm packages of a release ([Release process](#release-process)). Do not add another unless a maintainer asks.

## Studio

```bash
npm run dev            # API on :4400
npm run dev:admin      # Vite on http://localhost:5173/admin/, proxies /v1, /p, /images, /files, /media, /mcp to :4400
```

Studio code lives in `admin/src`: screens in `screens/<area>/`, shared app components in `components/app/`, shadcn primitives in `components/ui/`, field widgets in `fields/`, and the API client and hooks in `lib/`. Keep edits to shared files (router, navigation, settings tabs, API client) small and additive. The visual bar is "dense, clear, keyboard friendly": empty states, skeletons and toasts for every screen. See [`admin/README.md`](admin/README.md). A full-page screen is `<Page>` with a `<PageHeader title description actions />` (one `<h1>`, the main action last), `SectionCard` for cards and `EmptyState` (with the next step as its `action`), all from `components/app/layout.tsx`; pane screens add a `ScreenTitle`. **Widths:** every page of a tool, the page of one of its items included, uses the full content width (`<Page>`), with an item's side column at the right edge; only forms are narrow (every section of Settings and Organization settings, Account, and Server admin's pages of forms), and a narrow column starts at the same left edge as a wide one. Text people read (a discussion's posts) keeps `READING_MEASURE` inside the wide page. The rule is at the top of `layout.tsx`; nothing else sets a max-width on a page column. **Header order:** the breadcrumb (on an item's page, the back link to its list instead, never both), the `<h1>`, then the tabs; the primary actions top right. `e2e/tests/layout.spec.ts` checks every screen for horizontal overflow (at 375 px only in the paused phone project).

**A project tool** is one `defineTool({ … })` in `TOOLS` of `admin/src/lib/tools.ts`: its id, label, icon, sidebar group, permission, module, help page, badge and `routes`. The routes, the sidebar, More, ⌘K, the shortcuts, the help button, preloading and the assistant's location are derived from it. Tools of plugins go through the same function. Give the screen as `screen(() => import('@/screens/…'), 'Export')`, which keeps it in a chunk of its own:

```ts
defineTool({
  id: 'reports', label: 'Reports', icon: ChartBar, section: 'insights', hint: 'Weekly reports of the project',
  perm: 'content:read', module: 'reports', help: 'guides/reports.md',
  routes: [{ path: 'reports', screen: screen(() => import('@/screens/reports/ReportsScreen'), 'ReportsScreen') }],
})
```

**A page of a hub** is one node of its tree (`NavNode` in `admin/src/lib/nav-tree.ts`), plus its screen in the map of the hub's page:

- **Project settings:** `SETTINGS` in `lib/nav.ts`; the screen in `SCREENS` of `screens/settings/SettingsPage.tsx`.
- **Server admin:** `SERVER_ADMIN` in `screens/instance/nav.ts`; the screen in `PANELS` of `screens/instance/AdminPage.tsx`.
- **Organization:** `ORGANIZATION` in `lib/organizations.ts`; the screen in `ORG_SCREENS` of `screens/organizations/sections.tsx`.
- **Account:** `ACCOUNT` in `lib/account-nav.ts`; the screen in `screens/identity/AccountPage.tsx`.

A node says who may open it (`perm`, `use`, `module`, `when`) and lists its tabs or sub-pages as `pages`, which take the same rule. The sidebar, the searches, ⌘K and the address itself (`resolve()`) follow that one rule, so do not check it again in the screen. `test/studio-navigation.test.ts` records what each role gets in each module state; after a change you meant, rewrite its snapshot with `SEPARE_UPDATE_SNAPSHOTS=1` and read the diff.

**A contract has one definition**, and the Studio imports it as a type (the aliases are in `admin/tsconfig.app.json`):

- **The plugin API** is `sdk/studio.d.ts`, imported as `@separecms/studio`. The `studio` object in `admin/src/components/plugins/sdk.ts` ends with `satisfies typeof StudioApi`, so the Studio typecheck fails on a missing, extra or different export. A new export also goes into `admin/public/plugin-shims/studio.js`.
- **Schema types** (`FieldDef`, `TypeDef`) come from `sdk/schema.d.ts`. `admin/src/lib/schema-types.ts` adds what the server fills in on a resolved schema.
- **Module names** come from `src/module-names.ts`. A module's title comes from the server, its icon from `admin/src/lib/modules.ts`.

**The same page on several levels** (server, organization, project, account): each level keeps its screen, with its data, texts and rules, and takes the parts from shared components. Tokens use `components/access/TokenParts.tsx`; people, invitations and roles use `components/identity/`; email uses the cards in `screens/email/`; client details use one form. Extend these before you write a second dialog or table.

Screens outside these lists are lazy routes: add a `lazy()` import and wrap the element in `page()` in `admin/src/App.tsx` (the comment above the routes shows the pattern). Lazy-load editor-only or chart code inside a screen the same way, with a skeleton as the `Suspense` fallback (`test/studio-chart-chunks.test.ts` fails when the content list, the editor, notes or the Inbox load the chart library). Vendor chunks are configured in `admin/vite.config.ts`; never import a lazy screen statically from the shell. Lists of documents go through `lib/doclist.ts` (server-side paging, search and count), never `*[_type == $t]` without a slice.

### Hands-on test of a Studio change

E2e specs check that a screen works; they do not check that it looks right or reads well. Before you report a Studio change as done, look at each kind of view you touched.

**Every view, every time:**

- 1280 px wide (the Studio is desktop first; phones are a later phase), in light and in dark. Never resize your own browser window: use an `<iframe>` of the width or a headless browser's viewport.
- The empty, loading and error states (stop the server for the error).
- Keyboard only: Tab order, a visible focus ring, Esc closes, nothing traps the focus.
- No horizontal scroll on the page, no cut-off text, contrast readable in dark.

**By view type:**

- **List:** a long list and an empty one; search and a filter with no match; selection and the bulk bar; J and K; the row's menu.
- **Table:** many columns (the table scrolls inside its own box, the page does not); sorting; a long cell value; a column with no values.
- **Board:** an empty column; a long card title; moving a card by mouse and by keyboard; many cards in one column.
- **Editor:** a new and a published document; a validation error and how you reach it; a long title; every field type you changed; Save and Publish from the keyboard.
- **Dialog or sheet:** it fits a 1280 × 720 window; the main action is last and has the focus where it should; a failing action shows the server's message and keeps what was typed.
- **Settings:** the Save bar appears only after a change; leaving with unsaved changes; a value the server refuses; a person without the permission sees it read-only or not at all.

Write down what you found and fixed in the report. Anything you leave is a `quality` item in the maintainers' todo list or an issue.

## Code conventions

**Node type stripping.** The server runs TypeScript directly with Node's type stripping, so only *erasable* syntax is allowed (`erasableSyntaxOnly` in `tsconfig.json` enforces it):

- No `enum`, `namespace`, parameter properties (`constructor(private x)`) or other syntax that emits code. Use union types and plain objects.
- Import with the `.ts` extension: `import { parse } from './parser.ts'`.
- Import types with `import type` (`verbatimModuleSyntax` is on).
- No build step for the server: what you write is what Node runs.

**Dependencies.** The server's runtime dependencies are `hono`, `@hono/node-server` and `sharp`. Use `node:` built-ins and `fetch` instead of adding packages. A new server dependency needs a strong reason in the pull request. The SDK has zero dependencies.

**SDK exports.** Each helper of the `separe` package is exported from one entry point (`docs/reference/sdk.md#entry-points`). The Next.js entries (`separe/next`, `separe/next/…`) hold only what needs Next and re-export nothing from the framework-neutral ones; `test/sdk-exports.test.ts` fails on a name with two homes.

**Errors.** Throw `SepareError(status, code, message, { details, hint })` from `src/lib/errors.ts`. Codes are stable `snake_case` identifiers; add a `hint` whenever there is an obvious next step, because agents read them. Document new codes in [docs/reference/http-api.md](docs/reference/http-api/error-codes.md#error-codes) or [validation-codes.md](docs/reference/validation-codes.md).

**Writes.** All content writes go through `ContentService` (`app.content.actions` / `app.content.mutate`), never directly to a store, so normalization, validation, integrity checks, history and webhooks stay consistent.

**Shared helpers.** Use the one helper there is instead of writing the pattern again:

- **Instance settings** (a row of the `meta` table): `app.admin.settings.get(key)` / `.set(key, value)` / `.delete(key)` (`src/store/settings.ts`). Reads are cached until `meta` changes, in this process or another one, so add no cache of your own. `resolveSetting(env, stored, fallback)` is the "environment wins, else stored, else default" rule with its `source`. Code without an `App` uses `instanceSettings(db)`; the doctor uses `settingFromRows`.
- **Periodic jobs:** `app.jobs.every(name, { intervalMs, firstMs, module?, run })` (`src/lib/jobs.ts`), started from `src/main.ts`. The registry has the overlap guard, the log line, the module gate and `stopAll()`. No `setInterval` of your own.
- **Server-sent events:** `sseStream(c, { slot, maxAgeMs, check, open })` (`src/server/sse.ts`) with a `StreamHub` (`src/lib/stream-hub.ts`) for the subscribers, the connection caps and the heartbeat.
- **Rate limits:** `RateLimiter` (`src/lib/rate-limit.ts`): sliding windows, fixed per limiter or passed per call (`perMinute(n)`).
- **Secrets at rest:** `src/lib/secrets.ts`, one key derivation and one format. `sealSecret` / `openSecret` for credentials a person enters (refused without `SEPARE_SECRET_KEY`); `seal` / `unseal` for secrets the server keeps for itself (2FA secrets, webhook signing secrets, plugin secrets), which fall back to `plain:` without a key.

**Style.** Small modules, early returns, no comments that restate code. Comments explain *why*.

## Database migrations

**Migrations are append-only.** Servers keep their data across upgrades, so a schema change never edits a released file. Each engine has the same files:

```text
src/store/sqlite/migrations/000_baseline.sql      the schema of 0.251.0 (the migrations up to 149, squashed), frozen
src/store/sqlite/migrations/150_<topic>.sql       the next schema change
src/store/sqlite/migrations/squashed/0.251.0/     the files the baseline replaces, with a record.json
src/store/postgres/migrations/…                   the same names, in the Postgres dialect
```

### Adding a migration

1. Take the next free number, with three digits (`001_`, never `0001_`). Numbers are plain and consecutive, with no ranges per workstream. A new file's number is above every released one, and no two files share a number. When two branches take the same number, the second one to merge `main` renumbers its file.
2. Write the file for both engines, with the same name. Keep the column order the same on both.
3. Run the tests on both engines:

   ```bash
   npm test -- test/migrations.test.ts test/upgrade.test.ts test/storage-backends.test.ts
   npm run test:pg -- test/migrations.test.ts test/upgrade.test.ts test/storage-backends.test.ts
   ```

4. Before you finish, run `scripts/gates.sh` and `scripts/gates.sh --postgres`.

Rules for the SQL:

- **One transaction per file.** The runner runs each file in its own transaction and records it in `_migrations_applied`. Do not write `BEGIN`, `COMMIT`, `VACUUM` or `CREATE INDEX CONCURRENTLY` in a migration.
- **SQLite runs migrations with foreign keys off.** This is SQLite's procedure for rebuilding a table (create the new table, copy, drop the old one, rename). `PRAGMA foreign_key_check` runs before the commit, and a broken reference fails the migration. A delete does not cascade, so delete dependent rows yourself.
- **Write the Postgres file for Postgres:** `BIGINT` for integers, `TEXT` for JSON and timestamps (the stores read them as strings), `COLLATE tessera_nocase` where SQLite has `COLLATE NOCASE`. SQL in the stores stays in the SQLite dialect; `src/store/postgres/dialect.ts` translates it.
- **Keep data.** A migration that rewrites or drops rows on purpose names its tables in `REWRITES` in `test/upgrade.test.ts`, and says so under **Changed** in its changelog fragment: what happens to those rows.
- **Indexes** come with a measurement. `bench/seed-large.ts` fills an instance with 228,000 documents, 1,000,000 revisions and 1,000,000 activity events on either engine, and `bench/explain.ts` prints the plan and the time of every statement the hot requests run ([Benchmarks: large instances](docs/reference/benchmarks.md#large-instances-and-query-plans)).

### What checks it

- **`scripts/check-migrations.mjs`** (a gate) compares the migration files with every release tag since 0.140.0 (`FROZEN_SINCE`), with `git`. It fails when:
  - a released file changed or was removed;
  - the two engines have different files;
  - a new file's number is not above every released one, two files share a number, or a number does not have three digits;
  - a squash record does not match its files.
- **`test/upgrade.test.ts`** makes a database from the migration files of the latest release tag and fills it:
  - with the demo: this version's seed, copied into the old tables and columns;
  - with one synthetic row in every table the demo leaves empty, built from the schema (types, `NOT NULL`, `CHECK` lists, foreign keys, parents first). A new table is covered without a change to the test.

  Then it runs this version's migrations. Every row must keep the values of every column both versions have, and the normalized schema (`src/store/schema-dump.ts`) must equal a fresh install's. This catches a baseline edited without a migration, and a migration that loses data. `SEPARE_UPGRADE_FROM=v0.142.1` picks another tag.
- **Tags are required.** Both checks fail when this checkout lacks the tag of a release it knows of (the `package.json` version, or a `chore(release): <version>` commit), with the fix:

  ```bash
  git fetch --tags
  ```

  The release commit itself is exempt while it waits for its tag. For a local copy without the history, `SEPARE_MIGRATIONS_WITHOUT_TAGS=1` skips the requirement. It is the only way around it; never set it in the gates of a release.
- **`test/migrations.test.ts`** covers the runner on both engines: a sample migration, a failing one (`migration_failed`, rolled back), refused databases (unknown files, another baseline), processes that start at once on a new database, and the squash path, also with `pg_trgm` in the `public` schema.
- **`BASELINE_SCHEMA`** in `src/store/migrations.ts` is the schema checksum of the 0.140.0 baseline of each engine (the first file of the squash record); a test compares it with a fresh install. The checksum of the current baseline is in `record.json`. Neither changes: a change means that a frozen file changed.
- **Postgres versions.** The normalized dump leaves out what differs between Postgres versions (the `NOT NULL` constraints that Postgres 18 keeps in `pg_constraint`) and objects of extensions. The dump of the baseline and of a sample migration was compared on Postgres 14, 15, 16, 17 and 18 in throwaway containers (2026-11-22), with the same checksum on each. When a new Postgres major version comes out, compare it the same way:

  ```bash
  SEPARE_TEST_PG_IMAGE=postgres:19 npm run test:pg -- test/migrations.test.ts
  ```
- **`scripts/release.mjs`** prints the upgrade test it relies on and the migrations added since the last tag. A release that adds migrations also runs `scripts/gates.sh --postgres`.

### What the server does at start

- It applies the files the database has not recorded, in numeric order, each in its own transaction under a lock, so two processes never run the same file. Creating the Postgres schema and `_migrations_applied` is safe when several processes start at once on a new database. The runner is `src/store/migrations.ts`, with `src/store/sqlite/db.ts` and `src/store/postgres/db.ts`.
- **A database that has applied only the baseline** must have the baseline's schema (`BASELINE_SCHEMA`, or the last squash record's). A database older than 0.140.0 records the same file name for another schema, and the start stops with `database_schema_unknown` before anything runs. The same holds for a database changed outside the migrations, so a test that needs extra rows uses tables of the schema, never a table of its own.
- **A failing migration** is rolled back, and the start stops with `migration_failed` and a hint. The files before it stay applied. The server never runs half-migrated.
- **A database with migrations this version does not know** stops the start with `database_schema_unknown`. Such a database was made by a newer release, by 0.68 or older, or by a build that is not a release.
- `separe-server database status` and `separe-server doctor` show what is applied and what is pending.

### The side databases

`analytics.db` and `firewall-shared.db` are SQLite files next to the admin database on every engine, Postgres included. The analytics can be in Postgres instead, whatever the content uses. Each has its own steps, append-only like the admin migrations:

```text
src/analytics/migrations/001_baseline.sql     the schema of 0.102.0
src/analytics/migrations/002_<topic>.sql      the next change
src/analytics/postgres/migrations/001_baseline.sql
src/firewall/migrations/001_baseline.sql
```

- **Adding a step:** the next number in that folder, with no gaps (the number is the file's schema version). Never edit a released step; `scripts/check-migrations.mjs` compares them with the release tags too.
- **At start** `src/store/side-migrations.ts` applies the steps a file lacks. Each runs in its own transaction, and the version is kept in the file's `meta` table as `schema_version`. A failing step is rolled back (`migration_failed`). A file of a newer Separe is refused (`database_schema_unknown`).
- **The two engines of the analytics** have the same steps by name, each in its own SQL (partitions, types). A step that changes nothing on one engine is a file with a comment that says so. A change of a table also goes into the one table list, `src/analytics/tables.ts`; `test/analytics-contract.test.ts` compares the answers of both engines on the same data.
- **In Postgres** the server applies the steps when it first reaches the database, under an advisory lock, and does not wait for it at start (`src/analytics/postgres/schema.ts`).
- **Tests:** `test/side-migrations.test.ts` upgrades a file of 0.102.0 with its rows and compares it with a fresh one. A new step that changes rows adds a case there.

### The squashed baseline

Squashing is closed. The baseline is the final schema of the migrations up to `149`, squashed for 0.251.0 and written without the steps that led to it. `SQUASHES_ALLOWED` in `src/store/migrations.ts` is `false`, so `scripts/squash-migrations.mjs` and the check refuse every record after `LAST_SQUASH`. Migrations are append-only for good.

The replaced files stay in `squashed/0.251.0/` with a `record.json`: their names and the schema checksum after each one. A database of 0.140.0 to 0.250.0 needs them to upgrade. An older database starts once on 0.250.0 first.

What a server does with the record on its next start:

- **Its schema matches the record:** the database has applied all the squashed files. It is stamped to the new baseline: its rows in `_migrations_applied` become `000_baseline.sql` and `squash:<version>`. The stamp of an earlier squash goes. Nothing runs again, and no data changes.
- **It is behind:** it has applied only the first squashed files. The server first runs the missing files from the record, then stamps it.
- **Its schema is unknown:** its schema matches no step of the record. The server refuses to start with `database_schema_unknown`, and changes nothing.

The stamp, with any missing files it runs first, is one transaction. Numbers continue after the squashed ones: a new migration never takes one of their names.

## Optional modules

Every new large optional area is built as a **core module** from the start:

- **What counts:** a separate area many instances do not need, or one with its own costs or risks: personal data, public endpoints, external services, AI spend. Today: automations, firewall, email providers, translation workflow, analytics, presentation, backups, AI, forms and the Inbox, user profiles, the workspace (comments, discussions, notes), feeds, the GraphQL API, notifications. Next in line: search (TES-432), real-time collaboration (TES-434), website users and members, payments and commerce, multi-agent workflows.
- **What does not:** core content work (releases, scheduling, webhooks, activity, tasks, MCP), features a project opts into in its schema (Notion-style types, page trees, taxonomies) and plugins, which already have their own switch.
- **The switch:** on for the instance (Server admin › Modules & plugins, `separe-server instance on <module>`), off per organization, off per project.
- **While off:** no Studio screens, navigation or settings, no MCP tools, routes answer `404 module_disabled` with a hint, and no background jobs run.
- **Done means:** tests for each level and the gated routes and tools, an e2e that turns it off and on, a section in `docs/self-hosting/modules.md` saying what it adds and what stays when it is off, and an upgrade rule for instances that already store a module list.

### Declaring a module

A module is declared in two places:

- **`MODULES` in `src/module-names.ts` and `MODULE_INFO` in `src/modules.ts`:** the name, then the texts and what it requires. They load no server code, so scripts, the CLI and the Studio's types read them on their own.
- **`src/modules/<name>.ts`:** everything it adds to the server, as one `defineModule` entry in the list of `src/modules/index.ts`.

```ts
// src/modules/example.ts
import { installExample, startExampleJobs } from '../example/service.ts'
import { registerExample } from '../server/routes/example.ts'
import { registerExampleTools } from '../mcp/tools/example.ts'
import { EXAMPLE_WIDGETS } from '../dashboards/widgets/example.ts'
import { defineModule } from './define.ts'

export const example = defineModule({
  name: 'example',
  adds: () => ({ tools: [registerExampleTools], widgets: EXAMPLE_WIDGETS }),
  install: installExample,      // listeners and hooks, when an App is made
  routes: [registerExample],    // registered with the module as their fact
  jobs: startExampleJobs,       // timers and workers, when the server starts
})
```

- **`adds`** fills the core's registries: `tools`, `widgets`, `tasks` (kinds in the Inbox), `datasetFields`, `mediaTraffic` (what the media library shows of a file's traffic), `settings` (keys of `project.settings`), `fileSections` (sections of the settings file) and `doctorChecks`. It is a function, because the features import each other while the files load.
- **`install`, `routes` and `jobs`** run whether the module is on or off. The switch is asked when a request, a tool call or a job runs. Name the module in a periodic job: `app.jobs.every(name, { module, … })`.
- **`middleware`, `stop` and `openedBy`** are for the rare cases (`src/modules/define.ts`).
- **The order of the list** is the order of the hooks and routes. The core's hooks run before the modules' hooks.

### A module with parts

When a module holds areas that people switch one by one, each area is a part: a name with a dot in `MODULES` (`workspace.notes`) with `partOf` in `MODULE_INFO`.

- A part has a switch at the three levels, stored in the same maps. It is on only while its module is on.
- Its definition goes in the `parts` of its module's `defineModule` (`src/modules/workspace.ts`). Routes, tools and jobs name the part, not the module.
- The Studio lists it under its module. The modules index and `Module:` tags name the module only.

### Merging modules

When several modules become one, their stored switches merge in a migration, and nothing that was off starts:

- **The rule** is `mergeSwitches` in `src/lib/switch-merge.ts`. The merged module is on at a level where any of its parts was on. A part that was off there is *held*: the migration pauses what belongs to it. The organization and the project store only "off"; each level is read against the levels above it.
- **The SQL** of the rule, for the twin migrations:

  ```bash
  node scripts/merge-modules.mjs sqlite   --into <module> --parts <a>,<b>,<c>
  node scripts/merge-modules.mjs postgres --into <module> --parts <a>,<b>,<c>
  ```

  `--on <a>,<b>` names the parts that were on by default, `--default-on` says that the merged module is. The SQL rewrites the switches and fills the table `switch_merge` (`level`, `id`, `part`, `was_on`, `held`).
- **The migration** turns the held rows into pauses with a reason the Studio shows, only where there is something to hold, and ends with `DROP TABLE switch_merge`. `113_one_notifications_module.sql` is the example.
- **Parts that keep a switch.** When the merged module has a switch for each part, add `--keep` (and `keepSwitches: true` in `MERGED_MODULES`). Each stored switch is renamed to `<module>.<part>` as it is, so nothing is held and there is no `switch_merge` table. The module itself is off only where a level had turned off every part. `120_one_workspace_module.sql` is the example.
- **The tests:** `test/switch-merge.test.ts` compares the rule and the SQL over every combination (add your merge to its list), and an upgrade test checks what runs and what does not (`test/notifications-upgrade.test.ts`, `test/workspace-module.test.ts`). Run both on Postgres too.
- **The old names** leave `MODULES`. In `src/modules.ts`, add each to `NOT_MODULES` (a switch write then says where the setting is) and the merge to `MERGED_MODULES` (a settings file or snapshot from before is read by the same rule).

The core registers no module by name. Removing a module is removing its entry, and `test/module-definitions.test.ts` checks that for each one.

## HTTP routes

Each area has its own module in `src/server/routes/<area>.ts` that exports a register function:

```ts
// src/server/routes/example.ts
import type { App } from '../context.ts'
import type { Http, Helpers } from './shared.ts'

export function registerExample(http: Http, app: App, h: Helpers) {
  http.get('/v1/projects/:pid/example', (c) => {
    const a = h.access(c, c.req.param('pid'))
    h.need(a, 'content:read')
    return c.json({ ok: true })
  })
}
```

For a core area, add one `registerExample(core, app, h)` line to `src/server/http.ts`. For an optional module, put it in the `routes` of its definition ([Declaring a module](#declaring-a-module)). Use `h.access` and `h.need` for permission checks, and `h.body(c)` to parse JSON bodies. A route served at each level (the same path under `/v1/instance`, `/v1/organizations/:oid` and `/v1/projects/:pid`) asks `h.levelCaller(c, level, { write, module })` instead: the level's check, the module switch at that level (the HTTP layer checks the module of the project or the instance only), and whether the caller may change what the level stores (`src/server/routes/levels.ts`). Project API routes live under `/p/:pid/:ver/...`. Where a route lives: content under `/p/:pid/:ver/…`, a project's management under `/v1/projects/:pid/…`, an organization's under `/v1/organizations/:oid/…`, and everything that reads or changes the whole instance (it needs an instance admin or an instance token) under `/v1/instance/…`. The signed-in account is `/v1/auth/…`; catalogs any member reads (`/v1/docs`, `/v1/skills`, `/v1/plugins/catalog`, `/v1/field-types`) and a person's own things (`/v1/views`, `/v1/profiles`, `/v1/calendar/feeds`) stay at `/v1/`.

### Route facts

`http` is a `Routes` (`src/server/route-facts.ts`). A route declares its facts where it is registered, as an optional argument before the handler; nothing else lists routes by path:

```ts
const r = http.scope({ base: '/p/:pid/:ver', module: 'notes' })   // facts and a path prefix for a group of routes
r.get('/notes/:dataset', (c) => …)
r.delete('/notes/:dataset/:id', { dryRun: true }, (c) => …)       // the route's own facts win
```

- **`module`:** the optional module the route belongs to, or `'core'`. It comes from the scope the area is registered in. While the module is off the route answers `404 module_disabled`.
- **`moduleCheck: 'route'`:** the route asks for the module itself, after its permission check (`h.levelCaller` at an organization's level).
- **`dryRun`:** the route takes `dryRun: true`. `call_api` and `describe_api` offer it, and it needs no approval.
- **`reads`:** a write method whose handler only reads, with the question in the body (a query, a list of ids, an unsaved definition). It is served like a `GET` where writes are refused: "See as" without changes, a token with an agent policy, an archived project, a database pause. `call_api` treats it as a read. It implies `whilePaused` and `whileReadOnly`. Declare it only after reading the handler: a count, a log entry or a cache is fine. Storing or minting anything, spending AI money and reaching an address outside Separe are not. The review is the list in `test/read-routes.sqlite.test.ts`.
- **`whilePaused`:** a write method that still answers while saving is paused for database maintenance, because it handles the pause itself.
- **`whileReadOnly`:** a write method that is served for an archived project or in a suspended organization: a request that only takes access or work away. It never creates, switches on, extends, widens or moves anything. An organization route also passes `write: 'removes'` to `orgCaller`.

The server does not start with a route that has no module, a route registered past `Routes`, or a write route without an agent tier. The tiers stay in one table, `ROUTE_RULES` in `src/auth/agent-boundaries.ts`, so that a reviewer reads all boundaries in one place.

`test/route-facts.test.ts` compares the facts of every route and MCP tool with `test/fixtures/route-facts.txt` and `tool-facts.txt`. After a new route or a deliberate change, update them and review the difference:

```bash
UPDATE_FACTS=1 npm test -- test/route-facts.test.ts
```

### Methods

Methods follow one rule (TES-715):

- `POST` on a collection creates (`201`); an existing name or id is `409`.
- `PATCH` changes only the fields it names; `null` puts a field back to its default. Switch maps (`{ modules: { "<name>": false } }`) are `PATCH`.
- `PUT` replaces the whole resource or section with the body (a schema, a list of sites, a settings file, a definition by id).
- A resource has `PUT` or `PATCH` for one job, never both as twins.

### Activity events

A write records its activity event where the change is made, with one call:

```ts
app.activity.record({ action: 'example.created', projectId: a.projectId, actor: a, target: { type: 'example', id: row.id, label: row.name }, details: { name: row.name } })
```

- **Where:** in the service when one exists, so the HTTP route, the MCP tool and the CLI leave the same event. In the route handler otherwise. Content writes need nothing: the content commit listener records them.
- **Actor:** pass the caller's `Access` (or the principal). The recorder fills in the channel, client, request id, IP address and organization.
- **When:** after the change, never for a dry run or a call that changed nothing.
- **Details:** names and counts, never secrets or field values. The recorder also redacts keys that look like secrets.
- **Tests:** `test/activity-coverage.test.ts` fails for a write route that is neither listed with its action nor exempt with a reason. There are no rules over route paths.

Filters of list routes over logs use the shared grammar in `src/lib/filters.ts`: declare the dimensions, and call `parseFilters`, `filtersSql` and `filtersMatch`.

## MCP tools

Every tool lives in a file of `src/mcp/tools/` and registers through `src/mcp/registry.ts`. `src/mcp/server.ts` defines no tools: it lists and runs them. The core content tools (queries, documents, schema, `get_project_context`, `call_api`) are in `src/mcp/tools/core.ts`; the assembly and the toolsets in `src/mcp/toolsets.ts`.

```ts
// src/mcp/tools/example.ts
import { registerToolProvider, toolHelpers, ANN } from '../registry.ts'

registerToolProvider(({ app, project, access, digest }) => [{
  name: 'count_documents',
  title: 'Count documents',
  description: 'Count documents of one type.',
  perm: 'content:read',
  group: 'content.read',
  annotations: { title: 'Count documents', ...ANN.read },
  inputSchema: toolHelpers.obj({ type: { type: 'string' }, dataset: toolHelpers.dataset }, ['type']),
  run: (args, ctx) => app.content.query(ctx, 'count(*[_type == $type])', { type: args.type }, 'drafts').result,
}])
```

**Agent boundaries.** Every write route and every MCP tool has a tier in `src/auth/agent-boundaries.ts`:

- `agent`: runs by role and agent policy.
- `approval`: always waits for a person.
- `studio`: refused to agents with `403 studio_only`, a link to the Studio screen and a hint.

A Studio-only area has no MCP write tool. `test/agent-boundaries.test.ts` fails when a route or a tool has no tier. Give a new one its tier in the same change, and list Studio-only and approval areas in [Permissions › Agent boundaries](docs/reference/permissions.md#agent-boundaries).

Every tool declares its metadata in its own definition. Nothing is derived from a side table, the permission or the group:

- **`group`**: its policy group, one of `TOOL_GROUPS` in `src/mcp/policy.ts`.
- **`annotations`**: an `ANN` preset of `src/mcp/registry.ts` (`read`, `write`, `update`, `destructive`, `destructiveWrite`), with `openWorldHint: true` added for a tool that reaches outside Separe.
- **`module`**: the optional module the tool belongs to (`src/modules.ts`), when it has one. The tool is hidden while the module is off.

The types require `group` and `annotations`, and `test/mcp-tool-metadata.test.ts` checks every tool.

Add one `import './example.ts'` line to `src/mcp/tools/index.ts`. The tools of an optional module are registered by its definition instead: export a function that calls `registerToolProvider` and list it in `adds.tools` ([Declaring a module](#declaring-a-module)). Providers run per request, so descriptions can include live project state (`digest` is the schema digest). Tools with `perm` are hidden from tokens that lack it. Throw `SepareError` for domain errors: they become `isError: true` results with the error envelope. Document the tool in [docs/reference/mcp-tools.md](docs/reference/mcp-tools.md).

Since 0.3 (WS-O):

- Set `confirm: true` on tools that delete or overwrite. The server adds the `confirm` argument and enforces it; never re-implement permission, policy, limit or audit checks inside a tool: `execute()` in `src/mcp/server.ts` does them for every call.
- A tool that maps onto one HTTP route should be an `apiTool()` (`src/mcp/tools/_api.ts`): it runs the route in-process as the agent, so the route's checks and audit apply. Strip secrets from the output (write-only for agents).
- Tools that do not belong to one project register with `registerGlobalToolProvider`.
- Document the tool on the page of its group under `docs/reference/mcp-tools/`, add it to the [coverage matrix](docs/reference/mcp-tools/policies.md#coverage-matrix), and add a denial test.
- **Names:** `<verb>_<noun>` in snake_case, the verb from `TOOL_VERBS` in `src/mcp/naming.ts`. `get_` reads one thing, `list_` many, `create_` adds, `update_` merges fields, `set_` replaces one value or switch, `upsert_` creates or updates by id or key, `delete_` removes; the noun is plural only when the tool takes many. Synonyms (`save_`, `remove_`, `change_`, `fetch_`, …) are refused with the verb to use. `test/mcp-naming.test.ts` fails on a tool that breaks the rule; the names without a noun (`query`, `mutate`, `publish`, `unpublish`, `whoami`) are a closed list.
- The `group` is also the toolset the tool is listed in; only `CORE_TOOLS` in `src/mcp/toolsets.ts` are listed by default, so keep that set small.
- A tool of an optional module (`src/modules.ts`) sets `module`, so it is not offered while the module is off (at the instance for a global tool, in the project for a project tool).

### Agent tools: the budget

Every tool costs every agent that loads it: clients send the list with each call, and a longer list makes the model pick worse. Two tests hold the surface:

- `test/agent-surface.test.ts`: the core list (`CORE_LIST_BUDGET`, `CORE_TOOL_MAX` in `src/mcp/toolsets.ts`).
- `test/tool-budget.test.ts`: the whole surface (`?toolsets=all` with every module on) and each toolset, by tool count and characters. The limits sit a little above the current numbers.

A new tool must pass the rule below. When it does and the budget fails, raise the number in `test/tool-budget.test.ts` in the same change and give the reason in the commit message. A new toolset (policy group) needs its own row. Prefer to shorten descriptions or move a manual into `describe_api` or `read_docs` first.
- A tool that writes published documents when the caller may publish (moves, imports, refreshes) sets `policyFor` so the call is in `content.publish` then: "Ask before publishing" must hold every way to publish.

### Agent tools: which actions get a tool

Every write route an agent may call is reached in one known way. Take the first line that fits:

1. **Studio only.** The [agent boundaries](docs/reference/permissions.md#agent-boundaries) give the change to a person: the `studio` tier in `src/auth/agent-boundaries.ts`, and no tool.
2. **A settings section.** The action sets how a project, an organization or the server works: a switch, a limit, a pause, a policy. It is a section of `get_settings` and `update_settings` (`src/mcp/tools/settings.ts`), not a new tool.
3. **An argument of an existing tool.** The action is one more thing done to what a tool already handles: another filter, another part, on and off, one or many (`set_project_archived { archived }`, `update_asset_folder`).
4. **A tool of its own.** It adds what a route cannot: a combined read, a dry run shaped for agents, redaction, or a workflow of several routes. Or agents need it in everyday work, and would have to find the route each time.
5. **`call_api`, on purpose.** Everything else: one plain route, used now and then (retry, resend, cancel, test, delete a rare thing). It gets a recipe, the tested request, in the `references/` of the module's server skill.

`test/agent-paths.test.ts` holds the rule. It runs every tool with arguments made from its input schema, records the write routes they call, and fails on a write route that no tool, recipe or `studio` tier reaches:

- A tool that does a route's work through the services, without calling it, names the route in `covers`.
- A route that is no action for an agent (public intake, what a Studio screen sends by itself) is a row of `PLUMBING` in the test, with the reason.
- `test/skills.test.ts` checks each recipe: the route exists, `dryRun` and `confirm` are what the call needs, and it is not Studio only.

Reads need nothing: `describe_api` lists them and `call_api` makes them.

### Agent tools: argument names and answers

One vocabulary across tools (0.121, CON-2), so an agent that learned one tool can call the next:

- `lang` for a language, `langs` for several (`fromLang`, `toLang`, `toLangs` for a copy between languages); `q` for search text (`query` is GROQ-lite only).
- `id` and `ids` for documents; `documentId` only next to another id; `pageId` for a page document, `section` for a settings page (`page` is a page number).
- `scope` (`project`, `organization`, `instance`) and `organizationId` for where a scoped tool acts. Never `project`: the MCP router takes that argument to choose the project, so a tool's own project filter is `projectId` (`test/mcp-tool-metadata.test.ts` checks it).
- `from` and `to` for date ranges only; otherwise `source` and `target`, `fromLang` and `toLang`, `fromRevision` and `toRevision`.
- Lists page with `page` and `pageSize` (default 50; a tool may set its own) and answer `{ <items>, page, pageSize, total, pages }` (`pagingProps`, or `pageProps` and `pageOf` over a route that answers every row, in `src/mcp/tools/_api.ts`); streams take `cursor` and `limit` and answer `next`. `limit` without `cursor` is for an answer that has no next page (a work queue, a geocoder's best matches) and is listed with the reason in `test/tool-budget.test.ts`.
- `dryRun` is opt-in everywhere; a destructive call needs `confirm: true` (the server answers `confirmation_required` otherwise). Argument errors are `invalid_arguments`.
- Answers are small by default: a summary, with the rest behind `detail: true`, `part` or `tools: true`, and a `hint` naming the call for more.

`test/tool-budget.test.ts` checks the language, `page`, `q`, `limit` and `from`/`to` names of every tool (bundled plugins included), and `test/mcp-arguments.test.ts` checks that every `tool { a, b }` in the docs and skills names arguments the tool takes. Tools that predate the rest of the vocabulary keep their names until they are renamed in one pass with their docs and skills.

### MCP end to end

Unit tests drive `/mcp` in-process. `scripts/mcp-smoke.mjs` walks what a real agent does, over HTTP against a seeded server: the private handbook (tree, read, search, properties, views), creating, editing and moving pages, a draft a person publishes, "Ask before publishing" with the approval in All tasks, private types, type and dataset scopes, dry runs and confirmations, form submissions, OAuth with the consent screen, and a hint on every error. At the end it deletes what the run made and revokes its tokens and OAuth connection, so several runs can share one server. Run it after changing MCP tools, permissions or the knowledge base:

```bash
node scripts/mcp-smoke.mjs                         # seeds and starts its own server, about 20 seconds
node scripts/mcp-smoke.mjs --server server.json    # a server from scripts/serve-seeded.ts --out server.json
```

It speaks the protocol itself, without dependencies. To check with the official MCP TypeScript SDK client, OAuth included, install the SDK outside the repository and point at it:

```bash
mkdir -p /tmp/mcp-sdk && npm --prefix /tmp/mcp-sdk install @modelcontextprotocol/sdk
node scripts/mcp-smoke.mjs --sdk /tmp/mcp-sdk
```

`--verbose` prints every call. The exit code is 0 when every check passed.

`test/mcp-smoke-tools.test.ts` keeps the script from going stale without running it: every tool it calls exists, the tools it expects on the default URL and with `?toolsets=` are listed there, and the demo pages it reads are in the seed.

To try a real agent, point Claude Code at a seeded server with a config file of its own (never your global config):

```bash
echo '{"mcpServers":{"separe":{"type":"http","url":"http://localhost:<port>/mcp","headers":{"Authorization":"Bearer <agent token>"}}}}' > /tmp/separe-mcp.json
claude -p "Find the handbook page about alt text and give me its Studio URL" --mcp-config /tmp/separe-mcp.json --strict-mcp-config --allowedTools mcp__separe
```

## Agent skills

Skills are how agents learn to work with Separe; they ship with the server and the `separe` package, and the client ones are mirrored to `separecms/separe-skills` (also a Claude Code, Cursor and Codex plugin). Treat them like code: they are tested, and a skill that names a tool, command or page that does not exist fails `npm test`.

**Structure** (the Agent Skills format, laid out like Sanity's agent toolkit):

```text
skills/<name>/
  SKILL.md              frontmatter + a short index: title, audience line, When to Apply, Global Rules, Quick Reference
  references/<topic>.md one topic each, loaded only when the Quick Reference sends the agent there
```

- **Frontmatter:** `name` (the folder name), a single-line `description` of at most 1024 characters that says what the skill does and `Use when …` with the words users and code actually show (`defineType`, `separe.config.ts`, `GROQ`, the tool names), and `metadata` with `audience: client|server` and `separe-version: ">=X.Y.Z"` (the lowest version the text is true for). Client skills also have `compatibility` naming the `separe` package. No other top-level keys.
- **Audience:** a **client** skill is for a coding agent in a website or plugin repository and never needs MCP (no tool names, no `separe://` links): it uses the `separe` package, its CLI and HTTP. A **server** skill is for an agent connected over MCP and names the tools it uses. The line under the title says which, and links the [Ecosystem](docs/getting-started/ecosystem.md) page.
- **Global Rules:** the few hard rules an agent must not break (drafts before publish, dry runs, never print secrets, schema in code). Short, imperative, true.
- **Quick Reference:** every file in `references/` is linked from it with one line saying when to read it; the test fails on an orphan or a dangling link. Keep `SKILL.md` under about 1,500 words and each reference under 500 lines.
- **Facts:** only real MCP tools, CLI commands, subcommands and flags, SDK exports and docs paths, checked against the code. Link to the docs page for depth (`../../docs/...` from `SKILL.md`, `../../../docs/...` from a reference) instead of copying it; anchors are checked. Say plainly when something does not exist and what to do instead.
- **Plugin slash commands** live in `agent-plugin/commands/<name>.md` (frontmatter `description`), checked by `test/publish-skills.test.ts`.

**Check:** `node --test test/skills.test.ts` (frontmatter, structure, tools, commands, flags, links, distribution), `node --test test/publish-skills.test.ts` and `node scripts/publish-skills.mjs --dry-run` (the mirror and plugin files). A new skill also goes into `EXPECTED` in `test/skills.test.ts` and the Agent surfaces table of the Ecosystem page.

## Documentation

- User documentation lives in `docs/` (index: [docs/README.md](docs/README.md)). Update the guide and reference pages your change affects in the same pull request.
- Every page in `docs/` starts with front matter holding one field, the date of its last content change:

  ```markdown
  ---
  updated: 2026-11-12
  ---

  # Page title
  ```

  Never edit the date by hand: run `node scripts/docs-updated.mjs` before you commit docs changes. It sets each page's date from git (the UTC committer date of the last commit that changed the page's content; commits that only change the date, and moves, do not count) and gives pages with uncommitted changes today's date (UTC). `node scripts/docs-updated.mjs --check` (part of `scripts/gates.sh`) fails with the list of stale pages; if you commit after midnight UTC, run the script again. In a shallow clone or without git it warns and skips. Help shows the date above each page, `read_docs` returns it as `updated`, `/llms.txt` lists it per page, and the `separe://docs/…` resources keep the front matter. Add no other front matter fields. A page generated by a script (`docs/reference/automations.md`) keeps its front matter when it is regenerated.
- `internal/` holds the maintainers' private notes (the todo list `internal/TODO.md`, plans, research). It is a separate private repository checked out at that path and ignored by git here, so a public checkout does not have it. Code, tests and public docs never point into it: write the reason in the comment itself.
- **A change to a screen updates its page of the user manual** in the same pull request ([The user manual](#the-user-manual)).
- Keep relative links working: `node scripts/check-docs-links.mjs` checks every relative link and anchor in `README.md`, `CONTRIBUTING.md` and `docs/`.
- Keep the docs complete: `node scripts/check-docs-coverage.mjs` fails when an error code thrown in `src/` is not in `docs/reference/` (give it a row with what to do in the table of its area page, and add it to that area's line on [the error codes index](docs/reference/http-api/error-codes.md#error-codes); `test/docs.test.ts` checks that the index names every code), a `SEPARE_*` variable is not in [Configuration](docs/reference/configuration.md), a route is not in [HTTP API](docs/reference/http-api.md), an MCP tool is not in [MCP tools](docs/reference/mcp-tools.md), a CLI command or subcommand is not in [CLI](docs/reference/cli.md), a Studio tool has no Help page, or a guide is not linked from `docs/README.md`. Routes and tools are read from a running app, so loops and computed names are covered. Allowlist only internal items, in the script, with a reason.
- **The HTTP API and MCP tools references** are an index page (`docs/reference/http-api.md`, `docs/reference/mcp-tools.md`: conventions, authentication, errors, paging, toolsets) and one page per area in the folder of the same name. A new route or tool goes on its area's page. A new area gets its own page, listed on the index page and in `docs/README.md`. Inbound links name the area page and its anchor (`../reference/http-api/assets.md#media-library`).
- **Long pages are split into a folder of the same name** (`docs/guides/studio.md` and `docs/guides/studio/`, like the HTTP API reference). The page at the old path stays as the overview, with a list of the pages, so links to it keep working. Inbound links name the page that holds the section (`../guides/studio/editor.md#writing-mode`). Add the old page to `SPLIT` in `scripts/check-docs-links.mjs`: the changelog and the release notes keep their links to its old anchors. Aim for pages under about 6,000 words.
- **A page that moves to another folder** leaves an entry in `docs/redirects.json` (`{ "<old path>": "<new path>" }`, relative to `docs/`). Help, `read_docs`, the `separe://docs/` resources and `/v1/docs/page` serve the new page for the old path, and the history links to the old path are checked against the new page. Every other link names the new path.
- Screenshots of the CLI (`docs/images/cli-*.webp`) are real output: `node scripts/cli-screenshots.mjs [name …]` starts a throwaway seeded server, runs each command under a pseudo-terminal with colour forced, renders the ANSI output in a terminal frame with headless Chromium (needs `npm ci` in `e2e`) and writes WebP files. Run it again when CLI output, the banner or the brand palette changes; add a shot to its `SHOTS` list. The Studio screenshots (`docs/images/studio-*.png`) come from `node scripts/studio-screenshots.mjs [name …]`: headless Chromium signs in to the local demo (`npm run demo`, the server on :4400 with `plugins/separe.config.mjs` and the Next.js example on :3000) at 1440 × 900, scale 2. For the run it turns on Presentation and Automations and adds the Lead routing automation, then puts both back; the ✨ AI assist shot comes from a throwaway seeded server with a placeholder LLM connection. Run it again when the Studio's look or the seed changes; add a shot to its `SHOTS` list. The shots of the user manual (`docs/images/manual/*.webp`) are in the same list: name them (`manual/editor`) to refresh only those.
- **A changed limit updates [Known limits](docs/self-hosting/known-limits.md)** in the same change. `test/known-limits.test.ts` reads each limit on the page from the code that sets it, and the capacity table from the measured sizing in [Performance and caching](docs/self-hosting/performance-and-caching.md#heap-size-and-large-datasets), and fails when they differ. A new limit that users can run into gets a line on the page and in the test. Measure the sizing again (`bench/archive.ts`) when a change alters how content is held in memory.
- Examples in docs should be runnable against the demo project (`npm run demo`), or create on the same page what they use (like the [Quickstart](docs/getting-started/quick-start.md)). Show real output trimmed with `…`, never a stale version number.
- A change to the demo seed (`src/cli/seed.ts`: types, datasets, sites, languages, organizations, logins, Structure, modules) updates [The demo project](docs/getting-started/demo.md) in the same change. `test/demo-docs.test.ts` fails when the page and its parts in `docs/getting-started/demo/` miss a seeded document type, dataset, organization, project, site, language or login.
- The use-case projects of the demo organization (`src/cli/seed/use-cases/`, one file per project and the registry `index.ts`) follow the use-case pages of separe.dev: the type and field names those pages show are the names in the seed. A change to one updates its section in [What the demo shows](docs/getting-started/demo/what-the-demo-shows.md#the-use-case-projects); `test/demo-use-cases.test.ts` checks that each has its types, published content, drafts, a desk, views, members and an inbox item, and that the private ones show nothing to anonymous visitors and read tokens.
- Never put a guessable secret in an example (setup tokens, `SEPARE_TOKEN`, `SEPARE_SECRET_KEY`): generate it (`openssl rand -hex 16`) or read it from the server log, and mark values that are for local use only.
- **Write for scanning.** Readers skim for the command or the setting they need. Every page follows these rules:
  - **Commands go in code blocks, never mid-sentence.** Anything the reader types or runs (a command with arguments, a request, a file's content) goes in a fenced block, one command per line, with a short `#` comment when it helps. Inline code is only for names: a file, a variable, a flag, a value, an error code or a bare command name (`separe init`).
  - **One idea per sentence, short paragraphs.** No chains of clauses joined with semicolons, colons and parentheses. Split an aside into its own sentence, a list item or a note. A paragraph has at most three or four sentences.
  - **Task first, details after.** A section starts with what the reader does, as numbered steps with a code block per step, then explains what happened and the exceptions.
  - **The intro says what the page is for** in one or two sentences, and which page to read instead when this is the wrong one. It is not a list of everything on the page (that is **On this page**).
  - **Reference after how-to.** Flag lists, JSON shapes, check lists and error tables come at the end of the page or on a `docs/reference/` page, not between the steps.
  - **Notes and temporary instructions** are a short blockquote that links to a section with the steps, not a paragraph full of commands.
- Define a term the first time a page uses it, or link it to [Concepts](docs/getting-started/concepts.md), the glossary.
- Commands in the docs follow one rule: create a server with `npm create separe`, run the client CLI with `npx separe <command>` and the server CLI with `npx separe-server <command>`; `npm run separe -- <command>` only for a checkout of this repository ([CLI: Running the CLI](docs/reference/cli.md#running-the-cli)).
- **Tables are for short lookups**: names, types, defaults, permissions, short values. The docs render in Help, on the website and at 375 px, where a table cannot wrap long code and scrolls sideways. Use a list instead when a cell would hold inline code longer than about 40 characters (a request path with its query, a command, a body or response shape), more than one clause of prose, or when a table would have more than three columns of prose:
  - a catalogue of requests, commands or tools: one item per entry, a bold label and a sentence, and the code in a fenced block below it (`http` for requests, `bash` for commands, `text` for shapes; prefix a result with `→`);
  - options with explanations: a definition list, `- **name**: what it does`.

  Reference tables that `scripts/check-docs-coverage.mjs` reads (routes in `docs/reference/http-api/`, MCP tools, CLI commands, error codes, environment variables) stay tables; keep their cells short. Help wraps long code in any remaining table cell and keeps short cells on one line.

### The user manual

`docs/manual/` is for the people who work in the Studio: editors, marketers, clients and project admins. Every other folder of `docs/` is for developers, operators and agents. Help, `/llms.txt` and the website show the manual first.

A page is one task and has this shape:

1. The task as the title ("Schedule a post"), then a sentence that says what the reader gets. `docs/README.md` has the same sentence.
2. Who can do it, when not everybody can.
3. Numbered steps with the exact labels of the screen in bold. Open the screen and do the task before you write.
4. What happens next, and how to take it back.
5. **Common questions**: only real ones.
6. The last line: `For developers and admins:` with links to the technical pages.

Rules:

- Short sentences and plain words. Many readers are not technical, and English is not their first language. Say "post", not "document of type post".
- No code, JSON, API paths, MCP or error codes. Only a label of the screen in bold may say API or MCP (**MCP servers**). The page links to the technical page that has them.
- One fact in one place: a limit or a rule is on the technical page. The manual repeats only what a person needs for the task.
- About 500 words, at most 700. A longer page is two tasks.
- A screenshot only where the screen is hard to describe: light mode, demo content, a description in `alt` and no caption.
- Each technical page in the last line links back under its first paragraph: `In the Studio: [Schedule a post](…).`
- Help opens the page of the current screen. A new page for a screen goes in the `help` of its tool or in `SCREEN_HELP` in `admin/src/lib/tools.ts`.

`node scripts/check-docs-manual.mjs` (part of the **docs links** gate) checks the shape, the words, the role names and the links in both directions.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/) with a scope and the backlog id when there is one:

```text
feat(identity): TES-030 invitations table
fix(query): TES-011 reject queries over the step budget
docs: add webhooks guide
refactor(store): split content store reads
```

Types: `feat`, `fix`, `docs`, `refactor`, `test`, `perf`, `chore`. Backlog ids (`TES-…`) come from the maintainers' todo list; use the GitHub issue number when there is no backlog id. Commit early and often on your branch.

## Changelog

Do not edit `CHANGELOG.md` in feature work. Add or update a fragment in `changes/`, one file per workstream or topic.

The changelog has two levels, and each fragment feeds both:

- **`CHANGELOG.md` is short:** a few one-line entries per release, written for the people who use Separe: what changed for them. Each release ends with a link to its detailed notes.
- **`docs/releases/<version>.md` has the details:** the full notes in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) sections, with routes, MCP tools, error codes and settings. [`docs/releases/README.md`](docs/releases/README.md) lists every release.

A fragment starts with a `Summary:` block for `CHANGELOG.md`, then its body for the detailed notes:

```markdown
## Audio field

Summary:
- Added: **Audio field.** Upload audio with chapters, a cover and an accessible player.
- Breaking: the media option `audio` is now `accept`.

### Upgrade notes
- Rename the media option `audio` to `accept` in your schema, then run `separe schema deploy`.

### Added
- **Audio field (`type: 'audio'`).** What it stores, its options, the validation codes, typegen ([Images and media › Audio](docs/guides/images-and-media.md#audio)).

### Changed
- **The media option `accept`** lists the allowed file types ([Images and media › Audio](docs/guides/images-and-media.md#audio)).

### Fixed
- What was broken, and what happens now.
```

**The summary:**

- One to three bullets, one line each. Start a bullet with its kind: `Breaking:`, `Added:`, `Changed:`, `Fixed:`, `Security:` or `Removed:`. Without a kind, a bullet takes the fragment's first section, never `Breaking`.
- Say what changed for the user, not how it works. A short bold lead helps scanning: it becomes the highlight in Help and Server admin › Updates.
- A link to `#anchor` points into the release's detailed notes.
- A small fix can share one bullet with others or say only what users notice; the body still lists it.

**The body and the summary are compact:**

- One or two sentences per item, about 25 words. Name the route, tool, option or error code; leave out how it works inside. Explanations belong in the guides and the reference, and the item links there.
- No asides about who decided what or when ("the owner, last Monday"), no internal ids (`TES-123`, `WS-B`) and no file paths of the implementation unless a user edits that file.
- **A breaking change is labelled and comes with upgrade notes.** A change is breaking when a working setup stops working or behaves differently after the upgrade until someone acts: a removed or renamed route, MCP tool, CLI command or flag, SDK export, schema option, environment variable or error code, a changed default, or a changed response shape. Its summary bullet starts with `Breaking:`, and the fragment has a `### Upgrade notes` section that says what to change and in which order (the server first, or the website first). The release script stops on a `Breaking:` bullet without that section. The notes open the release's detailed notes, and `### Breaking` opens its section of `CHANGELOG.md`.
- **A fragment with upgrade notes starts with a title**, a `## ` line that names the change in a few words (`## Audio field`). When more than one fragment of a release has upgrade notes, each block gets the title of its fragment as its heading in the detailed notes, and the release script stops on a fragment without one. A block that starts with its own `#### ` headings keeps them.
- **Nothing is deprecated before 1.0.** There is no deprecation period and no alias for the old name: the old behaviour goes away in the release that says so. The release script stops on a `Deprecated:` summary bullet, and reports a `### Deprecated` section as unknown (a plugin fragment with one fails the plugin gate).
- **A breaking change ships in a minor release, never in a patch.**
- **The database rules have no exception:** migrations are append-only and keep data ([Database migrations](#database-migrations)). A breaking change never asks an operator to edit the database by hand.
- Security items stay specific: what was exposed or possible, and what is checked now.

**Links:** write relative links from the repository root, such as `docs/guides/webhooks.md#creating-a-webhook`. The release script also reads a link written from the fragment's folder (`../docs/guides/…`) or from the page it ends up on (`../guides/…`), and rebases it for `CHANGELOG.md`, the detailed notes and a plugin's `CHANGELOG.md`.

At release time, `scripts/release.mjs` writes both levels. It stops with a hint, and writes nothing, when a fragment has no summary or a link points at no file or heading ([Release process](#release-process)).

### Module tags

A module has no version of its own, so its changelog is made of the Separe entries that are about it. A fragment about one or more [modules](docs/self-hosting/modules.md) names them on a line of its own, before or after the `Summary:` block:

```markdown
Module: forms, notifications

Summary:
- Added: **Submission alerts.** Send new form submissions to a chat.
```

- Use the names in `MODULES` (`src/modules.ts`), separated by commas. An unknown name stops the release with the list of names.
- Tag a fragment only when its summary is about the module: every summary bullet goes to every module it names. Split a fragment that mixes a module with other changes, or leave it untagged.
- A plugin fragment (`plugins/<name>/changes/`) has no tag: the plugin's `CHANGELOG.md` is its changelog. The release stops on one.

At release, the summary bullets of each tagged fragment become the module's entry for that release in `docs/releases/modules.json` ([Module and plugin indexes](docs/reference/module-and-plugin-indexes.md#module-changelogs)). `test/release.test.ts` checks the tags of the fragments in `changes/`.

### Plugin changelogs

Every plugin in `plugins/<name>/` has its own version and changelog, released with Separe:

- **One version source:** `manifest.json` `version` (semver). `index.js` reads it from the manifest; a `package.json` next to it carries the same version.
- **A changelog:** `plugins/<name>/CHANGELOG.md` in Keep a Changelog style, newest first. Server admin › Plugins › *plugin* shows it.
- **Fragments:** a change to a plugin adds `plugins/<name>/changes/<topic>.md`, in the same compact style as the Separe fragments. A plugin's changelog has one level, so its fragments need no `Summary:` block (one is ignored). A change only inside a plugin needs only that fragment: the Separe release notes list the plugin's new version with a link to its changelog. A change that also touches the core adds a Separe fragment in `changes/` as usual.

```markdown
### Added
- **Search Console.** Clicks, impressions and position per document.

### Fixed
- The panel no longer flickers when the document reloads.
```

The release turns the fragments into the plugin's next version:

- **Minor:** `### Added`, `### Changed` or `### Removed`.
- **Patch:** only `### Fixed` or `### Security`.

Do not bump a plugin's version by hand. A new plugin starts at the version in its manifest (usually `1.0.0`) with a fragment such as `### Added` / `- Initial release.`; its first release writes the `CHANGELOG.md`.

**The gate.** `node scripts/check-plugin-versions.mjs` (part of `scripts/gates.sh`) fails when:

- files of a plugin changed since the last release tag (`git describe --tags --abbrev=0`) and its `changes/` has no fragment. Between `scripts/release.mjs` and the release tag, a plugin released in this checkout passes: its manifest version is newer than at the tag (or the manifest is new) and `CHANGELOG.md` has that version;
- `manifest.json` is missing, its `name` is not the folder name, or its version is not semver;
- `index.js` hard-codes the version, or `package.json` has another version;
- `CHANGELOG.md` is missing, has no `## [Unreleased]`, or its newest version is not the manifest version (a newer manifest version needs a fragment);
- a fragment has text outside the Keep a Changelog sections, or no entries.

Changes that do not ship behaviour need no fragment: `CHANGELOG.md`, `changes/`, `README.md`, `CORE-NEEDS.md` and tests (`*.test.*`, `test/`, `tests/`, `__tests__/`). Skills and Studio code count: they change what the plugin does. Each problem names the plugin and the fix. `--since <ref>` checks against another commit.

## Pull requests

- One topic per pull request, with a description of what changed and how it was verified.
- `scripts/gates.sh` passes (with `--e2e` when the Studio changed).
- New behaviour has tests; new endpoints, tools, settings and error codes are documented.
- Link the backlog ids it addresses; the maintainer removes them from the todo list.
- Your first pull request carries the `Signed-CLA:` line ([below](#contributor-license-agreement)).

## Contributor License Agreement

Separe is dual-licensed: open source under the AGPL and the MIT License, and under commercial licenses from the author ([LICENSING.md](LICENSING.md)). That only works when the author may license every line of the code. So each contributor agrees once to the [Contributor License Agreement](CLA.md). You keep the copyright in your work.

**How to agree.** Put this line in the description of your first pull request, or post it there as a comment, with your name and GitHub username:

```text
Signed-CLA: I have read the Separe Individual Contributor License Agreement 1.0 (CLA.md) and I agree to it. Jane Doe (@janedoe)
```

- It covers that pull request and all your later contributions. You do not repeat it.
- **A pull request from someone who has not agreed is not merged.** The maintainer checks for the line before merging; there is no bot.
- If you contribute for a company, the company signs. Ask through `https://separe.dev/contact`.
- A new version of the agreement needs a new line, for contributions made after it.

**Maintainer:** before merging a pull request from a new contributor, check the `Signed-CLA:` line and that the name matches the commit author. Record the contributor, the date and the link to the pull request or comment in `internal/cla-signatures.md`. Do not merge code from an issue or a comment whose author has not agreed.

## Licenses in the repository

The map by directory is in [LICENSING.md](LICENSING.md#license-map): the server, the Studio and the first-party plugins are `AGPL-3.0-only`; the client side (`sdk/`, the `separe` and `create-separe` packages, client skills, `examples/next-site`, the two example plugins) is MIT.

- **No license headers by default.** The directory decides. Do not add headers to existing files.
- **Nothing in `src/` is MIT.** The engine (GROQ, schema validation, the type generator) is AGPL, and the `separe` package (MIT) holds no module of `src/`. The client CLI lives in `sdk/cli/`; a command that needs the engine asks `localServer()` or `localEngine()` in `sdk/cli/local-backend.ts`, which only the server CLI fills (`src/cli/local-server.ts`), or calls an HTTP route. `scripts/pack.mjs`, `test/packages.test.ts` and `test/cli-client.test.ts` fail when the client imports a module of `src/`.
- **`// SPDX-License-Identifier: MIT` in `plugins/` is a closed list:** the Next.js helpers of the SEO and Menus plugins (`plugins/seo/next.js`, `plugins/menus/next.js` and their `.d.ts` files), which import nothing from their plugin. Never add the line to another file of `src/` or `plugins/`: code a website needs belongs in `sdk/`, and the maintainer decides ([LICENSING.md](LICENSING.md#file-headers)).
- **Never import server code into `sdk/`** (an `import type` is erased and is fine), and never copy AGPL code (server, Studio, first-party plugins) into an MIT part. The server may import `sdk/`: `sdk/cli/` also holds the small helpers both sides use (the error class, the config and `.env` readers, the skills installer).
- **Third-party code:** copy only code whose license allows use under both the AGPL and the MIT License (MIT, BSD, Apache-2.0, ISC), keep its notice in a comment at the top of the file, and say so in the pull request. Never copy GPL, AGPL or unlicensed code.
- **New packages, plugins and skills:** a first-party plugin has `"license": "AGPL-3.0-only"` in `manifest.json` and `package.json`; a client skill has `license: MIT` in its front matter; an npm package has a `LICENSE` file that matches its `license` field (`scripts/pack.mjs` checks it).
- **Commercial code** will live only in a top-level `ee/` directory ([LICENSING.md](LICENSING.md#commercial-directories)). Do not create it without the maintainers' decision.

## Versioning policy

- **Semantic Versioning, pre-1.0 rules.** `0.<minor>.0` adds features or changes behaviour; `0.<minor>.<patch>` only fixes. A breaking change ships in a minor release, labelled `Breaking` and with upgrade notes; nothing is deprecated first ([Changelog](#changelog)).
- **Cadence.** A minor ships when the planned workstreams for it are merged and every gate is green. A patch ships as soon as a user-visible fix is on `main`.
- **One source of truth.** The version lives in `package.json` (mirrored to `admin/package.json` by the release script). Never bump it by hand in feature work.
- **Tags.** Annotated `v<version>` tags on `main`, pushed with `--follow-tags`. A tag is never moved after it has been pushed; fix forward with a patch release instead.
- **Changelog.** `CHANGELOG.md` and `docs/releases/` only change at release time; feature work writes fragments in `changes/`.

## Release process

Separe uses [Semantic Versioning](https://semver.org/). Before 1.0, minor versions add features and patch versions fix bugs. The version lives in one place, `package.json`: the server reads it at runtime (`src/version.ts`) for `/healthz` and the MCP `serverInfo`, and `scripts/release.mjs` copies it into the three npm packages (`packages/*/package.json`), which are always released together under that version.

1. **Merge** the release's branches into `main` and run `scripts/gates.sh --auto next-example` on that exact commit (the [Next.js example](#the-nextjs-example) spec is in every release); release only on exit code 0. The plan covers everything since the last passing `--auto` run on `main` (usually the batch's run, so a release right after it runs little more than its version bump) and runs what that needs: the e2e specs of the changed areas, the gates on Postgres when a store, the schema or SQL changed ([Tests and database engines](#tests-and-database-engines)), and `docker build .` when the `Dockerfile`, the Studio config or dependencies changed (start the image once by hand then: `/healthz`, `/admin/`). `--since v<previous>` plans for the whole release instead. A gate whose inputs did not change since it passed (on this or an earlier commit) is satisfied by that cached pass. The gates include the upgrade test from the previous release and the append-only check of the migrations ([What checks it](#what-checks-it)); `scripts/release.mjs` names the migrations added since the last tag. The whole e2e suite is not part of the release ([End-to-end tests](#end-to-end-tests)).
2. **Prepare** the release with the script (no dependencies). Preview first, then write:

   ```bash
   node scripts/release.mjs 0.2.0 --dry-run      # prints the new CHANGELOG section and docs/releases/0.2.0.md, writes nothing
   node scripts/release.mjs 0.2.0                # or: --date 2026-11-20
   ```

   It assembles every `changes/*.md` fragment (and anything already under `## [Unreleased]`) at two levels ([Changelog](#changelog)): the `Summary:` bullets become a new `## [0.2.0] - <date>` section of `CHANGELOG.md`, grouped as Breaking / Added / Changed / Removed / Fixed / Security and ending with a link to the detailed notes; the fragments' bodies become `docs/releases/0.2.0.md`, with the workstream headings and `WS-x` attributions removed and the links rebased, and a row in `docs/releases/README.md`. A fragment without a summary, with a summary bullet of another kind (such as `Deprecated:`), with a `Breaking:` bullet and no `### Upgrade notes` section, or with upgrade notes and no `## ` title when another fragment has upgrade notes too, stops the release with the fragment's name and the fix. It bumps `version` in `package.json`, `admin/package.json`, both lockfiles and `packages/*/package.json` (and pins the `separe` dependency of `@separecms/server` to the new version) and `SDK_VERSION` in `sdk/internal/version.js` (the SDK's `X-Separe-Client: separe-js/<version>`) and the release badge in `README.md`, then prints the commands to run. It never commits, tags or deletes anything.

   It also rewrites the [module and plugin indexes](docs/reference/module-and-plugin-indexes.md), `docs/releases/modules.json` and `docs/releases/plugins.json` (`scripts/modules-index.mjs`), with this release's entries for the modules its fragments name ([Module tags](#module-tags)) and every plugin's new version and changelog.

   It also releases each plugin with fragments in `plugins/<name>/changes/` ([Plugin changelogs](#plugin-changelogs)): a new section in `plugins/<name>/CHANGELOG.md`, the bumped version in its `manifest.json` (and `package.json`), and a `### Plugins` list in the Separe section (`SEO (seo) 1.0.0 → 1.1.0` with a link to the plugin's changelog), so the release notes name every plugin version that changed. The dry run prints each plugin's new section too.
3. **Review** the diff of `CHANGELOG.md` and `docs/releases/0.2.0.md`; edit wording by hand if needed, then run `node scripts/docs-updated.mjs`. Remove the released items from `internal/TODO.md`.
4. **Commit and tag** with the printed commands, which are, for 0.2.0:

   ```bash
   git add CHANGELOG.md docs/releases/0.2.0.md docs/releases/README.md package.json package-lock.json admin/package.json admin/package-lock.json packages/*/package.json plugins/seo/CHANGELOG.md plugins/seo/manifest.json …
   git rm changes/A-plugins.md … plugins/seo/changes/…   # the merged fragments, Separe's and the plugins' (README.md stays)
   git commit -m "chore(release): 0.2.0"
   git tag -a v0.2.0 -m "Separe 0.2.0"
   git push origin HEAD --follow-tags
   ```

5. **Pack** the npm packages from the tagged commit (after `npm run build:admin`, so `@separecms/server` contains the Studio):

   ```bash
   npm run build:admin
   node scripts/pack.mjs      # dist/separe-0.2.0.tgz, dist/separe-server-0.2.0.tgz, dist/create-separe-0.2.0.tgz
   ```

   `dist/` is not committed. Keep the tarballs: they are attached to the GitHub release (next step) and are what gets published to npm.

6. **Publish** the GitHub release from the changelog section, with the tarballs (API calls, no build). `--notes` prints the short section with absolute links, ending with the link to the detailed notes:

   ```bash
   gh release create v0.2.0 --title "Separe 0.2.0" --notes "$(node scripts/release.mjs --notes 0.2.0)"
   gh release upload v0.2.0 dist/separe-0.2.0.tgz dist/separe-server-0.2.0.tgz dist/create-separe-0.2.0.tgz
   ```

   Add `--prerelease` for tags with a suffix (`v0.3.0-rc.1`). No workflow builds a Docker image, so none is pushed to GHCR.

7. **Mirror the client skills** to [`separecms/separe-skills`](https://github.com/separecms/separe-skills), the repository behind `npx skills add separecms/separe-skills` and skills.sh. The main repository is the single source of truth: never edit the mirror by hand.

   ```bash
   node scripts/publish-skills.mjs --dry-run      # builds the tree, validates it, prints the diff against the mirror
   node scripts/publish-skills.mjs --push         # commits "Sync from separe v0.2.0", tags v0.2.0, pushes
   ```

   The tree holds the skills with `metadata.audience: client` (docs links rewritten to the docs of this version on GitHub, the `separe-version` range stamped), a generated `README.md`, the `LICENSE` and `skills.json`, and the plugin: `.claude-plugin/plugin.json` and `marketplace.json`, `.cursor-plugin/`, `.codex-plugin/`, `.mcp.json` and `commands/` (from `agent-plugin/commands`). `--push` uses your git credentials, refuses when this checkout has no `v<version>` tag or the mirror already has it, and never changes the repository's visibility. `--out <dir>` keeps the dry-run tree for review. See [Ecosystem](docs/getting-started/ecosystem.md).

8. **Sync the website** (maintainers). The website at `https://separe.dev` takes its docs, its changelog, the version it shows and `install.sh` with its `.sha256` from the release tag. Its repository has the command; the live site changes with its next deploy.

9. **Publish to npm.** A maintainer starts the workflow `.github/workflows/publish-npm.yml` for the pushed tag:

   ```bash
   gh workflow run publish-npm.yml -f tag=v0.2.0
   gh run watch                                        # follow it to the end
   ```

   - It builds the three packages from the tag and publishes them in dependency order: `separe`, `@separecms/server`, `create-separe`.
   - It uses npm trusted publishing: GitHub proves the workflow's identity to npm, so the repository holds no npm token and nobody types a one-time code. Each package on npmjs.com names this repository and `publish-npm.yml` as its trusted publisher (the package's Settings, once per package).
   - A version that is already on npm is skipped, so a run that stopped halfway can be started again. `-f dry_run=true` builds and checks without publishing.
   - npm reviews a new version before it shows it; a large package can stay "Validating" for a while.
   - Agents never run `npm publish` themselves.

   By hand, when the workflow cannot run: `npm publish ./dist/separe-0.2.0.tgz`, then `./dist/separe-server-0.2.0.tgz`, then `./dist/create-separe-0.2.0.tgz`, with the maintainer's npm account. Keep the `./`: npm reads a bare `dist/…` as a GitHub shorthand.

   To try packages that are not on npm yet, use the tarballs of step 5:

   ```bash
   node packages/create-separe/index.mjs ../my-cms                  # a new server, like npm create separe
   npm install /path/to/separe/dist/separe-<version>.tgz            # the client in a site, like npm install separe
   ```
