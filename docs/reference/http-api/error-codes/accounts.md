---
updated: 2026-12-24
---

# Error codes: accounts, organizations and sessions

The error codes of accounts, invitations and two-factor authentication, organizations, sessions and seeing the Studio as another user.

Every code, with the page it is on, is listed on [Error codes](../error-codes.md). Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../../http-api.md) page.

**On this page**

- [Accounts, invitations and two-factor authentication](#accounts-invitations-and-two-factor-authentication)
- [Single sign-on error codes](#single-sign-on-error-codes)
- [Organization error codes](#organization-error-codes)
- [See as another user error codes](#see-as-another-user-error-codes)
- [Session error codes](#session-error-codes)

## Accounts, invitations and two-factor authentication

| Status | Code | When it happens · what to do |
|---|---|---|
| 403, 409 | `account_disabled` | Accepting an invitation or signing in with a disabled account (`403`), or adding one to a project or an organization (`409`). |
| 409 | `already_member` | Inviting an email whose account is already a member of the project. Change the member's role instead (`PATCH …/members/:userId`). |
| 409 | `login_required` | Accepting an invitation for an email that already has an account, without being signed in (`details.email`). Sign in as that account, then accept the invitation again. |
| 403 | `email_mismatch` | Accepting an invitation while signed in as a different account. Sign out, or sign in as the invited email. |
| 409 | `invitation_closed` | Resending or revoking an invitation that was already accepted or revoked. Create a new invitation. |
| 409 | `email_taken` | Changing your email (`POST /v1/auth/email`), or a user's email in Server admin › Users (`PATCH /v1/instance/users/:id`), to one another account uses. |
| 422 | `invalid_name` | A name in parts the server refuses (`PATCH /v1/auth/me`, `PATCH /v1/instance/users/:id`): an unknown or too long part, nothing to show, a display choice the parts do not make (`details.allowed`), or `name` alone while the account has parts. `details.field` names the part ([Names](../accounts.md#names)). |
| 400 | `no_password` | A password check on an account without one. Confirm with a code, a confirmation link or a recent sign-in instead ([step-up](../accounts.md#step-up-confirmation)). |
| 403 | `use_account_email` | An instance admin changing their own address in Server admin › Users (`PATCH /v1/instance/users/:id`). Use Account › Profile (`POST /v1/auth/email`), confirmed by a link to the new address. |
| 403 | `use_account_password` | An instance admin asking for a reset link for themselves (`POST /v1/instance/users/:id/reset-link`). Change the password in Account › Security, or sign out and use Forgot password. |
| 409 | `wizard_not_started` | `PATCH /v1/instance/setup` with `steps` or `completed` on a server whose first-run wizard was never started. Only setup starts the wizard; the Getting started checklist needs none. |
| 403 | `step_up_people_only` | A token, an agent or an MCP call on a change that needs a person's [step-up confirmation](../accounts.md#step-up-confirmation). Make the change in the Studio. |
| 400 | `step_up_link_invalid` | A confirmation link that is unknown, used or expired. Ask for a new one in the dialog. |
| 403 | `step_up_other_session` | A confirmation link opened in another browser or session than the one that asked. Open it there, or ask again. |
| 503 | `step_up_link_unavailable` | Asking for a confirmation link while the server cannot send email. Confirm with the password or a code. |
| 409 | `step_up_remember_off` | "Don't ask again" while an instance admin turned it off (`stepUpMinutes: 0`, [session settings](../accounts.md#sessions)). Confirm each change. |
| 409 | `step_up_remember_unavailable` | "Don't ask again" for an account with neither a password nor two-factor authentication: only those start one. Confirm each change with a link. |
| 403 | `password_sign_in_disabled` | Password sign-in, a password reset or setting a password while password sign-in is off on the server. |
| 403 | `magic_link_disabled` | Asking for or using a sign-in link while the magic link is off on the server. Sign in with the password; an instance admin turns sign-in links on in Server admin › Sign-in methods. |
| 400 | `magic_link_invalid` | A sign-in link that is unknown, used, expired or no longer matches its account. Ask for a new link. |
| 403 | `magic_link_other_browser` | A sign-in link opened in another browser than the one that asked for it. Open it there, or ask for a new link in this browser. |
| 503 | `magic_link_unavailable` | Asking for a sign-in link while the server cannot send email. Sign in with the password, or see the recovery hint. |
| 409 | `sign_in_lockout` | A change of the sign-in methods (or of the email transport) that could lock everyone out. `details.checks` lists what is missing. The way back on the server: `separe-server instance on password`. |
| 403 | `address_not_allowed` | A person's session, a sign-in, or (when the limit covers them) a token or an agent from outside the [allowed addresses](../accounts.md#allowed-addresses). `details.address` is the address you came from. Connect from an allowed network, or ask an instance admin to add it. The session stays valid. |
| 400 | `invalid_allowed_address` | An entry that is not an address or a range, too wide, on the list twice, or with a note that is too long. `details.problems` names each entry and its fix. |
| 409 | `allowed_addresses_empty` | Turning the allowed addresses on with an empty list, which would let nobody in. Add an address first. |
| 409 | `allowed_addresses_changed` | The list changed since you read it (`details.revision`). Load it again, then make the change once more. |
| 409 | `address_self_lockout` | A change of the allowed addresses that would leave out your own address (`details.address`, `details.suggestion`). Keep it on the list. |
| 409 | `client_address_unknown` | Turning the allowed addresses on while Separe sees only a proxy's address. Name the proxy in `SEPARE_TRUSTED_PROXIES` and restart ([Behind a proxy](../../../self-hosting/security.md#behind-a-proxy)). |
| 409 | `role_exists` | Creating or renaming a custom role to a name the project (or, for an organization role, the organization) already uses. |
| 409 | `role_in_use` | Deleting an organization role that is still assigned (`details.projects` with their `members`, `details.invitations`). Pass `?reassign=<role>` to move them first. |
| 409 | `last_owner` | A member change (one member or several) that would leave a project without an owner. Leave one owner out of the change, or make someone else owner first. |
| 409 | `already_owner` | Adding a project's owner as a member (`POST …/members` with their address). Nothing changes; an owner changes an owner's role with `PATCH …/members/:userId`. |
| 409 | `instance_admin_not_member` | Adding the instance admin, who reaches every project without a membership, as a new member. Nothing changes, and no seat of the organization is used. Only an account the organization already knows gets this answer; any other address gets an invitation. |
| 404 | `not_member` | A bulk member change names someone who is not a member of the project and cannot be added there (outside its organization), or a removal of a non-member. Named by user id only. Invite them instead. |
| 400 | `hand_over_target` | A hand-over to one of the people who leave (`details.reason: "same_person"`), or to somebody who is not an active member of the project (`"not_member"`). Pick one of `candidates` in `GET …/hand-over` ([Hand over](../projects.md#hand-over)). |
| – | `hand_over_not_allowed` | In `kept` of a hand-over, not an HTTP error: the person who takes over, or the one who hands over, may not publish the document. Pick somebody who may. Otherwise it waits in the Inbox when its time comes. |
| 400 | `too_many_members` | A bulk member change with more than 500 user ids (`details.max`). Split the list. |
| 400 | `too_many_addresses` | A bulk invitation with more than 100 addresses (`details.max`). Split the list. |
| 409 | `sole_owner` | Deleting a user who is the only owner of projects (`details.projects`). |
| 400 | `not_started` | `POST /v1/auth/2fa/enable` without `POST /v1/auth/2fa/setup` first. Start the setup, scan the QR code, then enable with a code. |
| 409 | `already_enabled` | Starting or enabling two-factor authentication when it is already on. Disable it first to re-enrol a device. |
| 409 | `not_enabled` | Disabling 2FA, regenerating recovery codes, or an admin resetting 2FA (`DELETE /v1/instance/users/:id/2fa`) while it is off. Nothing to do. |
| 400, 401, 403 | `invalid_code` | A wrong or reused TOTP or recovery code (`401` at sign-in, `400` in account settings, `403` when confirming a sensitive action). |
| 401 | `invalid_challenge` | The second login step (`POST /v1/auth/login/2fa`) after the 5-minute challenge expired. Sign in with the password again. |
| 400 | `invalid_two_factor_policy` | A two-factor policy change (`PATCH …/two-factor`) with a bad shape: `required` not a boolean, an empty or unknown role list, `graceDays` outside 0 to 90 (`details.allowed` for the roles). |
| 403 | `two_factor_setup_required` | A policy requires two-factor authentication and its deadline has passed: the session may only set it up, confirm it's you and sign out (`details.deadline`, `details.sources`). Set it up in Account › Security (`POST /v1/auth/2fa/setup`, then `/enable`). |
| 403 | `two_factor_required` | Creating a personal agent token or connecting an app while a policy requires two-factor authentication and it is off. Turn it on first; existing tokens keep working. |
| 409 | `two_factor_not_pending` | Remind me tomorrow (`POST /v1/auth/two-factor/remind-later`) outside the grace period: no policy asks you, 2FA is on, or the deadline passed. |

- **`account_disabled`**: An instance admin re-enables it (`PATCH /v1/instance/users/:id` with `status: "active"`).
- **`password_sign_in_disabled`**: Sign in with an email link; an instance admin turns password sign-in on again in Server admin › Sign-in methods.
- **`role_exists`**: A project role cannot take the name of one of its organization's roles either. Pick another name or edit the existing role.
- **`sole_owner`**: Make someone else owner first, or pass `?force=true` (instance admins keep access). Removing such a person from an organization (`DELETE /v1/organizations/:oid/members/:userId`) has no `force`.
- **`email_taken`**: Use another address, or ask an admin to merge or delete the other account.
- **`invalid_code`**: check the device clock. Each recovery code works once. Repeated failures are rate limited (`429 rate_limited`).

## Single sign-on error codes

Guide: [Single sign-on](../../../guides/single-sign-on.md). A sign-in that the provider or Separe refuses is no API error: the browser returns to the sign-in page with a reason and a reference.

| Status | Code | When it happens · what to do |
|---|---|---|
| 403 | `sso_required` | The organization opens only after a sign-in at its own provider, or the last one of the person is too long ago for their agent token or connected app. In the browser, go to `details.start`. An agent asks its person to sign in there. |
| 403 | `sso_session_limited` | A session that came from an organization's provider asks for something outside that organization. Sign out and sign in with your own password or a link by email. Also the assistant outside projects, in a session that does not open every organization of the person: ask it in a project. |
| 403 | `sso_second_factor_required` | Server admin in a session without your own second factor. Sign out, then sign in with your password and your code. |
| 409 | `sso_not_ready` | Turning it on, requiring it or testing it while something is missing. `details.missing` lists `provider`, `domain`, `test`, `enabled` or `emergency`. |
| 404 | `sso_not_set_up` | The organization has no single sign-on. Start with the provider. |
| 422 | `invalid_sso_settings` | A value the server refuses. `details.field` names it, `details.reason` says why a provider's settings cannot be used. |
| 502 | `sso_provider_unavailable` | The provider did not answer when a test started. Check the issuer address, and that the server can reach it. |
| 422 | `sso_domain_not_verified` | The TXT record of the domain is missing or has another value. Wait for the DNS, then check again. |
| 409 | `sso_domain_taken` | The domain is verified for another organization of the server. |
| 409 | `sso_last_emergency` | The change would leave nobody who can sign in without single sign-on while it is required. Choose another emergency administrator first, or stop requiring it. |
| 400 | `sso_link_invalid` | The confirmation was used, is too old (10 minutes for connecting an account, 15 for a link by email), or belongs to another browser. Also when the account came into use meanwhile. Start again. |
| 403 | `sso_link_other_account` | Connecting an account while signed in as somebody else, or with single sign-on itself. Sign in to that account the old way. |
| 403 | `sso_not_allowed` | Confirming the connection while the person may not join the organization. An administrator invites them. |
| 409 | `sso_only_way_in` | Disconnecting the provider while the account has no other way to sign in. Set a password first. |

## Organization error codes

Errors of the [organization routes](../organizations.md#organizations), of project creation and transfer, and of organization-scoped credentials. See [Organizations](../../../guides/organizations.md#errors).

| Status | Code | When it happens · what to do |
|---|---|---|
| 404 | `organization_not_found` | The organization does not exist, or the caller cannot see it (the same answer for both, so ids cannot be probed). |
| 400 | `organization_required` | `POST /v1/projects` or MCP `create_project` without `organizationId` while you can create projects in several organizations (`details.organizations`). |
| 403 | `personal_agent_access_disabled` | A personal agent token or OAuth connection acting in an organization that turned off personal agent access (`details.organizationId`). |
| 403 | `limited_to_projects` | An agent connection limited to some projects of the organization called an organization route that covers the whole organization (tokens, connections, email, settings, invitations, organization-wide changes). |
| 403 | `agent_access_revoked` | An administrator of the project's organization revoked this agent connection there (`details.organizationId`). It keeps working in the person's other organizations; connect again. |
| 409 | `already_revoked` | `DELETE /v1/organizations/:oid/agent-connections/:id` for a connection already revoked there. |
| 423 | `organization_suspended` | HTTP and MCP: a write in a suspended organization or one of its projects (`details.organizationId`). In the email log: [Email](operations.md#email-error-codes). |
| 409, 429 | `quota_exceeded` | An organization quota is used up, or the request would pass it (`details: { quota, limit, usage, adding? }`). |
| 409 | `last_administrator` | Demoting or removing the last administrator of an organization. Make someone else administrator first. |
| 403 | `transfer_not_allowed` | `POST /v1/projects/:projectId/transfer` without the administrator role in the project's organization, or without the administrator or developer role in the target. |
| 409 | `profile_slug_taken` | Making a profile public, or changing its slug, to a slug another profile of the project uses (`details.slug`, and `details.suggestion`, a free one). Choose another slug. |
| 409 | `slug_taken` | Creating an organization, or changing its slug, to a slug another organization uses. `details.suggestion` is a free one. Pick another slug. |
| 409 | `organization_has_deleted_projects` | `DELETE /v1/organizations/:oid` while deleted projects of it can still be restored (`details.projects`). Restore and transfer them, or delete them for good. |
| 409 | `organization_not_empty` | `DELETE /v1/organizations/:oid` while the organization has projects (`details.projects`). Transfer or delete them first. |

- **`organization_required`**: Also a call the agent policy holds outside projects that names no organization while the credential sees several: it cannot tell where the call should wait. Pass `organizationId`.
- **`personal_agent_access_disabled`**: Use a project or organization token there, or ask its administrators.
- **`limited_to_projects`**: `details: { organizationId, projects }`. Organization reads answer with the data of its projects instead. Connect without a project limit for the organization, or use an organization token.
- **`organization_not_found`**: `GET /v1/organizations` (MCP `list_organizations`) lists yours.
- **`organization_suspended`**: also an AI call of a project on the suspended organization's AI connection. Reads and the delivery API keep working, and so do [requests that take access away](../../permissions.md#suspension). The superadmin lifts the suspension with `PATCH /v1/organizations/:oid { "suspended": false }`.
- **`quota_exceeded`**: free something up, or ask the superadmin for a higher quota.
  - `409` for `projects`, `members` and `storageBytes`: creating a project, adding or inviting a member, a transfer, an upload, or a form submission with files. Anonymous form visitors get only `details: { quota }`.
  - `429` for `apiRequestsPerMonth`: project routes and MCP project tools, until the month ends.

## See as another user error codes

[See as another user](../accounts.md#see-as-another-user) explains the mode.

- **`403 see_as_people_only`**: a token, an OAuth grant or an agent called `POST /v1/see-as`. A person starts it in the Studio.
- **`403 see_as_higher_role`**: the user holds a higher role than the caller may grant (an owner for a project admin, a project owner for an organization administrator, an instance admin for anyone else). Ask an instance admin.
- **`409 see_as_active`**: `POST /v1/see-as` from a session that is already in the mode. Exit first (`DELETE /v1/see-as`).
- **`409 see_as_not_active`**: `PATCH /v1/see-as` from a session that is not in the mode.
- **`403 see_as_read_only`**: a write while the mode is read-only. Allow changes (`PATCH /v1/see-as` with `allowChanges: true`), or exit and make the change as yourself.
- **`403 see_as_account_protected`**: the user's account, sessions, sign-ins, agent tokens or OAuth approvals, a new API token, or a password confirmation, requested in the mode. Exit first.
- **`403 see_as_expired`**: the time limit passed, or the admin may no longer see as this user (`details.reason`). The mode has ended: reload, the session is the admin again.

## Session error codes

[Sessions](../accounts.md#sessions) explains the rules.

| Status | Code | When it happens · what to do |
|---|---|---|
| 401 | `session_expired` | The session cookie ran out: `details.reason` is `idle` (no activity for `details.idleTimeoutMinutes`) or `max` (`details.maxDays` after sign-in). Sign in again. |
| 401 | `session_revoked` | The session was signed out: in another tab or device, by "Sign out everywhere", a password change, 2FA enrolment or an administrator, or the user is disabled. |
| 400 | `not_a_session` | `GET` or `POST /v1/auth/session` with an API token, OAuth grant or agent token. These do not time out with inactivity; `GET /v1/auth/me` describes them. |
| 422 | `invalid_session_settings` | `PATCH /v1/instance/sessions` with a value out of range, or a timeout longer than `maxDays`. `details` lists each field. |
| 422 | `invalid_retention` | `PATCH /v1/projects/:projectId/retention` with days outside the log's range. `details: { key, min, max, value }`. |
| 409 | `retention_unavailable` | `PATCH /v1/projects/:projectId/retention` names a log this project does not have (its module is off). `GET` the list first. |

- **`session_revoked`**: Sign in again. Also a request that creates a credential (an agent token, an OAuth approval, a project, organization or instance token, a calendar feed) when the session ended while it ran; nothing was created.
