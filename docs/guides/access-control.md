---
updated: 2026-12-24
---

# Access control

Decide who may do what in a project. People sign in and are **members** with a role. Websites, scripts and agents use **API tokens**, which carry a role too, like Sanity's robot tokens. Projects belong to **organizations**, which have their own roles.

In the Studio: [What each role can do and see](../manual/roles.md), [Invite people and change roles](../manual/invite-people.md).

The exact permission strings are in the [permissions reference](../reference/permissions.md). To harden a server, read [Security](../self-hosting/security.md). Who did what is in the [activity log](activity.md).

**On this page**

- [Pages](#pages)
- [Concepts](#concepts)
- [Built-in roles](#built-in-roles)
- [Organization roles](#organization-roles)
- [Who sees whom](#who-sees-whom)
- [Archiving a project](#archiving-a-project)
- [Audit log](#audit-log)
- [Security notes](#security-notes)

## Pages

- [Access control: tokens and CORS](access-control/tokens.md): API tokens and which one to use for which job, organization tokens, instance tokens, and the browser origins allowed to call the API.
- [Access control: private types, datasets and documents](access-control/private-content.md): private types, private datasets, private documents and page trees, templates, what is exposed and tokens with private data.
- [Access control: sharing a document with chosen people](access-control/document-sharing.md): restrict one document or a section of a page tree to invited people, at a level (view, comment, edit, full), like a private page in Notion.
- [Access control: custom roles, members and invitations](access-control/members.md): custom roles and organization custom roles, bulk changes, a member's role and page, exporting the members, invitations and seeing as another user.
- [Accounts and sign-in](access-control/accounts.md): sessions with Remember me and timeouts, password reset, two-factor authentication, your account (profile, email, sessions), profiles and the administration of the server's users.

## Concepts

- **User**: an account with an email and a password, and optionally a second factor. Users sign in to the Studio.
- **Instance admin**: a user flag. Instance admins act as owners of every project and manage all users. The first user is one. For [organizations](organizations.md) they are the superadmin.
- **Organization**: a group of projects and members. Every project belongs to one. People hold an [organization role](#organization-roles) besides their project roles.
- **Member**: a user with a role in a project. One user can be a member of many projects with different roles.
- **Role**: what a member or token may do. It is a built-in role, a custom role the project defines, or a custom role its organization defines for all its projects ([Organization custom roles](access-control/members.md#organization-custom-roles)).
- **API token**: a bearer secret (`tsk_…`) with a role, for websites, scripts and agents. Tokens are not users.
- **Instance token**: a bearer secret (`tsi_…`) for the whole server, without a person. An instance admin creates it with the scope `read` or `ops` ([Instance tokens](access-control/tokens.md#instance-tokens)).
- **Dataset**: a collection of documents in a project, such as `production` or `staging`. Public datasets serve published content without a token. Private ones need one.
- **Private type**: a document type with `visibility: 'private'`, such as form submissions. Only members and granted tokens can read it, even in a public dataset.
- **Locked type**: a document type whose documents nobody may change, not even an admin, until a project admin unlocks it ([Locked types](content-modeling/deploying.md#locked-types)).
- **Outside a project**: a person who is not a member, a token of another project, or an organization token of another organization. For them the project does not exist: every refusal is `404 not_found` "Project <id> not found", the answer for an unknown id. Only members get `403` with the permission they lack ([Projects a caller cannot see](../self-hosting/security.md#projects-a-caller-cannot-see)).

## Built-in roles

The roles follow Sanity's.

| Role | Read | Write drafts | Publish / delete | Assets | Schema | Modules | Settings, members, tokens | Delete project | Manage owners |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| **owner** | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| **admin** | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | – |
| **developer** | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | – | – | – |
| **editor** | ✓ | ✓ | ✓ | ✓ | – | – | – | – | – |
| **contributor** | ✓ | ✓ | – | ✓ | – | – | – | – | – |
| **viewer** | ✓ | – | – | – | – | – | – | – | – |

The columns map to the permission strings `content:read`, `content:write`, `content:publish`, `assets:write`, `schema:write` and `admin`. The full matrix is in [Permissions](../reference/permissions.md#built-in-roles).

- **Modules** are the permissions of the optional modules, such as `analytics:read`, `firewall:write`, `automations:write` and `email:manage`.
- **Editors** can also see and start automations (`automations:read`, `automations:run`), but not change them.
- **Discussions**: every role reads the project's discussions, and every role except viewer writes in them.
- **Contributors** write drafts and upload assets but never publish. An editor or admin publishes their work. They can [ask for a review](approvals.md#asking-without-a-rule), and delete a draft they created themselves that was never published.
- **Viewers** read. Their editor says **Read only** above the fields and has no Publish, release picker or AI panels; the same goes for a type outside a custom role's write scope and for a locked type.
- **Owner and admin** manage people and tokens, so giving them (adding, changing a role, inviting, in bulk) asks you to confirm it is you, and the project's owners and admins get an email notice. Agents never change members or roles at all (`403 studio_only`, [Agent boundaries](../reference/permissions.md#agent-boundaries)). The same goes for the organization administrator role ([HTTP API: Credentials that can administer](../reference/http-api/ai.md#credentials-that-can-administer)).
- **Developers** work on the schema and the modules. They cannot manage members, tokens, webhooks, CORS, datasets or project settings.

Owners and the preview secret:

- A project always keeps at least one owner.
- Only owners can make someone an owner or change an owner's role.
- Owners and admins can delete the project, in **Settings › General › Delete project**. Administrators of the project's [organization](#organization-roles) and instance admins can too, and only they can [restore it](projects.md#deleted-projects). Deleting needs a person: agents and tokens get `403 studio_only`.
- Only an instance admin can delete an organization, once it has no projects.
- Instance admins act as owners in every project.
- Only admins and owners see the project's preview secret (`settings.preview.secret`). **Settings › Websites** shows it masked, with **Show** and **Copy**. Other members preview through short-lived draft-mode tokens.

API tokens carry the same roles except `owner`: `viewer`, `contributor`, `editor`, `developer` or `admin` ([Tokens](access-control/tokens.md#tokens)).

### AI use

Using the server's AI needs the `ai:use` permission. That covers AI actions and the ✨ menus, the assistant, AI translation, saved AI instructions and plugins such as AI Assets. No role carries `ai:use` by itself, so each project decides:

- **An instance admin** allows the project to use the server's models (**Allowed to use the server's models**). It is off by default. The admin may give the project its own models (any model of the server's connections) and a budget per day, week or month. Instance admins themselves use AI everywhere.
- **A project admin** chooses the roles whose members may use AI. The default is `owner` and `admin`. Add `editor`, any other built-in role or a custom role. A custom role can also grant `ai:use` directly.
- **Tokens and agents** get `ai:use` explicitly, through a custom permission list with `ai:use`. Or they get it through a role listed in the project's AI roles.

Members without `ai:use` do not see the ✨ menus. Their calls answer `403 ai_forbidden`, or `403 ai_disabled` while the project may not use the server's models. Every call is recorded in the project's AI log. Details: [Server AI: projects](ai/projects.md#projects).

## Organization roles

Every project belongs to an [organization](organizations.md). People hold an organization role in each organization they belong to: `administrator`, `developer` or `member`. Administrators are `admin` in every project of the organization. Developers create projects. Otherwise the project role decides. Instance admins are the **superadmin** of every organization.

What each role may do: [Permissions: organization roles](../reference/permissions.md#organization-roles). Members, invitations, quotas and transfers: [Organizations](organizations.md).

### In the Studio

An organization has the same shell as a project: its sidebar has **Dashboard**, **Projects**, **Usage** and, for administrators, **Activity**, and **Settings** at the bottom opens its settings. The organization switcher opens them too. What you may change depends on your role. Each section is described in [Organizations: organization settings](organizations.md#organization-settings).

- **Projects** (in the sidebar): create a project, or move one to another organization ([Transferring a project](organizations.md#transferring-a-project)).
- **Usage** (in the sidebar): quotas and usage ([Quotas and usage](organizations.md#quotas-and-usage)).
- **General**: the name, the slug and the default role for new users.
- **Members**: invite people, change a role, remove someone, and **Set role in projects…** ([Bulk changes](access-control/members.md#bulk-changes)).
- **Roles**: custom roles for every project ([Organization custom roles](access-control/members.md#organization-custom-roles)).
- **Two-factor**: require two-factor authentication of the organization's members ([Required by policy](access-control/accounts.md#two-factor-authentication-required-by-policy)).
- **API**: organization tokens, and the agents people connected with their own account ([Organizations: connections](organizations.md#connections)).
- **Approvals**: agent calls on the organization that wait for an administrator.
- **Modules & plugins**: turn modules and plugins off for the organization's projects.

To leave an organization, open its settings and choose **Leave organization…** in the **Danger zone** under **General** (under **Projects** when your role does not see General). The last administrator cannot leave (`409 last_administrator`). The dialog shows [what you leave](access-control/members.md#what-somebody-leaves) in its projects.

Instance admins create, suspend and delete organizations and set quotas in **Server admin › Organizations**.

Agents do the same over MCP, with `list_organizations` and the `organizations` toolset. Scripts use `/v1/organizations` ([HTTP API](../reference/http-api/organizations.md#organizations)).

## Who sees whom

What a person learns about the other people of a project and an organization depends on the role. The demo has a person for each case ([Logins and tokens](../getting-started/demo.md#logins-and-tokens)), and `test/role-matrix.ts` is the tested table behind this section.

### A project's members

**Settings › Members**, a member's page, the member export and `GET /v1/projects/<project>/members` follow one rule:

- **Who may list the members**: every member who may read content (`content:read`), viewers and custom roles included. Tokens and agents need `admin`; an agent acting for an editor gets `403 forbidden`.
- **Names, roles, profiles and the date they joined**: everyone who may list the members.
- **Emails**: project admins, and people signed in to the Studio whose role may publish (`content:publish`: editors, developers, custom roles that publish). Viewers and contributors see names only, and their own email.
- **Member emails** (Settings › Members, admins): **Show emails to every member** shows the emails to every person signed in to the Studio. Only a person can turn it on or off; agents get `403 studio_only`.
- **Agents** get emails only with `admin`, whatever the setting.
- **Account details** (status, last sign-in, two-factor, instance admin): project admins, owners and instance admins only. A disabled account is listed for everyone, with its status for admins.
- **Invitations**: project admins only.

### An organization's members

**Organization settings › Members** and `GET /v1/organizations/<organization>/members`:

- **Administrators** (and instance admins) see every member, the invitations and each account's status.
- **Administrators** also see the emails. A search by an address works only for them.
- **Everyone else** sees the people they share a project with and the organization's administrators (`visibility: shared-projects`), by name and role. They see no emails, no account status and no invitations, and a search by an address finds nobody.

An organization administrator without a project role administers every project of the organization. Members see them in the organization's list, so they know whom to ask for access.

### Mentions and assignees

The **@** picker in a document's text (`list_mentionable_people` for agents):

- **Who may mention**: people who may edit the document (`content:write` in the dataset and on its type). A viewer gets `403 forbidden`.
- **Whom**: the project's members who may read the document, and the organization's administrators. A disabled account, a member whose role does not reach the document's type and people of other organizations are not offered.
- **Emails**: shown to the people who see them in the members list (above). Agents get names only.

Other pickers of people, such as a form submission's assignee, offer the project's members with the rule of [a project's members](#a-projects-members). Assigning a submission needs `content:publish`.

### Other people's content

- **Private types** (a handbook): every member whose role reaches the type. A custom role with readable types, such as the demo's Translator, does not see them.
- **Form submissions**: roles with `content:private-fields` whose role reaches the form (contributor and up). They hold visitors' personal data, so a viewer does not read them ([Form submissions](../reference/permissions.md#form-submissions)).
- **Private fields**: roles with `content:private-fields`. A viewer reads the document without them.
- **Datasets**: a custom role limited to datasets gets `403` in the others.

## Archiving a project

Archive a project you no longer work on, instead of deleting it.

- **Studio:** project admins (`admin`) open **Settings › General** and choose **Archive project** in the **Danger zone**. The confirmation lists what changes.
- **Agents:** `set_project_archived` with `archived: true`. Run it with `dryRun: true` first, then with `confirm: true`.
- **Scripts:** `POST /v1/projects/:pid/archive`.

An archived project:

- **Is read-only.** Changes to content, schema, settings, datasets, media, redirects, webhooks, and new tokens or members are rejected with `409 project_archived` and a hint to unarchive. Dry runs answer the same, so agents learn it before they try.
- **Keeps serving reads.** Queries, views, search, the delivery API, assets, exports and the MCP read tools work as before, so a website that still points at it does not break. Form submissions are writes, so they are rejected.
- **Still lets you take access away.** Revoking tokens, removing members, revoking invitations, disconnecting OAuth apps, and rejecting or cancelling an agent's tool call (Inbox › All tasks) all work. Approving a tool call or deciding a draft review is refused with `409 project_archived`. Owners can still delete the project.
- **Is hidden from project lists**:
  - the Studio's projects page (switch on **Show archived**);
  - the project switcher;
  - `GET /v1/projects`. `?archived=include` or `?archived=only` shows them, and `archivedCount` says how many are hidden;
  - `list_projects` (`archived: "include"` shows them).

  Multi-project MCP credentials still reach it by id. It is no longer their default project, and its resources are not listed.

To **unarchive**, use the banner at the top of the project, **Settings › General**, `set_project_archived` with `archived: false`, or `POST /v1/projects/:pid/archive` with `{ "archived": false }`. The route takes `{ "dryRun": true }` too.

Archiving records who did it (`archivedAt`, `archivedBy`) and writes `project.archived` or `project.unarchived` to the activity log.

## Audit log

The audit log is the [activity log](activity.md): one log of who did what, where and how. It holds content and media changes, MCP calls, automations and plugins, and the security and admin actions: sign-in, accounts, users, members, invitations, roles, tokens, agents, schema, settings, datasets, organizations, backups, firewall and email. Entries never contain passwords, tickets, codes, token secrets or content values.

Read it:

- **Studio:** **Activity**.
- **Project:** `GET /v1/projects/:pid/activity`. Needs `activity:read`, which owners and admins have, or a custom role or token that grants it.
- **Organization:** `GET /v1/organizations/:oid/activity` (organization administrators).
- **Instance:** `GET /v1/instance/activity` (instance admins).
- **MCP:** the tool `list_activity`.

For example, the last agent changes to documents:

```bash
curl -b cookies.txt \
  "$SEPARE/v1/projects/$PROJECT/activity?action=document.*&actorKind=agent&pageSize=20"
```

The response:

```json
{
  "events": [{
    "action": "document.published",
    "via": "mcp",
    "actor": { "kind": "agent", "label": "Claude" },
    "target": { "type": "document", "id": "post-42", "label": "Hello" },
    …
  }],
  "total": 7,
  "cursor": "2026-11-06T…|aud_…",
  …
}
```

Events older than the retention period (default 90 days) move to monthly archive files that stay searchable. See [Retention and the archive](activity.md#retention-and-the-archive).

## Security notes

- Passwords are hashed with scrypt and have at least 10 characters.
- Sign-in is limited to 10 failures per 15 minutes per IP and email, and 30 per email. An IPv6 /64 counts as one IP. Failures also count per network across accounts ([Security](../self-hosting/security.md)). Unknown emails take as long as wrong passwords.
- Session cookies, invitation tickets, reset tickets, email-change tickets and recovery codes are random secrets. Only a SHA-256 hash is stored. Every ticket is single use and expires.
- An emailed link carries its ticket in the URL fragment (`/admin/accept#ticket=…`), so the ticket never reaches a server, an access log or a `Referer`.
- Secrets are compared in constant time (CSRF and setup tokens, TOTP codes).
- A project you are not in answers `404`, like an id that does not exist, on the management API, the delivery API and MCP. The Studio shows **Project not found** for its address. Being in the project's organization is not enough: only the project's members and tokens, the organization's administrators and tokens, and instance admins reach it.
- Behind a reverse proxy, list it in [`SEPARE_TRUSTED_PROXIES`](../self-hosting/security.md#trusted-proxies) so rate limits and the activity log use the client IP from `X-Forwarded-For`. Without it the header is ignored, so clients cannot spoof it to dodge limits.
- Rate limits are kept in memory per server process.
- [See as another user](access-control/members.md#see-as-another-user) belongs to the admin's own session. It holds no credential of the other person, is read-only until changes are allowed, ends after a time limit, and names the admin on every event.

The routes for members, invitations, roles, accounts and the audit log are in the [HTTP API reference](../reference/http-api.md).
