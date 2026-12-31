---
updated: 2026-12-31
---

# Email

Set up how Separe sends email: the server's transport in **Server admin › Email**, an organization's own transport, and each project's provider. Every message lands in an **email log** with its status and, when you want it, its body.

Every email goes through one pipeline: automations (`email.send`), form notifications, notifications to people about their work, alerts, server notices, test emails, invitations and account emails. The [Emails reference](../reference/emails.md) lists each one: when, to whom, and how to turn it off. On your own computer, start with [Local development](#local-development).

**On this page**

- [How it works](#how-it-works)
- [What every server has](#what-every-server-has)
- [Server email (Server admin › Email)](#server-email)
- [Organization email](#organization-email)
- [Local development: the dev inbox and Mailpit](#local-development)
- [Choosing a provider](#choosing-a-provider)
- [Setting up a provider step by step](#setting-up-a-provider-step-by-step)
- [Sender domain: SPF, DKIM and DMARC](#sender-domain-spf-dkim-and-dmarc)
- [Project settings](#project-settings)
- [Delivery status](#delivery-status)
- [Test emails and debug mode](#test-emails-and-debug-mode)
- [Sandbox](#sandbox)
- [The email log](#the-email-log)
- [Delivery events](#delivery-events)
- [Suppressions](#suppressions)
- [Automations, forms and alerts](#automations-forms-and-alerts)
- [The email layout](#the-email-layout)
- [Account emails and invitations](#account-emails-and-invitations)
- [For agents](#for-agents)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)

## How it works

```text
automation step ─┐
form submission ─┤                ┌─ suppression list ─ sandbox ─┐
failure alert   ─┼─► email.send ──┤                              ├─► email log row (queued)
analytics alert ─┤                └─ project settings ───────────┘        │
test email      ─┘                                                         ▼
                                       one attempt now ─► sent / captured / failed
                                       transient error  ─► retried by the worker (30 s, 2 min, 10 min, 1 h, 6 h)
                                       provider webhook ─► delivered / bounced / complained
```

- **The email log is also the outbox.** A message is written to the log first, and tried once straight away.
  - When the error is temporary (network, SMTP 4xx, HTTP 429 or 5xx), it is retried with backoff.
  - Permanent errors (wrong credentials, a rejected address, HTTP 4xx) fail at once, with a hint.
  - A restart loses nothing. The worker picks queued messages up again.
- **Idempotency.** A sender can give each message a key. Sending again with the same key returns the first message, instead of mailing twice. Automations do this for you, so a retried step never sends the same email again.
- **Per project.** Each project has its own provider, sender, sandbox, debug mode, look of emails, retention and rate limit. A project that changes nothing inherits its [organization's transport](#organization-email) when the organization has one, else the [server's](#server-email).
- **People decide what they get.** Mail to a person about their work can be turned off per kind in Account › Notifications, from the [one-click unsubscribe link](../reference/emails.md#one-click-unsubscribe) at the bottom of each such email, or held for one [daily digest](../reference/emails.md#daily-digest).

## What every server has

Email is part of Separe's core. There is nothing to turn on, and no environment variable for it:

- one transport for the server ([Server admin › Email](#server-email)), one per organization if it wants its own, and one per project;
- the transports: SMTP, the dev inbox, the server log, and the API providers Resend, Postmark, Amazon SES, Mailgun, SendGrid and Brevo;
- the [email log](#the-email-log), [delivery events](#delivery-events), [suppressions](#suppressions) and the [domain check](#sender-domain-spf-dkim-and-dmarc);
- per-project sender, [sandbox](#sandbox), debug mode and the look of emails.

## Server email

The server's transport sends:

- the **account emails**: invitations, password resets, email-change confirmations and security notices;
- the mail of every project on **Inherit** whose organization has no [transport of its own](#organization-email).

An instance admin sets it in **Server admin › Email** in the Studio (`/admin/instance/email`), or with `PATCH /v1/instance/email` in a Studio session. Agents cannot change it (`403 studio_only`). It is stored in the admin database, so it survives restarts and needs no `.env` change.

### Set it up in the Studio

1. Open **Server admin › Email**. The status card shows the transport in use, where it comes from (a badge: saved or default), the sender, whether email is delivered, and the account emails of the last 24 hours by status.
2. Choose the **kind**: SMTP, Dev inbox, Server log or one of the API providers. The form shows that kind's fields.
3. Fill in the sender: **From name** (`Acme CMS`), **From address** (`cms@example.com`) and, if you want one, **Reply-To**. Use an address the mail server or provider lets you send as.
4. Enter the credentials. They are write-only. After saving, the field says that a value is set, and shows its first and last four characters (only the last four for values under 20 characters, nothing under 16), never the value.
5. Click **Check and save**. Separe connects to the mail server or provider first. When that check fails, nothing is saved and the transport in use stays as it is.
6. In the **Transport** card at the top, click **Send test email**. It sends a test message through the saved transport to the address you give (your own by default). **Check connection** in the same card connects and logs in without sending ([Check connection and test email](#check-connection-and-test-email)). Neither saves anything, so you can run them any time.

**Reset to default** removes the saved setting ([Back to the default](#back-to-the-default)).

In a project, **Settings › Email** with the provider **Inherit** says what it inherits:

- "Inherits Server default (<kind>)", with a link to Server admin › Email for instance admins;
- or "Inherits Organization: <name> (<kind>)" when the organization has a [transport](#organization-email).

### Where the setting comes from

`GET /v1/instance/email` and the `instance` object of a project's email settings carry a `source`:

- **`stored`:** an instance admin saved a setting. The saved kind, sender and credentials are used.
- **`default`:** nothing is saved yet. Nothing is delivered. Email goes to the dev inbox (`capture`) on a loopback `SEPARE_PUBLIC_URL`, and to the server log (`log`) everywhere else.

A saved change applies at once, without a restart, also in other server processes on the same database.

### Server email examples

#### SMTP

The values for common services:

- **Gmail:** host `smtp.gmail.com`, port `587`, STARTTLS.
  - Username: your address, `you@gmail.com`.
  - Password: a 16-character app password.
  - From address: your Gmail address, or a verified "Send mail as" alias.
- **Google Workspace relay:** host `smtp-relay.gmail.com`, port `587`, STARTTLS.
  - Username: empty (IP allowlist), or a Workspace address.
  - Password: the account's app password, when you use a username.
  - From address: an address on your Workspace domain.
- **Microsoft 365:** host `smtp.office365.com`, port `587`, STARTTLS.
  - Username: the mailbox, `cms@example.com`.
  - Password: the mailbox password.
  - From address: the mailbox, or an address it may send as.
- **Mailgun (SMTP):** host `smtp.mailgun.org` (EU: `smtp.eu.mailgun.org`), port `587`, STARTTLS.
  - Username: `postmaster@mg.example.com`.
  - Password: the domain's SMTP password.
  - From address: an address on the Mailgun domain.
- **Local relay:** host `localhost`, port `25`, security None. No username or password. From address: what the relay accepts.
- **Mailpit:** host `localhost` (in Docker Compose `mailpit`), port `1025`, security None. No username or password. From address: anything.

Notes per service:

- **Gmail and Google Workspace.** Gmail refuses the account password over SMTP. Turn on 2-Step Verification, then create an **app password** (Google Account › Security › App passwords) and use it as the password.
  - For a whole domain, a Workspace admin can turn on the **SMTP relay service** (Admin console › Apps › Google Workspace › Gmail › Routing) and allow the server's IP address. Then use `smtp-relay.gmail.com` without a username.
  - Gmail limits how many emails an account sends per day. Use a provider for more than a few hundred.
- **Microsoft 365.** SMTP AUTH is off by default for many tenants. Turn it on for the mailbox: Microsoft 365 admin center › Users › the user › Mail › Manage email apps › **Authenticated SMTP**. Check that security defaults or a conditional access policy do not block it. When the tenant allows no basic authentication for SMTP, use a relay or an API provider.
- **Mailgun over SMTP.** Use the SMTP credentials of the sending domain (Mailgun › Sending › Domain settings › SMTP credentials), not the API key.
- **A local relay and Mailpit** use security **None** and no login ([Local development](#local-development)). An instance admin may enter private addresses here ([Private networks](#private-networks)).

The same settings over the API, for Gmail:

```bash
curl -X PATCH "$SEPARE_URL/v1/instance/email" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -H 'content-type: application/json' \
  -d '{
    "kind": "smtp",
    "fromName": "Acme CMS",
    "fromAddress": "you@gmail.com",
    "smtp": {
      "host": "smtp.gmail.com",
      "port": 587,
      "security": "starttls",
      "username": "you@gmail.com",
      "password": "abcdefghijklmnop"
    },
    "verify": true,
    "testTo": "you@gmail.com"
  }'
```

`cookies.txt` and `$CSRF` are an instance admin's Studio session ([signing in](../reference/http-api/accounts.md#auth-and-sessions)). The transport is Studio only: tokens and agents get `403 studio_only` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

#### API providers

API providers need a **From address** on a domain the provider has verified. [Setting up a provider step by step](#setting-up-a-provider-step-by-step) has the provider-side steps.

- **Resend:** an API key. **Check connection** calls `GET /domains`. A sending-only key is refused by that endpoint, and still counts as valid.
- **Postmark:** a server token, and a message stream (`outbound`). Test: `GET /server`.
- **Amazon SES:** a region (`eu-central-1`), an access key id, a secret access key, and an optional configuration set. Test: `GET /v2/email/account` (signed).
- **Mailgun:** a sending domain (`mg.example.com`), a region (`us` or `eu`) and an API key. Test: `GET /v3/domains/<domain>`.
- **SendGrid:** an API key. Test: `GET /v3/scopes`.
- **Brevo:** an API key. Test: `GET /v3/account`.

The body for Resend:

```json
{
  "kind": "resend",
  "fromName": "Acme",
  "fromAddress": "hello@acme.com",
  "resend": { "apiKey": "re_…" },
  "verify": true
}
```

### Check connection and test email

Both are in the **Transport** card and act on the transport in use. The form below it only edits and saves. The server's, an organization's and a project's email settings work the same way.

**Check connection** (`PATCH /v1/instance/email` with `dryRun: true` and `verify: true`) checks the saved setting without sending mail. With fields in the body, it checks those values without saving them:

- **SMTP:** connects, reads the greeting, sends `EHLO`, upgrades with `STARTTLS` (for `starttls`), logs in with `AUTH` when a username is set, and ends with `QUIT`.
- **API providers:** one authenticated `GET` to the provider ([API providers](#api-providers)). It proves the key. Where the provider's answer says more, the check says it too: what the key may do, and whether the From domain is verified.
- **Dev inbox** and **server log** need no connection, and always pass.

The result is a short list of named steps, each passed, a warning, failed or not checked:

- **SMTP:** Connection, Greeting, Encryption, Login, Sender. The check never sends, so **Sender** is not checked: a test email shows whether the server accepts the From address.
- **API providers:** the key, its permissions or the account where the provider says, and Sender.
  - **Resend** with a sending-only key: *A sending-only key: enough to send; the domain list cannot be read with it.* That is a working key, not a failure. With a full key, Sender says whether the From domain is verified with Resend.
  - **Mailgun:** whether the sending domain is active; a domain unknown in the region fails at Sender.
  - **SendGrid:** whether the key has Mail Send access. **Amazon SES:** whether the account is in the sandbox, or its sending is paused. **Postmark:** whether the server is live or in sandbox mode.
  - Other providers: Sender is not checked; a test email proves it.
  - Where Sender is not checked (a sending-only Resend key too), it turns green once the email log holds an email the provider accepted from the From domain in the last 30 days through this transport: *Resend accepted an email from example.com on 2026-12-01 (the email log).*

The headline agrees with the steps:

- **The connection works**: every step passed (steps that do not apply are not checked).
- **The connection works; check the sender** (or another step): a step warns, for example a From domain that is not verified yet, or an unencrypted relay on another machine. Its hint says what to do.
- **The check stopped at login** (or another step): that step failed. Its message says what happened, its hint what to change. The steps after it are not checked.

Under **Technical details** is the raw conversation, with the login replaced by `<redacted>`, and a **Copy** button.

A failed check answers `422 email_transport_invalid`, and nothing is saved. A save runs the same check first.

- `details` has `kind`, `stage` (`connect`, `tls`, `auth`, `api` or `smtp`), `cause`, `response` (the server's answer), `smtpCode` or `status`, the `steps` ([Steps of a check](../reference/http-api/email.md#steps-of-a-check)) and the `transcript`.
- `cause` says what to fix. `port_blocked`: the provider blocks the mail port (DigitalOcean blocks 25, 465 and 587, Hetzner 25 and 465); use port 2525 if your mail service offers it, or an [API provider](#api-providers). `auth_failed`: the user name or password was refused. Also `tls`, `host_not_found`, `connection_refused`, `private_address`, `rejected`, `unreachable` and `other`.
- `hint` names the likely fix.

What you see, and the likely fix:

- **`stage: "connect"`, the host was not found.** A typo in the host, or a scheme or port in it. Enter only the name, for example `smtp.office365.com`.
- **`stage: "connect"`, it did not answer in time.** The port and the security do not match (587 is STARTTLS, 465 is TLS). Or the hosting provider blocks outbound mail ports. Many cloud providers block 25, and some also 587, until you ask.
- **`stage: "tls"`, the TLS handshake failed, or no STARTTLS.** Security `tls` on port 587, or `starttls` on port 465. Switch one of them.
- **`stage: "tls"`, the certificate is not trusted.** Use the host name the certificate is issued for, not an IP address. A self-signed relay needs security **None**, and only on a network you trust.
- **`stage: "auth"`, `smtpCode` 535.** Wrong username or password.
  - Gmail and Google Workspace need an app password.
  - Microsoft 365 needs SMTP AUTH on for the mailbox.
  - Mailgun needs the domain's SMTP credentials, not the API key.
- **`stage: "auth"` with status 401 or 403.** The provider refused the key or token. Postmark: use the server token. Mailgun: check the domain and the region.

**Send test email** sends a real test message through the transport in use.

Request:

```http
POST /v1/instance/email/test
content-type: application/json

{ "to": "you@example.com" }
```

- The answer is `200 { ok, message, transcript, error, steps }`, as at the other levels. A message that did not go out has `ok: false`: `error` has the reason and a `hint`, and `steps` mark where it stopped (for SMTP also Recipients and Message).
- The message is logged with source `test`.
- At most 10 test emails per 10 minutes.

Over the API, a save can send the test in the same call: `PATCH /v1/instance/email` with `testTo`. After saving, it goes through the new transport. With `dryRun: true`, it goes through the unsaved setting, while the saved transport stays as it is. The response's `test` has the same shape.

### Server email fields

Every kind:

- **`kind`**: `smtp`, `capture` (dev inbox), `log` (server log), `resend`, `postmark`, `ses`, `mailgun`, `sendgrid` or `brevo`.
- **`fromName`**: the display name of the sender, for example `Acme CMS`. No `<`, `>`, `"` or `@`.
- **`fromAddress`**: the sender address, for example `cms@example.com`. Required for the API providers. Without it, the sender is `Separe <no-reply@localhost>`.
- **`replyTo`**: an optional Reply-To address.

`smtp`:

- **`smtp.host`**: a host name or IP address, without scheme or port: `smtp.gmail.com`.
- **`smtp.port`**: 1–65535. Empty: 465 for `tls`, 587 otherwise.
- **`smtp.security`**: default `starttls`.
  - `starttls`: port 587 or 25. A plain connection, then upgraded to TLS. Refused when the server does not offer it.
  - `tls`: port 465. TLS from the first byte.
  - `none`: no encryption. Only for a relay on localhost or a private network you trust.
- **`smtp.username`**, **`smtp.password`**: the login. Leave both empty for a relay that needs none. A username without a password is incomplete.
- **`smtp.timeoutSeconds`**: 1–120, default 15.
- **`smtp.authMethod`**: `PLAIN`, `LOGIN` or `null` (the server's choice).

API providers:

- **`resend.apiKey`**: an API key with sending access.
- **`postmark.serverToken`**, **`postmark.stream`**: the Server API token (not the account token), and the message stream, default `outbound`.
- **`ses.region`**, **`ses.accessKeyId`**, **`ses.secretAccessKey`**, **`ses.configurationSet`**: the AWS region (default `us-east-1`), the IAM access key and its secret, and an optional configuration set.
- **`mailgun.domain`**, **`mailgun.region`**, **`mailgun.apiKey`**: the sending domain (`mg.example.com`), `us` or `eu`, and the API key.
- **`sendgrid.apiKey`**: an API key with Mail Send access.
- **`brevo.apiKey`**: an API key.

The credentials are `smtp.password`, `resend.apiKey`, `postmark.serverToken`, `ses.secretAccessKey`, `mailgun.apiKey`, `sendgrid.apiKey` and `brevo.apiKey`.

- Saving keeps only the credentials of the chosen kind. Switching from SMTP to Resend and back means entering the SMTP password again.
- Pointing `smtp.host` at another server without entering the password again removes the stored password. So it is never sent to a host it was not saved for.

### Credentials and the secret key

Credentials are sealed with `SEPARE_SECRET_KEY` (AES-256-GCM) before they are stored.

- They are never returned by the API.
- Paste the value itself, as one line. A line break or an environment reference (`env:NAME`) answers `422 invalid_email_settings`, for the server, an organization and a project alike.
- They are kept out of the audit log. `instance.email_updated` names them as `smtp.password:set` or `:removed`, and MCP arguments such as `password` are masked.
- Saving a credential without a secret key answers `400 secret_key_missing`.

If the key changes, a saved credential can no longer be decrypted. `GET /v1/instance/email` reports it in `problem`, and every account email fails with `email_not_configured`. Entering the credential again fixes it.

### Private networks

An SMTP host entered in Server admin › Email may be a private or loopback address, whatever `SEPARE_ALLOW_PRIVATE_NETWORK` says. Examples are a relay on `localhost`, Mailpit, or a relay on the private network. Only instance admins can set it.

- Link-local addresses (`169.254.0.0/16`, `fe80::/10`, where cloud metadata services live) are always refused, for organizations and projects too. `SEPARE_ALLOW_PRIVATE_NETWORK` does not change this. That holds also when a host name resolves to one.
- A project's SMTP host (Settings › Email, `email:manage`) and an organization's ([Organization email](#private-networks-and-ssrf)) still follow `SEPARE_ALLOW_PRIVATE_NETWORK`.
- Calls to API providers go through the outbound guard.

### Account-email log and Send again

Account emails, server notices and daily digests are in the [message log](#message-log) of the server. **Server admin › Email** links there, with the list filtered to the mail of the server and its organizations. An email also opens at `/admin/instance/email/<message-id>`.

Agents and scripts read this mail alone with `GET /v1/instance/email/messages`, or with `list_email_messages` and `get_email_message` with `scope: "instance"`.

Account emails carry sign-in links. So their body is shown only for the dev inbox and the server log. A digest addressed to one person shows its body only to that person. For delivered and failed emails, the detail says why it is hidden (`bodyHidden`).

The body of a **failed** account email is kept for one day. Once you have fixed the setting, **Send again** (`POST /v1/instance/email/messages/:id/resend`) sends it to the original recipients through the transport in use.

- The new attempt is a new log entry, with source `resend`.
- Only failed emails can be sent again (`409 email_not_resendable`).
- After a day the body is gone (`409 email_body_not_stored`). The person then has to ask for a new invitation or password reset.

### Message log

**Server admin › Message log** (`/admin/instance/messages`) shows every email and every channel message of the server, its organizations and its projects. It is for instance admins.

Start with the period, the last 7 days by default. Then read the page from the top:

- **The tiles**: messages, failed messages, the failure rate and what still waits, each against the period before. Click **Failed** or **Waiting** to list only those.
- **The chart**: messages per hour, day or week, by status.
- **Where messages fail**: the projects and organizations, those with the most failures first. Click one to filter the page by it.
- **Most frequent errors**: the texts of failed messages, without addresses.
- **The list**: search, **Filter**, **Display** and **Copy link to this view** work as in every [list](../guides/studio/lists-and-views.md#the-list-header). The filters are in the address.

You can filter by status, project, organization, level, type, kind, template and recipient. An organization includes its projects. **Level** set to *Server* leaves only the server's own messages. Template and recipient match emails only.

Emails and channels have different status words. The log uses one set for both:

- **Sent**: sent or delivered.
- **Waiting**: queued, or waiting for the next attempt.
- **Failed**: failed, bounced or marked as spam.
- **Skipped**: not sent on purpose, such as a suppressed address or a rule over its hourly limit.
- **Dev inbox**: kept on the server, not delivered.

The failure rate is the share of failed messages among those that were sent or failed.

Open a message to see where it belongs, its attempts, its timeline and the error with its hint. **Send again** shows when its own log allows it: a failed account email within a day, a project email whose body is kept, a channel message that failed or waits.

- An email sent by an email channel shows once, as the email.
- The body follows the rules of the log the message comes from. The page says why a body is hidden.
- Channel messages show while the notifications module is on for the server.
- Projects in the trash are left out until they are restored.
- Each entry stays as long as its own log keeps it.

For agents, see [`list_email_messages`](../reference/mcp-tools/automations-and-analytics.md#email) with `everywhere: true`. The routes are in the [HTTP API](../reference/http-api/email.md#message-log).

### Back to the default

**Reset to default** (`DELETE /v1/instance/email`) removes the saved setting and its credentials. The server goes back to the dev inbox on a development server, and to the server log elsewhere. So nothing is delivered until you set a transport again. It is audited as `instance.email_reset`.

### Changing the server's email

Saving or resetting **Server admin › Email** asks you to confirm it's you with your password or a two-factor code. A confirmation link would go through the transport you are changing.

- Before the change applies, every instance admin gets a notice through the transport that was in place.
- For a day afterwards, confirmation links are paused: sensitive changes are confirmed with a password or a code.
- While sign-in is by email link only, a change of the transport must pass the connection check (`verify: true`), and a transport that delivers nothing is refused: `409 sign_in_lockout`.
- Agents cannot change it (`403 studio_only`).

### Server email for agents

The transport, its credentials, the sender and the look of emails are Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)). An agent with an instance admin's personal agent token (with `admin` and no organization scope) reads them and tests them. Organization and project tokens get `403 forbidden` for this scope.

1. Read the settings: the source, the settings, which credentials are set, and the last day's account emails.

   ```json
   { "name": "get_settings", "arguments": { "scope": "instance", "section": "email" } }
   ```

2. For a change of the transport, tell the user what to change and why. `update_settings` with those keys answers `403 studio_only`, with the Studio screen in `details.url`.
3. The log, the sandbox, debug mode and the rate limit stay with agents: `update_settings` with only those keys, `dryRun: true` first.

`get_settings` with `about: true` returns the manual of the section.

The same agent reaches these routes through `call_api`. The `POST`s need `confirm: true`. See [MCP tools: Instance](../reference/mcp-tools/instance.md#instance).

- `GET /v1/instance/email` (also the status: the effective transport, its `source` and the last 24 hours' counts)
- `POST /v1/instance/email/test`
- `POST /v1/instance/email/domain-check`
- `/v1/instance/email/messages[/:id[/resend]]`

`separe doctor` on the host reads the saved setting too, also without a running server (check `email`).

## Organization email

An [organization](../guides/organizations.md) can have its own email transport, between the server's and each project's. An agency sets SMTP or a provider once. Every project of the organization that keeps the provider **Inherit** then sends through it, from the agency's own domain.

### Set it up in the Studio

1. Open the organization's settings: **Organization settings › Email** (`/admin/organizations/<id>/settings/email`). Only organization administrators and instance admins see the section.
2. Look at the **Transport** card. It shows the transport in use, the sender, what it is used for, and the last 24 hours of email through the organization's transport by status.
   - Without a transport of its own, the organization uses the server's, and the card says so. Nothing needs to be set up.
   - **Send test email** sends a test message through the transport in use, also while that is the server's. Nothing is saved.
   - **Check connection** appears once the organization has its own transport. It connects and logs in without sending.
3. To send from the organization's own domain or account, click **Set up an own transport** in the **Own transport** card. The form opens. Choose the **kind**: SMTP or one of the API providers. The dev inbox and the server log are not organization kinds. To stop using the organization's transport, remove it.
4. Fill in the sender. **From address** is required. **From name** and **Reply-To** are optional.
5. Enter the credentials. They are write-only, as in Server admin › Email.
6. Click **Check and save**. Separe connects first; when that fails, nothing is saved and the server's transport stays in use. Then send a test email from the **Transport** card.
7. Look at the **Projects** card. It lists the organization's projects: **Organization transport** for those on Inherit, **Own transport** for those with their own provider, and **Server transport** while the organization has none.

**Remove** (`DELETE /v1/organizations/:oid/email`) deletes the setting and its credentials. The projects on Inherit, and the invitations, go back to the server's transport. It is audited as `organization.email_reset`.

### Levels and precedence

A project's email (automations, form notifications, alerts, test emails) uses the first of these that is set:

1. **Project:** set in **Settings › Email** (`PATCH /v1/projects/:pid/email`). Used when the project's provider is anything but **Inherit** (`inherit`).
2. **Organization:** set in **Organization settings › Email** (`PATCH /v1/organizations/:oid/email`). Used when the project's provider is **Inherit**, and its organization has a transport that the server does not [turn off](#turning-organization-email-off).
3. **Server:** set in **Server admin › Email**. Used when neither of the above applies.

A project on **Inherit** may still set its own **From** and **Reply-To**. Without them, it uses the organization's sender, or the server's.

**Settings › Email** names what it inherits, such as "Inherits Organization: Acme (SMTP smtp.acme.com)" or "Inherits Server default (Dev inbox)". It links to where it is configured, for the people who may change it.

- The project's settings view carries the same as `inherits`: `level`, `organization`, `transport`, `host`, `label`, `from`, `delivers` and `problem`.
- `effective.level` says which level sends.

Every row of the [email log](#the-email-log) records which level's transport sent it.

- `level` is `project`, `organization` or `server`.
- `organizationId` names the organization when its transport sent it.
- The Studio shows it as **Sent through** in the message detail.

### Account emails and organization invitations

Account emails (password resets, email changes, security notices) and **project** invitations always use the server's transport. They concern a person's account on the server, not one organization, and the server's transport is under the instance admin's control.

**Organization invitations** go through the organization's transport and sender, when it has one that can send. That covers `POST /v1/organizations/:oid/members` for someone new, and resending one.

- The invitation comes from the organization's own domain, through a mail service its SPF and DKIM records allow.
- Whoever runs the organization's mail service could read the invitation link. That is the organization's administrator, who can already invite anyone and copy invitation links in the Studio. Password resets never go through an organization's transport.
- If the organization's transport cannot be built (a credential that cannot be decrypted, a refused host), invitations fall back to the server's transport.
- They are logged with the account emails in Server admin › Message log, with `level` and `organizationId`.

### Who can change it

Organization administrators, signed in to the Studio. Their agents and the `administrator` organization token read it; a change answers `403 studio_only`.

Everyone else is refused:

- organization developers and members, and project admins who are not organization administrators, get `403 forbidden` (`details.required: "organization:administrator"`);
- administrators of other organizations, project tokens, and anyone who cannot see the organization get `404 organization_not_found`;
- anonymous callers get `401`.

A suspended organization's settings are read-only (`423 organization_suspended`).

### Private networks and SSRF

Organization administrators are not instance admins. So their SMTP hosts follow the rule of project SMTP hosts, not the one of Server admin › Email: **public mail servers only**.

- A literal private or loopback address (`10.0.0.5`, `127.0.0.1`, `[::1]`) and `localhost` are refused when saved: `422 email_host_blocked`, with `details.field: "smtp.host"`.
- A link-local address (`169.254.169.254`) is `422 invalid_email_settings` with the same field, also where private networks are allowed.
- Every connection resolves the host through the outbound guard. So a name that resolves to a private address fails too. Verify answers `422 email_transport_invalid` with `stage: "connect"`. A send fails with `email_host_blocked` and is not retried.
- A self-hosted server can allow private networks for organizations and projects alike, with `SEPARE_ALLOW_PRIVATE_NETWORK=1`. On a loopback `SEPARE_PUBLIC_URL`, they are allowed by default.
- The view's `privateNetwork` says which rule applies.
- A host saved while private networks were allowed is refused at send time once they are not.

As in Server admin › Email, pointing `smtp.host` at another server without sending the password again removes the stored password.

### Turning organization email off

Organization administrators are tenants, not operators. An instance admin who wants all mail to go through the server's transport turns organization transports off in **Server admin › Email › Organizations**. It asks "Confirm it's you", like a change of the server's transport, and every instance admin gets a notice.

Scripts send this body to `PATCH /v1/instance/email`. `true` allows organization transports again.

```json
{ "organizations": false }
```

Agents cannot change it (`403 studio_only`).

While they are off:

- `PATCH /v1/organizations/:oid/email` answers `409 organization_email_locked`, with `details.reason: "off"`;
- a saved organization transport is kept but not used. Projects on Inherit use the server's;
- the Studio shows the section read-only, with the reason, and the view's `lock` is `{ "reason": "off" }` (otherwise `null`);
- `DELETE` still works.

Project transports are not affected.

### Suspended organizations

A suspended organization sends no email at all. Not through its transport, and not for its projects, whatever their provider.

- Each such message fails at once with `organization_suspended`. The failure is permanent, and the log shows it.
- Its settings cannot change.
- Separe sends no retention-related emails, so there is no exception.
- Account emails of its members (a password reset) are not the organization's. They still go out through the server's transport.

Lifting the suspension lets new email through. Failed messages can be sent again from the log.

### The organization's email log

Under the transport settings, **Organization settings › Email** lists the organization's own mail from the last 30 days: its invitations, its test emails, and the notices about it (a quota near its limit, an organization token about to expire). Each project's mail stays in that project's email log (Insights › Email log).

- Organization administrators only: people, the `administrator` organization token, or an administrator's personal agent token. Members, developers and other organizations get nothing.
- Filter by status, kind, template (the kind of message, such as an invitation) and recipient, search the subject or recipient, sort it, and open an email on its own page. The [list header](../guides/studio/lists-and-views.md#the-list-header) is the same as on every list.
- An invitation carries a sign-in link. Its body is shown only while it was never delivered (the dev inbox), as in Server admin › Email, and never to an agent; for agents its recipients are masked.
- `GET /v1/organizations/:oid/email/messages[/:id]` ([HTTP API](../reference/http-api/email.md#organization-email)), and for agents `list_email_messages` and `get_email_message` with `scope: "organization"`.

### Organization email API and agents

`GET|PATCH|DELETE /v1/organizations/:oid/email` ([HTTP API](../reference/http-api/email.md#organization-email)) take the same settings as [Server admin › Email](#server-email-fields): `kind` (`smtp` or an API provider), `fromName`, `fromAddress`, `replyTo`, the provider objects (`smtp`, `resend`, `postmark`, `ses`, `mailgun`, `sendgrid`, `brevo`), and credentials inline or in `secrets`. They also take the control fields `dryRun`, `verify` and `testTo`.

- Credentials are sealed with `SEPARE_SECRET_KEY` and never returned. The audit log names them only as `smtp.password:set` (`organization.email_updated`).
- `POST /v1/organizations/:oid/email/test` with `{ "to": "you@example.com" }` sends a test email through the transport the organization uses now: its own, or the server's while it has none. The answer is `{ ok, message, transcript, error, steps, through }`; `through` is `organization` or `server`. The conversation with the server's transport is returned to instance admins only.
- Test emails are logged with the organization, at most 10 per organization in 10 minutes.

Agents read the organization's email with `get_settings` (`scope: "organization"`, `section: "email"`): the settings, the lock, what projects on Inherit use, and which projects override it. `organizationId` names the organization when the credential reaches several. Changing the transport, its credentials or the sender is Studio only: agents get `403 studio_only` ([Agent boundaries](../reference/permissions.md#agent-boundaries)). They send tests with `call_api` `POST …/email/test`.

## Local development

### The dev inbox

Every email goes to the **dev inbox** when both are true:

- the server runs on a loopback address (`SEPARE_PUBLIC_URL` is `http://localhost:…` or `http://127.0.0.1:…`);
- no transport is saved in Server admin › Email.

Nothing is delivered. Each message is kept in the log with its text and HTML.

1. Open **Email log** in the Studio (Insights in the sidebar). The log shows every email.
2. Click one to open its page. It shows the email the way the recipient would (an HTML preview without scripts or remote images), its plain text, and the transcript.

Password-reset, invitation and sign-in link emails also print their text, links included, to the server console. A [sign-in link](../guides/sign-in-methods.md) is the exception in the log: its body is never kept there, so read it in the console.

You can switch any project to the dev inbox, also on a production server, by choosing **Dev inbox** as its provider. That is handy for a staging project.

### Mailpit

[Mailpit](https://mailpit.axllent.org) is a local SMTP server with a web inbox. Use it when you want to test real SMTP, look at raw headers, or check how an email renders in its HTML checker.

1. Start it. The inbox is on `http://localhost:8025`.

   For a server you run from the source (SMTP on `localhost:1025`):

   ```bash
   npm run mail:dev
   ```

   For a server in Docker Compose (SMTP on `mailpit:1025`, inside the Compose network only):

   ```bash
   docker compose --profile mail up -d mailpit
   ```

2. Point the whole server at it in **Server admin › Email**: kind **SMTP**, host `localhost` (in Docker Compose `mailpit`), port `1025`, security **None**, no username.

   Or point one project at it: **Settings › Email › Provider: SMTP**, host `localhost`, port `1025`, encryption **None (local relay)**.

Separe allows plain-text SMTP to a loopback host without credentials. A project may use a private address only when the server itself runs on loopback, or with `SEPARE_ALLOW_PRIVATE_NETWORK=1`.

### Test sign-in links with Mailpit

The [magic link](../guides/sign-in-methods.md) needs a transport that delivers to turn password sign-in off. Mailpit is one, locally:

1. Start Mailpit (above) and point **Server admin › Email** at it.
2. Send a test email in **Server admin › Email**, and see it in the inbox at `http://localhost:8025`.
3. Turn **Magic link** on in **Server admin › Sign-in methods**, then ask for a link on the sign-in page.
4. Open the email in Mailpit and copy the link into the same browser.

The repository has an end-to-end spec for this flow, opt-in because it needs Docker. See [CONTRIBUTING § Email testing](../../CONTRIBUTING.md#email-testing).

## Choosing a provider

- **Inherit** (`inherit`): for most projects. It uses the organization's transport when there is one, else the server's.
  - Credentials: none in the project.
  - Delivery events: from the inherited API provider, when the project configures the webhook.
- **Dev inbox** (`capture`): for development and staging. No credentials, no delivery events.
- **SMTP**: your host's mail server, Microsoft 365, Gmail, any relay, Mailpit.
  - Credentials: host, port, user, password.
  - Delivery events: none, because SMTP has no webhooks.
- **Resend**: a simple API with good defaults. API key. Delivery events signed (Svix).
- **Postmark**: transactional mail with high deliverability. Server token and message stream. Delivery events with a token in the URL.
- **Amazon SES**: volume and low cost on AWS. Access key id and secret, and the region. Delivery events as signed SNS messages.
- **Mailgun**: US or EU region. API key and sending domain. Delivery events signed.
- **SendGrid**: Twilio SendGrid accounts. API key. Delivery events signed (ECDSA).
- **Brevo**: Brevo (Sendinblue) accounts. API key. Delivery events with a token in the URL.
- **Server log only** (`log`): a server that must never send. No credentials, no delivery events.

An instance admin sets the server default in [Server admin › Email](#server-email).

## Setting up a provider step by step

These steps are for a project, in **Settings › Email**. For the server's transport, use the same provider-side steps and enter the values in [Server admin › Email](#server-email-examples).

- In a project, the settings can also be changed with `PATCH /v1/projects/:pid/email` in a Studio session. The transport, credentials and sender are Studio only for agents, tokens and the CLI (`403 studio_only`).
- Credentials are sealed and never shown again ([Credentials and the secret key](#credentials-and-the-secret-key)).

### SMTP

1. Choose the provider **SMTP**. Take the host and port from your mail host: `587` with **STARTTLS** (most providers), or `465` with **TLS**.
2. Enter the user and password. Microsoft 365 and Gmail need an app password, or SMTP AUTH turned on for the mailbox.
3. Set **From** to an address the server may send as. Many hosts refuse other senders.
4. Click **Send test email**. The transcript shows each SMTP command and reply. `AUTH` arguments and the message itself are replaced.

Separe refuses to send credentials without TLS. A server that offers no STARTTLS fails with a clear message. Only a loopback relay without credentials may use plain text.

### Resend

1. In Resend, add and verify your domain (Resend shows the DNS records). Then create an API key with sending access.
2. Choose the provider **Resend**, paste the key, and set **From** to an address on the verified domain.
3. Send a test email.
4. For delivery events: in Resend › Webhooks, add the URL from **Delivery events** (`…/p/<project>/v1/email/events/resend`), and select the email events. Paste the endpoint's **signing secret** (`whsec_…`) into the settings.

Separe passes its idempotency key to Resend (`Idempotency-Key`), so Resend also drops duplicates. While an earlier attempt with the same key is still running at Resend (`409 concurrent_idempotent_requests`), the message is retried later. The template name goes along as the tag `separe-tag` (for example `form_submitted`).

### Postmark

1. In Postmark, create a server, verify a sender signature or domain, and copy the **Server API token**.
2. Choose the provider **Postmark**, and paste the token. The message stream defaults to `outbound` (transactional).
3. For delivery events: click **Create token** under **Delivery events**. Copy the URL with `?token=…` into Postmark › Server › Webhooks (Delivery, Bounce, Spam complaint).

Postmark does not sign webhooks, so the token in the URL authenticates them. You can also use basic auth:

```text
https://events:<token>@cms.example.com/p/<project>/v1/email/events/postmark
```

### Amazon SES

1. In SES, verify your domain (Easy DKIM). Leave the sandbox if you send to arbitrary recipients.
2. Create an IAM user with `ses:SendEmail`, and an access key.
3. Choose the provider **Amazon SES**. Enter the region (for example `eu-central-1`), the access key id, the secret access key, and optionally a configuration set.
4. For delivery events:
   1. Create a configuration set with an **SNS** event destination (Delivery, Bounce, Complaint), and set it in the settings.
   2. Create an events token.
   3. Subscribe the SNS topic to `…/email/events/ses?token=<token>` over HTTPS.
   4. Set **SNS topic ARN** (`ses.topicArn`) to the topic's ARN.

Separe checks the SNS signature (the certificate must come from `sns.<region>.amazonaws.com`), and confirms the subscription automatically.

Set the topic ARN. Any AWS account can send correctly signed SNS messages. Without the ARN, a message from another topic is accepted as long as it carries the events token.

A sender name with accents (`Kaviareň Žilina <hello@example.com>`) is sent to SES encoded, as SES requires.

### Mailgun

1. Add and verify a sending domain in Mailgun (`mg.example.com` is common). Note whether the account is in the **EU** region.
2. Choose the provider **Mailgun**, and enter the sending domain, the region and the API key.
3. For delivery events: in Mailgun › Sending › Webhooks, add the URL for delivered, permanent fail, temporary fail and complained. Paste the **HTTP webhook signing key** into the settings.

### SendGrid

1. Authenticate your domain in SendGrid, and create an API key with Mail Send access.
2. Choose the provider **SendGrid**, and paste the key.
3. For delivery events: in Mail Settings › Event Webhook, add the URL and turn on the **Signed Event Webhook**. Paste its verification key into the settings.

### Brevo

1. Add your domain in Brevo, and create an API key (SMTP & API › API Keys).
2. Choose the provider **Brevo**, and paste the key.
3. For delivery events: create an events token, and add the URL with `?token=…` under Transactional › Settings › Webhook.

## Sender domain: SPF, DKIM and DMARC

Mailbox providers trust mail whose domain says who may send for it. Gmail and Yahoo require SPF and DKIM from everyone, and DMARC from bulk senders.

- **SPF:** one TXT record on the domain, listing the servers that may send. Only one SPF record is allowed.

  ```text
  v=spf1 include:… ~all
  ```

- **DKIM:** a public key under `<selector>._domainkey.<domain>`. The provider signs each message with the matching private key, and gives you the record (often a CNAME).
- **DMARC:** a TXT record on `_dmarc.<domain>`. It tells receivers what to do with mail that fails SPF and DKIM. Start with the record below, then move to `p=quarantine` once reports look clean.

  ```text
  v=DMARC1; p=none; rua=mailto:dmarc@example.com
  ```

**The domain check.** **Settings › Email › Domain check** looks these up for the From domain. It says, in one sentence each, what passes, what is missing, and the record to add. Agents and scripts use `POST …/email/domain-check` (`separe api POST email/domain-check`).

Set the DKIM selector your provider uses (for example `resend` or `s1`) under **Settings › Email › Advanced** when the automatic guess does not find it. A selector is a DNS label (letters, digits, `-`, `_` and dots); anything else answers `400 bad_request`.

When a DNS lookup fails (a timeout, `SERVFAIL`), the check says the record **could not be checked** (`warn`) instead of reporting it missing. Try again in a moment.

## Project settings

Change a project's settings with a `PATCH` in a Studio session. The provider, credentials, sender and branding are Studio only: tokens and agents get `403 studio_only`.

```bash
curl -X PATCH "$SEPARE_URL/v1/projects/$SEPARE_PROJECT_ID/email" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -H 'content-type: application/json' \
  -d '{
    "provider": "resend",
    "from": "Acme <hello@acme.com>",
    "resend": { "apiKey": "re_…" },
    "branding": {
      "accentColor": "#2563eb",
      "footer": "Acme s.r.o., Main Street 1"
    }
  }'
```

The response shows:

- `secrets: { "resend.apiKey": { "set": true, "hint": "re_a…a1b2" } }`;
- `ready` and `missing`;
- the effective transport;
- the [delivery status](#delivery-status).

Send `null` to remove a credential. Changes are in the [audit log](../guides/access-control.md#audit-log) as `email.settings_updated`, with credential names only, never values.

**Check the connection.** Add `verify: true` to check the project's own transport before saving: the same check as the server's ([Check connection and test email](#check-connection-and-test-email)). A failed check answers `422 email_transport_invalid` with its steps, and nothing is saved. With `dryRun: true` it only checks. Sent alone, the two check the saved transport:

```bash
curl -X PATCH "$SEPARE_URL/v1/projects/$SEPARE_PROJECT_ID/email" \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "dryRun": true, "verify": true }' | jq .verify
```

Response (`verify`):

```json
{
  "ok": true,
  "kind": "resend",
  "status": "ok",
  "summary": "Resend accepted the API key (a sending-only key).",
  "steps": [ … ]
}
```

In the Studio, **Settings › Email** has the same split as the server's and the organization's email:

- The **Transport** card shows the transport in use: the project's own provider, or the one it inherits (its organization's, else the server's), with a link to where that is configured for who may change it. It has **Send test email** and, for an own provider, **Check connection**. Both act on the saved settings and save nothing.
- **Log**, **Look of emails**, **Delivery events** (with a provider of the project's own) and **Domain check** follow.
- **Advanced** holds the sandbox, debug mode, the hourly limit and the DKIM selector. It starts open when one of them is set. While the sandbox is on, a banner at the top of the page says where every email goes.
- **Delivery** only edits. A project on **Inherit** shows no provider fields; it may set its own From and Reply-To. **Check and save** checks a changed provider before saving it, and shows the steps when the check fails.

The settings:

- **`provider`**: default `inherit`. See [Choosing a provider](#choosing-a-provider).
- **`from`**, **`replyTo`**: `Name <address>` or an address. API providers need a From on a verified domain. The default is the inherited sender: the organization's when it has a transport, else the server's (Server admin › Email).
- **Provider fields:**
  - `smtp`: `host`, `port`, `secure`, `user`, `requireTls`, `authMethod`;
  - `postmark.stream`;
  - `ses`: `region`, `accessKeyId`, `configurationSet`, `topicArn`;
  - `mailgun`: `domain`, `region`;
  - `sendgrid.webhookPublicKey`.
- **Credentials** (write-only): `smtp.pass`, `resend.apiKey`, `resend.webhookSecret`, `postmark.serverToken`, `ses.secretAccessKey`, `mailgun.apiKey`, `mailgun.webhookSigningKey`, `sendgrid.apiKey`, `brevo.apiKey`.
  - The stored `smtp.pass` belongs to its `smtp.host`. Changing the host without sending the password again removes it, also in a test with unsaved settings. So it is never sent to another server.
- **`sandbox`**: default off. `{ enabled, to: [addresses] }`, up to 10 addresses. See [Sandbox](#sandbox).
- **`debug`**: default off. `{ minutes: 1–1440 }` turns on transcripts for that long; `0` turns them off.
- **`log`**: what the log keeps, and for how long. Default:

  ```json
  { "storeBodies": false, "bodyDays": 7, "retentionDays": 30, "maskRecipients": false }
  ```

  `bodyDays` is 1–90. `retentionDays` changes only with `PATCH /v1/projects/:pid/retention { "email": 30 }` ([Data retention](../reference/http-api/documents.md#data-retention)). Here the value in effect is accepted and another one is `400` with that hint.

- **`rateLimitPerHour`**: default `500` emails per hour (1–100000). More wait in the queue, and are never dropped. Test emails are not held back by it.
- **`branding`**: `{ accentColor (#rrggbb), footer }`, the look of emails in the built-in layout. Without an accent colour, the button is Separe cobalt `#2B3FD8`.
  - The name and the logo are the project's [brand](../guides/branding.md): its display name, and the PNG copy of its logo (else of its mark). A project without a brand of its own uses its organization's. Without either, the header says Separe.
  - `name` and `logoUrl` appear only when the project has them stored from an earlier version. Emails then use them instead of the brand. Remove one with **Remove** under **Look of emails**, or with `null`. Setting one answers `422 invalid_email_settings`.
- **`domain.dkimSelector`**: the DKIM selector for the domain check.

## Delivery status

One answer to "do this project's emails reach people?", computed from the settings and the email log. The settings response carries it as `status`:

```bash
curl "$SEPARE_URL/v1/projects/$SEPARE_PROJECT_ID/email" \
  -H "authorization: Bearer $TOKEN" | jq .status
```

Response (`status`):

```json
{
  "mode": "failing",
  "ok": false,
  "provider": "resend",
  "message": "Sending through Resend, but the last email failed: Resend answered 422: Invalid `from` field",
  …
}
```

The [Getting started checklist](../guides/projects.md#getting-started-checklist) item "Send real email", the analytics alert settings and `separe doctor` (check `project_email`) use the same rules.

The `mode`:

- **`delivers`**: the provider (or the server transport the project inherits) sends real email, the settings are complete, and the last email did not fail. The only mode with `ok: true`.
- **`sandbox`**: real email, but every message goes to the sandbox addresses.
- **`failing`**: the last email failed, or is being retried, after the settings were last saved. `message` has the provider's error, and `hint` its fix.
- **`not_configured`**: the provider is missing a setting (`missing` lists them), a credential cannot be decrypted, or the SMTP host is refused.
- **`dev_inbox`**, **`log`**, **`memory`**: email stays on the server, in the dev inbox, in the server log, or in memory (tests). Nobody receives it.

The other fields:

- `provider` (effective), `inherited` and `from`;
- `sandbox`: the addresses, or `null`;
- `last`: `{ id, status, source, provider, at, error }` of the newest email that reached a transport. Account emails and suppressed ones are left out;
- `failed24h`;
- `instance`: `{ transport, delivers }`. Invitations and password resets always use it;
- `message` (one sentence) and `hint`.

Saving the settings again resets the judgement. A failure logged before the save does not count.

## Test emails and debug mode

**Send test email** sends a fixed message now, and returns its status, its [steps](#check-connection-and-test-email) and the redacted **transcript**. The transcript is the SMTP conversation, or the API request and response, with credentials and the message text replaced.

- In the Studio it goes through the saved transport, from the Transport card. Over the API, `settings` tries unsaved settings before you save them.
- At most 10 test emails per project per 10 minutes.

From the CLI:

```bash
npx separe api POST email/test --data '{"to": "me@acme.com"}'
```

**Debug mode** (**Settings › Email › Advanced**) records the transcript of every email for 15 minutes, an hour or a day. Open an email in the log, and choose **Transcript**.

## Sandbox

With the sandbox on, every email of the project goes to the test addresses instead of its recipients. Turn it on in **Settings › Email › Advanced**; a banner on that page then says where the emails go.

- The subject starts with `[Sandbox]`.
- A banner at the top names the intended recipients, and the header `X-Separe-Original-To` carries them.
- The log keeps both.
- The copies carry no [unsubscribe links](../reference/emails.md#one-click-unsubscribe) of the recipients, so a tester's mail app cannot turn off a real person's emails.
- Test emails and account emails are not redirected.

Use it on staging copies of a site, or while you build an automation.

## The email log

**Email log** (Insights in the project's sidebar, `/admin/p/<projectId>/<dataset>/email`, with `email:read`) lists every email of the project, newest first. It is its own entry, not a tab of Activity, because it has its own permission. **Delivery settings** in its header opens Settings › Email. Its [list header](../guides/studio/lists-and-views.md#the-list-header) has a search over subjects and recipients, **Filter** by status, source and **Template** (several of each; the template is the message's tag, such as `submission-assigned`, with the count of the last 30 days) and, for admins, **Recipient** (an address or a part of one, such as `@example.com`), **Display** (sort by sent time, subject, status, source or, for admins, recipient; the density; **Refresh**), the count and **Copy link to this view**. A message's statuses:

- **`queued`**: Waiting for its first attempt or a retry (the next attempt time is shown).
- **`sent`**: Accepted by the provider or the SMTP server.
- **`captured`**: Kept in the dev inbox, or printed to the server log (`log`). Not delivered.
- **`delivered`**: The provider reported delivery to the recipient's server.
- **`bounced`**: The recipient's server refused it permanently. The address is suppressed.
- **`complained`**: The recipient marked it as spam. The address is suppressed.
- **`failed`**: It could not be sent. The error has a hint. A temporary error is retried five times (after 30 s, 2 min, 10 min, 1 h and 6 h); then the message fails and can be resent from the log. Test emails are never retried.
- **`suppressed`**: Not sent: the address is on the suppression list.

Click an email to open its page, `…/email/log/<message-id>`. The address can be shared and reloaded. **Email log** at the top goes back to the log with the same filters and page. The page has:

- **Headers**: the sender and recipients (and the intended ones in sandbox mode), Reply-To, subject, date, the transport and the attempts;
- **Delivery**: the status and a timeline: logged, sent or failed, each delivery event, and the next retry;
- **Message**: the HTML preview, the plain text and the transcript (the body when kept);
- the error with a hint;
- the link back to the **automation run** or the **form submission**;
- **Resend**, which sends the stored body again to the original recipients, as a new log entry.

**Bodies.**

- The dev inbox keeps bodies.
- Elsewhere, bodies are dropped once a message is sent, unless **Keep message bodies** is on. Then they are kept for `log.bodyDays`.
- Rows are deleted after `log.retentionDays`, with their delivery events. In the Studio the days are edited under **Settings › Data retention**; the log and the delivery settings show them with a link there. Delivery events that match no message (a provider account that other senders share reports their mail too) are deleted after the same time.
- **Mask recipients** stores `j***@example.com` once a message is final.

Account emails and server notices are not in a project's log. Instance admins see them in **Server admin › Message log** ([Message log](#message-log)), where they are kept for 30 days.

## Delivery events

Providers report what happened after they accepted a message: delivered, bounced, marked as spam, delayed.

Point the provider's webhook at the URL below. The provider is `resend`, `postmark`, `ses`, `mailgun`, `sendgrid` or `brevo`.

```text
https://cms.example.com/p/<projectId>/v1/email/events/<provider>
```

How Separe checks the request:

- **Resend:** the Svix signature (`svix-id`, `svix-timestamp`, `svix-signature`) with the signing secret, ±5 minutes.
- **Mailgun:** an HMAC of the timestamp and token with the webhook signing key, ±5 minutes.
- **SendGrid:** an ECDSA signature over the timestamp and body with the verification key, ±5 minutes.
- **Amazon SES:** the SNS message signature, a certificate from `sns.<region>.amazonaws.com`, the events token, and the topic when `ses.topicArn` is set.
- **Postmark** and **Brevo:** the events token, as `?token=` or as the basic auth password. They do not sign webhooks.

The events token:

- is created in **Delivery events**, or with `POST …/email/events-token`;
- is shown once. A new token replaces the old one.

Every event has a dedupe key, so a replayed request changes nothing. Requests that fail the check get `401 invalid_event_signature`.

## Suppressions

**Email log › Suppressions** lists the addresses the project does not send to:

- hard bounces and spam complaints reported by the provider;
- addresses the provider itself suppressed;
- addresses you added by hand, for example someone who asked not to get emails.

Emails to them are logged as `suppressed`, and not sent. Account emails (password resets) ignore the list.

**Addresses that cannot exist** are not sent to either. An address in a domain reserved for examples and tests (`example.com`, `example.org`, `example.net`, and names ending in `.test`, `.example`, `.invalid` or `.localhost`) is never handed to a real provider: the provider would refuse it, and refused messages hurt the sender's reputation. The email is logged as `suppressed` with `email_reserved_address`, and it does not count as a failure. This covers the demo people (`mira@example.com` and the others) on a server with a real provider. The capture transport and the [sandbox](#sandbox) still take such emails, so a local demo shows them.

The table shows the newest 200 addresses, 50 per page, with the reason and when each was added. **Search addresses** finds any other (`GET …/email/suppressions?q=`).

Remove an address only when you know it works again. Repeated bounces hurt your sender reputation.

## Automations, forms and alerts

- **Automations.** The [`email.send` step](../guides/automations.md) sends through the project's settings, with its branding.
  - Its output includes `messages: [{ id, to, status }]`, the log entries. Open the run and follow the link, or filter the log by run (`?runId=`).
  - A queued retry counts as accepted, so the step does not fail on a temporary error.
  - The idempotency key is the step's stable key plus the recipient, so a retried step never sends twice. A failed message with the same key is queued again: to the recipients of the retry (also when the log masks recipients), with the current suppression list and sandbox.
- **Form notifications** (`notify.emails` on a form) are logged with source `form`, and link to the submission in Submissions. With the form setting `notifyIncludeData: false`, the email carries only that link, not the submitted values ([Forms](../guides/forms.md)).
- **Automation failure alerts** and **analytics alerts** are logged with the sources `alert` and `analytics`. The analytics alert settings (`GET …/analytics/settings`) carry `emailStatus`, the [delivery status](#delivery-status) in short. The Studio says there where alert emails go when they are not delivered.
- **Plugins** log with source `plugin`.
- **Notifications to people** about their work (a submission assignment, an approval waiting, a failed scheduled publish) go to members only, and each person turns them off in Account › Notifications. Approvals and failed publishing log with source `notification`; Submission assignments with source `form` ([Emails reference](../reference/emails.md#project-mail)).

## The email layout

Every email Separe writes uses one layout: invitations, password resets, email changes, security notices, form notifications, Submission assignments, approvals, failed scheduled publishing, `email.send` steps, automation and analytics alerts, server notices (backups, disk space, expiring tokens, quotas) and test emails. It is built for real mail clients:

- **Plain text too.** Each email has a plain-text part with every link spelled out.
- **Outlook, Gmail, Apple Mail.** Tables for the layout, inline styles, a button that keeps its colour in Outlook, and a width of at most 520 px that shrinks to 320 px phones. Long names and links wrap.
- **Dark mode.** Apple Mail, iOS Mail, Outlook for Mac and phones, Outlook.com and Thunderbird get dark colours. Gmail darkens the email itself.
- **Preview text.** The first line in the inbox is a short summary, not the heading again.
- **No images needed.** The logo of the project's [brand](../guides/branding.md) is optional. When images are blocked, its alt text shows the project name. Outlook on Windows shows the name instead of the logo.
- **Safe links.** Only `https://`, `http://` and `mailto:` links are links. Every value is escaped.
- **Details.** Account and security emails end with a quieter **Details** block under the button: when (in the recipient's time zone and UTC), the account, who did it and through what, and, for the person's own requests, the device, IP address, location and user agent. Plain text gets aligned `Label: value` lines. What each email shows: [Emails reference](../reference/emails.md#details).
- **Left to right, in English.** The built-in emails have no right-to-left variant.

A message goes to at most **50 recipients** (`422 too_many_recipients`), the limit of Resend, Postmark and SES. A form notifies at most 50 addresses. For more people, send to a mailing list address.

## Account emails and invitations

**Account emails** (password resets, email-change confirmations and security notices, including the [new sign-in](../reference/emails.md#new-sign-in) notice) always use the **server's** transport ([Server admin › Email](#server-email)). They protect accounts, and must not depend on a project's settings.

- They are logged in the [account-email log](#account-email-log-and-send-again), for instance admins.
- They are never suppressed and never sandboxed.

**Invitations to a project** also use the server's transport and sender, because they invite people to the CMS rather than speak for the site. They are logged under the project (source `invite`), so its admins see whether the invitation went out. Only project admins see their body.

**Invitations to an organization** use the organization's transport and sender when it has one, and the server's otherwise. They are logged with the account emails. See [Account emails and organization invitations](#account-emails-and-organization-invitations).

One address gets at most 5 new invitations an hour from one project, organization or the server, and each invitation can be sent again 3 times an hour. The count is in the email log (all server processes), by the address without case and `+tag`. Over it: `429 rate_limited` with `Retry-After`.

**Server notices** (a failed server backup, a host's disk almost full, a token that expires within 7 days) use the server's transport and log in Server admin › Email with source `system`. An organization's notices (a quota near its limit, its expiring tokens) use the organization's transport when it has one. Each person turns them off in Account › Notifications ([Emails reference](../reference/emails.md#server-and-organization-notices)).

## For agents

The project's email tools, with the matching HTTP routes:

- **Read the settings:** `get_settings { section: "email" }`. HTTP: `GET /v1/projects/:pid/email`.
- **Change them:** the transport, its credentials, the sender and the branding are Studio only (`403 studio_only`, [Agent boundaries](../reference/permissions.md#agent-boundaries)). The log, the sandbox, debug mode and the rate limit change with `update_settings { section: "email", value }`. HTTP: `PATCH …/email`, which merges.
- **Send a test** (confirm): `send_test_email`. HTTP: `POST …/email/test`.
- **Read the log:** `list_email_messages`, `get_email_message`. HTTP: `GET …/email/messages[/:id]`.
- **Resend** (confirm): `call_api` `POST …/email/messages/:id/resend`.
- **Suppressions:** `call_api` `GET …/email/suppressions`, `set_email_suppression` (`suppressed: true` or `false`).
- **Domain check:** `call_api` `POST …/email/domain-check`.

A typical flow:

1. `get_settings { section: "email" }`.
2. With no transport, give the user the Studio link from `details.url` (or **Settings › Email**) to set the provider and key.
3. `send_test_email` to the user's address. Ask first. Report its `steps`.
4. The domain check (`call_api` `POST /v1/projects/<project>/email/domain-check`), then explain any missing DNS records.

What to know:

- The server's transport is not a project setting. Instance admins' agents read it with `get_settings` and `scope: "instance"` ([Server email for agents](#server-email-for-agents)).
- The email tools are the toolset `email` (`?toolsets=core,email`), in the policy groups `email.read` and `email.manage`. Changing the `email` settings section counts as `email.manage`.
- Agents never see credentials.

CLI: `separe api` with the email routes ([CLI reference](../reference/cli/content.md#common-calls)). Scripts: `fetch` on the same routes ([SDK: scripts](../reference/sdk/client.md#scripts-and-the-management-api)).

## Privacy and security

- **Permissions.** Owners and admins have `email:read` and `email:manage`. Editors, viewers and agent tokens get them only when granted ([Permissions](../reference/permissions.md)).
  - `email:read` shows the log (envelopes), the settings (never credentials) and suppressions.
  - A message whose body the caller may not read (a form notification without read access to that form's submissions, account mail without `admin`) shows masked recipients (`j***@example.com`). Only admins search the log by an address or a part of one.
  - Suppressed addresses are masked for everyone but admins. Only admins search them by more than the domain, and add or remove them by hand.
  - `email:manage` changes settings, sends tests and resends. Without `admin`, tests go to your own address or a project member's.
- **Bodies need the source's read access.** A form notification contains the submission. So reading its body needs read access to that dataset and type and, for tokens, the private-type grant, exactly like Submissions. Automation emails need `automations:read`, analytics alerts `analytics:read`, and invitations the `admin` role. Other notifications need the `admin` role; one about a note also needs read access to the note, so nobody but its author reads the body of a personal note's email. Agents get the same rule.
- **Credentials** are encrypted at rest with `SEPARE_SECRET_KEY` (AES-256-GCM), never returned, and replaced in errors and transcripts. Environment references (`env:NAME`) are refused on every level, so nobody can send a variable of the server to a mail server of their choice.
- **Outbound connections.** API providers use their fixed endpoints. A project's SMTP host must be a public address, unless the server runs on loopback or sets `SEPARE_ALLOW_PRIVATE_NETWORK=1`. The server's SMTP host (Server admin › Email, instance admins only) may be private. No SMTP host may be link-local ([Private networks](#private-networks)).
- **Server credentials** (Server admin › Email) are sealed the same way, and never returned. The audit entry `instance.email_updated` names them (`smtp.password:set`), never their values.
- **The server log** never receives the text of project emails. The `log` transport prints only the envelope.

## Troubleshooting

- **Status `captured`, nothing arrives.** The project uses the dev inbox or the server log, often because it inherits a development server's default. Choose a provider.
- **`email_not_configured`.** A credential or field is missing, a stored credential contains a line break, or `SEPARE_SECRET_KEY` changed so a credential cannot be decrypted. Enter it again.
- **`email_auth_failed`.** Wrong SMTP password or API key, or the key may not send from this domain.
- **`email_rejected` with `550` or `422`.** The server refused the sender or the recipient. Check that From is on a verified domain.
- **`email_host_blocked`.** The SMTP host of a project or an organization is, or resolves to, a private address on a public server. Use a public relay, or set `SEPARE_ALLOW_PRIVATE_NETWORK=1` for a trusted internal relay. A link-local address is always refused.
- **`SMTP server does not offer STARTTLS`.** Use port 465 with TLS, or (local relays only) encryption **None**.
- **Stuck in `queued` with `email_rate_limited`.** More than `rateLimitPerHour` emails in the last hour. Raise the limit if that is expected.
- **Mail lands in spam.** Run the domain check, and add the SPF, DKIM and DMARC records it suggests.
- **No delivery events.** Check the webhook URL, and the signing secret or events token. The provider's webhook log shows Separe's answer. `401 invalid_event_signature` names what is missing.
- **`secret_key_missing` when saving.** Set `SEPARE_SECRET_KEY` on the server, and restart. Generate it with:

  ```bash
  openssl rand -base64 32
  ```

- **`email_transport_invalid`.** The connection check failed. The failing step in `details.steps` says where, and its hint what to change; `details.response` has the server's answer. See [Check connection and test email](#check-connection-and-test-email).
- **Resend says `restricted_api_key` in the transcript.** A sending-only key cannot list the domains. That is fine: the check passes and says so. Send a test email to prove the From domain; the next check then shows Sender as ok.
- **`organization_email_locked`, and Organization settings › Email is read-only.** An instance admin turned organization transports off in Server admin › Email ([Turning organization email off](#turning-organization-email-off)). Projects use the server's transport, or their own in Settings › Email.
- **`organization_suspended` in the log.** The project's organization is suspended. It sends no email until an instance admin lifts the suspension.
- **Invitations and password resets do not arrive.** Server admin › Email shows the transport in use. `capture` or `log` (the default) delivers nothing, so choose SMTP or a provider. Failed account emails are in **Server admin › Message log**, with **Send again**.

## See also

- [Configuration](../reference/configuration.md#settings-that-are-not-variables): email has no environment variables.
- [Emails reference](../reference/emails.md): every email, the conventions and the notification settings.
- [HTTP API: email](../reference/http-api/email.md#email), [MCP tools: email](../reference/mcp-tools/automations-and-analytics.md#email), [CLI: separe api](../reference/cli/content.md#common-calls), [SDK: scripts](../reference/sdk/client.md#scripts-and-the-management-api).
- [Automations](../guides/automations.md), [Forms](../guides/forms.md), [Access control](../guides/access-control.md).
- [Server AI](../guides/ai.md): Server admin › AI sets the server's LLM the same way.
