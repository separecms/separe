---
updated: 2026-12-24
---

# Quickstart: AI coding agents

This page is written for your AI coding agent: Claude Code, Cursor, Codex, Gemini CLI or similar. Tell it *"connect to Separe at https://cms.example.com, create a new project and set up the schema for this website"* and point it here.

The agent connects, creates the project when there is none, installs the skills, builds the content model in code, deploys it, adds sample content and hands the project back to you. The steps that need you: approving the sign-in in the browser, and restarting the agent once so it loads the MCP server. To connect an agent yourself, read [Connect an agent](connect-an-agent.md).

> [!NOTE]
> **Agents: follow these steps in order.** Tell the user in a line or two what you are doing at each step. Ask only the questions called out below, and use the flags shown so nothing else stops for input. If you have no terminal (an AI app builder or a chat without tools), skip steps 2 to 4: connect over MCP in your client's settings (OAuth, or a Bearer token: see **No browser?** below), use the MCP tools, and read [Connect an agent](connect-an-agent.md).

You need:

- the address of the Separe server (the Studio runs at `<url>/admin/`);
- Node.js 24 or newer.

**Pick your path.** Ask the user which one applies:

- **A project exists.** Follow steps 1 to 6.
- **The server has no project for this site yet.** Read [No project yet](#no-project-yet), then follow steps 1 to 6.
- **No Separe server yet.** Start one on this machine without questions: [A local server from scratch](#a-local-server-from-scratch).

**On this page**

- [1. Read the server's agent index](#1-read-the-servers-agent-index)
- [2. Sign in and connect MCP](#2-sign-in-and-connect-mcp)
- [3. Install the skills](#3-install-the-skills)
- [4. Build the schema in code and deploy it](#4-build-the-schema-in-code-and-deploy-it)
- [5. Create sample content](#5-create-sample-content)
- [6. Hand off](#6-hand-off)
- [No project yet](#no-project-yet)
- [A local server from scratch](#a-local-server-from-scratch)
- [Who owns the schema](#who-owns-the-schema)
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

   `--scope project` writes the repository's own MCP files. Without it, the command adds the server to the user-level configuration of every coding agent on the machine: run that form only when the user asks for it, and with `--dry-run` first. To configure only the agent you run in, name it:

   ```bash
   npx separe agents mcp --url <url> --scope project --client claude-code   # writes .mcp.json only
   ```

   `--client` takes `claude-code`, `cursor`, `vscode`, `codex`, `gemini`, `opencode`, `windsurf` or `all`.

2. Load the new MCP server. Most agents load MCP servers when they start, so the connection works in the **next** session:
   - **Claude Code** cannot add a server to a running session. Tell the user, in these words: *"Quit Claude Code and start it again in this folder with `claude --continue` (it keeps our conversation). Approve the `separe` server if it asks. Then type `/mcp`, pick **separe**, choose **Authenticate** and approve in the browser."*
   - Until then, keep working with the CLI: `separe login` already signed you in. `npx separe whoami` shows the projects, and [3. Install the skills](#3-install-the-skills), [4. Build the schema](#4-build-the-schema-in-code-and-deploy-it) and the CLI part of [5. Create sample content](#5-create-sample-content) work now.
3. Call the `whoami` tool. It shows the account, how it signed in and the permissions per project.
4. Call `get_project_context`. It shows the project, its languages, the project's instructions for agents and what is left to set up. Follow the instructions.
5. Write the project id from `whoami` (or `npx separe whoami`) into `.env.local` as `SEPARE_PROJECT_ID`, and the server address as `SEPARE_URL`, so the CLI and the website find them.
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

- **`separe login`** opens the browser. Pass `--no-browser` to print the address instead. The user signs in to the Studio and approves the request on the consent screen. They choose the project, or several projects in any of their organizations. The login never includes administration, so it cannot create projects ([No project yet](#no-project-yet)).

  The CLI stores the login in `~/.config/separe/credentials.json`, readable only by the user. It uses the login for `schema deploy`, `typegen` and the other commands, so no token goes into `.env`.
- **`separe agents mcp`** adds `<url>/mcp` to the coding agents installed on this machine: Claude Code, Cursor, VS Code, Codex CLI, Gemini CLI, OpenCode and Windsurf. It writes only the URL. Each agent asks the user to sign in with OAuth the first time it uses the server. One connection reaches every project the user chooses, in all their organizations.
  - The consent screen offers every permission. Read and drafts are preselected. Schema changes (`schema:write`) and project management (`admin`) are ticks under **Custom**: ask the user to tick `schema:write` when you will change the schema over MCP.
  - A call that needs a permission the connection lacks answers `403 insufficient_scope`. The client opens the consent screen again, or the user authenticates again (Claude Code: `/mcp`).
  - Add `--scope project` to write the repository's files instead, only for the coding agents this repository uses (their file or folder is here, or their program is installed): `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`. `--client all` writes every agent's file. With a `separe.config.*` that names `projectId`, the URL gets `?project=<id>`: the repository's default project.
  - Add `--project <id>` to name the default project yourself.
  - Add `--dry-run` to see the change first.

## 3. Install the skills

```bash
npx separe agents skills
```

This copies the client skills into `.claude/skills/`, with the plugin skills of the server you signed in to. For other agents, pass `--dir .cursor/skills` or another folder.

- Read `separe-best-practices` before you write Separe code. Load only the reference files its Quick Reference points to.
- `separe-content-modeling` helps with the model.
- Over MCP, the server skills (building a project, content, media, languages, administration) are resources `separe://skill/<name>`. `search_docs` and `read_docs` search and read the documentation of that server.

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

## 5. Create sample content

Create three to five sample documents, so the Studio and the website have something to show.

Over MCP:

1. Call `get_schema` for the field shapes.
2. Call `create_document` for each document.

With the CLI (the same session, before MCP is loaded): write the documents to a JSON file with `_id` values that start with `drafts.`, then create them.

```bash
npx separe documents create samples.json --dry-run   # validates, saves nothing
npx separe documents create samples.json
```

```json
[{ "_id": "drafts.welcome", "_type": "post", "title": "Welcome" }]
```

They are drafts: agents write drafts, and people publish. Publish them only when the user asks you to. Otherwise they wait in the Studio under **All tasks › Agent drafts**.

## 6. Hand off

Tell the user:

- the Studio address (`<url>/admin/`), and that the sample content is waiting there as drafts;
- what you modeled and where it lives (`separe.config.ts`);
- the next steps you can do: connect the website's pages ([Frontend integration](../guides/frontend-integration.md), with guides per framework), add preview and visual editing, or model more content.

## No project yet

Separe has no project for this site. Ask the user before you create one. Then pick the credential the user has.

**The user creates it.** The simplest way: **New project** in the Studio. Ask for the project id (in the address bar, `/admin/p/<id>/…`), then follow steps 1 to 6.

**An MCP connection with `admin`.** This needs a person who is an instance admin, or an administrator or developer of an organization.

1. Connect MCP (step 2). On the consent screen, the user keeps **All my projects** under **Where** and ticks **Manage the project** (`admin`) and **Change the content model** (`schema:write`) under **Custom**.
2. Call `create_project` with the site's name:

   ```json
   { "name": "My site" }
   ```

   The result has the project id and `schemaOwner: "live"`.
3. Call `get_project_context` with `project` set to the new id. Project tools work by name at once.
4. Write the id into `separe.config.ts` (`projectId`) and `.env.local` (`SEPARE_PROJECT_ID`). Run `npx separe agents mcp --url <url> --scope project` again: from the next session, the repository's connection defaults to the project.

A connection without `admin` gets `403 insufficient_scope` from `create_project`; the user ticks `admin` when the consent screen opens again.

**An organization token** (`tsg_…`). An organization administrator creates it in the Studio under **Organization settings › API** with the role `developer`. It works with the CLI in this session:

```bash
export SEPARE_URL=<url>
export SEPARE_TOKEN=tsg_...
npx separe api GET /v1/organizations                                                # the organization id
npx separe api POST /v1/projects --data '{"name":"My site","organizationId":"<org id>"}'
```

The answer's `project.id` is the new project. The same token deploys its schema and writes its content: keep `SEPARE_TOKEN` and continue with step 3 (skip `separe login`). Store it only in `.env.local`, never in git.

**A personal agent token of an instance admin** (`tsu_…`). It works over MCP only, in every project, and can call `create_project`. On the server:

```bash
npx separe-server tokens create --personal --email <admin email>
```

It prints the token once and a `claude mcp add` command with it.

## A local server from scratch

No server yet, and the user wants one on this machine. This needs no browser and asks no questions.

1. Make a folder for the server next to the website (not inside it), and create the server with an admin, a project and the blog starter schema:

   ```bash
   npm create separe my-cms -- --yes --admin-email <user's email> --project "My site" --template blog
   ```

   It prints the admin's generated password once, the project id and the Studio address. Give the password to the user; do not store it. `--template clean` is the alternative: only site settings.
2. Start the server and leave it running (in the background):

   ```bash
   cd my-cms && npm start
   ```

   The address is `http://localhost:4400`, or the next free port that init printed.
3. Create the credentials on the server, in `my-cms`:

   ```bash
   npx separe-server tokens create --project <id> --role developer        # tsk_…: the CLI and MCP, this project
   npx separe-server tokens create --personal --email <user's email>      # tsu_…: MCP only, every project
   ```

   Each prints its secret once. The project token goes into the website's `.env.local` (see **No browser?** in step 2). The personal token is for an MCP connection that also creates projects.
4. Continue with step 3 in the website's repository. `my-cms/separe.config.ts` has the starter schema as code: copy it into the website's `separe.config.ts` and change it there.

## Who owns the schema

Every project has one schema owner, shown by `get_schema` and `separe schema diff`.

- **New projects start `live`.** The Studio and `upsert_type` edit the schema.
- **On a live schema, create the whole model in one call:** `upsert_type { types: [...], dryRun: true }`, then the same call without `dryRun`. The types are checked together, so references among them may come in any order.
- **A personal agent token works only over MCP.** On the HTTP API it answers `401 token_requires_mcp`; for scripts, sign in with `npx separe login` or use a project token.
- **The first `separe schema deploy` makes code the owner**, without `--takeover` while nothing was modeled live. From then on the schema changes in `separe.config.ts`, and live schema tools answer `409 schema_managed_in_code`.
- A deploy to a project that was modeled live stops with `409 schema_managed_live`. Pull the live schema into code first (`npx separe schema pull --out schema.ts`), and deploy with `--takeover` only after the user agrees.

Details: [Content modeling › Owner: code or live](../guides/content-modeling/deploying.md#owner-code-or-live).

## If something fails

**`separe login` cannot reach the server.** Check the URL (no `/admin` at the end) and that the server runs. This checks the way:

```bash
npx separe doctor --url <url>
```

**The consent screen does not list the project** (under **Where › Change**). The user is not a member of it. An administrator invites them, or they pick another project.

**A tool answers `project_required`.** The connection reaches several projects and has no default. Pass `project`, or make the repository's project the default ([step 2](#2-sign-in-and-connect-mcp)).

**A tool answers `personal_agent_access_disabled` or `agent_access_revoked`.** That organization turned off agents connected with people's accounts, or revoked this connection there. Ask the user; a project token works there ([Connect an agent: project agent tokens](connect-an-agent.md#project-agent-tokens-for-robots)).

**A tool answers `forbidden` or `tool_not_granted`.** Call `whoami` and compare the permissions with what the tool needs ([Permissions](../reference/permissions.md)). The user's own role lacks it: a project admin gives them a role that has it.

**`schema deploy` answers `409 schema_managed_live`.** The schema was modeled live (in the Studio or with `upsert_type`). Ask the user before taking it to code with `--takeover` ([Who owns the schema](#who-owns-the-schema)).

**`upsert_type` answers `409 schema_managed_in_code`.** Code owns the schema: change `separe.config.ts` and run `npx separe schema deploy`.

**A tool answers `403 insufficient_scope`.** The connection was not given the permission the call needs (`schema:write`, `admin`). Ask the user to approve it: the client opens the consent screen, or in Claude Code the user runs `/mcp`, picks **separe** and authenticates again, then ticks it under **Custom**.

**The MCP server does not show up in the agent.** Restart the agent (Claude Code: quit, then `claude --continue`). A config with comments is reported with the line to add by hand. To see the agents it finds and what it would write:

```bash
npx separe agents --list
npx separe agents mcp --dry-run
```

**`separe whoami` says the login is no longer valid.** The grant was revoked or expired. Sign in again:

```bash
npx separe login --url <url>
```

The commands are in the [CLI reference](../reference/cli/login-and-agents.md#login), the tools in the [MCP tools reference](../reference/mcp-tools/core-tools.md#core-tools).
