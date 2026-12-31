---
updated: 2026-12-31
---

# Connect an agent

Connect Claude Code, Cursor, claude.ai or another MCP client to Separe's MCP server at `/mcp`, choose what the agent may do, and install the agent skills. The agent can then read the schema, query content, write drafts and run administration tasks.

In the Studio: [Give an AI a part of your content](../manual/mcp-servers.md).

A coding agent that should do all of this itself follows the [Quickstart for AI coding agents](ai-coding-agents.md), which is written for the agent.

**On this page**

- [1. Connect with your account](#1-connect-with-your-account)
- [2. A repository's default project](#2-a-repositorys-default-project)
- [3. Choose what the agent may do](#3-choose-what-the-agent-may-do)
- [Project agent tokens for robots](#project-agent-tokens-for-robots)
- [Several organizations](#several-organizations)
- [4. Install the skills](#4-install-the-skills)
- [What the agent gets](#what-the-agent-gets)
- [Next steps](#next-steps)

## 1. Connect with your account

Run this once per Separe server:

```bash
npx separe agents --url https://cms.example.com
```

- It adds one `separe` server to every coding agent it finds: Claude Code, Cursor, VS Code, Codex CLI, Gemini CLI, OpenCode and Windsurf.
- It writes only the URL. There is no secret to copy.
- It also installs the client skills into `.claude/skills` ([step 4](#4-install-the-skills)). `separe agents mcp` adds the MCP server only.
- The first time an agent uses the server, it opens Separe in your browser.
- On the consent screen you choose where the agent reaches and what it may do.

One connection is enough for all your work on that server. It reaches every project you choose, in all your organizations, including projects you join later when you pick **All my projects**. The agent acts as you and never gets more than your role in a project.

**A server without projects** works too:

1. An instance admin, or an organization's administrator or developer, connects with **All my projects** and ticks `admin` under **Custom**.
2. The agent creates the first project with `create_project`. That tool and `list_organizations` are listed while the connection has no project.

With "Ask me before admin changes", `create_project` waits in the Inbox of the organization's administrators ([Approvals outside projects](../guides/approvals.md#approvals-outside-projects)).

Preview the changes first, or configure only some agents:

```bash
npx separe agents --list
npx separe agents mcp --url https://cms.example.com --dry-run
npx separe agents mcp --url https://cms.example.com --client claude-code,cursor
```

An entry of the same name that points elsewhere is reported as a conflict, not overwritten. The [CLI reference](../reference/cli/login-and-agents.md#agents) lists the files per agent.

### Claude Code only

```bash
claude mcp add --transport http separe https://cms.example.com/mcp
```

Then type `/mcp` in Claude Code, pick **separe**, choose **Authenticate** and approve in the browser.

### claude.ai and Claude Desktop

1. Open **Settings › Connectors › Add custom connector**.
2. Enter the URL `https://cms.example.com/mcp`. Leave the client ID and secret empty.
3. Click **Connect** and approve on the Separe consent screen.

Connectors call from Anthropic's servers. The server must be on public HTTPS, and `SEPARE_PUBLIC_URL` must be exactly that URL.

### Other clients

Clients that support MCP OAuth need only the URL:

```json
{ "mcpServers": { "separe": { "type": "http", "url": "https://cms.example.com/mcp" } } }
```

Separe supports dynamic client registration and PKCE. The protocol details are in the [HTTP API reference](../reference/http-api/meta-and-mcp.md#oauth-for-mcp-clients).

In the Studio, **Connect an agent** shows these commands. It is one dialog, wherever it opens: pick your client (**Claude**, **Cursor**, **Codex**, **ChatGPT** or **Other**) and copy its setup; **Other** has the `npx separe agents mcp` command that sets up any client. In a project (**Settings › API › Connections**, the Getting started checklist, Submissions) it makes that project the default; under **Organization settings › API** and **Account › Connections** it connects your account without one. **Settings › API › Connections** and **Account › Connections** open it from the same card.

### Manage your connections

**Account › Connections** (`/admin/account/connections`) lists every app you connected and every personal agent token, per organization. Disconnect one there; it stops working at once in every organization.

- You get an email for each new connection.
- Changing or resetting your password and **Sign out everywhere** disconnect them all. Connect again afterwards ([step 1](#1-connect-with-your-account), [Security: Account recovery](../self-hosting/security.md#account-recovery)).

## 2. A repository's default project

A coding agent in a website repository works on that site's project. Configure the repository, not your user:

```bash
npx separe agents mcp --url https://cms.example.com --scope project
```

- It writes the repository's files: `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json` and others.
- When the repository has a `separe.config.*` with `projectId`, the URL becomes `https://cms.example.com/mcp?project=<projectId>`.
- Name the project yourself with `--project` and its id:

  ```bash
  npx separe agents mcp --url https://cms.example.com --scope project --project i7598nwo
  ```

With a default project:

- project tools act in that project when the agent does not pass `project`;
- the server instructions, `get_project_context` and the schema digest describe it;
- the agent still reaches your other projects by passing `project`.

A default project outside what the connection may reach is refused on every request with `403 project_not_allowed` and a hint. The header `X-MCP-Project: <id>` does the same as the query string, like `X-MCP-Toolsets` does for toolsets.

Without a default project, a connection that reaches several projects needs `project` on every project tool. It never writes to a project the agent did not name.

## 3. Choose what the agent may do

The consent screen shows two things side by side:

- **Left: who asks.** The app's name, the account it acts as, and whether the app is verified. **Returns to** shows where your browser goes afterwards.
  - An unverified app registered itself, so its name is not checked. The screen says when, such as *Registered itself 3 minutes ago*. Continue only if you started connecting it just now.
  - Signed in with the wrong account? Choose **Not you? Sign out**. After you sign in again, the same request opens again.
- **Right: what it may do and where.** Your answer, **Deny** or **Allow access**, stays at the bottom of the window.

Under **What it can do**, choose one of these:

- **Read only**: reads content, drafts and the schema. Changes nothing.
- **Drafts, reviewed by a person** (recommended, chosen for you): also writes drafts and uploads images and files. A person reviews and publishes them.
- **Drafts and publishing**: also publishes, unpublishes and deletes documents. It says **Makes changes live**.
- **Custom**: one checkbox per permission, for schema changes or managing the project (`admin`). Each permission says what it allows first, with its scope code (such as `content:publish`) after it. The ones that change what is live or how the project runs say so, such as **Makes changes live** on publishing.

The screen offers only the permissions the app asked for, and the agent never gets more than your role allows in a project. MCP clients ask for every permission, because the server names them all when the client first connects. Publishing, schema changes and admin are never chosen for you.

**When the agent needs more later.** Say the agent was given drafts and now has to change the schema or create a project. The server answers its call with `403 insufficient_scope` and names the permission.

- Clients that support it open the consent screen again by themselves.
- In Claude Code you can also reconnect: run `/mcp`, choose the server and authenticate again.

Either way, the screen knows the connection you gave the app before. It says *… asks for more access* and opens on **Custom**:

- What the connection has now is ticked, and so are its projects, datasets and **Ask me before admin changes**.
- The permission the call needed is ticked too.
- Every permission the connection does not have yet is marked **Newly requested**.

Untick what you do not want. The agent gets exactly what is ticked, and never more than your role allows. Admin connections ask you to confirm it's you, as on a first connection.

**One connection per app.** When you allow an app you connected before, the new connection replaces the earlier one. The left column says so under **Replaces your connection**.

- A limit you set on the app ([Limits on changes](../guides/ai-agents.md#limits-on-changes)) stays. The consent screen shows it.
- The earlier connection keeps working until the app has its new access. Then it ends, and **Account › Connections** lists the app once.
- The activity log records it as replaced (`oauth.grant_replaced`).
- Only your own connections of that same app are replaced. Other apps, and other people's connections of the same app, stay as they are.

When an app you have not connected yet asks again (a new registration), the screen starts with the choice you allowed it last time (**Read only**, **Drafts, reviewed by a person** or **Drafts and publishing**). This browser remembers it per app; nothing is granted until you choose **Allow access**. After **Custom**, the screen starts with the recommended choice again.

**Where** shows the projects and datasets in one line, for example *All my projects · Every dataset my role can use*. Choose **Change** to pick organizations and projects, or to limit the datasets per project.

Everything an agent writes as a draft waits in **All tasks › Agent drafts**. A person keeps, undoes or publishes the change there.

To make an agent with publishing or admin rights ask first, give it an **agent policy** ([Agent policies](../guides/ai-agents.md#agent-policies)). With `admin` ticked, **Ask me before admin changes** (off unless you tick it) makes admin, organization and server changes wait for an administrator's approval.

Write the project's house rules (tone, language, what never to do) as [instructions](../guides/ai-instructions.md). Every MCP client receives them when it connects, and so does every AI in Separe.

Roles, datasets, type limits and the full permission list are on [Access control](../guides/access-control.md).

## Project agent tokens for robots

Use a project token (`tsk_…`) for CI, builds, servers and shared bots that must not depend on a person. It belongs to the project, keeps working when people leave, and works on the HTTP API and on `/mcp`.

1. Open **Settings › API › Tokens** and click **New token**.
2. Under **Used by**, choose **Agent or robot**. It creates a `contributor` token limited to 120 requests per minute, and shows the command and the JSON config once.
3. For another role, choose **Website or script** and pick the role.

**Connect an agent** links to the same dialog (**New agent token**).

Send it as a Bearer header:

```bash
claude mcp add --transport http separe https://cms.example.com/mcp \
  --header "Authorization: Bearer tsk_..."
```

Token roles:

- **viewer**: reads content, drafts and the schema. A read-only assistant.
- **contributor**: also writes drafts and uploads assets; never publishes. The usual agent.
- **editor**: also publishes, unpublishes and deletes. A bot you trust to publish.
- **developer**: also changes the schema and the optional modules. Schema work, CI.
- **admin**: everything, including members, tokens and webhooks. Only with an agent policy that asks first.

An AI that should see only a part of the content, such as a chat on your website, gets a [custom MCP server](../guides/mcp-servers.md) with tokens of its own instead.

A client that cannot do OAuth but should act as you uses a **personal agent token** (`tsu_…`) instead: **Account › Connections › New agent token**. It reaches the same organizations and projects as an OAuth connection and shows its secret once.

## Several organizations

People often work in several organizations: an agency and its clients' own organizations, or a freelancer with several clients. One connection covers all of them.

- On the consent screen keep **All my projects**, or choose **Where › Change**, then **Choose organizations and projects**, and pick organizations, each with all of its projects or some.
- `list_projects` shows the organization of each project. `list_organizations` lists every organization the connection reaches.
- Each organization stays in control. Its administrators see the connections that reach it under **Organization settings › API**, and revoke one there. It keeps working in your other organizations.
- A connection limited to some projects sees only those projects in the organization's data too (the overview, members, activity and usage). Organization-wide settings answer `403 limited_to_projects`.
- An organization can turn off personal agent access. Your connection then answers `403 personal_agent_access_disabled` for its projects; use a project token there.
- `whoami` shows each organization with its status: `active`, `revoked` or `disabled`.

Details: [Organizations: connections](../guides/organizations.md#connections).

## 4. Install the skills

Install the client skills into the website or plugin repository:

```bash
npx separe agents skills                         # client skills → .claude/skills/<name>/SKILL.md (Claude Code)
npx separe agents skills --dir .cursor/skills    # Cursor, Codex and other agents
npx separe agents skills --force                 # update after a Separe upgrade (overwrites local edits)
npx separe agents --list                         # the skills and the agents it finds
```

With a known server (`--url`, `SEPARE_URL` or your login), the skills of the plugins that are on there are installed too.

With Claude Code, Cursor or Codex, you can install everything as a plugin instead ([Ecosystem: the plugin](ecosystem.md#the-separe-plugin)):

```text
/plugin marketplace add separecms/separe-skills
/plugin install separe@separe-skills
```

Any other agent can get the client skills with the `skills` CLI. Pin a version with `@v<version>`.

```bash
npx skills add separecms/separe-skills
```

### Server skills and client skills

Tools give an agent abilities. **Skills** give it the procedure for a whole task: which tools and CLI commands to use, and which safety steps not to skip. They use the open [Agent Skills](https://agentskills.io) format and come in two kinds ([Ecosystem: which agent uses what](ecosystem.md#which-agent-uses-what)):

- **Server skills** are for an agent connected over MCP, as on this page. There is nothing to install.
  - The agent finds them as MCP resources `separe://skill/<name>` and in `/llms.txt`.
  - `GET /v1/skills` serves them over HTTP. It is public, because they hold no project data.
  - They ship with the server, so they always match the version it runs.
- **Client skills** are for a coding agent in a website or plugin repository. They need no MCP connection or running server. They use the `separe` package, the CLI and HTTP with a token.

The install command copies the skills of the installed `separe` package, offline. That package carries the client skills only. The server skills ship with `@separecms/server`, and an agent reads them over MCP.

The same client skills are mirrored to [`separecms/separe-skills`](https://github.com/separecms/separe-skills).

Each skill keeps its `SKILL.md` short: when to apply, Global Rules and a Quick Reference. The detail is in `references/<topic>.md`, which agents read only when the task needs it. The references are installed next to `SKILL.md`, and over MCP they are `separe://skill/<name>/references/<topic>.md`.

### The skills

Client skills:

- **`separe-best-practices`**: building on Separe. Global Rules and a Quick Reference of topic files loaded on demand: get started, schema, Structure, GROQ, typegen; Next.js, Astro, SvelteKit, Nuxt, React Router, Angular, static sites, other languages; images, Portable Text, visual editing, live content and revalidation, forms, localization, SEO and GEO, plugins.
- **`separe-content-modeling`**: modeling principles. Documents and objects, references or embedding, singletons, page builders, taxonomies, localization models, evolving a model.
- **`separe-migration`**: moving content in. From WordPress (`separe-server migration import-acf`, content import), from Sanity (dataset export and import), from Markdown, spreadsheets (the CSV import) and other sources.

Server skills:

- **`separe-craft`**: a whole project from a person's plain words. Understand, look, plan, model, content, settings, check and hand over, with what stays with a person. [Craft](../self-hosting/modules.md#craft-craft) in the Studio works by the same skill.
- **`separe-content-ops`**: finding, writing, validating and publishing content. Bulk edits with a snapshot first, releases and schedules, history and the Trash, private documents, the knowledge base and Notion-style views, CSV import and export, Submissions, tasks.
- **`separe-media`**: uploads, alt text, the media library, replacing a file everywhere, focal points, embeds, private files.
- **`separe-i18n`**: languages, field- and document-level translation, the translation workflow, the UI dictionary, translated URLs.
- **`separe-admin`**: projects, datasets, members, roles and profiles, organizations, tokens (instance tokens too), agent policies, webhooks, CORS, modules and plugins with their settings, email, the firewall, live schema and forms for projects without a repository, snapshots and server backups, the activity log and logging limits, health, the site address and updates, with dry runs.
- **`separe-automations`**: automations from a sentence. Format, validation, dry runs, runs and failures. Automations are a module that is off by default.

Plugins add their own server skills, served the same way where the plugin is on. The built-in SEO plugin ships `seo`.

Links inside server skills point to the server's public documentation pages (`<server>/llms/<path>`), which any agent can open. Client skills link to the same pages of their version on GitHub. Keep site-specific procedures as your own skills next to the installed ones.

## What the agent gets

- **The [core tools](../reference/mcp-tools/core-tools.md#core-tools).** Every tool is annotated as read-only, idempotent or destructive, and risky ones take `dryRun`. Among them:
  - `get_project_context`: start here. Role, datasets, languages, agent instructions and what is left to set up.
  - `whoami`: which account, how it signed in, and the permissions per project. The first stop when something is forbidden.
  - `search_docs` and `read_docs`: the documentation of this server's version.
  - `get_schema`, `query`, `get_document`, `create_document`, `edit_document`, `publish`, `upload_asset`, releases, settings, and more.
- **`call_api`** runs any HTTP route of the project as the agent, so nothing is out of reach. `describe_api { filter: "<word>" }` finds the routes and `describe_api { route }` gives one route's request body.
- **Toolsets** add dedicated tools for a task: `content`, `releases`, `forms`, `automations`, `admin` and others. Each tool is in one toolset. Add them to the URL (`/mcp?toolsets=core,forms`) or send the header `X-MCP-Toolsets`. `toolsets=all` lists every tool the credential may use, which is a long list for a model: name the toolsets a task needs ([what it costs](../reference/mcp-tools.md#toolsets)). A name that is not a toolset is refused with `unknown_toolset` and the valid names.
- **`call_tool`** runs any tool the agent may use by its name, also one the client does not list. `get_project_context { tools: true }` names them ([call_tool](../reference/mcp-tools/core-tools.md#call_tool)).
- **Resources**: `separe://schema`, `separe://llms.txt`, recent documents as `separe://doc/<id>`, the skills and the docs.
- **The schema in context**: tool descriptions carry a digest of the content model, including your field descriptions.

**Who edits the schema.** A new project starts `live`: an agent models it with `upsert_type`, and people in the Studio. An agent working in the site's repository writes `separe.config.ts` instead and deploys it:

```bash
npx separe schema deploy
```

The first deploy makes code the owner, without `--takeover` while nothing was modeled live. From then on, live schema tools such as `upsert_type` answer `409 schema_managed_in_code`. `get_schema` shows the owner ([Content modeling](../guides/content-modeling/deploying.md#owner-code-or-live)).

Every tool, resource, prompt and toolset is listed in the [MCP tools reference](../reference/mcp-tools.md).

## Next steps

- Let the agent set up a website end to end: [Quickstart: AI coding agents](ai-coding-agents.md).
- Try a prompt: *"Look at the project context and draft a post about our spring opening. Leave it as a draft."*
- [Agent policies, AI actions and Tasks](../guides/ai-agents.md): approvals, the ✨ AI actions in the Studio, the review queue, rate limits and security notes.
- [MCP tools reference](../reference/mcp-tools.md): every tool with its arguments.
