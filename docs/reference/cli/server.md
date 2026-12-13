---
updated: 2026-12-13
---

# CLI: setting up and running a server

The commands that set up, check, upgrade and start a Separe server, and create its users, tokens and projects.

How to run the CLI, the flags every command shares, the targets and the overview of every command are on the [CLI reference](../cli.md).

**On this page**

- [init](#init)
- [doctor](#doctor)
- [site-address](#site-address)
- [modules](#modules)
- [sign-in](#sign-in)
- [upgrade](#upgrade)
- [serve](#serve)
- [seed](#seed)
- [users](#users)
- [tokens](#tokens)
- [cors](#cors)
- [project](#project)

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

### The starter schema

The starter schema (`--template`) goes into `separe.config.ts` in the server directory (`--dir`). When the nearest `package.json` is not `"type": "module"` (`npm init -y` writes `"commonjs"`), it goes into `separe.config.mts`, which Node loads as an ES module in any package.

- **`clean`** (default): `siteSettings`, a singleton with `siteName` and `seo`.
- **`blog`**: `siteSettings`, `post`, `page`, `author` and `category`.

With an admin and `--project`, init deploys it to the new project (schema owner `code`, with its Structure) and writes the project id and the server URL into the file. The next change deploys from that directory:

```bash
npx separe login           # or set SEPARE_TOKEN
npx separe schema deploy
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
- **`--s3-url <url>`**: `SEPARE_S3_URL`, such as `s3://KEY:SECRET@host/bucket?region=…&prefix=…&pathStyle=1`. Implies `s3`.
- **`--domain <host>`**: the host name for TLS in the Caddyfile and `nginx.conf`.

Places:

- **`--dir <path>`**: where `.env` goes. Default: the current directory.
- **`--data-dir <path>`**: the data directory. Default `./data`.
- **`--port <n>`**: the port. Default 4400, or the next free one.

Afterwards:

- **`--agent-skills`**: also install the agent skills (client and server) into `<dir>/.claude/skills`. Asked on a terminal when neither this nor `--mcp` is given. Never asked with piped answers.
- **`--mcp`**: also add `<public URL>/mcp` to the coding agents on this machine, like [`mcp configure`](login-and-agents.md#mcp-configure). It uses OAuth, so only the URL is written. `--dry-run` plans it.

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
- **`--only <id,id>`**: run only these checks.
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

Flags:

- **`--url`**, **`--project`**, **`--token`**: the server ([target order](../cli.md#target-order)).
- **`--dataset <name>`**: the dataset to query. Default `SEPARE_DATASET`, else `production`.
- **`--config <file>`**: the `separe.config.*` to read. Default: found in this directory.
- **`--strict`**: exit `1` on warnings too.
- **`--json`**: `{ ok, version, url?, project?, summary, checks: [{ id, title, status, message, hint? }] }`.

Exit codes: `1` when a check fails (or warns, with `--strict`), `2` for bad flags.

![separe-server doctor on a terminal: the two-line mark and "doctor" with the version, then one line per check with a green tick, an amber warning with its fix, or a muted dash, and the summary](../../images/cli-doctor.webp)

## site-address

The address of this server: the Studio is at `<address>/admin/`, the API at `/v1`, MCP at `/mcp`. Guide: [Site address](../../self-hosting/site-address.md).

`site-address`, [`modules`](#modules) and [`sign-in`](#sign-in) run on the server and open its database, so they need no Studio and no sign-in. A running server picks a change up within seconds. In a Docker install, run them in the container:

```bash
cd /opt/separe
sudo docker compose exec separe separe-server site-address set cms.example.com
```

```bash
npx separe-server site-address show
npx separe-server site-address check cms.example.com
npx separe-server site-address set cms.example.com --dry-run
npx separe-server site-address set cms.example.com
npx separe-server site-address base-domain api.example.com --dry-run
```

- **`show`**: the address, where it comes from (the setting, or `SEPARE_PUBLIC_URL`, which locks it), the previous address and its redirect, the media host and the server's addresses.
- **`check <address>`**: DNS and a token round-trip on port 80 through the address. Names the cause of a failure. Exit code `1` when it fails.
- **`set <address>`**: checks, gets the certificate (Caddy, on demand), switches, and redirects the old address with `301`.
  - **`--dry-run`**: what the change affects, and the checks. Changes nothing.
  - **`--grace-days <n>`**: how long the old address redirects, `0` to `365`. Default `30`.
  - **`--skip-checks`**: no DNS check and no round-trip (a proxy in front that cannot pass the check path).
  - **`--skip-certificate`**: no certificate warm-up (TLS ends at your own proxy).
  - Both skip flags together store the address directly, without a redirect from a local default address. The install script does this before the first start.
- **`base-domain <domain | off>`**: the base domain of [project hosts](../../self-hosting/project-hosts.md). Each project's API then also answers at `https://<projectId>.<domain>/v1`. `off` turns them off.
  - **`--dry-run`**: looks up the wildcard DNS record (`*.<domain>`) and reports. Changes nothing.

Errors: `invalid_site_address`, `site_address_locked`, `site_address_unreachable`, `site_address_certificate_failed`, `invalid_base_domain` ([HTTP API: Site address error codes](../http-api/error-codes/operations.md#site-address-error-codes)).

## modules

The [optional modules](../../self-hosting/modules.md) of this server. It runs on the server, like [`site-address`](#site-address).

```bash
npx separe-server modules list
npx separe-server modules list --json
npx separe-server modules on automations analytics
npx separe-server modules off firewall
```

- **`list`**: every module, whether it is on, and whether that is the default or set for the server. `--json` prints `{ "modules": [{ "name", "enabled", "source" }] }`, where `source` is `default` or `instance`.
- **`on <module> [<module> …]`**: turns the modules on for the whole server. An organization or a project can still turn one off for itself.
- **`off <module> [<module> …]`**: turns them off for the whole server. `modules off firewall` is the way out when a [firewall](../../self-hosting/firewall.md#safety) rule locked everyone out of the Studio.
- **`--json`**: on `on` and `off`, the resulting list.

Errors:

- `unknown_module`: an unknown name. The error lists the names, and nothing changes.
- `bad_request` for `magic_link`: it is a sign-in method, switched with [sign-in](#sign-in).

The change is in the audit log as `instance.modules`.

## sign-in

The [sign-in methods](../../guides/sign-in-methods.md) of this server (Server admin › Sign-in methods). It runs on the server, like [`site-address`](#site-address).

```bash
npx separe-server sign-in list
npx separe-server sign-in on password
npx separe-server sign-in on magic_link
npx separe-server sign-in off magic_link
```

- **`list`**: each method (`password`, `magic_link`), whether it is on, and why it cannot be used (for example no email transport). `--json` prints `{ "methods": [...] }` as `GET /v1/instance/sign-in-methods` does.
- **`on <method> [<method> …]`**: turns methods on. Always works. `sign-in on password` is the way back in when sign-in is by link only and email stopped working: everyone signs in with the password they had.
- **`off <method> [<method> …]`**: turns methods off, under the same lock-out guard as the Studio (`sign_in_lockout`, exit code 1, with the missing checks). Password sign-in goes off only while the magic link is on, a delivering transport sent a test email, and an active instance admin has a verified address. The magic link cannot go off while password sign-in is off.
- **`--json`**: on `on` and `off` too, the resulting list as JSON.

When every instance admin signs in without a password, turn password sign-in on, then print a one-time link that sets a password with [`users reset-link`](#users-reset-link).

Errors: `unknown_method`, `sign_in_lockout`. The change is in the activity log as `instance.sign_in_methods_updated`.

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
4. Verifies that the new version loads, and says what its next start does with the database ([what the line says](../../self-hosting/deployment.md#what-the-migrations-line-says)), as [`database migrations`](data.md#schema-migrations) does.
5. Records what `--rollback` needs in `<SEPARE_DATA_DIR>/upgrades/last.json`.

It restarts the server only with `--restart <unit>`. In a Docker image or a git checkout, it changes nothing and prints the steps of the deployment guide instead.

In the container of an [install script](../../self-hosting/install-script.md#upgrade) install, it prints the command to run on the host: `sudo separe-server upgrade --version v<version>` on a server with the [host command](../../self-hosting/install-script.md#the-host-command), else the script's `curl` line. `--rollback` there answers `upgrade_not_npm` with the host's `sudo separe-server upgrade --rollback`.

On such a server, `separe-server` on the host is the host command: `sudo separe-server upgrade` runs the install script, and every other command runs in the container ([The host command](../../self-hosting/install-script.md#the-host-command)).

| Flag | Meaning |
|---|---|
| `--to <version>` | The version to install. Default: the latest from the [update check](../../self-hosting/deployment.md#learning-about-new-releases). |
| `--to <file.tgz>` | A local `separe-server-<version>.tgz`. |
| `--dry-run` | Show the plan and change nothing. |
| `--yes`, `-y` | Do it without asking. |
| `--rollback` | Undo the last upgrade. Destructive. |
| `--restart <unit>` | Afterwards run `systemctl restart <unit>`. |
| `--dir <path>` | The install directory. |
| `--passphrase-file <file>` | `--rollback` of an encrypted archive whose stored passphrase cannot be read (or `SEPARE_BACKUP_PASSPHRASE`). |
| `--json` | Print the plan and the result as JSON. |

- **`--to <file.tgz>`**: a `separe-<version>.tgz` next to it is installed with it. The changelog and the migrations come from the tarball.
- **`--yes`**: required when stdin is not a terminal, and with `--json`.
- **`--rollback`**: puts the pre-upgrade database back and reinstalls the previous version. `--to` gives a tarball or version for it.
  - Every change since the upgrade is lost. The replaced database is kept next to the backup.
  - It refuses while a server answers on `SEPARE_PORT`.
  - A server backup archive is restored with the server's own restore (Postgres too). The files it replaces are kept in `<data>/pre-restore-<time>/`.
  - For a plain Postgres dump, it prints the `pg_restore` command instead of restoring.
- **`--dir`**: the directory with `package.json` and `node_modules/@separecms/server`. Default: where the running `@separecms/server` is installed.
- **`--json`**: `{ ok, dryRun, upgraded, rolledBack?, plan, result? }`.
  - `plan.database.state` is `current`, `pending`, `unknown` (the new version refuses the database), `empty`, or `null` when it is not known yet.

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

## serve

Starts the server (SQLite or Postgres, many projects and users). It stops on `SIGINT` and `SIGTERM`.

```bash
npx separe-server serve
SEPARE_PORT=8080 SEPARE_DATA_DIR=/var/lib/separe npx separe-server serve
```

- It reads a `.env` in the current directory first, and prints its path.
- On a fresh instance without `SEPARE_SETUP_TOKEN`, it prints a generated one-time setup token. A token from `SEPARE_SETUP_TOKEN` is never printed. A weak one stops the start with `setup_token_weak` when the public URL is not local ([The setup token](../../self-hosting/install-and-configure.md#the-setup-token)).
- When the port is taken, it stops with one line and the fix:

  ```text
  ✖ Separe cannot start: port 4400 is already in use
    hint: Another server (maybe Separe itself) listens there. Stop it, or start this one on another port …
  ```

Guides: [Run Separe locally](../../self-hosting/local.md), [Server providers](../../self-hosting/providers/README.md).

## seed

Creates the Demo site project: schema, content, images, a team, tokens and settings for every feature. What it creates, with every login: [The demo project](../../getting-started/demo.md).

```bash
# In a checkout: npm run seed
npx separe-server seed
# Downloads the demo's real photos and videos first, then seeds with them
npx separe-server seed --fetch-media
# Only the pictures the seed draws, even when the demo media cache is there
npx separe-server seed --media-cache off
# The demo next to real projects, in a new organization
npx separe-server seed --organization "Demo"
# Bring that Demo site to the current demo content (dry run first)
npx separe-server seed --organization "Demo" --refresh --dry-run
```

- **`--fetch-media`**: fill the [demo media](#demo-media) cache before the seed: real photos and videos from Pexels, about 77 MB, once. Without it the seed never downloads anything.
- **`--media-cache <dir|off>`**: the demo media cache. Default: `~/.cache/separe/demo-media`, used when it is there. `off` uses only the drawn pictures.
- **`--organization <name>`**: put the Demo site in a new organization of this name, on an instance that already has an admin and real projects. See [A demo next to real projects](#a-demo-next-to-real-projects).
- **`--refresh`** (with `--organization`): bring the Demo site of that organization to the current demo content instead of creating it. See [Refresh the demo](#refresh-the-demo).
- **`--dry-run`** (with `--refresh`): print what the refresh would change. Nothing is changed.
- **`--json`**: print the result as JSON ([below](#seed-json)). No progress lines and no summary.
- **`--help`**: print what the seed does. Nothing is created.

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
                  npx separe example --url http://localhost:4400 --project 7cr5wa0e

Tokens
  Agent:          tsk_…
                  Demo agent, drafts only: reads, writes drafts, uploads assets;
                  no publishing or schema changes; …
  Read:           tsk_…
                  for Next.js draft mode
  …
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
- On an instance where nobody chose the modules yet, the seed turns on every optional module.
- Running `seed` again creates another Demo site, and says so with the ids of the earlier ones.
- The **Website** line is the command that sets up and starts the demo's website, which Preview shows ([example](#example)).

To start over, see [Reset and reseed](../../self-hosting/local.md#reset-and-reseed).

<a id="seed-json"></a>With `--json`, the seed prints one JSON document:

```json
{
  "project": { "id": "7cr5wa0e", "name": "Demo site" },
  "database": "sqlite",
  "organization": null,
  "admin": { "email": "demo@example.com", "password": "demo" },
  "organizations": { "demo": { "id": "org_…" }, "acme": { "id": "org_…", "projectId": "hyz813ui", "admin": { "email": "acme@example.com", "password": "demo" } } },
  "tokens": { "agent": "tsk_…", "read": "tsk_…", "browser": "tsk_…", "forms": "tsk_…", "export": "tsk_…" },
  "urls": { "studio": "http://localhost:4400/admin/", "api": "http://localhost:4400/p/7cr5wa0e/v1" },
  "images": { "webp": 196, "avifPending": 34, "seconds": 1.6 },
  "earlier": []
}
```

- **`admin`**: the login when this run created the instance admin, else `null`.
- **`organization`**: `{ "name" }` with `--organization`, else `null`.
- **`tokens`**: `null` with `--organization`, which creates none.
- **`earlier`**: the ids of the Demo sites this data directory had before.
- With `--refresh`, `--json` prints the refresh report: what each dataset added, reset and kept.

### A demo next to real projects

```bash
npx separe-server seed --organization "Demo"
```

Use it on a server people can reach, to have the demo content for tests beside your own projects.

- The Demo site is created in a **new organization** with that name, owned by the instance's first admin. An organization with the same slug stops the seed before anything is created (`409 conflict`). Its hint names `--refresh`.
- **Nothing outside that organization changes.** The seed turns on no instance modules, writes no instance instruction, and creates no second organization (Acme Agency) and no connection of the admin's own.
- **Accounts that exist are never changed.** The demo people (`mira@example.com` and the others) are created only when no account has their email, with a random password: they cannot sign in. People you add to the organization or the project later stay as they are.
- **The seed is quiet.** It writes content the way people do, which would notify them. While it runs, no email is handed to a real provider (the email log shows each one as `suppressed`), and the accounts that existed before get no notifications of the demo project, under the bell or in a digest. Later emails to the demo people are never sent either: their addresses are in `example.com` ([Suppressions](../../self-hosting/email.md#suppressions)).
- **No token is printed.** Create the tokens you need in **Settings › API › Tokens**.
- **Modules:** the seed fills only the areas whose module is on. Turn on the modules you want to see (**Server admin › Modules**) before you seed; an area whose module is off (notes, comments, discussions, automations) is left out.

### Refresh the demo

After an upgrade the seed may have new content. Bring the organization's Demo site to it:

```bash
npx separe-server seed --organization "Demo" --refresh --dry-run
npx separe-server seed --organization "Demo" --refresh
```

The dry run prints the same report as the refresh and changes nothing:

```text
Dry run: the refresh would bring the Demo site "Demo site" (7cr5wa0e) of the organization "Demo" to the current demo content. Nothing was changed.
  Schema:     unchanged; types added by hand stay: handNote
  production: 2 documents added, 3 reset to the seed, 0 removed (drafts the seed does not have), 412 unchanged (files included)
              1 document made by hand and 45 form submissions stay; 0 files added, 38 files the site has stay as they are
  Accounts:   none created; every existing account, member and role stays as it is
```

The refresh finds the organization by the slug of its name, and its Demo site: the project named "Demo site", or the organization's only project.

**Accounts and members are never changed.** No account, membership, role or invitation is changed, overwritten, removed or reset. That holds for the demo people, for people added by hand and for their roles, also when you renamed a demo person or changed a role. Only a demo person with no account on the instance is created, as the first run does: with a random password, so they cannot sign in.

**Content edited by hand:**

- A document the seed has is reset to the seed's version, with its draft. Edits made to it by hand are replaced, and one deleted by hand comes back.
- A document the seed does not have stays, and so do form submissions.
- A file the site has stays as it is. A file the seed adds is put in the folder of the same path, or at the top level.
- The schema gets the seed's types, and keeps the types added by hand.

Before it writes, the refresh takes a snapshot of the project (**Settings › Data › Backups** restores it). Like the first run it is quiet: no emails, no notifications. Values that depend on the day (publish dates, embargoes) differ between runs, so a second refresh resets the few documents that have them.

### Demo media

Real photos and videos for the Demo site, from [Pexels](https://www.pexels.com/license/). What the seed does with them: [Real photos and videos](../../getting-started/demo.md#real-photos-and-videos).

```bash
npx separe-server seed --fetch-media
# Another cache folder
npx separe-server seed --fetch-media --media-cache ~/demo-media
```

- The fetch reads the manifest `src/cli/seed/demo-media.json`, downloads each file into the cache and checks its size and SHA-256.
- It is safe to run again: files that match are kept, and a broken download continues where it stopped.
- When a file fails, the seed goes on with the files that are there.
- The files never go into a repository. Only the manifest is in git.

## example

Sets up the demo's website, the Next.js example, next to a server and starts it. Preview and Presentation in the Studio show it at `http://localhost:3000`. It is a client command: `npx separe example` works without the server package.

```bash
# The demo on a server, with an admin token of the project
npx separe example --url https://cms.example.com --project 7cr5wa0e --token tsk_…
# Where the server is installed: this machine's data, as the instance admin
npx separe example --project 7cr5wa0e
# What it would do
npx separe example --url http://localhost:4400 --project 7cr5wa0e --dry-run
```

The steps:

1. **Checks the project.** It reads the server's version (`/healthz`) and the project's schema. A project without the demo's content model stops with `example_not_demo`.
2. **Gets the example.** It downloads the source archive of the server's release tag (`v<version>`) from `github.com/separecms/separe` and extracts only `examples/next-site` and the Blocks kit files it imports. The default folder is `./separe-demo-website`.
3. **Pins the client.** `separe` in `package.json` becomes the server's exact version.
4. **Creates three tokens** in the project, with the same permissions as the seed's:
   - `SEPARE_READ_TOKEN` (*Next.js read token*): `content:read`.
   - `SEPARE_BROWSER_TOKEN` (*Live preview (browser)*): `content:read`.
   - `SEPARE_FORMS_TOKEN` (*Website forms (write-only)*): `content:create`, writes only the project's form types, reads nothing.
5. **Allows the origin.** It adds `http://localhost:3000` to the project's CORS origins when it is missing.
6. **Writes `.env.local`** with mode 600: `SEPARE_URL`, `SEPARE_PROJECT_ID`, `SEPARE_DATASET`, the three tokens, `SEPARE_PREVIEW_SECRET` (the project's preview secret) and `SEPARE_WEBHOOK_SECRET`. Tokens are never printed.
7. **Starts it:** `npm install`, then `npm run dev`.

Creating tokens and reading the preview secret need a project admin. The command finds one in this order:

- an admin token given with `--token`, `SEPARE_TOKEN` or the `api` block of `separe.config.ts`;
- local mode: without `--url`, where the server is installed, it acts as the instance admin;
- with `--url` and no admin credential, this machine's data, when the server package is installed here, its data directory holds the project and its public URL is the `--url` server.

A browser login (`separe login`) is never an admin. Without an admin, pass the tokens you have: `--read-token`, `--browser-token` and `--forms-token`. Then nothing is created, and the command only reads.

The flags:

- **`[dir]`**: the folder to create. Default `separe-demo-website`.
- **`--url`, `--project`, `--token`, `--config`**: the server, as for every command ([Target order](../cli.md#target-order)).
- **`--dataset <name>`**: the dataset the website reads. Default: the project's default dataset.
- **`--ref <tag>`**: download this tag (or branch) of the repository instead of the server's release.
- **`--from <folder>`**: copy the example from a local checkout's `examples/next-site` instead of downloading it.
- **`--read-token`, `--browser-token`, `--forms-token`**: use these tokens instead of creating them.
- **`--force`**: write into a folder that is not empty. Files of the example are replaced; other files stay.
- **`--no-install`**: write the files only. **`--no-start`**: install, but do not start.
- **`--dry-run`**: print the plan. Nothing is downloaded, created or written.
- **`--json`**: the plan or the result as JSON on standard output; npm's output goes to standard error.

**A remote Studio on https.** Preview runs in the browser, so a Studio on another computer shows the website on your `localhost:3000`. The command checks the sites' preview URLs and says when one is not `http://localhost:3000`. A Studio on `https://` loads the website in a cross-site frame, where the browser can block the draft-mode cookie of an http site ([Visual editing: troubleshooting](../../guides/visual-editing.md#troubleshooting)).

The extraction is safe for an archive from anywhere: no path outside the folder, no symlinks or hard links, at most 2,000 files, 16 MB per file and 64 MB in all.

Errors (exit code `1`, with a `hint`; `--json` prints `{ "error": { "code", "message", "hint" } }`):

- **`example_not_demo`**: the project does not have the demo's content model. Run it for the Demo site (`separe-server seed`).
- **`example_needs_admin`**: the credential cannot create tokens. Pass an admin token, run it where the server is installed, or pass the three tokens.
- **`example_dir_not_empty`**: the folder has files. Pick another folder, or pass `--force`.
- **`example_download_failed`**: GitHub did not answer with the archive (an unknown tag, or no network). Check `--ref`, or use `--from`.
- **`example_not_found`**: the archive or folder has no `examples/next-site`.
- **`example_install_failed`**: `npm install` failed. The example and its `.env.local` stay; fix the problem and run `npm install` there.
- **`archive_invalid`**: the download is not a valid `.tar.gz`.
- **`archive_unsafe`**: the archive has a path outside the folder, or a link.
- **`archive_too_large`**: the archive is over a size limit.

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
- `password_sign_in_disabled`: password sign-in is off. Turn it on first with `separe-server sign-in on password`.
- The account is in the activity log as `user.created`.

Add the user to projects in the Studio, or with `POST /v1/projects/:id/members`.

### users reset-link

Prints a one-time link that sets an account's password. It is the way back in for an account without a password when sign-in links do not work:

```bash
npx separe-server sign-in on password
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
```

| Flag | Default | Meaning |
|---|---|---|
| `--project <id>` | – | Project to create the token in. |
| `--label <text>` | `CLI token` | Label shown in the Studio. |
| `--role <role>` | – | A token role: `viewer`, `contributor`, `editor`, `developer` or `admin`. Not together with `--permissions`. |
| `--permissions <list>` | `content:read,content:write,assets:write` | Comma-separated [permissions](../permissions.md#permission-strings); an unknown one is refused. |
| `--datasets <list>` | all | Limit the token to these datasets (comma-separated, or repeat the flag). |
| `--json` | – | Print the token and the connect command as JSON ([below](#tokens-json)). |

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

### Personal agent tokens

`--personal` creates a [personal agent token](../../guides/ai-agents.md#one-agent-for-all-your-projects) (`tsu_…`, MCP only) for a user, the same as Account › Connections.

```bash
npx separe-server tokens create --personal --email anna@example.com --label "Staging bot" \
  --projects 7cr5wa0e,k3f9a2b1 --datasets 7cr5wa0e=staging --datasets production --expires-days 30
```

| Flag | Default | Meaning |
|---|---|---|
| `--email <address>` | – | The active user the token acts for. |
| `--organizations <list>` | every organization of the user | The organizations the token reaches, with all of the user's projects there. |
| `--projects <list>` | all of the user's projects | Limit the token to these projects (one part per organization of them). |
| `--datasets <list>` | every dataset | Limit the token to these datasets. |
| `--permissions <list>` | the user's role in each project | At most these permissions (`content:read` is always included). |
| `--expires-days <n>` | `90` | Days until the token expires (1 to 3650), or `never`. |

- **`--organizations`** and **`--projects`**: without either, the token reaches every organization of the user, now and later; an instance admin's has the instance scope. Each organization's administrators can revoke it there ([Organizations: connections](../../guides/organizations.md#connections)).
- **`--datasets`**: without `=`, the datasets in every project. With `<projectId>=<list>`, the datasets in that project. Repeat the flag per project. A project with its own list ignores the general one.

### Instance tokens

`--instance` creates an [instance token](../../guides/access-control/tokens.md#instance-tokens) (`tsi_…`), the same as Server admin › Security › Tokens. Run it on the server.

```bash
npx separe-server tokens create --instance --scope ops --label "Uptime monitor" --allow-ips 203.0.113.7
npx separe-server tokens create --instance --scope read --expires-days 30 --organizations org_default \
  --read-types '*,lead'
npx separe-server tokens list --instance
npx separe-server tokens revoke --instance itk_476wp2qqet8c2a1w4p87
```

| Flag | Default | Meaning |
|---|---|---|
| `--scope read\|ops` | – | **Required.** `read`: the content of every project in reach. `ops`: health, metrics, analytics summaries, database statistics, backup status and updates. |
| `--expires-days <n>` | `90` | Days until it expires, 1 to 365. There is no `never`. |
| `--label <text>` | `Instance read token` or `Instance ops token` | Name shown in Server admin › Security › Tokens. |
| `--description <text>` | – | What it is for and who holds it. |
| `--organizations <list>` | every organization | Organization ids it is limited to. |
| `--read-types <list>` | `*` | `read` only: the types it reads. `*` = every type without private content; name a private type to read it; `all` = everything. |
| `--allow-ips <list>` | any address | IP addresses and CIDR ranges it may be used from. |
| `--rate-limit <n>` | no limit | Requests per minute. |

- **`create`** prints the secret once, its id and the `claude mcp add` command.
- **`list --instance`** prints a table: id, prefix, scope, status, expiry, last use and label. Never a secret. `--json` prints `{ "tokens": [...] }`.
- **`revoke --instance <id>`** stops the token at once. It stays in the list as revoked. `--json` prints `{ "revoked": { "id", "label" } }`.

<a id="tokens-json"></a>With `--json`, `tokens create` prints the token, its secret and the connect command. A project token:

```json
{
  "token": { "id": "tok_…", "label": "CI import", "kind": "project", "project": "7cr5wa0e", "secret": "tsk_…", "role": null, "permissions": ["content:read", "content:write", "content:publish"], "datasets": null, "expiresAt": null },
  "mcp": { "url": "http://localhost:4400/mcp", "claudeCode": "claude mcp add --transport http separe …" }
}
```

- **A personal agent token** (`--personal`): `kind` is `"personal"`, with `scope`, `organizations`, `datasets`, `projectDatasets`, `permissions` and `expiresAt`.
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

It also takes `--config`. Over HTTP the same is `GET`, `POST` and `DELETE /v1/projects/:projectId/cors` ([HTTP API](../http-api.md)).

## project

### project create and project list

Server only: the `separe` package runs only `project settings`.

```bash
npx separe-server project create "Acme website"
npx separe-server project create "Acme website" --dataset live --organization org_acme
npx separe-server project list
npx separe-server project create "Acme website" --url https://cms.example.com --token $SEPARE_ORG_TOKEN
```

- **`create <name>`**: a new, empty project with one public dataset. It prints the project id and the next steps.
  - **`--dataset <name>`**: the first dataset. Default `production`.
  - **`--organization <id>`**: the organization. Needed when there are several: without it the command fails with `organization_required` and lists them.
- **`list`**: the projects with their organization, without archived ones.
  - **`--archived include|only`**: also, or only, archived projects.

Without `--url`, both run on this machine's data directory as the instance admin. With `--url` and `--token`, they call `POST /v1/projects` and `GET /v1/projects`. The token must be one that may create projects: an organization token (`tsg_…`), or the personal token of an organization administrator or developer. A project token gets `403 forbidden` ([Create a project over the API](../../guides/projects.md#create-a-project-over-the-api)).

### project settings

Project settings as code: one JSON file with the project's settings, plugin options, custom roles, webhooks, form settings, AI settings, data retention and shared saved views. It never holds a secret. Every call needs `admin`. Guide: [Settings as code](../../guides/settings-as-code.md).

```bash
npx separe project settings pull                                  # writes separe.settings.json
npx separe project settings diff                                  # what push would change, and every problem
npx separe project settings push                                  # shows the changes and asks
npx separe project settings push --yes --file client-a.json --project $CLIENT_B
```

- **`pull`**: writes the file (`GET /v1/projects/:projectId/settings-file`).
- **`diff`**: what a push would change, one line per value (`~` changed, `+` new, `-` cleared), and the file's problems.
- **`push`**: checks the whole file, shows the changes and asks. It merges: keys the file leaves out stay, and `null` clears one. Plugins, roles, webhooks, forms and views are created or updated, never deleted.

Flags:

- **`--file <path>`**: the settings file. Default `separe.settings.json`; `-` for standard output (pull) or input (diff, push).
- **`--dry-run`**: `push` only reports, like `diff`.
- **`--yes`**, **`-y`**: `push` without asking. Required without a terminal and with `--json`.
- **`--config <file>`**: the `separe.config.*` to read the target from.

A file with problems lists each one with its hint and exits `1`. Nothing is changed.
