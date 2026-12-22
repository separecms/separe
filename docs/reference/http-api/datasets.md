---
updated: 2026-12-21
---

# HTTP API: datasets and data operations

Datasets, saved views, copying, promoting and freezing, and project snapshots, imports, exports and field renames.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Datasets](#datasets)
- [Backups and data ops](#backups-and-data-ops)

## Datasets

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/datasets` | `content:read` | `{ datasets }` |
| GET | `/v1/projects/:projectId/datasets/:name` | `content:read` on the dataset | The dataset's detail and statistics ([below](#dataset-details)). A credential limited to other datasets gets `403`, whether the name exists or not; an unknown name `404`. |
| POST | `/v1/projects/:projectId/datasets` | `admin` | Create a dataset: `{ name, visibility?: "public" (default) \| "private", dryRun? }` → `201 { dataset }`. Names: `^[a-z0-9][a-z0-9_-]{0,63}$` (`400 invalid_dataset`); an existing name is `409 dataset_exists`. |
| PATCH | `/v1/projects/:projectId/datasets/:name` | `admin` | `{ visibility?: "public" \| "private", default?: true, frozen?: boolean, note?, dryRun? }`. |
| DELETE | `/v1/projects/:projectId/datasets/:name?confirm=<name>` | `admin` | Deletes the dataset and its documents; returns `{ ok, dataset, deleted }` (`deleted` counts what was removed). |
| POST | `/v1/projects/:projectId/datasets/:name/copy` | `admin` | `{ to, visibility?, dryRun? }`. |
| POST | `/v1/projects/:projectId/datasets/:name/operation-freeze` | `admin` on the dataset | `{ label? }`. Starts an operation's freeze that the caller holds across requests ([below](#operation-freeze)). |
| PUT | `/v1/projects/:projectId/datasets/:name/operation-freeze/:id` | `admin` on the dataset | Renews it for another 10 minutes. |
| DELETE | `/v1/projects/:projectId/datasets/:name/operation-freeze/:id` | `admin` on the dataset | Ends it. |

- **PATCH `/v1/projects/:projectId/datasets/:name`**: `default: true` makes it the project's default dataset (`settings.defaultDataset`).
  - Returns `{ dryRun, changed, changes: [{ field, from, to }], dataset }`. Audited as `dataset.updated`.
  - Unknown fields, `default: false` or an empty body: `400 bad_request` with a hint.
  - `frozen: true` makes the dataset read-only for everyone; `note` (up to 200 characters) says why. `frozen: false` makes it writable again, also when an operation froze it and stopped. MCP: `update_dataset`. See [Datasets: Freeze a dataset](../../guides/datasets.md#freeze-a-dataset).
  - Every dataset object (this answer, `GET …/datasets`, `GET …/datasets/:name` under `dataset`) carries `frozen`: `null`, or `{ at, by: { kind, id, label }, reason: "manual" | "promote" | "restore" | "migration", note?, operation?: { id, label, expiresAt } }`. `by` is shown to admins only. An operation's freeze ends by itself at `operation.expiresAt` unless the operation renews it.
  - Freezing and unfreezing need `admin` on that dataset.
- **DELETE `/v1/projects/:projectId/datasets/:name?confirm=<name>`**: Studio only. Agents and tokens get `403 studio_only` ([Agent boundaries](../permissions.md#agent-boundaries)).
  - `?dryRun=true` needs no `confirm` and deletes nothing. It returns:

    ```text
    { dryRun, dataset, wouldDelete: { documents: { published, drafts, types }, assets: { count, bytes }, revisions } }
    ```

  - The default dataset cannot be deleted (`400` with a hint), nor a frozen one (`409 dataset_frozen`).
- <a id="operation-freeze"></a>**POST `/v1/projects/:projectId/datasets/:name/operation-freeze`**: freezes the dataset for a client that rewrites it in many requests. `separe-server migration run --url` uses it.
  - The body is `{ label? }` (up to 200 characters, shown as the operation on the dataset's page). The answer (`201`) is `{ operation: { id, label, expiresAt }, freeze, dataset }`, with `reason: "migration"`.
  - The caller's writes pass the freeze when they send the header `X-Separe-Freeze: <operation id>` with `POST /p/:projectId/v1/data/mutate/:dataset`. Everyone else gets `409 dataset_frozen`, and so does the caller without the header.
  - The freeze ends by itself at `expiresAt`, 10 minutes after the start or the last renewal. Renew it with `PUT …/operation-freeze/:id` (the answer is `{ operation, freeze }`), and end it with `DELETE …/operation-freeze/:id` (the answer is `{ ended, dataset }`; `ended: false` when it had ended already).
  - Only the user or token that started it writes through it, renews it and ends it. Another caller's header or renewal, an expired freeze and one an admin lifted or replaced answer `409 freeze_lost`. Another caller's `DELETE` answers `403`. An admin unfreezes it at once with `PATCH …/datasets/:name { "frozen": false }`.
  - A dataset frozen already answers `409 dataset_frozen`. Starting and ending it are audited as `dataset.updated`.
- **POST `/v1/projects/:projectId/datasets/:name/copy`**: copies every document into a new dataset. MCP: `copy_dataset`.
  - Blobs are shared, not duplicated.
  - `to` must be a valid new name (`400 invalid_dataset`). An existing name is `409 conflict`.
  - `dryRun: true` returns `{ dryRun, from, dataset: { name, visibility }, wouldCopy }` without creating it.
  - [Restricted documents](../../guides/access-control/document-sharing.md) stay restricted to the same people in the copy. `wouldCopy.restricted` counts them.

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/datasets" -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' -d '{ "name": "preview", "visibility": "private" }'
```

`201 { dataset: { id, projectId, name, visibility, contentVersion, createdAt } }` (the demo project already has a private `staging` dataset).

`PATCH /v1/projects/:projectId` refuses a `settings.defaultDataset` that names no dataset (`400 bad_request`, `details.datasets` lists the names).

### Saved views

A saved view is a named definition of what a screen shows. One route set serves every kind:

- **`documents`**: table, board, list, gallery, calendar, timeline, map, chart and record views of a document type, the tabs of the Studio's document list ([Notion-style pages](../../guides/notion-style-pages/database-views.md#database-views)). Every document type has them.
- **`activity`** and **`analytics`**: your saved filters of the [activity log](activity-and-analytics.md#activity) and of analytics.
- **`pin`**: your pins of a project, the places in the Studio's sidebar ([Pins](#pins)).

MCP: `list_views`, `upsert_view` and `delete_view` with `kind`; for documents views also `query_view` and `export_csv`.

List the views you may see:

```text
GET /v1/views/:kind?scope=&dataset=&type=
```

Read one view:

```text
GET /v1/views/:kind/:id?scope=&dataset=
```

Create (`201`) or replace (`200`) a view. The body is the kind's definition:

```text
PUT /v1/views/:kind/:id?scope=&dataset=&dryRun=
```

The same with `id` in the body. An `activity` or `analytics` filter needs no id: the same name again replaces its query.

```text
POST /v1/views/:kind?scope=&dataset=&dryRun=
```

Delete a view:

```text
DELETE /v1/views/:kind/:id?scope=&dataset=&dryRun=
```

- **`scope`**: `project:<id>` for `documents` and `pin`. `project:<id>`, `organization:<id>` (activity only) or `instance` for `activity` and `analytics`.
- **`dataset`**: `documents` only. Default: the project's default dataset.
- **`type`**: `documents` only, on the list. One document type; its default views while it has no shared ones.
- **`dryRun=true`** checks a save or a delete and stores nothing. `scope`, `dataset` and `dryRun` may also be in the body.
- **Answers**: the list is `{ views }`, one view `{ view }`, a save `{ view, created, dryRun? }`. A delete answers `{ deleted, view }`. The list of one document `type` also carries the type's database header, `{ views, header }` ([Database header](#database-header)).
- **An unknown kind** answers `400 bad_request`.

Permissions by kind:

- **`documents`**: `content:read` to list and read. A shared view needs `content:write` on the type to save or delete; a personal view `content:read`, and only its owner sees it.
- **`activity`**, **`analytics`**: signed in or a token. A filter is private to whoever saved it. Saving needs read access to that log: `activity:read` or `analytics:read` in the project, organization administrator, or instance admin. The list only returns filters of logs you can still read.
- **`pin`**: a member of the project, signed in or with a token. A pin is private to whoever saved it: anyone else gets `404 view_not_found`, an anonymous caller `401`.

#### Pins

A pin keeps a place in the [Studio's sidebar](../../guides/studio.md#pins). Pins are per person and project, at most 7, in their own order.

Pin a target. The same target again answers the existing pin with `created: false`:

```text
POST /v1/views/pin?scope=project:<id>
{ "target": "doc:post/hello-world", "label": "Hello world" }
```

The four target forms:

- **`doc:<type>/<id>`**: a document you can read (a `drafts.` prefix is dropped).
- **`view:<type>/<view id>`**: a saved view of a type you can read, or a default view (`default.<type>.table`).
- **`place:<path>`**: a place of the Content structure, the path of its Studio address after `content/` (`place:blog/posts`).
- **`tool:<id>`**: a Studio tool (`tool:media`), or a plugin's tool (`tool:<plugin>/<tool>`).

The body:

- **`target`**: required on create. A pin's target cannot change; pin the new one and delete the old.
- **`label`**: optional, one line of at most 120 characters. Without one, the list shows the document's title, the view's id or the target.
- **`dataset`**: for a document; default the project's default dataset.
- **`position`**: optional, from 0; moving a pin renumbers the others.

Move a pin with `PUT /v1/views/pin/:id` and `{ "position": 0 }`, and unpin with `DELETE /v1/views/pin/:id`. The `:id` may also be the pin's target, URL-encoded.

The list answers `{ views: [{ id, target, kind, label, dataset?, position, available, createdAt, updatedAt }], limit }`. `kind` is `doc`, `view`, `place` or `tool`. `available` is `false` when the document or type is gone or no longer readable for you; the Studio offers such a pin for removal.

Errors:

- **`409 pin_limit`**: the 8th pin. Unpin one first.
- **`422 pin_target_invalid`**: a target that is not one of the four forms, or a document or type you cannot read.

The rows of a documents view stay under the dataset:

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/v1/projects/:projectId/datasets/:dataset/views/:id/rows` | `content:read` | The rows: `{ view, linked?, rows, next, total, groups?, missing?, chart?, warnings?, people?, groq }`. |
| POST | `/v1/projects/:projectId/datasets/:dataset/views/:id/export` | `content:read` | The view's rows as CSV. See [CSV export](#csv-export). |
| GET | `/v1/projects/:projectId/datasets/:dataset/types/:type/header` | `content:read` | The type's database header, `{ type, header: { cover?, description? }, updatedAt, updatedBy }`. See [Database header](#database-header). |
| PATCH | `/v1/projects/:projectId/datasets/:dataset/types/:type/header` | `content:write` on the type | Change the header: `{ cover?, description?, dryRun? }`. |
| GET | `/v1/projects/:projectId/datasets/:dataset/templates` | `content:write` | The templates (with `?type=`, of one type) and each type's default. See [Templates](#templates). |
| GET | `/v1/projects/:projectId/datasets/:dataset/templates/:id` | `content:write` | One template. |
| POST | `/v1/projects/:projectId/datasets/:dataset/templates` | `content:write` on the type | Save a copy of a page as a template: `{ from, id?, title?, description?, children?, dryRun? }`. |
| POST | `/v1/projects/:projectId/datasets/:dataset/templates/:id/use` | `content:write` on the type | A new draft from a template: `{ id?, parent?, attributes?, type?, dryRun? }`. |
| PUT | `/v1/projects/:projectId/datasets/:dataset/types/:type/default-template` | `content:write` on the type | The type's default template: `{ template, dryRun? }` (`template`: an id or `null`). |

- **POST `/v1/projects/:projectId/datasets/:dataset/views/:id/rows`**: `people` labels the user ids of person values in the answer: `{ name, avatar?, former? }` under the profile rules ([People in answers](../../guides/notion-style-pages/database-views.md#people-in-answers)), never an email.

#### Documents views

A view belongs to a dataset and a type. A shared view is seen by everyone who can read the type; a personal view only by the person (or token) who saved it.

The view object. A key that does not fit (another layout's key, a field of the wrong kind, an unknown template) answers `422 view_invalid` at that key, with what is allowed in the message.

```text
{ id, type, name, kind: "table" | "board" | "list" | "gallery" | "calendar" | "timeline" | "map" | "chart" | "record",
  columns: string[], sort: [{ field, dir }], filter: [{ field, op, value? } | { any: [{ field, op, value? }] }],
  groupBy?, nested?, cover?, cardSize?, date?, endDate?, geo?, chart?: { by, sum?, type? }, template?,
  personal?, position, createdBy, updatedAt, default? }
```

- **`id`**: 1–64 letters, digits, `_` or `-`. Default views are `default.<type>.table` and `default.<type>.board`. They are not stored, so they cannot be saved or deleted.
- **A field**: a schema field path (`status`, `seo.title`), `_updatedAt`, `_createdAt`, `_id`, `status` (the publication status: `draft`, `changed`, `published`; `_status` when the type has its own `status` field).
- **`op`**: the Query tool's operators: `==`, `!=`, `<`, `<=`, `>`, `>=`, `match`, `in`, `defined`, `!defined`, `true`, `false`, plus `within` for dates. Each field kind allows a subset: the hint of a refusal lists it. People (`user` fields) take `==` and `!=`, or `in` for a list.
- **`filter`**: every entry must hold. An entry `{ "any": [...] }` is an OR group: it holds when one of its 1–10 conditions does. Groups do not nest and cannot filter the publication status.
- **Dynamic values**: they are resolved for whoever reads the view, when the rows are read.
  - `"@me"`: the reader, on a person field or property. A project token is nobody: it matches no one.
  - `"@today"`, `"@today-30d"`, `"@today+7d"`: a day relative to today in the project's time zone (UTC without one), on a date or datetime field with `==`, `!=`, `<`, `<=`, `>`, `>=`.
  - `within` takes a period: `today`, `yesterday`, `tomorrow`, `this_week`, `last_week`, `next_week`, `this_month`, `last_month`, `next_month`, `this_year`, `last_<N>_days` (the N days up to and including today) or `next_<N>_days` (today and the N days after it). Weeks start on Monday.
  - `"@page"`: the page a linked view sits in, the rows body's `page`. On a reference (`==`, `!=`), a list of references or an inverse relation (`in`); elsewhere `view_invalid`. Without `page` the rows answer `400 view_needs_page` ([This page](../../guides/notion-style-pages/database-views.md#this-page-and-the-blocks-own-filters)).
- **`kind`**: the layout ([Layouts](../../guides/notion-style-pages/database-views.md#layouts)). A `record` view is a form of the `columns` that creates documents.
- **`groupBy`**: a `string` field with `options.list` or a `boolean`. A board needs one.
- **`nested`**: `true` shows a table's rows as the page tree (Sub-pages). Tree types only. The other layouts ignore it. `false` is not stored.
- **`cover`**: galleries only. The `image` field the cards show, or `"none"` for cards without images. Left out: the type's preview image.
- **`cardSize`**: galleries only. `small`, `medium` (the default, not stored) or `large`.
- **`date`**: calendars and timelines, required there. A top-level `date` or `datetime` field, not localized; a calendar also takes `_createdAt` or `_updatedAt`. A timeline's bars start on it.
- **`endDate`**: timelines only. Another top-level `date` or `datetime` field, where the bars end. Left out: one-day bars.
- **`geo`**: maps only, required there. A top-level `geopoint` field.
- **`chart`**: charts only, required there. `by`: the field to group by, not translated per language (a `string` field, a `number` field with `options.list`, a `boolean`, a reference or a list of references, a list of strings, the publication status, or a `date` or `datetime` field by month). `sum`: a number field to add up (left out: count documents). `type`: `bar` (the default, not stored) or `line`.
- **`columns` of a record view**: the type's own fields, without hidden, read-only, `inverse` and `message` fields and without `parent`, `order` and `icon`.
- **A saved view whose field the schema lost**: a PUT that sends the stored parts back unchanged keeps them (the rows leave them out with `warnings`); new or changed parts are checked.
- **`header`**: not a key of a view. The cover and description belong to the type: the [database header](#database-header).
- **`template`**: the id of a [template](#templates) of the view's type. The view's **New** in the Studio starts from it instead of the type's default. A template deleted later is ignored.
- **`personal`**: `true` saves a view only you see. It needs `content:read`, not `content:write`. Other people get `404 view_not_found`. Turning a view shared (or a shared one personal) needs `content:write` on the type.
- **Limits**: 50 shared views per type, 50 personal views per person and type, 50 columns, 5 sort keys, 20 filters, names up to 100 characters.
- **Linked views**: a `databaseView` block in a page's rich text names a view by id ([Linked views](../../guides/notion-style-pages/database-views.md#linked-views)). The Studio reads it with these routes, as the reader: a view the reader cannot see answers `404`, and the page shows a placeholder.

The PUT body is the view without `id`, `position` optional (default: after the last view of the type). A view cannot move to another type.

The rows body: `{ cursor?, limit?, perspective?, group?, lang?, view?, expand?, collapse?, where?, params?, search?, meta?, range?, page?, block?, linked? }`.

- `limit`: 1–200, default 50; calendar, timeline and map views 1–1,000. A page of more than 200 rows carries no `values`, `media` or `meta`: the title, subtitle, icon, status and the layout's own `start`, `end` or `point`. `next` is the cursor of the next page, `null` on the last one.
- `perspective`: `drafts` (default) or `published`.
- `group`: on a board, only the rows of one column value (`null`: no value).
- `lang`: the locale of localized fields in filters and sorting.
- `view`: an unsaved definition run instead of the stored one, checked like a PUT.
- `expand`: nested views. Page ids whose sub-pages show, or `"all"`. Without it only the top level shows; with filters, the ancestors of the matches start expanded.
- `collapse`: nested views. Page ids whose sub-pages stay hidden. It wins over `expand`.
- `where`: an extra GROQ-lite filter ANDed with the view's filters, at most 4,000 characters. It runs as you. `groq` includes it.
- `search`: words to search for, at most 200 characters. Only the rows the [search engine](querying.md#search) matches (the best 1,000), ranked by relevance when the view has no sort of its own, each with `highlights`.
- `params`: the `$parameters` of `where` and `meta` (at most 40). `$type`, `$lang`, `$ids`, `$page` and `$v<n>` are the view's own: `400 bad_request`.
- `meta`: extra values per row, `{ "<key>": "<GROQ-lite expression>" }`, at most 20 keys of letters, digits and `_`. They come back as `row.meta`.
- `range`: calendar and timeline views. `{ "from": "YYYY-MM-DD", "to": "YYYY-MM-DD", "tz"?: "<IANA zone>" }`, days inclusive, at most 400; `tz` defaults to the project's time zone. Only documents on those days (a timeline: bars that overlap them). Another layout answers `400 bad_request`.
- `page`: the id of the page a linked view sits in. `"@page"` in the filters is this page, the parameter `$page` in `groq`. A page you cannot read answers `404 page_not_found`, like one that does not exist. A release version (`versions.<release>.<id>`) is read in that release, over the drafts; `"@page"` is then `<id>`.
- `block`: with `page`, the `_key` of the page's `databaseView` block. Its own `filter`, `sort` and `filterMode` apply, read from the page as you read it. A block of another view answers `400`, a missing block `404`.
- `linked`: a linked view's own parts sent directly, `{ "filter"?, "sort"?, "filterMode"?: "and" | "replace" }`. The filters are added to the view's (`replace`: instead of them); the sort replaces the view's. A part whose field does not fit the type is left out with a `warnings` entry; a wrong shape answers `400 bad_request`. The answer's `linked` is what was applied; `view` stays the saved view.

Each row is `{ _id, title, icon, subtitle?, media?, meta?, values: { <column>: value }, group?, status, _updatedAt, highlights? }`. Values are as stored. `highlights` (with `search`): `[{ path, snippet }]`, as in [search hits](querying.md#search).

- `title`: the editor's title field, else `preview.select.title`, else a `title`, `name`, `label` or `heading` field, else the first text field.
- `subtitle`: `preview.select.subtitle`, when the type has one and the row a value.
- `media`: the row's image as stored. A gallery's is its `cover` field; otherwise `preview.select.media`, the featured image or the first image field. Left out when there is none. A board adds `groups: [{ value, title, count }]`, the columns in order with their counts over the whole view.

The other layouts:

- **Calendar and timeline**: each row adds `start` and (timeline) `end`, the stored values of `date` and `endDate`. Only documents with a date are listed; `missing` counts the matching documents without one. `total` counts the listed ones (in `range`).
- **Map**: each row adds `point: { lat, lng }`. A point geopoint is its pin; an area or a line, its middle. Only documents with a location are listed; `missing` counts the rest.
- **Chart**: the answer adds `chart: { by, measure: "count" | "sum", sum?, type, buckets: [{ value, label, count, sum? }], total, other? }` over every matching document (the rows are only the first page). Dates group by month (`"2026-11"`), references by the referenced id (labelled with its title when you may read it, else its id), lists by each value. The last bucket is `"No value"` (`value: null`). At most 50 buckets: the rest fold into one `"Other (n)"` bucket and `other` counts them.

`groq` is the same page as one GROQ-lite query with its parameters: `{ query, params, exact, dynamic? }`. Run it with `/data/query` in the same perspective. `exact` is `false` when the view filters by publication status, returns one board column (`group`), nests sub-pages or reads a `range`: those steps run after the query. A calendar, timeline or map query lists only documents with a value in its field (`defined(…)`); `exact` is `false` for these layouts, since values that are not a date or a location are left out after it. `dynamic: true` means the view uses `"@me"` or relative dates: `params` hold their values for you, today.

A nested view returns the rows in page-tree order. Siblings follow `sort`; without one, the tree's order. Each row adds `parent` (null at the top), `depth`, `children`, `expanded` and `context: true` for an ancestor that only shows because a sub-page matches the filters. `total` counts the matching pages. Paging runs over the visible rows, after nesting, so a parent always comes before its sub-pages. See [Sub-pages (nested views)](../../guides/notion-style-pages/database-views.md#sub-pages-nested-views).

The view runs with your permissions (dataset scope and type scope). A type you cannot read answers `404` (`not_found` for `?type=`, `view_not_found` for a view). A saved view that names a removed field runs without that part and returns `warnings`.

Errors: `422 view_invalid` (`details.path`, such as `filter[0].op`, `date` or `chart.by`, and a hint), `404 view_not_found`, `400 bad_request` (cursor, limit, perspective, `where`, `params`, `meta`, `range`; a malformed `where` is the query's own `400`).

The examples share the address of the saved views:

```bash
VIEWS="$SEPARE/v1/views/documents"
SCOPE="scope=project:$PROJECT&dataset=production"
```

A board of the demo's handbook pages by state:

```bash
curl -X PUT "$VIEWS/state-board?$SCOPE" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "type": "handbook", "name": "State board", "kind": "board", "groupBy": "state" }'
```

A gallery of the demo's blog posts with their images, small cards:

```bash
curl -X PUT "$VIEWS/post-cards?$SCOPE" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "type": "post", "name": "Cards", "kind": "gallery",
        "cover": "mainImage", "cardSize": "small", "columns": ["author"] }'
```

A calendar of the demo's posts on their publish date:

```bash
curl -X PUT "$VIEWS/post-days?$SCOPE" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "type": "post", "name": "Days", "kind": "calendar", "date": "publishedAt" }'
```

A chart of the posts per category:

```bash
curl -X PUT "$VIEWS/post-chart?$SCOPE" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "type": "post", "name": "Per category", "kind": "chart",
        "chart": { "by": "categories" } }'
