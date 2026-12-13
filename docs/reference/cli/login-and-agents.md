---
updated: 2026-12-13
---

# CLI: login, agent skills and MCP

The commands that sign a terminal in to a server, install agent skills, connect coding agents over MCP and print help.

How to run the CLI, the flags every command shares, the targets and the overview of every command are on the [CLI reference](../cli.md).

**On this page**

- [skills](#skills)
- [login](#login)
- [logout and whoami](#logout-and-whoami)
- [mcp configure](#mcp-configure)
- [help](#help)

## skills

Copies [agent skills](../../getting-started/connect-an-agent.md#4-install-the-skills) into a repository, one folder per skill: `<dir>/<name>/SKILL.md` and its `references/<topic>.md` files. No Separe server is needed.

```bash
npx separe skills list
# The client skills into .claude/skills
npx separe skills install
npx separe skills install separe-best-practices --dir .cursor/skills
# Client and server skills (the server package has both)
npx separe-server skills install --audience all
# From separecms/separe-skills, tag v<this version>
npx separe skills install --from github
npx separe skills install --from github --ref main
# Plus the skills of that server's plugins
npx separe skills install --plugins --url https://cms.example.com
```

- Without names, it installs the **client** skills, for a coding agent in a website or plugin repository. Named skills install whatever their kind.
- The `separe` package carries the client skills, `@separecms/server` every skill. So `--audience server` and `--audience all` need `separe-server`.
- A skill that exists and differs is skipped (exit code `1`) unless you pass `--force`. Identical ones are left alone.

### Plugin skills

`--plugins` also installs the skills that plugins ship ([Plugin API § Skills](../plugin-api/packaging.md#skills)).

- These are the skills of the plugins that are on in the server named by `--url` (else `SEPARE_URL`), read from `GET /v1/skills`.
- Named skills pick plugin skills too, as in `separe skills install geo --plugins --url …`. A core skill of the same name wins.
- `skills list --plugins --url …` shows which plugin skills the server offers.
- `--url` without `--plugins` is refused.

### Skills from GitHub

`--from github` clones [`separecms/separe-skills`](https://github.com/separecms/separe-skills), the mirror of the client skills, at the tag of this version. It warns when the mirror was made from another minor version. It needs git and your GitHub credentials (`gh auth setup-git`).

`--from <git URL or folder>` reads another copy of that layout: a fork, or a folder with `skills/<name>/SKILL.md`.

### Flags

| Flag | Default | Meaning |
|---|---|---|
| `--dir <path>` | `.claude/skills` | Target folder. |
| `--audience <kind>` | `client` (`list`: `all`) | `client`, `server` or `all`: which skills to install without names. |
| `--from <source>` | `package` | `package` (the skills of the installed package, offline), `github` (the mirror), or a git URL or folder. |
| `--ref <tag>` | `v<this version>` | Tag or branch for `--from github` or a git URL. |
| `--force` | off | Overwrite skills that exist and differ. |
| `--json` | off | Machine-readable output. |

## login

Signs the CLI in to a Separe server through the browser (OAuth 2.1 with PKCE). Later commands then work without a token in `.env`.

```bash
# Opens the browser; approve on the consent screen
npx separe login --url https://cms.example.com
# Prints the address to open instead
npx separe login --url https://cms.example.com --no-browser
# Then install the client skills and run mcp configure
npx separe login --url https://cms.example.com --skills --mcp
```

- You sign in to the Studio and approve on the consent screen. You choose one project, or several of one [organization](../../guides/organizations.md).
- The CLI waits for the answer on a loopback address (`http://127.0.0.1:<random port>/callback`).
- The grant's permissions are your own in each project, narrowed to `content:read`, `content:write`, `content:publish`, `assets:write` and `schema:write`. **Never `admin`.** Commands that need it (`cors add`, `schema owner`, …) still need an admin token.

### Stored tokens

The tokens are issued for the HTTP API (the OAuth resource `<url>/v1`), so they work on the project routes of the API and on `/mcp`.

- They are stored in `~/.config/separe/credentials.json`, one entry per server, with mode `0600`. The folder is `$XDG_CONFIG_HOME/separe`, `%APPDATA%\separe` on Windows, or `SEPARE_CONFIG_DIR`.
- The access token lives one hour. It is refreshed before a command uses it, with a rotating refresh token valid for 30 days.
- Signing in again replaces the stored login and revokes the old grant.

| Flag | Meaning |
|---|---|
| `--url <server>` | The server. |
| `--no-browser` | Do not open a browser. Print the authorization address. |
| `--skills` | Afterwards, install the client skills into `.claude/skills`. |
| `--mcp` | Afterwards, add the server to the local coding agents ([mcp configure](#mcp-configure)). |
| `--json` | Print the result: user, projects, scopes, expiry and the credentials file. Never a token. |

- **`--url`**: default `SEPARE_URL` (also from `.env.local` and `.env`), then the only stored login.
- **`--no-browser`**: the browser must run on the same machine as the CLI, because the answer goes to its loopback port. On a remote shell, forward that port (`ssh -L`) or use a token instead.
- On a terminal without `--skills`, `--mcp` or `--json`, it asks whether to do both. The default is no.

### Security

- The stored refresh token is a credential. Do not copy the file between machines.
- To revoke it, use `separe logout` or **Account › Connections**.
- A grant with an [agent policy](../../guides/ai-agents.md#agent-policies) is refused on the HTTP API (`403 agent_policy_requires_mcp`), because approvals only exist on MCP.
- Plain `http://` is accepted without a warning only for loopback addresses.

![separe login --no-browser: the two-line mark and "Sign in to", then the authorization URL to open in a browser](../../images/cli-login.webp)

## logout and whoami

```bash
npx separe whoami                  # the stored login of SEPARE_URL (or the only one), checked live
npx separe whoami --url https://cms.example.com --json
npx separe logout                  # revoke on the server and delete it here
npx separe logout --all
```

- **`whoami`** calls the [`whoami` MCP tool](../mcp-tools/core-tools.md#core-tools) with the stored login. It prints the user, how it signed in, the Separe version and, per project, the role and permissions.
- **`logout`** revokes the grant on the server (RFC 7009) and removes the entry. The file goes when it is empty. When the server cannot be reached, the login is still removed locally, and the output says to revoke it under **Account › Connections**.
- **`logout --all`** removes every stored login.

## mcp configure

Adds the Separe MCP server (`<url>/mcp`) to the coding agents on this machine. It does not contact the server.

```bash
# Every coding agent found on this machine
npx separe mcp configure --url https://cms.example.com
npx separe mcp configure --url https://cms.example.com --dry-run
# The repository's .mcp.json and .cursor/mcp.json
npx separe mcp configure --client claude-code,cursor --scope project
# With acme-site as the default project
npx separe mcp configure --scope project --project acme-site
npx separe mcp configure --name separe-staging --url https://staging.example.com
```

- Only the URL is written. Each agent does MCP OAuth against Separe and asks you to approve the first time, so no secret lands in a config file ([Connect an agent](../../getting-started/connect-an-agent.md#1-connect-with-your-account)).
- A client is configured when it looks installed (its config folder exists, or its CLI is on `PATH`), or when `--client` names it.
- **Default project.** With `--scope project`, the URL gets the repository's project as its default: `<url>/mcp?project=<projectId>`, with `projectId` from `separe.config.*`. `--project <id>` sets it yourself, in either scope ([A repository's default project](../../getting-started/connect-an-agent.md#2-a-repositorys-default-project)).

### Where each agent is configured

| Agent | `--client` | Project scope (`--scope project`) |
|---|---|---|
| Claude Code | `claude-code` | `.mcp.json` |
| Cursor | `cursor` | `.cursor/mcp.json` |
| VS Code | `vscode` | `.vscode/mcp.json` |
| Codex CLI | `codex` | – |
| Gemini CLI | `gemini` | `.gemini/settings.json` |
| OpenCode | `opencode` | `opencode.json` |
| Windsurf | `windsurf` | – |

The user scope (the default):

- **Claude Code**: the CLI runs this command, because Claude Code's CLI owns `~/.claude.json`:

  ```bash
  claude mcp add --transport http --scope user separe <url>/mcp
  ```

- **Cursor**: `~/.cursor/mcp.json`.
- **VS Code**: `mcp.json` in the VS Code user folder, key `servers`. The folder is `~/Library/Application Support/Code/User`, `~/.config/Code/User` or `%APPDATA%\Code\User`.
- **Codex CLI**: a `[mcp_servers.separe]` table in `$CODEX_HOME/config.toml` (`~/.codex`). Then sign in:

  ```bash
  codex mcp login separe
  ```

- **Gemini CLI**: `~/.gemini/settings.json` (`httpUrl`).
- **OpenCode**: `~/.config/opencode/opencode.json` (`mcp`, type `remote`).
- **Windsurf**: `~/.codeium/windsurf/mcp_config.json` (`serverUrl`).

### Rules

- Other servers in a file are never touched.
- An entry of the same name that already points at this URL is `unchanged`.
- An entry of the same name that points elsewhere is a **conflict** and stays as it is. `--force` replaces it in JSON files. The Codex TOML is never rewritten: use `--name`.
- A JSON file with comments is skipped, and the output shows the entry to add by hand.
- New files in your home folder get mode `0600`.

| Flag | Default | Meaning |
|---|---|---|
| `--url <server>` | `SEPARE_URL`, then the only stored login | The server; the CLI adds `/mcp`. |
| `--client <ids>` | the detected agents | `claude-code`, `cursor`, `vscode`, `codex`, `gemini`, `opencode`, `windsurf`, or `all`. |
| `--scope <scope>` | `user` | `user` (your editor settings) or `project` (files in the current folder, to commit for the team). |
| `--project <id>` | `projectId` of `separe.config.*` (project scope only) | The connection's default project (`?project=`). |
| `--name <name>` | `separe` | The server's name in the configs (for a second instance). |
| `--force` | off | Replace an entry of the same name that points elsewhere (JSON files). |
| `--dry-run` | off | Print the plan; write nothing. |
| `--json` | off | Machine-readable results. |

With `--json`, the result is:

```text
{ url, scope, project, projectFrom, dryRun, results: [{ client, scope, target, status, detail }] }
```

`projectFrom` is `flag` or `config`. Exit code `1` when a client reports a conflict.

![separe mcp configure --dry-run: for Claude Code the command it would run, for Cursor and VS Code the file and the entry it would add, and "Dry run: nothing was written"](../../images/cli-mcp-configure.webp)

## help

```bash
npx separe help                   # the client commands
npx separe-server help            # every command
npx separe-server backup --help   # one command group
```

Both print a summary from the same list (`sdk/cli/commands.ts`), laid out for the terminal's width: 80 columns when piped, at most 110. `<command> --help` prints the command's own page: Usage, Options, Examples and Target, the same layout for every command ([Help pages](../cli.md#help-pages)). A word that is not a command is an error with a suggestion, not the summary ([Errors](../cli.md#errors)).

`separe help` (or `--help`) prints the client commands, the targets and the server commands it leaves to `separe-server`. The start and the end of it:

```text
Separe CLI (the separe package): website and plugin commands against a Separe server.

  separe doctor [--url <server> --project <id> --token <token>] [--json]
                                                  check the way to the server: health, versions,
                                                  project, a query
  separe cors list|add|remove [<origin>]          browser origins allowed to call the API (admin
                                                  token)
  …
Server commands (init, serve, seed, upgrade, site-address, modules, sign-in, users, tokens, …)
  run where the server is installed:
    npx separe-server <command> (npm install @separecms/server, or npm create separe), or in the Docker
      image.
```

`separe-server help` prints every command. The start of it:

```text
Separe CMS

  separe init [--yes | --config setup.json] [--template clean|blog] [--dry-run] [--json]
                                       set up an instance: .env, secrets, database, email, first
                                       admin and project, starter schema
  separe doctor [--json] [--offline] [--send-test <email>]
                                       check the configuration, storage, email, URL, clock, disk and
                                       backups
  separe serve                         start the server (SQLite or Postgres, multi-project,
                                       multi-user)
  …
```
