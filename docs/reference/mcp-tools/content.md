---
updated: 2026-12-16
---

# MCP: content tools

The `content.read`, `content.write`, `content.publish` and `reviews` groups, templates and mentions of people.
How tools are grouped, toolsets, results, errors and paging are on the [MCP tools reference](../mcp-tools.md) page.

**On this page**

- [content.read](#contentread)
- [content.write](#contentwrite)
- [Templates](#templates)
- [Mentions of people](#mentions-of-people)
- [content.publish](#contentpublish)
- [Preview links](#preview-links)
- [Document access](#document-access)
- [Knowledge bases](#knowledge-bases)
- [reviews](#reviews)

## content.read

| Tool | Arguments | Returns |
|---|---|---|
| `get_translation_status` | `id?`, `type?`, `coverage?`, `page?`, `pageSize?`, `dataset?` | The translation overview, the matrix of a type or one group. |
| `get_dictionary` | `locale?`, `prefix?`, `q?`, `status?` | The UI dictionary. |
| `list_redirects` | `site?`, `q?`, `dataset?` | `{ redirects, settings, loops, chains, shadowed }`. |
| `list_terms` | see [Taxonomies: agents](../../guides/taxonomies.md#agents-mcp) | A taxonomy tree. |
| `get_page_tree` | `dataset?`, `root?`, `depth?`, `page?`, `pageSize?`, `lang?`, `types?` | The nested pages of a dataset. |
| `get_backlinks` | `id`, `dataset?`, `types?`, `perspective?`, `limit?`, `cursor?`, `includeTree?` | The documents that link to a document, and how. |
| `add_synced_block` | `pageId`, `original`, `field?`, `after?`, `before?`, `dryRun?`, `dataset?` | Put a synced block into a page's draft. A write: group `content.write`. |
| `list_synced_block_usages` | `id?`, `limit?`, `cursor?`, `dataset?` | The pages that show an original, or the originals with their use counts. |
| `unsync_block` | `pageId`, `key`, `field?`, `dryRun?`, `dataset?` | Replace a synced block with a copy of the original's blocks. A write: group `content.write`. |
| `list_profiles` | `q?`, `public?`, `page?`, `pageSize?`, `sort?`, `order?` | Profiles module: `{ profiles, definition }`. |
| `get_profile` | `user?`, `content?`, `dataset?`, `type?` | Profiles module: `{ profile, edit?, definition, content? }`. |
| `list_calendar` | see [Publishing calendar](collaboration.md#publishing-calendar) | Calendar module: what is scheduled, planned and published in a range. |
| `list_comments` | see [Comments](collaboration.md#comments) | Comments module: comment threads as you may read them. |
| `list_comment_notifications` | `unread?`, `page?`, `pageSize?`, `markRead?` | Your person's notifications ([Comments](collaboration.md#comments)). |
| `list_discussions` | see [Discussions](collaboration.md#discussions) | Discussions module: the project's discussions, pinned first. |
| `get_discussion` | `id`, `people?`, `history?` | Discussions module: one discussion with its numbered posts. |
| `list_mentionable_people` | `documentId`, `type?`, `q?`, `page?`, `pageSize?`, `dataset?` | The people you may [mention](#mentions-of-people) in a document. Needs `content:write`. |
| `list_templates` | `type?`, `dataset?` | The [templates](#templates) of a type. Needs `content:write`. |
| `list_views` | `kind?`, `type?`, `dataset?` | Saved views of a type, your saved filters, or your pins. |
| `query_view` | see below | The rows of a view, as you may read them. |
| `export_csv` | `id`, `allFields?`, `perspective?`, `lang?`, `view?`, `page?`, `block?`, `linked?`, `dataset?` | The rows of a view as CSV text. |
| `resolve_route` | `path`, `host?`, `site?`, `dataset?` | What is at a URL. |
| `get_document_urls` | `id`, `site?`, `preview?`, `lang?`, `includeToken?`, `dataset?` | The URLs of a document. |
| `get_release` | `id`, `documentId?`, `dataset?` | The release and its documents. |
| `validate_release` | `id`, `dataset?` | The publish report of a release. |
| `draft_release_summary` | `id`, `dataset?` | A draft of the release's summary, by the project's AI model. Open world. |
| `list_schedules` | `documentId?`, `state?`, `dataset?` | Single-document schedules. |
| `get_dataset` | `dataset?`, `detail?` | The dataset's detail. |
| `export_dataset` | see below | Counts and a download URL for a `.tar.gz` export. |
| `geocode_address` | `q`, `limit?`, `lang?` | Address search for map fields. Open world. |
| `check_preview` | `site?`, `path?`, `dataset?` | Checks each site's draft-mode route. Open world. |
| `decode_stega` | `text` | The document field behind stega-marked text. |
| `wait_for_changes` | `since?`, `timeoutSeconds?`, `perspective?`, `types?`, `ids?`, `dataset?` | A long poll for content changes. |
| `check_data_integrity` | see below | What stored documents hold that the schema does not describe. |
| `list_deleted_documents` | see below | The Trash. |
| `get_media_stats` | `months?`, `largest?`, `dataset?` | The storage overview of a dataset. |
| `list_similar_assets` | see below | Images that look like one image, or every image with a near-duplicate. |

Every tool in the table is read-only, except the two synced block tools and `list_comment_notifications` with `markRead`. `geocode_address` and `check_preview` are open world: they call other servers.

- **`get_translation_status`**: without `id` or `type`, the overview: the document-level i18n types and, with the translation module, the providers, glossary size, recent jobs and items in review. `type`: the matrix of a type, 20 translation groups per page. `id`: one group. `coverage: true` adds the coverage report.
- **`get_dictionary`**: with `lang`, the resolved messages, with the fallback chain applied. Without it, every entry (with `status` and `source`), its issues and `counts.new`. `status: "new"` lists only auto-registered keys nobody reviewed.
- **`list_terms`**: for large trees, `parent` returns one level and `q` searches.
- **`search_documents { knowledge: true }`** ([core](core-tools.md#core-tools)): searches the project's knowledge sources (Settings › AI; the default dataset when none are set), or one `dataset` ([Knowledge base: agents](../../guides/knowledge-base.md#agents-mcp)). It uses your own access and works with AI off.
  - Arguments: `q`, `dataset`, `types`, `pageSize` (1–25) and `docs`. `docs: true` adds up to 3 sections of the Separe docs (`docs: [{ path, title, heading, anchor, snippet, uri }]`; read one with `read_docs`). `docs` without `knowledge: true` is `400 bad_request`.
  - Returns `{ sources, hits: [{ id, dataset, type, typeTitle, title, snippet, score, matched, breadcrumb, studioUrl }], docs?, found, indexing? }`. `snippet` is plain text. `matched` is `words`, `typos` or `substring`. `score` compares hits of one dataset only.
  - Nothing found (`found: false`): `note` asks the agent to say it did not find it rather than answer from general knowledge, and the `hint` suggests other words and names the private types the credential was not granted, if any. `get_page_tree` does the same when it finds no pages.
- **`get_page_tree`**: the pages of tree types and of types with a `parent` reference. `depth`: 1–5. Returns `{ root (with ancestors), tree: [{ id, type, title, hasChildren, studioUrl, children? }], page, pageSize, total, pages, truncated }`.
  - The first level is paged with `page` and `pageSize` (default 100, at most 500); `total` counts its pages.
  - At most 500 pages per answer in all levels: `truncated: true` means a deeper level was cut. Ask again with that page as `root`.
  - `lang`: the tree of one language of a [translatable tree](../../guides/knowledge-base.md#translatable-page-trees) (default: the default locale).
- **`get_document { format: "text" }`** (a [core tool](core-tools.md#content-tools)): the page as `text`, each field under its label: Portable Text as Markdown, choices by their title, references by the page title, people by their label, lists joined. `people` maps each user id the page names to `{ name, avatar?, former? }`: the names members see for people in the project, `Member` for a project token unless the profile is public; never an email ([People in answers](../../guides/notion-style-pages/database-views.md#people-in-answers)). With `breadcrumb`, `ancestors`, `children`, `status`, `updatedAt` and `studioUrl`.
  - Mentions are written `@[Title](doc:<id>)` and links to documents `[text](doc:<id>)`, with the titles the caller may read. The same forms work when you write the field as Markdown.
  - [Rollups and formulas](../../guides/notion-style-pages/connected-pages.md#rollups-and-formulas) are in `properties` with `kind: "rollup"` or `"formula"`, their computed `value` and `returns`, and in `text` like any property. A rollup counts only the related documents you may read.
  - `backlinks: { total, top: [{ id, title, kind }] }`: how many documents link here, and the first ten.
  - `synced`: the page's [synced blocks](../../guides/notion-style-pages/connected-pages.md#synced-blocks), each `{ key, id, title, text }` with the original's body as Markdown, read with your access (`text: null` when you may not read it). `syncedIn`: for an original, how many pages show it.
  - `properties` lists the computed [inverse relations](../schema/field-types.md#inverse) with `kind: "inverse"` and `value: [{ _id, title }]`, also for types that are not Notion-style pages.
- **`add_synced_block`**: puts `{ _type: "syncedBlock", _ref: original }` into the page's rich text: at the end, or `after` / `before` a block `_key`. Writes the draft, strictly: a cycle (`synced_block_cycle`) is refused. The page and the original must be readable.
- **`list_synced_block_usages`**: with `id`, `{ id, total, next, pages: [{ id, title, type, status, blocks }] }`, the pages that show that original. Without `id`, `{ types: [{ type, field }], originals: [{ id, type, title, usedIn }], hint }`: `types` are the types an original of a [synced block](../../guides/notion-style-pages/connected-pages.md#synced-blocks) may have, with their rich-text body; a new original is `create_document` of one of them. Only documents you may read are listed and counted.
- **`unsync_block`**: [unsyncs](../../guides/notion-style-pages/connected-pages.md#unsync) the synced block with `_key` `key` in the page `pageId`: a copy of the original's blocks (as you read them, its draft first, each with a new `_key`) takes its place in the page's draft. Answers `{ page, field, key, original, copied, keys, transactionId }`; `dryRun: true` adds the copied `blocks` and writes nothing. `404 not_found` when the page has no such block (the hint lists its synced blocks), or when the original was deleted or you may not read it (nothing to copy).
- **`get_backlinks`**: the documents that point at `id`, newest change first: `{ id, total, next, backlinks: [{ id, type, title, icon, status, updatedAt, studioUrl, via }] }`.
  - `via` says how: `field` (a reference field), `mention` or `link` (in rich text, with the `block`, the `path` and a `snippet`), `extra` (a relation property of a note's own), `parent` (a child page, only with `includeTree: true`), `synced` (a synced block that shows it).
  - `perspective`: `drafts` (default) or `published`. `types` narrows the source types. `limit`: 1–200 (default 50); pass `cursor: next` for the next page.
  - Only documents the credential may read are listed. A target it may not read answers `not_found`.
  - Over HTTP: [`GET …/data/backlinks/:dataset/:id`](../http-api/documents.md#backlinks).
  - A Notion-style page also returns `icon`, `cover` (`{ asset }`) and `properties`: `[{ name, title, kind, value, text, options? }]`, the type's properties in order.
  - A page the credential cannot read answers `404 not_found` with a hint (wrong id, a private type not granted, a type or dataset outside its scope).
- **`list_profiles`**, **`get_profile`** (the `profiles` module; hidden while it is off): [user profiles](../../guides/profiles.md).
  - A project token sees the public fields of public profiles. With `admin` it sees every custom field.
  - A personal agent token or an OAuth connection acts as its person: it also sees the team fields, and `me` is that person.
  - `content: true` adds the author archive: `linked` documents that name the person in a `user` field, and `documents` that name the person or reference a linked document.
  - `definition.fields` lists the project's custom profile fields with their `audience`.
- **`list_views`**: saved views by `kind`: `documents` (the default), `activity`, `analytics` or `pin`.
- **`list_views`**, `kind: "documents"`: `{ views: [{ id, type, name, kind, columns, sort, filter, groupBy?, nested?, cover?, cardSize?, date?, endDate?, geo?, chart?, position, createdBy, updatedAt, default? }], header? }` in tab order. With `type`, `header` is the type's database header `{ cover?, description? }` (the same in every view). `kind` is the layout: `table`, `board`, `list`, `gallery`, `calendar`, `timeline`, `map`, `chart` or `record`. A type without saved views returns `default.<type>.table` and, when it has a groupable property, `default.<type>.board`. Without `type`: every saved view of the types you can read. See [Notion-style pages: views](../../guides/notion-style-pages/database-views.md#database-views).
- **`list_views`**, other kinds: `activity` and `analytics` return your saved filters `{ views: [{ id, kind, scope, name, query }] }`.
- **`list_views`**, `kind: "pin"`: your pins of the project, the places in the Studio's sidebar: `{ views: [{ id, target, kind, label, dataset?, position, available }], limit }` in sidebar order. `available: false`: the target is gone or no longer readable for you.
- **`upsert_view`** takes `kind` and the definition of that kind. Run it with `dryRun: true` first.
- **`upsert_view`**, `kind: "pin"`: `{ kind: "pin", target, name?, position?, dataset?, id?, dryRun? }`; `name` is the label in the sidebar. `target` is `doc:<type>/<id>`, `view:<type>/<view id>`, `place:<structure path>` or `tool:<id>` (`tool:<plugin>/<tool>`). The same target again returns the existing pin. With `id` (a pin's id or target) it moves or relabels that pin. At most 7 pins: the 8th is `pin_limit`. See [Pins](../http-api/datasets.md#pins).
  - `documents`: `{ id, type, name, layout?: "table" | "board" | "list" | "gallery" | "calendar" | "timeline" | "map" | "chart" | "record", columns?, sort?, filter?, groupBy?, nested?, cover?, cardSize?, date?, endDate?, geo?, chart?, template?, personal?, position?, dataset? }`. `template` is a template of the type that the view's **New** starts from ([Templates](#templates)). The stored view shows the layout as `kind`. Any document type, not only Notion-style ones.
    - A list shows the title and its `columns`; a gallery shows cards with the `cover` image field (`"none"`: no images; left out: the type's preview image) in `cardSize` `small`, `medium` (default) or `large`.
    - a `calendar` needs `date` (a top-level date or datetime field, or `_createdAt` / `_updatedAt`); a `timeline` needs `date` (the start) and takes `endDate`; a `map` needs `geo` (a geopoint field); a `chart` needs `chart: { by, sum?, type?: "bar" | "line" }` (`by`: a select or text field, a boolean, a reference or list of references, a list of strings, the status, or a date by month; `sum`: a number field); a `record` view fills in its `columns` (the type's own fields, not hidden, read-only or computed) and creating with it needs `content:write` (create documents with `create_document`).
    - A view has no `header`: the cover and description belong to the type (`call_api` `PATCH …/types/<type>/header`, below). `header` answers `view_invalid` at `header`.
    - A layout's own key on another layout (`cover` on a table, `date` on a board) is `view_invalid` at that key.
  - `activity`, `analytics`: `{ name, query }`. The same name again replaces its query; with `id` the name and the query of that filter are replaced.
  - Errors: `view_invalid` with `details.path` and a hint; a filter with unknown parameters is `400 bad_request` with the allowed ones.
- **The database header** is the cover image and description above every view of a type, one per type and dataset ([The database header](../../guides/notion-style-pages/database-views.md#the-database-header)). It has no tool of its own. Use `call_api`:

  ```json
  { "name": "call_api", "arguments": {
    "method": "PATCH",
    "path": "/v1/projects/<project>/datasets/<dataset>/types/<type>/header",
    "body": { "description": "…" },
    "dryRun": true
  } }
  ```

  - Only the keys you pass change. `cover` is an image asset id (`null` removes it). `description` is plain text of at most 2,000 characters (`null` removes it so the type's description shows; `""` shows none).
  - Returns `{ type, header, updatedAt, updatedBy, changed, dryRun? }`.
  - Needs `content:write` on the type. A type you cannot read is `not_found`.
- **Linked views**: a `databaseView` block in rich text names a view ([Linked views](../../guides/notion-style-pages/database-views.md#linked-views)).
  - Write it with `create_document` or `edit_document`, as a block or as a Markdown line:

    ```text
    { "_type": "databaseView", "view": "<view id>" }
    [databaseView: query_view { "id": "<view id>" }]
    ```

  - `get_document { format: "text" }` shows the Markdown line. Read the rows with `query_view { id }`, as you may read them.
  - The block may carry its own `filter`, `sort` and `filterMode`. The Markdown line carries them as `linked`, and names the page and the block's `_key` as `page` and `block`.
  - A filter value `"@page"` is the page the block sits in. Read the rows as the page shows them with `query_view { id, pageId: "<page id>", block: "<_key>" }`, or pass `linked` yourself.
  - A view with `"@page"` read without `page` answers `view_needs_page`. A page you cannot read answers `404`.
- **`query_view`** `{ id, cursor?, limit?, perspective?, group?, lang?, view?, expand?, collapse?, where?, params?, range?, page?, block?, linked?, dataset? }`: the rows of a view. The view runs as GROQ-lite with your access.

  ```text
  { view, rows: [{ _id, title, icon, subtitle?, media?, values, group?, status }],
    next, total, groups?, warnings?, people?, groq }
  ```

  - Values are as stored: a person is a user id. `people` labels the ones in the answer (`{ name, avatar?, former? }`, never an email).
  - `title`, `subtitle` and `media` follow the type's preview. A gallery's `media` is its cover field.
  - `where` (a GROQ-lite filter, with `params`) narrows the view further.
  - `groq` is the page as one GROQ-lite query (`{ query, params, exact, dynamic? }`), for a website ([HTTP API: saved views](../http-api/datasets.md#saved-views)). `"@me"` and relative dates resolve for you, today (`dynamic: true`).
  - Page with `cursor` (the previous `next`). `group` returns one board column (`null`: no value). `view` runs an unsaved definition.
  - A nested view (`nested: true`, tree types) returns the rows in page-tree order with `parent`, `depth`, `children`, `expanded` and `context`. Only the top level is expanded (with filters, the ancestors of matches too). `expand: "all"` or ids, and `collapse` ids, change that. Paging runs over the visible rows.
  - Calendar and timeline views take `range: { from, to, tz? }` (days, inclusive, at most 400). Their rows carry `start` (and `end`). Map rows carry `point: { lat, lng }`. These three list only documents with a date or location, answer `missing` (the matching documents without one) and take `limit` up to 1,000.
  - A chart view answers `chart: { by, measure, sum?, type, buckets: [{ value, label, count, sum? }], total, other? }` over every matching document. Read the numbers there (`limit: 1`).
  - `404 view_not_found` for an unknown view or a type outside your read scope.
- **`export_csv`**: `{ csv, rows, truncated }`. With `default.<type>.table` and `allFields: true`, a whole type. The text is cut at 1 MB (`truncated: true`). See [CSV import and export](../../guides/csv.md).
- **`resolve_route`**: a document, archive, root or app route, a redirect, or `404` ([Resolving URLs](../../guides/urls-and-routing.md#6-resolving-urls)).
- **`get_release`**: with `documentId`, that version with the published and draft documents, a field `diff` and validation.
- **`validate_release`**: every version validated with the others applied, plus reference integrity and URL conflicts.
- **`draft_release_summary`** (toolset `releases`, `ai` module, `ai:use`): `{ releaseId, text, unreadable, documents, moreDocuments, model, draftedAt }`. Read-only and not idempotent: each call is a model call on the project's budget. Versions you cannot read are counted in `unreadable` and named nowhere. Store the edited text with `run_document_actions` (`sanity.action.release.edit`, `metadata.summary`). `get_release` returns the stored `summary`. See [Release summary](../../guides/releases.md#release-summary).
- **`get_dataset`** `{ dataset?, detail? }`: the same answer as [`GET …/datasets/:name`](../http-api/datasets.md#dataset-details). `access` and `operations` are summaries; `detail: true` returns them whole.
  - `dataset` (id, visibility, created, default), `urls` and a `client` snippet.
  - `documents` (published, drafts, versions in open releases, and `types`, largest first), `assets` (count and bytes), `history` (revisions, transactions, retention), `lastWrite` and `storage`.
  - `requests`: the last 7 days without Studio traffic. Needs `analytics:read`.
  - `access`: tokens, roles, CORS and webhooks, for admins.
  - `operations`: route, MCP tool, permission, `allowed` and `reason`.
- **`export_dataset`** `{ ids?, query?, references?, types?, drafts?, assets?, comments?, archive?, inline?, dataset? }`: the one archive format, for a whole dataset or a selection. Same as [`GET …/export`](../http-api/datasets.md#backups-and-data-ops). Guide: [Move documents to another project](../../self-hosting/backups-and-migration.md#move-documents-to-another-project).
  - `ids`: document ids (published ids; the draft comes along) and asset ids. `query`: a GROQ-lite query; every `_id` in its result is selected, and it runs as you. `references: "direct"` adds the documents they reference (one level).
  - A selection carries only the media its documents use. `types` and `drafts: false` narrow it; `assets: false` leaves the files out.
  - The download URL is authenticated (send the same Bearer token). A custom role's read scope limits the types.
  - `archive: true` also returns the `.tar.gz` as `base64` (at most 20 MB, else `413 too_large`). Pass it to `import_archive` in another project.
  - `inline: true` also returns the NDJSON of small exports (≤ 1 MB).
  - `comments: true` adds the documents' comments (private).
- **`geocode_address`**: for map (`geopoint`) fields, through `GET /v1/geocode`. `limit`: 1–10. Returns `{ results: [{ lat, lng, address, type? }], cached }`.
- **`get_document_urls`**: the published URL of a document in every language. Empty when the type has no URL pattern.
  - With `preview: true`: where it shows up and its draft-mode URLs, `{ id, type, targets: [{ site, label, lang, path, pageUrl, previewUrl, reason? }], draftMode? }`. See [visual editing](core-tools.md#visual-editing).
  - `includeToken: true` adds a 5-minute draft-mode token: `{ token, expiresAt, method: "POST", field: "secret" }`.
  - Without a preview secret: `preview_secret_missing`. For credentials limited to some document types: `preview_not_allowed`.
- **`check_preview`**: calls each site's draft-mode route the way Presentation does. Same as [`POST …/preview/:dataset/check`](../http-api/querying.md#preview-and-visual-editing).
  - Returns `{ ok, checks: [{ site, label, url, status, httpStatus?, response?, notRunning?, message, hint? }], docs }`.
  - `status` is one of `ok`, `invalid_secret`, `not_found`, `method_not_allowed`, `site_error`, `unreachable`, `blocked`, `no_preview_url` or `no_secret`.
  - `notRunning: true` comes with `unreachable` when a loopback address refused the connection: the website is not running.
- **`decode_stega`**: returns `{ cleaned, sources: [{ projectId, dataset, id, type, path }] }`, the visible text and the document field behind each stega-marked string.
- **`wait_for_changes`**: a long poll of the [live content API](core-tools.md#live-content). Returns `{ events, cursor, timedOut, restart? }`.
  - `timeoutSeconds`: 1–55, default 25.
  - `perspective`: `drafts` (the default), `published` or `raw`.
- **`check_data_integrity`** `{ id?, type?, kinds?, limit?, cursor?, details?, values?, documents?, moveTargets?, dataset? }`: what stored documents hold that the schema does not describe ([Data integrity](../../guides/data-integrity.md#for-agents)).
  - Without `id`: the report of the dataset or of one `type`. `{ scanned, affected, issues, kinds, severities, types, referencesChecked, documents, next }`.
  - With `id`: both stored versions of one document, with the stored values.
  - With `documents`: checks JSON you are about to write. `moveTargets: true` adds the empty fields that accept each unknown value.
  - Each issue: `{ kind, severity, path, keyedPath, code, message, hint, fix }`.
- **`list_deleted_documents`** `{ kind?, q?, types?, deletedBy?, from?, to?, page?, pageSize?, sort?, order?, id?, dataset? }`: the Trash, newest first, as `{ keptDays, items, total, facets }`.
  - `kind`: `documents` (the default: documents and media), `comments`, `notes` or `discussions` (each while its module is on). A team kind answers `{ kind, items: [{ id, kind: comment | note | discussion | post, title, on, author, deletedAt, deletedBy, expiresAt, can: { restore, purge } }], total, page, pageSize, pages }`: what you may restore ([HTTP: Comments, notes and discussions in the Trash](../http-api/documents.md#comments-notes-and-discussions-in-the-trash)). `restore_deleted_document` and `purge_deleted_document` take the same `kind`; only comments are purged.
  - Each item: `id`, `type`, `title`, `kind`, `deletedAt`, `expiresAt`, `deletedBy`, `via`, `published`, `draft` and `restoreAs`.
  - With `id`, that item with its last versions (`document`, `versions`) and, for a tree page, `children`: the child pages its deletion moved up, each with `state` `back`, `moved` or `missing`.
  - Only types you may read.
- **`list_similar_assets`** `{ id?, maxDistance?, tags?, folder?, page?, pageSize?, sort?, order?, dataset? }`: the dataset's library images that look like one image, nearest first ([Near-duplicates](../../guides/images-and-media/library.md#near-duplicates)). With `id`, `pageSize` is how many of the nearest (1–100, default 20).
  - Without `id`: every image that has a near-duplicate in the dataset, as a `list_assets` page (`{ assets, page, pageSize, total, pages, sort, order }`), filtered by `tags` or `folder`.
  - Returns `{ id, maxDistance, hashed, reason?, similar: [{ _id, title, filename, url, dimensions, size, createdAt, distance, similarity }] }`.
  - `distance` is how many of 128 bits differ: 0–4 is the same picture, up to 12 (the default `maxDistance`, 0–32) a close copy.
  - `hashed: false` (`reason` `no_detail` or `svg`): the image has no usable hash.
  - Private files and other datasets are never listed. Flat graphics and gradients can look alike, so check before deleting or replacing.
- **`get_media_stats`**: the [storage overview](../http-api/assets.md#storage-overview) of a dataset.
  - `months`: 1–60, default 12. `largest`: 1–100, default 20.
  - Returns `totals`, `byKind`, `growth.series` (per month: `count`, `bytes`, `totalCount`, `totalBytes`), `unused` and `missingAlt` (`count`, `images`).
  - `largest`: `_id`, `title`, `originalFilename`, `kind`, `mimeType`, `size`, `dimensions`, `usageCount`, `optimizable`, `url` and `createdAt`.
  - `project`: the readable datasets, each file once. `quota`: the organization storage, when set and you can upload. `transformCache`: for instance admins.
  - List the files behind `unused` and `missingAlt` with `list_assets` and `usage: "unused"` or `alt: "missing"`.

The translation workflow read `list_translation_jobs` is in this group too ([Translation workflow](collaboration.md#translation-workflow)).

## content.write

| Tool | Permission | Purpose |
|---|---|---|
| `mutate` (strict) | `content:write` | Low-level mutations. Group `content.publish` when it changes what is published. |
| `clean_up_document_data` | `content:write` | Resolve data integrity issues. Destructive. Group `content.publish` when it can change published versions. |
| `restore_deleted_document` | `content:write` | Bring Trash items back. Group `content.publish`, or `content.write` with `as: "draft"`. |
| `add_correction` | `content:write`; `content:publish` with `publish` | A note for readers in a document's corrections log. Group `content.publish` with `publish: true`. |
| `upsert_view` | by kind: `content:write` for a shared documents view, `content:read` for a personal one; `activity:read` or `analytics:read` for a filter; a project member for a pin | Create or replace a saved view. See the arguments below. |
| `create_template` | `content:write` on the type | Save a copy of a page as a [template](#templates). |
| `delete_view` (confirm) | as `upsert_view`; a personal view, a filter or a pin: its owner | Delete a saved view. Default views cannot be deleted. |
| `update_profile` | the person, or `admin` for a member | Profiles module: change a profile. |
| `add_comment` | comment access | Comments module: a thread or a reply ([Comments](collaboration.md#comments)). |
| `edit_comment` | the author | Comments module: change your own comment. |
| `react_to_comment` | a person with comment access | Comments module: add or remove your emoji reaction. |
| `resolve_comment` | comment access | Comments module: resolve a thread, or reopen it with `resolved: false`. |
| `delete_comment` | the author or `admin` | Comments module: move a comment to the Trash (restorable). |
| `start_discussion` | `discussions:write` | Discussions module: a title and a first post ([Discussions](collaboration.md#discussions)). |
| `reply_to_discussion` | `discussions:write` | Discussions module: a reply. |
| `update_discussion` | the author or `admin` | Discussions module: change a discussion or one post. Group `admin.discussions` with `pinned`, `locked` or `trash`. |
| `reschedule_calendar_entry` | the write behind the entry | Calendar module: move a schedule, a release or a planned draft ([Publishing calendar](collaboration.md#publishing-calendar)). |
| `upsert_documents` | `content:write` (on the type) | Create or update up to 1,000 documents matched by a unique field, from JSON documents or CSV text. |
| `run_bulk_action` | the action's | One action on up to 500 documents with a per-document dry run. |
| `copy_locale_values` | `content:write` | Fill one locale from another in localized fields. |
| `set_translation_sync` | `content:write` | Unlink or link fields of a translation. |
| `register_dictionary_keys` | `dictionary:register` | Register UI dictionary keys a website uses. |
| `upsert_terms` | `content:write` | Create or update terms in bulk. Group `content.publish` for callers that may publish, unless `publish: false`. |
| `move_page` | `content:write` | Move or reorder a page of a tree type or a term of a taxonomy. Group `content.publish` for callers that may publish. |
| `sync_page_structure` | `content:write` | Copy the structure of one language onto the translations of a translatable tree. Group `content.publish` for callers that may publish. |
| `resolve_embed` | `content:write` | The value of an `embed` field for a URL. |
| `run_agent_action` | `content:write` | A server-side AI action. |
| `transcribe_asset` | `content:write` | The transcript of an audio or video file ([Transcripts](plugins.md#transcripts)). |
| `import_archive` (confirm) | `content:write`; `admin` for `schema` and `settings` | Import a `.tar.gz` (a Separe or Sanity export) into one dataset. |
| `import_notion` (confirm) | `content:write` | Import a Notion export (`.zip`) into one dataset. |

- **`delete_view`** `{ kind?, id, dryRun?, dataset? }`: run it with `dryRun: true` first, then with `confirm: true`. With `kind: "pin"`, `id` may be the pin's id or its target.
- **`update_profile`** `{ user?, displayName?, title?, bio?, pronouns?, links?, visibility?, public?, slug?, fields?, dataset?, dryRun? }`: returns `{ changed, dryRun, profile }`. Account fields: the person only. Project part (`public`, `slug`, `fields`): the person and project admins. With `user` other than `me` the call is in group `admin.members`.
- **`reschedule_calendar_entry`**: group `content.publish` for a schedule or a release. Arguments: [Publishing calendar](collaboration.md#publishing-calendar).
- **`add_correction`** `{ id, kind, text, date?, publish?, dryRun?, dataset? }`: adds a note to the top of the document's [corrections log](../../guides/drafts-and-publishing.md#corrections-and-updates). Only types with `options.corrections` (`get_schema` lists them under *Corrections logs*).
  - `kind`: `correction` (a factual error fixed), `update` (new information) or `clarification`. `text`: at most 500 characters. `date`: an ISO date and time, now when left out.
  - The note goes into the draft, made from the published version when there is none. `publish: true` publishes the draft with it in the same transaction.
  - Not idempotent: two calls add two notes.
  - Errors: `422 corrections_not_enabled` (the hint names the schema option), `400 invalid_correction`, and those of an edit or a publish, such as `409 document_type_locked`.

- **`mutate`** `{ mutations, transactionId?, strict?, dryRun?, returnDocuments?, keepCreatedAt?, dataset? }`: low-level [mutations](../mutations-and-actions.md#mutations). Returns a write result.
  - Ids without `drafts.` also need `content:publish`.
  - `keepCreatedAt: true` keeps the `_createdAt` of new documents, for imports. Project admins only, ignored for others.
- **`clean_up_document_data`** `{ ids?, type?, kinds, paths?, move?, versions?, limit?, cursor?, dryRun?, dataset? }`: resolves those issues. Run it with `dryRun: true` first.
  - `ids` or `type`, and `kinds`: `unknown_field`, `wrong_type`, `unknown_member`, `missing_key`, `invalid_option`, `missing_reference`.
  - With exactly one id: `paths` resolves single issues, `move` moves an unknown value to a field (`integrity_move_refused` when it does not fit).
  - Each stored version is patched as it is. `versions: "drafts"` leaves published versions alone.
  - The answer lists `{ id, version, status, fixed, reason }` per stored version, and `remaining` with `next` for the next call.
- **`restore_deleted_document`** `{ kind?, id | ids, as?, dryRun?, dataset? }`: brings items back with the same id, published again when they were published. `kind` as in `list_deleted_documents`.
  - Up to 100 `ids`. `as`: `auto` (the default) or `draft`.
  - A document that was in open releases goes back into the ones that are still open (`releases.restored`). The others are in `releases.skipped`, with a `release_versions_not_restored` warning.
  - A draft restore of a document that also had a published version brings back the draft only, with a `published_version_not_restored` warning that names the published revision (`details.revision`). `restore_revision` brings it back into the draft.
  - Permissions: `content:write`, plus `content:publish` to publish again and `assets:write` for media.
  - Returns `{ id, ok, restoredAs, transactionId, children? }`. With `ids`, one result per id.
  - A tree page takes back the child pages whose state is `back` in the same transaction: `children: { movedBack, skipped }`.
  - A slug or URL taken meanwhile: `409 restore_conflict`. Restore with `as: "draft"`.
- **`upsert_documents`** `{ type, documents | csv, matchBy?, publish?, skipErrors?, dryRun?, dataset? }`: one type, one transaction. Pass `documents` or `csv`, not both ([HTTP](../http-api/documents.md#upsert-and-csv-import), [CSV import and export](../../guides/csv.md)).
  - `documents`: field values per document. The answer lists `{ index, id, action: create | update | error, key, errors }` per document.
  - `csv`: CSV text with a header row. It also takes `mapping?`, `references?` and `lang?`. Columns map to fields by name or title, and references by id or by a unique field. The answer has `columns` (the mapping used), `rows` (`[{ row, id, action, errors }]`) and `preview`.
  - `matchBy`: a unique field, such as an email, a code or a slug. A document whose value exists is updated: among the documents of the same language (`_lang`), a shared site (`_sites`) and never a template, so send `_lang` or `_sites` in a document of a type that has them. Values compare as stored (no trimming of strings). Left out, every document is created. A field that is not unique answers `422 upsert_field_not_unique`.
  - Run it with `dryRun: true` first. Any error writes nothing (`422 upsert_failed` or `csv_import_failed`), unless `skipErrors: true`.
  - `publish: true` also publishes, needs `content:publish` and counts in the group `content.publish`.
- **`run_bulk_action`** `{ ids, action, params?, dryRun?, confirm?, dataset? }`: one action on up to 500 documents, each written on its own through the write pipeline ([HTTP](../http-api/documents.md#bulk-actions)).
  - `action`: `publish`, `unpublish`, `trash`, `addToRelease`, `setField` or `runAction`. Permission: `content:publish` for publish, unpublish and trash, else `content:write`.
  - `params` by action:
    - `publish`: `{ correction?: { kind, text } }`, a note for readers on the selected documents that are already published and whose type keeps a corrections log. The results mark them `correction: true`, and the dry run says which would get it.
    - `addToRelease`: `{ releaseId }` or `{ release: { title } }`.
    - `setField`: `{ field, value, locale? }`. `value: null` clears.
    - `runAction`: `{ actionId, input?, locale? }`, a [saved AI action](ai.md#saved-ai-actions).
  - Run it with `dryRun: true` first. The answer is `{ total, ok, skipped, reasons, results: [{ id, type, title, status: ok | skipped, code, message, hint }] }`. Then run it on the ids marked `ok`.
  - One failure does not stop the others. `runAction` calls the model once per document in a run (at most 25 documents per run, none in a dry run); its drafts wait in Tasks like other agent drafts.
  - Policy: `publish`, `unpublish` and `trash` are in the group `content.publish`, so "Ask before publishing" holds them; the others are `content.write`. A dry run never waits. `trash` needs `confirm: true`.
- **A translation draft** of a document-level i18n document has no tool of its own. It is an action of `run_document_actions`:

  ```text
  { "actionType": "separe.action.document.translate", "publishedId", "lang",
    "attributes"?, "copyTranslatable"?, "translationId"? }
  ```

  - Non-text fields are copied. Pass the translated text in `attributes`. `translationId` defaults to `<source id>--<lang>`.
  - A page of a [translatable tree](../../guides/knowledge-base.md#translatable-page-trees) goes under the translation of its source's parent. When that parent is not translated yet, it starts at the top level with the warning `tree_parent_not_translated` (`details.parent`).
  - `409 translation_exists` when the language exists.
- **`copy_locale_values`** `{ id, fromLang, toLang, fields?, overwrite?, dryRun?, dataset? }`: field-level i18n. Returns `{ copied, skipped }`. Writes the draft. `fields` takes top-level localized fields and the per-language texts of a top-level object (`seo.metaTitle`, or `seo` for all of them).
  - Fills `to` from `from` in localized top-level fields.
  - Only empty values, unless `overwrite`. Slugs only when listed in `fields`.
- **`set_translation_sync`** `{ id, unlink?, link?, dryRun?, dataset? }`: `id` is a translation of a `translationSync` type. Edits its `_syncUnlinked`. Returns `{ unlinked, linked }`. Linked fields get the source value on the next save.
- **`register_dictionary_keys`** `{ keys?, files?, functions?, lang?, dryRun? }`: registers keys a website uses but the dictionary lacks. `content:publish` includes the permission.
  - From `keys` (`[{ key, defaultValue?, description?, params? }]`), or found in `files` (`[{ path, content }]`, ≤ 300 files, 4 MB) like the dictionary part of [`separe deploy`](../cli/content.md#deploy).
  - New keys only, with `status: "new"` and `source: "extract"`.
  - Returns `{ dryRun, lang, created, existing, extracted?: { keys, dynamic, invalid, conflicts } }`.
  - At most 1000 keys per call. The [registration limits](../http-api/sites-and-localization.md#ui-dictionary) apply.
- **`upsert_terms`**: create or update terms in bulk by code or slug. Arguments: see [Taxonomies: agents](../../guides/taxonomies.md#agents-mcp).
- **`move_page`** `{ id, parent?, before? | after? | index?, dryRun?, dataset? }`: moves and/or reorders a page of a [tree type](../../guides/knowledge-base.md) or a term of a [taxonomy](../../guides/taxonomies.md). `parent` is a page or term id, or `null`. Its children follow. Cycles (`tree_cycle`, `term_cycle`), `maxDepth` and a parent in a flat taxonomy (`not_hierarchical`) are refused. A `before`/`after` that is not a sibling under the new parent, or an `index` that is not a number, is refused with `400` and a hint. Toolset `knowledge`.
- **`sync_page_structure`** `{ type, fromLang?, toLangs?, ids?, dryRun?, dataset? }`: for a tree type with `i18n: "document"`. Moves each translation under the translation of its source's parent, in the source's order. Returns `{ changed, skipped, untranslated, changes, skips, transactionIds, validation }`; a translation whose source's parent is not translated is skipped (`parent_not_translated`). Not read-only, destructive (it moves published pages), idempotent. Toolset `knowledge`. See [Sync the structure](../../guides/knowledge-base.md#sync-the-structure-from-a-language).
- **`resolve_embed`** `{ url, providers?, fresh? }`: returns `{ embed, cached }`. Read-only and open world. Nothing is saved.
  - `embed` has `_type`, `url`, `provider`, `title`, `thumbnailUrl`, `thumbnailWidth`, `thumbnailHeight`, `html`, `width`, `height` and `fetchedAt`.
  - `thumbnailUrl` is hosted by the provider. Store it as returned; the embed refresh below replaces it with its size.
  - `fresh: true` asks the provider again instead of the cached answer. Social posts add `text`, `authorName`, `authorHandle`, `authorUrl`, `publishedAt` and `postId`.
  - `providers` may hold the preset `social`.
  - A network that refuses the server gives `partial: true` and a `warning` (`embed_provider_refused`). The `embed` is then a link card with the post id; save it.
  - `embed_not_embeddable`: the post does not exist, is private or may not be embedded.
- **The Meta app token** of Instagram and Facebook embeds is the `embeds` section of [`get_settings` / `update_settings`](settings.md#settings): `{ metaToken }`, a string or `null`. It is write-only and encrypted. `scope: "instance"` sets the instance default and needs an instance admin.
- **Refreshing embeds**: `call_api` `POST /v1/projects/<project>/embeds/refresh` with `body: { dataset?, ids?, olderThanDays?, limit? }` (`content:write`; `dryRun: true` lists them first) re-resolves embed previews that are older or were never resolved, and saves them in place, one transaction per document.
  - Published documents also need `content:publish`, and the call counts as `content.publish` in agent policies for callers that may publish.
  - `olderThanDays`: default 30. `limit`: default 25.
  - Returns `{ refreshed, failed, skipped, remaining }`. Call again while `remaining` > 0.
  - A refused request keeps the stored snapshot (`failed`, `embed_provider_refused`).
- **`run_agent_action`**: offered only when an LLM provider is configured and the credential may use AI in the project (`ai:use`; the project needs AI on). Results land in drafts.
  - `action`: `generate`, `transform`, `translate`, `summarize`, `seo`, `altText`, `points` (suggests [image points](../../guides/images-and-media/images.md#image-points) for `{ documentId, path }`; `dryRun: true` returns them as a proposal to review) or `describeImage` (a title and a description for an image asset, `{ assetId, paths? }`; a suggestion only, written with `update_assets`).
  - Other arguments: `type?`, `documentId?`, `instruction?`, `paths?`, `locale?`, `from?`, `to?`, `protectedPhrases?`, `assetId?`, `path?`, `maxLength?`, `dryRun?` and `dataset?`.
  - Errors, with hints: `403 ai_disabled`, `403 ai_forbidden`, `402 ai_budget_exceeded` and `409 llm_not_configured`.
- **`import_notion`** `{ base64 | url, dryRun?, pageType?, publish?, overwrite?, columns?, dataset? }`: a Notion export (Markdown & CSV `.zip`, at most 20 MB, as `base64` or from a public `url`) into this dataset ([Migrating from Notion](../../guides/migrating/notion.md#import-an-export)). Destructive hint: an import replaces drafts.
  - Run it with `dryRun: true` first, then with `confirm: true`. The answer is the mapping report: types to create with their fields, documents to create, update or leave, files, fallbacks and warnings.
  - Creating types needs `schema:write`, files `assets:write`, and `publish: true` needs `content:publish`.
  - Ids are `notion-<Notion id>`. A page unchanged in Notion is left alone, so edits made in Separe stay. One changed on both sides is a conflict, skipped unless `overwrite: true`.
  - Policy group: `content.read` for the dry run, `content.write` for an import, `content.publish` with `publish: true`.
- **`import_archive`** `{ base64 | url, dataset?, sourceDataset?, conflict?, as?, schema?, settings?, allowRemoteAssets?, dryRun? }`: a `.tar.gz` (a Separe export from `export_dataset` with `archive: true`, the Studio or `separe dataset export`, or a Sanity export) into this dataset, through the write pipeline ([Import an archive](../../self-hosting/backups-and-migration.md#import-an-archive)). Destructive hint, open world (a `url` is downloaded; public URLs only, base64 up to 20 MB, URLs up to 256 MB).
  - Run it with `dryRun: true` first: the plan has a status per document and asset. Then call again with `confirm: true`.
  - `conflict`: `skip` (the default), `overwrite` (a safety snapshot first) or `newIds`. `as`: `draft` (the default), `published`, or `archive` (each version as the archive has it).
  - `schema: true` applies the archive's schema first; `settings: true` its project settings and custom roles. Both need `admin` (`403 forbidden` with `details.required: "admin"` otherwise).
  - Needs `assets:write` with files, and `content:publish` for `as: "published"` or `"archive"`. The dataset must exist. At most 10,000 documents and assets.
  - Policy group: `content.publish` with `as: "published"` or `"archive"`; `schema` or `settings` with those arguments.

## Templates

Page and database templates ([Templates](../../guides/notion-style-pages/templates.md#templates)). A template is a document of its type with `_template: true`: always private, and in no `query`, view, page tree or search result. These tools list and use them. They are not in the core set: call them by name, or load the `pages` toolset.

- **`list_templates`** `{ type?, dataset? }` (group `content.read`; read-only, idempotent): `{ dataset, type, defaults, templates: [{ id, type, title, icon, description, status, pages, pageIds, placeholders, default, createdAt, updatedAt, preview: { text, properties, children } }] }`. Needs `content:write`: a read-only token gets `403 forbidden`.
- **`create_document { type, template, parent?, attributes? }`** (group `content.write`): a new draft from a template. `template: "default"` uses the type's default. Placeholders resolve: `"@me"` is you (a project token is nobody: the value stays empty), `"@today"` and `"@today+7d"` the day in the project's time zone, `"@now"` the moment, `"$parent"` the `parent`.
- **`create_template`** `{ pageId, title?, description?, children?, id?, dryRun?, dataset? }` (group `content.write`; not read-only, not idempotent): save a copy of a page as a template. Page trees take the child pages along unless `children: false`. Returns a write result and `id`. Then put placeholders into the template with `edit_document`.
- **A type's default template** (what the Studio's **New** starts from) has no tool of its own. Use `call_api`, with `dryRun: true` first:

  ```json
  { "name": "call_api", "arguments": {
    "method": "PUT",
    "path": "/v1/projects/<project>/datasets/<dataset>/types/<type>/default-template",
    "body": { "template": "<id>" },
    "dryRun": true
  } }
  ```

  `"template": null` clears it. It returns `{ type, default, changed, dryRun? }`.

Read one template with `get_document`, change it with `edit_document`, delete it with `delete_document`. Errors: [HTTP API: Template error codes](../http-api/error-codes/content-features.md#template-error-codes).

## Mentions of people

Rich text that takes people (`get_schema` shows `[mentions → people]`; Notion-style page bodies by default) mentions a person as `{ "_type": "mention", "user": "<user id>" }`, in Markdown `@[Name](user:<id>)`. The name is never stored ([Mentions of people](../../guides/notion-style-pages/connected-pages.md#mentions-of-people)).

- **`list_mentionable_people`** `{ documentId, type?, q?, page?, pageSize?, dataset? }` (group `content.read`; read-only, idempotent): `{ people: [{ id, name, avatar? }], page, pageSize, total, pages }` (`pageSize` default 100, max 500), the project members and organization administrators who may read that document. `type` checks a document that is not saved yet. `q` keeps people whose name has every word. Needs `content:write` and write access to the type: a read-only token gets `403 forbidden`.
- **Write** a mention with `create_document`, `edit_document` or `upsert_documents`. Saving it notifies the person once (the bell and email), never yourself. A person who cannot read the document is kept in the text with a warning (`mention_no_access`, `user_missing`) and not notified.
- **Read** them with `get_document { format: "text" }`: `@[Name](user:<id>)` with the name as you may see it (`Member` for a project token). Its `people` labels every person.
- **Notifications** of the person you act for (sent whether or not the comments module is on): `list_comment_notifications` lists them with `reason: "text_mention"`, `comment: null` and `mention: { field, block, excerpt, author }`. The email kind is `content.mention` (`call_api` on `PATCH /v1/auth/notifications`).

The translation workflow writes are in this group too: `start_translation_job`, `get_translation_work`, `submit_translations` and `review_translation` ([Translation workflow](collaboration.md#translation-workflow)).

## content.publish

| Tool | Permission | Purpose |
|---|---|---|
| `merge_terms` | `content:publish` | Merge one term into another. |
| `purge_deleted_document` (confirm) | `content:write` (documents: `admin`) | Delete Trash items permanently. |
| `set_dictionary_entries` (confirm to delete) | `content:publish` | Create, change or delete dictionary entries. |
| `update_redirects` (confirm to delete or replace) | `content:publish` | Create, change, delete or import redirects. |
| `schedule_document` | `content:publish` | Publish or unpublish one document at a given time. |
| `cancel_schedule` | `content:publish` | Cancel a pending or failed schedule. |

- **Per-document visibility** has no tool of its own. It is an action of `run_document_actions`:

  ```text
  { "actionType": "separe.action.document.visibility", "publishedId": "<id>",
    "visibility": "public" | "private" | null }
  ```

  - `null` is the type's default. Only types with `perDocumentVisibility`.
  - It changes the draft and the published version at once, without a publish. It is publishing for the agent policy.
  - `get_schema { format: "guide" }` and [Access control](../../guides/access-control/private-content.md#private-documents) explain the rules.
- **`merge_terms`**: arguments in [Taxonomies: agents](../../guides/taxonomies.md#agents-mcp).
- **`purge_deleted_document`** `{ kind?, id | ids, dryRun?, dataset? }`: up to 100 `ids`. Deletes [Trash](../../guides/drafts-and-publishing/trash.md) items for good. Cannot be undone. `dryRun: true` first, then `confirm: true`.
  - Documents and media (the default, project admins): with the document's revisions and an unused media file. Activity: `document.purged` and `asset.purged`.
  - `kind: "comments"` (project admins), `"notes"` (the author; a project admin also a shared note) and `"discussions"` (a discussion with its replies, or one reply: the author or a project admin). Whoever may restore a note or a discussion may delete it for good; `can.purge` in `list_deleted_documents { kind }` says so.
- **`set_dictionary_entries`** `{ entries, replace?, dryRun? }`: `entries` is `{ key: { messages, description?, status? } | null }`. `null` deletes a key in every language. Returns `{ created, updated, deleted, missing?, issues }` (`missing`: keys to delete that were not there). Live at once. `status: "reviewed"` clears the "new" mark. A call that deletes (a `null` entry, or `replace: true`) needs `confirm: true`; run it with `dryRun: true` first.
- **`update_redirects`** `{ upsert?, delete?, import?, dryRun?, dataset? }`: one call for every redirect change of a dataset.
  - `upsert`: `[{ id?, from, to, status?, match?, site?, lang?, enabled?, note? }]` creates, or changes the redirect with `id`.
  - `delete`: redirect ids (from `list_redirects`).
  - `import`: `{ csv | redirects | fromType, fields?, mode? }`. `mode` is `merge` (the default, by source) or `replace` (also deletes manual redirects that are not in it).
  - Every part is checked first with a dry run of each route; when one fails, nothing is written.
  - Returns `{ dryRun, import?, upsert?: [{ redirect, warnings }], delete?: { deleted, missing } }`. A chain, and a source that is a published page (`redirect_shadows_page`; the redirect wins), are warnings. Loops fail with `redirect_loop`.
  - `delete` and `import` with `mode: "replace"` need `confirm: true`. The tool calls the HTTP routes, so a [frozen dataset](../../guides/datasets.md) refuses it too (`409 dataset_frozen`).
- **`schedule_document`** `{ documentId, action?, at, timezone?, correction?, dataset? }`: `action` is `publish` (the draft as it is at that time) or `unpublish`. No release is needed. Types with `options.schedule: false` refuse it with `scheduling_disabled`. `get_schema` marks them `[no scheduling]`.
  - A publish before the draft's [embargo](../../guides/drafts-and-publishing.md#embargoes) time is refused with `409 embargoed`; `details.until` is the earliest time that is accepted.
  - `correction` `{ kind, text }` (optional, with `publish`): a note for readers on a type with a corrections log. It goes to the draft now, dated `at`, and the result carries it. A refused schedule adds no note ([Corrections and updates](../../guides/drafts-and-publishing.md#a-note-with-a-schedule-or-a-bulk-publish)).
- **`cancel_schedule`** `{ id, dataset? }`.

`review_translation` with `decision: "accept"` counts in this group too ([Translation workflow](collaboration.md#translation-workflow)).

## Preview links

Links that show a draft or a release to someone without an account ([Preview links](../../guides/preview-links.md)). The tools are in the toolset `content`, need `preview:share`, and are offered while the `preview_links` module is on. They call the [HTTP routes](../http-api/documents.md#preview-links) as the agent, so the same checks and [errors](../http-api/error-codes/content-features.md#preview-link-error-codes) apply.

- **`create_preview_link`** `{ document | release, label?, expiresInDays? | expiresAt?, dataset? }`: returns `{ link, url, shownOnce }`. Group `content.publish`: the link shows unpublished content to someone outside the team.
  - `document` shows its draft, else the published version. `release` shows its documents as they will be once published.
  - `shownOnce: true`: the server cannot show `url` again. Hand it over now.
- **`list_preview_links`** `{ id?, document?, release?, status?, q?, sort?, order?, page?, pageSize?, dataset? }`: returns `{ links, page, pageSize, total, pages, canCopy }`, newest first. `id` returns `{ link }`. Group `content.read`.
  - `status`: any of `active`, `expiring`, `expired`, `revoked`, `suspended`.
  - A link's `url` is set while its `urlState` is `available`.
- **`update_preview_link`** `{ id, label?, expiresInDays? | expiresAt? }`: returns `{ link }`. Extends, shortens or revives an expired link, within the project's maximum counted from now. Group `content.publish`.
- **`revoke_preview_links`** `{ ids }`: returns `{ revoked, links }`. Up to 200 ids, all or none. A revoked link cannot be turned on again. Group `content.write`, marked destructive.

The settings (default and longest expiry, releases, retention) are the section `previewLinks` of `get_settings` and `update_settings` ([Sections](settings.md#sections)).

An example:

```json
{ "name": "create_preview_link", "arguments": { "document": "editing-in-two-passes", "label": "Jana, legal", "expiresInDays": 7 } }
```

## Document access

Restrict a document to chosen people, or lock it so that only chosen people change it ([Sharing and locking a document](../../guides/access-control/document-sharing.md)). The tools are in the toolset `collaboration` and call the [HTTP routes](../http-api/documents.md#document-access) as the agent, so the same checks and [errors](../http-api/error-codes/content-features.md#document-access-error-codes) apply. An agent that acts for a person reads, shares and edits as that person. A project token without a person sees no restricted document and edits no locked one.

- **`get_document_access`** `{ id?, dataset? }`: who may open and change a document, and at which level (`restricted`, `locked`, `generalAccess`, `canEdit`). Without `id`: the restricted and locked documents you may open. Group `content.read`, read-only.
- **`share_document`** `{ id, restricted?, generalAccess?, add?, dryRun?, dataset? }`: `restricted: true` restricts the document and gives you full access. `generalAccess: "view"` (or `"comment"`) locks it: everyone still reads it, only the list edits it. `add: [{ user, level }]` invites people (id or email; `view`, `comment`, `edit`, `full`). Group `content.publish`.
- **`unshare_document`** `{ id, remove?, open?, dryRun?, dataset? }`: `remove` takes people off the list; `open: true` removes the list (opens a restricted document, unlocks a locked one; `editBack` names who edits it again). Group `content.publish`, marked destructive.

The writes need full access on the document, and `dryRun: true` answers the access they would leave. Lock a page and let Mira edit it:

```json
{ "name": "share_document", "arguments": { "id": "guide-publishing", "generalAccess": "view", "add": [{ "user": "mira@example.com", "level": "edit" }], "dryRun": true } }
```

## Knowledge bases

Passages, the text of uploaded files and the knowledge bases of the `knowledge` module ([Knowledge bases](../../guides/knowledge.md)). The tools are in the toolset `pages` and need `content:read` in the dataset. All but `start_knowledge_build` are read-only, group `content.read`.

- **`get_passages`** `{ id?, q?, key?, rev?, filePage?, perspective?, page?, pageSize?, dataset? }`: core, no module.
  - With `id`: the passages of a document or a file asset, `{ id, type, title, dataset, version, rev, changed?, file?, passages: [{ key, path, heading, lang, page, start, end, text, snippet? }], total, page, pageSize, pages }` (pageSize default 20, at most 50). `key` reads one passage (`404 passage_not_found` when it is gone); `rev` adds `changed`.
  - A `key` of a block joined into an earlier passage returns that passage, with `joinedKey` (the key asked for); cite the passage's own `key`.
  - Without `id`: `q` searches the text of the dataset's files, `{ query, hits: [{ id, title, mimeType, passage: { key, page, snippet } }], found, pending? }`.

The knowledge tools are listed in a project with the module on and at least one base. They are also tools of the assistant and of custom agents. `base` names a base by id; without it, the base of `dataset`.

- **`get_knowledge_outline`** `{ base?, format?, dataset? }`: `{ base, entries: [{ id, path, depth, title, tag, summary, stale, children }], total, truncated, stale }`, in tree order, at most 500 entries. `format: "text"` returns `{ base, total, stale, text }`, one indented line per entry.
- **`get_knowledge_entry`** `{ entry, base?, dataset? }`: one entry by id or outline path. Returns the outline fields and `{ dataset, status, updatedAt, body (Markdown), critical, citations, builtFrom, builtAt, freshness, parent, childEntries, studioUrl }`. The assistant cites the entry.
- **`search_knowledge_base`** `{ q, base?, sources?, pageSize?, dataset? }`: `{ query, hits: [{ kind, id, dataset, type, title, path?, summary?, score, passage? }], indexing? }`, entries first. `sources: true` adds hits of the base's sources; `pageSize` (1–25, default 10) caps each.
- **`start_knowledge_build`** `{ base?, dryRun?, full?, budgetUsd?, wait?, dataset? }`: starts a [build](../../guides/knowledge.md#build-the-entries), an AI run of the project's `actions` agent that writes the entries from the sources into the base's build release. Group `content.write`, `content:write` in the base's dataset and AI available to the caller; not read-only, not destructive (nothing is published).
  - `dryRun: true`: `{ dryRun: true, report }`; agent policies count it as a read (group `content.read`), what a build would write with an estimate. No model call, nothing written.
  - Otherwise the build (`status: "running"`, `runId`, `releaseId`); `wait: true` answers when it ends, at most two minutes later. `full: true` rewrites every entry a build wrote; `budgetUsd` (0.001–1,000) caps its cost.
  - Errors: `409 knowledge_build_running`, `403 ai_agent_disabled`, `402 ai_budget_exceeded`, `409 knowledge_base_invalid`.
- **`get_knowledge_build`** `{ base?, build?, dataset? }`: one build with its report (`404 knowledge_build_not_found`); without `build`, the newest one and `recent` (the five before it). The report lists the topics written with their reason, the unchanged entries, the sources left out, the issues raised (tasks `kissue:<id>`), the release, the cost, and `stopped` when it ended early ([HTTP API](../http-api/querying.md#knowledge-bases)).

The bases are the section `knowledge` of `get_settings` and `update_settings` ([Sections](settings.md#sections)). An example:

```json
{ "name": "get_knowledge_entry", "arguments": { "entry": "writing/numbers" } }
```

## reviews

| Tool | Arguments | Returns |
|---|---|---|
| `list_translation_reviews` | `jobId?`, `dataset?` | Translation results waiting for a decision. |

Also in this group:

- `list_tasks` (in the core set) and `decide_task` ([Core tools](core-tools.md#settings-tasks-and-the-api));
- `list_approvals` and `decide_approval`, for an agent's held calls outside projects ([Approvals](policies.md#approvals)).
