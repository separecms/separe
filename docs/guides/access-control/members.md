---
updated: 2026-12-24
---

# Access control: custom roles, members and invitations

Define your own roles in a project or an organization, change members' roles one by one or in bulk, export the members, invite people, and see the Studio as another user.

In the Studio: [Make your own role](../../manual/custom-roles.md), [Invite people and change roles](../../manual/invite-people.md).

The concepts, the built-in roles and organization roles are on [Access control](../access-control.md). Who sees which members, emails and account details: [Who sees whom](../access-control.md#who-sees-whom).

**On this page**

- [Custom roles](#custom-roles)
- [Organization custom roles](#organization-custom-roles)
- [Bulk changes](#bulk-changes)
- [Change a member's role](#change-a-members-role)
- [The Profile column](#the-profile-column)
- [A member's page](#a-members-page)
- [Show the welcome again](#show-the-welcome-again)
- [Export the members](#export-the-members)
- [Inviting people](#inviting-people)
- [See as another user](#see-as-another-user)

## Custom roles

A custom role is a named set of permissions with an optional **scope**:

- **Datasets**: the role only works in these datasets, for example only `staging`.
- **Document types**: its [type scope](#type-scopes), one read and write choice per type (no access, read, or read and write).
- **Limit on changes**: which documents, fields and languages its members may change ([Limit a role to some documents, fields or languages](#limit-a-role-to-some-documents-fields-or-languages)).

### Create a role

In the Studio, project admins make and assign them ([Make your own role](../../manual/custom-roles.md)). The **Roles** page shows a permission matrix of all roles.

Over the API, this "Blog editor" writes and publishes posts and categories. It can see authors, so it can pick one in a reference field, but never sees anything else:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/roles" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' -d '{
  "name": "Blog editor",
  "description": "Writes and publishes the blog",
  "permissions": ["content:read", "content:write", "content:publish"],
  "types": { "read": ["post", "category", "author"], "write": ["post", "category"] },
  "datasets": ["production"]
}'
```

A type scope hides drafts and private content. It does not hide published documents of a public dataset: anyone, signed in or not, reads those, so this role reads published pages and authors in `production` too. To keep a type from a role, make its content private or keep it in a private dataset ([What a scope does](#what-a-scope-does)).

### Type scopes

Roles, API tokens, agent credentials and instance tokens describe the document types they reach in one shape, `types: { read, write }`:

- **`read: null`**: every type, private content included. The default of roles.
- **`read: ["post", "author"]`**: only these types, all of their documents.
- **`read: ["*", "lead"]`**: every type without its private content, plus everything of `lead`. `["*"]` alone is the default of tokens and agents.
- **`write: null`** writes every type; **`write: ["post"]`** only `post`.

`write` stays within `read`: a role that writes `post` but reads only `author` is saved as reading both. In the Studio, **Document types** offers **Every type** (for tokens, with the private types to read ticked one by one) or **Choose per type** (no access, read, or read and write). Reference: [Permissions: type scope](../../reference/permissions.md#type-scope).

### Limit a role to some documents, fields or languages

A role can write a type, but only a part of it:

- a translator who changes only German;
- an editor of one website or brand;
- a broker who edits only their own listings;
- an SEO specialist who changes the SEO fields and nothing else.

In the Studio, **Limit on changes** in the form of a role sets it ([Make your own role](../../manual/custom-roles.md#limit-what-the-role-can-change)). Tick what applies. More than one tick adds up:

- **Only these languages**: for a translator. There when the project has more than one language.
- **Only these fields**: the fields they may change.
- **Only own documents**: a person field, for example Owner. Each member changes only the documents that name them.
- **More › Only documents that match**: one of these.
  - **A field has a value**: the field and the value, for example Office is North.
  - **They belong to one website**: there when the project has websites.
  - **Custom filter**: a condition you write yourself ([The filter](../../reference/permissions.md#the-filter)).

A box says in one sentence what the role can change, how many documents match now, and what new documents start with.

With a list of fields, the members cannot create, unpublish or delete documents. They publish a draft only when it changes nothing else.

With a list of languages, it depends on how a type keeps them ([Languages](../../reference/permissions.md#languages)):

- **One document per language:** members write, publish and delete the documents in their languages.
- **All languages in one document:** members change the texts in their languages. The rest stays read-only, and they cannot create or delete the document.

Permissions that could change or avoid the limit cannot go with it: `schema:write` and `automations:write`. The form says so and asks you to untick them.

What the members see:

- **A document outside the limit** opens read-only. A note says which documents they can change and whom to ask.
- **A field outside the limit** is read-only, with the reason on hover.
- **Languages.** The editor opens in the first of their languages. The others carry a lock in the language menu: they can be read, and a note offers the way back.
- **A new document** starts inside the limit: its office, website or owner is already filled in and stays as it is.
- **Publish** is off when the draft holds changes to fields they may not change. The button names the fields.
- **Bulk actions** skip the documents outside the limit and list them with the reason.
- **The AI writing help** is off in a read-only field.
- **An agent's call that waits for approval** is theirs to decide only when the agent may change nothing more than they may. Otherwise the Inbox says that somebody else decides.

> [!IMPORTANT]
> A limit on changes hides nothing. Members read every document of the types they can read. To hide content, use the [type scope](#type-scopes), [private content](private-content.md) or [document access](document-sharing.md).

Over the API, this "North office" role changes listings of one office:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/roles" \
  -H 'content-type: application/json' -b cookies.txt -H "X-CSRF-Token: $CSRF" -d '{
  "name": "North office",
  "permissions": ["content:read", "content:write", "content:publish"],
  "types": { "read": null, "write": ["listing"] },
  "writeScope": { "filter": "office._ref == \"office-north\"", "fields": null }
}'
```

A translator's role has the languages instead:

```json
{ "writeScope": { "locales": ["de"] } }
```

Everything it checks, and what stays possible: [Permissions: write scope](../../reference/permissions.md#write-scope).

### What a scope does

- **Queries with the `drafts` or `raw` perspective**: documents of other types are not in the result, not even through `->` dereferences or sub-queries.
- **Published reads of a public dataset**: unchanged. Published content of public datasets is public anyway.
- **Published reads of a private dataset**: filtered like drafts.
- **`GET /data/doc`, `/data/info`, history, validation, issues**: hidden documents behave as if they did not exist (`404` or missing).
- **Writes** (actions, mutations, MCP tools): types outside the writable scope fail with `403 type_not_allowed`. Patches and deletes of hidden documents fail with `404`, so their type and content never leak. Creating a document with the id of a hidden one (`create`, `createOrReplace`, `createIfNotExists`) fails with `403 forbidden` "This credential may not write document <id>", the same as for a write the credential may not do, and the hidden document stays as it is.
- **Datasets outside the scope**: `403` on every request. The Studio only lists allowed datasets.
- **Studio**: the Content area, dashboard and ⌘K palette list only readable types. The palette's document search runs on the server with the role's scope. Editors are read-only for types the role cannot write.
- **Screens the role cannot open**: the sidebar and ⌘K leave them out. Opened by their address (a link or a bookmark), they say "Your role cannot open …" with the permission that opens them, for example Schema without `schema:write`. The Submissions screen says so too when the project has forms but the role reads none of them.
- **OAuth connections**: an MCP client that a scoped member approves inherits the role's permissions, datasets and type scope.
- **Releases**: release lists and details show only the versions of readable types. Scheduling, unscheduling, archiving, unarchiving, deleting and reverting a whole release need publish rights for every type in it (`403 type_not_allowed`). See [Releases: permissions](../releases.md#permissions).
- **Draft mode on the website**: no draft-mode tokens (`403 preview_not_allowed`), because the website's draft mode shows every draft it renders. Review in the Studio instead. See [Visual editing: security](../visual-editing.md#security).

### Rules and limits

- Custom roles cannot grant `admin`. Project administration stays with the built-in admin and owner roles. A scoped role can never create tokens or invite people to escape its scope.
- `schema:write` is project-wide, because the schema is shared by all types.
- Asset documents (`separe.imageAsset`, `separe.fileAsset`) are always readable. Uploading needs `assets:write`.
- Unknown type names are accepted, because you may add the type later. They are reported as a warning.
- Deleting a role moves its members to **viewer** (read-only). To move them elsewhere, pass `?reassign=<role or role id>`:

  ```http
  DELETE /v1/projects/$PROJECT/roles/rol_…?reassign=editor
  ```

## Organization custom roles

An organization can define custom roles once, for all its projects. An agency defines "Client editor" once and gives it to the client's people in every client project.

- They are offered in every project of the organization, next to the built-in roles and the project's own custom roles.
- Each has a name, a description, a permission set (the same matrix as project custom roles) and an optional [type scope](#type-scopes): read and write lists by type name.
- Editing one takes effect in every project at once.
- Project custom roles stay. The project's role list shows where a role comes from: **Organization** or **Project**.

The Demo organization has one: *Client editor* ([Demo](../../getting-started/demo/what-the-demo-shows.md)).

### Create an organization role

You need the **administrator** role in the organization.

1. Open **Organization settings › Roles** (`/admin/organizations/<id>/settings/roles`, in the **Access** group of the side navigation).
2. Click **New role**. The dialog **New organization role** opens.
3. Enter a **Name** and a **Description**.
4. Tick the **Permissions**.
5. Optional: under **Document types**, pick **Choose per type**. Add each type by name, with **No access**, **Read** or **Read and write**. **Every type** leaves the types open.
6. Optional: under **Limit on changes**, choose the languages, fields and documents the role may change ([Limit a role to some documents, fields or languages](#limit-a-role-to-some-documents-fields-or-languages)). Projects have different fields and languages, so you type their names here, and there is no count of documents.
7. Click **Create role**.

The list shows each role with its permissions, its document types and how often it is **Used** (members, projects, pending invitations). **Edit** in a row's menu opens the same dialog (**Save role**). Everyone in the organization sees the page; for people who are not administrators it is read-only.

To delete a role, click **Delete** in its row's menu. When the role is still assigned, the dialog lists the projects and people, and asks for a **Replacement role** (a built-in role except owner, or another organization role). Click **Move members and delete**. A role nobody uses goes with **Delete role**.

Then give it to people:

- **In one project:** **Settings › Members**, the person's **⋯ › Change role…** ([Change a member's role](#change-a-members-role)). Organization roles are listed under **Organization roles**, with an **Organization** badge. The project's **Roles** tab lists them too; their edit button opens the organization's Roles page.
- **In several projects at once:** **Organization settings › Members**, tick the people, then **Set role in projects…** ([Bulk changes](#bulk-changes)).

Over the API, as an organization administrator (a session, an organization token with the administrator role, or a personal agent token with admin):

```bash
curl -X POST "$SEPARE/v1/organizations/$ORG/roles" \
  -H "Authorization: Bearer $ORG_TOKEN" -H 'content-type: application/json' -d '{
  "name": "Client editor",
  "description": "Edits and publishes the pages",
  "permissions": ["content:read", "content:write", "content:publish", "assets:write"],
  "types": { "read": ["page", "author", "category"], "write": ["page"] }
}'
```

The response (`201`):

```json
{ "role": { "id": "orl_…", "source": "organization", "members": 0, "projects": 0, … } }
```

The other routes:

- `GET /v1/organizations/:oid/roles` lists them. Everyone in the organization may read them.
- `GET /v1/organizations/:oid/roles/:id` returns one; administrators also get its `assignments`.
- `PATCH /v1/organizations/:oid/roles/:id` changes one. A field left out keeps its value.
- `DELETE /v1/organizations/:oid/roles/:id` deletes one ([Rules and limits of organization roles](#rules-and-limits-of-organization-roles)).
- In a project, `GET /v1/projects/:pid/roles` returns them as `organizationRoles`, each with its members in that project.

Agents read them with `list_roles { scope: "organization" }`. Changing roles is Studio only: agents get `403 studio_only` ([Agent boundaries](../../reference/permissions.md#agent-boundaries)).

### Organization roles in a project

- **Type names.** A scope entry for a type the project does not have matches nothing there. It is never an error, and it never widens the role.
- **Limits on changes.** The limit applies in every project. In a project whose documents do not have the field it asks for, no document matches, so the role changes nothing there.
- **No datasets.** Datasets differ from project to project, so an organization role has no dataset scope. For a role limited to some datasets, create it in the project.
- **Other organizations.** A role of one organization is unknown in the projects of another: assigning it answers `400 unknown_role`.
- **Moving a project.** When a project moves to another organization, its members with a role of the old organization become **viewer**. The transfer preview lists them (`organizationRoleMembers`).
- **Names.** A project role cannot take the name of one of its organization's roles (`409 role_exists`).
- **AI.** An organization role can be one of the project's AI roles (**Settings › AI**), like a project role.

### Rules and limits of organization roles

The same limits as project custom roles apply:

- No `admin`. Administration stays with the built-in admin and owner roles.
- A scoped role can never create tokens or invite people.
- Only organization administrators create, change and delete them. Project admins, organization developers and members cannot (`403 forbidden`). Project tokens do not reach organization routes (`404`).
- A member never gets more than the role's definition, in any project.

Deleting a role that is still assigned is refused with `409 role_in_use`. The answer lists the projects and the people. Pass a replacement to move them first:

```http
DELETE /v1/organizations/$ORG/roles/orl_…?reassign=editor
```

The replacement is a built-in role (not owner) or another organization role. Pending invitations with the role move too.

- Moving people to the built-in **admin** role needs an owner of every project, so only the instance admin may pass `reassign=admin` (`403 forbidden` otherwise), as a project admin cannot for a project role.
- Archived projects are read-only: their members are not moved. They fall back to **viewer**. The answer counts both (`moved`, `toViewer`).

Every change is recorded in the organization's activity log:

- `organization.role.created`
- `organization.role.updated`
- `organization.role.deleted`

Members moved by a delete get a `member.role_changed` event in their project.

## Bulk changes

Change the role of many people at once, or remove them. Every bulk change shows a preview first: who gets what, and what would block it.

The rules are those of single changes:

- You need **admin** in the project. A credential limited to datasets or document types never has it.
- A project always keeps at least one owner (`409 last_owner`).
- Only an owner can make someone an owner or change an owner's role (`403 forbidden`).
- Organization roles apply only in projects of their organization.
- Each change is recorded in the project's activity log: `member.role_changed`, `member.added` or `member.removed`, with `bulk: true`.

A bulk change is all-or-nothing per project: with any problem, nothing in that project changes.

### In a project

1. Open **Settings › Members**.
2. Tick the people. The role filter (**All roles**, or one role) narrows the list; the checkbox in the header ticks every row shown. Your own row cannot be ticked.
   - The filter runs on the server, so it finds everyone with the role, also beyond the page shown. It offers every role of the project: the built-in ones, the project's roles and the organization's.
   - A built-in role lists the people without a custom role. Agents and scripts filter the same way: `list_members` with `role`, or [`GET …/members?role=`](../../reference/http-api/projects.md#filter-members-by-role).
3. In the bar that shows **N selected**, click **Change role…** or **Remove from project**.
4. **Change role…**: pick the **New role**. The preview lists each person with the old and the new role, and anything that blocks the change. Click **Change role**.
5. **Remove from project**: the dialog lists who leaves and [what they leave](#what-somebody-leaves). Pick who takes over, or click **Remove without handing over**. With nothing to hand over the button is **Remove from project**.

The button stays off while the preview shows a problem, or when nothing would change.

Over the API:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/members" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{ "userIds": ["usr_…", "usr_…"], "role": "editor", "dryRun": true }'
```

The response:

```json
{
  "dryRun": true,
  "ok": true,
  "changes": [
    { "email": "leo@example.com", "action": "change", "from": "contributor", "to": "editor" },
    …
  ],
  "problems": []
}
```

- `role` is a built-in role, a project role (`rol_…` or its name) or an organization role (`orl_…` or its name). `"remove": true` removes them instead.
- Each change has an `action`: `change`, `add`, `remove`, `unchanged` or `skip`. A skipped account has not been activated yet: invite it instead.
- People who are not members are added when they belong to the project's organization, or when the caller is the instance admin. Anyone else is reported as `not_member`, without saying whether the account exists.
- At most 500 people per request (`400 too_many_members`).
- Send the same body without `dryRun` to apply it. With a problem, the request fails with the first problem's code and lists them all in `details.problems`.

Changing members is Studio only: agents get `403 studio_only` ([Agent boundaries](../../reference/permissions.md#agent-boundaries)). They read the members with `list_members`.

### Across an organization's projects

1. Open **Organization settings › Members** (administrators).
2. Tick the people, then click **Set role in projects…**.
3. In **Set the role of N people in projects**, pick **All projects** or **Choose projects**.
4. Pick the **Role in these projects**: a built-in role or an organization role (owner only for the instance admin).
5. The preview shows each project as **Will apply** or **Blocked**, with the changes and the problems. Click **Apply**: one request, all or nothing per project.

Over the API:

```bash
curl -X PATCH "$SEPARE/v1/organizations/$ORG/members" \
  -H "Authorization: Bearer $ORG_TOKEN" -H 'content-type: application/json' \
  -d '{ "userIds": ["usr_…"], "projectIds": "all", "role": "orl_…", "dryRun": true }'
```

The response:

```json
{
  "dryRun": true,
  "results": [
    { "project": { "id": "…", "name": "…" }, "ok": true, "changes": [ … ], "problems": [] },
    …
  ],
  "summary": { "projects": 3, "ok": 3, "failed": 0 }
}
```

- `projectIds` is a list of the organization's projects, or `"all"` (every project that is not archived). A project of another organization answers `404 not_found`.
- Each project applies on its own. A project with a problem is left out (`ok: false` with its problems); the others apply.
- An organization administrator is admin in every project, not owner. Making owners needs an owner of each project.
- Who may: organization administrators, signed in to the Studio. Agents and tokens get `403 studio_only`.

Agents read the members with `list_members { scope: "organization" }`.

### In Server admin › Users

Instance admins add many people to a project at once:

1. Open **Server admin › Users** and tick the people.
2. Click **Add to project with role…** in the bar that shows **N selected**.
3. In **Add N users to a project**, pick the **Project** and the **Role**. The role list has the built-in roles, the project's roles and its organization's roles.
4. The preview shows who **Joins**, who **Changes** role and who is **Skipped** (an account that has not been activated: invite it instead).
5. Click **Add to project**.

This is `PATCH /v1/projects/:pid/members` as the instance admin, who may add anyone.

## Change a member's role

In **Settings › Members** the **Role** column is a label. You can sort and filter by it. To change a role:

1. Open the person's **⋯** menu and click **Change role…**. On a member's page, click **Change role** next to the role under **Details**, or use the **⋯** menu in the header.
2. The dialog shows the person and the current role. Pick the **New role**: each role has its short description under the name.
3. Click **Save**.

For several people at once, tick them and click **Change role…** in the selection bar ([Bulk changes](#bulk-changes)).

The rules are the same everywhere:

- You need `admin` in the project, and you cannot change your own role.
- Only an owner changes an owner's role or gives `owner`.
- A project keeps at least one owner (`409 last_owner`).
- Giving `owner` or `admin` asks you to confirm it's you.

Over HTTP: `PATCH /v1/projects/:pid/members/:userId` with `{ role }` or `{ roleId }` ([Members](../../reference/http-api/projects.md#members)).

## The Profile column

With the [profiles module](../profiles.md) on, **Settings › Members** has a **Profile** column: **Public** when the person's profile is public on the project's websites, **Private** otherwise. It is the same fact as the **Public profile** badge on a member's page.

- Sort by it, or filter with **All profiles**, **Public profiles** or **Private profiles** next to the role filter.
- In a narrow table (a phone) the column is hidden, like **Status**. The filter stays.
- With the module off, the column and the filter are not shown.

Over HTTP the member list has `profilePublic` per member, and `profile=public` or `profile=private` filters it ([Members](../../reference/http-api/projects.md#members)). Agents: `list_members` with `profile`.

### Two-factor authentication of members

Project admins see who has two-factor authentication:

- The filter **Two-factor: any / on / off** next to the role filter. It is kept in the address (`?twoFactor=off`).
- A chip on a member whom a policy requires to set it up: **2FA: 12 days left**, or **2FA off, overdue** after the deadline.
- A line above the table says whether two-factor is required, for whom, and how many people are without it. It links to the **Two-factor** tab.
- The **Two-factor** tab requires it of every member or of some roles, with the days to set it up. Its count of the people without it links to the table filtered to them. Save shows who it affects first ([Two-factor authentication required by policy](accounts.md#two-factor-authentication-required-by-policy)).

## A member's page

In **Settings › Members**, click a row (or press Enter on the name) to open the person's page: the picture and name, the role and status, the email address, and the details (member since, last sign-in, two-factor, the role in the organization, the user id). The checkbox and the **⋯** menu of a row still work in place.

For project admins, **What they leave** lists what would need somebody else ([What somebody leaves](#what-somebody-leaves)).

The name shows as the display name, with its parts (first name, middle name, last name, nickname) under **Basics** when the account has them ([Names](../profiles.md#names)).

With the [profiles module](../profiles.md) on, the page also has the profile: bio, links, phone number, the website switch and the team profile fields. See [A member's page](../profiles.md#a-members-page).

Agents: `call_api` with `GET /v1/projects/<projectId>/members/<userId>` (or `me`). It answers whoever may list the members. See [Members](../../reference/http-api/projects.md#members).

## What somebody leaves

Somebody who leaves a project can leave work that needs another person. The Studio shows it and offers **one person** to take it over:

- when you remove a member, or several ([Bulk changes](#in-a-project));
- when somebody is removed from an organization, or leaves it: all its projects;
- when an instance admin deletes an account in **Server admin › Users**: every project;
- on [the member's page](#a-members-page), as **What they leave**, for project admins. **Hand over…** moves things without removing the person. After a removal the message links to **What they left**: the same address, as long as something is there.

With nothing to hand over, the dialog is a short confirmation.

### What is handed over

- **Planned publishing** ([scheduled documents and releases](../releases.md)): the new person becomes its planner, so it runs with their rights. They must be allowed to publish the document, or every document of the release. What nobody takes over waits in the Inbox when the time comes ([Planned publishing that waits](../inbox.md#all-tasks)).
- **Restricted documents only they manage**: the new person gets full access. Without it, only project admins can share them.
- **Documents that name them in a `user` field**: only with the switch **Replace them in the documents that name them**. It is off by default and changes drafts only.

### What stays

- **Bylines and author pages.** An article keeps its author. To credit somebody else, use **Set a field…** with **Replace a person** ([Bulk actions](../studio/lists-and-views.md#bulk-actions)).
- **Automations** they turned on. They pause, and somebody turns each on again.
- **AI agents** that work with their rights. They stop, and an admin turns each on again.
- **Personal notes.** They are never handed over, shown or counted.

### Rules

- Handing over needs `admin` in the project. In an organization, projects you do not administer keep what is there.
- Whoever takes over is an active member of the project and is not one of the people who leave (`400 hand_over_target`).
- The dialog says what the picked person takes over and what stays, with the reason. An item they have no right to stays (`hand_over_not_allowed`).
- What you may not read counts as a number, without a title.
- The hand-over runs first and the removal last. When something fails on the way, the person is still a member: do it again, and the rest moves.
- **Remove without handing over** always works.
- Each hand-over is recorded as `member.handed_over`.

Agents read the list with `list_members { leaves: "<user id>" }` and replace a person with `run_bulk_action`. Removing people and handing over are Studio only.

Over HTTP: [Hand over](../../reference/http-api/projects.md#hand-over).

## Show the welcome again

A new member sees the Studio's welcome and a short tour on their first visit ([Your first minutes](../studio.md#your-first-minutes)). To show it to someone again, for example after changing their role:

1. Open **Settings › Members**.
2. Open the member's **⋯** menu.
3. Choose **Show the welcome again**.

It opens at their next visit, on any device. Project admins and owners can do it. The activity log records it as `member.onboarding_reset`.

Agents: `call_api` with:

```text
DELETE /v1/projects/<projectId>/members/<userId>/onboarding
```

See [Members](../../reference/http-api/projects.md#members).

## Export the members

**Settings › Members › Export** downloads the member list as a file:

- **CSV for a spreadsheet** or **JSON**.
- With a role, profile or two-factor filter on, only the members that match it.
- Tick people first and the bar above the table has its own **Export** for the selected ones.

Each member has the id, the display name and its parts (first name, middle name, last name, nickname, the display choice), the email, the role and the date they joined. A project admin's export adds the account's status, the last sign-in and two-factor. An agent's export has emails only with `admin`. With the profiles module on, the profile follows: the name on the profile, title, pronouns, bio, links, the phone number, whether it is public, the slug, and the custom fields.

The export shows what you may see, and never more:

- **Who may export**: the people who may list the members (`content:read` in the Studio), and API tokens with `admin`. Anyone else gets `403 forbidden`.
- **Profile fields** follow the [profile audiences](../profiles.md#who-sees-what). An admin's export has every custom field. A member's export has the public and team fields only. A phone number is in it only for the people who may see it.
- **Spreadsheet formulas**: a cell that starts with `=`, `+`, `-` or `@` is written as text, so a spreadsheet never runs it.
- **The activity log** records each export as `member.exported` (Data), with the format and the number of members.

Over HTTP and for agents (`call_api`):

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "$SEPARE/v1/projects/$PROJECT/members/export?format=csv" -o members.csv
```

- `format`: `csv` (default) or `json`.
- `ids`: user ids, comma separated (at most 1000): only those members.
- `role`: only the members with that role, as in the [role filter](../../reference/http-api/projects.md#filter-members-by-role).
- `profile`: `public` or `private`, with the profiles module on.

## Inviting people

1. Open **Settings › Members › Invite member**.
2. Enter an email in **Email addresses**, or paste a list (separated by commas, spaces or new lines), and pick a role.
3. One address: click **Invite**. Several: click **Preview N invitations**, then **Send N invitations** ([Invite several people](#invite-several-people)).
4. With the owner or admin role, confirm it is you when the Studio asks.

- If the address has an account that the project's organization knows (an organization role, or a membership in one of its projects), the person is added right away. The instance admin adds any existing account.
- Otherwise an **invitation** is created and emailed. The answer does not say whether the address has an account. The link opens a page where they choose a name and password.
- An owner's address changes nothing (`409 already_owner`). To change an owner's role, an owner uses **Change role** on the member.
- The instance admin reaches every project without being a member, so adding their known account changes nothing (`409 instance_admin_not_member`) and uses no seat of the organization.

**Settings › Members › Invitations** (admins) lists them with their status: `pending`, `accepted`, `revoked` or `expired`. Sending invitations opens it. The actions:

- **Resend**: creates a new link (the old one stops working), extends the expiry by 7 days and emails it again. It also revives an expired invitation.
- **Revoke**: the link stops working.
- **Accept**: creates the account (for a new email) and adds the membership.

An invitation is valid for 7 days.

### Invite over the API

The examples use a Studio session. An admin token (`Authorization: Bearer …`) works instead of the cookie and CSRF header.

1. Sign in once. Keep the cookie, and the CSRF token from the response (`jq` extracts it):

   ```bash
   CSRF=$(curl -s -c cookies.txt -X POST "$SEPARE/v1/auth/login" \
     -H 'content-type: application/json' \
     -d '{"email": "demo@example.com", "password": "demo"}' | jq -r .csrfToken)
   ```

2. Send the invitation:

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/invitations" \
     -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \
     -d '{"email": "robin@example.com", "role": "editor"}'
   ```

   The response (`201`):

   ```json
   {
     "invitation": { "id": "inv_…", "status": "pending", "expiresAt": "…", … },
     "emailSent": true
   }
   ```

The response also carries `inviteUrl` (`https://cms.example.com/admin/accept#ticket=…`), but only while no real email transport is configured, or when sending failed.

### Invite several people

Send up to 100 addresses with one role in one request. In the Studio:

1. Open **Settings › Members** and click **Invite member**.
2. Paste the addresses into **Email addresses** (commas, spaces or new lines). The field counts them, up to 100.
3. Pick the role and click **Preview N invitations**. Each address shows **New invitation**, **Already a member**, **Already invited**, **Not an email address** or **Too many invitations this hour**.
4. Click **Send N invitations**. The result lists what was sent; while no email leaves the server, it has the links to copy.

Over the API, preview first with `dryRun`:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/invitations" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{ "emails": "ann@example.com, leo@example.com, not-an-address", "role": "editor", "dryRun": true }'
```

The response:

```json
{
  "dryRun": true,
  "results": [
    { "email": "ann@example.com", "status": "invite" },
    { "email": "leo@example.com", "status": "member" },
    { "email": "not-an-address", "status": "invalid" }
  ],
  "summary": { … }
}
```

- `emails` is a list, or one string with addresses separated by commas, semicolons, spaces or new lines. Duplicates count once.
- Each address gets a status:
  - `invite`: a new invitation.
  - `member`: already a member. Nothing is sent.
  - `invited`: an invitation is pending. It is not sent again; use **Resend**.
  - `invalid`: not an email address.
  - `rate_limited`: the address got five invitation emails from this project in the last hour. `retryAfter` says in how many seconds it can get one.
- Send the same body without `dryRun`. Each new address gets one invitation email and one `invite.created` event. The answer counts them in `summary.sent`.
- `dryRun: true` with a single `email` returns the same preview for that one address, and sends nothing.
- More than 100 addresses answer `400 too_many_addresses`. The organization's members quota applies to all of them together.
- The denials are those of single invitations: admin in the project, only owners invite owners, and a scoped role can never invite.

Invitations are Studio only: agents get `403 studio_only`.

### Invite several people to an organization

In the Studio:

1. Open **Organization settings › Members** and click **Invite member**. The dialog **Invite to <organization>** opens.
2. Paste the addresses into **Email addresses** and pick the **Organization role**.
3. Optional: tick **Also give them a role in projects**, pick the projects and the **Role in these projects** (owner is not offered).
4. Click **Preview**, read the status of each address, then click **Invite N**.

One address without projects uses **Send invitation**.

Over the API it is `POST /v1/organizations/:oid/members` with `emails`, `role` (the organization role), and optionally `projectIds` and `projectRole`:

```bash
curl -X POST "$SEPARE/v1/organizations/$ORG/members" \
  -H "Authorization: Bearer $ORG_TOKEN" -H 'content-type: application/json' -d '{
  "emails": ["ann@client.example", "ben@client.example"],
  "role": "member",
  "projectIds": ["38mtb72w"],
  "projectRole": "Client editor",
  "dryRun": true
}'
```

- Accounts the organization already knows are added at once (status `add`), with the project role.
- New addresses get one invitation each (status `invite`). Accepting it gives the organization role and the role in each chosen project that is still in the organization.
- People already in the organization are left alone (status `member`): use **Set role in projects…** for them.
- `projectRole` is a built-in role (not owner) or an organization role.

Invitations are Studio only: agents get `403 studio_only`.

`POST /v1/projects/:pid/invitations` also sends a formal invitation to an existing account. Accepting it **attaches the membership to the existing account**, but only when the person is signed in as that email. A forwarded link can never bypass the account's password or two-factor authentication. The accept page asks them to sign in first and then shows a **Join** button.

### Instance invitations

Instance admins can also invite people to the instance without a project (**Server admin › Users › Add user**). Accepting creates the account, optionally as an instance admin.

## See as another user

Check what a person really sees. An admin switches to a chosen user and uses the whole Studio as that person, then exits. Use it to test a role you just built, or to find out why someone cannot reach a screen.

It is not a sign-in as that person. You never get their password, two-factor codes, sessions or tokens, and the activity log names you on everything you do.

### Start it

1. Open the person:
   - **Server admin › Users › (a user) › See as this user** (instance admins),
   - a project's **Settings › Members › ⋯ › See as this user** (project admins and owners),
   - an organization's **Settings › Members › ⋯ › See as this user** (organization administrators).
2. Pick the time limit: 15, 30, 60 or 120 minutes. The default is 30.
3. Leave **Allow changes as this user** off to only look.
4. Choose **See as …**. The Studio reloads as that person.

A bar stays at the top of every screen:

```text
You are seeing Separe as Lena Brandt · Translator        28 min left   Read-only   Exit
```

- The role after the name is the person's role on the screen you are on: their project role in a project, their organization role in an organization.
- **Exit** ends it and returns you to the page you started from. So does the time limit, and so does signing out.

### Who may see as whom

- **An instance admin** sees as anyone, everywhere that person can go.
- **An organization administrator** sees as the people of that organization, inside it. Other organizations stay out of view, also when the person belongs to them.
- **A project admin or owner** sees as the members of that project, inside it. The person's other projects and the organization screens stay out of view.

You never see more than you could grant yourself:

- A project admin cannot see as an owner of the project. An owner can.
- An organization administrator cannot see as the owner of one of its projects.
- Only an instance admin sees as an instance admin.
- You cannot see as yourself, as a disabled account, or as someone whose invitation is still open.
- You cannot start it a second time from inside it. Exit first.

A refusal is `403 see_as_higher_role`. A person outside your project or organization is `404`, the same as an unknown id.

### What applies while it is on

The server treats every request of your session as that person's. One rule covers every screen, route and query:

- their role and permissions, custom roles included,
- dataset and document type scopes,
- private types and private documents,
- the modules that are on for them, and organization rules.

On top of that, the mode has limits of its own:

- **Read-only by default.** Every save, publish, delete and settings change is refused with `403 see_as_read_only`. Everything that only reads works: lists and views, their CSV export, search, queries and validation.
- **Changes need the switch.** Turn on **Allow changes** in the bar and confirm. From then on your changes are made as that person, with their permissions. Turning it on and off is recorded.
- **Their account stays theirs.** Password, email, two-factor, sessions, sign-in history, personal agent tokens and OAuth approvals answer `403 see_as_account_protected`, with changes allowed too. No API token is created or changed in the mode, and password confirmations are refused.
- **A time limit.** The first request after it is refused with `403 see_as_expired`. The next one is you again.
- **Your rights are checked on every request.** If you lose the admin role, or the person is promoted above you, the mode ends.

### What the activity log shows

- `see_as.started` and `see_as.ended`, with the person, the scope, the reason it ended (`exit`, `expired`, `signed_out`, `revoked`) and how many requests you made.
- `see_as.changes_allowed` and `see_as.changes_disallowed`.
- Every change made in the mode, with you as the actor and the label **"Your Name as Their Name"**. Filter the log by your name to find them all.
- Refused writes, as `request.denied`.

Document history shows the person as the author of a revision, as it does for their own saves. The activity log is where you see who really made it.

### Agents and the API

People start this, in the Studio. A token, an OAuth grant or an agent gets `403 studio_only`: an agent that could become any user would make every permission meaningless.

Agents and scripts can read the state:

```bash
curl -b cookies.txt "$SEPARE/v1/see-as"
```

The response:

```json
{
  "seeAs": {
    "user": { "email": "lena@example.com", … },
    "admin": { … },
    "scope": "instance",
    "readOnly": true,
    "expiresAt": "…",
    "secondsLeft": 1641
  },
  "limits": { "default": 30, "min": 5, "max": 120 }
}
```

- `GET /v1/auth/me` carries the same `seeAs` object while the mode is on.
- The MCP tool `whoami` returns `seeAs`, with the Studio sessions of the connection's user that are in the mode.
- An instance admin's `GET /v1/see-as` also lists every session in the mode (`active`).

To check a person's access without the Studio, read their role: `GET /v1/projects/:pid/members` or the MCP tool `list_members`. The routes are in the [HTTP API reference](../../reference/http-api/accounts.md#see-as-another-user).
