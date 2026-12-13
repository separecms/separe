---
updated: 2026-12-13
---

# CLI reference

Every command and flag of the Separe CLI. For a task-oriented tour, read the [CLI guide](../guides/cli.md).

Separe has two commands:

- **`separe`**, from the [`separe` package](../getting-started/ecosystem.md#npm-packages): what a website, frontend or plugin repository runs. Schema and Structure as code, TypeScript types, documents, any API route, the routing and firewall snapshots, CORS origins, agent skills and login. It never contains server code.
- **`separe-server`**, from `@separecms/server`: the full CLI. It starts the server and runs everything you do on it from a terminal or CI. It includes every command of `separe`.

In prose, this reference writes every command as `separe <command>`. The examples show how to run it ([Running the CLI](#running-the-cli)):

```bash
npx separe <command>          # the commands of the separe package, in a website
npx separe-server <command>   # the server's own commands
```

`database migrations` shows the [schema migrations](cli/data.md#schema-migrations) of the database; `migration` changes content.

**On this page**

- [Pages](#pages)
- [Running the CLI](#running-the-cli)
- [The separe command](#the-separe-command)
- [Remote and local targets](#remote-and-local-targets)

## Pages

- [CLI: setting up and running a server](cli/server.md): `init`, `doctor`, `site-address`, `modules`, `sign-in`, `upgrade`, `serve`, `seed`, `example`, `users`, `tokens`, `cors` and `project`.
- [CLI: content, schema and types](cli/content.md): `media`, `preview-links`, `embeds`, `search`, `typegen`, `documents`, `api`, `schema` and `plugins`, `routes`, `firewall`, `automations` and `i18n`.
- [CLI: datasets, backups and the database](cli/data.md): `dataset`, `backup`, `migration`, `database` and `storage`.
- [CLI: login, agent skills and MCP](cli/login-and-agents.md): `skills`, `login`, `logout` and `whoami`, `mcp configure` and `help`.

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

The CLI's own help and messages write every command as `separe <command>`. `separe-server` appears only in a line that says how to run it.

### Flags, confirmations and exit codes

These rules hold for every command. The command sections on the pages of this reference do not repeat them.

Shared flags, on every command that can use them:

- **`--url <server>`**, **`--project <id>`**, **`--token <token>`**: the server, the project and the credential ([Remote and local targets](#remote-and-local-targets)).
- **`--json`**: print the result, or the error, as JSON ([Output for scripts and agents](#output-for-scripts-and-agents)).
- **`--dry-run`**: show what would change. Nothing is written.
- **`--yes`**, **`-y`**: confirm a destructive command ([Confirmations](#confirmations)).
- **`--help`**: print the command's options. It never runs the command.
- **`--no-color`**: plain output ([Colour](#colour)).

Checks:

- **Unknown flags.** A flag a command does not know is an error, before anything runs. The error names the closest flag:

  ```text
  ✖ Unknown flag --keep-lst
    unknown_flag
    hint: Did you mean --keep-last? --help lists the flags
  ```

- **`--json` without JSON output.** A command that has no JSON output refuses `--json` the same way, with a message that says so:

  ```text
  ✖ This command has no JSON output: --json is not one of its flags
    unknown_flag
    hint: Leave out --json; the commands with JSON output are listed in docs/reference/cli.md (Output for scripts and agents)
  ```

- **Missing values.** A flag that needs a value and has none (`--out` at the end) is an error too.
- **Command groups.** A group without a subcommand (`separe backup`) prints its help and exits `1`. A subcommand it does not know is an error (`unknown_command`) whose hint names the subcommands. `--help` prints the help and exits `0`.

Exit codes: `0` when the command succeeded, `1` on any error. A section names its exit codes only where they differ.

#### Confirmations

A command that deletes or overwrites data without a safety copy, or that the owner marked as destructive, runs only when it is confirmed:

- `backup delete`, `backup prune` and `backup restore`;
- `backup server restore`;
- `dataset import --conflict overwrite` and `dataset promote --delete-missing`;
- `upgrade` and `upgrade --rollback`.

How it is confirmed:

- `--yes` confirms it. Cron jobs, CI steps and agents pass it.
- On a terminal, without `--yes`, the command asks first and names what it deletes or overwrites. Any answer but `y` or `yes` cancels it: nothing changes and the exit code is `1`.
- Without a terminal and without `--yes`, or with `--json`, it stops before it changes anything: exit code `1`, error `confirmation_required`, with the hint to add `--yes`.
- `--dry-run` never asks, because it changes nothing.

### The hand-over to separe-server

Where `@separecms/server` is installed (a server project, the Docker image), `separe` hands every command to `separe-server`. So `npx separe init` and `npx separe serve` work there as well.

To run the client CLI anyway, for example to test what a website sees:

```bash
SEPARE_CLIENT_ONLY=1 npx separe <command>
```

`separe --version` and `separe-server --version` print the version. The two packages are always released with the same one.

### npm scripts

- In a checkout: `npm start` (`serve`), `npm run dev` (`serve` with `--watch`) and `npm run seed` (`seed`).
- In a project made by `npm create separe`: `npm start` (`separe-server serve`) and `npm run doctor`.

### Environment and .env files

Every command reads the [environment variables](configuration.md#environment-variables), so `SEPARE_DATA_DIR` and `SEPARE_PORT` apply to all of them.

Before it runs, a command reads a `.env` file. Variables already set in the environment win ([The .env file](../self-hosting/install-and-configure.md#the-env-file)).

- Website-side commands (the ones `separe` runs: `schema`, `typegen`, `documents`, `login`, `whoami`, `mcp`, `doctor --url`, …) read `./.env.local`, then `./.env`, in both CLIs. The first file that sets a variable wins, as in Next.js. So `npx separe schema diff` in a server folder, which runs the server CLI, finds the same `SEPARE_TOKEN` as in a website folder.
- Server commands (`serve`, `seed`, `doctor` without `--url`, backups, …) read only `./.env`. `init` reads neither.
- `SEPARE_ENV_FILE=<path>` makes both read only that file instead. `SEPARE_ENV_FILE=none` turns the loading off.

A website keeps `SEPARE_URL`, `SEPARE_PROJECT_ID` and `SEPARE_TOKEN` in either file, and runs commands with no flags:

```bash
npx separe typegen
npx separe schema deploy
```

After [`separe login`](cli/login-and-agents.md#login), `SEPARE_TOKEN` can stay out of the file.

### Command overview

| Command | Purpose | In `separe` |
|---|---|---|
| [`init`](cli/server.md#init) | Set up an instance in four questions. | – |
| [`doctor`](cli/server.md#doctor) | Check the instance, or (`--url`) the way to a running server. | Remote checks |
| [`site-address show\|check\|set\|base-domain`](cli/server.md#site-address) | The address of this server: show it, check a domain, move to it; the base domain of project hosts. | – |
| [`modules list\|on\|off`](cli/server.md#modules) | The optional modules of this server: list them, turn them on or off. | – |
| [`sign-in list\|on\|off`](cli/server.md#sign-in) | The sign-in methods of this server: list them, turn them on or off. | – |
| [`upgrade`](cli/server.md#upgrade) | Upgrade an npm install, or roll the upgrade back. | – |
| [`serve`](cli/server.md#serve) | Start the server. | – |
| [`seed`](cli/server.md#seed) | Create the demo project with schema, content, images and tokens. | – |
| [`example`](cli/server.md#example) | Set up and start the demo's website (the Next.js example) for a server's demo project. | Yes |
| [`users create\|reset-link`](cli/server.md#users) | Create a user in the database; print a one-time link that sets a password. | – |
| [`tokens create`](cli/server.md#tokens) | Create an API token, a personal agent token or an instance token and print the MCP connect command. | – |
| [`tokens list`, `tokens revoke`](cli/server.md#instance-tokens) | List or revoke instance tokens (`--instance`). | – |
| [`cors list\|add\|remove`](cli/server.md#cors) | The browser origins allowed to call the API. | Yes |
| [`project create\|list\|settings`](cli/server.md#project) | Create a project and list the projects; project settings as code. | `settings` |
| [`preview-links list\|create\|extend\|revoke`](cli/content.md#preview-links) | Links that show a draft or a release to someone without an account. | Yes |
| [`embeds refresh`](cli/content.md#embeds) | Re-resolve stale embed previews (for cron). | – |
| [`media warm\|upload`](cli/content.md#media) | Make the image sizes websites ask for before the first visitor; upload files and print their asset ids. | Yes |
| [`search reindex\|status`](cli/content.md#search) | Rebuild the full-text search index; show the index of each dataset. | – |
| [`typegen`](cli/content.md#typegen) | Generate TypeScript types from a schema and from queries. | Yes |
| [`documents`](cli/content.md#documents) | Validate published content; run a GROQ query; fetch, write, publish and delete documents. | All but `validate` |
| [`schema`, `plugins`](cli/content.md#schema-and-plugins) | Deploy code-defined schemas and the Structure; pull them; check plugins. | All but `schema import-acf` |
| [`api`](cli/content.md#api) | Call any route of the HTTP API. | Yes |
| [`routes`](cli/content.md#routes) | Pull the routing snapshot for the Next.js proxy; rebuild the route index. | `pull` |
| [`firewall`](cli/content.md#firewall) | Pull the website rule snapshot; show or update the curated user-agent lists. | `pull` |
| [`automations`](cli/content.md#automations) | Automations as code: validate, push, pull, test. | – |
| [`i18n extract`](cli/content.md#i18n) | Register UI dictionary keys found in a website's code. | – |
| [`dataset`](cli/data.md#dataset) | List, export, import and promote datasets. | – |
| [`backup`](cli/data.md#backup) | Snapshots, backup targets and schedules, and backups of the whole server. | – |
| [`migration`](cli/data.md#migration) | Content migrations: `defineMigration()` modules and field renames. | – |
| [`database`](cli/data.md#database) | The schema migrations of the database, and its maintenance. | – |
| [`storage move`](cli/data.md#storage) | Move the database to Postgres, the media to S3. | – |
| [`skills`](cli/login-and-agents.md#skills) | List the agent skills or install them into a repository. | Yes |
| [`login`](cli/login-and-agents.md#login) | Sign in to a server through the browser (OAuth); later commands use the stored login. | Yes |
| [`logout`, `whoami`](cli/login-and-agents.md#logout-and-whoami) | Revoke and delete a stored login; show who it is. | Yes |
| [`mcp configure`](cli/login-and-agents.md#mcp-configure) | Add the Separe MCP server to the coding agents on this machine. | Yes |

## The separe command

`separe` runs the commands marked in the last column of the [command overview](#command-overview), always over HTTP. It finds the server in the [target order](#target-order).

```bash
npx separe --help
npx separe typegen --help
```

Every other command runs where the server is installed. So do the subcommands `documents validate`, `schema import-acf`, `routes rebuild` and `firewall lists`. `separe` names the place and exits `1` (error code `server_only`):

```text
✖ separe backup runs where the Separe server is installed; this is the separe
  package (website and plugin commands)
  server_only
  hint: Run npx separe-server backup where @separecms/server is installed (npm
        install @separecms/server; a new server: npm create separe; or the
        Docker image)
```

A client command without a server URL would work on this machine's data directory, which needs the server's code. It stops with the same code. Pass `--url`, `--project` and `--token`, or run it with `separe-server`.

In a server project, the [hand-over](#running-the-cli) applies first, so there `separe` runs every command.

### The engine is not in the separe package

The `separe` package holds no server code: the query engine, schema validation and the type generator are part of `@separecms/server` ([Licensing](../../LICENSING.md#license-map)). So a few commands work through the server:

- **`typegen`** asks the server for the types of the deployed schema. Deploy first when `separe.config.ts` changed ([typegen](cli/content.md#typegen)).
- **`schema pull --format ts`** asks the server for the code (`GET /v1/projects/:projectId/schema/code`).
- **`plugins list`** compares the plugins of `separe.config.*` by name and version. The server checks manifests and compatibility when it loads a plugin.
- **`typegen` from the local `separe.config.ts` or `--schema <file>`, and `schema import-acf`** need the engine on this machine. Without it they stop with `server_only`.

To get the engine, install the server package next to `separe`. The `separe` command then hands every command to the full CLI:

```bash
npm install --save-dev @separecms/server
```

For one run, without installing it in the project:

```bash
npx -p @separecms/server separe-server schema import-acf export.json --out schema.ts
```

## Remote and local targets

Most commands work in two ways.

- **Remote:** with `--url` (and `--project`, `--token`), the command calls the [HTTP API](http-api.md) of a running server.
  - The server checks the token's permissions as for any other client.
  - Every request names itself `X-Separe-Client: separe-cli/<version>`, so [Analytics](../self-hosting/analytics.md) lists CLI traffic under the `cli` source.
- **Local:** without `--url`, the command opens this machine's data directory (`SEPARE_DATA_DIR`) and acts as the instance admin.
  - Commands that write content (`backup restore`, `dataset import`, `dataset promote`, `migration run`, `migration rename-field`, `separe-server api`) work while a server runs on the same database. The server reloads the datasets they changed before its next read ([Storage](../self-hosting/storage.md#performance-and-sizing)).
  - A write of either process that started from a version the other replaced meanwhile fails with `409 revision_mismatch` (`details.reason: "changed_elsewhere"`), and nothing is written. Run it again.
  - `--project` can be left out when the data directory has one project.
  - Local mode runs the server's own code, so it needs `separe-server` (or a checkout). The `separe` package [says so](#the-separe-command).

### Target order

When a flag is missing, every command looks for its server, project and token in this order:

1. The flags `--url`, `--project` and `--token`.
2. The site config, `separe.config.*` in the current directory (or `--config <file>`): `api.url`, `projectId` and `api.tokenEnv`, the name of the variable that holds the token.
3. The environment, also from the [.env files](#running-the-cli): `SEPARE_URL`, `SEPARE_PROJECT_ID` and `SEPARE_TOKEN`.
   - Commands that only read (`typegen`, `routes pull`, `firewall pull`, `doctor`, `documents query`, `documents get`) try `SEPARE_READ_TOKEN` before `SEPARE_TOKEN`.
   - `schema`, `plugins list` and an `api GET` try `SEPARE_TOKEN`, then `SEPARE_READ_TOKEN`. So `schema pull` and `schema diff` work in a website that has only its read token. `schema deploy` still needs `schema:write`.
   - When the config names `api.tokenEnv`, that variable replaces both.
4. For the token, the [stored login](cli/login-and-agents.md#login) of that server.
5. Otherwise the command runs locally (no URL). Without a project or a token, it stops with an error that names the flag, the variable and `separe login`.

Which commands use the order:

- **All five steps**: `schema`, `plugins list`, `typegen`, `routes pull`, `firewall pull`, `doctor` (remote checks), `automations`, `api`, `i18n`, `cors`, `documents` (all but `validate`), `media` and `preview-links`.
- **Remote only with `--url` and `--project`**: `dataset`, `backup` and `migration`. They never take the server from the config or `SEPARE_URL`, so a server's own environment cannot send a maintenance command to another server. The token comes from `--token`, `SEPARE_TOKEN` or the stored login.

### Errors

Errors look the same in every command, on standard error:

1. `✖` and the message: the sentence that says what went wrong.
2. The error code, muted, on its own line. For an answer of a server, the HTTP status follows it.
3. The details, at most 20 lines.
4. `hint:` with the next step.

```text
✖ Missing permission: admin
  forbidden · HTTP 403
  hint: Only project admins can do this: ask one, or use a credential with the
        admin role.
```

The details:

- **Validation issues**: one per line, with the path, the message and the code. The issue's own hint is on the line under it. When the issues belong to several documents, each line starts with the document id.
- **A query error**: the query and a caret under the position.
- **Other details**: one `key: value` line each.

```text
✖ siteSettings has 1 error
  validation_failed · HTTP 422
  seo.kind: Value is not one of the allowed options (not_in_list)
      hint: Allowed: organization, person
  hint: Published documents must be valid. Fix the draft, then publish.
```

```text
✖ Unexpected "]" (at 11)
  query_parse_error · HTTP 400
    *[_type == ]{title}
               ^
  hint: GROQ-lite example: *[_type == "post" && slug.current == $slug][0]{title,
        author->{name}}
```

Pass `--json` to get every detail.

Bad flag values are refused before anything runs. A number flag such as `--limit`, `--older-than-days` or `--keep-last` must be a whole number. `--keep-last abc` prints:

```text
✖ --keep-last must be a whole number of at least 0, got "abc"
```

With `--json`, commands that support it print errors as JSON ([Output for scripts and agents](#output-for-scripts-and-agents)).

A command that does not exist exits `1` and suggests the nearest one. That covers typos and a subcommand typed without its group:

```text
✖ Unknown command: separe restore
  unknown_command
  hint: Did you mean separe backup restore? separe --help lists the commands
```

A wrong value never prints a stack trace. If you see one, it is a bug in Separe: please report it.

### Output for scripts and agents

With `--json`, a command prints one JSON document on standard output and nothing else there: no banner, no colour, no progress lines.

- The shapes are stable: a release adds fields, and removes or renames one only with an upgrade note.
- An error is JSON too, on standard error, with the exit code `1`:

  ```json
  { "error": { "code": "not_found", "message": "Project nope not found", "status": 404, "hint": "…", "details": { "project": "nope" } } }
  ```

  `message` is the sentence alone. `status` is the HTTP status when a server answered; `hint` and `details` are there when the error has them.

- Every command that creates or changes something prints its result with `--json`. The shapes are in each command's section:
  - [`seed`](cli/server.md#seed): the project, the logins and tokens, the image sizes.
  - [`users create`](cli/server.md#users): the user and the sign-in address.
  - [`tokens create`, `tokens revoke`](cli/server.md#tokens): the token with its secret, and the MCP connect command.
  - [`typegen`](cli/content.md#typegen): the file, where the schema came from, the queries and their issues.
- The read commands with `--json` (`doctor`, `modules list`, `tokens list --instance`, `backup list`, `documents query`, …) say so in their `--help`.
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
- **Hanging indent.** A wrapped line continues under its value: after a label (`hint:`, `Agent:`), in the second column of a help page's options, after a status glyph.
- **Commands to copy** (`claude mcp add …`, `npx separe …`) are never wrapped. A terminal wraps a long one softly, so it copies as one line.
- **Status glyphs**: `✓` done, `!` warning, `✖` error, `–` skipped.
- **Success.** A command that changed something says so in one line: `✓` and what it did, in the past tense (`✓ Created the API token "Deploy" in project p1`).
- **Tables** (`tokens list --instance`, `modules list`, `backup list`, `skills list`, …) have a muted header row and colour their status column. On a terminal, a row too wide is cut with `…`. Piped output keeps whole rows.
- **Reports.** A command that sets something up prints its result in sections of label rows, with one value column per report: `seed` (Sign in, Demo content, Website, Tokens) and `init` (Created, Instance, Next).
- **Progress.** A long step (`seed`, `init`, `backup create`) shows a spinner on standard error, then one line with its result (`✓ Wrote .env with 2 generated secrets`). Only on a terminal: piped output, `--json` and `--dry-run` show none of it.
- **Secrets.** A secret shown once (`tokens create`) is printed last, alone on its line.

### Help pages

`--help` prints the same page layout for every command of both CLIs:

- **The title**: what the command is for, on the first line, then a short description.
- **Usage**: each form of the command, with what it does on the line below.
- **Options**: each flag with its description in a second column.
- **Examples**: commands to copy, never wrapped.
- **Target**: what the command talks to: a server (`--url`, `--project`, `--token` and where they come from) or this machine's server (its data directory).

A section the command does not need (Options, Examples) is left out; Usage and Target are always there. The client CLI's page shows only what `separe` runs, and `separe-server` names itself in its pages.

```text
$ separe cors --help
CORS origins: the browser origins allowed to call the API

Usage
  separe cors list [--json]
    the allowed origins
  separe cors add <origin> [--credentials]
    allow an origin, e.g. https://www.example.com, or * for any origin;
    --credentials also sends cookies
  separe cors remove <origin|id>
    remove an origin

Options
  --credentials    add: allow requests with credentials (cookies)
  --json           print the result as JSON
  --config <file>  the separe.config.* to read (default: the one in this
                   directory)

Examples
  separe cors add https://www.example.com
  separe cors list

Target
  A server: --url <server> --project <id> --token <admin token>. Without them:
  the api block and projectId of separe.config.*, then SEPARE_URL,
  SEPARE_PROJECT_ID and SEPARE_TOKEN (also read from ./.env.local and ./.env),
  then the stored separe login.
```

### Banner

On a terminal, the CLI opens with the mark drawn in half blocks. Never in piped output, with `TERM=dumb` or with `--json`. Without colour (`NO_COLOR`, `--no-color`), the banner is one line: `Separe <version> · <what the command does>`.

- Six lines: `separe` with no arguments, `separe help` and `separe init`.
- Two lines: `doctor`, `login`, `serve` and `npm create separe`.

![separe with no arguments on a dark terminal: the mark in sky blue half blocks beside "Separe", the version and the tagline, then the client commands with their names in sky blue](../images/cli-help.webp)
