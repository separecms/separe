---
updated: 2026-12-24
---

# HTTP API: accounts and users

Sign-in, sessions, two-factor authentication, your account, the users of the server and seeing the Studio as another user.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Auth and sessions](#auth-and-sessions)
- [Users](#users)
- [See as another user](#see-as-another-user)

Agents and tokens get `403 studio_only` on every write under `/v1/auth/` except `PATCH /v1/auth/notifications` and `DELETE /v1/auth/ai/instructions/:id`, on every write under `/v1/instance/users`, and on `/v1/see-as`. A user's sign-ins and sessions refuse their reads too ([Agent boundaries](../permissions.md#agent-boundaries)).

## Auth and sessions

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/v1/auth/status` | A | What the sign-in page needs (below). |
| POST | `/v1/auth/setup/check` | setup token | Check the setup token alone ([Setup](#setup)). |
| POST | `/v1/auth/setup` | setup token | Create the first instance admin ([Setup](#setup)). |
| POST | `/v1/auth/login` | A | Start a session ([Login](#login)). |
| POST | `/v1/auth/login/2fa` | pending login | Second step of a login with two-factor authentication. |
| POST | `/v1/auth/logout` | S | End the session. |
| GET | `/v1/auth/session` | S | The session: when it ends and why ([Sessions](#sessions)). |
| POST | `/v1/auth/session` | S | Count as activity now ("Stay signed in") → the session. |
| GET | `/v1/auth/me` | S, T, O | The current user or token ([Me](#me)). |
| PATCH | `/v1/auth/me` | S | Change your name or password ([Me](#me)). |
| POST | `/v1/auth/accept-invite` | ticket | [Accept an invitation](#accept-an-invitation). |
| POST | `/v1/auth/accept-invite/check` | ticket | What the invitation offers, without accepting it. |
| POST | `/v1/auth/forgot-password`, `/v1/auth/reset-password` | A / ticket | Request a reset link by email; set a new password from it ([Account recovery](ai.md#account-recovery)). |
| POST | `/v1/auth/magic-link` | A | Ask for a sign-in link by email ([Sign-in links](#sign-in-links)). |
| POST | `/v1/auth/magic-link/verify` | link + browser | Use a sign-in link: a session, or the two-factor step. |
| POST | `/v1/auth/sso/lookup` | A | Does the domain of an address have [single sign-on](#single-sign-on)? |
| GET | `/v1/auth/sso/start`, `/v1/auth/sso/callback/:oid` | A | The way to the provider and back, for browsers. |
| POST | `/v1/auth/sso/confirm` | link + browser | Use the link that proves the address of a first sign-in. |
| POST | `/v1/auth/sso/link/check`, `/v1/auth/sso/link` | S | Connect an existing account to the provider. |
| GET | `/v1/auth/sso/account` | S | The providers that sign you in. |
| DELETE | `/v1/auth/sso/account/:id` | S | Disconnect one. |
| GET | `/v1/instance/sso` | instance admin | The [single sign-on](#single-sign-on) of every organization. |
| PATCH | `/v1/instance/sso/:id` | instance admin | Its reach, or turn it off. |
| POST | `/v1/instance/sso/:id/domains/:did/confirm` | instance admin | Confirm a domain without DNS. |
| GET, PATCH | `/v1/instance/sign-in-methods` | instance admin | The [sign-in methods](#sign-in-methods) of the server. |
| GET, PATCH | `/v1/instance/allowed-addresses` | instance admin | The [allowed addresses](#allowed-addresses) of the server. |
| POST | `/v1/instance/allowed-addresses/test` | instance admin | Would one address get in? |

- **GET `/v1/auth/status`**:

  ```text
  { needsSetup, email: { transport, delivers }, sessions: { idleMinutes, rememberDays },
    signIn: { password, magicLink, recovery? }, setup? }
  ```

  - `needsSetup`: `true` until the first user exists. Meanwhile `setup` says where the setup token is, and the token itself is never returned:
    - `tokenSource`: `"file"` (`SEPARE_SETUP_TOKEN` in the `.env` file the server loaded), `"env"` (set in the environment) or `"log"` (generated and printed at this start).
    - `runsIn`: `"docker"`, `"systemd"` or `"other"`: where the server's output is read.
    - `hint`: one sentence for people, commands in backticks. A `403 invalid_setup_token` answer carries the same `hint`.
  - `signIn.password`: email and password sign-in is on.
  - `signIn.magicLink`: a sign-in link can be asked for (the method is on and the server can send email).
  - `signIn.recovery`: `{ message, hint, command }`, only while password sign-in is off and email does not work. `command` is what an administrator runs on the server.
- **POST `/v1/auth/reset-password`** answers `{ ok, agentAccessRevoked }`.
- **While password sign-in is off**, these answer `403 password_sign_in_disabled`, the same for every address. Stored passwords are kept.
  - `POST /v1/auth/login`, `POST /v1/auth/forgot-password`, `POST /v1/auth/reset-password` and `POST /v1/instance/users/:id/reset-link`.
  - Setting a password: `PATCH /v1/auth/me`, `POST /v1/instance/users`, `PATCH /v1/instance/users/:id`.
  - `POST /v1/auth/reset-password/check` answers `{ valid: false, reason: "password_sign_in_disabled" }`.

### Setup

Only while the instance has no users.

```bash
curl -X POST "$SEPARE/v1/auth/setup" \
  -H 'Content-Type: application/json' \
  -d '{
    "setupToken": "<from the log>",
    "email": "you@example.com",
    "password": "at-least-10-chars",
    "name": "You",
    "projectName": "My site"
  }'
```

The body is `{ setupToken, email, password, name?, projectName?, dataset?, wizard?, remember? }`. The answer is `201 { user, csrfToken, project? }`.

- `projectName` creates a first, empty project. `dataset` names its first dataset (default `production`), as [`POST /v1/projects`](projects.md#projects). Both are validated before the account is created.
- `wizard: true` (the Studio sends it) opens the [first-run wizard](operations.md#site-address). `GET /v1/auth/me` then returns `setupWizard: true` to instance admins until it is finished.
- Errors: `403 invalid_setup_token`, `409 already_setup`, `400` for a password under 10 characters, and `400 invalid_dataset`.
- **POST `/v1/auth/setup/check`**: `{ setupToken }` → `{ ok: true }`. It has the same rate limit, and answers `403 invalid_setup_token` or `409 already_setup`.

### Login

Request:

```bash
curl -c cookies.txt -X POST "$SEPARE/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{
    "email": "demo@example.com",
    "password": "demo",
    "remember": true
  }'
```

Response:

```json
{
  "user": {
    "id": "usr_c08r4xkbqk2bsstkndgz",
    "email": "demo@example.com",
    "name": "Demo Admin",
    "isInstanceAdmin": true,
    "status": "active",
    "createdAt": "…",
    "lastLoginAt": null
  },
  "csrfToken": "clQjtMbcu8ESEXMf_Jt9-YOR"
}
```

- `remember` is optional ([Sessions](#sessions)).
- **With two-factor authentication** the answer is `{ twoFactorRequired: true, challenge, methods }`.
  - Finish with `POST /v1/auth/login/2fa` and `{ challenge, code }` or `{ challenge, recoveryCode }` within 5 minutes (`401 invalid_challenge` afterwards).
  - It answers `{ user, csrfToken, recoveryCodesLeft? }`.
- Errors: `401 invalid_credentials`; `429 rate_limited` after 10 failures within 15 minutes for the same client and email, or 30 for the same email.

**The network limit.** One network (an IPv4 address or an IPv6 /64) may fail 50 sign-ins in 15 minutes and 200 a day, across every account.

- Wrong passwords, wrong second-factor codes (`POST /v1/auth/login/2fa`) and wrong step-up passwords count.
- Past the limit, sign-ins from that network get `429 rate_limited` with `details.scope: "network"` and `Retry-After`, before the password is checked.
- Not refused: a browser that signed in to that account on this server before (the cookie `separe_device`, path `/v1`, 180 days, set on every sign-in). Its failures still count.
- A client that changes its IPv6 /64 for every attempt is not slowed by this limit. The per-account limits still apply.

### Me

`GET /v1/auth/me` answers by credential:

- **A session**:

  ```text
  { user, csrfToken, projects: [{ ...project, role, organization, customRole? }],
    organizations: [{ id, name, slug, role, member, suspended }],
    singleOrganization, twoFactor, twoFactorPolicy?, session, seeAs?, setupWizard? }
  ```

  - `organizations`: the [organizations](organizations.md#organizations) you belong to, with your organization role (`null` when you belong only through project memberships). An instance admin gets every organization with `role: "administrator"`, and `member` says whether they are a real member.
  - `singleOrganization`: the server has exactly one organization ([single-organization mode](../../guides/organizations.md#one-organization)).
  - `session`: the session as [`GET /v1/auth/session`](#sessions) shows it.
  - `twoFactorPolicy`: present while a [two-factor policy](#two-factor-policies) covers you. Past its deadline the answer has empty `projects` and `organizations`: only the setup is open.
- **A project token**: `{ token: { id, label, projectId, permissions, datasets } }`.
- **An organization token**:

  ```text
  { organizationToken: { id, label, role, organizationId },
    organizations: [{ id, name, slug, role, suspended }] }
  ```

- **An instance token**:

  ```text
  { instanceToken: { id, label, scope, prefix, expiresAt, organizations, types, allowedIps } }
  ```

`PATCH /v1/auth/me` takes `{ name?, names?, password?, revokeAgentAccess? }` and answers `{ user }`.

- `names` sets the name in parts; `name` is then derived from them ([Names](#names)).

- A new password needs a [step-up confirmation](#step-up-confirmation): `currentPassword`, `code`, or a confirmed session.
- It revokes your agent credentials unless `revokeAgentAccess: false` ([Account recovery](ai.md#account-recovery)). The answer then has `agentAccessRevoked`.

### Names

An account's name can be given in parts ([Names](../../guides/profiles.md#names)). `PATCH /v1/auth/me` (yourself) and `PATCH /v1/instance/users/:id` (instance admins) take `names`:

```json
{ "names": { "firstName": "Ada", "middleName": null, "lastName": "Lovelace", "nickname": "Countess", "display": "firstLast" } }
```

- **The parts:** `firstName`, `middleName`, `lastName` and `nickname`. Each is a string of at most 100 characters, or `null` to clear it. A part you leave out keeps its stored value.
- **`display`:** which combination is the account's `name`: `firstLast`, `lastFirst`, `firstMiddleLast`, `lastFirstMiddle`, `first`, `last` or `nickname`. Left out, the stored choice stays while the parts still make it; otherwise the first combination that works.
- **The answer:** `user.name` is the chosen combination and `user.names` the stored parts with `display`. An account without parts has no `names`.
- **`names: null`** drops the parts. Send `name` with it to set the single name.
- **`name` alone** while the account has parts is `422 invalid_name`: change the parts, or send `names: null` with it.

A refused change is `422 invalid_name` with `details.field` (the part, `display` or `name`) and a hint. A wrong `display` also has `details.allowed`: the combinations the parts make, as `[{ display, name }]`.

The member route (`GET /v1/projects/:pid/members/:uid`) returns `names` too (`null` without parts), and the member list returns it per member with the account ([Members](projects.md#members)).

```bash
curl -X PATCH "$SEPARE/v1/auth/me" -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d '{"names":{"firstName":"Ada","lastName":"Lovelace","nickname":"Countess","display":"nickname"}}'
```

### Accept an invitation

`POST /v1/auth/accept-invite` takes `{ ticket, password, name?, remember? }`. It sets a password (new accounts) and starts a session. The answer is `{ user, csrfToken, projectId, organizationId }`, and the cookie is set.

- `organizationId` is set for an [organization invitation](organizations.md#organizations).
- Invitation links look like `/admin/accept#ticket=…`. They expire after 7 days and work once. Otherwise: `400 invalid_ticket`.
- Reset links (`/admin/reset#ticket=…`) are only accepted by `/v1/auth/reset-password`.
- **POST `/v1/auth/accept-invite/check`**: `{ ticket }` → `{ invitation }`, with `organization: { id, name }` for an organization invitation. `invitation.brand` is the project's [brand](projects.md#brand) after the fallback (for an organization invitation, the organization's), or `null`: the invitation page shows its logo. `404 invalid_ticket`.

