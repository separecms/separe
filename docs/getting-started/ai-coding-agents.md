---
updated: 2026-12-13
---

# Quickstart: AI coding agents

This page is written for your AI coding agent: Claude Code, Cursor, Codex, Gemini CLI or similar. Tell it *"connect to Separe at https://cms.example.com and set up this website"* and point it here.

The agent connects over MCP, installs the skills, builds the content model in code, deploys it, adds sample content and hands the project back to you. The only step that needs you is approving the sign-in in the browser. To connect an agent yourself, read [Connect an agent](connect-an-agent.md).

> [!NOTE]
> **Agents: follow these steps in order.** Tell the user in a line or two what you are doing at each step. Ask only the questions called out below, and use the flags shown so nothing else stops for input. If you have no terminal (an AI app builder or a chat without tools), skip steps 2 to 4: connect over MCP in your client's settings (OAuth, or a Bearer token: see **No browser?** below), use the MCP tools, and read [Connect an agent](connect-an-agent.md).

You need two things:

- the address of the Separe server (the Studio runs at `<url>/admin/`);
- Node.js 24 or newer.

No Separe server yet? The user starts one with `npm create separe` ([Quick start](quick-start.md)).

**On this page**

- [1. Read the server's agent index](#1-read-the-servers-agent-index)
- [2. Sign in and connect MCP](#2-sign-in-and-connect-mcp)
- [3. Install the skills](#3-install-the-skills)
- [4. Build the schema in code and deploy it](#4-build-the-schema-in-code-and-deploy-it)
- [5. Create sample content over MCP](#5-create-sample-content-over-mcp)
- [6. Hand off](#6-hand-off)
- [If something fails](#if-something-fails)

## 1. Read the server's agent index

1. Fetch `<url>/llms.txt`. It is public and lists every documentation page and skill of the version the server runs. It is more reliable than what you remember about Separe.
2. Ask the user one question: **what is the website for?** For example a blog, a marketing site or a product catalog. Use the answer for the content model. If they are unsure, model a blog.

## 2. Sign in and connect MCP

1. In the website's repository, install the client, sign in and configure MCP. Without a repository, create an empty folder and start with the first line.

   ```bash
   npm init -y                                                    # only in a new, empty folder
   npm install separe
   npx separe login --url <url>
   npx separe agents mcp --url <url> --scope project --dry-run   # shows the files it would write
   npx separe agents mcp --url <url> --scope project             # this repository only
   ```

   `--scope project` writes the repository's own MCP files. Without it, the command adds the server to the user-level configuration of every coding agent on the machine: run that form only when the user asks for it, and with `--dry-run` first.

2. Restart or reload your MCP connection.
3. Call the `whoami` tool. It shows the account, how it signed in and the permissions per project.
4. Call `get_project_context`. It shows the project, its languages, the project's instructions for agents and what is left to set up. Follow the instructions.
5. Write the project id from `whoami` into `.env.local` as `SEPARE_PROJECT_ID`, and the server address as `SEPARE_URL`, so the CLI and the website find them.
6. Once `separe.config.ts` names the project (`projectId`), run the project-scope command again to make it the repository's default project, then reload MCP:

   ```bash
   npx separe agents mcp --url <url> --scope project
   ```

   Project tools then act in this project without a `project` argument. Other projects of the user stay reachable when the user asks for them.

**No browser?** When no person can approve a sign-in, use a project token instead of `separe login`:

1. On the server, create a token with the role the work needs (`developer` for schema and content, `editor` for content only). It prints the token once, and an MCP connect command:

   ```bash
   npx separe-server tokens create --project <id> --role developer
   ```

   Or ask the user for one from **Settings › API › Tokens** in the Studio. On the demo project, the **Agent token** that `separe demo` prints writes drafts only: step 4 needs this `developer` token, and `separe demo` prints the command with the demo's project id.
2. Put it in `.env.local` of the repository. The CLI reads `.env.local`, then `.env`:

   ```bash
   # .env.local
   SEPARE_URL=<url>
   SEPARE_PROJECT_ID=<id>
   SEPARE_TOKEN=tsk_...
   ```

3. Send it to MCP as a Bearer header, for example with Claude Code:

   ```bash
   claude mcp add --transport http separe "<url>/mcp" --header "Authorization: Bearer tsk_..."
   ```

   Other agents take the same header in their MCP configuration ([Connect an agent](connect-an-agent.md)).

What the two commands do:

- **`separe login`** opens the browser. Pass `--no-browser` to print the address instead. The user signs in to the Studio and approves the request on the consent screen. They choose the project, or several projects in any of their organizations. The grant never includes administration.

  The CLI stores the login in `~/.config/separe/credentials.json`, readable only by the user. It uses the login for `schema deploy`, `typegen` and the other commands, so no token goes into `.env`.
- **`separe agents mcp`** adds `<url>/mcp` to the coding agents installed on this machine: Claude Code, Cursor, VS Code, Codex CLI, Gemini CLI, OpenCode and Windsurf. It writes only the URL. Each agent asks the user to sign in with OAuth the first time it uses the server. One connection reaches every project the user chooses, in all their organizations. Read and drafts are preselected; the user ticks more.
  - Add `--scope project` to write the repository's files instead: `.mcp.json`, `.cursor/mcp.json` and `.vscode/mcp.json`. With a `separe.config.*` that names `projectId`, the URL gets `?project=<id>`: the repository's default project.
  - Add `--project <id>` to name the default project yourself.
  - Add `--dry-run` to see the change first.

## 3. Install the skills

```bash
npx separe agents skills
```

This copies the client skills into `.claude/skills/`, with the plugin skills of the server you signed in to. For other agents, pass `--dir .cursor/skills` or another folder.

- Read `separe-best-practices` before you write Separe code. Load only the reference files its Quick Reference points to.
- `separe-content-modeling` helps with the model.
- Over MCP, the server skills (content, media, languages, administration) are resources `separe://skill/<name>`. `search_docs` and `read_docs` search and read the documentation of that server.

With Claude Code, Cursor or Codex, the user can install all of this as a plugin instead ([Ecosystem: the plugin](ecosystem.md#the-separe-plugin)):

```text
/plugin marketplace add separecms/separe-skills
/plugin install separe@separe-skills
```

## 4. Build the schema in code and deploy it

The schema lives in the repository, like a Sanity Studio's.

1. Create `separe.config.ts` with `defineType` and `defineField` from `separe/schema`, for the content the user described:
   - documents for things that stand alone (posts, pages, authors);
   - references between them;
   - objects for parts of a document;
   - a singleton for site settings.
2. Show the user the diff:

   ```bash
   npx separe schema diff      # the changes, which are breaking, and the documents each affects
   ```

3. After the user has seen the diff, deploy and generate types:

   ```bash
   npx separe schema deploy
   npx separe typegen --out separe.types.ts
   ```

Never use `--force` or `--takeover` without the user's explicit consent. Details: [Content modeling](../guides/content-modeling.md) and the [schema reference](../reference/schema.md).

## 5. Create sample content over MCP

Create three to five sample documents, so the Studio and the website have something to show.

1. Call `get_schema` for the field shapes.
2. Call `create_document` for each document.

They are drafts: agents write drafts, and people publish. Publish them with `publish` only when the user asks you to. Otherwise they wait in the Studio under **Tasks › Agent drafts**.

## 6. Hand off

Tell the user:

- the Studio address (`<url>/admin/`), and that the sample content is waiting there as drafts;
- what you modeled and where it lives (`separe.config.ts`);
- the next steps you can do: connect the website's pages ([Frontend integration](../guides/frontend-integration.md), with guides per framework), add preview and visual editing, or model more content.

## If something fails

**`separe login` cannot reach the server.** Check the URL (no `/admin` at the end) and that the server runs. This checks the way:

```bash
npx separe doctor --url <url>
```

**The consent screen does not list the project** (under **Where › Change**). The user is not a member of it. An administrator invites them, or they pick another project.

**A tool answers `project_required`.** The connection reaches several projects and has no default. Pass `project`, or make the repository's project the default ([step 2](#2-sign-in-and-connect-mcp)).

**A tool answers `personal_agent_access_disabled` or `agent_access_revoked`.** That organization turned off agents connected with people's accounts, or revoked this connection there. Ask the user; a project token works there ([Connect an agent: project agent tokens](connect-an-agent.md#project-agent-tokens-for-robots)).

**A tool answers `forbidden`.** Call `whoami` and compare the permissions with what the tool needs ([Permissions](../reference/permissions.md)). The user can approve a wider grant by signing in again.

**`schema deploy` answers `409 schema_managed_in_code`, or says the owner is `live`.** The schema is edited in the Studio. Ask the user before taking it back to code with `--takeover`.

**The MCP server does not show up in the agent.** Reload the agent. A config with comments is reported with the line to add by hand. To see the agents it finds and what it would write:

```bash
npx separe agents --list
npx separe agents mcp --dry-run
```

**`separe whoami` says the login is no longer valid.** The grant was revoked or expired. Sign in again:

```bash
npx separe login --url <url>
```

The commands are in the [CLI reference](../reference/cli/login-and-agents.md#login), the tools in the [MCP tools reference](../reference/mcp-tools/core-tools.md#core-tools).
