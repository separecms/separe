---
updated: 2026-12-31
---

# Activity log

The activity log answers "what happened": who created, changed, published or deleted what, when, from where and how. Use this page to read, filter, export and archive it.

In the Studio: [See what changed and restore an older version](../manual/history.md).

The log records every change made in the Studio, over the API, by MCP agents, automations and plugins, and every security and admin action. Each project, each organization and the instance has one. Reads are not in it. They are in [Analytics](../self-hosting/analytics.md).

**On this page**

- [In the Studio](#in-the-studio)
- [What is recorded](#what-is-recorded)
- [Reading an event](#reading-an-event)
- [Coalesced edits](#coalesced-edits)
- [Bulk writes and MCP calls](#bulk-writes-and-mcp-calls)
- [Filters, period and paging](#filters-period-and-paging)
- [Saved filters](#saved-filters)
- [Live](#live)
- [Exports](#exports)
- [Retention and the archive](#retention-and-the-archive)
- [What is recorded: settings and limits](#what-is-recorded-settings-and-limits)
- [Privacy](#privacy)
- [Permissions](#permissions)
- [For agents](#for-agents)
- [API](#api)

## In the Studio

Open **Activity** in one of three places:

- **A project:** in the sidebar's **Insights** section, next to Analytics (with `activity:read`).
- **The whole server:** **Server admin › Activity**.
- **An organization:** its **Activity**, in the organization's sidebar (organization administrators). An agent connection limited to some projects of the organization reads the events of those projects only, without the organization's own events ([Organizations: a connection limited to some projects](organizations.md#a-connection-limited-to-some-projects)).

### The events

The events are one paged grid, newest first, like a timeline. Each row has four columns:

- **When**: the date and time. Hover for the absolute moment and time zone.
- **Who**: the avatar and the name on one line. Under it, the channel (Studio, MCP, API token, CLI, Automation, Plugin, System) and, for an agent, whose connection it used: "for Jan Horecny · MCP".
- **What**: one summary sentence. The document, asset or schema type is linked, with the document type. A failed or denied event starts with **Failed** or **Denied**, and its sentence ends with the error's message.
- **Changes**: the changed fields by their names in the schema ("Sections › Intro"). System fields (`_ai`, `_updatedAt`) show as a count, and long lists end with "+2 more". Hover for every path.

**One row per request.** One request can record several events. An agent's `publish` call records the tool call and the publish. A person approving an agent's draft records the review too. The list shows the event that says most: the content change, else another change, else the review, else the tool call. "**1 more from this request**" under it opens the others, each with its own page. An archived month lists every event on its own row.

- A coalesced edit reads "edited 14 times, 09:02–09:31".
- A bulk write or an MCP call expands to its documents, each with its changed fields and a **Diff** link.
- An API token shows by its name.
- ↑ ↓ (or j k) move between rows, and Enter opens one.
- On a phone, Who and When fold under the sentence.

### Controls

- **The header** is the [list header](studio/lists-and-views.md#the-list-header) of every list, with the period first. It shows how many rows match and has **Copy link to this view**.
- **Filters** live in the address. Set the period and time zone, a text search, and **Filter +** for every dimension of [Filters, period and paging](#filters-period-and-paging): Who, Actor kind, Action, Area, Channel, Outcome, Client, Dataset, Document type, Target kind, Target, IP address, and Project and Organization on the pages that span them. Each filter is **Is** or **Is not**.
- **Saved** keeps the current filters under a name and applies them again. See [Saved filters](#saved-filters).
- **Who** suggests people first, then agents and API tokens, each with its number of events. A person's number includes what agents did for them, and the line under the name says how many ("3 by agents for them", "Only agents acted for them"). So a person who never acted in the Studio, but whose agent did, is there too. Choosing a person shows what they did and what agents did for them; add **Actor kind is People** for their own actions only, or **Actor kind is Agents** for the agents' only.
- **Click to filter.** Clicking a name or value in a row filters by it. Alt-click excludes it. Click the person in "for Jan Horecny" to see what Jan did and what agents did for Jan; add **Actor kind is Agents** for the agents only.
- **An event's page.** Click a row to open it at `…/activity/<event-id>`, a link you can share and reload. **Activity** at the top goes back to the events with the same filters. The page has, top to bottom:
  - **The header**: what happened, the outcome (**Success**, **Failed** or **Denied**), the area and when. **Copy link**, **Copy JSON** and **Export JSON** (a file named after the event id).
  - **What happened**: one sentence, with links to the target and the person. A failure or denial shows the message the caller got, **What to do** (the hint), the error code and the HTTP status. An MCP call shows the tool, the route a `call_api` reached, and the arguments as recorded: ids and switches as given, content as its size, secrets as *redacted*. Buttons open the document, the diff of the revision and the request in Analytics.
  - **Changes**: the changed fields by their schema names, the values before and after when the event records them, and the documents.
  - **Who**: the person or agent. For an agent, **Acting for** names the person whose connection it used and the credential. A project, organization or instance token acts for nobody: "No person: a project token", with who created the token. A removed account keeps the name the event recorded, marked *removed*.
  - **Where**, **How** and **Origin**: the project, dataset, target and revision; the channel, client, event type and area; the IP address as stored, the country and the device.
  - **Technical ids**: the event, actor, person, request, target, revision and project ids, each with Copy.
  - **Related events**: the target's other events and what the same actor did around that time.
  - **Event JSON**: the event as the API returns it, as a tree or as raw text.
- **Display** holds the density of the table, **Live**, **Refresh** and **Export**.
- **Live** streams new events in. **Pause** holds them back, with a counter of the waiting events, and **Resume** adds them.
- **Export** downloads the events of the current filters as CSV, NDJSON or JSON.
- **Archive** lists the archived months, with **Download** and **Search this month** (the events of that month, read-only).
- **Settings**: see [Retention and the archive](#retention-and-the-archive) and [What is recorded](#what-is-recorded-settings-and-limits).
- **Limits** (Server admin › Activity only): what projects and organizations may log at most. See [Limits](#limits).

### Activity elsewhere in the Studio

- **A document's History** has an **Activity** tab with that document's events. Everyone who can read the document sees it. Filter it by actor kind, channel and outcome (for example, only denied or failed attempts).
- **The dashboard's Recent activity** card shows the project's last five events.

## What is recorded

Each event has a category:

- **`content`**: `document.created`, `document.edited` ([coalesced](#coalesced-edits)), `document.published`, `document.unpublished`, `document.deleted`, `document.discarded`, `document.restored`, `document.duplicated`, `document.translated`, `release.*`, `schedule.*`, `history.pruned`, `dictionary.register`, `dictionary.updated` and `dictionary.deleted`. Also:
  - `redirect.created`, `redirect.updated`, `redirect.deleted` and `redirect.imported`;
  - `view.saved` and `view.deleted`: saved database views of [Notion-style types](notion-style-pages.md);
  - `view.header_saved`: the [database header](notion-style-pages/database-views.md#the-database-header) of a type changed;
  - `view.exported`: a view or a type downloaded as [CSV](csv.md);
  - `schedule.waiting` and `release.waiting`: planned publishing did not run, because whoever planned it may not publish it;
  - `schedule.rescheduled` and `release.rescheduled`: a schedule or a release moved to another time;
  - `calendar.rescheduled`: the planned date of a draft moved;
  - `calendar.feed_created` and `calendar.feed_revoked`: iCal feeds of the [publishing calendar](calendar.md#activity);
  - `comment.created`, `comment.edited`, `comment.resolved`, `comment.reopened`, `comment.trashed`, `comment.restored` and `comment.purged`: [comments](comments.md#activity) on a document (the document is the target; the text is never logged);
  - `discussion.started`, `discussion.replied`, `discussion.post_edited`, `discussion.updated`, `discussion.answered`, `discussion.unanswered`, `discussion.pinned`, `discussion.unpinned`, `discussion.locked`, `discussion.unlocked`, `discussion.trashed`, `discussion.restored`, `discussion.post_trashed`, `discussion.post_restored`, `discussion.purged`, `discussion.post_purged` and `discussion.category_*`: project [discussions](discussions.md#activity) (the discussion is the target; the text is never logged);
  - `document.mentioned`: a save that [mentioned people](notion-style-pages/connected-pages.md#mentions-of-people) in a page's text notified them (the document is the target, `details.userIds` the people; the text is never logged);
  - `translation.job_created`, `translation.job_cancelled`, `translation.job_resumed` and `translation.glossary_*`;
  - `document.bulk`: a write over several documents with different actions;
  - `document.purged`: deleted permanently from the [Trash](drafts-and-publishing/trash.md).
- **`media`**: `asset.uploaded`, `asset.replaced`, `asset.deleted`, `asset.restored`, `asset.updated` (alt text, title, tags, other metadata, the folder a file moved to) and `asset.purged` (from the Trash). Also:
  - the [media folders](images-and-media/library.md#folders): `media.folder_created`, `media.folder_renamed`, `media.folder_moved`, `media.folder_visibility` (made private or public) and `media.folder_deleted` (with the number of files and folders it held and where they went);
  - `visibility.files_failed` and `visibility.files_retried`: files that could not [follow their document's visibility](access-control/private-content.md#files-follow-the-document).
- **`schema`**: `schema.saved`, `schema.rename_field`, `schema.owner_changed`, and `type.locked` and `type.unlocked` ([Locked types](content-modeling/deploying.md#locked-types)).
- **`access`**: `member.*` (`member.handed_over`: what somebody had went to another person, with the numbers in `details`), `invite.*`, `role.*`, `token.*`, `agent_token.*`, `instance_token.*`, `oauth.request_approved` and `oauth.request_denied` (a person allowed or refused an agent's connection), `oauth.grant_revoked`, `oauth.grant_updated` (its person set or removed a limit on changes), `oauth.grant_replaced` (a new connection of the same app replaced it), `user.*`, `profile.*`, `cors.*`, `organization.member.*`, `organization.invite.*` (created, resent, revoked) and `organization.token.*`.
- **`settings`**: `project.*` (including `project.sites_updated`, `project.i18n_updated` and `project.routes_rebuilt`), `dataset.*` (except copies and promotions), `webhook.*` (including `webhook.tested` and `webhook.delivery_retried`), `email.*`, `analytics.settings_updated`, `ai.settings_updated`, `instance.*` (including `instance.logging_limits_updated`), `organization.*`, `activity.settings_updated`, `structure.updated`, `structure.reset`, `form.created`, `form.updated`, `feeds.*`, `redirect.settings_updated`, `translation.settings_updated` (the default provider) and `cache.invalidated`.
- **`plugins`**: `plugin.<name>.*` (what plugins record with `ctx.audit`), `instance.plugin_*`, `instance.plugins` (the server's switches), `project.plugins` (plugins turned on or off for a project), `project.plugin_job_cancelled` (an admin cancelled a plugin's background job) and `plugin_settings.updated`.
- **`automations`**: `automation.*` (saved, enabled, disabled, [paused](automations/runs-and-security.md#paused-automations) by the system, runs started, retried, cancelled) and `automation_secret.*` (with the allowed hosts when they change). Content an automation writes is a content event with `via: "automation"` and the automation's name.
- **`data`**: `dataops.*` (export, import, import_notion, deploy, promote), `snapshot.*` (including `snapshot.download`, `snapshot.copy` and `snapshot.prune`), `backup_target.*`, `backup_schedule.*` (including `backup_schedule.update` and `backup_schedule.run`), `dataset.copied`, `search.reindexed` (a rebuild of the search index), `submissions.erased`, `submissions.exported` (a form's submissions downloaded as CSV or JSON), `analytics.exported`, `analytics.erased`, `activity.exported`, `activity.archived` and `activity.purged`.
- **`security`**: `auth.*` (sign-in, failed sign-in, sign-out, passwords, two-factor, sessions), `firewall.*` (project and instance bans too), `request.denied` (a write refused with 401 or 403 for a signed-in user or a token), `instance_token.denied` (a refused use of an instance token), `instance.sign_in_methods_updated`, `instance.allowed_addresses_updated`, and `see_as.*` (an admin started or ended [See as another user](access-control/members.md#see-as-another-user), or switched changes on or off). Events made in that mode carry the actor label "Admin as User" and `details.seeAs`.
- **`agents`**:
  - `mcp.tool`: MCP write calls that changed nothing else, and every failed or denied MCP write attempt;
  - `agent.action`: ✨ AI actions;
  - `agent.review_approved` and `agent.review_rejected`: a person kept or undid an agent's change to a draft (publishing it records the publish too);
  - `agent_approval.*`;
  - `ai.assistant_message`: one [AI assistant](ai-assistant.md) message, with the tools called and the proposals, never the text;
  - `ai.proposal_applied` and `ai.proposal_discarded`: "<user> via AI", with the revision;
  - `ai.proposal_undone`: a person undid a schema change of the assistant;
  - `ai.assistant_mode_changed`: a conversation was set to **Ask** or **Do it**;
  - `ai.conversation_moved`: a person opened a conversation of the assistant in [Craft](../self-hosting/modules.md#craft-craft);
  - `ai.proposal_sent_to_tasks`: a schema change from the assistant sent to All tasks for approval;
  - `ai.conversation_viewed`: an admin read someone else's conversation; `ai.conversation_deleted`;
  - `mcp.read`: an agent's MCP read call, only when the project [records agents' reads](#what-is-recorded-settings-and-limits).
- **`system`**: anything else, such as `template.default_set` (the [default template](notion-style-pages/templates.md#default-templates) of a type changed). Also `mcp_server.*`: a [custom MCP server](mcp-servers.md) was made, changed or deleted, a token of it was made or deleted, or a person was disconnected.

Reads are not events. Queries, document reads and MCP read tools are in [Analytics](../self-hosting/analytics.md). Exports and downloads are events (`data`).

**One recorder.** The service or route handler that makes a change records its event, so the event is the same whoever asked: the Studio, a script over HTTP, the CLI or an agent over MCP.

- A redirect an agent creates with `update_redirects` is `redirect.created`, exactly like `POST …/redirects/<dataset>`.
- The same holds for the dictionary, the glossary, translation jobs and the Structure.
- Dry runs and calls that change nothing are not events.

**Every write route is accounted for.** A write route that records no event falls in one of three groups:

- **It changes nothing:** checks, previews, dry runs and tests of a connection.
- **It is your own view state:** onboarding, saved filters, renaming your own conversation.
- **It is recorded elsewhere:** files another server writes when this project is its backup target (that server records the snapshot), OAuth protocol endpoints (the consent is an event), incoming automation webhooks (the run's writes are events with `via: "automation"`), email provider callbacks (the email log) and AI test calls (the AI log).

Two tests keep this true: `test/activity-coverage.test.ts` and `test/activity-events.test.ts`.

## Reading an event

An event as the API returns it:

```json
{
  "id": "aud_0hk3…", "ts": "2026-11-13T09:44:12.031Z", "firstTs": null, "count": 1,
  "projectId": "a1b2c3d4", "organizationId": "org_default", "dataset": "production",
  "category": "content", "action": "document.published", "outcome": "success",
  "via": "studio", "client": "separe-studio/…", "requestId": "Bfzi…-2z",
  "actor": { "kind": "user", "id": "usr_…", "label": "eva@example.com" },
  "target": { "type": "document", "id": "post-42", "label": "Readable type on small sites" },
  "docType": "post", "revision": "Xk2m…", "changes": ["body", "excerpt"],
  "summary": "Published “Readable type on small sites” (post)",
  "ip": "192.0.2.0", "userAgent": "Mozilla/5.0 …", "details": { "transactionId": "Xk2m…" }
}
```

- **`actor`**: `kind` is `user`, `token`, `agent` (an MCP credential or an AI action), `system` or `anonymous`. `label` is the name, token label or credential name at the time.
  - **For whom:** `actor.onBehalfOf` (`{ id, name, email, removed }`) is the person an agent acted for: the owner of a personal access token or an OAuth connection. `name` is the person's current name. For a removed account it is the name at the time, with `removed: true`. `email` is there only for readers who see member emails. Project, organization and instance tokens act for nobody and have no `onBehalfOf`. Filtering by a person's id (`actor=<user id>`) also lists what agents did for them.
  - **The credential** (one event only, `GET …/activity/:id`): `actor.credential` is `{ type, exists }`. `type` is one of `personal_token`, `oauth_connection`, `oauth_grant`, `project_token`, `organization_token`, `instance_token`, or `personal` for one deleted since. `actor.createdBy` is the person who created a token.
  - **Admin as user:** when an administrator uses the Studio as another person, the actor is the administrator and `actor.as` (`{ id, label }`, also `details.asUser`) is the person whose view they used. The label reads "Eva as Jan". Filter them with `actorKind=admin_as_user`.
- **`via`**: the surface. One of `studio`, `mcp`, `api` (tokens and scripts), `cli`, `automation`, `plugin`, `webhook` (incoming automation hooks), `chat` (a person in a team chat: a decision from a card, linking an account) or `system` (jobs). It follows analytics' request source.
- **`client`**: the client (`X-Separe-Client`, the MCP client, or the browser family).
- **`requestId`**: the request's `X-Request-Id`. It opens the request in analytics while the request log keeps it.
- **`outcome`**: `success`, `denied` (missing permission) or `failed` (an error). A failed or denied MCP call or HTTP write keeps what the caller was told: the code in `details.error`, and `details.message`, `details.hint` and `details.status` (the HTTP status), each cut at 300 characters with secret-looking values redacted.
- **`target`**: what the event is about, with its `label` at the time (a document title, an asset filename, a token label). The log stays readable after a delete. Bulk events have `target.type` `documents` or `assets`.
- **`docType`, `revision`**: for content, the document type and the transaction id. This request returns that version for the diff:

  ```http
  GET /p/:pid/v1/data/history/:dataset/documents/:id?revision=<revision>
  ```

- **`changes`**: the changed field paths (`title`, `body[_key=="a1"].children`), never values.
- **`summary`**: one sentence without the actor, for lists and notifications: "Created the webhook “Deploy”", "Removed eva@example.com from the project", "Published the release “Spring”". Every action type has a sentence of its own. An event recorded before its action had one reads with the current sentence. An action this server does not know (from a newer server, or a plugin's own `plugin.<name>.<action>`) reads as its words: "Plugin seo: report sent". Documents are named by their title at the time (content, agent actions and reviews, schedules and releases). A document without a title is named by its type: "Created an untitled blog post" (its `target.label` stays empty). Private documents keep no title and are named by id. An event about one document carries its `docType`, so a role that cannot read that type does not see the event.
- **`details`**: what the action recorded, with secrets redacted.
  - MCP events add `tool`, `credential` and the call's arguments. Sensitive arguments are kept as length and hash. Content, media and forms tools keep ids and switches and only the shape of everything else, never content values.
  - Automation writes add `automation: { id, name, run }`.
  - Plugin writes add `plugin`.

## Coalesced edits

Drafts are saved continuously, so one editing session would be dozens of events. Instead, draft edits of one document by the same actor through the same surface coalesce into one `document.edited` event **while they keep coming**:

- Each save adds to `count` (the number of saves) and moves `ts` to the last save. `firstTs` keeps the first.
- Each save merges `changes` and updates `revision` and the label.
- The event closes after **10 minutes without a save**, or when anything else happens to the document: a publish, discard, delete or an edit by someone else. The next save starts a new event.

Agents' draft edits coalesce the same way. Publishing, deleting and every other action are always their own event.

## Bulk writes and MCP calls

A transaction that touches several documents is **one event**. Examples are a bulk publish, a document import or a release.

- `details.documents` lists the documents, at most 200. Each has `id`, `type`, `label`, `action`, `revision` and `changes`.
- `details.total` has the number.

An **MCP tool call** is one event, however many documents it touches. "Edited 12 documents" lists the 12 documents. The event carries:

- the agent (`actor`);
- the credential (`details.credential`);
- the MCP client (`client`);
- the tool (`details.tool`; the sentence does not name it).

A call that changes something other than content is that change's event (`schema.saved`, `token.created`, `redirect.created`, `dictionary.updated`, `translation.glossary_created`, …), tagged with the tool and its arguments. It is the same event the HTTP route records.

A write call that changes nothing, such as a dry run or a call waiting for approval, is an `mcp.tool` event. So is every **failed or denied** write attempt, with `outcome`, the error code in `details.error`, the message and hint the agent got in `details.message` and `details.hint`, and the HTTP status in `details.status`. `details.title` is the tool's title. Its sentence says what the call did in words:

- `call_api` names the route: "Called PATCH /v1/projects/a1b2c3d4/i18n", "Tried to call GET /v1/projects/a1b2c3d4/no-such: No route for GET …";
- other tools their title: "Ran “Publish”", "Was not allowed to run “Create API token”: Missing permission: admin", "Checked “Publish” without saving (dry run)".

The outcome is not repeated in the sentence: the Studio shows it as a badge.

An agent publishing or discarding its own draft records the publish (or the discard) only. `agent.review_approved` and `agent.review_rejected` are recorded when someone else, such as a person in the Studio, decides on an agent's draft.

## Filters, period and paging

For example:

```bash
# What did agents change this week, without dry runs and reads?
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
  "$SEPARE/v1/projects/$PROJECT/activity?via=mcp&category=content&range=7d"

# Denied and failed attempts of the last 24 hours, by anyone but the Studio
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
  "$SEPARE/v1/projects/$PROJECT/activity?outcome=denied,failed&not.via=studio&range=24h"
```

The activity log and [Analytics](../reference/http-api/activity-and-analytics.md#filters) share one filter grammar. Only the dimensions differ.

- Comma-separated values are OR.
- Different dimensions are AND.
- `not.<dimension>=` excludes.
- `(none)` matches events without a value.
- A trailing `*` is a prefix on `action` and `ip`.
- `a..b` is a number range on a numeric dimension, both ends included: Analytics' `ms=200..` (at least 200 ms), `ms=..50`, `ms=100..500`.
- `q` is free text: one value, never split on commas, and it cannot be excluded.
- Who and the kind of who have the same names in both: `actor` and `actorKind`.
- An unknown `not.` dimension or an invalid value is `400 bad_request` with a hint. Nothing is ignored silently.

The MCP tools take the same filters as two objects:

```json
{
  "filters": { "via": "mcp", "outcome": ["denied", "failed"] },
  "exclude": { "action": "document.*" },
  "range": "7d"
}
```

### Dimensions

- **`actor`** (Who): an actor id. A person's id also matches the events of agents that acted for them (`actor.onBehalfOf`). Add `actorKind=user` for the person's own actions only, or `actorKind=agent` for what agents did for them.
- **`actorKind`** (Actor kind): `user` (people), `agent`, `token`, `system` or `anonymous`, and these, matched by credential or channel:
  - `project_token`, `organization_token`, `instance_token`: the kind of token, whether it acted over the API or MCP;
  - `automation`, `plugin`: what an automation or a plugin did (whoever's permissions it used);
  - `admin_as_user`: an administrator using the Studio as another person.
- **`via`** (Channel): `studio`, `api`, `mcp`, `cli`, `automation`, `plugin`, `webhook`, `chat` or `system`.
- **`client`**: a client. `claude-code` matches every version, `claude-code/2` one.
- **`category`** (Area): a category.
- **`action`**: an action or a prefix (`document.*` or `document`).
- **`outcome`**: `success`, `denied` or `failed`.
- **`project`**: organization and instance views only.
- **`organization`**: instance view only.
- **`dataset`**: a dataset.
- **`targetType`**: `document`, `documents`, `asset`, `token`, ….
- **`target`**: a target id, such as a document id.
- **`docType`**: a document type.
- **`ip`** (IP address): the address as stored (truncated by default: `192.0.2.0`), or a prefix ending in `*` (`192.0.2.*`). Only readers who see addresses (`activity:read`) may filter by them: a document's activity answers `403`.
- **`q`**: text in the summary, labels, action and target id.

The Studio, the API, MCP and exports use these names. In the Studio the label is in brackets above: Who, Actor kind, Area, Channel, IP address.

### Period, paging and tailing

- **Period:** `range` or `from`/`to`.
  - `range` is one of `15m`, `1h`, `6h`, `24h`, `7d`, `30d`, `90d`, `1y`, `today`, `yesterday`, `thisMonth` or `lastMonth`. Add `tz` for the calendar ones.
  - `from` and `to` are ISO dates or epoch ms.
  - Without either, you get the whole retained log.
  - `compare=previous|yearAgo` (or `compareFrom`/`compareTo`) adds `compare.total`.
- **Paging:** `page`, `pageSize` (default 50, max 500), `sort` (`time`, `action`, `actor`, `category`, `count`) and `order`. The answer has `total` and `pages`.
- **One row per request:** `group=request` returns one event per request id, the one that says most (a content or media change, else another change, else a review decision, else the MCP tool call), with the request's other events in `folded`. Only events within your scope, filters and period take part. `total` and paging count rows. It cannot be combined with `after` or `archive`; the export always has every event.
- **Tailing:** every list answer has a `cursor`, the newest matching event. `after=<cursor>` returns the events created or coalesced since, oldest first, with the next `cursor` and `more`. A coalesced edit comes back with its new `count`. With `after`, `pageSize` defaults to 100.

### Facets

Count the events per value of each dimension under the same filters, for the filter bar:

```http
GET …/activity/facets
GET …/activity/facets?dim=actor
```

`dim` returns one dimension, up to 100 values (`limit`, default 100 with `dim` and 20 without). Each value is `{ value, count }`, most events first.

**Who (`actor`)** lists everyone an event names: the actors, and the people agents acted for.

- Each value has `label` (the name), `kind` (`user`, `agent`, `token`, `system`, `anonymous`) and `count`.
- A person's `count` is what `actor=<their id>` lists: what they did and what agents did for them. `onBehalf` is the agents' share of it.
- People are labelled by their current name; a removed account keeps the label its events recorded. A person only agents acted for is there with `kind: "user"` and `onBehalf` equal to `count`.
- `total` counts every matching event once.

```json
{ "facets": { "actor": [
  { "value": "usr_…", "label": "Jan Horecny", "kind": "user", "count": 41, "onBehalf": 12 },
  { "value": "pat_…", "label": "Claude Code", "kind": "agent", "count": 12 },
  { "value": "usr_…", "label": "Eva", "kind": "user", "count": 3, "onBehalf": 3 }
] }, "total": 44 }
```

## Saved filters

Save the filters you use often, such as "Agents' failed writes this week", and apply them with one click.

1. Set the filters, the search and the period.
2. Open **Saved** in the list header.
3. Type a name and click **Save**.

Pick a saved filter to apply it. It replaces the filters you had, and the address changes with it, so you can still share the link. Analytics has the same **Saved** menu for its filters.

- **Private:** a saved filter belongs to the person or token that saved it. Nobody else sees it.
- **Per log:** each project's activity, each organization's, the instance's and each project's analytics has its own list. At most 50 per log.
- **Checked on use:** saving needs read access to that log, and the list only shows filters of logs you can still read.
- **Same name, new filters:** saving a name again replaces it.

Over HTTP:

```bash
curl -X POST "$SEPARE/v1/views/activity?scope=project:$PROJECT" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "name": "Agent failures", "query": { "via": "mcp", "outcome": "denied,failed", "range": "7d" } }'
```

Agents apply one with `list_activity { savedFilter: "Agent failures" }`. See [For agents](#for-agents).

## Live

A Server-Sent Events stream with the same filters:

```http
GET …/activity/live
```

It sends:

- `welcome` once, with the filters and the current `cursor`;
- `activity` for each new or coalesced event. `data.change` is `created`, `updated` or `backlog`, and `id:` is the event's cursor;
- `ping` every 15 seconds. The reader's credentials are checked again each time: a revoked token or ended session ends the stream with `goaway`;
- `reconnect` after an hour, or with `reason: "slow_consumer"` for a reader that stopped reading (more than 1 MB queued). Reconnect with `Last-Event-ID`.

`after=<cursor>` (or `Last-Event-ID`) first sends the events since that cursor, at most 500.

Each user or token gets at most 5 streams (`429 too_many_connections`). The stream is per server process.

## Exports

The export streams **every** matching event, without paging:

```http
GET …/activity/export?format=csv|ndjson|json
```


- **CSV**: one column per field, `onBehalfOfId` and `onBehalfOfName` included (the person an agent acted for). `changes` is space-separated, `documents` and `details` are JSON.
- **NDJSON**: one event per line. This is the archive format.
- **JSON**: `{ filters, period, generatedAt, total, events }`.

`X-Activity-Total` has the number of events. Every export is recorded as `activity.exported`, with the filters and the number of events.

An instance can turn exports of project and organization logs off ([Limits](#limits)). Exports and archive downloads then answer `403 activity_export_disabled`.

## Retention and the archive

Events stay in the database for `retentionDays`: default **90**, from 7 to 3650. A daily job moves older events into monthly archive files. It runs 15 minutes after start, then every 24 hours.

### Change the settings

In the Studio, open the **Settings** tab of the Activity page: a project's (project admins), the organization's or Server admin's. It sets:

- the retention;
- whether older events are archived (**Keep an archive**);
- how long archive files are kept, and where they are copied;
- on the instance, the IP mode of instance and organization events.

A project's retention days are edited under **Settings › Data retention**, with every other log of the project. The tab shows the days with a link there.

Over the API, each level has its own route:

```http
PATCH /v1/projects/:pid/activity/settings
PATCH /v1/organizations/:oid/activity/settings
PATCH /v1/instance/activity/settings
```

- **Project:** `settings.activity`. `PATCH /v1/projects/:pid` sets it too.
- **Organization:** the organization's own events.
- **Instance:** instance events and events of projects deleted for good.

A project's `retentionDays` changes only through [Data retention](../reference/http-api/documents.md#data-retention), or MCP `update_settings` with `section: "retention"`:

```http
PATCH /v1/projects/:pid/retention
Content-Type: application/json

{ "activity": 180 }
```

The activity settings route shows the value. It accepts the value in effect and answers `400` with that hint for another one. A `PUT` without it, or a reset, keeps it.

The settings are `retentionDays`, `archiveMonths` and `archiveEnabled` (and [`categories` and `agentReads`](#what-is-recorded-settings-and-limits)). Each level has its own values, within the instance's [limits](#limits). An unset key takes the default, not the value of the level above. Invalid values answer `400 invalid_activity_settings`.

To run the archive job now:

```http
POST …/activity/archive/run
Content-Type: application/json

{ "dryRun": true }
```

`dryRun` reports what the job would move.

### How the archive works

- **Files.** Archives are `<data>/archive/activity/activity-<scope>-<YYYY-MM>.ndjson.gz`, one JSON event per line (the NDJSON export's shape). The scope is a project id, an organization id (the organization's own events) or `instance`.
- **Verified moves.** Each run appends to the month's file, then **verifies** it: the event count and the SHA-256 of what was written. Only then does it delete the archived rows, in batches. A failed verification truncates the file back and keeps the rows.
- **Backup copies.** A project's archives are also copied to its [backup targets](../reference/backup-targets.md), under `activity/`, encrypted where the target encrypts. The result per target is in the archive list (`targets`).
- **`archiveMonths`** (default **60**, `0` keeps them forever) deletes older archive files, here and on the targets.
- **`archiveEnabled`** (default **true**) turns the archive off. With `false`, the job **deletes** events older than `retentionDays` instead of archiving them. It deletes in batches and records `activity.purged` with the number of events. Files archived earlier stay until `archiveMonths` removes them. In the Studio this is the **Keep an archive** switch.
- **Organization and instance archives** stay in the data folder only. That covers the organization's own events, instance events and events of projects deleted for good. They have no backup targets, so keep `data/archive/` in your server backups. `GET …/activity/settings` lists where a level's archives are copied as `backupTargets`: a project's targets for its admins, empty for organizations and the instance.
- **Disk space.** On SQLite the job runs an incremental vacuum after a purge, which returns the freed pages to the disk. SQLite databases use `auto_vacuum = INCREMENTAL`. Postgres relies on autovacuum.

### Use archived months

Archived months stay usable without importing anything back:

```http
GET …/activity/archives
GET …/activity/archives/:month
GET …/activity?archive=<YYYY-MM>
```

- **List them:** the answer has the month, events, bytes, checksum, backup copies and a download link.
- **Download one:** at the organization and instance level, `?scope=` picks a project or the organization. Readers with a dataset or type scope get the month filtered to what they may see.
- **Search one:** the file is streamed through the same filters, sorted and paged. The answer adds `archive: { month, files, scanned, truncated }`. Exports take `archive` too.

## What is recorded: settings and limits

Each project, organization and the instance decides what its log records, within limits the instance sets. The defaults record everything a log is for and keep personal data to a minimum.

### Categories and agents' reads

- **Categories:** turn off areas a log does not need, such as `content` on a project where only access matters. `security` and `access` are always recorded, and so are the categories the instance requires. Changes to what is logged (`activity.settings_updated`, `analytics.settings_updated`, `instance.logging_limits_updated`) and exports are recorded whatever the categories say, so turning one off is itself in the log. Turning a category off does not delete its earlier events.
- **Agents' reads** (projects): off by default, because reads are in Analytics. On, every MCP read tool call is an `mcp.read` event in `agents`: the agent, the tool, the arguments' shape (as for writes), the outcome. Never what the tool returned. It needs the `agents` category.

Change them in the **Settings** tab of the Activity page (a project's, the organization's or Server admin's), or:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/activity/settings" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "categories": ["content", "media", "schema", "access", "security", "agents"],
    "agentReads": true
  }'
```

- `categories: null` records every category again.
- MCP: `update_settings { section: "activity", value: { … } }`.
- The request log of Analytics has its own switches: `logReads` and `logAgents` ([Analytics settings](../self-hosting/analytics.md#settings)).

### Limits

Instance admins set the most any project or organization may log in **Server admin › Activity › Limits**, with `PUT /v1/instance/logging` or with the MCP tool `update_settings` (`scope: "instance"`, section `logging`):

IP addresses are not a limit here: the server's [client details](client-details.md#the-ip-address) setting is the most any organization or project keeps.

- **Activity retention at most** (`activity.maxRetentionDays`, 7–3650).
- **Always recorded** (`activity.requiredCategories`): categories no level may turn off. `security` and `access` always.
- **Agents' reads allowed** (`activity.agentReads`).
- **Exports allowed** (`activity.exports`): off, project and organization logs cannot be exported or their archives downloaded. The instance's own log still exports.
- **Request log retention at most** (`analytics.maxRetentionDays`, 1–90) and **parameter values allowed** (`analytics.logParams`).
- **Size of all request logs together** (`analytics.maxLogGb`, 1–1000 GB). Above it the oldest requests of the projects with the largest logs are deleted; charts and counts stay ([The size of the request log](../self-hosting/analytics.md#the-size-of-the-request-log)).

```bash
curl -X PUT "$SEPARE/v1/instance/logging" \
  -H "Authorization: Bearer $INSTANCE_ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "activity": {
      "maxRetentionDays": 365,
      "requiredCategories": ["settings"],
      "agentReads": false,
      "exports": true
    },
    "analytics": { "maxRetentionDays": 30, "maxLogGb": 20, "logParams": false }
  }'
```

How limits apply:

- **New values above a limit** are refused: `400 logging_limit_exceeded`, with the setting and the limit in `details`.
- **Stored values above a limit** are read as the limit at once: a lower retention shortens the next archive run.
- **The Studio** disables what a limit forbids, with the reason.
- **Defaults** limit only the size of the request logs, to 5 GB. `PUT` with `null` resets them. Every change is recorded as `instance.logging_limits_updated`.

## Privacy

- **IP addresses** follow the [client details](client-details.md#the-ip-address) setting `ip` of the event's level: the project's, the organization's or the server's. The default is truncated (IPv4 /24, IPv6 /48); the others are hashed and not kept. The full address is never kept. The activity settings show the mode as *Follows Client details*, with a link. The setting works while both areas of client details are off.
- **Hashed in the log** is a keyed hash that changes every day: the same address matches within a day, not across days. Form submissions keep a stable hash within the project instead, so repeat senders stand out there ([The IP address](client-details.md#the-ip-address)).
- **Form submissions** are `document.created` events without a title, IP address or user agent ([Forms](forms/submissions.md#activity-and-live-updates)).
- **Never stored:**
  - content values. Only field paths and the document title are kept, and private types such as form submissions keep no title;
  - secrets. Fields named like a secret (`password`, `token`, `ticket`, `code`, `apiKey`, `clientSecret`, names ending in `Token`, `Secret` or `Password`, …) and values that look like credentials (Separe tokens such as `tsk_…`, `tsc_…` and `tss_…`, JWTs, `Bearer …` and `Basic …`, third-party API keys, generated secrets, `token=` and similar parameters inside URLs) become `[redacted]`. The rules are the request log's: [What is redacted](../self-hosting/analytics.md#what-is-redacted);
  - request bodies.
- **Email addresses** of people are shown to people and to API tokens with `admin`, as on the members list. Other tokens get the person's name, in every answer: lists, one event, facets, exports, the live stream and archive downloads. An address stored in a label or in the details (an invitation, a member change) becomes the person's name, `Member`, or `(email hidden)` when nobody has an account with it. Such a token cannot search for an address either (`q` with `@` answers `403 forbidden`).
- **Instance limits** can make all of this stricter for every project: see [Limits](#limits).
- **Refused requests from outside** stay anonymous in the project's and the organization's log: see [Refused requests](#refused-requests).
- **Agents' reads** are not recorded unless a project turns them on.
- **IP addresses and user agents** are shown to readers of the log (`activity:read`).
- **Device and country** (`clientDetails`: browser, system, device type and country) are recorded for entries made in a request only while the security area of [client details](client-details.md) is on. They are shown to readers of the log, are in the export (`browser`, `os`, `device`, `country`) but never in archive files, and are deleted after the client details retention.
- **A document's History › Activity tab** and `GET …/activity/documents/:id` show emails, IP addresses and user agents only to readers with `activity:read`. Everyone else who can read the document sees who did it, by name, and when.
- **Private datasets:** their events are visible only to readers of that dataset. Readers limited to some datasets see only those datasets' events. Readers limited to some document types see only those types' content events.

### Refused requests

A `request.denied` event records a write refused with `401` or `403`, and a write of a caller outside the project, which is answered `404 not_found` as for an unknown project (`details.status` is `404` then). Who it names depends on where the caller comes from.

- **A caller of the project's own organization** (its members and people, tokens of the project or the organization, the instance admin): the event names them as any other event does.
- **A caller from outside** (a person or token of another organization): the project's event says "Someone outside this organization" or "A token from outside this organization". It has no name, email, user or token id, IP address, user agent or client, and `details.outside` is `true`. Lists, facets, filters, the search box, live, exports, archives and MCP `list_activity` all read this redacted event.
- **The instance copy**: the same refusal with the caller's full identity, as an instance-level event (no project) that only instance admins read in `/v1/instance/activity`. `details.project` and `details.dataset` say where it was aimed. Both events share the `requestId`.

## Permissions

- **Project admins and owners** hold `activity:read`. They get everything of the project: list, detail, facets, live, export, archives and settings.
- **Custom roles and tokens with `activity:read`** read the project's log, export and download archives, within their dataset and type scope. Settings stay with admins. Developers, editors, contributors and viewers do not have `activity:read` by default.
- **Anyone who can read a document** gets that document's events, including bulk events that list it. Without `activity:read` they get names and times only: no email addresses, IP addresses or user agents. This is the document's **History › Activity** tab. A deleted document's activity needs read access to its type.

  ```http
  GET /v1/projects/:pid/activity/documents/:id?dataset=<dataset>
  ```

- **Bulk events are narrowed to the reader.** A reader limited to some document types, or a token without the grant for a private type, gets a bulk event without the documents it may not read. `details.hidden` says how many were left out. Events of a private type alone are not listed for such a token. This holds for lists, one event, exports, archive downloads and the live stream.

- **Organization administrators** read `/v1/organizations/:oid/activity`: the organization's events and those of its projects.
- **Instance admins** read `/v1/instance/activity`: everything.

Exporting and downloading need the same permission as reading. Both are recorded (`activity.exported`).

## For agents

- **`list_activity`**: the log with the same filters (`filters` and `exclude` objects), period, paging and `after`. `group: "request"` returns one row per request with the others in `folded`.
  - `document`: one document's activity (any reader of the document).
  - `archives: true`: lists archived months.
  - `archive: "YYYY-MM"`: searches one.
  - `facets: ["actor"]` counts the matching events per value instead of listing them (`facetLimit`, default 20). `facets.actor` is who acted and the people agents acted for, as in [Facets](#facets); pass one of them as `filters.actor`.
- **`get_activity_event`**: one event with its links (document, revision, request), the person an agent acted for (`actor.onBehalfOf`), the credential (`actor.credential`) and, for a failure, the message, hint and HTTP status in `details`.
- **Every matching event**: `list_activity` answers `exportUrl`, the export route with the same filters (GET it with the credential; `format=csv` or `json`).
- **`list_views`**, **`upsert_view`**, **`delete_view`** with `kind: "activity"` or `"analytics"`: your own [saved filters](#saved-filters). `list_activity` takes `savedFilter` (an id or a name).
- **`update_settings { section: "activity" }`**: categories, agents' reads, retention and the archive of the project's log.
- **`get_settings`** and **`update_settings`** with `scope: "instance"` and section `logging`: the instance's own activity settings and the [limits](#limits) (instance admins).

`list_activity` and `get_activity_event` are read-only. `scope: "organization"` reads an organization's log (administrators) and `scope: "instance"` the server's (instance admins), with the same filters and `savedFilter`. There `filters` also take `project` and `organization`. `project: "(none)"` matches events outside projects. See the [MCP tools reference](../reference/mcp-tools.md).

## API

The same routes exist at three levels:

```http
GET /v1/projects/:pid/activity
GET /v1/organizations/:oid/activity
GET /v1/instance/activity
```

Read what agents did in a project in the last 24 hours:

```http
GET /v1/projects/:pid/activity?actorKind=agent&range=24h
```

```text
→ { events, page, pageSize, total, pages, sort, order, filters, period, cursor }
```

One event, facets, live events, export, the archive, settings, limits and saved filters, with their answers and errors: [HTTP API: Activity](../reference/http-api/activity-and-analytics.md#activity).

