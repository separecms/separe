---
updated: 2026-12-14
---

# MCP: forms and collaboration

Forms, the publishing calendar, comments, discussions, notes, the Inbox and the translation workflow.
How tools are grouped, toolsets, results, errors and paging are on the [MCP tools reference](../mcp-tools.md) page.

**On this page**

- [forms](#forms)
- [Publishing calendar](#publishing-calendar)
- [Comments](#comments)
- [Discussions](#discussions)
- [Notes](#notes)
- [Inbox](#inbox)
- [Translation workflow](#translation-workflow)

## forms

The form tools (`list_submissions`, `update_submission_status`, `add_submission_note`, `get_form`, `create_form`, `update_form`, `send_test_submission`) belong to the `forms` [module](../../self-hosting/modules.md#forms-and-submissions-forms-on-by-default). They are not listed while it is off.

A form is defined by the website. The agent:

1. reads the site's form (component, HTML or JSX);
2. creates the private storage with the same fields and rules;
3. wires the frontend submit;
4. tests it.

When the schema is in code, the agent writes `defineForm` into the site's `separe.config.ts` and runs `separe schema deploy`, dry run first. `create_form` is for projects whose schema is edited live: new projects, and projects an admin took over.

Operational settings (notifications, origins, retention, captcha, statuses, rate limit, redirects) are per-form settings that `update_form` changes in both cases.

A field that names the document the page shows is a `reference` field:

```json
{ "name": "listing", "type": "reference", "to": "listing", "required": true }
```

`to` is a public document type or a list of them, and `multiple: true` with `max` takes several ids. The site sends the id in a hidden input ([Link the document the page shows](../../guides/forms.md#link-the-document-the-page-shows)).

See [Let an agent set up your form](../../guides/forms.md#let-an-agent-set-up-your-form) and the `forms` reference of the `separe-best-practices` skill. The tools run the [form routes](../http-api/forms.md#create-and-change-forms) in-process as the agent.

| Tool | Group | Permission | Annotations |
|---|---|---|---|
| `create_form` | `schema` | `schema:write` | write |
| `update_form` | `schema` | `schema:write` | write |
| `get_form` | `forms` | `content:read` | read-only |
| `send_test_submission` | `forms` | `content:write` | write |
| `list_submissions` | `forms` | `content:read` | read-only |
| `update_submission_status` | `forms` | `content:publish` | idempotent |
| `add_submission_note` | `forms` | `content:publish` | write |

- **`create_form`**: a live edit only. Otherwise `schema_managed_in_code`: use `defineForm`. Run `dryRun: true` first.
  - Arguments: `title?`, `fields` or `html`, `typeName?`, `notify?`, `notifyIncludeData?`, `notifyWebhook?`, `origins?`, `retentionDays?`, `dataset?` and `dryRun?`.
  - It creates a private type with the form enabled, validation from the fields (`required`, `min`/`max`, `pattern`, email, select `options`, `consent`), a spam trap, rate limits and retention (365 days unless set).
  - It returns `endpoints[].url` and `endpoints[].snippets` (`html`, `fetch`, `server`, `next`), `warnings` and, with `html`, `notes` (renamed or skipped inputs).
  - `409 form_type_exists` gives a free name in `details.suggestion`.
  - A website without a form yet: adapt an example of the `separe-admin` skill (`references/form-examples.md`: contact, newsletter, quote request, job application, event registration).
- **`update_form`**: arguments are `type`, `force?`, `dryRun?`, and:
  - settings: `notify?` (a list of emails, or the `{ emails, includeData?, webhook? }` object `get_form` returns), `notifyIncludeData?`, `notifyWebhook?`, `origins?`, `retentionDays?`, `statuses?`, `captcha?`, `rateLimit?`, `successRedirect?` and `errorRedirect?`. They change at any time. Invalid values answer `invalid_form_settings` with paths;
  - fields: `fields?` (the whole list as `get_form` returns it: a field left out is removed, a new name added), `title?`, `enabled?` and `studioCreate?` (`true`: project admins can add a submission by hand in the Studio). Field changes follow the website's form on a live-edited schema. Otherwise `schema_managed_in_code`: change `defineForm` and deploy. Their dry run reports `changes`, `impact` and `forceRequired` (stored submissions that fail the new rules).
  - The answer: `type` (`name`, `title`, `enabled`), `settings`, `fields`, `changes`, `impact`, `forceRequired`, `warnings` and `endpoint` (the URL; `get_form` has the snippets).
- **`get_form`** `{ type, dataset? }`: the form as a field list (the shape `create_form` takes), its `settings`, the schema `owner` (`code`: change the fields in `defineForm`), the endpoint and snippets. No submissions. Only for callers who read its submissions (`form_not_found` otherwise).
- **`send_test_submission`** `{ type, fields?, dataset? }`: sends sample values (or yours, merged over them) through the real intake: validation, consent, files, notification email and webhook. Stored with `_submission.test: true`. A `422 validation_failed` names each `field`.
- **`list_submissions`** `{ type?, status?, q?, assignee?, due?, from?, to?, fields?, facets?, dataset? }` and [paging](../mcp-tools.md#paging): `sort` is `received`, `status` or `followUp`. `pageSize` defaults to 20, max 100.
  - Without `type` and without a filter: one summary per form, with counts per status (`byStatus`, `unread` = new) and `assignedToMe`. The status values are in the tool's description.
  - Without `type` but with `q`, `from`, `to`, `assignee`, `due` or `status`: one search across every form you may read. Each submission has its `_type`, and `forms` counts the matches per form.
  - `from` and `to` (ISO 8601): when it was received. A bad value answers `400 bad_request` with a hint.
  - With `type`, `fields` filters by the form's own text and select fields (`{ "topics": ["Events"] }`; one of the values matches), and `facets: true` counts the values of each such field.
  - With `type`: the newest submissions. Hashed IPs and user agents are left out. With the [client details module](../../guides/client-details.md), each has `_client` (browser, system, device, country, screen size), never the IP address.
  - `assignee`: `"me"`, `"none"`, `"any"` or a user id. `due: true`: open submissions whose follow-up date is today or earlier.
  - Private data: the token's `types.read` must name the type.
- **`update_submission_status`** `{ type, ids, status?, assignee?, followUp?, dryRun?, dataset? }`: triage. Send at least one of the three.
  - `assignee`: a member's user id or email address, `"me"` (the person your credential acts for; a project token is nobody) or `null`. Errors: `invalid_assignee`, `invalid_status`, `invalid_follow_up`.
  - `followUp`: `YYYY-MM-DD` or `null`.
- **`add_submission_note`** `{ type, id, text, dataset? }`: an internal note (up to 4,000 characters) in `_submission.notes`.

Two changes have no tool. Use `call_api`:

- Delete a note:

  ```http
  DELETE /p/<project>/v1/forms/<dataset>/<type>/submissions/<id>/notes/<key>
  ```

- Erase submissions, with the body `{ ids }` and `confirm: true`:

  ```http
  POST /p/<project>/v1/forms/<dataset>/<type>/submissions/delete
  ```

## Publishing calendar

These tools are offered while the calendar module is on. See [Publishing calendar](../../guides/calendar.md#agents).

- **`list_calendar`** (group `content.read`, `content:read`, read-only) `{ from?, to?, within?, tz?, types?, sites?, langs?, authors?, statuses?, kinds?, releases?, view?, page?, pageSize?, dataset? }`
  - Returns `{ range, entries, days, emptyDays, planning, page, pageSize, total, pages }` ([HTTP](../http-api/documents.md#publishing-calendar)). `entries` is one page (`pageSize`: default 50, at most 5,000). `days` counts the entries per day for the whole range.
  - The range is `from` and `to` (days, inclusive, at most 400), or `within` (`this_week`, `next_month`, `next_30_days`, …). Default: today and the next 30 days.
  - `authors` takes user ids or `"@me"`. `view` is the id of a saved database view (`list_views`).
  - Private types and documents the credential may not read are never listed.
- **`reschedule_calendar_entry`** (group `content.write`; `content.publish` for a schedule or a release; not destructive, idempotent) `{ entry, when, timezone?, dryRun?, dataset? }`
  - `entry` is an id from `list_calendar`: `schedule:<id>`, `release:<id>` or `planned:<documentId>`.
  - `to` is a day (the entry keeps its time of day), a local time `2026-12-01T09:00` or an instant.
  - Call it with `dryRun: true` first: every check runs and nothing is written.
  - It needs what the write behind the entry needs: `content:publish` for a schedule or a scheduled release, `content:write` for a planned release or a planned draft.
  - **Ask before publishing** holds a move of a schedule or a release for a person.
- **Plan a draft** with `create_document`: pick a type from `planning` and set its date field to the day.
  - `list_calendar` returns `planning`: the types you can plan a draft of, each with its date field.
  - The draft then shows in the calendar as kind `planned`.
  - The route `POST /p/<project>/v1/calendar/<dataset>/plan` does the same in one request, through `call_api`.

## Comments

These tools are offered while the comments module is on, except `list_comment_notifications`: it is always offered and lists page mentions while the module is off. Comments are private notes on documents of every type except forms and types with `options.comments: false` (`get_schema` marks those `[no comments]`); they are never part of the content or GROQ. See [Comments](../../guides/comments.md#agents).

**Comment access**: a person's credential (a personal agent token, an OAuth grant) with `content:read` in the dataset, or a project token with `content:write`; and read access to the document. A website's read token gets `403 comments_forbidden`.

- **`list_comments`** (group `content.read`, `content:read`, read-only) `{ documentId?, status?, awaiting?, people?, page?, pageSize?, sort?, order?, dataset? }`
  - `awaiting: "me"`: only the open threads that wait for your answer, oldest first, each with `waiting { reason: mention | reply, commentId, author, excerpt, at, ageSeconds }`, and `documents [{ id, type, title, studioUrl, threads }]`. "You" is your person, or the project token itself. The rule: [Waiting for me](../../guides/comments.md#waiting-for-me).
  - Each comment has `attachments [{ id, name, mimeType, size, kind: image | pdf | file, url, downloadUrl, expiresAt }]` (private signed URLs, valid up to an hour) and `reactions [{ emoji, count, mine }]`. `body` is Markdown.
  - Returns `{ threads, page, pageSize, total, pages, sort, order }` ([HTTP](../http-api/collaboration.md#comments)). With `documentId`: that document's threads, oldest first; without: every readable document's, newest activity first.
  - `status`: `open` (default), `resolved` or `all`. Comments in the Trash: `list_deleted_documents { kind: "comments" }`.
  - `people: true` (with `documentId`) adds `people`: the members you may mention there (ids and names; never an email for agents: `Member` for a person without a name).
  - `page` and `pageSize` (default 20, at most 200) page through the threads ([Paging](../mcp-tools.md#paging)). The one sort is `time`; `order` reverses the natural order.
  - `author.former` and `mentions[].former` mark a person whose account is gone ("Former member"): never mention or notify them. `can.purge` is set on comments you may delete for good.
- **`add_comment`** (group `content.write`, not destructive) `{ documentId?, body?, anchor?, threadId?, attachments?, dryRun?, dataset? }`
  - `attachments` (at most 10, 25 MB each): `"catt_…"` (an upload, `POST …/comments/<dataset>/attachments`), `{ assetId }` (a media asset you may read, copied) or `{ url, name? }` (fetched once through the SSRF-safe fetcher). A URL is egress: in an AI run after untrusted input it waits for a person. `body` may be empty when there are files.
  - A new thread on `documentId`, or a reply with `threadId`. A reply to a resolved thread reopens it.
  - `anchor` (new threads only): `{ field?, block?, text? }`: a field path (`body`, `seo.title`, `title.pt-BR`), a Portable Text block's `_key` in that field, the quoted words.
  - Mention a person with `<@user id>` or `@[Name](user:<id>)` (stored as `<@user id>`). Only people who may read the document: anyone else is `422 mention_not_allowed`.
  - Review by commenting: point at what should change instead of rewriting it.
- **`edit_comment`** (group `content.write`, not destructive, idempotent) `{ id, body?, attachments?, dryRun?, dataset? }`: `attachments` is the full list after the edit (ids of the comment's own files to keep, new uploads, assets or URLs). Your own comments only (`403 comment_not_yours`). A person's credential edits that person's comments.
- **`resolve_comment`** (group `content.write`, idempotent) `{ id, resolved?, dataset? }`: resolve the thread (default) or reopen it.
- **`react_to_comment`** (group `content.write`, not destructive) `{ id, emoji, action?, dataset? }`: add (`action: "add"`, the default) or remove (`"remove"`) your emoji reaction. People only (`403 comments_people_only` for a project token); each emoji once per person; at most 20 different emoji per comment (`422 too_many_reactions`); `422 invalid_reaction` for anything but one emoji. Nobody is notified.
- **`delete_comment`** (group `content.write`, not destructive: it can be restored) `{ id, dataset? }`: move to the Trash. Your own, or any as a project admin. `restore_deleted_document { kind: "comments", id }` brings it back (the author or an admin); `purge_deleted_document { kind: "comments", id }` deletes it for good (admins, `dryRun: true` first, then `confirm: true`; a first comment with replies keeps its place without its text, and a second purge is `409 comment_purged`).
- **`list_comment_notifications`** (group `content.read`; read-only unless `markRead`) `{ unread?, page?, pageSize?, markRead? }`: your person's mentions and replies, newest first (one page of the newest 100: `page`, `pageSize` default 50, `total`, `pages`), and mentions in page text ([Mentions of people](content.md#mentions-of-people): `reason: "text_mention"`, `comment: null`, `mention`). `markRead` takes notification ids or `["all"]`. Project tokens have none (`403 comments_people_only`).

## Discussions

These tools are offered while the discussions module is on, in the toolset `collaboration` (`…/mcp?toolsets=core,collaboration`). Discussions are a forum for the project's team, never part of the content or GROQ. They are project-wide: a dataset or type scope does not hide them. See [Discussions](../../guides/discussions.md#agents).

**Discussion access**: a person's credential (a personal agent token, an OAuth grant) with `discussions:read`, or a project token with `discussions:write`. A website's read token gets `403 discussions_forbidden`. Writing needs `discussions:write`.

- **`list_discussions`** (group `content.read`, `discussions:read`, read-only) `{ filter?, category?, q?, categories?, page?, pageSize?, sort?, order? }`
  - Returns `{ discussions, page, pageSize, total, pages, sort, order, unread, counts }` ([HTTP](../http-api/collaboration.md#discussions)), pinned first, then newest activity first. `page` and `pageSize` (default 20, at most 100) page through them ([Paging](../mcp-tools.md#paging)); the one sort is `time`, and `order` reverses it (pinned stay first).
  - Each discussion: `{ id, title, category, author, createdAt, lastActivityAt, replies, participants, pinned, locked, answered, excerpt, following, unread, studioUrl }`.
  - `filter`: `unread`, `mine` (you started it or wrote in it), `following`, `answered`, `unanswered` (open, no answer marked and no reply from anyone but its author) or `waiting`. With `waiting`, oldest first, each with `waiting { reason: mention | reply, commentId, excerpt, at }` ([Waiting for me](../../guides/discussions.md#waiting-for-me)).
  - `category`: a category id, or `"none"`. `q` searches titles and posts. `categories: true` adds the project's categories.
  - Discussions in the Trash: `list_deleted_documents { kind: "discussions" }`.
- **`get_discussion`** (group `content.read`, `discussions:read`, read-only) `{ id, people?, history? }`
  - The first post (number 0), then the live replies (`#1`, `#2`, …), each `{ id, number, body, mentions, author, createdAt, editedAt, answer, attachments, reactions, can }`. Attachment URLs are signed, valid up to an hour.
  - Also `followers`, `pinned`, `locked`, `answered`, `category` and `can { reply, edit, answer, moderate, trash, restore, follow }`.
  - `people: true` adds the people you may mention; `history: true` its activity. Reading does not mark it read.
- **`start_discussion`** (group `content.write`, `discussions:write`, not destructive) `{ title, body?, categoryId?, attachments?, dryRun? }`
  - A title (at most 200 characters) and a first post: text, files or both. You follow it; mentioned people are notified.
  - Mention with `<@user id>` or `@[Name](user:<id>)`, only people who may read discussions (`422 mention_not_allowed`).
  - `attachments`: as for `add_comment` (an upload id from `POST …/discussions/attachments`, `{ assetId }` or `{ url, name? }`). A URL is egress: in an AI run after untrusted input it waits for a person.
  - Returns `{ discussion }`. `dryRun: true` checks and writes nothing.
- **`reply_to_discussion`** (group `content.write`, `discussions:write`, not destructive) `{ id, body?, attachments?, dryRun? }`: a reply. Followers and mentioned people are notified. A locked discussion takes replies from project admins only (`409 discussion_locked`). Returns `{ post, discussion }`.
- **`update_discussion`** (group `content.write`; with `pinned`, `locked` or `trash` group `admin.discussions`; not destructive, idempotent) `{ id, title?, categoryId?, answerId?, pinned?, locked?, trash?, postId?, body?, attachments?, react?, unreact?, dryRun? }`
  - Without `postId` it changes the discussion; `trash: true` moves it to the Trash (its author or an admin).
  - With `postId` it changes one post, one thing per call: `body` and `attachments` edit your own post, `trash: true` moves a reply to the Trash (yours; admins: any), `react` or `unreact` adds or removes your emoji (people only).
  - `title` and `categoryId` (`null`: no category): the author or a project admin.
  - `answerId`: the reply that answers it; `null` takes it back. The author or an admin. The first post cannot be the answer (`422 discussion_answer_first_post`).
  - `pinned` and `locked`: project admins only (`403 discussions_moderation`). For AI agents this is on the fixed floor: it always waits for a person.
  - Returns `{ discussion, changes }`.
- **Following**: `call_api` `POST /v1/projects/<project>/discussions/<id>/follow` with `body: { following }` (`discussions:read`) follows (`true`) or unfollows (`false`), for your person. People only (`403 comments_people_only` for a project token). Returns `{ following, followers }`.

Related:

- **Categories and uploads** have no tool: use `call_api` ([HTTP: Discussions](../http-api/collaboration.md#discussions)). A post `DELETE`, a discussion `PATCH` and the category routes count as `admin.discussions`, like pinning, locking and trashing with `update_discussion`.
- **Notifications** of discussions are in `list_comment_notifications`, with `discussion` instead of `document`.
- **The Trash**: restore a discussion or a reply with `restore_deleted_document { kind: "discussions", id }`. Delete it for good with `purge_deleted_document { kind: "discussions", id }` (its author or a project admin; `dryRun: true` first, then `confirm: true`).

## Notes

These tools are offered while the notes module is on, in the toolset `collaboration` (`?toolsets=core,collaboration`). Notes are private team notes in notebooks, personal to their author or shared with the project ([Notes](../../guides/notes.md#agents-mcp)). They are never in GROQ: read them with these tools.

**Note access**: a person's credential acts as that person and reads that person's personal notes. A project token needs `content:write` and writes shared notes only. Other people's personal notes never exist for an agent (`404 note_not_found`).

- **`list_notes`** (group `content.read`, read-only) `{ notebook?, visibility?, pinned?, q?, linkedTo?, page?, pageSize?, sort?, order?, dataset? }` → `{ notes, notebooks, page, pageSize, total, pages, sort, order }`. Pinned first, then the newest (`sort` is `created`; `order: "asc"` lists the oldest first; at most 200 per page). Each note: `id, title, icon, excerpt, notebook, visibility, pinned, author, createdAt, updatedAt, rev, comments, links, subscribed, subscribers, reminder, studioUrl, can`; `notebook` is `{ id, title, icon }`.
- **`get_note`** (group `content.read`, read-only) `{ id, people?, dataset? }` → `{ note }` with `body` (Portable Text), `cover` (an image value, or `null`), `properties` (`[{ _key, name, kind, value, options?, to? }]`), `subscriberList` and `reminders`. `people: true` adds `people`: who may be added as subscribers.
- **`write_note`** (group `content.write`, not destructive) `{ title?, body?, icon?, cover?, properties?, visibility?, notebook?, pinned?, links?, subscribers?, dryRun?, dataset? }`
  - `body` is Markdown (mentions `@[Name](user:<id>)` or `<@user id>`) or Portable Text.
  - `visibility` is `personal` (the default for a person) or `shared`.
  - `icon` is one emoji.
  - `cover` is an image asset id, or `{ asset: { _ref }, hotspot? }`. Upload it with `upload_asset { private: true }`, so it is as private as the note.
  - `properties` are the note's own properties, `[{ name, kind, value?, options?, to? }]`. `kind` is `text`, `number`, `checkbox`, `date`, `url`, `select`, `multiSelect`, `person` or `relation`. At most 50, with names unique ignoring case.
- **`update_note`** (group `content.write`, idempotent) `{ id, title?, body?, icon?, cover?, properties?, notebook?, visibility?, pinned?, links?, ifRevisionID?, dryRun?, dataset? }`: the body and the properties are replaced as a whole (a property keeps its `_key` by name); `null` removes the icon, the cover or the properties; `visibility` is the author's to change.
- **`delete_note`** (group `content.write`, destructive) `{ id, dryRun?, confirm, dataset? }`: `dryRun: true` first, then `confirm: true`. The note goes to the Trash (`restore_deleted_document { kind: "notes", id }` brings it back, `purge_deleted_document { kind: "notes", id }` deletes it for good: the author, or a project admin for a shared note) and its reminders are cancelled. AI agents wait for a person's approval (the fixed floor).
- **Notebooks**: `list_notes` returns them (`notebooks`, each with its `icon`). `call_api` `POST /p/<project>/v1/notes/<dataset>/notebooks` with `body: { title, description?, icon? }` creates one (`dryRun: true` checks it first); `PATCH /p/<project>/v1/notes/<dataset>/notebooks/<id>` changes the name or the icon.
- **Following a note**: `call_api` `POST /p/<project>/v1/notes/<dataset>/<id>/follow` with `body: { following, userIds? }` follows (`true`; the Studio's **Follow**) or unfollows (`false`), like a discussion; `userIds` adds or removes other people who may read the note instead (needs edit access). Without `userIds` it is your person (`403 notes_people_only` for a project token). Commenting and being @mentioned subscribe a person too.
- **`set_note_reminder`** (group `content.write`, not destructive) `{ id, at?, text?, remove?, dryRun?, dataset? }`: a reminder at `at` notifies every subscriber once; `remove` takes a reminder id (`nrm_…`) to delete.

Related:

- **A note's discussion**: `list_comments` and `add_comment` with the note's id as `documentId`. They work while the notes module is on, without the comments module.
- **A note's versions**: `get_history` and `get_revision_diff` with the note's id. Restore one with `call_api`:

  ```http
  POST /p/<project>/v1/notes/<dataset>/<id>/revisions/restore
  ```

## Inbox

The person's Inbox in the project ([Inbox](../../guides/inbox.md)): Needs you, Updates and My work. The tools are core (no module) and in the `collaboration` toolset. They need a person's credential (a personal agent token, an OAuth grant); a project token gets `403 inbox_people_only`.

- **`list_inbox`** (group `reviews`, `content:read`, read-only) `{ tab?, snoozed?, done?, unread?, limit?, counts? }`: one tab. `tab`: `needs` (the default: tasks the person may decide and threads waiting for their answer), `updates` (notifications; `readAt: null` is unread) or `mine` (My work). `snoozed: true` lists the snoozed items, `done: true` the done updates. `counts: true` returns only `{ needs, tasks, threads, updates, snoozed }`. Items carry `path`, the Studio path inside `dataset`.
- **`update_inbox`** (group `reviews`, idempotent) `{ ids, snoozeUntil?, done?, read? }`: the person's own state of up to 200 items. `snoozeUntil` is an ISO time (`null` wakes the item); `done` takes an update out of the Inbox; `read` marks it read or unread. Errors: `400 invalid_snooze`. Deciding a task is `decide_task`.
- **`send_review_request`** (group `content.write`, not destructive) `{ documentId, users, dataset?, note? }`: asks 1 to 20 members (ids or emails) to review a document. Answers `{ asked, skipped }`; `skipped` reasons are `not_a_member` and `cannot_read`.
- **`set_view_subscription`** (group `content.read`, idempotent) `{ viewId?, dataset?, on? }`: follows a saved view (`list_views`), so new matches notify the person; `on: false` stops. Without `viewId`: the views they follow.
- **`get_notification_preferences`** (group `settings`, read-only) `{}`: each notification kind with its email `delivery` (`immediate`, `daily`, `off`) and whether it can be `digestible`, the digest hour and time zone.
- **`update_notification_preferences`** (group `settings`, idempotent) `{ delivery?, digestHour?, timeZone? }`: `delivery: { "review.requested": "daily", "automations.failed": "off" }`. `daily` on a kind that is not digestible is `400 bad_request`. A read-only credential gets `403 forbidden`. The Inbox shows every notification whatever the choice.

The approval rules are a settings section: `update_settings { section: "approvals", value: { rules, remindAfterHours }, dryRun? }` ([Settings](settings.md#sections)). A task they cover carries `approval: { need, by, mayApprove, … }` in `list_tasks`, and `decide_task` records an approval until the count is reached (`409 already_approved`, `403 approval_rule_forbids`).

## Translation workflow

These tools are offered while the translation module is on. While it is off, a call by name answers `404 module_disabled` with how to turn it on; translating by hand (the translate action of `run_document_actions`, `copy_locale_values`, `get_translation_status`) keeps working. See [Localization: translation workflow](../../guides/localization.md#translation-workflow).

| Tool | Group | Permission | Annotations |
|---|---|---|---|
| `start_translation_job` | `content.write` | `content:write` | write, open world |
| `list_translation_jobs` | `content.read` | – | read-only |
| `get_translation_work` | `content.write` | `content:write` | read-only |
| `submit_translations` | `content.write` | `content:write` | write |
| `list_translation_reviews` | `reviews` | – | read-only |
| `review_translation` | `content.write` | `content:write` | destructive |

- **The overview** is `get_translation_status` without arguments: the providers (ready, or why not), the default, translatable types, glossary size, recent jobs and items in review.
- **`start_translation_job`** `{ type?, ids?, fromLang?, toLangs?, scope?, provider?, dryRun?, dataset? }`: a background job. `scope`: `missing`, `outdated` or `all`. `provider`: `llm` or `agent`. `dryRun` returns the item count and characters.
- **`list_translation_jobs`** `{ id?, status?, dataset? }`: jobs with progress, or one job with its items.
- **`get_translation_work`** `{ jobId?, limit?, dataset? }`: for the `agent` provider, the segments to translate. It also returns the glossary and instructions. Follow the glossary terms.
- **`submit_translations`** `{ jobId, documentId, lang, translations, dryRun?, dataset? }`: writes the draft and puts it in review.
- **`list_translation_reviews`** `{ jobId?, dataset? }`: results waiting for a decision.
- **`review_translation`** `{ items, decision, dryRun?, dataset? }`: `decision` is `accept` or `reject`. Run it with `dryRun: true` first.
  - `accept` publishes the drafts. It needs `content:publish` and counts in the group `content.publish`. Accept only when the user asked for it.
  - `reject` discards a new translation document, and restores the localized values a job wrote.
- **The glossary and cancelling a job** have no tools. Use `call_api`:

  ```http
  GET    /v1/projects/<project>/translation/glossary
  POST   /v1/projects/<project>/translation/glossary
  PUT    /v1/projects/<project>/translation/glossary/<id>
  DELETE /v1/projects/<project>/translation/glossary/<id>
  POST   /v1/projects/<project>/translation/jobs/<id>/cancel
  ```

  The `DELETE` needs `confirm: true`. A duplicate term answers `409 glossary_term_exists`. A cancelled job keeps its written results in review.

The default provider is the `translation` section of [`update_settings`](settings.md#settings). The model of the AI provider is the `translation` purpose of the instance's `ai` section.
