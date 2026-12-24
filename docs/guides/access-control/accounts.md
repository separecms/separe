---
updated: 2026-12-24
---

# Accounts and sign-in

How sessions last, how people reset their password and use two-factor authentication, what they manage in their own account, and how an instance admin manages the server's users.

In the Studio: [Sign in, two-factor and your account](../../manual/sign-in-and-account.md).

Invitations, password resets and security notices go out through the server's email transport (**Server admin › Email**). While none is configured, the Studio shows invitation links so you can send them yourself ([Email](../../self-hosting/email.md)).

Roles, tokens, private types and members are on [Access control](../access-control.md); the ways people sign in are on [Sign-in methods](../sign-in-methods.md).

**On this page**

- [Sessions: Remember me and timeouts](#sessions-remember-me-and-timeouts)
- [Password reset](#password-reset)
- [Two-factor authentication](#two-factor-authentication)
- [Two-factor authentication required by policy](#two-factor-authentication-required-by-policy)
- [Your account: profile, email, sessions](#your-account-profile-email-sessions)
- [Profiles](#profiles)
- [Instance user administration](#instance-user-administration)

## Sessions: Remember me and timeouts

Signing in to the Studio starts a **session**, kept in an HTTP-only cookie. How long it lasts depends on **Remember me** on the sign-in form.

- **Remember me off** (the default): the cookie ends when the browser closes. The session ends after **12 hours without activity**.
- **Remember me on**: the cookie stays on the device. The session ends after **30 days without activity**; each visit starts the 30 days again.
- **Every session** ends **90 days** after signing in, even one in use. Sign in again then.

Remember me is also offered when you accept an invitation and create your account. With two-factor authentication, the session keeps the choice you made on the password step.

What counts as activity:

- What you do in the Studio: typing, clicking, scrolling, saving. While you work, the Studio tells the server every few minutes.
- Not: background refreshes and live updates of a tab nobody uses. An open but unattended tab still reaches the timeout.

Before and after a session ends:

- Two minutes before an idle timeout, the Studio asks **Are you still there?** with a countdown. **Stay signed in** counts as activity.
- When the session ends, every open tab of the Studio goes to the sign-in page. The page says why: inactivity, the 90-day limit, or a sign-out on another device or by an administrator.
- After you sign in again, you return to the page you were on.
- Edits that were not saved yet are kept on the device. Open the document again and choose **Restore** (or **Discard**).
- **Log out** in one tab signs out every tab of that browser. Signing in again in one tab brings the others back.

**Account › Active sessions** marks each session **Remembered** or **Browser session** and says when it ends.

### Change the timeouts

Instance admins change the three values in **Server admin › Sign-in methods › Sessions**. A change applies at once to every session, including the ones already signed in.

- **Without Remember me** (`idleMinutes`): 5 to 43200 minutes, default 720.
- **With Remember me** (`rememberDays`): 1 to 365 days, default 30.
- **Every session** (`maxDays`): 1 to 365 days, default 90.

The same page sets how long **Don't ask again** in the "Confirm it's you" dialog lasts (`stepUpMinutes`): 5 to 480 minutes, default 60, or off. Off ends every running one. Raising it asks you to confirm. What it covers and what always asks: [Security › Don't ask again](../../self-hosting/security.md#dont-ask-again).

Agents with an instance admin's personal agent token read them with `get_settings` (`scope: "instance"`, section `sessions`; [MCP tools](../../reference/mcp-tools/settings.md#settings)). Changing them is Studio only (`403 studio_only`, [Agent boundaries](../../reference/permissions.md#agent-boundaries)). The HTTP routes are `GET`, `PATCH` and `DELETE /v1/instance/sessions` ([HTTP API](../../reference/http-api/accounts.md#sessions)).

### Sessions over the API

Scripts that sign in with a password send `remember` with the sign-in:

```bash
curl -X POST "$SEPARE/v1/auth/login" -c cookies.txt \
  -H 'content-type: application/json' \
  -d '{"email": "sam@example.com", "password": "…", "remember": true}'
```

Read the session (this never counts as activity):

```bash
curl "$SEPARE/v1/auth/session" -b cookies.txt
```

The response:

```json
{
  "session": {
    "remember": true,
    "expiresAt": "…",
    "endsBy": "idle",
    "idleTimeoutMinutes": 43200,
    "maxDays": 90,
    …
  }
}
```

- A request with an ended session answers `401 session_expired` (`details.reason`: `idle` or `max`) or `401 session_revoked`. Both carry a `hint`.
- API tokens, organization tokens, OAuth grants (MCP clients, `separe login`) and personal agent tokens are not sessions. They never time out with inactivity and keep their own expiry.

## Password reset

1. On the sign-in page, click **Forgot password?** and enter an email.
2. The response is the same whether or not an account exists, so the form cannot be used to find out who has an account.
3. The email contains a link that is valid for **one hour** and usable **once**.
4. Setting a new password signs out **every** session of that account. The user then signs in again, with two-factor authentication if enabled.
5. It also revokes the account's personal agent tokens and connected apps. The page and the security notice say how many. Agents connect again in **Account › Connections** ([Security: Account recovery](../../self-hosting/security.md#account-recovery)).

Requests are rate limited:

- 5 per 15 minutes per IP, an IPv6 /64 counting as one (`429`);
- 3 emails per hour per address. Further requests silently send nothing.

Instance admins can also create a reset link for a user, valid 24 hours. They copy it or email it: **Server admin › Users › (a user) › Actions › Create reset link** or **Email reset link**.

## Two-factor authentication

Anyone can turn on TOTP (RFC 6238, 6 digits, 30 seconds), with a password or with sign-in links only. It works with 1Password, Google Authenticator, Authy, Bitwarden and similar apps.

1. Open **Account › Two-factor authentication › Set up** and confirm it's you (your password, or a confirmation link by email: [step-up confirmation](../../self-hosting/security.md#step-up-confirmation)).
2. Scan the QR code (or type the key), then enter the code the app shows.
3. Save the **10 recovery codes**. Each one signs you in once if you lose your device.

Turning it on signs out your other sessions. The authenticator app shows "Separe (your host name)".

Sign-in then takes two steps:

```bash
# 1. The password. No session yet.
curl -X POST "$SEPARE/v1/auth/login" -H 'content-type: application/json' \
  -d '{"email": "sam@example.com", "password": "…"}'
# → { "twoFactorRequired": true, "challenge": "…" }

# 2. The code from the app, or a recovery code:
#    { "challenge": "…", "recoveryCode": "k7m2-xq9p-4t" }
curl -X POST "$SEPARE/v1/auth/login/2fa" -c cookies.txt -H 'content-type: application/json' \
  -d '{"challenge": "…", "code": "123456"}'
```

- A code is accepted once. It cannot be replayed, even within its 30-second window.
- After 5 wrong codes, the account is locked out of second-factor attempts for 15 minutes.
- The challenge expires after 5 minutes.
- Turning 2FA off or generating new recovery codes needs your password and a current code.
- An instance admin can reset 2FA for a user who lost both device and codes (**Server admin › Users › user › Security › Reset two-factor**).
- A wrong code after the right password is a failed sign-in in the user's sign-in history (**2FA failed**).
- Set `SEPARE_SECRET_KEY` to encrypt TOTP secrets at rest (AES-256-GCM). Keep the key. Without it, existing enrolments cannot be verified.
- Recovery codes: **Copy codes**, **Download .txt** or **Print** when they are shown (only once). With 3 or fewer left, **Account › Security** shows **Make new codes**, and an email says how many are left after a code is used.
- Turning 2FA off, an admin reset and running low on recovery codes each send a security email. These emails cannot be turned off.

## Two-factor authentication required by policy

An administrator can require two-factor authentication. A policy lives at three levels:

- **The server** (**Server admin › Sign-in methods**, instance admins): everyone, or only instance admins.
- **An organization** (**Organization settings › Two-factor**, administrators): every member, or some organization roles.
- **A project** (**Project settings › Members › Two-factor**, project admins): every member, or some project roles (custom roles too).

When several policies cover a person, the strictest wins: the earliest deadline applies.

### The grace period

Each policy has **days to set it up** (0 to 90, 7 by default). The days count from the latest of these:

- when the policy was turned on;
- when the person joined (for the server: when the account was made);
- for a policy of some roles: when the person got their role (for the server: when they became an instance admin).

So someone promoted into a covered role gets the whole grace period; a policy of everyone does not start again on a role change. Changing the policy's roles starts the days again for everyone.

The days left count the day you are in: on day one of 90 there are 90 days left.

While the days run:

- After sign-in, the person sees **Set up two-factor authentication**: who requires it, the deadline and the steps.
- **Remind me tomorrow** hides it for a day (never past the deadline). **Set up now** opens the setup.
- The top bar shows the days left. It links to **Account › Security** and can be hidden for the session.

After the deadline, the Studio shows only the setup. **Sign out** stays in reach. The API refuses the session every other request with `403 two_factor_setup_required` until two-factor authentication is on. People who sign in with links only set it up the same way: they confirm with an emailed link.

An instance admin who resets someone's 2FA under a policy sends them through the setup at their next sign-in.

### Agent tokens and connected apps

A person whom a policy covers and who has no 2FA cannot create personal agent tokens or connect apps (`403 two_factor_required`). Tokens and connections they already have keep working.

The Studio says so where agent credentials are made: **Account › Connections** (with **New agent token** off), the **Connect an agent** dialog and the consent screen of an app that asks for access. Each shows who requires it and **Set up now**; after the setup the screen works as usual.

### Who has it: the compliance view

- Each policy page counts the people with and without 2FA and lists those without it. Tick people and choose **Remind N people**, or **Remind everyone**; a person's **⋯** menu has **Send a reminder** for one. Each person gets at most one reminder a day.
- The members lists (**Server admin › Users**, **Organization settings › Members**, **Project settings › Members**) have the filter **Two-factor: on / off**, kept in the address. A chip in the **Status** column shows who must set it up and the days left.
- **Export** on **Project settings › Members** follows the filters, the two-factor one included (`twoFactor=on|off` on the [export route](../../reference/http-api/projects.md)).
- The activity log records each policy change (`auth.2fa.policy_updated`, with the number of people affected) and each batch of reminders (`auth.2fa.reminders_sent`).

### Over the API and MCP

Preview who a change affects with a dry run, then save it:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/two-factor" -b cookies.txt -H "x-csrf-token: $CSRF" \
  -H 'content-type: application/json' -d '{"required": true, "roles": ["admin"], "graceDays": 14, "dryRun": true}'
# → { "policy": {…}, "counts": { "coveredOff": 2, … }, "people": [ … ], "dryRun": true, "changed": true }
```

Send reminders:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/two-factor/reminders" -b cookies.txt -H "x-csrf-token: $CSRF" \
  -H 'content-type: application/json' -d '{"userIds": ["usr_…"]}'
```

Two-factor policies and reminders are Studio only: agents get `403 studio_only` ([Agent boundaries](../../reference/permissions.md#agent-boundaries)). They read the policy with `get_settings` and the section `twoFactor`. The routes: [HTTP API › Accounts](../../reference/http-api/accounts.md#two-factor-policies).

## Your account: profile, email, sessions

Open **Account** from the avatar menu. It has:

- **Profile**: your display name.
- **Email**: changing it needs your password. A confirmation link goes to the new address (valid 24 hours), and a notice goes to the old one. The change happens when the link is opened.
- **Password**: needs the current password. Changing it signs out your other sessions and ends any password reset link that was still open. **Also revoke my agent tokens and connected apps** is on by default: untick it to keep them.
- **Two-factor authentication**: see [above](#two-factor-authentication).
- **Active sessions**: every signed-in device with its device type (browser, operating system, desktop or phone), IP, location, sign-in time and last activity. Sign out one session, or **Sign out everywhere**: every other session ends, and your personal agent tokens and connected apps are revoked.
- **Sign-in history**: your recent sign-ins and failed attempts, with time, result, method, device, IP and location. An attempt you do not recognise is a reason to change your password and turn on two-factor authentication.
- **Connections**: personal agent tokens that let MCP clients act as you in all or some of your projects, within the permissions and agent policy you choose. Also the apps you connected with OAuth. See [AI agents: one agent for all your projects](../ai-agents.md#one-agent-for-all-your-projects).
  - You get a security notice by email for each new token and connected app, and for each project, organization or instance token made from your session.
  - A password change, a password reset and **Sign out everywhere** revoke them all ([Security: Account recovery](../../self-hosting/security.md#account-recovery)).

About locations and IPs:

- Location is a country. It is shown only when Separe runs behind a CDN or proxy that sends a geo header and that proxy is in `SEPARE_TRUSTED_PROXIES`. Separe has no GeoIP database.
- The history shows IPs as the activity log stores them ([Activity: privacy](../activity.md#privacy)). Your own sessions show the full address.

## Profiles

With the [profiles module](../profiles.md), **Account › Profile** also holds what you share about yourself: a picture, a display name, a bio, links, and who sees each field.

- Every field has an audience: the website, your team, or only you ([Who sees what](../profiles.md#who-sees-what)).
- A website reads a profile only where it is public in the project, and only its public fields. An email address is never part of a profile.
- You edit your own profile. Instance admins edit anyone's. Project admins edit the project part of their members ([Who edits what](../profiles.md#who-edits-what)).

## Instance user administration

Instance admins open **Server admin › Users**. **Server admin** (the shield) is on the right of the top bar on every page, and in the avatar menu.

- **Search and filter**: by name or email. Filters: active, disabled, invited, instance admins, and **Project** and **Organization** (searchable, several at once).
  - Several projects match members of any of them; a project and an organization together match members of both.
  - The filters are in the address: share the link to share the filtered list.
- **Role column**: the highest role the person holds: *Server admin*, *Organization administrator*, their highest project role, *Organization member*, or *No role*. **+2** means two more; hover or focus it for every role, such as *Owner of 2 projects* or *Editor of 1 project*.
- **Organizations column**: how many organizations each person belongs to. Click the number for the names and roles. It sorts, like **Projects**.
- **User page**: click a user to open their page at `/admin/instance/users/<user-id>`. **Users** at the top goes back to the list with the same search.
  - The header has the status, two-factor, the last sign-in and the number of projects, **See as this user** and an **Actions** menu.
  - The tabs are **Overview**, **Profile**, **Access**, **Security**, **Sessions** and **Danger zone**. The open tab is in the address (`?tab=security`).
- **Danger zone**: disable and delete have a tab of their own, apart from the other actions. **Reset two-factor** is under **Security**. Each one asks first.
- **Name and email** (on **Overview**): change the name and the email address. Only instance admins change email addresses: people cannot change their own unless they are instance admins. An email change is immediate, because an admin vouches for the new address. The address must be free, the change is recorded in the activity log, and the old address gets a notice.
- **Set password** (under **Security**): set a new password directly (at least 10 characters), besides sending a reset link. Both ask you to confirm it is you first, and so does an address change and a two-factor reset. The user is signed out everywhere and gets a notice. Not for your own account: use **Account › Security**.
- **Project roles** (under **Access**): change the user's role in each project (built-in, that project's custom roles and its organization's roles), remove them from a project, or **Add to project** with a role. A project keeps at least one owner, and the server's message says what to do. A user who has not set a password yet gets a project invitation instead. Memberships with an organization role carry an **Organization** badge.
- **Bulk add:** tick several users in the list, then **Add to project with role…** ([Bulk changes in Server admin › Users](members.md#in-server-admin--users)).
- **Organizations**: the user's organizations with the organization role. Change it, remove them, or **Add to organization**. Removing someone from an organization removes their memberships of its projects too, so the only owner of a project there cannot be removed (`409 sole_owner`).
- **Sign-ins and sessions**: the user's sign-in history with **Show more** and **Open in Activity**. Each entry has the time, the result (signed in, failed, blocked, 2FA failed or locked), method, device, IP and location. Also the active sessions with device, IP, location, sign-in time and last activity. Sign out one session, or all of them.
- **Add user**: send an instance invitation, or create the account with a password. A new instance admin asks you to confirm it is you, and every instance admin gets a notice.
- **Disable / enable**: disabling signs the user out everywhere and blocks sign-in. Their personal agent tokens and OAuth connections stop working while the account is disabled. Personal agent tokens work again when it is enabled; an OAuth client that tried to refresh meanwhile has lost its grant and connects again. After a compromise, set a new password or send a reset link: that revokes them. Project API tokens they created keep working, so revoke those separately.
- **Make / remove instance admin**: you cannot demote or disable yourself, and the instance keeps at least one active admin. Making someone an instance admin asks you to confirm it is you, and every instance admin gets a notice.
- **Your own account**: you see your own details too, and can edit your name, email and project roles there. Removing your own admin rights, disabling and deleting yourself stay off, with the reason next to them. Ask another instance admin.
- **Reset link**: copy or email a 24-hour reset link.
- **Sign out everywhere, reset 2FA**: for compromised or lost devices. Both also revoke the person's [calendar feeds](../calendar.md). Resetting an instance admin's 2FA asks you to confirm it is you.
  - **Sign out everywhere** also revokes the person's personal agent tokens and connected apps, and emails them a notice. Over the API, `revokeAgentAccess: false` signs out the sessions only.
  - **Set password…** revokes them too. Resetting 2FA does not (a lost device is not a stolen account).
  - Both list the project, organization and instance tokens the person created, which stay: revoke any you do not know.
- **Delete**: removes the account and its memberships. If the user is the only owner of a project, you have to confirm (`?force=true`).

Managing users is Studio only. An agent with an instance admin's personal agent token lists and reads users with `call_api` `GET /v1/instance/users` ([MCP tools](../../reference/mcp-tools/instance.md#users)). Every change (roles, renaming, disabling, passwords, sign-outs, deleting) answers `403 studio_only`, and so do reads of a user's sign-ins and sessions ([Agent boundaries](../../reference/permissions.md#agent-boundaries)).
