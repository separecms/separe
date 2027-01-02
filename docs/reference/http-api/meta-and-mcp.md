---
updated: 2027-01-02
---

# HTTP API: meta, docs and MCP

Health, the Studio, `/llms.txt`, the Help documentation, the MCP endpoint, OAuth for MCP clients and agent skills.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Meta](#meta)
- [OAuth for MCP clients](#oauth-for-mcp-clients)
- [Self-description for agents](#self-description-for-agents)
- [Agent skills](#agent-skills)
- [MCP](#mcp)
- [Custom MCP servers](#custom-mcp-servers)

## Meta

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/` | A | Redirects to `/admin/`. |
| GET | `/healthz` | A | Health of the process and its database. |
| GET | `/llms.txt` | A | Instance guide for agents (plain text): a slim index of the docs. |
| GET | `/llms-full.txt` | A | The same orientation, then the pages of the docs index in full (plain text). |
| GET | `/llms/ai-coding-agents.md` | A | The quickstart for AI coding agents, as Markdown. |
| GET | `/llms/*` | A | One docs page as Markdown (`/llms/<path>.md`, a path inside `docs/`), or an image it shows. |
| GET | `/admin/*` | A | The Studio (single-page app). Returns `503` with a hint when the Studio has not been built. |

- **GET `/llms/ai-coding-agents.md`**: The [Quickstart for AI coding agents](../../getting-started/ai-coding-agents.md) as Markdown, with `<url>` filled in with this server's address and relative links as `/llms/…` addresses (without the page's front matter). Public, like `/llms.txt`, so an agent can follow it before it has signed in.
- **GET `/healthz`**: use it for load balancer health checks. `database` is `"sqlite"` or `"postgres"`, and `version` is the installed version:

  ```json
  { "ok": true, "database": "sqlite", "version": "0.122.0", "maintenance": null }
  ```

  - On Postgres it pings the database and answers `503` with `ok: false` when the database is unreachable ([Storage](../../self-hosting/storage.md)).
  - During a [restore from the Studio](../../self-hosting/server-backups.md#restore-from-the-studio) it still answers `200`, with `maintenance: { reason, since, message }`. The process is healthy, so container health checks do not stop it half way.
- **GET `/llms.txt`**: A pointer to the agent quickstart, a short orientation, the documentation index as links to `/llms/<path>.md` (from `docs/README.md`; the Getting started and AI agents pages with their one-line summary, the others by title), the [agent skills](#agent-skills) as links to `/v1/skills/<name>`, and a link to `/llms-full.txt`.
- **GET `/llms-full.txt`**: The orientation of `/llms.txt`, then the full text of the pages of the docs index (several megabytes), each page after a `<!-- <url> -->` line, and the skills with their whole descriptions. The lists of [error codes](error-codes.md) are links to their pages; the overview that says which page has a code is included. For tools that load the whole documentation at once; agents usually read single pages.
- **GET `/llms/<path>`**: One page of `docs/` as Markdown (`text/markdown`), without its front matter, with links to other pages as `/llms/…` addresses and links to the repository's top-level files (`CHANGELOG.md`, `CONTRIBUTING.md`) to their source of this version. The images the pages show (`/llms/images/…`) are served too. Public and cached for five minutes (`Cache-Control: public, max-age=300`), like `/v1/skills`: the docs hold no project data and ship with every server. Only files inside `docs/` are served: a path with `..`, an empty segment or another file type answers `404 not_found`, and so does a page that does not exist. A page that moved answers with its new text. Over MCP the same pages are `read_docs` and the resources `separe://docs/<path>`.

### Documentation (Studio Help)

The Studio's Help page reads the server's own `docs/` folder through these routes, so the help matches the installed version. Paths are relative to `docs/`; the top-level project files use `../`, for example `../CHANGELOG.md`. The detailed notes of each release (`releases/<version>.md`) are not in the navigation (`releases/README.md` lists them), but `/v1/docs/page` and search include them.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/v1/docs` | S | `{ version, sections: [{ id, title, pages: [{ path, title, summary }] }] }`, built from the tables in `docs/README.md`. |
| GET | `/v1/docs/page?path=` | S | `{ path, title, markdown, headings: [{ depth, text, anchor }], updated, version }`. |
| GET | `/v1/docs/search?q=&limit=` | S | `{ results: [{ path, title, heading, anchor, snippet, score }] }`: sections whose heading or text contains every word of `q`, best first (`limit` up to 50, default 25). |
| GET | `/v1/docs/asset?path=` | S | An image referenced by a page (`png`, `jpg`, `gif`, `svg`, `webp`) from `docs/` or `brand/`. |

- **GET `/v1/docs`**: Pages on disk that the index does not list appear in a final "More" section.
- **GET `/v1/docs/page?path=`**: `markdown` is the page without its front matter. A page that moved to another folder (`docs/redirects.json`) answers for its old path with its new `path` and `redirectedFrom`, the path asked for.
  - `updated` is the date of its last content change (`YYYY-MM-DD`, from the front matter). It is `null` for the top-level project files.
  - A path outside `docs/` and the allowed top-level files is `400`. A page that does not exist is `404`.

## OAuth for MCP clients

Remote MCP clients such as claude.ai connectors and Claude Desktop connect with only the server URL through OAuth 2.1 (authorization code with PKCE, dynamic client registration). Full details: [AI agents: connect a client](../../getting-started/connect-an-agent.md#1-connect-with-your-account).

**Resources (RFC 8707).** A client says with `resource` what its tokens are for:

- `<public URL>/mcp` (the default, also for `resource` = the public URL): the tokens work on `/mcp` only. Every MCP client uses this.
- `<public URL>/v1`, the HTTP API (used by [`separe login`](../cli/login-and-agents.md#login)). The tokens work on the project routes of the API (`/v1/projects/:projectId/…` and `/p/:projectId/…`) and on `/mcp`.
  - A grant for one project acts as that project's token.
  - A grant over several projects acts, on each project route, as the approving user's view of that project, narrowed to the grant, like a personal agent token.
  - Other routes see no user.
  - The `admin` scope cannot be requested for this resource (`invalid_scope`).
  - A grant that carries an agent policy is refused on the API with `403 agent_policy_requires_mcp`, because approvals exist only on MCP.
- `<public URL>/mcp/<address>`, a [custom MCP server](#custom-mcp-servers). The tokens work at that address only.
  - The server decides the project, the dataset and the content. The person chooses only among its scopes: `content:read`, and `content:write` and `content:publish` when the server does that.
  - A person who may not connect to it gets `403 access_denied`, a server that is gone or off `invalid_target`.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/.well-known/oauth-protected-resource[/mcp]` | A | Protected resource metadata (RFC 9728). |
| GET | `/.well-known/oauth-protected-resource/v1` | A | Protected resource metadata of the HTTP API resource (`resource: <public URL>/v1`, scopes without `admin`). |
| GET | `/.well-known/oauth-protected-resource/mcp/:address` | A | Protected resource metadata of a custom MCP server. `404` when it is off or gone. |
| GET | `/.well-known/oauth-authorization-server[/mcp]` | A | Authorization server metadata (RFC 8414). |
| POST | `/oauth/register` | A | Dynamic client registration (RFC 7591). `application_type` is `native` or `web` and is returned. Disable with `SEPARE_OAUTH_DCR=0`. |
| GET | `/oauth/authorize` | browser | Authorization endpoint; redirects to the Studio consent screen. |
| POST | `/oauth/token` | client | `authorization_code` and `refresh_token` grants. |
| POST | `/oauth/revoke` | client | Revocation (RFC 7009). |
| GET | `/v1/oauth/requests/:id` | S | The consent request the Studio's consent screen shows. |
| POST | `/v1/oauth/requests/:id/approve` | S | Approve the request with its scope. |
| POST | `/v1/oauth/requests/:id/deny` | S | Deny the request. |
| GET | `/v1/projects/:projectId/oauth/grants` | S, T (`admin`) | `{ grants }`: the OAuth apps connected to the project. |
| DELETE | `/v1/projects/:projectId/oauth/grants/:id?dryRun=&derived=` | S, T (`admin`, or the person who approved the grant) | Disconnect an app → `{ ok }`, with the [project tokens it created](organizations.md#project-tokens-a-token-created) when asked. |

- **POST `/v1/oauth/requests/:id/approve`**: the body names the scope:
  - `{ projectId }` for one project;
  - or `{ organizations: "*" }` for all of your projects in every organization, now and later (instance admins: the instance scope);
  - or `{ organizations: [{ id, projects?, permissions? }] }`: one part per organization, with its projects (default all of yours there) and a permission cap there;
  - or `{ projects: [ids] }`: several projects, one part per organization of them (`"*"` is the same as `organizations: "*"`);
  - `permissions`, `datasets?`, and `requireApproval?` (admin grants: `true` holds admin, organization and server changes for approval; default `false`);
  - `projectDatasets?`, `{ "<projectId>": ["production"] }`, which limits datasets per project, also in a grant over several or all projects.

  Rules:
  - One grant spans organizations.
  - An organization you are not in, or a project you cannot open there, gives `403 access_denied`. So does an organization that turned off personal agent access.
  - In `projectDatasets`, each project must be part of the grant (`403 access_denied`). Each name must be a dataset of it (`400 invalid_request`) that the user's role may use (`403 access_denied`).
  - `resource` may carry a query string (`<public URL>/mcp?project=<id>`): it is the MCP resource all the same.
- **GET `/v1/oauth/requests/:id`**: returns `organizations` (`[{ id, name, slug, role, personalAgentAccess }]`), `instanceAdmin` and each project's `organizationId`.
  - `client` is the app that asks: `{ id, name, clientUri, logoUri, source, verifiedHost, redirectHost, redirectUri, registeredAt }`.
    - `source` is `dcr` for an app that registered itself (dynamic client registration) and `metadata` for a client ID metadata document. Only `metadata` has a `verifiedHost`.
    - `registeredAt` is when the client was registered (ISO 8601). The consent screen shows it next to the unverified notice, such as *Registered itself 3 minutes ago*: an app that registered long before you started connecting deserves a second look.
  - Only a signed-in person's session reads it: without one, or with an API token, the answer is `401 unauthorized`.
  - Projects of organizations without personal agent access are left out.
  - `server` is the custom MCP server the app connects to, or `null`: `{ id, title, description, projectId, summary, access, types, allowed }`. `allowed: false`: the signed-in person may not connect to it.
  - `requested` is the scope the client asked for (all of them when it named none). `defaults` is what the consent screen preselects: the requested scopes within read and drafts (`content:read`, `content:write`, `assets:write`). Publishing, `schema:write` and `admin` are ticked by the person.
  - `existing` is the connection the signed-in person already gave this app (the same client id and resource), or `null`:
    - `{ id, createdAt, lastUsedAt, permissions, reach, datasets, projectDatasets, requireApproval, replaces }`;
    - `reach` is `{ all, organizations: [{ id, projects }] }` (`projects: null` is every project of that organization);
    - `replaces` is how many connections of the app Allow replaces.

    With an existing connection, `requested` also holds the scopes it has, and `defaults` is what it has plus `stepUp.needed`.
  - `stepUp` is set when the request asks for scopes the existing connection lacks (a step-up), else `null`:
    - `added`: those scopes; the consent screen marks them *Newly requested*;
    - `needed`: the ones to preselect. All of `added` when the client asked for fewer than every scope (it follows the `insufficient_scope` challenge). Otherwise the scopes a call of the connection was refused for in the last 30 minutes (a reconnect that asks for everything).
  - Another person's connections are never shown.
  - An expired or unknown request is `404 invalid_request`.
- **One connection per app and person.** When the code of an approved request is exchanged at `/oauth/token`, the person's earlier grants of the same client and resource are revoked, after the new tokens are issued. Each is recorded as `oauth.grant_replaced` (the approval's `oauth.request_approved` names them in `details.replaces`). Other clients' grants and other people's grants are not touched.

## Self-description for agents

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/llms.txt` | `content:read`, or none with `exposeSchema` | Project guide for LLMs: datasets, the content model digest, GROQ-lite cheat sheet, write rules. |
| GET | `/p/:projectId/v1/schema.json` | `content:read`, or none with `exposeSchema` | `{ version, locales, defaultLocale, types, forms? }`. Private types only for callers who may read them; `forms` lists the public form endpoints. |

The project guide ends with a **Skills** section listing the [agent skills](#agent-skills).

## Agent skills

Step-by-step procedures for agents in the [Agent Skills](https://agentskills.io) format; see [Agent skills](../../getting-started/connect-an-agent.md#4-install-the-skills). Public by design: skills are static instructions that ship with the server and contain no project data or secrets. MCP clients get the same files as `separe://skill/<name>` resources.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/v1/skills` | A | `{ version, skills: [{ name, description, uri, url, files, audience }] }`. |
| GET | `/v1/skills/:name` | A | The skill's `SKILL.md` (`text/markdown`), with docs links rewritten to the public pages, `<server>/llms/<path>`. `404 skill_not_found` for an unknown name. |
| GET | `/v1/skills/:name/files/<path>` | A | Another Markdown file of the skill (`references/…`). `404 skill_file_not_found` for anything else. |

- **GET `/v1/skills`**:
  - `uri` is the MCP resource, and `url` the Markdown route below.
  - `audience` is `server` (agents connected over MCP) or `client`, for coding agents in a repository ([Ecosystem](../../getting-started/ecosystem.md#agent-surfaces)).
  - Plugin skills add `plugin`.

## MCP

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/mcp` | T, OAuth access token (`tso_`) or personal agent token (`tsu_`) | MCP Streamable HTTP, stateless JSON-RPC 2.0. |
| GET, DELETE | `/mcp` | – | `405`: no server-sent events, no sessions. |

- **POST `/mcp`**: batches are accepted.
  - `?toolsets=core,content`, or the `X-MCP-Toolsets` header, picks the [toolsets](../mcp-tools.md#toolsets) `tools/list` returns. The default is `core`. A name that is not a toolset answers HTTP `400` with a JSON-RPC error `-32602` whose `data` is `{ code: "unknown_toolset", unknown, valid, hint }`.
  - `?project=<id>`, or the `X-MCP-Project` header, gives the connection a default project: project tools act there when a call names no `project`, and the server instructions and `get_project_context` describe it. Other projects stay reachable with `project`. A project the credential cannot act in answers HTTP `403` with a JSON-RPC error whose `data` is `{ code: "project_not_allowed" | "personal_agent_access_disabled" | "agent_access_revoked", hint, details }`.
  - A one-project OAuth grant whose organization turned off personal agent access answers HTTP `403` (`data.code: personal_agent_access_disabled`).
  - Without credentials, or with a token that is unknown, expired or revoked: HTTP `401`, with a `WWW-Authenticate` header that points at the OAuth metadata, and a JSON-RPC error whose `data` is `{ code: "unauthorized" | "invalid_token", hint }`.
    - The header's `scope` names every scope a person can grant (`content:read content:write content:publish assets:write schema:write admin`). MCP clients authorize with it, so the consent screen offers each one; it preselects read and drafts only.
  - An OAuth connection whose grant lacks a scope that its person holds answers a `tools/call` with HTTP `403` (the MCP step-up). Examples: `upsert_type` without `schema:write`, `create_project` without `admin`.
    - The `WWW-Authenticate` header is `Bearer error="insufficient_scope", scope="…", resource_metadata="…"`. `scope` is what the grant holds plus what the call needs.
    - The JSON-RPC error's `data` is `{ code: "insufficient_scope", details: { tool, required, scope }, hint }`.
    - The client authorizes again with that scope. The consent screen opens on the connection's choices with the needed scope ticked (`stepUp` above); the person confirms with **Allow access**. Nothing is granted without it, and the new connection replaces the earlier one.
    - A person whose own role lacks the permission, and API tokens, get the usual tool error (`forbidden` or `tool_not_granted`) instead.

Call a tool:

```bash
curl -X POST "$SEPARE/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "query", "arguments": {
          "query": "*[_type == \"post\"]{_id, \"title\": title.en}" } } }'
```

Methods, tools and their arguments are in the [MCP tools reference](../mcp-tools.md).

## Custom MCP servers

A [custom MCP server](../../guides/mcp-servers.md) of a project answers at an address of its own (module `mcp_servers`).

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/mcp/:address` | A token of the server (`tsm_`) or OAuth (`tso_`) issued for it | MCP Streamable HTTP, stateless JSON-RPC 2.0. |
| GET, DELETE | `/mcp/:address` | – | `405`: no server-sent events, no sessions. |

- **Only its own credentials.** A project token, a personal agent token, an OAuth token for `/mcp` and a Studio session get `401`. The `WWW-Authenticate` header points at the server's own OAuth metadata.
- **`404 mcp_server_not_found`**: no server has this address, it is off, or the module is off.
- **`403 cors`**: a browser on another origin, unless the project's [CORS origins](projects.md#cors-origins) list it with `allowCredentials`.
- **`429 rate_limited`**: more requests than the server's `perMinute` for this token or connection.
- `?toolsets=` and `?project=` have no meaning here. The tools are in [MCP: custom MCP servers](../mcp-tools/mcp-servers.md#the-tools-of-a-server).

```bash
curl -X POST "$SERVER_URL" \
  -H "Authorization: Bearer $SERVER_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }'
```

Making and changing servers: [HTTP API: MCP servers](projects.md#mcp-servers).