**Tickets.** Every link the server emails carries its ticket in the URL fragment (`#ticket=`): invitation, reset, email-change, sign-in and step-up links.

- The API takes the ticket in the request body only.
- The checks `POST /v1/auth/accept-invite/check` and `POST /v1/auth/reset-password/check` change nothing. They share a rate limit (30 per 15 minutes per network) and refuse another origin (`403 cross_origin`), like the other sign-in `POST`s.

### Sign-in links

The magic link sign-in method. Guide: [Sign-in methods](../../guides/sign-in-methods.md). Both routes:

- are for people only: an API token, an agent credential or an MCP call gets `403 people_only` (or `401` for a token);
- refuse cross-origin requests (`403 cross_origin`);
- answer `404 module_disabled` while the module is off.

**POST `/v1/auth/magic-link`**: `{ email, remember? }` → `{ ok: true, expiresInMinutes: 15, message }`, the same answer whether an account exists or not.

- It sets the cookie `separe_signin` (HttpOnly, `SameSite=Strict`, path `/v1/auth/magic-link`, 15 minutes): the nonce that binds the link to this browser. Several requests in one browser share it.
- An active account gets an email with a link to `/admin/sign-in/link#ticket=…`.
- Request limits, counted for every address with or without an account (`ann+tag@x.test` counts as `ann@x.test`). Past one: `429 rate_limited` with `Retry-After`.
  - Per address and network: 5 requests in 15 minutes, 20 a day.
  - Per network (an IPv4 address, an IPv6 /64): 20 in 15 minutes, 100 a day.
- Email limit: per address, at most 10 emails an hour and 30 a day. Past that the answer is the same `200` and nothing is sent, unless the browser signed in to that account on this server before (the cookie `separe_device`).
- Errors: `400 bad_request` for an address that is not one; `503 magic_link_unavailable` when the server cannot send email (its hint says how to sign in instead).
- Recorded as `auth.magic_link_sent` (accounts only).

**POST `/v1/auth/magic-link/verify`**: `{ ticket, remember? }`, with the `separe_signin` cookie.

