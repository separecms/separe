---
updated: 2026-12-31
---

# Access control: tokens and CORS

Give websites, scripts and agents access with API tokens, run server-wide jobs with instance tokens, and allow browser origins with CORS.

The concepts, the built-in roles and organization roles are on [Access control](../access-control.md).

**On this page**

- [Tokens](#tokens)
- [Instance tokens](#instance-tokens)
- [CORS](#cors)

## Tokens

To create a token:

1. Open **Settings › API › Tokens › New token**.
2. Enter a name and pick a role.
3. Optional: open **Advanced** for a custom permission list instead of the role, the private types the token may read, and the datasets it is limited to.
4. Copy the secret (`tsk_…`). It is shown once.

A token can never do more than the person who creates it. To revoke a token, delete it under **Settings › API › Tokens**. It stops working at once.

### Which token for which job

- **A website reading published content of a public dataset**: no token needed.
- **A website with draft mode, previews or a private dataset**: `viewer`. Keep it in a server-side variable (`SEPARE_READ_TOKEN`), never in the browser bundle.
- **Schema deploys** (`npx separe schema deploy`, CI): `developer`. Keep it in `SEPARE_TOKEN` (or the `api.tokenEnv` of `separe.config.ts`) and in CI secrets.
- **A chat on the website, or an AI that may see only a part of the content**: a token of a [custom MCP server](../mcp-servers.md) (`tsm_…`). It opens that server and nothing else.
- **An AI agent that drafts**: `contributor`, the default of **Connect an agent**. It lives in the MCP client's config ([Connect an agent](../../getting-started/connect-an-agent.md)).
- **A form on the website**: the write-only form submissions token (`content:create` for the form types). Keep it in a server-side variable of the site ([Forms](../forms.md)).
- **Import scripts and bots**: `contributor` or `editor`, in the script's environment.
- **One organization's agents** (create projects, work in all of them): an [organization token](../organizations.md#organization-tokens).
- **A search indexer, an export or a report across every project**: an [instance token](#instance-tokens) with the scope `read`.
- **Monitoring the server** (health, metrics, database size, backups, updates): an [instance token](#instance-tokens) with the scope `ops`, or `SEPARE_METRICS_TOKEN` for metrics alone.

### Token rules

- **Where tokens live.** Keep tokens on the server. In Next.js use a variable without `NEXT_PUBLIC_`. In other frameworks use a server-only variable. Anyone can copy a token that reaches the browser. Server-side requests send no `Origin` and need no CORS entry.
- **Datasets.** **Advanced › Restrict to datasets** limits a token to some datasets (`datasets` over the API). `admin` cannot be limited, because it is project-wide.
- **Document types.** A token's [type scope](members.md#type-scopes) (`types`, under **Advanced › Document types** or **Settings › API › Connections › Agent permissions**) limits the document types it reads and writes. It works like a custom role's.
- **Limit on changes.** A token can be limited to some documents, fields and languages (`writeScope`, under **Advanced › Limit on changes** or **Settings › API › Connections › Agent permissions**). It works like [a custom role's](members.md#limit-a-role-to-some-documents-fields-or-languages) and hides nothing. **Only own documents** is not offered for a project token, because it belongs to nobody.
- **Rate limits and approvals** for agent tokens: [Agent policies, AI actions and Tasks](../ai-agents.md#rate-limits-and-type-scopes).
- **Personal agent tokens** (`tsu_…`, **Account › Connections**) act as you in all or some of your projects. They only work on `/mcp` ([One agent for all your projects](../ai-agents.md#one-agent-for-all-your-projects)). They can have [a limit of their own](../ai-agents.md#limits-on-changes).

### Tokens over the API, MCP and CLI

- **HTTP:** `POST /v1/projects/:pid/tokens`, in a Studio session, takes `role` or `permissions` (not both), plus `datasets`, `types` and `writeScope` ([HTTP API: tokens](../../reference/http-api/projects.md#tokens)).
- **MCP:** agents list tokens with `list_tokens`. Creating, changing and revoking tokens is Studio only: agents get `403 studio_only` ([Agent boundaries](../../reference/permissions.md#agent-boundaries)).
- **CLI:** on the server, run:

  ```bash
  npx separe-server tokens create --project <id>
  npx separe-server tokens create --project <id> --role editor --write-locales de
  ```

  The flags of a limit: [CLI: tokens](../../reference/cli/server.md#tokens).

### Organization tokens and account connections

Three kinds of credential reach more than one project. For the whole server without a person, see [Instance tokens](#instance-tokens).

- **Organization token** (`tsg_…`, role `administrator` or `developer`)
  - Created by an organization administrator, in person (`POST /v1/organizations/:oid/tokens`).
  - Reaches every project of its organization (as `admin`, or with the project `developer` role) and the organization's routes. It creates projects. It works on the HTTP API and `/mcp`, and reaches nothing in other organizations.
- **OAuth grant over several projects** (an account connection)
  - Created by the person, on the consent screen (`npx separe agents mcp`, connectors).
  - Reaches all of the person's projects in every organization (now and later), or the chosen organizations and projects. It acts as the person, never with more than their role.
- **Personal agent token** (`tsu_…`)
  - Created by the person, under **Account › Connections**, for clients without OAuth. Same reach as an OAuth grant; on `/mcp` only.

Each organization keeps control of its part: its administrators revoke a connection there, or turn off personal agent access (`403 personal_agent_access_disabled`). A part limited to some projects also limits the organization's data: its reads show those projects only, and organization-wide settings and changes answer `403 limited_to_projects` ([Organizations](../organizations.md#a-connection-limited-to-some-projects)). An instance admin's account connection to all projects keeps the instance scope: every project and the instance tools.

An organization token waits for approval only when a person gives it an agent policy. Then its MCP calls wait in All tasks, and it writes over MCP only ([Require approval on organization tokens](../organizations.md#require-approval-on-organization-tokens)). See [Organizations: organization tokens](../organizations.md#organization-tokens).

### Project tokens a token created

An organization token, a personal agent token or a connected app can leave project tokens behind. When an agent enables an automation, for example, Separe creates a project token that the automation runs as. Such a token keeps working when its creator is revoked.

So **Revoke** in **Organization settings › API**, and **Revoke** and **Disconnect** in **Account › Connections** and a project's **Settings › API › Connections**, name the project tokens that came from the token or the app. Tick **Also revoke these project tokens** to end them too. Without the tick they stay.

- An automation that runs as a revoked token fails (`run_as_missing`) until someone enables it again.
- Only tokens of projects where you are an admin are named and revoked. For the others you see how many there are: ask an admin of those projects.
- The credential of an AI agent is not in the list. It goes with its agent.
- Each revoked project token is a `token.deleted` entry in the activity log of its project. `details.revokedWith` names the token or the app it was revoked with.

Over the API, in a Studio session:

```http
DELETE /v1/organizations/:oid/tokens/:id?dryRun=true
DELETE /v1/organizations/:oid/tokens/:id?derived=true
```

The first changes nothing and lists them. The second revokes them with the token. The other addresses that take the same parameters:

- `/v1/auth/agent-tokens/:id`: a personal agent token.
- `/v1/auth/agent-grants/:id`: an app connected to your account.
- `/v1/projects/:pid/oauth/grants/:id`: an app connected to one project.
- `/v1/organizations/:oid/agent-connections/:id`: a person's connection, in this organization. Only project tokens of the organization are named and revoked.

## Instance tokens

An instance token is a service credential for the whole server, without a person. Use it when one project or one organization is not enough: a search indexer for every site, a reporting job, a monitoring service. It never writes.

Two scopes exist:

- **`read`**: reads the content of every project in its reach. It acts as a project read token in each: published documents and drafts, every dataset (private datasets too), queries, live events and the MCP read tools. Private types and private documents stay hidden unless you grant them.
- **`ops`**: reads the server's operations and no content. That is health checks (`separe doctor`), metrics, analytics summaries, database statistics without rows, backup status and lists, the update check and the modules.

An `ops` token also sees no personal data:

- **Analytics summaries:** no emails, user ids or names of people. A query's callers are counted by kind only, its recent runs and logged parameter values are left out, and agents that act for a person have no label. The `actor` facet, grouping and filter answer `403 forbidden`. A search of the query list matches the query text only.
- **Backup history and status:** who ran, verified, restored or turned off a backup (`actor`, `actorName`, `by`, `requestedBy`, `confirmedBy`) is `null`.

Neither scope writes, changes settings, reads secrets, lists users or members, or manages tokens.

### Create an instance token

Only an instance admin creates one, and only a person: in the Studio or on the server's command line. The Studio asks you to confirm it is you first ([step-up confirmation](../../self-hosting/security.md#step-up-confirmation)): a token reaches the whole server.

1. Open **Server admin › Security › API › New token**.
2. Enter a name and pick the scope.
3. Pick when it expires: 30, 90 or 180 days, or one year. The expiry is required; one year is the longest.
4. Optional: limit it to some organizations, grant private types (`read` only), and list the IP addresses it may be used from.
5. Copy the secret (`tsi_…`). It is shown once.

From the server's command line:

```bash
npx separe-server tokens create --instance --scope ops --label "Uptime monitor"
```

Without `--expires-days`, the token expires after 90 days. `--organizations` and `--read-types` limit it. The IP addresses, the rate limit and the description are set in the Studio.

Over HTTP it is `POST /v1/instance/tokens`, from a signed-in session ([HTTP API: instance tokens](../../reference/http-api/projects.md#instance-tokens)).

Agents never create, change or revoke instance tokens (`403 studio_only`). An instance admin's agent may list them with `list_tokens { scope: "instance" }`.

### What limits an instance token

- **Expiry.** Every token expires, after at most 365 days. An expired token gets `401 invalid_token`. Create a new one before it runs out.
- **Organizations.** A token limited to organizations reaches only their projects. Without a limit it reaches every organization, now and later.
- **Private types.** A `read` token reads private types (form submissions) and private documents only when you list their types, or `*` for all. The default is none.
- **IP allowlist.** With addresses or CIDR ranges (`10.0.0.0/8`), a request from anywhere else gets `403 ip_not_allowed`. Behind a reverse proxy, list it in `SEPARE_TRUSTED_PROXIES` so the server sees the client's address.
- **Rate limit.** Requests per minute, like a project token. Without one, the token is not limited. Past it: `429 rate_limited`.
- **Revoking.** **Revoke** in Server admin › Security › API stops the token at once, open live streams included. On the server's command line:

  ```bash
  npx separe-server tokens revoke --instance <id>
  ```

- **Clean-up.** A daily job deletes tokens that were revoked or expired more than 90 days ago (`instance_token.purged` in the activity log). Their earlier activity events stay.

### Use an instance token

Send it as a bearer token, like any other:

```bash
# A `read` token: query one project
curl -H "Authorization: Bearer $SEPARE_INSTANCE_TOKEN" \
  "https://cms.example.com/p/38mtb72w/v1/data/query/production?query=count(*)"

# An `ops` token: the health checks
curl -H "Authorization: Bearer $SEPARE_INSTANCE_TOKEN" \
  "https://cms.example.com/v1/instance/doctor?offline=1"
```

- `GET /v1/projects` lists the projects a `read` token reaches.
- On `/mcp`, a `read` token gets the read tools with a `project` argument. An `ops` token gets `get_instance_status` (health, maintenance, modules, database statistics, updates and file moves) and `get_server_backups` with `?toolsets=core,instance` ([MCP tools: instance tokens](../../reference/mcp-tools/policies.md#instance-tokens)).
- Keep it on a server, never in a browser bundle. It reaches far more than a project token.

### What Server admin › Security › API shows

- Every token with its scope and status: active, expired or revoked.
- When it expires, the organizations and addresses it is limited to, and the private types it reads.
- When it was last used, and from which address. The address is stored as the instance's activity IP setting says: truncated by default (`203.0.113.0`), hashed, in full or not at all ([Activity: privacy](../activity.md#privacy)).
- Revoked and expired tokens until the clean-up deletes them, 90 days later.
- The activity log records every token created and revoked, and refused uses: expired, revoked, or from an address outside the allowlist (`instance_token.denied`, at most once a minute per token and reason).

## CORS

Browsers on other origins can call the project API (`/p/:projectId/...`) only from listed origins. To add one, use **Settings › API › CORS origins**, or run:

```bash
npx separe cors add https://www.example.com
```

What an entry allows:

- **`https://www.example.com`**: Anonymous requests from that origin.
- **`https://www.example.com` with **Allow credentials****: Also requests with a bearer token, and browser MCP clients on that origin.
- **`*`**: Anonymous requests from any origin. Requests with a token are refused.

Rules:

- Session cookies are never used cross-origin.
- Requests from an unlisted origin get `403 cors`.
- Server-side requests (Next.js server components, scripts) send no `Origin` and are not affected. The Studio is same-origin.
- The instance API (`/v1/...`) sends no CORS headers.
- Public form endpoints have their own per-form origin list ([Forms](../forms.md#spam-rate-limits-and-origins)).
