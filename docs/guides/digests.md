---
updated: 2026-12-17
---

# Digests

A digest is one email on a schedule that tells people what happened: what the team edited, which tasks wait for them, which documents cannot be published, how many form submissions arrived, what the AI agents did, whether the project is healthy. An administrator defines it once for a project or an organization, and an instance admin for the server. Each recipient gets their own copy, rendered with their own access, at the hour in their own time zone.

Digests are an optional [module](../self-hosting/modules.md#digests-digests). It is off until an instance admin turns it on. A person's own daily digest of mentions and replies (**Account › Notifications**) is not part of it and works either way.

**On this page**

- [Turn it on](#turn-it-on)
- [Project, organization and server digests](#project-organization-and-server-digests)
- [Sections](#sections)
- [Sections from plugins](#sections-from-plugins)
- [Recipients](#recipients)
- [Schedule](#schedule)
- [Time zones](#time-zones)
- [What each person sees](#what-each-person-sees)
- [Preview, test and send now](#preview-test-and-send-now)
- [History](#history)
- [Pause every digest](#pause-every-digest)
- [Unsubscribing](#unsubscribing)
- [Delivery and branding](#delivery-and-branding)
- [Limits](#limits)
- [Agents and the API](#agents-and-the-api)
- [The command line](#the-command-line)

## Turn it on

1. An instance admin opens **Server admin › Modules & plugins** and turns on **Digests**.
2. A project admin opens **Settings › Digests** in the project, an organization administrator opens **Organization settings › Digests**, or an instance admin opens **Server admin › Digests**.
3. Select **New digest**, add sections, choose the recipients and the schedule, and check the preview on the right.
4. Select **Create digest**, then **Send a test to me**.

From the command line:

```bash
npx separe-server instance on digests
```

An organization or a project can turn the module off for itself in its **Modules & plugins**.

## Project, organization and server digests

- **A project digest**: **Settings › Digests**. Only project admins define them. Its sections are the project's dashboard widgets, read in one dataset (the project's default unless you choose another).
- **An organization digest**: **Organization settings › Digests**. Only organization administrators define them. Its sections are the organization's dashboard widgets: projects that need attention, usage and activity.
- **A server digest**: **Server admin › Digests**. Only instance admins define them, and only instance admins get them. Its sections are the server's dashboard widgets: **Server health** (failing and warning checks), **Backups** (failed runs and warnings), **Disk and storage** (news only when a disk runs low; otherwise a note) and **Updates** (a new release, and whether it has security fixes).

## Sections

A section is a [dashboard widget](dashboards.md) that can tell what happened in a period. You pick it from **Add a section**, give it a heading if you like, and set it up with the same settings form as on the dashboard.

Project sections:

- **Tasks for you**: open tasks of the recipient.
- **Recently edited**: documents changed in the period.
- **Documents that cannot be published**: drafts with validation errors.
- **Submissions**: new form submissions per form (counts only, never what people typed).
- **Recent activity**: activity log entries in the period, optionally only some actions (`document.*`, `ai.*`). A recipient who may not read the activity log (no `activity:read`, such as an editor) gets the content changes they may read instead: only their datasets, types and documents, with names but no email or IP addresses, each linked to its document.
- **Project health**, **Backups**, **Webhook deliveries**: problems only (a failing backup, failed deliveries).
- **API traffic**, **Content at a glance**, **Coming up**, **Comments for you**, **Knowledge bases**, **AI agents**, **View**, **Query**: what the widget shows, for the period.
- **AI runs**: runs started in the period (the assistant's and the agents'): done, failed and waiting for a person, the failed and waiting ones with their report line. A project admin gets every run, anyone else their own.
- **Agent goals**: standing goals of the custom agents whose check in the period found documents to fix, or whose check failed (project admins, the agents module on).
- **Automation runs**: runs that failed or timed out in the period, and automations paused because their owner lost a permission (`automations:read`).
- **Comments waiting for you**: open comment threads that wait for the recipient's answer (the comments module on).
- **AI spend**: the cost of AI in the period against the period before, by feature and agent, and the budget (project admins and `analytics:read`).
- **Email delivery**: emails that failed, bounced or drew a complaint in the period, with recipients masked as in the email log (`email:read`).
- **Text**: a note of your own (Markdown: paragraphs, lists, bold, links).

Organization sections: **Projects** (those that fail or warn), **Needs attention**, **Usage** and **Activity**.

A section with nothing new in the period is left out of the email. A **Text** section is a note: it never makes a digest worth sending on its own.

## Sections from plugins

A plugin's dashboard widget with a `digest()` function is a section too, listed with the built-in ones while the plugin is on. **SEO insights** adds **Search insights**: clicks and impressions of the period against the period before, and the top queries. Search Console reports two or three days late, so a period without its days yet shows the last 28 days. How to write one: [plugin API: digest sections](../reference/plugin-api/context.md#digest-sections).

## Recipients

Choose one of two ways:

- **People and roles you choose** (`assigned`): the people and the roles you name get it. A project names built-in roles (owner, admin, developer, editor, contributor, viewer) or custom roles. An organization names administrator, developer or member.
- **Members who subscribe** (`subscribe`): members turn it on themselves in **Account › Notifications**. Roles, when you choose some, limit who may.

Recipients are worked out at every run, so a new editor gets the next digest without a change. A person who leaves the project gets none.

## Schedule

- **Every day**, **Every week** (on a weekday) or **Every month** (on day 1 to 28), at an hour.
- **Custom**: a cron expression such as `0 8 * * 1-5`. At most four runs a day.
- **Time zone**: the project's by default (UTC for an organization and the server).
- **Quiet days**: weekdays without a digest. The next digest covers them.

The editor lists the next three runs.

## Time zones

A daily, weekly or monthly digest goes out at its hour in each recipient's own time zone: someone in Tokyo gets an 08:00 digest at 08:00 in Tokyo, someone in Bratislava at 08:00 in Bratislava.

- **The rule**: a person who set a time zone in **Account › Notifications** gets it in that zone. Everyone else gets it in the digest's time zone.
- **Quiet days** count in the person's own zone as well.
- **Turn it off** with **At this hour in each recipient's own time zone** (`schedule.recipientZones: false`): everyone gets it at the hour in the digest's zone.
- **A custom (cron) schedule** always runs in the digest's zone.
- **The period** in the email and in the editor's preview is in the zone that copy follows, for example *from 9 Dec, 08:00 to 16 Dec 2026, 08:00 (Asia/Tokyo)*.
- **A changed zone** takes effect from the person's next own send time.

## What each person sees

Each recipient's digest is rendered with their access, as their dashboard is:

- A section whose widget they could not see is left out (a viewer gets no **Project health**).
- Lists show only documents, types and datasets they may read.
- A recipient whose sections are all empty gets no email. Turn off **Skip when there is nothing new** to send it anyway.

Each person's period starts where their last digest of this definition ended, at most 31 days back. Their first one covers the time since the schedule last fired: a week for a weekly digest, the weekend for the Monday copy of a daily digest with quiet weekends. A digest skipped because nothing was new loses nothing: the next one covers that time.

## Preview, test and send now

The editor's right side shows the email as you would get it now, and updates as you change the digest. Each section is marked **Shown**, **Nothing new** or **Not visible**.

- **Preview as**: choose a recipient to see their copy. The activity log records it (`digest.previewed`).
- **Send a test to me**: your own copy, to your address only, with `[Test]` in the subject and no unsubscribe link.
- **Send now**: says first how many recipients would get it, then sends it to them and records a run.

## History

The **History** tab lists each run, newest first: scheduled or by hand, how many were sent and skipped, and for every recipient what happened:

- **Sent**
- **Nothing new**
- **Unsubscribed**
- **No address**
- **Failed**, with the error

Runs are kept for 90 days. The emails themselves are in the [email log](../self-hosting/email.md) with the source `digest`.

## Pause every digest

**Pause all** on the Digests page stops every digest of the place at once: for a holiday, an incident or a migration. Choose how long:

- until someone resumes them
- for a day
- for a week
- for 30 days

A pause reaches down:

- **The server's** pause (**Server admin › Digests**) holds every defined digest of the server.
- **An organization's** holds its own digests and those of its projects.
- **A project's** holds its own.

While digests are paused:

- Scheduled runs are skipped. Each person's next digest covers the time since their last one, as after quiet days.
- **Send now** is refused (`409 digests_paused`). A dry run and **Send a test to me** still work.
- The page shows the pause, and who lifts it: a pause of the organization or the server is lifted there.

**Resume all** (or **Resume now** on the notice) lifts it; a pause with an end lifts itself. The activity log records `digest.paused` and `digest.resumed`. A person's own daily digest (**Account › Notifications**) is never paused here.

## Unsubscribing

Every digest has an unsubscribe link (and a one-click `List-Unsubscribe` header) for that digest only. A person can also turn a digest off and on in **Account › Notifications › Digests**.

Only the person can subscribe again: an administrator who names them or their role again does not undo it. The history shows them as **Unsubscribed**.

## Delivery and branding

A project digest goes through the project's email transport and branding; a project that inherits uses the server's. Where the email branding has no name or logo, the project's brand (else its organization's) fills it in. An organization digest goes through the organization's transport and carries the organization's brand. A server digest goes through the server's transport. The digest job runs every five minutes, and a run that stopped halfway mails nobody twice.

## Limits

- 20 digests per project, organization or server
- 12 sections per digest
- 500 recipients per digest
- four runs a day
- 31 days per period

## Agents and the API

Every part has an agent path. The MCP tools take `scope` (`project`, `organization`, or `instance` with an instance admin's personal agent token):

- `list_digest_sources`: the sections a digest can have, with their settings schema.
- `list_digests`: the digests; with `id` one of them, with `runs: true` its history.
- `upsert_digest`: create or change one; `dryRun: true` answers the preview and the next runs.
- `delete_digest`
- `preview_digest`: the email as you get it, or `as` one recipient.
- `send_digest`: `test: true` to you, `dryRun: true` for who would get it, otherwise a real send (`confirm: true`).
- Pausing every digest is a route an agent calls with `call_api`: `PUT …/digests/pause` with `{ "paused": true, "until": "<ISO time>" }` (`until` optional), `{ "paused": false }` to resume. `list_digests` answers the pause in force (`pause`).

A good order for an agent:

1. `list_digest_sources`.
2. `upsert_digest` with `dryRun: true`: read the preview and the next runs.
3. The same call without `dryRun`.
4. `send_digest` with `test: true`.

For example, a weekly digest for the editors:

```json
{ "tool": "upsert_digest", "arguments": { "name": "Weekly editorial digest", "sections": [{ "source": "recently-edited" }, { "source": "tasks" }], "recipients": { "mode": "assigned", "roles": ["editor"] }, "schedule": { "preset": "weekly", "weekday": 1, "hour": 8 }, "dryRun": true } }
```

The HTTP routes are under `/v1/projects/:projectId/digests`, `/v1/organizations/:organizationId/digests` and `/v1/instance/digests`, and a person's own list is `/v1/auth/digests`: [HTTP API: digests](../reference/http-api/email.md#digests). The errors are [digest error codes](../reference/http-api/error-codes/operations.md#digest-error-codes).

## The command line

`separe digest` lists, previews and sends digests, with an admin token or your login (`separe login`):

```bash
separe digest list
separe digest preview <id> --as <user id>
separe digest send <id> --dry-run
separe digest send <id> --yes
```

Add `--org <id>` for an organization's digests, or `--instance` for the server's. All options: [CLI: digest](../reference/cli/content.md#digest).
