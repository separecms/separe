---
updated: 2026-12-31
---

# HTTP API: email

The email transport, the email log, notifications, digests and unsubscribe links.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Email](#email)
- [Message log](#message-log)
- [Digests](#digests)

## Email

Per-project email settings, the email log (also the outbox and the dev inbox) and test emails, suppressions, the sender-domain check and the delivery-event webhooks. Guide: [Email](../../self-hosting/email.md).

Each level has the same routes under its `…/email`: a project (`/v1/projects/:projectId/email`), an organization (`/v1/organizations/:oid/email`) and the server (`/v1/instance/email`). They are the settings (`GET`, `PATCH`; `DELETE` removes an organization's or the server's transport), `POST …/test`, `POST …/domain-check`, `GET …/messages[/:id]` and `POST …/messages/:id/resend`. A level leaves out only what does not apply: a project has no `DELETE` (its provider "Inherit" uses the organization's or the server's transport), and an organization's log has no resend. Suppressions and the events token are a project's.

Every message goes to at most 50 recipients. Sends with more (an automation, a plugin, a form) fail with `422 too_many_recipients`.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/projects/:projectId/email` | S, T | `email:read` | The project's email settings and status. |
| PATCH | `…/email` | S, T | `email:manage` | Merge the fields you send (see [settings](../../self-hosting/email.md#project-settings)). `verify` checks the connection first, `dryRun` saves nothing. |
| POST | `…/email/events-token` | S, T | `email:manage` | A new events token for webhooks without signatures (Postmark, Brevo, SES): `{ token, urls }`. |
| POST | `…/email/test` | S, T | `email:manage` | `{ to?, settings? }` sends the test message now (default recipient: you), with its [steps](#steps-of-a-check). |
| POST | `…/email/domain-check` | S, T | `email:read` | Check SPF, DKIM and DMARC. |
| GET | `…/email/messages` | S, T | `email:read` | The log, newest first. |
| GET | `…/email/messages/:id` | S, T | `email:read` | `{ message, events, transcript, body, bodyHidden?, bodyNotStored? }`. |
| POST | `…/email/messages/:id/resend` | S, T | `email:manage` + body access | Sends the stored body again to the original recipients (a new entry with source `resend`) → `{ message }` (`502` when the new message failed). |
| GET | `…/email/suppressions` | S, T | `email:read` | `{ suppressions: [{ projectId, address, reason: bounce \| complaint \| manual, detail, messageId, createdBy, createdAt }] }`. |
| POST | `…/email/suppressions` | S, T | `email:manage` | `{ address, detail? }` → `201 { address, created: true }` (`200` with `created: false` when it was already listed). Audited as `email.suppression_added`. |
| DELETE | `…/email/suppressions/:address` | S, T | `email:manage` | Removes the address (URL-encoded) → `{ ok: true }`; `404 not_found` when it is not listed. Audited as `email.suppression_removed`. |
| POST | `/p/:projectId/v1/email/events/:provider` | provider | – | Delivery events from `resend`, `postmark`, `ses`, `mailgun`, `sendgrid` or `brevo` → `{ ok, received, applied, duplicates, unmatched, confirmed? }`. |
| GET | `/v1/instance/email/messages`, `/v1/instance/email/messages/:id` | S | instance admin | The log of account emails and server notices (project id null): the same shapes and filters. |
| GET | `/v1/email/unsubscribe/:token` | public | – | The page of a [one-click unsubscribe](../emails.md#one-click-unsubscribe) link, with an **Unsubscribe** button. Changes nothing (mail scanners fetch links). `404` page for a link that does not work. |
| POST | `/v1/email/unsubscribe/:token` | public | – | Unsubscribes: the page's button or the mail app's RFC 8058 request (body `List-Unsubscribe=One-Click`). |
| POST | `/v1/instance/email/messages/:id/resend` | S | instance admin | Send a failed account email again. |
| POST | `/v1/instance/email/test` | S | instance admin | `{ to? }` (default: you) sends a test email through the server's transport → `200 { ok, message, transcript, error, steps }`, as at the other levels: `ok` and `error` (`{ code, message, hint }`) say how the send went. Logged as source `test`. |
| POST | `/v1/instance/email/domain-check` | S | instance admin | The domain check for the server's sender (Server admin › Email). |

- **POST `/v1/email/unsubscribe/:token`**: No session or CSRF token: the signed link is the authority. → `{ unsubscribed: true, kind, kinds }` (an HTML page for `Accept: text/html`). `404 invalid_unsubscribe_link`; `429 rate_limited` after 30 links that do not work in a minute from one address (per server process; a valid link always works). Recorded as `user.unsubscribed`. A link of a [defined digest](#digests) (kind `digest:<id>`) unsubscribes the person from that digest only: `kinds` is `["digest:<id>"]` (empty when they already were), recorded as `digest.unsubscribed`, and only the person can subscribe again.

- **GET `/v1/projects/:projectId/email`**:

  ```text
  { settings, secrets, ready, missing, problem,
    effective: { provider, from, replyTo, delivers, inherited, level },
    inherits: { level, organization, transport, host, label, from, delivers, problem },
    instance: { transport, from, delivers, source }, status, module: { enabled },
    events: { tokenSet, urls, auth } | null, updatedAt, updatedBy }
  ```

  - `status` is the [delivery status](../../self-hosting/email.md#delivery-status), from the settings and the email log.
  - `secrets` maps each credential name to `{ set, hint, updatedAt }`. `hint` is the first and last four characters of values of 20 characters or more (`re_a…a1b2`), the last four of values of 16–19 characters. Values are never returned.
  - `instance.source` says where the server's transport comes from: `stored` or `default`.
  - `inherits` says what the provider `inherit` sends through: the organization's transport when it has one, else the server's. Its `label` reads like "Organization: Acme (SMTP smtp.acme.com)".
  - `effective.level` says which level sends: `project`, `organization` or `server`.
- **POST `…/email/domain-check`**: the body is `{ domain?, selector? }`. The defaults are the From domain and `settings.domain.dkimSelector`. An invalid domain is `422 invalid_domain`; a selector that is not a DNS label is `400 bad_request`. A DNS lookup that fails reports that check as `warn` (could not be checked).

  ```text
  { domain, status, checks: [{ id: spf | dkim | dmarc, status: pass | warn | fail, summary, records, hint?,
    selector? }], checkedAt }
  ```
- **POST `/v1/instance/email/messages/:id/resend`**: Sends a **failed** account email again to its original recipients, through the transport in use. Audited as `email.resent`.
  - It makes a new entry with source `resend`, and answers `{ message }`. `502` when the new attempt failed.
  - Bodies of failed account emails are kept for one day, for this.
  - Errors: `409 email_not_resendable` (not failed), `409 email_body_not_stored` (older than a day) and `404 not_found` (an unknown id, or a project email).
- **PATCH `…/email`**: merges the fields you send and returns the settings view. Audited as `email.settings_updated`, with credential names only.
  - `provider`: `inherit`, `capture`, `log`, `smtp`, `resend`, `postmark`, `ses`, `mailgun`, `sendgrid` or `brevo`.
  - Other fields: `from`, `replyTo`, `smtp`, `postmark`, `ses`, `mailgun`, `sendgrid`, `sandbox`, `debug: { minutes }` (0–1440), `log`, `rateLimitPerHour`, `branding: { accentColor, footer }` and `domain`.
  - The name and logo of emails are the project's [brand](projects.md#brand). `branding.name` and `branding.logoUrl` are in the answer only when an earlier version stored them. They can be sent back unchanged or removed with `null`; another value is `422 invalid_email_settings`.
  - Credentials go inline (`resend: { apiKey }`), or in `secrets: { "resend.apiKey": "…" | null }`. A line break or an `env:` reference in one is `422 invalid_email_settings`.
  - `smtp.host` is never a link-local address (`422 invalid_email_settings`), also with `SEPARE_ALLOW_PRIVATE_NETWORK`.
  - Control fields, as for the [server's email](#server-email):
    - `verify: true` checks the project's own transport that the change leads to, before saving: for SMTP, connect, `EHLO`, `STARTTLS`, `AUTH` and `QUIT`; for API providers, one authenticated `GET`. It never sends. A failed check saves nothing.
    - `dryRun`, also `?dryRun=true`: validate (and with `verify`, check) and save nothing. The answer adds `dryRun: true` and `preview: { settings }`.
    - An empty body with both checks the saved transport (the Studio's **Check connection**). A project on `inherit` has nothing of its own to check: one step `inherit`, `skipped`.
  - The answer is the settings view, plus `verify` (`{ ok, kind, status, summary, steps, transcript, details }` or `null`; [steps](#steps-of-a-check)).
  - Errors: `422 invalid_email_settings` with `details.field` (and `details.missing`), `422 email_transport_invalid` (the check failed; `details.steps`), and `400 secret_key_missing` without `SEPARE_SECRET_KEY`.
- **POST `…/email/events-token`**: the token is shown once, and replaces the previous one. Audited as `email.events_token_rotated`.
- **POST `…/email/test`**: always answers `200 { ok, message, transcript, error, steps }`. Audited as `email.test_sent`.
  - Without `admin`, `to` may only be your own address or a project member's (leave it out to send to yourself); any other address answers `403` before the suppression list is read, so a test cannot tell whether a guessed address is suppressed.
  - `settings` tests unsaved changes, with the same shape as PATCH. Nothing is saved.
  - `steps` say how far the message got ([steps](#steps-of-a-check)): for SMTP up to `message`, for a provider `key`, `sender` and `message`. A failed test marks the failing step.
  - `transcript` is the redacted SMTP or API conversation.
  - Errors: `422 invalid_email`, and `429 rate_limited` after 10 tests in 10 minutes.
- **GET `…/email/messages`**: the log, newest first. `counts` holds the messages per status in the last 30 days, and `templates` (`[{ template, count }]`, most used first) the templates (tags) of the last 30 days.

  ```text
  { messages: [{ id, projectId, status, source, ref, tag, from, replyTo, to, originalTo, subject, provider,
    providerMessageId,
                 attempts, nextAttemptAt, error, hasBody, hasTranscript, sensitive, createdAt, updatedAt, sentAt }],
    page, pageSize, total, pages, sort, order, counts, templates }
  ```

  - Filters: `status`, `source` and `template` (comma-separated; `template` is the message's tag, up to 20), `q` (subject, recipients, tag), `to` (an address or a part of one), `runId`, `documentId` and `automationId`. A `template` or `to` that is too long answers `400 bad_request` with a hint.
  - Messages whose body the caller may not read come with masked recipients and `recipientsHidden: true`. The addresses are masked in the error text, the delivery events and the transcript too.
  - Without `admin`, `q` searches the subject and the tag only. Searching or sorting by an address (`to`, `q` with an `@`, `sort=to`) answers `403`.
  - Paging: `page`, `pageSize` (default 50, max 200), `sort` and `order` ([Paged lists](../http-api.md#paged-lists)).
- **GET `…/email/messages/:id`**: `body` (`{ text, html }`) is returned only when it is stored and you may read the source. Otherwise `bodyHidden` says why.
  - Form mail needs `content:read` on its dataset and type, and, for tokens, the private-type grant.
  - Automation mail and automation alerts need `automations:read`.
  - Analytics alerts need `analytics:read`.
  - Invitations need `admin`.
- **POST `…/email/messages/:id/resend`**: `409 email_not_resendable` (account mail, still queued, masked recipients), `409 email_body_not_stored`, `403` without body access. Audited as `email.resent`.
- **GET `…/email/suppressions`**: `q` filters by address. `limit`: default 200, up to 1000.
  - Without `admin`, addresses are masked (`j***@example.com`, `masked: true`), also inside `detail`, and `q` matches the domain only. A `q` with an `@` answers `403`. Adding and removing addresses by hand (`POST`, `DELETE`) needs `admin` as well (`403` otherwise, `details.required: "admin"`): the list, masked or not, would confirm whether a guessed address was there.
- **POST `/p/:projectId/v1/email/events/:provider`**: each provider authenticates its own way ([Delivery events](../../self-hosting/email.md#delivery-events)).
  - A failed check, an unknown project or a missing secret is `401 invalid_event_signature`.
  - Signed timestamps must be within 5 minutes. Replays are acknowledged and ignored.
  - Bodies up to 1 MB (`413 payload_too_large`).
  - Other errors: `400 invalid_event`, and `502 event_verification_unavailable` when the SNS certificate cannot be fetched.
- **GET `/v1/instance/email/messages`, `/v1/instance/email/messages/:id`**: account emails carry sign-in links. So `body` is returned only for emails kept in the dev inbox or printed to the server log. Otherwise `bodyHidden` says why. The body of a digest addressed to one person is returned only to that person, here and in an organization's log.
- **Unsubscribe links in bodies**: every log (project, organization, server) returns the body, its `headers` and the `transcript` with the recipient's unsubscribe token replaced by `[redacted]`, so whoever reads the log cannot turn that person's emails off.
- **Account emails and agents**: the server log and an organization's log never return the body of an account email (an invitation or reset with a sign-in link) to an agent, also in dev-inbox mode (`bodyHidden`).

Messages:

- **Statuses**: `queued`, `sent`, `captured` (dev inbox or `log`, not delivered), `failed`, `suppressed`, `delivered`, `bounced` and `complained`.
- **Sources**: `automation`, `form`, `alert`, `analytics`, `invite`, `account`, `test`, `plugin` and `resend`.
- **Error codes** in a message's `error.code` (not HTTP errors): `email_send_failed` (temporary, retried), `email_auth_failed`, `email_rejected`, `email_not_configured`, `email_host_blocked`, `email_body_not_stored`, `email_suppressed`, `email_reserved_address` (an example or test domain; nothing sent), `email_demo_seed` (written by the demo seed; nothing sent), `email_rate_limited` (waiting), `email_bounced` and `organization_suspended`.
- **`level`**: `project`, `organization` or `server`, whose transport sent it.
- **`organizationId`**: the organization whose transport sent it, or of an organization invitation.

### Server email

The server's transport, as set in **Server admin › Email**. It sends account emails, and the email of every project on "Inherit" whose organization has no transport of its own ([Organization email](#organization-email)). Guide: [Server email](../../self-hosting/email.md#server-email).

- Instance admins only.
- `401` for callers that are not a signed-in user (API, project and organization tokens).
- `403` for users who are not instance admins, organization administrators too.
- Responses are `Cache-Control: private, no-store`.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/email` | S | instance admin | The setting and its effect. |
| PATCH | `/v1/instance/email` | S | instance admin | Change the setting. |
| DELETE | `/v1/instance/email` | S | instance admin | Remove the saved setting and its credentials: back to the default (the dev inbox on a development server, the server log elsewhere). |

- **GET `/v1/instance/email`**: MCP: `get_settings { scope: "instance", section: "email" }`.

  ```text
  { source: "stored" | "default", settings, secrets, effective: { transport, configured, from, replyTo,
    delivers }, problem, defaultKind,
    kinds: [{ id, label, api, available }], module: { enabled }, updatedAt, updatedBy, organizations, log }
  ```

  - `source`: `stored` (saved in Server admin › Email) or `default` (the dev inbox on a localhost server, the server log elsewhere).
  - `settings` is the saved setting, or the default one when nothing is saved:

    ```text
    { kind, fromName, fromAddress, replyTo, smtp: { host, port, security, username, timeoutSeconds, authMethod },
      postmark: { stream }, ses: { region, accessKeyId, configurationSet }, mailgun: { domain, region } }
    ```

  - `secrets` maps `smtp.password`, `resend.apiKey`, `postmark.serverToken`, `ses.secretAccessKey`, `mailgun.apiKey`, `sendgrid.apiKey` and `brevo.apiKey` to `{ set, hint, updatedAt }`.
  - `problem` (`{ code, message, hint }` or `null`): the saved setting cannot be used, for example a credential sealed with another secret key.
  - `log`: account emails per status in the last 24 hours.
  - `organizations`: whether organizations may send through their own transport (`false`: every organization uses this one).
- **PATCH `/v1/instance/email`**: merges over the current setting. Fields you leave out keep their value. A saved change applies at once. The transport, credentials, sender, branding and `organizations` are Studio only for agents and tokens (`403 studio_only`); the other fields stay open to them (MCP `update_settings { scope: "instance", section: "email" }`).
  - `organizations: false` turns organization transports off for the whole server, `true` allows them again ([Turning organization email off](../../self-hosting/email.md#turning-organization-email-off)). Sent alone, it changes nothing else; it asks for the same confirmation and notifies the instance admins like a transport change.
  - The body holds the fields of `settings`. `smtp`, `postmark`, `ses` and `mailgun` are objects. `resend`, `sendgrid` and `brevo` take only their key.
  - Credentials go inline (`smtp: { password }`, `resend: { apiKey }`, `postmark: { serverToken }`, `ses: { secretAccessKey }`, `mailgun: { apiKey }`, `sendgrid: { apiKey }`, `brevo: { apiKey }`), or as `secrets: { "smtp.password": "…" | null }`. `null` removes one. A line break or an `env:` reference in one is `422 invalid_email_settings`.
  - `smtp.host` may be a private address, never a link-local one (`422 invalid_email_settings`).

  Control fields:
  - `dryRun`, also `?dryRun=true`: validate and verify, save nothing.
  - `verify: true`: for SMTP, connect, `EHLO`, `STARTTLS`, `AUTH` and `QUIT`. For API providers, one authenticated `GET`. It never sends.
  - `testTo`: send the test email there. After saving, it goes through the new transport. On a dry run, through the unsaved one. It is logged with source `test`.

  The answer is the `GET` view (without `log`), plus `verify` (`{ ok, kind, status, summary, steps, transcript, details }` or `null`) and `test` (`{ ok, message, transcript, error, steps }` or `null`). A dry run adds `dryRun: true` and `preview: { settings, from, replyTo }`. See [Steps of a check](#steps-of-a-check).

  Errors:
  - `422 invalid_email_settings`: `details.field`, and `details.missing` for an incomplete setting;
  - `422 email_transport_invalid`: verify failed, nothing saved;
  - `422 invalid_email`: `testTo`;
  - `400 secret_key_missing`;
  - `429 rate_limited`: more than 10 test emails in 10 minutes.

  Audited as `email.test_sent`, and as `instance.email_updated`, never with values:

  ```text
  { kind, fields, credentials: ["smtp.password:set"], verified }
  ```
- **DELETE `/v1/instance/email`**: → the `GET` view (without `log`). Audited as `instance.email_reset`.

Example: check an SMTP setting without saving it, then save it and send a test.

```bash
curl -X PATCH "$SEPARE/v1/instance/email?dryRun=true" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "kind": "smtp", "fromName": "Acme CMS", "fromAddress": "cms@acme.com",
        "smtp": { "host": "smtp.office365.com", "port": 587, "security": "starttls",
                  "username": "cms@acme.com", "password": "…" },
        "verify": true }' | jq .verify
```

→ the check, shortened:

```json
{ "ok": true, "kind": "smtp", "status": "ok",
  "summary": "Connected to smtp.office365.com:587 over TLS, logged in with AUTH LOGIN.",
  "steps": [ … ], "transcript": [ … ], … }
```

Save the same settings, check them and send a test email:

```bash
curl -X PATCH "$SEPARE/v1/instance/email" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "kind": "smtp", "fromName": "Acme CMS", "fromAddress": "cms@acme.com",
        "smtp": { "host": "smtp.office365.com", "port": 587, "security": "starttls",
                  "username": "cms@acme.com", "password": "…" },
        "verify": true, "testTo": "me@acme.com" }'
```

A failed check:

```json
{ "error": { "code": "email_transport_invalid", "message": "The SMTP server refused the login: …",
  "details": { "kind": "smtp", "stage": "auth", "cause": "auth_failed", "smtpCode": 535,
    "response": "535 5.7.8 Username and Password not accepted",
    "steps": [ { "id": "connect", "status": "ok", … }, …, { "id": "auth", "title": "Login", "status": "fail",
      "message": "The SMTP server refused the login: …", "hint": "Check the username and password. …" },
      { "id": "sender", "title": "Sender", "status": "skipped", "message": "Not checked: an earlier step failed." } ],
    "transcript": [ … ] },
  "hint": "Check the username and password. Gmail and Google Workspace need an app password (with 2-Step Verification on); Microsoft 365 needs SMTP AUTH turned on for the mailbox; …" } }
```

`details.stage` is `connect`, `tls`, `auth`, `api` or `smtp`; provider checks carry `status` (the provider's HTTP status) instead of `smtpCode`.

### Steps of a check

Every connection check (`verify`) and every test email answers the same list of steps, for the server's, an organization's and a project's transport. Agents report the steps; the transcript is the raw evidence.

```text
steps: [{ id, title, status: ok | warn | fail | skipped, message, hint? }]
```

- **`status`**: `ok` passed; `warn` works with a limit (the `hint` says what to do); `fail` stopped here (the `message` is the error in one sentence, the `hint` the next step); `skipped` was not run, or not needed.
- **The verdict**: `verify.status` is `ok`, or `warn` when a step warns. A failed check is `422 email_transport_invalid` with the steps in `details.steps`: the failing step marked, the steps after it `skipped`. Its `message` and `hint` are the error's.
- **SMTP** ids, in order: `connect`, `greeting`, `tls` (before `greeting` for TLS on port 465), `auth`, then `sender` (a check skips it: only a test email shows whether the server accepts the sender), and for a test email `recipients` and `message`. `tls` is `skipped` for an unencrypted relay on the same machine and `warn` for one elsewhere; `auth` is `skipped` without a user name.
- **API providers**: `key` (the API key, server token or access key), `access` where the provider's answer says what the key or account may do, and `sender`. A test email adds `message`. A provider that cannot be reached fails at `connect`.
  - Resend: a sending-only key is `access: ok` ("enough to send; the domain list cannot be read with it"). With a full key, `sender` is `ok` for a verified From domain and `warn` for one that is not verified or not in the account.
  - Mailgun: `sender` from the sending domain's state (`active`, unverified: `warn`, disabled: `fail`, a sandbox domain: `warn`); `404` fails `sender` (the domain or the region).
  - SendGrid: `access` from the key's scopes (no `mail.send`: `fail`).
  - Amazon SES: `access` from the account (sandbox: `warn`, sending paused: `fail`). A key without `ses:GetAccount` is `access: warn`, not a failure.
  - Postmark: `access` says whether the server is live or in sandbox mode (`warn`).
  - The other answers leave `sender` `skipped`: a test email proves it. Once the email log has an email this transport's provider accepted from the From domain in the last 30 days, `sender` is `ok` and names the day.
- **Dev inbox** and **server log**: one step, `local`.
- Known provider errors read as one sentence with the next step (a restricted or invalid key, an unverified domain, the wrong region, an IP restriction, a blocked port, a refused login). Unknown ones keep the provider's message.

### Organization email

The email transport of one organization. Projects on the provider "Inherit", and the organization's invitations, send through it ([Organization email](../../self-hosting/email.md#organization-email)).

Precedence: a project's own provider, then the organization's transport, then the server's.

- Organization administrators only: people, the `administrator` organization token, or an administrator's personal agent token.
- Developers, members and project admins get `403 forbidden` (`details.required: "organization:administrator"`).
- Other organizations and project tokens get `404 organization_not_found`. Anonymous callers get `401`.
- Writes refuse suspended organizations (`423 organization_suspended`) and read-only agent credentials.
- Responses are `Cache-Control: private, no-store`.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/organizations/:oid/email` | S, T | organization administrator | The organization's email transport and status. |
| PATCH | `/v1/organizations/:oid/email` | S, T | organization administrator | Set the transport; merges over the current one. |
| POST | `/v1/organizations/:oid/email/test` | S, T | organization administrator | Send a test email through the transport in use. |
| POST | `/v1/organizations/:oid/email/domain-check` | S, T | organization administrator | `{ domain?, selector? }`: SPF, DKIM and DMARC of the sender domain (default: the From domain of the transport in use), as the project's check. A DNS read for `call_api` (no `confirm`). |
| DELETE | `/v1/organizations/:oid/email` | S, T | organization administrator | Remove the transport and its credentials; projects on Inherit and invitations go back to the server's. |
| GET | `/v1/organizations/:oid/email/messages` | S, T | organization administrator | The organization's own mail, newest first: its invitations, test emails and the notices about it (quota, expiring organization tokens). |
| GET | `/v1/organizations/:oid/email/messages/:id` | S, T | organization administrator | `{ message, events, transcript, body, bodyHidden?, bodyNotStored? }`; `404 not_found` for a message of another organization or of a project. |

- **POST `/v1/organizations/:oid/email/test`**: the body is `{ to? }` (default: you). It uses the organization's transport, or the server's while it has none, and answers `{ ok, message, transcript, error, steps, through }`. Through the server's transport, an organization administrator gets one step `send` and no transcript. Nothing is saved.
- **GET `/v1/organizations/:oid/email/messages`**: the project log's filters and [paging](../http-api.md#paged-lists), plus `counts` of the last 30 days. Each project's mail stays in that project's log.

- **The organization's log**: an invitation's body (it carries a sign-in link) follows the server log's rule: shown only while it was never delivered (the dev inbox, the server log), not the kept body of a failed one, and never to an agent (an organization token or a personal agent token). For agents its recipients are masked (`recipientsHidden: true`), and agents do not search or sort by an address (`q` matches the subject and tag; `to`, `q` with an `@` and `sort=to` answer `403`). MCP: `list_email_messages` and `get_email_message` with `scope: "organization"`.

- **GET `/v1/organizations/:oid/email`**:

  ```text
  { source: "stored" | "none", locked, lock: { reason: "off" } | null, settings, secrets,
    effective: { level: "organization" | "server", transport, label, from, replyTo, delivers, ready }, problem,
    server: { transport, label, from, delivers, source }, invitations: { level }, kinds: [{ id, label, api,
      available }],
    module: { enabled }, privateNetwork, projects: [{ id, name, provider,
      uses: "organization" | "project" | "server" }],
    log, suspended, updatedAt, updatedBy }
  ```

  - `settings` has the shape of [`GET /v1/instance/email`](#server-email). `kind` is `smtp` or an API provider.
  - `secrets` maps each credential to `{ set, hint, updatedAt }`, never the value.
  - `effective.label` reads "Organization: Acme (SMTP smtp.acme.com)" or "Server default (Dev inbox)".
  - `log`: the last 24 hours of email through the organization's transport, by status.
  - `privateNetwork`: whether SMTP hosts on private networks are allowed (`SEPARE_ALLOW_PRIVATE_NETWORK`).
- **PATCH `/v1/organizations/:oid/email`**: the body is as for [`PATCH /v1/instance/email`](#server-email). The transport, credentials, sender and branding are Studio only for agents and tokens (`403 studio_only`); `DELETE` too.
  - Fields: `kind` (`smtp`, `resend`, `postmark`, `ses`, `mailgun`, `sendgrid`, `brevo`), `fromName`, `fromAddress` (required), `replyTo`, `smtp`, `postmark`, `ses` and `mailgun`.
  - Credentials go inline, or in `secrets`, with the same rules.
  - Control fields: `dryRun` (also `?dryRun=true`), `verify` and `testTo`.
  - The answer is the `GET` view plus `verify` and `test`. A dry run adds `dryRun: true` and `preview`.
  - SMTP hosts must be public. Literal private or loopback addresses and `localhost` are `422 email_host_blocked`, unless `SEPARE_ALLOW_PRIVATE_NETWORK`. Link-local addresses are always `422 invalid_email_settings`. Connections go through the outbound guard.
  - Errors: `422 invalid_email_settings`, `422 email_transport_invalid`, `422 email_host_blocked`, `422 invalid_email` (`testTo`), `400 secret_key_missing`, `409 organization_email_locked`, `423 organization_suspended` and `429 rate_limited` (10 test emails per organization in 10 minutes).
  - Audited as `organization.email_updated` (credential names only) and `email.test_sent`.
- **DELETE `/v1/organizations/:oid/email`**: → the `GET` view. Allowed while organization transports are locked. Audited as `organization.email_reset`.

## Message log

Every email and every channel message of the server, its organizations and its projects, in one list. Guide: [Message log](../../self-hosting/email.md#message-log).

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/v1/instance/messages` | S | instance admin | The list, newest first. |
| GET | `/v1/instance/messages/stats` | S | instance admin | Statistics of the same filters. |
| GET | `/v1/instance/messages/:id` | S | instance admin | One message: an email (`eml_…`) or a channel message (`ndl_…`). |

Filters of the list and the statistics. Lists are comma-separated, up to 50 values:

- `organization`: organization ids, with the messages of their projects.
- `project`: project ids.
- `level`: `server`, `organization` or `project`.
- `type`: `email`, or a channel kind (`slack`, `teams`, `discord`, `google_chat`, `webhook`, `sms`).
- `status`: `sent`, `waiting`, `failed`, `skipped` or `captured`.
- `source` and `template`: as in the email log.
- `recipient`: an address or a part of one (emails only).
- `q`: text of the message, its channel or its rule.
- `range`, or `from` and `to`, with `tz`: the period. Without them, the whole log.

**The shared statuses** stand for the words of the two logs. A row keeps its own word in `originalStatus`:

- `sent`: `sent` and `delivered`.
- `waiting`: `queued` and `pending`.
- `failed`: `failed`, `bounced` and `complained`.
- `skipped`: `suppressed` and `skipped`.
- `captured`: `captured`.

**GET `/v1/instance/messages`** is [paged](../http-api.md#paged-lists): 50 per page, at most 200.

```text
{ messages: [{ id, kind: email | channel, type, status, originalStatus, source, template, subject,
    to, recipientsHidden?, channel: { id, name, kind } | null, rule: { id, name } | null, provider,
    attempts, error: { code?, message, hint?, status? } | null, level,
    organization: { id, name } | null, project: { id, name } | null, createdAt, completedAt }],
  page, pageSize, total, pages, sort, order, period }
```

**GET `/v1/instance/messages/stats`** takes `compare=previous` for the totals of the period before.

```text
{ period, total, byStatus: { sent, waiting, failed, skipped, captured }, failureRate, previous?,
  series: { unit: hour | day, buckets: [{ at, total, sent, … }] },
  places: [{ level, organization, project, total, byStatus, failureRate, lastFailedAt }],
  types, sources, templates, errors: [{ error, count, lastAt, types }] }
```

- `failureRate` is failed ÷ (sent + failed), or `null` when there are none.
- `series` counts by hour for 72 hours or less, else by day (UTC).
- `places` has the 50 with the most failures first. `errors` has the 10 most frequent, without addresses.

**GET `/v1/instance/messages/:id`**:

- An email answers like the email log, with `entry` (the row) and `sendAgain`.
- A channel message answers `{ entry, delivery, sendAgain }`. The channel's URL, credentials and phone numbers are never in it.
- `sendAgain` is `{ method, path }` of the resend or the retry that applies, or `null`.
- `404 not_found`: an unknown id, a project in the trash, or a channel message while the notifications module is off.

Agents of an instance admin see masked recipients where the email log masks them. `recipient`, `q` with an `@` and `sort=to` answer them `403`.

## Digests

[Digests](../../guides/digests.md) of the `notifications` module: digests a project admin, an organization administrator or an instance admin defines, sent on a schedule to each recipient with their own access. The same routes under a project (`/v1/projects/:projectId`, permission `admin`), an organization (`/v1/organizations/:oid`, administrators; a credential limited to some projects reads only) and the server (`/v1/instance`, instance admins; its recipients are instance admins, role `admin`). While the module is off, a project's routes answer `404 module_disabled`, and so do an organization's and the server's.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `…/digest-sources` | S, T | `admin` | The sections a digest can have: `{ sources: [{ id, title, description, category, settingsSchema, repeatable, visibleToYou }], targets, aiSummary }` (below). |
| GET | `…/digests` | S, T | `admin` | `{ canManage, digests }`, each with `scheduleLabel`, `nextRunAt`, `lastRun` and `paused`. |
| POST | `…/digests` | S, T | `admin` | Create a digest → `201 { digest, nextRuns, upcoming }`. `dryRun` saves nothing and answers `{ dryRun, digest, nextRuns, upcoming, preview }`. |
| POST | `…/digests/preview` | S, T | `admin` | `{ definition, as? }`: preview a definition that is not saved. |
| GET | `…/digests/:id` | S, T | `admin` | `{ digest }`. |
| PATCH | `…/digests/:id` | S, T | `admin` | Change it; absent fields keep their value. `dryRun` as on create. |
| DELETE | `…/digests/:id` | S, T | `admin` | Delete it with its history and subscriptions. |
| POST | `…/digests/:id/preview` | S, T | `admin` | `{ as? }`: the email as you get it now, or as one recipient (recorded as `digest.previewed`). |
| POST | `…/digests/:id/test` | S, T | `admin` | Send your own copy to you, marked `[Test]` → `{ sent, to, messageId, status, sections, summary? }`. |
| POST | `…/digests/:id/send` | S, T | `admin` | Send it now to every recipient and channel → `{ run, deliveries }`. `dryRun` → `{ dryRun, recipients, targets?, wouldSend }`. |
| GET | `…/digests/:id/runs` | S, T | `admin` | The history, newest first (`?page=`, `?pageSize=` up to 100): `{ runs: [{ …, deliveries }], total }`. |
| GET | `/v1/auth/digests` | S, T | signed in | The digests you get or may subscribe to: `{ digests: [{ id, name, level, mode, place, schedule, receives, state }] }`. |
| PUT | `/v1/auth/digests/:id/subscription` | S, T | signed in | `{ subscribed }`: your own choice. Recorded as `digest.subscribed` or `digest.unsubscribed`. |

- **The body of a digest**:

  ```json
  {
    "name": "Weekly editorial digest",
    "description": "What the team edited and what waits",
    "dataset": "production",
    "sections": [{ "source": "recently-edited", "title": "Edited this week", "settings": { "limit": 8 } }, { "source": "tasks" }],
    "recipients": { "mode": "assigned", "people": ["usr_…"], "roles": ["editor"] },
    "schedule": { "preset": "weekly", "weekday": 1, "hour": 8, "timeZone": "Europe/Bratislava", "quietWeekdays": [], "recipientZones": true },
    "skipWhenEmpty": true,
    "enabled": true,
    "aiSummary": { "enabled": false },
    "targets": [{ "channel": "nch_…" }],
    "audienceRole": "viewer"
  }
  ```

  - `sections`: up to 12, each `{ source, title?, settings?, key? }`; `source` is a source id and `settings` follow its `settingsSchema`.
  - `recipients.mode`: `assigned` (the people and roles named) or `subscribe` (members opt in; `roles` limit who may). Project roles are built-in roles or custom roles by id or name; organization roles are `administrator`, `developer` and `member`; the server's role is `admin`. People must be members (instance admins for the server).
  - `schedule.preset`: `daily`, `weekly` (`weekday` 0 Sunday to 6 Saturday), `monthly` (`monthDay` 1 to 28) or `custom` (`cron`, at most four runs a day). `timeZone` defaults to the project's (UTC for an organization and the server).
  - `schedule.recipientZones` (default `true`): a daily, weekly or monthly digest goes out at `hour` in each recipient's own time zone (Account › Notifications), else in `timeZone`. A custom schedule always runs in `timeZone`. `nextRunAt` is the earliest send time of any zone.
  - `dataset`: project digests only; the project's default when left out.
  - `aiSummary`: `{ "enabled": true }` opens each copy with an AI summary ([AI summary](../../guides/digests.md#ai-summary)). A project's is paid from its AI budget; an organization's and the server's use the server's models, with no budget.
  - `targets`: up to 10 [channels](automations-and-webhooks.md#notifications-to-channels) of the digest's own place: the project's, the organization's or the server's. A digest of a private dataset has none. Targets get theirs at the digest's own time zone.
  - `audienceRole`: the role the targets' copy is rendered as: `viewer` (default), `contributor`, `editor` or `developer`; never private types or form submissions. An organization digest's copy is rendered as that role in each project's public datasets. A server digest has none (`null`): its sections are the server's, and its channels get the copy an instance admin sees.
  - Adding, changing or removing `targets` or `audienceRole`, and deleting a digest that has targets, are Studio only: agents and tokens get `403 studio_only` ([agent boundaries](../permissions.md#agent-boundaries)). A write that sends them back unchanged runs.
- **The catalogue** (`GET …/digest-sources`): `targets: { audienceRoles, channels: [{ id, name, kind, kindTitle, target, state }] }` (the place's own channels; `audienceRoles` empty for the server); `aiSummary: { available, reason, message, hint }` (whether a summary can be written now).
- **The next runs** (`upcoming` of a create, a change and a dry run): `[{ at, timeZone, local, recipients, channels }]`, the next three, soonest first. `at` is the UTC time, `local` the same moment on the clock of `timeZone` (for example `Mon 21 Dec, 08:00`), `recipients` how many people get theirs then and `channels` how many targets. With recipient zones each zone has its own runs; the digest's own zone has runs only when someone or a channel follows it. `nextRuns` lists the same `at` values.
- **A digest** as the API answers it also has `aiSummary`, `audienceRole` and `targets: [{ key, channel, name, kind, kindTitle, state }]` (`name` is null and `state` is `missing` when the channel was deleted).
- **Pausing every digest** of a place is `PUT …/notification-pauses` with `{ "part": "digests", "paused": true }` ([pauses](automations-and-webhooks.md#notifications-to-channels)). While paused, scheduled runs are skipped and a send answers `409 notifications_paused`; a dry run and a test still work.
- **Preview** (`preview` of a dry run, and the preview routes): `{ subject, html, text, markdown, period: { from, to, timeZone, text }, as, paused?, sections: [{ key, source, title, outcome }], empty, wouldSend, recipients: [{ id, name, email, state }] }`. `outcome` is `shown`, `empty`, `hidden` (the person could not see the widget), `unavailable` or `error`. `state` is `ok`, `opted_out` or `unreachable`. `period.timeZone` is the zone this copy follows (the person's own or the digest's) and `period.text` the period as the email says it. With targets it also has `audience: { role, available, sections, markdown, empty, wouldSend }`: the copy the channels get. A preview never calls the AI model: with the summary on, a placeholder stands where it goes.
- **A run**: `{ id, kind: "scheduled" | "manual", cutoff, startedAt, finishedAt, recipients, sent, skipped, failed, aiCalls, aiUsd }`; each delivery has `userId`, `periodFrom`, `periodTo`, `status` (`sent`, `skipped_empty`, `opted_out`, `unreachable`, `failed`), `emailMessageId`, `error` and `summary` (null, `written`, or the plain line the copy carried instead). A target's delivery has `target: { key, name, kind, kindTitle }` and `user: null`; its `emailMessageId` is the notification delivery's id. Runs are kept 90 days.
- **Recorded** as `digest.created`, `digest.updated`, `digest.deleted`, `digest.test_sent` and `digest.sent`.
- **Errors**: `400 digest_section_invalid`, `400 digest_source_unknown`, `400 digest_recipient_not_member`, `400 digest_schedule_invalid`, `422 invalid_timezone`, `400`/`409 digest_limit_reached`, `404 digest_not_found`, `409 conflict` (a send of a digest that is off), `409 notifications_paused`. See [digest error codes](error-codes/operations.md#digest-error-codes).
