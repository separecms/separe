---
updated: 2026-12-22
---

# Mutations and actions

Separe has two write APIs. This page is the reference for both: every action, mutation, patch operation, option and error.

- **Actions** are the draft lifecycle (create, edit, publish, …) and releases, with Sanity's action names. The Studio, the MCP tools and most integrations use them.
- **Mutations** are low-level operations on exact document ids.

Use actions unless you need to write an exact id, as in an import or a migration.

Both run through the same pipeline: load, apply in memory, normalize, validate, check reference integrity, commit atomically.

The examples use the demo project (`npm run demo`) and the `testimonial` type from the [HTTP API reference](http-api/schema-and-structure.md#schema).

**On this page**

- [Actions](#actions)
  - [Document actions](#document-actions), [Version actions](#version-actions), [Release actions](#release-actions), [Separe actions](#separe-actions)
  - [Transactions](#transactions), [Dry runs](#dry-runs)
- [Mutations](#mutations)
- [Patch operations](#patch-operations)
- [Paths](#paths)
- [Options](#options)
- [Response](#response)
- [Input normalization](#input-normalization)
- [Errors](#errors)

## Actions

Send a list of actions to the actions endpoint:

```http
POST /p/:projectId/v1/data/actions/:dataset
Content-Type: application/json
Authorization: Bearer tsk_...

{ "actions": [ ... ], "dryRun": false, "strict": false, "returnDocuments": false }
```

This example creates a category, edits a post and publishes both in one transaction:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "actions": [
      { "actionType": "sanity.action.document.create", "publishedId": "events",
        "attributes": { "_type": "category", "title": { "en": "Events" } } },
      { "actionType": "sanity.action.document.edit", "publishedId": "hello-world",
        "patch": { "set": { "title": "Hello, world" }, "insert": { "after": "tags[-1]", "items": ["news"] } } },
      { "actionType": "sanity.action.document.publish", "publishedId": "events" },
      { "actionType": "sanity.action.document.publish", "publishedId": "hello-world" }
    ]
  }'
```

The Actions API takes Sanity's action names and shapes. Every action has an `actionType`. The MCP tool `run_document_actions` takes the same list.

Document ids follow Sanity's rules:

- `publishedId` is the base id (`hello-world`).
- `draftId` is `drafts.<id>`.
- A release version id is `versions.<releaseId>.<id>`.

> [!NOTE]
> Draft writes through actions are **lenient** by default: an invalid draft is saved and the problems come back in `validation`. This is what lets the Studio autosave partial work. Send `"strict": true` to reject invalid drafts with `422`. MCP write tools are strict by default. Publishing always validates.

### Document actions

Each document action needs `publishedId`, or a `draftId` it can derive the published id from. A `publishedId` with a `drafts.` or `versions.` prefix is rejected (`400 bad_request`).

**`sanity.action.document.create`** creates the draft `drafts.<publishedId>`. Permission: `content:write`.

- Fields: `attributes` (`_type` required; `_id` optional), `publishedId?`, `ifExists?` (`fail` default \| `ignore`), `site?`.
- Without `publishedId`, the id comes from `attributes._id` (a `drafts.` prefix is dropped), else a UUID. Singletons always use the type name.
- Applies `initialValue`s and generates empty slugs from their `source`.
- An existing draft or published document fails with `409 document_exists`. With `ifExists: "ignore"` it is left alone.
- `attributes._id` = `versions.<release>.<id>` creates that version in the release instead.
- `site` (Separe) picks the site of a per-site singleton, whose id is `<type>--<site>`. See [Multisite](../guides/multisite.md).

**`sanity.action.document.edit`** applies a patch to the draft. Permission: `content:write`.

- Fields: `publishedId`, `draftId?`, `versionId?`, `patch`, `ifRevisionId?`.
- When there is no draft, it first copies the published document to the draft. Then it applies `patch` ([patch operations](#patch-operations)).
- It changes this one draft. An `id`, `query` or `params` inside `patch` is ignored; to patch by a query, use the `patch` mutation.
- An empty patch (`{}`, or operations without content such as `{ "set": {} }` or `{ "unset": [] }`) writes nothing: no draft is made, and there is no revision, no `_rev` or `_updatedAt` change, no webhook and no activity. The result names the document with `operation: "none"`.
- `ifRevisionId` guards against a concurrent edit: `409 revision_mismatch` unless it is the draft's `_rev` (without a draft: the published document's). `ifRevisionID` inside `patch` does the same.
- `ifMatch` inside `patch` guards single fields instead: an edit of another field never conflicts ([`ifMatch`](#ifmatch)). The Studio saves this way.
- With `versionId` (`versions.<release>.<id>`) it patches that release version instead. `ifRevisionId` then guards the version's revision.

**`sanity.action.document.publish`** publishes the draft. Permission: `content:publish`.

- Fields: `publishedId`, `draftId?`, `ifDraftRevisionId?`, `ifPublishedRevisionId?`, `minorChange?` (Separe).
- Validates the draft for publishing, copies it to the published id (keeping `_createdAt`) and deletes the draft.
- A no-op when there is no draft but a published version.
- The two revision guards fail with `409 revision_mismatch` when the draft or the published document changed.
- For types with [`options.dates`](schema/types.md#type-options), it fills an empty published date and sets the updated date. `minorChange: true` keeps the updated date.
- A published date in the future still publishes now and adds a `published_date_in_future` warning ([Response](#response)).
- A draft whose [embargo](../guides/drafts-and-publishing.md#embargoes) time (`options.embargo`) is still ahead is refused with `409 embargoed`, dry runs too. So is a mutation that writes such a version to a published id.

**`sanity.action.document.unpublish`** deletes the published document. Permission: `content:publish`.

- Fields: `publishedId`, `draftId?`.
- When there is no draft, the published content is copied to the draft first, so nothing is lost.

**`sanity.action.document.discard`** deletes the draft. Permission: `content:write`.

- Fields: `draftId`.

**`sanity.action.document.delete`** deletes the published document and its draft. Permission: `content:publish`; a person with `content:write` may delete [their own draft that was never published](permissions.md#your-own-draft).

- Fields: `publishedId`, `force?` (Separe).
- Published documents that strongly reference it block the delete (`409 reference_integrity`), unless `force: true`.

### Version actions

Versions are the documents of a [content release](../guides/releases.md). All version actions need `content:write`.

**`sanity.action.document.version.create`** puts a version of the document into the release named in `versionId` (`versions.<release>.<id>`).

- Fields: `publishedId`, `versionId`, `baseId?`, `document?`.
- With `document`, that is its content.
- Without it, the version starts from the draft. When `baseId` is the published id, it starts from the published document.

**`sanity.action.document.version.discard`** removes the version from its release.

- Fields: `versionId`.
- A draft id (`drafts.<id>`) discards the draft.

**`sanity.action.document.version.replace`** replaces the content of the release version.

- Fields: `document`, whose `_id` is the version id (`versions.<release>.<id>`).
- To change a draft, use `sanity.action.document.edit`.

**`sanity.action.document.version.unpublish`** marks the document in the release to be unpublished when the release publishes.

- Fields: `publishedId`, `versionId`.

A `version.create` followed by an `edit` of the same version in one request becomes one version write.

Consecutive version actions on one release are one transaction of up to 500 versions: all are written or none. The Studio's **Add documents** on a release's page sends one `version.create` per picked document in one request, and MCP `add_to_release` writes the same way.

A release with two documents, published later:

```json
{ "actions": [
  { "actionType": "sanity.action.release.create", "releaseId": "spring",
    "metadata": { "title": "Spring campaign", "releaseType": "scheduled",
      "intendedPublishAt": "2027-03-01T09:00:00Z" } },
  { "actionType": "sanity.action.document.version.create",
    "publishedId": "home", "versionId": "versions.spring.home" },
  { "actionType": "sanity.action.document.edit",
    "publishedId": "home", "versionId": "versions.spring.home",
    "patch": { "set": { "title": "Spring is here" } } },
  { "actionType": "sanity.action.document.version.create",
    "publishedId": "spring-sale", "versionId": "versions.spring.spring-sale",
    "document": { "_type": "post", "title": "Spring sale" } },
  { "actionType": "sanity.action.release.schedule", "releaseId": "spring",
    "publishAt": "2027-03-01T09:00:00Z" }
] }
```

### Release actions

**`sanity.action.release.create`** creates a release. Permission: `content:write`.

- Fields: `releaseId?`, `metadata: { title, description?, releaseType?, intendedPublishAt? }`.
- `releaseType` is `asap` (default), `scheduled` or `undecided`. `intendedPublishAt` is the planned time.
- Without `releaseId`, an id is generated.
- Separe also takes `metadata.timezone`, an IANA name kept for display.

**`sanity.action.release.edit`** changes the metadata. Permission: `content:write`.

- Fields: `releaseId`, `patch: { set: { metadata: { … } } }`.
- `set` may also use `"metadata.title"` style keys.
- `metadata.summary`: the release's [summary](../guides/releases.md#release-summary). Text, `{ text, draftedAt?, model?, unreadable? }` (a draft from `POST …/summary/draft`), or `null` to remove it. At most 8,000 characters (`422 summary_too_long`).
- A scheduled release only takes `title`, `description` and `summary` (`409 release_locked`).

**`sanity.action.release.publish`** publishes every version in one transaction. Permission: `content:publish`.

- Fields: `releaseId`.
- `422 validation_failed`, `409 reference_integrity` and `409 path_conflict` write nothing.

**`sanity.action.release.schedule`** validates the release (`422 release_invalid`), locks it and publishes it at `publishAt`. Permission: `content:publish`.

- Fields: `releaseId`, `publishAt`, `timezone?` (Separe).
- A time in the past fails with `422 publish_at_in_past`.

**`sanity.action.release.unschedule`** sets the release back to `active`. Permission: `content:publish`. Fields: `releaseId`.

**`sanity.action.release.archive`** archives an active or published release. Permission: `content:publish`. Fields: `releaseId`.

**`sanity.action.release.unarchive`** sets the release back to `active` (or `published`). Permission: `content:publish`. Fields: `releaseId`.

**`sanity.action.release.delete`** deletes an archived release, or an active one without documents. Otherwise it fails with `409 release_state`. Permission: `content:publish`. Fields: `releaseId`.

### Separe actions

**`separe.action.document.duplicate`** copies the document into a new draft. Permission: `content:write`.

- Fields: `publishedId`, `newId?`, `attributes?`.
- It copies the draft if there is one, else the published version. Without `newId`, the new id is a UUID.
- Slug fields get a unique value: `hello-world` → `hello-world-copy`, then `hello-world-copy-2`. Localized slugs get one per locale.
- `_sites`, `_lang` and `_visibility` are kept. The translation link (`_translationOf`) is not.
- A copy of a [template](../guides/notion-style-pages/templates.md#templates) is a template: `_template` and `_templateDescription` are kept too.
- `attributes` replace copied fields.
- Singletons fail with `422 cannot_duplicate_singleton`.

**`separe.action.document.restore`** writes the snapshot of `revision` into the draft. Publish afterwards to make it live. Permission: `content:write`.

- Fields: `publishedId`, `revision`, `fields?`, `block?`.
- `fields`: only these top-level fields take the revision's value; the rest of the draft stays.
- `block`: `{ field, key }`, only that block of a rich-text field. See [Restore one field or one block](../guides/drafts-and-publishing.md#restore-one-field-or-one-block).

**`separe.action.document.translate`** creates a linked translation draft, for types with `"i18n": "document"`. Permission: `content:write`.

- Fields: `publishedId`, `lang`, `translationId?`, `attributes?`, `copyTranslatable?`.
- The draft gets `_lang` and `_translationOf`. Its id is `<publishedId>--<lang>` by default.
- It copies the fields that need no translation. See [Localization](../guides/localization.md#the-translate-action).

**`separe.action.document.visibility`** makes a document public or private, for types with `perDocumentVisibility`. Permission: `content:publish` and write access to the type.

- Fields: `publishedId`, `visibility` (`"public"`, `"private"`, or `null` for the type's default).
- It sets `_visibility` on the draft and the published version at once. Nothing is published, and the history records the change with the kind `visibility`.
- In a page tree, `null` means inherit from the parent pages, and pages below without their own setting follow the change ([Inheritance in page trees](../guides/access-control/private-content.md#inheritance-in-page-trees)).
- Files follow: private files become library files when their document becomes public, and library files only private documents use become private ([Files follow the document](../guides/access-control/private-content.md#files-follow-the-document)).
- Other types fail with `422 visibility_not_per_document`. Other values fail with `400 invalid_visibility`.
- The caller must read the document before and after the change. A private document is missing (`404 not_found`) for a token whose `types.read` does not name its type. Making a document private fails with `403 visibility_hides_document` for such a token, because it could not read it or make it public again. See [Tokens and private data](../guides/access-control/private-content.md#tokens-and-private-data).
- Agent policies count it as publishing. See [Private documents](../guides/access-control/private-content.md#private-documents).

The result adds two fields:

- `visibility`: one entry per named document.
  - `id`
  - `visibility`: what is set on it, or `null`
  - `effectiveVisibility`: `public` or `private`
  - `visibilitySource`: `explicit`, `inherited` or `type`
  - `inheritedFrom`: the parent page that decides, with `inherited`
- `visibilityChanges`: present when the write changed who may read documents. Any write can carry it, a page move included.
  - `toPrivate`, `toPublic`: how many documents changed, pages that inherit included
  - `ids`: the first 200 of them
  - `files`: `{ toPublic, toPrivate, stayPublic }`, what their files do

With `dryRun`, both say what would happen.

```json
{ "actions": [
  { "actionType": "separe.action.document.visibility",
    "publishedId": "internal-roadmap", "visibility": "private" }
] }
```

**`separe.action.document.correction`** adds a note for readers to the top of the document's [corrections log](../guides/drafts-and-publishing.md#corrections-and-updates), for types with `options.corrections`. Permission: `content:write`.

- Fields: `publishedId`, `kind?` (`correction`, the default, `update` or `clarification`), `text` (at most 500 characters), `date?` (an ISO date and time; now when left out).
- The note goes into the draft, made from the published version when there is none. Add a publish after it in the same request to publish the note with the document.
- Other types fail with `422 corrections_not_enabled`. A bad kind, text or date fails with `400 invalid_correction`.

```json
{ "actions": [
  { "actionType": "separe.action.document.correction", "publishedId": "hello-world",
    "kind": "correction",
    "text": "An earlier version gave the wrong launch date. It is 3 March." },
  { "actionType": "sanity.action.document.publish", "publishedId": "hello-world" }
] }
```

**`separe.action.release.revert`** reverts a published release. Permission: `content:publish`.

- Fields: `releaseId`, `publish?`, `title?`.
- It creates a new release whose versions restore each document as it was before. Documents the release created are unpublished.
- `publish: true` publishes it at once.
- The result lists `changedSince`: documents edited after the release.

#### Review AI-written content

**`separe.action.document.review`** records that a person reviewed the AI-written content of a document ([AI disclosure and human review](../guides/ai-disclosure.md)). Only a person signed in to the Studio may run it: agents and tokens get `403 human_required`.

- Fields: `publishedId`.
- It sets `_ai.reviewedAt` on the draft (`content:write`) and on the published version (only with `content:publish`), when they hold AI content no person reviewed. The content stays as it is; the history records a `review` revision.
- Versions without unreviewed AI content are left alone (`operation: "none"`).

```json
{ "actions": [{ "actionType": "separe.action.document.review", "publishedId": "post-1" }] }
```

#### Request a review before publishing

**`separe.action.document.requestReview`** asks for the review an approval rule wants before a document goes live ([Review before publishing](../guides/approvals.md#review-before-publishing)). Permission: `content:write`. Agents and tokens may ask.

- Fields: `publishedId`, `releaseId?` (the version in that release instead of the draft), `action?`, `note?` (at most 500 characters).
- `action` is `publish` (the default), `unpublish` or `delete`. The last two ask to take the published document down, when a rule [holds that](../guides/approvals.md#unpublishing-and-deleting). They are not for a release: leave `action` out with `releaseId`, and the review is of what the release does.
- The answer has `reviews`: `[{ id, review, created }]`. `created: false`: the same content waits or is approved already.
- `review` is the state, also in [`data/info`](http-api/documents.md): `required`, `state` (`none`, `open`, `approved`, `rejected`, `changed`), `need`, `approvers`, `rules`, `taskId`, `approvedBy`, `comment`.
- `review.takedown` has the state of `unpublish` and `delete`, when a rule holds them. `review.mayAsk: true`: no rule covers the draft, and the caller may ask anyway ([Asking without a rule](../guides/approvals.md#asking-without-a-rule)).
- Follow it as the task `publish:<id>`. Its `details.action` is `unpublish` or `delete` when the request is about that.

```json
{ "actions": [{ "actionType": "separe.action.document.requestReview", "publishedId": "project-rail-gauges", "note": "New figures from the client" }] }
```

**Publishing, unpublishing or deleting without the approval.** An administrator signed in to the Studio adds the reason to the body of `data/actions` or `data/mutate`, next to `actions` or `mutations`:

```json
{ "actions": [{ "actionType": "sanity.action.document.publish", "publishedId": "project-rail-gauges" }],
  "reviewException": { "reason": "The price was wrong and legal is away" } }
```

`reviewException` works the same in the bodies of a [document schedule](http-api/documents.md), a dataset [promotion](http-api/datasets.md) and a [taxonomy merge](http-api/schema-and-structure.md). It is not part of any MCP tool.

An unknown `actionType`, or a missing field, fails with `400 bad_request`. `details.index` names the action, and the `hint` lists the action types.

### Transactions

- **Document actions alone** form one transaction. They succeed or fail together, and later actions see the effect of earlier ones.
- **With version or release actions**, the steps run in order:
  - Consecutive document actions form one transaction.
  - Consecutive version actions on the same release form one transaction.
  - Each release action runs on its own.
  - When a step fails, the steps before it stay written. Errors from a version step name the failing action as `actions[<i>]`.

### Dry runs

`dryRun: true` runs everything, including validation and integrity checks, and saves nothing. Send it in the body or as `?dryRun=true`. The response includes `documents`.

It covers document actions, version actions and `sanity.action.release.publish`, which returns the publish report. Any other release action in a dry run fails with `400 dry_run_unsupported`.

## Mutations

Send a list of mutations to the mutate endpoint. All of them form one transaction.

```http
POST /p/:projectId/v1/data/mutate/:dataset?dryRun=&strict=&returnDocuments=
Content-Type: application/json

{ "mutations": [ ... ], "transactionId": "optional-idempotency-key" }
```

For example:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/mutate/production?returnDocuments=true" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "transactionId": "import-2026-11-06-01",
    "mutations": [
      { "createOrReplace": { "_id": "drafts.quote-2", "_type": "testimonial",
          "quote": "Fast and simple.", "name": "Peter" } },
      { "patch": { "id": "drafts.quote-2",
          "setIfMissing": { "rating": 3 }, "inc": { "rating": 1 } } }
    ]
  }'
```

Mutations address documents by their **full** id. The permission depends on the id:

- writing `drafts.<id>` needs `content:write`;
- writing a published id needs `content:publish`;
- writing an asset document needs `assets:write`.

A request takes at most 1000 mutations (`413 too_large`); `POST /data/actions` takes at most 1000 actions.

A document holds at most 64 levels of nested objects and arrays. A deeper one is refused with `400 document_too_deep`.

### Mutation types

**`create`** creates the document. It fails with `409 document_exists` if the id is taken. Without `_id`, a UUID is used (a published id).

```text
{ "create": { "_id"?, "_type", ...fields } }
```

**`createOrReplace`** creates or fully replaces the document. `_type` cannot change.

```text
{ "createOrReplace": { "_id", "_type", ... } }
```

**`createIfNotExists`** creates the document only if the id is free. Otherwise the result is `operation: "none"`.

```text
{ "createIfNotExists": { "_id", "_type", ... } }
```

**`patch`** applies [patch operations](#patch-operations) to one document, or to every document a GROQ-lite query returns. The query is evaluated in the `raw` perspective.

```text
{ "patch": { "id" | "query", "params"?, "ifRevisionID"?, ...operations } }
```

**`delete`** deletes by id or by query. Deleting a missing id is `operation: "none"`.

```text
{ "delete": { "id" } }
{ "delete": { "query", "params"? } }
```

### Patch by query

For example, to backfill a new field:

```json
{ "mutations": [
  { "patch": {
      "query": "*[_type == \"post\" && !defined(publishedAt)]",
      "set": { "publishedAt": "2026-11-06T00:00:00Z" } } }
] }
```

> [!WARNING]
> A query patch also matches published documents. That needs `content:publish`, and published documents must stay valid. To change only drafts, filter on ids:
>
> ```groq
> *[_type == "post" && string::startsWith(_id, "drafts.")]
> ```

## Patch operations

Within one patch, operations apply in this order:

| Operation | Shape | Effect |
|---|---|---|
| `setIfMissing` | `{ "path": value }` | Sets the value only where nothing is set. |
| `set` | `{ "path": value }` | Sets the value, creating intermediate objects. |
| `unset` | `["path", ...]` | Removes fields or array items. |
| `inc` | `{ "path": number }` | Adds to a number (missing counts as 0). |
| `dec` | `{ "path": number }` | Subtracts from a number. |
| `insert` | see below | Inserts items into an array relative to an item. |
| `ifRevisionID` | `"<rev>"` | Optimistic locking of the whole document. See below. |
| `ifMatch` | `{ "path": "<hash>" }` | Optimistic locking per field. See below. |

**`insert`** has this shape:

```text
{ "before" | "after" | "replace": "arr[index-or-key]", "items": [...] }
```

`after: "tags[-1]"` appends. On an empty or missing array, it creates the array.

An anchor by key (`body[_key=="p40"]`) must exist: when no item has that `_key` (another edit removed it), the patch fails with `400 invalid_path` and nothing is inserted. Read the document again and anchor on an item that exists, or append with `[-1]`. With `ifMatch` on the anchor's `_key`, a removed anchor is `409 field_conflict` instead (checked first).

**`ifRevisionID`** fails with `409 revision_mismatch` if the document's `_rev` differs.

### ifMatch

`ifMatch` guards the fields a patch changes, not the whole document. Each key is a [path](#paths), each value the hash of the value that path had when you read it:

```json
{
  "set": { "title": "Spring launch, moved to May" },
  "ifMatch": { "title": "3f1c0a9e5b27d4c8" }
}
```

- Before the patch applies, each path is read from the stored version and hashed. Any mismatch refuses the whole transaction with `409 field_conflict`.
- Someone else's edit of another field does not conflict. That is the difference from `ifRevisionID`.
- A path that holds nothing hashes like `null`, so `ifMatch` also guards "this field is still empty".
- At most 100 paths per patch, each named once and spelled one way: `title`, `title.pt-BR` (a locale), `seo.title`, `items[0]`, `body[_key=="a1"]`. A path has no leading, trailing or doubled dots and no spaces. Comment anchors and presence take the same paths.
- Anything else, or a value that is not a 16-digit hex hash, is `400 invalid_patch`.

Where the hashes come from:

- MCP: `get_document { hashes: true }` answers with `fieldHashes`, one per top-level field.
- Your own code: canonical JSON of the value (object keys sorted, `null` for a missing value), hashed as `src/content/field-hash.ts` does.

The `409 field_conflict` answer names each path that changed:

```json
{
  "error": {
    "code": "field_conflict",
    "details": {
      "id": "drafts.post-1",
      "rev": "kT3…",
      "conflicts": [
        { "path": "title", "expected": "3f1c0a9e5b27d4c8", "current": "91d2…",
          "value": "Spring launch" }
      ]
    },
    "hint": "…merge your change with details.conflicts[].value and send it again with ifMatch set to each conflict's current hash…"
  }
}
```

Merge your change into `value` and send the patch again with `current` as the new hash. The Studio does this on its own ([Collaboration](../guides/collaboration.md)).

A large value is left out: a conflict whose value is over 64 KB (or that would bring the answer over 256 KB) has `valueOmitted: true` and `bytes` instead of `value`. Read the document again for it.

`ifMatch` works on the edit action, on `patch` mutations and on release versions (`versionId`).

#### Block patches for long rich text

A long Portable Text field does not need to be sent whole. Patch the blocks that changed by `_key`, each guarded by its own `ifMatch`, in one request (one transaction):

```json
{ "actions": [
  { "actionType": "sanity.action.document.edit", "publishedId": "post-1", "patch": {
    "set": {
      "body[_key==\"p20\"]": {
        "_type": "block", "_key": "p20", "style": "normal", "markDefs": [],
        "children": [
          { "_type": "span", "_key": "s20", "text": "The new paragraph.", "marks": [] }
        ]
      }
    },
    "unset": ["body[_key==\"p31\"]"],
    "ifMatch": {
      "body[_key==\"p20\"]": "<hash of the block you read>",
      "body[_key==\"p31\"]": "<hash of the block you read>"
    } } },
  { "actionType": "sanity.action.document.edit", "publishedId": "post-1", "patch": {
    "insert": {
      "after": "body[_key==\"p40\"]",
      "items": [
        { "_type": "block", "_key": "n1", "style": "normal", "markDefs": [], "children": [] }
      ]
    },
    "ifMatch": {
      "body[_key==\"p40\"]._key": "<hash of \"p40\">",
      "body[_key==\"n1\"]._key": "<hash of null>"
    } } }
] }
```

- A changed or removed block: `ifMatch` on the block. Someone else's edit of another block never conflicts.
- New blocks: one `insert` per run, after the block before them. `ifMatch` on the anchor's `_key` checks it still exists; on each new block's `_key` with the hash of `null`, that it does not exist yet, so a retried request never adds it twice.
- A conflict names the block (`body[_key=="p20"]`): read the field again, merge, and send it again.
- Validation, history, provenance (`_ai`) and the review rules apply to the whole document, as for any edit.

The Studio saves a long body this way (fields over 2 KB, up to 40 changed blocks, when that is at most half the size of the whole field). One changed paragraph of a 200-paragraph body sends about 360 bytes instead of 50 KB. Agents can do the same with `edit_document`.

System fields (`_id`, `_type`, `_rev`, `_createdAt`, `_updatedAt`) cannot be patched (`400 invalid_patch`).

The shape of every operation is checked before anything changes (`400 invalid_patch`):

- `set`, `setIfMissing`, `inc` and `dec` are objects of path → value;
- `inc` and `dec` values are finite numbers;
- `unset` is an array of paths.

## Paths

- **`title`**: A top-level field.
- **`title.en`**: A nested attribute (here a locale of a localized field). A locale id with a hyphen works too: `title.pt-BR`.
- **`seo.metaTitle`**: A field of an object.
- **`tags[0]`, `tags[-1]`**: An array item by index; negative counts from the end.
- **`body[_key=="c9x1"]`**: An array item by `_key`. Prefer this: it stays valid when items move.
- **`body.en[_key=="c9x1"].children[0].text`**: Any combination.

Validation issues include a `keyedPath` in exactly this format. So you can feed an error straight back into `set` or `unset`.

A key the document already holds that is no field name, such as `old key` with a space from an import, is reached by its exact spelling: `unset: ["seo.old key"]`. A path like that to a key the document does not hold is `400 invalid_path`. A key with a dot, a bracket or a quote cannot be named in a path: set its parent object without it.

## Options

| Option | Where | Default |
|---|---|---|
| `dryRun` | query or body | `false` |
| `strict` | body (actions), query or body (mutations) | `false` |
| `returnDocuments` | body (actions), query (mutations) | `false` |
| `transactionId` | body (mutations) | random |
| `returnIds` | query (mutations) | – |
| `force` | per `sanity.action.document.delete` action | `false` |
| `minorChange` | per `sanity.action.document.publish` action | `false` |
| `keepCreatedAt` | query or body (mutations) | `false` |

- **`dryRun`**: see [Dry runs](#dry-runs).
- **`strict`**: reject invalid draft writes with `422`.
- **`returnDocuments`**: include the written documents in the response.
- **`transactionId`**: idempotency key and resulting `_rev`. Reusing it returns `409 transaction_exists`. It is a string of 1 to 128 letters, digits, `.`, `_`, `:` or `-` (`400 invalid_transaction_id` otherwise).
- **`returnIds`**: accepted for Sanity compatibility and ignored. `results` always lists the ids.
- **`force`**: skip the reference-integrity check.
- **`minorChange`**: keep the type's updated date field (`options.dates.updated`) as it is, a minor change.
- **`keepCreatedAt`**: for imports. New documents keep the `_createdAt` they are sent with, if it is a valid date and not in the future. Honoured for project admins only and ignored for everyone else. Existing documents always keep theirs.

## Response

```json
{
  "transactionId": "docs-example-1",
  "dryRun": false,
  "results": [{ "id": "drafts.quote-2", "operation": "create" }],
  "validation": [{ "id": "drafts.quote-2", "valid": true, "errors": [], "warnings": [] }],
  "documents": [
    { "_id": "drafts.quote-2", "_type": "testimonial", "_rev": "docs-example-1",
      "rating": 4, "...": "..." }
  ]
}
```

- **`results`** lists every touched id with `create`, `update`, `delete` or `none`, always. There is no `returnIds` switch.
- **`validation`** has one entry per written document, asset documents excluded. Draft errors here do not mean the write failed.
- **`transactionId`** becomes the `_rev` of every document the transaction wrote.
- **`documents`** is present with `returnDocuments` or `dryRun`.
- **`warnings`** is present when a write succeeded with something to report: `[{ id, code, message, hint }]`. Dry runs report it too. The codes:
  - `published_date_in_future`: a publish went live now although the document's [published date](../guides/drafts-and-publishing.md#publishing-dates) is later. Schedule it instead to publish at that time.
  - `visibility_unchanged`: the write tried to change `_visibility`, which only the visibility action changes. The document kept its visibility. See [Private documents](../guides/access-control/private-content.md#private-documents).
  - `template_unchanged`: the write tried to change `_template`. A document never becomes a [template](../guides/notion-style-pages/templates.md#templates) or stops being one: save a copy as a template, or make a page from it.
- **`releases`** (actions only) is present when the request has version or release actions. It lists what each of them returned, in order. `transactionId` is then the id of the last transaction that wrote something.
  - A release action returns the release.
  - `publish` returns `{ release, transactionId, results, validation }`.
  - `revert` returns `{ release, reverts, changedSince, transactionId? }`.
  - `delete` returns `{ ok, id }`.
  - Consecutive version actions on one release return `{ release, added, updated, documents }`.

## Templates

A [template](../guides/notion-style-pages/templates.md#templates) is a document with the system field `_template: true`:

- A new document may bring `_template: true` (`create`, `createOrReplace`, `createIfNotExists`, the `create` action). It is then a template: private and in no query. Write-only tokens cannot make one.
- After that `_template` never changes. A write that sends another value keeps the stored one and answers the warning `template_unchanged`.
- `_templateDescription` is the template's description in the New menu, text of at most 280 characters. Pages never keep it.
- Imports, restores and copies keep both fields.
- A release version takes `_template` from its document, whatever the version sends (the version answers the warning `template_unchanged`). A version of a new document is never a template.
- Placeholders count as filled in when a template is validated: `"@me"` in a required person field and `"$parent"` in a required reference pass, and dates hold today. Every check agrees: the write, a dry run, `validate_documents` and the background validation.

Make pages from a template, and save pages as templates, with the [templates routes](http-api/datasets.md#templates) or `create_document { template }`.

## Input normalization

Writes accept "loose" values that agents and scripts produce naturally. Before validation, the server normalizes them according to the schema.

Each field type defines its own normalization in the field type registry. To see the accepted shapes (`agentHint`), use the MCP tool `get_schema { format: "field-types" }` or `GET /v1/field-types`.

**Reference.** Send the id:

```text
"author": "ada-lovelace"
→ { "_type": "reference", "_ref": "ada-lovelace" }
```

**Array of references.** Send the ids. They are stored as references with `_key`s.

```text
"categories": ["news", "guides"]
```

**Draft reference.** A `drafts.` prefix is dropped:

```text
"_ref": "drafts.ada"
→ "_ref": "ada"
```

**Slug:**

```text
"slug": "hello-world"
→ { "_type": "slug", "current": "hello-world" }
```

**Image.** Send the asset id, or an object with `asset`:

```text
"mainImage": "image-…-jpg"
"mainImage": { "asset": "image-…" }
→ { "_type": "image", "asset": { "_type": "reference", "_ref": "image-…" } }
```

**Arrays of images or references.** `["image-…", "image-…"]` for an array of images becomes image items. `["a", "b"]` for an array of references becomes reference items.

**Portable Text.** Send Markdown. It is stored as Portable Text blocks with spans and marks. Fenced code, pipe tables and `---` become `code`, `table` and `divider` blocks where the field has those members. What has no block in the field (an image, raw HTML, a footnote) stays text, and the write returns a `markdown_flattened` warning for it ([Validation codes](validation-codes.md#warning-codes)).

```text
"body": "## Title\n\nSome **bold** text"
```

`@[Title](doc:<id>)` becomes a mention of that document and `[text](doc:<id>)` a link to it, in fields that allow them ([Mentions and internal links](schema/media-and-rich-text.md#mentions-and-internal-links)). The title of a mention is not stored.

**Mentions and links to documents.** In blocks you build yourself, a mention may be `{ "_type": "mention", "_ref": "drafts.post-1" }` and a link annotation `{ "_type": "link", "reference": "post-1" }` or `{ "_type": "link", "href": "doc:post-1#<block key>" }`. They are stored with a published id, `_weak: true` and, for links, `kind: "internal"`.

**Relation properties of a note.** `"value": ["post-1", "post-2"]` on a [note's own property](../guides/notes.md#icon-cover-and-properties) of kind `relation` becomes a list of weak references.

**Inverse fields.** A value sent for a computed [inverse field](schema/field-types.md#inverse) is dropped: change the reference field on the other document.

**Localized field.** A plain value goes to the default locale:

```text
"title": "Hello"
→ { "<defaultLocale>": "Hello" }
```

The same holds for `set` of the whole field in a patch. That is a top-level field (`title`), or one inside an object or an array item (`seo.metaTitle`, `sections[_key=="a"].heading`):

- A plain value sets the default locale only. The other locales keep their values.
- An object of locales (`{ "en": "Hello", "de": "Hallo" }`) replaces the field with exactly those locales.
- `set` of `title.de` changes one locale, and `unset` of `title.de` removes it.
- A document type with one language per document (`i18n: "document"`) has no locale maps: a plain value is the value.

**Datetime.** Converted to UTC:

```text
"2026-11-06T10:00:00+01:00"
→ "2026-11-06T09:00:00.000Z"
```

**Array objects without `_key` or `_type`.** The `_key` is generated. The `_type` is inferred when it is unambiguous.

**`null` for a field.** The field is removed.

**Link.** For a `link`, send a URL, a path, `"mailto:…"`, `"tel:…"` or `"#contact"`, or an object `{ "url", "title" }`. In the object, `url` becomes `href` and `title` becomes `text`.

```text
"https://example.com"
"/about"
→ { "_type": "link", "kind": "external" | "email" | "phone" | "anchor", … }
```

**Embed.** For an `embed`, send the URL:

```text
"https://youtu.be/…"
→ { "_type": "embed", "url": "…", "provider": "youtube" }
```

**List options.** For a `string` with `options.list`, send the value or a list title such as `"Large"`. For an array of strings with `options.list`, send `"kids, adults"` or titles. They are stored as the list value(s).

**Time.** For a `time`:

```text
"9:30 pm"
→ "21:30"
```

**Geopoint.** For a `geopoint`, send `"48.14, 17.11"` or `{ "latitude", "longitude" }`:

```text
→ { "_type": "geopoint", "lat": 48.14, "lng": 17.11 }
```

**Country.** For a `country` (or an array of country), send any code in any case or the English name:

```text
"sk", "SVK", "703" or "Slovakia"
→ "SK"
```

**User.** For a `user`:

```text
"u_123"
→ { "_type": "userRef", "id": "u_123" }
```

**Boolean and number.** `"yes"`, `"true"` and `1` become `true` for a `boolean`. `"42"` becomes `42` for a `number` or `range`.

**Color.** For a `color`, the `#` is added:

```text
"ff8800"
→ "#ff8800"
```

## Errors

Each entry is the code, its HTTP status and the cause.

- `bad_request` (400): Missing `actions`/`mutations`, unknown mutation or action type, or an action without a field it needs. `details.index` names the action.
- `dry_run_unsupported` (400): `dryRun` with a release action other than `sanity.action.release.publish`.
- `invalid_id` (400): The id does not match the id pattern below.
- `invalid_transaction_id` (400): `transactionId` is not a string of 1 to 128 letters, digits, `.`, `_`, `:` or `-`.
- `query_parse_error` (400): The `query` of a `patch` or `delete` mutation does not parse.
- `invalid_patch`, `invalid_path` (400): Bad path syntax, a path through `__proto__`, `constructor` or `prototype`, patching a system field, an operation of the wrong shape (`unset` that is not an array, `inc` by a non-number), `inc` on a non-number, `insert` without a position, `insert` before or after a `_key` the array does not have.
- `invalid_visibility` (400): `_visibility` or the visibility action's `visibility` is not `"public"`, `"private"` or `null`.
- `invalid_template` (400): `_template` is not `true`, or `_templateDescription` is not text of at most 280 characters.
- `document_too_deep` (400): A document, patch or mutation nested more than 64 levels deep. `details.maxDepth` holds the limit.
- `forbidden` (403): Missing permission. `details.required` names it.
- `visibility_hides_document` (403): The visibility action would make a document private for a caller that does not read the private documents of its type.
- `human_required` (403): `separe.action.document.review` by an agent, a token or anything but a person signed in to the Studio.
- `not_found` (404): Patching a missing document.
- `document_exists` (409): `create` on an existing id (actions: unless `ifExists: "ignore"`).
- `field_conflict` (409): A path of `ifMatch` no longer holds the value you read. `details.conflicts` lists each path with its current value and hash ([`ifMatch`](#ifmatch)).
- `revision_mismatch` (409): `ifRevisionID`, `ifRevisionId` (edit action), `ifDraftRevisionId` or `ifPublishedRevisionId` does not match. `details.current` holds the current `_rev`. Also when another process (the CLI, a second server) changed a written document after the server read it: `details.reason` is `changed_elsewhere`, nothing was written, retry.
- `untrusted_ai_content` (409): Publishing (or writing the published version of) a document whose content an AI run wrote after it read untrusted input, and no person reviewed since (`_ai.untrusted`), on every type and every publish path: actions, MCP, agents, releases, schedules, automations. A person reviews it (edits, marks or publishes it). See [Untrusted content](../guides/custom-agents.md#untrusted-content).
- `human_review_required` (409): Publishing (or writing the published version of) a document of a type with `ai.requireHumanReview` whose AI-written content no person reviewed. `details.ai` holds the stamp. See [Require a person's review](../guides/ai-disclosure.md#require-a-persons-review).
- `review_required` (409): An approval rule lets the document go live, or come down, only after a review, and there is no approval. `details` has `action` (`publish`, `unpublish` or `delete`), `documents`, `rules`, `approvers`, `need` and `exception` (whether the caller may go on with a reason). In dry runs too. See [Review before publishing](../guides/approvals.md#what-meets-the-rule).
- `review_exception_forbidden` (403): `reviewException` from anyone but an administrator signed in to the Studio, or against a rule that allows no exception.
- `review_reason_required` (400): `reviewException` without a `reason`, or one over 500 characters.
- `review_nothing_to_publish` (409): `requestReview` for a document without unpublished changes, or without a version in the release. With `action: "unpublish"` or `"delete"`, a document that is not published.
- `review_not_needed` (409): `requestReview` for a document no review rule covers, from someone who may publish it, an agent or a token. Also for `action: "unpublish"` or `"delete"` when no rule holds that.
- `approval_stale` (409): A held call a person approved would publish content an AI agent changed after the call was held. Nothing is written; ask for approval again. See [What counts as a review](../guides/ai-disclosure.md#what-counts-as-a-review).
- `reference_integrity` (409): Unpublishing or deleting a document that published documents strongly reference. `details.referencedBy` lists them.
- `transaction_exists` (409): Reused `transactionId`: the earlier request was committed.
- `type_change` (409): `createOrReplace` with a different `_type`.
- `embargoed` (409): Publishing a draft, or writing a published id, while the [embargo](../guides/drafts-and-publishing.md#embargoes) time of the type (`options.embargo`) is still ahead. Dry runs answer the same.
- `too_large` (413): More than 1000 mutations or actions.
- `templates_not_supported` (422): A new document with `_template: true` of a singleton, form submission or taxonomy type.
- `template_parent` (422): A page under a template, or a template's page under a page.
- `validation_failed` (422): Invalid published document, or invalid draft with `strict`. See [Validation codes](validation-codes.md).
- `unknown_type` (422): Type not in the schema, or an object type used as a document.
- `singleton_id` (422): A singleton with an id other than its type name.
- `cannot_duplicate_singleton` (422): `separe.action.document.duplicate` on a singleton or per-site singleton.
- `visibility_not_per_document` (422): The visibility action on a document whose type has no `perDocumentVisibility`.
- `asset_readonly` (422): Creating an asset document through a mutation. Upload the file instead.
- `field_not_in_schema` (422): A strict write made in an MCP tool call or an AI run sets a field the schema does not have. Nothing is written. See [Fields the schema does not have](validation-codes.md#fields-the-schema-does-not-have).

More on some of them:

- **`invalid_id`**: ids must match this pattern:

  ```text
  ^(drafts\.)?[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$
  ```

- **`not_found`**: patching `drafts.<id>` that does not exist hints at the `sanity.action.document.edit` action, which creates the draft.
- **Release and version actions** fail with `release_not_found`, `version_not_found`, `release_state`, `release_locked`, `release_invalid` and `publish_at_in_past` (404, 409, 422). See [HTTP API: Releases](http-api/documents.md#releases).
