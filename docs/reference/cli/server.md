---
updated: 2026-12-31
---

# CLI: setting up and running a server

The commands that set up, check, upgrade and start a Separe server, and run it: the instance's address, modules and storage, projects, users, tokens, CORS origins, the firewall and embeds.

How to run the CLI, the options every command takes, the targets and the overview of every command are on the [CLI reference](../cli.md).

**On this page**

- [init](#init)
- [doctor](#doctor)
- [serve](#serve)
- [demo](#demo)
- [upgrade](#upgrade)
- [instance](#instance)
- [organizations](#organizations)
- [project](#project)
- [users](#users)
- [tokens](#tokens)
- [cors](#cors)
- [firewall](#firewall)
- [embeds](#embeds)
- [analytics](#separe-server-analytics)

## init

Sets up an instance: `.env`, secrets, the database, the first admin and project, and a starter schema. Guide: [Install and configure](../../self-hosting/install-and-configure.md#separe-init).

```bash
# Interactive: four questions
npx separe-server init
# The same, then the settings of each option, tested live
npx separe-server init --with postgres,s3
# Non-interactive
npx separe-server init --yes --admin-email you@example.com --project "Acme blog" --template blog
npx separe-server init --config setup.json --json
```

- It asks whether Separe runs on this computer or a server, the public URL, the first admin's email (or "later") and the starter schema.
- It writes `.env` (mode `0600`) with defaults and a generated `SEPARE_SECRET_KEY`. When the admin is created in the Studio, it adds a strong `SEPARE_SETUP_TOKEN`. It also adds `.gitignore` lines.
- An existing `.env` is never overwritten without `--force`.
- Email and the AI provider are not part of init: set them in **Server admin › Email** and **Server admin › AI**.

The next steps it prints:

```bash
npx separe-server serve    # start the server
npx separe agents          # connect your coding agents: the MCP server and the skills
```

### The starter schema

The starter schema (`--template`) goes into `separe.config.ts` in the server directory (`--dir`). When the nearest `package.json` is not `"type": "module"` (`npm init -y` writes `"commonjs"`), it goes into `separe.config.mts`, which Node loads as an ES module in any package.

- **`clean`** (default): `siteSettings`, a singleton with `siteName` and `seo`.
- **`blog`**: `siteSettings`, `post`, `page`, `author` and `category`. The project starts with the [Website dashboard](../../guides/dashboards.md#start-from-a-template).

With an admin and `--project`, init deploys it to the new project (schema owner `code`, with its Structure) and writes the project id and the server URL into the file. The next change deploys from that directory:

```bash
npx separe login           # or set SEPARE_TOKEN
npx separe deploy
```

init never replaces existing schema code (`separe.config.ts`, `.mts`, `.mjs` or `.js`), not even with `--force`. It writes none where the `separe` package does not resolve. The result then says why in `warnings` and `schema.skipped`.

### Flags

How init runs:

- **`--yes`**, **`-y`**: non-interactive, defaults plus flags.
- **`--config <file>`**: non-interactive, from a JSON file ([format](../../self-hosting/install-and-configure.md#config-file)). Flags override it.
- **`--dry-run`**: the plan: files, actions and `.env` with secrets hidden.
- **`--json`**: needs `--yes` or `--config`.
- **`--force`**: replace an existing `.env` and deployment files. Backups are kept. The existing `SEPARE_SECRET_KEY` and Compose `SEPARE_POSTGRES_PASSWORD` are kept too.
- **`--no-test`**: skip the live connection tests (database, S3).

The four questions:

- **`--server`**: a server. The default is this computer (development). A public `--public-url` implies it.
- **`--public-url <url>`**: the default for this computer is `http://localhost:<port>`.
- **`--admin-email`**, **`--admin-name`**, **`--admin-password`**, **`--admin-password-file`**: the first admin. Without a password, one is generated and printed once. Without `--admin-email`, the admin is created in the Studio with the setup token.
- **`--project <name>`**: the first project, created with the admin, with the starter schema deployed.
- **`--template <clean|blog>`**: the [starter schema](#the-starter-schema). Default `clean`.

Options:

- **`--with <list>`**: `postgres`, `s3`, and the deployment files `docker`, `caddy`, `nginx` and `systemd`.
- **`--database-url`**, **`--database-schema`**: Postgres. Implies `postgres`. With `docker` and no URL, Postgres runs in Docker Compose.
- **`--analytics`**: where the [analytics](../../self-hosting/analytics.md#keep-the-analytics-in-postgres) are stored. `sqlite` (default), `main` (the Postgres of the content), or `postgres` with the URL in `SEPARE_ANALYTICS_DATABASE_URL`.
- **`--s3-url <url>`**: `SEPARE_S3_URL`, such as `s3://KEY:SECRET@host/bucket?region=…&prefix=…&pathStyle=1`. Implies `s3`.
- **`--domain <host>`**: the host name for TLS in the Caddyfile and `nginx.conf`.

Places:

- **`--dir <path>`**: where `.env` goes. Default: the current directory.
- **`--data-dir <path>`**: the data directory. Default `./data`.
- **`--port <n>`**: the port. Default 4400, or the next free one.

### Exit codes

- `0`: done.
- `1`: an error, one of `init_invalid_config`, `init_env_exists`, `init_file_exists`, `init_check_failed` or `init_failed`. With `--json`, it is printed as `{ ok: false, error: { code, message, details, hint } }`.
- `130`: cancelled.

![separe-server init --yes --dry-run on a terminal: the six-line mark and "Set up a new instance", then the files it would write, the admin and project it would create, the .env with secrets hidden and the next steps](../../images/cli-init.webp)

## doctor

Checks the instance without starting it. The database is opened read-only, and nothing is created or migrated. Each check prints ✓, !, ✖ or – with a one-line fix: [Doctor checks](../../self-hosting/install-and-configure.md#doctor-checks).

```bash
npx separe-server doctor
npx separe-server doctor --json --offline
npx separe-server doctor --send-test you@example.com
npx separe-server doctor --only database,migrations --strict
npx separe-server doctor --only memory
```

The `memory` check says how much heap the datasets need and which `NODE_OPTIONS=--max-old-space-size=<MB>` to set ([Heap size and large datasets](../../self-hosting/performance-and-caching.md#heap-size-and-large-datasets)). The CLI compares with the `NODE_OPTIONS` of the environment and `.env`; the server compares with its own limit.

- **`--offline`**: no outbound calls (SMTP, API keys, public URL, time server, S3 round trip).
- **`--send-test <email>`**: also send a real test email.
- **`--only <id,id>`**: run only these checks. `separe doctor --help` lists the ids.
- **`--strict`**: exit `1` on warnings too.
- **`--url <server>`**: check the way to that running server instead ([Remote checks](#remote-checks)).
- **`--json`**:

  ```text
  { ok, version, where, generatedAt, summary,
    checks: [{ id, title, status, message, hint?, details?, ms? }] }
  ```

Exit codes: `1` when a check fails (or warns, with `--strict`), `2` for bad flags.

The same checks run in the server: [`GET /v1/instance/doctor`](../http-api/operations.md#caching-and-metrics), MCP `get_instance_status { part: "health" }` (without outbound calls) and Server admin › Health.

### Remote checks

`separe doctor` in the `separe` package, and `separe doctor --url <server>` where the server is installed, check the way from this machine to a running server. They use only HTTP and read no data directory.

```bash
# In a website: SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_TOKEN or separe.config.ts
npx separe doctor
npx separe doctor --url https://cms.example.com --project 7cr5wa0e --json
# The same from a server install
npx separe-server doctor --url https://cms.example.com --project 7cr5wa0e
```

The checks, in order. A later one is skipped when an earlier one has nothing to work with.

1. **Site config**: `separe.config.*` in this directory (or `--config`) loads.
2. **Server**: `GET /healthz` answers `ok`. Prints the server's version, mode and database.
3. **Versions**: the `separe` package and the server are the same minor version.
4. **Project**: the project exists and the token may read it (`GET /v1/projects/:id/schema`).
5. **Query**: `count(*)` on the dataset with the published perspective, as a website would.
6. **Project host**: when the server has a base domain, the same query through the [project host](../../self-hosting/project-hosts.md). A failure is a warning.

The `--json` report has the shape of the server's own report, `area` included: Site config and Project are `configuration`, Server and Project host `network`, Versions `version` and Query `database`.

Flags:

- **`--url`**, **`--project`**, **`--token`**: the server ([target order](../cli.md#target-order)).
- **`--dataset <name>`**: the dataset to query. Default `SEPARE_DATASET`, else `production`.
- **`--config <file>`**: the `separe.config.*` to read. Default: found in this directory.
- **`--strict`**: exit `1` on warnings too.
- **`--json`**: `{ ok, version, url?, project?, summary, checks: [{ id, title, status, message, hint? }] }`.

Exit codes: `1` when a check fails (or warns, with `--strict`), `2` for bad flags.

![separe-server doctor on a terminal: the two-line mark and "doctor" with the version, then one line per check with a green tick, an amber warning with its fix, or a muted dash, and the summary](../../images/cli-doctor.webp)

## serve

Starts the server (SQLite or Postgres, many projects and users). The Studio is at `<address>/admin/`, the API at `/v1` and MCP at `/mcp`. It stops on `SIGINT` (Ctrl+C) and `SIGTERM`.

```bash
npx separe-server serve
SEPARE_PORT=8080 SEPARE_DATA_DIR=/var/lib/separe npx separe-server serve
```

- It reads a `.env` in the current directory first, and prints its path.
- On a fresh instance without `SEPARE_SETUP_TOKEN`, it prints a generated one-time setup token. A token from `SEPARE_SETUP_TOKEN` is never printed. A weak one stops the start with `setup_token_weak` when the public URL is not local ([The setup token](../../self-hosting/install-and-configure.md#the-setup-token)).
- When the port is taken, it stops with one line and the fix:

  ```text
  ✖ Separe cannot start: port 4400 is already in use
    Next: Another server (maybe Separe itself) listens there. Stop it, or start this one on another port …
  ```

Guides: [Run Separe locally](../../self-hosting/local.md), [Server providers](../../self-hosting/providers/README.md).

## demo

Creates the Demo site project on this server: schema, content, images, a team, tokens and settings for every feature. Next to it, in the same organization, it creates one project per use case (a company website, a magazine, product docs, a team wiki, an agent knowledge base, a careers site, shop content and real estate). What it creates, with every login: [The demo project](../../getting-started/demo.md).

```bash
# In a checkout: npm run demo
npx separe-server demo
# Real photos and videos instead of the drawn pictures
npx separe-server demo --photos
# The demo next to real projects, in a new organization
npx separe-server demo --organization "Demo"
# Bring that Demo site to the current demo content (dry run first)
npx separe-server demo --organization "Demo" --refresh --dry-run
# The demo's Next.js website
npx separe demo website
```

- **`--photos`**: real photos and videos from Pexels instead of the pictures the demo draws ([Demo media](#demo-media)).
- **`--organization <name>`**: put the Demo site in a new organization of this name, on an instance that already has an admin and real projects. See [A demo next to real projects](#a-demo-next-to-real-projects).
- **`--refresh`** (with `--organization`): bring the Demo site of that organization to the current demo content instead of creating it. See [Refresh the demo](#refresh-the-demo).
- **`--dry-run`** (with `--refresh`): print what the refresh would change. Nothing is changed.
- **`--json`**: print the result as JSON ([below](#demo-json)). No progress lines and no summary.

**Run it again** on the same data directory and it keeps the demo projects that are there, as they are, and creates the missing ones, such as a use case you deleted. The output names what it kept and how to start over. A project of your own that has the name of a demo project is never taken for one.

On a terminal, each long step shows a spinner and then its result (`✓ Seeded the Demo site`, `✓ Made 196 WebP image sizes`). Then the summary, in four sections: **Sign in**, **Demo content**, **Website** and **Tokens**.

```text
✓ Seeded project "Demo site" (7cr5wa0e) on SQLite.

Sign in
  Studio:         http://localhost:4400/admin/
  Admin:          demo@example.com / demo
  Team:           password "demo": mira@example.com (editor), …
  …

Demo content
  Analytics:      2,688,404 synthetic requests over six months, …
  …
  Images:         196 WebP sizes made in 1.0 s; the server makes the AVIF sizes
                  of 34 images after it starts

Website
  Sites:          main (localhost:3000), blog (blog.localhost:3000) · languages
                  en, de (/de)
  Example:        the Next.js example on localhost:3000, which Preview shows: …
                  npx separe demo website --url http://localhost:4400 --project 7cr5wa0e

Tokens
  Agent:          tsk_…
                  Demo agent, drafts only: reads, writes drafts, uploads assets;
                  no publishing or schema changes; …
  Read:           tsk_…
                  for Next.js draft mode
  …
  MCP server:     tsm_…
                  opens only the MCP server "Website assistant" (published
                  content): http://localhost:4400/mcp/website-assistant-…
  Schema agent:   a token that also changes the schema, as the AI coding agents
                  quickstart needs; prints its MCP command; --role admin for
                  settings
                  separe-server tokens create --project 7cr5wa0e --role developer
  Claude Code:    connect it with the Demo agent token (drafts only):
                  claude mcp add --transport http separe http://localhost:4400/mcp --header "Authorization: Bearer tsk_…"
```

- The instance admin `demo@example.com` is created only when the instance has no admin yet.
- The Demo agent writes drafts only. For schema changes, as in the [AI coding agents quickstart](../../getting-started/ai-coding-agents.md), create a developer token with the printed **Schema agent** command ([Change the schema with an agent](../../getting-started/demo.md#change-the-schema-with-an-agent)).
- The password `demo` is for local demos only. Change it before the server is reachable from the internet.
- On an instance where nobody chose the modules yet, the demo turns on every optional module.
- The **Website** line is the command that sets up and starts the demo's website, which Preview shows ([demo website](#demo-website)).

To start over, see [Reset and reseed](../../self-hosting/local.md#reset-and-reseed).

<a id="demo-json"></a>With `--json`, the command prints one JSON document:

```json
{
  "project": { "id": "7cr5wa0e", "name": "Demo site" },
  "database": "sqlite",
  "organization": null,
  "admin": { "email": "demo@example.com", "password": "demo" },
  "organizations": { "demo": { "id": "org_…" }, "acme": { "id": "org_…", "projectId": "hyz813ui", "admin": { "email": "acme@example.com", "password": "demo" } } },
  "useCases": [{ "key": "company", "name": "Company website", "projectId": "p4w0c2ld", "private": false }, …],
  "tokens": { "agent": "tsk_…", "read": "tsk_…", "browser": "tsk_…", "forms": "tsk_…", "export": "tsk_…" },
  "urls": { "studio": "http://localhost:4400/admin/", "api": "http://localhost:4400/p/7cr5wa0e/v1" },
  "images": { "webp": 196, "avifPending": 34, "seconds": 1.6 },
  "earlier": [],
  "kept": []
}
```

- **`admin`**: the login when this run created the instance admin, else `null`.
- **`organization`**: `{ "name" }` with `--organization`, else `null`.
- **`project`**: the Demo site, made by this run or kept.
- **`tokens`**: `null` with `--organization`, which creates none, and when the Demo site was there already: a token is shown only when it is made.
- **`useCases`**: the use-case projects this run made, in the order the organization lists them. `private` is true for the team wiki and the agent knowledge base.
- **`earlier`**: when this run made a Demo site, the ids of other projects with that name. They are left as they are.
- **`kept`**: the demo projects that were there and stay as they are, as `{ key, projectId, name }`. `key` is `demo-site` or the key of a use case.
- With `--refresh`, `--json` prints the refresh report: what each dataset added, reset and kept.

### demo website

Sets up the demo's website, the Next.js example, next to a server and starts it. Preview and Presentation in the Studio show it at `http://localhost:3000`. Run it where the server is installed: it creates the website's tokens as the instance admin.

```bash
# Where the server is installed: this machine's data, as the instance admin
npx separe-server demo website --project 7cr5wa0e
# Into another folder; write the files only
npx separe-server demo website site --project 7cr5wa0e --no-install
# What it would do
npx separe-server demo website --project 7cr5wa0e --dry-run
```

The steps:

1. **Checks the project.** It reads the server's version (`/healthz`) and the project's schema. A project without the demo's content model stops with `example_not_demo`.
2. **Gets the example.** It downloads the source archive of the server's release tag (`v<version>`) from `github.com/separecms/separe` and extracts only `examples/next-site` and the Blocks kit files it imports. The default folder is `./separe-demo-website`.
3. **Pins the client.** `separe` in `package.json` becomes the server's exact version.
4. **Creates three tokens** in the project, with the same permissions as the demo's:
   - `SEPARE_READ_TOKEN` (*Next.js read token*): `content:read`.
   - `SEPARE_BROWSER_TOKEN` (*Live preview (browser)*): `content:read`.
   - `SEPARE_FORMS_TOKEN` (*Website forms (write-only)*): `content:create`, writes only the project's form types, reads nothing.
5. **Allows the origin.** It adds `http://localhost:3000` to the project's CORS origins when it is missing.
6. **Writes `.env.local`** with mode 600: `SEPARE_URL`, `SEPARE_PROJECT_ID`, `SEPARE_DATASET`, the three tokens, `SEPARE_PREVIEW_SECRET` (the project's preview secret) and `SEPARE_WEBHOOK_SECRET`. Tokens are never printed.
7. **Starts it:** `npm install`, then `npm run dev`.

Creating tokens and reading the preview secret need the server's own data. Tokens are Studio only for every token and agent ([Agent boundaries](../permissions.md#agent-boundaries)), so the command creates them only here:

- local mode: without `--url`, where the server is installed, it acts as the instance admin;
- with `--url` and no token, this machine's data, when the server package is installed here, its data directory holds the project and its public URL is the `--url` server.

Over HTTP with a token (`--url` with `--token`, `SEPARE_TOKEN` or the `api` block of `separe.config.ts`), the command stops with `studio_only` before it downloads anything. Run it where the server is installed, or create the read, browser and forms tokens in the Studio (**Settings › API › Tokens**) and write `.env.local` by hand. A browser login (`separe login`) is never an admin either: without one of these, the command stops with `example_needs_admin`.

The flags:

- **`[dir]`**: the folder to create. Default `separe-demo-website`.
- **`--url`, `--project`, `--token`, `--config`**: the server, as for every command ([Target order](../cli.md#target-order)).
- **`--dataset <name>`**: the dataset the website reads. Default: the project's default dataset.
- **`--force`**: write into a folder that is not empty. Files of the example are replaced; other files stay.
- **`--no-install`**: write the files only. No `npm install` and no `npm run dev`; the command prints how to start it.
- **`--dry-run`**: print the plan. Nothing is downloaded, created or written.
- **`--json`**: the plan or the result as JSON on standard output; npm's output goes to standard error.

Advanced flags, for maintainers and offline work:

- **`--ref <tag>`**: download this tag (or branch) of the repository instead of the server's release.
- **`--from <folder>`**: copy the example from a local checkout's `examples/next-site` instead of downloading it.

**A remote Studio on https.** Preview runs in the browser, so a Studio on another computer shows the website on your `localhost:3000`. The command checks the sites' preview URLs and says when one is not `http://localhost:3000`. A Studio on `https://` loads the website in a cross-site frame, where the browser can block the draft-mode cookie of an http site ([Visual editing: troubleshooting](../../guides/visual-editing.md#troubleshooting)).

The extraction is safe for an archive from anywhere: no path outside the folder, no symlinks or hard links, at most 2,000 files, 16 MB per file and 64 MB in all.

Errors (exit code `1`, with a `Next:` line; `--json` prints `{ "error": { "code", "message", "hint" } }`):

- **`example_not_demo`**: the project does not have the demo's content model. Run it for the Demo site (`separe-server demo` creates it).
- **`example_needs_admin`**: the credential cannot create tokens. Pass an admin token, or run it where the server is installed.
- **`example_dir_not_empty`**: the folder has files. Pick another folder, or pass `--force`.
- **`example_download_failed`**: GitHub did not answer with the archive (an unknown tag, or no network). Check `--ref`, or use `--from`.
- **`example_not_found`**: the archive or folder has no `examples/next-site`.
- **`example_install_failed`**: `npm install` failed. The example and its `.env.local` stay; fix the problem and run `npm install` there.
- **`archive_invalid`**: the download is not a valid `.tar.gz`.
- **`archive_unsafe`**: the archive has a path outside the folder, or a link.
- **`archive_too_large`**: the archive is over a size limit.

### A demo next to real projects

```bash
npx separe-server demo --organization "Demo"
```

Use it on a server people can reach, to have the demo content for tests beside your own projects.

- The Demo site and the use-case projects are created in a **new organization** with that name, owned by the instance's first admin. An organization with the same slug stops the command before anything is created (`409 conflict`). Its `Next:` line names `--refresh`.
- **Nothing outside that organization changes.** The demo turns on no instance modules, writes no instance instruction, and creates no second organization (Acme Agency) and no connection of the admin's own.
- **Accounts that exist are never changed.** The demo people (`mira@example.com` and the others) are created only when no account has their email, with a random password: they cannot sign in. People you add to the organization or the project later stay as they are.
- **The demo is quiet.** It writes content the way people do, which would notify them. While it runs, no email is handed to a real provider (the email log shows each one as `suppressed`), and the accounts that existed before get no notifications of the demo project, in the Inbox or in a digest. Later emails to the demo people are never sent either: their addresses are in `example.com` ([Suppressions](../../self-hosting/email.md#suppressions)).
- **No token is printed.** Create the tokens you need in **Settings › API › Tokens**.
- **Modules:** the demo fills only the areas whose module is on. Turn on the modules you want to see (**Server admin › Modules**, or [`separe instance on`](#instance)) first; an area whose module is off (notes, comments, discussions, automations) is left out.

### Refresh the demo

After an upgrade the demo may have new content. Bring the organization's Demo site and its use-case projects to it:

```bash
npx separe-server demo --organization "Demo" --refresh --dry-run
npx separe-server demo --organization "Demo" --refresh
```

The dry run prints the same report as the refresh and changes nothing:

```text
Dry run: the refresh would bring the Demo site "Demo site" (7cr5wa0e) of the organization "Demo" to the current demo content. Nothing was changed.
  Schema:     unchanged; types added by hand stay: handNote
  production: 2 documents added, 3 reset to the seed, 0 removed (drafts the seed does not have), 412 unchanged (files included)
              1 document made by hand and 45 form submissions stay; 0 files added, 38 files the site has stay as they are
  Accounts:   none created; every existing account, member and role stays as it is
  Brand:      would set the Demo site's mark; brand images and names set by hand stay as they are
  Pins:       would pin translations to your sidebar

  The use-case projects of the organization:
  Company website (p4w0c2ld): schema unchanged; 0 documents added, 0 reset to the seed, 0 removed; 0 made by hand and 7 form submissions stay; pins: your sidebar has the demo's, yours stay as they are
  …
  Real estate: missing, would be created as the seed makes it
```

The refresh finds the organization by the slug of its name, and its Demo site: the project named "Demo site", or the organization's only project.

The use-case projects are found by their names (**Company website**, **Team wiki** and the others). Each gets the same treatment as the Demo site: its documents, files and schema from the demo, with its own snapshot first. A use-case project the organization does not have, for example after it was renamed or deleted, or on a demo created by an older version, is created as the first run creates it.

**Accounts and members are never changed.** No account, membership, role or invitation is changed, overwritten, removed or reset. That holds for the demo people, for people added by hand and for their roles, also when you renamed a demo person or changed a role. Only a demo person with no account on the instance is created, as the first run does: with a random password, so they cannot sign in.

**Content edited by hand:**

- A document the demo has is reset to the demo's version, with its draft. Edits made to it by hand are replaced, and one deleted by hand comes back.
- A document the demo does not have stays, and so do form submissions.
- A file the site has stays as it is. A file the demo adds is put in the folder of the same path, or at the top level.
- The schema gets the demo's types, and keeps the types added by hand.
- The [brand](../../guides/branding.md) of the Demo site and of its organization (logos, dark logos, marks, the brand name) gets the demo's images where one is missing. One set or changed by hand stays.
- The [dashboards](../../guides/dashboards.md): each project's dashboard is deployed again from the demo's code (the report's `Dashboard:` line). A project dashboard someone arranged in the Studio stays. The organization's home gets the demo's dashboard while it has no [Intro](../../guides/dashboards.md#intro); a home with one stays as it is.
- The [pins](../../guides/studio.md#pins): the tools the demo pins to your sidebar in each project are pinned again where you lack them (the report's `Pins:` line). Your own pins, and the label and place of every pin, stay as they are. Nothing is pinned past the limit of 7.
- The organization's [backup policy](../../guides/organization-backups.md): the demo's is set while the organization has none (the report's `Backups:` line). One that exists, on or off, stays as it is.

Before it writes, the refresh takes a snapshot of the project (**Settings › Data › Backups** restores it). Like the first run it is quiet: no emails, no notifications. Values that depend on the day (publish dates, embargoes) differ between runs, so a second refresh resets the few documents that have them.

### Demo media

Real photos and videos for the Demo site, from [Pexels](https://www.pexels.com/license/). What the demo does with them: [Real photos and videos](../../getting-started/demo.md#real-photos-and-videos).

```bash
npx separe-server demo --photos
```

- `--photos` downloads the files into the cache `~/.cache/separe/demo-media` (about 77 MB) before the demo is created. Without it the command never downloads anything.
- Every run uses the cache when it is there. Without it, the demo draws its pictures.
- The fetch reads the manifest `src/cli/seed/demo-media.json`, downloads each file and checks its size and SHA-256.
- It is safe to run again: files that match are kept, and a broken download continues where it stopped.
- When a file fails, the demo goes on with the files that are there.
- The files never go into a repository. Only the manifest is in git.

## upgrade

Upgrades an npm install of `@separecms/server`, with a database backup first. Guide: [Upgrading](../../self-hosting/deployment.md#upgrading).

```bash
# The plan; changes nothing
npx separe-server upgrade --dry-run
# The latest version, then systemctl restart separe
npx separe-server upgrade --yes --restart separe
# One version; machine-readable
npx separe-server upgrade --to 0.31.0 --json
# A local build (scripts/pack.mjs)
npx separe-server upgrade --to ./separe-server-0.31.0.tgz
# Then --rollback --yes, with the server stopped
npx separe-server upgrade --rollback --dry-run
```

What it does:

1. Prints the changelog span, with its highlights and **Security** entries.
2. Backs up the databases as a [server backup](../../self-hosting/server-backups.md) archive (**Before upgrade**), and stops when that fails. When the archive fails, it copies them into `<SEPARE_DATA_DIR>/upgrades/<time>-<from>-to-<to>/`.
3. Runs `npm install --save-exact`.
4. Verifies that the new version loads, and says what its next start does with the database ([what the line says](../../self-hosting/deployment.md#what-the-migrations-line-says)), as [`database status`](data.md#schema-migrations) does.
5. Records what `--rollback` needs in `<SEPARE_DATA_DIR>/upgrades/last.json`.

It restarts the server only with `--restart <unit>`. In a Docker image or a git checkout, it changes nothing and prints the steps of the deployment guide instead.

In the container of an [install script](../../self-hosting/install-script.md#upgrade) install, it prints the command to run on the host: `sudo separe-server upgrade --version v<version>` on a server with the [host command](../../self-hosting/install-script.md#the-host-command), else the script's `curl` line. `--rollback` there answers `upgrade_not_npm` with the host's `sudo separe-server upgrade --rollback`.

On such a server, `separe-server` on the host is the host command: `sudo separe-server upgrade` runs the install script, and every other command runs in the container ([The host command](../../self-hosting/install-script.md#the-host-command)).

Flags:

- **`--to <version>`**: the version to install. Default: the latest from the [update check](../../self-hosting/deployment.md#learning-about-new-releases).
- **`--dry-run`**: show the plan and change nothing.
- **`--yes`**, **`-y`**: do it without asking. Required when stdin is not a terminal, and with `--json`.
- **`--rollback`**: undo the last upgrade. Destructive: it puts the pre-upgrade database back and reinstalls the previous version. `--to` gives a tarball or version for it.
  - Every change since the upgrade is lost. The replaced database is kept next to the backup.
  - It refuses while a server answers on `SEPARE_PORT`.
  - A server backup archive is restored with the server's own restore (Postgres too). The files it replaces are kept in `<data>/pre-restore-<time>/`.
  - For a plain Postgres dump, it prints the `pg_restore` command instead of restoring.
- **`--restart <unit>`**: afterwards run `systemctl restart <unit>`.
- **`--json`**: `{ ok, dryRun, upgraded, rolledBack?, plan, result? }`. `plan.database.state` is `current`, `pending`, `unknown` (the new version refuses the database), `empty`, or `null` when it is not known yet.

Advanced flags:

- **`--to <file.tgz>`**: a local `separe-server-<version>.tgz`. A `separe-<version>.tgz` next to it is installed with it. The changelog and the migrations come from the tarball.
- **`--dir <path>`**: the directory with `package.json` and `node_modules/@separecms/server`. Default: where the running `@separecms/server` is installed.
- **`--passphrase-file <file>`**: `--rollback` of an encrypted archive whose stored passphrase cannot be read (or `SEPARE_BACKUP_PASSPHRASE`).

Exit codes:

- `0`: done, a dry run, or already up to date.
- `1`: an error.
- `1` also when it was not confirmed: nothing changed ([Confirmations](../cli.md#confirmations)).
- `2`: a Docker, git or unknown install. The steps were printed and nothing changed.

Error codes:

- `update_source_unavailable`: no `--to` and no update source.
- `invalid_version`, `upgrade_bad_tarball`.
- `upgrade_not_newer`: a downgrade. Use `--rollback`.
- `upgrade_no_install`: no `package.json` in `--dir`.
- `confirmation_required`.
- `upgrade_backup_failed`: nothing was changed.
- `upgrade_install_failed`, `upgrade_verify_failed`.
- `upgrade_no_rollback`, `upgrade_backup_missing`.
- `passphrase_required`: `--rollback` of an encrypted archive whose passphrase cannot be read. Pass `--passphrase-file` or set `SEPARE_BACKUP_PASSPHRASE`.
- `upgrade_not_npm`, `server_running`.

## updater

The optional [updater](../../self-hosting/updater.md) of a Docker install: the service that updates the server when an instance admin asks in **Server admin › Updates**, or an agent with a person's approval. Its Compose service runs `separe-server updater serve`. You read it with `status`.

```bash
# On the server (the host command runs it in the server's container)
sudo separe-server updater status
sudo separe-server updater status --json
```

- **`updater status`**: asks the updater on its socket for its version, the running or last update and the history. `--json` prints the answer. It needs `SEPARE_UPDATER_SECRET` and the server's user, which owns the socket: run it in the server's container, as the host command does, not in the updater's.
- **`updater serve`**: runs the updater. Its Compose service does this, as root with the Docker socket. You do not run it yourself.

Flags:

- **`--socket <path>`**: the Unix socket. Default: `SEPARE_UPDATER_SOCKET` (`/run/separe-updater/updater.sock`).
- **`--json`**: `status` as JSON.

Advanced flags of `serve`:

- **`--state-dir <dir>`**: where the running job and the history are kept. Default: `/var/lib/separe-updater`.
- **`--server-url <url>`**: the server it checks after an update. Default: `http://separe:4400`, the Compose service.
- **`--runner <docker|local>`**: `docker` (default) runs each step in a helper container on the host; `local` runs the host command itself, for an updater that runs on the host.
- **`--host-command <path>`**: the host command that upgrades. Default: `/usr/local/bin/separe-server`.
- **`--socket-owner <uid:gid>`**: the user that may use the socket, the server's. Default: `1000:1000`.

Exit codes: `0` done; `1` an error (`updater_misconfigured` without a secret of at least 32 characters, `updater_unreachable`, `updater_unauthorized`); `2` a bad flag.

On the host, the [host command](../../self-hosting/install-script.md#the-host-command) adds the updater: `sudo separe-server upgrade --with updater`. The updater passes `--installer-sha256 <hex>` to it, so the host command runs only the installer the updater checked.

## instance

This server's address, its project hosts, its modules and sign-in methods, and where it stores its data. The same as **Server admin** in the Studio.

`instance` runs on the server and opens its database (`SEPARE_DATA_DIR` or `SEPARE_DATABASE_URL`, from the environment and `./.env`), so it needs no Studio and no sign-in. A running server picks a change up within a few seconds. In a Docker install, run it in the container:

```bash
cd /opt/separe
sudo docker compose exec separe separe-server instance
```

### Show the instance

```bash
npx separe-server instance
npx separe-server instance --json
```

It prints:

- **The site address**: the address, where it comes from (the setting, or `SEPARE_PUBLIC_URL`, which locks it), the previous address and its redirect, the media host, the server's addresses and how certificates are made.
- **Project hosts**: the pattern, or `off`.
- **One table of the switches**: every module, every sign-in method and the allowed addresses, whether it is on, its kind (`module`, `sign-in` or `access`), and a note. A module's note says whether its state is the default or set for the server. A sign-in method that is on but cannot be used (for example the magic link without an email transport) says why.

`--json` prints `{ siteAddress, modules: [{ name, enabled, source }], signIn: [...], access: [{ id, enabled, entries, credentials }] }`. `source` is `default` or `instance`; `signIn` is the list `GET /v1/instance/sign-in-methods` answers. `access` has the allowed addresses: `entries` is how many are on the list.

### Modules, sign-in methods and allowed addresses on or off

The [optional modules](../../self-hosting/modules.md) and the [sign-in methods](../../guides/sign-in-methods.md) (`password`, `magic_link`) and the [allowed addresses](../../self-hosting/security.md#allowed-addresses) (`allowed_addresses`) go on and off with the same two commands. One command can name several.

```bash
npx separe-server instance on automations analytics
npx separe-server instance off firewall
npx separe-server instance on password
npx separe-server instance on magic_link
npx separe-server instance off magic_link
npx separe-server instance off allowed_addresses
```

- **`on <name> [<name> …]`**: turns modules or sign-in methods on for the whole server. A name that is neither (`calendar`, `type_locks`, `preview_links`, `reach_probe`, `client_details`, `knowledge`) answers `not_a_module` with where it is set ([Not modules](../../self-hosting/modules.md#not-modules)). An organization or a project can still turn a module off for itself.
- **`off <name> [<name> …]`**: turns them off for the whole server.
- **`--json`**: the resulting state, as `instance --json` prints it without the address.

Three ways back in:

- **`instance off firewall`** is the way out when a [firewall](../../self-hosting/firewall.md#safety) rule locked everyone out of the Studio.
- **`instance off allowed_addresses`** is the way back in when the [allowed addresses](../../self-hosting/security.md#if-nobody-can-get-in) locked everyone out, for example because the office got a new address. The list is kept. `instance on allowed_addresses` turns the limit on again; an empty list answers `allowed_addresses_empty`.
- **`instance on password`** is the way back in when sign-in is by link only and email stopped working: everyone signs in with the password they had. When every instance admin signs in without a password, turn password sign-in on, then print a one-time link that sets a password with [`users reset-link`](#users-reset-link).

Rules:

- An unknown name stops the command before anything changes: `unknown_module`. The error lists the modules, the sign-in methods and `allowed_addresses` in its details.
- Turning a sign-in method off runs the same lock-out guard as the Studio (`sign_in_lockout`, exit code `1`, with the missing checks). Password sign-in goes off only while the magic link is on, a delivering transport sent a test email, and an active instance admin has a verified address. The magic link cannot go off while password sign-in is off.
- Changes are in the activity log as `instance.modules`, `instance.sign_in_methods_updated` and `instance.allowed_addresses_updated`.

### Address and project hosts

The address of this server: the Studio is at `<address>/admin/`, the API at `/v1`, MCP at `/mcp`. Guide: [Site address](../../self-hosting/site-address.md).

```bash
npx separe-server instance address check cms.example.com
npx separe-server instance address set cms.example.com --dry-run
npx separe-server instance address set cms.example.com
npx separe-server instance base-domain api.example.com --dry-run
npx separe-server instance base-domain off
```

- **`address check <address>`**: DNS and a token round-trip on port 80 through the address. Names the cause of a failure. Exit code `1` when it fails.
- **`address set <address>`**: checks, gets the certificate (Caddy, on demand), switches, and redirects the old address with `301`.
  - **`--dry-run`**: what the change affects, and the checks. Changes nothing.
  - **`--grace-days <n>`**: how long the old address redirects, `0` to `365`. Default `30`.
- **`base-domain <domain | off>`**: the base domain of [project hosts](../../self-hosting/project-hosts.md). Each project's API then also answers at `https://<projectId>.<domain>/v1`. It needs a wildcard DNS record (`*.<domain>`). `off` turns them off.
  - **`--dry-run`**: looks up the wildcard DNS record and reports. Changes nothing.

Advanced flags of `address set`:

- **`--skip-checks`**: no DNS check and no round-trip (a proxy in front that cannot pass the check path).
- **`--skip-certificate`**: no certificate warm-up (TLS ends at your own proxy).
- Both together store the address directly, without a redirect from a local default address. The install script does this before the first start.

Errors: `invalid_site_address`, `site_address_locked`, `site_address_unreachable`, `site_address_certificate_failed`, `invalid_base_domain` ([HTTP API: Site address error codes](../http-api/error-codes/operations.md#site-address-error-codes)). Changes are in the activity log as `instance.site_address_changed` and `instance.base_domain_changed`.

### Move the storage

`instance move` moves an instance between storage kinds. `--to` names the destination. Stop the server first. Guide: [Storage: moving an existing instance](../../self-hosting/storage.md#moving-an-existing-instance).

```bash
# SQLite → Postgres
npx separe-server instance move --to postgres://user:pass@host/db --dry-run
npx separe-server instance move --to postgres://user:pass@host/db
# Local media → S3: bucket and keys from SEPARE_S3_URL
npx separe-server instance move --to s3 --dry-run
npx separe-server instance move --to s3
```

**`--to postgres://…`**: the SQLite database becomes an empty Postgres database.

- It runs in one transaction, in foreign-key order. The row count of every table is verified before it commits.
- The target must be empty (`target_not_empty`).
- `--dry-run`: count only. The SQLite file is opened read-only.
- Afterwards, set `SEPARE_DATABASE_URL` (and `SEPARE_DATABASE_SCHEMA`) and start Separe. The analytics stay where they are; [`separe-server analytics setup`](#separe-server-analytics) moves them. The firewall's shared state stays in an SQLite file in `SEPARE_DATA_DIR`.

**`--to s3`**: the local media directory moves to the bucket of `SEPARE_S3_URL`.

- It uploads files that are missing or differ in size, then lists the bucket to verify them. It can be repeated.
- `--dry-run`: what it would upload.
- Without `SEPARE_S3_URL` it stops with `s3_misconfigured`.

Advanced flags:

- **`--from <where>`**: `sqlite:<file>` (default `sqlite:$SEPARE_DATA_DIR/separe.db`) or `local:<folder>` (default `local:$SEPARE_DATA_DIR/blobs`).
- **`--schema <name>`**: the Postgres schema to copy into. Default `SEPARE_DATABASE_SCHEMA`.

Exit code `1` when anything fails or differs.

## organizations

The [single sign-on](../../guides/single-sign-on.md) of the organizations. Run it on the server.

```bash
npx separe-server organizations sso
npx separe-server organizations sso off acme
```

- **`organizations sso`**: every organization that has it: on or off, required or not, its provider and domains.
- **`organizations sso off <organization>`**: turns it off, by slug or ID. Nothing requires it then, and the sessions it made end. The setup is kept, and the administrators get an email. It is the way back in when the provider fails and no emergency administrator can sign in.
- **`--json`**: the result as JSON.

A running server follows within seconds. The change is in the activity log as `organization.sso_disabled`.

## project

Creates and lists projects. A project's settings as code are [`separe deploy`](content.md#deploy) and [`separe pull settings`](content.md#pull).

```bash
npx separe-server project create "Acme website"
npx separe-server project create "Acme website" --dataset live --organization org_acme
npx separe-server project list
npx separe-server project list --archived include --json
npx separe-server project list --deleted
npx separe-server project create "Acme website" --url https://cms.example.com --token $SEPARE_ORG_TOKEN
```

- **`create <name>`**: a new, empty project with one public dataset. It prints the project id and the next steps.
  - **`--dataset <name>`**: the first dataset. Default `production`.
  - **`--organization <id>`**: the organization. Needed when there are several: without it the command fails with `organization_required` and lists them.
- **`list`**: the projects with their organization, without archived ones.
  - **`--archived include|only`**: also, or only, archived projects.
  - **`--deleted`**: the [deleted projects](../../guides/projects.md#deleted-projects) and until when each can be restored. A person restores them in the Studio.

Without `--url`, both run on this machine's data directory as the instance admin. With `--url` and `--token`, they call `POST /v1/projects` and `GET /v1/projects`. The token must be one that may create projects: an organization token (`tsg_…`), or the personal token of an organization administrator or developer. A project token gets `403 forbidden` ([Create a project over the API](../../guides/projects.md#create-a-project-over-the-api)).

## users

`separe users create` creates a user in the database (`SEPARE_DATA_DIR`, or `SEPARE_DATABASE_URL`) and prints the address to sign in at.

```bash
npx separe-server users create --email jana@example.com --password 'a-long-password' --name 'Jana' --admin
```

- **`--email`**: required. Stored in lower case.
- **`--password`**: required. At least 10 characters.
- **`--name`**: the display name.
- **`--admin`**: make the user an instance admin. The other instance admins get a security email.
- **`--json`**: print the result as JSON:

  ```json
  { "user": { "id": "usr_…", "email": "jana@example.com", "name": "Jana", "instanceAdmin": true }, "signInUrl": "http://localhost:4400/admin/" }
  ```

The rules are those of the Studio and `POST /v1/instance/users`:

- `user_exists`: the address already has a user.
- `password_sign_in_disabled`: password sign-in is off. Turn it on first with `separe-server instance on password`.
- The account is in the activity log as `user.created`.

Add the user to projects in the Studio, or with `POST /v1/projects/:id/members`.

### users reset-link

Prints a one-time link that sets an account's password. It is the way back in for an account without a password when sign-in links do not work:

```bash
npx separe-server instance on password
npx separe-server users reset-link admin@example.com
```

- The link (`/admin/reset#ticket=…`) works once, for 24 hours.
- `--json` prints `{ email, url, expiresAt }`.
- Errors: `password_sign_in_disabled`, `not_found` (an unknown address), `account_disabled`.
- It is in the activity log as `user.reset_link`.

## tokens

`separe tokens create` creates an API token, prints the secret once and prints the `claude mcp add` command.

```bash
npx separe-server tokens create --project 7cr5wa0e
npx separe-server tokens create --project 7cr5wa0e --label "CI import" \
  --permissions content:read,content:write,content:publish
npx separe-server tokens create --project 7cr5wa0e --label "Website" --role viewer --datasets production
npx separe-server tokens create --project 7cr5wa0e --label "German translator" --role editor --write-locales de
```

Flags of a project token:

- **`--project <id>`**: the project to create the token in.
- **`--label <text>`**: the label shown in the Studio. Default `CLI token`.
- **`--role <role>`**: a token role: `viewer`, `contributor`, `editor`, `developer` or `admin`. Not together with `--permissions`.
- **`--permissions <list>`**: comma-separated [permissions](../permissions.md#permission-strings); an unknown one is refused. Default `content:read,content:write,assets:write`.
- **`--datasets <list>`**: limit the token to these datasets (comma-separated, or repeat the flag). Default: every dataset.
- **`--write-locales <list>`**, **`--write-fields <list>`**, **`--write-filter <filter>`**: a [limit on changes](#limit-a-token).
- **`--json`**: print the token and the connect command as JSON ([below](#tokens-json)).

On a terminal, the command prints one success line, the token's facts and the connect command. The secret comes last, alone on its line:

```text
✓ Created the API token "CI import" in project 7cr5wa0e
  Permissions:  content:read, content:write, content:publish

  Connect Claude Code:
    claude mcp add --transport http separe http://localhost:4400/mcp --header "Authorization: Bearer tsk_…"

  The token, shown once (copy it now; it is not shown again):
  tsk_…
```

The security emails the command sends (a token with `admin`) print as one muted line each on standard error, when the server has no email transport: `Email to <address>: <subject>`.

The checks are those of `POST /v1/projects/:id/tokens`:

- An unknown role (`unknown_role`), permission or dataset is refused, and so are `--role` and `--permissions` together.
- `admin` cannot be limited to datasets.
- The token is in the project's activity log as `token.created`. A token with `admin` sends the project's owners and admins a security email.

### Limit a token

These flags limit what a project token or a personal agent token may change. It still reads the rest. Together, all of them must allow a change ([Write scope](../permissions.md#write-scope)).

```bash
# Only the German and French content
npx separe-server tokens create --project 7cr5wa0e --role editor --write-locales de,fr
# Only two fields
npx separe-server tokens create --project 7cr5wa0e --role contributor --write-fields excerpt,seo
# Only the documents of one office
npx separe-server tokens create --project 7cr5wa0e --role editor --write-filter 'office._ref == "office-north"'
```

- A limit does not go with `admin`, `schema:write`, `automations:write` or `content:create` (`write_scope_not_available`).
- `identity()` in the filter works for a personal token, where it is the token's user. A project token belongs to nobody (`invalid_write_filter`).
- A field or language the project does not have is a warning on standard error.
- An instance token never writes, so it takes none of these flags.

### Personal agent tokens

`--personal` creates a [personal agent token](../../guides/ai-agents.md#one-agent-for-all-your-projects) (`tsu_…`, MCP only) for a user, the same as Account › Connections.

```bash
npx separe-server tokens create --personal --email anna@example.com --label "Staging bot" \
  --projects 7cr5wa0e,k3f9a2b1 --datasets 7cr5wa0e=staging --datasets production --expires-days 30
```

- **`--email <address>`**: the active user the token acts for.
- **`--organizations <list>`**: the organizations the token reaches, with all of the user's projects there. Default: every organization of the user.
- **`--projects <list>`**: limit the token to these projects (one part per organization of them). Default: all of the user's projects.
- **`--datasets <list>`**: limit the token to these datasets. Without `=`, the datasets in every project. With `<projectId>=<list>`, the datasets in that project. Repeat the flag per project. A project with its own list ignores the general one.
- **`--permissions <list>`**: at most these permissions (`content:read` is always included). Default: the user's role in each project.
- **`--expires-days <n>`**: days until the token expires (1 to 3650), or `never`. Default `90`.
- **`--write-locales`**, **`--write-fields`**, **`--write-filter`**: a [limit on changes](#limit-a-token), on top of the limit of the user's role.

Without `--organizations` or `--projects`, the token reaches every organization of the user, now and later; an instance admin's has the instance scope. Each organization's administrators can revoke it there ([Organizations: connections](../../guides/organizations.md#connections)).

### Instance tokens

`--instance` creates an [instance token](../../guides/access-control/tokens.md#instance-tokens) (`tsi_…`), the same as **Server admin › Security › API**. Run it on the server.

```bash
npx separe-server tokens create --instance --scope ops --label "Uptime monitor"
npx separe-server tokens create --instance --scope read --expires-days 30 --organizations org_default \
  --read-types '*,lead'
npx separe-server tokens list --instance
npx separe-server tokens revoke --instance itk_476wp2qqet8c2a1w4p87
```

- **`--scope read|ops`**: required. `read`: the content of every project in reach. `ops`: health, metrics, analytics summaries, database statistics, backup status and updates (no content).
- **`--expires-days <n>`**: days until it expires, 1 to 365. Default `90`. There is no `never`.
- **`--label <text>`**: the name shown in Server admin › Security › API. Default `Instance read token` or `Instance ops token`.
- **`--organizations <list>`**: the organization ids it is limited to. Default: every organization.
- **`--read-types <list>`**: `read` only: the types it reads. Default `*`, every type without private content. Name a private type such as `lead` to read it; `all` reads everything.

A description, the addresses a token may be used from and a rate limit are set in **Server admin › Security › API**.

The subcommands:

- **`create --instance`** prints the secret once, its id and the `claude mcp add` command.
- **`list --instance`** prints a table: id, prefix, scope, status, expiry, last use and label. Never a secret. `--json` prints `{ "tokens": [...] }`.
- **`revoke --instance <id>`** stops the token at once. It stays in the list as revoked. `--json` prints `{ "revoked": { "id", "label" } }`.

<a id="tokens-json"></a>With `--json`, `tokens create` prints the token, its secret and the connect command. A project token:

```json
{
  "token": { "id": "tok_…", "label": "CI import", "kind": "project", "project": "7cr5wa0e", "secret": "tsk_…", "role": null, "permissions": ["content:read", "content:write", "content:publish"], "datasets": null, "writeScope": null, "expiresAt": null },
  "mcp": { "url": "http://localhost:4400/mcp", "claudeCode": "claude mcp add --transport http separe …" }
}
```

- **A personal agent token** (`--personal`): `kind` is `"personal"`, with `scope`, `organizations`, `datasets`, `projectDatasets`, `permissions`, `writeScope` and `expiresAt`.
- **An instance token** (`--instance`): `kind` is `"instance"`, with the fields `list --instance` shows and `secret`.

## cors

The browser origins allowed to call the project's API. Every call needs `admin`.

```bash
npx separe cors list
npx separe cors add https://www.example.com --credentials
npx separe cors add '*'
npx separe cors remove https://www.example.com          # or the id that list prints
```

- **`list`**: every origin with its id, and whether it allows credentials.
- **`add <origin>`**: add `https://host[:port]` or `*`. `--credentials` allows cookies and the `Authorization` header from it. Adding an existing origin updates `--credentials`.
- **`remove <origin|id>`**: remove the origin.

The target follows the [target order](../cli.md#target-order). Where the server is installed and no server is named, it works on this machine's data as the instance admin. Over HTTP the same is `GET`, `POST` and `DELETE /v1/projects/:projectId/cors` ([HTTP API](../http-api.md)).

Over HTTP with a token, `add` and `remove` always wait for a person: the server answers `202` with `{ status: "approval_required", approval: { id, … } }`, and the change waits in the project's Inbox ([Agent boundaries](../permissions.md#agent-boundaries)).

## firewall

The [firewall](../../self-hosting/firewall.md) of this server: its bans and blocks, and the curated user-agent lists. It runs on the CMS host against its data directory, like Server admin › Firewall. The website rule snapshot for `withSepareFirewall` is [`separe pull firewall`](content.md#pull).

```bash
# The lists in use, their public sources and every ban of every scope
npx separe-server firewall
# Block a client on this server: see what it would match, then block it
npx separe-server firewall block 203.0.113.66 --duration 24h --reason "Password spraying" --dry-run
npx separe-server firewall block 203.0.113.0/24 --duration permanent
npx separe-server firewall unblock 203.0.113.66
# Update the curated lists
npx separe-server firewall update-lists --dry-run
npx separe-server firewall update-lists
npx separe-server firewall update-lists --sources ai-robots-txt,crawler-user-agents
npx separe-server firewall update-lists --file lists.json
```

**`firewall`** without a subcommand prints the curated lists in use (version, source, sizes), each public source (on or off, licence, homepage), the lists URL (`SEPARE_FIREWALL_LISTS_URL`), and every ban of every scope with its reason, end, refused requests and whether it was automatic. `--json` prints `{ lists, sources, custom, bans }`.

**`block <address|range>`** stops a client on this server, like **Block…** in [Live traffic](../../self-hosting/firewall.md#live-traffic). Over HTTP the same is `POST /v1/instance/firewall/block`, in a Studio session; agents cannot block clients.

- **`--duration 1h|24h|7d|permanent`**: default `24h`. A timed block is a ban; `permanent` adds the target to the scope's `blocked-clients` rule.
- **`--scope instance|<project id>`**: default `instance`, every project.
- **`--reason <text>`**: shown in **Bans** and the audit log.
- **`--mode enforce|monitor`**: turns the scope's firewall on when it is off. Without it, a block on an off firewall refuses nothing yet, and the command says so.
- **`--dry-run`**: prints what the block would have matched in the last 24 hours, and changes nothing.
- **`--json`**: the result as JSON.
- A running server picks up a permanent block within a minute. It sees a ban at once with `SEPARE_FIREWALL_SHARED=sqlite` ([Several processes on one host](../../self-hosting/firewall.md#several-processes-on-one-host)), and otherwise on its next start. Block from the Studio or the API to act on a running server at once.

**`unblock <address|range>`** lifts the ban and the `blocked-clients` entry (`--scope`, `--dry-run`). Exit code `1` when nothing covers the target.

**`update-lists`** updates the curated user-agent lists ([Curated list updates](../../self-hosting/firewall.md#curated-list-updates)). A running server picks the new lists up within a minute. Over HTTP: `POST /v1/instance/firewall/lists`, by an instance admin in the Studio (the firewall is Studio only for agents).

- Without flags: download `SEPARE_FIREWALL_LISTS_URL` when it is set, then check the chosen [public list sources](../../self-hosting/firewall.md#public-list-sources) and merge what changed.
- **`--sources <ids|none>`**: choose the public sources (`ai-robots-txt`, `crawler-user-agents`, comma separated), store the choice, then check and merge them. `none` turns them off.
- **`--file <path>`**: apply a lists document.
- **`--reset`**: go back to the lists built into this release.
- **`--dry-run`**: validate and print the change without storing it.
- **`--json`**: `{ dryRun, changed, lists, sources, check, applied }`. A part the command did not touch is left out.
- `--file`, `--reset` and `--sources` do not go together.
- With no source chosen and no lists URL, the command says so and names `--sources`.

Advanced flag:

- **`--force`**: accept a lists version that is not newer than the active one.

Changes are in the instance audit log with the actor `cli`.

## embeds

`separe embeds refresh` re-resolves stale [embed](../schema.md) previews (title, thumbnail, player HTML) and saves them where they are stored, one transaction per document. Run it from cron.

```bash
npx separe-server embeds refresh --project 7cr5wa0e --dry-run
npx separe-server embeds refresh --project 7cr5wa0e --dataset production --older-than-days 14 --limit 100
```

- **`--project <id>`**: the project. Required.
- **`--dataset <name>`**: the dataset. Default: the project's default dataset.
- **`--older-than-days <n>`**: embeds fetched longer ago are stale; `0` refreshes all. Default `30`.
- **`--limit <n>`**: URLs resolved in this run, at most 200. Default `25`. The output's `remaining` says how many are left.
- **`--dry-run`**: resolve and report without saving.

It prints the JSON result (`refreshed`, `failed`, `skipped`, `remaining`) and exits `1` when an embed could not be resolved.

Agents and scripts use `POST /v1/projects/:pid/embeds/refresh` (agents through `call_api`).

## separe-server analytics

Where the [analytics](../../self-hosting/analytics.md#keep-the-analytics-in-postgres) of this server are stored, and the move between SQLite and Postgres. It works on this machine's data and `.env`.

```bash
npx separe-server analytics status
npx separe-server analytics setup --to main --dry-run
npx separe-server analytics setup --to main
npx separe-server analytics setup --to postgres
npx separe-server analytics setup --to sqlite
```

- **`status`**: the database, its size and rows, the last stored request, and whether it answers. Exits `1` when it does not.
- **`setup --to <where>`**: checks the target, creates what is missing, copies the counts and statistics, and writes `SEPARE_ANALYTICS_DATABASE_URL` into `.env`. Restart the server afterwards.
  - **`sqlite`**: `analytics.db` in the data directory.
  - **`main`**: the Postgres of the content (`SEPARE_DATABASE_URL`), in a schema of its own.
  - **`postgres`**: another Postgres. The URL comes from `SEPARE_ANALYTICS_DATABASE_URL` in the environment, or the command asks for it.
  - **`postgres://…`**: the same with the URL on the command line, where the shell keeps it in its history.

Options of `setup`:

- `--schema <name>`: the schema of the tables. Default `separe_analytics`.
- `--no-history`: copy nothing; the analytics start empty.
- `--dry-run`: the checks and the plan. Changes nothing.
- `--yes`: replace numbers in the target, or take over the schema of another instance, without the question ([Confirmations](../cli.md#confirmations)).
- `--json`: the plan or the result. Never a password.

When the command cannot write `.env` (a container, or a variable that the platform sets), it prints the line to set.

Errors: `analytics_unavailable`, `analytics_setup_refused`, `analytics_database_url_invalid`, `analytics_database_schema_invalid` ([Error codes](../http-api/error-codes/operations.md#analytics-database-error-codes)).
