---
updated: 2026-12-31
---

# MCP: core tools

The core set every agent gets, `run_document_actions`, and how agents work with live content, visual editing and agent-friendly input.
How tools are grouped, toolsets, results, errors and paging are on the [MCP tools reference](../mcp-tools.md) page.

**On this page**

- [Core tools](#core-tools)
- [run_document_actions](#run_document_actions)
- [Working with content](#working-with-content)

## Core tools

The core set has 27 tools. A project token lists 26, because `list_projects` is hidden there. A personal agent token, an account connection or an organization token lists `list_projects` in every case, and with it `list_organizations` and `create_project` (when it may create projects).

**Its size has a budget.** Most clients send the listed tools with every model call. So the core list (the JSON of `tools/list`) stays under 45,400 characters on any content model, and one core tool under 3,500. That is why the release tools, `get_asset`, `update_assets` and `decide_task` are in toolsets of their own (`releases`, `media`, `reviews`). The Studio assistant and custom agents keep the release and asset tools in their own core sets.

**It grows with the content model.** A project with page trees (a type with the `tree` option or a `parent` reference to itself), Notion-style types or [knowledge sources](../../guides/ai-assistant.md#knowledge-base-and-citations) also lists `get_page_tree`, `get_backlinks`, `move_page` and `list_mentionable_people` (people to @mention in page text). The demo project does. The server instructions name them after "Tools loaded: core".

Rules for the tools on this page:

- Tools that work on content take an optional `dataset`. The default is the project's `defaultDataset`.
- Tools marked **strict** reject invalid drafts by default. Pass `strict: false` to save them anyway.
  - A strict write also refuses a field the schema does not have: `422 field_not_in_schema`, with the nearest field name in `didYouMean` and the hint. Nothing is written. A value the document already holds can stay as it is or be removed with `unset`. See [Fields the schema does not have](../validation-codes.md#fields-the-schema-does-not-have).
- `dryRun: true` validates and returns the result without saving.
  - A dry run of a document write (`create_document`, `edit_document`, `mutate`, `publish`, `unpublish`, `discard_draft`, `delete_document`, `run_document_actions`) leaves `documents` out and says how many (`documentsOmitted`). `create_document`, `edit_document`, `mutate` and `run_document_actions` take `returnDocuments: true` to return the documents as they would be stored.
- **confirm** marks tools that need `confirm: true`, or `dryRun: true` to preview.
- "Write result" is the [mutation response](../mutations-and-actions.md#response): `{ transactionId, dryRun, results, validation, documents? }`.

The table lists each tool's policy group and permission (`–` is `content:read`). The arguments and results follow it.

| Tool | Group | Permission |
|---|---|---|
| `get_project_context` | `context` | – |
| `describe_api` | `context` | – |
| `list_projects` | `context` | – |
| `whoami` | `context` | – |
| `search_docs` | `context` | – |
| `read_docs` | `context` | – |
| `get_schema` | `content.read` | – |
| `upsert_type` | `schema` | `schema:write` |
| `query` | `content.read` | – |
| `search_documents` | `content.read` | – |
| `get_document` | `content.read` | – |
| `get_history` | `content.read` | – |
| `validate_documents` | `content.read` | – |
| `create_document` (strict) | `content.write` | `content:write` |
| `edit_document` (strict) | `content.write` | `content:write` |
| `publish` | `content.publish` | `content:publish` |
| `unpublish` | `content.publish` | `content:publish` |
| `discard_draft` | `content.write` | `content:write` |
| `delete_document` (confirm) | `content.publish` | `content:publish` |
| `run_document_actions` | `content.write`, or `content.publish` when it changes what is published | `content:write` (+ each action's) |
| `list_assets` | `content.read` | – |
| `upload_asset` | `media` | `assets:write` |
| `get_settings` | `content.read` | – |
| `update_settings` | `settings` (per scope and section) | `admin` |
| `list_tasks` | `reviews` | – |
| `call_api` | `api` (per route) | `content:read` (+ the route's) |
| `call_tool` | the tool it runs | the tool's |

> [!NOTE]
> A token restricted to some datasets gets `403` with `required: "dataset:<name>"` for the others.

These tools are not in the core set. Call them by name, or load their toolset:

- on this page: `search_everywhere`, `get_revision_diff` and `list_asset_folders` (`content.read`), and `restore_revision` (`content.write`);
- `releases`: `list_releases`, `create_release`, `add_to_release` ([Release tools](#release-tools));
- `media`: `get_asset` (group `content.read`), `update_assets` (group `media`, also `content.publish`) ([Media tools](#media-tools));
- `reviews`: `decide_task` ([Settings, tasks and the API](#settings-tasks-and-the-api));
- `context`: `list_organizations` ([Organizations](instance.md#organizations));
- `content.read`: `wait_for_changes`, `check_data_integrity`, `list_deleted_documents`, `get_media_stats`, `list_similar_assets` ([content.read](content.md#contentread));
- `content.write`: `mutate`, `clean_up_document_data`, `restore_deleted_document` ([content.write](content.md#contentwrite));
- `schema`: `delete_type` ([schema](project-admin.md#schema)).

### Context tools

- **`get_project_context`** `{ tools?, setup? }`: start here. It returns:
  - the project, `instructions`, locales, `sites` (`[{ id, name, url, locales? }]`; their routing is `get_settings { section: "sites" }`), your `role` (a member's role, or a project token's role: `viewer` … `admin`; `null` for a custom permission list), `customRole`, effective permissions and visible datasets. `instructions` is `{ text, skills, parts, resource }`: the project's [instructions](../../guides/ai-instructions.md#instructions-for-agents-mcp) for agents, the on-request ones as skills (`slug`, `title`, `description`, `uri`), the parts with their sources, and the resource that holds them. It is `null` while the AI module is off;
  - dataset and type scopes (`scope`: `{ datasets, types: { read, write }, writeScopes, create? }`, the same object as `GET /v1/projects/:projectId`; the [type scope](../permissions.md#type-scope), `null` is unrestricted). `writeScopes` are the [limits on documents, fields and languages](../permissions.md#write-scope) that apply, and `create` then maps each type you can create to its start values;
  - `privateContent: { readable, notGranted }` when the project has [private types](../../guides/access-control/private-content.md#private-types): the ones this credential reads and the ones it was not granted. `needsPrivateFields` lists the forms among them that need the permission `content:private-fields` (submissions are personal data). Ask a person for a grant instead of reporting them empty;
  - document counts per type, and invalid documents;
  - `policySummary`: the agent policy in one sentence;
  - `tools`: `loaded` (the names `tools/list` lists for this connection, `whoami`, `search_docs` and `read_docs` included), `requireApproval` (the tools that wait for a person) and `unavailable` (how many your permissions or policy leave out);
  - `toolsets`: `loaded` and `available`, each toolset you can add with its `name`, `title` and `count` of tools; `tools: true` gives each its `tools` (the names). Any of them is callable by name. A name that is not a toolset never gets here: the MCP URL refuses it (`unknown_toolset`);
  - `modules`: `{ on, off }` for this project, and `media` (the effective media settings);
  - `useCases`: what the project looks like it is for (`primary`: `website`, `workspace`, `leads` or `general`, and in `matches` each use case that applies with its `score` and `signals`), computed from its facts each time ([Templates](../http-api/organizations.md#templates));
  - `setup`: the setup progress (`done`, `total`, `complete`, `open` item ids, `next` with its tools and guide). `setup: true` returns the whole checklist (content model, first publish, website connected, …), `setup: false` none. A step with `person` is a person's by the [agent boundaries](../permissions.md#agent-boundaries): each of `person.steps` has `tier` `studio` (no agent can do it) or `approval` (an agent's call waits for a person) and `done`, and `person.url` is the Studio screen. Tell the user what is not done and give them the link instead of trying;
  - the number of pending approval requests.
  - A credential that reaches no project has no project tools: calling one answers `unknown_tool` with a hint to `create_project` first. After `create_project` the project tools answer by name at once, even when the client keeps the instructions and tool list it got before.
- **`describe_api`** `{ filter?, route? }`: the HTTP routes for `call_api`: the policy groups with their counts, the routes that match `filter`, or one `route` with its request body and docs section ([describe_api](call-api.md#describe_api)). The agent guide (`llms.txt`) is `call_api GET /p/<project>/v1/llms.txt`.
- **`list_projects`** `{ archived?, deleted? }` (`archived`: `exclude` default, `include`, `only`): credentials that may reach several projects (accounts, organization tokens, project tokens of several projects).
  - `deleted: true` adds `deletedProjects` for administrators of an organization: the [deleted projects](../../guides/projects.md#deleted-projects), until when each can be restored, and the Studio screen where a person does it.
  - The projects the credential can act in, with role, permissions, `organization` (`{ id, name, slug, suspended? }`) and the datasets it may use in each.
  - `canCreateProjects`: true when the credential can create projects in an organization.
  - Archived projects are hidden unless asked for. `archivedHidden` counts them.
- **`whoami`**: who this connection is, for access troubleshooting. It never returns a secret. It returns:
  - `server` (`url`, `version`, `singleOrganization`: the server has exactly one organization);
  - `user` (`id`, `name`, `email`, `instanceAdmin`), `null` for project and organization tokens;
  - `credential` (`kind`, `id`, `label`, `client`);
  - `auth`: `method` (`oauth`, `personal_token`, `project_token`, `organization_token` or `local`) and a `detail` sentence to show the user;
  - `organization` (the one organization the credential acts in, `null` with several), `organizations` and `instanceAdmin`. For account connections each organization has `role`, `status` (`active`, `revoked`, `disabled`), `projects` (`all` or ids) and `permissions` (`role` or a cap); `scope` is `all`, `organizations` or `instance`;
  - `defaultProject`: the connection's `?project=`, or `null`;
  - `seeAs`: `active` and `canStart` are always `false` for a connection, because only a person in the Studio can [see Separe as another user](../../guides/access-control/members.md#see-as-another-user). `studio` lists the Studio sessions of the connection's user that are in that mode right now (`user`, `scope`, `readOnly`, `expiresAt`), so an agent can explain why the person's Studio looks different;
  - `projects` (up to 25: `id`, `name`, `organizationId`, `role`, `permissions`, `datasets`, `default`, and `writeScopes` when a [write scope](../permissions.md#write-scope) applies). `moreProjects` counts the rest;
  - `studio`: where the person finds things in the Studio, to point them there. `singleOrganization`, `organizationSettings` (**Server admin › Organization** for an instance admin on a server with one organization, else **Organization settings**), `allOrganizations` (`null` with one organization), `connections` and `account` ([Studio › One organization](../../guides/organizations.md#one-organization));
  - `policy` (which tools wait for approval) and `troubleshooting` hints.
- **`search_docs`** `{ q, page?, pageSize? }` (`pageSize` 1–25, default 8): ranked full-text search over the documentation of this server's version, the pages of Help and `separe://docs/…`.
  - Returns `{ version, query, results: [{ path, title, heading, anchor, snippet, uri }], hint? }`.
  - A section matches when it contains every word. Headings and titles rank higher.
- **`read_docs`** `{ path, anchor? }`: one page as Markdown, `{ path, title, updated, version, markdown, headings }`. A page that moved to another folder answers for its old path with its new `path` and `redirectedFrom`.
  - A page longer than 40,000 characters comes back cut before a heading, with `truncated: true`, `chars` (the full length) and a `hint`. Read the rest with `anchor`, one section at a time. Clients such as Claude Code refuse larger tool results.
  - `path` is relative to `docs/`, for example `reference/cli.md`. A `docs/` prefix is accepted.
  - `path` also takes the address of an [agent skill](../../getting-started/connect-an-agent.md#the-skills) of this server: `separe://skill/<name>`, or `separe://skill/<name>/references/<file>`. Clients that do not read resources get skills this way. The answer has its `uri`.
  - `updated` is the date the page last changed (`YYYY-MM-DD`). `markdown` leaves out the front matter.
  - With `anchor` (from `search_docs`), only that section.
  - Only pages inside `docs/`, and the project files the docs link to (`../CHANGELOG.md`, …), are readable. Anything else is `404 not_found`.

### Schema tools

- **`get_schema`** `{ type?, format?, version? }`: who owns the schema (a `Schema owner: code` line in the digest, `owner` in `full`), then the schema by `format`:
  - `compact`: the [digest](connecting.md#the-schema-digest), the default; every type with its fields, with more detail than the server instructions;
  - `full`: the JSON type definitions. With `type`, one type resolved, plus `valueHints`, the value shape of each field;
  - `json-schema`: the [JSON Schema 2020-12 export](../schema/checks-and-changes.md#json-schema-export) of the stored documents, one type with `type` (with only the definitions it reaches);
  - `typescript`: declarations for website code;
  - `field-types`: every field type with what it stores, its value shape and options. With `type`, one field type;
  - `guide`: the manual for writing a type definition, as text. Read it before `upsert_type`;
  - `versions`: the saved schema versions with their change lists and authors, newest first (at most 50).

  `version: <n>` returns that saved schema version with its change list.
- **`upsert_type`** `{ definition | types, force?, dryRun?, ifVersion? }`: a live edit, only while the schema owner is `live`. Otherwise it answers `409 schema_managed_in_code`: change the site's `separe.config.ts` and run `separe schema deploy`.
  - `definition` is one type as JSON. `types` is a list of them, saved in one step. Send one of the two.
  - Returns the change list, `breaking`, an impact report, `forceRequired` and `warnings`.
  - `ifVersion` is the schema version you read the types at (`get_schema`). When someone changed one of them since, the call answers `409 schema_type_changed` (`details.changedBy`, `details.version`) and writes nothing: read the type again and apply your change to it. A change to another type in between does not count.

  Set up several types at once with `types`:

  - They are checked together with the rest of the schema, so references among them resolve in any order. A `post` can point at an `author` created in the same call.
  - One invalid type rejects the whole call, and nothing is saved. A dry run returns the changes of all of them.
  - Types the call does not list are kept.

  ```json
  { "types": [
      { "name": "post", "type": "document", "fields": [
        { "name": "title", "type": "string", "validation": { "required": true } },
        { "name": "author", "type": "reference", "to": [{ "type": "author" }] }] },
      { "name": "author", "type": "document", "fields": [{ "name": "name", "type": "string" }] }],
    "dryRun": true }
  ```

  The whole schema in one step, removing the types it does not list, is `call_api` `PUT /v1/projects/<project>/schema { schema: { types }, dryRun? }` with `confirm: true`.
  - `include: ["<object type>"]` on a document type spreads a reusable group's fields into it ([Schema: include](../schema/types.md#include)).
  - `rollup` and `formula` fields compute a value when it is read ([rollup](../schema/field-types.md#rollup), [formula](../schema/field-types.md#formula)). A problem with one answers `422 invalid_schema`, with `code` and `hint` in each entry of `details`. Try one first with `call_api` `POST …/schema/types/<type>/computed-preview`.
  - `force` is needed only when documents would fail validation. Other breaking changes save with a `breaking_change_saved` warning.
  - The manual is `get_schema { format: "guide" }`: the kinds of document type, each with its keys and an example, and every shape agents use ([What each kind writes](../../guides/content-modeling/studio.md#what-each-kind-writes)). `get_schema { format: "field-types" }` lists every field type.

### Content tools

- **`query`** `{ query, params?, perspective?, resultSourceMap?, dataset? }`: returns `{ result, ms, resultSourceMap? }`, served from the query result cache when possible.
  - `perspective`: `drafts` (the default), `published`, `raw`, `release:<id>` or `"<id>,drafts"`. A release perspective shows the site as it will be after that release publishes.
  - `resultSourceMap: true` adds the [content source map](../../guides/visual-editing.md#content-source-maps).
- **`search_documents`** `{ q, types?, lang?, site?, terms?, visibility?, filter?, projection?, params?, facets?, typos?, updatedFrom?, updatedTo?, dateField?, dateFrom?, dateTo?, perspective?, page?, pageSize?, sort?, order?, knowledge?, passages?, docs?, dataset? }`: full-text search, the [search endpoint](../http-api/querying.md#search) with your own access. Returns `{ matched, corrections?, capped?, hits: [{ id, type, lang, title, score, updatedAt, highlights, document?, passage? }], page, pageSize, total, pages, facets?, indexing? }`.
  - `site` is an argument only in a project that has sites. `pageSize`: default 20, at most 100. `knowledge: true` searches the knowledge sources instead, and `docs: true` adds the Separe docs ([content.read](content.md#contentread)).
  - `perspective`: `drafts` (the default) or `published`. `visibility: "public"`: public, published documents only, in the hits, the filter and the projection (the perspective is then published).
  - The last word matches as a prefix, the others as whole words, without accents and with stems; typos are corrected when nothing matches (`matched: "typos"`), then words inside words (`matched: "substring"`).
  - `filter` and `projection` are GROQ-lite (`params` for both, at most 4,000 characters each). See [Search](../../guides/search.md).
  - `indexing` (`{ done, total }`, or `true` when you do not read everything): the index of a large dataset is being rebuilt in the background, and documents changed meanwhile may match by their old text. `GET /v1/projects/:pid/search/status` follows it. A dataset of up to 200 documents is rebuilt during the search and never says `indexing`.
  - Form submissions are not in the index: `list_submissions` searches them.
  - Date ranges: `updatedFrom`/`updatedTo` (the last change) and `dateField` with `dateFrom`/`dateTo` (any date or datetime field). Bounds are a date or a datetime with a zone; both ends are inclusive.
- **`search_everywhere`** `{ q, projects?, datasets?, types?, language?, perspective?, visibility?, filter?, params?, updatedFrom?, updatedTo?, dateField?, dateFrom?, dateTo?, typos?, pageSize?, sort?, order?, archived? }`: every project and dataset this credential may read, with its own access in each, as [`GET /v1/search`](../http-api/querying.md#every-project-at-once). Returns `{ groups: [{ project: { id, name }, dataset, total, matched, hits }], total, searched, skipped, truncated? }`, best group first; `pageSize` is hits per group (default 5, at most 50). Read-only.
- **`get_document`** `{ id, version?, hashes?, format?, maxChars?, dataset? }`: `{ id, status, version, document, validation, referencedBy, presence }`.
  - `version`: `current` (the default: the draft when there is one, else the published version), `draft`, `published` or `both` (then `published` and `draft` instead of `document`).
  - `hashes: true` adds `fieldHashes`: the hash of each top-level field of the current version, for `ifMatch` on `edit_document`.
  - `presence`: who else has the document open, and in which field: `[{ kind, id, name, path, state, at }]` ([Presence](../http-api/querying.md#presence)). Check it before a large rewrite: a rewrite of the field a person edits is a conflict.
  - Types with per-document visibility add `visibility`, `effectiveVisibility`, `visibilitySource` (`explicit`, `inherited` or `type`) and `inheritedFrom`.
  - A document an AI agent wrote or changed adds `ai`: the versions' `_ai` stamps, the last AI writes, who reviewed it and `requireHumanReview` ([AI disclosure](../../guides/ai-disclosure.md#agents-and-the-api)).
  - `format: "text"` answers the current version as text instead: each field under its label, Portable Text as Markdown (mentions `@[Title](doc:<id>)`, people `@[Name](user:<id>)`, links `[text](doc:<id>)`), choices by title, references by the page title, with `breadcrumb`, `children`, `backlinks`, `properties` (Notion-style pages), `people`, `synced` and `studioUrl`. `maxChars` cuts the text (default 16,000). See [the knowledge base tools](../../guides/knowledge-base.md#the-tools).
- **`get_history`** `{ id, page?, pageSize?, group?, groupWindow?, dataset? }`: `{ revisions, page, pageSize, total, pages }`, newest first, over the newest 1,000 revisions (`pageSize` default 50, max 200; `groups` with `group: true` cover the page). Each row has `version` (`draft` or `published`): a publish writes two rows with one `rev`, the published version and the draft it removed (`deleted: true`). `previous` is the revision before it, or `null` when none is kept: `get_revision_diff { id, fromRevision: previous, toRevision: rev }` shows what that edit changed.
  - `limit`: default 50, max 200.
  - With `group: true`: `{ revisions, groupWindowMinutes, groups }` ([grouped history](../../guides/drafts-and-publishing.md#grouped-history)).
  - `groupWindow`: minutes. The default is `settings.history.groupWindowMinutes`, and `0` means no grouping.
  - Restore a revision with `restore_revision`.
- **`get_revision_diff`** `{ id, fromRevision, toRevision?, format?, dataset? }`: what changed between revision `fromRevision` and the current version (or revision `toRevision`). `{ id, from, to, changed, fields: [{ field, changed, kind }], diff }`: `diff` is a compact text, one section per changed field; rich text is one line per changed block (`+` added, `-` removed, `~` changed, `↕` moved) with `[-old-]{+new+}` words. `format: "json"` adds the block diff per field. See [Compare two versions](../../guides/drafts-and-publishing.md#compare-two-versions).
- **`restore_revision`** `{ id, revision, fields?, block?, dryRun?, dataset? }`: a revision back into the draft: the whole revision, only `fields` (top-level field names), or one `block` (`{ field, key }`). A revision of kind `restore`. See [Restore one field or one block](../../guides/drafts-and-publishing.md#restore-one-field-or-one-block).
- **`validate_documents`** `{ documents?, ids?, query?, params?, dataset? }`: `[{ id, valid, errors, warnings }]` with publish rules. With no arguments, the dataset's issue report.
- **`create_document`** `{ type, id?, attributes?, site?, template?, parent?, strict?, dryRun?, returnDocuments?, dataset? }`: creates a draft and returns a write result. `type` is an enum of the document types you may write. `site` picks the site of a per-site singleton.
  - `template` starts the draft from a [template](content.md#templates) of the type: its values, body and child pages, with its placeholders filled in. `"default"` uses the type's default template (a plain create when it has none). `parent` is the page it goes under. `attributes` are set on top of the template's values.
- **`edit_document`** `{ id, set?, unset?, setIfMissing?, inc?, insert?, ifRevisionID?, ifMatch?, strict?, dryRun?, returnDocuments?, dataset? }`: edits the draft, creating it from the published version if needed. Returns a write result. Without an operation (or only empty ones) it writes nothing and returns `operation: "none"`.
  - `ifRevisionID` refuses the edit when anything in the document changed (`revision_mismatch`).
  - `ifMatch` refuses it only when a field you change changed: `{ "title": "<fieldHashes.title from get_document { hashes: true }>" }`. The answer is `field_conflict` with each field's current value and hash: merge, and send again ([`ifMatch`](../mutations-and-actions.md#ifmatch)).
  - A long Portable Text field: `set` or `unset` only the blocks you change (`body[_key=="k"]`), with `ifMatch` on each block's path, so another person's paragraph is never sent back ([Block patches](../mutations-and-actions.md#block-patches-for-long-rich-text)).
- **`publish`** `{ ids, minorChange?, dryRun?, dataset? }`: returns a write result. Several ids publish atomically. When no id has a draft (it is published already, or there is no such document), `results` is empty and `note` says there was nothing to publish; `unpublish` and `discard_draft` answer the same way.
  - Types with [publishing dates](../../guides/drafts-and-publishing.md#publishing-dates) get an empty published date filled and the updated date set. `minorChange: true` keeps the updated date.
  - A future published date still publishes now, with a `published_date_in_future` warning. Use `schedule_document` to publish at that time.
  - A document whose [embargo](../../guides/drafts-and-publishing.md#embargoes) time is still ahead is refused with `409 embargoed` (`details.until`). Schedule it at or after that time with `schedule_document`. `get_schema` marks the type `[embargo: <field>]`.
- **`unpublish`** `{ ids, dryRun?, dataset? }`: returns a write result.
- **`discard_draft`** `{ ids, dryRun?, dataset? }`: returns a write result.
- **`delete_document`** `{ ids, force?, dryRun?, dataset? }`: returns a write result. Blocked by published references unless `force`. Deleted documents move to the [Trash](../../guides/drafts-and-publishing/trash.md).
- **`run_document_actions`** `{ actions, dryRun?, returnDocuments?, dataset? }`: the [Actions API](../mutations-and-actions.md#actions): document, version, release and Separe actions. Each action also needs its own permission. See [run_document_actions](#run_document_actions).

### Release tools

- **`list_releases`** `{ state?, dataset? }`: releases with `documentCount` and `perspective` (`release:<id>`). `state` is an array of `active`, `scheduled`, `published` and `archived`.
- **`create_release`** `{ title, description?, releaseType?, publishAt?, timezone?, id?, dataset? }`: returns the release. `releaseType`: `asap`, `scheduled` or `undecided`.
- **`add_to_release`** `{ id, documents, dryRun?, dataset? }`: puts versions of one or many documents into an active release, or changes them, in one transaction.
  - `documents`: up to 500 items, each `{ documentId, document? | set?/unset?/setIfMissing?/inc?/insert?, from?, action?, type?, ifRevisionID? }`.
  - Without content, a version starts from the draft. `from: "published"` starts from the published document.
  - `action: "unpublish"` makes the release take the document offline. A new document needs `type`.
  - Every item is checked first. If one fails, nothing is written, and the error names `documents[i]`.
  - Returns `{ release, added, updated, documents: [{ id, type, action, created, rev, validation }] }`.

### Media tools

- **`list_assets`**: returns `{ assets, page, pageSize, total, pages, sort, order, facets }`. Arguments:
  - `kind`: an array of `image`, `vector`, `pdf`, `document`, `video`, `audio`, `archive` and `other`;
  - `mime`, `tags`, `uploader`, `q` (search text), `accept`;
  - `usage`: `used`, `unused`, `unrequested` (used, and no request in 90 days) or `all`;
  - `visibility`: `public` or `private`. A token finds private files only with the [grant](../../guides/images-and-media/private-files.md#who-opens-a-private-file);
  - `alt`: `missing`, `present` or `all`, for images with or without alt text in the default language;
  - `from`, `to`: the upload date, `YYYY-MM-DD` (the whole UTC day) or ISO;
  - `suggested: true`: images with [AI tags](../../guides/images-and-media/library.md#tags-for-new-images) waiting, each with `suggestedTags`;
  - `versions`: `current` (the default) leaves out the earlier versions of replaced files, which `get_asset` lists under `versions`; `all` lists them too;
  - `sort`: `created` (upload time, the default), `name`, `size` or `requests` (90 days); `order`: `desc` (the default; `asc` for `name`) or `asc`;
  - `folder`: one [folder](../../guides/images-and-media/library.md#folders), as an id, a path such as `Brand/Spring 2026`, or `root` (files in no folder); `subfolders: true` adds the folders below it;
  - `page`, `pageSize` (default 20, max 200), `dataset`.

  `usage: "unrequested"` and `sort: "requests"` need `analytics:read` and the Analytics module. The answer then has `traffic` (how many of the 90 days are covered), and each asset `requests` ([Traffic of the files](../http-api/assets.md#traffic-of-the-files)).

  Each asset has `_id`, `kind`, `mimeType`, `filename`, `title`, `altText`, `size`, `tags`, `createdAt`, `usageCount`, `uploadedBy` and `url`, plus `dimensions`, `duration`, `pages`, `creditLine`, `license` and `folder` (an id) when present.
- **`list_asset_folders`** `{ dataset? }`: the folder tree of the media library in tree order, with file counts. Read-only.

  ```text
  { folders: [{ id, name, parent, path, depth, assetCount, totalCount, folderCount }], root: { assetCount, totalCount }, maxDepth }
  ```
- **`get_asset`** `{ id, delivery?, dataset? }`: the asset (metadata without the LQIP), plus:
  - `usage.documents` (`id`, `type`, `title`, `draft`, `published`);
  - `urls`: optimized, original, download and transform presets. `urls.presets` starts with the project's [named presets](../../guides/images-and-media/images.md#named-presets) (`?preset=<name>`, named in `urls.namedPresets`), and has only those when the project serves presets only;
  - `similar`: for raster images, library images that look like it (see `list_similar_assets`);
  - `optimization`: for images, the upload state and `canOptimize`, and the delivery settings;
  - `delivered`, with `delivery: true`: the format, bytes and size of what websites receive;
  - `exif` (GPS only with `assets:write`) and `history`;
  - `traffic`: the requests, data, downloads, errors, sources and websites of the last 90 days, for credentials with `analytics:read` while the Analytics module is on;
  - `versions`: the files it replaced and that replaced it, newest first (`current`, `deleted`, file facts, `replacedAt`). `replace_asset { source: { version } }` makes an earlier one current again ([Versions](../../guides/images-and-media/library.md#versions)).
  - For a private file (`private-image-…`, `private-file-…`: form uploads and files of private documents), `{ asset, private: true, url, expiresAt }` instead: a signed URL valid 5 minutes, which takes image transform parameters such as `&w=800&auto=format`. Callers who cannot read a document that uses the file get `not_found`.
- **`upload_asset`** `{ url? | dataUrl? | base64?, filename?, kind?, altText?, title?, folder?, visibility?, private?, dataset? }` (`private: true`: a private file for a private document or a note, never in the media library): returns `{ asset, deduplicated, imageValue | fileValue, videoValue?, audioValue?, similar?, similarHint? }`. `asset` is the summary `list_assets` gives (id, kind, MIME type, file name, title, alt text, size, URL, dimensions; `private: true` for a private file); `get_asset` has the rest.
  - `similar`: up to 5 library images that look like the upload, as a warning. The upload is stored either way.
  - From a public `url` (fetched by the server, with the SSRF guard), or bytes you have (`dataUrl`, or `base64` with `filename`).
  - `kind`: `image` or `file`. Without it, the file's content decides (a PNG without a file name is an image). The same checks as Studio uploads.
  - `dataUrl` may be base64 (`data:image/png;base64,…`) or percent-encoded text (`data:image/svg+xml,%3Csvg…`).
  - The value is ready to put into an image or file field. A video also returns `videoValue`, with duration, size and codec, for a [video field](../schema/media-and-rich-text.md#video). An audio file also returns `audioValue`, with `mimeType`, duration and codec, for an [audio field](../schema/media-and-rich-text.md#audio): put it into the field with `create_document` or `edit_document`.
  - `visibility`: `private` keeps a new file of the library [private](../../guides/images-and-media/private-files.md). A file that is already here keeps its state; `visibilityHint` says when it is public.
  - `altText` and `title` go to the asset, also when the file was already there without them. `imageValue` has no `alt`, so it inherits the asset's ([Alt text](../../guides/images-and-media/images.md#alt-text)).
  - `folder` puts a new file into a [folder](../../guides/images-and-media/library.md#folders) (an id, a path or `root`). A file already in the library moves only when it is in no folder.
- **`update_assets`**: the metadata of one asset or of many, live at once ([MCP media tools](media.md#media)). Write alt text once with `update_assets { ids: [id], set: { altText } }`; image fields with an empty `alt` inherit it.

### Settings, tasks and the API

- **`get_settings`** `{ scope?, section?, about?, organizationId? }`: settings by scope and section ([Settings](settings.md#settings)). `about: true` returns the manual of a section instead of its values.
- **`update_settings`** `{ scope?, section, value, mode?, dryRun?, force?, organizationId?, confirm? }`: change one settings section of the project, its organization or the instance ([Settings](settings.md#settings)). `mode`: `merge` (the default) or `replace`.
- **`import_project_settings`** `{ file, dryRun? }` (`admin`; `dryRun: true` lists the changes, applying needs `confirm: true`): applies a settings file to this project. Applying it always waits for a person's approval in All tasks, whatever the agent policy; a dry run runs at once. The file is the project's setup, never a secret: `call_api` `GET /v1/projects/<project>/settings-file` exports it. The import checks the whole file first (`422 invalid_settings_file` lists every problem), merges, and creates or updates plugins, roles and webhooks by name without deleting any. Group `settings`. See [Project settings as code](../../guides/settings-as-code.md).
- **`list_tasks`** `{ scope?, id?, status?, kind?, dataset?, documentId?, mine?, full?, q?, type?, requestedBy?, olderThanDays?, page?, pageSize?, sort?, order? }`: the [Tasks](../../guides/ai-agents.md#tasks) queue. Read-only.
  - `scope`: `project` (the default), `organization` or `instance` for this credential's calls that wait outside projects ([Approvals outside projects](policies.md#approvals-outside-projects)). `id`: one task, at any level.
  - `status`: `open` (the default), `closed` or `all`. `kind`: `draft_review`, `publish_review`, `tool_call`, `automation_step`, `publish_waiting`, `schedule_failed`, `ai_call` or `ai_proposal`. `pageSize`: default 100 ([paging](../mcp-tools.md#paging)).
  - `q` searches the title, the summary, who asked and the document. `type` (document types), `requestedBy` (the `requestedBy.id` of tasks) and `olderThanDays` narrow the list. They are the parameters of the Studio's **All tasks › All**, so a link from the Studio reads as a call.
  - It holds drafts agents wrote that wait for a person, this credential's tool calls that wait for approval or got a decision (with the result), automation approval steps, and single-document schedules that failed (`mine: true`: the ones you scheduled).
  - Each task has `id`, `kind`, `status`, `title`, `document`, `canDecide` and `details` (a tool call's `tool`, `args`, `status` and `result`). `full: true` adds each held call's approval `preview` and an AI proposal's `view`.
- **`decide_task`** `{ id | ids, decision, comment?, input?, dryRun? }`: destructive. `decision`: `approve`, `reject`, `cancel`, or `publish` (draft reviews and reviews before publishing). Approving an agent's draft keeps the change in the draft; only `publish` publishes it.
  - `ids` (up to 100) decides several tasks with the same decision, each on its own: `{ decision, ok, failed, results: [{ id, ok, task | error }] }`.
  - `dryRun: true` decides nothing (read-only, so a policy never holds it). It says per task what the decision would do (`outcome`) or the error it would answer. Check with it before a bulk decision.
  - Approve or reject an automation approval step whose step sets `allowAgents`. `input` answers its form.
  - Or cancel one of your own pending tool calls. A policy never holds that cancel.
  - Or reject a failed schedule (`schedule:<id>`): that cancels it (`content:publish`). To run it again, move it with `reschedule_calendar_entry` or make a new one with `schedule_document`.
  - Tool calls of agents and planned publishing that waits are decided by people (`403 human_required`).
  - Automation steps without `allowAgents`: `403 approval_needs_person`. A closed task: `409 task_closed`.
- **`call_api`** `{ method?, path, query?, body?, dryRun?, confirm? }`: any HTTP route of the project ([call_api and describe_api](call-api.md#call_api-and-describe_api)).
- **`call_tool`** `{ name, arguments?, describe? }`: runs any tool you may use by its name ([call_tool](#call_tool)).

### call_tool

`call_tool` runs any tool of the project by its name, for clients that call only the tools `tools/list` showed them.

```json
{ "name": "call_tool", "arguments": {
  "name": "restore_deleted_document",
  "arguments": { "id": "pricing-page" }
} }
```

- **`name`**: the tool to run. `get_project_context { tools: true }` lists every tool you may call.
- **`arguments`**: the tool's own arguments, `confirm` and `dryRun` included. Default `{}`.
- **`describe: true`**: returns the tool's `description`, `inputSchema`, `annotations`, `toolset`, `dryRun`, `confirm` and `requiresApproval` instead of running it.

The call is the same as calling the tool directly:

- The tool's permission, the token's policy (approvals), `confirm`, `dryRun`, the checks against its `inputSchema`, the activity record and the analytics apply. Errors are the tool's own.
- A held call is recorded under the tool's name, and approving it runs that tool.
- It reaches nothing a direct call could not. A token linked to an agent runs only the agent's tools (`tool_not_allowed`).
- It is annotated destructive and open-world, because the tool it runs may be. `describe: true` shows that tool's annotations.

Errors of its own (`isError` results):

- `invalid_arguments`: `name` is missing, `arguments` is not an object, `call_tool` names itself, or the tool's arguments were passed beside `arguments` instead of inside it.
- `unknown_tool`: no tool of that name exists for you.
- `tool_not_granted`: the tool exists, but this credential may not use it. The message says why, such as `create_project` with a project token ([Error codes](../http-api/error-codes/ai-and-mcp.md)).

The Studio assistant and custom agents never get `call_tool`: they load toolsets instead.

## run_document_actions

`run_document_actions` takes the same list as [`POST /data/actions`](../mutations-and-actions.md#actions), with Sanity's action names:

- document actions: `sanity.action.document.create`, `edit`, `publish`, `unpublish`, `discard`, `delete`;
- version actions: `sanity.action.document.version.create`, `discard`, `replace`, `unpublish`;
- release actions: `sanity.action.release.create`, `edit`, `publish`, `schedule`, `unschedule`, `archive`, `unarchive`, `delete`;
- Separe actions: `separe.action.document.duplicate`, `restore`, `translate`, `visibility`, [`requestReview`](../mutations-and-actions.md#request-a-review-before-publishing) and `separe.action.release.revert`.

Duplicate one document and restore a revision of another:

```json
{ "name": "run_document_actions", "arguments": { "actions": [
  { "actionType": "separe.action.document.duplicate", "publishedId": "hello-world" },
  { "actionType": "separe.action.document.restore", "publishedId": "about", "revision": "dUT7uwPKJh6WEe0Fdl2d65" }
] } }
```

Schedule a release:

```json
{ "name": "run_document_actions", "arguments": { "actions": [
  { "actionType": "sanity.action.release.schedule", "releaseId": "spring", "publishAt": "2026-12-01T09:00:00Z" }
] } }
```

Rules:

- Document actions alone run in one transaction. With version or release actions, the steps run in order ([Transactions](../mutations-and-actions.md#transactions)).
- `dryRun: true` covers document and version actions and `sanity.action.release.publish`. Other release actions fail with `400 dry_run_unsupported`.
- Drafts are validated strictly, like the other MCP write tools.
- The tool needs `content:write`. Each action also needs its own permission: publishing, deleting and most release actions need `content:publish`.
- The policy judges the call in the group `content.write`. To have release publishing through it wait for a person, put `run_document_actions` itself in a policy's `requireApproval` list.

The release workflow for agents ([Releases](../../guides/releases.md)):

1. `create_release`.
2. `add_to_release`.
3. `validate_release` (toolset `releases`).
4. `run_document_actions` with `sanity.action.release.publish` or `.schedule`.

Remove a version with `sanity.action.document.version.discard` and `versionId: "versions.<release>.<id>"`.

## Working with content

### Live content

MCP is request/response. So instead of the SSE stream (`GET /p/:projectId/v1/data/live/:dataset`, [HTTP API: Live content](../http-api/querying.md#live-content)), agents long-poll with `wait_for_changes`.

The call:

```json
{ "name": "wait_for_changes", "arguments": {
  "since": "mw6ftjzq0mop-41", "types": ["post"], "timeoutSeconds": 30
} }
```

The result:

```json
{
  "events": [{
    "type": "change",
    "id": "mw6ftjzq0mop-42",
    "documentIds": ["drafts.hello-world"],
    "perspective": "drafts",
    "tags": [
      "separe:38mtb72w:ds:production", "separe:38mtb72w:untyped",
      "separe:38mtb72w:type:post", "separe:38mtb72w:doc:hello-world"
    ],
    "at": "2026-11-07T13:27:01.305Z",
    "transactionId": "Rk3…",
    "author": { "id": "u_1", "name": "Jana", "kind": "user" }
  }],
  "cursor": "mw6ftjzq0mop-42",
  "timedOut": false
}
```

- It returns as soon as something the credential may read changes, or after `timeoutSeconds` with `timedOut: true`.
- Each event is the stream's change event: `{ id, tags, documentIds, perspective, at, transactionId, author, fields?, scope? }`. `fields` names the top-level fields each document had changed.
- Pass the returned `cursor` as `since` on the next call. You then get every change in between, also those made while the agent was not waiting.
- `restart` (`server_restarted`, `history_too_old`) means the cursor is no longer usable. Re-read what matters and continue from the new `cursor`.

While it waits, the call checks its credential again every 10 seconds and whenever changes arrive. It filters events with the access it has now.

- A revoked or expired credential ends it with `401 unauthorized`.
- A project the credential can no longer act in (moved to another organization, access removed) ends it with `403 project_not_allowed`.
- Neither returns events.

While a call waits, it holds one of the credential's live connection slots, shared with SSE streams (`SEPARE_LIVE_MAX_PER_CLIENT`, default 20).

- Beyond the limit, the call fails with `too_many_connections` (details `{ limit, cursor }`). Let earlier calls return, and run one wait loop per dataset that passes `cursor` back as `since`.
- A call that finds changes waiting returns them without needing a slot.

### Visual editing

In draft mode, websites mark rendered text with the field it came from ([Visual editing](../../guides/visual-editing.md)). Agents use the same information (toolset `content`):

- `get_document_urls { id, preview: true }` tells where a document shows up (`pageUrl`) and how to open it in draft mode (`previewUrl`).
  - With `includeToken: true`, it adds a short-lived `draftMode.token`. POST it as the form field `secret`. Never put it into a URL you share.
  - A `reason` explains a missing page: no URL pattern for the type, no slug, or not on that site.
- `check_preview` checks that the website accepts the preview. `invalid_secret` means the site's `SEPARE_PREVIEW_SECRET` is not the project's preview secret, and the `hint` says what to change ([Check the preview connection](../../guides/visual-editing.md#check-the-preview-connection)).
- `decode_stega` turns text copied from a draft-mode page into document ids and field paths.
- `query` with `resultSourceMap: true` returns which document field each result value came from.

The call:

```json
{ "name": "decode_stega", "arguments": { "text": "<h1>Hello world⁣​‌…⁤</h1>" } }
```

The result:

```json
{
  "cleaned": "<h1>Hello world</h1>",
  "sources": [
    { "projectId": "38mtb72w", "dataset": "production", "id": "hello-world", "type": "post", "path": "title" }
  ]
}
```

### Agent-friendly input

`create_document` and `edit_document` accept the loose values described in [Input normalization](../mutations-and-actions.md#input-normalization):

- Markdown for Portable Text;
- plain ids for references and assets;
- plain strings for slugs, and for the default locale of localized fields. In `edit_document` this holds for nested paths too (`"seo.metaTitle": "…"`): the other languages keep their values.

Slugs are generated from their `source`, and `_key`s are generated.

Every field type normalizes its own input too. The value shape of each type is in `get_schema { format: "field-types" }`.

- a URL string for a `link` or `embed`;
- a list title for a `string` with `options.list`;
- titles or a comma list for an array of strings with `options.list`;
- `"9:30 pm"` for a `time`;
- `"48.14, 17.11"` for a `geopoint`;
- `"sk"`, `"SVK"` or `"Slovakia"` for a `country` (stored as `"SK"`);
- a user id for a `user`;
- asset ids for an array of images;
- `"yes"` or `"true"` for a `boolean`.

```json
{ "name": "create_document", "arguments": {
  "type": "post",
  "attributes": {
    "title": "Release notes",
    "_lang": "en",
    "_sites": ["blog"],
    "publishedAt": "2026-11-06T09:00:00Z",
    "author": "ada-lovelace",
    "categories": ["news"],
    "body": "## What's new\n\n- Faster queries\n- **Markdown** input for agents"
  } } }
```

The demo `post` type keeps one document per language (`_lang`), so `title` and `body` are plain values. For a type with localized fields, send `{ "en": "…" }`, or a plain value for the default locale. A plain value in `edit_document` changes the default locale only, at any depth (`title`, `seo.metaTitle`, `sections[_key=="a"].heading`); an object of locales replaces that field with exactly those.

The stored values:

- `author` became `{ "_type": "reference", "_ref": "ada-lovelace" }`;
- `categories` became keyed references;
- `body` became Portable Text blocks: an `h2` and two bullets.

The result:

```json
{
  "transactionId": "…",
  "dryRun": false,
  "results": [{ "id": "drafts.5efebf34-…", "operation": "create" }],
  "validation": [{ "id": "drafts.5efebf34-…", "valid": true, "errors": [], "warnings": [] }]
}
```

### Typical agent workflow

1. `get_project_context` to learn datasets, locales, counts, the project's instructions, the setup checklist and the toolsets.
2. The content model is in the server instructions. Call `get_schema { type, format: "full" }` for one type's details.
3. `query` with `perspective: "drafts"` to find existing documents.
4. `upload_asset { url, altText }` for images, then use the returned `imageValue`. It inherits the asset's alt text. Set the field's `alt` only to override it.
5. `create_document` or `edit_document`. Fix any validation errors from their `keyedPath`. A `field_not_in_schema` error names a field the type does not have: use the name in `didYouMean`.
6. Ask a human to publish in the Studio, or call `publish` if the token allows it.
