---
updated: 2026-12-24
---

# HTTP API: documents and publishing

Reading documents, writes (mutations and actions), validation, history, the Trash, releases, the publishing calendar and preview links.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Documents](#documents)
- [Writing](#writing)
- [Validation and history](#validation-and-history)
- [Trash](#trash)
- [Releases](#releases)
- [Publishing calendar](#publishing-calendar)
- [Preview links](#preview-links)
- [Document access](#document-access)

## Documents

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| GET | `/p/:projectId/v1/data/doc/:dataset/:ids` | A, S, T | none on public datasets; `content:read` otherwise | Comma-separated full ids (max 100). |
| POST | `/p/:projectId/v1/data/doc/:dataset` | A, S, T | none on public datasets; `content:read` otherwise | The same read for a list too long for a URL: `{ ids }` (max 100). |
| GET | `/p/:projectId/v1/data/info/:dataset/:id` | S, T | `content:read` | Both versions of a document: `{ id, status, published, draft, validation, referencedBy }`, with `status` `draft`, `published` or `changed`. |
| GET | `/p/:projectId/v1/data/backlinks/:dataset/:id` | A, S, T | none on public datasets; `content:read` otherwise | The documents that point at a document, and how ([Backlinks](#backlinks)). |
| GET | `/p/:projectId/v1/data/graph/:dataset` | S, T | `content:read` | How the documents of a dataset relate to each other ([Relation graph](#relation-graph)). |

- **GET `/p/:projectId/v1/data/doc/:dataset/:ids`**: `{ documents }` with missing ids left out.
  - Without `content:read`, drafts are filtered out.
  - Only the first 100 ids are read.
  - Cached like queries: public with tags for anonymous reads of public datasets, `private, no-store` otherwise, strong `ETag` and `304`.
- **POST `/p/:projectId/v1/data/doc/:dataset`** with `{ "ids": ["post-1", "drafts.post-2"] }`: the same answer and read rules, never cached (`private, no-store`).
  - More than 100 ids answer `400 bad_request`.
  - The SDK's `getDocuments(ids)` sends any number of ids: groups of 100, and POST for a group whose URL would pass 8 KB.
- **GET `/p/:projectId/v1/data/info/:dataset/:id`**:
  - Types with `perDocumentVisibility` add `visibility`, `effectiveVisibility`, `visibilitySource` and `inheritedFrom` ([Inheritance in page trees](../../guides/access-control/private-content.md#inheritance-in-page-trees)).
  - `review` is there when an approval rule asks for a [review before publishing](../mutations-and-actions.md#request-a-review-before-publishing), and when the caller may ask for one without a rule.
  - `mayDelete: true`: the caller may not publish, and may delete this document as [their own draft](../permissions.md#your-own-draft).
  - `writeScope` is there when the caller's role or token has a [write scope](../permissions.md#write-scope). It says what the caller may do with this document:
    - `canEdit` and `canPublish`;
    - `readOnlyFields`, and `frozenFields`, those of them the limit itself reads;
    - `locales`: the languages whose texts the caller may change, in a type with all languages in one document;
    - `fieldsOnly`: the limit names fields, or languages inside the document, so the document cannot be unpublished, deleted or shared;
    - `publishBlockedBy`: `{ fields, hiddenFields?, paths? }`, changes in the draft that keep the caller from publishing;
    - `limit`: the limit in words.
  - `referencedBy` lists the ids of the documents that reference this one. The backlinks route says how each one does.
  - **AI provenance:** a document an AI agent wrote or changed adds `ai`: `{ current, draft, published, writers, reviewedBy, requireHumanReview }` ([AI disclosure and human review](../../guides/ai-disclosure.md#agents-and-the-api)).
    - `current`, `draft` and `published` are the versions' `_ai` stamps.
    - `writers`: the last AI writes from history (`agent`, `via`, `model`, `at`, `approvedBy`).
    - `reviewedBy`: the person who reviewed the current version (`{ id, name }`, or `null`).

Both versions of the testimonial `quote-1`, which the [Writing](#writing) examples below create and publish:

```bash
curl "$SEPARE/p/$PROJECT/v1/data/info/production/quote-1" \
  -H "Authorization: Bearer $TOKEN"
```

Response:

```json
{
  "id": "quote-1",
  "status": "published",
  "published": {
    "_id": "quote-1",
    "_type": "testimonial",
    "_rev": "dUT7uwPKJh6WEe0Fdl2d65",
    "quote": "Separe made our site editable in a day.",
    "name": "Jana Nováková",
    "rating": 5,
    "_createdAt": "…",
    "_updatedAt": "…"
  },
  "draft": null,
  "validation": { "valid": true, "errors": [], "warnings": [] },
  "referencedBy": []
}
```

### Backlinks

```text
GET /p/:projectId/v1/data/backlinks/:dataset/:id
    ?perspective=drafts|published&types=post,handbook&limit=50&cursor=…&includeTree=false&kind=synced
```

The documents that point at a document: through a reference field, a mention or a link in rich text, or a relation property of a note. The guide is [Connected pages](../../guides/notion-style-pages/connected-pages.md#backlinks).

Request:

```bash
curl "$SEPARE/p/$PROJECT/v1/data/backlinks/production/handbook-alt-text" \
  -H "Authorization: Bearer $TOKEN"
```

Response:

```json
{
  "id": "handbook-alt-text",
  "total": 2,
  "next": null,
  "backlinks": [
    {
      "id": "handbook-review-and-approval",
      "type": "handbook",
      "title": "Review and approval",
      "icon": "✅",
      "status": "published",
      "updatedAt": "2026-11-17T19:20:19.694Z",
      "via": [
        { "kind": "field", "field": "related", "title": "Related pages" },
        {
          "kind": "link",
          "field": "body",
          "block": "a1TXrE94",
          "path": "body[_key==\"a1TXrE94\"].markDefs[_key==\"pkvEHopP\"]",
          "snippet": "Every image has alt text (Alt text) and the main image has a focal point."
        }
      ]
    }
  ]
}
```

Query parameters:

- **`perspective`**: `drafts` (the draft when one exists, else the published version) or `published`. Default: `drafts` with `content:read`, `published` without.
- **`kind`**: only backlinks of this kind: `field`, `mention`, `link`, `extra`, `parent` or `synced` (a [synced block](../../guides/notion-style-pages/connected-pages.md#synced-blocks) that shows the document). `total` counts only those.
- **`types`**: only backlinks from these document types, comma-separated.
- **`limit`**: 1 to 200, default 50.
- **`cursor`**: the `next` of the previous answer.
- **`includeTree`**: `true` also lists child pages of a page tree (`kind: "parent"`).

The answer:

- **`total`**: every backlink the caller may read. **`next`**: the cursor of the next page, or `null`.
- **`backlinks[]`**: newest change first. `status` is `draft`, `changed` or `published`.
- **`via[]`**: each place the document points here.
  - `kind: "field"`: a reference field, with its `field` name and `title`.
  - `kind: "mention"` and `kind: "link"`: in rich text, with `field`, the `block` it is in, the keyed `path` of the mention or annotation, a `snippet` of up to 160 characters (a mention is written `@Title`) and `targetBlock` when it points at one block.
  - `kind: "extra"`: a relation property of a [note's own](../../guides/notes.md#icon-cover-and-properties); `title` is the property's name.
  - `kind: "parent"`: the page tree's parent reference, only with `includeTree=true`.

Access:

- The answer is read like a query: it equals `*[references($id)]` for the caller. Documents of private types, private documents and types outside a role's read scope are left out, and their titles never appear in snippets.
- Without a token, a public dataset answers with its published, public documents. A private dataset answers `401`, and so does `perspective=drafts`.
- A target the caller may not read answers `404 not_found`, as if it did not exist.
- A write-only token answers `403 write_only_token`.

Errors: `400 bad_request` for a bad `cursor`, `limit` or `perspective`, each with a `hint`. Never cached (`private, no-store`).

### Relation graph

```text
GET /p/:projectId/v1/data/graph/:dataset
    ?by=type|document&id=…&depth=1&focus=post&types=post,author&kinds=field,mention
    &perspective=drafts|published&limit=500&findings=true
```

How the documents of a dataset relate to each other: the types and the relations between them, the documents, or what is near one document. The Studio shows it as the [relation map](../../guides/relation-map.md).

Request:

```bash
curl "$SEPARE/p/$PROJECT/v1/data/graph/production?types=post,author" \
  -H "Authorization: Bearer $TOKEN"
```

Response, trimmed:

```json
{
  "dataset": "production",
  "perspective": "drafts",
  "by": "type",
  "types": [{ "type": "post", "title": "Blog post", "documents": 21 }],
  "kinds": { "field": 201, "parent": 44, "mention": 6, "link": 52, "synced": 2 },
  "total": { "documents": 31, "relations": 27 },
  "truncated": false,
  "relations": [
    {
      "from": "post",
      "to": "author",
      "relations": 26,
      "fields": [
        { "field": "author", "title": "Byline", "kind": "field", "relations": 25 },
        { "field": "body", "title": "body", "kind": "mention", "relations": 1 }
      ]
    }
  ]
}
```

With `by=document`, `id` or `focus`, the answer has `documents`, and `relations` are between them:

```json
{
  "documents": [
    { "id": "topic-content-strategy", "type": "topic", "title": "Content strategy", "icon": null, "status": "published", "in": 12, "out": 0, "step": 0 }
  ],
  "relations": [
    { "from": "first-content-audit", "to": "topic-content-strategy", "kind": "field", "field": "topics", "title": "topics" }
  ]
}
```

Query parameters:

- **`by`**: `type` (the default) or `document`.
- **`id`**: only what is near this document. **`depth`**: how many relations away, 1 (the default) or 2.
- **`focus`**: a type. Its documents and what they relate to. Not together with `id`.
- **`types`**: only documents of these types, comma-separated.
- **`kinds`**: only relations of these kinds: `field`, `mention`, `link`, `parent`, `synced`. They mean the same as in [Backlinks](#backlinks); `field` is any reference in a field.
- **`perspective`**: `drafts` (the default: the draft when one exists, else the published version) or `published`.
- **`limit`**: the most documents in the answer, default 500, at most 2,000. The most linked ones stay.
- **`findings`**: `true` adds `findings`.

The answer:

- **`types`** and **`kinds`**: what the dataset has, before the filters. **`total`**: what matched, before the limit.
- **`truncated`**: `true` when `limit` left documents out, or when there are more than 10,000 relations.
- **`documents[]`**: `in` and `out` count the documents that point at it and that it points at. `step` (with `id`) says how many relations away it is.
- **`relations[]`**: `count` says how many times a field holds the same relation, when more than once.
- **`findings`**, about the whole dataset or the chosen `types`. Lists hold at most 50 entries (`mostLinked` 20), `total` counts all:
  - `unlinked`: documents nothing points at.
  - `mostLinked`: with `links`, the number of documents that point at each.
  - `missing`: relations to a document that does not exist. `checked` is `false` when the caller does not read every document; the list is then empty.
  - `unpublished`: relations of published documents to a document that is not published.

Access:

- The answer is read like a query. A document the caller may not read is not listed and not counted, and neither is a relation to it.
- It needs `content:read`, on public datasets too: without a token it answers `401`, for a write-only token `403`.
- An `id` the caller may not read answers `404 not_found`, as if it did not exist.

Errors: `400 bad_request` for a parameter that is not allowed, with a `hint`. Never cached (`private, no-store`).

## Writing

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| POST | `/p/:projectId/v1/data/actions/:dataset` | S, T | per action | Sanity actions. |
| POST | `/p/:projectId/v1/data/mutate/:dataset` | S, T | `content:write` for drafts, `content:publish` for published ids | Low-level mutations. |
| POST | `/p/:projectId/v1/data/bulk/:dataset` | S, T | per action | One action on many documents ([Bulk actions](#bulk-actions)). |

- **POST `/p/:projectId/v1/data/actions/:dataset`**: the draft lifecycle (`sanity.action.document.*`), release versions (`sanity.action.document.version.*`), releases (`sanity.action.release.*`) and Separe's `separe.action.*`.

  ```text
  { actions, dryRun?, strict?, returnDocuments? }
  → { transactionId, dryRun, results, validation, documents?, releases?, warnings?, published? }
  ```

  - `strict: true` rejects an invalid draft with `422 validation_failed` instead of saving it.
    - A value with no field in the schema is not an error over HTTP, with or without `strict`: it is saved with the `unknown_field` warning.
    - `422 field_not_in_schema` applies only to a strict write made inside an MCP tool call or a tool call of an AI run ([Fields the schema does not have](../validation-codes.md#fields-the-schema-does-not-have)).
  - `sanity.action.document.publish` takes `minorChange`, which keeps the type's updated date.
  - `published` has one entry per publish: `{ id, created, fields }`. `created` is `true` for a first publish. Otherwise `fields` lists the top-level fields where the live version changes. A `dryRun` shows them before the publish.
  - `sanity.action.document.edit` with an empty patch (`{}`, `{ "set": {} }`, `{ "unset": [] }`) writes nothing: no draft, no revision, no `_rev` or `_updatedAt` change, no webhook and no activity.
    - Its result is `{ id, operation: "none" }` with an empty `transactionId`.
    - `returnDocuments` returns the document as it is. An unknown id is still `404`.
  - `separe.action.document.visibility` makes a document public or private ([Private documents](../../guides/access-control/private-content.md#private-documents)). The result has `visibility` and `visibilityChanges` ([the action](../mutations-and-actions.md#actions)).
  - `visibilityChanges` is on any write that changed who may read documents, such as a page moved into a private section. Its `files` counts the files that followed ([Files follow the document](../../guides/access-control/private-content.md#files-follow-the-document)).
  - `warnings` reports, for example, `published_date_in_future` ([Publishing dates](../../guides/drafts-and-publishing.md#publishing-dates)), `visibility_unchanged` (a write tried to change `_visibility`) and `template_unchanged` (a write tried to change `_template`, see [Templates](datasets.md#templates)).
- **POST `/p/:projectId/v1/data/mutate/:dataset`**: query parameters `dryRun`, `strict`, `returnDocuments` and `keepCreatedAt`.
  - `keepCreatedAt` is for imports: new documents keep the `_createdAt` they are sent with. Project admins only. It is ignored for others.
  - `results[]` always lists every touched id. Sanity's `returnIds` is accepted and has no effect.
  - `documents` (with `returnDocuments` or `dryRun`, on both routes) holds the documents the write stored. Documents it changed on its own, such as translations that follow their source, are included only when you may read them.

Create a draft:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "actions": [{
      "actionType": "sanity.action.document.create",
      "publishedId": "quote-1",
      "attributes": {
        "_type": "testimonial",
        "quote": "Separe made our site editable in a day."
      }
    }]
  }'
```

Response:

```json
{
  "transactionId": "IpgYDtlSQqvtZk36KpfQP1",
  "dryRun": false,
  "results": [{ "id": "drafts.quote-1", "operation": "create" }],
  "validation": [{
    "id": "drafts.quote-1",
    "valid": false,
    "errors": [{
      "path": "name",
      "keyedPath": "name",
      "code": "required",
      "level": "error",
      "message": "Required",
      "hint": "name is a required string field"
    }],
    "warnings": []
  }]
}
```

The draft was saved even though it is invalid. The next edit can fix it, and publishing refuses until it is valid.

Fix and publish it in one request (publishing needs `content:publish`):

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "actions": [
      {
        "actionType": "sanity.action.document.edit",
        "publishedId": "quote-1",
        "patch": { "set": { "name": "Jana Nováková", "rating": 5 } }
      },
      { "actionType": "sanity.action.document.publish", "publishedId": "quote-1" }
    ]
  }'
```

Response:

```json
{
  "transactionId": "dUT7uwPKJh6WEe0Fdl2d65",
  "dryRun": false,
  "results": [
    { "id": "drafts.quote-1", "operation": "delete" },
    { "id": "quote-1", "operation": "create" }
  ],
  "validation": [{ "id": "quote-1", "valid": true, "errors": [], "warnings": [] }]
}
```

The full specification of both endpoints, every action and mutation, patch paths and options is in [Mutations and actions](../mutations-and-actions.md).

### Bulk actions

`POST /p/:projectId/v1/data/bulk/:dataset` runs one action on up to 500 documents. Guide: [Bulk actions](../../guides/studio/lists-and-views.md#bulk-actions). MCP: `run_bulk_action`.

```text
{ ids, action, params?, dryRun? }
→ { action, dryRun, total, ok, skipped, reasons, results, release?, field?, savedAction?, correction? }
```

- **`ids`**: document ids, 1 to 500. A `drafts.` prefix is accepted. Duplicates count once.
- **`action`** and its permission:
  - `publish`, `unpublish`, `trash` (to the Trash): `content:publish`;
  - `addToRelease`, `setField`, `runAction`: `content:write`.
- **`params`**:
  - `publish`: `{ "correction"?: { "kind": "update", "text": "…" } }`, an optional note for readers ([Corrections and updates](../../guides/drafts-and-publishing.md#a-note-with-a-schedule-or-a-bulk-publish)).
    - Each selected document that is already published and whose type keeps a log gets it, in the same write as its publish and dated at the publish.
    - Results mark those documents `correction: true`, and `correction: { kind, text, documents }` says how many.
    - Without a note, the results still mark the documents that could take one `correctionLog: true`.
    - A bad note, or one with another action, is `400 invalid_correction`.
  - `addToRelease`: `{ "releaseId": "spring" }` (an active release), or `{ "release": { "title": "Spring" } }` to create one. A dry run of a new release creates nothing.
  - `setField`: `{ "field": "category", "value": "news", "locale"?: "de" }`. A top-level `string`, `text`, `number`, `boolean`, `date`, `datetime`, `url`, `email`, select, `reference`, `user` or `byline` field that is not read-only. `value: null` clears it. A localized field is set in `locale` (default: the project's default language). It writes the drafts.
    - Or `{ "field": "author", "replace": { "from": "jana", "with": "peter" } }` for a `user`, `byline` or `reference` field: one person or document for another, the rest of the field stays. User ids in a `user` field, document ids in the others. `"with": null` takes `from` out.
    - Whoever comes in must be a member of the project, or a document of a type the field takes that you may read (`400 bad_request`).
  - `runAction`: `{ "actionId": "act_…", "input"?: "…", "locale"?: "de" }`. A [saved AI action](../../guides/ai-instructions.md#saved-ai-actions) for the documents' type. Needs the AI module and AI access, and respects the AI budget.
- **`dryRun: true`** checks every document and writes nothing. Run it first. A dry run of `runAction` calls no model.

Each document is written on its own through the write pipeline: the caller's permissions and type scope, validation, history, webhooks and activity. One that fails does not stop the others. `results` has one entry per document:

```text
{ "id": "post-2", "type": "post", "title": "Two", "status": "skipped",
  "code": "validation_failed", "message": "1 validation error: title: Required",
  "hint": "Published documents must be valid. Fix the draft, then publish.", "details": [ … ] }
```

`status` is `ok` (changed; in a dry run: would change) or `skipped`. `code` says why a document is skipped:

- `not_found`: no such document, or one you may not read;
- `type_not_allowed`: your role or token may not change its type;
- `document_out_of_scope`, `field_not_writable`, `publish_out_of_scope`: your role or token may not change this document, or not the fields the action changes ([Write scope](../permissions.md#write-scope));
- `already_published` (publish: no draft), `not_published` (unpublish);
- `already_in_release`, `unchanged` (the field already has the value, or does not name `from`);
- `unknown_field`, `field_not_settable` (the document's type lacks the field, or it cannot be set in bulk);
- `validation_failed`, `reference_integrity`, `page_has_children`, `translation_integrity`, `path_conflict` and other write errors, with their `hint`;
- `ai_action_wrong_type`, and AI refusals such as `ai_budget_exceeded` or `rate_limited`. These stop the run: the documents after it are skipped with the same code.

Documents that depend on each other go through together when both are selected: a page with its sub-pages, or a document with the published one that references it.

Limits and errors:

- More than 500 ids is `400 too_many_documents` with `details.limit`. A `runAction` run (not a dry run) takes at most 25 documents per request.
- An unknown `action`, missing `params` or a field no selected type can take is `400 bad_request`. For a field, `details.settable` lists the fields that work.
- A missing release is `404 release_not_found`. A scheduled one is `409 release_locked`, a published or archived one `409 release_state`.
- Without the action's permission the whole request is `403 forbidden`. Anonymous callers get `401`.

Agents: through MCP, `publish`, `unpublish` and `trash` are in the policy group `content.publish` ("Ask before publishing" holds them), the other actions in `content.write`. A dry run never waits for approval. Over `call_api` the route is judged the same way; use `call_api`'s own `dryRun: true` for the dry run.

A dry run that sets a field on three documents:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/bulk/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "ids": ["post-1", "post-2", "post-3"],
    "action": "setField",
    "params": { "field": "category", "value": "news" },
    "dryRun": true
  }'
```

Response:

```json
{
  "action": "setField",
  "dryRun": true,
  "total": 3,
  "ok": 2,
  "skipped": 1,
  "reasons": { "unchanged": 1 },
  "field": { "name": "category", "path": "category", "type": "string", "value": "news" },
  "results": [
    { "id": "post-1", "type": "post", "title": "One", "status": "ok" },
    { "id": "post-2", "type": "post", "title": "Two", "status": "ok" },
    {
      "id": "post-3",
      "type": "post",
      "title": "Three",
      "status": "skipped",
      "code": "unchanged",
      "message": "\"category\" already has this value"
    }
  ]
}
```

### Upsert and CSV import

Create documents, or update the ones a unique field already names. Both run through the same actions as above, with your permissions, in one transaction.

| Method | Path | Auth | Permission | Description |
|---|---|---|---|---|
| POST | `/p/:projectId/v1/data/upsert/:dataset` | S, T | `content:write` on the type; `content:publish` with `publish` | Create or update up to 1,000 documents of one type, matched by a unique field, from JSON `documents` or `csv` text. |

- **POST `/p/:projectId/v1/data/upsert/:dataset`**: the body:

  ```text
  { type, matchBy?, documents: [{ <field>: value }], publish?, skipErrors?, dryRun? }
  → { dryRun, type, matchBy, created, updated, failed, published, transactionId,
      rows: [{ index, id, action, key, errors? }] }
  ```

  - `matchBy` is a top-level field with `"validation": { "unique": true }`, or a slug (unique unless `unique: false`). Otherwise `422 upsert_field_not_unique`, and the hint lists the type's unique fields. Without `matchBy` every document is created.
  - A document whose value exists updates that document: the fields you send are set on its draft. Any other is created (`_id` is used only then).
  - "Exists" means what the unique rule calls a duplicate: the same language (`_lang`), a shared site (`_sites`) and never a template.
    - In a type with a language per document or with sites, send `_lang` or `_sites` in each document (default: the project's default language, every site).
    - The same slug in another language or on another site is another document, so yours is created next to it.
    - `_lang` and `_sites` are set when a document is created; an update keeps the stored ones.
  - Values compare as they are stored. A write normalizes by field type (an email loses surrounding spaces, `"5"` in a number field is `5`); a string is kept as sent, so `" A1 "` does not match `"A1"`.
  - Errors per document: `upsert_value_missing`, `upsert_duplicate_in_batch` (the same value twice in one language and site), `upsert_ambiguous` (two stored documents have the value: name `_lang` or `_sites`, or remove the duplicates first), validation codes such as `required`.
  - Any error writes nothing (`422 upsert_failed`, `details` per document) unless `skipErrors: true`. `dryRun: true` plans and validates without writing.
  - Form types (`422 upsert_not_supported`), singletons and types you cannot read (`404`) are refused.
- **POST `/p/:projectId/v1/data/upsert/:dataset` with `csv`** (instead of `documents`; both at once is `400`): the body:

  ```text
  { type, csv, mapping?, matchBy?, references?, lang?, publish?, skipErrors?, dryRun? }
  → { dryRun, type, matchBy, columns: [{ column, field, auto }], total, created, updated, failed, transactionId,
      rows: [{ row, id, action, key, errors? }], preview? }
  ```

  - The first row names the columns. Commas, semicolons and tabs are recognized.
  - Columns map to fields by name or title, ignoring case; `title.de` or `title (de)` maps to one language of a localized field. `mapping` overrides it: `{ "<column>": "<field>" | "<field>.<locale>" | "_id" | null }` (`null` skips a column).
  - Cells convert by field type: numbers (`1.5` or `1,5`), booleans (`yes`, `no`, `true`, `false`, `1`, `0`), dates `YYYY-MM-DD`, date-times ISO 8601, lists split on `;`, people by user id. Empty cells are left out, so an update keeps the stored value.
  - References: a cell is a document id, or with `references: { "<field>": "<field of the referenced type>" }` a value of that field (an author's `email`). Only documents you can read are found.
  - `matchBy` works as for upsert. `row` in the answer is the line number in the file (the header is line 1).
  - A dry run never fails on row errors: it lists them, with the first 20 rows converted (`preview`). An import with errors answers `422 csv_import_failed` (`details` per row) unless `skipErrors: true`.
  - `400 csv_invalid`: the file maps to nothing, or the mapping names an unknown or read-only field.

A dry run of an upsert from JSON:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/upsert/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "type": "contact",
    "matchBy": "email",
    "dryRun": true,
    "documents": [{ "email": "ada@example.com", "name": "Ada Lovelace" }]
  }'
```

A dry run of a CSV import from the file `contacts.csv`:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/upsert/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "$(jq -n --rawfile csv contacts.csv '{
    type: "contact",
    csv: $csv,
    matchBy: "email",
    references: { company: "domain" },
    dryRun: true
  }')"
```

The [CSV guide](../../guides/csv.md) walks through both in the Studio.

## Validation and history

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/p/:projectId/v1/data/validate/:dataset` | `content:read` | Validate without writing. |
| GET | `/p/:projectId/v1/data/issues/:dataset` | `content:read` | Documents that currently fail validation (after background re-validation). |
| GET | `/p/:projectId/v1/data/integrity/:dataset` | `content:read` | [Data integrity](#data-integrity): the report of a dataset or a type. |
| GET | `/p/:projectId/v1/data/integrity/:dataset/:id` | `content:read` | Both stored versions of one document, with values. |
| POST | `/p/:projectId/v1/data/integrity/:dataset/check` | `content:read` | Check documents as given. Nothing is stored. |
| POST | `/p/:projectId/v1/data/integrity/:dataset/clean` | `content:write` | Clean up, with `dryRun`. |
| GET | `/p/:projectId/v1/data/history/:dataset/documents/:id` | `content:read` | Revisions of the draft and published document, newest first. |
| GET | `/p/:projectId/v1/data/history/:dataset/documents/:id?revision=<rev>` | `content:read` | `{ document }`: the snapshot at that revision. `404` for a revision you may not read: one from the time the document was private, or of another type that used the id before. |
| GET | `/p/:projectId/v1/data/history/:dataset/documents/:id/changes?pairs=<from>~<to>` | `content:read` | The names of the fields that changed between pairs of revisions. |
| GET | `/p/:projectId/v1/data/history/:dataset/documents/:id/diff?from=<rev>&to=<rev>&changed=1` | `content:read` | Two versions compared field by field, rich text block by block with word changes; `to` defaults to the current version. |

- **GET `/p/:projectId/v1/data/issues/:dataset`**:

  ```text
  { schemaVersion, documents: [{ id, type, errors, warnings, issues }],
    integrity: [{ id, type, count }], validating? }
  ```

  - `validating` is there while a re-validation runs over this dataset (after a schema change, an import, a restore or a promotion): the report is not complete yet. It is `{ done, total }` (this dataset's documents) for a caller who reads the whole dataset, and `true` for anybody else.
  - `integrity` lists the documents whose stored data the schema does not describe (unknown fields, unknown languages, duplicate keys), with the count. The Studio's lists mark them.
  - Only documents you may read are listed.
- **GET `/p/:projectId/v1/data/history/:dataset/documents/:id/diff?from=<rev>&to=<rev>&changed=1`**: see [Compare two versions](../../guides/drafts-and-publishing.md#compare-two-versions).
- **GET `/p/:projectId/v1/data/history/:dataset/documents/:id/changes?pairs=<from>~<to>`**: names only, no values, for a list of revisions.
  - `pairs`: 1 to 50 pairs, separated by commas, else `400 bad_request`. An empty `<from>` compares with an empty document.
  - The answer has the pairs in the same order:

    ```text
    { changes: [{ from, to, fields: string[] | null }] }
    ```

  - `fields` is `null` when one of the two revisions is not kept or you may not read it.
  - A private field you may not read is not named.
- **POST `/p/:projectId/v1/data/validate/:dataset`**: returns `{ results: [{ id, valid, errors, warnings }] }`. `forPublish` defaults to `true`. The body:

  ```text
  { documents?: Doc[], ids?: string[], query?: string, params?, forPublish?: boolean }
  ```

  `documents` and `ids` together take at most 1000 entries (`413 too_large`).
- **GET `/p/:projectId/v1/data/history/:dataset/documents/:id`**: see [Grouped history](../../guides/drafts-and-publishing.md#grouped-history).
  - `?limit=`: default 50, max 200.
  - Each row has `previous`: the revision that holds what the document was before it, or `null` when none is kept.
  - `?group=1` adds `groups` (consecutive edits by one author) and `groupWindowMinutes`.
  - `?groupWindow=<minutes>` overrides `settings.history.groupWindowMinutes`: 0 to 1440, else `400 bad_request`.

Validate a document without writing it:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/validate/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "documents": [{
      "_id": "drafts.x",
      "_type": "post",
      "_lang": "en",
      "title": "Hi",
      "slug": { "current": "hi" },
      "author": { "_type": "reference", "_ref": "nobody" }
    }]
  }'
```

Response:

```json
{
  "results": [{
    "id": "drafts.x",
    "valid": false,
    "errors": [
      {
        "path": "publishedAt",
        "keyedPath": "publishedAt",
        "code": "required",
        "level": "error",
        "message": "Required",
        "hint": "publishedAt is a required datetime field"
      },
      {
        "path": "author",
        "keyedPath": "author",
        "code": "reference_missing",
        "level": "error",
        "received": "nobody",
        "message": "Referenced document does not exist",
        "hint": "Find candidates with: *[_type in [\"author\"]]{_id, title, name}"
      }
    ],
    "warnings": [{
      "path": "_sites",
      "keyedPath": "_sites",
      "code": "sites_required",
      "level": "warning",
      "message": "Choose at least one site",
      "hint": "Project sites: main, blog. Set e.g. {\"_sites\": [\"main\"]}"
    }]
  }]
}
```

History entries are `{ rev, transactionId, author, kind, createdAt, deleted, version }`.

- `version`: `draft` or `published`, the version of the document the row is about.
- `kind`: `edit`, `publish`, `unpublish`, `discard`, `delete`, `restore`, `upload`, `cleanup` (a [data clean-up](#data-integrity), never merged with the edit before it) or `sites` (the document was given to a website, [Add a second website](../../guides/multisite.md#add-a-second-website)).
- Consecutive draft edits by the same author within 60 seconds are merged into one revision.

### Revision retention

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/v1/projects/:projectId/history/prune` | `admin` | Delete revisions older than `days` that are not among the newest `keepLast` per document. |

- The settings and the last run are part of [`GET /v1/projects/:projectId/retention`](#data-retention) (`history`).
- **POST `/v1/projects/:projectId/history/prune`**: the body is `{ dryRun?, datasets?, days?, keepLast? }`. Studio only for agents and tokens, dry runs too (`403 studio_only`, [Agent boundaries](../permissions.md#agent-boundaries)).
  - `days` and `keepLast` override the settings for this run. `?dryRun=true` works too.
  - It never deletes current or release-pinned revisions. It is idempotent.

  The answer of a dry run:

  ```json
  {
    "projectId": "<projectId>",
    "dryRun": true,
    "settings": { "retention": true, "days": 90, "keepLast": 50 },
    "cutoff": "2026-08-09T10:00:00.000Z",
    "ranAt": "2026-11-07T10:00:00.000Z",
    "trigger": "api",
    "deleted": 412,
    "datasets": [{
      "dataset": "production",
      "deleted": 412,
      "protected": { "current": 3, "pinned": 0 },
      "documents": [{ "id": "home", "revisions": 180, "oldest": "…", "newest": "…" }],
      "truncated": false
    }]
  }
  ```

  - `documents` lists at most 100 documents per dataset (`truncated: true` when there are more).
  - A dataset-scoped admin may only name its own datasets (`403 forbidden`).
  - Numbers that are not whole answer `400 invalid_history_settings`.
  - Runs that delete something are written to the audit log as `history.pruned`.
  - The same run empties Trash items deleted before the cutoff: `trashExpired` per dataset and in total.
  - Guide: [Revision retention](../../guides/drafts-and-publishing.md#revision-retention).
### Data retention

How long a project keeps each log, in one list. The values are stored in each area's own settings (activity, analytics, email, AI, history, client details, preview links), with that area's limits and permissions.

`PATCH …/retention` is the only way to change a log's days, and revision history's too.

- The areas' own settings routes (`…/activity/settings`, `…/analytics/settings`, `…/email`, `…/ai`, `…/client-details`, `…/preview-links/settings`) and `PATCH /v1/projects/:projectId` show the values and accept only the ones in effect.
- Another value there is `400 bad_request`; `details` has `setting`, `key`, `inEffect` and `use`, and the hint gives the call here.

- A `PATCH …/activity/settings` without `retentionDays` keeps the days.
- In `settings.history`, `retention`, `days` and `keepLast` follow the same rule (`null` counts as the default). `groupWindowMinutes` is not retention: it still changes with `PATCH /v1/projects/:projectId`.
- The organization's and the instance's activity settings keep their own days, and so do their client details settings (the defaults and the cap of the projects).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/retention` | `admin` | Every log that deletes by age, with its days. |
| PATCH | `/v1/projects/:projectId/retention` | `admin` | Change the days of one or more logs. |

- **GET `/v1/projects/:projectId/retention`**: `{ items, keys, history }`.
  - `history` is revision history's `{ settings, defaults, lastRun }`: the effective `settings.history`, the defaults and the last clean-up `{ ranAt, trigger, deleted, report }`.
  - `keys` lists what `PATCH` takes: `activity`, `analytics`, `email`, `ai`, `clientDetails`, `previewLinks`, `history`, `historyKeepLast`.
  - Each item:

    ```text
    { id, title, description, days, kept, after, editable, note, min, max, nullable, setting, href }
    ```

  - `id`: `activity`, `analytics`, `email`, `ai` (the AI log and conversations), `clientDetails` (at most the server's client details days), `previewLinks` (ended preview links), `history`, `trash`, `comments` (trashed comments), `discussions` (trashed discussions and posts, while the module is on or the project has any), `webhooks`, `automations`, `forms`.
  - `days` is `null` when everything is kept, or when the value differs per item (`kept` then says "Per form" or "Per automation").
  - `after` says what happens to older data when it is not simply deleted: the activity archive, analytics rollups, the newest revisions that always stay.
  - `editable` is whether `PATCH` changes it for this caller. `note` says why not: "Fixed", "Follows revision history", "Set by instance admins".
  - `setting` names where the value is stored. `href` is the Studio screen of the log.
  - The `history` item also has `keepLast: { value, min, max }`: the newest revisions per document that always stay, however old.
  - A log whose module is off is left out.
- **PATCH `/v1/projects/:projectId/retention`**: only the logs named change.

  ```json
  { "activity": 180, "email": 30, "history": 365, "historyKeepLast": 20 }
  ```

  - Values are whole days within the item's `min` and `max`. `"history": null` keeps every revision; a number turns the daily clean-up on.
  - `historyKeepLast` is the newest revisions per document that always stay (`1` to `100000`, default `50`). It is saved in `settings.history.keepLast`.
  - `ai` needs an instance admin (`403 forbidden` otherwise).
  - `?dryRun=true` checks the values and saves nothing.
  - The answer is the list again, with `changed` (the keys) and `dryRun`.
  - Errors: `422 invalid_retention` (`details: { key, min, max, value }`), `409 retention_unavailable` for a log whose module is off, `400 bad_request` for a key that has no retention to set (fixed and per-item values).
  - MCP: `get_settings` and `update_settings` with `section: "retention"`.

### Data integrity

What stored documents hold that the schema does not describe: values without a field, values of the wrong type, list items of a type the list does not allow, options that are gone, documents of a removed type, references to missing documents. Guide: [Data integrity](../../guides/data-integrity.md).

**The report of a dataset or a type** (paged, one entry per stored version)

```http
GET /p/:projectId/v1/data/integrity/:dataset?type=post&kinds=unknown_field,wrong_type
    &limit=50&cursor=…&details=true&values=false
```

```text
→ {
  "dataset": "production", "schemaVersion": 12, "type": "post", "scanned": 120, "affected": 4, "issues": 9,
  "kinds": { "unknown_field": 5, "wrong_type": 2 },
  "severities": { "error": 4, "warning": 5, "info": 0 },
  "types": [{
    "type": "post", "title": "Post", "known": true, "scanned": 120, "affected": 4, "issues": 9,
    "kinds": { ... }
  }],
  "referencesChecked": true,
  "documents": [{
    "id": "drafts.post-1", "documentId": "post-1", "version": "draft", "type": "post", "title": "Hello",
    "total": 2,
    "counts": { "unknown_field": 1, "wrong_type": 1 },
    "issues": [{
      "kind": "unknown_field", "severity": "warning", "path": "subtitle", "keyedPath": "subtitle",
      "code": "unknown_field", "message": "The schema has no field for this value", "hint": "...",
      "fix": "unset"
    }]
  }],
  "next": null
}
```

- **`limit`**: stored versions per page, 50 by default, at most 200. Pass `next` as `cursor` for the next page.
- **`details=false`**: counts only, without the issue lists.
- **`values=true`**: adds the stored `value` and `valueType` to each issue. Values longer than 600 characters are cut and marked `valueTruncated`.
- **`fix`**: what a clean-up does: `unset`, `remove_item`, `assign_key`, or `null` when it does nothing.
- **`referencesChecked`**: `false` when the caller does not see every document. References are not checked then.

**One document, both stored versions, with values**

```http
GET /p/:projectId/v1/data/integrity/:dataset/:id
```

```text
→ {
  "id": "post-1", "type": "post", "schemaVersion": 12, "clean": false, "referencesChecked": true,
  "versions": [{ "id": "drafts.post-1", "version": "draft", "total": 1, "counts": { ... }, "issues": [...] }]
}
```

**Documents as given, before you write them**

```http
POST /p/:projectId/v1/data/integrity/:dataset/check
```

```json
{ "documents": [{ "_id": "post-1", "_type": "post", "title": "Hello", "subtitle": "Old" }], "moveTargets": true }
```

```text
→ {
  "schemaVersion": 12, "referencesChecked": true,
  "results": [{
    "id": "post-1", "type": "post",
    "issues": [...],
    "counts": { "unknown_field": 1 },
    "moveTargets": { "subtitle": ["tagline"] }
  }]
}
```

Nothing is stored. `moveTargets` lists, per unknown field, the empty top-level fields that accept its value. At most 100 documents per request.

**The clean-up**

```http
POST /p/:projectId/v1/data/integrity/:dataset/clean
```

```json
{ "type": "post", "kinds": ["unknown_field", "wrong_type"], "versions": "all", "dryRun": true }
```

```text
→ {
  "dryRun": true, "dataset": "production", "type": "post",
  "kinds": ["unknown_field", "wrong_type"],
  "versions": "all", "cleaned": 3, "skipped": 1, "fixes": 6,
  "fixesByKind": { "unknown_field": 4, "wrong_type": 2 },
  "remaining": 0, "next": null,
  "documents": [
    {
      "id": "drafts.post-1", "documentId": "post-1", "version": "draft", "type": "post",
      "status": "would_clean",
      "fixed": [{ "kind": "unknown_field", "path": "subtitle", "keyedPath": "subtitle", "fix": "unset" }]
    },
    {
      "id": "post-2", "version": "published", "status": "skipped", "fixed": [...],
      "reason": { "code": "validation_failed", "message": "...", "hint": "..." }
    }
  ]
}
```

- **`ids`** or **`type`**: the documents to clean, or every affected document of a type. Pass exactly one of them. At most 100 ids.
- **`kinds`**: required unless `paths` or `move` name single values. `unknown_type` is not a clean-up kind.
- **`paths`**: with exactly one id, the keyed paths of the issues to resolve.
- **`move`**: with exactly one id, `[{ "from": "<keyed path>", "to": "<field path>" }]`. A value that does not fit the target is refused with `integrity_move_refused`.
- **`versions`**: `all` (default), `drafts` or `published`.
- **`limit`**, **`cursor`**: a type is cleaned in batches of 200 stored versions, at most 1,000. Repeat with `cursor: next` while `remaining` is above 0.
- **`dryRun`**: reports what would change and writes nothing. `?dryRun=true` works too.
- **`status`**: `would_clean`, `cleaned` or `skipped`. A cleaned version carries its `transactionId`.

**Counts for the whole project**

```http
GET /v1/projects/:projectId/schema/integrity
```

```text
→ {
  "schemaVersion": 12,
  "datasets": [{
    "dataset": "production", "scanned": 340, "affected": 4, "issues": 9,
    "kinds": { ... },
    "severities": { ... },
    "types": [{ "type": "post", "affected": 4, "issues": 9, "kinds": { ... } }]
  }]
}
```

It counts every stored document, so it needs `schema:write`.

- Reads answer through the caller's own view: type scopes, private types and private documents apply. A type outside the scope answers `404 not_found`. Documents of a type outside the scope sent to `check` answer `422 type_not_readable`.
- The clean-up patches each stored version as it is, through the write pipeline. A published version needs `content:publish`, and the clean-up may not add an error at a path that had none (errors it already had stay). A version that cannot be written is listed as `skipped` with its `reason`.
- `kinds` names what to clean: `unknown_field`, `wrong_type`, `unknown_member`, `missing_key`, `invalid_option`, `missing_reference`. Cleaning `missing_reference` needs a caller that reads every type (`403 forbidden` otherwise).
- `400 bad_request` names what to send in its `hint`. `413 too_large` above 100 ids or 100 documents.
- `422 integrity_move_refused`: a `move` whose value does not fit the target field. The version is skipped with this reason.
- A schema save and its dry run report the same counts for the changed types in `dataIntegrity` ([Data integrity: before you save](../../guides/data-integrity.md#before-you-save-a-schema-change)).

## Trash

Deleted documents and media files of a dataset, and with `kind` the team's deleted comments, notes and discussions ([Comments, notes and discussions](#comments-notes-and-discussions-in-the-trash)). Guide: [Trash](../../guides/drafts-and-publishing/trash.md).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/trash/:dataset` | `content:read` | The Trash, newest first. Filters below. |
| GET | `/p/:projectId/v1/trash/:dataset/:id` | `content:read` | One item with its last versions. |
| GET | `/p/:projectId/v1/trash/:dataset/:id/preview` | `content:read` | A deleted media file's preview image. |
| POST | `/p/:projectId/v1/trash/:dataset/restore` | `content:write` | Restore one item or several. |
| POST | `/p/:projectId/v1/trash/:dataset/purge` | `admin` (team kinds: below) | Delete permanently. |

The list takes these query parameters:

- **q**: text in the title or the id, case-insensitive.
- **type**: one type or a comma-separated list. Media: `separe.imageAsset`, `separe.fileAsset`.
- **deletedBy**: a user or token id (`facets.deletedBy` lists them).
- **from**, **to**: deleted at or after, and before (ISO date or epoch milliseconds).
- **page**, **pageSize**, **sort** (`deletedAt`, `title`, `type`), **order**: the [paging contract](../http-api.md#paged-lists).

```text
→ { keptDays, items: [TrashItem], total, page, pageSize, pages, sort, order,
    facets: { types: [{ type, count }], deletedBy: [{ id, label, count }] } }
TrashItem: { id, type, title, kind: "document" | "asset", deletedAt, expiresAt, deletedBy: { id, label },
  via, transactionId, published, draft, restoreAs: "published" | "draft" }
```

- `keptDays` and `expiresAt` follow `settings.history.days`. Both are `null` while retention is off.
- `published` and `draft` say which versions existed when it was deleted.
- `restoreAs` is what a restore without `as` does for the caller.
- Only types the caller may read are listed. Private types are never in the Trash.

The item route adds:

- `document`: the draft, else the published version.
- `versions: { published, draft }`.
- `children`: the child pages that the deletion of a tree page moved up, as `[{ id, title, state }]`. `state` is `back` (a restore moves it back under the page), `moved` (moved since: it stays) or `missing` (deleted since). Empty for other items.
- `releases`: for a document that was in open releases when it was deleted, what a restore does with its versions now: `{ restored: [{ releaseId, title }], skipped: [{ releaseId, title, reason }] }`. Left out for other items.

The preview route serves a deleted media file's preview, since its own URL stops working in the Trash (the Studio's [item page](../../guides/drafts-and-publishing/trash.md#the-item-page) shows it):

- An image, at most 1200 px wide, in the best format the `Accept` header allows. An SVG is served as stored, sandboxed.
- For a PDF or a video, its stored preview thumbnail (WebP), when it has one.
- `Cache-Control: private, no-store`: never kept by a CDN or a shared cache.
- `404 not_found` (with a hint) for a document, or a file without a preview.

Restore and purge take one id or a list:

```text
POST …/restore  { "id": "hello-world", "as"?: "auto" | "draft", "dryRun"?: true }
→ { id, ok, restoredAs: "published" | "draft", transactionId, dryRun, children?, releases?, warnings? }
POST …/restore  { "ids": ["a", "b"], "as"?, "dryRun"? }
→ { dryRun, restored, failed,
    results: [{ id, ok, restoredAs?, transactionId?, children?, releases?, warnings?, error? }] }
children: { movedBack: [id], skipped: [{ id, reason: "moved" | "missing" }] }
releases: {
  restored: [{ releaseId, title }],
  skipped: [{ releaseId, title, reason: "published" | "archived" | "deleted" | "exists" }]
}
POST …/purge    { "id": "hello-world" } or { "ids": [...] }, "dryRun"?
```

- With `id`, a failure is the error itself. With `ids` (at most 100, else `413 too_large`), each result carries its own `error`.
- `as: "auto"` (default) publishes again when the item was published and the caller has `content:publish` and the type in its write scope. Otherwise it restores a draft.
- A draft restore of a document that had both versions brings back the draft only. The published version stays in the document's revision history, and `warnings` has `published_version_not_restored` with `details: { id, revision }`. Restore that revision and publish it to make it live again.
- Restoring a media file needs `assets:write` and brings the file back at its URL.
- Restoring a tree page moves its `back` child pages under it again, in the same transaction. A published restore moves every version; a draft restore moves their drafts only.
- Restoring a document that was in open releases puts its versions back into the releases that are still open, in the same transaction (`releases.restored`). For the others (`releases.skipped`: published, archived or deleted meanwhile, or holding the document again) `warnings` has `release_versions_not_restored` ([Deleted documents](../../guides/releases.md#deleted-documents)).
- Purge deletes the item and the document's revisions (transaction payloads are redacted), and the file of a media item no other dataset holds. It writes `document.purged` or `asset.purged` to the activity log.

MCP: `list_deleted_documents`, `restore_deleted_document`. The purge is Studio only for agents and tokens (`403 studio_only`, [Agent boundaries](../permissions.md#agent-boundaries)).

### Comments, notes and discussions in the Trash

The same routes take `kind`: `documents` (the default: documents and media), `comments`, `notes` or `discussions`. Each kind needs its module (else `404 module_disabled`) and follows its own service's rules: comments and notes need what reading them needs (a person with `content:read`, or a token with `content:write`), discussions `discussions:read` (a token: `discussions:write`). Anonymous callers get `401`.

```text
GET  …/trash/:dataset?kind=comments&q=&page=&pageSize=&order=
→ { kind, items: [TeamItem], total, page, pageSize, pages, sort: "deletedAt", order }
TeamItem: {
  id, kind: "comment" | "note" | "discussion" | "post", title, on: { id, type?, title } | null,
  author, deletedAt, deletedBy, expiresAt, can: { restore, purge }
}

POST …/trash/:dataset/restore  { "kind": "notes", "id": "note-…" }
→ { id, ok, kind }
POST …/trash/:dataset/restore  { "kind": "comments", "ids": [...] }
→ { results: [{ id, ok, error? }] }
POST …/trash/:dataset/purge  { "kind": "comments", "id": "cmt_…", "dryRun"?: true }
→ { kind, purged, placeholder, id, ok, dryRun? }
POST …/trash/:dataset/purge  { "kind": "notes", "id": "note-…" }
→ { kind: "note", purged, id, ok }
POST …/trash/:dataset/purge  { "kind": "discussions", "id": "dsc_…" }
→ { kind: "discussion", purged, posts, id, ok }
POST …/trash/:dataset/purge  { "kind": "discussions", "ids": [...] }
→ { results: [{ id, ok, error? }] }
```

- **No dry run of a restore:** `dryRun` answers `400 dry_run_unsupported` for these kinds.
- **What is listed:** what the caller may restore. Comments: their own (a project admin: everyone's), each with the document it is on. Notes: their own deleted notes (a project admin: also the shared ones); someone else's personal note never. Discussions: discussions and replies (`kind: "post"`, `on` is the discussion), their own (a project admin: everyone's). Discussions belong to the project, so every dataset's Trash lists them.
- **`title`**: a note's or a discussion's title; the start of a comment's or a reply's text, with mentions as names.
- **Restore**: the author, or a project admin for any comment or discussion and for a shared note. A comment goes back into its thread, a note with its links (its cancelled reminders stay cancelled), a discussion with its replies, a reply into its discussion. Errors are the service's own: `comment_not_yours`, `comment_not_trashed`, `comment_purged`, `discussion_not_trashed`, `note_not_yours`, `404 not_found`.
- **Purge** deletes for good, at once. It cannot be undone, not even from a backup or snapshot. `can.purge` says who may:
  - **Comments**: project admins. A first comment with replies keeps its place, without its text, and leaves the Trash (`409 comment_purged` on a second purge). It also holds against later snapshot restores and copies.
  - **Notes**: the people who may restore the note. Its author, or a project admin for a shared note; someone else's personal note never (`404 not_found`). The note goes with its history and the private files only it used. `403 note_not_yours` for anyone else.
  - **Discussions**: the people who may restore it. A discussion goes with all its replies and their files (`posts` counts them); a reply alone with its files. Its author, or a project admin; `403 comment_not_yours` for a reply of someone else, `404` for a discussion someone else deleted.
  - The activity log records `comment.purged`, `note.purged` (shared notes only), `discussion.purged` and `discussion.post_purged`. Agents and tokens get `403 studio_only`.
- `q` searches the titles, what they are on and the ids. `id`, `type`, `deletedBy`, `from`, `to`, `as` and `sort` apply to documents only.

## Releases

Content releases and scheduled publishing. Routes need a token or a session (`401` for anonymous callers) and answer `Cache-Control: private, no-store`. Guide: [Releases and scheduled publishing](../../guides/releases.md).

These routes read releases. Releases and their versions change through the [Actions API](../mutations-and-actions.md#release-actions):

- `sanity.action.release.create`, `edit`, `publish`, `schedule`, `unschedule`, `archive`, `unarchive` and `delete`;
- `separe.action.release.revert`;
- the version actions `sanity.action.document.version.create`, `discard`, `replace` and `unpublish`.

Document schedules (one document, no release) stay on `/schedules`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/releases/:dataset` | `content:read` | `{ releases, counts }`, each release with `documentCount` and `perspective`. `?state=active,scheduled` filters. |
| GET | `/p/:projectId/v1/releases/:dataset/:id` | `content:read` | The release with `documents: [{ id, type, action, rev, status: "new" \| "changed" \| "unpublish", outdated, title, published, hasDraft, previousRev, publishedRev, updatedAt }], people, revertOf, revertedBy`. |
| POST | `/p/:projectId/v1/releases/:dataset/:id/summary/draft` | `content:read` + `ai:use` | Draft the release's [summary](../../guides/releases.md#release-summary) with the project's AI model. Nothing is stored. |
| GET | `/p/:projectId/v1/releases/:dataset/:id/validation` | `content:read` | Publish report: `{ valid, documents: [{ id, type, action, valid, errors, warnings }], error? }`. Versions are validated with the other versions applied. |
| GET | `/p/:projectId/v1/releases/:dataset/:id/documents/:docId` | `content:read` | One version: `{ document, published, draft, base, diff: [{ path, op, before, after }], validation, action, rev, baseRev }`. |
| GET | `/p/:projectId/v1/releases/:dataset/documents/:docId` | `content:read` | The releases (any state) holding a version of the document, and its pending or failed schedules (the editor's release picker). |
| GET | `/p/:projectId/v1/releases/:dataset/membership` | `content:read` | `{ documents: { <id>: [{ releaseId, title, state, publishAt, action, waiting? }] }, schedules: { <id>: [{ id, action, runAt, waiting? }] } }` for open releases (list badges). |
| GET | `/p/:projectId/v1/schedules/:dataset` | `content:read` | `{ schedules }`; `?documentId=`, `?state=scheduled,failed`. Schedules of documents you may not read are left out. So are those of deleted documents when your role or token reads only some types. |
| POST | `/p/:projectId/v1/schedules/:dataset` | `content:publish` | `{ documentId, action?: "publish" \| "unpublish", at, timezone?, correction?, reviewException? }` → `201` schedule. |
| DELETE | `/p/:projectId/v1/schedules/:dataset/:id` | `content:publish` | Cancel a scheduled, waiting or failed schedule. |

- **GET `/p/:projectId/v1/releases/:dataset`**: one [page](../http-api.md#paged-lists), with `sort` `created` (the default), `title`, `state`, `publishAt` or `publishedAt`. `counts` has the number of releases per state in the whole dataset.
  - `?overview=true` adds to each release of the page `contents: { new, changed, unpublish, titles }` (the first three titles) and `check: { valid, invalid, reviews, error? }`. `invalid` counts the documents with errors, `reviews` those that only wait for a review. `check` is `null` for a published or archived release. It validates every open release of the page, so ask for it only when you show it.
- **GET `/p/:projectId/v1/releases/:dataset/:id`**: `people` has `createdBy`, `scheduledBy` and `publishedBy` by name. `revertOf` is the release that this one reverts and `revertedBy` the newest release that reverts this one, each `{ id, title, state }` or `null`.
  - In a published release, `status` says what the release did: `new` is a document it published for the first time.
- **GET `/p/:projectId/v1/releases/:dataset/:id/documents/:docId`**: `diff` compares with `base`: the published document, or for a published release what was live before it (`null`: nothing was).
- **POST `/p/:projectId/v1/releases/:dataset/:id/summary/draft`**: `{ draft: { releaseId, text, unreadable, documents, moreDocuments, model, draftedAt } }`.
  - It reads the versions with your access. `unreadable` counts the versions you cannot read; their content is never sent, and the text ends with a sentence that says how many.
  - At most 60 documents go to the model (`moreDocuments` counts the rest), each with up to 10 changed fields.
  - Store the edited text with `sanity.action.release.edit` (`metadata.summary`).
  - Refusals: `422 release_empty`, `403 ai_forbidden`, `403 ai_disabled`, `403 ai_agent_disabled` (the actions agent is off), `402 ai_budget_exceeded`, `404 module_disabled` (the `ai` module is off), `502 agent_output_invalid`.
- **GET `/p/:projectId/v1/schedules/:dataset`**: an unknown `state` is `400 bad_request`. `plannedBy` is whose right the schedule runs with.
- `waiting` of a release or a schedule: `null`, or `{ since, code, message, hint }` when its time passed and nothing ran, because [whoever planned it may not publish it](../../guides/releases.md#whose-right-it-runs-with).
- **POST `/p/:projectId/v1/schedules/:dataset`**: `publish` publishes the draft as it is at that time.
  - Types with `options.schedule: false` answer `422 scheduling_disabled` ([Type options](../schema/types.md#type-options)).
  - A publish before the draft's [embargo](../../guides/drafts-and-publishing.md#embargoes) time answers `409 embargoed`.
  - **`correction`** (optional, with `publish`): `{ "kind": "correction" | "update" | "clarification", "text": "…" }`, a note for readers ([Corrections and updates](../../guides/drafts-and-publishing.md#a-note-with-a-schedule-or-a-bulk-publish)).
    - It goes to the top of the draft's corrections log now, dated `at`, and the answer carries it as `correction`.
    - Every check of the schedule runs first, so a refused schedule adds no note.
    - A type without a log answers `422 corrections_not_enabled`. A bad note, or a note with `unpublish`, answers `400 invalid_correction`.
    - Writing the note needs `content:write` too.

A release:

```text
{ id, title, description, releaseType, state: "active" | "scheduled" | "published" | "archived",
  publishAt, timezone, reverts, publishedAt, publishedBy, transactionId, archivedAt, error,
  perspective, documentCount, createdBy, scheduledBy, createdAt, updatedAt,
  summary: { text, unreadable, draftedAt, draftedBy, model, updatedAt, updatedBy } | null }
```

- `error` holds the last failed publish (`{ code, message, at, details? }`) until the release changes.
- `scheduledBy` is who scheduled it last, or `null`; a failed scheduled publish is emailed to them ([Emails reference](../emails.md#scheduled-publish-failed)).
- Times are ISO 8601 UTC. `timezone` is an IANA name kept for display.

Schedule a release:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/actions/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "actions": [{
      "actionType": "sanity.action.release.schedule",
      "releaseId": "r3f9c1a2b7d",
      "publishAt": "2026-12-01T09:00:00+01:00",
      "timezone": "Europe/Bratislava"
    }]
  }'
```

## Publishing calendar

What is scheduled, planned and published in a dataset, by day ([Publishing calendar](../../guides/calendar.md)). They need a token or a session (`401` for anonymous callers, except the feed address) and answer `Cache-Control: private, no-store`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/calendar/:dataset` | `content:read` | The entries of a range. |
| POST | `/p/:projectId/v1/calendar/:dataset/reschedule` | the write behind the entry | Move an entry. `dryRun` checks only. |
| POST | `/p/:projectId/v1/calendar/:dataset/plan` | `content:write` on the type | Create a planned draft → `201`. |
| GET | `/p/:projectId/v1/calendar-feed/:secret.ics` | the secret | A private iCal feed. |
| GET | `/v1/projects/:projectId/calendar/feeds` | `content:read`, a person | `{ feeds }`: your feeds in the project. |
| POST | `/v1/projects/:projectId/calendar/feeds` | `content:read`, a person | Make a feed → `201 { feed, url }`. |
| GET | `/v1/calendar/feeds` | a person | `{ feeds }`: your feeds in every project. |
| DELETE | `/v1/calendar/feeds/:id` | its owner | Revoke a feed. |

**GET `/p/:projectId/v1/calendar/:dataset`**

The range (a bad one is `400 invalid_calendar_range`):

- `from` and `to`: days as `YYYY-MM-DD`, both inclusive, at most 400 days.
- or `within`: `today`, `tomorrow`, `this_week`, `next_week`, `this_month`, `next_month`, `this_year`, `next_<N>_days`, `last_<N>_days` (weeks start on Monday).
- Neither: today and the next 30 days.
- `tz`: the IANA time zone the days are cut in. Default: the project's time zone, else UTC.

The filters. Each takes a comma-separated list ("any of"); they combine with "and":

- `type`: document types.
- `status`: `planned`, `scheduled`, `failed`, `published`.
- `kind`: `publish`, `unpublish`, `release`, `planned`, `published`, `embargo` (an embargoed draft at its embargo time; it does not move).
- `author`: user ids, or `@me` (the caller, when the credential acts for a person).
- `site` and `lang`: documents that belong to no site in particular, or are not per language, match every value.
- `release`: release ids. Keeps each release and the documents in it.
- `view`: the id of a [saved database view](datasets.md#saved-views). Keeps only the documents its filters match.
- `limit`: entries to return (default 1000, at most 5000). Or `page` and `pageSize` (default 50, at most 5000): one page of the entries, with `page`, `pageSize` and `pages`; `days` still counts the whole range.

The answer:

```text
{
  range: { from, to, timezone, today },
  entries: [{
    id, kind, status, at, date, allDay, title, type, typeTitle, documentId, releaseId, releases, lang, sites,
    authors, field, documentCount?, error?,
    can: { reschedule, reason? }
  }],
  days: { "2026-12-01": 2 },
  emptyDays: ["2026-12-02"],
  planning: [{ type, title, field, fieldType }],
  total, truncated
}
```

- `id`: `schedule:<scheduleId>`, `release:<releaseId>`, `planned:<documentId>`, `published:<documentId>` or `embargo:<documentId>`.
- `at` is an ISO instant in UTC; `date` is its day in the time zone. `allDay` entries come from a `date` field.
- `field`: the date field behind a planned, a published or an embargo entry. `null` for a published entry that shows at its last publish.
- `authors`: user ids from the document's top-level `user` fields, plus who made the schedule or the release.
- `can.reschedule`: whether the caller may move the entry; `can.reason` says why not.
- `emptyDays`: days from today on with no `publish`, `release` or `planned` entry, after the filters.
- `planning`: the types the caller may plan a draft of.
- Types and documents the caller may not read are left out, private ones included.

**POST `/p/:projectId/v1/calendar/:dataset/reschedule`**

Request:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/calendar/production/reschedule" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "entry": "planned:winter-content-plan", "to": "2026-12-04", "dryRun": true }'
```

Response:

```text
{ "dryRun": true, "entry": "planned:winter-content-plan", "kind": "planned",
  "from": "2026-12-01", "to": "2026-12-04", "date": "2026-12-04", "field": "plannedFor", … }
```

- Body: `{ entry, to, timezone?, dryRun? }`. `?dryRun=true` works too.
- `to` takes three forms:
  - a day, `2026-12-04`: the entry keeps its time of day;
  - a local time, `2026-12-04T09:00`, in `timezone` (default: the project's time zone);
  - an instant, `2026-12-04T09:00:00Z`.
- What runs:
  - `schedule:<id>`: the schedule moves. Needs `content:publish` on the type and a future time. A failed schedule is pending again.
  - `release:<id>`: a scheduled release stays scheduled (`content:publish`, every document in the caller's scope, a valid release). An active release only changes its planned time (`content:write`).
  - `planned:<documentId>`: the draft's planned date field is set (`content:write` on the type). A `date` field takes the day.
  - `published:<documentId>`: `422 calendar_entry_fixed`.
- The answer: `{ dryRun, entry, kind, from, to, date, timezone }` with `schedule`, `release`, or `field`, `documentId` and `validation`.

**POST `/p/:projectId/v1/calendar/:dataset/plan`**

- Body: `{ type, date, title?, lang?, site?, attributes?, timezone?, dryRun? }`.
- `date`: a day, or a local time or an instant as above. A `datetime` field gets 09:00 in the time zone when only a day is given.
- `title` fills the type's title field. `attributes` sets other fields, as in a create action.
- The type needs a planned date ([Type options](../schema/types.md#type-options)). Singletons, form types and taxonomies answer `422 calendar_type_not_plannable`.
- The answer: `{ dryRun, documentId, type, field, value, date, timezone, entry, transactionId, validation }`.

**Feeds**

- A feed belongs to a person. A token, an OAuth grant or an agent gets `403 calendar_feed_people_only`.
- `POST` takes `{ dataset?, name?, filter? }`. The answer's `url` holds the secret. It is shown once: Separe stores a hash.
- A feed is `{ id, projectId, projectName, dataset, name, prefix, filter, createdAt, lastUsedAt, active }`. `prefix` is the start of the secret. `active` is `false` when the feed's project no longer exists.
- The Studio lists and revokes a person's feeds in the calendar's **Subscribe** dialog.
- At most 10 feeds per person and project (`409 too_many_calendar_feeds`).

**GET `/p/:projectId/v1/calendar-feed/:secret.ics`**

- Answers `text/calendar` (RFC 5545) with the last 30 days and the next 365.
- It runs as the feed's owner, with the access they have at that moment and the feed's filter.
- An unknown or revoked secret, another project, an owner who left the project or whose account is disabled: `404 not_found`.
- The request log stores the path with the secret replaced.

## Preview links

Links that show a draft, a release or files to someone without an account, on a read-only page of the server ([Preview links](../../guides/preview-links.md)). The project's Who can share (`share` in the settings) decides who makes links: a caller it leaves out gets `403 preview_sharing_not_allowed`. While it is `nobody`, the public page answers as for a link that does not exist.

The management routes need a token or a session with `preview:share` in the link's dataset, and read access to what the link shows. They answer `Cache-Control: private, no-store`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/preview-links` | `preview:share` | `{ links, canCopy }`, one page. |
| POST | `/v1/projects/:projectId/preview-links` | `preview:share` | Make a link → `201 { link, url, shownOnce }`. |
| GET | `/v1/projects/:projectId/preview-links/:id` | `preview:share` | `{ link }`. |
| PATCH | `/v1/projects/:projectId/preview-links/:id` | `preview:share` | Change the label, the expiry or the downloads → `{ link }`. |
| DELETE | `/v1/projects/:projectId/preview-links/:id` | `preview:share` | Revoke → `{ link }`. |
| POST | `/v1/projects/:projectId/preview-links/revoke` | `preview:share` | Revoke several → `{ revoked, links }`. |
| GET | `/v1/projects/:projectId/preview-links/settings` | `preview:share` | The settings. |
| PATCH | `/v1/projects/:projectId/preview-links/settings` | `admin` | Change the settings. |
| GET | `/preview/:token` | the link | The page of the document, the release or the files. |
| GET | `/preview/:token/:documentId` | the link | One document of a release, or the page of one file (its number). |
| GET | `/preview/:token/file/:file` | the link | One file of a link that shares files, or all of them (`all.zip`). |

A link:

```text
{ id, projectId, dataset, target: { kind: "document" | "release" | "files", id, type, title }, destination: "cms",
  label, status: "active" | "expiring" | "expired" | "revoked" | "suspended",
  createdBy: { id, userId, name }, createdAt, updatedAt, expiresAt,
  revokedAt, revokedBy, revokedReason, lastOpenedAt, openCount,
  files: { shared, count, private, ids? } | null, allowDownload, downloadCount,
  url, urlState: "available" | "not_stored" | "not_yours" }
```

- `status`: `expiring` ends within 24 hours. `suspended`: the person who made the link no longer reads this content, so it does not open.
- `revokedReason` is `revoked` (someone revoked it) or `target_deleted` (what it showed was deleted); `null` for a link that is not revoked.
- `files` is there for a link of files: how many were shared, how many the page shows now, how many of them are private, and their `ids` when the answer is one link. `target.id` is then the first file, and `target.title` names it (`hero.png and 2 more`). `allowDownload` and `downloadCount` are `null` for the other kinds.
- `url` is set while `urlState` is `available`: the caller made the link, or reads every type of the dataset, and the server keeps links encrypted (`SEPARE_SECRET_KEY`). `not_stored`: the server showed the link once. `not_yours`: only its maker copies it.
- `destination` is always `cms`: the page of this server.

**GET `/v1/projects/:projectId/preview-links`**

One [page](../http-api.md#paged-lists) of the links the caller may manage: those in datasets where it has `preview:share`, whose document, release or files it reads.

- `dataset`: one dataset.
- `document`, `release` or `file`: the links of one target; `file` finds every link the file is in. More than one of them is `400 bad_request`.
- `status`: one or more statuses, separated by commas. An unknown one is `400 bad_request`.
- `q`: text in the label, the target's title or the maker's name.
- `sort`: `createdAt` (the default, newest first), `expiresAt`, `lastOpenedAt`, `openCount`, `label`, `target` or `status`.
- `canCopy` in the answer: whether the server keeps links, so `url` can be read again.

**POST `/v1/projects/:projectId/preview-links`**

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/preview-links" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "document": "editing-in-two-passes", "label": "Jana, legal", "expiresInDays": 7 }'
```

- `document`, `release` or `files`: what to share, exactly one of them. A document shows its draft, else its published version.
- `files`: 1 to 100 asset ids of the dataset's media library. The caller must read each of them: a missing file, and a private one without the grant, are `404 not_found`. The list cannot be changed later.
- `allowDownload`: files only, default `true`. With `false` the page shows the files, and downloads answer `403`.
- `dataset`: default the project's default dataset.
- `label`: for whom; one line, up to 120 characters.
- `expiresInDays` (a whole number) or `expiresAt` (an ISO 8601 time): default the project's default expiry. Beyond the project's maximum: `400 invalid_preview_link` with `details.maxExpiryDays` and `details.latest`.
- `shownOnce: true` in the answer: the server does not keep links, so `url` cannot be read again.
- A document of a private type: `400 invalid_preview_link`. A release while the project does not share releases: `403 preview_releases_disabled`. A missing target: `404 not_found` or `404 release_not_found`.
- At most 25 valid links per target and 2,000 per project (`409 too_many_preview_links`).
- A caller the project's Who can share leaves out: `403 preview_sharing_not_allowed`, with `details.share` (`nobody` or `admins`).

**PATCH `/v1/projects/:projectId/preview-links/:id`**

`{ label?, expiresInDays? | expiresAt?, allowDownload? }`. The maximum counts from now. An expired link gets a new end and opens again, at the same address. A revoked link answers `409 preview_link_revoked`.

**POST `/v1/projects/:projectId/preview-links/revoke`**

`{ "ids": ["plk_…"] }`, 1 to 200 ids. Every id must be a link the caller may manage, else nothing changes (`404 preview_link_not_found`). Deleting a document, a release or the last file of a link revokes its links.

**The settings**

```text
{ settings, effective: { share, defaultExpiryDays, maxExpiryDays, releases, retentionDays },
  defaults, ranges, limits: { perTarget, perProject, label, files }, canCopy, canManage, canShare }
```

- `settings` is what the project stores, `effective` what applies.
- `share`: who makes links, `"editors"` (the default: every holder of `preview:share`), `"admins"` (project admins only) or `"nobody"` (no new links, and the links made do not open). `canShare`: whether the caller may make a link now.
- `PATCH` merges `{ share?, defaultExpiryDays?, maxExpiryDays?, releases? }`. An agent's `share` other than `"nobody"` waits for a person's approval. `null` puts a setting back to its default; `dryRun: true` checks only. `retentionDays` is read only here: change it on [Data retention](#data-retention) (`previewLinks`).
- The numbers are 1 to 365 days, and the default expiry is at most the maximum (`400 invalid_preview_link_settings`).
- These settings change only here: `settings.previewLinks` in `PATCH /v1/projects/:projectId` is refused (`400 bad_request`) with a hint that names this route ([Settings: one rule](projects.md#settings-one-rule)).

**GET `/preview/:token`**

The public page, as HTML. It needs no credential: the token in the path is one.

- `?lang=<locale>` chooses the language of localized fields.
- `200`: the page. `410`: the link expired, or is no longer available (revoked, its target deleted, its release published or archived, its maker without access, releases turned off). `404`: no such link; a malformed token, an unknown one and a link of a project whose Who can share is `nobody` are the same page.
- `429`: more than 30 wrong addresses in a minute from one network. A valid link still opens.
- Headers: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow, noarchive`, `X-Frame-Options: DENY`, and a Content Security Policy without scripts, frames or forms.
- The request log stores the path with the token replaced. Each open raises the link's `openCount` and sets `lastOpenedAt`.
- `/preview/:token/:documentId` opens one document of a release link. A document that is not in the release is `404`.

**GET `/preview/:token/file/:file`**

The files of a link that shares files. The link is checked on every request, with the same `404`, `410` and `429` pages as above.

- `:file` is the number of the file on the page. A deleted file keeps its number, so the others do not move. A number that is not in the link is `404`.
- Without a query: the file as the browser shows it, images as a WebP of at most 1,800 px. `?size=thumb` is the small preview. `?dl=1` downloads the original.
- `all.zip`: every file as one ZIP. Above 1 GB together: `413`. `503` with `Retry-After` while the server already sends 4 archives, or 2 of this link.
- `403`: a download from a link that does not allow them.
- A PDF opens inline from the link's own page. From another address it downloads, or leads to the page when downloads are off (unless the project sets `media.inlinePdf`).
- Headers: `Cache-Control: private, no-store` (previews `private, no-cache` with an `ETag`), `Cross-Origin-Resource-Policy: same-origin`, `X-Robots-Tag`, `Referrer-Policy` and `X-Frame-Options` as on the page, and the [content types and policies of `/files`](../../self-hosting/security.md).
- `downloadCount` rises with each `?dl=1` and each archive.

## Document access

Restrict a document to chosen people, or lock it so that only chosen people change it, at a level ([Sharing and locking a document](../../guides/access-control/document-sharing.md)). A restricted document is private, and anyone not on its list gets `404` for it on every route. A locked document reads as before for everyone; writes by anyone not allowed to edit it answer `403 document_locked`.

Every route needs a signed-in caller (a session, or a token) with `content:read` in the dataset, and read access to the document. A project token without a person sees no restricted document. The answers carry `Cache-Control: private, no-store`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/access/:dataset` | `content:read` | `{ dataset, documents }`: the restricted and locked documents you may open, with your level. |
| GET | `/p/:projectId/v1/access/:dataset/:id` | `content:read` | Who may open and change the document. |
| GET | `/p/:projectId/v1/access/:dataset/:id/people` | full access | `?q=` → `{ people }`: members who may be added, at most 50. |
| PATCH | `/p/:projectId/v1/access/:dataset/:id` | `content:publish`, full access | Restrict, lock, add, remove, change levels, open or unlock. `?dryRun=1` answers without saving. |

`GET …/access/:dataset/:id` and `PATCH` answer the document's access:

```json
{
  "id": "pay-review",
  "type": "guide",
  "restricted": true,
  "locked": false,
  "generalAccess": "restricted",
  "own": true,
  "inheritedFrom": null,
  "people": [{ "userId": "u_…", "name": "Mira Novak", "email": "mira@example.com", "level": "edit" }],
  "level": "full",
  "canEdit": true,
  "canManage": true,
  "canRestrict": false,
  "canLock": false
}
```

- `generalAccess`: what everyone not on the list may do. `restricted`: nothing. `view` or `comment`: they read it (and comment with `comment`), but cannot change it; `locked` is then `true`. `null`: the document has no list.
- `own: false` with `inheritedFrom`: a page below a restricted or locked page, with the list of that page.
- `level`: yours. Project admins get `full`. `canEdit`: your level lets you change it (your role decides the rest).
- `unavailable`: why the document cannot have a list (a file, a note, a template, a form submission). `restrictUnavailable`: why it cannot be restricted (its type is always public); it can still be locked.
- `email`: only for callers who may change the list.

The list of `GET …/access/:dataset` has, per document, `id`, `type`, `own`, `inheritedFrom`, `level`, `restricted`, `locked`, `generalAccess` and `canEdit`.

The `PATCH` body:

```json
{ "generalAccess": "view", "add": [{ "user": "mira@example.com", "level": "edit" }], "remove": ["u_…"] }
```

- `restricted: true` restricts the document and gives you full access. It needs `content:publish` on the type, a type that can be private, and a person or a project admin.
- `generalAccess`: `restricted`, `view` or `comment`. `view` or `comment` locks the document; a document without a list gets one, with you at full access. The same permissions as restricting; a lock needs no private type and leaves the visibility as it is.
- `restricted: false` removes the list: a restricted document opens to every member and stays private; a locked document is unlocked. The answer of an unlock has `editBack: { count, names }`: the members who edit it again (up to five names).
- `add`: user ids or emails, each with `view`, `comment`, `edit` or `full`. A person on the list gets the new level.
- `remove`: user ids or emails.

Errors: [Document access error codes](error-codes/content-features.md#document-access-error-codes).
