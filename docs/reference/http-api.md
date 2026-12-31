---
updated: 2026-12-31
---

# HTTP API reference

Every route of the Separe HTTP API, with the credentials it accepts, the permission it needs, its request and its response. Use it when you call Separe without the SDK, or when you need the exact shape of a request. For the JavaScript client, read the [SDK reference](sdk.md).

Every Separe feature is available over HTTP: the Studio, the SDK and the MCP server are clients of this API. Larger features have a guide that explains them, and each section links to it.

This page holds what every route shares: where routes live, the conventions, authentication, errors and rate limits. The routes are on one page per area ([Pages](#pages)).

Route tables have these columns:

- **Method** and **Path**;
- **Auth**: the credentials a route accepts. **Permission**: what the caller needs. A table has one or both.
- **Description**: the body (`{ … }`), the response (`→ { … }`) and the main error codes. Longer details follow the table, labelled with the route.

Fields marked `?` are optional.

**On this page**

- [Pages](#pages)
- [Route overview](#route-overview)
- [Conventions](#conventions): [versions](#versions), [project hosts](#project-hosts), [paged lists](#paged-lists)
- [Authentication](#authentication)
- [Errors](#errors)
- [Rate limits](#rate-limits)

## Pages

- [Accounts and users](http-api/accounts.md): sign-in, sessions, two-factor authentication, your account, the users of the server and seeing the Studio as another user.
- [Projects, members and tokens](http-api/projects.md): projects and their settings, members and invitations, API tokens, custom MCP servers, instance tokens, CORS origins and user profiles.
- [Organizations and dashboards](http-api/organizations.md): organizations with their members, projects, tokens, usage and transfers, and the dashboards.
- [Datasets and data operations](http-api/datasets.md): datasets, saved views, copying, promoting and freezing, and project snapshots, imports, exports and field renames.
- [Schema and structure](http-api/schema-and-structure.md): the schema, field types, embeds and geocoding, the Structure, plugins and taxonomies.
- [Querying and live content](http-api/querying.md): GROQ-lite queries, GraphQL, search, live events, presence, previews and visual editing.
- [Documents and publishing](http-api/documents.md): reading documents, writes, validation, history, the Trash, releases and the publishing calendar.
- [Comments, discussions, notes and the Inbox](http-api/collaboration.md): comment threads, project discussions, notes, mentions, a person's Inbox and the approval rules.
- [Assets](http-api/assets.md): uploads, the media library, folders, attachments, versions and the asset CDN.
- [Forms and submissions](http-api/forms.md): website forms, their settings and Submissions.
- [Sites, URLs and localization](http-api/sites-and-localization.md): sites and locales, URLs and routing, feeds, translations, the translation workflow, the UI dictionary and redirects.
- [Automations, tasks and webhooks](http-api/automations-and-webhooks.md): webhooks and their deliveries, automations with their runs and incoming hooks, and the approval tasks.
- [Agents and AI actions](http-api/ai.md): AI agents and their tokens, AI actions, instructions, runs, the assistant, memory, evals and AI usage.
- [Meta, docs and MCP](http-api/meta-and-mcp.md): health, the Studio, `/llms.txt`, the Help documentation, the MCP endpoint, OAuth for MCP clients and agent skills.
- [Operations](http-api/operations.md): caching, metrics, modules, storage and the database, server backups, the site address and the firewall.
- [Activity and analytics](http-api/activity-and-analytics.md): the activity log of a project, an organization and the server, and the request analytics.
- [Email](http-api/email.md): the email transport, the email log, notifications and unsubscribe links.
- [Error codes](http-api/error-codes.md): every error code with its status, when it happens and what to do.

## Route overview

Where a route lives says what it works on:

- **`/p/:projectId/:version/…`**: a project's content.
- **`/v1/projects/:projectId/…`**: a project's administration.
- **`/v1/organizations/:organizationId/…`**: an organization.
- **`/v1/instance/…`**: the whole server. Every route that needs an instance admin or an instance token is here: users, invitations, activity, analytics, firewall, email, plugins, storage, metrics, backups, tokens.
- **`/v1/auth/…`**: the signed-in account.
- **`/v1/…`**: catalogs any member reads (`/v1/docs`, `/v1/skills`, `/v1/plugins/catalog`, `/v1/field-types`) and a person's own things (`/v1/views`, `/v1/profiles`, `/v1/calendar/feeds`).

Each area below names its path prefixes (every route of the area starts with one of them), the credentials it takes and its section.

- **Health, Studio, agent guide** ([Meta](http-api/meta-and-mcp.md#meta)): `/healthz`, `/admin`, `/llms.txt`. No credentials.
- **Sign-in, account, 2FA** ([Auth and sessions](http-api/accounts.md#auth-and-sessions)): `/v1/auth`. A session (some routes anonymous).
- **Users, instance invitations, email** ([Users](http-api/accounts.md#users)): `/v1/instance/users`, `/v1/instance/invitations`, `/v1/instance/email`. An instance admin session.
- **Activity log of a project, an organization and the instance** ([Activity](http-api/activity-and-analytics.md#activity)): `/v1/projects/:projectId/activity`, `/v1/organizations/:oid/activity`, `/v1/instance/activity`. `activity:read`, an organization administrator, an instance admin.
- **Organizations: members, projects, organization tokens, usage, modules, transfers** ([Organizations](http-api/organizations.md#organizations)): `/v1/organizations`, `/v1/projects/:projectId/transfer`. A session or an organization token.
- **Project administration: settings, members, tokens, CORS, datasets, saved views, schema, webhooks, sites, routing, structure, translation, redirects, automations, tasks, backups, cache, analytics, firewall, other files** ([Projects](http-api/projects.md#projects) and the pages after it): `/v1/projects/:projectId`. A session or an API token.
- **Content: queries, search, live events, documents, writes, validation, history, Trash, releases, the publishing calendar, assets, forms** ([Querying](http-api/querying.md#querying) to [Forms and submissions](http-api/forms.md#forms-and-submissions)): `/p/:projectId/:version`. An API token, a session, or none for published content of public datasets.
- **Agents** ([MCP](http-api/meta-and-mcp.md#mcp), [OAuth for MCP clients](http-api/meta-and-mcp.md#oauth-for-mcp-clients), [Agent skills](http-api/meta-and-mcp.md#agent-skills)): `/mcp`, `/oauth`, `/v1/skills`, `/p/:projectId/v1/llms.txt`. An API token, an agent credential or an OAuth access token.
- **Asset files** ([Asset CDN](http-api/assets.md#asset-cdn)): `/images`, `/files`, `/thumbs`. No credentials (a signature for private files).
- **Instance operations** ([Caching and metrics](http-api/operations.md#caching-and-metrics), [Database statistics](http-api/operations.md#database-statistics), [Analytics](http-api/activity-and-analytics.md#analytics), [Firewall](http-api/operations.md#firewall)): `/v1/instance/metrics`, `/v1/instance/storage`, `/v1/instance/database`, `/v1/instance/firewall`, `/v1/instance/analytics`, `/v1/instance/plugins`. An instance admin (or the metrics token; read routes: an `ops` instance token).
- **Server backups and the backups hub** ([Server backups](http-api/operations.md#server-backups)): `/v1/instance/backups`. An instance admin.
- **Instance tokens** ([Instance tokens](http-api/projects.md#instance-tokens)): `/v1/instance/tokens`. An instance admin.
- **Dashboards: the widgets a person sees, widget data, the catalogue and the project dashboard's definition** ([Dashboards](http-api/organizations.md#dashboards)): `/v1/dashboards`. The superadmin (instance), anyone who sees the organization or project; the definition, project admins.
- **A person's calendar feeds** ([Publishing calendar](http-api/documents.md#publishing-calendar)): `/v1/calendar/feeds`, `/v1/projects/:projectId/calendar/feeds`. A session.
- **Comments and a person's comment notifications** (module `comments`, [Comments](http-api/collaboration.md#comments)): `/p/:projectId/v1/comments`, `/v1/projects/:projectId/comments`. A person, or a token with `content:write`. Trashed comments are in the [Trash](http-api/documents.md#trash).
- **Preview links** ([Preview links](http-api/documents.md#preview-links)): `/v1/projects/:projectId/preview-links` with `preview:share`, and the public page `/preview/:token`.
- **Project discussions** (module `discussions`, [Discussions](http-api/collaboration.md#discussions)): `/v1/projects/:projectId/discussions`. A person with `discussions:read`, or a token with `discussions:write`.
- **A person's Inbox** (core, [Inbox](http-api/collaboration.md#inbox)): `/v1/projects/:projectId/inbox`. A person with `content:read`. The agent calls that wait outside projects: `/v1/inbox/tasks` ([Approvals outside projects](http-api/organizations.md#approvals-outside-projects)).
- **Approval rules** (core, [Approval rules](http-api/collaboration.md#approval-rules)): `/v1/projects/:projectId/approval-rules`, `/v1/organizations/:oid/approval-rules`, `/v1/instance/approval-rules`. Members read a project's; changing them needs the administrators of the level.
- **Feeds: RSS, Atom and JSON Feed of a site, and their settings** (module `feeds`, [Feeds](http-api/sites-and-localization.md#feeds)): `/p/:projectId/:version/feeds`, `/v1/projects/:projectId/feeds`. None for public datasets (feeds); members read and admins change the settings.
- **Custom MCP servers** (module `mcp_servers`): `/v1/projects/:projectId/mcp-servers` manages them with `mcp:manage` ([MCP servers](http-api/projects.md#mcp-servers)). `/mcp/:address` is a server itself, with its own tokens or OAuth ([Custom MCP servers](http-api/meta-and-mcp.md#custom-mcp-servers)).
- **GraphQL** (module `graphql`, [GraphQL](http-api/querying.md#graphql)): `/p/:projectId/:version/data/graphql`. As for queries: none for published content of a public dataset, else `content:read`.
- **Site address, project hosts, first-run wizard and setup checklist, TLS ask, reachability check** ([Site address](http-api/operations.md#site-address)): `/v1/instance/site-address`, `/v1/instance/setup`, `/internal/tls/ask`, `/.well-known/separe-check`. An instance admin; the last two none.

## Conventions

There are two URL roots:

| Root | Used for |
|---|---|
| `/v1/...` | The **instance API**: auth, users, projects and project administration. |
| `/p/:projectId/:version/...` | The **project API**: queries, documents, writes, assets. |

- **`:version`** is `v1` or `vYYYY-MM-DD` ([Versions](#versions)).
- **Project hosts**: with a base domain, the project API also answers on its own host ([Project hosts](#project-hosts)).

### Versions

In `/p/:projectId/:version/...`, `:version` is `v1` or `vYYYY-MM-DD`. The SDK sends its `apiVersion`. The date is accepted and reserved for pinning behaviour later.

### Project hosts

Like Sanity's `<projectId>.api.sanity.io`. With the base domain `api.example.com` (Server admin › Site address › Project hosts), these two requests are the same:

```bash
curl "https://cms.example.com/p/38mtb72w/v1/data/query/production?query=count(*)"
curl "https://38mtb72w.api.example.com/v1/data/query/production?query=count(*)"
```

- **What is served:** every route under `/p/:projectId/:version/`, as `/:version/…` on the host. `v1` and `vYYYY-MM-DD` both work, and query strings are kept.
- **The rewrite:** the server turns the host into the path before routing. Access checks, CORS, rate limits, the firewall, caching, analytics and the request log all see `/p/<projectId>/v1/…`.
- **Credentials:** API tokens (`Authorization: Bearer`) and anonymous reads. Session cookies are never read there, and responses never set one.
- **CORS:** the project's CORS origins apply. The site address is a foreign origin there.
- **Media:** the public asset URLs of the host's own project (`/images|files|thumbs/<projectId>/…`) are served there too, anonymously, like on the media host. Stored asset `url`s stay on the site address or `SEPARE_MEDIA_URL`.
- **Everything else** answers `404 not_found` with a `hint` that names the site address: the Studio, `/mcp`, `/v1/auth`, the instance API (`/v1/projects/…`), `/healthz`, other projects' media and `/p/…` paths.
- **Unknown project ids** answer `404 not_found` (`No project <id> on this server`), as `/p/<id>/…` does.
- **Project ids** that are not valid host name labels (with `_`) have no project host. The site address and the media hosts are never project hosts, even when they sit under the base domain.

Set it up with [Project hosts](../self-hosting/project-hosts.md).

Examples in the HTTP API reference use these shell variables:

```bash
export SEPARE=http://localhost:4400
export PROJECT=38mtb72w            # your project id
export TOKEN=tsk_...               # an API token with the permission the route needs
export ADMIN_TOKEN=tsk_...         # a token with `admin` (project administration examples)
export SCHEMA_TOKEN=tsk_...        # a token with `schema:write` (schema examples)
```

Create tokens under **Settings › API › Tokens** in the Studio, or with `POST /v1/projects/:projectId/tokens` ([Tokens](http-api/projects.md#tokens)).

`separe demo` prints tokens for the demo project ([CLI: demo](cli/server.md#demo)): an agent token (role `contributor`: `content:read`, `content:write`, `assets:write`), a read token and two more. The examples use the demo project's documents, and the documents an earlier example on the same page creates.

- Request and response bodies are JSON unless noted. Send `Content-Type: application/json` with bodies.
- Ids of internal objects have a prefix: `usr_`, `tok_`, `dst_`, `whk_`, `dlv_`, `cor_`. Project ids are 8 characters `[a-z0-9]`.
- Timestamps are ISO 8601 UTC strings.
- Every response carries `X-Content-Type-Options: nosniff`.
- **Lists that page** answer one page and take `page`, `pageSize`, `sort` and `order` ([Paged lists](#paged-lists)).
- CSV exports (analytics, redirects, taxonomies) are RFC 4180 with a header row and CRLF line ends. Analytics exports prefix cells that start with `=`, `+`, `-` or `@` with `'`, so a spreadsheet never runs request data as a formula.

### Paged lists

Every list that pages answers one page, with one contract:

- **`page`**: The page, from 1. Default 1.
- **`pageSize`**: Rows per page: default 50, at most 500. A larger value is capped.
- **`sort`**: A sort key of the list (below). Unknown keys are `400 bad_request`; the `hint` lists the allowed ones.
- **`order`**: `asc` or `desc` (default `desc`, `asc` for names).

The answer:

- It adds `page`, `pageSize`, `total` (rows matching the filters, all pages), `pages`, `sort` and `order` next to the list.
- The list keeps its usual key (`users`, `events`, `messages`, …).
- A request without paging parameters gets page 1 of the default size.
- A value that is not a whole number of at least 1, or a page so far out that its offset passes 2^53, is `400 bad_request`, with a `hint`.
- The media library, the AI conversations and the backup history answer `400 bad_request` to `limit` or `offset`: they page with `page` and `pageSize` only.

These lists take no `limit`, `offset` or cursor.

Default page sizes that differ:

- **500**, so one request reads the whole list: project members, project tokens, snapshots, the Studio's profile list, organizations, organization members, organization projects and releases.
- **100**: tasks and the public profile list.
- **At most 200 per page**: the email log, a profile's author archive, the media library, the AI assistant conversations and the backup history.

A cursor stays only where a list cannot count:

- `after` tails new entries of the activity log and of the analytics request log;
- backlinks, view rows and integrity checks return `next`.

| Route | List key | Sort keys (default first) | Also |
|---|---|---|---|
| `GET /v1/instance/users` | `users` | `name`, `email`, `status`, `projects`, `organizations`, `lastLogin`, `created` | `q`, `status`, `admins`, `projectId`, `organizationId` |
| `GET …/activity` ([Activity](http-api/activity-and-analytics.md#activity)) | `events` | `time`, `action`, `actor`, `category`, `count` | the activity filters, `after` tails |
| `GET /v1/instance/email/messages` | `messages` | `time`, `status`, `subject`, `to`, `source` | the log filters and `counts` |
| `GET /v1/instance/messages` | `messages` | `time`, `status`, `subject`, `to`, `type`, `source`, `project` | the [message log](http-api/email.md#message-log) filters and the period |
| `GET /v1/projects/:projectId/email/messages` | `messages` | the same | the same |
| `GET /v1/organizations/:oid/email/messages` | `messages` | the same | the same |
| `GET /v1/organizations` | `organizations` | `name`, `slug`, `projects`, `members` | `q` (name or slug) |
| `GET /v1/organizations/:oid/members` | `members` | `name`, `email`, `role`, `joined` | `q` (name or email); `invitations` stay whole |
| `GET /v1/organizations/:oid/projects` | `projects` | `name`, `created` | `q` (name or id), `archived` |
| `GET /v1/organizations/:oid/tokens` | `tokens` | `created`, `label`, `role`, `lastUsed` | |
| `GET /v1/projects/:projectId/members` | `members` | `name`, `email`, `role`, `joined` | `role` (one role) |
| `GET /v1/projects/:projectId/tokens` | `tokens` | `created`, `label`, `role`, `lastUsed` | `defaults` |
| `GET /v1/projects/:projectId/hooks/:id/deliveries` | `deliveries` | `time`, `status`, `attempts`, `document` | |
| `GET /v1/projects/:projectId/automation-runs` | `runs` | `time`, `status`, `automation`, `finished` | `automationId`, `status`, `documentId` |
| `GET /v1/projects/:projectId/tasks` | `tasks` | `time`, `kind`, `status`, `title` | the task filters, `open` |
| `GET /v1/projects/:projectId/snapshots` | `snapshots` | `created`, `label`, `kind`, `size` | `target` |
| `GET /p/:projectId/v1/releases/:dataset` | `releases` | `created`, `title`, `state`, `publishAt`, `publishedAt` | `state`; `counts` per state of the dataset |
| `GET /p/:projectId/v1/comments/:dataset` | `threads` | `time` (see [Comments](http-api/collaboration.md#comments)) | `documentId`, `status`, `awaiting`; at most 200 per page |
| `GET /v1/projects/:projectId/discussions` | `discussions` | `time` (pinned stay first) | `filter`, `category`, `q`; 50 per page, at most 100 |
| `GET /p/:projectId/v1/notes/:dataset` | `notes` | `created` (pinned stay first) | `notebook`, `visibility`, `pinned`, `q`, `linkedTo`; at most 200 per page |
| `GET /p/:projectId/v1/forms/:dataset/:type/submissions` | `submissions` | `received`, `status`, `followUp` | `status`, `q`, `assignee`, `due`, `from`, `to`, `field.<name>`, `facets`; `counts` per status (after the search); `id` returns one submission |
| `GET /p/:projectId/v1/forms/:dataset/submissions` | `submissions` | `received`, `status`, `followUp` | every readable form: `status`, `q`, `assignee`, `due`, `from`, `to`; `forms` counts per form; at most 200 per page |
| `GET /p/:projectId/v1/profiles/:dataset` | `profiles` | `name` | public profiles |
| `GET /p/:projectId/v1/profiles/:dataset/:user/content` | `documents` | `date` | `type` |
| `GET /p/:projectId/v1/assets/:dataset` | `assets` | `created` (upload time), `name` (`asc` by default), `size` | the [library filters](http-api/assets.md#media-library) and `facets` |
| `GET /p/:projectId/v1/ai/assistant/conversations` | `conversations` | `updated`, `created`, `messages`, `tokens`, `cost` | `surface`, `all`, `user`, `model`, `from`, `to`, `q` |
| `GET /v1/instance/ai/conversations` | `conversations` | the same | the same and `project` |
| `GET /v1/instance/backups/history` | `items` | `started`, `status`, `size`, `duration` | `kind`, `project`, `status`, `source`, `from`, `to` |

Each route keeps its permission check: paging never widens what a caller sees.

```bash
# The second page of 25 project members, by email
curl -s "$SEPARE/v1/projects/$PROJECT/members?page=2&pageSize=25&sort=email&order=asc" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
# → { "members": [...], "page": 2, "pageSize": 25, "total": 61, "pages": 3, "sort": "email", "order": "asc" }
```

The MCP list tools that map onto these routes take the same arguments ([MCP tools](mcp-tools.md#paging)).

### POST requests that only read

Some reads send their question in the body, because it is too long for an address. They change nothing, so they answer wherever a `GET` does: in "See as another user" without changes, for a token with an agent policy, in an archived project and while saving is paused for database maintenance. With the session cookie they still need `X-CSRF-Token`; only queries, GraphQL and validation go without it.

- **Documents:** `/p/:projectId/v1/data/query/:dataset`, `…/data/graphql/:dataset`, `…/data/validate/:dataset`, `…/data/doc/:dataset`, `…/data/integrity/:dataset/check`.
- **Views and search:** `/v1/projects/:projectId/datasets/:dataset/views/:id/rows` and `…/export`, `/p/:projectId/v1/search/:dataset`, `/v1/search`.
- **Comments, structure and addresses:** `/p/:projectId/v1/comments/:dataset/counts`, `…/structure/:dataset/resolve`, `…/routes/:dataset/urls`.
- **Downloads as ZIP:** `/p/:projectId/v1/assets/:dataset/zip`, `/v1/projects/:projectId/files/zip`.
- **Previews and checks of something unsaved:** `/v1/projects/:projectId/schema/types/:name/computed-preview`, `…/schema/typescript/queries`, `…/forms/from-html`, `…/automations/validate`, `…/roles/check`, `…/mcp-servers/preview`, `…/firewall/test`, `/v1/instance/firewall/test`, `/v1/instance/backups/settings/preview`.

## Authentication

- **S** (Session cookie): `POST /v1/auth/login` sets `separe_session` (HttpOnly, SameSite=Lax). It ends with the browser, or lasts 30 days with `remember: true` ([Sessions](http-api/accounts.md#sessions)). Every non-GET request authenticated by the cookie must send `X-CSRF-Token` with the `csrfToken` from login or `/v1/auth/me`. Query and validate POSTs are exempt.
- **T** (API token): `Authorization: Bearer tsk_...`. Tokens belong to one project. An unknown or expired token returns `401 invalid_token` even on public routes.
- **O** (Organization token): `Authorization: Bearer tsg_...`. Valid in one [organization](http-api/organizations.md#organizations): on its routes, and on the project routes of its projects, where it acts as a project token of its role (`admin` or `developer`).
- **I** (Instance token): `Authorization: Bearer tsi_...`. Created by an instance admin, scope `read` or `ops`. Valid on the whole instance ([Instance tokens](http-api/projects.md#instance-tokens)). Scope `read` acts as a read token (`content:read`) on the project routes of every project in its reach. Scope `ops` reads the instance operations routes marked **I** in the route tables and nothing else. Expired and revoked tokens get `401 invalid_token`; a request from outside the token's IP allowlist gets `403 ip_not_allowed`.
- **A** (Anonymous): No credentials. Allowed only for published reads of public datasets, asset downloads and meta routes.

Tokens of a [custom MCP server](http-api/meta-and-mcp.md#custom-mcp-servers) (`tsm_…`) work only at that server's address.

Personal agent tokens (`tsu_…`) and OAuth tokens issued for the MCP server work only on `/mcp`; the HTTP API answers them with `401 token_requires_mcp`. For the HTTP API, sign in with `npx separe login` or use a project token.

The **Auth** column of the route tables shows which credentials a route accepts; the **Permission** column what the principal needs. See [Permissions](permissions.md) for the full model.

## Errors

All errors use one envelope:

```json
{ "error": {
  "code": "forbidden",
  "message": "Missing permission: content:publish",
  "details": { "required": "content:publish" },
  "hint": "optional next step"
} }
```

| Status | Meaning |
|---|---|
| 400 | Malformed input (bad JSON, invalid id, parse error) |
| 401 | Not authenticated, or invalid token |
| 403 | Authenticated but missing a permission (`details.required`), wrong CSRF token, CORS origin not allowed |
| 404 | Unknown route, project, dataset, document, revision or asset |
| 409 | Conflict: revision mismatch, reference integrity, breaking schema change, duplicate transaction or document |
| 413 | Upload or transaction too large |
| 415 | Upload is not of the expected media type |
| 422 | Validation failed, invalid schema, unknown type |
| 423 | The project's organization is suspended: writes are refused (`organization_suspended`) |
| 429 | Too many failed logins, rate limits, too many open live connections, the organization's monthly API requests used up |
| 500 | Unexpected server error: `internal_error` with `details.errorId` (the server log has the details) |
| 502 | URL import failed upstream |

The complete list is in [Error codes](http-api/error-codes.md#error-codes).

Every response, errors included, carries an `X-Request-Id` header. Send your own (1–128 characters of letters, digits, `.`, `_`, `:` and `-`) to correlate with a proxy or client log; otherwise the server makes one. With [analytics](http-api/activity-and-analytics.md#analytics) on, the request log stores it (`requestId`, filter `requestId=`).

**Request tags and clients.** Any API request may carry a tag, and name its client:

```text
?tag=website.blog.post
X-Separe-Tag: website.blog.post
X-Separe-Client: <name>/<version>
```

- A tag follows Sanity's rule: 1 to 75 letters, digits, `.`, `_` and `-`. Anything else is `400 invalid_tag` with a hint.
- Analytics records the tag and the client, with the origin and the source of the request. So traffic can be filtered by page, screen or tool ([Where requests come from](../self-hosting/analytics.md#where-requests-come-from)).

## Rate limits

A request over a limit gets `429` with `Retry-After`. The limits:

- **Tokens and agent connections**: requests per minute, set on each token (`rateLimit`). Agent tokens from the Connect dialog and OAuth connections get 120 per minute ([Rate limits](../guides/ai-agents.md#rate-limits)). Each token of a custom MCP server gets the server's `perMinute`, 60 by default. Over it: `429 rate_limited`.
- **Failed logins** per client and email, per email and per network, and **embed and geocode lookups**: `429 rate_limited`.
- **Anonymous queries**: each network has a budget of evaluation time for uncached queries ([Querying](http-api/querying.md#querying)). Over it: `429 query_rate_limited`.
- **Live connections**: open [live content](http-api/querying.md#live-content) streams and waiting `wait_for_changes` calls per token, user, client IP and instance. Over it: `429 too_many_connections`.
- **Firewall rules** of the project or the instance ([Firewall](http-api/operations.md#firewall)): `429 firewall_rate_limited` with `X-RateLimit-Limit` and `X-RateLimit-Remaining`.
- **The organization's monthly API requests** (`apiRequestsPerMonth`): `429 quota_exceeded` on project routes and MCP project tools until the month ends.

Every code is in [Error codes](http-api/error-codes.md).
