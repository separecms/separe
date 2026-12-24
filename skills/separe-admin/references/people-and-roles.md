# People and roles

Project members, invitations and custom roles, plus the instance's user accounts. You read them: `list_members`, `list_roles`, and `call_api` `GET` on `/v1/projects/<project>/…` ([HTTP API: Members](../../../docs/reference/http-api/projects.md#members)). Every change to members, invitations, roles and user accounts is [Studio only](../../../docs/reference/permissions.md#agent-boundaries): the call answers `403 studio_only`. Tell the user what to change and why, and give them `details.url`, the Studio screen. Guides: [Access control](../../../docs/guides/access-control.md), [Permissions reference](../../../docs/reference/permissions.md).

## Built-in roles

| Role | Can | Typical holder |
|---|---|---|
| `viewer` | Read content, drafts included | A website, a preview, a read-only agent |
| `contributor` | Write drafts and upload assets, never publish | Writing agents, freelance authors |
| `editor` | Also publish, unpublish, releases | Editors |
| `developer` | Also the schema and the optional modules; no members or tokens | Developers, coding agents |
| `admin` | Everything in the project | Project owners |

Every permission string: [Built-in roles](../../../docs/reference/permissions.md#built-in-roles) and [Permission strings](../../../docs/reference/permissions.md#permission-strings). Give the least role that does the job.

Private fields: every role from `contributor` up holds `content:private-fields` and reads and writes the [private fields](../../../docs/reference/permissions.md#private-fields) of a type and the [form submissions](../../../docs/reference/permissions.md#form-submissions); `viewer` and website tokens (`content:read`) do not, so a viewer has no Submissions. Add it to a custom role or a token's permission list on purpose, never to a website's token.

Preview links: `owner`, `admin`, `developer` and `editor` hold `preview:share` and make links to the documents, releases and files they read; `contributor` and `viewer` do not. Give it to others with a custom role or a token. The project's Who can share (`share` of section `previewLinks`: `editors`, `admins` or `nobody`) decides who of them makes links (`403 preview_sharing_not_allowed`). A link never shows more than its maker reads, and stops opening when the maker loses access ([Permissions: preview links](../../../docs/reference/permissions.md#preview-links)).

Discussions (`workspace.discussions`): every role from `contributor` up holds `discussions:read` and `discussions:write`; `viewer` holds `discussions:read`. Custom roles and tokens grant them on their own. A project token without a person reads discussions only with `discussions:write`, so a website's viewer token never does ([Permissions: discussions](../../../docs/reference/permissions.md#discussions)).

## Moderating discussions

Project admins moderate the project's [discussions](../../../docs/guides/discussions.md#pin-lock-and-mark-the-answer):

- Pin or lock: `update_discussion { id, pinned: true }` or `{ id, locked: true }` (`dryRun: true` first). The call is in the policy group `admin.discussions`; for AI agents it is on the fixed floor and always waits for a person.
- Categories: `call_api` `GET`, `POST`, `PATCH` or `DELETE` on `/v1/projects/<project>/discussions/categories` (`{ name, description?, color?, position? }`). Deleting a category keeps its discussions, without a category. At most 50.
- Someone else's post or discussion: `call_api` `DELETE /v1/projects/<project>/discussions/posts/<postId>` or `DELETE /v1/projects/<project>/discussions/<id>` moves it to the Trash; `restore_deleted_document { kind: "discussions", id }` brings it back (the one Trash; `list_deleted_documents { kind: "discussions" }` lists them). Nobody edits another person's post.
- Trashed discussions and posts follow the Trash days of revision history (`update_settings { section: "retention" }`, the `history` days); the Data retention list names them "Trashed discussions".
- Errors: `discussions_moderation` (not a project admin), `discussion_category_exists`, `too_many_categories`.

## Approval rules

Who must approve what, how many people, and which calls of agents wait ([Approval rules](../../../docs/guides/approvals.md#approval-rules)). Read them with `get_settings { section: "approvals" }` (also with `scope: "organization"` or `"instance"`); `inherited` lists the rules of the levels above, which hold too. On an agent's draft, the action `publish` covers the decision `publish` and `content` covers `approve`, which publishes nothing. Changing them is Studio only (Settings › Members › Approvals): `update_settings { section: "approvals" }` answers `403 studio_only`; describe the rules the user wants (actions and how many approvers) and give them `details.url`. A rule with `hold: true` makes agents' calls wait whatever their policy or autonomy; the others only say who approves what waits anyway. A person's email choice per notification kind: `call_api` `PATCH /v1/auth/notifications { delivery: { "<kind>": "immediate" | "daily" | "off" } }` with their credential.

A rule with `review: true` lets what it covers go live only after its approval, whoever publishes, tokens included ([Review before publishing](../../../docs/guides/approvals.md#review-before-publishing)). A `recommended` one from above may be changed or switched off below (`state` in `inherited`). With `takedown: true` it also holds unpublishing and deleting a published document. Before the user turns one on, name the integrations that publish (or take down) these types: they get `409 review_required`.

## Members

- List: `list_members` (user ids, role, `roleName` and `roleSource` of a custom role). `role` lists only the people with that role (a built-in role, or a project or organization role by id or name), counted before paging, so `total` is the number with the role. A built-in role matches only people without a custom role. `400 unknown_role` lists the allowed roles. With the profiles module on, each member has `profilePublic` (the profile is public on the websites), and `profile: "public"` or `"private"` filters by it.
- What one person would leave: `list_members` with `leaves: "<user id>"` (planned publishing, documents that name them, restricted documents only they manage, automations, AI agents, author pages). Handing over is Studio only: the dialog that removes a member, or **What they leave** on the member's page. You may replace a person in fields and bylines with `run_bulk_action` (`setField` with `replace`), as drafts, when the user asks for it.
- Adding, changing and removing members, one or many, is Studio only (Settings › Members). Write the change down for the user (who, which role, in which projects) and give them `details.url`.
- One person: `call_api` `GET …/members/<userId>` (or `me`): email, role, status, two-factor, joined, last sign-in, the role in the project's organization, and `names` (the name in parts, `null` for a single name). Status, two-factor, sign-ins and whether the account is an instance admin come only to project admins; an agent of a member without `admin` gets names, roles and the joined date, no emails ([Who sees which member fields](../../../docs/reference/http-api/projects.md#members)).
- Names in parts (`names: { firstName, middleName, lastName, nickname, display }`): the person changes them in Account › Profile, an instance admin in Server admin › Users ([Names](../../../docs/guides/profiles.md#names)).
- Export: `call_api` `GET …/members/export?format=json` (or `csv`), optionally with `role`, `profile` (`public` or `private`) or `ids` (comma separated). The columns include the name parts (`firstName, middleName, lastName, nickname, nameDisplay`) and, with profiles on, `profile` (public or private). It has the profile fields your credential may see, and is recorded as `member.exported`. Member emails are personal data: hand the file only to the person who asked ([Export the members](../../../docs/guides/access-control/members.md#export-the-members)).

## Invitations

- `call_api` `GET …/invitations` lists the pending ones. Sending, resending and cancelling invitations are Studio only.
- Only owners invite owners. Invite links are never shown to agents: the user copies them in the Studio (Settings › Members). An invitation email that does not arrive is an email problem: [email](email.md).

## Custom roles

- `list_roles`, or `call_api` `GET …/roles`, shows each role's `permissions`, `datasets`, `types` and `writeScope` (`writeLimit` says it in words).
- Creating, changing and deleting custom roles is Studio only (Settings › Members › Roles). Draft the role with the user (name, permissions in plain words, datasets, types, limit on changes) and give them `details.url`.
- A role limited to some types never sees private types it does not list. Say so when the user drafts one.
- A role can limit changes to some documents (`writeScope.filter`, a condition on the document's own fields: `office._ref == "office-north"`, `owner.id == identity()`) to some fields (`writeScope.fields`) and to some languages (`writeScope.locales`, for a translator: `["de"]`). It hides nothing, and does not go with `schema:write` or `automations:write`. Guide: [Limit a role to some documents, fields or languages](../../../docs/guides/access-control/members.md#limit-a-role-to-some-documents-fields-or-languages).

Guide: [Custom roles](../../../docs/guides/access-control/members.md#custom-roles).

## Organization roles

- An organization can define custom roles once for all its projects (for example "Client editor"). `list_roles` returns them as `organizationRoles` with `source: "organization"`; assign them like project roles (`role: "orl_…"` or the name).
- Creating, changing and deleting them is Studio only (the organization's Settings › Members). Details: [organizations](organizations.md#organization-roles).
- A role of another organization is unknown in this project (`400 unknown_role`). Do not look for a workaround.

## Organization members

Organization membership and roles are separate from project membership: [organizations](organizations.md).

## Instance users (instance admins)

An instance admin's personal token (toolset `instance`) reads the accounts. Every change to them is Studio only (Server admin › Users):

- `call_api` `GET /v1/instance/users`: every account with status, two-factor state, number of projects, its project roles (`projectRoles`: projects per role, highest first) and its organizations (`organizationCount`, `organizations`). The query `projectId` and `organizationId` (comma-separated ids) narrow it to members of those projects or organizations (both together: members of both); `sort: organizations` finds people in many or none. Large instances: page with `page`, `pageSize`, `sort` and `order` (the answer adds `total` and `pages`; the same arguments work on `list_activity`, `list_tokens` and the other list tools, and on `call_api` for members and webhook deliveries).
- `call_api` `GET /v1/instance/users/<id>`: one account with its projects (role in each), organizations (organization role) and `agentAccess` (how many personal agent tokens and connected apps it holds). Start here before suggesting a change.
- Inviting people to the server, renaming, disabling, project and organization roles, removing memberships, signing out sessions, passwords, email addresses, instance admins and deleting users: describe the change and give the user `details.url` of the `403 studio_only` answer. Ask before suggesting to disable anyone.
- Deleting a project or an organization is Studio only too. A project's owners and admins delete it in Settings › General; only the instance admin deletes an organization (once it has no projects, deleted ones included). Offer `archive` for a project instead. Restoring a deleted project is Studio only as well ([Deleted projects](../../../docs/guides/projects.md#deleted-projects)).
- Sign-ins, sessions and other people's AI preferences are not readable by agents (`403 studio_only`, reads too). When someone reports a strange sign-in or cannot get in, send the user to Server admin › Users (the person's sign-ins) or Server admin › Live traffic › Sign-ins. An organization's administrators see their own members in Organization settings › Sign-ins.
- A suspected stolen account: the person changes their password or resets it, or uses **Sign out everywhere** (Account › Sessions). That revokes their personal agent tokens and connected apps too. Point the user to Server admin › Users › **Sign out everywhere** or **Set password…** ([account recovery](../../../docs/self-hosting/security.md#account-recovery)).
- `get_settings` with `scope: "instance"` and `section: "sessions"`: how long Studio sign-ins last (`idleMinutes`, `rememberDays`, `maxDays`, `stepUpMinutes`; `source` per value is `stored` or `default`). Changing them is Studio only (Server admin › Sign-in).

Guide: [Instance user administration](../../../docs/guides/access-control/accounts.md#instance-user-administration).

## Sign-in methods (instance admins)

How people sign in to the Studio: **Email and password** (`password`) and **Magic link** (`magic_link`, a single-use sign-in link by email, 15 minutes, only in the browser that asked). Guide: [Sign-in methods](../../../docs/guides/sign-in-methods.md).

- `get_settings` with `scope: "instance"` and `section: "signin"`: each method (`enabled`, `usable`, `problem` such as no email transport), the email status, and `passwordOff.checks`: what turning password sign-in off needs.
- Changing the methods is Studio only (Server admin › Sign-in): `update_settings { scope: "instance", section: "signin" }` answers `403 studio_only`. The magic link needs a transport in Server admin › Email ([email](email.md)).
- **Links only** (password sign-in off) is refused with `409 sign_in_lockout` until every check is met: the magic link is on, the server's transport delivers (SMTP or a provider, not the dev inbox or the server log), a test email went out after the last change to the email settings, and the person has a verified address (they signed in once with a link). Read `passwordOff.checks` and tell the user what is missing.
- Turning password sign-in off keeps everyone's password but makes it unusable; resets are refused. Tell the user the way back: `separe-server instance on password` on the server.
- You never ask for or use a sign-in link: the routes refuse agents. When a person cannot get a link, check the email log.
- The magic link is a sign-in method, not a module: it has no organization or project switch, and a module switch that names it answers `400 not_a_module`. While it is off the link routes answer `403 magic_link_disabled`.
- Sensitive changes in the Studio (a restore, downloading an archive with the secret key, two-factor authentication, an email change, a password) need a person's "Confirm it's you" ([step-up](../../../docs/self-hosting/security.md#step-up-confirmation)): you get `403 step_up_people_only`. Tell the user to do it in the Studio. You change the site address with `confirm: true`, without it.
- A person locked out without a password: an admin on the server runs `separe-server instance on password`, then `separe-server users reset-link <address>`.

## Single sign-on (reads; changes are Studio only)

An organization can sign its people in with its own OpenID Connect provider (Google Workspace, Microsoft Entra ID, Okta, others). Guide: [Single sign-on](../../../docs/guides/single-sign-on.md).

- `get_settings` with `scope: "organization"`, `organizationId` and `section: "sso"`: the provider, the domains, the last test, `next` (the step that is missing), `requireMissing` and `warnings`. Never a secret. With `scope: "instance"`: every connection and its reach.
- Setting it up, testing, requiring and disconnecting people is a person's: `403 studio_only`. Send the administrator to Organization settings › Single sign-on and name the missing step.
- `403 sso_required` on your own call: the organization requires single sign-on, and your person's last sign-in there is too old. Ask them to sign in with it once. A retry does not help.
- Somebody was refused: ask for the reference on their screen. An administrator finds it in Organization settings › Sign-ins with the full reason.
- `test.vouched: false`: the provider does not say that addresses are verified, so new people confirm theirs with a link by email. The warning `address_unproven` means that the server cannot send it: set up email sending, or let the provider send the claim for verified addresses (the guide names it).
- Nobody gets in: on the server, `separe-server organizations sso off <organization>`.

## Allowed addresses (people only)

**Server admin › Allowed addresses** can limit the Studio to chosen IP addresses, for everybody on the server ([guide](../../../docs/self-hosting/security.md#allowed-addresses)). You can neither read nor change it (`403 studio_only`).

- `403 address_not_allowed` on your own call: the limit covers tokens and agents too, and you connect from an address that is not on the list. Do not retry. Tell the user `details.address`, so an instance admin can add it or turn **Limit tokens and agents too** off.
- A person who cannot get in connects from the office or its VPN, or sends the address the page shows to an instance admin.
- When nobody can get in, an admin on the server runs `separe-server instance off allowed_addresses`. The list is kept.

## See as another user (people only)

An admin can use the Studio as a chosen person to check what a role really shows: **Server admin › Users › (a user) › See as this user**, or **⋯ › See as this user** in a project's Members and an organization's members. It is read-only unless the admin allows changes, time-limited and recorded in the activity log as "Admin as User".

- You cannot start it: `POST /v1/see-as` answers `403 studio_only` for every token and agent. Tell the user where the button is.
- `whoami` returns `seeAs.studio`: the user's Studio sessions that are in the mode right now. If the user says their Studio "looks wrong", check it first.
- To answer "what can this person do" yourself, read their role and its permissions (`GET /v1/instance/users/<id>`, `GET …/members`, `GET …/roles` through `call_api`).

Guide: [See as another user](../../../docs/guides/access-control/members.md#see-as-another-user).

## Profiles

With the `profiles` module on, every member has a profile: a picture, a display name, a bio, links, a phone number, and the project's custom profile fields. Each field has an audience (`public`, `members`, `private`).

- `list_profiles` and `get_profile` return what your credential may see. A project token sees the public fields of public profiles; with `admin` it sees every custom field. A credential that acts as a person also sees the fields for the team.
- `update_profile` with `dryRun: true` first. It needs `content:write`, also for your own profile. You may change the project part of a member (`public`, `slug`, `fields`) with `admin`.
- You cannot change another person's basic fields (name, bio, links, phone, their visibility): only the person, instance admins, and an organization administrator for people who belong to that organization only, each signed in to the Studio. The answer is `403 forbidden` with `details.fields`. Tell the user to do it in **Account › Profile**, or (an organization administrator) in **Settings › Members**, then the person.
- The phone number's audience is `members` or `private` (the default), never `public`. Never copy it into a public custom field.
- A taken slug answers `409 profile_slug_taken` with `details.suggestion`, a free one. Offer it to the user instead of inventing another.
- A website that shows profiles can subscribe a webhook to `profile.updated`: it names the profile and the changed fields, never their values.
- Never make a profile public without the person's or an admin's request: `public: true` shows it on the project's websites.
- `get_profile` with `content: true` returns the author archive: the documents linked to the person and what references them.
- An email address is never part of a profile; `GET …/members/<userId>` has it. Do not copy one into a profile field.

Guide: [User profiles and author pages](../../../docs/guides/profiles.md).

## Two-factor authentication required by policy

A server, organization or project can require two-factor authentication of everyone or of some roles, with a grace period (0 to 90 days). The strictest policy wins. Guide: [Required by policy](../../../docs/guides/access-control/accounts.md#two-factor-authentication-required-by-policy).

- `get_settings` with `section: "twoFactor"` (scope `project`, `organization` or `instance`): the policy, `counts` (`twoFactorOn`, `coveredOff`, `overdue`) and the `people` without it.
- Changing the policy is Studio only (`update_settings { section: "twoFactor" }` answers `403 studio_only`). Tell the user who it would affect (`counts.coveredOff`, `people`) and give them `details.url`.
- Reminders (`POST /v1/projects/<project>/two-factor/reminders`) are Studio only too.
- Members lists take `twoFactor=on|off` (`call_api` `GET …/members?twoFactor=off`, `GET /v1/instance/users?twoFactor=off`); a member a policy covers has `twoFactorRequired: { state, deadline }`.
- `403 two_factor_required`: the person you act for must turn on 2FA before creating a personal agent token or connecting an app. Tell them to set it up in Account › Security; you cannot do it for them (it needs their authenticator).
- `403 two_factor_setup_required`: the person's deadline passed; their Studio session only opens the setup. Your existing token keeps working.

## When a person cannot do something

1. `call_api` `GET …/members` shows their role; compare it with what the action needs ([What each operation needs](../../../docs/reference/permissions.md#what-each-operation-needs)).
2. A custom role may limit datasets or types; `GET …/roles` shows it.
3. An archived project (`project_archived`) or a suspended organization (`organization_suspended`) blocks every write, whatever the role, except taking access away.
4. Propose the smallest change (a role, a dataset, a type); a person makes it in the Studio (`details.url`).
