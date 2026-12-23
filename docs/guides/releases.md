---
updated: 2026-12-23
---

# Releases and scheduled publishing

A **release** groups changes to several documents so they go live together, now or at a set time. Use one for a campaign, a product launch or any change that must not go live half-done.

In the Studio: [Schedule a post](../manual/schedule.md), [Publish several things together](../manual/releases.md).

To publish one document at a later time, you do not need a release: read [Scheduling one document](#scheduling-one-document). If you are new to drafts, read [Drafts and publishing](drafts-and-publishing.md) first.

**On this page**

- [Concepts](#concepts)
- [In the Studio](#in-the-studio)
- [Release summary](#release-summary)
- [Working with releases over HTTP](#working-with-releases-over-http)
- [Previewing a release: release perspectives](#previewing-a-release-release-perspectives)
- [Publishing](#publishing)
- [Scheduling](#scheduling)
- [Scheduling one document](#scheduling-one-document)
- [Archive, delete and revert](#archive-delete-and-revert)
- [Webhooks and cache invalidation](#webhooks-and-cache-invalidation)
- [Agents (MCP)](#agents-mcp)
- [SDK](#sdk)
- [Permissions](#permissions)
- [Limits and behaviour notes](#limits-and-behaviour-notes)

## Concepts

Releases follow the model of Sanity's Content Releases. With a release you can:

- preview the site as it will look after the release;
- publish everything at once, or nothing if one document is invalid;
- undo a published release with a revert.

A release version is a third kind of document version, next to the draft and the published document.

- **Release**: a named set of changes. It has a `title`, a `description`, a `releaseType`, an optional `publishAt` and a `state`. A release belongs to one dataset.
- **Version**: the content a document gets when the release publishes. A document can have versions in several releases at once. Its draft and published document are not touched until a release publishes. A version can also say `unpublish`, which means the release takes the document offline.
- **Release type**: `asap` (publish by hand when ready), `scheduled` (has an intended `publishAt`) or `undecided`.
- **State**: `active` (editable), `scheduled` (locked, publishes automatically at `publishAt`), `published` or `archived`.
- **Release perspective**: `release:<id>`. Queries see the release's versions over the published documents, so you can preview the site as it will be. Stacks combine several releases and drafts.
- **Document schedule**: publish or unpublish one document at a given time, without a release. The draft as it is at that time is published.

```mermaid
stateDiagram-v2
  [*] --> active: create
  active --> scheduled: schedule (validates)
  scheduled --> active: unschedule / failed publish
  active --> published: publish
  scheduled --> published: publishAt reached
  active --> archived: archive
  published --> archived: archive
  archived --> active: unarchive (never published)
  archived --> published: unarchive (had published)
  archived --> [*]: delete
```

## In the Studio

1. Open **Releases** and click **New release**. Give it a title, a description and when it should publish: as soon as possible, at a date and time, or undecided.

   A date and time is the plan, not a schedule: the release shows **Planned for …, not scheduled yet** and publishes only after you schedule it in step 4. The Schedule dialog starts with the planned time.
2. Add documents. Each version starts from the document's current draft (or its published document when there is no draft); the draft itself is not changed. There are three ways:

   - On the release's page, click **Add documents**. Search the documents you may edit, pick several (click, or **Enter** on the highlighted one; while a search is still running, **Enter** waits for its results and picks the first match), and click **Add**. Each row shows the document's type and status (draft, changed, published). Documents already in the release are marked **In this release** and cannot be picked again. The documents are added in one step: if one cannot be added, none is. If the release changed meanwhile (someone scheduled or archived it), the dialog shows the server's message, the page behind it shows the release as it is now, and your picks stay.
   - In a document's editor, choose **Add to release** in the release menu of the header.
   - In a document list, select documents and choose **Actions › Add to release…** ([Bulk actions](studio/lists-and-views.md#bulk-actions)). Documents already in the release are skipped.
3. Use the perspective switcher next to the release menu to switch the form between the draft and the document's version in a release. Edits then save to that version, and the draft stays as it is. While you edit a version, the release menu shows the release's name and a bar under the header says **Editing the version in** *release*, with **Back to draft** (and the planned time of a scheduled release). The footer's **Open release** opens it.

   The release stays selected while you open other documents, so you can go through a release document by document. Opening a document from the release's page selects the release too. A document that is not in the selected release opens as its draft, as usual: the switcher says **Draft**, and a quiet line above the form names the release. **Add** there puts the document into the release; the **×** stops viewing the release, so every document opens as its draft again.
4. Open the release and publish it, or schedule it. A scheduled release is locked, so schedule it once its documents are in.

What each screen does:

- **Releases** lists the releases of the dataset. Open releases (active and scheduled), published and archived ones are in tabs.
- **The release detail** shows every document in the release with its change (new, changed, unpublish), a field-by-field diff against the published version and its validation status. From here you publish, schedule, unschedule, archive or revert. You can also preview the release in the query playground, whose perspective menu lists open releases.
- **The release menu** in the editor also removes the document from the release.
- **Schedule dialog**: pick a date, a time and a time zone. The zone defaults to your browser's. The time is stored in UTC, and the zone is kept for display. Scheduled releases are locked: unschedule a release to edit it again.
- **Scheduling one document**: **Schedule…** in the editor's publish menu publishes the draft or unpublishes the document at a time. A chip in the editor footer shows the pending schedule and cancels it.
- **Document lists** show a small badge on documents that are in an open release or have a pending schedule.

## Release summary

A release can carry a short summary: what it adds, changes and removes. Reviewers read it on the release's page, and agents read it with `get_release`.

1. Open the release.
2. Under **Summary**, choose **Draft with AI**. The project's AI model drafts it from the release's versions: the documents it adds, changes and takes offline, with the notable field changes.
3. Edit the text, then choose **Save summary**.

Or choose **Write summary** to type it without AI. **Edit** changes a saved summary, **Draft again with AI** drafts a new one, and **Remove** deletes it.

- The draft reads the versions with your access. Versions you cannot read are counted, never named, and the text ends with a sentence that says how many.
- Nothing is stored until you save. Saving needs `content:write`, and works on active and scheduled releases. Published and archived releases show their summary read-only.
- **Draft with AI** needs AI in the project: the `ai` module, a model, AI use for your role, and the actions agent on ([Governance](ai.md)). Each draft is one model call on the project's budget.
- The summary is at most 8,000 characters (`422 summary_too_long`). A release without documents has nothing to summarize (`422 release_empty`).

Over HTTP, draft it:

```http
POST /p/<project>/v1/releases/<dataset>/<release>/summary/draft
```

The answer is `{ draft: { releaseId, text, unreadable, documents, moreDocuments, model, draftedAt } }`. Store the edited text with the release edit action:

```json
{
  "actions": [{
    "actionType": "sanity.action.release.edit",
    "releaseId": "<release>",
    "patch": { "set": { "metadata": { "summary": { "text": "…", "draftedAt": "…", "model": "…", "unreadable": 0 } } } }
  }]
}
```

`summary` may also be plain text, or `null` to remove it. The release then has `summary: { text, unreadable, draftedAt, draftedBy, model, updatedAt, updatedBy }`.

## Working with releases over HTTP

Releases are read under the project API and changed with Sanity's release and version actions on the [Actions API](../reference/mutations-and-actions.md#release-actions). Both need a token or a Studio session. Full details are in the [HTTP reference](../reference/http-api/documents.md#releases).

```http
GET  /p/:projectId/v1/releases/:dataset
POST /p/:projectId/v1/data/actions/:dataset
```

1. Create a release:

   ```bash
   curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "actions": [{ "actionType": "sanity.action.release.create", "releaseId": "spring",
           "metadata": { "title": "Spring campaign", "releaseType": "asap" } }] }'
   ```

   The answer:

   ```json
   { "releases": [{ "id": "spring", "title": "Spring campaign",
                    "releaseType": "asap", "state": "active", … }], … }
   ```

2. Add a document. This version starts from the draft and changes a field:

   ```bash
   curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "actions": [
       { "actionType": "sanity.action.document.version.create",
         "publishedId": "home", "versionId": "versions.spring.home" },
       { "actionType": "sanity.action.document.edit",
         "publishedId": "home", "versionId": "versions.spring.home",
         "patch": { "set": { "title.en": "Spring is here" } } } ] }'
   ```

3. Create a brand new document in the release. Give its type:

   ```bash
   curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "actions": [{ "actionType": "sanity.action.document.version.create",
           "publishedId": "spring-sale", "versionId": "versions.spring.spring-sale",
           "document": { "_type": "post", "title": "Spring sale", "slug": "spring-sale" } }] }'
   ```

4. Or take a published document offline when the release publishes:

   ```bash
   curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "actions": [{ "actionType": "sanity.action.document.version.unpublish",
           "publishedId": "type-for-long-articles",
           "versionId": "versions.spring.type-for-long-articles" }] }'
   ```

### How versions work

- A version starts from the draft. It starts from the published document when `baseId` is the published id. `document` gives its full content instead.
- A document that is not published has no published content to start from: `baseId` with its published id answers `422 not_published`. Leave `baseId` out to start from the draft.
- `sanity.action.document.edit` with a `versionId` patches the version with `set`, `unset`, `setIfMissing`, `inc`, `dec` or `insert`. `ifRevisionId` guards against concurrent edits.
- A version accepts the same loose input as drafts: Markdown for Portable Text and plain ids for references. See [Input normalization](../reference/mutations-and-actions.md#input-normalization).
- A version is saved even when it is invalid, like a draft. The response includes its draft-level validation.
- `sanity.action.document.version.discard` removes a version.

### Deleted documents

Deleting a document (both versions, on any path: the Studio, the actions API, mutations, MCP) takes its versions out of every open release, active or scheduled. Publishing the release then publishes the rest and does not create the document again.

- A scheduled release stays scheduled.
- Published and archived releases keep their record of the document.
- The release's activity records `release.document_removed` with `reason: "document_deleted"`.

The versions are kept with the document in the [Trash](drafts-and-publishing/trash.md). Restoring it puts them back:

- into each release that is still open, as they were. The activity records `release.document_added` with `reason: "document_restored"`.
- not into a release that was published, archived or deleted meanwhile, or that holds the document again. The restore result names those in `releases.skipped` and adds a `release_versions_not_restored` warning.

The restore result:

```json
{ "id": "hello-world", "ok": true, "restoredAs": "published",
  "releases": {
    "restored": [{ "releaseId": "summer", "title": "Summer" }],
    "skipped": [{ "releaseId": "spring", "title": "Spring", "reason": "published" }] },
  "warnings": [{
    "code": "release_versions_not_restored",
    "message": "Its version did not go back into “Spring” (the release was published)" }] }
```

Deleting from the Trash for good, or its expiry, drops the kept versions.

### One request, one transaction

Version actions on the same release in one request form **one transaction**. Every item is checked before anything is written. When one fails, the request fails with that action's error and `details.index`, and no version is written. Typical failures are an unknown type, a type your token may not write and a stale revision.

Add `"dryRun": true` to the body to only check the actions.

Batch when you add many versions: one request is one transaction, which is much faster than one request per version. Up to 500 versions fit in one request.

Several documents, each starting from its draft, is one `version.create` action per document. **Add documents** on the release's page sends this request, and MCP `add_to_release` writes the same way:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "actions": [
    { "actionType": "sanity.action.document.version.create",
      "publishedId": "home", "versionId": "versions.spring.home" },
    { "actionType": "sanity.action.document.version.create",
      "publishedId": "about", "versionId": "versions.spring.about" } ] }'
```

## Previewing a release: release perspectives

Pass the release as the query perspective:

```bash
curl -G "$SEPARE/p/$PROJECT/v1/data/query/production" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode 'query=*[_type == "post"] | order(_updatedAt desc)[0...10]{_id, title, _originalId}' \
  --data-urlencode 'perspective=release:spring'
```

The perspectives you can pass:

- **`release:<id>`**: the release's versions over the published documents. This is the website as it will be after publishing this release. Documents the release unpublishes are gone.
- **`["<id>", "drafts"]`** (POST) or **`<id>,drafts`** (GET): the release over drafts over published.
- **`["<a>", "<b>"]`**: release `a` over release `b` over published. The first release wins. At most 10 releases.

In a release perspective, a version keeps the base `_id`, so references and `->` work as usual. Its `_originalId` is `versions.<releaseId>.<id>`, so you can tell which documents come from the release.

Release perspectives need `content:read`, like `drafts`. Anonymous callers get `401`. An unknown release returns `404 release_not_found`.

The Next.js helpers take the same perspective string, so a draft-mode preview route can show a release:

```ts
client.fetch(query, params, { perspective: 'release:<id>' })
```

## Publishing

1. Run a dry run first. It returns the report without writing:

   ```bash
   curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "actions": [{ "actionType": "sanity.action.release.publish", "releaseId": "spring" }],
           "dryRun": true }'
   ```

   The report:

   ```json
   { "releases": [{ "dryRun": true, "release": { … }, "valid": false,
     "documents": [
       { "id": "home", "type": "page", "action": "upsert", "valid": true, … },
       { "id": "spring-sale", "type": "post", "action": "upsert", "valid": false,
         "errors": [{ "path": "publishedAt", "code": "required", … },
                    { "path": "author", "code": "required", … }], … },
       { "id": "type-for-long-articles", "type": "post", "action": "unpublish", "valid": true, … }
     ] }], … }
   ```

   The same report is also here:

   ```http
   GET /p/:projectId/v1/releases/:dataset/:id/validation
   ```

2. Fix the errors, then send the same action without `dryRun`.

`sanity.action.release.publish` publishes every version in **one transaction**, through the same pipeline as publishing a draft:

- Each version is normalized and validated with publishing rules, **with the other versions of the release applied**. A new author and a post that references it can publish together.
- Reference integrity is checked. A release that unpublishes a document still referenced by published documents is refused, unless those are unpublished in the same release.
- URL conflicts of routed types are checked.
- Each document gets one history entry of kind `publish` (or `unpublish`). All entries share the release's transaction id.
- Webhooks fire (`published`, `unpublished` and `release.published`), the query cache is dropped and the CDN purge runs.

If anything fails, **nothing is written**. The response is the usual `422 validation_failed`, `409 reference_integrity` or `409 path_conflict`. The release keeps the error in `error` until the next change.

Drafts are left alone. A document with a draft and a release version keeps its draft.

### Reviews in a release

When an [approval rule](approvals.md#review-before-publishing) covers documents of the release, each of their versions needs its own approval. Publishing and scheduling answer `409 review_required` until then, and the dry run lists it per document.

- The release page counts what is missing. **Request reviews** asks for all of them.
- Changing a version after its approval asks again.
- An administrator can publish or schedule the release without the approvals, with a reason, unless the rule forbids it. Over HTTP that is `reviewException: { "reason": "…" }` on the action.
- The approvals are checked again when a scheduled release runs.
- A document the release unpublishes needs an approval too when the rule [covers unpublishing](approvals.md#unpublishing-and-deleting).

## Scheduling

Schedule a release with `sanity.action.release.schedule`:

```json
{ "actionType": "sanity.action.release.schedule", "releaseId": "spring",
  "publishAt": "2026-12-10T09:00:00+01:00", "timezone": "Europe/Bratislava" }
```

What scheduling does:

- It validates the whole release first. A release with errors fails with `422 release_invalid` and the failing documents.
- It sets `releaseType: scheduled` and `state: scheduled`, and locks the release. Versions cannot change until `sanity.action.release.unschedule`.
- `publishAt` must be in the future (`422 publish_at_in_past`). You can leave it out when the release already has one. It is stored in UTC.
- `timezone` is an IANA name (`422 invalid_timezone` otherwise). It only records the zone the time was picked in, for display.
- A `publishAt` before the [embargo](drafts-and-publishing.md#embargoes) of one of its documents is refused with `409 embargoed`. The error names every embargoed document. Schedule it at or after the latest embargo time.

### The scheduler

The scheduler runs inside the server process:

- It checks every 15 seconds and sets a precise timer for the next due release. A release publishes within a second or two of its time.
- On start, it publishes everything that became due while no server was running (**catch-up**).
- When several processes share one database, a lease row lets only one of them publish at a time. Every publish checks the release state inside its transaction, so a release never publishes twice.
- Scheduled publishes are recorded with the author `system:scheduler` in history and the audit log.

If a scheduled release cannot publish, it goes back to `active` with the error, nothing is written, and a `release.failed` webhook fires. This happens, for example, when a document became invalid after a schema change, a referenced document was deleted, or a document's embargo moved past the release's time (`embargoed`).

### Whose right it runs with

Planned publishing runs with the right of whoever planned it. At its time the scheduler asks: may they still publish each of these documents? They may not when:

- they left the project, or their account is disabled or deleted;
- their role changed, or its datasets or document types no longer cover the document;
- the document was restricted or locked, and they are not on its list;
- the token or connection that planned it was revoked or has expired;
- the AI agent is off or deleted, its owner lost the right, or the person who started its run did;
- the automation was deleted or paused, or the person who turned it on lost the right;
- it holds a [form submission](../reference/permissions.md#form-submissions) they may not read.

Then **nothing is published and it waits for a person**. A release waits as a whole, never in part. It does not run later by itself, even when the right comes back.

The people who may publish it get one notice. In the Inbox, under **Needs you**, they find it with three choices:

- **Publish now** publishes it with the right of the person who clicks. Every check of a normal publish runs, embargoes and validation included.
- **Plan again** sets a new time. Whoever does it is the planner from then on.
- **Cancel** takes the plan away. The draft, or the release with its documents, stays.

When nobody in the project or its organization may publish it, the server's administrators get the notice.

It stops waiting by itself when the document or the release is published another way, and when the document or its draft is deleted.

Whoever moves a schedule to another time is its planner too. Schedules the server makes itself need nobody's right.

**Over the API** the plan keeps `state: "scheduled"` and says why it waits:

```json
{ "id": "sch_…", "state": "scheduled", "plannedBy": "usr_…",
  "waiting": {
    "since": "2026-12-10T09:00:00.000Z", "code": "planner_removed",
    "message": "Whoever planned this has no access to the project any more",
    "hint": "Nothing was published. Someone who may publish it decides in the Inbox: …" } }
```

`waiting` is `null` while nothing waits. Its codes:

- `planner_removed`: a person without access to the project;
- `planner_disabled`: a disabled account;
- `planner_not_allowed`: they may not publish one of the documents;
- `credential_revoked`: a revoked, expired or deleted token or connection;
- `agent_off`: an AI agent that is off or deleted;
- `automation_off`: a deleted or paused automation.

A token or an agent does not decide the task (`403 human_required`). With its own `content:publish` it may publish the document or the release, move the plan with `reschedule_calendar_entry`, or cancel it with `cancel_schedule` or `sanity.action.release.unschedule`. Its approval rules hold as for any publish.

## Scheduling one document

For one document there is no need for a release. The demo's `connect-an-agent` has a pending draft:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/schedules/production" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "documentId": "connect-an-agent", "action": "publish", "at": "2026-12-10T09:00:00Z" }'
```

The answer, `201`:

```json
{ "id": "sch_…", "state": "scheduled", "runAt": "2026-12-10T09:00:00.000Z", … }
```

- **`action: "publish"`** (the default) publishes the draft **as it is at that time**. Edits made after scheduling are included. It needs a draft (`422 nothing_to_publish` otherwise).
- **`action: "unpublish"`** takes the published document offline.
- **A [review rule](approvals.md#review-before-publishing)**: the draft needs its approval when you schedule it (`409 review_required`) and still when it runs. Edits after the approval make the run fail. An unpublish needs one when the rule [covers unpublishing](approvals.md#unpublishing-and-deleting).
- **An [embargo](drafts-and-publishing.md#embargoes)**: a publish before the draft's embargo time is refused with `409 embargoed`; at or after it is accepted. If the embargo moves later after scheduling, the run fails with `embargoed`.

List and cancel schedules:

```http
GET    /p/:projectId/v1/schedules/:dataset?documentId=…&state=scheduled
DELETE /p/:projectId/v1/schedules/:dataset/:id
```

Schedule states are `scheduled`, `done`, `failed` and `cancelled`. A schedule that fails, for example because the draft became invalid, ends in state `failed` with the error. Then:

- **A `schedule.failed` webhook** fires to the dataset's webhooks that subscribe to it ([below](#webhooks-and-cache-invalidation)).
- **A task waits in [Tasks](ai-agents.md#tasks)** (kind `schedule_failed`), marked as yours for the person who scheduled it. Fix the document, then move the schedule ([Move a schedule](#move-a-schedule)) or cancel it. The task closes when the schedule is pending again or cancelled.

Deleting a document cancels its pending schedules. Discarding its draft cancels its pending publishes, since nothing is left to publish; a pending unpublish stays. The activity log records `schedule.cancelled` with `reason: "document_deleted"` or `"draft_discarded"`. Restoring the document from the Trash does not bring the schedules back: schedule it again.

### Publishing dates

A scheduled publish is a normal publish. For types with [publishing dates](drafts-and-publishing.md#publishing-dates), it fills an empty published date and sets the updated date. Release publishes maintain the dates too.

To publish a post "on" a future date:

1. Set its published date to that time.
2. Schedule the publish for the same time.

In the Studio, picking a future published date turns **Publish** into **Schedule**, which does both. It also replaces an earlier pending publish of the document. Over the API, a `publish` action with a future published date publishes now, with a `published_date_in_future` warning.

### Move a schedule

A pending, waiting or failed schedule can move to another time without cancelling it. The [publishing calendar](calendar.md#move-an-entry) does it when you drag the entry, and agents use `reschedule_calendar_entry`:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/calendar/production/reschedule" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "entry": "schedule:sch_1a2b3c4d5e6f7a8b", "to": "2026-12-11T09:00:00Z", "dryRun": true }'
```

- It needs `content:publish` for the type and a time in the future.
- `dryRun: true` runs the checks and writes nothing.
- A failed or waiting schedule that moves is pending again.
- Whoever moves it is its planner from then on ([Whose right it runs with](#whose-right-it-runs-with)).

### Types without scheduling

A type with `options.schedule: false` ([Type options](../reference/schema/types.md#type-options)) refuses single-document schedules with `422 scheduling_disabled`. This applies to HTTP and to the MCP `schedule_document` tool. The Studio hides **Schedule…** for that type.

Its documents can still go into releases. Schedules created before the option was set still run.

### Move a release to another time

A scheduled release is locked. To give it another time without unscheduling it, drag it to another day in the [publishing calendar](calendar.md#move-an-entry), or send:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/calendar/production/reschedule" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "entry": "release:spring", "to": "2026-12-15", "dryRun": true }'
```

- A scheduled release stays scheduled. The move runs the checks of scheduling: `content:publish`, every document in your reach, a future time and a valid release.
- An active release with a planned time only changes its plan (`content:write`).
- The `release.scheduled` webhook fires again with the new time, and the activity log records `release.rescheduled`.

## Archive, delete and revert

Each of these is an action on the Actions API:

- **Archive** (`sanity.action.release.archive`): for active or published releases. The release is hidden from the open list.
- **Unarchive** (`sanity.action.release.unarchive`): back to `active`, or to `published` if it had published.
- **Delete** (`sanity.action.release.delete`): for archived releases, or active releases with no documents. Removes the release and its versions. Published content is not touched.
- **Revert** (`separe.action.release.revert`): for published releases. Creates a new release that restores every document to the revision it had before the release. Documents the release created are unpublished. With `{ "publish": true }` the new release publishes right away. Otherwise, review it and publish it like any release.

Revert reports `changedSince`: the documents edited after the release published. Reverting overwrites those edits too, so check them first.

## Webhooks and cache invalidation

Publishing a release fires the normal document events (`published`, `unpublished`) for every document, plus one release event. Subscribe to them in the webhook's `events` ([Webhooks](webhooks.md#events)):

| Event | When |
|---|---|
| `release.published` | A release published (by hand or by the scheduler). |
| `release.scheduled`, `release.unscheduled` | A release was scheduled or unscheduled. |
| `release.failed` | A scheduled release could not publish. |
| `release.archived`, `release.unarchived`, `release.deleted` | Archive lifecycle. |
| `schedule.failed` | A single-document schedule could not run. |

The body of a release event names the release and its documents:

```json
{ "_operation": "release.published", "transactionId": "Ab3…",
  "release": { "id": "spring", "title": "Spring campaign", "description": "",
               "releaseType": "asap", "state": "published",
               "publishAt": null, "timezone": null,
               "publishedAt": "2026-11-07T10:00:00.000Z", "reverts": null },
  "documents": [
    { "_id": "home", "_type": "page", "action": "upsert" },
    { "_id": "type-for-long-articles", "_type": "post", "action": "unpublish" } ] }
```

- `transactionId` is sent with `release.published`. `release.failed` adds `error`.
- `schedule.failed` names the schedule, its document and the error:

  ```json
  { "_operation": "schedule.failed",
    "schedule": { "id": "sch_1a2b3c4d5e6f7a8b", "action": "publish",
                  "runAt": "2026-12-10T09:00:00.000Z",
                  "timezone": "Europe/Bratislava", "state": "failed" },
    "document": { "_id": "connect-an-agent", "_type": "post" },
    "error": { "code": "validation_failed",
               "message": "Document drafts.connect-an-agent is invalid",
               "at": "2026-12-10T09:00:00.412Z" } }
  ```

- Filters and projections apply to document events only.
- Private types are listed only to webhooks with `includePrivate`.

Cache invalidation needs nothing extra. A release publish is one content commit. The query cache of the dataset is dropped, the public `ETag`s change and the CDN purge (if configured) runs once for all documents.

## Agents (MCP)

A typical agent flow:

1. `create_release`.
2. `add_to_release` with every document.
3. `query` with the release perspective, to check what the site will look like.
4. `validate_release`.
5. Optionally `draft_release_summary`, then store the edited text with `run_document_actions` (`sanity.action.release.edit`, `metadata.summary`). See [Release summary](#release-summary).
6. Ask a person to publish. When the agent may publish, it calls `run_document_actions` with `sanity.action.release.publish` (`dryRun: true` first).

The `query` tool accepts `perspective: "release:<id>"` or `"<id>,drafts"`.

`run_document_actions` and `query` are core tools. The release tools are outside the core set. Add the `releases` toolset to the MCP URL, or call a tool by name with `call_tool`:

```text
https://cms.example.com/mcp?toolsets=core,releases
```

The tools:

- **`list_releases`** (`content:read`): the releases of the dataset.
- **`create_release`** (`content:write`): create a release.
- **`add_to_release`** (`content:write`): put versions of one or many documents (up to 500) into a release in one transaction. Each gives full content, or `set`/`unset`/… like `edit_document`.
- **`get_release`, `validate_release`, `list_schedules`** (`content:read`): a release's documents, one version with its diff, the publish report and document schedules.
- **`schedule_document`, `cancel_schedule`** (`content:publish`): schedule one document.
- **`run_document_actions`** (core, `content:write`, plus `content:publish` for publishing): the release and version actions above. Publish (dry run first), schedule, unschedule, archive, unarchive, delete, revert and discard a version.
- **`list_calendar`, `reschedule_calendar_entry`** (the [publishing calendar](calendar.md#agents)): releases, schedules and planned drafts by day, and moving them with a dry run.

## SDK

The client works like `@sanity/client`. It reads over the release routes and writes as release and version actions:

```ts
import { createClient } from 'separe'

const client = createClient({
  apiHost: 'http://localhost:4400',
  projectId: process.env.SEPARE_PROJECT_ID,
  dataset: 'production',
  token: process.env.SEPARE_TOKEN,
})

const { releaseId } = await client.releases.create({
  metadata: { title: 'Spring campaign', releaseType: 'scheduled' },
})

// Copy the published home page into the release, then change it.
await client.createVersion({ baseId: 'home', publishedId: 'home', releaseId })
await client.action({
  actionType: 'sanity.action.document.edit',
  publishedId: 'home',
  versionId: `versions.${releaseId}.home`,
  patch: { set: { 'title.en': 'Spring is here' } },
})

// Unpublish a document when the release goes out.
await client.unpublishVersion({ publishedId: 'type-for-long-articles', releaseId })

// Many documents in one call and one transaction: all or nothing.
// { dryRun: true } as the second argument only checks them.
const versionId = `versions.${releaseId}.hello-world`
await client.action([
  { actionType: 'sanity.action.document.version.create',
    publishedId: 'hello-world', versionId, baseId: 'hello-world' },
  { actionType: 'sanity.action.document.edit',
    publishedId: 'hello-world', versionId, patch: { set: { title: 'Hello, spring' } } },
])

// Preview, validate and schedule.
const preview = await client.fetch('*[_id == "home"][0]', {}, { perspective: [releaseId, 'drafts'] })
await client.releases.publish({ releaseId }, { dryRun: true }) // validates; throws on errors
await client.releases.schedule({ releaseId, publishAt: new Date('2026-12-10T09:00:00Z') })
```

Every method is listed in the [SDK reference](../reference/sdk/client.md#releases).

## Permissions

Releases reuse the content permissions. There is no separate permission string.

- **`content:read`:** list and read releases, versions, diffs and validation, and query release perspectives.
- **`content:write`:** create and edit releases, and add, change and remove versions (unpublish versions too). The document type must be in the role's or token's type scope.
- **`content:publish`:** publish, schedule, unschedule, archive, unarchive, revert and delete a release, and document schedules.

Type scopes apply to releases too:

- Custom roles and type-scoped tokens only see and stage versions of the types they may read and write.
- Release lists count only the versions the caller can see. A version never shows a published or draft document the caller cannot read.
- Publishing a release checks every document against the publisher's type scope.
- Scheduling, unscheduling, archiving, unarchiving, deleting and reverting a release also need publish rights for every document type in it (`403 type_not_allowed` otherwise).
- A [write scope](../reference/permissions.md#write-scope) applies to versions as to drafts. Publishing, scheduling and changing a whole release need every document in it to be inside the limit.
- A planned publish is checked against its planner's limit again when it is due, and waits for a person when they may not publish it.
- Cancelling a document schedule needs publish rights for that document's type.

## Limits and behaviour notes

- **Release ids**: letters, digits, `_` and `-`, up to 64 characters, starting with a letter or digit (`400 invalid_id` otherwise). An id is generated when you leave it out. `membership`, `documents` and `schedules` are reserved.
- **Outdated versions**: a published version overwrites the published document, even if that document changed after the version was made. The release detail marks such documents **outdated** so you can update the version first.
- **Storage**: versions are stored apart from the content documents. They do not appear in `raw` queries, document counts or exports.
- **Pinned revisions**: revisions that releases still need are pinned. These are the previous published revision (for revert) and the base of open versions. The [revision retention](drafts-and-publishing.md#revision-retention) job never deletes them, and they count as `protected.pinned` in its report.
- **Archived projects** are read-only for releases too. Creating and editing releases, publishing (dry runs included) and schedules return `409 project_archived`. The scheduler skips archived projects. Their due releases and schedules publish on the first run after the project is unarchived.
- **Live content**: a release publish is one commit, so [live content](live-content.md) subscribers get one change event for all its documents. Scheduled publishes have the author `system:scheduler`.
- **Imports** from Sanity skip `versions.*` documents.
