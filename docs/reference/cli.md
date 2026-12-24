---
updated: 2026-12-24
---

# CLI reference

Every command and flag of the Separe CLI. For a task-oriented tour, read the [CLI guide](../guides/cli.md).

Separe has two commands:

- **`separe`**, from the [`separe` package](../getting-started/ecosystem.md#npm-packages): what a website, frontend or plugin repository runs. Connect to a server and your coding agents, deploy the schema, settings, automations and dictionary, generate types, work with documents, media and any API route, and copy or back up a project over HTTP. It never contains server code.
- **`separe-server`**, from `@separecms/server`: the full CLI. It sets up and starts the server and runs everything you do on it from a terminal or CI. It includes every command of `separe`.

In prose, this reference writes every command as `separe <command>`. The examples show how to run it ([Running the CLI](#running-the-cli)):

```bash
npx separe <command>          # the commands of the separe package, in a website
npx separe-server <command>   # the server's own commands
```

**On this page**

- [Pages](#pages)
- [Command overview](#command-overview)
- [Running the CLI](#running-the-cli)
- [Global options](#global-options)
- [The start screen](#the-start-screen)
- [Help pages](#help-pages)
- [The separe command](#the-separe-command)
- [Remote and local targets](#remote-and-local-targets)
- [Errors](#errors)
- [Output for scripts and agents](#output-for-scripts-and-agents)

## Pages

- [CLI: setting up and running a server](cli/server.md): `init`, `doctor`, `serve`, `demo`, `upgrade`, `updater`, `instance`, `project`, `users`, `tokens`, `cors`, `firewall` and `embeds`.
- [CLI: code and content](cli/content.md): `deploy`, `pull`, `schema`, `typegen`, `documents`, `media`, `digest` and `api`.
- [CLI: datasets, backups and the database](cli/data.md): `dataset`, `backup`, `migration` and `database`.
- [CLI: login and coding agents](cli/login-and-agents.md): `login`, `logout`, `whoami`, `agents` and `help`.

## Command overview

`separe-server --help` lists every command in four groups. Each command's page has its subcommands and flags.

**Start**: set up a server, check it, try it, keep it current.

- [`separe init`](cli/server.md#init): set up this server: `.env`, the database, the first admin and project.
- [`separe serve`](cli/server.md#serve): start the server.
- [`separe doctor`](cli/server.md#doctor): check this server; with `--url`, the way to another one.
- [`separe demo`](cli/server.md#demo): the Demo site on this server. [`separe demo website`](cli/server.md#demo-website): its Next.js website, set up and started.
- [`separe upgrade`](cli/server.md#upgrade): upgrade this server, or roll the upgrade back.

**Website and code**: what a website or plugin repository runs.

- [`separe login`](cli/login-and-agents.md#login), [`separe logout`, `separe whoami`](cli/login-and-agents.md#logout-and-whoami): sign in through the browser, sign out, show who the stored login is.
- [`separe agents`](cli/login-and-agents.md#agents), `separe agents mcp|skills`: add Separe to your coding agents: the MCP server and the skills.
- [`separe schema diff|deploy|pull`](cli/content.md#schema): the schema, the Structure and the dashboard as code.
- [`separe deploy`](cli/content.md#deploy): the schema, settings, automations and dictionary of this repository to the server.
- [`separe pull settings|automations|routes|firewall`](cli/content.md#pull): the server's parts as files of this repository.
- [`separe typegen`](cli/content.md#typegen): TypeScript types for the schema and your queries.
- [`separe graphql schema`](cli/content.md#graphql): the GraphQL schema of a project, as text.
- [`separe documents`](cli/content.md#documents): query, get, create, patch, publish, unpublish, delete; `validate` on the server.
- [`separe media upload`](cli/content.md#media): upload files to the media library.
- [`separe cors list|add|remove`](cli/server.md#cors): the browser origins allowed to call the API.
- [`separe digest list|preview|send`](cli/content.md#digest): the scheduled email digests of a project, an organization or the server.
- [`separe api`](cli/content.md#api): call any HTTP route.

**Data**: copy, back up and migrate a project.

- [`separe dataset list|export|import|promote`](cli/data.md#dataset): datasets, also from Sanity, NDJSON and Notion.
- [`separe backup create|list|show|delete|restore|prune|send|targets|schedule|server`](cli/data.md#backup): project snapshots, their targets and schedules, and backups of the whole server.
- [`separe migration run|rename-field|import-acf`](cli/data.md#migration): content migrations, field renames, ACF imports.

**Server**: run the server.

- [`separe instance`](cli/server.md#instance), `separe instance on|off|address|base-domain|move`: the address, modules and sign-in methods on or off, and moving the storage.
- [`separe organizations sso`](cli/server.md#organizations), `separe organizations sso off <organization>`: the single sign-on of each organization, and turning it off when nobody gets in.
- [`separe project create|list`](cli/server.md#project): create and list projects.
- [`separe tokens create|list|revoke`](cli/server.md#tokens): project, personal and instance tokens.
- [`separe users create|reset-link`](cli/server.md#users): create a user; a one-time password link.
- [`separe database status|optimize|check|vacuum|reindex|unlock|rebuild-search`](cli/data.md#database): the status, maintenance and the search index.
- [`separe updater serve|status`](cli/server.md#updater): the optional updater of a Docker install, which updates the server when an instance admin asks in the Studio.
- [`separe firewall`](cli/server.md#firewall), `separe firewall block|unblock|update-lists`: bans, blocks and the curated lists.
- [`separe embeds refresh`](cli/server.md#embeds): re-resolve stale embed previews (cron).

### The client CLI

`separe --help` in a website lists the commands of the `separe` package in its own four groups. They run over HTTP ([The separe command](#the-separe-command)).

- **Connect**: `doctor` (the way to the server), `login`, `logout`, `whoami`, `agents`.
- **Code**: `schema`, `deploy`, `pull`, `typegen`.
- **Content**: `demo website`, `documents` (all but `validate`), `media`, `cors`, `digest`, `api`.
- **Data**: `dataset`, `backup` (`create`, `list`, `show`, `delete`, `restore`, `prune`, `send`), `migration rename-field`.

Over HTTP these commands meet the [agent boundaries](permissions.md#agent-boundaries) like any token: a Studio-only change answers `studio_only` (deleting, restoring and pruning backups, tokens), and `cors add|remove`, `deploy --only settings` and `dataset promote` wait for a person's approval in the project's Inbox (`202` with the held request).

Every other command and subcommand runs where the server is installed.

## Running the CLI

**A website or plugin repository.** Install the `separe` package (a dev dependency in a plugin repository), then run the client CLI:

```bash
npm install separe
npx separe <command>
```

**A server set up with `npm create separe`.** `@separecms/server` is a dependency of the project ([create-separe](../self-hosting/install-and-configure.md#create-separe)):

```bash
npx separe-server <command>
```

**Any other server install:**

```bash
npm install @separecms/server
npx separe-server <command>
```

**The Docker image.** The image runs `@separecms/server` ([Deployment](../self-hosting/deployment.md#docker)):

```bash
docker compose exec separe separe-server <command>
docker run --rm -v separe-data:/data <image> <command>
```

**A checkout of this repository.** The full CLI runs from the TypeScript sources (Node 24):

```bash
npm run separe -- <command>
node src/cli.ts <command>
```

pnpm, yarn and bun run the same packages: [CLI guide: npm, npx, pnpm, yarn and bun](../guides/cli.md#npm-npx-pnpm-yarn-and-bun).

### The rule for commands in these docs

- `npm create separe` creates a server (the same as `npx create-separe`).
- `npx separe <command>` runs the client CLI, in a website or plugin repository.
- `npx separe-server <command>` runs the server CLI, where `@separecms/server` is installed.
- `npm run separe -- <command>` is only for a checkout of the Separe repository.

Where `@separecms/server` is not installed, fetch it for one command:

```bash
npx -p @separecms/server separe-server <command>
```

`npx separe-server` alone, outside such a folder, asks npm for a package named `separe-server`.

Started as `separe-server`, the CLI writes its help, its `Next:` lines and its messages with `separe-server <command>`, so a copied line runs. A website-side command written as `npx separe <command>` keeps that name.

### The hand-over to separe-server

Where `@separecms/server` is installed (a server project, the Docker image), `separe` hands every command to `separe-server`. So `npx separe init` and `npx separe serve` work there as well.

To run the client CLI anyway, for example to test what a website sees:

```bash
SEPARE_CLIENT_ONLY=1 npx separe <command>
```

`separe --version` and `separe-server --version` print the version. The two packages are always released with the same one.

### npm scripts

- In a checkout: `npm start` (`serve`), `npm run dev` (`serve` with `--watch`) and `npm run demo` (`demo`).
- In a project made by `npm create separe`: `npm start` (`separe-server serve`) and `npm run doctor`.

### Environment and .env files

Every command reads the [environment variables](configuration.md#environment-variables), so `SEPARE_DATA_DIR` and `SEPARE_PORT` apply to all of them.

Before it runs, a command reads a `.env` file. Variables already set in the environment win ([The .env file](../self-hosting/install-and-configure.md#the-env-file)).

- Website-side commands (the ones `separe` runs: `schema`, `deploy`, `pull`, `typegen`, `documents`, `login`, `whoami`, `agents`, `doctor --url`, `dataset --url`, …) read `./.env.local`, then `./.env`, in both CLIs. The first file that sets a variable wins, as in Next.js. So `npx separe deploy` in a server folder, which runs the server CLI, finds the same `SEPARE_TOKEN` as in a website folder.
- Server commands (`serve`, `demo`, `doctor` without `--url`, `dataset` and `backup` without `--url`, …) read only `./.env`. `init` reads neither.
- `SEPARE_ENV_FILE=<path>` makes both read only that file instead. `SEPARE_ENV_FILE=none` turns the loading off.

A website keeps `SEPARE_URL`, `SEPARE_PROJECT_ID` and `SEPARE_TOKEN` in either file, and runs commands with no flags:

```bash
npx separe typegen
npx separe deploy
```

After [`separe login`](cli/login-and-agents.md#login), `SEPARE_TOKEN` can stay out of the file.

## Global options

The options every command takes. `separe --help` lists them once; the command pages do not repeat them.

- **`--url <server>`**, **`--project <id>`**, **`--token <token>`**: the server, the project and the credential ([Remote and local targets](#remote-and-local-targets)).
- **`--dataset <name>`**: the dataset. Default `SEPARE_DATASET`, the config's `dataset`, or the project's default dataset.
- **`--config <file>`**: the `separe.config.*` to read. Default: the one in this directory.
- **`--json`**: print the result, or the error, as JSON ([Output for scripts and agents](#output-for-scripts-and-agents)).
- **`--dry-run`**: show what would change. Nothing is written. A subcommand that has no dry run refuses the flag (`bad_flag`) and runs nothing.
- **`--yes`**, **`-y`**: confirm a destructive command ([Confirmations](#confirmations)).
- **`--no-color`**: plain output ([Colour](#colour)).
- **`--help`**, **`-h`**: print the command's page ([Help pages](#help-pages)). It never runs the command.

A command takes an option only where it means something; elsewhere it is an unknown flag. The client CLI has no `--dry-run` and `--yes` in its list, because its commands that write take them on their own pages.

Checks:

- **Unknown flags.** A flag a command does not know is an error, before anything runs. The error names the closest flag:

  ```text
  ✖ Unknown flag --keep-lst
    Next: Did you mean --keep-last? --help lists the flags
    unknown_flag
  ```

- **`--json` without JSON output.** A command that has no JSON output refuses `--json` the same way, with a message that says so:

  ```text
  ✖ This command has no JSON output: --json is not one of its flags
    Next: Leave out --json; the commands with JSON output are listed in docs/reference/cli.md (Output for scripts and agents)
    unknown_flag
  ```

- **A flag of another subcommand.** It is an error before anything runs, and the `Next:` line names the subcommands that take it:

  ```text
  ✖ separe backup delete does not take --dry-run
    Next: --dry-run is for backup restore, backup send; separe backup --help lists
          the flags
    bad_flag
  ```

- **Bad values.** A flag that needs a value and has none (`--out` at the end), or a value of the wrong kind, is an error before anything runs (`bad_flag`). A number flag such as `--limit`, `--older-than-days` or `--keep-last` must be a whole number:

  ```text
  ✖ --keep-last must be a whole number of at least 0, got "abc"
    Next: Pass --keep-last <n>, e.g. --keep-last 1
    bad_flag
  ```

- **Command groups.** A group without a subcommand (`separe backup`) prints its help and exits `1`. A subcommand it does not know is an error (`unknown_command`) whose `Next:` line names the right command, or `separe <command> --help`. `--help` prints the help and exits `0`.

Exit codes: `0` when the command succeeded, `1` on an error. Some commands exit `2` for a flag error or a blocked step; their sections say so. A script treats every code but `0` as a failure.

### Confirmations

A command that deletes or overwrites data without a safety copy, or that the owner marked as destructive, runs only when it is confirmed:

- `backup delete`, `backup prune` and `backup restore`;
- `backup server restore`;
- `dataset import --conflict overwrite` and `dataset promote --delete-missing`;
- `deploy` when the settings part changes something;
- the `database` actions that `database status` marks heavy (`vacuum` on SQLite, `vacuum --full` on Postgres, and `reindex`);
- `upgrade` and `upgrade --rollback`.

How it is confirmed:

- `--yes` confirms it. Cron jobs, CI steps and agents pass it.
- On a terminal, without `--yes`, the command asks first and names what it deletes or overwrites. Any answer but `y` or `yes` cancels it: nothing changes and the exit code is `1`.
- Without a terminal and without `--yes`, or with `--json`, it stops before it changes anything: exit code `1`, error `confirmation_required`, with a `Next:` line that adds `--yes`.
- `--dry-run` never asks, because it changes nothing.

## The start screen

On a terminal, bare `separe` and `separe-server` (or `help`) open with the [banner](#banner), then one block that says where you are and the one next step, then the commands.

The server CLI says whether this directory has a setup (a `.env`):

```text
  This directory has a setup (.env).
  Next:     separe serve
  Studio:   http://localhost:4400/admin/
```

```text
  No setup in this directory yet.
  Next:     separe init
  Try it:   separe demo, then separe serve
```

The client CLI shows the server, the project and the login it would use, from `SEPARE_URL`, `separe.config.*` or the only stored login ([Target order](#target-order)):

```text
  Server:   https://cms.example.com
  Project:  7cr5wa0e, dataset production
  Login:    you@example.com
  Next:     separe deploy --dry-run
```

- Without a login or a token, the next step is `separe login --url <server>`.
- Without a project, it is `separe whoami`, which lists your projects.
- With no server at all, it says so:

  ```text
    Not connected yet.
    Next:     separe login --url https://cms.example.com
    Or:       npm create separe (a new server)
  ```

Piped output and `--help` print the command list alone.

## Help pages

`--help` prints the same page layout for every command of both CLIs:

- **The title**: what the command is for, on the first line, then a short description.
- **Usage**: each form of the command, with what it does on the line below.
- **Options**: each flag with its description in a second column.
- **Examples**: commands to copy, never wrapped.
- **Advanced**: rescue and maintainer flags (`--force`, `--from`, `--ref`, `--skip-checks`, …), out of the first screen.
- **Target**: one line at the end: what the command talks to. A server (`--url`, `--project`, `--token` and where they come from), or this machine's server (its data directory).

A section the command does not need (Options, Examples, Advanced) is left out; Usage and Target are always there. The options every command takes are not repeated ([Global options](#global-options)). The client CLI's page shows only what `separe` runs.

```text
$ separe cors --help
CORS origins: the browser origins allowed to call the API

Usage
  separe cors list
    the allowed origins
  separe cors add <origin> [--credentials]
    allow an origin, e.g. https://www.example.com, or * for any origin
  separe cors remove <origin|id>
    remove an origin

Options
  --credentials  add: allow requests with credentials (cookies)

Examples
  separe cors add https://www.example.com
  separe cors list

Target: --url, --project and --token (an admin token), else separe.config.*,
  SEPARE_URL, SEPARE_PROJECT_ID and SEPARE_TOKEN, else your login (docs: CLI ›
  Targets).
```

## The separe command

`separe` runs the commands of [the client CLI](#the-client-cli), always over HTTP. It finds the server in the [target order](#target-order).

```bash
npx separe --help
npx separe typegen --help
```

Every other command runs where the server is installed. So do the subcommands `documents validate`, `backup targets`, `backup schedule`, `backup server`, `migration run` and `migration import-acf`. `separe` names the place and exits `1` (error code `server_only`):

```text
✖ separe backup server runs where the Separe server is installed; this is the
  separe package (website and plugin commands)
  Next: Run npx separe-server backup server where @separecms/server is installed
        (npm install @separecms/server; a new server: npm create separe; or the
        Docker image)
  server_only
```

A client command without a server would work on this machine's data directory, which needs the server's code. It stops with the same code. Pass `--url`, `--project` and `--token`, or run it with `separe-server`.

In a server project, the [hand-over](#the-hand-over-to-separe-server) applies first, so there `separe` runs every command.

### The engine is not in the separe package

The `separe` package holds no server code: the query engine, schema validation and the type generator are part of `@separecms/server` ([Licensing](../../LICENSING.md#license-map)). So a few commands work through the server:

- **`typegen`** asks the server for the types of the deployed schema. Deploy first when `separe.config.ts` changed ([typegen](cli/content.md#typegen)).
- **`schema pull --format ts`** asks the server for the code (`GET /v1/projects/:projectId/schema/code`).
- **`deploy`** has the server check the settings file and the automations with its dry runs, and read the dictionary calls in the code. Where the engine is installed, the automations are also checked on this machine first.
- **The plugins part of `deploy`** compares the plugins of `separe.config.*` by name and version. The server checks manifests and compatibility when it loads a plugin.
- **`typegen` from the local `separe.config.ts` or `--schema <file>`, `migration run` and `migration import-acf`** need the engine on this machine. Without it they stop with `server_only`.

To get the engine, install the server package next to `separe`. The `separe` command then hands every command to the full CLI:

```bash
npm install --save-dev @separecms/server
```

For one run, without installing it in the project:

```bash
npx -p @separecms/server separe-server migration import-acf export.json --out schema.ts
```

## Remote and local targets

Most commands work in two ways.

- **Remote:** with a server (`--url`, `--project`, `--token`, or the [target order](#target-order)), the command calls the [HTTP API](http-api.md) of a running server.
  - The server checks the token's permissions as for any other client.
  - Every request names itself `X-Separe-Client: separe-cli/<version>`, so [Analytics](../self-hosting/analytics.md) lists CLI traffic under the `cli` source.
- **Local:** without a server, the command opens this machine's data directory (`SEPARE_DATA_DIR`) and acts as the instance admin.
  - Commands that write content (`backup restore`, `dataset import`, `dataset promote`, `migration run`, `migration rename-field`, `separe-server api`) work while a server runs on the same database. The server reloads the datasets they changed before its next read ([Storage](../self-hosting/storage.md#performance-and-sizing)).
  - A write of either process that started from a version the other replaced meanwhile fails with `409 revision_mismatch` (`details.reason: "changed_elsewhere"`), and nothing is written. Run it again.
  - `--project` can be left out when the data directory has one project.
  - Local mode runs the server's own code, so it needs `separe-server` (or a checkout). The `separe` package [says so](#the-separe-command).

### Target order

When a flag is missing, a command looks for its server, project and token in this order:

1. The flags `--url`, `--project` and `--token`.
2. The site config, `separe.config.*` in the current directory (or `--config <file>`): `api.url`, `projectId` and `api.tokenEnv`, the name of the variable that holds the token.
3. The environment, also from the [.env files](#environment-and-env-files): `SEPARE_URL`, `SEPARE_PROJECT_ID` and `SEPARE_TOKEN`.
   - Commands that only read (`typegen`, `pull routes`, `pull firewall`, `doctor`, `documents query`, `documents get`) try `SEPARE_READ_TOKEN` before `SEPARE_TOKEN`.
   - `schema` and an `api GET` try `SEPARE_TOKEN`, then `SEPARE_READ_TOKEN`. So `schema pull` and `schema diff` work in a website that has only its read token. `schema deploy` still needs `schema:write`.
   - When the config names `api.tokenEnv`, that variable replaces both.
4. For the token, the [stored login](cli/login-and-agents.md#login) of that server.
5. Otherwise the command runs locally (no server). Without a project or a token, it stops with an error that names the flag, the variable and `separe login`.

Which commands use the order:

- **All five steps**: `schema`, `deploy`, `pull`, `typegen`, `doctor` (remote checks), `api`, `cors`, `documents` (all but `validate`), `media` and `demo website`.
- **The server from `--url` only**: `dataset`, `backup` and `migration`. They never take the server or the project from the config or `SEPARE_URL`, so a server's own environment cannot send a maintenance command to another server. The token comes from `--token`, `SEPARE_TOKEN` or the stored login ([Where they run](cli/data.md#where-they-run)).
- **`login`, `logout`, `whoami` and `agents`**: `--url`, else `SEPARE_URL`, else the only stored login.

## Errors

Errors look the same in every command, on standard error:

1. `✖` and the message: the sentence that says what went wrong.
2. The details, at most 20 lines.
3. `Next:` and the next step, a command to run where there is one.
4. The error code, muted, on its own line. For an answer of a server, the HTTP status follows it.

```text
✖ Missing permission: admin
  Next: Only project admins can do this: ask one, or use a credential with the
        admin role.
  forbidden · HTTP 403
```

The details:

- **Validation issues**: one per line, with the path, the message and the code. The issue's own hint is on the line under it. When the issues belong to several documents, each line starts with the document id.
- **A query error**: the query and a caret under the position.
- **Other details**: one `key: value` line each.

```text
✖ siteSettings has 1 error
  ✖ seo.kind  not_in_list: Value is not one of the allowed options
      hint: Allowed: organization, person
  Next: Published documents must be valid. Fix the draft, then publish.
  validation_failed · HTTP 422
```

```text
✖ Unexpected "]" (at 11)
    *[_type == ]{title}
               ^
  Next: GROQ-lite example: *[_type == "post" && slug.current == $slug][0]{title,
        author->{name}}
  query_parse_error · HTTP 400
```

Pass `--json` to get every detail.

A command that does not exist exits `1` and names the command it most likely means. That covers typos, a subcommand typed without its group, and words from other tools:

```text
✖ Unknown command: separe restore
  Next: separe backup restore (separe --help lists the commands)
  unknown_command
```

```text
✖ Unknown command: separe push
  Next: separe deploy (separe --help lists the commands)
  unknown_command
```

A task that is a route of the API names the `separe api` call:

```text
✖ Unknown command: separe preview-links
  Next: separe api GET preview-links (or the MCP tools create_preview_link,
        list_preview_links, update_preview_link, revoke_preview_links) (separe
        --help lists the commands)
  unknown_command
```

A wrong value never prints a stack trace. If you see one, it is a bug in Separe: please report it.

### Error codes of the CLI

The codes the CLI itself raises, besides the codes of the server's answers ([HTTP API: error codes](http-api/error-codes.md)):

- `unknown_command`: no such command or subcommand. `Next:` names the likely one.
- `unknown_flag`: a flag the command does not know, or `--json` on a command without JSON output.
- `bad_flag`: a flag without its value, a value of the wrong kind, an unknown part in `deploy --only`, or an argument the command does not take.
- `server_only`: the `separe` package was asked for a command, or a local run, that needs the server's code ([The separe command](#the-separe-command)).
- `confirmation_required`: a destructive step without `--yes`, where nobody can be asked ([Confirmations](#confirmations)).
- `nothing_to_deploy`: `deploy` found no part to send, or `--only` named a part this repository does not have. `Next:` says how to add it.
- `invalid_automation`: an automation file is not a JSON object, or not JSON. Also the server's answer for a definition that is not valid.
- `invalid_settings_file`: the settings file is not JSON, or the server found problems in it; each one is listed.
- `unknown_module`: `instance on|off` with an unknown name. The details list the modules, the sign-in methods and `allowed_addresses`.
- `database_unavailable`: `database status` could not open the database. `Next:` names `separe-server doctor --only database`.
- `not_logged_in`: `whoami` without a stored login for the server.
- `login_expired`: the stored login could not be refreshed. Sign in again.
- `not_separe`: the address did not answer as a Separe server.
- `registration_disabled`, `registration_failed`: `login` could not register itself with the server's OAuth.
- `issuer_mismatch`: an OAuth answer came from another server than the one asked.
- `mcp_error`: an MCP tool call of `whoami` failed.
- `upload_failed`: `dataset export --put` could not upload to the presigned URL.
- `bad_response`: the server's answer was not what the command expected (`pull firewall`).
- `demo_media_limits`: a maintainers' check: the demo media manifest is over its size limits.

## Output for scripts and agents

With `--json`, a command prints one JSON document on standard output and nothing else there: no banner, no colour, no progress lines.

- The shapes are stable: a release adds fields, and removes or renames one only with an upgrade note.
- An error is JSON too, with the exit code of the error:

  ```json
  { "error": { "code": "not_found", "message": "Project nope not found", "status": 404, "hint": "…", "details": { "project": "nope" } } }
  ```

  Text errors are always on standard error. A JSON error is on standard error too, with these exceptions, where it is the command's answer on standard output: `agents`, `database`, `backup server`, `demo website`, `deploy`, `instance`, `login`, `logout`, `whoami`, `project`, `pull` and `upgrade`. A script that reads both streams, or checks the exit code first, handles every command the same way.

  `message` is the sentence alone. `status` is the HTTP status when a server answered; `hint` (the `Next:` line) and `details` are there when the error has them.

- Every command that creates or changes something prints its result with `--json`. The shapes are in each command's section:
  - [`demo`](cli/server.md#demo): the project, the logins and tokens, the image sizes.
  - [`deploy`](cli/content.md#deploy): the plan of every part, and what was saved.
  - [`users create`](cli/server.md#users): the user and the sign-in address.
  - [`tokens create`, `tokens revoke`](cli/server.md#tokens): the token with its secret, and the MCP connect command.
  - [`dataset`, `backup` and `migration`](cli/data.md#json-results): the file, the snapshot, the plan or what was removed.
  - [`pull`](cli/content.md#pull) and [`schema pull --out`](cli/content.md#schema): the file and what it holds.
  - [`typegen`](cli/content.md#typegen): the file, where the schema came from, the queries and their issues.
- The read commands with `--json` (`doctor`, `instance`, `tokens list --instance`, `backup list`, `database status`, `documents query`, …) say so in their `--help`.
- A command without JSON output refuses `--json` (error `unknown_flag`), so a script never parses text by mistake.

### Colour

On a terminal, the CLI uses the Cobalt Room palette ([brand guide](../../brand/README.md#command-line)).

- `NO_COLOR`, `--no-color` (every command takes it), `TERM=dumb` and output that is not a terminal print plain text. Scripts and pipes see exactly the text shown in these docs.
- `FORCE_COLOR=1`, `2` or `3` forces colour (16, 256 or truecolor) even into a pipe. `FORCE_COLOR=0` turns it off.
- JSON output (`--json`) is never coloured.

### Layout

Both CLIs lay their output out the same way.

- **Width.** Text wraps to the terminal, on word boundaries. Output that is not a terminal (a pipe, a file) wraps at 80 columns. A word is never broken: a long URL, path or token stays whole.
- **Headings.** A section heading stands alone on its line, in bold on a terminal; every line under it is indented two columns. Sections are separated by one blank line.
- **Hanging indent.** A wrapped line continues under its value: after a label (`Next:`, `Agent:`), in the second column of a help page's options, after a status glyph.
- **Commands to copy** (`claude mcp add …`, `npx separe …`) are never wrapped. A terminal wraps a long one softly, so it copies as one line.
- **Status glyphs**: `✓` done, `!` warning, `✖` error, `–` skipped.
- **Success.** A command that changed something says so in one line: `✓` and what it did, in the past tense (`✓ Created the API token "Deploy" in project p1`).
- **Tables** (`tokens list --instance`, `instance`, `backup list`, `cors list`, `agents --list`, …) have a muted header row and colour their status column. On a terminal, a row too wide is cut with `…`: names and labels first, so an id, an address or a date stays whole as long as it fits. Piped output keeps whole rows.
- **Counts** are written out: `1 document`, `2 documents`.
- **Dry runs** start with `Dry run`.
- **Reports.** A command that sets something up prints its result in sections of label rows, with one value column per report: `demo` (Sign in, Demo content, Website, Tokens) and `init` (Created, Instance, Next).
- **Progress.** A long step (`demo`, `init`, `backup create`) shows a spinner on standard error, then one line with its result (`✓ Wrote .env with 2 generated secrets`). Only on a terminal: piped output, `--json` and `--dry-run` show none of it.
- **Secrets.** A secret shown once (`tokens create`) is printed last, alone on its line.

### Banner

On a terminal, the CLI opens with the mark drawn in half blocks. Never in piped output, with `TERM=dumb` or with `--json`. Without colour (`NO_COLOR`, `--no-color`), the banner is one line: `Separe <version> · <what the command does>`.

- Six lines: `separe` with no arguments, `separe help` and `separe init`. The [start screen](#the-start-screen) follows it.
- Two lines: `doctor`, `login`, `serve` and `npm create separe`.

![separe with no arguments on a dark terminal: the mark in sky blue half blocks beside "Separe", the version and the tagline, then the client commands with their names in sky blue](../images/cli-help.webp)
