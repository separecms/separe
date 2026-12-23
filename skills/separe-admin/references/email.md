# Email

Two kinds of email settings: the **project's** delivery (form notifications, automation emails, alerts) and the **server's** own transport (invitations, password resets, security notices, and the mail of every project whose provider is "Server default"). Guide: [Email](../../../docs/self-hosting/email.md); for agents: [Email for agents](../../../docs/self-hosting/email.md#for-agents).

## Project email

Reading needs `email:read`; changing settings, test emails, resending and suppressions need `email:manage`. The tools are in the toolset `email`. The transport, its credentials, the sender, the domain and the branding are [Studio only](../../../docs/reference/permissions.md#agent-boundaries) for every level: a person sets them in Settings › Email (the organization's Settings › Email, Server admin › Email). The name and logo of emails are the project's Brand (`get_settings { section: "brand" }`), not an email setting. Agents read the settings and the log, test, resend, manage suppressions and change the sandbox, debug mode and rate limits.

Email is core: SMTP, the dev inbox, the log and the API providers (Resend, Postmark, SES, Mailgun, SendGrid, Brevo), with delivery events, suppressions and the domain check. There is no module to turn on; a provider is a transport choice.

1. **Look first**: `get_settings { section: "email" }` returns the provider, `ready`, `missing`, the effective transport, webhook URLs and `status`: the delivery status with `mode` (`delivers`, `sandbox`, `failing`, `not_configured`, `dev_inbox` or `log`), the last email's outcome, a one-line `message` and a `hint`. `list_email_messages` with `status: ["failed", "bounced", "complained"]` shows what went wrong; `get_email_message` gives one email's error, hint, events and transcript.
2. **Set up a provider**: `update_settings { section: "email" }` with a provider, a sender or credentials answers `403 studio_only`. Tell the user which provider and sender to enter, and give them `details.url`. Never ask for credentials in chat. `from` must be on a domain the provider verified. The Studio checks the connection before it saves; a `warn` step (an unverified From domain, an SES sandbox) is a limit to explain.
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
2. **Set it or remove it**: Studio only (the organization's Settings › Email). Give the user `details.url`; SMTP hosts must be public mail servers (`422 email_host_blocked`).
3. Organization invitations use it too; password resets never do.

Details: [Organization email](../../../docs/self-hosting/email.md#organization-email).

## Server email (instance admins)

The server's transport lives in Server admin › Email in the Studio. An instance admin's personal agent token (with `admin`, no organization scope) reads it with `get_settings { scope: "instance", section: "email" }`; setting it is Studio only. Guide: [Server email](../../../docs/self-hosting/email.md#server-email).

1. **Look first**: `get_settings` with `scope: "instance"` and `section: "email"`. `source` is `stored` (saved in Server admin › Email) or `default` (the dev inbox on a localhost server, the server log elsewhere: nothing is delivered). The server's email has no environment variable. `effective.delivers`, `problem` and `log` (account emails of the last 24 hours by status) show whether mail goes out. `secrets` says which credentials are set, never their values.
2. **Prepare** with the user: the kind (`smtp`, `resend`, `postmark`, `ses`, `mailgun`, `sendgrid`, `brevo`), the sender, the SMTP host, port and security (587 `starttls`, 465 `tls`, `none` only for a local relay). Gmail and Google Workspace need an app password; Microsoft 365 needs SMTP AUTH on for the mailbox; Mailgun over SMTP uses the domain's SMTP credentials. A blocked port needs another port (2525) or an HTTP API provider, not another password.
3. **Save in the Studio**: give the user `details.url` (Server admin › Email). The Studio checks the connection and sends a test.
4. **Afterwards**: `get_settings { scope: "instance", section: "email" }` shows `effective.delivers`; on the host, `npx separe-server doctor --send-test <address>` sends a test.
6. **Failed invitations or password resets**: `call_api` `GET /v1/instance/email/messages` with `query: { status: "failed" }`, then `GET /v1/instance/email/messages/<id>` for the error and hint. After the transport is fixed, `call_api` `POST /v1/instance/email/messages/<id>/resend` with `confirm: true` sends a failed one again (within a day of the failure). Their bodies carry sign-in links and stay hidden from you.

## Notifications to people

Every email Separe sends, who gets it and how to stop it: [Emails reference](../../../docs/reference/emails.md). A person turns emails about their work (assignments, approvals, alerts, failed scheduled publishing, expiring tokens, server and quota alerts) off in Account › Notifications.

- With a personal agent token or an OAuth connection, `call_api { path: "/v1/auth/notifications" }` reads the person's switches and `call_api { method: "PATCH", path: "/v1/auth/notifications", body: { email: { "tasks.approval": false } } }` changes them. Change them only when the person asks. A read-only credential is refused: the person changes them in Account › Notifications, or connects with write access.
- A person who gets too many emails can have the kinds that can wait (mentions, replies, approvals, Submission assignments) in one daily digest: the same `PATCH` with `digest: true`, and `digestHour` and `timeZone` for when it comes. Alerts and reminders always go out at once.
- Every email a person can turn off has a one-click unsubscribe link at the bottom. Bodies in the email log show it as `[redacted]`: never try to use or rebuild it.
- `list_email_messages` filters by `template` (the message's tag, such as `submission-assigned`; the answer's `templates` lists them with counts) and, for admins, `recipient` (an address or a part of one, `@example.com`).
- `list_email_messages` and `get_email_message` read other logs with `scope`: `"organization"` (the organization's invitations and notices, for its administrators) and `"instance"` (the server's account emails and notices, for an instance admin).
- **What fails anywhere on the server** (an instance admin): `list_email_messages { scope: "instance", everywhere: true, range: "7d", stats: true }` answers the totals, the failure rate, `places` (projects and organizations, most failures first) and the most frequent `errors`, chat, webhook and SMS messages included. Then list them with `status: ["failed"]` and `projects: ["<id>"]`, and read one with `get_email_message { scope: "instance", everywhere: true, id }`: `sendAgain` is the call that sends it again. Recipients can be masked, and you cannot search by them.
- A project or organization token acts for nobody: both answer `403 forbidden`.
- Account and security emails and invitations cannot be turned off.

## On the host

On the CMS host, `npx separe-server api` calls the same routes from a terminal (`api POST email/test --data '{"to": "<address>"}'`, `api GET email/messages`, `api GET email`, `api POST email/domain-check`); `npx separe-server doctor --send-test <address>` checks the server transport. Troubleshooting table: [Email: troubleshooting](../../../docs/self-hosting/email.md#troubleshooting).