- The answer is `{ user, csrfToken }`, like a password sign-in. With two-factor authentication it is `{ twoFactorRequired: true, challenge, methods }`: finish with `POST /v1/auth/login/2fa`.
- "Remember me" is the choice made when the link was asked for. `remember: false` here turns it off; `true` cannot turn it on.
- The link works once, for 15 minutes. Using it ends every other open link of the account and marks the address verified (`emailVerifiedAt` of the user).
- `400 magic_link_invalid`: an unknown, changed, used or expired link, a disabled account, or an account whose address is no longer exactly the one the link went to.
- `403 magic_link_other_browser`: the link was asked for in another browser. It is not used up and still works there.
- Recorded as `auth.login` with `method: "magic_link"` (`magic_link+totp`, `magic_link+recovery_code` after the second step) in the [activity log](activity-and-analytics.md#activity).

### Step-up confirmation

"Confirm it's you": one confirmation for every sensitive change made in the Studio. Guide: [Security › Step-up confirmation](../../self-hosting/security.md#step-up-confirmation).

| Method | Path | Description |
|---|---|---|
| GET | `/v1/auth/step-up` | The state of this session. |
| POST | `/v1/auth/step-up/remember` | "Don't ask again": start a remembered confirmation. |
| DELETE | `/v1/auth/step-up/remember` | "Ask me again": end it. |
| POST | `/v1/auth/step-up/link` | Email a confirmation link. |
| POST | `/v1/auth/step-up/verify` | Use a confirmation link. |

- **Which changes ask:**
  - a server backup restore, the download of an archive with the secret key;
  - backup settings `encrypt`, `encryption` and `includeSecretKey`, creating or changing a server backup target, and a manual run whose archive carries the secret key to an enabled target;
  - two-factor setup (a person without a password confirms it with a link, not a recent sign-in), turning two-factor authentication off and new recovery codes (those two take a code only);
  - an email change, setting or changing a password;
  - anyone's address, password, reset link and two-factor reset, in Server admin › Users;
  - a new instance admin (an account, an invitation or a new link of one, a promotion) and re-enabling a disabled instance admin;
  - a new [instance token](projects.md#instance-tokens), and an instance-wide agent credential: a personal agent token with the instance scope (created, or changed to a later expiry or other permissions, datasets, types or policy) and an OAuth approval that gives an instance admin's app every project (`"*"`);
  - a [credential that can administer](ai.md#credentials-that-can-administer) (created, or given more);
  - a role that administers: owner or admin in a project, administrator of an organization (added, changed, invited or in bulk), and the administrator of a new organization (`POST /v1/organizations` with `administratorEmail`). The superadmin confirms it too ([Roles that administer](ai.md#credentials-that-can-administer));
  - the server's email transport (`PATCH` and `DELETE /v1/instance/email`): the password or a code only, never a link (an account with neither: a recent sign-in);
  - the site address and the base domain, and turning password sign-in off;
  - a longer "Don't ask again" (`stepUpMinutes` raised in [session settings](#sessions)).
- **What confirms it**, sent with the change, or held by the session:
  - `currentPassword`, for an account with a password and without two-factor authentication. While password sign-in is off, a stored password does not confirm.
  - `code` (an authenticator code) or `recoveryCode`, for an account with two-factor authentication. A code that is not six digits works in `code` too.
  - A confirmation link: the session is confirmed for 5 minutes, in the browser that holds the link's nonce cookie (`separe_stepup`, path `/`).
  - A sign-in of the last 10 minutes, for an account with neither a usable password nor two-factor authentication. Not for an instance admin who signed in with [single sign-on](#single-sign-on): they confirm with a link.
  - A remembered confirmation ("Don't ask again"): the session is confirmed until `stepUpMinutes` after a password or code confirmation, except for the changes that always ask.
- **Always ask** (a remembered confirmation does not count):
  - your own password, two-factor setup and your own address;
  - the sign-in methods;
  - another account's address, password, reset link and two-factor reset;
  - a new instance admin, an instance token, an instance-wide agent token or OAuth approval;
  - the restore, the download of an archive with the secret key, the backup settings and targets that send the secret key;
  - a longer `stepUpMinutes`.
- **Errors:**
  - `403 reauth_required` with `details: { password, code, link, twoFactor, always }`: what this person can use, and `always: true` for a change that always asks.
  - `403 invalid_credentials`, `403 invalid_code`. A password or code that is sent is always checked, also in a confirmed session.
  - Wrong codes count against their own allowance (5 in 15 minutes), never the sign-in one.
- **People only:** API tokens, agents and MCP calls get `403 step_up_people_only`, and a session that sees as another user `403 see_as_account_protected`. The site address takes an agent's change without a confirmation (with `confirm: true` over MCP). The sign-in methods are Studio only (`403 studio_only`).
- **GET `/v1/auth/step-up`**:

  ```text
  { confirmed, until, recent, methods: { password, code, link }, remembered, remember, recovery }
  ```

  - `remembered`: the end of this session's remembered confirmation, or `null`.
  - `remember`: `{ minutes }` when the dialog may offer "Don't ask again", or `null` (turned off, nothing to start it with, or a change that always asks).
  - `recovery`: the commands to run on the server when nothing in the Studio can confirm for this account, otherwise `null`. That is an instance admin of [single sign-on](#single-sign-on) without a password and two-factor authentication, on a server that cannot send email.
  - `?always=1` answers for a change that always asks; `?noLink=1` and `?noRecent=1` for changes that take no link or no recent sign-in.
- **POST `/v1/auth/step-up/remember`**: `{ currentPassword? | code? | recoveryCode? }` → the state. It checks the password or code like a change does, then remembers it for this session until `stepUpMinutes` from now.
  - Only a password or a code starts one: never a link, a recent sign-in or a running window.
  - `409 step_up_remember_off` when the server turned it off. `409 step_up_remember_unavailable` for an account with neither a password nor two-factor authentication.
  - Recorded as `auth.step_up_remembered`.
- **DELETE `/v1/auth/step-up/remember`** → the state. Recorded as `auth.step_up_remember_ended`.
- **A remembered confirmation ends** with the session (sign-out, expiry, revocation, the account disabled), and on:
  - a password change or reset;
  - a two-factor change (on, off, new recovery codes, an administrator's reset);
  - **Sign out everywhere** and **Ask me again**;
  - an administrator changing the account's address;
  - an instance admin turning it off (`stepUpMinutes: 0`) or shortening it.
- **POST `/v1/auth/step-up/link`**: `{ action? }` → `{ ok, expiresInMinutes: 10, message }`. It emails a single-use link (`/admin/step-up#ticket=…`) to the person's address, bound to this browser (the cookie `separe_stepup`) and this session.
  - `action` names the change in the email: `restore`, `download`, `two-factor`, `email`, `password`, `site-address`, `sign-in-methods`, `allowed-addresses`, `backups`, `server-email`, `database`, `instance-admin`, `instance-token` or `agent-access`.
  - `503 step_up_link_unavailable` without an email transport that sends (the dev inbox works on a development server). The magic link sign-in method is not needed.
  - Also unavailable for 24 hours after the server's email transport changed (`details.reason: "transport_changed"`). The first setting of the transport is not a change.
  - Limits: 3 links per session in 10 minutes and 10 per person a day (`429 rate_limited`).
  - Recorded as `auth.step_up_link_sent`.
- **POST `/v1/auth/step-up/verify`**: `{ ticket }` → the state, now confirmed for 5 minutes. Recorded as `auth.step_up`.
  - `400 step_up_link_invalid`: unknown, used or expired.
  - `403 step_up_other_session`: another browser or session.

### Sign-in methods

Server admin › Sign-in methods. Instance admins. Agents read them (MCP `get_settings` with `scope: "instance"`, `section: "signin"`); the `PATCH` is Studio only for agents and tokens (`403 studio_only`). Guide: [Sign-in methods](../../guides/sign-in-methods.md).

- **GET `/v1/instance/sign-in-methods`** → `{ methods, email, passwordOff, updatedAt }`:
  - `methods`: `[{ id, title, description, kind, enabled, configured, usable, problem, settings }]` for `password` and `magic_link`. `problem` is `{ code, message, hint }` when a method cannot be used (no email transport);
  - `email`: `{ transport, delivers, problem, failing, lastAttemptAt }`;
  - `passwordOff`: `{ checks: [{ id, ok, title, hint }], recovery }`: what turning password sign-in off needs, for the caller. The checks are `magic_link`, `transport` (a transport that delivers: SMTP or a provider, not the dev inbox or the server log), `test_email` (a test email sent through it after the last change to Server admin › Email) and `verified_address` (the caller signed in once with a link).
- **PATCH `/v1/instance/sign-in-methods`**: `{ methods: { password?: boolean, magic_link?: boolean }, dryRun? }` → the view plus `changed`.
  - `409 sign_in_lockout` when the change could lock people out: both off, password off with a check missing (`details.checks`), or the magic link off while password sign-in is off.
  - `dryRun: true` runs the same checks and saves nothing.
  - This is the one switch of `magic_link`. A module switch that names it answers `400 not_a_module` with a hint here.
  - A person confirms turning password sign-in off with a [step-up confirmation](#step-up-confirmation) (after the checks pass); an agent's change needs none.
  - While password sign-in is off, `PATCH /v1/instance/email` to the dev inbox or the server log, any save without `verify: true`, and `DELETE /v1/instance/email`, answer `409 sign_in_lockout` too.
  - The `test_email` check counts only a test of the saved instance transport (`POST /v1/instance/email/test`, or a saved `PATCH /v1/instance/email` with `testTo`) that went out after the last change to Server admin › Email: never a dry run and never an organization's test.
  - Recorded as `instance.sign_in_methods_updated`. The way back on the server: `separe-server instance on password` ([CLI](../cli/server.md#instance)).

### Single sign-on

Guide: [Single sign-on](../../guides/single-sign-on.md). The settings of an organization are on [Organizations](organizations.md#single-sign-on).

- **POST `/v1/auth/sso/lookup`**: `{ email }` → `{ sso: { start } }`, or `{ sso: null }`. It answers from the domain only, never whether an account exists. At most 120 requests in 15 minutes per network.
- **GET `/v1/auth/sso/start`** sends the browser to the provider. Query:
  - `connection` (an ID) or `organization` (a slug): which provider;
  - `returnTo`: a page of the Studio, starting with `/admin`;
  - `remember=1`: stay signed in on this device; `choose=1`: let the person choose another account at the provider.
- **GET `/v1/auth/sso/callback/:oid`**: the redirect address of one organization (`:oid` is its ID) for its provider. An answer that belongs to the sign-in of another organization is refused before anything is sent on. It starts the session, or returns to the sign-in page with what is left to do, or with a reason and a reference.
- **POST `/v1/auth/sso/confirm`**: `{ ticket }` → `{ returnTo, organization, csrfToken }` and the session. The ticket is in the email to an address that the provider does not vouch for. It works once, for 15 minutes, in the browser that signed in at the provider.
- **POST `/v1/auth/sso/link/check`**: `{ ticket }` → `{ organization, email, account, expiresAt, state }`. `state` is `sign_in`, `other_account`, `confirm` or `confirm_step_up`.
- **POST `/v1/auth/sso/link`**: `{ ticket }` → `{ returnTo, organization, csrfToken }`, or the two-factor step of a [login](#login). It needs a session of the account itself that did not come from the provider. A session older than the attempt confirms with a [step-up](#step-up-confirmation).
- **GET `/v1/auth/sso/account`** → `{ connections: [{ id, organization, provider, email, connectedAt, lastSignInAt, enabled, required, start }], otherWayIn }`.
- **DELETE `/v1/auth/sso/account/:id`** always asks for a step-up. `409 sso_only_way_in` while the account has no other way in.

`GET /v1/auth/me` has `sso` while the session opens less than the whole account: `{ only, closed: [{ id, name, start }], adminLeftOut }`. `only` is the one organization it opens, `closed` lists those that ask for their own sign-in, and `adminLeftOut` is `true` when Server admin needs your own second factor.

For instance admins, in a Studio session (agents read with `get_settings`, `scope: "instance"`, `section: "sso"`):

- **GET `/v1/instance/sso`** → `{ connections: [{ id, organization, provider, issuer, enabled, required, reach, people, domains, start }] }`.
- **PATCH `/v1/instance/sso/:id`**: `{ reach?, required?: false, enabled?: false }` → the list. `reach` is `organization` or `server`. Turning it on or requiring it is up to the organization.
- **POST `/v1/instance/sso/:id/domains/:did/confirm`** → the list. Always asks for a step-up.

### Allowed addresses

Server admin › Allowed addresses. Instance admins with a Studio session. Agents and tokens can neither read nor change them (`403 studio_only`). Guide: [Allowed addresses](../../self-hosting/security.md#allowed-addresses).

- **GET `/v1/instance/allowed-addresses`** → `{ enabled, credentials, revision, updatedAt, updatedBy, entries, you, recovery, limits }`:
  - `enabled`: the limit for people. `credentials`: the limit for tokens and agents too; it counts only while `enabled` is `true`.
  - `entries`: `[{ address, note, addedAt, addedBy }]`.
  - `you`: `{ address, entry, suggestion, problem }`: the caller's own address, the entry that covers it (or `null`), what to add for it, and `{ code, message, hint }` when Separe cannot tell who connects.
  - `recovery`: the command that turns the limit off on the server.
- **PATCH `/v1/instance/allowed-addresses`**: `{ enabled?, credentials?, entries?: [{ address, note? }], revision?, dryRun? }` → the view plus `changed`.
  - `entries` is the whole list. An entry that was there keeps when it was added and by whom.
  - `revision`: the value you read. Another one answers `409 allowed_addresses_changed`.
  - `dryRun: true` runs the same checks, saves nothing, and adds `shutOut`: the instance admins whose recent sessions the change would refuse.
  - `400 invalid_allowed_address` lists every problem in `details.problems` (`index`, `field`, `message`, `hint`).
  - `409 allowed_addresses_empty`, `address_self_lockout` or `client_address_unknown` when the change would lock people out.
  - A change while the limit is on, and turning it on, need a [step-up confirmation](#step-up-confirmation).
  - Recorded as `instance.allowed_addresses_updated`. The way back on the server: `separe-server instance off allowed_addresses` ([CLI](../cli/server.md#instance)).
- **POST `/v1/instance/allowed-addresses/test`**: `{ address }` → `{ address, allowed, entry }`: whether the saved list has the address, and the entry that lets it in. It changes nothing.

While the limit is on, a session or a way to get one from another address answers `403 address_not_allowed` on every route, before any password, code or link is read. `/oauth/token` answers `403` with the OAuth error `access_denied`.

### Sessions

A session cookie ends in one of three ways. Guide: [Sessions: Remember me and timeouts](../../guides/access-control/accounts.md#sessions-remember-me-and-timeouts).

- **Without `remember`** (the default): a browser-session cookie (no `Max-Age`). The session ends after `idleMinutes` without activity (default 720).
- **With `remember: true`**: a persistent cookie. The session ends after `rememberDays` without activity (default 30). Activity sends the cookie again with a fresh `Max-Age`.
- **Every session** ends `maxDays` after sign-in (default 90).

Instance admins change the three values in the session settings below.

`remember` is accepted by `POST /v1/auth/login`, `POST /v1/auth/accept-invite` and `POST /v1/auth/setup`. With two-factor authentication, send it with the password. The session keeps it after `POST /v1/auth/login/2fa`. A value other than `true` or `false` is `400 bad_request`.

What counts as activity:

- Any request with the cookie, except the ones below. The server records it at most once per twentieth of the idle window (at most hourly).
- Not: requests with the header `X-Separe-Passive: 1` (the Studio sends it while nobody uses the tab), live streams (`GET` with `Accept: text/event-stream`) and `GET /v1/auth/session`.

**GET `/v1/auth/session`**

Request:

```bash
curl "$SEPARE/v1/auth/session" -b cookies.txt
```

Response:

```json
{
  "session": {
    "id": "4f1c…",
    "remember": false,
    "createdAt": "…",
    "lastSeenAt": "…",
    "expiresAt": "2026-11-16T06:12:00.000Z",
    "endsBy": "idle",
    "absoluteExpiresAt": "2027-02-13T18:12:00.000Z",
    "idleTimeoutMinutes": 720,
    "maxDays": 90,
    "serverTime": "2026-11-15T18:12:00.000Z"
  }
}
```

- `expiresAt`: when the session ends without further activity. `endsBy`: which limit decides (`idle` or `max`).
- `idleTimeoutMinutes`: the idle window of this session (the Remember-me lifetime in minutes for a remembered one).
- `serverTime`: the server's clock, so a client can correct its own.
- `GET /v1/auth/me` includes the same object as `session` for a session.
- **POST `/v1/auth/session`** needs the `X-CSRF-Token`. It counts as activity at once and answers the same object.
- Other credentials: `400 not_a_session` (API tokens, OAuth grants and agent tokens do not time out with inactivity). No cookie: `401 unauthorized`.

**An ended session.** A request that needs a signed-in user answers `401` and removes the cookie:

- `session_expired` with `details.reason: "idle"` and `details.idleTimeoutMinutes`: no activity for the idle window.
- `session_expired` with `details.reason: "max"` and `details.maxDays`: the absolute maximum.
- `session_revoked`: signed out (in another tab or device, by "Sign out everywhere", a password change, 2FA enrolment or an administrator), or the user is disabled.

An ended session is kept for a day, so its cookie is told why. Afterwards it is deleted and answers `session_revoked`. Public routes keep answering such a request anonymously.

**Session settings** (instance admins; Server admin › Sign-in methods › Sessions; MCP `get_settings` with `scope: "instance"`, section `sessions`; changes are Studio only for agents and tokens (`403 studio_only`)):

| Method | Path | Description |
|---|---|---|
| GET | `/v1/instance/sessions` | `{ settings: { idleMinutes, rememberDays, maxDays, stepUpMinutes }, source, defaults, ranges }`. |
| PATCH | `/v1/instance/sessions` | Change some values; the others keep theirs. `null` restores a default. `dryRun: true` validates only. |
| DELETE | `/v1/instance/sessions` | Forget the stored values (the defaults apply). |

- `source` per value: `stored` or `default`.
- Ranges: `idleMinutes` 5 to 43200, `rememberDays` and `maxDays` 1 to 365. Neither timeout may be longer than `maxDays`.
- `stepUpMinutes`: how long "Don't ask again" in the [step-up dialog](#step-up-confirmation) lasts. 0 (off: the choice is not offered) or 5 to 480 minutes, default 60.
  - Off ends every running one; a lower value shortens them.
  - Raising it (or turning it on, also by `DELETE` from a lower value) needs a step-up confirmation from a person in the Studio (`currentPassword` or `code` in the body), which a remembered one never replaces. Agents (MCP) change it without one: they never confirm, so it gives them nothing.
- Errors: `422 invalid_session_settings` (details per field), `400 bad_request` for an unknown field, `403 forbidden` for anyone but an instance admin, `403 reauth_required` for a longer `stepUpMinutes` without a confirmation.
- A change applies at once to every session. Audited as `instance.sessions_updated` and `instance.sessions_reset`.

Check a shorter idle timeout without saving it:

```bash
curl -X PATCH "$SEPARE/v1/instance/sessions" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d '{ "idleMinutes": 240, "dryRun": true }'
```

Turn "Don't ask again" off for everyone:

```bash
curl -X PATCH "$SEPARE/v1/instance/sessions" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d '{ "stepUpMinutes": 0 }'
```

### Account, sessions and two-factor authentication

Session only (`S`): API tokens cannot use these. Actions that change credentials need a [step-up confirmation](#step-up-confirmation). A `currentPassword` for an account without one is `400 no_password`; repeated failures are `429 rate_limited`. Guide: [Access control](../../guides/access-control/accounts.md#two-factor-authentication).

| Method | Path | Description |
|---|---|---|
| GET | `/v1/auth/account` | `{ user, hasPassword, twoFactor: { enabled, enabledAt, recoveryCodesLeft }, sessions, closed }`. `closed` is `null`, or in a session of single sign-on what it may not change here: `{ password, twoFactorSetup }`. |
| GET | `/v1/auth/sign-ins` | Your own [sign-in history](#sign-in-history), newest first. Query: `page`, `pageSize` (default 20, max 100). |
| POST | `/v1/auth/reset-password/check` | `{ ticket }` → `{ valid }`: whether a reset link can still be used (no session needed). It uses nothing up. |
| POST | `/v1/auth/email` | Instance admins only: `{ email }` with a step-up confirmation sends a confirmation link to the new address → `{ ok, emailSent }`. `403 instance_admin_required` for everyone else (an instance admin changes their address with `PATCH /v1/instance/users/:id`). `409 email_taken`. |
| POST | `/v1/auth/confirm-email` | `{ ticket }` from that link (no session needed) → `{ ok, email }`. `400 invalid_ticket`; `403 instance_admin_required` when the account is no longer an instance admin. |
| GET | `/v1/auth/sessions` | `{ sessions }`: your open sessions (below). |
| DELETE | `/v1/auth/sessions/:id` | Sign out one session. |
| POST | `/v1/auth/sessions/revoke-others` | Sign out every other session, revoke your calendar feeds, personal agent tokens and connected apps → `{ ok, revoked, agentAccessRevoked }` ([Account recovery](ai.md#account-recovery)). |
| POST | `/v1/auth/2fa/setup` | With a step-up confirmation (`currentPassword`, or a confirmation link for an account without a password) → `{ secret, otpauthUrl }` (TOTP, issuer "Separe (host)"). `409 already_enabled`. |
| POST | `/v1/auth/2fa/enable` | `{ code }` from the authenticator → `{ recoveryCodes }` (shown once). Signs out your other sessions. `400 not_started`, `400 invalid_code`. |
| POST | `/v1/auth/2fa/disable` | `{ code }` or `{ recoveryCode }` → `{ ok }`. `409 not_enabled`. |
| POST | `/v1/auth/2fa/recovery-codes` | `{ code }` (an authenticator code) → `{ recoveryCodes }`; the old ones stop working. `409 not_enabled`. |
| GET | `/v1/auth/notifications` | Your email notifications. |
| PATCH | `/v1/auth/notifications` | `{ email: { "tasks.approval": false } }` turns kinds off (`true` on again); kinds left out keep their state. |

- **GET `/v1/auth/notifications`**:

  ```text
  { email: { <kind>: true | false }, digest: { <kind>: true | false },
    digestHour, timeZone, digestTimeZone: { zone, source },
    kinds: [{ id, label, description, email, digestible, digest?, chat? }],
    chat: { <kind>: true | false } }
  ```

  - Only the kinds that concern you are listed: server alerts for instance admins, quotas for organization administrators, failing webhooks for people who administer a project ([Emails reference](../emails.md#notification-settings)).
  - `digest` lists the kinds the [daily digest](../emails.md#daily-digest) can hold. `digestTimeZone.source` is `person`, `project` or `instance`.
  - `chat` lists the kinds a linked chat app can also send as a direct message ([Chat app](../../guides/chat-channels.md#direct-messages-for-your-notifications)): `review.waiting`, `review.reminder` and `agents.escalated` are on until turned off; `review.requested`, `review.decided`, `agents.run`, `agents.goals` and `automations.failed` are off until turned on.
- **PATCH `/v1/auth/notifications`**:
  - `digest: true | false` puts every kind the digest can hold into it, or takes them out. `digest: { "comments.mention": true }` changes one kind.
  - `chat: { "agents.run": true }` changes one kind's direct messages; a kind not in `chat` is `400 bad_request`.
  - `digestHour` is 0 to 23, `null` for the default 8. `timeZone` is an IANA name, `null` for the default.
  - Everything is checked before anything is saved. `400 bad_request` for an unknown field or kind, a kind the digest cannot hold, a value that is not `true` or `false`, or an hour out of range. `400 invalid_time_zone`.
  - Only the person's own session: tokens get `401`, and "See as" `403 see_as_account_protected`. Recorded as `user.notifications_updated`.
  - Agents: `call_api` on `GET` and `PATCH /v1/auth/notifications`, with a credential that acts for the person. A read-only one cannot change them.

### Two-factor policies

Two-factor authentication required by policy at the server, an organization or a project ([guide](../../guides/access-control/accounts.md#two-factor-authentication-required-by-policy)). The strictest policy that covers a person wins.

Your own requirement (session only):

| Method | Path | Description |
|---|---|---|
| GET | `/v1/auth/two-factor` | What the policies ask of you (below). |
| POST | `/v1/auth/two-factor/remind-later` | Hides the prompt for a day, never past the deadline → the same answer. People only (`403 people_only`); `409 two_factor_not_pending` outside the grace period. |

```text
{ required, enabled, state: "not_required" | "on" | "grace" | "overdue",
  deadline, daysLeft, snoozedUntil, prompt,
  sources: [{ level, id, name, roles, graceDays, deadline }] }
```

A level's policy and who lacks it. `<base>` is `/v1/instance` (instance admins), `/v1/organizations/:oid` (organization administrators) or `/v1/projects/:pid` (project admins):

| Method | Path | Description |
|---|---|---|
| GET | `<base>/two-factor` | `{ level, id, name, policy, roleOptions, counts, people, truncated }`. |
| PATCH | `<base>/two-factor` | `{ required, roles?, graceDays?, dryRun? }` → the same answer. `dryRun: true` changes nothing and adds `dryRun` and `changed`. |
| POST | `<base>/two-factor/reminders` | `{ userIds?, dryRun? }` → `{ sent, skipped }`. Without `userIds`: everyone here without 2FA. |

- **`policy`**: `{ required, roles, graceDays, since, updatedAt, updatedBy }`.
  - `roles: null` covers everyone at the level.
  - Instance roles: `["admin"]` (instance admins). Organization roles: `administrator`, `developer`, `member`. Project roles: the built-in ones or a custom role's id.
  - `graceDays`: 0 to 90, default 7. `since` restarts when the policy is turned on or its roles change.
- **`counts`**: `{ people, twoFactorOn, twoFactorOff, covered, coveredOff, overdue }`.
- **`people`**: the people without 2FA, those the policy covers first, up to 1000: `{ id, email, name, role, roleId, twoFactor, covered, deadline, state, snoozedUntil, remindedAt }`.
- **Reminders**: an email per person, at most one a day. `skipped[].reason` is `not_here`, `two_factor_on` or `reminded_recently`.
- **Errors**: `400 invalid_two_factor_policy`, `400 unknown_role`; `403` without the level's admin permission. A project's policy changes only here: `PATCH /v1/projects/:pid` with `settings.twoFactor` is `400`.
- **Activity**: `auth.2fa.policy_updated` (with `affected`, the people without 2FA it covers) and `auth.2fa.reminders_sent`.
- **Past the deadline**: every request of the person's session other than `/v1/auth/me`, the setup (`/v1/auth/2fa/setup`, `/v1/auth/2fa/enable`), the step-up confirmation and sign-out is `403 two_factor_setup_required`. Their agent tokens keep working.
- **Agent credentials**: a person whom a policy covers and who lacks 2FA gets `403 two_factor_required` when creating a personal agent token or connecting an app.
- **MCP**: `get_settings` with `section: "twoFactor"` reads a policy. The policies and the reminders are Studio only for agents and tokens (`403 studio_only`).

### Welcome and tour

What a person has seen of the Studio's welcome, its "Connect your agent" step and the tour, stored per person on the server ([Your first minutes](../../guides/studio.md#your-first-minutes)). The person's own session, or a credential that acts for them. Project, organization and instance tokens act for nobody (`401`); "See as" gets `403 see_as_account_protected`.

| Method | Path | Description |
|---|---|---|
| GET | `/v1/auth/onboarding` | Your state (below). |
| PATCH | `/v1/auth/onboarding` | Records a step: `welcome`, `tour`, `agent`, `seen`. |
| DELETE | `/v1/auth/onboarding` | Start over: the welcome and the tour show again at your next visit, on every device. Returns the state. |

The state:

```text
{ due,
  welcome: { status: "done" | "skipped" | null, at },
  tour: { status: "done" | "skipped" | null, at, seen: [<step id>] },
  agent: { status: "connected" | "skipped" | null, at },
  resetAt }
```

- **`due`**: the Studio opens the welcome. True for an account created since the server first ran a version with the welcome, after a reset, and after accepting an invitation while the welcome was never finished or skipped. Accounts that existed before stay `false` until someone resets them.
- **PATCH**:
  - `welcome` and `tour` take `"done"` or `"skipped"`; `agent` takes `"connected"` or `"skipped"`; `null` puts a field back.
  - `seen` adds tour step ids (`projects`, `content`, `ask`, `tasks`, `help`).
  - A `welcome` value ends `due`.
  - `400 bad_request` for an unknown field or value. Nothing is saved then.
- A project admin starts a member's welcome over with [`DELETE /v1/projects/:projectId/members/:userId/onboarding`](projects.md#members).
- Not recorded in the activity log: it is the person's own view state. A deleted account takes its row.
- **GET `/v1/auth/sessions`**: each session:

  ```text
  { id, current, remember, createdAt, lastSeenAt, expiresAt, endsBy, ip,
    userAgent, device, country, method, stepUpUntil }
  ```

  - `device`, `country` and `method` are those of the sign-in that opened the session, as in the [sign-in history](#sign-in-history). Your own list shows the full IP address.
  - With the security area of [client details](../../guides/client-details.md) on, `country` also comes from the server's country database, and it stays for the client details retention.
  - `remember` marks a Remember-me sign-in. `expiresAt` is when the session ends without activity, and `endsBy` which limit decides ([Sessions](#sessions)).
  - `stepUpUntil`: until when that session is not asked to confirm sensitive changes ("Don't ask again", [step-up](#step-up-confirmation)), or `null`.
## Users

Instance admins only: a session, or an instance admin's agent credential through [`call_api`](../mcp-tools/call-api.md). The instance level has the members (users), invitations and roles of the project and organization levels; everyone else gets `403`.

| Method | Path | Body | Description |
|---|---|---|---|
| GET | `/v1/instance/users` | – | `{ users, page, pageSize, total, pages, sort, order }`. Query: `q`, `status`, `admins`, `projectId`, `organizationId`, `twoFactor` and [paging](../http-api.md#paged-lists). See below. |
| GET | `/v1/instance/users/:id` | – | `{ user, hasPassword, twoFactor, projects, sessions, organizations, agentAccess }`. `agentAccess: { tokens, apps }` counts the user's personal agent tokens and connected apps. |
| POST | `/v1/instance/users` | `{ email, name?, password?, isInstanceAdmin? }` | Creates a user. Without `password` the response includes an `inviteUrl`. `409 user_exists`. With `isInstanceAdmin: true`, a [step-up confirmation](#step-up-confirmation). |
| PATCH | `/v1/instance/users` | `{ userIds, status?, role?, dryRun? }` | One change for up to 500 accounts, all or nothing ([Bulk changes of accounts](#bulk-changes-of-accounts)). |
| PATCH | `/v1/instance/users/:id` | `{ name?, names?, email?, password?, isInstanceAdmin?, status? }` | `status` is `active` or `disabled`; disabled users' sessions stop working. `names`: the name in parts ([Names](#names)). |
| DELETE | `/v1/instance/users/:id` | `{ handOver?, dryRun? }` | You cannot delete yourself. With `handOver`, one person takes over first ([Hand over](projects.md#hand-over)). |
| GET | `/v1/instance/users/:id/hand-over` | – | What the person leaves in every project ([Hand over](projects.md#hand-over)). |
| POST | `/v1/instance/users/:id/reset-link` | `{ send?: boolean }` | `{ url, expiresAt, emailSent }`: a password reset link, emailed when `send` is true and a mail transport is configured. People only, with a [step-up confirmation](#step-up-confirmation). |
| POST | `/v1/instance/users/:id/sessions/revoke` | `{ revokeAgentAccess? }` | Signs the user out everywhere → `{ ok, revoked, agentAccessRevoked }`. |
| GET | `/v1/instance/users/:id/sessions` | – | `{ sessions }`. |
| DELETE | `/v1/instance/users/:id/sessions/:sid` | – | Signs the user out of one session (`404` for an unknown session); the others stay. Recorded as `auth.session.revoked` with `byAdmin`. |
| GET | `/v1/instance/users/:id/sign-ins` | – | The user's [sign-in history](#sign-in-history). Query: `page`, `pageSize` (default 20, max 100). |
| DELETE | `/v1/instance/users/:id/2fa` | – | Resets the user's two-factor authentication (lost device). `409 not_enabled`. People only, with a [step-up confirmation](#step-up-confirmation). |
| GET | `/v1/instance/roles` | – | `{ roles: [{ id, name, builtin, description, users, set }] }`: the two roles of an account on the instance, `instance-admin` and `user`, with how many accounts hold each. Project and organization roles are under [Projects](projects.md) and [Organizations](organizations.md#organizations). |
| GET | `/v1/instance/invitations` | – | `{ invitations }`: instance invitations (accounts without a project or organization), newest first; `?status=pending\|accepted\|revoked\|expired`. Organization invitations are under [Organizations](organizations.md#organizations). |
| POST | `/v1/instance/invitations` | `{ email, isInstanceAdmin? }` or `{ emails, isInstanceAdmin?, dryRun? }` | `201 { invitation, inviteUrl, emailSent, emailError? }`. With `isInstanceAdmin: true`, a [step-up confirmation](#step-up-confirmation). `emails` (up to 100) or `dryRun` answers per address ([Bulk changes of accounts](#bulk-changes-of-accounts)). |
| POST | `/v1/instance/invitations/:id/resend` | – | A new link (the old one stops working). `409 invitation_closed`. An instance admin invitation's needs a [step-up confirmation](#step-up-confirmation). |
| DELETE | `/v1/instance/invitations/:id` | – | Revokes a pending invitation. `409 invitation_closed` when it was accepted, revoked or expired. |

- **POST `/v1/instance/users/:id/sessions/revoke`**: from a person it also revokes the user's personal agent tokens and connected apps (`revokeAgentAccess: false` keeps them). Agents get `403 studio_only`.
- **GET `/v1/instance/users`**: the accounts on the instance, filtered and paged.
  - `projectId`: members of these projects. One id, a comma-separated list or the parameter repeated; members of any of them match.
  - `organizationId`: members of these organizations, the same way.
  - Both together match members of both. An unknown id matches nobody. More than 100 ids in one filter is `400 bad_request`.
  - `twoFactor=on` or `off`: people with or without two-factor authentication. A person a [policy](#two-factor-policies) requires to set it up has `twoFactorRequired: { state, deadline }`.
  - Each user has `projectCount`, `organizationCount` and `organizations` (`[{ id, name, role }]`, sorted by name).
  - `projectRoles` counts the person's projects per role, highest role first: `[{ "role": "owner", "count": 2 }, { "role": "editor", "count": 1 }]`. A custom role counts as its base role.
  - Sort with `sort=projects` or `sort=organizations` to find people in many projects or organizations, or in none.

  ```bash
  curl "$SEPARE/v1/instance/users?projectId=prj_a,prj_b&organizationId=org_default&sort=organizations" \
    -b cookies.txt
  ```

- **GET `/v1/instance/users/:id`**: one user with their projects, the number of open sessions and their organizations (`[{ id, name, slug, role }]`).
- **PATCH `/v1/instance/users/:id`**: an address, a password, a promotion and re-enabling an instance admin need a [step-up confirmation](#step-up-confirmation). A new password also revokes the user's agent credentials (`agentAccessRevoked` in the answer). `email` changes the address at once.
  - The address is trimmed and lower-cased. An invalid one is `400`. One another account uses is `409 email_taken`.
  - The change is recorded as `user.email_changed`, and the old address gets a security notice.
  - `password` sets a new password of at least 10 characters. Every session of the user is signed out, and open reset links stop working.
  - An invited account becomes active. The user gets a security notice, and `user.password_set` is recorded.
  - The rules for your own account and for agents are below.
- **GET `/v1/instance/users/:id/sessions`**: the user's active sessions as [`GET /v1/auth/sessions`](#account-sessions-and-two-factor-authentication) shows them, with the IP address in the instance's [activity IP mode](activity-and-analytics.md#activity) (truncated by default). `current` marks your own session when you look at yourself.
- The server's mail transport and where it comes from are in [`GET /v1/instance/email`](email.md#server-email): `effective` (transport, sender, `delivers`), `source` (`stored` or `default`) and `log` (counts per status of account emails in the last 24 hours).

`DELETE /v1/instance/users/:id` refuses the last active instance admin (`400`) and a user who is the only owner of projects (`409 sole_owner`, unless `?force=true`).

**Your own account**: you can change your own name and email here, but not disable, demote or delete yourself (`400` with a hint: ask another instance admin), and not set your own password (`400`: use `PATCH /v1/auth/me`, which asks for the current one).

**Agents** (an instance admin's personal agent token over MCP) read users. Every change of a user is Studio only (`403 studio_only`, [Agent boundaries](../permissions.md#agent-boundaries)), and so are the reads of a user's sign-ins, sessions and AI preferences.

**A lasting way in**: these need the person's [step-up confirmation](#step-up-confirmation) (`403 reauth_required` until they send `currentPassword` or `code`, or confirmed the session):

- creating or inviting an instance admin, a new link of such an invitation, a promotion, re-enabling a disabled instance admin;
- for any other account: setting its password, changing its address, a reset link, a two-factor reset;
- giving a role that administers: owner or admin in a project, administrator of an organization (also by invitation, a new link of one, in bulk, and as the administrator of a new organization). See [Credentials that can administer](ai.md#credentials-that-can-administer).

A stolen session cookie alone cannot add an administrator or take over an account. Every active instance admin gets a security notice when someone becomes an instance admin. Agents and tokens never confirm (`403 step_up_people_only` or `studio_only`).

Not confirmed, on purpose: creating an ordinary account with a password you choose, and giving it a role that does not administer (editor, viewer, contributor, developer, member). That account can create no credential that administers.

**Project and organization roles** of a user are changed with the project and organization routes. Instance admins pass them as owner of every project and administrator of every organization:

- [`POST`/`PATCH`/`DELETE /v1/projects/:pid/members…`](projects.md#members). A project keeps at least one owner (`409 last_owner`).
- [`POST`/`PATCH`/`DELETE /v1/organizations/:oid/members…`](organizations.md#organizations).

`GET /v1/instance/users/:id` lists both.

### Bulk changes of accounts

The instance level has the bulk changes of the project and organization levels ([Bulk changes](projects.md#bulk-member-changes)).

**`PATCH /v1/instance/users`** gives up to 500 accounts one status, one instance role, or both:

- `status`: `active` or `disabled`. Disabling signs the account out, as `PATCH /v1/instance/users/:id` does. An invited account stays invited.
- `role`: `instance-admin` or `user` ([`GET /v1/instance/roles`](#users)).
- `dryRun: true` (or `?dryRun=1`) answers the plan and changes nothing.

```bash
curl -X PATCH "$SEPARE/v1/instance/users" -b cookies.txt -H "x-csrf-token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d '{ "userIds": ["usr_a", "usr_b"], "status": "disabled", "dryRun": true }'
```

The answer is the same in a dry run and after the change:

- `dryRun`, `changed`, `ok`, `role`, `status`.
- `changes`: one row per account: `userId`, `email`, `name`, `action` (`change` or `unchanged`), and `from` and `to` (`{ role, status }`). After the change each row also has the `user`.
- `problems`: what blocks the change, each with `status`, `code`, `message`, `hint` and `userId`.
- `counts`: `{ change, unchanged }`.

It is all or nothing. Any problem changes nobody, and the request answers the first one with every problem in `details`:

- `404 not_found`: an unknown user id.
- `400 bad_request`: your own account would be disabled or demoted, or no active instance admin would be left.
- `403 studio_only`: an agent or a token changes a user.

A promotion, and enabling a disabled instance admin, need a [step-up confirmation](#step-up-confirmation). Every changed account is recorded as `user.disabled`, `user.enabled`, `user.promoted` or `user.demoted` with `bulk: true`.

**`POST /v1/instance/invitations` with `emails`** invites up to 100 addresses, all with or all without `isInstanceAdmin`. A dry run of one `email` takes the same path. Each address gets a `status`:

- `invite`: a new invitation (sent unless `dryRun`).
- `member`: the address has an account.
- `invited`: an invitation is pending.
- `invalid`, `disabled` (a disabled account), or `rate_limited` with `retryAfter` in seconds.

The answer is `{ dryRun, role: { id, label }, results, summary }`, and after sending `summary.sent`. It is `201` when an invitation was sent. Invite links are shown only when no email leaves the server, and never to agents.

### Sign-in history

Every sign-in and failed attempt for an existing account is in the [activity log](activity-and-analytics.md#activity) (`auth.login`, `auth.login_failed`). `GET /v1/instance/users/:id/sign-ins` (instance admins) and `GET /v1/auth/sign-ins` (your own) answer `{ signIns, total, page, pageSize, pages }`, newest first:

```json
{
  "id": "aud_…",
  "ts": "2026-11-14T08:12:03.120Z",
  "outcome": "success",
  "result": "signed_in",
  "method": "password+totp",
  "reason": null,
  "ip": "203.0.113.0",
  "userAgent": "Mozilla/5.0 (iPhone; …)",
  "device": { "browser": "Safari", "os": "iOS", "type": "mobile" },
  "country": "SK",
  "session": "5f0c…",
  "newDevice": true,
  "newNetwork": false,
  "notice": true
}
```

- `result`:
  - `signed_in`;
  - `failed`: a wrong password;
  - `blocked`: the account is disabled or not activated. `reason` says which;
  - `two_factor_failed`: a wrong code after the right password;
  - `locked`: the attempt that used up the allowance. Further attempts get `429 rate_limited` and are not recorded.
- `method`: `password`, `password+totp`, `password+recovery_code`, `magic_link`, `magic_link+totp`, `magic_link+recovery_code` (a sign-in link), `invitation` (accepting an invitation) or `setup`.
- `reason` of a failed sign-in link: `link_expired`, `link_used`, `other_browser` or `account_inactive`.
- `ip`: as the activity log stores it, by the server's [client details](../../guides/client-details.md#the-ip-address) setting `ip`: truncated (the default), hashed or `null` (not kept). Set it in Server admin › Client details.
- `device`: browser, operating system and `type` (`desktop`, `mobile`, `tablet`, `script`, `unknown`), parsed from the user agent.
- `country`: an ISO 3166 code from the geo header of a CDN or proxy (`cf-ipcountry`, `x-vercel-ip-country`, `cloudfront-viewer-country` or `x-country-code`). It is set only when the request comes from a proxy in [`SEPARE_TRUSTED_PROXIES`](../../self-hosting/security.md#trusted-proxies), otherwise it is `null`. The sign-in history does not use the firewall's GeoIP database.
- `session`: the id of the session the sign-in opened (sessions lists show its country and method).
- `newDevice`, `newNetwork`: the sign-in came from a device (browser and system) or a network the account had not signed in from before. `notice`: the [new sign-in](../emails.md#new-sign-in) security notice went out for it.

## See as another user

An admin's Studio session acts as another user, to check what that person sees ([Access control: see as another user](../../guides/access-control/members.md#see-as-another-user)). The mode belongs to the session cookie. While it is on, every route answers as for that user.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/v1/see-as` | S, T | `{ seeAs, limits }`: the state of this session. `seeAs` is `null` when the mode is off. |
| POST | `/v1/see-as` | S | `{ userId, projectId?, organizationId?, minutes?, allowChanges? }` → `201 { seeAs }`. People only. |
| PATCH | `/v1/see-as` | S | `{ allowChanges }` → `{ seeAs }`. Allows or stops changes as the user. |
| DELETE | `/v1/see-as` | S | Exits → `{ ok, seeAs: null, ended }`. |

- **GET `/v1/see-as`**:
  - `seeAs` has `id`, `user` and `admin` (`id`, `name`, `email`), `scope` (`instance`, `organization` or `project`), `project` or `organization` for a narrowed scope, `readOnly`, `startedAt`, `expiresAt` and `secondsLeft`.
  - `limits` is `{ default: 30, min: 5, max: 120 }`, in minutes.
  - An instance admin outside the mode also gets `active`: every session in the mode on the instance.
  - Tokens and agents may call it and get `seeAs: null`. They are never in the mode.
- **POST `/v1/see-as`**:
  - Needs a Studio session. A token, an OAuth grant or an agent gets `403 studio_only`.
  - An instance admin sends `userId` alone.
  - An organization administrator adds `organizationId`; a project admin or owner adds `projectId`. The user is then seen inside that organization or project only.
  - `minutes` is an integer from 5 to 120. The default is 30.
  - `allowChanges: true` starts it writable. The default is read-only.
  - A higher role than the caller may grant is `403 see_as_higher_role`. A user outside the project or organization is `404`. Starting it again from inside it is `409 see_as_active`.
- **PATCH `/v1/see-as`**: `409 see_as_not_active` when the mode is off. Like `DELETE`, it needs a Studio session (`403 studio_only` for agents and tokens).
- **DELETE `/v1/see-as`**: also answers when nothing is on (`ended: false`). `POST /v1/auth/logout` ends the mode with the session.

See a project as one of its members for 15 minutes:

```bash
curl -X POST "$SEPARE/v1/see-as" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' \
  -d "{ \"userId\": \"$USER_ID\", \"projectId\": \"$PROJECT\", \"minutes\": 15 }"
```

While the mode is on:

- `GET /v1/auth/me` returns the user being seen as, their projects and organizations, and `seeAs`.
- Writes answer `403 see_as_read_only` until changes are allowed. [`POST` requests that only read](../http-api.md#post-requests-that-only-read) still answer.
- The user's account routes (`/v1/auth/*` except `me`, `status`, `session` and `logout`), OAuth approval and token creation answer `403 see_as_account_protected`. So does any route that asks for a password confirmation.
- After the time limit one request answers `403 see_as_expired`. The session is the admin again from the next request.
