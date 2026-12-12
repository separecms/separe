# Email

Two kinds of email settings: the **project's** delivery (form notifications, automation emails, alerts) and the **server's** own transport (invitations, password resets, security notices, and the mail of every project whose provider is "Server default"). Guide: [Email](../../../docs/self-hosting/email.md); for agents: [Email for agents](../../../docs/self-hosting/email.md#for-agents).

## Project email

Reading needs `email:read`; changing settings, test emails, resending and suppressions need `email:manage`. The tools are in the toolset `email`. Credentials are write-only: you can set them, never read them.

Email is core: SMTP, the dev inbox, the log and the API providers (Resend, Postmark, SES, Mailgun, SendGrid, Brevo), with delivery events, suppressions and the domain check. There is no module to turn on; a provider is a transport choice.

1. **Look first**: `get_settings { section: "email" }` returns the provider, `ready`, `missing`, the effective transport, webhook URLs and `status`: the delivery status with `mode` (`delivers`, `sandbox`, `failing`, `not_configured`, `dev_inbox` or `log`), the last email's outcome, a one-line `message` and a `hint`. `list_email_messages` with `status: ["failed", "bounced", "complained"]` shows what went wrong; `get_email_message` gives one email's error, hint, events and transcript.
2. **Set up a provider** with what the user gives you: `update_settings { section: "email", value: { provider, from, <provider>: { apiKey | serverToken | … } } }`; SMTP is `{ provider: "smtp", smtp: { host, port, user, pass } }`. Never invent credentials and never paste them anywhere else. `from` must be on a domain the provider verified. Check first: the same call with `verify: true` in the value and `dryRun: true` connects (or calls the provider) without sending or saving; then send it without `dryRun` (keep `verify: true`: a failed check saves nothing).
   - Report `verify.steps` (each `{ id, title, status: ok | warn | fail | skipped, message, hint }`): all `ok` means the connection works; a `warn` step (an unverified From domain, an SES sandbox) is a limit to tell the user with its `hint`. A Resend sending-only key is a working key (`access: ok`), not a problem.
   - On `422 email_transport_invalid`, report the failing step of `details.steps` (its `message` and `hint`), not the transcript, and ask the user for the corrected value.
3. **Test**: `send_test_email` (`confirm: true`) to an address the **user** names. Report `ok`, the provider message id, and on failure the failing step of `steps` with its `message` and `hint`.
4. **Domain**: `call_api` `POST /v1/projects/<project>/email/domain-check` (body `{ domain?, selector? }`), and explain each missing SPF, DKIM or DMARC record in one sentence, with the record to add ([Sender domain](../../../docs/self-hosting/email.md#sender-domain-spf-dkim-and-dmarc)).
5. **Staging or a new automation**: turn on the sandbox (`sandbox: { enabled: true, to: [<user's address>] }`) so nobody else gets mail; debug mode (`debug: { minutes: 60 }`) records transcripts.
6. **Suppressions**: `call_api` `GET /v1/projects/<project>/email/suppressions` (query `q`); `set_email_suppression` with `suppressed: true` when someone asked not to get emails; `suppressed: false` (`confirm: true`) only when the user says the address works again. Without the admin permission the list shows masked addresses (`j***@example.com`), `q` searches the domain only, and `set_email_suppression` is not offered: ask a project admin.
7. **Send again**: `call_api` `POST /v1/projects/<project>/email/messages/<id>/resend` (`confirm: true`) sends a logged email again to its original recipients, when its body was stored.
8. Form notifications contain personal data: their bodies stay hidden unless you may read that submission type. Do not ask for broader access just to read them.
9. A message goes to at most 50 recipients (`422 too_many_recipients`), the providers' own limit, and a form's `notify` list takes at most 50 addresses: suggest a mailing list address for more.

`get_project_context` lists email in `setup`; `get_instance_status { part: "health" }` reports every project's email as the check `project_email`.

## Organization email

Organization administrators can give every project of the organization one transport. Projects whose provider is **Inherit** then send through it (else through the server's); a project with its own provider overrides it.

1. **Look first**: `get_settings` with `scope: "organization"` and `section: "email"` shows the organization's transport, which projects override it, and whether the server locks it (`409 organization_email_locked`).
2. **Set it** with the fields the user gives: `update_settings` with `scope: "organization"`, `section: "email"` and a `value` of `kind: "smtp"` and `smtp: { host, port, security, username }` plus `password`, or an API provider with its key; `fromAddress` is required. Run it with `dryRun: true` and `verify: true` in the value first, then `confirm: true` with `verify: true`, and `testTo` only to an address the user names. SMTP hosts must be public mail servers (`422 email_host_blocked`).
3. Organization invitations use it too; password resets never do.
4. **Remove it**: `call_api` `DELETE /v1/organizations/<id>/email` (confirm).

Details: [Organization email](../../../docs/self-hosting/email.md#organization-email).

## Server email (instance admins)

The server's transport lives in Server admin › Email in the Studio. Only an instance admin's personal agent token (with `admin`, no organization scope) reaches these settings: `get_settings` and `update_settings` with `scope: "instance"` and `section: "email"`. Guide: [Server email](../../../docs/self-hosting/email.md#server-email).

1. **Look first**: `get_settings` with `scope: "instance"` and `section: "email"`. `source` is `stored` (saved in Server admin › Email) or `default` (the dev inbox on a localhost server, the server log elsewhere: nothing is delivered). The server's email has no environment variable. `effective.delivers`, `problem` and `log` (account emails of the last 24 hours by status) show whether mail goes out. `secrets` says which credentials are set, never their values.
2. **Collect** what the user gives you: the kind (`smtp`, `resend`, `postmark`, `ses`, `mailgun`, `sendgrid`, `brevo`), the sender (`fromName`, `fromAddress`), the SMTP host, port and security (587 `starttls`, 465 `tls`, `none` only for a local relay) and the credential (`password`, `apiKey`, `serverToken` or `secretAccessKey`). Never invent credentials and never repeat them back. Gmail and Google Workspace need an app password; Microsoft 365 needs SMTP AUTH on for the mailbox; Mailgun over SMTP uses the domain's SMTP credentials.
3. **Check without saving**: `update_settings` with `scope: "instance"`, `section: "email"`, the fields and `verify: true` in `value`, and `dryRun: true`. It connects to the SMTP server (or calls the provider) without sending. Report `verify.steps`, and a `warn` step's `message` and `hint`. On `422 email_transport_invalid`, report the failing step of `details.steps` (its `message` and `hint`) and `details.cause` (`port_blocked`, `auth_failed`, `tls`, `host_not_found`, `connection_refused`, …), and ask the user for the corrected value. A blocked port needs another port (2525) or an HTTP API provider, not another password.
4. **Save**: the same call with `confirm: true` instead of `dryRun` (and `testTo` in the value, with an address the **user** names, to send a real test email). It applies at once. Report `effective`, `test.ok` and, on a failed test, the failing step of `test.steps`.
5. **Back to the default**: `call_api` `DELETE /v1/instance/email` with `confirm: true`, only when the user asks; nothing is delivered afterwards.
6. **Failed invitations or password resets**: `call_api` `GET /v1/instance/email/messages` with `query: { status: "failed" }`, then `GET /v1/instance/email/messages/<id>` for the error and hint. After the transport is fixed, `call_api` `POST /v1/instance/email/messages/<id>/resend` with `confirm: true` sends a failed one again (within a day of the failure). Their bodies carry sign-in links and stay hidden from you.

## Notifications to people

Every email Separe sends, who gets it and how to stop it: [Emails reference](../../../docs/reference/emails.md). A person turns emails about their work (assignments, approvals, alerts, failed scheduled publishing, expiring tokens, server and quota alerts) off in Account › Notifications.

- With a personal agent token or an OAuth connection, `call_api { path: "/v1/auth/notifications" }` reads the person's switches and `call_api { method: "PATCH", path: "/v1/auth/notifications", body: { email: { "tasks.approval": false } } }` changes them. Change them only when the person asks. A read-only credential is refused: the person changes them in Account › Notifications, or connects with write access.
- A person who gets too many emails can have the kinds that can wait (mentions, replies, approvals, Submission assignments) in one daily digest: the same `PATCH` with `digest: true`, and `digestHour` and `timeZone` for when it comes. Alerts and reminders always go out at once.
- Every email a person can turn off has a one-click unsubscribe link at the bottom. Bodies in the email log show it as `[redacted]`: never try to use or rebuild it.
- `list_email_messages` filters by `template` (the message's tag, such as `submission-assigned`; the answer's `templates` lists them with counts) and, for admins, `recipient` (an address or a part of one, `@example.com`).
- `list_email_messages` and `get_email_message` read other logs with `scope`: `"organization"` (the organization's invitations and notices, for its administrators) and `"instance"` (the server's account emails and notices, for an instance admin).
- A project or organization token acts for nobody: both answer `403 forbidden`.
- Account and security emails and invitations cannot be turned off.

## On the host

On the CMS host, `npx separe-server api` calls the same routes from a terminal (`api POST email/test --data '{"to": "<address>"}'`, `api GET email/messages`, `api GET email`, `api POST email/domain-check`); `npx separe-server doctor --send-test <address>` checks the server transport. Troubleshooting table: [Email: troubleshooting](../../../docs/self-hosting/email.md#troubleshooting).
