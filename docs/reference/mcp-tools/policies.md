---
updated: 2026-12-24
---

# MCP: credentials, projects and policies

Which credential reaches which projects, agent policies, approvals, dry runs, audit, and the coverage matrix of every capability.
How tools are grouped, toolsets, results, errors and paging are on the [MCP tools reference](../mcp-tools.md) page.

**On this page**

- [Credentials, projects and policies](#credentials-projects-and-policies)
- [Coverage matrix](#coverage-matrix)

## Credentials, projects and policies

### Credentials

| Credential | Secret | Projects | Created in |
|---|---|---|---|
| Project API token | `tsk_…` | one | Settings › API (people only) |
| OAuth grant, one project | `tso_…` (1 h) | one | the consent screen |
| OAuth grant, several or all projects | `tso_…` (1 h) | several or all of the user's, in any of their organizations | the consent screen ("All my projects") |
| Personal agent token | `tsu_…` | all of the user's, or chosen organizations and projects | Account › Connections (people only) |
| Organization token | `tsg_…` | every project of its organization | `POST /v1/organizations/:oid/tokens` (organization administrators, people only) |
| Instance token | `tsi_…` | `read`: every project in its reach; `ops`: none | Server admin › Security › API (instance admins, people only) |

What each credential acts as:

- **Project API token**: the token, with its permissions, datasets, types and policy.
- **OAuth grant, one project**: the token behind the grant ∩ the approving user's current access.
- **OAuth grant, several or all projects**: the user ∩ the grant's permissions, datasets and policy.
- **Personal agent token**: the user ∩ the token's permissions, projects, datasets, types and policy.
- **Organization token**: the token's role in each project, `admin` (for `administrator`) or `developer`, and its policy when a person gave it one.
- **Instance token**: scope `read` is a read token (`content:read`, private types as granted) in each project of its reach; scope `ops` acts in no project. It has no agent policy (its tools are read-only).

### Organization scope

- One personal agent token or OAuth grant spans organizations: every organization of its person, or the chosen ones ([Organizations: connections](../../guides/organizations.md#connections)). Its projects, `list_organizations` and the organization tools stay inside the organizations it reaches; ones that revoked it or turned off personal agent access are out of reach.
- An instance admin's credential to all projects has the instance scope: every project, the instance tools and `create_organization`.
- `list_organizations` adds `unavailable: [{ id, name, reason }]` for organizations that revoked the connection (`agent_access_revoked`) or turned off personal agent access (`personal_agent_access_disabled`). A project tool in such an organization answers that code with a hint.
- A connection limited to some projects of an organization sees only those projects in its organization reads: `get_organization` (counts, usage, `overview`), the members, the roles and `list_activity { scope: "organization" }`. Organization-wide settings and changes answer `403 limited_to_projects` ([Organizations: a connection limited to some projects](../../guides/organizations.md#a-connection-limited-to-some-projects)).
- An instance-wide connection that is limited to some projects of any organization does not act at the server: the instance tools and `call_api` on `/v1/instance/…` answer `403 path_not_allowed` or `403 forbidden`.
- A connection with a dataset or type scope in a project reads that project by its scope in organization reads too: the `overview` counts and lists what the connection reads there, and `list_activity { scope: "organization" }` leaves that project's events out. Read them with `list_activity` in the project.
- `whoami` lists every organization of the connection with its `status` (`active`, `revoked`, `disabled`), the projects it is limited to there (or `all`) and its permission cap (or `role`), plus `scope` (`all`, `organizations`, `instance`) and `defaultProject`.
- Organization tokens work on `/mcp` and the HTTP API. Their calls wait for approval only when a person gave the token an agent policy ([Organizations: require approval](../../guides/organizations.md#require-approval-on-organization-tokens)).

### Instance tokens

Service credentials for the whole server ([Access control: instance tokens](../../guides/access-control/tokens.md#instance-tokens)). `whoami` reports `auth.method: "instance_token"`.

- **Scope `read`**: the read tools (`query`, `get_document`, `get_schema`, `get_history`, `list_assets`, …) in every project of its reach, with a `project` argument. `list_projects` lists them. No tool that writes, publishes, changes settings or manages members and tokens.
- **Scope `ops`**: `get_instance_status` (the parts their routes allow: health, maintenance, modules, database, updates, file_moves) and the backup read `get_server_backups`. No project tools. Load them with `?toolsets=core,instance`.
- An `ops` token sees no personal data: the analytics tools leave out people (callers, recent runs, the `actor` dimension), and the backup tools leave out who ran a backup ([HTTP API: analytics](../http-api/activity-and-analytics.md#analytics)).
- An expired or revoked token gets `401` on `/mcp` at once.

Connect an `ops` token:

```bash
claude mcp add --transport http separe-ops \
  "https://cms.example.com/mcp?toolsets=core,instance" \
  --header "Authorization: Bearer tsi_…"
```

### User-level credentials

- `tso_` and `tsu_` secrets are only accepted on `/mcp` (and `tso_` grants of `separe login` on the project routes of the HTTP API).
- A personal agent token's dataset scope is either one list for every project, or a list per project (`projectDatasets`). Projects without their own list use the general one. `list_projects` and `get_project_context` show the datasets that apply in each project.
- In every project, a user-level credential gets the user's current role there (custom roles included), intersected with its own scopes.
- A disabled user's credentials stop working.
- Writes are tagged with the credential (and the user), wait in [Tasks](../../guides/ai-agents.md#tasks) like any agent draft, and appear in the activity feed.

### Several projects

With more than one project:

- `tools/list` merges the tools of every project. Enums such as document types become the union.
- Every project tool gets a required `project` argument.
- The instructions hold the first project's content model. `initialize` lists the projects.
- A call without `project` returns `project_required` with the list. A project outside the credential returns `project_not_allowed`.

One-project credentials get no `project` argument.

### A default project

Add `?project=<id>` to the MCP URL, or send the header `X-MCP-Project: <id>`. A coding agent in a website repository gets it from `npx separe agents mcp --scope project` ([Connect an agent](../../getting-started/connect-an-agent.md#2-a-repositorys-default-project)).

- Project tools keep the `project` argument, but it is optional: without it they act in the default project.
- The server instructions, the schema digest and `get_project_context` describe the default project.
- Other projects stay reachable: pass their id as `project`. The agent should change them only when the user asks.
- A default project the credential cannot act in answers HTTP `403` on every request, with a JSON-RPC error whose `data.code` is `project_not_allowed` (or `personal_agent_access_disabled`, `agent_access_revoked`) and a `hint`.
- `whoami` shows it as `defaultProject`; `list_projects` marks it `default: true`.

### Agent policies

What a credential may do at all is its role (or permissions) and its dataset and type scopes. Its agent policy only says which tools **wait for a person's approval**. It is checked before every tool call.

The [agent boundaries](../permissions.md#agent-boundaries) come first, whatever the policy: a Studio-only change answers `403 studio_only`, and an approval-tier call (modules, plugins, webhooks, CORS, promoting, settings files) always waits for a person.

```json
{ "requireApproval": ["admin.datasets", "content.publish"] }
```

| Entry | Covers |
|---|---|
| A tool name (`publish`, `call_api`) | That tool. |
| A group (`content.write`) | The group's tools, and its sub-groups. |
| `writes` | Every tool not annotated `readOnlyHint: true`. |
| `*` | Every tool. |
| `!media.public` | Turns off the question before media becomes public. |

- `admin` is every `admin.*` group, and `plugins` is `plugins.config` and `plugins.tools`.
- `call_api` is judged by the group of the route it calls. So `requireApproval: ["admin.datasets"]` also holds a `call_api` `POST` to `/datasets` for a person.
- Writes that reach published documents are in `content.publish`, whatever tool makes them: `mutate` and `run_document_actions` on published documents, and, for callers that may publish, `move_page` (pages and terms), `sync_page_structure`, `upsert_terms` and the embed refresh (`call_api` `POST /v1/projects/<project>/embeds/refresh`). A caller that cannot publish changes drafts only, and its calls stay in `content.write`.
- The same holds for their routes through `call_api` (`…/tree/:dataset/:type/move` and `/sync-structure`, `…/taxonomies/:dataset/:type/import` and `/move`).
- `call_api` judges these routes like their tools:
  - `…/data/upsert/:dataset` (`upsert_documents`, documents or CSV): `content.publish` with `publish: true`, else `content.write`;
  - `…/data/bulk/:dataset` (`run_bulk_action`): `content.publish` for `publish`, `unpublish` and `trash`, else `content.write`;
  - `…/data/integrity/:dataset/clean` (`clean_up_document_data`): `content.publish` unless `versions` is `drafts` or the caller cannot publish; `…/check` is a read;
  - `…/calendar/:dataset/reschedule` (`reschedule_calendar_entry`): `content.publish` for `schedule:` and `release:` entries;
  - `PATCH …/profiles/:uid` (`update_profile`): `content.write`.
- `update_assets` and `PATCH …/assets/:dataset/:id` through `call_api` are in `media` and also count as `content.publish`, for every caller: asset metadata has no draft and is live at once. A dry run is a read and never waits.
- **`media.public` asks by default.** A call that makes private files public waits for a person, whatever the policy says: `update_assets`, `update_asset_folder`, a delete of a private folder, `upload_asset` with `visibility: "public"` in a project whose new files are private, `create_preview_link` with a private file, `update_preview_link` that extends such a link or turns its downloads on, and their routes through `call_api`. The effect counts, not the arguments. Policies stored before this group existed ask too.
  - `!media.public` in `requireApproval` turns it off, unless another entry covers the call (`media`, `writes`).
  - When several lists apply (a token that acts as an agent, an agent and whoever starts its run), each of them needs the entry.
  - A role without `content:publish` cannot make media public at all.
  - The entries of a policy apply on MCP. The HTTP API does not ask a plain token that has `content:publish` and the grant for private files.
- Plugin tools that may write (a `permission` other than a read permission) are in `plugins.tools` and also count as `content.write`, and as `content.publish` for callers that may publish. See [Plugin tools](plugins.md#plugin-tools).
- A token that carries a policy writes over MCP only. Its HTTP writes get `403 agent_policy_requires_mcp` ([Permissions: agent policies](../permissions.md#agent-policies)).

The groups:

- `context` (never waits), `api`;
- `content.read`, `content.write`, `content.publish`, `media`, `media.public` (making private media public, or sharing it by link), `media.files` (Attachments), `forms`, `schema`, `structure`, `settings`;
- `plugins.config`, `plugins.tools`;
- `admin.schema`, `admin.datasets`, `admin.members`, `admin.tokens`, `admin.integrations`, `admin.audit`, `admin.firewall`;
- `admin.agents`: the project's AI agents (`list_ai_agents`, and `set_ai_agents_paused` with `paused: true`);
- `admin.discussions`: discussion moderation (`update_discussion` with `pinned` or `locked`; categories and other people's posts through `call_api`);
- `ai`, `ai.runs` (agent runs: `list_ai_runs`, `start_ai_run`, `cancel_ai_run`, `update_ai_run`, `revert_ai_run`; covered by `ai`) and `evals` (eval cases of custom agents and their runs);
- `delegation`: `delegate_to_agent`, a tool of custom agents' runs only; put it on an agent's ask-first list to hold every delegation;
- `ops.backups`, `ops.copy`;
- `analytics`, `reviews`, `dashboards`;
- `automations.read`, `automations.write`, `automations.manage`, `automations.run`;
- `email.read`, `email.manage`;
- `organizations`, `instance`, `instance.firewall`.

`GET /v1/agent/tool-groups` returns them with descriptions and three presets:

| Preset | `requireApproval` |
|---|---|
| `publishing` (Ask before publishing) | `["content.publish"]` |
| `admin` (Ask before admin changes) | `["writes:admin", "writes:instance", "writes:organizations"]` |
| `everything` (Ask before every change) | `["writes"]` |

Rules:

- A policy with any other field is refused with `400 bad_request` "Unknown policy fields". The hint says to limit the token by its role (`viewer` for read-only) and datasets.
- Unknown group names are refused too. `details.groups` lists them.
- `writes:<group>` holds only the tools of the group that change something; its read-only tools run. It takes a group name, not a tool name.

Other errors on tool calls: `confirmation_required` (400), `rate_limited` (429), `project_required` and `project_not_allowed`. All carry a `hint`. So does `403 forbidden`: it says whether to leave the step to a person (publishing), ask an admin for a permission, or pass another dataset.

### Approvals

A call to a tool in `requireApproval` does not run. It returns this, not as an error:

```json
{
  "status": "approval_required",
  "approval": {
    "id": "apr_…", "scope": "project", "tool": "call_api",
    "project": "…", "summary": "…", "expiresAt": "…"
  },
  "message": "Not run yet: call_api needs a person's approval. It waits in the Studio under All tasks.",
  "hint": "Tell the user what you asked for; check the decision later with list_tasks. Do not retry the same call."
}
```

The request is the task `call:<approval.id>` in the task queue. A person approves or rejects it in **All tasks › Requests**, or with this request:

```http
POST /v1/projects/:projectId/tasks/decide
Content-Type: application/json

{ "ids": ["call:<id>"], "decision": "approve" }
```

- Approval runs the stored call as the agent, and re-checks its credential, permissions and policy at that moment.
- The approver must hold the tool's permission too.
- Approving and rejecting tool calls is **for people only**. Agents and tokens get `403 human_required`.
- Dry runs never need approval.
- Requests expire after 7 days.
- The people who may decide it get an email ([Agent call waiting](../emails.md#agent-call-waiting)).
- The agent sees the outcome (and the result) with `list_tasks` (`kind: ["tool_call"]`). It can withdraw a pending request with `decide_task` and `decision: "cancel"`.

`list_tasks` also shows:

- drafts agents wrote that wait for review (`draft_review`, id `review:<dataset>:<documentId>`);
- requested reviews before publishing (`publish_review`, id `publish:<reviewId>`): people decide them, whoever asked may cancel ([Agents and reviews](../../guides/approvals.md#agents-and-reviews));
- automation approval steps (`automation_step`, id `step:<taskId>`);
- planned publishing whose planner may not publish it (`publish_waiting`, id `waiting:schedule:<scheduleId>` or `waiting:release:<dataset>:<releaseId>`): people decide it ([Whose right it runs with](../../guides/releases.md#whose-right-it-runs-with));
- single-document schedules that failed (`schedule_failed`, id `schedule:<scheduleId>`);
- custom agents' held calls and proposals (`ai_call`, `ai_proposal`) and proposed instructions (`ai_instruction`, id `aiinstr:<instructionId>`): what waits in the Studio's **All tasks › AI proposals** ([AI proposals](../../guides/ai-agents.md#ai-proposals));

`decide_task` decides an automation step only when the step sets `allowAgents` (`403 approval_needs_person` otherwise). A decided task answers `409 task_closed`.

`decide_task` on a draft review takes `approve` (the agent's change stays in the draft), `reject` (undoes only that change) or `publish` (its own decision, and in the policy group of publishing). The answer's `outcome` says what happened; `dryRun: true` says what would. `409 review_cannot_undo`: somebody changed the same fields since, so a person decides in the editor.

`decide_task` takes the review inbox's choices too, with the same permissions as the Studio:

- `fields`: apply some fields of an `ai_proposal` (paths of `details.view.changes`);
- `values`: edited values by path, written as the person after the agent's fields; for an `ai_instruction`, its fields to change on accept;
- `learn: true`: with `reject` and a `comment`, the reason becomes a proposed instruction for the agent.

Applying a proposal or a held call, and accepting an instruction, need a person signed in to the Studio: an agent or token gets `403 human_required` (`ai_proposal_needs_person` for an instruction). A `dryRun: true` shows what would happen.

### Approvals outside projects

A held call that acts on no project (`create_project`, the modules and plugins of an organization or the server, server backups) waits at its organization or at the server ([guide](../../guides/approvals.md#approvals-outside-projects)). The answer has the same shape:

```json
{
  "status": "approval_required",
  "approval": {
    "id": "apr_…", "scope": "organization", "organization": "org_…",
    "tool": "create_project", "summary": "…", "expiresAt": "…",
    "url": "https://cms.example.com/admin/inbox?task=call%3Aapr_…"
  },
  "message": "Not run yet: create_project needs a person's approval. It waits in the Studio's Inbox (Inbox › Needs you) of the people who may decide it.",
  "hint": "Tell the user what you asked for and where to decide it (the url); check the decision later with list_tasks { scope: \"organization\", id: \"call:apr_…\" } (an approved call has its result there). Do not retry the same call."
}
```

- `scope` is `organization` (decided by its administrators and instance admins) or `instance` (decided by instance admins).
- The organization is the one the call names (`organizationId`, or the organization of `projectId`), else the credential's own, else the only one it sees. Several and none named: `400 organization_required`.
- A server call is one of an instance admin's server-wide connection that names no organization.
- A project token's held calls always wait in its project.
- Nobody could ever decide it (no active administrator, or fewer people than an approval rule asks for): `400 approval_unavailable`, at once.
- The people who decide get an email ([Agent call waiting](../emails.md#agent-call-waiting)).

The two task tools work there too, for organization tokens, personal agent tokens and OAuth connections that reach an organization or the server, also while the connection has no project:

- **`list_tasks`** `{ scope: "organization" | "instance", status? }` lists the agent's own calls that wait there, `{ tasks, open }`. With `id` it answers `{ task }`; the id is enough, without `scope` or a project. Each has the fields of [`GET /v1/inbox/tasks`](../http-api/organizations.md#approvals-outside-projects): `status`, `level`, `url`, `approval`, and in `details` the `tool`, `expiresAt`, `preview` and `result` once decided (`failed`: `result.error`).
- **`decide_task`** `{ id, decision: "cancel" }` withdraws a waiting call. `approve` and `reject` answer `403 human_required` with `details.url`: only a person decides. A policy never holds a withdrawal. A call that is already decided: `409 task_closed`. `dryRun` answers `400 dry_run_unsupported`.

### Confirmations and dry runs

Tools that delete or overwrite data advertise `confirm` in their input schema. They refuse to run without `confirm: true`, unless `dryRun: true` (where supported) asks for a preview.

- `call_api` asks for `confirm: true` on `DELETE` and destructive `POST`s.
- Agents should run the dry run, show the result, then confirm.

### Audit

Every write tool call is one [activity](../../guides/activity.md) event. Reads are not: they are in analytics. Read the events with `list_activity`, or in the Studio under Activity.

- A call that writes content is one content event (`document.edited`, `document.published`, …), with every document it touched in `details.documents`.
- A call that changes something else is that change's event (`schema.saved`, `dataset.created`, …).
- Both carry `via: "mcp"`, the agent as actor, the MCP client, `details.tool`, `details.credential` (kind, id, label) and the call's arguments.
- Sensitive arguments are stored as length and hash, and secrets are redacted. Content, media and forms tools keep ids and only the shape of other arguments.
- A write call that changes nothing (a dry run, a call waiting for approval), and every failed or denied write attempt, is an `mcp.tool` event. It has `outcome` (`success`, `failed`, `denied`) and the error code in `details.error`.
- Agents' draft edits coalesce like people's.

### No escalation

- Agents never create, change or revoke credentials: tokens and connections are Studio only ([Agent boundaries](../permissions.md#agent-boundaries)).
- A credential cannot change its own policy, rate limit or type scope (`self_modification`).
- These are for people only: approval decisions, OAuth consent, and every Studio-only area of the [agent boundaries](../permissions.md#agent-boundaries) (members and roles, tokens, deleting and restoring projects, deleting organizations, the firewall, …).
- Changes that need a person's [step-up confirmation](../http-api/accounts.md#step-up-confirmation) (a restore, downloading an archive with the secret key, two-factor authentication, an email change, a password) are for people too: an agent gets `403 step_up_people_only`. No tool asks for or uses a sign-in or confirmation link. The site address (`call_api` `PUT /v1/instance/site-address`) takes an agent's change with `confirm: true`, without a confirmation.
- Secrets are write-only. Plugin secret options, backup target credentials, email credentials and translation keys are never returned.
- Webhooks show their secret and header values redacted. A new signing secret is returned once.
- Invite links are never returned to agents.

## Coverage matrix

Every capability of the HTTP API and the Studio, and how an agent reaches it. "–" means deliberately human-only: a person does it in the Studio ([Agent boundaries](../permissions.md#agent-boundaries)). `call_api` reaches any project route. The list names the route where there is no tool.

- **Projects** (list, get, create, update, archive, unarchive, delete): `list_projects`, `get_project_context`, `create_project` (organization administrators and developers, organization tokens), `update_settings` (`project`; the name is –), `set_project_archived`. Delete, restore and transfer: – (archive or take a snapshot instead); `list_projects` with `deleted: true` shows the deleted ones.
- **Organizations** (list, get, create, update, delete; members, invitations, projects, transfer, organization tokens, usage, modules, email, activity): `list_organizations`, `get_organization` (`overview: true`: the organization home), `list_members` and `list_roles` with `scope: "organization"`, `get_settings` / `update_settings` with `scope: "organization"` (`activity`; `modules` and `plugins` wait for approval), `create_organization` (superadmin). Reads: `call_api` (`/v1/organizations/<organization>/…`). Members, invitations, roles, the email transport, the transfer, agent connections, organization tokens, settings, suspension and deletion: –.
- **Server backups and the backups hub** (status, run, verify, delete, settings, retention preview, every project's backups, history, space, per-project switch): `get_server_backups` (`part`: status, archives, restore, projects, history, usage, kept), `run_server_backup`, `verify_server_backup`, `get_settings` / `update_settings` (`scope: "instance"`, `backups`), `preview_server_backup_retention`, `update_settings` (`backups` on one project). Targets, passphrase, download, delete and restore: –.
- **Setup checklist** (Getting started): `get_project_context` (`setup`).
- **Datasets** (list, create and update, copy, delete, promote): `get_project_context` (`datasets`), `get_dataset`, `copy_dataset`, `promote_dataset` (waits for approval), `update_dataset`. Create and update: `call_api` (`…/datasets/<name>`). Delete: –.
- **Members, invitations, custom roles** (project and organization): `list_members`, `list_roles`. Every change: –.
- **API tokens, roles, limits, policies** (list, origin): `list_tokens` (`id` for one token). Create, change and revoke: –.
- **CORS origins, webhooks** (list, add, remove; create, update, rotate secret, delete, deliveries, retry, test): `call_api` (`…/cors`, `…/hooks`). Changes wait for a person's approval.
- **Notifications to channels** (channels, rules, the preview, test sends, the delivery log; project, organization and server): `list_notification_channels` (changing channels: –), `list_notification_rules`, `upsert_notification_rule` (`dryRun`: the preview), `delete_notification_rule`, `list_notification_deliveries`, each with `scope`. Retry a delivery: `call_api` (`…/notification-deliveries/<id>/retry`).
- **Sites, languages** (get, set): `get_project_context` (`sites`, `locales`), `get_settings` / `update_settings` (`sites`, `i18n`).
- **Languages and URLs, permalinks, pathnames** (get, set, rebuild, resolve): `get_settings` / `update_settings` (`i18n`), `resolve_route`, `get_document_urls`. Rebuild: `call_api` (`…/routes/rebuild`).
- **Redirect manager** (list, create, update, delete, import, export, automatic redirects): `list_redirects`, `update_redirects`, `update_settings` (`redirects`). CSV export: HTTP and Studio.
- **UI dictionary** (list, set, delete, TypeScript keys, register missing keys, review new keys): `get_dictionary`, `set_dictionary_entries` (`null` deletes), `register_dictionary_keys`. TypeScript keys: HTTP and Studio.
- **Schema** (get, owner, live edits, versions, TypeScript, JSON Schema, field types, rename field): `get_schema` (`format`: `full`, `json-schema`, `typescript`, `field-types`, `versions`; `version`), `set_schema_owner`, `upsert_type`, `delete_type`, `add_field_member`, `rename_field`. Through `call_api`: the whole schema at once (`PUT …/schema`), query result types (`POST …/schema/typescript/queries`) and the preview of a rollup or formula (`POST …/schema/types/<type>/computed-preview`). Deploy from code: CLI `separe schema deploy`.
- **Structure** (get; set and reset on live-edited schemas): `get_structure`, `update_structure` (`reset`, `repair`).
- **Plugins** (catalog, details and README, install and uninstall bundled plugins, instance switch, instance options and secrets, test, per-project enable, disable and options): `list_plugin_catalog`, `get_plugin`, `update_settings` section `plugins` (the switches of every level; they wait for approval), `get_plugin_settings`, `update_plugin_settings` (the settings pages of a project, or of the server with `scope: "instance"`; they wait for approval, and secret options are –), `call_api` (install, uninstall and test on `/v1/instance/plugins/<name>/…`; a plugin's background jobs on `/v1/projects/<project>/plugins/<name>/jobs`; `…/plugins`).
- **Search** (full-text search, the index state, rebuild): `search_documents`, `refresh_search_index` (the state: `GET …/search/status` through `call_api`).
- **Attachments** (comment attachments, form uploads, private files, plugin sources; list, download, delete, copy to the library, orphans, storage by source): `list_other_files`, `copy_file_to_library`, `clean_up_orphaned_files` (scan and dry run; the cleanup is –). Delete: –. Download and the ZIP: the signed `url` of each file with `&dl=1`, or `call_api` (`…/files/zip`). Storage by source: `call_api` (`…/files/usage`), `get_organization` (`usage.storageBySource`).
- **Content** (query, documents, write, publish, visibility, history, validation, duplicate, restore): `query`, `get_document`, `create_document`, `edit_document`, `mutate`, `publish`, `unpublish`, `discard_draft`, `delete_document`, the visibility action (`run_document_actions`), `run_document_actions`, `get_history`, `validate_documents`, `list_deleted_documents`, `restore_deleted_document`. Delete from the Trash for good: –.
- **Data integrity** (stored data the schema does not describe; check with paths, clean up with a dry run): `check_data_integrity`, `clean_up_document_data`.
- **Revision history retention** (settings, last run, prune with dry run): `get_settings` (`history`), `update_settings` (`retention` for the days and `historyKeepLast`, `history` for the grouping window). Prune: –.
- **Releases, scheduling** (list, create, versions, diff, validate, publish, schedule, archive, revert, delete; document schedules): `list_releases`, `get_release`, `create_release`, `add_to_release`, `validate_release`, `run_document_actions` (release and version actions), `schedule_document`, `list_schedules`, `cancel_schedule`. Previews: `query` with `release:<id>`.
- **Preview links** (create with expiry and label, list with status and opens, change, revoke and bulk revoke, settings): `create_preview_link`, `list_preview_links`, `update_preview_link`, `revoke_preview_links`, `get_settings` and `update_settings` (`previewLinks`).
- **Live content** (SSE stream of changes, `/data/live/:dataset`; live Studio editor): `wait_for_changes`, a long poll with the same events.
- **Visual editing** (Presentation tool, preview targets, draft-mode tokens, content source maps): `get_document_urls` (with `preview` and `includeToken`), `check_preview`, `decode_stega`, `query` with `resultSourceMap`. Preview origins: `update_settings` (`project`, `settings.preview.origins`).
- **Translations** (status, create, copy between languages, sync links): `get_translation_status`, `run_document_actions` (`separe.action.document.translate`), `run_agent_action` (`translate`), `copy_locale_values`, `set_translation_sync`.
- **Translation workflow** (jobs, review, glossary, provider settings): see [Translation workflow](collaboration.md#translation-workflow). Provider: `update_settings` (`translation`).
- **Taxonomies** (tree, import and export, merge, move): `list_terms`, `upsert_terms`, `merge_terms`, `move_page`.
- **Passages and file text** (cite a passage, check whether its source changed, search the text of uploaded files): `get_passages` and `search_documents { passages: true }`.
- **Knowledge base** (search, page tree, read a page with breadcrumb, children and backlinks, list what links to a page, move pages, sync a translatable tree's structure): `search_documents { knowledge: true }`, `get_page_tree`, `get_document` (`format: "text"`), `get_backlinks`, `move_page`, `sync_page_structure`.
- **Notion-style pages** (database views of a type: list, save with a dry run, delete, read rows, personal views, "@me" and relative dates): `list_views`, `upsert_view`, `delete_view` (`kind: "documents"`, the default), `query_view`. Pages and their properties: the content tools; `get_document { format: "text" }` reads a page with its icon, cover and properties.
- **Publishing calendar** (the entries of a range with filters and empty days, moving an entry with a dry run, planning a draft): `list_calendar`, `reschedule_calendar_entry`, `create_document` with the type's planning date field. iCal feeds: – (a person makes and revokes them in the Studio's Subscribe dialog).
- **Comments** (`workspace.comments`: threads on a document, a field or a block, mentions, resolve): `list_comments`, `add_comment`, `edit_comment`, `resolve_comment`, `react_to_comment`, `delete_comment`; notifications in the Inbox (core): `list_inbox`, `update_inbox`; the trashed ones with the Trash tools and `kind: "comments"`. Email switches: `call_api` on `PATCH /v1/auth/notifications` with `comments.mention`, `comments.reply` and `content.mention`. Mentions of people in page text: `list_mentionable_people`.
- **Discussions** (`workspace.discussions`, toolset `collaboration`: a forum per project, categories, pin, lock, the answer, follow, Waiting for me): `list_discussions`, `get_discussion`, `start_discussion`, `reply_to_discussion`, `update_discussion`. Following, trashing, categories and reactions: `call_api` on `/v1/projects/<project>/discussions/…`; restoring: `restore_deleted_document { kind: "discussions" }`. Email switches: `call_api` on `PATCH /v1/auth/notifications` with `discussions.reply` and `discussions.mention`.
- **Notes** (`workspace.notes`, toolset `collaboration`: personal and shared notes, notebooks, linked documents, subscribers, reminders): `list_notes`, `get_note`, `write_note`, `update_note`, `delete_note`, `set_note_reminder`. Notebooks and following: `call_api` on `/p/<project>/v1/notes/<dataset>/…`. A note's discussion: `list_comments`, `add_comment` with the note's id. Email switches: `call_api` on `PATCH /v1/auth/notifications` with `notes.updated` and `notes.reminder`.
- **User profiles** (the `profiles` module: read profiles as the caller may see them, the author archive, change your own or a member's with a dry run): `list_profiles`, `get_profile`, `update_profile`. In GROQ, `->` on a `user` field returns the public profile.
- **CSV and upsert** (export a view or a type, import a file, create or update by a unique field): `export_csv`, `upsert_documents` (`documents` or `csv`). Automations: the step `content.upsert`.
- **Bulk actions** (publish, unpublish, trash, add to a release, set a field or run a saved AI action on many documents, with one dry run): `run_bulk_action`.
- **AI instructions** (every level, versions, restore, the prompt preview), **AI agents** and **AI runs**: [Instructions, agents and runs](ai.md#instructions-agents-and-runs). Writing instructions, agents, goals and eval cases: –. Saved AI actions: `list_ai_actions`, `upsert_ai_action`, `run_ai_action`, `delete_ai_action`.
- **Embeds, geocoding** (resolve an embed URL, address search, refresh stale embeds, the Meta app token): `resolve_embed`, `geocode_address`, `get_settings` (`embeds`; the token is –), `call_api` (`POST /v1/projects/<project>/embeds/refresh`).
- **Media** (upload, import from URL, browse with filters, detail, usage and versions, edit one or many, replace, restore a version, delete, move URLs to the media host): `upload_asset` (`url`, data URL or base64), `list_assets`, `get_asset`, `get_media_stats`, `list_similar_assets`, `update_assets`, `replace_asset` (a new file, a version or an image edit), `delete_assets`. Folders: `list_asset_folders`, `update_asset_folder`; moving files: `update_assets` (`folder`). Optimizing an old image: `call_api`. URL rewrite: `call_api`. Named image presets: `get_project_context` (`media.presets`) and `update_settings`. Changes reach webhooks as media events.
- **Forms** (`defineForm` and `separe schema deploy`, or, live, create from the website's fields or HTML; settings and changes, test submission; Submissions: list, status, export, erase): `create_form`, `update_form`, `get_form`, `send_test_submission`, `list_submissions`, `update_submission_status`. Erase: `call_api`. CSV export: HTTP and Studio.
- **Snapshots, backups, restore** (create, list, inspect, diff, restore, delete, targets, schedules): `create_snapshot`, `list_snapshots`, `get_snapshot`. Diff, schedules and the dry run of a restore: `call_api` (`…/snapshots`, `…/backup/schedules`). Restore, delete, prune and targets: –.
- **Dataset operations** (detail and stats, create, visibility, default, copy, delete, promote, prune revisions): `get_dataset`, `copy_dataset`, `promote_dataset` (waits for approval). Delete and prune revisions: –. Create, visibility and default: `update_dataset`, or `call_api` (`POST …/datasets`, `PATCH …/datasets/<name>`).
- **Export, import, copy to another server** (export a dataset or a selection, import an archive into a dataset, copy to another server): `export_dataset`, `import_archive`, `import_notion` (a Notion export). NDJSON import and Copy to another server: `call_api` (`/p/<project>/v1/import/<dataset>`, `…/copy-to-server`; the copy waits for approval).
- **Tasks** (agent drafts, approval requests, automation approval steps: list, get, decide, decide several): `list_tasks`, `decide_task` (automation steps with `allowAgents`, cancelling your own requests). Approving tool calls: – (people only; agents with `content:publish` publish drafts directly).
- **Agent calls that wait outside projects** (the Inbox outside projects): `list_tasks { scope }` (the agent's own calls), `decide_task` (withdraw). Approving and rejecting: – (people only).
- **Approval rules** (Approvals of a project, an organization and the server): `get_settings { section: "approvals" }`. Changing them: –.
- **Firewall** (settings, presets, rules, test console, events, bans, curated lists, security traffic, blocking; project and server): – (reads too).
- **Activity** (project, organization and instance activity log): `list_activity` (its `exportUrl` streams every matching event) and `get_activity_event`, each with `scope` (`project`, `organization`, `instance`).
- **Saved filters** (Activity and Analytics › Saved): `list_views`, `upsert_view`, `delete_view` with `kind: "activity"` or `"analytics"`; `list_activity { savedFilter }`.
- **What is logged** (Activity › Settings, Analytics › Settings): `update_settings` sections `activity` and `analytics`. Server admin › Activity › Limits: `get_settings` / `update_settings` (`scope: "instance"`, `logging`).
- **Analytics** (overview, timeseries, routes, queries, request log, agents, alerts, facets, explore, usage, settings, erase, export, live): `get_analytics_overview`, `query_analytics`, `get_analytics_usage`, `list_analytics_queries` (`fingerprint` for one), `list_analytics_requests` (`after` for polling, `id` for one), `list_analytics_alerts`, `get_settings` / `update_settings` (`analytics`), `call_api` (the alert test on `/v1/projects/<project>/analytics…`). Erase: –. The live SSE stream and file exports: Studio and HTTP.
- **Email** (settings, test, log, message, resend, suppressions, domain check): `get_settings` / `update_settings` (`email`; the transport, credentials, sender and branding are –), `send_test_email`, `list_email_messages`, `get_email_message`, `set_email_suppression`, `call_api` (resend, suppressions and the domain check on `/v1/projects/<project>/email/…`). Events token: – (people only, shown once).
- **Automations** (list, get, save, delete, enable, disable, versions, validate, dry run, run, runs, retry, cancel, step types, failure alerts): see [Automations](automations-and-analytics.md#automations). Approval steps: `list_tasks`, `decide_task`. Secrets: – (people only, values are write-only).
- **Optional modules** (instance switch, organization switch, per-project switch): `get_instance_status` (`modules`), `get_project_context`, `update_settings` (`modules`; `scope: "instance"` for instance admins, `scope: "organization"`, or the project; `plugins` in `scope: "organization"`). Changes wait for a person's approval.
- **Cache** (status, invalidate): `call_api` (`…/cache`, `…/cache/invalidate`).
- **Personal agent tokens, OAuth consent, connected apps** (Account › Connections, consent screen): – (people only).
- **Instance storage** (database and media backends): `get_instance_status` (`storage`). Moving to Postgres or S3: – (host CLI `separe instance move`).
- **Health** (Server admin › Health: the checks of `separe doctor`): `get_instance_status` (`health`, without outbound calls). File moves that wait (the check File visibility moves, Retry now): `get_instance_status` (`file_moves`), `call_api` (`POST /v1/instance/file-moves/retry`). Updates: `get_instance_status` (`updates`); updating the server: –.
- **Database statistics** (Server admin › Database & storage: engine, files, sizes by area and by table; never rows): `get_instance_status` (`database`). Maintenance (optimize, analyze, integrity check, vacuum; heavy actions are people only): `get_instance_status` (`maintenance`), `call_api` (`POST /v1/instance/database/maintenance`) ([Maintenance](../../self-hosting/database.md#maintenance)).
- **Instance users** (list, create or invite, edit name, email and password, project and organization roles, sign-in history, sessions, delete, 2FA reset): `call_api` (list and read on `/v1/instance/users`). Every change, sign-ins, sessions and AI preferences: –.
- **Server AI** (Server admin › AI: providers such as Anthropic, OpenAI, OpenRouter and custom with extra headers; keys, model list, main model and fallbacks, Accepts images, prices, test connection, reset): `get_settings` (`scope: "instance"`, `ai`), `list_ai_models`, `test_ai { scope: "instance" }` (instance admins). Changes and reset: –.
- **Server email** (Server admin › Email: transport, verify, test email, reset, account-email log, send again): `get_settings` (`scope: "instance"`, `email`; instance admins). The transport, verify and reset: –. Log, test and send again: `call_api` (`/v1/instance/email/…`, [instance routes](call-api.md#instance-routes)).
- **Session timeouts** (Server admin › Sign-in methods › Sessions: idle timeout, Remember me, maximum, reset): `get_settings` (`scope: "instance"`, `sessions`; instance admins). Changes and reset: –.
- **Account** (password, email, 2FA, sessions; the Account page): –.

Which tools a credential sees:

- The core set: [Core tools](core-tools.md#core-tools). The page and view tools join it when the content model uses them.
- A project admin with every module on can call every tool of every toolset (`toolsets=all`).
- An instance admin's personal token adds the instance tools. A configured LLM provider adds `run_agent_action`.
