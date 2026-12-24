---
updated: 2026-12-22
---

# Architecture overview

This page explains how Separe is built, for operators who want to know what runs where and for contributors who change the code. In short:

- one Node process;
- two databases (SQLite, Postgres) behind one interface;
- a single write pipeline that every change goes through;
- an in-memory query engine with caches;
- events that drive live updates, webhooks and automations.

**On this page**

- [System overview](#system-overview)
- [Components](#components)
- [Request flow](#request-flow)
- [Write pipeline](#write-pipeline)
- [Read path](#read-path)
- [Events: live, webhooks, automations](#events-live-webhooks-automations)
- [Storage](#storage)
- [Agents](#agents)
- [Source layout](#source-layout)
- [Further reading](#further-reading)

## System overview

```mermaid
flowchart LR
  subgraph Clients
    ST[Studio<br/>React + shadcn/ui]
    WEB[Website<br/>Next.js + SDK]
    AG[AI agents<br/>MCP · OAuth 2.1]
    EXT[Forms and<br/>incoming webhooks]
  end
  subgraph Separe["Separe server (one Node 24 process)"]
    FW[Firewall<br/>rate limits · IP and geo rules]
    API[HTTP API<br/>/v1 · /p/:projectId]
    MCP[MCP server<br/>/mcp]
    LIVE[Live API<br/>Server-Sent Events]
    CDN[Asset CDN<br/>/images · /files]
    CS[Content service<br/>validate · normalize · integrity]
    Q[GROQ-lite<br/>in-memory mirror + caches]
    REL[Releases and<br/>scheduler]
    AUTO[Automations<br/>durable runs]
    OUT[Webhooks · email<br/>AI providers]
  end
  subgraph Storage
    DB[(SQLite or Postgres)]
    BL[(Media: disk or<br/>S3-compatible)]
  end
  ST & WEB & EXT --> FW
  AG --> FW
  FW --> API & MCP & LIVE & CDN
  API & MCP --> CS
  API & MCP --> Q
  REL --> CS
  AUTO --> CS
  CS -->|events| AUTO & LIVE & OUT
  CS --> DB
  API --> BL
  CDN --> BL
  AUTO --> OUT
  OUT -->|signed POST| WEB
```

## Components

Each component, with its code and its role:

- **HTTP layer** (`src/server/`, Hono): Routes for the instance API, the project API, the asset CDN, MCP and the Studio. One module per area in `src/server/routes/`.
- **Content service** (`src/content/`): Perspectives, queries, mutations, lifecycle actions, normalization, Markdown ↔ Portable Text. Every write goes through it.
- **Schema** (`src/schema/`): Schema format, meta-validation, document validation, diff and impact, digest and `llms.txt`, typegen, page builder.
- **Query engine** (`src/query/`): GROQ-lite lexer, Pratt parser and evaluator, with a cost budget per query.
- **Caches** (`src/cache/`, `src/store/read-cache.ts`): query result cache keyed by dataset view, CDN purge, and the read cache for settings, tokens and sessions.
- **Stores** (`src/store/`): The SQLite content store and the admin stores, numbered migrations, the storage migration tool. Postgres reuses the SQLite stores through an adapter (`postgres/`) that translates their SQL.
- **Releases** (`src/releases/`): content releases, versions, single-document schedules and the leased scheduler.
- **Live** (`src/live/`): The in-process change hub: Server-Sent Events, `Last-Event-ID` resume, MCP long poll.
- **Preview** (`src/preview/`): draft mode, preview URLs, content source maps and stega for visual editing.
- **Automations** (`src/automations/`): definitions, the step and trigger registry, validation, the durable run engine, triggers and steps.
- **Webhooks** (`src/webhooks/`): Transactional outbox, delivery worker, HMAC signatures, retries.
- **Forms** (`src/forms/`): Public form intake, spam protection, private submissions, Submissions, notifications and retention.
- **Media** (`src/media/`): Sniffing, ingest (metadata, LQIP, palette, EXIF), transforms with a disk cache, URL import, local or S3-compatible blobs.
- **Identity** (`src/identity/`, `src/auth/`): users, sessions, two-factor authentication, invitations, roles and permissions, the audit log.
- **Organizations** (`src/organizations/`): organizations, their members and roles, quotas and usage.
- **Firewall** (`src/firewall/`): Rate limits, IP and country rules, bot classification, shared block lists.
- **Analytics** (`src/analytics/`): Privacy-friendly request analytics, reports and alerts.
- **Localization** (`src/i18n/`): Locales, document translations, the dictionary, translation jobs and memory, localized routes and redirects.
- **Structure and taxonomies** (`src/structure/`, `src/taxonomy/`): The Studio desk structure, taxonomies. URL routing is part of `src/i18n/`.
- **Data ops** (`src/dataops/`): export and import (one `.tar.gz` archive for a project, a dataset or a selection of documents; the one import of an archive into a dataset, through the write pipeline, in `import.ts`), snapshots, backup targets (local, S3, SFTP and FTP run by rclone, rclone remotes, another Separe server; one registry in `src/dataops/targets/` for project and server backups), schedules, promotion between environments.
- **Plugins** (`src/plugins/`): Plugin loading and isolation: schema types, hooks, routes, MCP tools, field types, translation providers, Studio modules.
- **MCP** (`src/mcp/`): MCP server, tool registry, policies, resources and prompts.
- **Agents** (`src/agent/`): LLM providers, AI actions, agent credentials and approvals, OAuth for MCP clients, rate limits.
- **Email** (`src/email/`): The mailer (SMTP, Resend, Postmark, Amazon SES, Mailgun, SendGrid, Brevo), the server, organization and project transports, the email log, delivery events and templates.
- **Studio** (`admin/`): React + shadcn/ui single-page app, built to `admin/dist`.
- **SDK** (`sdk/`): zero-dependency client, image builder, Portable Text helpers, Next.js helpers (live, draft mode, visual editing).
- **Packages** (`packages/`, `scripts/pack.mjs`): The npm manifests of `separe` (the SDK and the client CLI), `@separecms/server` and `create-separe`. `scripts/pack.mjs` compiles the TypeScript and packs them into `dist/`.

### Dependencies and packages

- Runtime dependencies are only `hono`, `@hono/node-server` and `sharp`, plus the `separe` package for the SDK.
- The Postgres driver `pg` is not a dependency. Install it yourself for Postgres (the Docker image includes it). It is loaded only when `SEPARE_DATABASE_URL` is set.
- S3 uses `fetch` with SigV4 signing, so it needs no SDK.
- In a checkout, Node 24 runs the TypeScript sources directly. The published packages are the same code, compiled to JavaScript by `scripts/pack.mjs`.
  - `separe` has no dependencies and no server code.
  - `@separecms/server` keeps every path the server reads at runtime.

## Request flow

```mermaid
flowchart TD
  R[HTTP request] --> AN[Analytics timing]
  AN --> BL[Body size limit]
  BL --> FW1[Firewall, first pass<br/>IP, country, rate limits for anonymous requests]
  FW1 --> P[Principal<br/>Bearer token · session cookie · anonymous]
  P --> CSRF{Cookie auth and<br/>state-changing?}
  CSRF -- yes --> CT[Check X-CSRF-Token]
  CSRF -- no --> FW2
  CT --> FW2[Firewall, second pass<br/>limits per token or user]
  FW2 --> AR[Archived project guard<br/>writes → 409]
  AR --> CORS{Project API with<br/>a foreign Origin?}
  CORS -- yes --> CO[Project CORS list]
  CORS -- no --> RT
  CO --> RT[Route handler]
  RT --> ACC[resolveAccess: role or token → permissions,<br/>dataset and type scopes]
  ACC --> SVC[Service]
  RT --> ERR[Errors → envelope<br/>code · message · details · hint]
```

How requests are handled:

- Session cookies count only for requests from the Studio's own origin. Websites and other origins use bearer tokens.
- The principal step also rejects sign-in requests from foreign origins. With `SEPARE_ALLOWED_HOSTS`, it also rejects unknown `Host` names.
- Every response gets baseline security headers.
- MCP requests go through the same principal and permission checks.
- MCP tools are built per request from the credential's project, so their descriptions carry the live schema.

## Write pipeline

Every write goes through the same steps in `ContentService`, whether it comes from:

- the Studio, REST or MCP;
- an AI action, an automation or a release publish;
- the demo (`separe demo`).

```mermaid
flowchart LR
  A[Actions] -->|expand| MU[Mutations]
  MU --> L[Load working set<br/>from in-memory mirror]
  L --> AP[Apply patches in JS<br/>set · unset · insert · inc]
  AP --> N[Normalize<br/>_key, _type, Markdown → PT,<br/>refs, slugs, datetimes, locales]
  N --> V[Validate against schema<br/>drafts lenient, published strict]
  V --> I[Integrity<br/>references, translations,<br/>unique values via value index]
  I --> C[(Commit atomically<br/>documents + revisions<br/>+ outbox rows)]
  C --> E[Events → live hub, webhook outbox,<br/>automation triggers, cache invalidation]
```

Notes on the pipeline:

- **Actions** (`create`, `edit`, `publish`, `duplicate`, …) expand into mutations. They also use an internal `copy` that reads a document at execution time. Several actions in one request can therefore build on each other.
- **Stores never interpret patches.** They receive final documents and deletions (`PreparedWrite`).
- **Outbox rows are written in the same transaction** on SQLite and Postgres. This covers webhook deliveries and the automation trigger events. A delivery or a run never exists without its content change, and the other way round.
- **On Postgres, a commit's writes go out in one batch.** Log-like writes (audit, activity, last-used stamps) are write-behind, so the request does not wait for them.
- **`dryRun`** runs every step except the commit.
- **One write gate** (`src/content/gate.ts`). Every write asks it first, dry runs too: an archived project, a suspended organization or a frozen dataset refuses it. Every commit passes it again as the store's guard, with type locks and embargoes, so imports, uploads and jobs cannot skip it.
- **Optional modules are a list** (`src/modules/index.ts`). Each definition names what the module adds: routes, MCP tools, hooks, jobs, widgets, settings. The core loops over the list and registers no module by name.
- **Hook lists, not wrappers.** Modules attach to ordered, named lists: the store's commit guards, before-commit hooks and the hooks after loads, purges and dropped datasets (`src/store/hooks.ts`); the schema service's guards and save hooks; the deletion hooks of accounts, projects, datasets and organizations. The file of each list says in which order they run.

## Read path

```mermaid
flowchart LR
  Q[GROQ-lite query] --> RC{Query result cache<br/>view id + query + params}
  RC -- hit --> R
  RC -- miss --> P[Parse<br/>AST cache]
  P --> VW[Dataset view<br/>perspective × read scope]
  VW --> EV[Evaluate in memory<br/>_type, _id, equality and<br/>reference indexes, early stop]
  EV --> R[result + ms + cacheTags<br/>+ optional source map]
```

The dataset mirror:

- Each dataset is mirrored in memory and updated on every commit.
- It follows commits by other processes (the CLI, a second server). Every content commit adds a row to the transaction log. Once per event-loop turn, the server asks which datasets another process changed, and reloads those mirrors on their next read (`src/store/document-changes.ts`).
  - SQLite: `PRAGMA data_version`, then the new rows of the log.
  - Postgres: `NOTIFY separe_documents` from a trigger on the log. The server ignores its own connection's notifications.
- A commit checks, under the write lock, that the documents it writes and their draft or published counterparts still have the revisions it was built from. If another process changed one meanwhile, nothing is written and the write fails with `409 revision_mismatch`.
- Views are specific to the perspective (published, drafts or a release) and to the principal's read scope. A cached result can therefore only be served to a principal that would see the same data.
- Views and indexes are replaced when the dataset changes.

The read cache:

- Settings, tokens, sessions and memberships are cached until their table changes. Most reads therefore make no database round trip.
- A token's last-used time is not a change: stamping it drops only that token's cached rows.
- A session's activity time is not a change either: moving it drops only that session's cached row. A server process that finds a cached session past its deadline reads the row again before it refuses the session. Signing in, signing out, revoking a session and changes to the person or their roles still drop the cache at once, in every process.
- On SQLite, triggers and `PRAGMA data_version` detect the changes.
- On Postgres, a `NOTIFY` trigger detects them, including writes from another process.

Results:

- Every backend feeds the same evaluator, so SQLite and Postgres return identical results.
- Queries never run as SQL, on any backend. The database is read once per dataset to build the mirror (on the first query after a start).

## Events: live, webhooks, automations

```mermaid
flowchart LR
  C[Commit] --> HUB[Live hub<br/>ring buffer per dataset]
  HUB --> SSE[SSE subscribers<br/>filtered by perspective and scope]
  HUB --> LP[MCP long poll]
  C --> OB[(Webhook outbox)] --> WW[Delivery worker<br/>HMAC, retries]
  C --> TO[(Automation trigger events)] --> EN[Automation engine]
  SCH[Scheduler<br/>lease, catch-up on start] --> REL[Publish releases<br/>and schedules] --> C
  EN -->|steps| C
  EN --> X[HTTP, webhooks,<br/>email, AI]
```

**Live hub:** it carries ids and types, never document content. Each subscriber's filter decides what it is told, by perspective, private types and read scope.

**Automations:**

- Runs are durable: the state is saved after every step.
- Runs are leased to one process at a time and resume after a restart.
- Every step has an idempotency key.
- Writes made by automations carry their run and chain depth, which stops loops.

**Leases:** the release scheduler and the automation engine take a lease row before they act. A second process on the same database (a CLI command, or the old and new server overlapping during a restart) therefore never publishes a release or runs a step twice. This is a safety net, not a way to run several servers: see [Storage](#storage).

## Storage

```mermaid
flowchart TB
  H1[Separe server] --> SQ[(SQLite, WAL<br/>data/separe.db)]
  H1 -.or.-> PG[(Postgres<br/>via worker-thread bridge)]
  H1 --> B1[Media: data/blobs/…]
  H1 -.or.-> S3[(S3-compatible<br/>+ local read-through cache)]
```

| | SQLite | Postgres |
|---|---|---|
| Content and admin data | One SQLite file (WAL) | One schema per instance (`SEPARE_DATABASE_SCHEMA`, default `public`) |
| How the server talks to it | `node:sqlite`, in process | `pg` in a worker thread behind a synchronous bridge (`Atomics.wait`), with batched commits and write-behind |
| Server processes | One | One (see below) |
| History | Revisions, with 60-second coalescing of draft edits | Same as SQLite |
| Media | Local disk or S3-compatible | Local disk or S3-compatible |

- **One server process per database.** Each server keeps its own in-memory mirror of the content, query cache, live event hub and rate limiters.

  What *is* shared safely makes a CLI command, or a short overlap during a restart, safe:
  - the content mirror follows other processes' commits ([Read path](#read-path));
  - leases (releases, automations);
  - the admin read cache (SQLite `PRAGMA data_version`, Postgres `LISTEN`/`NOTIFY`), so a token revoked from the CLI stops working at once;
  - firewall state, with `SEPARE_FIREWALL_SHARED=sqlite`.
- **Interfaces:** the SQLite content store implements `ContentStore` (`src/store/types.ts`). On Postgres, the same SQLite store code runs over an adapter with the `node:sqlite` surface. Admin data (users, tokens, settings) lives in the same SQLite or Postgres database.
- **Migrations:** the schema is `000_baseline.sql` per engine, in `src/store/sqlite/migrations/` and `src/store/postgres/migrations/`. Changes are append-only numbered files next to it (`001_<topic>.sql`, the same name for both engines). The server applies them on start, each in its own transaction (`src/store/migrations.ts`).
  - A failing migration stops the start (`migration_failed`).
  - A database that records migrations the running version does not have is refused (`database_schema_unknown`).
  - Details: [CONTRIBUTING: database migrations](https://github.com/separecms/separe/blob/main/CONTRIBUTING.md#database-migrations).
- **Analytics** have an engine of their own (`src/analytics/engine.ts`): `analytics.db` in the data directory, or a Postgres schema over an asynchronous pool, never the worker of the content. The reports and merge rules are shared; an outage of that database does not touch the content ([Analytics](../self-hosting/analytics.md#keep-the-analytics-in-postgres)).
- **Moving data:** `separe instance move` copies an instance between backends ([Storage](../self-hosting/storage.md)).
- **Choosing a backend:** see [Storage](../self-hosting/storage.md) for sizing.

## Agents

```mermaid
flowchart LR
  C[MCP client] -->|POST /mcp, token| MCP[MCP server]
  C2[claude.ai connector] -->|OAuth 2.1 + PKCE| OA[OAuth endpoints] --> MCP
  MCP --> POL[Policy<br/>tool groups, ceilings,<br/>approvals]
  POL --> T[Tools from registry<br/>descriptions carry the schema digest]
  POL -.needs a person.-> RQ[Tasks<br/>in the Studio]
  T --> CS[Content service<br/>same write pipeline]
  T --> AU[Automations<br/>validate · dry run · save]
  S[Studio ✨ menu] --> AA[AI actions]
  T --> AA
  AA --> LLM[LLM provider<br/>Server admin › AI, with fallbacks]
  AA --> CS
```

**Agent credentials:** each one carries its permissions, dataset and type scopes, and a policy. The policy sets:

- which tool groups the agent may use;
- which calls need a person's approval, through the task queue;
- rate limits.

**Agent writes** are tagged in revisions and the activity log, and validated like every other write.

**AI action output** is constrained by a JSON Schema derived from the content model.

**Automations** are built over MCP the same way they are built in the Studio: as JSON with a published schema, static validation and dry runs.

See [AI agents](../guides/ai-agents.md) and [Automations](../guides/automations.md).

## Source layout

```text
src/
  cli.ts, main.ts, config.ts     CLI, server start, environment
  server/                        composition root (context.ts), Hono app (http.ts), routes/*.ts
  modules.ts, modules/           optional modules: names and switches, one definition each
  content/                       write pipeline, normalize, paths, markdown, archive
  schema/                        types, meta, validate, diff, digest, typegen, builtins, page builder
  query/                         lexer, parser, evaluator, indexes, cost budget
  cache/                         query result cache, HTTP caching, CDN purge
  store/                         types.ts, read-cache.ts, migrations.ts, sqlite/, postgres/, storage migration
  releases/                      releases, versions, scheduler
  live/                          change hub, subscriptions
  preview/                       draft mode, source maps, stega
  automations/                   definition/ (contract, registry, validation), engine, triggers, steps/, service, store
  webhooks/                      outbox and worker
  forms/                         intake, spam protection, submissions, retention
  media/                         storage (disk, S3), ingest, transforms, URL import
  identity/, auth/               users, sessions, 2FA, roles, permissions, audit
  organizations/                 organizations, members, quotas and usage
  firewall/, analytics/          request protection, privacy-friendly analytics
  i18n/, structure/, taxonomy/   localization, routing and desk structure, taxonomies
  dataops/                       export, import, snapshots, targets, schedules, promotion
  plugins/                       plugin loading and isolation
  mcp/                           server, registry, policy, resources, tools/*.ts
  agent/, ai/                    providers, AI actions, credentials, OAuth, rate limits, the assistant and custom agents
  comments/, discussions/, notes/, calendar/, feeds/, search/, dashboards/, profiles/, activity/
                                 one folder per further area
  setup/                         init, doctor, onboarding checklist, new projects, secrets
  skills/                        serves the agent skills (MCP resources, /v1/skills)
  cli/                           server CLI commands (separe-server); the client CLI is sdk/cli/
  email/                         mailer and templates
  lib/                           errors, ids, outbound fetch (SSRF guard), sync worker bridge
admin/                           Studio (Vite + React)
sdk/                             SDK entry points and the client CLI (the separe package)
packages/                        npm manifests: separe, server (@separecms/server), create-separe
scripts/pack.mjs                 compiles and packs the three packages into dist/
skills/                          agent skills: server (MCP, /v1/skills) and client (mirrored to separe-skills)
examples/next-site/              the Next.js example: the website of the demo project
test/                            node:test suites (run on SQLite; on Postgres with npm run test:pg)
e2e/                             Playwright specs for the Studio
```

## Further reading

- [Storage](../self-hosting/storage.md): choosing a backend, Postgres and S3 setup, sizing.
- [Performance and caching](../self-hosting/performance-and-caching.md): caches, benchmarks and measured numbers.
- [Security](../self-hosting/security.md): the threat model and the hardening defaults.
- [CONTRIBUTING.md](../../CONTRIBUTING.md): conventions for code changes.