```

A personal view of your open pages that are due this week or have no due date:

```bash
curl -X PUT "$VIEWS/my-week?$SCOPE" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "type": "handbook", "name": "My week", "personal": true,
        "filter": [
          { "field": "owner", "op": "==", "value": "@me" },
          { "any": [
            { "field": "due", "op": "within", "value": "this_week" },
            { "field": "due", "op": "!defined" } ] } ] }'
```

#### Database header

The cover image and description above every view of a type (the Studio's full-width database). One header per type and dataset, the same in every view, as in Notion ([The database header](../../guides/notion-style-pages/database-views.md#the-database-header)).

```text
GET   /v1/projects/:projectId/datasets/:dataset/types/:type/header
PATCH /v1/projects/:projectId/datasets/:dataset/types/:type/header?dryRun=
```

- **Read** (`content:read`): `{ type, header: { cover?, description? }, updatedAt, updatedBy }`. A type without a header answers `header: {}`. The views list of the type carries the same `header`.
- **Change** (`content:write` on the type, as for a shared view): only the keys you send change.
  - `cover`: an image asset id (`image-…`, `private-image-…` in a private type). `null` or `""` removes it.
  - `description`: plain text, at most 2,000 characters, trimmed. `""` is kept: the Studio shows no description, not the type's. `null` removes it, so the type's schema description shows.
  - `dryRun`: in the body or the query string. Checks the change and returns the result without saving it.
- **Answer**: `{ type, header, updatedAt, updatedBy, changed, dryRun? }`. A header left empty is deleted. A change is recorded as `view.header_saved` in the activity log.
- **Errors**: `422 view_invalid` (`details.path`: `cover`, `description` or an unknown key, with a hint), `403 forbidden` without `content:write` on the type, `404 not_found` for a type you cannot read (a private type, a type outside your type scope, or one that does not exist).

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/datasets/production/types/post/header" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{ "description": "How many posts each category has, and when they go out." }'
```

