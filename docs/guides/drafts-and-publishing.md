---
updated: 2026-12-08
---

# Drafts and publishing

Every change in Separe starts as a **draft** and goes live only when someone **publishes** it. This guide covers the actions, what blocks a publish, history, restore and the Trash.

To publish several documents together, or at a set time, read [Releases and scheduled publishing](releases.md).

**On this page**

- [Two documents per entry](#two-documents-per-entry)
- [Status](#status)
- [The lifecycle actions](#the-lifecycle-actions)
- [Publishing rules](#publishing-rules)
- [Publishing dates](#publishing-dates)
- [Corrections and updates](#corrections-and-updates)
- [Embargoes](#embargoes)
- [Publishing several documents together](#publishing-several-documents-together)
- [Concurrent edits](#concurrent-edits)
- [History and restore](#history-and-restore)
- [Trash](drafts-and-publishing/trash.md)
- [Who may do what](#who-may-do-what)
- [What the website sees](#what-the-website-sees)
- [Agents propose, people publish](#agents-propose-people-publish)

## Two documents per entry

Separe stores the two versions of an entry as two documents:

| `_id` | Version |
|---|---|
| `hello-world` | Published. What the website and anonymous API readers see. |
| `drafts.hello-world` | Draft. Work in progress, visible to people and tokens with `content:read`. |

There is no `status` field. Whatever exists is the state. Queries, webhooks and the Studio all derive the status from the ids.

## Status

| Draft exists | Published exists | Status | Studio badge |
|:-:|:-:|---|---|
| ✓ | – | `draft` | Draft |
| – | ✓ | `published` | Published |
| ✓ | ✓ | `changed` | Changed (unpublished edits) |

This route returns the status with both versions and the validation result:

```http
GET /p/:projectId/v1/data/info/:dataset/:id
```

The MCP tool `get_document` answers the status and the current version, or both versions with `version: "both"`.

## The lifecycle actions

Edit a post and publish it in one request. `$TOKEN` needs `content:write` and `content:publish`:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "actions": [
        { "actionType": "sanity.action.document.edit", "publishedId": "hello-world",
          "patch": { "set": { "title": "Hello, world" } } },
        { "actionType": "sanity.action.document.publish", "publishedId": "hello-world" } ] }'
```

All actions go through one route ([reference](../reference/mutations-and-actions.md#actions)):

```http
POST /p/:projectId/v1/data/actions/:dataset
```

```mermaid
flowchart LR
  C([create]) --> D[drafts.id]
  D -- publish --> P[id]
  P -- edit --> B[id + drafts.id]
  B -- publish --> P
  B -- discard --> P
  P -- unpublish --> D
  D -- discard --> X([gone])
  B -- delete --> X
  P -- delete --> X
```

What each action does. Over HTTP the action type is `sanity.action.document.<name>` for the first six and `separe.action.document.<name>` for `restore`, `translate` and `duplicate`. `discard` takes the draft's id as `draftId`; the others take `publishedId`.

- **`create`**: writes `drafts.<id>`. Initial values and slugs are filled in.
- **`edit`**: patches the draft. If there is no draft yet, the published document is copied into one first, so the live version never changes while you edit.
- **`publish`**: validates the draft with publishing rules, writes it to `<id>` and deletes the draft, in one transaction. `_createdAt` stays the document's creation time: the published version's, or the draft's on the first publish. Types with [publishing dates](#publishing-dates) get them filled in.
- **`unpublish`**: removes `<id>`. If there is no draft, the content moves into one, so nothing is lost.
- **`discard`**: deletes the draft. A `changed` document goes back to its published version. Its pending scheduled publishes are cancelled: there is no draft left to publish.
- **`delete`**: deletes both versions. The document moves to the [Trash](drafts-and-publishing/trash.md), where you can restore it. Its pending schedules are cancelled, and it leaves the open releases it was in ([Deleted documents](releases.md#deleted-documents)).
- **`restore`**: writes an earlier revision into the draft. Publish to make it live.
- **`translate`**: for document-level i18n. Creates a linked translation draft. See [Localization](localization.md).
- **`duplicate`**: copies a document into a new draft. It copies the draft, or else the published version. `newId` is optional. Slug fields get a unique value (`hello-world-copy`, `hello-world-copy-2`). Singletons cannot be duplicated (`422 cannot_duplicate_singleton`).

## Publishing rules

A draft can be saved in any state, but publishing checks it:

1. **Validation must pass with zero errors.** Required fields, lengths, formats and custom rules: everything in the schema. Warnings never block. A failing publish returns `422 validation_failed` with the exact paths ([codes](../reference/validation-codes.md)).
2. **References must point at published documents.** In drafts, a missing reference target is a warning. When publishing, it is an error (`reference_missing`). Weak references are exempt.
3. **Unpublishing and deleting keep references intact.** If published documents strongly reference a document, unpublishing or deleting it fails with `409 reference_integrity` and lists the referrers. Remove the references, unpublish the referrers in the same request, or pass `force` on `delete`.
4. **Translations keep their source.** Deleting the source of a document-level translation group fails with `409 translation_integrity`.

For example, deleting `hello-world` in the demo project, which the published `field-showcase` references, answers `409`:

```json
{ "error": {
  "code": "reference_integrity",
  "message": "hello-world is referenced by published document(s): field-showcase",
  "details": { "referencedBy": ["field-showcase"] },
  "hint": "Remove the references first, unpublish the referencing documents in the same request, or pass force"
} }
```

## Publishing dates

A document type can name two of its own fields as the dates a reader sees ("Published on", "Updated on"). Set them in [`options.dates`](../reference/schema/types.md#type-options):

```ts
defineType({
  name: 'post', type: 'document',
  options: { dates: { published: 'publishedAt', updated: 'updatedAt' } },
  fields: [
    defineField({ name: 'title', type: 'string' }),
    defineField({ name: 'publishedAt', type: 'datetime', validation: { required: true } }),
    defineField({ name: 'updatedAt', type: 'datetime' }),
  ],
})
```

Do not use `_createdAt` and `_updatedAt` for this. They are system timestamps. The server sets them on every write, they are read-only, and history, sync and caching rely on them.

What happens to each field:

- **`published`** (`publishedAt`): on publish, it is set to the publish time when it is empty. It is never overwritten. By hand, set a past date to **back-date** a post, or a future date to **schedule** it (below).
- **`updated`** (`updatedAt`): on publish, it is set to the publish time on every publish, unless the publish is a **minor change**. It is editable, and a minor change keeps whatever it holds.

### A planned date

`options.dates.planned` names a third field: when a draft is planned or due. Publishing never touches it.

```ts
options: { dates: { published: 'publishedAt', updated: 'updatedAt', planned: 'plannedFor' } }
```

The [publishing calendar](calendar.md#the-planned-date-of-a-draft) shows drafts on their planned day and lets you move them. Without a planned field, a draft that was never published counts by its published date.

### Minor changes

A typo fix should not move "Updated on". To keep the updated date:

- In the Studio, tick **Minor change (keep the updated date)** in the publish menu.
- Over the API, publish with `minorChange: true` on `sanity.action.document.publish` or the MCP `publish` tool.

### Required published dates

The published date may be `required`. Drafts can leave it empty, because the publish fills it before the published document is validated.

### A future published date

In the Studio, a future published date turns the Publish button into **Schedule**. It creates a [document schedule](releases.md#scheduling-one-document) for that time, and the document goes live then, with that date.

The API is explicit instead. A `publish` action publishes **now** and keeps the future date. The response carries a warning so you notice:

```json
{ "transactionId": "…", "results": [ … ], "validation": [ … ],
  "warnings": [{
    "id": "hello-world",
    "code": "published_date_in_future",
    "message": "hello-world is published now, but its published date (2026-12-10T09:00:00.000Z) is in the future",
    "hint": "To publish it at that time, schedule it instead: …"
  }] }
```

To publish at that time over the API:

1. Set the date on the draft.
2. Schedule the publish, with the MCP tool `schedule_document` or this request:

   ```http
   POST /p/:projectId/v1/schedules/:dataset
   { "documentId": "hello-world", "at": "2026-12-10T09:00:00Z" }
   ```

### Other rules

- **Every publish path** maintains the dates: the Studio, the actions API, MCP, scheduled publishes and release publishes. A `mutate` that writes a published id directly stores what it sends.
- **Turning scheduling off.** `options.schedule: false` on a type hides scheduling for it in the Studio. Single-document schedules are refused with `422 scheduling_disabled`.
- **Imports keep creation dates.** Project admins can bring the original `_createdAt` of new documents:
  - The [document import](../self-hosting/backups-and-migration.md#move-documents-to-another-project) keeps it automatically for admins.
  - Scripts such as a [WordPress migration](migrating/wordpress.md#dates) send `keepCreatedAt=true` on the mutate route, or `keepCreatedAt: true` on the MCP `mutate` tool:

    ```http
    POST /p/:projectId/v1/data/mutate/:dataset?keepCreatedAt=true
    ```

  For others the flag is ignored silently. Existing documents always keep their `_createdAt`. A [dataset import](../self-hosting/backups-and-migration.md) restores documents as they were, system fields included.

### In the Studio

**Document info** shows all of this. Open it with the ⓘ button next to the save state in the editor footer. It lists Created, Last edited, First published (from the history, while it is kept) and the type's published and updated dates.

Document lists can filter and sort by these dates ([Studio: Content](studio/lists-and-views.md#content)).

## Corrections and updates

A corrections log tells readers when a published story changed: a fact fixed, news added, a sentence made clearer. Turn it on for a type with [`options.corrections`](../reference/schema/types.md#corrections):

```ts
defineType({
  name: 'post', type: 'document',
  options: { corrections: true },
  fields: [defineField({ name: 'title', type: 'string' })],
})
```

The type gets a built-in field, `corrections`: a list of notes, newest first. Each note has:

- **`date`**: when it changed (a date and time).
- **`kind`**: `correction` (a factual error was fixed), `update` (new information was added) or `clarification` (the wording was made clearer).
- **`text`**: what changed, for readers, at most 500 characters.

The log is ordinary content. It is stored on the document, kept in the history, published with it and readable in GROQ:

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  "corrections": corrections[]{ date, kind, text } | order(date desc)
}
```

To name the field yourself, use `options: { corrections: { field: 'changes' } }`. Form types cannot have a log.

### Languages

- **One document per language** (`i18n: 'document'`): each translation keeps its own log, in its own language. A new translation starts with none. Translation sync and translation jobs leave the field alone.
- **One value per language in one document** (field-level `localized` fields): the log is one list for every language, like the featured image and the publishing dates. Write the notes in the site's main language.

### In the Studio

When you publish a document that is already published, the Studio asks **What changed?**:

1. Pick the kind. It starts at **Update**.
2. Write the note.
3. Choose **Publish with note**. The note gets the time of the publish, and the note and the publish are one write.

Choose **Minor change, no note** for a typo fix: nothing is added, and the publish counts as a [minor change](#minor-changes) (the updated date stays). **Cancel** publishes nothing.

The Studio does not ask:

- on the first publish of a document;
- when **Minor change (keep the updated date)** is ticked in the publish menu;
- when the draft already adds a note by hand;
- for a scheduled publish, a release or a bulk publish, which have no person to ask at that moment. The Schedule and bulk Publish dialogs offer the note instead (below).

### A note with a schedule or a bulk publish

Nobody is asked when a scheduled publish runs, so the note goes in beforehand. Both dialogs have an optional, collapsed block, **What changed? Optional note for readers**, with the kind and the text. Leave it closed for no note.

- **Schedule** (the editor's **Schedule…**): offered when the document is already published and its type keeps a log. The note goes to the draft's log at once and the schedule is made, in one request. The note is dated **the scheduled time**, when readers first see it. Moving the schedule later does not move the note; edit its date in **Corrections and updates**.
- **Bulk publish** (the selection bar of a document list): one note for the selected documents that are already published and whose type keeps a log. The dialog says how many get it. First publishes and types without a log get none. Each note is added in the same write as its document's publish and dated at the publish.

A refused schedule or publish adds no note: a locked type, an [embargo](#embargoes) whose time is ahead, a validation error. A release adds none: put the note in each version's draft before you add it to the release.

The log also shows in the editor as **Corrections and updates**: a list with the date, the kind and the text of each note. People who may edit the document add, edit and remove notes there. The change is part of the draft until you publish.

To turn the log on in the Studio, open **Schema › *type* › Settings › Publishing** and switch on **Corrections and updates for readers**.

### Over the API and MCP

The prompt helps editors. It does not enforce anything: a publish over the API, MCP or a release goes through without a note.

To add a note, use the action `separe.action.document.correction`. Put a publish after it to publish both in one transaction:

```http
POST /p/:projectId/v1/data/actions/:dataset
{ "actions": [
  { "actionType": "separe.action.document.correction", "publishedId": "hello-world",
    "kind": "update", "text": "Added the speakers of the afternoon session." },
  { "actionType": "sanity.action.document.publish", "publishedId": "hello-world" }
] }
```

Agents use the MCP tool `add_correction`:

```json
{ "id": "hello-world", "kind": "correction", "publish": true,
  "text": "An earlier version gave the wrong launch date. It is 3 March." }
```

A schedule takes the same note as `correction`. It goes to the draft now, dated `at`:

```http
POST /p/:projectId/v1/schedules/:dataset
{ "documentId": "hello-world", "action": "publish", "at": "2026-12-10T08:00:00Z",
  "correction": { "kind": "update", "text": "Added the speakers of the afternoon session." } }
```

A bulk publish takes it in `params`; each already published document of a type with a log gets it with its publish:

```http
POST /p/:projectId/v1/data/bulk/:dataset
{ "ids": ["hello-world", "type-for-long-articles"], "action": "publish", "dryRun": true,
  "params": { "correction": { "kind": "correction", "text": "An earlier version gave the wrong date." } } }
```

The dry run marks each document that can take a note `correctionLog: true`, and each that would get it `correction: true`. Agents pass the same `correction` to `schedule_document` and in the `params` of `run_bulk_action`.

A type without the option answers `422 corrections_not_enabled`; the hint names the schema option. Details: [Mutations and actions](../reference/mutations-and-actions.md#separe-actions), [MCP: content tools](../reference/mcp-tools/content.md#contentwrite).

### On the website

- **Structured data:** the [SEO plugin](seo/structured-data.md#corrections-in-the-article)'s Article lists each `correction` note as a schema.org `CorrectionComment`. A type without an updated date of its own (`options.dates.updated`) gets `dateModified` from the latest correction or update.
- **Markdown and `llms-full.txt`:** the [GEO plugin](geo.md#markdown-pages) ends the page with a *Corrections and updates* section.
- **The Next.js example** lists the notes under each post, in the post's language ("Correction, 2 November 2026: …").

## Embargoes

An embargo holds a document back until a set time, such as a press release that journalists get in advance. Before that time nobody can publish it, by any path.

Name a datetime field of the type in `options.embargo` ([type options](../reference/schema/types.md#type-options)):

```ts
defineType({
  name: 'pressRelease', type: 'document',
  options: { embargo: 'embargoUntil' },
  fields: [
    defineField({ name: 'title', type: 'string' }),
    defineField({ name: 'embargoUntil', type: 'datetime', title: 'Embargo until' }),
  ],
})
```

In the Studio: **Schema › the type › Settings › Publishing › Embargo: cannot be published before**.

### The rule

- A draft whose embargo field holds a time **in the future** cannot be published before that time.
- An empty embargo field means no embargo.
- The value is read from the version being published (the draft), at the moment of the publish.
- A publish **scheduled at or after** the embargo time passes: at its time the embargo is over.

A refused publish answers `409 embargoed`. Nothing is published:

```json
{ "error": {
  "code": "embargoed",
  "message": "separe-studio-launch is embargoed until 2026-12-10T08:00:00.000Z and cannot be published before then",
  "details": { "type": "pressRelease", "id": "separe-studio-launch",
               "field": "embargoUntil", "until": "2026-12-10T08:00:00.000Z" },
  "hint": "Nothing was published. Schedule the publish at or after 2026-12-10T08:00:00.000Z: …"
} }
```

To publish it at that time, schedule it:

```http
POST /p/:projectId/v1/schedules/:dataset
{ "documentId": "separe-studio-launch", "action": "publish", "at": "2026-12-10T08:00:00Z" }
```

Agents use the MCP tool `schedule_document` with the same fields.

### Every publish path

The same check runs wherever a document becomes published. Dry runs report it too.

- **Actions and mutations:** the publish action (`sanity.action.document.publish`, the in-process `publish`), and `create`, `createOrReplace` or `patch` on a published id.
- **MCP and agents:** `publish`, `mutate`, `upsert_documents` with `publish: true`, and AI agents. For a type with `ai.requireHumanReview` both rules apply: the embargo first, then the [review](ai-disclosure.md).
- **Bulk actions:** a bulk publish skips embargoed documents with the code `embargoed` and publishes the others.
- **Duplicate, history restore, translations:** they make drafts, which is fine. Publishing the draft is refused while the embargo holds, as is accepting a translation in [translation review](localization.md#translation-workflow).
- **Document schedules:** a publish schedule for a time before the embargo is refused with `409 embargoed`; at or after it is accepted. Moving a schedule earlier than the embargo is refused too.
- **Releases:** publishing a release now is refused when one of its documents is embargoed; the error names all of them (`details.documents`). Scheduling a release before an embargo is refused up front.
- **[Automations](../reference/automations.md):** a `content.publish` step (or a step with `publish: true`) fails with the code `embargoed`.
- **Imports and promotions:** an [import](../self-hosting/backups-and-migration.md) leaves an embargoed published document out, with the reason `embargoed` for that document, and imports the rest. A [promotion](datasets.md) that would publish an embargoed version is refused.
- **Trash:** a published version under embargo comes back from the Trash as a draft only (`as: "draft"`).

A schedule or a release is checked again when it runs. If someone moved the embargo later in the meantime, the run fails visibly: the schedule turns **failed**, a scheduled release goes back to **active** with the error, and the usual `schedule.failed` and `release.failed` webhooks, Tasks entries and emails carry the code `embargoed`.

### What it does not affect

- Saving and editing drafts, and previews of drafts.
- Unpublishing and deleting.
- Reads and delivery: an embargoed draft was never public.
- A [snapshot restore](../self-hosting/backups-and-migration.md) brings published versions back as they were.

### A document that is already published

It stays published. The embargo holds back new publishes:

- Publishing a draft whose embargo is in the future is refused, even when an older version is live.
- Moving the published version's embargo into the future (a `patch` of the published id) is refused too. The live version stays as it is.
- To hold a live document back until a time, unpublish it, then schedule the publish.

A write that keeps the published version's embargo as it is passes, for example a document that was published before its type had the option.

### Who can lift it

Whoever may edit the document changes the embargo field, or empties it. There is no bypass flag and no admin override: an admin edits the date like anyone else.

### In the Studio

- **The editor:** while the embargo is ahead, a notice above the publish controls says *Embargoed until …* and **Publish** is disabled with that reason. **Schedule for the embargo time** opens the schedule dialog at that time. When a publish is already scheduled at or after it, the notice says when.
- **Document lists:** the row of an embargoed draft has an **Embargoed** badge.
- **The calendar:** an **Embargo** entry marks the embargo time of each embargoed draft ([Publishing calendar](calendar.md)).

### Find embargoed documents

Query the drafts perspective:

```groq
*[_type == "pressRelease" && embargoUntil > now()]{ _id, title, embargoUntil }
```

`get_schema` marks the type's embargo field for agents.

## Publishing several documents together

All actions in one request are a single transaction. Validation and integrity checks look at the state after **all** of them. So you can publish a post together with the new author it references:

```json
{ "actions": [
  { "actionType": "sanity.action.document.publish", "publishedId": "hello-world" },
  { "actionType": "sanity.action.document.publish", "publishedId": "ada-lovelace" }
] }
```

If any action fails, nothing is written. The MCP tool `publish` takes a list of ids for the same reason.

Use `dryRun: true` to check whether a publish would succeed without saving:

```json
{ "actions": [{ "actionType": "sanity.action.document.publish", "publishedId": "hello-world" }], "dryRun": true }
```

## Concurrent edits

Every write sets `_rev` to the transaction id. Guard against overwriting someone else's change:

- The `edit` action accepts `ifRevisionId`, and a mutation `patch` accepts `ifRevisionID`. A mismatch returns `409 revision_mismatch` with the current revision in `details.current`.
- A patch also accepts `ifMatch`, a guard per field. A field someone else changed returns `409 field_conflict`, and edits to other fields pass.
- `publish` accepts `ifDraftRevisionId`, to publish exactly the draft you reviewed.

The Studio autosaves 800 ms after you stop typing, with the per-field guard. Two people who edit different fields never conflict, and a field someone else changed meanwhile is merged with your edit.

## History and restore

Every transaction stores a snapshot of each document it touched. List the revisions of a document:

```bash
curl "$SEPARE/p/$PROJECT/v1/data/history/production/documents/hello-world" \
  -H "Authorization: Bearer $TOKEN"
```

The answer:

```json
{ "revisions": [
  { "rev": "fflKwC45cMBr0jnhqzDlZr", "transactionId": "fflKwC45cMBr0jnhqzDlZr",
    "author": "tok_…", "kind": "publish", "createdAt": "…",
    "deleted": false, "version": "published",
    "agent": { "kind": "token", "tokenId": "tok_…", "label": "Deploy bot", "via": "api" } },
  { "rev": "J5FAy5dWUYpgeAhCbG8y8x", "transactionId": "J5FAy5dWUYpgeAhCbG8y8x",
    "author": "usr_…", "kind": "publish", "createdAt": "…",
    "deleted": true, "version": "draft", "agent": null },
  …
] }
```

`version` says which version a row is about. A publish writes two rows with one `rev`: the published version (`"version": "published"`) and the draft it removed (`"version": "draft"`, `"deleted": true`).

To restore a revision:

1. Add `?revision=<rev>` to the same URL to get the full snapshot.
2. Write it into the draft with the `separe.action.document.restore` action, or **Restore this version** in the Studio.
3. Publish the draft.

How history works:

- The list covers the draft and the published document, newest first.
- Draft edits by the same author within 60 seconds are merged into one revision, so autosave does not flood history. Longer editing sessions are [grouped](#grouped-history) when you read the history.
- Writes made with tokens or by AI actions carry an `agent` object, shown in the Studio's history. It is `null` for people in the Studio.

In the Studio, **History** in the editor's toolbar opens a full-width view of the editor:

- the timeline of revisions on the left, with who made each one and when;
- the selected revision next to the current version, field by field, with **Restore this version**; rich text shows block by block with the words that changed, and each changed field and block has its own **Restore** ([Restore one field or one block](#restore-one-field-or-one-block));
- an **Activity** tab with the document's events from the [activity log](activity.md).

The view is in the editor's address, so a reload keeps the selected revision:

```text
?history=revisions     the timeline
?history=<rev>         that revision next to the current version
?history=activity      the Activity tab
```

### Compare two versions

Ask for the differences between a revision and the current version:

```bash
curl "$SEPARE/p/$PROJECT/v1/data/history/production/documents/hello-world/diff?from=J5FAy5dWUYpgeAhCbG8y8x" \
  -H "Authorization: Bearer $TOKEN"
```

- `from`: the older revision (required).
- `to`: another revision. The default is the current version, the draft over the published one.
- `changed=1`: list only the fields that differ.

The answer has one entry per field, and the same diff as text:

```json
{
  "id": "hello-world",
  "from": { "rev": "J5FAy5dWUYpgeAhCbG8y8x", "type": "post", "updatedAt": "…" },
  "to": { "rev": "fflKwC45cMBr0jnhqzDlZr", "current": true, "type": "post", "updatedAt": "…" },
  "changed": 2,
  "fields": [
    { "field": "title", "changed": true, "kind": "value",
      "before": "Hello world", "after": "Hello, world" },
    { "field": "body", "changed": true, "kind": "portableText",
      "diff": { "added": 1, "removed": 0, "changed": 1, "moved": 0, "unchanged": 4, "blocks": [ … ] } }
  ],
  "text": "## title\n- \"Hello world\"\n+ \"Hello, world\"\n\n## body\nblocks: 1 added, 1 changed\n…"
}
```

Rich text (Portable Text) is compared block by block:

- Blocks are matched by `_key`, so an inserted paragraph is one added block and the blocks after it stay unchanged.
- Each block has a `status`: `added`, `removed`, `changed`, `moved` or `unchanged`, and a `label` such as `paragraph`, `heading 2`, `bullet item` or `image`.
- Changed text has `words`: `{ op, text }` items, where `op` is `=` (the same), `-` (only in `from`) or `+` (only in `to`).
- Mentions are words of their own, written `⟦@doc:<id>⟧` or `⟦@user:<id>⟧`.
- `style`: a paragraph that became a heading, or a list item that changed level.
- `marks`: formatting that changed on the same text, such as `{ "text": "bold", "added": ["strong"], "removed": [] }`.
- `links`: links and other annotations added or removed, such as `link https://…` or `link doc:<id>`.
- Object blocks (images, code, tables, linked views) list the keys that changed in `fields`. Code also has `words`.
- One comparison has a budget. Past it, further changed blocks have `truncated: true` and no `words` (the text form says "too large to compare word by word"), and the field's diff has `truncated: true`.

The text form, for agents and logs, uses one line per changed block:

```text
~ paragraph [a1]: The [-old-]{+new+} text
+ heading 2 [k9]: Next steps
- image [img3]
↕ paragraph [p4]: moved
~ paragraph [p5]: marks "bold" +strong · +link https://separe.dev
```

The route needs `content:read`. A revision you may not read answers `404`, as for `?revision=`. Agents use `get_revision_diff`.

### Restore one field or one block

The restore action takes the whole revision by default. Two options take part of it into the current draft. The rest of the draft stays as it is:

- **`fields`**: these top-level fields take the revision's value. A field the revision did not have is removed.
- **`block`**: `{ field, key }`, one block of a rich-text field, by its `_key`. It replaces the block where it is. When the draft no longer has the block, it goes back after the block that came before it in the revision.

Restore one field:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "actions": [{ "actionType": "separe.action.document.restore",
        "publishedId": "hello-world", "revision": "J5FAy5dWUYpgeAhCbG8y8x",
        "fields": ["title"] }] }'
```

The action for one block:

```json
{ "actionType": "separe.action.document.restore",
  "publishedId": "hello-world", "revision": "J5FAy5dWUYpgeAhCbG8y8x",
  "block": { "field": "body", "key": "a1" } }
```

- It needs `content:write`, and it goes through the write pipeline: validation, history (a `restore` revision), webhooks.
- Without a draft, the draft is made from the published version first.

Errors:

- `404 block_missing`: the revision has no such block.
- `409 restore_conflict`: the document is of another type now.
- `404 not_found`: the document was deleted. Restore the whole revision, or use the Trash.
- `400 bad_request`: both `fields` and `block`, or a system field such as `_id` in `fields`.

Other ways:

- In the Studio: **Restore field** on a changed field, and **Restore block** on a changed or removed block.
- Agents use `restore_revision`.

### Grouped history

Add `?group=1` to get the revisions in groups:

```bash
curl "$SEPARE/p/$PROJECT/v1/data/history/production/documents/hello-world?group=1" \
  -H "Authorization: Bearer $TOKEN"
```

```json
{ "revisions": [ … ], "groupWindowMinutes": 10,
  "groups": [
    { "rev": "tx_9…", "kind": "edit", "author": "usr_1…", "agent": null, "count": 14,
      "from": "2026-11-06T09:12:03Z", "to": "2026-11-06T09:40:51Z", "revisions": [ … ] },
    { "rev": "tx_4…", "kind": "publish", "author": "usr_1…", "agent": null, "count": 1, … }
  ] }
```

- Consecutive `edit` revisions form one group when they have the same author and the same agent tag, and each is less than `settings.history.groupWindowMinutes` (default 10) after the previous one.
- Every other kind (publish, unpublish, restore, delete) is a group of its own.
- `?groupWindow=<minutes>` overrides the window for one request. `0` turns grouping off.

The Studio's History view shows each group as one entry ("14 edits") that expands to the individual revisions. Agents use the MCP tool `get_history` with `group: true`.

### Revision retention

Revisions are not kept forever. Run the clean-up on demand, with a dry run first:

```bash
# What would be deleted (per dataset and document); nothing is changed
curl -X POST "$SEPARE/v1/projects/$PROJECT/history/prune" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "dryRun": true }'

# Delete
curl -X POST "$SEPARE/v1/projects/$PROJECT/history/prune" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' -d '{}'
```

From a terminal, call the same routes with [`separe api`](../reference/cli/content.md#common-calls):

```bash
npx separe api GET retention                                      # the settings and the last run (history)
npx separe api POST history/prune --data '{"dryRun": true}'      # what would be deleted
npx separe api POST history/prune                                 # delete
```

Other ways to run it:

- **Agents**: the MCP tool `prune_revisions` (`dataset`, `days?`, `keepLast?`). Call it with `dryRun: true` first; the real call needs `confirm: true`.
- **Studio**: **Settings › Data retention › Revision history › Clean up now…**.

A daily job also runs it. It deletes a revision only when **both** are true:

- it is older than `settings.history.days` (default 90), and
- it is not among the newest `settings.history.keepLast` (default 50) revisions of its document. Draft and published revisions are counted together.

It never deletes:

- the revisions the draft and the published document currently point at, so restoring them always works;
- revisions pinned by releases and scheduled publishes.

More about the job:

- Snapshots and backups store whole documents, not revision references, so they keep working after a clean-up.
- Running it again deletes nothing new.
- Turn the daily job off in **Settings › Data retention** (the Revision history switch), or with `"history": null` on the retention route below.
- Each run that deletes something writes a `history.pruned` entry to the audit log.
- The same job empties [Trash](drafts-and-publishing/trash.md) items older than `settings.history.days` (`trashExpired` in the report).

Change the days and the newest revisions that always stay on **Settings › Data retention**, or with the retention route (MCP: `update_settings` with `section: "retention"`):

```http
PATCH /v1/projects/:projectId/retention
{ "history": 365, "historyKeepLast": 20 }
```

- `"history": null` keeps every revision and turns the daily job off.
- This route is the only way to change them. `PATCH /v1/projects/:projectId` still sets `groupWindowMinutes`, how the History panel groups edits.
- More in [HTTP API: Data retention](../reference/http-api/documents.md#data-retention).

## Trash

Deleted documents go to the Trash, where you restore them or delete them for good. It has its own page:

- [Trash](drafts-and-publishing/trash.md): restoring a deleted document, the item page, conflicts, pages with their child pages, deleting permanently, how long items are kept, what goes to the Trash, comments, notes and discussions, permissions.

## Who may do what

- **`content:write`:** `create`, `edit`, `discard`, `restore`, `translate`, `duplicate`.
- **`content:publish`:** `publish`, `unpublish`, `delete`. It also covers the draft writes these actions make.

The roles:

- `editor` has both.
- `contributor` has `content:write` only: drafts, never publish.
- `viewer` has neither.
- API tokens get exactly the permissions they were created with.

See [Permissions](../reference/permissions.md).

## What the website sees

- **An anonymous request to a public dataset** sees published documents only (the `published` perspective).
- **A token with `content:read` and `perspective=drafts`** sees drafts laid over published documents: the preview view.
- **A token with `content:read` and `perspective=raw`** sees both versions with their real ids.

Publishing bumps the dataset's content version, which changes the ETag of cached queries. It also fires `published` webhooks. Draft writes never fire webhooks and never change what anonymous readers get.

See [Next.js](frameworks/nextjs.md#cache-tags-and-revalidation) for wiring this to revalidation and draft mode.

## Agents propose, people publish

The default agent token has the `contributor` role: `content:read`, `content:write` and `assets:write`. An agent can create and edit drafts, upload images and validate its work. Publishing needs a person, or a token you deliberately gave `content:publish`.

An agent's write that adds a field the schema does not have is refused with `422 field_not_in_schema` ([Fields the schema does not have](../reference/validation-codes.md#fields-the-schema-does-not-have)).

The Studio's **Tasks** screen (Agent drafts) lists drafts proposed by agents, with approve (publish) and reject (discard). See [AI agents](ai-agents.md#tasks).
