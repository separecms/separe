---
updated: 2026-12-23
---

# MCP: call_api and describe_api

Reaching every HTTP route from an agent: limits, instance, organization and account routes, redaction and policy groups.
How tools are grouped, toolsets, results, errors and paging are on the [MCP tools reference](../mcp-tools.md) page.

**On this page**

- [call_api and describe_api](#call_api-and-describe_api)

## call_api and describe_api

`call_api` runs one HTTP route of the project in-process, as the agent. Permissions, dataset and type scopes, validation, side effects and audit entries are exactly those of a direct HTTP request.

Use it for everything without a dedicated tool: datasets, CORS and webhooks, snapshots and backup schedules, plugins, the activity log and deploys, and for an instance admin the server's plugins, site address and database.

```json
{ "name": "call_api", "arguments": {
  "method": "PATCH",
  "path": "/v1/projects/38mtb72w/datasets/staging",
  "body": { "visibility": "private" },
  "dryRun": true
} }
```

Arguments:

- **`method`**: `GET` (the default), `POST`, `PUT`, `PATCH` or `DELETE`.
- **`path`**: an absolute route path, with no query string. One of:
  - `/v1/projects/<project>/…` (management);
  - `/p/<project>/<version>/…` (content);
  - `/v1/organizations/<organization>/…` (the project's organization);
  - the project's saved views, dashboards and plugin routes ([Organization routes](#organization-routes));
  - with an instance admin's connection of the instance scope, also every `/v1/instance/…` route ([Instance routes](#instance-routes)).
- **`query`**: query parameters as an object.
- **`body`**: the JSON body. Request bodies are documented in the [HTTP API reference](../http-api.md).
- **`dryRun`**: check a write without saving. Only routes that support it. Others fail with `400 dry_run_unsupported`. A read with `dryRun` returns a note and runs nothing.
- **`confirm`**: must be `true` for `DELETE` and for destructive writes. Without it, the call fails with `400 confirmation_required`. The destructive writes:
  - restoring a snapshot, copying the project to another server, and `PUT …/schema` (the whole schema);
  - an import with `conflict=overwrite`, `schema` or `settings`;
  - promoting or copying a dataset, renaming a field, pruning revisions, rewriting asset URLs;
  - rotating a webhook secret, or an automation's hook key or secret;
  - sending a test email and resending an email;
  - deleting submissions, redirects or a page of a tree;
  - archiving the project, and transferring it to another organization;
  - every instance `DELETE`, `PUT` and `PATCH`, and the instance `POST`s that are hard to take back: installing or uninstalling a plugin, database maintenance, a test email or a resend, a restore of a server backup.

### Limits

`call_api` never reaches another project, and reaches the instance routes only for an instance admin's agent credential ([Instance routes](#instance-routes)). Such a path fails with `403 path_not_allowed` or `403 project_not_allowed`, before any approval.

`call_api` is judged by the route it calls ([Agent boundaries](../permissions.md#agent-boundaries)):

- A Studio-only route (members, invitations, roles, tokens, the brand, the chat app and notification channels, the firewall, deleting a dataset, restoring a snapshot, …) answers `403 studio_only` with the Studio link in `details.url`. Give the person the link.
- An approval-tier route (modules, plugins, webhooks, CORS, promoting, settings files, copying to another server) waits for a person in All tasks, whatever the agent policy.

The path is read in one form for the policy, the boundaries and the call: every part is decoded once, so `/data/mutat%65/production` is `/data/mutate/production`. Encode an id or a name once with `encodeURIComponent` (`/folders/Annual%20reports`).

A malformed or ambiguous path fails with `400 invalid_path`:

- a relative path, or one with `?`, `#`, `..`, `//` or a backslash;
- an encoded slash, backslash or dot (`%2F`, `%5C`, `%2E`);
- an escape of an escape (`%256B`), a broken escape (`%zz`) or a control character.

Live streams (Server-Sent Events) are not callable: `call_api` answers at once with `400 stream_not_supported`, and the hint names what to read instead ([Live streams](#live-streams)).

A path no route has answers `404 not_found` with the routes that share a word with it (`details.similar`, at most five) and a hint to list the routes with `describe_api`. Webhooks, for example, are at `/hooks`.

### AI agents: limited to their toolsets

The Studio assistant and custom agents (and tokens [linked to a custom agent](../../guides/custom-agents.md#tokens-that-act-as-an-agent)) get a limited `call_api`:

- **Reads**: every route the credential may read.
- **Writes**: only routes whose [policy group](#policy-groups-of-routes) is one of the groups of their toolsets. Those are the groups of the write tools they are offered (and the groups those writes also count as). A toolset name is never a policy group. A route that also counts as another group (an asset optimisation also counts as `content.publish`) needs every one.
- `describe_api` lists only the routes they can call. Describing another route answers the refusal below.

Any other write is refused with `403 route_not_in_toolsets`, before a hold, an approval or a confirmation:

```json
{ "error": {
  "code": "route_not_in_toolsets",
  "status": 403,
  "message": "DELETE /v1/projects/<project>/automations/<id> writes in the policy group \"automations.manage\", and no tool of the toolsets of this conversation writes there",
  "details": {
    "route": "DELETE /v1/projects/<project>/automations/<id>",
    "group": "automations.manage",
    "groups": ["content.publish", "content.write", "media", "schema"],
    "toolset": "automations"
  },
  "hint": "Load the toolset first, then call it again: load_tools { names: [\"automations\"] } (it loads when the person may use its tools; otherwise tell them to make the change in the Studio). Reads need no toolset."
} }
```

`details.toolset` is the toolset named like the group when it writes there (`content.write` → `content`), else the one with the most write tools in that group; it is missing when no toolset writes there. For a custom agent the hint names its settings instead: a project admin adds that toolset in the Studio, in Settings › AI › Agents.

The agent runtime judges each call by its route ([Custom agents: The HTTP API for agents](../../guides/custom-agents.md#the-http-api-for-agents)):

- the route's policy group for the ask-first list;
- `DELETE` and the writes that need `confirm` for the fixed floor;
- an answer that is not the team's own configuration or content taints the run;
- a write to a route not known to stay inside Separe counts as sending data out.

An MCP connection's own `call_api` has no such limit: its token's permissions and policy decide.

### Instance routes

An instance admin's personal agent token or OAuth connection, with `admin` and the instance scope (`whoami` shows `scope: "instance"`), also reaches the `/v1/instance/…` routes ([HTTP API: Operations](../http-api/operations.md)): users (to read), plugins, the site address and project hosts, the database and its maintenance, file moves, backups and modules.

```json
{ "name": "call_api", "arguments": { "path": "/v1/instance/users", "query": { "q": "olga" } } }
```

Rules:

- They run as the credential's person, with the route's own checks and audit, exactly as from the Studio. A change that needs a person's step-up confirmation stays with people (`403 step_up_people_only`), and so does deciding an approval (`403 human_required`).
- The Studio-only areas answer `403 studio_only` with the Studio link in `details.url`: users and invitations, instance tokens, sign-in methods, sessions and two-factor, the AI providers, the email transport, notification channels, backup targets, restoring and deleting server backups, updating the server, the firewall and security traffic ([Agent boundaries](../permissions.md#agent-boundaries)). Modules and plugin installs always wait for a person's approval.
- `DELETE`, `PUT`, `PATCH` and the destructive `POST`s need `confirm: true` (see `confirm` above); an invitation or a file move retry does not. The routes with a dry run take `dryRun: true` (`describe_api` marks them).
- They count in the policy group `instance` (plugin writes also count as `plugins.config`). A call the policy holds waits for an instance admin, at the instance ([Approvals outside projects](../../guides/approvals.md#approvals-outside-projects)); follow it with `list_tasks` and its id.
- Organization tokens, project tokens, other people's credentials and credentials limited to some projects or an organization get `403 path_not_allowed`, before any approval.
- Invite links are never returned.
- `describe_api { filter: "/v1/instance" }` lists the routes for these credentials only.

### Without a project

A credential that reaches no project yet (an instance admin's agent before the first project, an organization token of an empty organization) gets `call_api` for the instance and organization routes it may reach. A call without `project` whose path is outside projects runs there too. A path of a project needs `project` (`400 project_required`). Without a project there is no `describe_api`: the routes are in `read_docs { path: "reference/http-api/operations.md" }` and `reference/http-api/organizations.md`.

### Organization routes

`call_api` also reaches the routes of the project that live outside `/v1/projects/<project>`:

- **Saved views**: `/v1/views/<kind>` with `query: { scope: "project:<project>" }`. Policy group by kind: `admin.audit` for activity, `analytics` for analytics, else `content.read` and `content.write`.
- **Dashboards**: `/v1/dashboards/project/<project>/…`. Policy group `dashboards`; the writes of the dashboard's definition (`PUT` and `DELETE …/definition`) are in group `settings`.
- **Plugin routes**: `/plugins/<plugin>/<project>/…`. Policy group `plugins.tools`; writes also count as `content.write`.

Another project in those paths is `403 project_not_allowed`.

`call_api` also reaches `/v1/organizations/<organization>/…` for the organization of the project it runs in. That covers members, invitations, projects, organization tokens, usage, modules, email and activity ([HTTP API: organizations](../http-api/organizations.md#organizations)).

- `PATCH` and `DELETE /v1/organizations/<organization>/email` need `confirm: true`, and so does `POST /v1/projects/<project>/transfer`.
- These calls run as the credential's person (its organization scope included), or as the organization token. So the organization role decides.
- Another organization's path answers `403 path_not_allowed`. Project tokens cannot use them either (`403 path_not_allowed`).
- `describe_api { filter: "organizations" }` lists them, with the organization id filled in.

### Account routes

`call_api` also reaches the person's email notifications, which have no tool of their own: `GET` and `PATCH /v1/auth/notifications` ([Your own email notifications](automations-and-analytics.md#email)). Only for a credential that acts for a person; a change needs a write permission. Policy group `settings`.

### Live streams

`call_api` returns one response, so it does not call the routes that stream Server-Sent Events. It answers at once with `400 stream_not_supported`, `details.route`, and a hint:

- `GET /p/<project>/<version>/data/live/<dataset>`: `wait_for_changes`;
- `GET …/activity/live` (project, organization, instance): `list_activity`;
- `GET …/analytics/live` (project, instance): `get_analytics_overview` or the analytics overview route;
- `GET /v1/projects/<project>/ai/runs/<id>/events`: `list_ai_runs { id }`;
- `POST /p/<project>/<version>/ai/assistant/<dataset>`: the Studio assistant's chat; ask it with `ask_assistant`, or call the tools directly.

`describe_api` lists them with `stream: true` and `callable: false`.

### Redaction

- Agents never get invite links. Responses of `/members`, `/invitations` and `/users` carry a `note` instead, and a person copies the link in the Studio.
- A webhook's signing secret is shown once to whoever creates or rotates it, an agent as a person in the Studio: the answer's top-level `secret`, for the agent to hand to the receiver. Webhook objects never carry it: they say `secretSet` and list the custom headers by name only. A secret or header value in any other webhook answer comes back as `"[set]"` or `"[redacted]"`.

### Policy groups of routes

The agent policy judges each call by the policy group of its route. So a `requireApproval` entry applies to `call_api` like to the named tools. With `requireApproval: ["admin.members"]`, a `POST` to `/members` through `call_api` waits for a person too.

| Route (after `/v1/projects/<project>` or `/p/<project>/<version>`) | Policy group |
|---|---|
| `/transfer` | `organizations` |
| `/v1/instance/…` (the whole path) | `instance`, `instance.firewall` for `/v1/instance/firewall…`; plugin writes also `plugins.config` (reads: `GET` and the checks) |
| `/v1/organizations/<organization>/…` (the whole path) | `organizations` (reads: `GET`) |
| `/tokens` | `admin.tokens` |
| `/discussions/categories` | `content.read` (GET), `admin.discussions` |
| `/discussions/posts/<id>` | `content.read` (GET), `admin.discussions` (DELETE: it can remove another person's post), `content.write` |
| `/discussions/<id>` | `content.read` (GET), `admin.discussions` (PATCH: it can pin, lock or move it), `content.write` |
| `/discussions` | `content.read` (GET), `content.write` |
| `/members`, `/invitations`, `/roles` | `admin.members` |
| `/cors`, `/hooks`, `/notification-…`, `/chat-connections` | `admin.integrations` |
| `/activity` | `admin.audit` |
| `/datasets/<name>/promote`, `/copy-to-server` | `ops.copy` |
| `/datasets` | `content.read` (GET), `admin.datasets` |
| `/firewall` | `admin.firewall` |
| `/snapshots`, `/backup…`, `/history/prune` | `ops.backups` |
| `/import/<dataset>` (content routes) | `content.write`; `content.publish` with `as=published` or `archive`; `schema` and `settings` with those options |
| `/analytics` | `analytics` |
| `/automations`, `/automation…` | `automations.read` (GET), `automations.write` |
| `/email` | `email.read` (GET), `email.manage` |
| `/schema/owner` | `content.read` (GET), `admin.schema` |
| `/schema`, `/migrate`, `/forms` | `content.read` (GET), `schema` |
| `/structure` | `structure` |
| `/plugins` | `plugins.config` |
| `/submissions` | `forms` |
| `/taxonomies`, `/terms` | `content.read` (GET), `content.write` |
| `/tasks`, `/reviews`, `/agent/reviews` | `content.read` (GET), `reviews` |
| `/files` (Other files; `POST /files/zip` reads) | `media.files` |
| `/assets`, `/media` | `content.read` (GET), `media` |
| `/schedules`, `/releases` | `content.read` (GET), `content.publish` |
| `/redirects`, `/i18n/dictionary` | `content.read` (GET), `content.publish` |
| `/data/query`, `/data/doc`, `/data/info`, `/data/issues`, `/data/history`, `/data/validate`, `/data/translations`, `/data/live` | `content.read` |
| `/data/mutate`, `/data/actions` | `content.write` or `content.publish` |
| `/data/bulk` | `content.write`, or `content.publish` for `publish`, `unpublish` and `trash` |
| `/trash` | `content.read` (GET), `content.publish` |
| `/items/import` | `content.write`, or `content.publish` with `as=published` |
| the project itself, `/sites`, `/i18n`, `/redirect-settings`, `/routes/rebuild`, `/translation/settings`, `/onboarding`, `/archive` | `content.read` (GET), `settings` |
| `/translation` | `content.read` (GET), `content.write`; `content.publish` for `POST /translation/review` with `decision: "publish"` |
| anything else | `content.read` (GET), `settings` |

- `/data/mutate`, `/data/actions` and the `mutate` and `run_document_actions` tools count as `content.publish` when the call changes what is published:
  - an action that publishes, unpublishes or deletes, and every release action;
  - a mutation that deletes, that creates or replaces a document whose `_id` does not start with `drafts.`, or that patches such a document or patches by `query`.
  - Draft-only transactions stay `content.write`.
- `GET` requests, queries and validation count as reads: `POST /data/query`, `/data/validate`, `/schema/typescript/queries` and `/firewall/test`.

### describe_api

`describe_api` describes the routes `call_api` reaches, with the project id filled into the paths: the project's, its organization's, its saved views (with the `query` they need), dashboards and plugin routes, and for an instance admin's agent credential the instance routes.

- Without arguments: `{ routes, groups: { <policy group>: <count> }, hint }`.
- `filter`: the routes whose path or group contains it, `{ routes: [{ method, path, group, readOnly, dryRun, query?, stream?, callable? }], hint }`. Live streams have `stream: true` and `callable: false`.
- `route: "<METHOD> <path>"` (a concrete path or the pattern with `:params`): one route with `group`, `readOnly`, `dryRun` (the route takes `dryRun: true`), `confirm` (`call_api` needs `confirm: true`), `about` (what it does), the request `body`, `query` and an `example` where they are known, `requiredQuery` (a saved view's scope), and `docs` (the section of the HTTP API reference that documents it, for `read_docs`). A plugin route's `docs` names the plugin (`list_plugin_catalog { name }`). A live stream comes back with `callable: false` and what to read instead. An unknown route answers `404 not_found` with similar routes.

A route that takes a dry run says so where it is registered (`dryRun`, `src/server/route-facts.ts`); it is not guessed. The project's agent guide (`llms.txt`: content model, GROQ-lite cheat sheet and write rules) is `call_api GET /p/<project>/v1/llms.txt` or the resource `separe://<project>/llms.txt`.

Find routes by a word:

```json
{ "name": "describe_api", "arguments": { "filter": "members" } }
```

Describe one route:

```json
{ "name": "describe_api", "arguments": { "route": "POST /v1/projects/<project>/cors" } }
```