MCP: `call_api` on this route; `list_views { type }` reads it.

#### Templates

Page and database templates ([Templates](../../guides/notion-style-pages/templates.md#templates)). A template is a document of its type with `_template: true`: always private, in no query, view, tree or search result. These routes list and use them.

```text
GET  /v1/projects/:projectId/datasets/:dataset/templates?type=<type>
GET  /v1/projects/:projectId/datasets/:dataset/templates/:id
POST /v1/projects/:projectId/datasets/:dataset/templates?dryRun=
POST /v1/projects/:projectId/datasets/:dataset/templates/:id/use?dryRun=
PUT  /v1/projects/:projectId/datasets/:dataset/types/:type/default-template?dryRun=
```

Permissions:

- Every route needs `content:write` on the dataset; with a type scope, on the template's type. A token with `content:read` only (a website's read token) gets `403 forbidden`, anonymous callers `401`.
- A type you cannot read answers `404 not_found`. A template of a private type, or one set private, also needs the grant for that type's private content, as the page would.

**List** (`GET …/templates`): the root pages of the templates, the type's default first, then A–Z.

```text
{ dataset, type, defaults: { <type>: <template id> | null },
  templates: [{ id, type, title, icon, description, status: "draft" | "changed" | "published",
                pages, pageIds, placeholders, default, createdAt, updatedAt,
                preview: { text, properties: [{ name, title, value, list? }], children } }] }
```

- `pages`: the template with the pages below it (page trees). `pageIds`: their ids, root first.
- `placeholders`: the ones its values hold, from `"@me"`, `"@today"`, `"@now"` and `"$parent"`.
- `preview.text`: the start of the body (280 characters). `preview.properties`: up to eight values it sets, with option titles and placeholders as written. `preview.children`: the titles of up to eight child pages.
- Without `type`: every type you can write that can have templates. A `type` that cannot have templates answers `422 templates_not_supported`.

**One** (`GET …/templates/:id`): the same entry. A page, or a page inside a template, answers `404 template_not_found`.

**Save a page as a template** (`POST …/templates`):

- `from`: the page to copy (its draft when there is one). It is not changed.
- `id`: the template's id (default: generated). `title`: its name (default: the page's title). `description`: one sentence for the New menu, at most 280 characters.
- `children`: page trees, take the pages below it along (default `true`).
- Answer (`201`; `200` for a dry run): a write result plus `id`, the template's id. The copies are drafts.

