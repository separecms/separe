---
updated: 2026-12-19
---

# The command line

Separe has two command-line tools. This guide shows which one to use, how a command finds your server, and the commands you run most as a website developer, an operator or a coding agent.

Every command and flag is in the [CLI reference](../reference/cli.md). To add Separe to a website that already runs, read [Add Separe to an existing website](../getting-started/existing-website.md).

![separe with no arguments on a dark terminal: the mark in sky blue half blocks beside "Separe", the version and the tagline, then the client commands with their names in sky blue](../images/cli-help.webp)

## Two CLIs, one command set

The rule of thumb: **if you build a website, install `separe`. If you run Separe, you have `separe-server`.**

```bash
# A website or plugin repository: npx separe <command>
npm install --save-dev separe

# A new server project: npx separe-server <command>, npm start, npm run doctor
npm create separe my-cms
```

- **`separe`** comes with the [`separe`](../getting-started/ecosystem.md#npm-packages) package: the SDK, with no server code and no dependencies. Run it in a website or plugin repository. It talks to a running server over HTTP.
  - `deploy` and `pull`: the schema, settings, automations and dictionary of the repository, and the routing and firewall snapshots.
  - Schema and Structure as code, TypeScript types, documents and media uploads, CORS origins.
  - `login` and `agents`: the MCP setup and the skills of your coding agents.
  - Datasets, project snapshots and field renames over HTTP.
  - `api` for any HTTP route, and a remote `doctor`.
- **`separe-server`** comes with `@separecms/server`. Run it on the server, in a container, or in CI next to the server. It does everything above, plus the server itself: `init`, `serve`, `demo`, `upgrade`, `instance` (address, modules, sign-in methods, storage moves), users and tokens, server backups, content migrations, the database and the firewall.

Both take `--help` on any command and are released with the same version. Where `@separecms/server` is installed, `separe` hands every command to it, so `npx separe init` works in a server project too.

In a checkout of this repository, run the full CLI from the sources:

```bash
npm run separe -- <command>
```

### npm, npx, pnpm, yarn and bun

The commands in these docs use npm. Every package manager runs the same packages. The CLIs are Node programs and need Node.js 24 or newer, whichever one starts them.

| npm | pnpm | yarn | bun |
|---|---|---|---|
| `npm create separe` | `pnpm create separe` | `yarn create separe` | `bun create separe` |
| `npm install separe` | `pnpm add separe` | `yarn add separe` | `bun add separe` |
| `npx separe <command>` | `pnpm exec separe <command>` | `yarn separe <command>` | `bunx separe <command>` |

To run one command without installing the package, npm has:

```bash
npx -p @separecms/server separe-server <command>
```

The others have `pnpm dlx`, `yarn dlx` (Yarn 2 and newer) and `bunx`, each with its own option to name the package.

Each `create` command runs the `create-separe` package. It installs `@separecms/server` with the package manager that started it. `--package-manager npm|pnpm|yarn|bun` picks another. With npm, flags for the setup go after `--`:

```bash
npm create separe my-cms -- --yes
```

## How a command finds your server

Commands that talk to a server need three things: the server's URL, the project and a token. They look in this order and take the first value they find ([target order](../reference/cli.md#target-order)):

1. the flags `--url`, `--project` and `--token`;
2. `separe.config.ts` in the current folder: `api.url`, `projectId` and `api.tokenEnv`;
3. the environment and the `.env.local` and `.env` files: `SEPARE_URL`, `SEPARE_PROJECT_ID`, `SEPARE_TOKEN`;
4. for the token, your stored login from `separe login`.

So a website keeps the URL and project in `.env.local`, signs in once, and runs every command without flags.

On the server, `separe-server` commands without `--url` open the local data directory (`SEPARE_DATA_DIR`) directly and act as the instance admin.

### Sign in once

```bash
npx separe login --url https://cms.example.com
```

1. `login` opens the browser.
2. You choose the project (or organization) the CLI may use.
3. The login is stored per server in `~/.config/separe/credentials.json`, readable only by you. Later commands use it whenever no token is set.

Without a browser on this machine, add `--no-browser` and open the printed URL elsewhere.

![separe login --no-browser: the two-line mark and "Sign in to", then the authorization URL to open in a browser](../images/cli-login.webp)

Check who you are and what you may do, or revoke the login:

```bash
npx separe whoami
npx separe logout
```

In CI, use a token instead. Create one in the Studio ([Tokens](access-control/tokens.md#tokens)), or on the server:

```bash
npx separe-server tokens create --project <id> --role developer
```

Set it as `SEPARE_TOKEN` in the job.

## For website developers

The everyday loop is schema as code, types and queries:

```bash
npx separe schema diff                 # what would change on the server
npx separe schema deploy --dry-run     # the same, as the deploy would report it
npx separe schema deploy               # apply separe.config.ts (schema and Structure)
npx separe typegen --out separe.types.ts --queries "src/**/*.ts"
npx separe documents query '*[_type == "post"][0...3]{title, slug}'
```

`separe deploy` makes the server match the whole repository: the schema, the settings file, the automations in `automations/` and the dictionary keys of the code. It checks every part before it saves one:

```bash
npx separe deploy --dry-run            # every part; --exit-code makes it a CI gate
npx separe deploy
```

![separe schema deploy --dry-run in a website folder: the config file, the server and project, no schema changes, the Structure that would be updated and "Dry run: nothing was saved"](../images/cli-schema-deploy.webp)

Also useful:

- **Check the way from this machine to the server**: health, versions, project and a test query.

  ```bash
  npx separe doctor
  ```

- **Script content**: create, patch, publish and delete documents, and upload media, with an `editor` token ([documents](../reference/cli/content.md#documents), [media](../reference/cli/content.md#media)). Each `documents` command is one transaction, and `--dry-run` saves nothing:

  ```bash
  npx separe documents create posts.ndjson --dry-run
  npx separe documents patch drafts.post-1 --set title="Hello, world"
  npx separe documents publish post-1
  npx separe media upload hero.jpg --alt "The harbour at dusk"
  ```

- **Let a new frontend origin call the API from the browser** (admin token):

  ```bash
  npx separe cors add https://www.example.com
  ```

- **Keep the project's settings, plugin options, roles and webhooks in the repository**, and apply them to another project (admin token; [Project settings as code](settings-as-code.md)):

  ```bash
  npx separe pull settings
  npx separe deploy --only settings --dry-run
  ```

- **Pull the routing snapshot** for the Next.js proxy, or the firewall rules for the website:

  ```bash
  npx separe pull routes
  npx separe pull firewall
  ```

- **Call any HTTP route**. A path without a leading slash is under `/v1/projects/<project>/`:

  ```bash
  npx separe api GET datasets
  ```

- **Move selected documents and their media** to another project. With an admin token for each project:

  ```bash
  npx separe dataset export production \
    --ids post-1,post-2 --references direct --out posts.tar.gz
  npx separe dataset import posts.tar.gz \
    --dataset production --conflict skip --dry-run
  ```

Guides for the loop: [Quick start](../getting-started/quick-start.md), [Content modeling](content-modeling.md), [TypeScript types](typescript.md), [Querying cookbook](querying.md).

## For operators

Set up, run and check a server:

```bash
npx separe-server init      # four questions; writes .env, the first admin and project, a starter schema
npx separe-server serve     # start the server (npm start in a project made by npm create separe)
npx separe-server doctor    # configuration, storage, email, URL, clock, disk, backups
npx separe-server upgrade   # upgrade an npm install; prints the steps for Docker and checkouts
```

- `init --yes` with flags runs without questions, for CI and agents.
- `init --dry-run` shows what it would write.

![separe-server init --yes --dry-run on a terminal: the six-line mark and "Set up a new instance", then the files it would write, the admin and project it would create, the .env with secrets hidden and the next steps](../images/cli-init.webp)

`doctor` exits `1` when a check fails, so it works as a health gate in deployment scripts. `--json` gives the same report to machines.

![separe-server doctor on a terminal: the two-line mark and "doctor" with the version, then one line per check with a green tick, an amber warning with its fix, or a muted dash, and the summary](../images/cli-doctor.webp)

Data operations run on the server, or remotely with `--url` and an admin token:

```bash
# A dataset with its assets, and its import elsewhere (also Sanity exports)
npx separe-server dataset export production --project <id> --out production.tar.gz
npx separe-server dataset import production.tar.gz --project <id> --dry-run

# Promote staging to production
npx separe-server dataset promote --project <id> --from staging --to production --dry-run

# Snapshots: create, list, show, restore, schedule, send
npx separe-server backup create --label "before redesign"

# Content migrations
npx separe-server migration run migrations/split-name.js --dry-run

# Media to S3 (or the database to Postgres)
npx separe-server instance move --to s3 --from local:data/blobs --dry-run

# Users, and API tokens with tokens create
npx separe-server users create --email you@example.com --password … --admin
```

The server itself:

```bash
npx separe-server instance                     # the address, the modules and the sign-in methods
npx separe-server instance on automations      # turn a module on for the whole server
npx separe-server database status              # migrations, maintenance and the search index
npx separe-server firewall                     # the curated lists and every ban
```

Details: [Backups and migration](../self-hosting/backups-and-migration.md).

![separe-server dataset export: the datasets, documents, drafts and asset files exported and the archive written](../images/cli-dataset-export.webp)

More reading:

- [Install and configure](../self-hosting/install-and-configure.md) and [Deployment](../self-hosting/deployment.md).
- Running these on your computer, including reset and reseed: [Run Separe locally](../self-hosting/local.md).
- On a VPS, step by step: [Server providers](../self-hosting/providers/README.md).

## For coding agents

Agents use the same CLI, plus two commands that connect them to Separe:

```bash
npx separe login --url https://cms.example.com   # sign in once
npx separe agents                                # add the MCP server to your agents and install the client skills
npx separe agents mcp --dry-run                  # what it would add to Claude Code, Cursor, VS Code, Codex and others
npx separe agents skills                         # only the client skills, into .claude/skills
```

`separe agents` writes only the server's MCP URL. Each agent then signs in with OAuth on its own. `--scope project` writes the project files to commit for the team, such as `.mcp.json`, `.cursor/mcp.json` and `.vscode/mcp.json`, for the agents the repository uses (their file is already there, or their program is installed). `--client all` writes the file of every agent.

![separe agents mcp --dry-run: for Claude Code the command it would run, for Cursor and VS Code the file and the entry it would add, and "Dry run: nothing was written"](../images/cli-mcp-configure.webp)

For scripts and agents, prefer `--json` where a command has it.

- The output is a stable JSON document.
- Errors come as `{ "error": { "code", "message", "hint" } }`, and the `hint` names the next step.
- Risky writes take `--dry-run`.

Full walkthrough: [Quickstart: AI coding agents](../getting-started/ai-coding-agents.md).

## Output, colour and the banner

On a terminal, the CLI opens with the Separe mark drawn in half blocks. It is six lines for help and `init`, and two for `doctor`, `login` and `serve`. Status glyphs, URLs and command names are coloured in the [brand palette](../../brand/README.md#command-line).

- Piped output, `--json`, `NO_COLOR`, `--no-color` and `TERM=dumb` print plain text with no banner. Scripts see exactly the text in these docs.
- `FORCE_COLOR=1|2|3` forces colour into a pipe. It never adds the banner, and never colours JSON.

Details: [CLI reference: Colour](../reference/cli.md#colour) and [Banner](../reference/cli.md#banner).

The screenshots on this page are real output, made by `node scripts/cli-screenshots.mjs` against a demo server.
