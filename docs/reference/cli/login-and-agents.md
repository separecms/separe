---
updated: 2026-12-19
---

# CLI: login and coding agents

The commands that sign a terminal in to a server, connect the coding agents on this machine (the MCP server and the agent skills) and print help.

How to run the CLI, the options every command takes, the targets and the overview of every command are on the [CLI reference](../cli.md).

**On this page**

- [login](#login)
- [logout and whoami](#logout-and-whoami)
- [agents](#agents)
- [help](#help)

## login

Signs the CLI in to a Separe server through the browser (OAuth 2.1 with PKCE). Later commands then work without a token in `.env`.

```bash
# Opens the browser; approve on the consent screen
npx separe login --url https://cms.example.com
# Prints the address to open instead
npx separe login --url https://cms.example.com --no-browser
# Then connect your coding agents
npx separe agents
```

- You sign in to the Studio and approve on the consent screen. You choose one project, or several of one [organization](../../guides/organizations.md).
- The CLI waits for the answer on a loopback address (`http://127.0.0.1:<random port>/callback`).
- The grant's permissions are your own in each project, narrowed to `content:read`, `content:write`, `content:publish`, `assets:write` and `schema:write`. **Never `admin`.** Commands that need it (`cors add`, the settings part of `deploy`, …) still need an admin token.
- Afterwards it prints the next step: `separe agents`, which connects your coding agents to this server ([agents](#agents)).

Flags:

- **`--url <server>`**: the server. Default `SEPARE_URL` (also from `.env.local` and `.env`), then the only stored login.
- **`--no-browser`**: do not open a browser; print the authorization address. The browser must run on the same machine as the CLI, because the answer goes to its loopback port. On a remote shell, forward that port (`ssh -L`) or use a token instead.
- **`--json`**: print the result: user, projects, scopes, expiry and the credentials file. Never a token.

### Stored tokens

The tokens are issued for the HTTP API (the OAuth resource `<url>/v1`), so they work on the project routes of the API and on `/mcp`.

- They are stored in `~/.config/separe/credentials.json`, one entry per server, with mode `0600`. The folder is `$XDG_CONFIG_HOME/separe`, `%APPDATA%\separe` on Windows, or `SEPARE_CONFIG_DIR`.
- Commands that talk to that server use the stored login when neither `--token` nor `SEPARE_TOKEN` is set ([Target order](../cli.md#target-order)).
- The access token lives one hour. It is refreshed before a command uses it, with a rotating refresh token valid for 30 days. When the refresh fails, the command stops with `login_expired` and the `Next:` line `separe login --url <server>`.
- Signing in again replaces the stored login and revokes the old grant.

### Security

- The stored refresh token is a credential. Do not copy the file between machines.
- To revoke it, use `separe logout` or **Account › Connections**.
- A grant with an [agent policy](../../guides/ai-agents.md#agent-policies) is refused on the HTTP API (`403 agent_policy_requires_mcp`), because approvals only exist on MCP.
- Plain `http://` is accepted without a warning only for loopback addresses.
- The CLI checks that the OAuth endpoints and the answer belong to the server it asked (`issuer_mismatch` otherwise).

Errors:

- `not_separe`: the address did not answer as a Separe server. Pass the address of the server (the Studio is at `<url>/admin/`).
- `registration_disabled`: the server does not allow dynamic client registration (`SEPARE_OAUTH_DCR=0`). Use a token instead.
- `registration_failed`: the server refused the client registration.
- `issuer_mismatch`: the answer came from another server than the one asked.

![separe login --no-browser: the two-line mark and "Sign in to", then the authorization URL to open in a browser](../../images/cli-login.webp)

## logout and whoami

```bash
npx separe whoami                  # the stored login of SEPARE_URL (or the only one), checked live
npx separe whoami --url https://cms.example.com --json
npx separe logout                  # revoke on the server and delete it here
npx separe logout --all
```

- **`whoami`** calls the [`whoami` MCP tool](../mcp-tools/core-tools.md#core-tools) with the stored login. It prints the user, how it signed in, the Separe version and, per project, the role and permissions. Without a stored login for the server it stops with `not_logged_in`; a failed tool call is `mcp_error`.
- **`logout`** revokes the grant on the server (RFC 7009) and removes the entry. The file goes when it is empty. When the server cannot be reached, the login is still removed locally, and the output says to revoke it under **Account › Connections**.
- **`logout --all`** removes every stored login.

## agents

Connects the coding agents on this machine to a Separe server: it adds the Separe MCP server (`<server>/mcp`) to each agent, and installs the client [agent skills](../../getting-started/connect-an-agent.md#4-install-the-skills) into the repository. Only the URL is written: each agent signs in with OAuth once per server, so no secret lands in a config file ([Connect an agent](../../getting-started/connect-an-agent.md#1-connect-with-your-account)).

```bash
# Both: the MCP server in every coding agent found, and the skills in .claude/skills
npx separe agents --url https://cms.example.com
# What it would install: the skills and the agents found; nothing is written
npx separe agents --list
# Only the MCP server, in the repository's files, for Claude Code
npx separe agents mcp --scope project --client claude-code
# Only the skills, into another folder
npx separe agents skills --dir .cursor/skills
npx separe agents skills separe-best-practices
```

The forms:

- **`separe agents`**: both, the MCP server and the skills.
- **`separe agents mcp`**: only the MCP server.
- **`separe agents skills [name …]`**: only the skills. Without names, every client skill; named skills install whatever their kind.
- **`separe agents --list`**: the skills it would install (with where each comes from) and the agents it found. It changes nothing.

The server is `--url`, else `SEPARE_URL` (also from `.env.local` and `.env`), else the only stored login. The MCP server needs one; the skills work without a server, and with one they include its plugins' skills.

Flags:

- **`--client <ids>`**: the agents to configure: `claude-code`, `cursor`, `vscode`, `codex`, `gemini`, `opencode`, `windsurf`, or `all`. Default: the agents that look installed. For the user scope, their config folder exists in your home or their CLI is on `PATH`. For the project scope, the repository already has their project file or folder (`.mcp.json` or `.claude`, `.cursor`, `.vscode`, `.gemini`, `opencode.json`), or their program is on `PATH` (`claude`, `cursor`, `code`, `gemini`, `opencode`; on macOS also the Cursor or VS Code app). `all` writes every agent's file.
- **`--scope user|project`**: `user` (default, your editor settings) or `project` (files in the current folder, to commit for the team).
- **`--project <id>`**: the connection's default project, `<server>/mcp?project=<id>`. With `--scope project` it defaults to `projectId` of `separe.config.*` ([A repository's default project](../../getting-started/connect-an-agent.md#2-a-repositorys-default-project)).
- **`--dir <path>`**: where the skills go. Default `.claude/skills`; Cursor, Codex and others read any folder their agent is pointed at.
- **`--list`**: show the skills and the agents; change nothing.
- **`--force`**: replace an MCP entry of the same name that points elsewhere (JSON files), and skills that differ (local edits are lost).
- **`--dry-run`**: print the plan; write nothing.
- **`--json`**: `{ dryRun, scope, url, project, mcp: [{ client, scope, target, status, detail }], skills: [...], dir, warnings }`.

Advanced flags:

- **`--name <name>`**: the server's name in the agents' configs. Default `separe`. Use another one for a second server.
- **`--from <folder | git URL>`**: skills from another source ([Skills from a folder or git URL](#skills-from-a-folder-or-git-url)).

Exit code `1` when an agent reports a conflict or a skill was skipped.

![separe agents mcp --dry-run: for Claude Code the command it would run, for Cursor and VS Code the file and the entry it would add, and "Dry run: nothing was written"](../../images/cli-mcp-configure.webp)

### Where each agent is configured

The project scope (`--scope project`), one file per agent in the current folder:

- **Claude Code** (`claude-code`): `.mcp.json`.
- **Cursor** (`cursor`): `.cursor/mcp.json`.
- **VS Code** (`vscode`): `.vscode/mcp.json`.
- **Gemini CLI** (`gemini`): `.gemini/settings.json`.
- **OpenCode** (`opencode`): `opencode.json`.
- **Codex CLI** (`codex`) and **Windsurf** (`windsurf`) have no project scope.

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
- A skill that exists and differs is skipped (exit code `1`) unless you pass `--force`. Identical ones are left alone.
- When an MCP entry was added, the output reminds you that each agent asks you to sign in the first time it uses the server.

### Plugin skills

Plugins can ship skills ([Plugin API § Skills](../plugin-api/packaging.md#skills)). With a known server (`--url`, `SEPARE_URL` or the only stored login), `separe agents` and `separe agents skills` also install the skills of the plugins that are on in that server, read from `GET /v1/skills`.

- Named skills pick plugin skills too, as in `separe agents skills geo --url …`. A core skill of the same name wins.
- `separe agents --list` shows which plugin skills the server offers, next to the client skills.
- When the server's plugin skills cannot be listed, the command warns and installs the rest.

### Skills from a folder or git URL

`--from <folder | git URL>` installs the skills of another copy of the skills layout: a folder with `skills/<name>/SKILL.md`, or a git repository with that layout, such as a fork or a plugin's own skills while you write them. It takes every skill there, of any audience, and no plugin skills of a server. Cloning needs git and your credentials for the repository.

```bash
npx separe agents skills --from ../my-plugin
npx separe agents skills --from https://github.com/acme/separe-skills.git
```

The same client skills are also published as [`separecms/separe-skills`](https://github.com/separecms/separe-skills), for agents that install skills on their own:

```bash
npx skills add separecms/separe-skills
```

## help

```bash
npx separe                        # on a terminal: the start screen, then the client commands
npx separe help                   # the same
npx separe-server help            # every command
npx separe-server backup --help   # one command's page
```

Both print a summary from the same list (`sdk/cli/commands.ts`), in groups, laid out for the terminal's width: 80 columns when piped, at most 110. The options every command takes are listed once at the end ([Global options](../cli.md#global-options)). `<command> --help` prints the command's own page ([Help pages](../cli.md#help-pages)). A word that is not a command is an error with a suggestion, not the summary ([Errors](../cli.md#errors)).

On a terminal, bare `separe` and `separe-server` (and `help`) open with the banner and the [start screen](../cli.md#the-start-screen). Piped, or with `--help`, they print the list alone.

`separe help` prints the client commands in four groups and where the server's commands run:

```text
Separe CLI (the separe package): website and plugin commands against a Separe server.

Connect
  doctor      check the way to the server: health, versions, project, a query
  login       sign in through the browser (logout signs out)
  logout      revoke and delete a stored login
  whoami      who the stored login is: user, projects, permissions
  agents      add Separe to your coding agents: the MCP server and the skills

Code
  schema      the schema, the Structure and the dashboard as code
  deploy      schema, settings, automations and dictionary to the server
  …

Every command: --url --project --token --dataset --config --json --no-color
Server commands (init, serve, instance, backup server …) run where the server is
  installed: npx separe-server <command>
separe <command> --help shows its options. Docs:
  https://separe.dev/docs/reference/cli
```

`separe-server help` prints every command in four groups. The start of it:

```text
Separe CMS

Start
  init        set up this server: .env, database, first admin and project
  serve       start the server
  doctor      check this server; --url: the way to another one
  demo        the Demo site; demo website: its Next.js website
  upgrade     upgrade this server, or roll the upgrade back

Website and code
  login       sign in through the browser (logout signs out)
  …
```