**Use a template** (`POST …/templates/:id/use`):

- `parent`: the page the new page goes under. In a page tree, its parent (a page of the type, not a template). For any type, what `"$parent"` in the template stands for.
- `attributes`: values set on the new page, such as its title.
- `id`: the new page's id (default: generated). `type`: when given, the template must be of it.
- The new page is a draft with the template's values, body and child pages (page trees), without `_template`. Placeholders resolve; slugs come again from the new title; a page tree's page goes last among its siblings.
- Answer (`201`; `200` for a dry run): a write result plus `id` (the new page) and `template`.

**The default template** (`PUT …/types/:type/default-template`): `{ template: <template id> | null }`. The Studio's **New** and **New page** start from it. Answer: `{ type, default, changed, dryRun? }`. Recorded as `template.default_set`. It is kept per dataset and type. A saved view names its own with [`template`](#documents-views).

Errors: [Template error codes](error-codes/content-features.md#template-error-codes).

```bash
curl -s -X POST "$SEPARE/v1/projects/$PROJECT/datasets/production/templates" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{ "from": "handbook-onboarding", "title": "Onboarding plan", "dryRun": true }'
```

The page tree route takes `?templates=true` for the tree of the type's templates alone (their editor's child pages). It needs `content:write` on the type (`403` otherwise).

