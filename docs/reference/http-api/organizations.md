---
updated: 2026-12-31
---

# HTTP API: organizations and dashboards

Organizations with their members, projects, tokens, usage and transfers, and the dashboards.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Organizations](#organizations)
- [Organization backups](#organization-backups)
- [Approvals outside projects](#approvals-outside-projects)
- [Dashboards](#dashboards)

## Organizations

An organization groups projects and members; every project belongs to one. Guide: [Organizations](../../guides/organizations.md). Roles: [Permissions: organizations](../permissions.md#organizations).

These routes accept a session (**S**) or an organization token (**O**, its own organization only).

- Project tokens, and callers who cannot see an organization, get `404 organization_not_found` on every route of it, whether it exists or not.
- Every write in a suspended organization answers `423 organization_suspended`, except for the superadmin. The four that only take access away stay open to its administrators: `DELETE` of a token, an agent connection, an invitation or a member ([Suspension](../permissions.md#suspension)).
- Write routes refuse agent credentials whose permissions do not include `admin` (`403 forbidden`).
- An agent connection limited to some projects of the organization gets the data of those projects only. Routes that cover the whole organization answer it `403 limited_to_projects` ([Organizations: a connection limited to some projects](../../guides/organizations.md#a-connection-limited-to-some-projects)).
- Agents reach these routes through MCP: `list_organizations`, the [`organizations` toolset](../mcp-tools/instance.md#organizations), and `call_api` for the project's organization.
- Studio only for agents and tokens (`403 studio_only` with `details.url`, [Agent boundaries](../permissions.md#agent-boundaries)): members, invitations, roles, tokens, agent connections, two-factor, the members' sign-ins (reads too), the brand, the email transport, notification channels, AI instructions, personas and agent templates, `PATCH` of `name`, `slug` or `settings`, and `DELETE`. Modules and plugins wait for a person's approval.

In the **Who** column, "superadmin" is an instance admin, and "member" means anyone who can see the organization.

| Method | Path | Who | Description |
|---|---|---|---|
| GET | `/v1/organizations` | signed in | `{ organizations: [{ id, name, slug, role, member, projectCount, memberCount, suspended }] }`. |
| POST | `/v1/organizations` | superadmin (session, or an instance-scope agent credential) | `{ name, slug?, administratorEmail?, quotas?, settings? }` → `201 { organization, administrator, invitation, inviteUrl? }`. |
| GET | `/v1/organizations/:oid` | member | `{ organization, role, superadmin, usage, modules }`. `usage` is the organization's [usage](#usage-and-quotas); `modules` is every optional module with `enabled` and `source`. |
| PATCH | `/v1/organizations/:oid` | developer (`name`); administrator (`settings`); superadmin (`slug`, `quotas`, `suspended`) | `{ name?, slug?, settings?, quotas?, suspended? }` → `{ organization }`. |
| DELETE | `/v1/organizations/:oid` | superadmin (a person) | `204`. Only an organization without projects: `409 organization_not_empty` (`details.projects`), and without [deleted projects](projects.md#deleted-projects): `409 organization_has_deleted_projects`. |
| GET | `/v1/organizations/:oid/members` | member | `{ members: [{ userId, email, name, role, joinedAt }], invitations, visibility }`; `status` for administrators. |
| POST | `/v1/organizations/:oid/members` | administrator | `{ email, role? }` (default `member`), or `{ emails, role?, projectIds?, projectRole?, dryRun? }` for [several people](projects.md#bulk-invitations). |
| PATCH | `/v1/organizations/:oid/members` | administrator | `{ userIds, projectIds, role \| remove, dryRun? }`: one role in some or all projects ([Bulk member changes](projects.md#bulk-member-changes)). |
| PATCH | `/v1/organizations/:oid/members/:userId` | administrator | `{ role }` → `{ member }`. |
| DELETE | `/v1/organizations/:oid/members/:userId` | administrator, or the member themselves (leave) | `{ handOver?, dryRun? }` → `204`, or `{ ok, handedOver }` with `handOver`. Also removes the person's memberships in the organization's projects. |
| GET | `/v1/organizations/:oid/members/:userId/hand-over` | administrator, or the member themselves | What the person leaves in the organization's projects ([Hand over](projects.md#hand-over)). |
| POST | `/v1/organizations/:oid/invitations/:id/resend` | administrator | A new link; the old one stops working → `{ invitation, emailSent, emailError?, inviteUrl? }`. |
| DELETE | `/v1/organizations/:oid/invitations/:id` | administrator | `204`. Revokes a pending invitation; `409 invitation_closed` otherwise. |
| GET | `/v1/organizations/:oid/projects?archived=` | member | `{ projects: [{ id, name, createdAt, archivedAt, organizationId, role, datasets }] }`. |
| POST | `/v1/organizations/:oid/projects` | developer, administrator, organization token | `{ name, dataset? }` → `201 { project, hint }`, like [`POST /v1/projects`](projects.md#projects) in this organization. `409 quota_exceeded` (`projects`). |
| POST | `/v1/projects/:projectId/transfer` | administrator of the project's organization and administrator or developer of the target, or the superadmin | Move the project to another organization. |
| GET | `/v1/organizations/:oid/tokens` | administrator | `{ tokens: [{ id, organizationId, label, role, prefix, createdBy, createdByEmail, createdAt, expiresAt, lastUsedAt, agentPolicy, policySummary, rateLimit }], roles }`. |
| POST | `/v1/organizations/:oid/tokens` | administrator (a person) | `{ label?, role?, expiresInDays?, policy?, rateLimit? }` → `201 { token, secret, mcp }`. |
| PATCH | `/v1/organizations/:oid/tokens/:id` | administrator (a person) | `{ policy?, rateLimit? }` → `{ token }`: set the token's agent policy and/or rate limit, `null` removes either; a key left out keeps its value. Any other field: `400 bad_request`. Agents: `403 studio_only`. |
| DELETE | `/v1/organizations/:oid/tokens/:id?dryRun=&derived=` | administrator (a person) | `204`. The token stops working at once. `dryRun=true` changes nothing and answers the [project tokens it created](#project-tokens-a-token-created); `derived=true` revokes them too. |
| GET | `/v1/organizations/:oid/agent-connections` | administrator | Every personal agent connection of people that reaches the organization ([Connections](../../guides/organizations.md#connections)). |
| DELETE | `/v1/organizations/:oid/agent-connections/:id?dryRun=&derived=` | administrator | Revoke one in this organization → `{ ok, connection }`. It keeps working in the person's other organizations. `409 already_revoked`. |
| GET | `/v1/organizations/:oid/overview` | member | The organization home in one read. |
| PATCH | `/v1/organizations/:oid/modules` | administrator | `{ modules: { "<module>": false } }` → `{ modules, stored }`. |
| PATCH | `/v1/organizations/:oid/plugins` | administrator | `{ plugins: { "<name>": false } }` → `{ plugins, stored }`. |
| GET | `/v1/organizations/:oid/roles` | member | `{ roles: [{ id, source, organizationId, name, description, permissions, types, writeScope, members, projects, invitations }], builtin, permissions }`: the [organization custom roles](../../guides/access-control/members.md#organization-custom-roles). |
| GET | `/v1/organizations/:oid/roles/:id` | member | `{ role }`; administrators also get `assignments: [{ projectId, projectName, userId, email, name }]`. |
| POST | `/v1/organizations/:oid/roles` | administrator | `{ name, description?, permissions, types?, writeScope? }` → `201 { role }`. `writeScope` is the [write scope](../permissions.md#write-scope). |
| PATCH | `/v1/organizations/:oid/roles/:id` | administrator | The same fields; a field left out keeps its value → `{ role }`. |
| DELETE | `/v1/organizations/:oid/roles/:id?reassign=` | administrator | → `{ ok, moved, toViewer, invitations }`. `409 role_in_use` while assigned, unless `reassign` names a replacement. |

The lists (`/v1/organizations`, `…/members`, `…/projects`, `…/tokens`) take `q` and page like every [paged list](../http-api.md#paged-lists).

### The organization

- **GET `/v1/organizations`**: the organizations you can see, with your role: `administrator`, `developer`, `member`, or `null` when you belong only through project memberships.
  - The superadmin gets every organization with `role: "administrator"`. `member` says whether they are a real member.
  - An organization token gets its own organization. A project token gets its project's, with `role: null`.
- **POST `/v1/organizations`**: `slug` defaults to one made from the name. `administratorEmail` adds an existing account as administrator (`administrator`), or invites a new address (`invitation`). With `administratorEmail` the superadmin confirms it is them: send `currentPassword` or `code` with it ([Step-up confirmation](accounts.md#step-up-confirmation)). Errors: `403 reauth_required` (no confirmation), `409 slug_taken`, `409 account_disabled` (the named administrator's account is disabled).
- **PATCH `/v1/organizations/:oid`**:
  - `settings` is `{ defaultRole?, personalAgentAccess?, brand? }` and merges key by key. `brand` takes only `{ name }` ([Brand](#brand)). The module and plugin switches have their own routes ([Modules and plugins](#modules-and-plugins)).
  - `personalAgentAccess` (default `true`): `false` turns off every personal agent token and OAuth connection in the organization's projects (`403 personal_agent_access_disabled`). Agents get `403 studio_only` for both directions.
  - `defaultRole` is `developer`, `member` or `none`. `null` resets it to `member`. `administrator` is refused with `400`.
  - `quotas` is `{ projects?, members?, storageBytes?, apiRequestsPerMonth? }` with whole numbers. `null` for one key removes that limit. `"quotas": null` removes them all.
  - `suspended: true | false` needs a person. An agent gets `403 human_required`.
  - `slug`: the superadmin changes it. Slugs are unique on the server, so a taken one would name another organization to its people. Others get `403 forbidden` (`details.required: "instance:admin"`) for any new slug, taken or free, and may send the current one.
  - Unknown keys: `400 bad_request`. A slug in use: `409 slug_taken` with `details.suggestion`, a free slug.
- **GET `/v1/organizations/:oid/overview`**:

  ```text
  { organization, role, superadmin, member, can,
    projects: { total, active, archived, health, setup, items, partial },
    members: { count, pendingInvitations }, quotas, usage,
    activity: { scope, events }, tasks: { open, byProject, items },
    submissions: { unread, byProject } }
  ```

  - Each item of `projects.items` has a `status` with `members` (the member count) for the project's admins.
  - Each part follows the caller's access ([The organization home](../../guides/organizations.md#the-organization-home)).
  - A connection limited to some projects gets those projects only, `pendingInvitations: null` and `limitedTo` (the project ids).
- **GET `/v1/organizations/:oid?usage=detail`**: the organization read plus `usageDetail`, the usage in detail:

  ```text
  usageDetail: {
    members: { byRole: { administrator, developer, member }, pendingInvitations },
    projects: [{ id, name, archived, storageBytes, storageBySource,
                 ai: { monthUsd, monthCalls, budget: { limitUsd, period, spentUsd, over, resetsAt } | null } | null }],
    apiRequestsByMonth: [{ month, requests }],
    ai: { month, projects, monthUsd, monthCalls } }
  ```

  - `projects` is sorted by storage, the largest first. Their `storageBytes` add up to `usage.storageBytes`.
  - `apiRequestsByMonth` covers this month and the 11 before it (`YYYY-MM`, UTC), oldest first.
  - `ai`, each project's `ai` and `pendingInvitations` are for administrators and the superadmin; others get `null` (and projects without `ai`). A project's `ai` is `null` where the AI module is off. `monthUsd` is the calendar month; `budget` is the project's own AI budget in its period.
  - A connection limited to some projects gets those projects only, `apiRequestsByMonth: null` (requests are counted per organization), `ai: null` and `limitedTo`.
  - MCP: `get_organization { usage: true }`.

The organization object of `GET`, `POST` and `PATCH`:

```json
{
  "id": "org_default", "name": "Demo organization", "slug": "demo",
  "createdAt": "…", "updatedAt": "…",
  "suspended": false, "suspendedAt": null,
  "quotas": { "projects": 5 },
  "settings": {
    "defaultRole": "member", "modules": { "automations": false },
    "plugins": {}, "personalAgentAccess": true
  },
  "projectCount": 1, "memberCount": 1,
  "brand": { "name": "Demo", "logo": { "url": "…", "png": "…" }, "logoDark": { "url": "…", "png": "…" }, "mark": { "url": "…", "png": "…", "icon32": "…", "icon180": "…" }, "effective": { "…": "…" } }
}
```

`GET /v1/organizations` and `GET /v1/auth/me` give each organization `brand` too: the parts without `effective`, or `null`.

### Brand

The organization's logo, dark logo, mark and display name ([Branding](../../guides/branding.md)). Its projects show it where they have none of their own. The display name is `settings.brand.name` (`PATCH /v1/organizations/:oid`). The images, for administrators (**S**, **O**) and the superadmin:

- **PUT `/v1/organizations/:oid/brand/:slot`**: the body is the image. `slot` is `logo`, `logoDark` or `mark`. `?dryRun=1` checks it and stores nothing.
- **DELETE `/v1/organizations/:oid/brand/:slot`**: clears the slot.

The answers, the rules, the errors and `GET /v1/brand/:file` are those of a [project's brand](projects.md#brand). Each change is recorded as `organization.brand_updated`. Agents read it with `get_settings { scope: "organization", section: "brand" }`; changes are Studio only.

### Members and invitations

- **GET `/v1/organizations/:oid/members`**:
  - Administrators get everyone, the pending invitations and `visibility: "all"`. Each member has `status`, `twoFactor`, and `twoFactorRequired: { state, deadline }` when a [two-factor policy](accounts.md#two-factor-policies) requires it of them. `?twoFactor=on` or `off` filters (administrators only).
  - Developers and members get the people they share a project with, no invitations and `visibility: "shared-projects"`. They get no `status`, and an agent acting for them gets no `email` either (as in a [project's member list](../../guides/access-control.md#who-sees-whom)).
  - A connection limited to some projects gets the members of those projects, no invitations and `visibility: "limited-projects"`.
- **POST `/v1/organizations/:oid/members`**:
  - Someone the organization already knows joins at once: someone with an organization role or a membership in one of its projects, or any existing account when the superadmin asks. The answer is `201 { member, invitation: null }`.
  - Anyone else gets an invitation email, and joins on acceptance. The answer is `201 { member: null, invitation, emailSent, emailError?, inviteUrl? }`.
  - `inviteUrl` is only returned to people, when no email leaves the server or sending failed. Agents get a `note`.
  - The role `administrator` needs a person (`403 studio_only` for agents), who confirms it: send `currentPassword` or `code` with it, also as the superadmin (`403 reauth_required` without; [Step-up confirmation](accounts.md#step-up-confirmation)).
  - `dryRun: true` (in the body or `?dryRun=1`) with `email` previews that one address like the [bulk form](projects.md#bulk-invitations), and changes nothing.
  - Errors: `409 already_member`, `409 account_disabled`, `409 quota_exceeded` (`members`).

- **PATCH `/v1/organizations/:oid/members/:userId`**:
  - `409 last_administrator` when it would demote the last administrator.
  - `404` for someone who is not a member.
  - Granting or removing `administrator` needs a person (`403 studio_only` for agents).
- **DELETE `/v1/organizations/:oid/members/:userId`**: `409 last_administrator`. Removing an administrator needs a person (`403 studio_only` for agents).
  - the person's project memberships in the organization go too, so the rules of project owners apply.
  - The only owner of a project cannot be removed, nor leave: `409 sole_owner` with `details.projects`. Make someone else owner of those projects first.
  - Removing someone who owns a project there needs a person (`403 studio_only` for agents and organization tokens) who owns those projects or is an instance admin (`403 forbidden` otherwise, with `details.projects`).

### Sign-ins of members

| Method | Path | Who | Description |
|---|---|---|---|
| GET | `/v1/organizations/:oid/sign-ins` | administrator | Sign-ins and failed attempts of the organization's members, newest first ([guide](../../guides/organizations.md#sign-ins-of-members)). |

A person in a Studio session only: agents and tokens get `403 studio_only`, project admins and other members `403 forbidden`.

**Query:**

- `range` (`1h`, `24h`, `7d`, …; default `7d`), or `from` and `to`; `tz`.
- `user`: one member's id. The id of somebody else answers like a member without sign-ins.
- `result`: `all` (the default) or `failed`.
- `page`, `pageSize` (default 50, at most 200), `order` (`desc` or `asc`).
- Anything else: `400 bad_request`. There is no filter by address.

```json
{
  "signIns": [{
    "time": "2026-12-22T08:14:02.120Z", "lastTime": "2026-12-22T08:14:40.512Z", "count": 3,
    "user": { "id": "usr_…", "name": "Mira Novak", "email": "mira@example.com" },
    "result": "password", "label": "Wrong password", "method": "password", "factor": null,
    "client": { "browser": "Safari", "os": "iOS" }, "address": "198.51.100.0", "country": "AT"
  }],
  "page": 1, "pageSize": 50, "total": 1, "pages": 1, "retentionDays": 7
}
```

- Events of current members only, from the time each of them joined. `total` counts the same events.
- `address` is shortened, hashed or `null`, by the organization's IP policy. Never the full address.
- `result` has the values of the [security log](operations.md#security-log).

### Single sign-on

Administrators in a Studio session. Agents read the state with `get_settings` (`scope: "organization"`, `section: "sso"`); the writes are Studio only. Guide: [Single sign-on](../../guides/single-sign-on.md).

| Method | Path | Description |
|---|---|---|
| GET | `/v1/organizations/:oid/sso` | The state (below). |
| PUT | `/v1/organizations/:oid/sso/provider` | Save the provider as a draft. |
| DELETE | `/v1/organizations/:oid/sso/provider/draft` | Drop the draft. |
| POST | `/v1/organizations/:oid/sso/test` | `{ url }`: where a test sign-in starts. |
| POST | `/v1/organizations/:oid/sso/enable` | Turn it on, or use the tested draft. |
| POST | `/v1/organizations/:oid/sso/disable` | Turn it off. |
| PATCH | `/v1/organizations/:oid/sso` | Who joins, how long a sign-in counts, whether it is required. |
| DELETE | `/v1/organizations/:oid/sso` | Delete the connection. |
| POST | `/v1/organizations/:oid/sso/domains` | `{ domain }` → `201 { domain }` with its TXT `record`. |
| POST | `/v1/organizations/:oid/sso/domains/:id/verify` | Check the TXT record. |
| DELETE | `/v1/organizations/:oid/sso/domains/:id` | Remove a domain. |
| GET | `/v1/organizations/:oid/sso/people` | `{ people }`: who is connected. |
| DELETE | `/v1/organizations/:oid/sso/people/:uid` | Disconnect somebody. |

- **The state** has `configured`, `enabled`, `required`, `live`, `draft`, `redirectUri`, `startUrl`, `joining`, `role`, `projects`, `providerMfa`, `reauthDays`, `reach`, `emergency`, `domains`, `test`, `people`, `steps`, `next`, `requireMissing` and `warnings`. The client secret is only ever `{ "set": true }`. The other routes that change something answer with it too.
- **`redirectUri`** is the organization's own address for its provider, and there before anything is saved.
- **`test.vouched`**: `false` when the provider does not say that the address belongs to the person, so a first sign-in [is confirmed](../../guides/single-sign-on.md#an-address-your-provider-does-not-vouch-for). The warning `address_unproven` says that the server cannot send the link for it.
- **PUT `…/provider`**: `{ provider, issuer?, tenant?, clientId, clientSecret? }`. `provider` is `google`, `entra`, `okta` or `other`. Without `clientSecret` the stored one stays, for the same issuer only. The server asks the provider before it saves.
- **PATCH**: `{ joining?, role?, projects?, emergency?, providerMfa?, reauthDays?, required? }`. `joining` is `invited` or `open`, `role` is `member` or `developer`, `projects` is a list of `{ projectId, role }`, `emergency` a list of user IDs, `reauthDays` 1 to 90.
- **Step-up:** changes of the provider, of who gets in and of whether it is on ask for a [confirmation](accounts.md#step-up-confirmation). Turning it on, requiring it, the emergency administrators and deleting always ask.
- **A suspended organization** can only disconnect people.
- **Errors:** [Single sign-on error codes](error-codes/accounts.md#single-sign-on-error-codes).

### Roles

- **POST, PATCH, DELETE `/v1/organizations/:oid/roles[/:id]`**: organization roles are offered in every project of the organization ([Organization custom roles](../../guides/access-control/members.md#organization-custom-roles)).
  - `permissions` never include `admin` (`400 bad_request`). There is no dataset scope: `datasets` is refused with `400`.
  - `types` is a [type scope](../permissions.md#type-scope) by type name. Names are not checked against a schema: a project without the type has nothing of it.
  - A built-in role name (project or organization) is refused with `400`, a name in use with `409 role_exists`.
  - `DELETE`: `409 role_in_use` lists `details.projects` (each with its `members`) and `details.invitations`. `?reassign=<built-in role except owner, or another organization role>` moves them first. `400 unknown_role` for an unknown replacement.
  - `?reassign=admin` needs the superadmin (an owner of every project): `403 forbidden` for an organization administrator.
  - Members in archived projects are not moved; they fall back to `viewer`. The answer is `{ ok, moved, toViewer, invitations }`.
  - Activity: `organization.role.created`, `organization.role.updated`, `organization.role.deleted` in the organization's log.

### Projects and transfers

- **GET `/v1/organizations/:oid/projects?archived=`**: every project for administrators and organization tokens, your own projects for everyone else. `archived`: `exclude` (default), `include`, `only`.
- **POST `/v1/projects/:projectId/transfer`**: moves the project with its content, datasets, assets, members and project tokens. Archived projects can move. The body is `{ organizationId, dryRun? }`, and `?dryRun=1` works too. The answer:

  ```text
  { dryRun, changed, project: { id, name }, from: { id, name }, to: { id, name },
    membersJoining: [emails], joinRole,
    projectTokens: [{ id, label, prefix, role, createdBy, lastUsedAt }],
    organizationRoleMembers: [{ userId, email, role }], effects: [text] }
  ```

  - `organizationRoleMembers` are the members with a role of the source organization. They become `viewer`: organization roles stay in their organization.
  - Members who are not in the target join it with its `settings.defaultRole`. With `none`, they get no role.
  - `projectTokens` lists the project tokens that keep working after the move. Revoke and recreate any that the source organization's people or agents hold.
  - Errors: `403 transfer_not_allowed`, `404 not_found` (a project you cannot see), `404 organization_not_found` (a target you cannot see), `400 bad_request` (the same organization, or no `organizationId`), `409 quota_exceeded` (the target's `projects`, `members` or `storageBytes`) and `423 organization_suspended`.

### Tokens and agent connections

- **GET `/v1/organizations/:oid/tokens`**: never the secrets. `agentPolicy` is `{ requireApproval }` or `null`. `rateLimit` is requests per minute, or `null` (unlimited).
- **POST `/v1/organizations/:oid/tokens`**: the `tsg_` secret is shown once.
  - `role` is `administrator` or `developer` (the default).
  - `expiresInDays` is 1–3650, or `null` for never.
  - `rateLimit` is 1–100000 requests per minute, or `null` for unlimited.
  - `policy` is an [agent policy](../../guides/organizations.md#require-approval-on-organization-tokens), `{ requireApproval: [tool or group names, or "writes"] }`. Its MCP calls wait in the Inbox of the project they act in. Its HTTP writes get `403 agent_policy_requires_mcp`.
  - Errors: agents get `403 studio_only`. Another role is `400 unknown_role`. An invalid policy is `400 bad_request`.
- **DELETE `/v1/organizations/:oid/tokens/:id`**: see [Project tokens a token created](#project-tokens-a-token-created) for `dryRun` and `derived`.
- **GET `/v1/organizations/:oid/agent-connections`**:

  ```text
  { connections: [{ id, kind, user: { id, email, name }, client, label, status,
      projects, permissions, createdAt, lastUsedAt, expiresAt, revokedAt, revokedBy }],
    personalAgentAccess }
  ```

- **DELETE `/v1/organizations/:oid/agent-connections/:id`**: `404 not_found` for a connection that does not reach the organization. `dryRun` and `derived` cover the [project tokens it created](#project-tokens-a-token-created) in this organization; nothing is said about others.

#### Project tokens a token created

`DELETE` of an organization token, a personal agent token, a connected app (`/v1/auth/agent-grants/:id`, `/v1/projects/:pid/oauth/grants/:id`) and a connection of the organization (`/v1/organizations/:oid/agent-connections/:id`) takes two query parameters ([guide](../../guides/access-control/tokens.md#project-tokens-a-token-created)):

- `dryRun=true` revokes nothing. It answers `200` with `dryRun: true` and the live project tokens that came from the token, directly or through one of them.
- `derived=true` revokes them with the token and answers `200` with `ok: true` and the same list. Without it they stay.

```text
{ derivedTokens: [{ id, label, prefix, project: { id, name }, role, createdAt, lastUsedAt,
    automations: [{ id, title }] }],
  otherDerivedTokens }
```

- `derivedTokens` holds the ones in projects where the caller is an admin. Only these are revoked.
- `otherDerivedTokens` is the number of the others.
- `automations` are the enabled automations that run as the token.
- A value other than `true` or `false` is `400 bad_request`.

### Modules and plugins

`settings.modules` and `settings.plugins` hold what the organization turns off for its projects, as maps like `{ "automations": false }`. An empty map means the organization follows the server. `PATCH /v1/organizations/:oid` refuses both keys (`400 bad_request`; the hint names the route).

- **PATCH `/v1/organizations/:oid/modules`**: the modules the organization turns off for its projects. An organization only turns things off.
  - `false` is stored. `true` or `null` removes the entry, so the organization follows the server again.
  - Turning on a module the server keeps off is accepted and changes nothing.
  - The answer is `{ modules: [{ name, enabled, source }], stored: { … } }`. `source` is `default`, `instance` or `organization`.
  - `400 bad_request` for an unknown module, or a body that is not a map. `400 not_a_module` for a name that is not a module ([Not modules](../../self-hosting/modules.md#not-modules)).
  - MCP: `update_settings { scope: "organization", section: "modules" }`. An agent's change waits for a person's approval.
- **PATCH `/v1/organizations/:oid/plugins`**: the plugins the organization turns off for its projects, with the same body shape and rules.
  - The answer is `{ plugins: [{ name, title, enabled, source }], stored: { … } }`.
  - MCP: `update_settings { scope: "organization", section: "plugins" }`. An agent's change waits for a person's approval.

### Usage and quotas

`GET /v1/organizations/:oid` answers the usage in `usage` and the limits in `organization.quotas`. A missing quota means no limit.

- `storageBytes` counts every stored file: the media library (`assets`) and every [file source](assets.md#attachments): comment attachments (sent and not yet sent), form uploads and files of private documents.
- A connection limited to some projects gets the usage of those projects: `usage.scope` is `projects`, `apiRequestsThisMonth` is `null` (requests are counted per organization), and the answer has `limitedTo` (the project ids).
- Past the `projects` or `members` quota, these answer `409 quota_exceeded` with `details: { quota, limit, usage }`: creating projects, adding or inviting members (to the organization, or someone new to one of its projects), and transfers.
- An upload that would pass `storageBytes` answers the same.
- Past `apiRequestsPerMonth`, every request to the organization's project routes (`/v1/projects/:projectId/…`, `/p/:projectId/…`, anonymous delivery included) and every MCP project tool call answers `429 quota_exceeded` until the month ends (UTC).
- Requests that are refused (`401`, `403`, `404`, `429`) do not count. So nobody outside the organization can use up its quota.
- Invitations are checked against the `members` quota when they are sent, and again when they are accepted.
- People signed in to the Studio, and the superadmin, are never refused for `apiRequestsPerMonth`. Their requests still count. The `projects` and `members` quotas apply to everyone.

### Example

With an organization token (a session works too; [Auth and sessions](accounts.md#auth-and-sessions) has the CSRF header):

```bash
# The organizations the token sees
curl "$SEPARE/v1/organizations" -H "Authorization: Bearer $ORG_TOKEN"

# One organization with its usage and quotas
curl "$SEPARE/v1/organizations/org_default" -H "Authorization: Bearer $ORG_TOKEN"

# A new project in it
curl -X POST "$SEPARE/v1/organizations/org_default/projects" \
  -H "Authorization: Bearer $ORG_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "name": "Spring campaign" }'
```

## Organization backups

One backup policy for every project of an organization. Guide: [Organization backups](../../guides/organization-backups.md). MCP: `get_organization { backups: true }`.

- Reads are for the organization's administrators, instance admins and their agents. A connection limited to some projects sees those projects only, and not the targets' configuration (`403 limited_to_projects`).
- Writes are a person's: agents and tokens get `403 studio_only`. In a suspended organization they answer `423 organization_suspended`.
- Credentials are sealed and never returned.

| Method | Path | Who | Description |
|---|---|---|---|
| GET | `/v1/organizations/:oid/backups` | administrator | The policy, a summary and every project's state, problems first. |
| PATCH | `/v1/organizations/:oid/backups` | administrator (a person) | Change the policy, or preview the change with `dryRun: true`. |
| GET | `/v1/organizations/:oid/backups/kinds` | administrator | The target kinds with their fields, and `secretKeyConfigured`. |
| GET | `/v1/organizations/:oid/backups/targets` | administrator | `{ targets, secretKeyConfigured }`; `inPolicy` says whether the policy uses the target. |
| POST | `/v1/organizations/:oid/backups/targets` | administrator (a person) | `{ name, kind, config, encrypt?, passphrase? }` → `201 { target }`. |
| PATCH | `/v1/organizations/:oid/backups/targets/:id` | administrator (a person) | The same fields; a secret left out keeps its value → `{ target }`. |
| DELETE | `/v1/organizations/:oid/backups/targets/:id` | administrator (a person) | `{ ok }`. `409 backup_target_in_use` while the policy uses it. The files stay on the target. |
| POST | `/v1/organizations/:oid/backups/targets/:id/test` | administrator (a person) | Write, read, list and delete a probe: `{ ok, message, ms?, code?, hint? }`. |
| POST | `/v1/organizations/:oid/backups/run` | administrator (a person) | `{ projectId }`: back that project up now, on every target. |
| GET | `/v1/organizations/:oid/backups/history` | administrator | Every backup of the organization's projects, newest first. |
| GET | `/v1/organizations/:oid/backups/kept` | administrator | The snapshots of projects deleted for good. |
| DELETE | `/v1/organizations/:oid/backups/kept/:projectId?confirm=<name>` | administrator (a person) | Delete one project's before their date. |

**GET `/v1/organizations/:oid/backups`**, shortened:

```json
{
  "policy": {
    "configured": true, "enabled": true, "cron": "0 3 * * *", "schedule": "…",
    "targets": [{ "id": "obt_…", "name": "offsite", "kind": "s3", "encrypt": true, "test": { "ok": true, "at": "…" } }],
    "retention": { "keepLast": 7, "keepDaily": 7, "keepWeekly": 4, "keepMonthly": 6 },
    "leftOut": [{ "projectId": "38mtb72w", "name": "Archive", "reason": "Its agency backs it up" }],
    "updatedAt": "…", "updatedBy": "admin@example.com", "warnings": []
  },
  "suspended": false,
  "summary": { "projects": 9, "covered": 8, "failing": 1, "late": 0, "none": 1, "off": 0, "storedBytes": 3565158 },
  "projects": [{
    "id": "7cr5wa0e", "name": "Shop", "archived": false, "defaultDataset": "production",
    "status": "failing", "covered": true, "leftOut": null,
    "lastSuccessAt": "…", "ageHours": 26, "lastRunAt": "…", "nextRunAt": "…", "error": "offsite: …",
    "snapshots": 12, "bytes": 361472, "storedBytes": 402100
  }]
}
```

- `status` is `failing`, `late`, `none`, `off`, `waiting` or `ok` ([what they mean](../../guides/organization-backups.md#see-how-it-goes)).
- `bytes` is what a restore of the last backup brings back; `storedBytes` is what the project's snapshots take on the targets.

**PATCH `/v1/organizations/:oid/backups`**: `{ enabled?, cron?, targets?, retention?, leftOut?, dryRun? }`. Only the fields sent change.

- `targets`: ids of the organization's targets, or `local` for the server disk. A policy that is on needs at least one.
- `cron`: a cron in UTC, a macro or `@every 6h`, at most once an hour (`400 bad_schedule`).
- `leftOut`: `[{ projectId, reason }]`; the reason is required.
- It answers `{ dryRun, plan, policy }`. `plan` holds `covered` and `released`, each project with `isNew`, its own `schedules` and `targets`, `off` and `unprotected` (nothing backs it up after the change), then `leftOut` and `warnings`.

**POST `/v1/organizations/:oid/backups/run`** answers `{ projectId, ok, error, snapshotId, lastSuccessAt, nextRunAt }` once the backup is done. `409 project_not_covered` when the policy does not cover the project; `403 project_backups_disabled` when an instance admin turned its backups off.

**GET `/v1/organizations/:oid/backups/history`** takes `project`, `status`, `source`, `from`, `to` and the paging of [`GET /v1/instance/backups/history`](operations.md#server-backups), and answers in the same shape.

**GET `/v1/organizations/:oid/backups/kept`**, shortened. Guide: [Snapshots of deleted projects](../../guides/organization-backups.md#snapshots-of-deleted-projects).

```json
{
  "summary": { "projects": 1, "snapshots": 2, "bytes": 402100, "attention": 1 },
  "looking": false,
  "projects": [{
    "projectId": "7cr5wa0e", "name": "Shop", "organization": { "id": "org_…", "name": "Acme" }, "deletedAt": "…",
    "snapshots": 2, "bytes": 402100, "oldestAt": "…", "newestAt": "…", "nextAt": "…", "lastAt": "…", "withoutDate": 0,
    "targets": [{
      "targetId": "obt_…", "name": "offsite", "kind": "s3", "path": "projects/7cr5wa0e/", "state": "failing", "error": "…", "checkedAt": "…", "bytes": 402100,
      "snapshots": [{ "id": "20261221T204529331Z-1ab45d", "createdAt": "…", "kind": "scheduled", "label": "", "bytes": 361472, "goesAt": "…", "requested": false, "error": null }]
    }]
  }]
}
```

- `goesAt` is when the snapshot is deleted; `null` until a person deletes it. `nextAt` and `lastAt` are the first and the last of them.
- `state`: `ok`, `failing` (the target did not answer), `missing` (not every snapshot was found) or `gone` (the server does not have the target).
- `requested`: a person asked for the delete, and the server tries every hour.
- `looking`: projects without a record are still looked for, because a target does not answer.
- `GET /v1/organizations/:oid/backups` has the `summary` as `kept`.
- A connection limited to some projects gets `403 limited_to_projects`.

**DELETE `/v1/organizations/:oid/backups/kept/:projectId`** answers `{ projectId, name, dryRun, snapshots, bytes, left }`.

- `confirm` is the project's name, exactly. `target=<id>` deletes on that target only. `dryRun=true` says what would go.
- `left` lists the targets where something stays: `{ targetId, name, state, error, snapshots }`. What failed is tried again every hour.
- `forget=true` takes snapshots the server cannot delete off the list. Their files stay.
- Errors: `403 studio_only` or `403 human_required` (an agent or a token), `409 backup_target_gone`, `409 kept_snapshots_deletable`, `409 project_trash_busy`.

### New projects from snapshots

A new project in the organization from a snapshot of one of its projects: live, deleted, or deleted for good. Guide: [A new project from a snapshot](../../guides/organization-backups.md#a-new-project-from-a-snapshot).

- For the organization's administrators and instance admins. Anybody else gets `404`, as for a project that does not exist.
- An agent or a token reads and previews (`dryRun: true`). Making the project is a person's: `403 studio_only`.

| Method | Path | Who | Description |
|---|---|---|---|
| GET | `/v1/organizations/:oid/project-snapshots` | administrator | The projects with snapshots: `{ projects: [{ id, name, state, deletedAt, places, unknownOwner? }] }`. |
| GET | `/v1/organizations/:oid/project-snapshots/:source` | administrator | One project's snapshots, newest first: `{ project, snapshots, more, unreadable }`. |
| POST | `/v1/organizations/:oid/project-snapshots/:source/:id/new-project` | administrator (a person) | `{ target?, name?, dryRun? }` → `201`, or `200` for a dry run. |

- `state` is `live`, `deleted` (in the trash) or `gone` (deleted for good). `places` are the targets with the project's snapshots: `{ targetId, name, kind, snapshots }`.
- `unknownOwner`: no record says which organization the project belonged to. Only instance admins see such projects.
- Of a project that is gone, the newest 50 snapshots are read; `more` counts the others. `unreadable` lists targets that did not answer, with the error.
- `target` is a target's id or name (default: the first that holds the snapshot). `name` defaults to the project's name with "(restored)".

The answer, shortened:

```json
{
  "dryRun": false,
  "project": { "id": "k2v9d0qa", "name": "Shop (restored)", "url": "https://cms.example.com/admin/p/k2v9d0qa/production", "dataset": "production" },
  "source": { "projectId": "7cr5wa0e", "name": "Shop", "state": "gone" },
  "snapshot": { "id": "20261221T204529331Z-1ab45d", "createdAt": "…", "label": "", "targetId": "obt_…", "target": "offsite" },
  "brings": { "types": 12, "datasets": [{ "name": "production", "visibility": "public", "documents": 214, "drafts": 9 }], "documents": 214, "files": 80, "bytes": 52428800, "comments": 31, "discussions": 4, "redirects": 12, "roles": 1 },
  "filesMissing": 0,
  "off": [{ "key": "webhooks", "title": "Webhooks", "note": "None come along. …", "screen": "settings/api/webhooks", "count": 3 }],
  "notBrought": [{ "key": "members", "title": "Members", "note": "…", "screen": "settings/members/members" }],
  "warnings": []
}
```

- `off` and `notBrought`: what a person sets up again. `screen` is the Studio path within the new project. `count` is the source project's number, while the server still has the project.
- Errors: `404 project_not_found`, `404 not_found` (snapshot or target), `422 invalid_snapshot`, `409 quota_exceeded`, `423 organization_suspended`.

## Approvals outside projects

Agent calls that act on no project and wait for a person: at their organization or at the server ([Approvals outside projects](../../guides/approvals.md#approvals-outside-projects)). A call in a project is one of the project's [Tasks](automations-and-webhooks.md#tasks).

| Method | Path | Description |
|---|---|---|
| GET | `/v1/inbox/tasks?status=&limit=` | The calls you may see → `{ tasks, open }`. |
| GET | `/v1/inbox/tasks/:id` | One call → `{ task }`. |
| POST | `/v1/inbox/tasks/:id/decide` | `{ decision, comment? }` → `{ task }`. |

- **Who sees what.** A person sees the calls of the organizations they administer; an instance admin sees all of them, the server's included. Someone who administers nothing gets an empty list. An organization-scoped session sees its organizations only.
- `status`: `open` (default), `closed` or `all`. `limit`: up to 200, default 100. `open` counts all that wait.
- `decision`: `approve` and `reject` are a person's. `cancel` is the asking agent's.
- **The task** has the shape of the project's tasks, with the level and the page where it is decided:

  ```text
  { id: "call:apr_…", kind: "tool_call", status, title, summary, createdAt, canDecide, outcome?,
    requestedBy: { kind, id, label },
    level: { scope: "organization", organization: { id, name } } | { scope: "instance" },
    url,
    approval?: { need, by, rules, approvers, mayApprove, reason? },
    details: { tool, args, status, result, expiresAt, preview, … } }
  ```
  - `status` is `open`, `approved`, `rejected`, `failed`, `cancelled` or `expired`. Requests expire after 7 days.
  - `approval` is there when an [approval rule](collaboration.md#approval-rules) of the organization or the server covers the call.
  - `details.preview` is [the description of the call](automations-and-webhooks.md#the-description-of-a-held-call). `args` and `result` have secrets redacted.
- **Approve** records your approval while the rules ask for more people (`status` stays `open`). The last one runs the call as the agent at that moment, with its credential, permissions and policy checked again. A call that fails then is `failed`, with the error in `details.result.error`; the answer is still `200`.
- **Agents** (an organization token, a personal agent token, an OAuth connection) see only their own requests here.
  - They never approve or reject: `403 human_required` (with `details.url`).
  - They withdraw their own request with `decision: "cancel"`. A person who sends `cancel` gets `403 forbidden`.
  - A token with an agent policy cannot write over HTTP at all (`403 agent_policy_requires_mcp`). It withdraws over MCP with `decide_task` ([MCP: approvals outside projects](../mcp-tools/policies.md#approvals-outside-projects)).
- **Refused**: signed out `401`; a project token, an instance token or a connection limited to some projects `403 forbidden`; a call you may not see, or an unknown id, `404 not_found`; a call that is already decided `409 task_closed`; someone a rule does not name `403 approval_rule_forbids`; a second approval of the same person `409 already_approved`.
- Each decision is in the activity log: `agent_approval.approved`, `agent_approval.failed`, `agent_approval.rejected`, or `task.approval_recorded` while more approvals are needed; in the organization's activity for an organization's call.

## Dashboards

The instance dashboard (All organizations), each organization dashboard and each project dashboard. Every dashboard is role-aware: you get only the widgets your permissions, modules and plugins allow. A dashboard nobody arranged lists every such widget of its scope, the built-in ones in their order and then the plugins' ones. A project admin can arrange the project dashboard ([The project dashboard's definition](#the-project-dashboards-definition)), and the organization's administrators the organization dashboard ([The organization dashboard's definition](#the-organization-dashboards-definition)); the instance dashboard is fixed. Guide: [Dashboards](../../guides/dashboards.md). MCP: `get_dashboard`, `get_widget_data`, `list_dashboard_templates`, `apply_dashboard_template`, and `update_settings` with section `dashboard`.

The dashboards:

- **`/v1/dashboards/instance/server`**: the superadmin's (`instance:admin`).
- **`/v1/dashboards/organization/:organizationId`**: anyone who can see the organization (others get `404 organization_not_found`).
- **`/v1/dashboards/project/:projectId`**: anyone with access to the project. `?dataset=` picks the dataset widget data is read from (default: the project's default dataset, or the first one a dataset-scoped token may use). `?tab=` picks a tab of a dashboard with several; an unknown tab, or one for other roles, answers the first tab you see.

The project firewall applies to every `/v1/dashboards/project/:projectId` route; the organization and instance dashboards follow the instance firewall.

The widgets you see, in order and by section:

```text
GET /v1/dashboards/:scope/:id
```

```json
{
  "dashboard": { "scope": "project", "id": "p1", "custom": true, "owner": "live", "editable": true, "updatedAt": "2026-12-04T09:00:00.000Z", "updatedBy": "u1" },
  "tabs": [{ "key": "overview", "title": "Overview", "roles": [] }, { "key": "site-health", "title": "Site health", "roles": ["developer"] }],
  "tab": "overview",
  "sections": [{ "key": "today", "title": "Today", "widgets": [ … ] }],
  "widgets": [{
    "key": "recent", "section": "today",
    "id": "recently-edited", "title": "Recently edited", "itemTitle": null, "description": "…",
    "category": "editorial", "plugin": null, "width": 4, "repeatable": false, "inDefault": true,
    "settings": { "limit": 6 },
    "settingsSchema": { "type": "object", "properties": { … } },
    "data": true
  }]
}
```

- **`dashboard.custom`**: it has a stored definition; `owner`: `code` (deployed from `separe.config.ts`) or `live` (arranged in the Studio); `editable`: you may arrange it (a project admin while the owner is `live`; on the organization dashboard an administrator of the organization).
- **`tabs`**: the tabs you see, in order; `tab` is the one answered. A dashboard without tabs has one, `main`, without a title. `roles` (project admins only) lists who sees a tab: built-in role names or custom role ids; empty means everyone. Owners and admins see every tab; a member with no tab gets the dashboard nobody arranged.
- **`sections`**: the sections of the answered tab with their widgets; a dashboard nobody arranged has one section, `main`, without a title.
- **`key`**: the placed widget's key (the widget id on a dashboard nobody arranged); `itemTitle` is its own heading, or `null`.
- **`width`**: the columns it takes of a 12-column grid on a desktop (3–12).
- **`settings`**: the values the card uses: the schema's defaults with the placed widget's settings on top.
- **`settingsSchema`**: the parameters the widget's data takes (`null` when none).
- **`data`**: the widget has a data provider of its own.

One widget's data, as its Studio card shows it. `settings` reads it with other values (another period, other types):

```text
GET /v1/dashboards/:scope/:id/widgets/:widget/data?dataset=&settings={"period":"7d"}
```

```json
{
  "widget": { "id": "activity", … },
  "settings": { "period": "7d" },
  "dataset": "production",
  "data": { "period": "7d", "total": 12, "events": [ … ] }
}
```

A widget without data of its own answers `{ "data": { "configuration": { …its settings } } }`.

The Quick links widget answers its links: `{ "data": { "links": [{ "label", "url" }] } }`. They are the widget's `settings.links` in the definition.

The widgets a caller could place on this dashboard, each with its `width`, `repeatable`, `inDefault` and `settingsSchema`:

```text
GET /v1/dashboards/:scope/:id/catalog
```

Each widget also has `roles`: the built-in roles that would see it (`owner`, `admin`, `developer`, `editor`, `contributor` and `viewer` on a project; `administrator`, `developer` and `member` on an organization), worked out from the permissions and modules it needs. An empty list means only custom roles with the permission it needs; the instance dashboard answers `null`.

### The project dashboard's definition

A project admin (`admin` on the project) arranges the project dashboard. The definition is stored in the project settings (`settings.dashboard`); a project without one shows the built-in dashboard.

```http
GET    /v1/dashboards/project/:projectId/definition
PUT    /v1/dashboards/project/:projectId/definition
PATCH  /v1/dashboards/project/:projectId/definition
DELETE /v1/dashboards/project/:projectId/definition?dryRun=1
```

- **`GET`**: `{ dashboard, definition }`: the stored definition, or the default to start from (`dashboard.custom: false`).
- **`PUT`**: replaces it. The body is the definition; `dryRun` (in the body or the query) checks it and saves nothing. The answer is `{ dashboard, definition, created }` with the keys filled in. The activity log records `dashboard.updated`.
- **`PATCH`**: changes named parts on top of the stored definition (or the default). `widgets` changes placed widgets by key, in any tab: `width`, `title` and `settings` replace theirs, `null` removes a title or the settings, and `null` for a widget removes it. `sections` replaces every section; on a dashboard with several tabs it needs `tab`, the key of the tab whose sections it replaces (`400 invalid_dashboard` with `details.path` `tab` otherwise). The result is checked and recorded as `PUT` does; `dryRun` too. An unknown key answers `400 invalid_dashboard` with `details.path` `widgets.<key>`.
- **`DELETE`**: back to the built-in dashboard: `{ reset }` (`false` when there was nothing to reset). The activity log records `dashboard.reset`.

A widget wider and with another heading, and one removed:

```http
PATCH /v1/dashboards/project/:projectId/definition
Content-Type: application/json

{ "widgets": { "posts": { "width": 6, "title": "All posts" }, "note": null } }
```

The definition is `{ sections }` for one dashboard or `{ tabs }` for several (at most 8). A tab is `{ key?, title, roles?, sections }`: with several tabs each needs a `title`; `roles` takes built-in role names (`developer`, `editor`, `contributor`, `viewer`, …) or custom role ids of the project or its organization, and an unknown one answers `400 invalid_dashboard` at `tabs[i].roles[k]`. Keys are unique across the whole definition. One untitled tab without roles is stored as `{ sections }`.

A whole definition:

```http
PUT /v1/dashboards/project/:projectId/definition
Content-Type: application/json

{
  "sections": [
    { "key": "blog", "title": "Blog", "widgets": [
      { "key": "posts", "widget": "query", "width": 3, "title": "Posts", "settings": { "view": "all-posts", "display": "number" } },
      { "widget": "text", "width": 9, "settings": { "text": "**This week:** the spring issue." } },
      { "widget": "view", "width": 12, "settings": { "view": "post-calendar" } },
      { "widget": "quick-links", "width": 6, "settings": { "links": [{ "label": "Website", "url": "https://example.com" }] } }
    ] }
  ]
}
```

The rules the server checks:

- **Sections**: 1 to 12; each has `widgets` and may have a `title` (up to 80 characters).
- **Widgets**: at most 24 in a section and 48 in all. Each has a `widget` id the project knows, a `width` of 3 to 12, and optional `title` and `settings`. A widget that is not `repeatable` is placed once.
- **Keys**: `key` names a section or a widget (letters, digits and hyphens, up to 40). Keys left out are assigned (`s1`, `w1`).
- **Settings**: checked against the widget's `settingsSchema` and its own check. A `view` must be a shared saved view of the dataset (`?dataset=`, else the default dataset) that the saving admin can read.

The generic widgets take a saved view, never a query:

- **`view`** `{ view }`: the view in its own layout. Its data is the view's first 20 rows (`{ dataset, view, total, rows, chart?, groups? }`). A board, calendar or timeline takes at least 8 columns: a narrower `width` is widened when saved and shown.
- **`query`** `{ view, display, limit, by }`: `display` is `number` (`total`), `list` or `table` (`rows`, with the view's first four `columns` of text, numbers and dates), or `chart` (`chart`: counts per value of `by`, else the chart view's own field).
- **`text`** `{ text }`: Markdown, up to 4,000 characters.

The data runs with the viewer's permissions: a viewer who cannot read the view's type gets `400 invalid_widget_settings`, the same as for a view that does not exist.

`PATCH /v1/projects/:projectId` refuses `settings.dashboard` with a hint to these routes. The instance dashboard has no definition (`404 not_found`).

### The organization dashboard's definition

The organization's administrators (`administrator`, or the superadmin; an organization token with that role too) arrange the organization dashboard with the same routes and rules. The definition is stored in the organization settings (`settings.dashboard`).

```http
GET    /v1/dashboards/organization/:organizationId/definition
PUT    /v1/dashboards/organization/:organizationId/definition
PATCH  /v1/dashboards/organization/:organizationId/definition
DELETE /v1/dashboards/organization/:organizationId/definition?dryRun=1
```

- **Widgets**: the organization's catalogue (`projects`, `attention`, `usage`, `activity`, `text` and the plugins' organization widgets); a project widget answers `400 unknown_dashboard_widget`.
- **Tabs**: `roles` takes the organization roles `developer` and `member` (`administrator` sees every tab anyway); another answers `400 invalid_dashboard` at `tabs[i].roles[k]`.
- **Never in code**: `…/owner` and `…/definition/code` answer `404 not_found`.
- **Activity**: `dashboard.updated` and `dashboard.reset` on the organization.
- **`403 forbidden`**: a member or developer of the organization, a project admin who does not administer it, or a limited token.

### Templates

A project's use cases and a starting dashboard built for each (project admins). Guide: [Dashboards › Start from a template](../../guides/dashboards.md#start-from-a-template).

```http
GET  /v1/dashboards/project/:projectId/templates
POST /v1/dashboards/project/:projectId/templates/:template/apply
GET  /v1/dashboards/project/:projectId/templates/:template/code
```

`GET …/templates` answers the use cases and every template:

```json
{
  "dashboard": { "scope": "project", "id": "p1", "custom": false, "owner": "live", "editable": true },
  "useCases": {
    "primary": "website",
    "looksLike": "a website",
    "matches": [{ "id": "website", "score": 5, "signals": ["sites", "public pages with a slug", "SEO plugin", "analytics", "webhooks"] }]
  },
  "templates": [{
    "id": "website", "title": "Website", "description": "…", "useCase": "website",
    "recommended": true, "includes": ["leads"], "applicable": true, "widgets": 14,
    "definition": { "sections": [ … ] },
    "skipped": [{ "widget": "seo.score", "title": "SEO score", "reason": "the seo plugin is off or not installed" }]
  }]
}
```

- **`useCases`**: what the project is for, computed from its facts each time, never stored. A use case applies from 2 points; `primary` is the highest (ties: workspace, website, leads), or `general` when none applies.
- **`templates`**: `website`, `workspace`, `leads` and `default`. Each `definition` is built for this project: its views, types, modules and plugins. A widget whose module, plugin, permission or saved view is missing is in `skipped` with the reason, never placed.
- **`recommended`**: the primary use case's template. `includes` names the other use cases whose sections it stacks below, without placing a widget twice. A project nobody arranged shows this template as its dashboard.
- **`applicable`**: it places at least one widget here.
- **`saved`**: a template the organization saved (below), built for this project like the others; `savedAt` and `savedBy` say when and by whom.
- **`saveable`** (top level): you may save and delete the organization's templates; `limit` is how many it keeps (20).

The organization dashboard has the same `GET …/templates` and `POST …/apply` under `/v1/dashboards/organization/:organizationId` (its administrators): the template `default` (the built-in home) and the templates saved from the organization dashboard. `useCases.primary` is `general` there.

`POST …/apply` takes `{ "mode": "replace" | "append", "tab"?: "<key>", "dryRun"?: true }` (`dryRun` also in the query). On a dashboard with tabs it changes the tab named by `tab` (the first by default); a new key adds a tab titled after the template. `replace` makes the template the dashboard; `append` adds its sections below the current ones, without the widgets already placed; a section whose title the dashboard already has takes the new widgets. The answer is the saved definition with `{ template, mode, changes, skipped }`; `changes` lists each `tab_added`, `tab_removed`, `tab_changed`, `tab_moved`, `section_added`, `widget_added`, `widget_removed`, `widget_changed` and `widget_moved`. A dry run saves nothing. The activity log records `dashboard.updated`.

`GET …/templates/:template/code` (`schema:write`) returns the template as a `separe.dashboard.ts` module, for a dashboard [defined in code](#a-dashboard-defined-in-code).

Errors:

- **`404 unknown_dashboard_template`**: no template of that id; the hint lists them.
- **`400 template_not_applicable`**: the template places nothing here, or `append` would add nothing new.
- **`400 bad_request`**: `mode` is not `replace` or `append`.
- **`409 dashboard_managed_in_code`**: the dashboard is deployed from code; the hint names `…/templates/:template/code`.
- **`403 forbidden`**: templates need `admin` on the project (the code route `schema:write`).

#### Templates of the organization

The organization's administrators save a dashboard as a template, which its projects (or, saved from the organization dashboard, the organization dashboard) offer next to the built-in ones. The templates are stored in the organization settings (`settings.dashboardTemplates`).

```http
POST   /v1/dashboards/:scope/:id/templates
DELETE /v1/dashboards/:scope/:id/templates/:template?dryRun=1
```

- **`POST`** takes `{ "title": "Client site", "description"?: "…", "tab"?: "<key>", "dryRun"?: true }` and saves the stored dashboard (the tab named by `tab`, else the first). The id comes from the title (`client-site`); the same title replaces the template. The answer is `{ template, replaced }`; the activity log records `dashboard.template_saved` on the organization.
- **`DELETE`** removes a saved template: `{ deleted }`; the activity log records `dashboard.template_deleted`. Dashboards that started from it keep their definition.

Errors:

- **`400 invalid_dashboard_template`**: a `title` of 1 to 80 characters is needed, a `description` takes up to 300.
- **`400 dashboard_template_limit`**: the organization keeps 20 templates; delete one first.
- **`400 bad_request`**: the dashboard has no widgets to save, or the template is built in.
- **`404 unknown_dashboard_template`**: no saved template of that id.
- **`403 forbidden`**: saving and deleting need an administrator of the organization (a project admin who is not one only applies them).

### A dashboard defined in code

The project dashboard can be deployed from the site's `separe.config.ts` with the schema: `dashboard` in the body of [`POST /v1/projects/:projectId/schema/deploy`](schema-and-structure.md) (`separe schema deploy`). Guide: [Dashboards › Define the dashboard in code](../../guides/dashboards.md#define-the-dashboard-in-code).

A deployed dashboard is owned by code (`dashboard.owner: "code"`). `PUT`, `PATCH` and `DELETE …/definition` and MCP `update_settings` answer `409 dashboard_managed_in_code`, dry runs too, with a hint to the ways below.

```http
GET /v1/dashboards/project/:projectId/definition/code
PUT /v1/dashboards/project/:projectId/owner
```

- **`GET …/definition/code`** (`schema:write`): the definition, stored or default, as a `separe.dashboard.ts` module of `defineDashboard` (`text/plain`). `separe schema pull --format dashboard` calls it; agents use `call_api`.
- **`PUT …/owner`** (`admin`): `{ "owner": "code" | "live", "dryRun"?: true }`. `live` lets project admins arrange the dashboard again; `code` refuses the live writes. The definition stays. The answer is `{ from, owner, changed, dryRun, saved, note }`; the activity log records `dashboard.owner_changed`. `separe api PUT '/v1/dashboards/project/{project}/owner'` calls it.

A deploy over a dashboard arranged in the Studio (owner `live` with a stored definition) reports `dashboard_managed_live` in its `dashboard` part unless it has `takeover: true`.

Errors:

- **`404 unknown_dashboard_widget`**: no widget of that id on this dashboard. In a definition, `400` with `details.path`.
- **`400 invalid_dashboard`**: the definition's shape, a width, a title, a key, or a widget that cannot repeat placed twice (`details.path`).
- **`403 dashboard_widget_hidden`**: the widget needs a permission, module or plugin you do not have here.
- **`400 invalid_widget_settings`**: settings outside the widget's schema (`details.issues`; in a definition also `details.path`), or a saved view that is missing, personal or not readable.
- **`403 forbidden`** on the definition: arranging the dashboard needs `admin` on the project.
- **`409 dashboard_managed_in_code`**: a write to a dashboard deployed from code ([A dashboard defined in code](#a-dashboard-defined-in-code)).
- **`400 bad_request`** on `…/owner`: `owner` is not `code` or `live`.
- **`403 widget_call_read_only`**: a widget's data provider tried to write (it may call `GET` routes only).
- **`403 forbidden`**: someone else than the superadmin opens the instance dashboard, or the credential cannot use the dataset in `?dataset=`.
- **`400 bad_request`**: `settings` is not JSON.
- **`404 not_found`**: an unknown dashboard (the instance dashboard's id is `server`).
