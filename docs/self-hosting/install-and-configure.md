---
updated: 2026-12-24
---

# Install and configure

Install the Separe server, configure it with `separe init` and check it with `separe doctor`. The page also covers the Studio's first-run wizard and new projects.

Related pages:

- The shortest path: [Quick start](../getting-started/quick-start.md).
- On your own computer: [Run Separe locally](local.md), or the [Install script](install-script.md#on-your-computer) with the Docker you have.
- On a server: [Install script](install-script.md), [Deployment](deployment.md) and the [Server providers](providers/README.md) guides.
- On a hosting platform: [Hosting platforms](platforms/README.md).

**On this page**

- [Requirements](#requirements)
- [Install](#install)
- [separe init](#separe-init)
- [Options: storage and deployment files](#options-storage-and-deployment-files)
- [Non-interactive setup](#non-interactive-setup)
- [Config file](#config-file)
- [The .env file](#the-env-file)
- [Manual setup](#manual-setup)
- [The secret key](#the-secret-key)
- [Deployment files](#deployment-files)
- [create-separe](#create-separe)
- [The setup token](#the-setup-token)
- [separe doctor](#separe-doctor)
- [Doctor checks](#doctor-checks)
- [Instance health over HTTP and MCP](#instance-health-over-http-and-mcp)
- [The report](#the-report)
- [The Studio setup wizard](#the-studio-setup-wizard)
- [New projects](../guides/projects.md#new-projects)
- [Errors](#errors)

## Requirements

| Requirement | Why |
|---|---|
| **Node.js 24 or newer** | SQLite is the built-in `node:sqlite`. |
| npm, pnpm, yarn or bun | Installs `@separecms/server`. |
| A platform [sharp](https://sharp.pixelplumbing.com/install) supports | Image metadata and transforms. |

The `@separecms/server` package contains the server compiled to JavaScript and the built Studio, so there is no build step. Its runtime dependencies are `separe`, `hono`, `@hono/node-server` and `sharp`. sharp runs on macOS, Linux (glibc and musl) and Windows, on x64 and arm64.

The Postgres driver `pg` is not included. Install it only if you use Postgres ([Storage](storage.md)).

## Install

There are three ways to install the server. All of them run the same `@separecms/server` package.

### New directory (recommended)

```bash
npm create separe my-cms    # creates my-cms/, installs @separecms/server, asks four questions
cd my-cms
npm start                   # starts the server with the .env that the setup wrote
npm run doctor              # checks the setup; run it any time
```

Nothing is written until you confirm the setup's review screen. [create-separe](#create-separe) has the details and the flags.

### Existing directory

```bash
npm install @separecms/server
npx separe-server init      # the four questions
npx separe-server serve     # start
npx separe-server doctor    # check
```

The starter schema is an ES module. In a `package.json` with `"type": "module"`, or with no `package.json`, init writes `separe.config.ts`. In any other package, such as one from `npm init -y`, which writes `"type": "commonjs"`, it writes `separe.config.mts`. Both load the same way.

### Docker

The image is built from the same package. See [Deployment: Docker](deployment.md#docker). On a hosting platform such as Coolify, Fly.io or Render, see [Hosting platforms](platforms/README.md).

### Install from a checkout

To run a fork or an unreleased commit, build the packages in a checkout of the repository:

```bash
npm install
npm run build:admin
node scripts/pack.mjs
```

This writes three tarballs to `dist/`: `separe-<version>.tgz`, `separe-server-<version>.tgz` and `create-separe-<version>.tgz`.

Create a project from them. Run this in the checkout; it uses the tarballs in `dist/`:

```bash
node packages/create-separe/index.mjs ../my-cms
```

Or install them into a directory of your own:

```bash
npm install /path/to/dist/separe-<version>.tgz /path/to/dist/separe-server-<version>.tgz
npx separe-server init
```

### Run from the checkout (contributors)

Contributors run the server from the checkout itself, without packing:

```bash
npm install
npm run build:admin
npm start                       # the server
npm run separe -- <command>     # any separe-server command
```

Without `npm run build:admin`, the checkout's `/admin/` answers `503 Studio not built yet`. The packages always include the built Studio. More in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## separe init

`separe init` configures a server in four questions and writes `.env`. `npm create separe` runs it for you. In an existing directory, run it yourself:

```bash
npx separe-server init
```

Each question shows its default in brackets, and Enter accepts it. Answers are checked as you type. Ctrl-C cancels.

1. **Where does it run?** This computer (development) or a server. A server with an `https://` URL listens on `127.0.0.1` behind a TLS proxy and trusts that proxy.
2. **Public URL.** On this computer, `http://localhost:4400` (or the next free port). On a server, the address people use, such as `https://cms.example.com`. A server cannot have a local URL, and a server without `https://` gets a warning.
3. **First admin.** An email address, or Enter for **later**.
   - With an email, the admin is created now. A strong password is generated and shown once at the end.
   - With **later**, the Studio asks for a one-time [setup token](#the-setup-token). init writes the token to `.env`.
   - With `--with docker`, the admin is always created in the Studio.
4. **Starter schema.** **Clean project** (the default) or **Blog**, like the project templates of `sanity init`.
   - Clean: a `siteSettings` singleton with the site name and the SEO plugin's site defaults (`seo: seoSite`).
   - Blog: also `post`, `page`, `author` and `category`, with `seo` on posts and pages.
   - The schema goes to `separe.config.ts` with a small Structure (`separe.config.mts` in a package that is not `"type": "module"`). `--template clean` or `--template blog` answers the question. [CLI: init](../reference/cli/server.md#init) lists the fields.

Coding agents are a step of their own. The last screen of init prints it:

```bash
npx separe agents --url https://cms.example.com
```

It adds the server to the coding agents on this machine over MCP and installs the Separe agent skills into `.claude/skills` ([Connect an agent](../getting-started/connect-an-agent.md)).

A review screen then lists every file, every action and the `.env` (secrets hidden). Nothing is written until you confirm it.

### What init writes

In this order:

1. The data directory (`./data` by default), with mode `0700`.
2. The [deployment files](#deployment-files) you asked for with `--with`. An existing file is replaced only with `--force`, after a backup.
3. `.env` and `data/` in `.gitignore`.
4. The first admin, when you gave an email (without Docker). With `--project <name>`, also the first project, with the starter schema and its Structure deployed (schema owner `code`).
5. `separe.config.ts` with the starter schema. See [Where the starter schema goes](#where-the-starter-schema-goes).
6. `.env`, with mode `0600`. It is written last, so a failure earlier leaves no half-configured `.env` behind.

The final screen shows how to start Separe, the Studio URL and the next steps:

- put a TLS proxy in front (on a server);
- model the content in `separe.config.ts` and deploy it;
- set up email in **Server admin › Email** and, for AI features, a provider in **Server admin › AI** ([Email](email.md), [Server AI](../guides/ai.md));
- connect a frontend ([Next.js](../guides/frameworks/nextjs.md)) or a coding agent over MCP ([AI agents](../guides/ai-agents.md));
- run `separe doctor`.

The admin's generated password is shown there once. When the admin is created later in the Studio, the setup token is shown there too (it is also in `.env`).

### Where the starter schema goes

`separe.config.ts` goes in the server directory, with the new project's id and the server URL. Until the project exists, the id is `process.env.SEPARE_PROJECT_ID`. Deploy your next change from there:

```bash
npx separe login
npx separe schema deploy
```

init skips the file, deploys nothing and says why in the result's `warnings` when:

- schema code exists already (`separe.config.ts`, `.mts`, `.mjs` or `.js`). It is never replaced, not even with `--force`;
- the `separe` package does not resolve from the directory. The file imports `separe/schema`; `npm create separe` installs it;
- the directory is a checkout of the Separe repository.

### Running init again

An existing `.env` is never overwritten silently. On a terminal, a second run asks whether to replace it. With `--yes` or `--config`, it stops with `init_env_exists`. To replace it:

```bash
npx separe-server init --force
```

- The old file is kept as `.env.bak-<time>`, with mode `0600`.
- `--force` keeps `SEPARE_SECRET_KEY` from the old file. A new key would make stored credentials and 2FA secrets unreadable.
- It also keeps the Compose `SEPARE_POSTGRES_PASSWORD`, which must match the existing database volume.
- The JSON result lists both under `warnings`.
- A symlink at the `.env` path is replaced by a new file, never written through.

### Values init refuses

init writes values so that Node, Docker Compose and systemd read them back unchanged. It refuses a value it cannot write safely with `init_invalid_config`:

- a value with a line break;
- a value with a single quote together with `"`, `\`, `$` or a backtick.

The domain, the host of the public URL and the directories end up in the Caddyfile, `nginx.conf` and the systemd unit as they are, so they are checked too:

- a host name has only letters, digits, dots and hyphens;
- paths have no control characters;
- paths have no spaces when a systemd unit is written.

## Options: storage and deployment files

Everything beyond the four questions is an option. Name the options with `--with`:

```bash
npx separe-server init --with postgres,s3            # then asks for the Postgres and S3 URLs
npx separe-server init --server --with docker,caddy  # Docker Compose and a Caddyfile for a server
```

init asks for each option's settings after the four questions, or takes them from flags. It tests each one live. If a test fails, you can enter the setting again or keep it. Secrets are hidden as you type.

### postgres

Asks for the Postgres URL (`--database-url`) and, optionally, a schema (`--database-schema`). Writes `SEPARE_DATABASE_URL` and `SEPARE_DATABASE_SCHEMA`.

```text
postgres://separe:password@db.internal:5432/separe
```

The test connects and reports the server version, the user, the schema and whether the user may create tables there. It warns about connection poolers.

Then it asks where the [analytics](analytics.md#keep-the-analytics-in-postgres) go (`--analytics`): an SQLite file (the default), the same Postgres, or another one.

With `docker` and no URL, Postgres 17 runs in Docker Compose instead, with a generated password (`SEPARE_POSTGRES_PASSWORD`). A URL that points at `localhost` is refused with `docker`: inside the container that is the container itself.

### s3

Asks for the S3 URL (`--s3-url`). Writes `SEPARE_S3_URL`. Use `s3+http://` for plain HTTP, and leave out the host for AWS.

```text
s3://KEY:SECRET@host/bucket?region=…&prefix=…&pathStyle=1
```

The test writes, reads, lists and deletes a test object. See [Storage](storage.md#s3-compatible-media-storage).

### Email and AI are set in the Studio

`separe init` does not ask for email or an AI provider, and the `.env` it writes has no lines for them. Set both in the Studio once the server runs:

- **Email:** **Server admin › Email** ([Email](email.md#server-email)). Until then, the server keeps emails in the Studio's dev inbox on a local URL, and prints them to the log otherwise. Invitations and password resets reach nobody until a transport is saved.
- **AI:** **Server admin › AI** ([Server AI](../guides/ai.md)).

With Docker Compose's `mail` profile (Mailpit), choose **SMTP** in Server admin › Email with host `mailpit`, port `1025` and no TLS.

### docker, caddy, nginx, systemd

Write the [deployment files](#deployment-files). When the public URL is not `https://`, pass `--domain` for TLS.

### Flags imply options

A value flag adds its option, so you can leave out `--with`:

- `--database-url` adds `postgres`;
- `--s3-url` adds `s3`.

## Non-interactive setup

Agents and CI scripts pass `--yes` with flags, or `--config` with a JSON file. Defaults fill in everything else.

This computer, with SQLite, the admin and an empty project created now. A strong password is generated and printed once:

```bash
npx separe-server init --yes --admin-email you@example.com --project "Acme website"
```

A server with Postgres in Docker Compose behind Caddy. The admin is created later in the Studio:

```bash
npx separe-server init --yes --server \
  --public-url https://cms.example.com \
  --with postgres,docker,caddy
```

What would happen, as JSON, without writing anything:

```bash
npx separe-server init --yes --dry-run --json
```

### Flags

How init runs:

- **`--yes`**, **`-y`**: do not ask; use defaults and flags.
- **`--config <file>`**: read the setup from a [JSON file](#config-file). Flags override it.
- **`--dry-run`**: validate and print the plan (files, actions and the `.env` with secrets hidden). Writes nothing and skips the live tests.
- **`--json`**: print the result or the error as JSON. Needs `--yes` or `--config`.
- **`--force`**: replace an existing `.env` and deployment files, keeping backups, the secret key and the Compose Postgres password ([Running init again](#running-init-again)).
- **`--no-test`**: skip the live connection tests.
- **`--no-color`**: plain output. `NO_COLOR` works too.

Answers to the four questions:

- **`--server`**: a server (question 1). Without it, this computer, unless `--public-url` is not a local address.
- **`--public-url <url>`**: question 2. A server needs it.
- **`--admin-email`**, **`--admin-name`**: question 3. Without `--admin-email`, a setup token for the Studio goes into `.env`.
- **`--admin-password-file <file>`**: the admin's password. Without it, a strong one is generated and printed once. `--admin-password <password>` also works, but it ends up in your shell history.
- **`--template <clean|blog>`**: question 4.
- **`--project <name>`**: also create the first project (with the admin), with the starter schema deployed.

Options:

- **`--with <list>`**: any of `postgres`, `s3`, `docker`, `caddy`, `nginx`, `systemd` ([Options](#options-storage-and-deployment-files)).
- **`--database-url <url>`**, **`--database-schema <name>`**: Postgres.
- **`--analytics <where>`**: where the [analytics](analytics.md#keep-the-analytics-in-postgres) are stored. `sqlite` (default), `main` (the Postgres of the content, in a schema of its own), or `postgres` with the URL in the environment variable `SEPARE_ANALYTICS_DATABASE_URL`. `init` writes the setting and tests the connection.
- **`--s3-url <url>`**: media in S3-compatible storage.
- **`--domain <host>`**: the host name for TLS in the Caddyfile and `nginx.conf`, when the public URL is not `https://`.

Paths and port:

- **`--dir <path>`**: where `.env` and the deployment files go. Default: the current directory.
- **`--data-dir <path>`**: the data directory. Default `./data`, relative to the directory Separe starts in.
- **`--port <n>`**: default 4400, or the next free port on this computer. With `docker`, it is the host port Compose publishes.

### The JSON result

With `--json`, init prints one object:

```json
{
  "ok": true,
  "dryRun": false,
  "dir": "/srv/cms",
  "where": "local",
  "storage": "sqlite",
  "with": [],
  "publicUrl": "http://localhost:4400",
  "studioUrl": "http://localhost:4400/admin/",
  "files": [
    {
      "path": "/srv/cms/.env",
      "action": "create",
      "mode": "600",
      "backup": null,
      "description": "4 settings, 2 generated secret(s)"
    }
  ],
  "env": [{ "key": "SEPARE_SECRET_KEY", "value": "***" }],
  "generated": ["SEPARE_SECRET_KEY", "admin password"],
  "tests": [],
  "admin": { "email": "you@example.com", "created": true, "generatedPassword": "…" },
  "setup": null,
  "project": { "id": "ga6aoydi", "name": "Acme website" },
  "schema": {
    "template": "clean",
    "file": "/srv/cms/separe.config.ts",
    "deployed": { "version": 1, "types": ["siteSettings"] }
  },
  "next": ["Start Separe: npm start", "…"],
  "warnings": []
}
```

- **`schema`**: the starter schema. `file` is where it went, `deployed` the schema version and types when init created the project. When it was not written, `file` is `null` and `skipped` says why.
- **Secrets:** values in `env` are always `***`. Connection URLs show their host, with the password and the S3 key id replaced. The only secret in the output is `generatedPassword`, which nobody else knows.
- **`setup.tokenIn`**: when the admin is left to the Studio, the `.env` that holds the setup token.
- **`actions`** (with `--dry-run`): what would happen besides writing files, such as creating the admin.
- **Errors** use the [error envelope](../reference/http-api.md#errors), `{ "ok": false, "error": { "code", "message", "details", "hint" } }`, with exit code `1`. A cancelled interactive run exits with `130`.

## Config file

`--config` reads the same settings from a JSON file:

```bash
npx separe-server init --config setup.json
```

The keys are the flags' names in camelCase. Unknown keys are errors, so typos do not pass silently.

```json
{
  "where": "server",
  "publicUrl": "https://cms.example.com",
  "admin": "you@acme.com",
  "project": "Acme",
  "template": "blog",
  "with": ["postgres", "s3", "systemd", "caddy"],
  "databaseUrl": "postgres://separe:…@db.internal:5432/separe?sslmode=require",
  "s3Url": "s3://KEY:SECRET@<account>.r2.cloudflarestorage.com/cms-media?region=auto"
}
```

The keys:

- **`where`**: `"local"` (default) or `"server"`. A server needs a public URL that is not local.
- **`publicUrl`**: a URL without a path. Default `http://localhost:<port>` locally. Use `https://` for anything public.
- **`admin`**: an email, `{ "email", "name", "password" }`, `"later"` or `null` (default). Without `password`, one is generated and printed once. `"later"` and `null` leave the admin to the Studio, with a setup token.
- **`project`**: the first project's name, or `null` (default). It is created with the admin, with the starter schema deployed.
- **`template`**: `"clean"` (default) or `"blog"`, the [starter schema](#separe-init).
- **`with`**: an array of [options](#options-storage-and-deployment-files). Default `[]`.
- **`databaseUrl`**, **`databaseSchema`**: `databaseUrl` starts with `postgres://`. It is required for `postgres`, unless `docker` runs Postgres in Compose.
- **`analytics`**: `"sqlite"` (default), `"main"` or a `postgres://` URL: where the [analytics](analytics.md#keep-the-analytics-in-postgres) are stored. `"main"` needs `postgres`.
- **`s3Url`**: required for `s3`.
- **`domain`**: the host name for the Caddyfile and `nginx.conf`. Default: the host of an `https://` public URL.
- **`dir`**: where `.env` and the deployment files go. Default: the current directory.
- **`dataDir`**: the data directory. Default `"./data"`.
- **`port`**: default `4400`.

A file with problems fails with `init_invalid_config`. `details.errors` lists `{ path, message }` for each problem. Unknown keys are reported first; fix them, and the values are checked next.

```json
{
  "ok": false,
  "error": {
    "code": "init_invalid_config",
    "message": "The setup has 1 problem: publicURL unknown key (allowed: where, dir, …)",
    "details": {
      "errors": [
        { "path": "publicURL", "message": "unknown key (allowed: where, dir, …)" }
      ]
    },
    "hint": "Fix the values (flags or the --config file) and run separe init again; --dry-run checks without writing"
  }
}
```

## The .env file

Every server command except `init` reads `.env` from the current directory before it starts. Variables already in the environment win over the file, as with `node --env-file`.

To read another file, or none:

```bash
SEPARE_ENV_FILE=/etc/separe/env npx separe-server serve
SEPARE_ENV_FILE=none npx separe-server serve
```

- Docker Compose and systemd pass `.env` themselves (`env_file`, `EnvironmentFile`).
- The `separe` client CLI in a website reads `.env.local` and then `.env`, like Next.js ([Running the CLI](../reference/cli.md#running-the-cli)).

The file that `separe init` writes is grouped and commented:

```bash
# ---- Server
SEPARE_PUBLIC_URL=https://cms.example.com
SEPARE_PORT=4400
SEPARE_DATA_DIR=./data
SEPARE_HOST=127.0.0.1
SEPARE_TRUSTED_PROXIES=loopback

# ---- Secrets (generated by separe init; keep a copy with your backups)
SEPARE_SECRET_KEY=…
SEPARE_SETUP_TOKEN=…
```

- **`SEPARE_SECRET_KEY`** is 32 random bytes. See [The secret key](#the-secret-key).
- **`SEPARE_SETUP_TOKEN`** is written only when the first admin is created in the Studio. Remove it once setup is done.
- **Behind a TLS proxy** (an `https://` public URL), init binds the server to `127.0.0.1` and sets `SEPARE_TRUSTED_PROXIES=loopback` (`private` with Docker), so the proxy's forwarded headers count ([Trusted proxies](security.md#trusted-proxies)).
- **With Docker**, the container sets its own data directory, host and port, so the `.env` has no `SEPARE_PORT`, `SEPARE_DATA_DIR` or `SEPARE_HOST`. For a port other than 4400 it has `SEPARE_HOST_PORT`, the port Compose publishes on `127.0.0.1`.
- **With `postgres` or `s3`**, a third group, Storage, holds `SEPARE_DATABASE_URL`, `SEPARE_DATABASE_SCHEMA`, `SEPARE_POSTGRES_PASSWORD` and `SEPARE_S3_URL`, as far as they apply.
- **The update check** is on by default: at most one anonymous request a day to the npm registry, with no instance id. Set `SEPARE_UPDATE_CHECK=0` to turn it off, or `SEPARE_UPDATE_URL=<mirror>` to ask a registry mirror ([Learning about new releases](deployment.md#learning-about-new-releases)).

## Manual setup

You can skip `separe init` and set the environment yourself: in your shell, in a `.env` file or in your service manager. The variables you will most likely set:

| Variable | Default | Set it when |
|---|---|---|
| `SEPARE_PORT` | `4400` | Another service uses the port. |
| `SEPARE_DATA_DIR` | `data` | Data lives on a separate volume. |
| `SEPARE_PUBLIC_URL` | the site address setting | A platform or proxy owns the domain. |
| `SEPARE_HOST` | `0.0.0.0` | You run behind a reverse proxy. |
| `SEPARE_SECRET_KEY` | generated | Any production server. |
| `SEPARE_SETUP_TOKEN` | generated | A scripted install. |

- Set the address **before** you upload assets ([When to set SEPARE_PUBLIC_URL](../reference/configuration.md#when-to-set-separe_public_url)).
- Keep `SEPARE_SECRET_KEY` stable ([The secret key](#the-secret-key)). Never use a guessable setup token.

Generate both secrets with `openssl`:

```bash
openssl rand -base64 32    # SEPARE_SECRET_KEY
openssl rand -base64 24    # SEPARE_SETUP_TOKEN
```

Every variable is in the [configuration reference](../reference/configuration.md).

## The secret key

`SEPARE_SECRET_KEY` encrypts stored credentials and 2FA secrets, and it signs URLs. A restore on another server needs the same key.

The credentials it protects: backup targets, automation secrets, email credentials (server, organization and project), Server admin › AI keys, plugin secrets and webhook signing secrets. The URLs it signs include the asset URLs of private datasets.

Where the key comes from:

- **`separe init`** writes it to `.env`. This is the recommended setup for production, because the key lives apart from the data.
- **Generated when unset.** A server that starts without `SEPARE_SECRET_KEY` (a checkout, a Docker container without it) reads `secret.key` from the data directory. On the first start it creates the file: 32 random bytes, base64url, mode `0600`, with one line in the log. Other `separe-server` commands on the same host read it too.
- **The variable always wins** over the file.

A key file next to the data means that a backup of the data directory holds the key together with the data it protects. `separe doctor` (check `secret_key`) says where the key comes from. For production, move the key into the environment:

1. Copy the file's value into `.env` (or your service manager):

   ```bash
   echo "SEPARE_SECRET_KEY=$(cat data/secret.key)" >> .env
   ```

2. Keep a copy of the key apart from the backups.
3. Delete `data/secret.key` and restart.

## Deployment files

`--with docker,caddy,nginx,systemd` writes these files next to the `.env`, each with safe defaults. Then follow [Deployment](deployment.md) for TLS, CDN, backups and upgrades.

Choose one way to run the server and one proxy: `docker` or `systemd`, and `caddy` or `nginx`. Init refuses both of a pair, because they would claim the same ports.

- **`docker-compose.yml`** (`--with docker`) runs the image `${SEPARE_IMAGE:-separe:local}`.
  - The port is published on `127.0.0.1` only.
  - Read-only root filesystem, the `node` user (`user: "1000:1000"`), no Linux capabilities, `no-new-privileges` and rotated logs, like the repository's own file ([Hardening in Compose](deployment.md#hardening-in-compose)).
  - With `postgres` and no `--database-url`, Postgres 17 runs with a generated password and is not published on the host.
  - `.env` is required, and the file passes `SEPARE_PUBLIC_URL` from it.
  - In a checkout, the file also builds the image from the checkout's `Dockerfile`. A project installed from npm has no `Dockerfile`: see [create-separe](#create-separe) for building the image.
- **`separe.service`** (`--with systemd`) starts `separe-server serve` from the installed package (in a checkout, `src/cli.ts serve`).
  - Runs as the user `separe`, with `.env` as `EnvironmentFile` and `SEPARE_HOST=127.0.0.1`.
  - Sandboxed: `ProtectSystem=strict`, `NoNewPrivileges`, write access to the data directory only and `UMask=0077`.
- **`Caddyfile`** (`--with caddy`): automatic HTTPS for the domain, no response buffering (so live updates and MCP streams work) and uploads up to 256 MB.
- **`nginx.conf`** (`--with nginx`): redirects HTTP to HTTPS, certificates from certbot, no buffering and a one-hour read timeout for live updates and MCP streams.

## create-separe

`npm create separe` (the `create-separe` package) sets up a new server in its own directory:

```bash
npm create separe my-cms
```

It needs Node.js 24 or newer. It then:

1. creates the directory (default `separe-site`; an existing one must be empty);
2. writes a `package.json` that depends on `@separecms/server` and on the `separe` client at the same version (the starter schema imports `separe/schema`);
3. installs it with npm, pnpm, yarn or bun (the one you ran it with, or `--package-manager`);
4. runs [`separe-server init`](#separe-init) inside.

The project has three scripts: `npm start` (`separe-server serve`), `npm run doctor` and `npm run separe -- <command>` for any other server command.

Every other flag goes to `separe-server init`. With `npm create`, put the flags after `--`:

```bash
# Without questions
npm create separe my-cms -- --yes --admin-email you@example.com --project "Acme website"

# The blog starter schema
npm create separe my-blog -- --yes --admin-email you@example.com --project "Acme blog" --template blog

# Docker Compose and a Caddyfile for a server
npm create separe my-cms -- --server --with docker,caddy

# The same without npm create
npx create-separe my-cms --yes
```

Flags of `create-separe` itself:

- **`--from <spec>`**: where `@separecms/server` comes from. An npm spec, a `.tgz` from `scripts/pack.mjs`, a git URL or a folder. Default: `@separecms/server` at the version of `create-separe`.
- **`--no-install`**: write `package.json` only. Run the install and `npx separe-server init` yourself.
- **`--package-manager <npm|pnpm|yarn|bun>`**: the package manager to install with.
- **`--template <clean|blog>`**: the starter schema, passed to `separe-server init`. Asked when not given.

To use packages you built yourself, point `--from` at the server tarball from [Install from a checkout](#install-from-a-checkout). The `separe` tarball next to it is added to the project too, because `@separecms/server` depends on it:

```bash
npx create-separe ../my-cms --from <checkout>/dist/separe-server-<version>.tgz
```

**Docker in a project made this way.** It has no `Dockerfile`, so its Compose file has no `build:` section. Build the image in a checkout, or set `SEPARE_IMAGE` to an image you built:

```bash
docker build -t separe:local .    # in a checkout of the repository
```

## The setup token

While an instance has no users, its Studio and `POST /v1/auth/setup` ask for a one-time setup token. Whoever has it can become the instance administrator.

- **Generated tokens** are 24 random bytes (32 characters). When `SEPARE_SETUP_TOKEN` is not set, the server makes a new one at every start while there are no users, and prints it in its log. That is the only place it appears.
- **`SEPARE_SETUP_TOKEN`** is never printed. `separe init` writes a strong one when the admin is left to the Studio.
- **A weak token** is shorter than 20 characters, has less than about 96 bits of entropy, uses fewer than 8 different characters, or is under 40 characters and contains a word like `setup`, `test` or `changeme`. On a public URL, the server refuses to start with one (`setup_token_weak`). On `localhost`, it starts with a loud warning.
- **Where the Studio says to look** depends on how the server runs. A token from the `.env` file is named with its file. A token set in the environment is named as a variable (with Docker Compose, it comes from the `.env` file of the install folder). A generated token is in the server's output: `docker compose logs separe` in a container, `journalctl -u separe` under systemd, or the terminal or process manager that started `npx separe-server serve`.
- The token stops working when the first admin exists. `separe doctor` reports a weak or still-unused token.

To make your own:

```bash
openssl rand -base64 24
```

## separe doctor

`separe doctor` checks the configuration, database, storage, email, URL, clock, disk, memory and backups. Every problem comes with a one-line fix.

```bash
npx separe-server doctor                              # every check
npx separe-server doctor --json                       # { ok, version, where, summary, checks: [...] }
npx separe-server doctor --offline                    # no outbound calls
npx separe-server doctor --send-test you@example.com  # also send a real email
npx separe-server doctor --only database,migrations,email
```

Each check prints ✓ (ok), ! (warning), ✖ (failure) or – (skipped). Every warning and failure has a fix under it. On a terminal the first line is the Separe mark with the version ([screenshot](../guides/cli.md#for-operators)). Piped output looks like this:

```text
  Separe doctor 0.122.0

  ✓ Node.js version    Node.js 24.11.1
  ✓ .env file          /srv/cms/.env (mode 600)
  ✓ Secret key         Set (43 characters, about 283 bits)
  ✓ Database           SQLite /srv/cms/data/separe.db reachable in 0.7 ms
  ! Backups            No snapshot schedule for "Acme"
                       → Add one in Settings › Data › Backups, or `separe backup schedule add …`

  No failures · 14 ok · 1 warning · 4 skipped
```

The exit code is `1` when a check fails, `2` for a wrong flag or check id, and `0` otherwise. The doctor reads the configuration and opens the database read-only. It does not start a server, create files or run migrations, so it is safe on a production host and before the first start.

Flags:

- **`--json`**: the report as JSON.
- **`--offline`**: skip outbound calls (SMTP and API key checks, the public URL, the time server, the S3 round trip).
- **`--send-test <email>`**: also send a real test email (check `email_send`).
- **`--only <id,id>`**: run only these [checks](#doctor-checks).
- **`--strict`**: exit `1` on warnings too.
- **`--no-color`**: plain output.
- **`--url <server>`**: check this machine's way to another server instead ([CLI: doctor](../reference/cli/server.md#doctor)).

## Doctor checks

Secrets are never part of a report. Checks name variables, files and hosts, and database URLs are shown with the password replaced.

Each check belongs to one area of the server: `configuration`, `security`, `database`, `storage`, `email`, `ai`, `network`, `backups` or `version`. Server admin › Health groups the checks by area; the JSON report has it as `area` ([The report](#the-report)).

### Setup

- **`node`**: Node.js 24 or newer. *Fix:* install Node 24.
- **`config`**: the variables parse (database URL, S3 settings, port, public URL, media URL). Unknown `SEPARE_*` names are a warning ("Unknown variables: …"), with a suggestion for a typo, such as `SEPARE_PUBLC_URL (did you mean SEPARE_PUBLIC_URL?)`. A name for a setting that lives in the Studio is unknown too ([Settings that are not variables](../reference/configuration.md#settings-that-are-not-variables)). The config file (`SEPARE_CONFIG`, else `separe.config.*` in the folder) is loaded as `serve` loads it, and a file that would stop the server fails the check, such as a `separe.config.ts` in a `"type": "commonjs"` package. *Fix:* the name or value in `.env`; for the config file, the step in the hint (rename it to `separe.config.mts`, or set `"type": "module"`).
- **`env_file`**: `.env` is readable only by its owner. World-readable fails, group-readable warns. *Fix:*

  ```bash
  chmod 600 .env
  ```

- **`data_dir`**: the data directory is writable, not writable by everyone, and not readable by other users on a public server. *Fix:*

  ```bash
  chmod 700 data
  ```

- **`secret_key`**: where the [secret key](#the-secret-key) comes from. `SEPARE_SECRET_KEY` needs at least 32 random-looking characters. The generated `secret.key` file is ok, with a note that backups of the data directory then contain the key. No key and no file yet is ok locally (the server generates it) and a warning on a public URL. A weak key is a warning locally and a failure on a public URL. *Fix:* for production, set `SEPARE_SECRET_KEY` in the environment, with the file's value or a new one on a new instance.
- **`setup_token`**: while there are no users, the setup token is strong and setup is finished soon. *Fix:* use a strong [token](#the-setup-token), finish setup, then remove `SEPARE_SETUP_TOKEN`.
- **`studio`**: the Studio is built (`admin/dist`); a warning when it is not. `@separecms/server` always includes it. *Fix:* in a checkout, `npm run build:admin`.

### Data

- **`database`**: SQLite or Postgres is reachable, with the round-trip time. *Fix:* start Postgres, or check `SEPARE_DATABASE_URL`.
- **`migrations`**: every migration of this version is applied, and the database records none that this version does not have. It says what is applied as `database status` does, such as "Up to date: the baseline of 0.251.0". `details` lists the applied, pending and unknown ones. [`separe-server database status`](../reference/cli/data.md#schema-migrations) prints the whole list.
  - **A warning:** "Restart the server to apply N migration(s)", with their names. The server applies them when it starts, so this only means it has not restarted since an upgrade. The same in the CLI and in Server admin › Health. *Fix:* restart the server.
  - **A failure:** the server would refuse the database (`database_schema_unknown`). It records migrations this version does not have (made by a newer Separe or by a build that is not a release), or its schema does not match the baseline or the squash record. *Fix:* upgrade Separe to the release that made the database, never downgrade a database; for an unknown schema, restore a backup made by a release.
  - **A migration that fails at start** stops the server with `migration_failed` in the log ([Database migrations](deployment.md#database-migrations)).
- **`postgres`**: skipped on SQLite. It warns about:
  - Postgres older than 14;
  - a role that cannot create tables in its schema ([Postgres role](storage.md#postgres-role));
  - a superuser role on a remote host;
  - a remote host without TLS (`sslmode=require`, or `SEPARE_DATABASE_CA`);
  - a connection pooler (ports 6432 and 6543, `pooler` and `pgbouncer` hosts). *Fix:* connect directly or in session mode ([Storage](storage.md)).

  A database whose collation is not `C` stays ok: the message names the collation and links to [Move an existing database to C](storage.md#move-an-existing-database-to-c).
- **`analytics`**: the database of the [analytics](analytics.md#keep-the-analytics-in-postgres). Always ok on SQLite. On Postgres it warns when the database does not answer (since when, how much waits in memory, what is missing), about missing rights, an old version, too few free connections, and a schema of another instance. It is never a failure, unless the setting itself is wrong: the content works without this database. *Fix:* start that database, or follow the hint.
- **`search`**: the full-text search engine. On Postgres it checks `pg_trgm`: without it search works, but typos are corrected only from words with the same first letters and words inside words are not found (a warning). *Fix:* `CREATE EXTENSION pg_trgm SCHEMA public;` as a superuser, then restart ([Search: Postgres](../guides/search.md#postgres)).
- **`media`**: the local media directory, or an S3 round trip (write, read, list and delete a probe object). *Fix:* check the bucket, the endpoint, the path style and the key's permissions.
- **`file_moves`**: files that have not followed their document's visibility yet ([Access control](../guides/access-control/private-content.md#when-a-file-move-fails)); `details.jobs` lists them. A warning when a move fails or is older than 10 minutes. A failure when a file of a document that became private can still be public. *Fix:* check the media storage, then retry in Server admin › Health, with `POST /v1/instance/file-moves/retry`, or restart.
- **`data_integrity`**: stored documents that hold data their project's schema does not describe, such as values of removed fields ([Data integrity](../guides/data-integrity.md)); `details.projects` lists them with counts per kind. A warning, never a failure. *Fix:* nothing is lost. List them in the Studio (Schema › Data check) or with the call the hint names, then clean up what is not needed.
- **`disk`**: free space where the data lives. A warning under 2 GB or 10 %, a failure under 512 MB or 2 %. *Fix:* free space. `SEPARE_IMAGE_CACHE_MB` caps the image cache.
- **`memory`**: the V8 heap the datasets need once they are loaded, against the heap limit ([Heap size and large datasets](performance-and-caching.md#heap-size-and-large-datasets)). The estimate comes from row counts and stored JSON sizes; no document is loaded.
  - **Ok** up to 75 % of the limit. **A warning** above 75 %: little room is left for queries, imports and growth. **A failure** above the limit: the server runs out of memory once it has loaded the datasets.
  - In the server (Server admin › Health, `GET /v1/instance/doctor`), the limit is the server's own. The CLI uses `--max-old-space-size` from `NODE_OPTIONS` in the environment or `.env`, else Node's default on this machine.
  - `details` has `estimateMb`, `limitMb`, `limitSource`, `recommendMb`, `setting`, `memoryMb` (the machine's or container's memory), the parts of the estimate and the largest datasets.
  - *Fix:* set the value the hint names in the server's environment, for example `NODE_OPTIONS=--max-old-space-size=8192` in `.env` for Docker Compose and systemd, then restart. The server never raises its heap itself.
- **`server_backups`**: [server backups](server-backups.md). Skipped while there is no schedule and no backup yet. Warns when there is no successful server backup, the last one failed, or the last success is older than twice the schedule's interval. *Fix:* Server admin › Backups, or `separe-server backup server create`. Also warns when the media are in an S3 bucket on this server (such as `--with storage`) without a copy off the server; `details.media` is `media_no_copy` or `media_copy_same_disk`. *Fix:* set **S3 media** to **Automatic** or **A full copy of the files**, and add a backup target off this server ([Media in S3](server-backups.md#media-in-s3)).
- **`backups`**: every active project has an enabled snapshot schedule, and none failed last time. *Fix:* Settings › Data › Backups ([Backups and migration](backups-and-migration.md)).
- **`rclone`**: rclone is installed (the Docker image includes it), with its version. Fails when SFTP, FTP/FTPS or rclone backup targets exist but rclone does not; skipped when nothing needs it. *Fix:* install rclone ([rclone.org/install](https://rclone.org/install/)) on the server's `PATH`.

### Sign-in

- **`single_sign_on`**: for every organization with [single sign-on](../guides/single-sign-on.md) on, the stored client secret opens with the server's secret key and the provider answers.
  - A problem is a failure where the organization requires single sign-on, otherwise a warning. Skipped when no organization uses it.
  - *Fix:* enter the client secret again in Organization settings › Single sign-on. When nobody gets in, turn it off on the server ([Locked out](../guides/single-sign-on.md#locked-out)).

### Email and AI

- **`email`**: the instance transport, used for invitations, password resets and every project that inherits it. SMTP connects and logs in; an API provider accepts the key. Nothing is sent.
  - The dev inbox (the default on a loopback URL) or printing to the log is fine locally and a warning on a public server.
  - *Fix:* set the transport in Server admin › Email ([Email](email.md)).
- **`project_email`**: each active project's own [email settings](email.md) and the outcome of its last email.
  - A provider with missing settings, or a last email that failed after the settings were last saved, is a warning. The message names the first such project, with its fix.
  - A project on Inherit is judged by its organization's transport (Organization settings › Email) when there is one, else by the server's.
  - Projects whose email stays on the server (dev inbox, log) are a warning on a public server.
  - `details.projects[]` has `{ id, name, mode, provider, inherited, sandbox, last, failed24h, message }` for each project.
  - *Fix:* Settings › Email › Delivery of the named project, then send a test email there.
- **`email_send`**: with `--send-test`, a real message is accepted. *Fix:* see `email`.
- **`ai`**: the LLM's keys work (a free call per provider: its model list, and for OpenRouter its `/key` endpoint). It checks the connections saved in Server admin › AI and those of every organization that has its own: the main provider and model and the number of fallbacks, with keys and header values masked (`…abcd`) in `details`. A custom endpoint without a model list is a warning. *Fix:* the key or base URL in Server admin › AI, then **Test connection** ([Server AI](../guides/ai/operations.md#doctor)).

### Network and version

- **`public_url`**: `SEPARE_PUBLIC_URL/healthz` answers and runs this version, over `https://` with HSTS for a public URL. *Fix:* DNS or the proxy. Add TLS with `separe init --with caddy`.
  - In Docker with a local address (an install on your computer), the address belongs to the host, so the check asks the server in its container on its own port instead. It warns when the address does not match the port Compose publishes (`SEPARE_HOST_PORT`), as after a restore of another install's backup. *Fix:* set the site address to `http://localhost:<SEPARE_HOST_PORT>` in **Server admin › Site address**.
- **`project_hosts`**: with a base domain, a random name under it resolves to this server, so the wildcard record `*.<domain>` exists. Skipped when project hosts are off. *Fix:* create the wildcard `A` record ([Project hosts](project-hosts.md#dns)).
- **`network`**: on a public server, the server does not listen on all interfaces outside a container, and `SEPARE_TRUSTED_PROXIES` is set behind TLS. Everywhere, `SEPARE_TRUSTED_PROXIES` has no entries the server ignores. A warning, never a failure. *Fix:* `SEPARE_HOST=127.0.0.1` or block the port, and `SEPARE_TRUSTED_PROXIES=loopback` (a proxy on the same machine) or `private` (Docker, a private network).
- **`geoip`**: when `SEPARE_GEOIP_DB` is set, the file is a readable country database, and it is at most two months old (a warning after that). Unset is fine: countries then come only from a trusted proxy's geo header. It runs with the full set of checks; `--only` does not take its id. *Fix:* download the current file and replace it ([Country database](deployment.md#country-database)).
- **`clock`**: the clock is within 5 s (warning) or 60 s (failure) of Postgres, the public URL or a public time source. 2FA codes, signed URLs and schedules depend on it. *Fix:* turn on NTP:

  ```bash
  timedatectl set-ntp true
  ```

- **`version`**: the running version against the daily [update check](deployment.md#learning-about-new-releases) and, in a checkout, the newest release tag. The update check is one anonymous request to the npm registry. It does not run with `--offline` or `SEPARE_UPDATE_CHECK=0`, and without an update source the check stays quiet. *Fix:* upgrade and restart ([Upgrading](deployment.md#upgrading)):

  ```bash
  # Installed from npm
  npx separe-server upgrade --dry-run
  npx separe-server upgrade

  # A checkout
  git checkout v<x.y.z> && npm ci && npm run build:admin

  # Docker on a server, installed by the install script (its host command)
  sudo separe-server upgrade --version v<x.y.z>
  ```

  The warning names the command for this install, and Server admin › Health lists each step to copy. A Docker server without the host command gets the install script's `curl` line ([The host command](install-script.md#the-host-command)).

## Instance health over HTTP and MCP

The server runs the same checks on itself:

- **Studio:** instance admins open **Server admin › Health**.
  - **The status** at the top: *Healthy*, *Needs attention* (warnings) or *Has problems* (failures), with the count of each result, the version and when the checks ran. **Run again** runs them again; *Skip network checks* runs them offline.
  - **Needs attention**: failures first, then warnings. Each one says what is wrong, why it matters and what to do, with a button to the Studio screen that fixes it when there is one, its guide, and the commands to copy under *On the command line*. The advice names the same screen as the button. A fix of several commands, such as an upgrade, is a numbered list of steps, each with its own copy button.
  - **Passed checks** and **Skipped**: collapsed, grouped by area. A skipped check says why it did not run.
- **HTTP:** instance admins, and [instance tokens](../guides/access-control/tokens.md#instance-tokens) with the scope `ops`; others get `401` or `403`. The response is the JSON report, with `where: "server"`.

  ```http
  GET /v1/instance/doctor?offline=1&only=database,email
  ```

- **MCP:** the read-only tool `get_instance_status { part: "health", checks? }`, for personal agent tokens of instance admins and `ops` instance tokens. It runs the checks without outbound calls. The fixes are host operations, so an agent reports them to a person.

Run by the server, `migrations` warns when anything is pending (an upgrade installed without a restart). `public_url` fetches the server's own public URL, which also tests DNS and the proxy from inside.

### The report

`separe-server doctor --json`, `GET /v1/instance/doctor` and MCP `get_instance_status { part: "health" }` answer the same report:

```text
{ ok, version, where, generatedAt, summary: { ok, warn, fail, skip },
  areas: [{ id, title }],
  checks: [{ id, title, area, status, message, hint?, why?, docs?, screen?, links?, call?, commands?, details?, ms? }] }
```

- **`ok`**: no check failed.
- **`areas`**: the areas in display order, with their titles.
- **`area`**: the part of the server the check is about.
- **`status`**: `ok`, `warn`, `fail` or `skip`.
- **`message`**: what the check found, in one sentence.
- **`hint`**: what to do, in one line, when something is wrong.
- **`why`**: why it matters, in one sentence. Only on warnings and failures.
- **`docs`**: the guide, as a path in the docs, such as `docs/self-hosting/email.md`. The Studio opens it in Help.
- **`screen`**: the Studio screen that fixes it, as `{ label, path }`, such as `{ "label": "Server admin › Email", "path": "/instance/email" }`. The path is under `/admin`. Only on warnings and failures, and only when such a screen exists.
- **`links`**: one Studio screen for each affected item, such as each project without a backup schedule, as `{ label, path, note? }`.
- **`call`**: a call of the HTTP API that fixes it, as `{ label, method, path }`. Today only `file_moves` has one (**Retry now**). It answers `{ message, status }`.
- **`commands`**: the shell commands of the hint, to copy and run on the server.
- **`details`**: the facts of each check, described under [Doctor checks](#doctor-checks).

An agent reports `screen`, `commands` and `hint` to a person; the fixes are host operations or screens of the Studio.

## The Studio setup wizard

The first visit to an instance without users opens the setup wizard at `/admin/setup`. It asks only for what cannot wait, in three steps:

1. **Setup token.** The wizard checks it before anything else and says where to find it: the installer's end screen, the server log, or `.env` when `separe init` wrote it.
2. **Your account:** your name, email and password, with a strength meter. Easy passwords are refused.
3. **Site address.** The wizard shows the address the server answers at, such as `https://203.0.113.7`.
   - Enter the domain and choose **Check**: it proves DNS and the way in, and names the cause when it fails.
   - After a check, **Skip the checks** and **Skip the certificate** are there for a proxy in front.
   - **Use this domain** gets the certificate and switches. Then open the new address within 10 minutes: you stay signed in and land on the dashboard.
   - **Keep the current address** finishes the wizard without a change. Add the domain later under **Server admin › Site address**. See [Site address](site-address.md).

Then the dashboard opens. A reload during step 3, or the next sign-in of an instance admin, opens the wizard again until it is finished.

### What the wizard leaves for later

Email, your first project and backups are not wizard steps. They are items of the server's **Getting started** checklist, which instance admins see at the top of the organization dashboard (**Projects**):

- **Give the server its address:** done when the wizard set or kept the address, when `SEPARE_PUBLIC_URL` sets it, or when the address is not a local one. Opens **Server admin › Site address**.
- **Send real email:** done when the server's transport delivers. Opens **Server admin › Email** ([Email](email.md#server-email)).
- **Create your first project:** opens [New project](../guides/projects.md#new-projects), with [Let an agent create it](../guides/projects.md#let-an-agent-create-the-project) beside the form.
- **Schedule server backups:** opens **Server admin › Backups › Settings**. See [Server backups](server-backups.md).

The checklist is computed from the server's state, so nothing is ticked by hand. The **×** hides it for you. Each project has its own [Getting started checklist](../guides/projects.md#getting-started-checklist) on its dashboard.

Agents do the same without the Studio:

- **What is left:** MCP `get_instance_status { part: "setup" }`, or `GET /v1/instance/setup` (`checklist`).
- **Site address:** `PUT /v1/instance/site-address` (agents: `call_api`).
- **Email:** Studio only for the transport ([Agent boundaries](../reference/permissions.md#agent-boundaries)). MCP `get_settings` with `scope: "instance"`, section `email`, reads it.
- **Project:** MCP `create_project`.
- **Backups:** MCP `update_settings` with `scope: "instance"`, section `backups`, for example:

  ```json
  { "frequency": "daily" }
  ```

The account the wizard creates is an instance admin, the superadmin of every [organization](../guides/organizations.md). It is also the administrator of the [default organization](../guides/projects.md#the-default-organization), which the first project joins.

For scripts:

- `POST /v1/auth/setup` creates the first admin. It also accepts `projectName` (and `dataset`) to create the first project in the same call, and `wizard: true` to open the wizard's site address step.
- `POST /v1/auth/setup/check` checks a token alone.
- `GET /v1/auth/status` says where the token is: `setup.tokenSource` (`file`, `env` or `log`), `setup.runsIn` (`docker`, `systemd` or `other`) and `setup.hint`, the sentence the Studio shows. A wrong token (`403 invalid_setup_token`) carries the same hint.
- `PATCH /v1/instance/setup` marks the site step and finishes the wizard. Without a wizard it answers `409 wizard_not_started`.

## New projects

Creating projects (in the Studio, from the command line, over the API or with an agent), the default organization, the projects home and the Getting started checklist are on [Projects](../guides/projects.md).

## Errors

- **`init_invalid_config`** (where: `separe init`): Bad flags or config values. `details.errors[]` lists `{ path, message }`.
- **`init_env_exists`** (where: `separe init`): `.env` exists. Pass `--force` (a backup is kept) or use another `--dir`.
- **`init_file_exists`** (where: `separe init`): A deployment file exists. Pass `--force` or use another `--dir`.
- **`init_check_failed`** (where: `separe init`): A live test failed. `details.tests[]` has each result. Fix it, or pass `--no-test`.
- **`init_failed`** (where: `separe init`): An unexpected error. Nothing is half-written, because `.env` is written last.
- **`setup_token_weak`** (where: Server start): A weak `SEPARE_SETUP_TOKEN` on a public URL. Unset it, or [make a strong one](#the-setup-token).
- **`bad_request`** (where: `create_project`): No name, a name over 120 characters, or an unknown input (`details.unknown`).
- **`organization_required`** (where: `create_project`): You belong to several organizations. Pass `organizationId` (`details.organizations`).
- **`quota_exceeded`** (where: `create_project`): The organization's `projects` quota is used up (`409`). Only an instance admin changes quotas.
- **`invalid_dataset`** (where: `create_project`, setup): A dataset name with characters other than lowercase letters, digits, `-` and `_`.
- **`invalid_time_zone`** (where: Project settings): Use an IANA time zone, like `Europe/Bratislava`.
- **`unknown_check`** (where: Doctor over HTTP): A check id that does not exist. `details.checks` lists them.
- **`onboarding_needs_user`** (where: Onboarding): Dismissing is per person. Use a session or a personal agent token.
- **`wizard_not_started`** (where: `PATCH /v1/instance/setup`): The first-run wizard was not started on this server (`409`). The Getting started checklist needs no wizard.

`create_project` errors come from both `POST /v1/projects` and the MCP tool. `invalid_dataset` also comes from `POST /v1/auth/setup`, `invalid_time_zone` from `PATCH /v1/projects/:id` (`settings.timeZone`), `unknown_check` from `GET /v1/instance/doctor?only=` and `onboarding_needs_user` from `PUT /v1/projects/:id/onboarding`.