MCP: `list_templates`, `create_template`, `create_document { template }`; a type's default through `call_api`.

### CSV export

`POST /v1/projects/:projectId/datasets/:dataset/views/:id/export` (`content:read`) answers the rows of a view as CSV (`text/csv`, UTF-8 with a byte order mark), as a download.

The body is optional:

```text
{ view?: { unsaved definition }, perspective?: "drafts" | "published", lang?: "<locale>", allFields?: true,
  page?: "<document id>", block?: "<_key>", linked?: { filter?, sort?, filterMode? } }
```

- **A linked view**: `page`, `block` and `linked` export it as its page shows it, as for the [rows](#documents-views).

- **What is in it**: exactly what the view shows: its filters, sort and columns, every page of them, up to 50,000 rows. `X-Separe-Rows` says how many; `X-Separe-Truncated: true` says the view had more.
- **A whole type**: id `default.<type>.table` with `allFields: true` exports every top-level field.
- **Columns**: `_id`, the title field, then the view's columns. The header row has field names, so the [CSV import](documents.md#upsert-and-csv-import) maps the file back.
- **Values**: references and people as ids, lists joined with `; `, slugs as text, localized fields in `lang` (default: the project's default locale), objects as JSON. A text that a spreadsheet would run as a formula (it starts with `=`, `+`, `-` or `@`) gets a leading `'`, which the import removes.
- **Access**: the export runs as you, like the rows. Types and private types you cannot read are `404`; private documents you cannot read are not in it. Every export is recorded in the activity log (`view.exported`).

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/datasets/production/views/default.contact.table/export" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{ "allFields": true }' -o contacts.csv
```

### Dataset details

`GET /v1/projects/:projectId/datasets/:name` answers what a dataset holds, how to reach it and what can be done with it. MCP: `get_dataset`. Studio: **Settings › Data › Datasets › <name>** ([Datasets guide](../../guides/datasets.md#dataset-details)).

The counts come from the store's indexes: a `GROUP BY` over document types, and `COUNT` over revisions and transactions. No document body is read, except the asset documents' `size`.

```bash
curl "$SEPARE/v1/projects/$PROJECT/datasets/production" -H "Authorization: Bearer $TOKEN"
```

| Field | Content |
|---|---|
| `dataset` | `{ id, name, visibility, createdAt, default }` |
| `urls` | `api`, `query`, `doc` (with `<id>`), `mutate`, `actions`, `assets: { images, files }` (uploads), `media` (where files are served), `live`, `export` |
| `client` | A `createClient({ … })` snippet for the `separe` package (with a token line for private datasets) |
| `documents` | Document counts by state and type. |
| `assets` | `images` and `files`, each `{ count, bytes }`, plus `count` and `bytes` |
| `history` | `{ revisions, oldestRevision, transactions, retention: { enabled, days, keepLast } }` |
| `lastWrite` | `{ at, transactionId, author: { id, kind: "user" \| "token" \| "system", name } }` or `null` |
| `requests` | The last 7 days from [analytics](activity-and-analytics.md#analytics), Studio traffic left out: `{ range, from, to, excluded, requests, errors, serverErrors, errorRate, p95, approximate }`. |
| `access` | `visibility` and `anonymous` (what callers without a token can read). |
| `operations` | What the caller can do with the dataset. |
| `unavailable` | `[{ field, reason }]`: what the server left out and why |

- **`documents`**: `published`, `drafts`, `versions` (in open releases), `releases` (open releases with versions here), and `types`, largest first:

  ```text
  types: [{ type, title, inSchema, private, published, drafts, versions, total }]
  ```

  - Asset documents are counted under `assets`.
  - Only the types the caller may read are counted. Private types (form submissions) need their type named in `types.read`, and custom roles see their read list.
  - Left-out types are reported in `unavailable`.
- **`operations`**: one entry each for `setDefault`, `visibility`, `copy`, `export`, `backup`, `promote`, `retention` and `delete`:

  ```text
  [{ id, label, method, path, body?, mcp, permission, allowed, reason?, effect }]
  ```

  - `path` and `method` are the route to call.
  - `mcp` is the MCP tool: `update_dataset`, `copy_dataset`, `export_dataset`, `create_snapshot` or `promote_dataset`. It is `null` for the default and visibility, which go through `call_api`, and for pruning revisions and deleting the dataset, which are Studio only for agents.
  - `reason` says why the caller may not run it, for example: the default dataset cannot be deleted, or a token without `admin`.
- **`requests`**: `null` without `analytics:read` or when analytics is off
- **`access`**: Admins also get `tokens` (`scope: "dataset" | "all"`, `agent`), custom `roles`, `cors` (per project) and the dataset's `webhooks`

## Backups and data ops

Export, import, snapshots, backup targets and schedules, promotion, deploys and field renames. Guide: [Backups and migration](../../self-hosting/backups-and-migration.md). Target configuration: [Backup targets](../backup-targets.md).

- Every route needs `admin` on the project, except a single-dataset export. That needs `content:read` on the dataset, and only contains what the caller can read. Without `content:private-fields` its documents carry no [private fields](../schema/fields.md#private-fields); admins export everything.
- The archive import into one dataset (`POST /p/:projectId/v1/import/:dataset`) needs `content:write`, and `admin` with the archive's schema or settings, listed in its row.
- Writes are audited.
- The CLI calls these routes: `separe dataset`, `separe backup` and `separe migration` ([CLI: dataset](../cli/data.md#dataset), [backup](../cli/data.md#backup)).
- So do the MCP tools `create_snapshot`, `list_snapshots`, `get_snapshot`, `export_dataset` and `import_archive`.
- Studio only for agents and tokens (`403 studio_only`, [Agent boundaries](../permissions.md#agent-boundaries)): restoring (except a dry run), deleting and pruning snapshots, and backup targets. Promoting a dataset, applying a settings file and copying to another server wait for a person's approval.

| Method | Path | Description |
|---|---|---|
| GET, POST | `/v1/projects/:projectId/export` | Streams a `.tar.gz` export: a project, a dataset or a selection of documents. |
| POST | `/p/:projectId/v1/import/:dataset` | Body: a Separe or Sanity `.tar.gz`, or NDJSON. Its documents and media into this dataset, through the write pipeline (`content:write`; `admin` with `schema` or `settings`). |
| GET | `/v1/projects/:projectId/snapshots` | `{ snapshots }`, each with `createdBy`, `schedule` and `restoreOf`. `?target=` (default all), `?kind=` (one or more of `manual`, `scheduled`, `safety`, `deploy`, `migration`, comma-separated), `?rescan=1` re-reads the target's index. |
| POST | `/v1/projects/:projectId/snapshots` | `{ target?, datasets?, label? }` → `201 { snapshot }`. `403 project_backups_disabled` while an instance admin has turned the project's backups off. |
| GET, DELETE | `/v1/projects/:projectId/snapshots/:id` | Inspect (manifest, datasets, counts, sizes, who made it, its activity path) or delete. `?target=` (inspect: the target that holds it, else `local`; delete: `local`). |
| GET | `/v1/projects/:projectId/snapshots/:id/diff` | `?target=`, `against=live\|<id>`, `againstTarget=`, `datasets=` → added, changed and removed documents per dataset. |
| POST | `/v1/projects/:projectId/snapshots/:id/restore` | `{ target?, datasets?, ids?, schema?, settings?, mapDatasets?, dryRun?, notify?, discussions?, redirects? }`. |
| POST | `/v1/projects/:projectId/snapshots/:id/copy` | `{ from?, to }`: copy a snapshot between targets. |
| GET | `/v1/projects/:projectId/snapshots/:id/download` | The snapshot as a `.tar.gz` import archive. `?target=`. Other people's personal [notes](collaboration.md#notes) and their files are left out unless the caller is the instance admin. |
| POST | `/v1/projects/:projectId/snapshots/rescan` | `{ target }`: rebuild the snapshot list from the target's files. |
| POST | `/v1/projects/:projectId/snapshots/prune` | `{ target, retention? }` (`keepLast`, `keepHourly`, `keepDaily`, `keepWeekly`, `keepMonthly`); also deletes asset files no remaining snapshot uses. |
| GET | `/v1/projects/:projectId/backup/kinds` | Target kinds with their fields, and `secretKeyConfigured` (`SEPARE_SECRET_KEY` set). |
| GET, POST | `/v1/projects/:projectId/backup/targets` | List or create backup targets. |
| PATCH, DELETE | `/v1/projects/:projectId/backup/targets/:id` | Change or remove a target. |
| POST | `/v1/projects/:projectId/backup/targets/:id/test` | Write, read and delete a probe object: `{ ok, message, ms?, code?, hint?, details? }`. The result is stored on the target. |
| GET, POST | `/v1/projects/:projectId/backup/schedules` | List; create `{ name, cron, target, datasets?, retention?, enabled? }` (`400 bad_schedule`). |
| PATCH, DELETE | `/v1/projects/:projectId/backup/schedules/:id` | Change or remove a schedule. |
| POST | `/v1/projects/:projectId/backup/schedules/:id/run` | Run it now. |
| GET | `/v1/projects/:projectId/backup/policy` | `{ enabled, policy, hint, organization, organizationAdmin }`: who decides about the project's backups ([below](#project-backup-policy)). |
| POST | `/v1/projects/:projectId/datasets/:name/promote` | Copy `:name` into another dataset: `{ to, mode?: "published" \| "all" (default published), deleteMissing?, ids?, dryRun?, createTarget?, redirects?, reviewException? }`. `redirects` (default `true` without `ids`) carries the managed redirects. |
| POST | `/v1/projects/:projectId/copy-to-server` | Copy to another server: push a snapshot to another Separe server and restore it there: `{ target (a "separe" target), datasets?, snapshotId?, schema?, settings?, dryRun? }`. |
| POST | `/v1/projects/:projectId/migrate/rename-field` | `{ type, from, to, datasets?, schema?, dryRun? }`: rename a field in every document (and the schema), after a snapshot. |
| GET | `/v1/projects/:projectId/backup/store` | `?prefix=` → `{ items }`: the project's object store, which a remote `separe` target writes to during deploys. |
| GET, HEAD, PUT, DELETE | `/v1/projects/:projectId/backup/store/*` | One object of that store (`400 invalid_key` for unsafe keys). |

- **GET `/v1/projects/:projectId/snapshots`**: Each row's `summary` has `bytes`, what the snapshot added to its target, and `totalBytes`, its full size: what a restore brings back. A row without `totalBytes` gets it when the snapshot is inspected. `rescanned: true` marks a row a rescan found: its `bytes` is the full size, and what it added is not known. `createdBy` is `{ kind: "user" | "token" | "schedule" | "system", id, name }` or `null` when nothing recorded it. A safety snapshot taken before a restore has `restoreOf: { id, createdAt, label, targetId, exists }`. An unknown `kind` is `400 bad_request`.
- **GET `/v1/projects/:projectId/snapshots/:id`**: The manifest without the schema definition (`schema: { version, types }`), plus `targetId`, `compression`, `createdBy`, `schedule`, `restoreOf`, and:
  - `sizes: { added, total, data, files, documents }`: `added` is `null` for a rescanned snapshot, `documents` (before compression) is `null` for snapshots that did not record it.
  - `activity: { path, allowed }`: the [activity](activity-and-analytics.md) route filtered to this snapshot (`targetType=snapshot&target=<id>`), and whether the caller has `activity:read`.
  - MCP: `get_snapshot` returns the same with the events.
- **POST `/v1/projects/:projectId/snapshots/:id/restore`**: Takes a safety snapshot first (`safetySnapshot`). Run with `dryRun: true` first. A restore without `ids` merges back the snapshot's [discussions](collaboration.md#discussions) that are gone (`discussions` in the answer); `discussions: false` leaves them alone. It also puts back each dataset's redirects as the snapshot holds them (`datasets[].redirects { restored, removed, unchanged }`); `redirects: false` leaves them alone ([Redirects in a restore](../../self-hosting/backups-and-migration.md#redirects-in-a-restore)). The restored documents get their [lists](../../guides/access-control/document-sharing.md#what-restricted-means) back (`datasets[].access { lists, dropped, skipped }`: documents that got a list, people without an account here, restricted lists not applied because the document would be public).
- **POST `/v1/projects/:projectId/migrate/rename-field`**: `from` is a name or a path (`seo.title`, `steps[].title`, `sections[hero].title`); `type` may be a reusable group. The answer lists the places in `sites`. A new name that is in use is `409 conflict` (`422 invalid_schema` when an including type has it). See [Renaming a field](../../self-hosting/backups-and-migration.md#10-renaming-a-field).
- **GET, HEAD, PUT, DELETE `/v1/projects/:projectId/backup/store/*`**: A `PUT` answers `507 insufficient_storage` when it would leave less free disk than the larger of 1 GiB and 5 % of the disk, and `409 quota_exceeded` when the organization has a `storageBytes` quota and its assets plus the stores of its projects would pass it.

- <a id="project-backup-policy"></a>**GET `/v1/projects/:projectId/backup/policy`**:
  - `enabled`, `policy: { reason, at } | null` and `hint`: whether an instance admin turned the project's backups off ([Server backups](../../self-hosting/server-backups.md#the-hub-every-projects-backups)).
  - `organization`: the organization's [backup policy](../../guides/organization-backups.md) while it covers the project, else `null`: `status`, `cron`, `retention`, `targets` (names and kinds), `lastRunAt`, `lastStatus`, `lastSuccessAt`, `nextRunAt`.
  - `organizationAdmin`: whether you administer the organization.
  - While a policy covers the project, changing its schedules and targets, snapshots on other targets and deleting what the organization keeps answer `403 organization_backup_policy`. `POST …/snapshots` without `target` uses the policy's first target.
- **GET, POST `/v1/projects/:projectId/backup/targets`**: list targets, or create `{ name, kind, config, encrypt? }`.
  - `kind` is `local`, `s3`, `sftp`, `ftp`, `rclone` or `separe`. `GET …/backup/kinds` lists each kind's fields (`name`, `label`, `type`: `string`, `text`, `number`, `boolean` or `select`, `required`, `secret`, `options`, `default`, `showIf`, `warn`, `operatorOnly`) and the kind's `scopes`, `operatorOnly` and `network`.
  - `409 target_exists`.
  - `400 private_address` when a project admin's `sftp` or `ftp` target names a private host (unless `SEPARE_ALLOW_PRIVATE_NETWORK=1`). `400 ssh_key_invalid` / `ssh_key_unsupported` for a private key rclone cannot read.
  - Secrets are never returned.
  - Kinds that reach the server need an instance admin (`403 instance_admin_required`).
- **GET, POST `/v1/projects/:projectId/export`**: `?dataset=` (one dataset) or `?datasets=a,b` (project export: settings, roles and the listed or all datasets), `assets=0`, `drafts=0`, `types=a,b` (the media those documents use come along, not every asset), `comments=1`. `POST` takes the same options as a JSON body. Audited as `dataops.export`.
  - `comments=1`: also the comments of the exported documents, with their attachments and reactions ([Export with comments](../../self-hosting/backups-and-migration.md#export-with-comments)). Off by default; needs the comments module (`404 module_disabled`) and a caller who may read comments in every exported dataset (`403 comments_forbidden` for a website's read token). Non-admins get no comments from the Trash.
  - A selection of one dataset ([Export a selection](../../self-hosting/backups-and-migration.md#export-a-selection)): `ids` (document ids and asset ids; both versions of a document come along), `query` (a GROQ-lite query run as the caller; every `_id` in its result) and `references=direct` (the documents they reference, one level).
  - A selection carries only the asset documents and files its documents use, and the assets selected by id.
  - Errors: `404 not_found` for an id that is not in the export (with `details.ids`), `400 query_parse_error`, `400 bad_request` for a selection without `dataset` or `references` without a selection.
- **POST `/p/:projectId/v1/import/:dataset/notion`**: a Notion export (`.zip`, Markdown & CSV) into this dataset. See [Notion import](#notion-import).
- **POST `/p/:projectId/v1/import/:dataset`**: imports a Separe export (a project, a dataset or a selection), a Sanity export or NDJSON into this dataset ([Import an archive](../../self-hosting/backups-and-migration.md#import-an-archive)). Returns the plan, or the result with `201` when written. Audited as `dataops.import`. The permission is checked before the body is read.
  - The body is the archive (`Content-Type: application/gzip`), up to `SEPARE_MAX_IMPORT_MB`.
  - `dryRun=1`: the plan only. An import runs unless you ask for a dry run; the MCP tool `import_archive` takes `dryRun: true`, and its import needs `confirm: true`.
  - `conflict`: what happens to ids that exist here. `skip` (the default) leaves them alone, `overwrite` replaces them after a safety snapshot of the dataset (`safetySnapshot`), `newIds` imports copies with new ids (references between the imported items follow).
  - `as`: `draft` (the default) writes every document as a draft (of each document the draft wins over its published version), `published` publishes them, and `archive` keeps each version as the archive has it (published ones published, drafts as drafts). `published` and `archive` need `content:publish` and leave invalid published documents out.
  - `sourceDataset`: the dataset of a project archive to import (a project archive with several datasets needs it).
  - `schema=1` applies the archive's schema first: its types replace this project's (`admin` and `schema:write`). `settings=1` applies the archive's project settings (locales, sites) and custom roles (`admin`). Without them, documents of a type this project lacks are `unknown_type` errors in the plan.
  - `allowRemoteAssets=1`: a Sanity export's assets referenced by URL are downloaded.
  - `comments=0` leaves an archive's comments out. For admins they come back by default, for the documents this import writes (with `overwrite`, every document of the archive that is here), with the restore rules: authors and reactions only from a file this server signed for this project. Other callers get a warning instead.
  - Assets go through the normal upload (Settings › Media, deduplicated by content) and keep their metadata and folder. Documents are written in one transaction (revision kind `import`), at most 10,000 documents and assets.
  - It needs `content:write`, plus `assets:write` when the archive has assets.
  - Errors: `413 too_large`, `403 forbidden` (`details.required: "admin"` for the schema or the settings), `422 corrupt_asset`, `400 invalid_archive`, `400 empty_archive`, `400 bad_request` (a project archive with several datasets and no `sourceDataset`), `409 dataset_frozen`.
  - The answer:

    ```text
    { dryRun, format: separe | sanity | ndjson, dataset, conflict, as, source: { projectId, dataset } | null,
      schema: { sourceVersion, targetVersion, sameProject, applied: applied | unchanged | none }, settings, roles?,
      counts: { create, update, unchanged, skip, error },
      items: [{ kind, id, targetId, type, title, status, reason?, message?, existing?, issues? }],
      missingReferences: [{ from, to, asset }], warnings, renamedIds?, skipped?, comments?, safetySnapshot?,
        transactionId? }
    ```
- **POST `/v1/projects/:projectId/datasets/:name/promote`**: takes a safety snapshot of `to`. Returns `{ from, to, mode, dryRun, diff, draftsLeft, redirects, restricted, result?, safetySnapshot? }`. MCP: `promote_dataset`.
  - `restricted`: the promoted documents that stay [restricted](../../guides/access-control/document-sharing.md) to the same people in the target. A page that only inherits its restriction gets its own list there.
  - `draftsLeft`: the source's drafts the promotion does not copy (`0` with `mode: "all"`).
  - `redirects`: the source's manual redirects merged into the target: `{ carried: true, created, updated, unchanged, kept, conflicts[], warnings }`. A conflict is a `from` (with `site` and `lang`) both datasets have with a different target; the source's wins, and the entry shows both (`source`, `target`). `kept` counts the target's own redirects, which always stay. Automatic redirects stay behind: the target makes its own.
  - With `ids` or `redirects: false`: `{ carried: false, reason: "ids" | "off", left, hint }`.
  - A redirect that would make a loop in the target refuses the promotion with `409 redirect_loop` before any document is written. The safety snapshot holds documents, not redirects.

### Notion import

```text
POST /p/:projectId/v1/import/:dataset/notion?dryRun=1&pageType=<type>&publish=1&overwrite=1&columns=<JSON>
Content-Type: application/zip
```

The body is a Notion export (**Markdown & CSV**, up to 512 MB, or `SEPARE_MAX_IMPORT_MB` when that is lower). The answer is the mapping report: `200` for a dry run, `201` when written. Audited as `dataops.import_notion`. The guide is [Migrating from Notion](../../guides/migrating/notion.md#import-an-export).

- **Permissions**: `content:write` on the dataset before the body is read; `assets:write` for files; `schema:write` when types are created; `content:publish` with `publish=1`.
- **Query**: `dryRun=1`; `pageType`, an existing tree type for the pages (default `notionPage`); `publish=1`; `overwrite=1`, replace pages edited in Separe that changed in Notion too ([Import again](../../guides/migrating/notion.md#import-again)); `columns`, `{ "<database>": { "<column>": "<kind>" } }`.
- **Errors** ([meanings](error-codes/operations.md#backups-snapshots-and-data-ops)): `400 bad_request` (`columns`), `422 invalid_archive`, `413 too_large` (a limit, or longer than 5 minutes), `422 invalid_type`, `409 document_exists` (an id used by another type), `403 forbidden` and `409 schema_managed_in_code`. Every check runs before anything is saved; a later failure has `details.partial` (types created, files uploaded, documents written).
