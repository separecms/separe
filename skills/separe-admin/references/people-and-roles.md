# People and roles

Project members, invitations and custom roles, plus the instance's user accounts. The tools `list_members`, `list_roles`, `update_members` and `invite_members` (toolset `admin`) cover lists and bulk changes; single changes use `call_api` on `/v1/projects/<project>/…` ([HTTP API: Members](../../../docs/reference/http-api/projects.md#members)). Guides: [Access control](../../../docs/guides/access-control.md), [Permissions reference](../../../docs/reference/permissions.md).

## Built-in roles

| Role | Can | Typical holder |
|---|---|---|
| `viewer` | Read content, drafts included | A website, a preview, a read-only agent |
| `contributor` | Write drafts and upload assets, never publish | Writing agents, freelance authors |
| `editor` | Also publish, unpublish, releases | Editors |
| `developer` | Also the schema and the optional modules; no members or tokens | Developers, coding agents |
| `admin` | Everything in the project | Project owners |

Every permission string: [Built-in roles](../../../docs/reference/permissions.md#built-in-roles) and [Permission strings](../../../docs/reference/permissions.md#permission-strings). Give the least role that does the job.

Preview links (the `preview_links` module): `owner`, `admin`, `developer` and `editor` hold `preview:share` and make links to the documents and releases they read; `contributor` and `viewer` do not. Give it to others with a custom role or a token. A link never shows more than its maker reads, and stops opening when the maker loses access ([Permissions: preview links](../../../docs/reference/permissions.md#preview-links)).

Discussions (the `discussions` module): every role from `contributor` up holds `discussions:read` and `discussions:write`; `viewer` holds `discussions:read`. Custom roles and tokens grant them on their own. A project token without a person reads discussions only with `discussions:write`, so a website's viewer token never does ([Permissions: discussions](../../../docs/reference/permissions.md#discussions)).

## Moderating discussions

Project admins moderate the project's [discussions](../../../docs/guides/discussions.md#pin-lock-and-mark-the-answer):

- Pin or lock: `update_discussion { id, pinned: true }` or `{ id, locked: true }` (`dryRun: true` first). The call is in the policy group `admin.discussions`; for AI agents it is on the fixed floor and always waits for a person.
- Categories: `call_api` `GET`, `POST`, `PATCH` or `DELETE` on `/v1/projects/<project>/discussions/categories` (`{ name, description?, color?, position? }`). Deleting a category keeps its discussions, without a category. At most 50.
- Someone else's post or discussion: `call_api` `DELETE /v1/projects/<project>/discussions/posts/<postId>` or `DELETE /v1/projects/<project>/discussions/<id>` moves it to the Trash; `restore_deleted_document { kind: "discussions", id }` brings it back (the one Trash; `list_deleted_documents { kind: "discussions" }` lists them). Nobody edits another person's post.
- Trashed discussions and posts follow the Trash days of revision history (`update_settings { section: "retention" }`, the `history` days); the Data retention list names them "Trashed discussions".
- Errors: `discussions_moderation` (not a project admin), `discussion_category_exists`, `too_many_categories`.

## Approval rules

Who must approve what in Tasks, and how many people ([Approval rules](../../../docs/guides/inbox.md#approval-rules)). Read with `get_settings { section: "approvals" }`; change with `update_settings { section: "approvals", value: { rules: [{ id: "two-for-publish", actions: ["publish", "schema"], count: 2 }] }, dryRun: true }` first (it returns `affected`, the open tasks each rule covers), then without `dryRun`. `rules` is the whole list. Rules decide who approves and how many; whether an agent's call is held at all is its autonomy. A person's email choice per notification kind: `get_notification_preferences` and `update_notification_preferences { delivery: { "<kind>": "immediate" | "daily" | "off" } }`.

## Members

- List: `list_members` (user ids, role, `roleName` and `roleSource` of a custom role). `role` lists only the people with that role (a built-in role, or a project or organization role by id or name), counted before paging, so `total` is the number with the role. A built-in role matches only people without a custom role. `400 unknown_role` lists the allowed roles. With the profiles module on, each member has `profilePublic` (the profile is public on the websites), and `profile: "public"` or `"private"` filters by it.
- Add one: `call_api` `POST …/members` with `{ email, role }`. People already in the project's organization join at once; others get an invitation.
- Change one role: `call_api` `PATCH …/members/<userId>` with `{ role }`.
- Remove one: `call_api` `DELETE …/members/<userId>` with `confirm: true`, after the user confirmed who.
- One person: `call_api` `GET …/members/<userId>` (or `me`): email, role, status, two-factor, joined, last sign-in, the role in the project's organization, and `names` (the name in parts, `null` for a single name). Status, two-factor, sign-ins and whether the account is an instance admin come only to project admins; an agent of a member without `admin` gets names, roles and the joined date, no emails ([Who sees which member fields](../../../docs/reference/http-api/projects.md#members)).
- Names in parts: the person (`PATCH /v1/auth/me`) and instance admins (`PATCH /v1/instance/users/<id>`) send `names: { firstName, middleName, lastName, nickname, display }`; `name` becomes the chosen combination. `422 invalid_name` names the part in `details.field`, and lists the combinations in `details.allowed` for a wrong `display`. Project and organization admins do not change them ([Names](../../../docs/guides/profiles.md#names)).
- Export: `call_api` `GET …/members/export?format=json` (or `csv`), optionally with `role`, `profile` (`public` or `private`) or `ids` (comma separated). The columns include the name parts (`firstName, middleName, lastName, nickname, nameDisplay`) and, with profiles on, `profile` (public or private). It has the profile fields your credential may see, and is recorded as `member.exported`. Member emails are personal data: hand the file only to the person who asked ([Export the members](../../../docs/guides/access-control/members.md#export-the-members)).

## Many people at once

- `update_members { userIds, role, dryRun: true }` first. Show the preview in plain words: each person's `from` → `to`, and any `problems`.
- Then the same call without `dryRun`. `remove: true` instead of `role` removes them (`confirm: true`, after the user confirmed who).
- All or nothing: with a problem nothing changes. `409 last_owner`: a project keeps one owner; `403 forbidden`: only an owner makes or changes owners; `404 not_member`: that person is not in the project (invite them instead).
- Owner and admin (and organization administrator) are given by people only: `403 human_required`, also for invitations and bulk changes. These roles can create lasting credentials, so a person confirms it in the Studio. Offer editor or developer, or ask a person. A dry run still shows the plan.
- A `skip` (`reason: "not_activated"`) is an account that never signed in: invite it.
- Across the organization's projects (organization administrators): `update_members { scope: "organization", userIds, projectIds: "all" or a list, role, dryRun: true }`. Each project is all or nothing on its own: report `results[]` per project.

## Invitations

- Several addresses: `invite_members { emails, role, dryRun: true }` (up to 100; a pasted list works). Show each address's status: `invite` (will get an email), `member`, `invited` (pending, not sent again), `invalid`, `rate_limited` (wait `retryAfter` seconds). Then call without `dryRun`.
- One at a time: `call_api` `GET …/invitations`, `POST …/invitations`, `POST …/invitations/<id>/resend`, `DELETE …/invitations/<id>` (`confirm: true`).
- A credential limited to datasets or document types never invites (`403 forbidden`). Only owners invite owners. Invitations with owner or admin are for people (`403 human_required`). Invite links are never shown to agents: the user copies them in the Studio (Settings › Members). An invitation email that does not arrive is an email problem: [email](email.md).

## Custom roles

- `GET …/roles`; `POST …/roles` with a `name`, `permissions` and optional `datasets` and `types: { read, write }` (null = every type; `write` stays within `read`).
- `PATCH …/roles/<id>`; `DELETE …/roles/<id>` with `confirm: true`.
- A role limited to some types never sees private types it does not list. Check the shape against the user's words before saving, and show the permission list in plain language.

Guide: [Custom roles](../../../docs/guides/access-control/members.md#custom-roles).

## Organization roles

- An organization can define custom roles once for all its projects (for example "Client editor"). `list_roles` returns them as `organizationRoles` with `source: "organization"`; assign them like project roles (`role: "orl_…"` or the name).
- Create and change them with `upsert_role { scope: "organization" }` (organization administrators); delete with `delete_role { scope: "organization" }` (`confirm: true`; `409 role_in_use` lists who has it: offer `reassign`). Details: [organizations](organizations.md#organization-roles).
- A role of another organization is unknown in this project (`400 unknown_role`). Do not look for a workaround.

## Organization members

Organization membership and roles are separate from project membership: [organizations](organizations.md).

## Instance users (instance admins)

An instance admin's personal token (toolset `instance`) also gets:

- `call_api` `GET /v1/instance/users`: every account with status, two-factor state, number of projects, its project roles (`projectRoles`: projects per role, highest first) and its organizations (`organizationCount`, `organizations`). The query `projectId` and `organizationId` (comma-separated ids) narrow it to members of those projects or organizations (both together: members of both); `sort: organizations` finds people in many or none. Large instances: page with `page`, `pageSize`, `sort` and `order` (the answer adds `total` and `pages`; the same arguments work on `list_activity`, `list_tokens` and the other list tools, and on `call_api` for members and webhook deliveries).
- `call_api` `GET /v1/instance/users/<id>`: one account with its projects (role in each), organizations (organization role) and `agentAccess` (how many personal agent tokens and connected apps it holds). Start here before changing anyone.
- `call_api` `POST /v1/instance/invitations` with `body: { email }`: invite a person to the instance without a project (then `set_user_role`). Instance-admin invitations are for people only, and the invite link is never shown to agents.
- `call_api` `PATCH /v1/instance/users/<id>` with `body: { name?, status? }` and `confirm: true`: rename, or set `status: "disabled"` (signs them out and stops their tokens while it lasts) and back to `active`. Ask before disabling anyone. An email change is for people (`403 human_required`), and so is re-enabling a disabled instance admin.
- Only instance admins change email addresses, in the Studio (Server admin › Users). People cannot change their own unless they are instance admins (`POST /v1/auth/email` answers `403 instance_admin_required`). The same call with `email` answers `403 human_required`: with the address, Forgot password would hand over the account, so ask an instance admin to do it.
- Deleting a project or an organization is for people in the Studio, never agents: `403 human_required`. A project's owners and admins delete it in Settings › General; only the instance admin deletes an organization (once it has no projects). Offer `archive` for a project instead.
- `set_user_role` with `scope: "project"` and `projectId` (owner and admin: people only, `403 human_required`): add the user to a project with `role` (or a custom `roleId` of that project, from `call_api GET /v1/projects/<project>/roles`), or change their role there. A project keeps at least one owner: on `400`, make someone else owner first. A user without a password yet gets an invitation instead.
- `set_user_role` with `scope: "organization"` and `organizationId`: `role` `member` or `developer`. The `administrator` role is for people.
- `set_user_role` with `role: null` (`confirm: true`, after the user confirmed who and where): removes the membership; the account stays. Removing a user from an organization also removes their memberships of its projects, so the only owner of a project there cannot be removed (`409 sole_owner` lists the projects: make someone else owner first), and removing anyone who owns a project there is for people (`403 human_required`).
- `list_user_sign_ins`: sign-in history (result: `signed_in`, `failed`, `blocked`, `two_factor_failed`, `locked`; method; device; IP as the activity log stores it; country only behind a trusted proxy) and active sessions. Use it when someone reports a strange sign-in or cannot get in: `locked` means wait 15 minutes, `blocked` means the account is disabled or not activated.
- `read_user_ai_preferences { id, reason }`: a user's AI preferences and the proposals waiting for them, only for a support request or an abuse report the person or an admin raised. The read is recorded with your reason and the user sees it in Account › AI, so write a reason the person understands. Never read them out of curiosity or to answer a question their project's admins could answer.
- `call_api` `DELETE /v1/instance/users/<id>/sessions/<session id>` (`confirm: true`): sign one session out (a lost phone); the others stay.
- A suspected stolen account: the person changes their password or resets it, or uses **Sign out everywhere** (Account › Sessions). That revokes their personal agent tokens and connected apps too. You never revoke another person's agent credentials (`403 human_required`); disabling the account only pauses them. Point the user to Server admin › Users › **Sign out everywhere** or **Set password…** ([account recovery](../../../docs/self-hosting/security.md#account-recovery)).
- `get_settings` and `update_settings` with `scope: "instance"` and `section: "sessions"`: how long Studio sign-ins last. `idleMinutes` (without Remember me, default 720), `rememberDays` (with Remember me, default 30), `maxDays` (every session, default 90) and `stepUpMinutes` (how long "Don't ask again" in the Studio's "Confirm it's you" dialog lasts: default 60, 0 turns it off, 5 to 480; it never applies to agents). Read first (`source` per value is `stored` or `default`). Then `dryRun: true`, then `confirm: true` after the user agreed: a shorter timeout applies at once and can sign people out (their unsaved edits stay on their device). Your own credential is not a session and never times out with inactivity.
- Setting passwords (`403 human_required`), promoting or demoting instance admins, changing anyone's address, re-enabling a disabled instance admin, deleting users, reset links and two-factor resets are for people in the Studio (Server admin › Users), who confirm it is them first.

Guide: [Instance user administration](../../../docs/guides/access-control/accounts.md#instance-user-administration).

## Sign-in methods (instance admins)

How people sign in to the Studio: **Email and password** (`password`) and **Magic link** (`magic_link`, a single-use sign-in link by email, 15 minutes, only in the browser that asked). Guide: [Sign-in methods](../../../docs/guides/sign-in-methods.md).

- `get_settings` with `scope: "instance"` and `section: "signin"`: each method (`enabled`, `usable`, `problem` such as no email transport), the email status, and `passwordOff.checks`: what turning password sign-in off needs.
- `update_settings` with `scope: "instance"`, `section: "signin"` and `value: { methods: { magic_link: true } }`: `dryRun: true` first, then `confirm: true` after the user agreed. The magic link needs a transport in Server admin › Email ([email](email.md)).
- **Links only** (`methods: { password: false }`) is refused with `409 sign_in_lockout` until every check is met: the magic link is on, the server's transport delivers (SMTP or a provider, not the dev inbox or the server log), a test email went out after the last change to the email settings, and the person you act for has a verified address (they signed in once with a link). Read `details.checks`, tell the user what is missing, and never try to work around it.
- Turning password sign-in off keeps everyone's password but makes it unusable; resets are refused. Tell the user the way back: `separe-server instance on password` on the server.
- You never ask for or use a sign-in link: the routes refuse agents (`403 people_only`). When a person cannot get a link, check `list_user_sign_ins` (`reason`: `other_browser`, `link_expired`, `link_used`) and the email log.
- The magic link has no organization or project switch (`400 instance_only_module`): sign-in comes before either applies.
- Sensitive changes in the Studio (a restore, downloading an archive with the secret key, two-factor authentication, an email change, a password) need a person's "Confirm it's you" ([step-up](../../../docs/self-hosting/security.md#step-up-confirmation)): you get `403 step_up_people_only`. Tell the user to do it in the Studio. You change the site address and the sign-in methods with `confirm: true`, without it.
- A person locked out without a password: an admin on the server runs `separe-server instance on password`, then `separe-server users reset-link <address>`.

## See as another user (people only)

An admin can use the Studio as a chosen person to check what a role really shows: **Server admin › Users › (a user) › See as this user**, or **⋯ › See as this user** in a project's Members and an organization's members. It is read-only unless the admin allows changes, time-limited and recorded in the activity log as "Admin as User".

- You cannot start it: `POST /v1/see-as` answers `403 see_as_people_only` for every token and agent. Do not look for a workaround; tell the user where the button is.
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
- `update_settings` with `section: "twoFactor"` and `value: { required: true, roles: ["admin"], graceDays: 14 }` (`roles: null` is everyone). Always `dryRun: true` first and tell the user who it affects (`counts.coveredOff`, `people`). The server and organization scopes then need `confirm: true`. `required: false` turns it off.
- `call_api` `POST /v1/projects/<project>/two-factor/reminders` (`{ userIds?, dryRun }`) emails people without it (`userIds`, or everyone): `dryRun: true` first. At most one reminder per person a day.
- Members lists take `twoFactor=on|off` (`call_api` `GET …/members?twoFactor=off`, `GET /v1/instance/users?twoFactor=off`); a member a policy covers has `twoFactorRequired: { state, deadline }`.
- `403 two_factor_required`: the person you act for must turn on 2FA before creating a personal agent token or connecting an app. Tell them to set it up in Account › Security; you cannot do it for them (it needs their authenticator).
- `403 two_factor_setup_required`: the person's deadline passed; their Studio session only opens the setup. Your existing token keeps working.

## When a person cannot do something

1. `call_api` `GET …/members` shows their role; compare it with what the action needs ([What each operation needs](../../../docs/reference/permissions.md#what-each-operation-needs)).
2. A custom role may limit datasets or types; `GET …/roles` shows it.
3. An archived project (`project_archived`) or a suspended organization (`organization_suspended`) blocks every write, whatever the role.
4. Propose the smallest change (a role, a dataset, a type) and make it only when the user agrees.
