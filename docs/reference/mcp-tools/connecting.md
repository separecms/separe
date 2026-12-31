---
updated: 2026-12-31
---

# MCP: connecting and protocol

How to connect a client, the JSON-RPC protocol revisions and their tasks, resources and prompts, and the schema digest in the instructions.
How tools are grouped, toolsets, results, errors and paging are on the [MCP tools reference](../mcp-tools.md) page.

**On this page**

- [Connecting](#connecting)
- [Protocol](#protocol)
- [Resources and prompts](#resources-and-prompts)
- [The schema digest](#the-schema-digest)

## Connecting

Create a token under **Settings › API › Connections** in the Studio, or with the CLI:

```bash
npx separe-server tokens create --project <projectId>
```

Then add the server to your client:

```bash
claude mcp add --transport http separe http://localhost:4400/mcp \
  --header "Authorization: Bearer tsk_..."
```

Or, for clients configured with JSON (`.mcp.json`, Claude Desktop, Cursor):

```json
{
  "mcpServers": {
    "separe": {
      "type": "http",
      "url": "http://localhost:4400/mcp",
      "headers": { "Authorization": "Bearer tsk_your_agent_token" }
    }
  }
}
```

To list more tools than the core set, add toolsets to the URL ([Toolsets](../mcp-tools.md#toolsets)):

```text
http://localhost:4400/mcp?toolsets=core,forms,releases
```

### Which credential

- **A project token** fixes the project. Its role (or custom permissions) decides which tools it may call. Its [agent policy](policies.md#agent-policies) decides which of them wait for a person's approval. The usual agent token is a `contributor`: it can write drafts and upload assets, but not publish.
- **An account connection**: an OAuth grant from `npx separe agents mcp` or a connector, or a personal agent token (`tsu_…`) from **Account › Connections**. It lets one agent work across several projects, in all the person's [organizations](../../guides/organizations.md#connections) or the chosen ones, as that person, narrowed by its own permissions, projects and policy. Tools then take a `project` argument, unless the URL names a default project (`?project=`).
- **An organization token** (`tsg_…`) is created by an organization administrator. It reaches every project of its organization, and creates projects there.
- **An instance token** (`tsi_…`) is created by an instance admin. Scope `read` gets the read tools in every project of its reach; scope `ops` gets the instance operations tools and no project ([Instance tokens](policies.md#instance-tokens)).
- **A token of a custom MCP server** (`tsm_…`) opens that one server at its own address, `/mcp/<address>`. `/mcp` refuses it ([Custom MCP servers](mcp-servers.md)).

See [Credentials, projects and policies](policies.md#credentials-projects-and-policies).

### OAuth clients

Remote clients such as claude.ai connectors and Claude Desktop can connect with just the URL `https://<your-server>/mcp`:

1. The server answers `401` with OAuth metadata.
2. The user approves the connection on a Studio consent screen.
3. The user picks where it reaches (all their projects, or organizations with all or some of their projects), datasets and permissions. Read and drafts are preselected.

See [AI agents: connect a client](../../getting-started/connect-an-agent.md#1-connect-with-your-account).

## Protocol

`POST /mcp` speaks JSON-RPC 2.0 over Streamable HTTP. It has no sessions in any revision: no `Mcp-Session-Id` is minted (one a client sends is ignored), and `GET /mcp` and `DELETE /mcp` return `405`.

The server speaks four protocol revisions:

- **`2026-07-28`**: no handshake. Every request carries its version and the client's capabilities in `params._meta`.
- **`2025-11-25`, `2025-06-18` and `2025-03-26`**: the handshake revisions. The client calls `initialize` first.

Each request is served by its own revision. A request with `io.modelcontextprotocol/protocolVersion` in `params._meta` is served by that version. A request without it is a handshake-revision request, with or without an earlier `initialize`. Claude Code, Claude Desktop and Cursor connect with `initialize` today, and nothing changes for them.

| Method | `2026-07-28` | Handshake revisions |
|---|---|---|
| `server/discover` | Yes | Yes |
| `initialize`, `ping` | `404`, `-32601` | Yes |
| `tools/list`, `tools/call` | Yes | Yes |
| `resources/list`, `resources/templates/list`, `resources/read` | Yes | Yes |
| `prompts/list`, `prompts/get` | Yes | Yes |
| `tasks/get`, `tasks/cancel` | [Tasks extension](#tasks) | `2025-11-25` [tasks](#tasks) |
| `tasks/update` | [Tasks extension](#tasks) | `-32601` |
| `tasks/result`, `tasks/list` | `404`, `-32601` | `2025-11-25` [tasks](#tasks) |
| `subscriptions/listen` | [Yes](#change-notifications) | `-32601` |
| `notifications/*` | `202`, no body | `202`, no body |
| `logging/setLevel`, `resources/subscribe` | `404`, `-32601` | `-32601` |
| anything else | `404`, `-32601` | `-32601` |

Rules for every revision:

- Without credentials, or with an unknown, expired or revoked token, requests get HTTP `401` with a `WWW-Authenticate` header that points OAuth-capable clients at the authorization metadata. The body holds a JSON-RPC error: `-32001` in the handshake revisions, `-31001` in protocol `2026-07-28`. Its `data` is `{ code: "unauthorized" | "invalid_token", hint }`: the hint says how to get a token.
- An OAuth connection that calls a tool its grant has no scope for, while the person who connected it holds that permission, gets HTTP `403` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"`. The client authorizes again with that scope (step-up). The JSON-RPC error is `-32003` in the handshake revisions and `-31003` in protocol `2026-07-28`; its `data` is `{ code: "insufficient_scope", details, hint }` ([HTTP API › MCP](../http-api/meta-and-mcp.md)).
- Tokens, the agent policy, approvals, rate limits, the activity log and analytics apply to every request the same way, whatever its revision.
- `tools/list` lists the tools of the loaded [toolsets](../mcp-tools.md#toolsets) that the credential may call. Every tool has a `title` and MCP `annotations` ([Annotations](../mcp-tools.md#annotations)).
- `tools/call` (`{ name, arguments }`) runs any tool the credential and its policy allow, listed or not.

### Protocol 2026-07-28

A request names its version and the client's capabilities in `params._meta`, and mirrors the method in headers:

```bash
curl -X POST http://localhost:4400/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' \
  -H 'Mcp-Name: query' \
  -d '{
    "jsonrpc": "2.0", "id": 1, "method": "tools/call",
    "params": {
      "name": "query",
      "arguments": { "query": "count(*[_type == \"post\"])" },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { "name": "curl", "version": "1" }
      }
    }
  }'
```

What a request carries in `params._meta`:

- **`io.modelcontextprotocol/protocolVersion`**: `2026-07-28`. Required.
- **`io.modelcontextprotocol/clientCapabilities`**: an object, `{}` for none. Required. The server never takes capabilities from an earlier request.
- **`io.modelcontextprotocol/clientInfo`**: optional. Analytics name the client by it.
- **`io.modelcontextprotocol/logLevel`**: optional, a log level. The server sends no log messages.

The headers over HTTP:

- **`MCP-Protocol-Version`**: the version in `_meta`.
- **`Mcp-Method`**: the method.
- **`Mcp-Name`**: `params.name` for `tools/call` and `prompts/get`, `params.uri` for `resources/read`, `params.taskId` for `tasks/get`, `tasks/update` and `tasks/cancel`. A value that is not plain ASCII is sent as `=?base64?<UTF-8 in Base64>?=`.

What a result carries:

- `resultType`: `"complete"`, or `"task"` for a [task handle](#tasks).
- `_meta["io.modelcontextprotocol/serverInfo"]`: `{ name: "separe", version }`.
- Cache hints (`ttlMs`, `cacheScope`) on the results in the table below. `private` results may be reused for the same credential only.

| Result | `ttlMs` | `cacheScope` |
|---|---|---|
| `server/discover`, `tools/list`, `prompts/list` | `60000` | `private` |
| `resources/list` | `30000` | `private` |
| `resources/templates/list` | `3600000` | `public` |
| `resources/read` | `0` | `private` |

Errors of this revision:

- **`400`, `-32022`**: a version the server does not speak. `data` is `{ supported, requested }`.
- **`400`, `-32602`**: `_meta` without the version or the capabilities, or with an unknown `logLevel`. `data.code` is `invalid_meta` and `data.field` names the key.
- **`400`, `-32020`**: a header is missing, malformed or different from the body. `MCP-Protocol-Version: 2026-07-28` on a body without `_meta` is `-32020` too.
- **`400`, `-32021`**: the request needs a client capability it did not declare (the [Tasks extension](#tasks)). `data.requiredCapabilities` names it.
- **`404`, `-32601`**: a method this revision does not have. `data.code` is `method_not_in_revision` for the methods it removed.
- **`400`, `-32600`**: a batch (`data.code: "batch_not_allowed"`). Send one JSON-RPC message per POST.
- **`-32602`**: a resource that does not exist ([Resources and prompts](#resources-and-prompts)), an unknown tool, prompt or task.
- **`401`, `-31001`**: no credentials. **`403`, `-31003`**: the credential may not do this (a write-only token reading, resources and prompts without `content:read`, a default project outside the credential). **`429`, `-31029`**: too many open [subscriptions](#change-notifications).

The three `-310xx` codes are Separe's own. The specification asks servers to keep their own codes out of the JSON-RPC reserved range, so this revision does not use `-32001` and `-32003`; the handshake revisions keep them.

### server/discover

`server/discover` returns what the server speaks and the instructions, without a session:

```json
{ "jsonrpc": "2.0", "id": 1, "method": "server/discover",
  "params": { "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } } }
```

- `supportedVersions`: `["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"]`.
- `capabilities`: `tools`, `resources` and `prompts` (each `listChanged: true`, resources `subscribe: true`: see [Change notifications](#change-notifications)), and `extensions: { "io.modelcontextprotocol/tasks": {} }`. A write-only token, a credential without `content:read` or a credential without a project gets `tools` only.
- `instructions`: the same text `initialize` returns.
- `_meta["io.modelcontextprotocol/serverInfo"]`: `{ name: "separe", title, version }`.

It answers in this shape for requests of every revision.

### Handshake revisions

A client of `2025-11-25`, `2025-06-18` or `2025-03-26` calls `initialize` first:

```bash
curl -X POST http://localhost:4400/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "jsonrpc": "2.0", "id": 1, "method": "initialize",
    "params": {
      "protocolVersion": "2025-06-18",
      "capabilities": {},
      "clientInfo": { "name": "curl", "version": "1" }
    }
  }'
```

**`initialize`** returns:

- `protocolVersion`: the client's if it is `2025-11-25`, `2025-06-18` or `2025-03-26`, otherwise `2025-11-25`;
- capabilities for `tools`, `resources` and `prompts`, and with protocol `2025-11-25` for `tasks` (`{ list, cancel, requests: { tools: { call } } }`);
- `serverInfo`;
- `instructions`: the project, the agent policy, the loaded toolsets and the [schema digest](#the-schema-digest).

Other rules:

- `ping` answers `{}`. Results have no `resultType` and no cache hints.
- Every response is `application/json`.
- Arrays of requests (batches) are answered with arrays.
  - A batch holds at most 50 requests. A larger one is refused with HTTP `400` and the JSON-RPC error `-32600`, whose `data.code` is `batch_too_large` (`data.max` is the limit).
  - Every request in a batch counts against the credential's [rate limit](../../guides/ai-agents.md#rate-limits), like a request of its own. A batch the limit cannot cover is refused as a whole with `429 rate_limited`.

### Tasks

`start_ai_run` can answer with a task instead of its result. A task is a view of the background run, and its `taskId` is the run id, so `list_ai_runs { id }` works too. A task of another credential does not exist (`ai_run_not_found`).

**Protocol 2026-07-28: the Tasks extension.** A client that declares `io.modelcontextprotocol/tasks` in its capabilities gets a task from `start_ai_run`. It does not ask for one:

```json
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": { "name": "start_ai_run", "arguments": { "agent": "seo-reviewer", "task": "Review this week's posts" },
    "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": { "extensions": { "io.modelcontextprotocol/tasks": {} } } } } }
```

- The answer is `{ resultType: "task", taskId, status, statusMessage?, createdAt, lastUpdatedAt, ttlMs: null, pollIntervalMs }` at once.
- Without the extension, `start_ai_run` returns its own result (the run, status `queued`).
- `status`: `working` (queued, running, or a call waits for a person in All tasks: `statusMessage` says so), `completed` or `cancelled`.
- `tasks/get { taskId }`: the task now. A `completed` task carries `result`, the tool result: `{ run: { id, status, result, error, stopped, costUsd, writes, finishedAt } }`, with `isError` unless the run succeeded. A run that failed or ran out of time is `completed` with `isError: true`.
- `tasks/update { taskId, inputResponses }`: acknowledged with an empty result. A run never asks the client for input.
- `tasks/cancel { taskId }`: acknowledged with an empty result. The run is cancelled unless it already ended.
- The tasks methods need the extension in the request's capabilities (`400`, `-32021`) and `Mcp-Name: <taskId>`. An unknown task is `-32602`.

**Protocol 2025-11-25: experimental tasks.** `tools/list` marks `start_ai_run` with `execution: { taskSupport: "optional" }`, and the client asks for a task:

```json
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": { "name": "start_ai_run", "arguments": { "agent": "seo-reviewer", "task": "Review this week's posts" }, "task": {} } }
```

- `tools/call` with `task` answers `{ task: { taskId, status, statusMessage?, createdAt, lastUpdatedAt, ttl: null, pollInterval } }` at once.
- `status`: `working` (the run is queued or running), `input_required` (a call waits in All tasks), `completed`, `failed` (also a run that stopped at a limit: `run.stopped` in the result names it) or `cancelled`.
- `tasks/get { taskId }`: the task now.
- `tasks/result { taskId }`: the tool result of a run that ended (`{ run: { id, status, result, error, stopped, costUsd, writes, finishedAt } }`, `isError` unless it succeeded, `_meta["io.modelcontextprotocol/related-task"]`). Over stateless HTTP it waits at most 25 seconds; a run still working answers the error `task_working` with the task: poll `tasks/get`. At most 4 calls of one credential wait at once (`too_many_connections`).
- `tasks/list { cursor? }`: the runs this credential started, newest first, 50 per page (project admins: every background run).
- `tasks/cancel { taskId }`: cancels the run. A run that ended: `ai_run_finished`.
- Other tools called with `task` answer `-32602` with `data.code: "task_unsupported"`.

### Change notifications

In protocol `2026-07-28`, a client opens a subscription with `subscriptions/listen` and reads the changes from its response, a `text/event-stream`:

```json
{ "jsonrpc": "2.0", "id": 7, "method": "subscriptions/listen",
  "params": {
    "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} },
    "notifications": { "toolsListChanged": true, "resourcesListChanged": true, "resourceSubscriptions": ["separe://schema", "separe://doc/home"] } } }
```

What a subscription can ask for:

- **`toolsListChanged`**: `notifications/tools/list_changed` when `tools/list` would answer differently: a schema deploy, a module or plugin switched, a changed role or policy, a first project.
- **`promptsListChanged`**: `notifications/prompts/list_changed`, for example a saved AI action added or removed.
- **`resourcesListChanged`**: `notifications/resources/list_changed`, for example a new document among the recent ones, or a new skill.
- **`resourceSubscriptions`**: `notifications/resources/updated { uri }` for these URIs, at most 100. Documents (`separe://doc/{id}`, `separe://{project}/doc/{id}`) and the schema (`separe://schema`, `separe://{project}/schema`) are honoured. A draft and its published version are one resource.

The stream:

1. `notifications/subscriptions/acknowledged` comes first. Its `notifications` holds what the server honours: a URI of anything else, of a project the credential cannot read or of an unknown dataset is left out. `_meta["io.modelcontextprotocol/subscriptionId"]` is the request's id.
2. Each notification carries the same subscription id in `params._meta`. A document change arrives at once; the lists and the schema are compared every 10 seconds.
3. A comment line (`:`) keeps an idle stream open.
4. The client ends the subscription by closing the stream. The server ends it after an hour, or when it shuts down, with the result `{ resultType: "complete" }` for the request. Listen again then.

Rules:

- The server reports only what the credential may read now. Its access is read again on every check, and a revoked credential ends the stream without the result.
- Nothing is kept between requests and nothing is replayed: after a reconnect, read the lists and the resources again.
- A filter the server honours nothing of gets the acknowledgement with `notifications: {}` and the result at once.
- An open subscription holds one of the credential's live connections, like a live stream and a waiting `wait_for_changes` call ([`SEPARE_LIVE_MAX_PER_CLIENT`](../configuration.md), 20 by default). Beyond it: `429`, `-31029`, `data.code: "too_many_connections"`. One subscription can carry every list and 100 resources.
- `notifications.taskIds` without the Tasks extension is `400`, `-32021`. Task status is read with `tasks/get`.
- A malformed filter is `400`, `-32602`.

The handshake revisions have no stream: their capabilities say `listChanged: false` and `subscribe: false`, and clients read a list again when they need it. [`wait_for_changes`](content.md) reports content changes in every revision.

## Resources and prompts

| Resource URI | Content |
|---|---|
| `separe://schema` | All types with fields, validation and locales (JSON). |
| `separe://llms.txt` | The project's agent guide (Markdown). |
| `separe://doc/{id}` | One document. `?dataset=` for another dataset. |
| `separe://skill/{name}` | An agent skill. |
| `separe://skill/{name}/references/{file}` | A topic file of a skill. |
| `separe://docs/{path}` | A documentation page. |
| `separe://{project}/schema`, `separe://{project}/llms.txt`, `separe://{project}/doc/{id}` | The same for one project of a credential that reaches several. |
| `separe://{project}/instructions` | The project's compiled instructions for agents (Markdown), with the on-request ones listed. |
| `separe://{project}/skill/{slug}` | One on-request instruction as an Agent Skill (`SKILL.md` form). |

- **`separe://llms.txt`**: the same text as `GET /p/:projectId/v1/llms.txt`, with sites, locale fallbacks and URL rules.
- **`separe://doc/{id}`**: `resources/list` includes the 50 most recently edited documents.
- **`separe://skill/{name}`**: an [agent skill](../../getting-started/connect-an-agent.md#4-install-the-skills), a step-by-step procedure for a task (Markdown with Agent Skills frontmatter). `resources/list` lists every skill with its description. Client skills (for a website repository) are marked in the title, and rank below the server skills ([Ecosystem](../../getting-started/ecosystem.md#agent-surfaces)).
- **`separe://skill/{name}/references/{file}`**: a skill's `references/<topic>.md`, listed by `resources/list` and linked from the skill's Quick Reference. Read only the ones the task needs. In served copies, a skill's links to its own files use these URIs. `GET /v1/skills/<name>/files/references/<file>` serves the same text over HTTP.
- **`separe://docs/{path}`**: for example `separe://docs/guides/frameworks/nextjs.md`. `separe://docs/README.md` is the index, and the one docs page `resources/list` lists. Skills link to the same pages at `<server>/llms/<path>`. The text is the file as written: front matter with `updated: YYYY-MM-DD` (the last content change), then the Markdown.
- **`separe://{project}/…`**: `resources/templates/list` lists these templates.
- **`separe://{project}/instructions`** and **`separe://{project}/skill/{slug}`**: always qualified with the project. `resources/list` lists them while the AI module is on: the instructions, and one skill per on-request instruction, with its description. The text is the same that `initialize` carries (cut there at 12,000 characters) and `get_project_context` returns ([Instructions for agents](../../guides/ai-instructions.md#instructions-for-agents-mcp)).

Errors:

- Resources need `content:read`. Write-only tokens get `-32003` (`-31003` in protocol `2026-07-28`).
- Unknown URIs return `-32602` in protocol `2026-07-28` and `-32002` in the handshake revisions. Projects outside the credential answer the same, exactly like projects that do not exist.

**Several projects.** A credential for one project lists the unqualified URIs. A credential for several lists, for every project it can read:

- `separe://<project>/schema` and `separe://<project>/llms.txt`;
- the 10 most recently edited documents (`separe://<project>/doc/<id>`).

Archived projects are not listed but stay readable. The unqualified URIs mean the default project, the first in `list_projects`.

**Pagination.** `resources/list` returns at most 100 resources, and a `nextCursor` while more are left. Pass it back as `params.cursor`. An invalid cursor returns `-32602`.

| Prompt | Arguments |
|---|---|
| `write_blog_post` | `topic`, `type?`, `locale?` |
| `translate_document` | `id`, `to`, `from?` |
| `improve_seo` | `id` |
| `review_drafts` | `type?` |
| `fill_missing_fields` | `id` |
| `action_<id>` | `documentId`, `locale?`, `input?` (one per saved AI action) |

- **Saved actions as prompts**: every [saved AI action](../../guides/ai-instructions.md#saved-ai-actions) the credential sees in the project's default dataset (shared ones, and its own private ones) is the prompt `action_<id>`, with the action's title. `input` is required when the action asks for it (`{{input}}`). The prompt asks the agent to run `run_ai_action` with `dryRun: true`, show the change, then run it for real (into the draft). At most 50 per project; while the AI module is off there are none.
- Each prompt ends with the project's content model digest (at most 2500 characters), including its sites, locale fallbacks and URL rules, and the project's instructions.
- For credentials with several projects, every prompt also takes an optional `project` (default: the default project). A project outside the credential returns `-32602`.

## The schema digest

Clients keep about 4,096 characters of the instructions of `initialize` and `server/discover` (Claude Code cuts the rest), so the instructions carry the short form of the content model, at most 1,800 characters: the project's document types with their flags and document counts, the write rules every first call needs, and a pointer to `get_schema`:

```text
Content model (dataset production; locales en*, de). Document types (with their document counts):
siteSettings (singleton) 2, author 10, topic (taxonomy) 19, post [doc-i18n] 20, page [tree] 14, contact (form) 8, …; 12 object and plugin types
Rules: create/edit write drafts ("drafts.<id>"); publish makes them live. References: …
get_schema (compact) has every type with its fields and the rules for page builders, field values, sites and URLs; …
```

`get_schema` (format `compact`) returns the digest itself, with the budget of `llms.txt` (20 KB). Tool descriptions do not repeat it. It looks like this:

```text
Types (dataset production; locales en*, de):
- post "Blog post": A news or blog article. Friendly, concise tone; 400-1200 words. | title:string[L]* ≤120 · slug:slug* ←title · publishedAt:datetime* · author:ref→author* · categories:ref→category[] ≤3 · tags:string[] · mainImage:image{alt*} · excerpt:text[L] ≤300 · body:portableText(block|inlineImage|callout)[L] · seo:seo
- siteSettings "Site settings" (singleton, id "siteSettings"): …
```

How to read it:

- `*` marks required fields, `[L]` localized fields, and `en*` the default locale.
- Field types show their shape: `link(internal|external)`, `"sm"|"lg"` (a string with `options.list`), `array(faqItem:{question:string,answer:text})`, `ref→post[]` (an array of references) and `term→category` (a taxonomy reference).
- [Private fields](../schema/fields.md#private-fields) carry `[private]`, and a rules line says who reads them and how to write around them.
- Conditional fields carry `[hidden if hasCta != true]` (hidden and not validated while true) and `[*if …]` (required while true).
- Type flags follow the type name: `[tree]`, `[sites]`, `[doc-i18n]`, `[featured image: mainImage]` (the type's [featured image](../schema/types.md#featured-image)), `[document-mode]` (a [Notion-style](../schema/types.md#document-mode) type; a rule line lists its title, body and properties), `[dates: …]` and `[no scheduling]`.
- A **Primary items** line names each [primary item](../schema/field-types.md#primary-item) field, such as `post.primaryCategory (of categories)`, and how to set and read it.
- A **Field values** block lists one line per non-trivial field type the schema uses, with the value shape and an example. So the first write is valid.

Type and field `description`s are included verbatim. That is why writing descriptions pays off. The project's [instructions](../../guides/ai-instructions.md#instructions-for-agents-mcp) come before the short content model in the `initialize` instructions; their whole text is in `get_project_context.instructions` and the instructions resource.

When the type lines would exceed the budget, they get shorter step by step, so every type stays listed with its fields:

1. Brief lines: each document type with its fields as `name:type` (`*` required, `[L]` localized, `→post` a reference, `[]→tag` a list of references), object types on one line, without descriptions.
2. Field names only.
3. Type names only, with a pointer to `get_schema`.

The plugins' types are then one line by plugin (`get_schema { type }` gives their fields). With several projects, the instructions show the first project's short model. Call `get_schema` with `project` for the others.
