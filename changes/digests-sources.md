Module: digests

Summary:
- Digests: more sections (AI runs, agent goals, AI spend, automation runs, comments waiting for you, email delivery, plugin sections such as Search insights), server digests for instance admins in Server admin › Digests, and the hour in each recipient's own time zone.
- Pause every digest of a project, an organization or the server at once, in the Studio and over HTTP (agents with `call_api`).
- `separe digest list | preview | send` in the client CLI.

### Added
- **Second-batch sections**, also in the dashboard builder's catalogue (none on the default dashboard): **AI runs** (failed and waiting runs), **Agent goals** (goals whose check found work or failed), **Automation runs** (failed or timed-out runs, paused automations), **Comments waiting for you**, **AI spend** (against the period before, by feature and agent, the budget) and **Email delivery** (failed, bounced, complaints). Each renders with the recipient's own access and is left out when nothing happened.
- **Server digests.** **Server admin › Digests** (instance admins) with the same editor; sections are server health, backups, disk and storage, and updates; recipients are instance admins. Routes under `/v1/instance/digests`, and `scope: "instance"` on the digest tools.
- **Plugin digest sections.** A plugin's dashboard widget with `digest(ctx, settings, period)` is a digest section of its scope, bounded like the built-in ones ([plugin API: digest sections](../docs/reference/plugin-api/context.md#digest-sections)). SEO insights adds **Search insights**.
- **Pause every digest** of a place: **Pause all** on the Digests page (until resumed, a day, a week, 30 days), and `PUT …/digests/pause` (agents call it with `call_api`; `list_digests` shows the pause). An organization's pause holds its projects' digests, the server's every digest. Scheduled runs are skipped and **Send now** answers `409 digests_paused`; tests and dry runs still work. Recorded as `digest.paused` and `digest.resumed`.
- **Each recipient's time zone.** A daily, weekly or monthly digest goes out at its hour in the zone the person set in Account › Notifications, else the digest's (`schedule.recipientZones`, on by default; a custom cron keeps the digest's zone).
- **`separe digest`** in the client CLI: `list`, `preview <id> [--as] [--html]`, `send <id> --dry-run | --yes`, with `--org <id>` and `--instance`.
- **`view=content`** on `GET /v1/projects/:projectId/activity`: the content changes a reader with `content:read` may see, without network details.

### Changed
- **Recent activity** in a digest shows a recipient without `activity:read` the content changes they may read (their datasets, types and documents, linked to the documents) instead of leaving the section out.
- The editor's preview shows the period in the digest's (or the recipient's) time zone, as the email says it, not in the browser's time.

### Fixed
- The **Recent activity** dashboard widget and digest section read the activity route's `events` (they showed nothing).
