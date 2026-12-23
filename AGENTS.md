# AGENTS.md

Instructions for AI coding agents (and humans) working on this repository. Read this first; [CONTRIBUTING.md](CONTRIBUTING.md) has the long form.

## What this is

Separe is an **agentic-first** content platform and headless CMS for what a team publishes (websites and apps, from a blog to a multi-brand company or an agency's client sites) and what it keeps inside (a handbook, a wiki, internal documentation): Sanity-style content model, runtime JSON schemas, GROQ-lite, a React Studio, an MCP server and Next.js helpers. One Node process, SQLite or Postgres.

**Agentic-first is the product rule and the process rule.**

- Every feature has an agent path: MCP tools (with `title` and `annotations`), agent-readable descriptions, machine-readable errors with a `hint`, dry runs for risky writes, and permissions an admin can tune per agent. A feature that only works by clicking in the Studio is not done, unless the agent boundaries put it in the Studio: credentials, people and roles, secrets, AI agent governance and irreversible deletes are a person's, some changes always wait for a person's approval, and `src/auth/agent-boundaries.ts` is the one table of them ([Permissions › Agent boundaries](docs/reference/permissions.md#agent-boundaries)).
- The repository is built to be worked on by agents: this file, small modules, typed contracts, fast tests, docs that agents can read (`/llms.txt`, `docs/reference/`).

## Commands

```bash
npm install && npm --prefix admin install && npm --prefix plugins/seo install   # deps (server, Studio, the share card renderer)
npm run demo                                # demo project; prints logins and tokens
npm run dev                                 # server on :4400 (Studio at /admin/ needs a build or dev:admin)
npm run dev:admin                           # Studio dev server with HMR
npm run build:admin                         # Studio production build → admin/dist
npm test                                    # node --test test/*.test.ts (fast, no network, SQLite)
npm test -- test/<file>.test.ts             # one file or a glob; never `node --test` directly (it leaves data directories in the system temp folder)
npm run test:pg                             # the same suite on a throwaway Postgres 17 in Docker (SEPARE_TEST_DB=postgres)
npm run dev:pg                              # development on Postgres: the container separe-dev-pg, its URL in ~/.config/separe/dev.env (never in ./.env), then the server
npm run separe:pg -- <command>              # the CLI on that database (demo, doctor, …)
npm run typecheck                           # server + SDK
(cd admin && npx tsc -p tsconfig.app.json --noEmit)  # Studio types
node scripts/check-docs-links.mjs           # every relative link and anchor in the docs
node scripts/check-docs-manual.mjs          # the user manual (docs/manual/): its shape, and links to and from the technical pages
node scripts/check-docs-coverage.mjs        # every error code, env var, route, MCP tool, CLI command and Studio tool is documented
node scripts/env-reference.mjs              # rewrites the variable list of docs/reference/configuration.md from the ENV table (src/config.ts)
node scripts/docs-updated.mjs               # sets each docs page's `updated` front matter from git (--check: fail on stale dates)
node scripts/check-plugin-versions.mjs      # each plugin: one version (manifest.json), a CHANGELOG.md, a fragment for changes since the last tag
node scripts/check-next-example.mjs         # examples/next-site typechecks against this checkout's client (sdk/, plugins/)
node scripts/check-migrations.mjs           # released migration files unchanged (against the release tags), both engines with the same files
npm run separe -- <command>                 # the full CLI (separe-server) from the TypeScript sources
node scripts/pack.mjs                       # the npm packages → dist/separe-<v>.tgz, dist/separe-server-<v>.tgz, dist/create-separe-<v>.tgz (needs build:admin)
cd e2e && npm ci && npx playwright test     # Studio end-to-end (desktop; SEPARE_E2E_MOBILE=1 adds the paused 375 px project)
```

The gate for every change: **tests, both typechecks, Studio build, docs links, docs coverage, docs dates, Docker context, bench smoke, plugin versions, migrations, Next example** green; e2e green when the Studio changed. Run them with `scripts/gates.sh --auto` and act on its **exit code**, never on grepped output.

- **While you work:** run only your area's tests. Run `scripts/gates.sh --auto` once, before you open the pull request.
- **The plan:** `--auto` reads what changed and picks the e2e specs (from what each spec recorded it uses), whether the gates also run on Postgres (stores, the schema, SQL) and whether `docker build .` runs; it prints a reason for each. `scripts/gates.sh --auto --plan` only prints the plan; specs named after `--auto` are added, `--postgres` forces Postgres.
- **By hand:** `scripts/gates.sh [--postgres] [--e2e <spec> …]` still runs exactly what you name.
- **The cache:** a gate whose inputs did not change since it passed is satisfied by that pass (`ok   <gate> (cached)`); `SEPARE_GATES_CACHE=0` runs everything.

Details: [CONTRIBUTING § When to run the gates](CONTRIBUTING.md#end-to-end-tests) and [§ Tests and database engines](CONTRIBUTING.md#tests-and-database-engines).

## Repository map

The repositories, packages, plugins and agent surfaces around this one, and where to change what: [docs/getting-started/ecosystem.md](docs/getting-started/ecosystem.md).

| Path | What |
|---|---|
| `src/server/routes/<area>.ts` | HTTP routes, one register function per area; each route declares its facts (module, dry run, …) where it is registered |
| `src/content/service.ts` | The write pipeline (normalize → validate → integrity → history → webhooks). All writes go through it |
| `src/schema/` | Schema types, meta-validation, value validation, diff, typegen, page builder |
| `src/query/` | GROQ-lite lexer, Pratt parser, evaluator |
| `src/mcp/` | MCP server, tool registry (`registry.ts`), tools in `tools/*.ts` |
| `src/store/sqlite/`, `src/store/postgres/` | The stores (SQLite dialect), the Postgres adapter, and the schema: `migrations/000_baseline.sql` and the append-only `NNN_<topic>.sql` per engine; the runner is `src/store/migrations.ts` |
| `src/config.ts` | The one table of environment variables (`ENV`) and the typed reads (`env.*`) |
| `src/modules.ts`, `src/modules/` | The optional modules: names, texts and switches; one definition each (routes, tools, hooks, jobs; `workspace` has parts with a switch each) in the list of `src/modules/index.ts` ([CONTRIBUTING § Declaring a module](CONTRIBUTING.md#declaring-a-module)) |
| `src/lib/switches.ts` | The on/off switch of modules and plugins: one resolver, one stored shape (`{ name: boolean }`) at the instance, organization and project |
| `admin/` | Studio: Vite + React 19 + Tailwind v4 + shadcn/ui |
| `sdk/` | `separe` client, Next.js helpers, schema helpers (zero dependencies); `sdk/cli/` is the client CLI `separe` (TypeScript, MIT, no imports from `src/`) |
| `src/cli.ts`, `src/cli/`, `sdk/cli/` | The two CLIs: `separe-server` (everything; server-only commands in `src/cli/`) and `separe` (`sdk/cli/client.ts`: website and plugin commands, no server code); the command list is `sdk/cli/commands.ts` |
| `packages/` | npm manifests: `separe` (the client: SDK + client CLI), `server` (`@separecms/server`), `create-separe` |
| `scripts/pack.mjs` | Compiles the TypeScript and packs the three packages into `dist/` (never committed; publishing is a maintainers' step, CONTRIBUTING § Release process) |
| `examples/next-site/` | The Next.js example: the website of the demo project, kept in sync with `src/cli/seed.ts` ([CONTRIBUTING § The Next.js example](CONTRIBUTING.md#the-nextjs-example)) |
| `docs/` | User docs (also served in the Studio's Help). Index: `docs/README.md` |
| `internal/` | The maintainers' private notes: the todo list (`internal/TODO.md`), plans, research, security audit reports. A separate private repository checked out at this path and ignored by git here; a public checkout does not have it |
| `changes/` | Changelog fragments, assembled at release |
| `brand/` | Brand guide, mark geometry, palette and generated assets (`node brand/build.mjs`) |
| `skills/` | Agent skills for external agents (`skills/<name>/SKILL.md` plus `references/<topic>.md`, `metadata.audience` client or server; how to write one: CONTRIBUTING § Agent skills). Server skills are served over MCP and `/v1/skills`; client skills are installed with `separe agents skills` and mirrored to `separecms/separe-skills` (also a Claude Code, Cursor and Codex plugin, with `agent-plugin/commands`) by `scripts/publish-skills.mjs` (never edit the mirror) |

## Hard rules

0. **English only.** Code, comments, docs, skills, commit messages, changelog and Studio copy are in English. The only exceptions are sample content that demonstrates localization (non-English locales in the seed, examples and i18n tests) and language-specific feature data, such as the SEO analyser's per-language rules.
1. **Erasable TypeScript only** on the server (Node runs `.ts` directly): no `enum`, `namespace`, parameter properties; import with `.ts` extensions; `import type` for types.
2. **No new server dependencies** without a strong reason. Use `node:` built-ins and `fetch`. The SDK stays dependency-free, and the `separe` package never contains server code: nothing from `src/` (`scripts/pack.mjs` and `test/packages.test.ts` check it).
3. **All content writes through `ContentService`.** Never write to a store directly.
4. **Errors:** `SepareError(status, code, message, { details, hint })`. Stable `snake_case` codes, a `hint` whenever there is a next step. Document new codes.
5. **Security on every route:** resolve access with `h.access()`, check the permission with `h.need()`, respect dataset and type scopes (`allowedTypes`, `readTypes`), never expose private types to anonymous or write-only principals. Add a test for the denial case.
6. **Migrations are append-only.** A schema change is the next free `NNN_<topic>.sql` (three digits, above every released number), with the same name in `src/store/sqlite/migrations/` and `src/store/postgres/migrations/`. Never edit a released file, `000_baseline.sql` included, and never change `BASELINE_SCHEMA`; servers keep their data across upgrades now. `scripts/check-migrations.mjs` (a gate) fails on an edited released file, engines that differ or a bad number, and `test/upgrade.test.ts` upgrades a database of the latest release (the demo plus a synthetic row in every other table) and compares it with a fresh install. Both need the release tags (`git fetch --tags`). The baseline is the schema of 0.251.0; the files before it are in `squashed/0.251.0/` and are frozen too. Squashing is closed (`SQUASHES_ALLOWED` is `false`): the check and `scripts/squash-migrations.mjs` refuse a new squash ([CONTRIBUTING § Database migrations](CONTRIBUTING.md#database-migrations)). Run a schema change on Postgres (`scripts/gates.sh --postgres`), do not only read it. `analytics.db` and `firewall-shared.db` have their own append-only steps in `src/analytics/migrations/` and `src/firewall/migrations/` ([CONTRIBUTING § The side databases](CONTRIBUTING.md#the-side-databases)).
7. **Docs ship with the change:** update the guide and the reference page you affect, and the page of the user manual (`docs/manual/`) when a screen or a label it names changes ([CONTRIBUTING § The user manual](CONTRIBUTING.md#the-user-manual)); keep `scripts/check-docs-links.mjs` and `scripts/check-docs-coverage.mjs` green (the coverage check lists every undocumented error code, `SEPARE_*` variable, route, MCP tool, CLI command and Studio tool).
8. **Never commit** `data/`, `data.bak*/`, `.env*`, tokens or real customer data. Demo secrets live only in the seed.
9. **UI quality bar:** Studio work uses shadcn/ui components, is built for desktop (1280 px; phones are a later phase: no phone-specific layouts and no phone specs for now), works in light and dark, has empty, loading and error states, and is keyboard accessible.

10. **New optional areas are core modules.** A large area many instances do not need, or one with its own costs or risks (personal data, public endpoints, external services, AI spend), ships as a module (its name and texts in `src/modules.ts`, what it adds in `src/modules/<name>.ts`) with the three-level switch, hidden screens/tools/routes while off, and tests ([CONTRIBUTING § Optional modules](CONTRIBUTING.md#optional-modules)). Core content work, schema opt-ins and plugins are not modules.
11. **Licenses:** the server, the Studio and first-party plugins are `AGPL-3.0-only`, the client side is MIT ([LICENSING.md](LICENSING.md)). The copyright holder is Jan Horecny. Nothing in `src/` is MIT: the engine (GROQ, schema validation, typegen) ships only in `@separecms/server`, and the client CLI in `sdk/cli/` reaches it through `sdk/cli/local-backend.ts` or over HTTP, never by an import. Never add `SPDX-License-Identifier: MIT` to a file in `src/` or `plugins/` (it publishes server code under the MIT License; report the failing check to a maintainer instead), never copy AGPL code into an MIT part, and never copy third-party code without a compatible license ([CONTRIBUTING § Licenses in the repository](CONTRIBUTING.md#licenses-in-the-repository)).
12. **Environment variables live in one table.** Read them with `env.*` from `src/config.ts` (`ENV`: name, type, default, description); `process.env` appears nowhere else in `src/` (`test/config.test.ts`). A new variable needs a reason: the environment is for what the server needs before its database is readable (ports, paths, the database, secrets, process limits, facts of the host). A setting with a home in the Studio is stored with `app.admin.settings` or in organization or project settings and has no variable; a tunable nobody sets is a constant.

## Definition of done

- [ ] Behaviour covered by tests (including the permission-denied path for new routes and tools).
- [ ] MCP: the capability is reachable by an agent (tool or resource), described for agents, annotated (`readOnlyHint`, `destructiveHint`, `idempotentHint`), unless the agent boundaries put it in the Studio ([which actions get a tool](CONTRIBUTING.md#agent-tools-which-actions-get-a-tool)). Every new write route and MCP tool has its tier in `src/auth/agent-boundaries.ts` (`test/agent-boundaries.test.ts` fails without one).
- [ ] Docs: guide + reference updated, and the user manual page (`docs/manual/`) of every screen that changed; examples runnable against the seed; run `node scripts/docs-updated.mjs` before committing docs changes (it sets each page's `updated` front matter from git).
- [ ] Agent skills: a change to MCP tools or the CLI updates the affected skill in `skills/` (`test/skills.test.ts` fails on unknown tools, commands, flags and broken docs links).
- [ ] Demo: the feature shows in the Demo site with seed content (`src/cli/seed.ts`, `src/cli/seed/`), listed in [What the demo shows](docs/getting-started/demo/what-the-demo-shows.md) and checked by `test/demo-showcase.test.ts`; the Next.js example follows when the feature reaches the website. The use-case projects next to it (`src/cli/seed/use-cases/`, one per use case of separe.dev, checked by `test/demo-use-cases.test.ts`) get the feature too when it changes what that kind of site does.
- [ ] Changelog fragment in `changes/`.
- [ ] All gates green.

## Workflow

- **Issues:** bugs and ideas are GitHub issues. Maintainers also track work as `TES-<n>` backlog ids; use one in a commit when the issue names it.
- **Branches:** `main` is always releasable. Work on `ws/<letter>-<topic>` or `fix/<topic>` branches (or a git worktree per workstream); merge `main` into your branch before you finish and resolve conflicts by keeping both sides' intent.
- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/) with a scope, and the backlog id when there is one: `feat(schema): TES-170 repeater field`. Types: `feat fix docs refactor test perf chore`. Agents end commit messages with their `Co-Authored-By:` trailer.
- **Changelog:** never edit `CHANGELOG.md` or `docs/releases/` in feature work; add `changes/<topic>.md`: a `Summary:` block (one to three one-line bullets for the short `CHANGELOG.md`) and a compact Keep a Changelog body (Added / Changed / Fixed / Security) for the detailed notes ([CONTRIBUTING § Changelog](CONTRIBUTING.md#changelog)). A change to a plugin in `plugins/<name>/` adds `plugins/<name>/changes/<topic>.md` too; never bump a plugin version by hand ([CONTRIBUTING § Plugin changelogs](CONTRIBUTING.md#plugin-changelogs)).
- **Pull requests:** fill in the template; a first pull request carries the `Signed-CLA:` line ([CONTRIBUTING § Contributor License Agreement](CONTRIBUTING.md#contributor-license-agreement)).
- **Maintainers' notes:** `internal/` is a private repository of the maintainers (todo list, plans, research). A public checkout does not have it, and nothing in the product depends on it.

## Versioning and releases

[Semantic Versioning](https://semver.org/), version only in `package.json` (read at runtime by `src/version.ts`).

- **Before 1.0:** `0.<minor>.0` for features, `0.<minor>.<patch>` for fixes only. APIs and the schema format can change in a minor release. A change that breaks a working setup is a `Breaking:` summary bullet with a `### Upgrade notes` section in its fragment; nothing is deprecated first, and no alias keeps the old name ([CONTRIBUTING § Changelog](CONTRIBUTING.md#changelog)). The database rules always hold: migrations are append-only and keep data (hard rule 6).
- **Docs describe the current behaviour only:** no "previously", "no longer", "was renamed" or "(added in 0.x)" markers.
- **Releases are cut by the maintainers** with `scripts/release.mjs` after the gates pass on the exact commit ([CONTRIBUTING § Release process](CONTRIBUTING.md#release-process)). Never bump the version, tag or publish in a pull request.
- **Verification runs locally.** The only GitHub Actions workflow is `publish-npm.yml`, which a maintainer starts to publish a release's npm packages. Do not add or enable another unless a maintainer asks.

## Multi-agent workstreams

Larger work is split into workstreams, one agent each, in its own git worktree. A workstream agent:

- Stays inside its scope; a shared contract is agreed with the orchestrating agent, not changed by editing another workstream's area.
- Symlinks `node_modules` (root, `admin`, `e2e`, `plugins/seo`) from the main checkout instead of reinstalling.
- Runs `scripts/gates.sh --auto` before reporting, merges `main` last, and reports what changed, how it was verified (the plan it ran) and what is left.

## Browser testing

Never resize the browser window. Test responsive layouts in your own tab with an `<iframe>` of the target width (375 / 768 / 1280 px) or with `matchMedia`. Do not trigger `alert`/`confirm` dialogs.
