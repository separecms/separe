# Organizations

An organization groups projects and people. Every project belongs to one organization (`organization` in `list_projects`). Guide: [Organizations](../../../docs/guides/organizations.md); HTTP: [Organizations](../../../docs/reference/http-api/organizations.md#organizations).

## Roles

Organization roles are separate from project roles:

| Role | Can |
|---|---|
| **administrator** | Admin of every project of the organization; members, organization tokens, modules |
| **developer** | Creates projects |
| **member** | Sees only the people of their own projects |

The instance admin (superadmin) creates organizations, sets quotas and suspends them.

## Look first

- `list_organizations`: yours, your role in each, and `canCreateProjectsIn`.
- `get_organization` (toolset `organizations`) for one: your role, quotas, usage, settings, and whether it is suspended.
- `get_organization { usage: true }` for usage in detail: storage per project and kind, members by role, API requests per month for a year, and (administrators) AI spend this month per project with its budget.
- `get_organization { overview: true }` for "what needs attention here": project health and setup, members and pending invitations, quota usage, recent activity, and your open tasks and new form submissions per project. It shows only what your role allows ([The organization home](../../../docs/guides/organizations.md#the-organization-home)).
- `whoami` lists the organizations your connection reaches, each with its `status` (`active`, `revoked`, `disabled`). An account connection can span several organizations: pass `project` (or `organizationId`) for the one you mean.
- Pointing a person to a screen: `whoami.studio` says where things are. On a server with one organization (`server.singleOrganization: true`) the Studio has no organization switcher and no All organizations, and an instance admin finds the organization's settings in **Server admin › Organization**; other administrators use **Organization settings** ([Organizations › One organization](../../../docs/guides/organizations.md#one-organization)).

## Connections (administrators)

- `call_api` `GET /v1/organizations/<organization>/agent-connections`: every agent people connected with their own account (OAuth apps, personal agent tokens) that reaches the organization, with person, client, projects, permissions, status and last use.
- `call_api` `DELETE /v1/organizations/<organization>/agent-connections/<id>` with `confirm: true` ends one in this organization only; it keeps working in the person's other organizations. Ask the user first.
- `call_api` `PATCH /v1/organizations/<organization>` with `body: { settings: { personalAgentAccess: false } }` and `confirm: true` stops all of them here at once; project and organization tokens keep working. Turning it back on is for a person in the Studio (`403 human_required`).
- A project tool answering `personal_agent_access_disabled` or `agent_access_revoked` means that organization shut your connection out. Tell the user; do not try another route.

## Members

- Invite someone: `invite_members { scope: "organization", emails: [<address>], role }` (administrators only). People already in the organization join at once; others get an email. Making someone administrator needs a person in the Studio.
- Invite several: `invite_members { scope: "organization", emails }` (up to 100), optionally `projectIds` and `projectRole` for a role in those projects. `dryRun: true` first; show each address's status.
- Project access is separate: `call_api` `POST /v1/projects/<project>/members` ([people-and-roles](people-and-roles.md)), or one role for many people in many projects: `update_members { scope: "organization", userIds, projectIds, role, dryRun: true }`, then without `dryRun`.
- Everything else of the project's organization goes through `call_api` on `/v1/organizations/<organization>/…`: single member changes, invitations, projects, usage, modules, activity. Other organizations are out of reach.

## Organization roles

Custom roles the organization defines once; every project of the organization offers them next to the built-in roles and its own roles. Guide: [Organization custom roles](../../../docs/guides/access-control/members.md#organization-custom-roles).

- `list_roles { scope: "organization" }`: the roles with their permissions, type scope (`types`) and how many members, projects and invitations use each. Anyone in the organization may read them.
- `upsert_role { scope: "organization", name, description, permissions, types }` creates one; with `id` it changes one (a field left out keeps its value). Organization administrators only. Show the permission list and the types in plain words before saving: a change applies in every project at once.
- `permissions` never include `admin`; there is no dataset scope. A type a project does not have matches nothing there.
- `delete_role { scope: "organization", id, confirm: true }`: `409 role_in_use` while it is assigned, with the projects and people. Ask the user for a replacement and pass `reassign` (not `admin`: that needs the instance admin). Members in archived projects become viewers.
- Moving a project to another organization turns its members with roles of the old organization into viewers: say so after the transfer's dry run (`organizationRoleMembers`).

## Projects

- New project: `create_project` with `name`, optionally `dataset` (the first dataset's name, default `production`) and `organizationId` when you can create projects in several organizations. It needs an organization token, or a personal agent token of an organization administrator or developer. The organization's project quota applies: `409 quota_exceeded` means tell the user; only the instance admin raises quotas. Then set it up: [project-settings](project-settings.md#new-project-or-site).
- `400 organization_required`: name the organization with `organizationId`.
- Move a project to another organization: `call_api` `POST /v1/projects/<project>/transfer` with `body: { organizationId }`, `dryRun: true` first (it lists who joins the target organization and which credentials lose access), show it, then `confirm: true`. It needs the administrator role in the project's organization and administrator or developer in the target one (`403 transfer_not_allowed` otherwise).
- Archived projects are hidden; `list_projects` with `archived: "include"` shows them.

## Modules for the organization

An organization administrator can turn optional modules and plugins off for its projects: `update_settings` with `scope: "organization"`, `section: "modules"` (or `"plugins"`) and `value: { "<name>": false }`. `true` or `null` removes the entry, so the organization follows the server again. An organization only turns things off: turning on a module the server keeps off is accepted and changes nothing. See [modules-and-plugins](modules-and-plugins.md).

## Suspension and new organizations

- `423 organization_suspended`: the organization's projects are read-only (reads and the delivery API keep working). Tell the user; only the instance admin lifts a suspension. Suspending or deleting organizations is for people.
- New organizations (the instance admin's personal token without an organization scope): `create_organization` with a `name`, optionally `administratorEmail` and `quotas`.

## Organization tokens

An agent that should create and run projects for a whole organization uses an organization token; a person creates it in the organization's settings. Approvals can be required on it ([Require approval on organization tokens](../../../docs/guides/organizations.md#require-approval-on-organization-tokens)). See [tokens-and-agents](tokens-and-agents.md).

## Organization email

An organization can have its own email transport for the projects that inherit theirs (`get_settings` and `update_settings` with `scope: "organization"` and `section: "email"`): see [email](email.md#organization-email).
