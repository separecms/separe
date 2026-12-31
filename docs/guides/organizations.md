---
updated: 2026-12-31
---

# Organizations

An **organization** groups projects and the people who work on them, like Sanity's organizations. Use this page to manage organization roles, quotas, transfers and organization tokens.

Every project belongs to exactly one organization, and one account can belong to several. People hold an **organization role** in each organization, separate from their role in each project. An agency puts each client in its own organization. A small team usually has one.

![The Demo organization's home: counts of projects, setup, members and submissions waiting, then the projects table with health, your role, members, languages and age](../images/studio-organizations.png)

- The Studio's organization home, All organizations, the switcher and organization settings are in [In the Studio](#in-the-studio).
- A server with one organization has a simpler Studio: no switcher, no All organizations, and the organization's sections in Server admin ([One organization](#one-organization)).
- Project roles are in [Access control](access-control.md).
- Every route is in the [HTTP API reference](../reference/http-api/organizations.md#organizations).

**On this page**

- [Concepts](#concepts)
- [The default organization](#the-default-organization)
- [Organization roles](#organization-roles)
- [The superadmin](#the-superadmin)
- [Who sees whom](#who-sees-whom)
- [Members and invitations](#members-and-invitations)
- [Projects in an organization](#projects-in-an-organization)
- [The organization home](#the-organization-home)
- [In the Studio](#in-the-studio)
- [Quotas and usage](#quotas-and-usage)
- [Suspending an organization](#suspending-an-organization)
- [Transferring a project](#transferring-a-project)
- [Organization tokens](#organization-tokens)
  - [Require approval on organization tokens](#require-approval-on-organization-tokens)
- [Rate limits on organization tokens](#rate-limits-on-organization-tokens)
- [Connections](#connections)
  - [What a connection reaches](#what-a-connection-reaches)
  - [See and revoke connections](#see-and-revoke-connections)
  - [Turn personal agent access off](#turn-personal-agent-access-off)
- [Modules and plugins](#modules-and-plugins)
- [Email](#email)
- [Agents](#agents)
- [Audit log](#audit-log)
- [Errors](#errors)

## Concepts

- **Organization**: a group of projects and members, `{ id, name, slug, quotas, settings }`. Ids start with `org_`. The slug is lowercase letters, digits and dashes, unique on the instance.
- **Organization role**: `administrator`, `developer` or `member`. One per person and organization.
- **Project role**: `owner`, `admin`, `developer`, `editor`, `contributor`, `viewer` or a custom role. One per person and project ([Access control: built-in roles](access-control.md#built-in-roles)).
- **Superadmin**: an instance admin (`isInstanceAdmin`). Creates organizations, sets quotas, suspends organizations, transfers projects and sees every organization.
- **Organization token**: a bearer secret (`tsg_…`) for agents and scripts, valid in one organization only.

## The default organization

A new server has one organization, with the id `org_default`. It is named after the server's address (the host of `SEPARE_PUBLIC_URL`), or *Default* on `localhost`.

- **What goes there**: projects created without an organization. That is the first project of the setup, and projects the superadmin creates while it is the only organization.
- **One team** (a company, a blog, a newsroom): it is your organization. Rename it in **Organization settings › General**.
- **An agency with clients**: rename it after the agency and keep the agency's own projects in it. Create one organization per client (`POST /v1/organizations`, MCP `create_organization`), each with its own administrator.
- **Several organizations**: `POST /v1/projects` needs `organizationId` (`400 organization_required` without it), also for a superadmin who is a member of none of them.
- **Deleting it**: like any other organization, once it has no projects, [deleted ones](projects.md#deleted-projects) included. A project created later without an organization goes into the oldest one.

## Organization roles

An organization has three roles: **administrator** (manages the organization, and is `admin` in each of its projects), **developer** (creates projects and owns them) and **member** (sees the organization and the people they share a project with). Otherwise a person's project role decides their access. What each role may do: [Permissions: organization roles](../reference/permissions.md#organization-roles).

A person can also belong to an organization **without an organization role**. That is someone who was added to one of its projects while the organization's [default role](#the-default-role-for-new-members) is `none`. They see the organization and open their own projects. `GET /v1/organizations` shows them with `role: null`.

An organization can also define **custom roles** for all its projects, such as "Client editor": **Organization settings › Roles** ([Organization custom roles](access-control/members.md#organization-custom-roles)). They are project roles, not organization roles.

`GET /v1/projects/:projectId` tells where the access comes from. `organizationRole` is `"administrator"` when the caller's admin access comes from their organization role (for an organization token, its role). Otherwise it is `null`.

## The superadmin

Instance admins are the superadmin of every organization. They:

- create organizations (`POST /v1/organizations`, MCP `create_organization`) and name the first administrator;
- set quotas and suspend or reactivate organizations, with `PATCH /v1/organizations/:oid` and `quotas` or `suspended`. Nobody else can;
- delete empty organizations (`DELETE /v1/organizations/:oid`), without projects and without [deleted projects](projects.md#deleted-projects);
- see every organization, with the role `administrator` in each. `member: false` in `GET /v1/organizations` says they are not a real member;
- transfer any project between organizations;
- are not limited by the `apiRequestsPerMonth` quota;
- can still change a suspended organization: its members, settings and transfers.

The `projects` and `members` quotas apply to the superadmin too. A suspended organization's projects are read-only for them as well.

Suspending and deleting organizations, and managing organization tokens, are for people signed in to the Studio. Agents get `403 human_required` for a suspension and `403 studio_only` for the rest ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

## Who sees whom

Separe keeps organizations private from each other, and people private inside an organization:

- **Outsiders** learn nothing. Every organization route answers `404 organization_not_found` to callers who cannot see the organization, whether it exists or not, so ids cannot be probed. Project lists, `GET /v1/auth/me`, MCP `list_projects` and `list_organizations` list only what the caller can see.
- **Administrators** see every member, each account's status and every pending invitation (`visibility: "all"`).
- **Developers and members** see the people they share a project with and the organization's administrators (`visibility: "shared-projects"`), by name, without emails, account status or invitations. In Sanity every member sees the whole organization. In Separe, a client of an agency never sees the agency's other clients ([Who sees whom](access-control.md#who-sees-whom)).

`GET /v1/organizations/:oid/projects` follows the same rule. Administrators and organization tokens get every project. Everyone else gets the projects they are a member of.

## Members and invitations

Examples on this page run against the [demo project](../getting-started/demo.md) (`separe demo`).

- The demo project is in the **Demo organization** (id `org_default`).
- The demo also creates **Acme Agency** (slug `acme`), with one project, *Acme website*, and its own administrator, `acme@example.com` with the password `demo`. Use it to try the organization switcher and transfers (below).

Sign in as the demo admin, `demo@example.com`, who is the superadmin:

```bash
export SEPARE=http://localhost:4400
curl -c cookies.txt -X POST "$SEPARE/v1/auth/login" -H 'Content-Type: application/json' \
  -d '{ "email": "demo@example.com", "password": "demo" }'
export CSRF=…   # the csrfToken of the response
curl -b cookies.txt "$SEPARE/v1/organizations"
```

The response:

```json
{
  "organizations": [{
    "id": "org_default",
    "name": "Demo organization",
    "slug": "demo",
    "role": "administrator",
    "member": true,
    "projectCount": 1,
    "memberCount": …,
    "suspended": false
  }, …]
}
```

Create another organization as the superadmin. Its first administrator (`administratorEmail`) is optional:

```bash
curl -b cookies.txt -X POST "$SEPARE/v1/organizations" -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' -d '{ "name": "Northwind", "slug": "northwind" }'
# → 201 { "organization": { "id": "org_…", "name": "Northwind", "slug": "northwind", … }, … }
```

Naming the administrator gives a role that administers, so you confirm it is you, the superadmin too. Send your password with the change (with two-factor authentication: `code`). Without it the answer is `403 reauth_required` ([Step-up confirmation](../reference/http-api/accounts.md#step-up-confirmation)):

```bash
curl -b cookies.txt -X POST "$SEPARE/v1/organizations" -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d '{ "name": "Northwind", "administratorEmail": "lead@example.com", "currentPassword": "…" }'
```

Add a person with `POST /v1/organizations/:oid/members` (administrators):

```bash
curl -b cookies.txt -X POST "$SEPARE/v1/organizations/org_default/members" \
  -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d '{ "email": "dev@example.com", "role": "developer" }'
```

The response (`201`):

```json
{
  "member": null,
  "invitation": {
    "id": "inv_…",
    "email": "dev@example.com",
    "role": "developer",
    "status": "pending",
    …
  },
  "emailSent": true
}
```

- Someone the organization already knows (an organization role, or a membership in one of its projects) gets the new role at once.
- Everyone else gets an invitation email, valid for 7 days. They join when they accept, whether they already have an account on the instance or not.
- The answer is the same in both cases, so an administrator cannot use it to find out which addresses have accounts on the instance.
- The superadmin adds existing accounts directly.
- The organization's `members` quota applies when the invitation is sent, and again when it is accepted.

Managing members:

- **Change a role** with `PATCH …/members/:userId` (`{ "role": "administrator" }`). **Remove someone** with `DELETE …/members/:userId`.
- Granting or taking away the administrator role, and removing an administrator, needs a person, because administrators create organization tokens. Members and roles are Studio only: agents get `403 studio_only`. Giving the role (also by invitation or in bulk, and owner or admin in the organization's projects) asks you to confirm it is you, the superadmin too, and the administrators get a notice. Over the API, send `currentPassword` (or `code`) with the change; without it the answer is `403 reauth_required`.
- Every person may remove themselves (leave). Removing a member also removes their memberships in the organization's projects.
- An organization always keeps at least one administrator. Demoting or removing the last one answers `409 last_administrator`.
- Every project keeps an owner. Someone who is the only owner of a project there cannot be removed and cannot leave: `409 sole_owner` names the projects. Make someone else owner first.
- Only an owner removes an owner. Removing someone who owns a project there needs a person who owns those projects, or an instance admin. Agents and organization tokens get `403 studio_only`, other administrators `403 forbidden`.
- Resend or revoke a pending invitation with `POST …/invitations/:id/resend` and `DELETE …/invitations/:id`. In the Studio, **Revoke** is in Organization settings › Members.
- Accepting an invitation never lowers the role of someone who is already an administrator, or a developer when the invitation says member.
- Invite links are returned only to people, and only when no email leaves the server or sending failed. Agents never get them.
- **Several people at once:** send `emails` instead of `email`, optionally with `projectIds` and `projectRole` for a role in some projects, and `dryRun: true` for a preview ([Invite several people to an organization](access-control/members.md#invite-several-people-to-an-organization)).
- **One role in many projects:** `PATCH …/members` with `userIds`, `projectIds` and `role`, or **Set role in projects…** in **Organization settings › Members** ([Bulk changes](access-control/members.md#across-an-organizations-projects)).

### The default role for new members

People also join an organization when they are added to one of its projects: as a project member, by invitation, or when a project moves in. They then get the organization's **default role**, `settings.defaultRole`. Administrators set it:

```bash
curl -b cookies.txt -X PATCH "$SEPARE/v1/organizations/org_default" -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' -d '{ "settings": { "defaultRole": "none" } }'
```

- The values are `developer`, `member` (the default) or `none`.
- It cannot be `administrator`. A project admin who adds people to a project would otherwise make them admin of every project of the organization.
- With `none`, they get no organization role. They open their projects and see the people of those projects, nothing more.
- The superadmin never joins this way. Creating or joining a project in an organization leaves them outside it, because they already reach every organization. `GET /v1/organizations` keeps showing them with `member: false` there.

### Sign-ins of members

**Organization settings › Sign-ins** shows administrators when the members signed in and which attempts failed. Use it when a colleague cannot get in, or to check an account.

- **Each row:** the time, the person, the result, the method and browser, the country and the address. A failed attempt says what to do next, for example *Wait 15 minutes, then try again*.
- **Filters:** the period (the last 7 days by default), one person, and **Failed only**. **Members** has **Sign-ins** in the menu of each person.
- **Only your members.** Attempts of a person show from the time they joined, and until they leave. An attempt with a mistyped address is not here: only the server's admins see those.
- **Addresses are shortened** (`203.0.113.0`), or hashed or left out when the organization's [IP policy](client-details.md) says so. Never the full address.
- **How long:** as long as the server keeps its [security log](../self-hosting/security.md#sign-ins-and-live-traffic), 7 days by default. The page says it under the table.

When many sign-ins fail against a member's account, the administrators get an email and a notice in the Inbox that opens this page ([Alert on failed sign-ins](../self-hosting/security.md#alert-on-failed-sign-ins)). Each person turns the email off in **Account › Notifications**.

The page is for people: agents and tokens get `403 studio_only`.

## Projects in an organization

Organization **administrators and developers** create projects, as do organization tokens and the superadmin:

```bash
curl -b cookies.txt -X POST "$SEPARE/v1/projects" -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d '{ "name": "Spring campaign", "organizationId": "org_default" }'
```

The response (`201`):

```json
{
  "project": {
    "id": "…",
    "name": "Spring campaign",
    "organizationId": "org_default",
    "organization": { "id": "org_default", "name": "Demo organization", "slug": "demo" },
    …
  },
  "hint": "Next: …"
}
```

- `POST /v1/projects` takes `organizationId`. Without it, the project goes into the caller's only organization. A caller in several organizations gets `400 organization_required`, with the list.
- For the superadmin, who sees every organization, "the only organization" is the one they are a real member of.
- `POST /v1/organizations/:oid/projects` does the same for one organization.
- The project starts empty ([New projects](projects.md#new-projects)).
- The person who creates it is its owner. A project an organization token creates has no owner; the organization's administrators are admin.
- The `projects` quota applies.

Every project object carries `organizationId`. Project lists (`GET /v1/projects`, `GET /v1/auth/me`) add `organization: { id, name, slug, suspended? }`. `GET /v1/projects?organizationId=org_default` lists one organization's projects.

## The organization home

One read answers what the organization needs: the Studio's organization home uses it, and agents call it with the MCP tool `get_organization { overview: true }` (its activity: `list_activity { scope: "organization" }`).

```bash
curl -b cookies.txt "$SEPARE/v1/organizations/org_default/overview"
```

The answer, shortened:

```json
{
  "organization": { "id": "org_default", "name": "Demo organization", "slug": "demo", "suspended": false },
  "role": "administrator", "superadmin": false, "member": true,
  "can": { "createProject": true, "invite": true, "manageSettings": true, "readActivity": true },
  "projects": {
    "total": 1, "active": 1, "archived": 0,
    "health": { "healthy": 1, "warning": 0, "error": 0, "setup": 0, "unknown": 0 },
    "setup": { "complete": 0, "done": 4, "total": 8 },
    "items": [{
      "id": "…", "name": "Demo site", "dataset": "production",
      "status": { "done": 4, "total": 8, "next": { "title": "Invite your team", … }, "members": 1 }
    }],
    "partial": false
  },
  "members": { "count": 3, "pendingInvitations": 1 },
  "quotas": { "projects": 5 },
  "usage": { "projects": 1, "members": 3, "storageBytes": 130048, "apiRequestsThisMonth": 4 },
  "activity": {
    "scope": "organization",
    "events": [{ "summary": "Published “Welcome”", "project": { "id": "…", "name": "Demo site" }, … }]
  },
  "tasks": { "open": 0, "byProject": [], "items": [] },
  "submissions": {
    "unread": 4,
    "byProject": [{ "project": { "id": "…", "name": "Demo site" }, "unread": 4 }]
  }
}
```

Who sees what:

- **Projects**: the ones you can open. Administrators, the superadmin and organization tokens see all of them.
- **Health**: only for projects you administer. The others count as `unknown`.
- **Pending invitations**: administrators only. Others get `null`.
- **Activity**: administrators get the organization's log (`scope: "organization"`). Others get the projects where they hold `activity:read` (`scope: "projects"`), narrowed to their datasets and types. Without it, `scope` is `"none"` and the list is empty. Addresses and browsers are left out.
- **Tasks**: what needs you in each project whose content you read, the Inbox's **Needs you** count ([The count](inbox.md#the-count)), with the tasks among it.
- **Submissions**: new form submissions in each project's default dataset.

Limits:

- Status, tasks and Submissions are computed for the first 100 active projects. Past that, `projects.partial` is `true`.
- Activity returns the newest 6 events.
- Anyone who cannot see the organization gets `404 organization_not_found`, as on every organization route.

## In the Studio

The Studio shows an organization the way it shows a project ([One shell at every level](studio.md#one-shell-at-every-level)):

- **The sidebar**: **Dashboard** (the organization home), **Projects**, **Usage** and, for administrators, **Activity**; **Settings** at the bottom opens the [organization's settings](#organization-settings).
- **The top bar**: the organization switcher (on a server with several), then **Projects**, which opens one of the organization's projects or **All projects**.
- **All organizations**, on a server with several.

### One organization

Most servers have one organization. While the server has exactly one, the Studio leaves out what only matters with several:

- **No switcher** and no **All organizations**. The logo and **All projects** open the organization's home. `/admin/organizations` opens it too.
- **Server admin › Organization**: for the instance admin, the organization's own sections are a group of Server admin, after **People**: General, Projects, Usage, Members, Roles, Two-factor and Project backups. Each is at `/admin/instance/organization/<section>`.
- **One page for what both have**: API, Approvals, Client details, Notifications, Email, AI and Modules & plugins are one Server admin page each, the server's part first and the organization's part under it (**Organization: …**, `#organization`). The organization's AI tabs are the same tabs of Server admin › AI, and its activity settings are part of **Server admin › Activity › Settings**; the server's activity log already has the organization's events.
- The links on the organization home and its sidebar stay in the organization: **Settings** there opens the [organization's settings](#organization-settings), for the instance admin too. Server admin has the same settings beside the server's.
- **Account** opens on **Profile** and has no Overview.

The mode follows the number of organizations, not a setting. Create a second one in **Server admin › Organizations** and the switcher, All organizations and the Account overview come back at once. Delete it and they go again. Agents read the same from `whoami` (`server.singleOrganization` and `studio`, [MCP tools](../reference/mcp-tools/core-tools.md#context-tools)).

### Several organizations

**The switcher.** The top bar shows the current organization with a switcher, like Sanity's organization menu.

- It lists your organizations with your role in each, and *Suspended* where it applies.
- It has a search field when there are many.
- For the current organization it has **Organization settings**, and **Members** for those who manage them.
- It links to **All organizations** and, for the instance admin, to **Manage in Server admin** (Server admin › Organizations).
- Inside a project, the current organization is the project's. Elsewhere it is the one you used last, remembered per user in this browser. Without one, it is the first organization you are a member of.
- Choosing another organization opens that organization's home.
- The switcher is hidden when you belong to one organization only. The instance admin sees it, with every organization, while the server has several.

**The organization home.** **Dashboard** in the organization's sidebar is its home, `/admin/organizations/<id>`. **Projects** in the top bar opens a menu: **All projects** (the home), and below it the organization's projects with your role in each, one click away. The menu searches from six projects up. The URL names the organization, so a reload or a shared link opens the same one. The home shows only that organization.

The home is a dashboard in one order of importance. Every number is shown once.

- **Header**: the organization's name and your role (*Superadmin access* where the instance admin is not a member). Under the name: the number of members, and the pending invitations for administrators. The member count opens the Members page for people who manage the organization.
- **Actions**: **New project** (developers and administrators) is the main one. **Invite people** (administrators) opens the invitation dialog on the Members page (`/admin/organizations/<id>/settings/members?invite=1`). **Organization settings** opens the settings. On a server with one organization, the instance admin also gets **Server needs attention (n)** while the server's quick checks warn or fail or its Getting started has open steps; it opens Server admin › Health, where the server's checklist, backups, disk and updates are.
- **Projects**: the organization's projects, one per row, with each project's setup progress and health ([The project list](studio.md#the-project-list)). The heading shows how many there are, and how many need attention when some do. **Show archived** appears when some are archived.
- **Needs your attention**: one list of what waits for you. New form submissions per project come first, then the tasks you can decide. A document with several open tasks (an agent's draft and an approval step, say) is one row that names what each needs. Each row opens the project's Submissions or the task in its Inbox.
- **Usage** (administrators of the organization): projects, API requests this month and storage, against the quotas where they exist. **Usage details** opens the organization's **Usage**.
- **Recent activity**: the newest events. Administrators see the whole organization; others see the projects whose Activity they may read. The card is hidden for people who may read no activity.

On a desktop **Needs your attention** and **Usage** sit side by side; on a phone everything is one column.

Members see only the projects they can open, and only the numbers their role allows. The same data is `GET /v1/organizations/<id>/overview` and the MCP tool `get_organization { overview: true }` ([Organizations › The organization home](#the-organization-home)).

**All organizations.** **All organizations** (`/admin/organizations`, in the switcher and in ⌘K) lists every organization you can open with its projects, the current one first. The instance admin sees every organization, and **Server needs attention (n)** in the header while the server does (it opens Server admin › Health). Each group shows:

- the organization's name, which opens its home, and an **Open** button;
- your organization role. On organizations they are not a member of, the instance admin sees *Superadmin access* instead;
- *Suspended*, when the organization is suspended;
- a small **New project in …** icon button, when you may create projects there (Developer or Administrator);
- a link to the organization's settings.

**New project** creates the project in the organization whose home you are on.

- When you may create projects in several organizations, the form asks which one.
- When the organization has reached its project quota, the form says so (`409 quota_exceeded`). It shows the limit and how many projects the organization has, and says that the instance admin raises quotas.

**A suspended organization.** The instance admin can suspend an organization. Its projects stay readable: content, queries, exports and the delivery API keep working. But they are read-only:

- a banner on every page of the project says so;
- write actions are disabled (editing, publishing, settings), except those that [take access away](#suspending-an-organization): **Revoke**, **Disconnect** and **Remove**;
- the server answers writes with `423 organization_suspended`.

The instance admin can **Lift suspension** from the banner or from **Server admin › Organizations**.

### Organization settings

Every section is at `/admin/organizations/<organizationId>/settings/<section>`. **Projects**, **Usage** and **Activity** are the organization's tools, in its sidebar; the others are its **Settings**, which open with **Settings** at the bottom of the sidebar, from the switcher's menu, with **Organization settings** on the organization home, or from a group on All organizations.

- **Layout**: the same as a project's Settings. The organization's sidebar stays on the left; beside it, **Settings** lists its sections in three groups: **Organization**, **Access** and **Resources**. **Settings** opens the first section your role sees.
- **Where you are**: the breadcrumb above the title names the organization (a link to its Dashboard) and **Settings**. The sidebar starts with the organization's name. Your role in the organization is in the account menu at the top right. The slug is in **General**.
- **Leave organization**: in the **Danger zone** at the bottom of **General**, for members of the organization. A role that does not see General finds it at the bottom of **Projects**. The dialog shows [what you leave](access-control/members.md#what-somebody-leaves). It takes you out of the organization and its projects' memberships. The last administrator cannot leave.
- **Collapse**: next to **Settings** at the bottom of the sidebar, it shrinks the sidebar to icons. Hover or focus an icon for its name. The Studio remembers the choice in this browser, apart from Server admin's.
- **Small screens**: below 1024 px, the organization's links and the settings sections move into the navigation sheet (the menu button in the top bar).

The sections:

- **General**: the name, slug and organization ID, and the **default role for new users** (Administrator, Developer, Member or None).
  - The slug is locked: **Edit** asks first (scripts and agents use it), then the field has **Generate** and **Cancel**. A slug another organization uses is explained under the field, with a free one to use (`409 slug_taken`).
  - Who: developers and administrators edit the name. The slug is the superadmin's: slugs are unique on the server, so a taken one would tell an organization's people which other organizations exist. The default role needs an administrator.
- **Projects**: the organization's projects, and **New project** (quota checked).
  - **Transfer** (the arrows on a row) moves a project to another organization where you are a Developer or Administrator. The same **Transfer…** is also next to **Transfer project** in the **Danger zone** of the project's **Settings › General**, for the organization's administrators and the instance admin.
  - To transfer, pick the organization and click **Preview transfer**. It runs a dry run that lists what changes. Then **Transfer project** asks for confirmation.
  - Who: everyone sees the projects they can open. Developers and administrators create projects. Administrators transfer them.
- **Usage**: projects, members, storage and API requests this month. Each has a bar against its quota, or *no limit* when none is set. The instance admin sees **Edit quotas**.
  - Who: everyone in the organization.
- **Members**: the people in the organization and their organization roles, and pending invitations.
  - **Invite member** asks for one email, or a pasted list, and an **Organization role**. **Also give them a role in projects** adds projects and a role in them. A list shows a preview per address (**Preview**, then **Invite N**). An existing user joins right away.
  - You can change a role or remove someone.
  - **Pending invitations** below the list shows who has not joined yet. **Revoke** ends one after a question: its link stops working at once. Administrators can do it in a suspended organization too.
  - Tick people, then **Set role in projects…**: **All projects** or **Choose projects**, and the **Role in these projects** (built-in or organization role). The preview marks each project **Will apply** or **Blocked**; **Apply** sends one request ([Bulk changes](access-control/members.md#across-an-organizations-projects)).
  - The organization always keeps one administrator. Demoting or removing the last one is refused (`409 last_administrator`). The page explains the fix: make someone else an administrator first.
  - Who: administrators.
- **Sign-ins**: sign-ins and failed attempts of the members ([Sign-ins of members](#sign-ins-of-members)). With one organization on the server, it is **Server admin › Member sign-ins**.
  - Who: administrators.
- **Roles** (`/admin/organizations/<id>/settings/roles`, in the **Access** group): the organization's custom roles, offered in every project of the organization ([Organization custom roles](access-control/members.md#organization-custom-roles)).
  - The table: **Role**, **Permissions**, **Document types** and **Used** (members, projects, pending invitations).
  - **New role** opens **New organization role**: **Name**, **Description**, **Permissions**, and **Document types** (**Every type**, or **Choose per type** with types added by name: no access, read, or read and write). **Edit** in a row's menu opens the same dialog.
  - **Delete** asks first. A role still in use lists its projects and people and asks for a **Replacement role**: **Move members and delete**.
  - Who: administrators edit; everyone in the organization sees the roles.
- **API**: every credential that reaches the organization, on one page. **Connect an agent** opens the same dialog as in a project.
  - **Organization tokens**: tokens for robots, with the **Developer** or **Administrator** role. They create and manage projects only inside this organization. The secret and the `claude mcp add` command are shown once.
  - **Connections**: the agents people connected with their own account that reach this organization: OAuth apps and personal agent tokens. See [Organizations: connections](#connections).
  - Each row shows the person, the client or token name, the projects here, the permission cap, the status and when it was last used.
  - **Revoke** ends one connection in this organization only.
  - **Allow personal agent access** turns all of them off at once, or back on. Project and organization tokens are not affected.
  - Who: administrators.
- **Two-factor** (in the **Access** group): require two-factor authentication of every member or of some organization roles, with the days to set it up. The page counts who has it and lists those without it, with **Send a reminder** ([Two-factor authentication required by policy](access-control/accounts.md#two-factor-authentication-required-by-policy)).
  - Who: administrators.
- **Single sign-on** (in the **Access** group): members sign in with Google Workspace, Microsoft Entra ID, Okta or another provider. The page leads through the setup, says who may join, and can require it ([Single sign-on](single-sign-on.md)).
  - Who: administrators.
- **Approvals** (in the **Access** group): the [approval rules](approvals.md#approval-rules) for every project of the organization and for agents' calls on the organization itself. Projects can add rules and change a [recommended](approvals.md#required-and-recommended) one, never take one of these away.
  - **What waits now** opens the Inbox with the agent calls that wait for an administrator, such as an agent's `create_project` ([Approvals outside projects](approvals.md#approvals-outside-projects)). Administrators get an email for each new one.
  - Who: administrators and instance admins.
- **AI**: four tabs, as in Server admin › AI.
  - **Instructions**: the [instructions](ai-instructions.md#the-instructions-screens) every AI in the organization's projects follows, after the server's and before each project's own. A locked one is binding policy no project can replace.
  - **Personas**: how the assistant answers in the organization's projects ([Personas](ai-assistant.md#personas)).
  - **Agents**: **Pause all agents**, the organization's [kill switch](custom-agents.md#kill-switches), and the [agent templates](custom-agents.md) its projects copy.
  - **Connections** (administrators only): the organization's own AI providers, keys and models, which its projects use before the server's ([Connections of an organization](ai/projects.md#connections-of-an-organization)).
  - Who: everyone who sees the organization reads them; administrators change them.
- **Modules & plugins**: the optional modules, and the plugins of the [plugin catalog](../extending/plugins.md) that the server runs, on or off for this organization's projects. The same tabs, filters and groups as Server admin; turning something off asks first.
  - An organization only turns things off. Items the server keeps off are greyed and stay off.
  - A project admin can still turn a module off for one project.
  - Who: administrators.
- **Backups**: one backup policy for every project of the organization ([Organization backups](organization-backups.md)).
  - **Projects** shows each project's last backup, the next one and any error, problems first. **Policy** sets the targets, the schedule and the retention. **History** lists every backup.
  - Who: administrators.
- **Client details**: how every log of the organization keeps IP addresses, which of the [areas](client-details.md) the server records (forms, security) its projects record too, and how long client details are kept, within the server's limits.
  - Who: administrators.
- **Notifications**: while the [notifications](notification-channels.md) module is on for the organization. Rules that send chosen activity of the organization and its projects to a team chat, email addresses or phones, their channels, the organization's [digests](digests.md) and the delivery log.
  - Who: administrators.
- **Activity**: what happened in the organization and its projects (members, tokens, modules, projects).
  - It has the [Activity](activity.md#in-the-studio) page's timeline, filters, export and archive.
  - Its **Settings** tab sets the retention and archive of organization events.
  - Who: administrators.
- **Email**: the organization's email transport. Projects on **Inherit**, and the organization's invitations, send through it. See [Organization email](../self-hosting/email.md#organization-email).
  - The **Transport** card shows what they use now, the sender and the last 24 hours.
  - **Send test email** in that card tests the transport in use, also while the organization uses the server's. **Check connection** is there once it has its own.
  - **Set up an own transport** opens the form: SMTP (a public mail server) or an API provider, and the sender. The From address is required.
  - **Check and save** connects first and saves only when that works. **Remove** goes back to the server transport.
  - The **Projects** card shows which projects use it and which have their own provider.
  - It is read-only while an instance admin has turned organization transports off (Server admin › Email › Organizations) or while the organization is suspended.
  - Who: administrators.

Quota errors anywhere in the Studio say which quota, its limit and the usage. It is `409 quota_exceeded` for projects, members and storage, and `429 quota_exceeded` when the organization's API requests for the month are used up.

The instance admin sees every section of every organization. A section you may not open is not listed. An organization you do not belong to answers *Organization not found*.

## Quotas and usage

The superadmin can limit an organization. A quota that is not set means no limit. Set quotas with `PATCH`. The organization itself answers the usage: `GET /v1/organizations/<id>` has the limits in `organization.quotas` and the usage in `usage`.

```bash
curl -b cookies.txt -X PATCH "$SEPARE/v1/organizations/org_default" \
  -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d '{ "quotas": { "projects": 5, "members": 20, "apiRequestsPerMonth": 1000000 } }'

curl -b cookies.txt "$SEPARE/v1/organizations/org_default"
```

The parts of the response about quotas and usage:

```json
{
  "organization": { "id": "org_default", "quotas": { "projects": 5, "members": 20, "apiRequestsPerMonth": 1000000 }, "…": "…" },
  "usage": { "projects": 1, "members": 1, "storageBytes": 1843200, "apiRequestsThisMonth": 312, "…": "…" }
}
```

- `null` for one key removes that limit. `"quotas": null` removes them all.
- Every member of the organization can read its usage (`GET /v1/organizations/<id>`, MCP `get_organization`).
- API requests are written to the database every few seconds, so a crash can lose a few seconds of counts.
- `quota_exceeded` carries `details: { quota, limit, usage, adding? }` and a hint that names what frees that quota. `adding` is what the refused request would add, such as the bytes of an upload: the message then says the request would pass the quota, not that it is used up.

The organization's **Usage** (in its sidebar) shows it in detail for every member: a tile per quota (a bar where one is set), the API requests of the last 12 months, storage by kind, and each project's storage. Administrators also see the AI spend this month, in total and per project with its budget. The organization read gives the same with `?usage=detail` (in `usageDetail`):

```bash
curl -b cookies.txt "$SEPARE/v1/organizations/org_default?usage=detail"
```

Agents call `get_organization { usage: true }`. The fields are in the [reference](../reference/http-api/organizations.md).

### The quotas

- **`projects`** counts the organization's projects, archived ones included. Past it, creating a project or transferring one in answers `409 quota_exceeded`.
- **`members`** counts people with an organization role. Past it, these answer `409 quota_exceeded`:
  - adding a member, or inviting a new address;
  - adding someone new to one of its projects, as a member or by invitation, unless the default role is `none`;
  - a transfer that brings in new members.
- **`storageBytes`** counts every stored file of its projects: the media library (each asset once per project) and the [attachments](images-and-media/other-files-and-privacy.md#attachments): comment and discussion attachments (sent and not yet sent), form uploads, files of private documents and plugin sources. `GET …/usage` splits it by source in `storageBySource`. Past it, an upload or a form submission with files that would pass it answers `409 quota_exceeded`.
- **`apiRequestsPerMonth`** counts requests in the calendar month (UTC) to project routes (`/v1/projects/:projectId/…`, `/p/:projectId/…`), plugin routes (`/plugins/<name>/…`) and MCP project tool calls. Past it, those requests answer `429 quota_exceeded` until the month ends.

### Storage reservations

- Uploads reserve their bytes before anything is stored. Uploads running at the same time, also in other server processes, cannot pass `storageBytes` together.
- A failed upload gives its reservation back at once.
- Form attachments count like other uploads. A visitor whose form files would pass the quota gets `409 quota_exceeded` with `details: { quota: "storageBytes" }` and no usage figures. Submissions without files keep working.

### What counts as an API request

- Every request the project serves is counted: anonymous website requests to the delivery API, the Studio and agents. A website stops getting content when the organization reaches `apiRequestsPerMonth`.
- Refused requests (`401`, `403`, `404`, `429`) are not counted, so nobody outside the organization can use up its quota.
- People signed in to the Studio, and the superadmin, are never refused for this quota. The organization can keep working while its website and agents wait. Their requests still count.
- Organization routes (`/v1/organizations/…`) are not counted.

## Suspending an organization

The superadmin suspends an organization, in person (not an agent):

```http
PATCH /v1/organizations/:oid

{ "suspended": true }
```

`{ "suspended": false }` lifts it. While it is suspended:

- **Its projects are read-only.** Every write (project settings, content, schema, uploads, forms, automations, imports) answers `423 organization_suspended` with a hint.
- **Reads keep working**, and so does the delivery API, so its websites stay up.
- **The organization's own changes** answer `423` too, except for the superadmin: invitations, role changes, new tokens, settings, notification channels, digests, client details, approvals, new projects and transfers.
- **Administrators can still take access away**, each with the permission it always needs:
  - in the organization: revoke an organization token, an agent connection or an invitation, and remove a member (a member may also leave);
  - in its projects: revoke a project token, an OAuth connection, an invitation or preview links, and remove a member.

  Nothing else opens with it: a role change, a new link, a longer expiry and unarchiving a project wait until the suspension is lifted. Removing somebody gives nobody else their role; the last administrator and the last owner stay.
- **It is marked.** `suspended: true` appears in `GET /v1/organizations`, in `GET /v1/organizations/:oid` with `suspendedAt`, and as `organization.suspended` in project lists.
- **Backups go on.** The [backup policy](organization-backups.md) still runs, and cannot be changed.
- **It sends no email**, not through its [email transport](#email) and not for its projects. Each message fails with `organization_suspended`. Account emails of its members, such as password resets, still go out through the server.
- **Form retention still runs.** The daily job still erases submissions older than their retention period, also in archived projects, because erasing personal data on time is a duty, not a content change. It sends no webhooks or live events there.

The project writes are refused for the superadmin too: lift the suspension first. The superadmin can still change the organization itself and transfer its projects out.

## Transferring a project

`POST /v1/projects/:projectId/transfer` moves a project to another organization with its content, datasets, assets, members and project tokens. It needs:

- the **administrator** role in the project's organization, and
- the **administrator or developer** role in the target organization,
- or the superadmin.

Rules:

- Otherwise it answers `403 transfer_not_allowed`. A caller outside the project (not a member, and not an administrator of its organization) gets `404 not_found`, and one who cannot see the target organization `404 organization_not_found`.
- Archived projects can be transferred.
- Members with a [role of the source organization](access-control/members.md#organization-custom-roles) become `viewer`. The dry run lists them in `organizationRoleMembers`.
- Neither organization may be suspended, except for the superadmin.
- The target's `projects` and `members` quotas apply.

In the Studio, an administrator of the project's organization (or the superadmin) transfers it from either place:

- **The organization's Projects** (in its sidebar): the transfer button (arrows) on the project's row.
- The project's **Settings › General**: **Transfer…** next to **Transfer project** in the **Danger zone**.

Both open the same dialog. Pick the organization, click **Preview transfer** (the dry run below), then **Transfer project** ([Organization settings](#organization-settings)).

Over the API, run it with `dryRun` first. The answer lists what changes:

```bash
curl -b cookies.txt -X POST "$SEPARE/v1/projects/$PROJECT/transfer" -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' -d '{ "organizationId": "org_…", "dryRun": true }'
```

The response, shortened:

```json
{
  "dryRun": true,
  "changed": false,
  "project": { "id": "38mtb72w", "name": "Demo site" },
  "from": { "id": "org_default", "name": "Demo organization" },
  "to": { "id": "org_…", "name": "Acme Agency" },
  "membersJoining": ["demo@example.com"],
  "joinRole": "member",
  "projectTokens": [{
    "id": "tok_…", "label": "Next.js read token", "prefix": "tsk_…",
    "role": null, "createdBy": "demo@example.com", "lastUsedAt": null
  }, …],
  "effects": [
    "Content, datasets, assets, members and project tokens move with the project.",
    "4 project tokens keep working after the transfer. …",
    "Administrators of \"Demo organization\" lose their access through the organization; administrators of \"Acme Agency\" gain it.",
    "Organization tokens of \"Demo organization\" no longer reach the project.",
    "1 project member joins \"Acme Agency\" as member."
  ]
}
```

- `projectTokens` lists the project tokens that move along and keep working, with who created them. Rotate any that the old organization still holds.
- `effects` also says what happens to the backups: snapshots on the old organization's targets stay there, and a [backup policy](organization-backups.md) of the target organization covers the project.
- Without `dryRun`, the answer is the same with `dryRun: false, changed: true`.
- Project members who are not in the target organization join it with its default role, or stay outside with `none`.
- Agent credentials scoped to the old organization, and its organization tokens, no longer reach the project. Project tokens keep working.
- The transfer is recorded in the activity log of both organizations (`project.transferred`).

## Organization tokens

An organization token (`tsg_…`) is the agents' master token for one organization. Administrators create them in person. Agents get `403 studio_only` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

For a credential over every organization (a search indexer, server monitoring), the instance admin creates an [instance token](access-control/tokens.md#instance-tokens) instead. It can be narrowed to some organizations.

```bash
curl -b cookies.txt -X POST "$SEPARE/v1/organizations/org_default/tokens" \
  -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' -d '{
  "label": "Site builder",
  "role": "developer",
  "expiresInDays": 90,
  "policy": { "requireApproval": ["content.publish"] }
}'
```

The response (`201`):

```json
{
  "token": {
    "id": "otk_…",
    "role": "developer",
    "prefix": "tsg_…",
    "agentPolicy": { "requireApproval": ["content.publish"] },
    "policySummary": "Asks a person before publishing",
    …
  },
  "secret": "tsg_…",
  "mcp": { … }
}
```

- The secret is shown once.
- `expiresInDays` (1–3650) is optional. Without it, the token does not expire.
- `policy` is optional too (see [Require approval](#require-approval-on-organization-tokens)), and so is `rateLimit` (see [Rate limits](#rate-limits-on-organization-tokens)).
- `GET …/tokens` lists the tokens, never the secrets. Revoke one with `DELETE /v1/organizations/:oid/tokens/:id`. The [project tokens it created](access-control/tokens.md#project-tokens-a-token-created) stay unless you revoke them with it.

The token role is `developer` (the default: creates projects, and is the project `developer` in every project) or `administrator` (`admin` in every project, and the organization routes of an administrator except organization tokens). Details: [Permissions: organization tokens](../reference/permissions.md#organization-tokens).

How an organization token works:

- It works on the HTTP API and on `/mcp`, inside its organization only. On another organization's routes it gets `404 organization_not_found`. On another organization's projects it has no permissions at all.
- On project routes it acts like a project token of that role (`credential: "organization"`). Writes are tagged with it in history and the activity log.
- `GET /v1/auth/me` with an organization token returns `organizationToken: { id, label, role, organizationId }` and its organization.
- A waiting `wait_for_changes` call checks its credential again every 10 seconds, and when changes arrive. When the token is revoked or expires, it ends with `401 unauthorized`. When the project moves to another organization, it ends with `403 project_not_allowed`. Live streams do the same at every ping.

### Require approval on organization tokens

An organization token can carry an agent policy, exactly like a [project token](ai-agents.md#agent-policies): `{ "requireApproval": [tool or group names, or "writes"] }`.

- **Studio:** **Organization settings › API › New token** has a **Require approval** section. Pick presets such as *Ask before publishing* or *Ask before every change*, or tool groups. The shield button next to a token changes it later. The list shows each token's policy.
- **API:** `POST /v1/organizations/:oid/tokens` takes `policy`. `PATCH /v1/organizations/:oid/tokens/:id` with `{ "policy": { … } }` changes it, and `{ "policy": null }` removes it. Both need an administrator who is a person (`403 studio_only` for agents). An unknown tool group is `400 bad_request`.

How it works:

- MCP tool calls the policy covers do not run. They wait in **All tasks** of the project they act in.
- Only a person decides them. The token itself, other agents and API tokens get `403 human_required`. Over MCP, `decide_task` is itself a change.
- Once a person approves, the call runs as the token.
- Reading never waits.
- A token with a policy writes only over MCP, the same as a project token with one. Over the plain HTTP API it may read; its writes answer `403 agent_policy_requires_mcp`.
- Changes are audited as `organization.token.created` and `organization.token.updated`, with the policy.

```bash
curl -b cookies.txt -X PATCH "$SEPARE/v1/organizations/org_default/tokens/otk_…" \
  -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d '{ "policy": { "requireApproval": ["writes"] } }'
```

The response:

```json
{
  "token": {
    "id": "otk_…",
    "agentPolicy": { "requireApproval": ["writes"] },
    "policySummary": "Asks a person before every change",
    …
  }
}
```

### Rate limits on organization tokens

An organization token can have a rate limit, like [project tokens](ai-agents.md#rate-limits) and [instance tokens](access-control/tokens.md#instance-tokens): requests per minute over REST and MCP, for every project it reaches together.

- **Studio:** **Organization settings › API › New token** has a **Rate limit** switch. The shield button next to a token (**Limits and approval**) changes it later. The list shows each token's limit.
- **API:** `POST /v1/organizations/:oid/tokens` takes `rateLimit` (1 to 100,000). `PATCH /v1/organizations/:oid/tokens/:id` with `{ "rateLimit": 600 }` changes it, and `{ "rateLimit": null }` removes it. A key you leave out keeps its value, so one `PATCH` can change the limit, the policy or both. Both need an administrator who is a person (`403 studio_only` for agents).
- **MCP:** agents read the limit with `call_api` `GET /v1/organizations/<id>/tokens`. Only people change it.

A spent budget answers `429 rate_limited` with `Retry-After` and a hint that names the token. Responses to the token carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`.

```bash
curl -b cookies.txt -X PATCH "$SEPARE/v1/organizations/org_default/tokens/otk_…" \
  -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d '{ "rateLimit": 600 }'
# → 200 { "token": { "id": "otk_…", "rateLimit": 600, … } }
```

## Connections

People connect agents with their own account: an OAuth connection (`npx separe agents mcp`, claude.ai connectors) or a personal agent token (`tsu_…`). One such connection can span several organizations. Each organization keeps control of its part.

### What a connection reaches

- **All my projects**: every organization of the person, including projects and organizations they join later.
- **Chosen organizations**: one part per organization, with all of its projects or some, and an optional permission cap.
- In every project the agent gets the person's current role there, narrowed by the connection. Never more.
- An instance admin's connection to all projects has the instance scope: every project, the instance tools and `create_organization`.

Over the API, `POST /v1/auth/agent-tokens` and the consent call `POST /v1/oauth/requests/:id/approve` take `organizations`: `"*"` or `[{ "id", "projects"?, "permissions"? }]`.

From a terminal on the server ([CLI](../reference/cli/server.md#tokens)):

```bash
# Every organization of the user
npx separe-server tokens create --personal --email <user>

# Some organizations
npx separe-server tokens create --personal --email <user> --organizations <id>,<id>
```

### A connection limited to some projects

A connection's part can name some projects of an organization. In the organization it then sees those projects only, also when the person is an organization administrator.

Organization reads answer with the data of those projects:

- **The organization** (`GET /v1/organizations/:oid`, MCP `get_organization`): `projectCount`, `memberCount` and `usage` count those projects. `usage.apiRequestsThisMonth` is `null` (requests are counted per organization), `usage.scope` is `projects`, and `limitedTo` lists the projects.
- **The organization home** (`…/overview`, `get_organization { overview: true }`) and the organization dashboard: those projects, their activity, tasks and submissions. No pending invitations, and `can.invite` and `can.manageSettings` are `false`.
- **Projects** (`…/projects`, `GET /v1/projects`): those projects.
- **Members** (`…/members`): the members of those projects. No invitations; `visibility` is `limited-projects`.
- **Roles** (`…/roles`): how often a role is used counts those projects. A role's `assignments` list those projects only.
- **The activity log** (`…/activity`, `list_activity { scope: "organization" }`): the events of those projects. The organization's own events are left out, and so are archived months of other projects.
- **The list of organizations** (`GET /v1/organizations`, `list_organizations`): the counts of those projects.

Settings without project data stay readable: the activity settings, the AI agents switch, the organization's AI instructions and its client details settings.

Organization-wide reads and changes answer `403 limited_to_projects`: organization tokens, agent connections, email, the organization's settings, modules and plugins, invitations, organization role changes and member changes outside the projects. Three changes stay inside the limit:

- `POST /v1/organizations/:oid/projects` creates a project. The new project joins the connection's limit.
- `PATCH /v1/organizations/:oid/members` changes roles in those projects only. `"projectIds": "all"` means those projects. Another project answers `404`.
- `POST /v1/projects/:pid/transfer` moves one of those projects. Another project answers `404`.

`whoami` shows the limit: `organizations[].projects` is the list of project ids, or `all`.

### See and revoke connections

Administrators open **Organization settings › API**. It lists every connection that reaches the organization:

- the person and the client (Claude Code, Cursor, claude.ai) or the token's name;
- the projects here it is limited to, or all of the person's projects here;
- the permission cap, the status and when it was last used.

**Revoke** ends the connection in this organization only. It keeps working in the person's other organizations. One-project OAuth connections are disconnected entirely. The person cannot undo a revocation on the same connection; they connect again.

```bash
# List the connections
curl -b cookies.txt "$SEPARE/v1/organizations/org_default/agent-connections"

# Revoke one
curl -b cookies.txt -X DELETE -H "X-CSRF-Token: $CSRF" \
  "$SEPARE/v1/organizations/org_default/agent-connections/<connection id>"
```

Agents read the list with `call_api` `GET /v1/organizations/<organization>/agent-connections`. Revoking a connection is Studio only (`403 studio_only`, [Agent boundaries](../reference/permissions.md#agent-boundaries)).

### Turn personal agent access off

Under **Organization settings › API**, switch off **Allow personal agent access**. Or:

```http
PATCH /v1/organizations/<id>

{ "settings": { "personalAgentAccess": false } }
```

- Every personal agent token and OAuth connection stops working in the organization's projects at once. They answer `403 personal_agent_access_disabled` with a hint.
- Project tokens and organization tokens keep working. Use them for automation in such an organization.
- The consent screen no longer offers the organization.
- The setting is Studio only: agents get `403 studio_only` for both directions ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

The default is allowed.

## Modules and plugins

Optional modules and plugins have an organization level between the instance and the project ([Optional modules](../self-hosting/modules.md)). An organization only turns things **off** for its projects. Administrators set it in **Organization settings › Modules & plugins**, or over the API:

```bash
curl -b cookies.txt -X PATCH "$SEPARE/v1/organizations/org_default/modules" \
  -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d '{ "modules": { "automations": false } }'
```

- `false` turns the module off for every project of the organization.
- `true` or `null` removes the entry. The organization then follows the server again.
- Turning on a module the server keeps off is accepted and changes nothing.
- A project admin can still turn a module off for one project.

**Plugins** work the same way, with their own route:

```bash
curl -b cookies.txt -X PATCH "$SEPARE/v1/organizations/org_default/plugins" \
  -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d '{ "plugins": { "seo": false } }'
```

- Both routes answer the resulting states and what is stored: `{ modules | plugins: [...], stored: { … } }`.
- The switches live in `organization.settings.modules` and `organization.settings.plugins`, as maps such as `{ "automations": false }`. `PATCH /v1/organizations/:oid` refuses them (`400 bad_request`, the hint names `PATCH …/modules` or `PATCH …/plugins`).
- Plugin options stay per project. See [Plugins](../extending/plugins.md).
- Agents use MCP `update_settings` with `scope: "organization"` and the section `modules` or `plugins`. The call always waits for a person in the organization's **Approvals** and runs once approved.

## Email

An organization can have its own **email transport**, between the server's (**Server admin › Email**) and each project's (**Settings › Email**). An agency sets SMTP or a provider once, and every project of the organization on the provider **Inherit** sends through it.

Administrators set it in **Organization settings › Email**, or with `PATCH /v1/organizations/:oid/email` in a Studio session. The transport, its credentials and the sender are Studio only: agents get `403 studio_only` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

- **Precedence:** a project's own provider, then the organization's transport, then the server's. The project's **Settings › Email** names what it inherits, such as "Inherits Organization: Acme (SMTP smtp.acme.com)".
- **Invitations to the organization** go through its transport and sender. Password resets, security notices and project invitations always use the server's.
- **SMTP hosts must be public mail servers**, like project SMTP hosts, because organization administrators are not instance admins. Private and loopback addresses answer `422 email_host_blocked`, unless the server sets `SEPARE_ALLOW_PRIVATE_NETWORK`.
- Credentials are sealed with `SEPARE_SECRET_KEY` and never returned.
- Only administrators read or change the setting. Developers and members get `403`, and other organizations `404`.
- The instance admin can turn organization transports off for the whole server in Server admin › Email › Organizations. Changes then answer `409 organization_email_locked`, and every organization sends through the server's transport.
- A suspended organization sends no email at all.

The section also lists which projects use the organization's transport and which override it. The full guide: [Organization email](../self-hosting/email.md#organization-email).

## Agents

Agents reach organizations through MCP:

- `list_organizations` (core): the organizations the credential can see, with its role, counts, `suspended`, and `canCreateProjectsIn`.
- The toolset `organizations` (`?toolsets=core,organizations`):
  - `get_organization` (usage and quotas; `overview: true` is [the organization home](#the-organization-home));
  - `list_members` and `list_roles` with `scope: "organization"`: the members and the organization roles;
  - the organization email: `get_settings` reads it; the log, the sandbox and the rate limit change with `update_settings` (`scope: "organization"`, section `email`);
  - `create_organization`: superadmin with an instance-scope credential;
  - `create_project`, with `organizationId`;
  - the agent connections through `call_api` `GET` ([Connections](#connections)): administrators only.
- Members, invitations, roles, tokens, agent connections, the organization's name, slug and settings, its brand, the email transport and moving a project are Studio only. The call answers `403 studio_only` with the Studio address in `details.url` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).
- `call_api` reaches `/v1/organizations/<the project's organization>/…` as the credential's person (or the organization token). Other organizations answer `403 path_not_allowed`. Project tokens cannot use these routes.
- The policy group `organizations` covers these tools and routes. The "Ask before admin changes" preset holds its changes (`writes:organizations`); reading runs at once. An admin OAuth grant gets the same rule when the person ticks **Ask me before admin changes** under **Custom** on the consent screen (off by default).

For example, a `create_project` call:

```json
{
  "name": "create_project",
  "arguments": { "name": "Spring campaign", "organizationId": "org_default" }
}
```

Details: [MCP tools: organizations](../reference/mcp-tools/instance.md#organizations).

## Audit log

Organization events are recorded with the organization, in the [activity log](activity.md):

- **The organization**: `organization.created`, `organization.updated`, `organization.suspended`, `organization.unsuspended`, `organization.deleted`.
- **Members**: `organization.member.added`, `organization.member.role_changed`, `organization.member.removed`.
- **Invitations**: `organization.invite.created`, `organization.invite.resent`, `organization.invite.revoked`.
- **Tokens**: `organization.token.created`, `organization.token.updated`, `organization.token.deleted`.
- **Roles**: `organization.role.created`, `organization.role.updated`, `organization.role.deleted`.
- **Modules, plugins and email**: `organization.modules`, `organization.plugins`, `organization.email_updated`, `organization.email_reset`.
- **AI connections**: `organization.ai_updated`, `organization.ai_reset`. Never a key's value.
- **Backups**: `organization.backup.policy`, `organization.backup.failed`, `organization.backup.kept_deleted`, `organization.backup.target.created`, `organization.backup.target.updated`, `organization.backup.target.deleted` ([Organization backups](organization-backups.md)).
- **Sign-ins**: `organization.sign_in_alert`, many failed sign-ins against a member ([Alert on failed sign-ins](../self-hosting/security.md#alert-on-failed-sign-ins)).
- **Brand**: `organization.brand_updated` ([Branding](branding.md)).
- **Projects**: `project.transferred`, `project.trashed`, `project.restored`, `project.deleted` ([Deleted projects](projects.md#deleted-projects)).

Who reads it:

- **Administrators** read their organization's log, including the events of its projects, with `GET /v1/organizations/:oid/activity`.
- **A connection limited to some projects** reads the events of those projects only ([A connection limited to some projects](#a-connection-limited-to-some-projects)).
- **The superadmin** filters the instance log with `GET /v1/instance/activity?organization=`.
- **Retention** of the organization's own events is set with `PATCH /v1/organizations/:oid/activity/settings`.

## Errors

- **`organization_not_found`** (404): the organization does not exist, or the caller cannot see it. `GET /v1/organizations` (MCP `list_organizations`) lists yours.
- **`organization_required`** (400): creating a project without `organizationId` while you can create projects in several organizations. `details.organizations` lists them. Agent connections need none: they span organizations.
- **`personal_agent_access_disabled`** (403): a personal agent token or OAuth connection acting in an organization that turned off personal agent access. Use a project or organization token there, or ask its administrators.
- **`agent_access_revoked`** (403): an administrator of the project's organization revoked this connection there. It keeps working in the person's other organizations; connect again if they allow it.
- **`limited_to_projects`** (403): a connection limited to some projects of the organization asked for something that covers the whole organization (its tokens, connections, email, settings, invitations). `details.projects` lists its projects. Connect without a project limit for this organization, or use an organization token.
- **`already_revoked`** (409): revoking a connection that is already revoked in this organization.
- **`organization_suspended`** (423): a write in a suspended organization or one of its projects. Reads keep working, and administrators can still [take access away](#suspending-an-organization). The superadmin lifts the suspension.
- **`quota_exceeded`** (409, 429): a quota is used up, or the request would pass it (`details: { quota, limit, usage, adding? }`; `adding` is what the request would add, such as the bytes of an upload). `409` for projects, members and storage, `429` for API requests. The hint names what frees that quota (archive or transfer a project, remove a member, delete files, wait for the next month), or ask the superadmin.
- **`last_administrator`** (409): demoting or removing the last administrator. Make someone else administrator first.
- **`role_in_use`** (409): deleting an organization role that is still assigned. `details` lists the projects, people and invitations; pass `reassign` to move them first.
- **`role_exists`** (409): an organization role with that name exists already.
- **`too_many_members`**, **`too_many_addresses`** (400): a bulk change with more than 500 people, or a bulk invitation with more than 100 addresses. Split the list.
- **`transfer_not_allowed`** (403): a transfer without the administrator role in the source, or without the administrator or developer role in the target.
- **`slug_taken`** (409): the superadmin creates an organization, or changes its slug, with a slug another one uses. `details.suggestion` is a free one (`acme-2`). Pick another slug. Other people get `403 forbidden` for any slug change.
- **`organization_not_empty`** (409): deleting an organization that still has projects (`details.projects`). Transfer or delete them first.
- **`organization_has_deleted_projects`** (409): deleting an organization whose deleted projects can still be restored (`details.projects`). Restore and transfer them, or delete them for good.
- **`organization_email_locked`** (409): setting the organization's email transport on a server whose instance admin turned organization transports off (Server admin › Email). See [Email](#email).
- **`forbidden`** (403): the caller's organization role is too low (`details.required`: `organization:administrator`, `organization:developer` or `instance:admin`), or an agent credential without `admin` tried to change the organization.
- **`human_required`** (403): an agent tried to suspend an organization.
- **`studio_only`** (403): an agent tried a change that only a person makes in the Studio: tokens, members, roles, invitations, the organization's name, slug or settings, its brand, deleting it. `details.url` is the Studio screen.
