---
updated: 2026-12-24
---

# Agent policies, AI actions and Tasks

Agents in Separe write **drafts**, and a person reviews and publishes them. This page covers what happens after an agent is connected: what it may do, which calls wait for a person, and where people decide them.

In the Studio: [Check what an AI agent wrote](../manual/check-ai-work.md).

To connect an agent first, read [Connect an agent](../getting-started/connect-an-agent.md). Roles and tokens are on [Access control](access-control.md). Every MCP tool is in the [MCP tools reference](../reference/mcp-tools.md).

**On this page**

- [Managing everything with agents](#managing-everything-with-agents)
  - [One agent for all your projects](#one-agent-for-all-your-projects)
  - [Let an agent create a project](#let-an-agent-create-a-project)
  - [Agent policies](#agent-policies)
  - [Permission recipes](#permission-recipes)
  - [Approvals](#approvals)
- [AI actions](#ai-actions)
  - [LLM provider configuration](#llm-provider-configuration)
- [Tasks](#tasks)
- [Activity feed](#activity-feed)
- [Rate limits and type scopes](#rate-limits-and-type-scopes)
- [Security notes](#security-notes)
- [Example prompts](#example-prompts)
- [Configuration reference](#configuration-reference)

## Managing everything with agents

Agents can do over MCP what a person does in the Studio: create projects, define the schema, write and publish content, upload media, invite members, create roles and tokens, configure plugins, take and restore snapshots, and read the activity log.

- **Settings** use two core tools: `get_settings` and `update_settings`. That covers the project, sites, languages and URLs, redirects, history, the activity log, translation, analytics and email.
- **Toolsets** list more tools: every tool is in exactly one toolset (`content`, `pages`, `data`, `releases`, `media`, `schema`, `i18n`, `collaboration`, `forms`, `automations`, `email`, `analytics`, `ai`, `admin`, `instance`, `organizations`, or a plugin's name). Add them to the MCP URL, as in `?toolsets=core,releases`. A name that is not a toolset lists nothing; the server instructions and `get_project_context` say so ([Toolsets](../reference/mcp-tools.md#toolsets)).
- **Tools outside the loaded toolsets** run through the core tool `call_tool { name, arguments }`. Clients such as Claude Code call only listed tools. With `call_tool` they reach every tool the credential may use, under the same permissions, policy and approvals. `describe: true` returns the tool's input schema without running it ([call_tool](../reference/mcp-tools/core-tools.md#call_tool)).
- **Everything without a dedicated tool** goes through `call_api`, which runs one HTTP route as the agent. That covers members, invitations, roles, datasets, CORS, webhooks, plugins, backups and the activity log. `describe_api { filter }` lists the routes and `describe_api { route }` gives one route's request body.
- **The Studio assistant and custom agents** get a limited `call_api`: it reads every route they may read, and writes only in the policy groups of their toolsets. Another write answers `403 route_not_in_toolsets` ([AI assistant](ai-assistant.md#the-http-api), [Custom agents](custom-agents.md)).

The [MCP tools reference](../reference/mcp-tools.md#tools-by-toolset) lists every tool. The [coverage matrix](../reference/mcp-tools/policies.md#coverage-matrix) shows what stays human-only: approving requests, OAuth consent, personal tokens, owner and instance-admin grants, deleting projects and users, and your account.

**Skills** give a connected agent the procedure for each area, with the dry runs and confirmations it must not skip. The server skills (`separe-content-ops`, `separe-admin`, `separe-i18n`, `separe-media` and `separe-automations`) are served over MCP, with nothing to install ([Connect an agent: the skills](../getting-started/connect-an-agent.md#the-skills)).

Rules for these calls:

- They need the matching permission. Most need `admin`.
- The credential's agent policy decides which of them wait for a person. A `call_api` call counts in the group of its route.
- Every write call is in the [activity log](activity.md#bulk-writes-and-mcp-calls) (**Activity**, **Via is MCP**).
- Destructive calls need `confirm: true`. Run them with `dryRun: true` first.

### One agent for all your projects

Connect once per Separe server with your account:

```bash
npx separe agents mcp --url https://cms.example.com
```

On the consent screen choose **All my projects** (every organization, including projects and organizations you join later) or **Choose organizations and projects**. Read and drafts are preselected. Tick publishing or admin yourself.

The agent starts with `list_projects` and `get_project_context`, and passes `project` to every project tool. In each project it gets your current role there, narrowed by the connection, so it never does more than you could.

In a website repository, give the connection a default project instead: `--scope project` reads `projectId` from `separe.config.*` ([Connect an agent: a repository's default project](../getting-started/connect-an-agent.md#2-a-repositorys-default-project)).

A client without OAuth uses a personal agent token with the same choices, laid out as on the consent screen:

1. Open **Account › Connections › New agent token** (`/admin/account/connections`).
2. Choose **All my projects**, or organizations with all or some of their projects.
3. Choose the permissions: **At most these** (read and drafts by default), or **Same as my role in each project**. Each permission is said in words, with its code. The ones that change what is live or how the project runs say so.
4. Choose an expiry and an agent policy. Optional: tick what it may change under **Limit on changes** ([Limits on changes](#limits-on-changes)).
5. An instance admin whose token reaches the whole server (all projects) confirms it is them first, and every instance admin gets an email notice. The same goes for an OAuth connection an instance admin gives every project.
6. Copy the `tsu_…` secret (shown once), or the ready Claude Code command:

   ```bash
   claude mcp add --transport http separe https://cms.example.com/mcp \
     --header "Authorization: Bearer tsu_..."
   ```

Over the API the same choice is `organizations`:

```http
POST /v1/auth/agent-tokens
Content-Type: application/json

{
  "label": "Laptop",
  "organizations": [
    { "id": "org_agency" },
    { "id": "org_client", "projects": ["k3f9a2b1"], "permissions": ["content:read"] }
  ]
}
```

- Leave `organizations` out (or send `"*"`) for every organization of yours, now and later. An instance admin's token without it has the instance scope.
- Each part names an organization, optionally its `projects` and a `permissions` cap there.
- A part with `projects` is limited to those projects. Its organization reads show those projects only, and organization-wide settings and changes answer `403 limited_to_projects`. An instance-wide connection with such a part does not act at the server.
- A dataset or type scope holds above the project too: the organization's overview counts what the connection reads, and the organization's activity log leaves out the events of a project the connection is scoped in.
- `projects: [ids]` alone is a shortcut: one part per organization of those projects.
- The organization's administrators can revoke the token there, or turn off personal agent access ([Organizations: connections](organizations.md#connections)).

Your connections act as you after a session ends, so Separe guards them with your account:

- **An email for each new one.** Every new personal agent token and connected app sends you a security notice. One you did not make means someone used your account.
- **Recovery ends them.** A password reset, **Sign out everywhere** and a password change (unless you untick it) revoke every token and connected app. Connect your agents again afterwards ([Security: Account recovery](../self-hosting/security.md#account-recovery)).

#### Datasets per project

Under **Datasets › Choose datasets per project**, tick the datasets the agent may use in each project. For example, `staging` in one site and `production` in another. A project with every dataset ticked is not limited, and neither are projects you join later.

Over the API, `datasets` is a map of dataset names per project:

```http
POST /v1/auth/agent-tokens
Content-Type: application/json

{ "label": "Staging bot", "datasets": { "k3f9a2b1": ["staging"], "*": ["production"] } }
```

- `"*"` is the list for every project the map does not name.
- `null` means every dataset.
- The token stores the named projects as `projectDatasets` and the `"*"` list as `datasets`.
- `PATCH` with `projectDatasets` changes only the per-project map.
- `list_projects` and `get_project_context` show the datasets the agent may use in each project.

From a terminal on the server:

```bash
npx separe-server tokens create --personal --email you@example.com \
  --datasets k3f9a2b1=staging --datasets production
```

#### Resources and prompts in every project

A credential that reaches several projects sees these resources of each project in `resources/list`:

- `separe://<project>/schema`;
- `separe://<project>/llms.txt`;
- the recently edited documents, as `separe://<project>/doc/<id>`.

The list is paginated: follow `nextCursor`. Prompts take an optional `project` argument. See [Resources and prompts](../reference/mcp-tools/connecting.md#resources-and-prompts).

### Let an agent create a project

Your account connection acts as you. When you are an administrator or developer of an [organization](organizations.md), or an instance admin, a connection with the `admin` permission also reaches `create_project` in that organization. Tick **Manage the project** (`admin`) on the consent screen, or choose **Same as my role** on a token.

- An organization token (`tsg_…`) does the same without a person.
- An instance admin's connection to **All my projects** (the instance scope) also reaches the user tools.
- The Studio's **New project** screen shows the same steps in its card **Let an agent create it** ([details](projects.md#let-an-agent-create-the-project)).

A new project is a name, and optionally the name of its first dataset. It starts empty: there are no predefined website types. The agent decides the rest from the website itself, with the usual tools:

1. **The project.** `create_project` with the name. Its result's `hint` lists the next steps.
   - The project tools (`get_schema`, `upsert_type` and the rest) appear on the **next** `tools/list`. A client of protocol `2026-07-28` that listens for `toolsListChanged` is told ([Change notifications](../reference/mcp-tools/connecting.md#change-notifications)). In the handshake revisions the endpoint has no stream to the client and declares `listChanged: false`.
   - Such a client keeps the list from when it connected and does not see them on its own. The agent calls `tools/list` again, or you reconnect the MCP server (in Claude Code: `/mcp`, then reconnect).
2. **The content model**, for each kind of page or entry the website's templates render. A new project's schema is edited live (owner `live`).
   - With the website's repository at hand, the agent writes `defineType` code in its `separe.config.ts` and runs `separe schema diff` and `separe schema deploy` ([Content modeling](content-modeling/deploying.md#deploying-the-schema)). The first deploy makes the schema managed in code; no `--takeover` is needed while nothing was modeled live.
   - Without a repository, the agent calls `upsert_type` for each type. `get_schema { format: "field-types" }` lists the field types. `call_api` `PUT /v1/projects/<project>/schema` sets many types at once (`confirm: true`, dry run first).
3. **The website's forms**, with the fields its form elements have: `defineForm` in the site's schema, or `create_form` on a live schema. Submissions stay private to the team.
4. **The website.** `update_settings` (`project`, `settings.preview`) for the draft preview URL. `call_api` `POST …/cors` for its origin waits for a person in All tasks. The website's read token is Studio only: the agent gives the user the link from `details.url` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).
5. **Languages and datasets.** `update_settings` (section `i18n`) for languages. `call_api` `…/datasets` for more datasets. Inviting the team is Studio only.
6. **What is left.** `get_project_context`: `setup` shows the progress and the next step; `setup: true` returns the whole checklist (website, team, email and backups).

For example:

```text
Create a project "Bakery" with the languages English and Czech and a post
and author schema. Upload this file as the hero image and write three posts.
Invite anna@bakery.test as editor. Create a read-only token for the website
and a revalidation webhook, then take a snapshot.
```

### Agent policies

What an agent may do at all is its role (or permissions) and its datasets. The **agent policy** only says which tools **wait for a person's approval** before they run.

Every agent credential can have one: a project token, OAuth connection, personal token or organization token. Edit it here:

- **Project tokens and one-project OAuth connections:** **Settings › API › Connections › Agent permissions**.
- **Your personal tokens and multi-project connections:** **Account › Connections**.
- **Organization tokens:** **Organization settings › API** ([organization tokens](organizations.md#require-approval-on-organization-tokens)). Their calls wait in the Inbox of the project they act in.

A policy looks like this:

```json
{ "requireApproval": ["content.publish", "admin.members"] }
```

Each entry of `requireApproval` is one of:

- **A tool name**, such as `delete_type`: that tool.
- **A tool group**, such as `content.publish`: the group's tools. `admin` covers every `admin.*` group, and `plugins` both plugin groups.
- **`writes`**: every tool that changes something (not annotated read-only).
- **`*`**: every tool.

Orientation tools (group `context`) and dry runs never wait. The group names are listed in [MCP tools: agent policies](../reference/mcp-tools/policies.md#agent-policies).

`call_api` is judged by the group of the route it calls. With `["admin.members"]`, adding a member through `call_api` waits for a person too.

#### Presets

**Ask before publishing**

```json
{ "requireApproval": ["content.publish"] }
```

- Publishing, unpublishing and deleting documents wait for a person, whichever tool does it: `publish`, `run_document_actions`, `mutate` on published documents, a restore from the Trash, an import as published, or the same routes through `call_api`.
- When the agent may publish, these wait too, because they change published documents: moves in a page tree (`move_page`, `sync_page_structure`), term writes (`upsert_terms`, and `move_page` on a term) and the embed refresh (`call_api` `POST /v1/projects/<project>/embeds/refresh`). An agent that cannot publish changes drafts only and does not wait for them.
- `update_assets`, and `PATCH …/assets/:dataset/:id` through `call_api`, always wait. Asset metadata has no draft and is live at once. A policy that names `media` holds them too.
- Plugin tools that may write wait when the agent may publish: their writes can reach published content. Plugin tools with a read permission never wait.

**Ask before admin changes**

```json
{ "requireApproval": ["writes:admin", "writes:instance", "writes:organizations"] }
```

- Admin changes agents may make (datasets, the schema owner, notification rules, other people's profiles, organization and instance settings) wait for a person. Members, tokens and snapshot restores are Studio only for every agent, and promoting a dataset or copying to another server always waits ([Agent boundaries](../reference/permissions.md#agent-boundaries)), so the preset does not name them.
- An OAuth connection with `admin` gets this policy when the person ticks **Ask me before admin changes** on the consent screen.
- Reading these areas (`get_settings` with scope `instance`, `list_activity`) runs at once.

**Ask before every change**

```json
{ "requireApproval": ["writes"] }
```

- Every tool that changes something waits, plugin tools that may write included. Reading needs no approval.

An entry `writes:<group>` holds only the tools of that group that change something, for example `["writes:admin.members"]`. The group's read-only tools run without approval. A plain group name holds its reads too.

In the Studio, the editor offers **Never ask** and the presets, a switch **Ask before every change**, and a switch per tool group. A group that a preset already covers shows why and is fixed until you choose another preset.

A policy with any other field is refused (`400 bad_request`, "Unknown policy fields"). For a read-only agent, give it the `viewer` role instead.

#### Tokens with a policy write over MCP only

A token that carries an agent policy can read through the HTTP API, but it cannot write there. Approvals exist only on MCP, so the HTTP API would skip them.

- **Allowed over HTTP:** `GET`, `HEAD`, `OPTIONS`, and the [`POST` requests that only read](../reference/http-api.md#post-requests-that-only-read), such as queries, search and the rows of a view.
- **Refused over HTTP:** every other request, with `403 agent_policy_requires_mcp`. This covers project tokens and organization tokens.
- **What to do:** write over MCP. `call_api` reaches the same routes, and the policy applies there. Or remove the policy from the token.

The same holds for a token linked to a [custom agent](custom-agents.md), whatever its own policy: the agent's approvals and tools apply on MCP only.

OAuth grants for the HTTP API (`separe login`) with a policy are refused on every route, reads included.

#### Policies and tokens

- Agents never create or change tokens: tokens are Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)).
- A credential cannot change its own policy (`403 self_modification`).

**Where a token comes from.** Every token records its `origin`: the person, or the agent credential (API token, personal token, OAuth app), that created it. It is `null` when unknown. **Settings › API › Tokens** shows the role and the creator of each token. Agents read a token's role, origin and approvals with `list_tokens { id }`, or over HTTP:

```http
GET /v1/projects/:pid/tokens/:id
```

### Retiring projects

An agent with `admin` can archive a project it no longer needs, instead of deleting it:

1. `set_project_archived` with `archived: true` and `dryRun: true` lists what changes.
2. `set_project_archived` with `archived: true` and `confirm: true` archives it.

Archived projects are read-only and hidden from project lists. `list_projects` with `archived: "include"` shows them. `set_project_archived` with `archived: false` brings one back. Details in [Access control](access-control.md#archiving-a-project).

### Permission recipes

- **Content writer**: a project token or OAuth, role `contributor`, optionally with `types: { write: ["post", "category"] }`. No policy: it cannot publish.
- **Writer that publishes**: a project token, role `editor`, policy **Ask before publishing**.
- **Read-only analyst**: a personal token for all projects, permissions `content:read` and `analytics:read`. No policy.
- **Full admin with approvals**: a personal token or OAuth with `admin`, same as your role, policy **Ask before admin changes**.
- **Publishing bot for one dataset**: a project token, role `editor`, datasets `staging`. No policy.
- **Site builder in CI**: a project token, role `developer`. Optional policy `["schema"]` to check schema changes first.

### Approvals

A call to a tool the policy covers does not run. It waits for a person, and the agent gets `status: "approval_required"`. People find it in **Needs you** of the [Inbox](inbox.md). A project's calls are also in **All tasks › Requests**.

[Approval rules](approvals.md#approval-rules) of the project, the organization or the server can make more calls wait, whatever the agent's policy.

The request card, who decides, the email, dry runs and what the agent sees are on [Approvals](approvals.md).

## AI actions

AI actions run on the Separe server with your LLM provider.

- The model's output is constrained to a JSON Schema built from the content model.
- The output is **validated by the schema engine**, with one automatic retry that shows the model the validation errors.
- It is written with the normal draft actions. Output **never** goes to published content.

### Run an AI action

**In the Studio:**

- Every field has a ✨ button: **Generate**, **Improve writing**, **Shorten**, **Custom instruction**, **Translate to…** and **Generate alt text**.
- The editor header has a document menu: **Fill empty fields**, **Write summary**, **SEO title & description** and **Translate document to…**.
- The result opens as a diff. **Accept** (⌘↵) writes exactly what you saw to the draft. **Reject** drops it. **Regenerate** asks again.
- A media file's page has the same pattern: an **AI** menu with **Fill missing metadata** and a ✨ next to the alt text, title, description, tags and focal point. Accepted results go into the file's form, and **Save changes** writes them ([AI for images](images-and-media/library.md#ai-for-images)).

**Over MCP**, use `run_agent_action`.

**Over HTTP**, with `SEPARE` (the server's address), `PROJECT` (the project id) and `TOKEN` set:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/agent/action/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "action": "translate", "documentId": "hello-world", "from": "en", "to": ["de", "fr"] }'
```

### Actions

- **`generate`** with `{type, instruction}`: writes a new draft.
- **`generate`** with `{documentId, instruction?, paths?}`: writes the given fields, or all empty fields.
- **`transform`** with `{documentId, paths, instruction}`: rewrites fields ("shorten", "more formal", …).
- **`translate`** with `{documentId, to: ["de"], from?, paths?, protectedPhrases?}`: writes `field.<locale>` for localized fields. For types with `i18n: "document"`, it writes a linked translation draft (`_lang`, `_translationOf`).
- **`summarize`** with `{documentId, paths?, maxLength?}`: writes `excerpt`, `summary` or `description`.
- **`seo`** with `{documentId, paths?}`: writes `seo.metaTitle` and `seo.metaDescription`, or the paths given.
- **`altText`** with `{documentId, path}`: writes the image field's `alt` sub-field, from the image itself.
- **`altText`** with `{assetId}`: writes nothing and returns a suggestion.
- **`describeImage`** with `{assetId, paths?, locale?, instruction?}`: describes an image asset from the image itself. It writes nothing and returns a suggestion with the fields asked for: `{ assetId, title, description, tags, hotspot }`. `paths` picks them (default `title` and `description`). `tags` are new tags only, and never identify people. `hotspot` is the focal point, as `{ x, y, width, height }` fractions. See [AI for images](images-and-media/library.md#ai-for-images). Files that are not images get `422 not_an_image`.
- **`points`** with `{documentId, path, instruction?}`: suggests [image points](images-and-media/images.md#image-points) for an image field with `options.points`. The model looks at the image and names what it sees; a keyword search links each point to a document of the allowed types. The points are added after the existing ones, and the image's own values stay. Run it with `dryRun: true` for a proposal to review.

What actions can write:

- Agents can write text-like fields, numbers, booleans, dates, slugs, Portable Text (as Markdown), string arrays, and objects made of those. References and assets are never generated.
- Paths look like `title`, `seo.metaDescription` or `title.en`. Localized fields without a locale use `locale`, which defaults to the project's default locale.
- Every action accepts `dryRun: true`. It returns the proposed patch and a before/after list without writing.

### Who may use them

- The project must have AI on. An instance admin turns it on per project.
- The caller needs `ai:use`. Members whose role is in the project's AI roles have it (default owners and admins), tokens given `ai:use` have it, and instance admins have it everywhere.
- Writes still need `content:write`.

A project can also have its own models and a budget per day, week or month. Every call is in the project's AI log. See [Server AI: Projects](ai/projects.md#projects).

### LLM provider configuration

An instance admin sets the server's LLM in **Server admin › AI**, without a restart. There are no environment variables for it. Agents use `update_settings` with `scope: "instance"` and section `ai`. See [Server AI](ai.md). It sets:

- the providers: Anthropic, OpenAI, OpenRouter, [Ollama](ai/ollama.md) (local or cloud), or any OpenAI-compatible endpoint such as a gateway;
- the main model;
- fallbacks, tried in order when a provider fails;
- which models accept images;
- prices for cost reporting;
- **Test connection** per model.

What to know:

- Without a saved setting, AI actions return `409 llm_not_configured`.
- A model takes any model id of its provider, such as `claude-opus-5-5` for harder work or `claude-haiku-5-5` for cheaper runs.
- A custom OpenAI-compatible endpoint works with vLLM, LM Studio and others.

The Anthropic provider calls the Messages API with structured outputs (`output_config.format`). It handles refusals (`422 agent_refused`), truncation and transient errors (retries with `retry-after`). Images for alt text are resized to at most 1024 px before they are sent.

## Tasks

**All tasks**, a tab of the [Inbox](inbox.md#all-tasks), is one queue for everything that waits for a person: drafts agents wrote, tool calls an agent policy holds, calls and proposals of custom agents' runs, instructions agents propose, approval steps of automations, and schedules that failed. Open it from the Inbox, with `G` `T` or with ⌘K. What waits for you is the Inbox's **Needs you**, and the bell in the top bar shows its count ([The count](inbox.md#the-count)).

Your own view of it is the [Inbox](inbox.md) (**Inbox** in the sidebar): what waits for your decision, your notifications and your work in flight, with snooze. [Approval rules](approvals.md#approval-rules) ask for more approvals, such as two people for publishing: a covered task shows **1 of 2 approvals** and stays open until the last one. In **All**, the ⋯ menu of a row opens the task, snoozes it in your Inbox or copies its link.

### The views

**View** picks a view of the queue. **All** comes first: every open task in one table, with the [list header](studio/lists-and-views.md#the-list-header). Then **AI proposals** ([AI proposals](#ai-proposals)) and one view per kind of task.

In **All**:

- **Search** the title, the summary, who asked and the document.
- **Filter** by kind, by who asked (**Requested by**), by the document's type, and by how long the task has waited (**Waiting**).
- **Display** has the sort, **Group by** (kind, who asked or document type), **Properties** (the kind, the document, who asked and the time), the density and **Refresh**.
- A row opens the view of its kind, where you decide it with its preview.

The search and the filters are in the address, with the names of the [Tasks route](../reference/http-api/automations-and-webhooks.md#tasks) (`q`, `kind`, `type`, `requestedBy`, `olderThanDays`). An agent asks `list_tasks` for the same view.

The other views, one per kind, have the list header too: a search over the rows of the view, the count, **Refresh** and **Copy link to this view**.

### Decide several at once

In **All**, **AI proposals** and **Agent drafts**, tick the tasks you may decide. The checkbox in the header (in **Agent drafts**, next to the count of drafts) selects all of them.

1. Click **Approve** or **Reject** in the bulk bar.
2. Read the check. Before anything changes, the dialog lists each task with what will happen, such as *The agent's change stays in the draft. Nothing is published.*, or why it cannot be decided. Those are skipped.
3. When rejecting, write an optional reason. It is stored with each task.
4. Confirm. Each task is decided on its own: one that fails does not stop the others, and the summary says how many were decided.

Agents do the same with `decide_task` and `ids`, checking first with `dryRun: true`.

The views per kind:

- **Agent drafts** (kind `draft_review`): a draft that a token or OAuth connection changed, directly or through `run_agent_action` ([Agent drafts](#agent-drafts)).
  - **Approve** keeps the agent's change in the draft and closes the task. Nothing is published.
  - **Reject** undoes the agent's change and nothing else.
  - **Publish** is a separate step.
- **Reviews before publishing** (kind `publish_review`): a document that an approval rule lets go live only after a review ([Review before publishing](approvals.md#approve-or-reject)). **Approve**, **Approve and publish** or **Reject** with a comment.
- **Requests** (kind `tool_call`): a tool call the agent's policy holds for approval, with its arguments ([Approvals](#approvals)).
  - **Approve** runs the call as the agent. A person who may run the tool decides.
  - **Reject** drops the call.
- **Automations** (kind `automation_step`, when the automations module is on): an `approval` step of an automation run ([Automations: approvals](automations/flows.md#approvals-waiting-for-a-person)).
  - **Approve**: the run continues with `approved`.
  - **Reject**: the run continues with `rejected`.
- **Planned publishing that waits** (kind `publish_waiting`): a schedule or a release whose planner may not publish it at its time ([Whose right it runs with](releases.md#whose-right-it-runs-with)). A person decides: **Publish now**, **Plan again** or **Cancel**.
- **Failed schedules** (kind `schedule_failed`): a scheduled publish or unpublish of one document that could not run, for example because the draft no longer validates. It shows the error and who scheduled it. **Planned by me** lists your own: this is where you learn that your schedule failed. A [`schedule.failed` webhook](webhooks.md#events) fires too.
  - **Cancel schedule** (reject) cancels it.
  - To run it again, fix the document and move the schedule in the [calendar](calendar.md), or schedule it again from the document. The task closes when the schedule is pending again or cancelled.

- **AI proposals** (kinds `ai_proposal`, `ai_call`, `tool_call` and `ai_instruction`): what AI agents wait for you to decide, in one list ([AI proposals](#ai-proposals)).

### Agent drafts

Each card in **All tasks › Agent drafts** shows the document, the agent, and what the agent changed: each field with its text before and after. What people wrote in the same draft is not listed as the agent's.

**Approve** keeps the change in the draft and closes the task. Nothing is published. On a type that needs [human review](ai-disclosure.md#require-a-persons-review), it also marks the draft reviewed.

On a private type, **Approve** and **Publish…** on the card also tell your other agents that a person read this text: it counts as your members' own from then on ([A review makes it your members' text](custom-agents.md#a-review-makes-it-your-members-text)). Approving several drafts at once does not.

**Reject** undoes only the agent's change. The dialog says what will happen:

- The fields the agent changed go back to what they were. Everything people wrote, before or after, stays.
- A field somebody changed after the agent stays as it is, and the dialog names it.
- A draft that holds nothing but the agent's change is discarded. The published version stays.
- A document the agent created, and nobody edited, moves to the **Trash**. A private document has no Trash, so it is deleted.

When somebody changed every field after the agent, **Reject** is off and the card says why. Choose **Open in the editor** to decide the text there, then **Approve** to close the task.

**Publish…** makes the whole draft live, not only the agent's change. It is shown to people who may publish. The dialog names the document, lists the fields that go live and shows validation errors; with errors it cannot publish.

A draft that changed since you opened the list is not decided unseen: the answer is `409 revision_mismatch`, and the list shows the new text.

A review made before the server recorded what the agent changed says **The whole draft against the published version**. It can be approved or published. To undo it, use the document's history.

### AI proposals

<a id="needs-you"></a>**All tasks › AI proposals** is the review inbox for AI work. It is not a content type's [human review](ai-disclosure.md#require-a-persons-review) (`ai.requireHumanReview`): an agent's draft of such a type waits in **Agent drafts**. Nothing in it happens until a person decides. It lists:

- **Proposals** (`ai_proposal`): a change an agent with autonomy `suggest` proposed for a document, or a schema change.
- **Held calls** (`ai_call`): a call of a custom agent's run that waits for a person: the fixed floor, such as a delete, or the agent's **Ask a person first** list. The card says what it would do and what its dry run found ([What a card says](approvals.md#what-a-card-says)).
- **Requests** (`tool_call`): an MCP agent's call its policy holds ([Approvals](#approvals)). They are in **Requests** too.
- **Instructions and memory** (`ai_instruction`): an instruction an agent proposed for the project, a dataset or an agent ([Proposed instructions](ai-instructions.md#proposed-instructions)), and your own preferences an AI proposed to remember.

Items are grouped by the run they come from, with the agent, the run's task and a link to the run. Items without a run are grouped by document, then by kind.

**One proposal per document.** When the same run or conversation proposes another change to a document, the older undecided proposal closes: it reads **A newer proposal for the same document replaced this one** and cannot be applied. Decide the newer one.

**A reverted run.** Reverting a run closes what it left open: its proposals, its held calls and the reviews of its drafts.

**Publishing waits for the change.** A held call that publishes a document cannot be approved while the same run's proposed change to it is undecided (`409 proposal_pending`). Decide the proposal first.

**The field diff.** A proposal shows each field it changes, the current value above the proposed one:

- text and Portable Text as a word diff;
- references as chips with the document's title;
- images as thumbnails;
- other values side by side.

**Apply some fields.** Untick a field to leave it as it is. **Apply 2 of 3** writes the ticked fields only. To apply some documents of a run, decide its proposals one by one: each is one document.

**Edit before you apply.** **Edit** (or `E`) turns the text fields into text areas, and references and images into chips you can change. Change the wording, remove a chip, or pick another document or image (**Change**, **Add an image**), then **Apply**. The agent's fields are written first, marked as an AI write a person approved. Your edits are a second write, under your name, so the history shows who wrote what. **As proposed** takes your edit back.

**Reject with a reason.** **Reject** (or `R`) asks for a reason. The agent reads it:

- a held call's run gets it at once and goes on without the call;
- a proposal keeps it, and its run shows it.

Tick **Suggest this reason as an instruction for** the agent to make it a [proposed instruction](ai-instructions.md#proposed-instructions) titled *Avoid: …*, for the agent (or for the project when there is no agent). It waits in the same list until a project admin accepts it.

**Instructions and memory.** **Accept** adds the instruction (an admin decides project, dataset and agent instructions; your preferences are yours). **Edit** changes its title and text first. **Reject** deletes it, with your reason in the activity log.

**The keyboard.** `J` and `K` move the focus, `A` approves (a proposal: its ticked fields with your edits), `R` rejects, `E` edits, `X` selects. The line above the list shows them. Bulk **Approve** applies each proposal as proposed: every field, no edits.

**Who decides.** A person signed in to the Studio, with the permissions the change needs:

- a proposal: `content:write` on its type (a schema change: `schema:write` on every type, `admin` for a rename);
- a held call: every permission the call needs, in its dataset and for its type ([Who may approve](custom-agents.md#autonomy-and-approvals));
- an instruction: `admin` for project, dataset and agent instructions; a preference: the person it belongs to.

Agents and API tokens list the same items and get `403 human_required` (`ai_proposal_needs_person` for an instruction) when they decide.

A schema change (`details.view.kind` is `"schema"`) shows its diff and impact instead of fields. **Approve** applies it like **Apply** in the [assistant](ai-assistant.md#what-apply-does). When documents would no longer validate, approve with `input: { "force": true }` (the Studio's **Apply anyway**).

Over HTTP and MCP, the decision takes the same choices:

```bash
# Apply two fields of a proposal, with your own excerpt.
curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "ids": ["aiprop:<id>"], "decision": "approve",
        "fields": ["seo.metaTitle", "excerpt"],
        "values": { "excerpt": "Three CSS rules for long articles." } }'

# Reject with a reason, and offer it to the agent as an instruction.
curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "ids": ["aiprop:<id>"], "decision": "reject",
        "comment": "Keep the brand name in every SEO title.", "learn": true }'
```

- `fields`: the paths to apply (some of `details.view.changes[].path`). Without it, every field.
- `values`: edited values by path, each one of the applied fields. `null` clears a field.
- `learn`: with `reject` and a `comment`, the reason becomes a proposed instruction. The result's `details.decision.instructionId` (a proposal) or `details.instructionId` (a held call) names it.
- An instruction takes `values` with its fields to change on accept, such as `title`, `body` or `activation`.

### Who may decide

- **Agent drafts:** a person with `content:write` on the document's type approves and rejects. Publishing needs `content:publish`. An agent or token needs `content:publish` to approve. When the agent changed a private field you may not see, someone who may see it decides. Publishing or discarding the draft anywhere else (editor, API, CLI) also closes the task.
- **Requests:** only a person signed in to the Studio, with the permission the tool needs, in the dataset and the document type the call names. Agents and API tokens get `403 human_required`. The agent that asked may `cancel` its own request.

Who sees a request:

- People who read its dataset (the call's `dataset`, else the project's default dataset). Others do not get it in the list, and `404` for its id.
- Its arguments, summary and result only for readers of the document type it names (private content included), or, when it names no type, for people whose role reads every type. Everyone else gets the tool name and `details.hidden: true`.
- An agent sees only its own requests.
- **Automation steps:** the step's assignees, owners and admins. An agent credential only when the step sets `allowAgents`. Otherwise it gets `403 approval_needs_person`.
- **Failed schedules:** anyone with `content:publish` on the document's type cancels one. Everyone who reads the document sees it.
- **Planned publishing that waits:** a person who may publish every document of it. Everyone who reads the document, or the list of releases, sees it.

A request or automation step is decided once. A second decision gets `409 task_closed`.

### Tasks over HTTP, MCP, SDK and CLI

Over HTTP ([Tasks routes](../reference/http-api/automations-and-webhooks.md#tasks)):

```bash
# Open agent drafts in production.
curl "$SEPARE/v1/projects/$PROJECT/tasks?kind=draft_review&dataset=production" \
  -H "Authorization: Bearer $TOKEN"

# Approve one: the agent's change stays in the draft, nothing is published.
curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "ids": ["review:production:hello-world"], "decision": "approve" }'

# Publish one: a decision of its own.
curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "ids": ["review:production:hello-world"], "decision": "publish" }'

# Check what rejecting them would do: nothing changes, each result has its outcome or error.
curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "ids": ["review:production:a1", "review:production:a2"], "decision": "reject", "dryRun": true }'

# Reject several at once. Each result says whether it worked.
curl -X POST "$SEPARE/v1/projects/$PROJECT/tasks/decide" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "ids": ["review:production:a1", "review:production:a2"], "decision": "reject" }'
```

- **MCP:** agents use `list_tasks` and `decide_task` ([MCP tools: approvals](../reference/mcp-tools/policies.md#approvals)).
- **Scripts:** `fetch` on the same routes ([SDK: scripts](../reference/sdk/client.md#scripts-and-the-management-api)).
- **CLI:** list and decide automation steps from a terminal:

  ```bash
  npx separe api GET tasks --query kind=automation_step --query mine=1
  npx separe api POST tasks/decide --data '{"ids": ["step:<taskId>"], "decision": "approve"}'
  ```

### The task shape

Task ids name their kind: `review:<dataset>:<documentId>`, `call:<approvalId>`, `step:<automationTaskId>`, `schedule:<id>`, for custom agents `aicall:<id>` and `aiprop:<id>`, and for proposed instructions `aiinstr:<id>`.

Every task has:

- `id` and `kind`;
- `status`: `open`, `approved`, `rejected`, `failed`, `cancelled` or `expired`;
- `title`, `summary`, `createdAt` and `requestedBy`;
- `document`, when it is about one;
- `canDecide`, and on an agent's draft `publish: { canDecide, approval? }`;
- `details`: the record of its kind.

## Activity feed

The Studio's **Activity** page (the sidebar's Insights section) is the activity feed.

- Every write tool call of an agent is one event, with the agent's name, its MCP client and the tool.
- The event expands to the documents it touched, with their changed fields.
- Denied and failed attempts show their error code.

To see only agents, filter it to **Via is MCP** or **Actor kind is Agents**. See [Studio: Activity](studio.md#activity) and the [Activity guide](activity.md). Drafts and requests that wait for a person are in [Tasks](#tasks).

**History.** Revisions written by agents carry an agent tag (token, client, model) and show a badge in the document history.

## Rate limits and type scopes

Set a token's rate limit and [type scope](access-control/members.md#type-scopes) under **Settings › API › Connections › Agent permissions**, or with the API:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/tokens/<tokenId>" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "rateLimit": 60, "types": { "write": ["post", "category"] } }'
```

### Rate limits

| Limit | Default |
|---|---|
| Project token | none, until you set one |
| Organization or instance token | none, until you set one |
| Agent token created in the Studio | 120 per minute |
| OAuth connection | 120 per minute |
| AI actions, per user or token | 30 per minute |
| Client registrations (`POST /oauth/register`) | 20 per hour per IP |

- A token's limit counts every HTTP and MCP request made with it. For an [organization token](organizations.md#rate-limits-on-organization-tokens) that is across every project it reaches.
- Client registrations count an IPv6 network (/64) as one address.
- Requests over the limit get `429 rate_limited` with `Retry-After`.
- Limited responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`.
- A limit is a sliding window: 120/min means at most 120 requests in any 60 seconds. `Retry-After` is the time until the oldest counted request leaves the window. A refused request is not counted.
- Limits are counted in memory per server process.
- Each request in an MCP JSON-RPC batch counts as one request. A batch holds at most 50.

### Type scopes

A token's **type scope** (`types: { read, write }`) restricts which document types it reads and writes ([Type scopes](access-control/members.md#type-scopes)). The default reads every type without private content and writes every type its role allows.

- `types.write` limits create, edit, publish and delete. Writes to other types return `403 type_not_allowed`.
- `types.read` limits what it reads; a private type (form submissions, a handbook) is read only when named.
- `create_document` only offers the writable types.
- AI actions on other types are refused before the model is called.

### Limits on changes

An agent can also be limited to some documents, fields and languages with a [write scope](../reference/permissions.md#write-scope). It hides nothing: the agent still reads what its scope allows.

Where to set it, always under **Limit on changes**:

- **Your personal agent token:** in its form, under **Account › Connections**.
- **An app you connected:** **Limit** next to it, under **Account › Connections**. Connecting the app again keeps the limit.
- **A project token, or an app connected to one project:** **Settings › API › Connections › Agent permissions**.
- **A custom AI agent:** on its page ([What it may change](custom-agents.md#what-it-may-change)).

For example, only documents of one website:

```json
{ "writeScope": { "filter": "_sites[0] == \"brand-a\" && count(_sites) == 1" } }
```

Or only the German texts:

```json
{ "writeScope": { "locales": ["de"] } }
```

Good to know:

- A limit only narrows. An agent that acts for a person is also held to the limit of the person's role.
- With a limit, an agent that acts for you does no admin work and changes no schema or automations. These come back when you remove the limit.
- `get_project_context` returns the limits in `scope.writeScopes`, and in `scope.create` the types the agent can create with their start values.
- `get_document` returns `writeScope` for the document: whether the agent can edit and publish it, the fields that stay read-only, and the languages it can write.
- A refused write says what to do: `document_out_of_scope`, `field_not_writable` or `publish_out_of_scope`.
- A waiting call runs with the agent's access. A person with a limit approves it only when the agent may change nothing more than they may.
- AI actions on a field, document or language outside the limit are refused before the model is called.

## Security notes

- **Drafts first.** Give agents the `contributor` role (`content:write` without `content:publish`). Everything they write is a revisioned draft that a person approves in All tasks.
- **OAuth tokens are narrow.**
  - Access tokens (`tso_…`) expire after an hour and only work on `/mcp`. They are limited to the project, datasets and permissions approved on the consent screen, intersected with the approving user's current role.
  - Refresh tokens (`tsr_…`) rotate on every use. Replaying an old one revokes the whole connection.
  - Authorization codes live 60 seconds and work once. A replayed code revokes what it issued.
  - Only SHA-256 hashes of tokens are stored.
- **PKCE (S256) is required.**
  - Redirect URIs must match exactly. Loopback IP literals may use any port, per RFC 8252.
  - `state` is returned unchanged.
  - The authorization response includes `iss` to prevent mix-up attacks.
  - Errors for unknown clients or unregistered redirect URIs are shown as a page and never redirected.
- **Read the consent screen.**
  - Dynamically registered apps choose their own name. The consent screen marks them as unverified, says when they registered themselves (*Registered itself 3 minutes ago*), and always shows where you will be sent back. Approve only connections you just started: an app that registered long before you clicked Connect deserves a second look.
  - The choice you allowed an app last time is preselected the next time it asks, in the same browser. It is only a preselection: nothing is granted until you choose **Allow access**, and **Custom** is never remembered.
  - Wrong account? **Not you? Sign out** keeps the request: sign in as the right person and it opens again.
- **Disconnect** apps under **Account › Connections** (all your connections) or **Settings › API › Connections › Connected apps** (one project). Deleting the backing token under API tokens does the same.
- **Personal agent tokens** (`tsu_…`) only work on `/mcp` and act as you, never with more than your role in each project. They can expire, and they stop working when your account is disabled. Treat them like passwords.
- **Agents cannot raise their own rights.**
  - They cannot change their own policy or limits.
  - Tokens they create stay inside their own permissions and scopes, and keep their approvals.
  - Only people approve requests, create personal tokens or grant OAuth access.
- **Prompt injection.** Document content is passed to the model as data, but text in your content can still influence a model. AI action output reaches drafts only and must pass validation. Review before you publish.
- **Secrets.** The LLM key stays on the server, sealed with `SEPARE_SECRET_KEY`. It is set in [Server admin › AI](ai/operations.md#security). AI actions send the document's fields to the configured provider, and for alt text also the image.
- **Deployment.**
  - Set `SEPARE_PUBLIC_URL` to the public `https://` URL. It is the OAuth issuer and resource.
  - Behind a proxy, list it in `SEPARE_TRUSTED_PROXIES` so per-IP limits use `X-Forwarded-For`.
  - `SEPARE_OAUTH_DCR=0` turns off dynamic client registration.

## Example prompts

In Claude (claude.ai, Desktop or Code) with the Separe connector enabled:

- "Look at the project context and tell me which documents have validation errors."
- "Write a blog post about our spring release. Match the tone of the last three posts and leave it as a draft."
- "Translate the post *hello-world* into German and French."
- "Fill in the missing SEO titles and descriptions for every published post."
- "Import these three images from the URLs and add alt text, then put them in the gallery of the *about* page."
- "Which drafts are waiting for review, and what changed in each?"
- "Add a `readingTime` number field to `post`, show me the impact first."

Or start from a prompt template. In Claude Code they appear as slash commands, such as `/mcp__separe__write_blog_post` and `/mcp__separe__translate_document`. Other clients that support MCP prompts list them in their prompt or attachment menu.

## Configuration reference

The agent-related server settings:

- `SEPARE_PUBLIC_URL`: the OAuth issuer and MCP resource;
- `SEPARE_OAUTH_DCR`;
- `SEPARE_TRUSTED_PROXIES`.

The LLM is set in [Server admin › AI](#llm-provider-configuration). The default rate limits and the approval lifetime above are fixed.

Defaults and details: [Configuration reference](../reference/configuration.md#environment-variables).

The routes behind this page are in the HTTP API reference:

- [OAuth for MCP clients](../reference/http-api/meta-and-mcp.md#oauth-for-mcp-clients);
- [Agents and AI actions](../reference/http-api/ai.md#agents-and-ai-actions);
- [Tasks](../reference/http-api/automations-and-webhooks.md#tasks);
- the error codes for [agents and MCP](../reference/http-api/error-codes/ai-and-mcp.md#agents-ai-actions-and-mcp).
