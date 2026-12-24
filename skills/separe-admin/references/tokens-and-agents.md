# Tokens and other agents

API tokens for websites and agents, agent policies (which tools wait for a person), approvals and the MCP connection. The token tools are in the toolset `admin`. Guides: [AI agents](../../../docs/guides/ai-agents.md#agent-policies), [Connect an agent](../../../docs/getting-started/connect-an-agent.md), [Permissions: API tokens](../../../docs/reference/permissions.md#api-tokens).

## Who am I

`whoami` shows the identity behind your own connection: the user or token, how it authenticated (`oauth`, `personal_token`, `project_token`, `organization_token`, `instance_token`, `local`) and with which client, the organization it is limited to, and per project your role, permissions and datasets, plus your policy. Call it first when a tool answers `forbidden`, a project is missing, or the user asks which account is connected, and report the name, email and auth method so the user can check the identity. `seeAs` lists the user's Studio sessions that are [seeing Separe as another user](people-and-roles.md#see-as-another-user-people-only) right now.

## Pick the role

| Role | For |
|---|---|
| `viewer` | Read: a website, a preview, a read-only agent |
| `contributor` | Drafts and assets, never publishes: the usual agent token |
| `editor` | Also publishes |
| `developer` | Also the schema and the optional modules; no members or tokens |
| `admin` | Everything; only with a policy that asks before sensitive groups |

A custom `permissions` list instead of a role is for special tokens only, for example `["content:create"]` with `types: { write: ["contact"] }` for a form intake token. For a read-only agent use the `viewer` role, not a policy. Recipes per agent kind: [Permission recipes](../../../docs/guides/ai-agents.md#permission-recipes); token shapes: [Recommended token shapes](../../../docs/reference/permissions.md#recommended-token-shapes).

## Create, change, revoke

API tokens of every kind are [Studio only](../../../docs/reference/permissions.md#agent-boundaries): agents never create, change or revoke one. `list_tokens` reads them. When the user needs a token:

1. Tell them the shape to pick: `label`, `role`, `datasets`, `types: { read, write }` (the type scope; `read` defaults to `["*"]`, every type without private content; name the [private types](../../../docs/guides/access-control/private-content.md#private-types) it may read, such as form submissions (they also need the permission `content:private-fields`) or an internal handbook, and types whose [private documents](../../../docs/guides/access-control/private-content.md#private-documents) it may read; none by default, never for a website's token), `writeScope` when it may change only some documents, fields or languages (`{ filter, fields, locales }`; [write scope](../../../docs/reference/permissions.md#write-scope)), the rate limit and the policy.
2. Give them the Studio link: Settings › API › Tokens (`details.url` of a `403 studio_only` answer, from `call_api` `POST /v1/projects/<project>/tokens`).
3. The person copies the secret into the place it belongs (an env var such as `SEPARE_READ_TOKEN`, a CI secret). Never ask for it in chat.

Changing a token's limits, types, policy or linked custom agent, and revoking it, are the same: the person does it in Settings › API. A token linked to a custom agent acts as it: the agent's role, tools (also through `call_tool`), approvals and kill switches apply, and its `call_api` writes only routes in the policy groups of the agent's toolsets (`403 route_not_in_toolsets` names the toolset to add) ([Tokens that act as an agent](../../../docs/guides/custom-agents.md#tokens-that-act-as-an-agent)).

## Agent policies

A policy only lists the tools that wait for a person: `{ "requireApproval": ["content.publish"] }`, or `["writes"]` for every change, or `["writes:admin"]` for the changes of one group while its reads run. `call_api` `GET /v1/projects/<project>/agent/tools` returns the group names and the presets (Ask before publishing, Ask before admin changes, Ask before every change). A `call_api` call counts in the group of the route it calls. A token with a policy writes over MCP only: its HTTP API writes get `403 agent_policy_requires_mcp` (reads still work).

"Why can this token not publish?": `list_tokens` shows each token's `role` and `origin` (the person or agent credential that created it; `null` = unknown); `list_tokens` with `id` shows one token: the role, the origin and which tools wait for approval.

## Approvals

`approval_required` (or `status: "approval_required"`) means the call was queued for a person (Studio: Inbox › All tasks › Requests). It did not run. Do not retry and do not look for another route to the same result. Follow it with `list_tasks` (`kind: ["tool_call"]`); withdraw your own request with `decide_task` and `decision: "cancel"`. Approving requests is for people. Guide: [Approvals](../../../docs/guides/ai-agents.md#approvals).

Some calls always wait for a person, whatever your policy ([Always approval](../../../docs/reference/permissions.md#always-approval)): turning modules and plugins on or off, installing plugins, plugin settings without secrets (`update_plugin_settings`, `seo_card_types`, `seo_card_template`, `seo_card_font`, `seo_configure`, `seo_llms_txt_update`), webhooks and CORS origins (`update_settings { section: "cors" }`), `promote_dataset`, `import_project_settings` and copying a project to another server. A dry run runs at once; the real call waits in the Inbox. Over the HTTP API, a token's call of such a route answers `202` with the held request.

A Studio-only change answers `403 studio_only`. It did not run, and no role, policy or approval lets an agent through. Tell the user what you wanted to change and why, and give them `details.url`, the Studio screen.

A held call outside projects (`create_project`, `create_organization`, modules, plugins, backups) answers with `approval.scope` `organization` or `instance` and an `approval.url`. It waits in the Inbox (Needs you) of the organization's administrators, or of the instance admins, and they get an email. Tell the user where (`approval.url`). Follow it with `list_tasks { id: "call:<approval id>" }` (the result is in `details.result` once approved; `failed` has `result.error`; `approval` says how many approvals a rule still asks for); withdraw it with `decide_task { id, decision: "cancel" }`. `approve` and `reject` answer `403 human_required`. `400 approval_unavailable` means too few people could approve it (no active administrator, or an approval rule asks for more people than there are): tell the user, do not retry. `400 organization_required`: pass `organizationId`. Guide: [Approvals outside projects](../../../docs/guides/approvals.md#approvals-outside-projects).

## People-only credentials

Personal agent tokens, organization tokens, OAuth consent and owner grants are created by people, not agents:

- **Personal agent tokens** act as a person across their projects, in all their organizations or the chosen ones (`--organizations <id>,<id>`); datasets can differ per project. On the CMS host: `npx separe-server tokens create --personal --email <user>` with `--datasets <projectId>=staging`. Most people connect with OAuth instead (`npx separe agents`); tokens are for clients without OAuth.
- **Limit on changes.** The user can limit what a personal agent token or a connected app changes, on top of their own role (Account › Connections): some documents, fields or languages. On the CMS host, `tokens create` takes `--write-locales de`, `--write-fields excerpt,seo` and `--write-filter '<condition>'` with `--project` or `--personal`. `identity()` in the filter works only where a person is behind the credential ([Limits on changes](../../../docs/guides/ai-agents.md#limits-on-changes)).
- **Organization tokens**: a person creates them in the organization's settings; for an agent that creates and runs projects for a whole organization ([organizations](organizations.md)).
- **OAuth** (the main path for people): `npx separe agents`, claude.ai, Claude Desktop and clients with MCP OAuth connect with only the MCP URL, and the user approves on the consent screen: all their projects in every organization, or chosen organizations and projects (under Where › Change); the "Drafts, reviewed by a person" preset (read and drafts) is chosen by default, publishing is "Drafts and publishing", schema changes and admin are under Custom. One connection per server: connecting the same app again (a step-up after `403 insufficient_scope`, or a reconnect) replaces the earlier connection, and the consent screen starts from its choices. The user manages it under Account › Connections; organization administrators see it under Organization settings › API.
- **Project tokens** are for robots: CI, builds, servers and shared bots that must not depend on a person.

## Instance tokens

An [instance token](../../../docs/guides/access-control/tokens.md#instance-tokens) (`tsi_…`) is a service credential for the whole server, without a person. Only the instance admin manages them, in the Studio: Server admin › Security › API, or `separe-server tokens create --instance` on the server. An instance-scope agent credential lists them with `list_tokens { scope: "instance" }`; creating and revoking them is Studio only.

- **Scope `read`**: reads the content of every project in reach, drafts included; private content only of the types named in `types.read`. For a search indexer or a report across every site.
- **Scope `ops`**: health checks, metrics, analytics summaries, database statistics (no rows), backup status and updates; no content. For monitoring.
- `expiresInDays` is required (1 to 365). Narrow it with `organizations` and `allowedIps`. Neither scope ever writes.
- When the user needs one, tell them the scope and expiry to pick and where to create it; prefer a project token (one project) or an organization token (one organization) when that is enough.
- Revoked and expired tokens are deleted 90 days later. `lastUsedIp` is stored as the activity IP setting says (truncated by default).
- On the server: `npx separe-server tokens create --instance --scope ops --expires-days 90`; `tokens list --instance`; `tokens revoke --instance <id>`.
- An `ops` connection loads its tools with `?toolsets=core,instance`.

## Connecting another agent

- Claude Code with a token: `claude mcp add --transport http separe <url>/mcp --header "Authorization: Bearer <secret>"`. With OAuth, leave out the header and authenticate in the client.
- In a repository, the `separe` CLI writes the MCP entry for the user's coding agents, with OAuth and without touching other servers: `npx separe agents mcp --scope project --dry-run`, then without `--dry-run`. It writes only for the agents the repository uses (their file is there, or their program is installed); `--client all` writes every agent's file. With `--scope project` the URL gets the repository's project as the default (`?project=<projectId>` from `separe.config.*`, or `--project <id>`): project tools then act there without a `project` argument. `npx separe login` stores the user's own credential for the CLI.
- A personal agent token (`tsu_…`) works only on `/mcp`; on the HTTP API it gets `401 token_requires_mcp`. For HTTP, the user signs in with `npx separe login` or uses a project token.
- A connection that reaches several projects without a default needs `project` on every project tool (`project_required` otherwise). Never change a project the user did not ask about.
- Add `?toolsets=core,<toolset>` to the URL when the agent needs more tools listed ([Toolsets](../../../docs/reference/mcp-tools.md#toolsets)).
- On the CMS host, `npx separe-server tokens create --project <id>` creates a draft-only agent token and prints the connect command. With `--json` it prints `{ token: { id, secret, … }, mcp: { url, claudeCode } }`: read the secret from there, never from the text.

Rate limits and type scopes: [AI agents: rate limits](../../../docs/guides/ai-agents.md#rate-limits-and-type-scopes). Agent activity: `list_activity { filters: { via: "mcp" } }` lists agents' calls (one event per write call, with the tool and the documents), `filters: { action: "agent.*" }` AI actions and review decisions.
