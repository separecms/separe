Summary:
- Added: **Message log.** Server admin › Message log shows every email and channel message of the whole server, with statistics, the projects where messages fail and the most frequent errors.
- Security: The body of a digest addressed to one person is shown only to that person, also in the server's and an organization's email log.

### Added

- **Server admin › Message log** lists emails and channel messages of the server, its organizations and its projects in one place, with one set of statuses. Filter by project, organization, level, type, status, kind, template, recipient and period; the filters are in the address. Each message has its own page, with **Send again** where its log allows it ([Message log](docs/self-hosting/email.md#message-log)).
- **API**: `GET /v1/instance/messages`, `/v1/instance/messages/stats` and `/v1/instance/messages/:id`, for instance admins ([HTTP API](docs/reference/http-api/email.md#message-log)).
- **MCP**: `list_email_messages` and `get_email_message` with `scope: "instance"` take `everywhere: true`, with filters for organizations, projects, level, type and period, and `stats: true` for the statistics.
- **Demo**: a week of sample messages in several projects and both organizations.

### Changed

- **Server admin › Email** links to the Message log instead of its own list of account emails. Links to one email (`/instance/email/<id>`) work as before.

### Security

- **Digests to one person**: instance admins and organization administrators no longer see the body of another person's digest in the email logs, and agents never do. A digest sent again keeps the rule.
