---
updated: 2026-12-24
---

# Emails reference

Every email Separe sends: when, to whom, through which transport, and how to stop it. The rules every new email follows are under [Conventions](#conventions). To set up sending, read [Email](../self-hosting/email.md).

**On this page**

- [Conventions](#conventions)
- [Notification settings](#notification-settings)
- [One-click unsubscribe](#one-click-unsubscribe)
- [Daily digest](#daily-digest)
- [Inventory](#inventory)

## Conventions

Every email Separe sends follows these rules, and so does a new one.

### Subject

- Sentence case. The event first, then the thing, then the place after ` · `: `Automation failing: Lead routing · Demo site`.
- The place is the project, the organization or the server's host. Account emails name Separe instead: `Reset your Separe password`.
- No `[Separe]` prefix (the sender name says it), no trailing period, no emoji. Keep it under about 70 characters before the place.
- Never a value the recipient may not read: no private document titles, no submitted data.
- The subject shows in the email log to everyone with `email:read`: keep anything that names content (a task title, a document title) out of it, and put it in the body only for recipients who may read that content.

### One action, one link

- One button: the screen where the person acts. Its link is spelled out under the button and in the plain-text part.
- Studio links are absolute and name the dataset: `<public URL>/admin/p/<project>/<dataset>/<screen>/…`.
- Only account emails carry sign-in links (invitations, password resets, email changes, magic links). They are marked sensitive: their bodies are not kept in the log.

### Plain English

- The heading says what happened. The first paragraph says who did what, where. The second says what to do, if anything.
- The footer says why the person gets the email and, for mail they can turn off, links to its [one-click unsubscribe](#one-click-unsubscribe) page and to Account › Notifications.
- English, left to right, no jargon, no internal ids unless the person needs them to act.

### The layout

- Every email uses the built-in layout (`src/email/templates.ts`): plain text plus HTML, light and dark, 320 to 600 px wide.
- Project mail carries the project's [brand](../guides/branding.md) (name and logo), accent colour and footer. Server and organization mail carries Separe's.
- A new template gets a snapshot in `test/fixtures/email/` (`test/email-templates.test.ts`).

### Details

The top of an email says what happened and what to do. Under the button, a quieter **Details** block lists the technical facts: when, which account, who did it and from where. Every template takes it as `details` (a list of `{ label, value }`). Account and security emails fill it; other mail can use it the same way.

- **HTML:** a small "Details" heading and a two-column table, label and value, readable in dark mode and at 320 px.
- **Plain text:** a `Details` line, then one aligned `Label: value` line per row.
- **Values** are escaped, kept on one line and cut at 300 characters. A hostile user agent or app name cannot add markup or lines.
- **Only known facts.** A row whose value is unknown is left out. Nothing is looked up over the network.

The rows, in this order, where they apply:

- **When:** the time in the recipient's zone (Account › Notifications, else the one zone their projects share) and in UTC. UTC alone when no zone is known.
- **Account:** the address the email is about.
- **Done by:** the person (an administrator is marked as one), the agent acting for them, the API token, or the command that sent it.
- **Via:** the Studio, MCP, the API or the command line, with the client's name for MCP and the API.
- **Sign-in method:** password, sign-in link by email, with a two-factor code or a recovery code.
- **Rows of the email:** for example the connected app, its reach and whether it can administer.
- **Device:** browser and operating system from the user agent ("Firefox on macOS", "Safari on iOS (phone)", "Unknown browser").
- **IP address:** the client address, read the way the activity log reads it ([`SEPARE_TRUSTED_PROXIES`](../self-hosting/security.md#trusted-proxies)).
- **Location:** the country, from a trusted proxy's geo header or the local GeoIP database (`SEPARE_GEOIP_DB`). Left out without either.
- **Server:** the server's public URL.

The raw user agent is not a row: **Device** says it in words.

Where the request came from (device, IP address, location) is shown only to the person whose account it is, for a request made on that account: their own change, a sign-in, a link asked for their address. Mail about someone else's act (an administrator's change, a new admin token told to the administrators, an invitation) says who did it and through what, not from where. Test emails name the transport and the sender, not who asked.

The helpers are in `src/email/details.ts`: `accountDetails()` builds the rows of an email sent during a request, `emailDetails()` from explicit facts.

### Mail or in-app only

Send an email when:

- the person must act and is probably not in the Studio: an invitation, an assignment, an approval waiting, a mention;
- something failed or will fail without action: a failing automation, a failed backup, a disk almost full, a quota near its limit, a token about to expire;
- an account changed: a password, an email address, two-factor authentication.

Keep it in the Studio only (Activity, the Inbox, the dashboard) when:

- it is routine: a publish, an edit, a run that worked;
- the person did it themselves: never email someone about their own action;
- the person is already where it shows, and nothing is waiting for them.

A notice to a person is sent only to an active account with a valid email address. The local owner of command-line work (an address ending in `@separe`) and accounts with an invalid address get nothing by mail: their notifications stay in the Studio. Comment, discussion, page mention and note emails follow the same rule.

### Opt-out and digest

- Mail to a **person** about their work (assignments, approvals, alerts that name them, mentions and comments) can be turned off per person and kind in **Account › Notifications**. It is on by default. See [Notification settings](#notification-settings).
- A sender sends through `notifyPerson()` (`src/email/notices.ts`). It checks the person's switch (`deliveryOf(app, userId, kind)`, `src/email/notifications.ts`) right before it sends, holds the notice for the [daily digest](#daily-digest) when the person chose it, and adds the [unsubscribe link](#one-click-unsubscribe). A sender that cannot use it calls `deliveryOf()` and `optOut()` itself. A new kind is added to `NOTIFICATION_KINDS`, named `<area>.<event>`.
- Every email a person can turn off carries `List-Unsubscribe` and `List-Unsubscribe-Post` (RFC 8058) and the same link in its footer. Nothing else carries them.
- No opt-out: account and security emails, invitations, and mail to addresses an admin typed in (a form's notification list, analytics alert addresses). Those are changed where they are configured.
- Mail goes only to people who can read what it is about, checked for the recipient at send time (roles, type scopes, private datasets and types), never for the sender. Comment emails (comment mentions and replies) exist for document types that turn comments on, and for the discussion of a [note](../guides/notes.md), with comments on or off. Page mention emails do not need comments.
- The digest holds only kinds that can wait (`DIGEST_KINDS`). Alerts, reminders with a deadline, security and account mail always go out at once. Otherwise batch: one email per action (assigning ten submissions sends one email), one per failing streak, one per episode of a condition.

### Deduplication

Every send carries an idempotency key (`app.email.send({ idempotencyKey })`). A second send with the same key returns the first message. Keys are unique per project (server mail: per server) and live as long as the log rows.

- **An event:** `<kind>:<object id>:<recipient>`, once per event and recipient.
- **A failing streak:** once when it starts. Nothing more until it recovers.
- **A condition** (disk, quota, certificate, site address): once per episode. A new episode starts only after the condition cleared, and a condition mails at most once a day however often it clears and comes back (a flapping check opens its episode quietly). Measure what the condition is about: a disk per host and directory (several hosts can share one database), a quota per organization. An episode whose email could not be logged is sent again on the next check.
- **A reminder** (token expiry, an approval about to time out): once per object and deadline.
- **State that must outlive the email log** (which streak, release or reminder was mailed) lives in the database: a column of the row it is about (`webhooks.failing_notified`, `automation_tasks.reminded_at`) or a `notice:*` instance setting, claimed with one conditional write so that several server processes mail once between them. The log's idempotency key is the second line of defence.
- **Chatty sources** (comments, discussions): at most one email per person and thread (or discussion) in 15 minutes. Later events in that window stay in-app.

### Levels and transports

- **Account emails** (sign-in links, security notices, invitations to a project or the server): the server's transport (Server admin › Email), sensitive, never suppressed or sandboxed. Logged in Server admin › Message log; project invitations under the project, source `invite`.
- **Organization invitations and notices:** the organization's transport when it has one, else the server's. Logged with the account emails.
- **Server notices** (backups, disk space, expiring tokens of the server and of people): the server's transport, source `system`. Logged in Server admin › Email.
- **Project mail** (work notifications, alerts, form notifications, automations, plugins): the project's transport (its own, else its organization's, else the server's), its sandbox, suppressions and hourly rate limit. Logged in the project's email log.

Sources in the log: `account`, `invite`, `test`, `resend`, `system` (server and organization notices), `notification` (mail to a person about their work, and the daily digest), `form`, `alert`, `analytics`, `automation`, `plugin`.

Organization administrators see their organization's own mail (invitations, test emails, quota and token notices) in **Organization settings › Email**, under the transport settings: `GET /v1/organizations/:oid/email/messages[/:id]`, MCP `list_email_messages` and `get_email_message` with `scope: "organization"`. The rules of the project log apply: recipients are masked where the body is hidden, and an invitation's body (a sign-in link) is never shown to an agent. Each project's mail stays in that project's log.

## Notification settings

A person's email switches, one per kind. Every kind is on until the person turns it off.

- **Studio:** Account › Notifications.
- **HTTP:** `GET /v1/auth/notifications` lists the kinds with their state. `PATCH /v1/auth/notifications` with `{ "email": { "tasks.approval": false } }` changes the kinds named (`true` turns one on again). The same `PATCH` sets the [daily digest](#daily-digest): `digest`, `digestHour` and `timeZone`.
- **MCP:** `call_api` on the same routes (`GET` and `PATCH /v1/auth/notifications`), with a credential that acts for the person: a personal agent token or an OAuth connection ([MCP tools](mcp-tools/automations-and-analytics.md#email)). Changing them needs a credential with at least one write permission; a read-only one is refused (`403`), and project, organization and instance tokens act for nobody. "Ask before every change" holds the change for a person.
- **Email:** the unsubscribe link at the bottom of each email turns that kind off ([One-click unsubscribe](#one-click-unsubscribe)).
- **Activity:** each change is recorded as `user.notifications_updated` (from the Studio, or with `via: mcp` and the credential); an unsubscribe link as `user.unsubscribed`. "See as another user" cannot read or change them.

The kinds:

- `submissions.assigned`: form submissions someone assigns to you.
- `tasks.approval`: an automation waits for your approval, and one reminder a day before it times out; an agent's call that its connection holds waits for you, in a project's Inbox or as an administrator of its organization or of the server.
- `automations.alert`: an automation that names you or your role keeps failing, or was paused.
- `publishing.failed`: a publish you scheduled (a document or a release) failed.
- `review.waiting`: a new task waits for your decision ([Inbox](../guides/inbox.md#what-notifies-you)). Approval steps, held MCP calls and failed schedules have their own emails and add none.
- `review.requested`: someone asks you to review a document.
- `review.decided`: someone approved or rejected the [review before publishing](../guides/approvals.md#approve-or-reject) you requested.
- `review.reminder`: a task you may decide expires within a day, or waited longer than the project's reminder time. Not in the digest.
- `agents.escalated`: an AI agent asks for a person.
- `agents.goals`: a standing goal of an agent found issues.
- `automations.failed`: an automation run you made failed after its retries (else the project's admins). Not sent to a person who got the automation's alert email for the same run.
- `automations.message`: an automation's **Notify people in the Studio** step names you or your role ([Automations: steps](../guides/automations/flows.md#steps)).
- `views.matched`: a document entered a saved view you follow.
- `agents.run`: an AI agent run you started waits for an approval, failed, or finished with changes or proposals, or acted on its own and reports it ([Custom AI agents](../guides/custom-agents.md#notifications-and-webhooks)).
- `tokens.expiring`: a token you created expires in 7 days.
- `organizations.quota`: organization administrators only. Storage or API requests near the quota.
- `organizations.backups`: organization administrators only. A backup of a project by the organization's policy failed or is late.
- `organizations.signins`: organization administrators only. Many failed sign-ins against a member's account.
- `webhooks.failing`: people who administer a project (owners and admins, organization administrators, instance admins). A webhook has failed for 24 hours.
- `server.alerts`: instance admins only. A failed server backup, a disk almost full, the site's certificate about to expire, the site address no longer pointing at the server.
- `server.signins`: instance admins only. Many failed sign-ins on the server or against one account.
- `server.security`: instance admins only. A newer Separe release fixes security issues.
- `server.updates`: instance admins only. An update through the [updater](../self-hosting/updater.md) finished: updated, rolled back, stopped before it changed anything, or failed.
- `comments.mention`: someone mentions you in a comment ([Comments](../guides/comments.md)).
- `comments.reply`: someone replies in a comment thread you wrote in.
- `content.mention`: someone mentions you in the text of a page ([Mentions of people](../guides/notion-style-pages/connected-pages.md#mentions-of-people)).
- `discussions.reply`: a new reply in a project discussion you follow ([Discussions](../guides/discussions.md#follow-unread-and-notifications)).
- `discussions.mention`: someone mentions you in a project discussion.
- `notes.updated` (**Note changes**): a note you subscribe to changes (saves in a row are one email) or gets a comment ([Notes](../guides/notes.md#subscribers)).
- `notes.reminder`: a reminder on a note you subscribe to is due. Never held for the digest.

## One-click unsubscribe

Every email a person can turn off (the kinds above) has an unsubscribe link: in the footer, and in the headers mail apps show as an Unsubscribe button.

```text
List-Unsubscribe: <https://cms.example.com/v1/email/unsubscribe/<token>>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
```

- **The link** names one person and one kind (or `digest`: every kind of the person's daily digest; or `digest:<id>`: one [defined digest](#defined-digest)). It is signed with a key derived from the server secret (`SEPARE_SECRET_KEY`, else `<data>/secret.key`). It does not expire. A link changed to another person or kind does not work.
- **Opening it** (`GET`) shows a page with an **Unsubscribe** button and changes nothing, so mail scanners and link previews that fetch links unsubscribe nobody.
- **Unsubscribing** is a `POST` to the same address: the button, or the mail app's one-click request (RFC 8058, body `List-Unsubscribe=One-Click`). No session or CSRF token is needed: the signed link is the authority. The kind is turned off and `user.unsubscribed` is recorded with the kind. The change is one atomic write, so it never overwrites a change saved in the Studio at the same moment.
- **A link that does not work** answers `404 invalid_unsubscribe_link`. Only such links count toward a limit of 30 a minute per address (`429 rate_limited`), per server process. A valid link always works, also from an address over the limit: mail apps send many one-click requests from a few addresses.
- **Turning it on again:** Account › Notifications.
- **Who else sees the link:** nobody. Every email log (project, organization, server; HTTP and MCP) shows the body, its headers and the debug transcript with the token replaced by `[redacted]`. The server log (the `log` transport) and the firewall's decision log never keep it either. The [sandbox](../self-hosting/email.md) leaves the link and the headers out of the copies it sends to test addresses.
- **Never on** account and security mail, invitations, and mail to typed-in addresses.

## Daily digest

A person can get the kinds that can wait as one email a day instead of one email each: Submission assignments, approvals waiting, comment mentions and replies, page mentions, discussion replies and mentions, and note changes and comments (`DIGEST_KINDS`).

- **Turn it on:** Account › Notifications, **Send: In the daily digest** for a kind. Over HTTP: `PATCH /v1/auth/notifications` with `{ "digest": true }` (every kind it can hold) or `{ "digest": { "comments.mention": true } }`. Over MCP: `call_api` on the same route with the same fields.
- **The default:** every kind goes out at once until the person chooses the digest for it.
- **When:** at `digestHour` (default 8, 0 to 23) in the person's `timeZone`. Without one, the time zone the person's projects share (when they all set the same one), else UTC. The Studio stores the browser's time zone when a person first turns a digest on.
- **What it holds:** every notice of those kinds since the last digest, newest first, at most 40 listed (the rest are counted). Each item links to its screen.
- **Days** are counted by the calendar in the time zone: on the day the clocks change (23 or 25 hours) the digest still comes once, at its hour.
- **Approvals with a deadline** wait for the digest only when it comes at least 6 hours before the deadline; otherwise the email goes out at once (an approval that times out in an hour never waits).
- **Checked again when it goes out:** a kind turned off since, a project the person left, a dataset they may no longer read, a submission assignment of a form whose submissions they may no longer read, an approval that was decided, expired or is past its deadline are dropped. A document they may no longer read is not named. Nothing left: nothing is sent. A disabled account gets nothing.
- **Never in the digest:** alerts, approval reminders, security and account mail.
- **Delivery:** the server's transport, source `notification`, tag `notifications.digest`, logged in Server admin › Email. Subject: `Daily digest: 5 notifications · <host>`: no project or document.
- **Deduplication:** held notices live in `notification_digest`, once per event and person. A digest claims the notices before its time with one write, so of several server processes exactly one sends. Its idempotency key is the person and that time, so a run that stopped after sending sends nothing twice. Sent notices are deleted after 7 days.
- **Unsubscribe:** the digest's link turns off every kind it holds.

## Inventory

Every email Separe sends, by level: account emails, server and organization notices, and project mail. Each item says when it is sent, to whom, how, and how to stop it.

Templates live in `src/email/templates.ts`; the tag is what the log and the provider see.

### Account emails

Sent through the server's transport (Server admin › Email), except organization invitations. Never suppressed or sandboxed. No opt-out: they protect the account or carry a sign-in link.

Unless an item says otherwise, the transport is the server's and the email is logged in Server admin › Email with source `account`.

#### Invitation to a project

- **Trigger:** an admin invites an address (`POST /v1/projects/:pid/invitations`, MCP, the Studio), or resends it.
- **Recipients:** the invited address.
- **Template:** `inviteEmail`, tag `invite`. Subject: `You're invited to <project> on Separe`.
- **Link:** the accept page with a one-time ticket (`/admin/accept#ticket=…`, the ticket in the fragment), valid 7 days.
- **Sensitive:** yes, a sign-in link.
- **Rate limit:** at most 5 new invitations per address and project an hour, and 3 resends of one invitation an hour. Counted in the email log, so every server process sees the same count, by the address without case and `+tag` (`Ann+1@x.test` is `ann@x.test`). Over it: `429 rate_limited` with `Retry-After`. Inviting again replaces the pending invitation.
- **Email log:** the project's log, source `invite`. Only project admins see the body.

#### Invitation to the server

- **Trigger:** an instance admin invites a person without a project (Server admin › Users).
- **Recipients:** the invited address.
- **Template:** `inviteEmail`, tag `invite`. Subject: `You have been invited to Separe`.
- **Link, sensitive, rate limit:** as for a project invitation (per address on the server).
- **Email log:** Server admin › Email, source `invite`.

#### Invitation to an organization

- **Trigger:** an organization administrator invites a new address.
- **Recipients:** the invited address.
- **Level and transport:** the organization's transport when it has one, else the server's.
- **Template:** `inviteEmail`, tag `invite`. Subject: `You're invited to <organization> on Separe`.
- **Link, sensitive, rate limit:** as for a project invitation (per address and organization).
- **Email log:** Server admin › Email, source `invite`, with the organization.

#### Password reset

- **Trigger:** "Forgot password?" (`POST /v1/auth/forgot-password`). An unknown or disabled address gets nothing, and the answer is the same.
- **Recipients:** the account's address.
- **Template:** `resetEmail`, tag `reset`. Subject: `Reset your Separe password`.
- **Link:** `/admin/reset#ticket=…` (the ticket in the fragment), works once, 1 hour.
- **Sensitive:** yes.
- **Rate limit:** 5 requests per IP in 15 minutes, 3 per address an hour.

#### Sign-in link (magic link)

The [magic link](../guides/sign-in-methods.md) sign-in method.

- **Trigger:** a person asks for a link on the sign-in page (`POST /v1/auth/magic-link`), or an instance admin with **Send me a sign-in link** in Server admin › Sign-in methods. An unknown, disabled or not yet activated address gets nothing, and the answer is the same.
- **Recipients:** the account's address.
- **Level and transport:** server. Not sent while the server has no transport that sends (the request answers `503 magic_link_unavailable`).
- **Template:** `magicLinkEmail`, tag `magic-link`. Subject: `Sign in to Separe`. The body names the server's host and the browser that asked ("Firefox on macOS").
- **Link:** `/admin/sign-in/link#ticket=…` (the token in the fragment), works once, 15 minutes, only in the browser that asked.
- **Sensitive:** yes. No unsubscribe link or `List-Unsubscribe` header. The email log never keeps the body, not even in the dev inbox or after a failure (it cannot be resent), and transcripts, logs and the log view show the link as `[redacted]`. The dev inbox prints it to the server log, for local development.
- **Rate limit:** 5 requests per address and network in 15 minutes (20 a day), 20 per network (100 a day; IPv6 by /64): `429 rate_limited` with `Retry-After`. At most 10 emails an hour and 30 a day to one address: past that the answer is the same and nothing is sent, except to a browser that signed in to the account here before. Kept in the database, also for unknown addresses.
- **Retries:** none. The queued copy holds the link redacted from the start; a send that fails is not retried (ask for a new link).

#### Confirmation link (step-up)

"Confirm it's you" ([step-up confirmation](../self-hosting/security.md#step-up-confirmation)).

- **Trigger:** a person signed in to the Studio chooses **Email me a confirmation link** in a confirmation dialog (`POST /v1/auth/step-up/link`).
- **Recipients:** the person's own address.
- **Template:** `stepUpEmail`, tag `step-up`. Subject: `Confirm it's you on Separe`. The body names the change (restore a server backup, change two-factor authentication…).
- **Link:** `/admin/step-up#ticket=…`, works once, 10 minutes, only in the browser and session that asked; it confirms that session for 5 minutes.
- **Sensitive:** yes, like a sign-in link: no unsubscribe, the body never kept, the link redacted everywhere, no retries.
- **Rate limit:** 3 per session in 10 minutes, 10 per person a day.

#### Confirm the address of a first single sign-on

For a provider that [does not vouch for the address](../guides/single-sign-on.md#an-address-your-provider-does-not-vouch-for).

- **Trigger:** the first sign-in of a new person, or of somebody whose invitation nobody opened.
- **Recipients:** the address the provider sent, only at a verified domain of the organization, and only when the person may join.
- **Template:** `ssoConfirmEmail`, tag `sso-confirm`. Subject: `Confirm your address for <organization> on Separe`.
- **Link:** `/admin/sign-in/sso#confirm=…`, works once, 15 minutes, only in the browser that signed in at the provider.
- **Sensitive:** yes, like a sign-in link: no unsubscribe, the body never kept, the link redacted everywhere, no retries.
- **Rate limit:** 5 an hour and 10 a day to one address, 2 an hour and 4 a day for one person of the provider.
- **Without a transport that sends:** no email; the sign-in is refused, and the administrators see why.

#### Password reset link from an admin

- **Trigger:** an instance admin creates a reset link for a user and chooses to email it.
- **Recipients:** the user.
- **Template:** `resetEmail` with `byAdmin`, tag `reset`. Subject: `Reset your Separe password`.
- **Link:** `/admin/reset#ticket=…` (the ticket in the fragment), works once, 24 hours.
- **Sensitive:** yes.
- **Rate limit:** none beyond the admin's own action.

#### Email change confirmation

- **Trigger:** an instance admin changes their own address (`POST /v1/auth/email`).
- **Recipients:** the new address.
- **Template:** `emailChangeEmail`, tag `email-change`. Subject: `Confirm your new email address`.
- **Link:** `/admin/confirm-email#ticket=…` (the ticket in the fragment), 24 hours.
- **Sensitive:** yes.
- **Rate limit:** the password is asked again (10 failures in 15 minutes).

#### Email change notice

- **Trigger:** the same request, to the old address.
- **Recipients:** the current address.
- **Template:** `emailChangeNoticeEmail`, tag `email-change-notice`. Subject: `Your Separe email address is changing`.
- **Link:** Account › Sessions (`/admin/account/sessions`).
- **Sensitive:** no sign-in link; kept as account mail.

#### Security notices

- **Trigger:** one of: a [new sign-in](#new-sign-in), a password reset with a link, a password changed by its owner, a password set by an admin, an address changed by an admin (sent to the old address), two-factor authentication turned on or off, two-factor authentication reset by an instance admin, 3 or fewer recovery codes left after one was used, and a change or reset of the server's email transport in Server admin › Email. **Sign out everywhere** (your own, and an admin's when it revoked agent credentials), a new personal agent token, a new OAuth connection, and a project, organization or instance token made from the person's session.
- **Recipients:** the account's address. The email transport notice goes to every active instance admin, through the transport that was in place before the change.
- **Template:** `securityNoticeEmail`, tag `security-notice`. Subject: `Security notice: <what happened>`.
- **Body:** a reset, a password change and sign out everywhere name the personal agent tokens and connected apps they revoked, and list the project, organization and instance tokens the person created, which they keep ([Account recovery](http-api/ai.md#account-recovery)).
- **Details:** when, the account, who did it and through what. A change the person made, a reset with a link and a new token or connection add where it came from: device, IP address and location. A new token or connection names the token or app, its reach and whether it can administer. See [Details](#details).
- **Link:** Account › Sessions (`/admin/account/sessions`); Account › Connections (`/admin/account/connections`) for a new token or connection.
- **Sensitive:** no sign-in link; kept as account mail.
- **Rate limit:** follows the action (each needs the password or an admin).

#### Two-factor reminder

An administrator asks someone to set up two-factor authentication ([required by policy](../guides/access-control/accounts.md#two-factor-authentication-required-by-policy)).

- **Trigger:** **Send a reminder** or **Remind everyone** on a two-factor policy page, or `POST …/two-factor/reminders` (agents: `call_api`).
- **Recipients:** each chosen person without two-factor authentication, at most once a day.
- **Template:** `twoFactorReminderEmail`, tag `two-factor-reminder`. Subject: `Set up two-factor authentication by <deadline>` while a policy requires it, `Please set up two-factor authentication` otherwise.
- **Body:** who requires it and the deadline (a date in UTC), or who asks; the steps.
- **Link:** Account › Security (`/admin/account/security`).
- **Opt-out:** none. Reminders about account security cannot be turned off.

#### New sign-in

A security notice when someone signs in to the Studio from a device the account has not signed in from before.

- **Trigger:** a successful sign-in with any method (password, sign-in link, with or without two-factor authentication) whose device is new for the account.
  - **Device:** the browser family and operating system from the user agent ("Chrome on macOS"). A browser update does not make a device new.
  - **Network:** the IPv4 /24 or IPv6 /48 of the client address ([`SEPARE_TRUSTED_PROXIES`](../self-hosting/security.md#trusted-proxies) applies). A new network alone sends no notice: addresses change too often. The notice says when the network is new too.
- **Not sent:**
  - for a known device on a new network;
  - for the first sign-in of an account;
  - for first-run setup, an accepted invitation and the sign-in after a site address change;
  - from a browser that signed in to the account here before (the known-browser cookie, valid 180 days, until a password reset or sign out everywhere), wherever it is now;
  - more than once a day per account and device.
- **Recipients:** the account's address.
- **Template:** `securityNoticeEmail`, tag `security-notice`. Subject: `Security notice: New sign-in to your Separe account`. The body names the server, the device and the country, and says what is new. If it was not the person: change the password (it signs out the other sessions) and sign out unknown sessions in Account › Sessions.
- **Details:** when, the account, the sign-in method, what is new for the account (the device, or the device and the network), device, IP address, location and server ([Details](#details)).
- **Link:** Account › Sessions (`/admin/account/sessions`).
- **Opt-out:** none, like every security notice.
- **What is remembered:** each account's devices and networks, as keyed hashes, in the table `sign_in_devices`, with the last notice per device. Entries not seen for 400 days are deleted. An account without entries (a server upgraded to this version) first learns its open sessions and the sign-ins the activity log keeps.
- **Sign-in history:** the sign-in records `newDevice`, `newNetwork` and `notice` ([Sign-in history](http-api/accounts.md#sign-in-history)).
- **Never blocks a sign-in:** the check and the email run after the password check. A failing transport leaves the sign-in as it is; the email log shows the failure.

#### Test email of the server

- **Trigger:** Server admin › Email › Send test, `update_settings { scope: "instance", section: "email" }` with `testTo`, `separe-server doctor --send-test`.
- **Recipients:** the address given.
- **Level and transport:** server (or the unsaved transport being tested).
- **Template:** `testEmail`, tag `test`. Subject: `Test email from Separe`.
- **Link:** none.
- **Rate limit:** 10 test emails per 10 minutes.
- **Email log:** Server admin › Email, source `test`. Test emails are never retried.

#### Test email of an organization

- **Trigger:** Organization settings › Email › Send test.
- **Recipients:** the address given.
- **Level and transport:** the organization's transport.
- **Template:** `testEmail`, tag `test`. Subject: `Test email from <organization>`.
- **Rate limit:** 10 per 10 minutes per organization.
- **Email log:** Server admin › Email, source `test`.

### Server and organization notices

Source `system`, logged in Server admin › Email. Sent through the server's transport unless an item says otherwise. Each person can turn them off in Account › Notifications.

#### Server backup failed

- **Trigger:** a server backup fails, the first failure of a streak, while **Email instance admins when a backup fails** is on in Server admin › Backups › Settings › Alerts.
- **Recipients:** every active instance admin.
- **Template:** `serverBackupFailedEmail`, tag `backups.failed`. Subject: `Server backup failed · <host>`.
- **Link:** Server admin › Backups › History.
- **Opt-out:** the server-wide switch in Server admin › Backups › Settings › Alerts; per person, `server.alerts`.
- **Deduplication:** once per failing streak; key `backup-failed:<run>:<user>`.

#### Disk almost full

- **Trigger:** the hourly check of each server process finds the disk of its data directory under 2 GB or under 10% free (the `doctor`'s warning). The episode ends at 3 GB and 12% free.
- **Recipients:** every active instance admin.
- **Template:** `diskLowEmail`, tag `server.disk`. Subject: `Disk almost full: <free> left · <host name>`; the body names the host, the server's address and the directory.
- **Link:** Server admin › Database & storage (sizes by area).
- **Opt-out:** `server.alerts`.
- **Deduplication:** once per episode, host and directory: several hosts on one database each report their own disk once. Processes on the same host share the episode.

#### Many failed sign-ins

- **Trigger:** the [alert on failed sign-ins](../self-hosting/security.md#alert-on-failed-sign-ins): 30 failures on the server or 15 against one account in 10 minutes, by default.
- **Recipients:** every active instance admin. For an account of a member, also the active administrators of each organization the person is in, except those who got the server's notice about it.
- **Level and transport:** server; to an organization's administrators, the organization's transport when it has one.
- **Template:** `signInAlertEmail`, tag `server.signins` or `organizations.signins`. Subject: `42 failed sign-ins in 10 minutes · <host>` or `15 failed sign-ins in 10 minutes against one account · <host or organization>`.
- **Link:** the sign-ins in Server admin or in Organization settings, filtered to those attempts.
- **Opt-out:** the server-wide switch in Server admin › Live traffic › Sign-ins › Settings; per person, `server.signins` and `organizations.signins`. Not in the digest.
- **Deduplication:** once an hour for the server and for each account; at most 20 accounts an hour per organization, and 20 for the server.

#### Token expires soon

- **Trigger:** the hourly check finds a token that expires within 7 days: a personal agent token, a server (instance) token, an organization token. A token made to live 7 days or less is left out: its expiry is no news. Project tokens do not expire.
- **Recipients:** the owner of a personal token; who created a server or organization token, while they are still an instance admin or an administrator there, else every instance admin or organization administrator. Disabled accounts and suspended organizations get nothing.
- **Level and transport:** server; organization tokens through the organization's transport.
- **Template:** `tokenExpiringEmail`, tag `tokens.expiring`. Subject: `Token expires on <date>: <label> · <place>`.
- **Link:** Account › Connections, Server admin › Security › API, or the organization's API settings.
- **Opt-out:** `tokens.expiring`.
- **Deduplication:** once per token and expiry date.

#### Organization quota near its limit

- **Trigger:** the hourly check finds an organization's storage or this month's API requests at 90% of its quota. The episode ends under 80% (API requests: in the next month).
- **Recipients:** the organization's active administrators.
- **Level and transport:** the organization's transport when it has one, else the server's.
- **Template:** `quotaNearEmail`, tag `organizations.quota`. Subject: `Storage quota at 92% · <organization>`.
- **Link:** the organization's Usage page.
- **Opt-out:** `organizations.quota`.
- **Deduplication:** once per episode and quota.

#### Organization backups need attention

- **Trigger:** the hourly check finds projects whose backup by the organization's [backup policy](../guides/organization-backups.md) failed or is late.
- **Recipients:** the organization's active administrators. None while the organization is suspended.
- **Level and transport:** the organization's transport when it has one, else the server's.
- **Template:** `organizationBackupsEmail`, tag `organizations.backups`. The body lists the projects with their errors.
- **Link:** Organization settings › Backups.
- **Opt-out:** `organizations.backups`.
- **Deduplication:** once per project until it is backed up again; one email per organization and hour.

#### Agent call waiting

- **Trigger:** an agent's call waits for approval (its connection's policy, an approval rule, or a call that always needs a person): in a project's Inbox ([Approvals](../guides/ai-agents.md#approvals)), or outside projects at an organization or the server ([Approvals outside projects](../guides/approvals.md#approvals-outside-projects)).
- **Recipients:**
  - A project's call: the project's active members and its organization's administrators who may decide it in All tasks (they read the call's dataset and type and have the permission the tool needs); the active instance admins when none of them may.
  - An organization's call: its active administrators, or everyone who may decide it when there are too few of them. An approval rule narrows both to the people it names.
  - A server call: the active instance admins.
  - The agent's own person is one of them when they may decide it.
- **Level and transport:** the project's transport and brand for a project's call, the organization's transport for an organization's call, else the server's.
- **Template:** `agentCallWaitingEmail`, tag `tasks.approval.agent`. Subject: `Approval waiting: <tool> · <project>` (or `· <organization>`, `· Server admin`).
- **Link:** the project's All tasks › Requests, or the request on the Inbox page outside projects.
- **Private data:** the agent's name, the tool's title and the deadline. Never the call's arguments.
- **Opt-out:** `tasks.approval`.
- **Deduplication:** once per request and person.

#### Daily digest

- **Trigger:** the `digests` job (every 15 minutes) finds a person whose digest hour has passed and who has held notices from before it. See [Daily digest](#daily-digest).
- **Recipients:** the person, while their account is active.
- **Template:** `digestEmail`, tag `notifications.digest`. Subject: `Daily digest: <count> notifications · <host>`.
- **Link:** each item links to its screen; the button opens the Studio.
- **Private data:** document titles only of documents the person may still read; never comment text or submitted data.
- **Opt-out:** the unsubscribe link turns off every kind the digest holds; per kind in Account › Notifications.
- **Deduplication:** once per person and digest time.
- **Email log:** Server admin › Email, source `notification`.

#### Security release

- **Trigger:** the hourly check reads the update check ([Learning about new releases](../self-hosting/deployment.md#learning-about-new-releases); at most one request a day, `SEPARE_UPDATE_CHECK=0` turns both off) and finds a newer release whose notes have a Security section. While no instance admin has an address that can get mail, nothing is marked as told: the email goes out once one has.
- **Recipients:** every active instance admin.
- **Template:** `securityReleaseEmail`, tag `server.security`. Subject: `Security release: Separe <version> · <host>`; the body names the other new releases with security fixes, and lists what each release fixes: the entries of the Security section of its notes, one line each, up to eight per release.
- **Link:** Server admin › Updates.
- **Opt-out:** `server.security`.
- **Deduplication:** once per release (`notice:security:<version>`, kept in the database); a release whose email could not be logged is tried again on the next check.

#### Server update

- **Trigger:** an update through the [updater](../self-hosting/updater.md) finished (started in Server admin › Updates). The first server process that reads the finished job records it (activity `instance.update_finished`) and sends this email, within a minute.
- **Recipients:** every active instance admin.
- **Template:** `serverUpdateEmail`, tag `server.updates`. Subject: `Separe was updated to <version> · <host>`, `The update to Separe <version> was rolled back · <host>`, `… did not start` or `… failed`. The body has the updater's message.
- **Link:** Server admin › Updates.
- **Opt-out:** `server.updates`.
- **Deduplication:** once per update (`updater:recorded:<job>`, kept in the database). Updates older than a week are not mailed.

#### Certificate expires soon

- **Trigger:** on servers set up by the install script (Caddy in front and `SEPARE_SERVER_IPS` set), the hourly check connects to the site address over TLS and finds a certificate that expires within 14 days (Caddy renews 30 days ahead, so renewing failed). The episode ends once it is valid for 21 days again. A probe that gets no certificate, or one that does not cover the host (a default or another site's certificate), concludes nothing.
- **Recipients:** every active instance admin.
- **Template:** `certificateExpiringEmail`, tag `server.certificate`. Subject: `Certificate expires in 9 days · <host>` (or `Certificate has expired · <host>`).
- **Link:** Server admin › Site address.
- **Opt-out:** `server.alerts`.
- **Deduplication:** once per episode and site host (every machine of the site sees the same certificate).

#### Site address no longer points here

- **Trigger:** on the same servers, the hourly check resolves the site address (A and AAAA) and none of the records is one of `SEPARE_SERVER_IPS` (IPv6 compared in one spelling). It counts only after the address pointed at the server once (a site behind a proxy such as Cloudflare never did) and two checks at least 50 minutes apart saw it elsewhere. A timeout or a DNS server failure says nothing either way; "no such name" counts.
- **Recipients:** every active instance admin.
- **Template:** `domainMovedEmail`, tag `server.domain`. Subject: `Site address no longer points here · <host>`; the body names the records, the machine and its addresses.
- **Link:** Server admin › Site address.
- **Opt-out:** `server.alerts`.
- **Deduplication:** once per episode, site host and machine (each machine compares its own addresses).

### Project mail

Sent through the project's transport (its own, else its organization's, else the server's), with its sandbox, suppression list and hourly rate limit (`rateLimitPerHour`, 500 by default: mail waits in the queue, nothing is dropped). The kinds the [daily digest](#daily-digest) can hold go there when the person chose it. Logged in the project's email log (Insights › Email log), with source `notification` unless an item says otherwise.

#### Defined digest

- **Trigger:** the schedule of a digest a project admin defined ([Digests](../guides/digests.md), the `notifications` module), at its hour in each recipient's own time zone, or **Send now**. Organization digests are the same, through the organization's transport and its email log; server digests go to instance admins through the server's transport. Nothing is sent while the digests are [paused](../guides/digests.md#pause-every-digest).
- **Recipients:** the people and roles the digest names, or the members who subscribed; each gets their own copy, rendered with their own access. Nobody gets an empty one unless the digest says so.
- **Template:** `definedDigestEmail`, tag `digest`. Subject: `<digest>: 12 updates · <project>` (or `3 sections` when the sections have no lists); `[Test] ` before it for a test.
- **Link:** the project in the Studio, and the links of each section's items.
- **Private data:** what the recipient may read; submission sections show counts, never submitted values.
- **Opt-out:** the digest's own unsubscribe link (`digest:<id>`) or Account › Notifications › Digests. Only the person can subscribe again.
- **Rate limit and deduplication:** one run per digest and cut-off; idempotency key `digest:<id>:<user>:<cut-off>`.
- **Email log:** source `digest`.

#### Form submission

- **Trigger:** a submission to a form with notification addresses (`notify.emails`).
- **Recipients:** those addresses (at most 50), typed in by an admin.
- **Template:** `formSubmissionEmail`, tag `form.submitted`. Subject: `New submission: <form> · <project>`.
- **Link:** the submission in Submissions, in the form's dataset.
- **Private data:** the submitted values, unless the form sets `notifyIncludeData: false`.
- **Opt-out:** the form's notification list; the addresses are not people with switches.
- **Rate limit and deduplication:** the form's rate limit; one email per submission.
- **Email log:** source `form`. The body needs read access to the submissions.

#### Submission assignment

- **Trigger:** someone assigns submissions to another person (assigning yourself sends nothing).
- **Recipients:** the assignee.
- **Template:** `submissionAssignedEmail`, tag `submissions.assigned`. Subject: `Assigned to you: <count> <form> submissions · <project>`.
- **Link:** the submission, or Submissions filtered to "assigned to me", in the dataset of the submissions.
- **Private data:** never the submitted values.
- **Opt-out:** `submissions.assigned`.
- **Deduplication:** one email per assignment action and person.
- **Email log:** source `form`.

#### Comment mention

- **Trigger:** a comment, or an edit of one, mentions a person (`<@user id>`; `workspace.comments`). The author is never emailed about their own comment.
- **Recipients:** the mentioned person, only while they may read the document (checked for them at send time). A mention of anyone else is refused when the comment is written.
- **Template:** `commentEmail`, tag `comments.mention`. Subject: `Mention from <author> · <project>`: no document, since every `email:read` holder sees subjects in the log. The body names the document and its type.
- **Link:** the document in its dataset with the comments panel open at the comment (`/admin/p/<project>/<dataset>/content/<type>/<id>?comment=<id>`).
- **Private data:** never the comment's text. The document's title only in the body, which the log shows only to readers of the document.
- **Opt-out:** `comments.mention`. The [daily digest](#daily-digest) lists every comment; the limits below are for single emails. In-app notifications (the Inbox's **Updates**) always show.
- **Deduplication:** one email per comment and person; at most one per person and thread in 15 minutes, and at most 5 from one author to one person in 15 minutes (new threads and page mention emails included). Later ones stay in-app. Authors write at most 30 comments in 10 minutes per project.

#### Comment reply

- **Trigger:** a reply in a comment thread.
- **Recipients:** the people who wrote in the thread before, except the author and anyone mentioned in the reply (they get the mention), only while they may read the document.
- **Template:** `commentEmail`, tag `comments.reply`. Subject: `Reply from <author> · <project>`.
- **Link, private data, deduplication:** as for a mention.
- **Opt-out:** `comments.reply`.

#### Discussion mention

- **Trigger:** a post in a project discussion, or an edit of one, mentions a person (`<@user id>`; `workspace.discussions`). The author is never emailed about their own post.
- **Recipients:** the mentioned person, only while they may read the project's discussions (checked again at send time). A mention of anyone else is refused when the post is written.
- **Template:** `discussionEmail`, tag `discussions.mention`. Subject: `Mention from <author> · <project>`: no discussion title, since every `email:read` holder sees subjects in the log. The body names the discussion.
- **Link:** the discussion at the post (`/admin/p/<project>/<default dataset>/discussions/<id>?post=<postId>`).
- **Private data:** never the post's text or its files.
- **Opt-out:** `discussions.mention` (**Discussion mentions**). In-app notifications (the Inbox's **Updates**) always show.
- **Deduplication:** one email per post and person; at most one per person and discussion in 15 minutes, and at most 5 from one author to one person in 15 minutes (comment emails included). Later ones stay in-app. Authors write at most 30 posts and comments in 10 minutes per project.

#### Discussion reply

- **Trigger:** a reply in a project discussion.
- **Recipients:** the discussion's followers, except the author and anyone mentioned in the reply (they get the mention), only while they may read discussions.
- **Template:** `discussionEmail`, tag `discussions.reply`. Subject: `New reply from <author> · <project>`.
- **Link, private data, deduplication:** as for a mention.
- **Opt-out:** `discussions.reply` (**Discussion replies**).

#### Page mention

- **Trigger:** a saved document adds a mention of a person to its text (`{ _type: "mention", user }`; [Mentions of people](../guides/notion-style-pages/connected-pages.md#mentions-of-people)). Only the first save with the mention (at most once per person and page a day), never the author, never in See as another user, never from a template, an import or a copy. Sent whether or not `workspace.comments` is on (page mentions are core). A scheduled publish notifies in the name of whoever scheduled it.
- **Recipients:** the mentioned person, only while they may read the document (checked when the mention is saved and again at send time).
- **Template:** `mentionEmail`, tag `content.mention`. Subject: `Mention from <author> · <project>`: no document. The body names the document and its type.
- **Link:** the page at the block the mention is in (`/admin/p/<project>/<dataset>/content/<type>/<id>?block=<key>`).
- **Private data:** never the text around the mention. The document's title only in the body.
- **Opt-out:** `content.mention` (**Page mentions**). In-app notifications (the Inbox's **Updates**) always show.
- **Deduplication:** one notification per person and document a day; at most one email per person and document in 15 minutes, and at most 5 from one author to one person in 15 minutes, comment emails included (later ones stay in the Inbox).

#### Note changed or commented

- **Trigger:** the title or text of a note the person subscribes to changed, and the note has been quiet for five minutes since (saves in a row are one notification and one email); or someone commented in its discussion ([Notes](../guides/notes.md#subscribers)). Never about the person's own changes; never for a comment that already notified them as a mention or a reply.
- **Recipients:** the note's subscribers who may still read it (checked at send time). A personal note has only its author.
- **Template:** `noteEmail`, tag `notes.updated`. Subject: `<author> updated a note · <project>` or `<author> commented on a note · <project>`. The subject names no note: every `email:read` holder sees subjects in the email log.
- **Link:** the note (`/admin/p/<project>/<dataset>/notes/<id>`, with `?comment=<id>` for a comment).
- **Private data:** in the body only: the note's title, and a short excerpt of the text or the comment. The email log shows the body only to project admins who may read the note (a personal note: its author).
- **Opt-out:** `notes.updated` (**Note changes**). The Inbox always shows them. Unsubscribe from the note to stop both.
- **Deduplication:** at most one email per person and note in 15 minutes.

#### Note reminder

- **Trigger:** a reminder on a note is due (the reminder job runs every 30 seconds). Sent once.
- **Recipients:** the note's subscribers who may read it.
- **Template:** `noteEmail`, tag `notes.reminder`. Subject: `Reminder on a note · <project>`. The body names the note and the reminder's text.
- **Link:** the note.
- **Private data:** in the body only, shown in the email log like a note change.
- **Opt-out:** `notes.reminder` (**Note reminders**). Never held for the digest. The Inbox always shows it.

#### Approval waiting

- **Trigger:** an automation reaches an `approval` step.
- **Recipients:** active members the step names (roles, custom roles, user ids or emails). When it names no member, the project's owners and admins, who may always decide; when the project has none, its organization's administrators.
- **Template:** `approvalWaitingEmail`, tag `tasks.approval`. Subject: `Approval waiting: <automation> · <project>`, never the task title.
- **Link:** the task in the Inbox, in the run's dataset.
- **Private data:** the task title (it often names the document) only in the body, and only for recipients who may read the run's document (their dataset and type access). Others get a body that says to open the Inbox.
- **Opt-out:** `tasks.approval`.
- **Deduplication:** once per task and person.
- **Email log:** source `notification`. Only project admins see the body.

#### Approval reminder

- **Trigger:** the hourly check finds an approval that is still open and times out within a day. Only approvals that wait two days or more in all: a shorter one got its first email recently.
- **Recipients:** as for [Approval waiting](#approval-waiting), checked again right before each email: once the approval is decided, nobody else is reminded.
- **Template:** `approvalReminderEmail`, tag `tasks.approval.reminder`. Subject: `Approval due tomorrow: <automation> · <project>`, never the task title.
- **Link:** the task in All tasks, in the run's dataset.
- **Private data:** as for Approval waiting: the task title only for recipients who may read the run's document.
- **Opt-out:** `tasks.approval`. Never held for the digest (it could arrive after the deadline).
- **Deduplication:** once per task (`automation_tasks.reminded_at`, claimed by one server process).

#### Webhook failing

- **Trigger:** the hourly check finds a webhook whose deliveries have failed for 24 hours: at least two failed attempts, the last one a day or more after the first of the streak, and no success between (a success ends the streak). A webhook that failed once and got no delivery since is not "failing for a day". A webhook an admin switched off is left alone; one Separe switched off after 50 failures is reported.
- **Recipients:** the project's active owners and admins with an address that can get mail; when none can be reached, its organization's administrators. Only people whose access has `admin`.
- **Template:** `webhookFailingEmail`, tag `webhooks.failing`. Subject: `Webhook failing for a day · <project>`. The body names the webhook, its dataset, since when it fails, the number of attempts and the last HTTP status.
- **Link:** the webhook's deliveries (Settings › API › Webhooks, `?hook=<id>` opens them).
- **Private data:** never the webhook's URL (it can carry a token), its headers, its secret or an error text (it can quote the URL).
- **Opt-out:** `webhooks.failing`.
- **Deduplication:** once per failing streak (`webhooks.failing_notified`, claimed by one server process). A success ends the streak; switching the webhook on again starts afresh.
- **Email log:** source `notification`. Only project admins see the body.

#### Agent run

- **Trigger:** a background run of a [custom AI agent](../guides/custom-agents.md) waits for an approval, fails, runs out of time, or finishes with changes or proposals (a run that changed nothing sends nothing).
- **Recipients:** the person who started the run. Runs started by a token or an automation send nothing.
- **Template:** `agentRunEmail`, tag `agents.run`. Subject: `<agent> waits for an approval · <project>`, `… finished`, `… failed` or `… ran out of time`.
- **Link:** the Inbox (waiting), or the run's page.
- **Private data:** the agent's name, the counts of changes and proposals, and the run's error message. Never the task or the agent's answer.
- **Opt-out:** `agents.run`.
- **Deduplication:** once per run and status (per held call while it waits).

#### Inbox notification

- **Trigger:** a notification of the [Inbox](../guides/inbox.md#what-notifies-you): a new task waits for your decision, a review request, a reminder, an agent's question or goal report, an agent that acted for you, a failed automation run, a saved view match.
- **Recipients:** the people the notification is for, only while they may read what it is about (checked for each of them when it is made).
- **Template:** `inboxEmail`, the tag is the kind (`review.requested`, `automations.failed`, …). Subjects name no document: `Review request · <project>`, `Waits for your decision · <project>`, `Still waits for you · <project>`, `An agent asks for you · <project>`, `An agent goal found issues · <project>`, `Automation run failed · <project>`, `New in a saved view · <project>`, `An agent acted · <project>`.
- **Link:** the item in the Studio (the task's view, the document, the run, the automation).
- **Private data:** the notification's line in the body (it names the document), never the content.
- **Opt-out:** the kind. `immediate`, `daily` (the [daily digest](#daily-digest), except `review.reminder`) or `off`; the Inbox always shows it.
- **Deduplication:** once per notification and person (a stable key per task, run or document).

#### Scheduled publish failed

- **Trigger:** a scheduled publish or unpublish of one document fails, or a scheduled release fails to publish.
- **Recipients:** the person who scheduled the document or the release, while they are a member who reads the dataset. A schedule made by a token sends nothing.
- **Template:** `publishFailedEmail`, tag `publishing.failed`. Subject: `Scheduled publish failed: <document or release> · <project>`.
- **Link:** All tasks › Planned publishing, or the release.
- **Private data:** the document's title and the error only when the recipient may read the document; otherwise "a document" and no error.
- **Opt-out:** `publishing.failed`.
- **Deduplication:** once per schedule and time.

#### Automation failure alert

- **Trigger:** an automation with `settings.alerts` fails `afterFailures` times in a row.
- **Recipients:** active members named by role or user in `settings.alerts.notify` who can open automations (`automations:read`). Validation warns about members who cannot (`member_cannot_read_automations`).
- **Template:** `automationAlertEmail`, tag `automation.alert`. Subject: `Automation failing: <automation> · <project>`.
- **Link:** the failed run.
- **Opt-out:** `settings.alerts.notify.email: false` for everyone; per person, `automations.alert`.
- **Deduplication:** once per failing streak.
- **Email log:** source `alert`. The body needs `automations:read`.

#### Automation paused

- **Trigger:** an automation stops because the person whose access it runs with lost it.
- **Recipients:** the project's active owners and admins.
- **Template:** `automationPausedEmail`, tag `automation.paused`. Subject: `Automation paused: <automation> · <project>`.
- **Link:** the automation.
- **Opt-out:** `automations.alert`.
- **Deduplication:** once per pause.
- **Email log:** source `alert`.

#### Analytics alert

- **Trigger:** an analytics alert rule fires or resolves, or an admin sends a test.
- **Recipients:** the addresses in the analytics alert settings, typed in by an admin.
- **Template:** `analyticsAlertEmail`, tag `analytics.alert`. Subjects: `Analytics alert: <rule> · <project>`, `Analytics alert resolved: …`, `Test analytics alert · <project>`.
- **Link:** Analytics › Settings › Alerts.
- **Opt-out:** the alert settings' address list.
- **Deduplication:** once per event, fired and resolved.
- **Email log:** source `analytics`. The body needs `analytics:read`.

#### Automation email step

- **Trigger:** an `email.send` step of an automation.
- **Recipients:** whatever the step says (at most 50).
- **Template:** `automationEmail`, tag `automation`, with the step's subject, heading, text and optional button.
- **Opt-out:** the project's suppression list; the automation decides who gets what.
- **Deduplication:** the step's stable key plus the recipient: a retried step never sends twice.
- **Email log:** source `automation`, linked to the run.

#### Plugin email

- **Trigger:** a plugin's automation step calls `ctx.email.send`.
- **Recipients:** 1 to 20 addresses the plugin passes.
- **Template:** the plugin's own text and HTML; tag `plugin:<name>`.
- **Opt-out:** the project's suppression list.
- **Deduplication:** a stable key per step pass and call.
- **Email log:** source `plugin`.

#### Test email of a project

- **Trigger:** Settings › Email › Send test, `send_test_email`.
- **Recipients:** one to five addresses given.
- **Template:** `testEmail`, tag `test`. Subject: `Test email from <project>`.
- **Rate limit:** 10 per 10 minutes. Never sandboxed, never retried.
- **Email log:** source `test`.

#### Resent email

- **Trigger:** **Resend** in the email log, `POST …/email/messages/:id/resend`.
- **Recipients:** the original recipients.
- **Template:** the stored body of the original.
- **Email log:** a new entry, source `resend`, linked to the original.

### Not sent by email

These stay in the Studio on purpose (see [Mail or in-app only](#mail-or-in-app-only)):

- agent drafts and agent tool calls waiting in All tasks: the people who connect agents watch All tasks, and a busy agent would flood the inbox;
- single webhook delivery failures: the delivery log retries and shows each attempt (a webhook that fails for 24 hours emails the project's admins: [Webhook failing](#webhook-failing));
- firewall bans and module or plugin errors: the activity log and Health show them;
- translation jobs and releases that published: routine, visible in the Studio;
- content changes, publishes and runs that worked.
