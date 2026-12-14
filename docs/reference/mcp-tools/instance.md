---
updated: 2026-12-14
---

# MCP: organizations and the instance

This page lists the MCP tools for organizations, dashboards, the firewall, server backups and the instance. For how tools are grouped, toolsets, results, errors and paging, read the [MCP tools reference](../mcp-tools.md).

**On this page**

- [Organizations](#organizations)
- [Dashboards](#dashboards)
- [Firewall](#firewall)
- [Server backups](#server-backups)
- [Instance](#instance)

## Organizations

Toolset `organizations` (`?toolsets=core,organizations`). `list_organizations` is in it too (group `context`).

These tools call the [organization routes](../http-api/organizations.md#organizations), so the organization role decides.

- They act as the credential's person (a personal agent token or OAuth grant, within the organizations it reaches), or as the organization token.
- A caller who cannot see an organization gets `404 organization_not_found`. A role that is too low gets `403 forbidden`.
- Project tokens get none of them except `list_organizations`.
- `organizationId` defaults to the credential's organization when it reaches one, or the only one it can see. With several: `400 organization_required`.

| Tool | Group | Annotations | Arguments |
|---|---|---|---|
| `list_organizations` | `context` | read-only | – |
| `get_organization` | `context` | read-only | `organizationId?`, `overview?` |
| `create_project` | `organizations` | write | `name`, `dataset?`, `organizationId?` |
| `create_organization` | `organizations` | write | `name`, `slug?`, `administratorEmail?`, `quotas?` |

The member and role tools (`list_members`, `update_members`, `invite_members`, `list_roles`, `upsert_role`, `delete_role`) take `scope: "organization"` and `organizationId?`. They are described below and in [Members and roles](project-admin.md#members-and-roles).

Who may call them:

- `list_organizations`: every credential.
- `get_organization`: any member. Each part of the overview follows the role.
- `create_project`: organization administrators and developers, organization tokens, the superadmin.
- `create_organization`: the superadmin.
- The member tools: organization administrators. `list_roles`: any member.

The tools:

- **`list_organizations`**: the [organizations](../../guides/organizations.md) the credential can see, as `{ organizations: [{ id, name, slug, role, projectCount, memberCount, suspended }], scope, canCreateProjectsIn }`.
  - `role` is your organization role: `administrator`, `developer`, `member`, or `null` when you belong only through projects.
  - `scope` is `{ organizationId }` for a credential limited to one organization.
  - `canCreateProjectsIn` lists where `create_project` works.
  - A project token gets its project's organization without a role.
- **`get_organization`**: the one read of an organization. Never waits for approval.
  - Default (`GET /v1/organizations/<id>`): the organization (name, slug, `quotas`, settings: default role, modules, plugins; `suspended`), your role, its `usage` (`projects`, `members`, `storageBytes`, `storageBySource`, `apiRequestsThisMonth`) and its module states. `storageBySource` splits the stored bytes by source: `assets` (the media library) and each [file source](../http-api/assets.md#other-files). A missing quota means no limit.
  - `overview: true` (`GET /v1/organizations/<id>/overview`): the organization home: your role and `can` (createProject, invite, manageSettings, readActivity), project counts with health and setup progress per project, members and pending invitations (administrators), quotas and usage, your open tasks and new form submissions per project. Past 100 active projects `projects.partial` is `true`. Its activity is left out (`activity: { scope, newest, hint }`): read it with `list_activity { scope: "organization" }`. Shape: [The organization home](../../guides/organizations.md#the-organization-home).
- **`create_project`**: a new, empty project with one public dataset (`dataset`, default `production`) in the organization. Its schema is edited live (`upsert_type`); a first `separe schema deploy` from code takes it over. It joins the credential's projects. See [Let an agent create a project](../../guides/ai-agents.md#let-an-agent-create-a-project).
  - Who: an organization administrator or developer (a personal agent token with `admin`), an organization token, or the superadmin. Listed only for credentials that can create projects somewhere.
  - `organizationId` is needed only when the credential can create projects in several organizations. The description lists them.
  - The organization's project quota applies (`409 quota_exceeded`). Any other argument is refused with `bad_request` and a hint.
  - The result's `hint` lists the next steps: model the content in the site's `separe.config.ts` and run `separe schema deploy` (or `upsert_type` on a live schema), `create_form`, `update_settings` for the preview URL and languages, and `call_api` for CORS origins, datasets and members. Then call `get_project_context` for the setup checklist.
- **Members, invitations and roles** are the [scoped member tools](project-admin.md#members-and-roles) with `scope: "organization"`:
  - `list_members { scope: "organization" }`: the members with their organization role and projects, and the pending invitations (administrators see everyone).
  - `invite_members { scope: "organization", emails, role?, projectIds?, projectRole?, dryRun? }`: `role` is `developer` or `member` (the default); making someone `administrator` needs a person (`403 human_required`). Someone already in the organization, or in one of its projects, joins at once; anyone else gets an invitation email (the link is never returned to agents). `projectIds` (a list or `"all"`) with `projectRole` (a built-in role except owner, or an organization role; default `editor`) gives them a role in those projects too. Call with `dryRun: true` first: each address gets a `status` (`invite`, `add`, `member`, `invited`, `invalid`, `disabled`, `rate_limited`). The members quota applies. Same as [`POST /v1/organizations/:oid/members`](../http-api/organizations.md#organizations).
  - `update_members { scope: "organization", userIds, projectIds, role | remove, dryRun? }`: one role (a built-in role or an organization role; project roles are per project) for several people in some or all of the organization's projects, or `remove: true` (`confirm: true`). `results[]` has, per project, `ok`, the `changes` and the `problems`; all or nothing per project. Same as [`PATCH /v1/organizations/:oid/members`](../http-api/projects.md#bulk-member-changes).
  - `list_roles { scope: "organization" }`: the organization's [custom roles](../../guides/access-control/members.md#organization-custom-roles), `{ roles: [{ id, name, description, permissions, types, members, projects, invitations }], builtin, permissions }`. They are offered in every project of the organization.
  - `upsert_role { scope: "organization", id?, name, description?, permissions, types? }`: without `id` it creates a role, with `id` it changes one. `permissions` never include `admin`; `types` is a [type scope](../permissions.md#type-scope). There is no dataset scope. A change applies in every project at once.
  - `delete_role { scope: "organization", id, reassign? }` (`confirm: true`): `409 role_in_use` while it is assigned, with the projects and people in `details`; `reassign` moves them first (`reassign: "admin"` needs the superadmin). It has no dry run.
- **Dry runs**: every tool here that lists `dryRun` honours it. A dry run skips the agent policy's approval and the confirmation because it changes nothing.
- **Moving a project to another organization**: `call_api` `POST /v1/projects/<project>/transfer` with `body: { organizationId }` (the target). It needs the administrator role in the project's organization, and administrator or developer in the target (`403 transfer_not_allowed`), or the superadmin. Run it with `dryRun: true` first and show the result: who joins the target, and which credentials lose access. Then call it with `confirm: true`.
- **Agent connections** (organization administrators): `call_api` `GET /v1/organizations/<organization>/agent-connections` lists every personal agent token and OAuth connection of people that reaches the organization ([HTTP API](../http-api/organizations.md#organizations)).
  - `kind` is `personal_token`, `oauth` or `project_grant`. `status` is `active`, `revoked` or `disabled`.

  ```text
  → { connections: [{ id, kind, user, client, label, status, projects, permissions,
        createdAt, lastUsedAt, expiresAt, revokedAt, revokedBy }], personalAgentAccess }
  ```

- `call_api` `DELETE /v1/organizations/<organization>/agent-connections/<id>` with `confirm: true` ends one connection in this organization only. It keeps working in the person's other organizations. A `project_grant` is disconnected. `409 already_revoked` when it is revoked here already.
- `call_api` `PATCH /v1/organizations/<organization>` with `body: { settings: { personalAgentAccess: false } }` and `confirm: true` stops every personal agent connection in the organization's projects at once (`403 personal_agent_access_disabled`). Project and organization tokens keep working. Turning it back on needs a person (`403 human_required`). See [Organizations: connections](../../guides/organizations.md#connections).
- **Organization email**: the `email` section of [`get_settings` / `update_settings`](settings.md#settings) with `scope: "organization"`. It is the organization's [email transport](../../self-hosting/email.md#organization-email), for organization administrators. A developer gets `403 forbidden`. Same as [`GET` and `PATCH /v1/organizations/:oid/email`](../http-api/email.md#organization-email). Reading returns:
  - `source` (`stored` or `none`), `locked` and `lock`: `{ "reason": "off" }` while an instance admin has turned organization transports off (instance section `email`, `organizations: false`), else `null`;
  - the settings, and which credentials are set (never their values);
  - `effective`: what projects on "Inherit" use now, with a `label` like "Organization: Acme (SMTP smtp.acme.com)";
  - `problem` and the server's transport;
  - `invitations.level`;
  - `projects` (`uses`: `organization`, `project` or `server`);
  - the last 24 hours by status.
- **Changing the organization email**: `update_settings { scope: "organization", section: "email", value, organizationId?, dryRun?, confirm }`. It sets the transport of the organization's projects on "Inherit", and of its invitations.
  - `value` keys: `kind` (`smtp`, `resend`, `postmark`, `ses`, `mailgun`, `sendgrid`, `brevo`), `fromName`, `fromAddress`, `replyTo`, `smtp`, `postmark`, `ses`, `mailgun`, `password`, `apiKey`, `serverToken`, `secretAccessKey`, `verify` and `testTo`.
  - Keys left out keep their value. `fromAddress` is required.
  - The four credential keys are kept out of the audit log.
  - Call it with `dryRun: true` and `verify: true` in the value first, then with `confirm: true` and `verify: true`.
  - SMTP hosts must be public mail servers (`422 email_host_blocked`).
  - `409 organization_email_locked` while the server turns organization transports off. `423 organization_suspended` for a suspended organization.
  - To go back to the server's transport: `call_api` `DELETE /v1/organizations/<id>/email` with `confirm: true`.
- **Organization activity settings, modules and plugins**: the sections `activity`, `modules` and `plugins` in scope `organization` ([Sections](settings.md#sections)).
- **`create_organization`**: needs an instance-scope credential: an instance admin's personal agent token with `admin` and no organization. `quotas` is `{ projects, members, storageBytes, apiRequestsPerMonth }`.
  - An existing account named in `administratorEmail` becomes administrator. A new address is invited.
  - `409 slug_taken`.

Everything else in the organization (member roles, removing members, invitations, organization settings, the activity log) goes through `call_api` on `/v1/organizations/<organization>/…`. Organization tokens cannot be created or revoked by agents (`403 human_required`).

## Dashboards

Toolset `analytics` (`?toolsets=core,analytics`), group `dashboards`. The tools call the [dashboard routes](../http-api/organizations.md#dashboards), so the route's checks decide. `get_dashboard` and `get_widget_data` only read; the project dashboard's definition is the `dashboard` section of `update_settings` (below). Guide: [Dashboards](../../guides/dashboards.md).

These two take `scope`:

- **`project`** (the default while the credential has a project): the project dashboard, as the credential in that project.
- **`organization`** with `organizationId?`: an organization dashboard, as the credential's person or organization token.
- **`instance`**: the instance dashboard, for the superadmin's personal agent token.

| Tool | Annotations | Arguments | What |
|---|---|---|---|
| `get_dashboard` | read-only | `scope?`, `organizationId?`, `tab?` | The widgets you see, in order: `key`, `section`, id, title, `itemTitle` (a project admin's heading), description, category, `width` (3–12 of a 12-column grid), plugin, `data`, `settingsSchema` and `settings`. Also `tabs` (the project dashboard's tabs you see; `tab` picks one, the first by default), `sections` (`key`, `title`, `widgets`) and `dashboard` (`custom`: a stored definition; `owner`: `code` or `live`; `editable`: you may arrange it). |
| `get_widget_data` | read-only | `widget`, `scope?`, `organizationId?`, `settings?`, `dataset?` | What the widget's card shows, as data: `{ widget: { id, title }, settings, dataset, data }` (the definition is `get_dashboard`'s). `settings` reads it with other values, such as `{ "period": "30d" }`. |

The project dashboard's definition is the `dashboard` section of [`get_settings` / `update_settings`](settings.md#settings), for project admins:

- `get_settings { section: "dashboard" }` reads it (`GET /v1/dashboards/project/<project>/definition`): the stored definition, or the default to start from.
- `update_settings { section: "dashboard", value: { sections: [...] }, dryRun? }` replaces it (`PUT …/definition`).
- `value: { sections: null }` resets it to the default (`DELETE …/definition`).
- `value: { owner: "live" }` (or `"code"`) changes who arranges it (`PUT …/owner`), keeping the definition.

The organization dashboard's definition is the `dashboard` section in scope `organization`, for the organization's administrators: `get_settings { scope: "organization", section: "dashboard" }` and `update_settings { scope: "organization", section: "dashboard", value: { tabs: [...] }, dryRun? }` (`…/organization/<id>/definition`; `{ sections: null }` resets it). Its tabs take the roles `developer` and `member` ([HTTP API](../http-api/organizations.md#the-organization-dashboards-definition)).

A dashboard deployed from the site's `separe.config.ts` is owned by code: `update_settings` answers `409 dashboard_managed_in_code` until an admin hands it to live editing ([Managed in code](../../guides/dashboards.md#managed-in-code)).

The dashboard as code: `call_api GET /v1/dashboards/project/<project>/definition/code` (`schema:write`) returns a `separe.dashboard.ts` module of `defineDashboard`. A developer agent writes it into the site's repository, adds `dashboard` to `separe.config.ts` and runs `separe schema deploy` ([Define the dashboard in code](../../guides/dashboards.md#define-the-dashboard-in-code)).

Starting dashboards, for project admins:

| Tool | Annotations | Arguments | What |
|---|---|---|---|
| `list_dashboard_templates` | read-only | `scope?`, `dataset?` | The project's purposes (computed from its sites, types, modules, plugins, webhooks, views and knowledge bases; never stored) and each template built for it: its sections, the widgets it leaves out and why, and the suggested one (`GET …/templates`). The organization's saved templates follow with `saved: true`. `scope: "organization"` lists the organization dashboard's: `default` and its saved ones. |
| `apply_dashboard_template` | destructive, idempotent | `template`, `scope?`, `mode?`, `tab?`, `dryRun?`, `dataset?` | Makes a template the dashboard (`mode: "replace"`, the default) or adds its sections below (`"append"`); on a dashboard with tabs, of the tab `tab` (the first by default; a new key adds a tab). Run it with `dryRun: true` first and show the user `changes` (`POST …/templates/<template>/apply`). Group `settings`, like `update_settings`. |

On a dashboard managed in code, `apply_dashboard_template` answers `409 dashboard_managed_in_code`; `call_api GET /v1/dashboards/project/<project>/templates/<template>/code` returns the template as code instead. `get_project_context` names the project's `purposes` too. The routes and errors: [HTTP API › Templates](../http-api/organizations.md#templates). An administrator of the organization saves a dashboard as a template with `call_api POST /v1/dashboards/project/<project>/templates { title, description?, tab?, dryRun? }` and deletes one with `DELETE …/templates/<id>` ([Templates of the organization](../http-api/organizations.md#templates-of-the-organization)).

The widgets to place are in `call_api GET /v1/dashboards/project/<project>/catalog`. The shape and the limits are in [HTTP API › Dashboards](../http-api/organizations.md#the-project-dashboards-definition); the guide is [Arrange the project dashboard](../../guides/dashboards.md#arrange-the-project-dashboard).

## Firewall

Group `admin.firewall`, covered by `admin` in policies. Offered while the firewall module is on. See [Firewall and bot protection](../../self-hosting/firewall.md).

| Tool | Permission | Annotations | Arguments |
|---|---|---|---|
| `get_firewall` | `firewall:write` or `analytics:read` | read-only | `scope?`, `events?`, `bans?`, `limit?`, `listEntries?`, `listSources?`, `listHistory?`, `historyLimit?` |
| `update_firewall` (confirm) | `firewall:write` | destructive, idempotent | `scope?`, `mode?`, `presets?`, `rules?`, `autoBan?`, `ban?`, `unban?`, `dryRun?` |
| `test_firewall` | `firewall:write` or `analytics:read` | read-only | `scope?`, `ip?`, `userAgent?`, `path?`, `method?`, `principal?`, `tokenId?`, `country?`, `headers?`, `layer?`, `instanceAdmin?`, `settings?` |

- **`get_firewall`**: the mode, presets, rules, auto-ban and the preset catalog.
  - Each AI preset has its `tradeoff`: `ai-training` keeps pages out of model training, and `ai-search` also removes the site from AI search citations.
  - With `events: true`, the recent events and per-rule counters. With `bans: true`, the bans. Events need access without dataset or type limits (`403 forbidden` otherwise).
- **`update_firewall`**: `rules` replaces the whole list. Refused with `firewall_self_lockout` when it would block the owners' or admins' recent sessions, or this credential.
- **`test_firewall`**: explains the decision rule by rule. `settings` tests unsaved changes.

`scope` is `project` (the default) or `instance`. The instance firewall is for instance admins' personal agent tokens, and counts in the policy group `instance.firewall` ([Instance firewall](#instance-firewall)):

- **`get_firewall { scope: "instance" }`**: the instance mode, presets (with `protect-sign-in`), rules, auto-ban, the curated lists in use and the shared-state backend. `listEntries: true` adds every entry of the lists. `listSources: true` adds the public list sources and the last check and apply; `listHistory: true` the lists' activity log ([Instance firewall](#instance-firewall)).
- **`update_firewall { scope: "instance" }`**: the same change, for every request the server receives (CMS layer only). Refused with `firewall_self_lockout` when instance admins could no longer sign in.
- **`test_firewall { scope: "instance" }`**: explains the instance decision, and the project's when the path belongs to one. `path` defaults to `/v1/auth/login`. `instanceAdmin: true` tests as a signed-in instance admin.

## Server backups

Group `instance`, covered by `instance` in policies. Offered to an instance admin's personal agent token. An `ops` [instance token](policies.md#instance-tokens) gets the read-only one, `get_server_backups`. See [Server backups](../../self-hosting/server-backups.md) and the [HTTP routes](../http-api/operations.md#server-backups).

| Tool | Annotations | Arguments |
|---|---|---|
| `get_server_backups` | read-only | `part?` (`status`, `archives`, `restore`, `projects`, `history`, `usage`); with `history`: `kind?`, `projectId?`, `status?`, `source?`, `from?`, `to?`, `page?`, `pageSize?`, `sort?`, `order?` |
| `run_server_backup` | write | – |
| `verify_server_backup` | write, idempotent | `id` |
| `delete_server_backup` (confirm) | destructive | `id` |
| `preview_server_backup_retention` | read-only | `retention?` |

- **`get_server_backups`**: one read of the backups, by `part` (default `status`). History filters with another part answer `400 bad_request`.
  - `status`: the progress of a running backup, the last run and the next one, settings (never the passphrase), targets, the backup disk and warnings. Call it after `run_server_backup` to follow the run.
  - `archives`: every server backup archive, newest first, with size, encryption, compression, targets and the last verification.
  - `restore`: the state of a restore from the Studio: maintenance mode, the running restore and its phase, one waiting for the next start, the last result (with the safety backup), and whether Separe can restart itself.
  - `projects`, `history` (paged: `pageSize` at most 200) and `usage`: the hub's Projects, History and Space pages.
  - `environment.s3Local` says whether the S3 bucket is on this server; `environment.s3MediaInUse` what backups make of its files.
  - The warnings `media_no_copy` and `media_copy_same_disk` mean the media have no copy off the server. Each has a hint ([Media in S3](../../self-hosting/server-backups.md#media-in-s3)).
  - A warning is `{ code, message, hint?, at? }`. `at` is the moment it is about, as an ISO time: `stale` has the start of the last successful backup there, not in its message.
- **`run_server_backup`**: starts a backup and returns at once with the run id. `409 backup_running` while one runs.
- **`verify_server_backup`**: reads the archive back, checks every checksum and opens the databases. The result is recorded on the archive.
- **Settings**: the `backups` section of [`get_settings` / `update_settings`](settings.md#settings) with `scope: "instance"`. Reading it is the backup status, like `get_server_backups`.
  - Keys: `frequency`, `time`, `weekday`, `retention`, `media`, `s3Media`, `compression`, `projectCompression`, `encrypt`, `includeSecretKey`, `notify`, `diskWarnPercent` and `localEnabled`.
  - `s3Media`: `auto` (default: a full copy when the bucket is on this server), `manifest` or `copy`.
  - Only the keys you send change. `400 invalid_backup_settings` carries a hint.
  - The passphrase is set by a person (Studio or `SEPARE_BACKUP_PASSPHRASE`), so `encrypt: true` works once one exists.
- **`preview_server_backup_retention`**: what the next prune keeps and deletes, and the space it frees. Call it before changing `retention`.
- **One project's switch**: the `backups` section in scope `project`, on that project: `update_settings { section: "backups", value: { enabled, reason? } }`. Instance admins only.
  - `enabled: false` turns the project's manual and scheduled snapshots off. Its admins see the `reason`.
  - Safety snapshots and the server backups still include the project.
- Targets: `call_api` on `/v1/instance/backups/targets`.
- There is no tool that starts a restore: a person does it in the Studio (with the password and a typed confirmation), or with `separe-server backup server restore` on the server.

## Instance

Group `instance`. The plugin tools are in `plugins.config`.

Only personal agent tokens of instance admins, with `admin` and without an organization scope, get these tools. Project and organization tokens never do. The exceptions are `list_plugin_catalog`, which every credential may call, and the read-only operations tool that an `ops` [instance token](policies.md#instance-tokens) gets too (`get_instance_status`).

| Tool | Annotations | Arguments |
|---|---|---|
| `get_instance_status` | read-only, idempotent | `part?`, `checks?` (check ids), `refresh?` |
| `list_plugin_catalog` | read-only | `name?`, `detail?` |
| `get_plugin` | read-only | `name`, `detail?` |
| `get_plugin_settings`, `update_plugin_settings` with `scope: "instance"` | see [Plugin settings](#modules-and-plugins) | `scope`, `plugin`, `section`, `values`, `dryRun?` |
| `set_user_role` (confirm to remove) | destructive, idempotent | `id`, `scope`, `projectId?` or `organizationId?`, `role?` or `roleId?` |
| `list_user_sign_ins` | read-only | `id`, `page?`, `pageSize?` |
| `read_user_ai_preferences` | read-only | `id`, `reason` |
| `list_sign_ins` | read-only, idempotent | `range?`, `from?`, `to?`, `filters?`, `exclude?`, `summary?`, `page?`, `pageSize?` |
| `list_ai_models` | read-only, open world | `provider`, `secrets?`, `q?`, `vision?`, `page?`, `pageSize?` |

**`list_sign_ins`** is the security log's Sign-ins ([Sign-ins and live traffic](../../self-hosting/security.md#sign-ins-and-live-traffic)): every sign-in attempt on the server, unknown accounts included, newest first.

- `filters` and `exclude` take the dimensions of the [HTTP filters](../http-api/operations.md#security-log) as arrays: `{ "result": ["unknown_account", "locked"], "ip": ["203.0.113.0/24"] }`. An unknown dimension is `400 bad_request` with the list.
- Each event is brief: time, result, method, account, address, country, client, the sentence, and the count of folded repeats.
- `summary: true` returns the totals, the timeline and the top addresses, countries, accounts and user agents instead.
- `list_user_sign_ins` is the sessions of one user; `list_sign_ins` is every attempt, also on accounts that do not exist.

Everything else at the instance (users, invitations and sessions, installing and testing plugins, the site address and project hosts, database maintenance, file moves) is `call_api` on `/v1/instance/…`, for the same instance admin credentials. The calls keep the route's checks and audit; `DELETE`, `PUT`, `PATCH` and the destructive `POST`s need `confirm: true` ([call_api](call-api.md#instance-routes)), and `dryRun: true` works where the route has a dry run. `describe_api { filter: "/v1/instance" }` lists the routes, and `describe_api { route }` gives the body, an example and the docs of one. The sections below name the route for each task.

The instance settings (AI with its trace export, email, sessions, logging, backups, modules, embeds, search engines) are sections of [`get_settings` / `update_settings`](settings.md#settings) with `scope: "instance"`. These tools also take `scope: "instance"`:

- `test_ai` ([AI](ai.md#ai));
- `get_firewall`, `update_firewall`, `test_firewall` ([Instance firewall](#instance-firewall));
- `list_tokens`, `create_token`, `revoke_token` ([admin.tokens](project-admin.md#admintokens)).

### Instance status

**`get_instance_status`** `{ part?, checks?, refresh? }` is one read of how the server stands.

- Without `part` it is a summary: one line per part with its state. A part you may not read answers `{ error, hint }` in its place.
- `part` returns that part in full. A refused part is then the error itself.
- Each part is the route the Studio reads, called as the credential, so the route decides. An `ops` instance token reads `health`, `maintenance`, `modules`, `database`, `updates` and `file_moves`.
- `refresh: true` with `part: "updates"` checks the registry now. The agent policy judges that call as a write.
- Check from outside reaches the internet and stays a separate call (`call_api` `POST /v1/instance/site-address/check-outside`).

The parts:

- `health`: the checks of `separe doctor`, run by the server on itself without outbound calls. Same as [`GET /v1/instance/doctor?offline=1`](../http-api/operations.md#caching-and-metrics). Each check has `status` (`ok`, `warn`, `fail`, `skip`), its `area`, a message and a one-line `hint`; one that warns or fails also says `why` it matters, the Studio `screen` that fixes it and the `commands` to run ([The report](../../self-hosting/install-and-configure.md#the-report)). `checks` narrows them. The email transport and the AI key are not verified here: use `update_settings` with `verify: true` in a dry run, and `test_ai { scope: "instance" }`. Fixes are host operations: report them to a person.
- `setup`: where the setup of the server stands, same as [`GET /v1/instance/setup`](../http-api/operations.md#site-address).
  - `checklist` is what is left, from the server's real state: `site_address`, `email`, `project` (the first one) and `backups`. Each item has `done`, a `detail`, the guide and the `tools` to use.
  - Do the open items: the site address (`call_api` `PUT /v1/instance/site-address`); `update_settings` with `scope: "instance"` and `section: "email"`, then `send_test_email`; `create_project`; `update_settings` with `scope: "instance"` and `section: "backups"`.
  - Items are never marked by hand. They are done when the server is set up.
  - `active` and `steps` describe the Studio's first-run wizard, which only asks for the site address (step `site`).
- `storage`: the database and the media storage, no credentials. Same data as [`GET /v1/instance/storage`](../http-api/operations.md#caching-and-metrics).
  - Database: SQLite or Postgres, its location with the password redacted, reachability, latency, applied migrations, read cache hits and Postgres round trips.
  - Media: the local directory or S3 bucket, prefix, endpoint and local cache size.
  - Moving backends is the host command `separe instance move` ([Storage](../../self-hosting/storage.md)).
- `site_address`: the address of this server, same as [`GET /v1/instance/site-address`](../http-api/operations.md#site-address). `source` is `env` (`SEPARE_PUBLIC_URL` locks it; `lockHint` says how to unlock), `stored` or `default`. Also `previous` (the old address and until when it redirects), `pending`, the media host, `serverIps`, `tls` (`onDemand`, `staging`), `projectHosts` (the base domain of project hosts) and `reachProbe` (the probe of Check from outside, `url`, `""` when off).
- `maintenance`: the maintenance actions of the main database and `analytics.db`: what each does and locks, `estimateSeconds`, `heavy`, `available` and `unavailable` (why not now), `lastRun` and the CLI command. Also `running` (with `progress`) and `recent`. Same as [`GET /v1/instance/database/maintenance`](../http-api/operations.md#database-statistics). Run one with `call_api` `POST /v1/instance/database/maintenance` ([Storage, email and AI](#storage-email-and-ai)).
- `modules`: every module, with its state for the instance. See [Modules](../../self-hosting/modules.md).
  - The modules: `ai`, `agents`, `forms`, `automations`, `firewall`, `translation`, `analytics`, `profiles`, `calendar`, `comments`, `discussions`, `notes`, `feeds`, `type_locks`, `magic_link`, `reach_probe`, `client_details`.
  - Each has `enabled`, `source` (`default` or `instance`), `title`, `summary` (one line), `description`, `category`, `docs` (its guide) and `requires` (`agents` needs `ai`).
  - `whenOff` says what keeps working while it is off. `offSummary` is one or two sentences to tell the person before turning it off.
  - `defaultOn` is true for `ai`, `forms`, `discussions` and `type_locks`.
  - Also `stored`, the map the server saved, and `categories` (`[{ id, title, description }]` in display order).
  - Modules are parts of the core. Plugins are listed by `list_plugin_catalog`. `get_project_context` returns `modules` for one project, for every credential.
- `database`: read-only statistics of every database, Server admin › Database & storage for agents ([Database statistics](../../self-hosting/database.md)): the engine and version, the location with the password masked, the files and settings, sizes by area, every table with rows, data and index bytes and its share (largest first), totals, migrations, media, the data directory, disk space and the last integrity check. Never rows. Same as [`GET /v1/instance/database`](../http-api/operations.md#database-statistics); `refresh: true` measures again (otherwise the last minute's measurement).
- `updates`: whether a newer Separe release exists, from the cached daily check of the npm registry (one anonymous request a day, no instance id). Same as [`GET /v1/instance/updates`](../http-api/operations.md#instance-updates). `status` is `ok`, `unavailable` (no update source, not an error) or `off` (`SEPARE_UPDATE_CHECK=0`); also `current`, `latest`, `updateAvailable`, `versions` (newest first, each with `kind`, `deprecated`, the release notes `url` and `notes`), `summary` and `install` (`method`, `dir`, `installer`, `hostCommand` and the exact `steps`; on a Docker server by the install script `sudo separe-server upgrade --version v<x>`). `refresh: true` checks now, at most once a minute (`429 rate_limited`). The server never updates itself: tell the person the steps; on an npm install `npx separe-server upgrade --dry-run` comes first.
- `file_moves`: the file moves that wait. Files follow the visibility of their documents; a move that fails is retried on its own for about a day ([When a file move fails](../../guides/access-control/private-content.md#when-a-file-move-fails)). `status`, `message`, `hint`, `summary` and `jobs`; `stillPublic: true` on a job means a file of a document that became private can still be public: treat it as urgent. Same as [`/v1/instance/file-moves`](../http-api/operations.md#file-moves).

### Site address and setup

- **The site address**: `call_api` `PUT /v1/instance/site-address` with `body: { url, graceDays?, skipChecks?, skipCertificate? }` moves the server to a new address. Call it with `dryRun: true` first and tell the person what it returns:
  - `affects`: sign-ins, OAuth-connected agents, the MCP URL, CORS origins, webhooks and settings that name the old address, stored media URLs;
  - `checks`: DNS and the token round-trip. On failure `cause` is `no_dns`, `wrong_a`, `stale_aaaa`, `cloudflare`, `firewall`, `refused`, `other_server` or `unreachable`, and `hint` says what to change. `tlsByProxy: true` means a proxy in front redirected port 80 to HTTPS and holds the certificate: pass `skipCertificate: true` with the change.

  Then call it with `confirm: true`: it checks again, gets the certificate, switches, and the old address redirects for `graceDays` (default 30). Errors: `422 site_address_unreachable`, `502 site_address_certificate_failed`, `409 site_address_locked`. See [Site address](../../self-hosting/site-address.md).

  No password is needed: the agent's token belongs to an instance admin, and `confirm: true` is the go-ahead. The Studio asks a person for the password instead ([Confirm a change with your password](../../self-hosting/site-address.md#confirm-a-change-with-your-password)). The same holds for the base domain and the reach probe.
- **The base domain**: `call_api` `PUT /v1/instance/site-address/base-domain` with `body: { baseDomain }` turns [project hosts](../../self-hosting/project-hosts.md) on or off. With `api.example.com`, each project's API also answers at `https://<projectId>.api.example.com/v1`. Call it with `dryRun: true` first and tell the person what it returns:
  - `check`: whether the wildcard record `*.<domain>` resolves to this server, with a `hint` when it does not;
  - `warnings`: project ids that are not host names, and a site address under the base domain.

  Then call it with `confirm: true`. `baseDomain: null` turns project hosts off: websites that use them stop working. Errors: `422 invalid_base_domain`. `get_instance_status { part: "site_address" }` shows the current value as `projectHosts`.
- **Check from outside**: `call_api` `POST /v1/instance/site-address/check-outside` with `body: { url? }` asks the reachability probe on the internet to fetch a check token (valid for 10 minutes) from `http://<host>/.well-known/separe-check/<token>`, over IPv4 and IPv6. Same as [`POST /v1/instance/site-address/check-outside`](../http-api/operations.md#site-address).
  - It finds what the server's own check cannot see: a cloud firewall that blocks port 80, an `AAAA` record that goes nowhere, another server that answers.
  - Call it only when the person asks. The probe learns the host name and, by resolving it, the server's IP address. It stores nothing.
  - `url` defaults to the current site address. A new domain can be checked before the site address changes.
  - `results` has one row per family with `ok` (`null`: not tested: no record of that family, the probe has no IPv6 route `probe_no_ipv6`, or its limit for that address `rate_limited`), `status`, `tokenMatched`, `error`, `title` and `hint`. Tell the person the `title` and `hint` of each row.
  - Errors: `409 reach_probe_off`, `422 reach_probe_local`, `429 reach_probe_rate_limited`, `502 reach_probe_unavailable`, `502 reach_probe_refused`. Guide: [Check from outside](../../self-hosting/site-address.md#check-from-outside).
- **The probe**: `call_api` `PUT /v1/instance/site-address/reach-probe` with `body: { url }` sets which probe Check from outside asks. `url` is an `https` probe URL, `"default"` for `https://separe.dev/api/reach/`, or `""` or `"off"` to turn the check off. Tell the person which probe it is, then call it with `confirm: true`. No password is needed, as for the site address. Errors: `422 invalid_reach_probe`.

### Modules and plugins

- **Turning modules on or off**: the `modules` section of [`update_settings`](settings.md#settings) with `scope: "instance"`.
  - `value: { "<module>": true | false }` changes those modules. The others keep their state.
  - `null` puts a module back to its default: `ai`, `forms`, `discussions` and `type_locks` on, the others off.
  - `mode: "replace"` stores exactly the given map. Modules left out go back to their default.
  - Per organization: the sections `modules` and `plugins` in scope `organization`, `{ "<name>": false }`. An organization only turns things off for its projects.
  - Per project: the `modules` section in scope `project` (`PATCH /v1/projects/:pid/modules`).
  - Plugins have the same switch: the `plugins` section at each scope.
  - On the host, without the Studio: `separe-server instance on|off <module>` ([CLI](../cli/server.md#instance)).
- **`list_plugin_catalog`** `{ name?, detail? }`: the [plugin catalog](../plugin-catalog.md#the-catalog). Group `plugins.config` (toolset `instance`). Every credential may call it.
  - Without `name`, each plugin comes as a summary: `name`, `title`, `version`, `category`, `origin`, `status`, `instance`, `install`, `health`, the count of `tools` and `projects`, `changelog`.
  - `name` or `detail: true` returns the whole entries: every installed plugin from its manifest, with permissions, network hosts, extension points, MCP tools, skills, the instance switch and load errors.
  - Instance admins also get the projects where it is on.
- **Turning plugins on or off**: the `plugins` section of [`update_settings`](settings.md#settings) at every scope, the same value `{ "<name>": true | false | null }`: `scope: "instance"` (instance admins; `null` puts a plugin back to its default, on), `scope: "organization"` (an organization only turns plugins off) and the project (project admins; `force` and `dryRun` for the types-in-use check). Reading lists each plugin with `enabled` and `source`, and `stored`.
- **`get_plugin`**: group `plugins.config`, instance admins. What Server admin › Modules & plugins › <plugin> shows. Same as [`GET /v1/instance/plugins/:name`](../http-api/schema-and-structure.md#plugins-and-taxonomies):
  - the catalog entry: `origin`, `install.installable` / `uninstallable`, tools with titles, permissions, hosts with their purposes, and `llm`;
  - `readme` (`{ chars }`), the newest `changelog` entry (`more` counts the others) and the options schema's `keys`; `detail: true` returns the README as Markdown, every changelog entry and the whole options schema;
  - the instance options: which secrets are set (never their values), `lockedByConfig` and `instanceOnly`;
  - the server LLM status when the plugin needs one, where it is on, health and recent errors;
  - `settings`: its settings pages, `scope` instance (Server admin › Plugin settings) or project. Read and change them with `get_plugin_settings` and `update_plugin_settings`.
- **Installing a plugin**: `call_api` `POST /v1/instance/plugins/<name>/install` (group `plugins.config`, instance admins) installs a first-party plugin that ships with the server (`origin: "bundled"`, `install.installable`) at once, without a restart. See [Install a bundled plugin from Server admin](../../extending/plugins.md#install-a-bundled-plugin-from-server-admin).
  - Call it with `dryRun: true` first, and tell the person what it uses (`preview`: permissions, hosts, the server LLM). Then call it with `confirm: true`.
  - Errors: `404 plugin_not_bundled`, `409 plugin_installed_by_config` (the config file wins) and `409 plugin_builtin`.
  - Projects then turn it on with `update_settings { section: "plugins", value: { "<name>": true } }`.
- **Uninstalling a plugin**: `call_api` `POST /v1/instance/plugins/<name>/uninstall` with `body: { force? }` (dry run first, then `confirm: true`) uninstalls a plugin installed in Server admin, at once and in every project. Its settings are kept.
  - `409 plugin_types_in_use` while schemas use its types. `force: true` uninstalls anyway.
  - `409 plugin_installed_by_config` and `409 plugin_builtin`: turn those off with `update_settings { scope: "instance", section: "plugins" }`.
  - `restartRecommended: true` when its cleanup was not clean.
- **Plugin settings** (`get_plugin_settings`, `update_plugin_settings`; group `plugins.config`): the one read and write path for plugin options, one settings page at a time ([Plugin and AI tools](plugins.md#plugin-and-ai-tools) for the project). `scope: "instance"` (instance admins) reaches the server's pages, Server admin › Plugin settings: the plugin's instance-only options (the ones its manifest lists in `instanceOnlyOptions`, such as the provider, API keys and server limits). Every other option is set per project. See [Instance options and secrets](../../extending/plugins.md#instance-options-and-secrets).
  - `update_plugin_settings { scope: "instance", plugin, section, values }` changes only the keys you send, and they must be on that page; `null` resets a key to its default. Call it with `dryRun: true` first, then `confirm: true`.
  - A secret is a string to set, `null` to remove, left out to keep. Secrets are sealed with `SEPARE_SECRET_KEY`, never returned, and masked in the audit log.
  - Errors: `422 plugin_option_set_by_config` for keys the server's `separe.config.*` sets, `422 invalid_options` (a key that is not on the page), `409 plugin_not_active` while the plugin is off for the server, and `403 forbidden` for a credential that is not an instance admin's.
  - Turning a plugin on or off is the `plugins` section of `update_settings`, at every scope.
- **Testing a plugin**: `call_api` `POST /v1/instance/plugins/<name>/test` with `body: { project? }` (instance admins) runs the plugin's read-only check (manifest `test`) as you, in the named project or the first one where the plugin is on. Returns `{ ok, status, ms, project, title, summary, hint, result }`. Errors: `404 plugin_test_unavailable` and `409 plugin_not_enabled`.

### Users

- **One user**: `call_api` `GET /v1/instance/users/<id>` returns one user as Server admin › Users shows them: status, instance admin, two-factor, password set, the number of sessions, `projects` (with `role`, `roleId`, `roleName`), `organizations` (with `role`) and `agentAccess` (`{ tokens, apps }`, the personal agent tokens and connected apps the user holds). ([HTTP API](../http-api/accounts.md#users)).
- **Changing a user**: `call_api` `PATCH /v1/instance/users/<id>` with `body: { name?, status? }` and `confirm: true` renames a user, or disables or enables them (`status`). Disabling pauses the user's agent credentials; it does not revoke personal agent tokens (an OAuth client that refreshes meanwhile loses its grant). Revoking another person's agent tokens and connected apps is for people ([Account recovery](../http-api/ai.md#account-recovery)).
  - Changing anyone's email address (with the address, Forgot password hands over the account), setting passwords, and promoting or demoting instance admins are for people (`403 human_required`).
  - Re-enabling a disabled instance admin needs a person's step-up confirmation (`403 step_up_people_only` for agents).
- **`set_user_role`** `{ id, scope, projectId? | organizationId?, role? | roleId? }`: a user's membership of one project or one organization.
  - `scope: "project"` with `projectId`: adds the user to the project with a built-in `role` or a custom `roleId` of that project, or changes their role there. It uses the [members routes](../http-api/projects.md#members) as the instance admin. A project keeps at least one owner (`400` with a hint).
  - `scope: "organization"` with `organizationId`: adds the user to the organization (`member` or `developer`), or changes their organization role. Granting or removing `administrator` is for people (`403 human_required`).
  - A user without a password yet gets an invitation (`member: null`, `invitation`).
  - `role: null` removes the membership and needs `confirm: true`. The account stays. Removing a user from an organization also removes them from its projects.
  - The last owner and the last administrator cannot be removed.
- **`list_user_sign_ins`**: the user's [sign-in history](../http-api/accounts.md#sign-in-history), paged: `signIns` with time, `result`, `method`, IP (in the instance IP mode), `device`, `country` and `session`. Also the active `sessions`: device, IP, country, method, created and last seen.
- **`read_user_ai_preferences`**: a user's AI preferences and the proposals waiting for them, for a support request or an abuse report. `reason` (3 to 300 characters) is recorded as `user.ai_preferences_read`, and the user sees who read them, when and why in Account › AI ([When an instance admin reads them](../../guides/ai-instructions.md#when-an-instance-admin-reads-them)).
- **Signing a session out**: `call_api` `DELETE /v1/instance/users/<id>/sessions/<session>` with `confirm: true` signs the user out of one session. Ids come from `list_user_sign_ins`. `404` for an unknown one.
- **Users**: `call_api` `GET /v1/instance/users` lists every account with status, two-factor, `projectCount`, `projectRoles` (projects per role, highest first), `organizationCount` and `organizations` (id, name and role).
  - `q` searches email and name. `status` is `invited`, `active` or `disabled`. `admins: true` lists instance admins only.
  - The query `projectId` and `organizationId` (comma-separated ids) narrow the list to members of any of those projects or organizations. Both together match members of both.
  - It takes `page`, `pageSize`, `sort` and `order` in the query. `sort` also takes `projects` and `organizations`.
- **Inviting**: `call_api` `POST /v1/instance/invitations` with `body: { email }` invites a person to the instance. The invite link is never returned to agents.
  - `body: { emails }` invites up to 100 addresses. Call it with `dryRun: true` first: each address gets a status (`invite`, `member`, `invited`, `invalid`, `disabled`, `rate_limited`).
  - Instance admin invitations (`isInstanceAdmin: true`) are sent by people. An agent gets the dry run only.
- **Several accounts at once**: `call_api` `PATCH /v1/instance/users` with `body: { userIds, status: "disabled" }` (or `"active"`) and `dryRun: true` first, then `confirm: true` ([Bulk changes of accounts](../http-api/accounts.md#bulk-changes-of-accounts)).
  - All or nothing: an unknown id, your own account or the last active instance admin blocks the change, and the dry run lists every problem.
  - `role: "instance-admin"` or `"user"` changes instance admin rights. That is for people (`403 human_required`).
- The instance activity log is `list_activity { scope: "instance" }` ([Activity](automations-and-analytics.md#activity)).

### Storage, email and AI

- **Database statistics**: `get_instance_status { part: "database" }` ([Instance status](#instance-status)).
  - It never returns rows. A person reads them with `sqlite3` or `psql` on the server ([Read the tables](../../self-hosting/database.md#read-the-tables)).
  - Measurements are reused for a minute; `refresh: true` measures again.
  - Maintenance: `get_instance_status { part: "maintenance" }` lists the actions; the call below runs one.
- **Database maintenance**: `call_api` `POST /v1/instance/database/maintenance` with `body: { action, database?, wait? }` runs one light action ([Maintenance](../../self-hosting/database.md#maintenance)).
  - SQLite: `optimize`, `analyze`, `quick-check`, `integrity-check`, `incremental-vacuum`. Postgres: `analyze`, `vacuum` (`VACUUM (ANALYZE)`), `integrity-check`.
  - Call it with `dryRun: true` first and tell the person the estimate, what it locks and any `problems`. Then call it with `confirm: true` (for `call_api` and in the body).
  - It waits up to `wait` seconds (default 30) and returns `{ run }`: `status` `ok`, `problems` (a check found some, in `run.result.problems`), `failed` or `running` (poll `get_instance_status { part: "maintenance" }`).
  - Heavy actions (SQLite `vacuum` and `reindex`, Postgres `reindex` and `vacuum-full`) are refused with `403 step_up_people_only`: a person runs them in Server admin › Database & storage › Maintenance or with `separe-server database` on the server.
  - One action at a time per server: `409 maintenance_busy` otherwise.
  - While a person runs a heavy SQLite action, changes answer `503 maintenance_in_progress` (saving is paused; reading goes on): wait for `Retry-After`, do not retry in a loop.
  - Only personal agent credentials of instance admins run it; an `ops` instance token does not.
- **Storage backends**: `get_instance_status { part: "storage" }` ([Instance status](#instance-status)).
- **Server email** (the `email` section, scope `instance`): how the server sends account emails, and the mail of projects on "Server default". Same as [`GET` and `PATCH /v1/instance/email`](../http-api/email.md#server-email). The account-email log is `call_api` `GET /v1/instance/email/messages`. Reading returns:
  - `source`: `stored` (saved in Server admin › Email) or `default` (the dev inbox on a localhost server, the server log elsewhere);
  - the settings, and which credentials are set (never their values);
  - the transport in effect, `problem` and the available kinds;
  - the last 24 hours of account emails by status.
- **Changing the server email**: `update_settings { scope: "instance", section: "email", value, dryRun?, confirm }`. It applies at once. Keys left out keep their value. See [Server email](../../self-hosting/email.md#server-email-for-agents).
  - `value` keys: `kind`, `fromName`, `fromAddress`, `replyTo`, `smtp` (`{ host, port, security, username, timeoutSeconds, authMethod }`), `postmark` (`{ stream }`), `ses` (`{ region, accessKeyId, configurationSet }`), `mailgun` (`{ domain, region }`), `password`, `apiKey`, `serverToken`, `secretAccessKey`, `verify` and `testTo`.
  - `password` is the SMTP password. `apiKey` is the key of `resend`, `mailgun`, `sendgrid` or `brevo` (pass `kind` with it). `serverToken` is Postmark's, `secretAccessKey` Amazon SES's. These four are kept out of the audit log.
  - Call it with `dryRun: true` and `verify: true` in the value first. That connects to the SMTP server or calls the provider without sending. The answer's `verify` has `status` (`ok` or `warn`) and `steps`: report them ([Steps of a check](../http-api/email.md#steps-of-a-check)). A failure is `422 email_transport_invalid`, with the steps in `details.steps` (the failing step's `message` and `hint`), the server's answer in `details.response` and the fix in `hint`.
  - Then call with `confirm: true` and `verify: true` to save.
  - `testTo` sends a real test email: ask the person for the address.
- **Session timeouts** (the `sessions` section, scope `instance`): how long Studio sign-ins last. Same as [`GET` and `PATCH /v1/instance/sessions`](../http-api/accounts.md#sessions). Reading returns:
  - `settings`: `idleMinutes` (a session without Remember me ends after this long without activity; default 720), `rememberDays` (a remembered session; default 30), `maxDays` (every session, from sign-in; default 90) and `stepUpMinutes` (how long "Don't ask again" in the Studio's "Confirm it's you" dialog lasts; default 60, 0 = not offered);
  - `source` per value: `stored` (Server admin › Sign-in methods › Sessions) or `default`;
  - `defaults` and `ranges`.
- **Changing the session timeouts**: `update_settings { scope: "instance", section: "sessions", value: { idleMinutes?, rememberDays?, maxDays?, stepUpMinutes? }, dryRun?, confirm }`.
  - Values left out keep their value. `null` restores a default.
  - `stepUpMinutes` is 0 (off; ends every running one) or 5 to 480. A lower value shortens the running ones. Only people confirm in the Studio, so this changes nothing for you. Ask the person before you lengthen it ([Don't ask again](../../self-hosting/security.md#dont-ask-again)).
  - Call it with `dryRun: true` first, then with `confirm: true`.
  - A change applies at once to every session: a shorter timeout can sign people out. They keep their unsaved edits on their device.
  - `422 invalid_session_settings` for a value out of range.
  - Agent credentials (personal agent tokens, OAuth grants) are not sessions and never time out with inactivity.
- **Logging** (the `logging` section, scope `instance`): what this server logs. Reading returns:
  - `activity`: the instance's own activity settings (retention, archive, categories, `ip` of instance and organization events);
  - `limits`: the most projects and organizations may log, as [`GET /v1/instance/logging`](../http-api/activity-and-analytics.md#activity), with `stored` and `defaults`.
- **Changing the logging**: `update_settings { scope: "instance", section: "logging", value: { activity?, limits? }, confirm }`. `activity` merges into the instance's activity settings; `limits` replaces the limits (`null` resets them).
  - Lowering a limit applies at once: stored project settings above it are read as the limit.
  - Read the values first, then call with `confirm: true`.
- **Server AI** (the `ai` section, scope `instance`; providers and fallbacks): the server's LLM (Server admin › AI). AI actions, saved AI instructions, AI automation steps, AI translation and plugins such as AI Assets use it. Same as [`GET` and `PATCH /v1/instance/ai`](../http-api/ai.md#server-llm). Reading returns:
  - `source`: `stored`, or `default` (none);
  - `settings.providers`: id, kind, base URL, effort, OpenRouter attribution and custom header names;
  - `settings.models`: the default chain: the main model first, then the fallbacks, with `vision` and prices;
  - `settings.purposes`: a chain per purpose (`assistant`, `translation`). A purpose left out uses the default chain;
  - which keys and header values are set (never their values);
  - the models in effect (`effective.chain`, `effective.canSeeImages`), what each purpose uses (`effective.purposes`) and `problem`.
- **Changing the server AI**: `update_settings { scope: "instance", section: "ai", value, dryRun?, confirm }`. It applies at once. See [Server AI](../../guides/ai/operations.md#for-agents).
  - `value` keys: `providers`, `models`, `purposes` and `secrets`. Plus `verify`. Any other key is `422 invalid_llm_settings`, with the shape in the hint.
  - `providers` and `models` replace their lists: the main model first, then fallbacks tried in order on provider errors.
  - `secrets` is `{ <provider id>: { apiKey, headers: { <name>: <value> } } }`.
  - `purposes` is `{ assistant?: [models], translation?: [models] }`, a model per purpose ([A model per purpose](../../guides/ai/models.md#a-model-per-purpose)). A list replaces that purpose's chain, and `null` clears it. Each entry names an existing provider id. An unknown purpose or provider is `422 invalid_llm_settings`, with a hint.
  - A key goes in `secrets` under its provider id. `providers: []` turns the server AI off.
  - Secrets left out are kept while a provider's kind and base URL stay the same.
  - Call with `dryRun: true` and `verify: true` in the value first. That makes one tiny call per model, also of each purpose's chain. A failure is `422 llm_test_failed`, with every model's result in `details.results` and the fix in `hint`. Then call with `confirm: true`.
  - `apiKey` and `secrets` are kept out of the audit log.
- **Testing the server AI**: `test_ai { scope: "instance" }` ([AI](ai.md#ai)). `results[]` holds each model's time, short answer and usage. `purposes.<purpose>.results[]` holds the same for each purpose with a chain of its own.
- **`list_ai_models`**: a provider's models ([`POST /v1/instance/ai/models`](../http-api/ai.md#server-llm)), to pick ids for the instance `ai` section. It is free, and it proves the key.
  - `provider`: a saved provider id, or `{ kind, baseUrl?, referer?, title?, headers? }`. `secrets`: `{ apiKey, headers }`, kept out of the audit log.
  - Each model has `vision`, prices per million tokens and the context length when the provider says (Anthropic, OpenRouter).
  - `q` filters by id or name. `vision: true` keeps models that accept images.
  - `422 llm_models_unavailable` when the key is refused or the endpoint has no list.

### Health and updates

- **Health and updates**: `get_instance_status` with `part: "health"` or `part: "updates"` ([Instance status](#instance-status)). `updates.updater` has the [updater](../../self-hosting/updater.md): whether it is installed and answers, the running or last update with its log, and the history.
- **Updating the server**: [`start_update`](#start_update).

#### start_update

Updates this server to a newer release through its [updater](../../self-hosting/updater.md) (Docker installs by the install script, with `--with updater`). Instance admins' agent credentials only. Annotations: `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`.

```json
{ "version": "0.201.0", "dryRun": true }
```

- **`version`** (required): one of `get_instance_status { part: "updates" }` `versions[].version`, newer than the running version.
- **`dryRun: true`**: the updater checks the release against the official channel (npm with provenance, the tag, the installer's SHA-256) and returns `{ dryRun: true, plan: { version, from, release, steps } }`. Nothing changes, and no approval is needed.
- **Without `dryRun`**: the call always waits for a person's approval in **Server admin › Approvals**, whatever the credential's agent policy. The answer is `approval_required` with the approval's id; `list_approvals { id }` has the result once someone decided. After the approval, the answer is `{ job }`.
- Follow the update with `get_instance_status { part: "updates" }`: `updater.job.phase`, `outcome` and `log`. The server restarts during the update, so calls fail for a minute.
- Before you ask for an update, read what changes: `call_api` `GET /v1/instance/updates/notes?version=<x.y.z>` has the breaking changes and the Upgrade notes. Tell the person about them.
- Errors: `updater_not_installed` (the hint has the command that adds it), `updater_unreachable`, `update_not_newer`, `update_unknown_version`, `update_in_progress`, `update_rate_limited`, `release_not_found`, `release_unverified` ([Updater error codes](../http-api/error-codes/operations.md#updater-error-codes)).
- **Retrying file moves**: `call_api` `POST /v1/instance/file-moves/retry` with `body: { ids? }` tries the waiting file moves (`get_instance_status { part: "file_moves" }`) again now. Call it with `dryRun: true` first. It does not fix the cause: when `error` names the storage, tell the person what to change on the host.
  - It is for instance admins; an `ops` instance token reads the moves only.
- **Instance tokens**: `list_tokens`, `create_token` and `revoke_token` with `scope: "instance"` ([admin.tokens](project-admin.md#admintokens)). `create_token` returns the secret once: give it to the person.

### Instance firewall

Group `instance.firewall`, covered by `instance` in policies. So the "Ask before admin changes" preset asks a person first. Offered while the firewall module is on.

The settings, the bans and the test console are `get_firewall`, `update_firewall` and `test_firewall` with `scope: "instance"` ([Firewall](#firewall)). `get_firewall { scope: "instance" }` also reads the curated lists: `listEntries` (every entry), `listSources` (the [public list sources](../../self-hosting/firewall.md#public-list-sources) with licence and link, which are selected, `SEPARE_FIREWALL_LISTS_URL`, the last check, the pending check and the last apply) and `listHistory` (the lists' activity log, `historyLimit` entries, default 20). One tool writes them.

| Tool | Annotations | Arguments |
|---|---|---|
| `update_firewall_lists` (confirm unless `dryRun`) | destructive, open world | `sources?`, `dryRun?`, `checkId?`, `full?`, `document?`, `reset?`, `force?` |

- **`update_firewall_lists`**: changes the [curated lists](../../self-hosting/firewall.md#curated-list-updates) without a release. One call does one thing:
  - `sources`: chooses the public sources, `["ai-robots-txt", "crawler-user-agents"]`, one of them, or `[]`. The lists change only when a check is applied. Not with `dryRun`.
  - `dryRun: true` (no other action): the check. It makes network requests: it downloads the selected sources and `SEPARE_FIREWALL_LISTS_URL` when set, normalizes them, runs the safety check and returns `checkId`, the diff per list (each entry with `source` and `category`), counts, source versions, skipped entries with reasons and `upToDate`. Lists are cut to 50 entries unless `full: true`. Nothing is applied.
  - `checkId` with `confirm: true`: applies that check, within an hour (`409 firewall_lists_check_expired` otherwise).
  - `confirm: true` alone: checks and applies in one go. `400 firewall_lists_url_missing` when no source is selected and no URL is configured.
  - `document`: a lists document (`force` accepts a version that is not newer than the active one); `dryRun` shows the entries added and removed.
  - `reset: true`: back to the built-in lists; `dryRun` shows the change.

Live traffic and blocking ([Live traffic](../../self-hosting/firewall.md#live-traffic)):

| Tool | Annotations | Arguments |
|---|---|---|
| `list_traffic` | read-only, idempotent | as `list_sign_ins`, and `all?`, `client?`, `account?` |
| `block_client` (confirm unless `dryRun`) | destructive | `target`, `scope?`, `duration?`, `reason?`, `mode?`, `dryRun?` |
| `unblock_client` (confirm unless `dryRun`) | destructive, idempotent | `target`, `scope?`, `dryRun?` |

- **`list_traffic`**: firewall decisions, probes of secret paths, refused requests, bans and sign-ins, with the same filters as `list_sign_ins`.
  - `all: true` lists every request of the analytics request log instead.
  - `client: "203.0.113.66"` returns that client instead of a list: counts, network, host name, place, the accounts it tried, its user agents, its bans and the rules that name it. `account` adds the other addresses that tried that account.
- **`block_client`**: `duration` `1h`, `24h` (the default) or `7d` bans the target; `permanent` adds it to the scope's `blocked-clients` rule. Call it with `dryRun: true` first: the answer has `preview` (what the block would have matched in the last 24 hours) and `effective`. When the scope's firewall is off, `effective` is `false` and nothing is refused until `mode: "enforce"` (or `"monitor"`) turns it on. Signed-in people and tokens are never refused.
- **`unblock_client`**: lifts the ban and the `blocked-clients` entry. `404 block_not_found` when there is neither; `list_traffic { client }` shows what covers an address.
- `scope` is `"instance"` (the default) or a project id.
