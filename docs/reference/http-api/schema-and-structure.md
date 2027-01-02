---
updated: 2026-12-24
---

# HTTP API: schema and structure

The schema, field types, embeds and geocoding, the Structure, plugins and taxonomies.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Schema](#schema)
- [Type locks](#type-locks)
- [Field types, embeds and geocoding](#field-types-embeds-and-geocoding)
- [Desk structure](#desk-structure)
- [Plugins and taxonomies](#plugins-and-taxonomies)

## Schema

Each project has one schema owner (`settings.schemaOwner`). See [Content modeling](../../guides/content-modeling/deploying.md#deploying-the-schema).

- **`"code"`**: the schema and the Structure come from the site's `separe.config.ts`, through `POST …/schema/deploy` (`separe schema deploy`). Every live schema write below answers `409 schema_managed_in_code`.
- **`"live"`**: the schema is edited on the server. A project created with `POST /v1/projects` starts here; an admin switches with `PUT …/schema/owner`. The live writes work, and a deploy needs `takeover: true`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/schema` | `content:read` | `{ version, owner, schema: { types }, resolved: { types }, translateModes, structureProblems }`. |
| POST | `/v1/projects/:projectId/schema/deploy` | `schema:write` | Deploy from code (`separe schema deploy`). |
| GET | `/v1/projects/:projectId/schema/owner` | `content:read` | `{ owner }`: `"code"` or `"live"`. |
| PUT | `/v1/projects/:projectId/schema/owner` | `admin` | Change the owner: `{ owner: "code" \| "live", dryRun? }`. |
| GET | `/v1/projects/:projectId/schema/code` | `content:read` | The stored schema as a `separe.config.ts` module (`text/plain`): `defineType` per type, `defineForm` for form types. |
| PUT | `/v1/projects/:projectId/schema` | `schema:write` | Live edit: replace the whole schema. |
| PATCH | `/v1/projects/:projectId/schema` | `schema:write` | Live edit: create or replace several types in one step and keep the others. |
| GET | `/v1/projects/:projectId/schema/types/:name` | `content:read` | `{ type }` |
| PUT | `/v1/projects/:projectId/schema/types/:name` | `schema:write` | Live edit: create or replace one type. |
| GET | `/v1/projects/:projectId/schema/integrity` | `schema:write` | [Data integrity](documents.md#data-integrity) counts for the whole project, per dataset and type. |
| POST | `/v1/projects/:projectId/schema/types/:name/computed-preview` | `schema:write` | Check a rollup or formula of a draft type and compute it on one document. Writes nothing. |
| POST | `/v1/projects/:projectId/schema/types/:name/members` | `schema:write` | Add a block or section type to an array field of the type ("Add to field"). `dryRun`. |
| DELETE | `/v1/projects/:projectId/schema/types/:name` | `schema:write` | Live edit: remove a type. `?dryRun=true`, `?force=true`. `409 schema_managed_in_code` while the code owns the schema. |
| GET | `/v1/projects/:projectId/schema/versions` | `content:read` | `{ versions: [{ version, author, createdAt, changes }] }` (newest first, at most 100) |
| GET | `/v1/projects/:projectId/schema/versions/:version` | `content:read` | One saved version with its definition: `{ version, author, createdAt, changes, schema: { types } }`. `404 not_found` for an unknown version. |
| GET | `/v1/projects/:projectId/schema/json-schema` | `content:read` | [JSON Schema](https://json-schema.org/draft/2020-12) of the stored documents (`application/schema+json`). |
| GET | `/v1/projects/:projectId/schema/typescript` | `content:read` | Generated TypeScript (`text/plain`). See [CLI: typegen](../cli/content.md#typegen). |
| POST | `/v1/projects/:projectId/schema/typescript/queries` | `content:read` | Body `{ "queries": [{ "name"?: "POSTS_QUERY", "query": "…", "source"?: "lib/q.ts:3" }], "file"?: true }` (1 to 500, each at most 10 KB). |

- **GET `/v1/projects/:projectId/schema`**:
  - `owner` is `"code"` or `"live"`.
  - `resolved` is the schema the Studio and the write pipeline use: taxonomies with their built-in term fields, and references to taxonomies with term markers ([schema](../schema/types.md#the-resolved-schema)).
  - `translateModes` says, per type with `i18n: "document"`, what translation does with each top-level field.
  - `structureProblems` lists Structure items (`{ path, type }`) that name a missing document type.
- **POST `/v1/projects/:projectId/schema/deploy`**: the body is `{ schema: { types } }` or `{ types }`, plus these, also accepted as query parameters:
  - `structure?`: a Structure, or `null` for the default one. Left out, the Structure is unchanged.
  - `dashboard?`: the project dashboard (`{ sections }`, as `defineDashboard` returns it), or `null` for the default one. Left out, the dashboard is unchanged ([Dashboards › Define the dashboard in code](../../guides/dashboards.md#define-the-dashboard-in-code)).
  - `dryRun?`, `force?` and `takeover?`.

  It returns the save result with `owner`. With `structure`, it adds `structure: { saved, version, source, items, changed, warnings }`. `source` is `default` for `structure: null` (the Structure generated from the schema) and `custom` otherwise. `items` counts the top-level entries, dividers included; a dry run counts the default Structure of the schema it deploys. An invalid Structure is reported as `{ error, issues, pendingSchema }`, and the schema part stands.

  With `dashboard`, it adds `dashboard: { dryRun, saved, changed, from, owner, firstDeploy, source, sections, widgets, changes }`. `changes` lists `{ kind, key, section?, widget?, fields? }` by key: `section_added`, `section_removed`, `section_changed`, `section_moved` and the same four for widgets. The dashboard is checked as a Studio save; a problem is reported in the part as `{ error, code, path, hint, issues }` (for example `invalid_dashboard` with `sections[1].widgets[0].settings.view`), nothing of the dashboard is saved, and the schema part stands. A deployed dashboard is owned by code ([PUT …/owner](organizations.md#dashboards)). While an admin arranges it in the Studio, the part reports `dashboard_managed_live` unless `takeover: true`; a dashboard nobody arranged takes the first deploy (`firstDeploy: true`).

  While an admin edits the schema live, it answers `409 schema_managed_live`. `takeover: true` deploys anyway and makes the code the owner again. A dry run always works. Exception: a new project (owner `live`, no schema version and no Structure yet) takes the first deploy without `takeover`, and the result says `firstDeploy: true`.
- **PUT `/v1/projects/:projectId/schema/owner`**: returns `{ from, owner, changed, dryRun, saved, types, version, note }`.
  - `"live"` takes a project without a repository over. `"code"` refuses live writes again.
- **GET `/v1/projects/:projectId/schema/code`**: `?type=<name>` for one type (`404` when unknown). The same code `separe schema pull --format ts` writes.
- **PUT `/v1/projects/:projectId/schema`**: Body `{ schema: { types } }` or `{ types }`, plus `dryRun?`, `force?` (also as query parameters). `409 schema_managed_in_code` while the code owns the schema (dry runs too).
- **PATCH `/v1/projects/:projectId/schema`**: the body is `{ types: [...], dryRun?, force?, ifVersion? }` (`dryRun` and `force` also as query parameters). MCP `upsert_type { types }` does the same.
  - The listed types are created, or replace the type of the same name. Types the body does not list are kept.
  - The types are checked together with the rest of the schema, so references among them resolve in any order.
  - One invalid type answers `422 invalid_schema` and nothing is saved.
  - `ifVersion` works as on `PUT …/schema/types/:name`, for each listed type.
  - A type listed twice, or a body without `types`, answers `400 bad_request`. A plugin's type answers `409 plugin_type`.
  - `409 schema_managed_in_code` while the code owns the schema; a dry run answers the change with that code as its first warning.
- **PUT `/v1/projects/:projectId/schema/types/:name`**: the body is the type definition, or `{ definition }`. The name comes from the URL.
  - Query: `?dryRun=true`, `?force=true`, `?ifVersion=<n>`.
  - `?ifVersion=<n>` is the schema version the caller read the type at. When this type was changed since, the answer is `409 schema_type_changed` (dry runs too) with `details: { type, ifVersion, version, changedIn, changedBy, changedAt }`, and nothing is written. A change to another type in between is not a conflict.
  - `?dryRun=true` checks the type with the full meta-validation and reports the change list and the impact, and writes nothing (`"saved": false`). An invalid type answers `422 invalid_schema` with the problem paths in `details`. The Studio's **Add document type** wizard checks its type this way before **Create type**.
  - `409 schema_managed_in_code` while the code owns the schema, dry runs too. To check a type against a schema managed in code, send the stored types plus the new one to `POST …/schema/deploy` with `dryRun: true`. That is what `separe schema diff` does, and it never writes.
- **POST `/v1/projects/:projectId/schema/types/:name/computed-preview`**: try a [rollup or formula](../../guides/notion-style-pages/connected-pages.md#rollups-and-formulas) before the type is saved. The type builder's **Preview** uses it.
  - Body: `{ field, definition?, dataset?, id? }`. `definition` is the whole type as `PUT …/schema/types/:name` takes it (default: the saved type). `field` is the rollup or formula. `id` is the document to compute it on (default: of the 25 most recently edited ones of the type in `dataset`, default the project's default dataset, the first whose value is not empty, 0 or false, else the most recent).
  - Answer: `{ field, type, groq, returns, issues, dataset, sample, value }`. `issues` lists the problems the schema check finds for this field, each with `path` (from the type), `code`, `message` and `hint`. `groq` is `null` when the field does not compile. `sample` is `{ _id, title }`, or `null` when the type has no document you may read.
  - The value is computed with your access: it counts only the related documents you may read. Nothing is written.
  - Errors: `400 bad_request` (no definition, or `field` is not a rollup or formula; the hint lists the ones there are), `404 not_found` (the type, a dataset you cannot read, or `id`), `403` without `schema:write`.
  - Agents call it with `call_api` (a read for the agent policy; it writes nothing).
- **POST `/v1/projects/:projectId/schema/types/:name/members`**: let an array field of the type accept one more object type, such as a plugin's block or section ([Custom blocks and sections](../../extending/custom-blocks-and-sections.md#4-add-them-to-a-field)).
  - Body: `{ field, member, dryRun?, ifVersion? }`. `field` is the array field, or a dot path through object fields (`hero.links`). `member` is the object type to add. `ifVersion` works as on `PUT …/schema/types/:name`: when the type changed after that schema version, the answer is `409 schema_type_changed`.
  - It appends `{ "type": member }` to the field's `of` and saves the type like `PUT …/schema/types/:name`.
  - The answer is the save result plus `{ type, field, member, plugin, richText, already, owner }` (not the type definition: `GET …/schema/types/:name` returns it). `plugin` names the plugin that provides the member type, and `richText` is `true` for a field with a `block` member.
  - A field that lists the type already changes nothing: `already: true`, `saved: false`.
  - While the code owns the schema, a dry run answers with the plan and `code`, the `defineArrayMember` line to add in `separe.config.ts`. The write answers `409 schema_managed_in_code`, with the same line in the hint.
  - Errors, each with a hint that lists the array fields that fit: `404 not_found` (the type, the field or the member type), `400 field_not_array` (the field is not a list of objects), `409 plugin_type` (the type belongs to a plugin).
  - `409 member_name_conflict`: the field has an inline member with the same name, a different type whose items would store the same `_type`. Rename the inline member first.
  - The MCP tool is `add_field_member`.
- **GET `/v1/projects/:projectId/schema/json-schema`**: `oneOf` the document types, every document and object type under `$defs`, shared shapes (`separe.reference`, `separe.slug`, `separe.image`, `separe.block`, …) too. `?type=<name>` returns one type (`$ref`) with only the definitions it reaches. See [Schema: JSON Schema export](../schema/checks-and-changes.md#json-schema-export).
- **POST `/v1/projects/:projectId/schema/typescript/queries`**: returns one result type per query. With `file: true`, also `typescript`: the whole file with the schema types, the result types and the `SepareQueries` map (what `separe typegen --queries` writes). See [TypeScript types](../../guides/typescript.md).

  ```text
  { queries: [{ name, typeName, query, type, source?, error? }], typescript? }
  ```

```bash
# A project whose schema is edited live (owner "live"); with a schema in code, add the type to separe.config.ts instead.
curl -X PUT "$SEPARE/v1/projects/$PROJECT/schema/types/testimonial?dryRun=true" \
  -H "Authorization: Bearer $SCHEMA_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "type": "document", "title": "Testimonial", "fields": [
        { "name": "quote", "type": "text", "validation": { "required": true, "max": 280 } },
        { "name": "name", "type": "string", "validation": { "required": true } },
        { "name": "rating", "type": "number", "validation": { "min": 1, "max": 5, "integer": true } } ] }'
```

```json
{ "version": 1, "saved": false, "changes": [{ "kind": "type_added", "path": "testimonial",
  "breaking": false }], "breaking": false, "impact": {},
  "forceRequired": false, "warnings": [], "owner": "live" }
```

Without `dryRun` the same request saves the type and returns `"saved": true` with the new `version`. The [Writing](documents.md#writing) and [Documents](documents.md#documents) examples use this `testimonial` type. About `forceRequired` and `warnings`:

- A breaking change that would make existing documents fail validation returns `409 schema_breaking_change` with the report in `details` (`forceRequired: true`). Resend with `force: true` to save it anyway (warning `breaking_change_forced`).
- A breaking change that makes no existing document fail is saved **without** `force` and returns the warning `breaking_change_saved` with the breaking `paths`.
- An invalid definition returns `422 invalid_schema`.
- Removing a field that stored documents still hold values for returns the warning `fields_removed_with_data` (dry runs too): the values are kept but no longer part of the schema.

The CLI (`separe schema deploy`) follows the same rule. See [Schema changes and impact](../schema/checks-and-changes.md#schema-changes-and-impact).

**Propose a type with AI**

`POST /v1/projects/:pid/schema/propose` asks the project's AI model for a type definition. It writes nothing. It needs `schema:write` and follows the AI rules of the project (module, switch, roles, budget, the AI log).

```bash
curl -X POST "$SEPARE_URL/v1/projects/$PROJECT/schema/propose" \
  -H "Authorization: Bearer $SEPARE_TOKEN" -H "Content-Type: application/json" \
  -d '{ "prompt": "Events with a date, a venue, speakers and a ticket link" }'
```

- **`prompt`** (required, up to 4000 characters): what the content is, in words.
- **`type`** (optional): an existing type. The answer then adds fields to it instead of making a new type.

The answer:

- `definition`: the type JSON, ready for `PUT …/schema/types/:name`.
- `mode`: `new` or `fields`. `added`: the names of the proposed fields.
- `skipped`: what the model proposed that was left out, with the reason (a reference to a type that does not exist, a name that is taken).
- `notes`: the model's remarks.
- `problems`: meta-validation problems (empty when the definition can be saved).
- `dryRun`: on a live schema, the dry run of saving it. `null` on a schema managed in code.
- `code`: the definition as `defineType` code for `separe.config.ts`.

Errors: `422 ai_no_proposal` (no usable field; `details.skipped` says why), and the AI errors `409 llm_not_configured`, `403 ai_disabled`, `403 ai_forbidden`, `402 ai_budget_exceeded` and `module_disabled`.

The warning `fields_removed_with_data` carries `counts`: the documents that hold a value, per removed path, over all datasets.

## Type locks

A locked document type refuses every write to its documents with `409 document_type_locked` ([Locked types](../../guides/content-modeling/deploying.md#locked-types)). The schema locks a type with `options.locked: true`; these routes read and change the Studio's override.

- **GET `/v1/projects/:projectId/type-locks`** (`content:read`): every document type that is locked or has an override.
  - Returns `{ types: [{ type, title, locked, source, schema, unlockedUntil?, override }], now }`.
  - `locked` is the state in effect. `source` is `"schema"`, `"studio"` or `null`. `schema` is the schema's `options.locked`.
  - `unlockedUntil` is set during a temporary unlock: the type is locked again at that time.
  - `override` is `{ locked, until?, at, by?, note? }`. `by` and `note` are shown to people and admins, not to tokens without `admin`.
- **GET `/v1/projects/:projectId/type-locks/:type`** (`content:read`): `{ lock, now }` for one document type, also an unlocked one. `404 not_found` for an unknown type.
- **PUT `/v1/projects/:projectId/type-locks/:type`** (`admin`): the override.
  - Body: `{ locked, until?, note?, dryRun? }`. `note` is at most 200 characters.
  - `until` (an ISO time) goes with `locked: false` only: the type is unlocked until then, and locked again after. At most 30 days ahead.
  - Returns `{ dryRun, changed, lock, previous }`. The activity log records `type.locked` or `type.unlocked`.
  - Errors: `400 bad_request`, `422 until_in_past`, `422 until_too_far`, `409 type_not_locked` (`until` on a type nothing locks), `422 type_not_lockable` (a form type).
- **DELETE `/v1/projects/:projectId/type-locks/:type`** (`admin`): removes the override, so the schema's `options.locked` decides again. `?dryRun=true` reports the result.

The overrides are stored in the project settings under `typeLocks`. `PATCH /v1/projects/:projectId` refuses that key with this route in the hint.

## Field types, embeds and geocoding

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/field-types` | any signed-in user or token | The field type registry: `{ categories, fieldTypes: [{ name, title, category, description, stores, agentHint, groq?, optionsSchema, fieldKeys?, plugin? }] }`. |
| POST | `/v1/projects/:projectId/embed/resolve` | `content:write` | oEmbed preview for an `embed` field. |
| GET | `/v1/projects/:projectId/embed/settings` | `admin` | The Meta app token for Instagram and Facebook embeds, never its value: `{ meta: { project, instance, effective } }`. |
| PATCH | `/v1/projects/:projectId/embed/settings` | `admin` | Set or remove the project's token. Body `{ metaToken: "<app id>\|<client token>" \| null, dryRun? }`. Sealed with `SEPARE_SECRET_KEY`. |
| GET | `/v1/instance/embed/settings` | instance admin | The default token for every project: `{ meta: { instance } }`. |
| PATCH | `/v1/instance/embed/settings` | instance admin | Set or remove the default token. Body `{ metaToken, dryRun? }`. |
| POST | `/v1/projects/:projectId/embeds/refresh` | `content:write` (+ `content:publish` for published documents) | Re-resolve stale embed previews. |
| GET | `/v1/geocode?q=…&limit=5&lang=sk` | any signed-in user or token | Address search for `geopoint` fields: `{ results: [{ lat, lng, address, type?, boundingBox? }], cached }`. |

- **GET `/v1/field-types`**: `?category=layout` filters.
- **POST `/v1/projects/:projectId/embed/resolve`**: the body is `{ url, providers?, fresh? }`. `providers` may hold the preset `social`. `fresh: true` asks the provider again instead of the cached answer (the Studio's **Refresh** sends it). The answer:

  ```text
  { embed: { _type: "embed", url, provider, title?, text?, authorName?, authorHandle?, authorUrl?, publishedAt?,
             thumbnailUrl?, thumbnailWidth?, thumbnailHeight?, postId?, html?, width?, height?, fetchedAt? },
    cached, partial?, warning? }
  ```

  `thumbnailUrl` is hosted by the provider. `thumbnailWidth` and `thumbnailHeight` are its size in pixels when the provider gives one (oEmbed `thumbnail_width` and `thumbnail_height`, or `og:image:width` and `og:image:height`).

  `partial` and `warning` come with a link card when a network refuses the server ([below](#field-types-embeds-and-geocoding)).
- **GET `/v1/projects/:projectId/embed/settings`**: `project` and `instance` are `{ set, hint, updatedAt }`. `effective` is `project`, `instance` or `none`.
- **POST `/v1/projects/:projectId/embeds/refresh`**: resolves embeds without a preview, or fetched longer ago, and saves them where they live. Drafts and published documents are changed in place, one transaction per document.
  - The body is `{ dataset?, ids?, olderThanDays?, limit?, dryRun? }`.
  - `olderThanDays`: default 30. `0` refreshes all.
  - `limit`: URLs per call, default 25, max 200.
  - Without `content:publish`, published documents are skipped and listed in `skipped`.
  - A dry run resolves but saves nothing.
  - Each resolved URL counts against the project's embed rate limit.
  - A refused request keeps the stored snapshot and is listed in `failed` with `embed_provider_refused`.
  - A refresh never erases snapshot fields the network stopped sending.
  - A new thumbnail replaces the stored one with its size. An answer without a thumbnail keeps the stored one and its size.

  The answer:

  ```text
  { dryRun, scanned, stale, refreshed: [{ id, path, url, title? }], failed: [{ id, path, url, error }],
    skipped, remaining, retryAfter? }
  ```

**Embeds.** How each provider is asked:

- YouTube, Vimeo, X, Spotify, SoundCloud, TikTok, Threads, Bluesky, Reddit and Pinterest: through their fixed oEmbed endpoints.
- Instagram and Facebook: Meta's Graph API `v27.0`, with the project's Meta app token in the `Authorization` header when one is set.
- LinkedIn posts: read for the post's JSON-LD and OpenGraph tags.
- Mastodon posts (any instance): read from the instance's public status API, through the SSRF guard.
- Any other URL: fetched through the SSRF guard of asset imports (http(s) only, no private addresses, no credentials, redirects re-checked) and read for an oEmbed discovery link and OpenGraph tags. Limits: 5 s, 256 KB of oEmbed JSON, the first 512 KB of HTML.

Social posts get a snapshot: `text`, `authorName`, `authorHandle`, `authorUrl`, `publishedAt` and `postId`. What each network sends differs ([Social embeds](../../guides/social-embeds.md#what-each-network-gives)). Results are cached in memory for 24 hours.

When a social network refuses the server (HTTP 401, 403, 429 or 999, a server error or a timeout), the answer is still `200`. It has `partial: true`, a `warning` with the code `embed_provider_refused`, and a link card built from the URL. A link card is not cached and has no `fetchedAt`. Instagram and Facebook answer `embed_token_required` instead.

Errors:

- `400 invalid_url`;
- `422 embed_provider_not_allowed`;
- `422 embed_not_embeddable`: the post does not exist, is private or may not be embedded;
- `422 embed_token_required`: Meta refused a request without a token. The hint says where to add one;
- `502 embed_failed`;
- `429 rate_limited`: 60 per project per minute.

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/embed/resolve" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }'
```

**Geocoding.** Requests are proxied to OpenStreetMap Nominatim with an identifying User-Agent.

- At most one upstream request per second for the whole server, and a 24-hour cache.
- Per caller: 30 searches per minute, then `429 rate_limited` with `Retry-After`.
- An instance admin can point it at another Nominatim-compatible search URL (`…/search`), for example a self-hosted one, or turn it off (`503 geocode_disabled`): [Address search settings](#address-search-settings).
- Other errors: `400 bad_request` (`q` must be 2–200 characters) and `502 geocode_failed`.

#### Address search settings

The geocoder of the whole server (Server admin › Site address › Address search). Instance admins only; MCP `get_settings` and `update_settings` with `scope: "instance"` and `section: "geocode"`.

| Method | Path | Description |
|---|---|---|
| GET | `/v1/instance/geocode` | `{ settings: { enabled, url }, effective: { enabled, url }, default, source }`. `url: null` is the public OpenStreetMap Nominatim (`default`). |
| PATCH | `/v1/instance/geocode` | `{ enabled?, url?, dryRun? }`. |

- **PATCH `/v1/instance/geocode`**: `enabled: false` turns address search off; `url` is a Nominatim-compatible search URL (http or https, no credentials, query or fragment, at most 500 characters), `null` goes back to the default. Recorded as `instance.geocode_updated`.

- A `url` on a private address is reached only with `SEPARE_ALLOW_PRIVATE_NETWORK=1`.
- Errors: `422 invalid_geocode_settings` with `details.field` and a hint; `401` and `403` for anyone but an instance admin.

## Desk structure

The Studio's navigation as data. Guide: [Structure](../../guides/structure.md).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/structure` | `content:read` | `{ source: "custom" \| "default", version, structure, custom, updatedAt, updatedBy, updatedByLabel, updatedVia }`. |
| PUT | `/v1/projects/:projectId/structure` | `admin` | Live edit (the schema owner is `"live"`; else `409 schema_managed_in_code`: deploy `structure` with `POST …/schema/deploy`). |
| DELETE | `/v1/projects/:projectId/structure` | `admin` | Live edit: reset to the default Structure (`?dryRun=1`). |
| GET | `/v1/projects/:projectId/structure/problems` | `content:read` | `{ problems: [{ path, message, level?, code?, type?, hint? }], owner }`. |
| GET | `/v1/projects/:projectId/structure/versions` | `content:read` | `{ versions: [{ version, author, createdAt, source, via }] }`: earlier saved structures. |
| GET | `/v1/projects/:projectId/structure/versions/:version` | `content:read` | `{ version, structure }`. |
| GET | `/p/:projectId/v1/structure/:dataset/resolve` | `content:read` (never anonymous) | `?path=a/b/c&site=`: the pane at that path with its items, as the Studio renders it. |
| POST | `/p/:projectId/v1/structure/:dataset/resolve` | `content:read`; `admin` with `structure` | `{ path, site?, inspect?, structure? }`: resolve a path, optionally against an unsaved `structure` (the Settings editor's preview); `inspect: true` as for `GET`. |

- **GET `/v1/projects/:projectId/structure`**: the Structure in use. The default one is generated from the schema.
  - `updatedByLabel` is the author for people: a member's name or email, a token's label, or `separe.structure.json`.
  - `updatedVia` says how the version was written: `"code"` (schema deploy), `"live"`, `"system"` (repair reset) or `"file"`.
- **PUT `/v1/projects/:projectId/structure`**: saves `{ structure, ifVersion?, dryRun? }`.
  - The reset to the default is `DELETE` (below).
  - `422 invalid_structure`, with the problems in `details`.
  - `409 structure_conflict` when `ifVersion` is stale.
- **DELETE `/v1/projects/:projectId/structure`**: `?repair=true` also resets a code-owned Structure whose items point at missing document types.
  - `409 schema_managed_in_code` when there is nothing to repair.
  - The result adds `problems`: what the reset removes.
- **GET `/v1/projects/:projectId/structure/problems`**: Problems of the stored Structure against the current schema (`code: "unknown_type"` with the missing `type`). Empty for the default Structure.
- **GET `/p/:projectId/v1/structure/:dataset/resolve`**:
  - `inspect=true` (Settings › Structure, agents) adds `source` to every row: the JSON path of the item that produced it, for example `items[2].children[0]`.
  - It also adds `coverage`, `{ documentTypes, reached: [{ type, paths }], unreached: [{ type, title?, singleton, form }] }`, and the validator's advisory warnings to `warnings`.
  - Private types stay hidden from people who may not read them.
  - an item that shows only private documents carries `private: true`: a type or document item of a private type, a list whose types are all private, or a group whose shown children are all private. The Studio shows a lock.
  - Stored items that no longer validate are skipped. They are listed in `warnings` with a `code` (`unknown_type` or `invalid_item`), `path` and `hint`.
  - A list pane has `types`: the document types it reaches at any depth, of those the caller may read.
  - Rows of the [pinned types](../../guides/structure.md#pinned-types) come first in the root, with `section: "Pinned"`.
  - `redirect` is the path to use instead when the address is a type's short one (`post/<id>`) or goes through a folder the default Structure does not have. An empty string is the root.
- **POST `/p/:projectId/v1/structure/:dataset/resolve`**: nothing is stored.
  - Items that only name a missing document type are skipped and listed in `warnings`.
  - Other problems answer `422 invalid_structure`, with every problem in `details`.

## Plugins and taxonomies

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/plugins/catalog` | signed in (`projects`, `loadErrors`: instance admin) | The plugin catalog from the manifests. |
| GET | `/v1/plugins/:name/readme` | signed in | `{ name, markdown }`: the README of an installed or bundled plugin, without its first `#` heading. `404 not_found` when it has none. |
| GET | `/v1/plugins/:name/changelog` | signed in | `{ name, version, latest, intro, entries: [{ version, date, markdown }] }`: the plugin's `CHANGELOG.md`, newest first ([Version and changelog](../plugin-catalog.md#version-and-changelog)). `404 not_found` when it has none. |
| GET | `/v1/instance/plugins` | instance admin | Every installed plugin, plus the entries that failed to load. |
| PATCH | `/v1/instance/plugins` | instance admin | `{ plugins: { "<name>": true \| false \| null } }`: a partial change; `null` puts a plugin back to its default (on). → the `GET` view. |
| GET | `/v1/instance/plugins/:name` | instance admin | Everything Server admin › Modules & plugins › <plugin> shows, with the changelog (`changelog`). |
| POST | `/v1/instance/plugins/:name/install` | instance admin | Install a bundled first-party plugin without a restart. |
| POST | `/v1/instance/plugins/:name/uninstall` | instance admin | Uninstall a plugin installed in Server admin, at once. |
| POST | `/v1/instance/plugins/:name/test` | instance admin | Run the plugin's check (manifest `test.route`) as the caller in a project where it is on. |
| GET | `/v1/instance/plugin-settings` | instance admin | The plugins on for the server that have instance settings pages (instance-only options): `{ plugins: [{ name, title, version, icon, iconUrl, pages }] }`. Each page has the names and titles of its settings (`fields: [{ name, title }]`), never a value. |
| GET | `/v1/instance/plugins/:name/settings/:page` | instance admin | One instance settings page: fields, values, Reset values, locks and secrets. |
| PUT | `/v1/instance/plugins/:name/settings/:page` | instance admin | Body `{ values, dryRun? }`: changes only the keys sent; `null` resets one. |
| GET | `/v1/projects/:projectId/plugins[/:name]` | `content:read` | Plugins with per-project enablement and the project's options (secrets are never returned; instance-only options are left out). |
| PATCH | `/v1/projects/:projectId/plugins` | `admin` | Turn plugins on or off for the project: `{ plugins: { "<name>": true \| false \| null }, force?, dryRun? }`. |
| GET | `/v1/projects/:projectId/plugin-settings` | `content:read` | The plugins on in the project that have project settings pages, like the instance list. |
| GET | `/v1/projects/:projectId/plugins/:name/settings/:page` | `content:read` | One project settings page (`readOnly` for members who are not admins). |
| PUT | `/v1/projects/:projectId/plugins/:name/settings/:page` | `admin` | Body `{ values, dryRun? }`: changes only the keys sent; `null` goes back to the server default (`separe.config.*`), else the option's default. |
| POST | `/v1/projects/:projectId/plugins/:name/settings/:page/preview` | `content:read` | Body `{ values }`: the page's live preview with unsaved values, an image. |
| GET | `/v1/projects/:projectId/plugins/:name/jobs` | `admin` | The plugin's [background jobs](../plugin-api/context.md#background-jobs) in the project, newest first. |
| DELETE | `/v1/projects/:projectId/plugins/:name/jobs/:id` | `admin` | Cancel a pending job (`409 conflict` for one that is not pending). A recurring job stops for good. Recorded as `project.plugin_job_cancelled`. |
| any | `/plugins/<name>/…` | plugin-defined | Routes added by plugins. |
| GET | `/plugins/seo/:projectId/{meta,robots,robots.txt}` | public for published content of public datasets | Built-in SEO plugin: page metadata and robots rules for websites. See [SEO: HTTP routes](../../guides/seo/settings-and-agents.md#http-routes). |
| GET | `/plugins/seo/:projectId/{analyze,context,keyphrases,audit,links,sitemap/check,settings/check}` | `content:read` | Built-in SEO plugin: analysis, site audit, broken links, sitemap check and settings check. |
| GET, POST | `/plugins/seo/:projectId/{llms.txt,llms-full.txt,md,jsonld,hits,…}` | public for published content of public datasets; `content:read` otherwise | [AI visibility](../../guides/geo.md#http-routes), a part of the SEO plugin. |
| GET | `/plugins/seo/:projectId/{card/…,cards/…}` | public for published content of public datasets; `content:read` for previews | [Share images](../share-images.md#http-routes), a part of the SEO plugin. |
| GET, POST | `/plugins/geo/:projectId/{llms.txt,llms-full.txt,md,jsonld,robots,hits}`, `/plugins/og/:projectId/{card/…,info}` | as the route they stand for | The same answers at the addresses websites and shared links may hold. |
| GET | `/p/:projectId/v1/taxonomies/:dataset` | `content:read`; none for `published` on a public dataset | `{ taxonomies: [{ name, title, hierarchical, maxDepth, terms }] }`. `?perspective=drafts` (default) or `published`. |
| GET | `/p/:projectId/v1/taxonomies/:dataset/:taxonomy` | `content:read` | The term tree with usage counts. |
| GET | `/p/:projectId/v1/taxonomies/:dataset/:taxonomy/usage/:id` | `content:read` | Documents that use a term. |
| GET | `/p/:projectId/v1/taxonomies/:dataset/:taxonomy/export` | `content:read` | CSV, or JSON with `?format=json`. |
| POST | `/p/:projectId/v1/taxonomies/:dataset/:taxonomy/import` | `content:write` | `{ csv \| rows, dryRun?, publish?, skipErrors? }`, or a raw `text/csv` body with the options in the query. |
| POST | `/p/:projectId/v1/taxonomies/:dataset/:taxonomy/merge` | `content:publish` | `{ source, target, mode?, dryRun?, reviewException? }`: move every use of `source` to `target` (`422 merge_*`). |
| POST | `/p/:projectId/v1/taxonomies/:dataset/:taxonomy/move` | `content:write` | `{ id, parent?, index? \| before? \| after?, dryRun? }`: re-parent or reorder a term (`422 not_hierarchical`; `400` when `before`/`after` is not a sibling under the new parent or `index` is not a number). |
| GET | `/p/:projectId/v1/tree/:dataset/:type` | `content:read` | The pages of a [tree type](../../guides/knowledge-base.md) in display order. |
| POST | `/p/:projectId/v1/tree/:dataset/:type/move` | `content:write` | `{ id, parent?, before? \| after? \| index?, dryRun? }`: move and/or reorder a page; its subtree follows. |
| POST | `/p/:projectId/v1/tree/:dataset/:type/sync-structure` | `content:write` | `{ from?, to?, ids?, dryRun? }`: copy the parents and order of one language onto the translations of a [translatable tree](../../guides/knowledge-base.md#translatable-page-trees). |
| POST | `/p/:projectId/v1/tree/:dataset/:type/delete` | `content:write` (+ `content:publish` for published pages) | `{ id, children?: "reparent", dryRun? }`: delete a page (both versions); `"reparent"` moves its child pages up one level in the same transaction (`reparented`). |

- **POST `/p/:projectId/v1/tree/:dataset/:type/move`**: `422 tree_cycle`; `validation_failed` with `tree_max_depth`; `400` when `before`/`after` is not a sibling under the new parent or `index` is not a number.

- **GET `/v1/projects/:projectId/plugins[/:name]`**: each plugin's `enabled` and `source` (the level that decided: `default`, `instance`, `organization`, `project`, or `module`), the list's `stored` (the project's switches), `overrides` (the option keys this project sets itself), `instanceOnlyOptions` (their names) and `settings` (its settings pages, with `tool` for pages a plugin tool edits). The single-plugin route answers `{ plugin }`.
- **GET `/v1/projects/:projectId/plugins/:name/jobs`**:

  ```text
  { jobs: [{ id, name, key, dataset, status, running, recurring, intervalMs, attempts, maxAttempts, runs,
    nextRunAt, lastRunAt, lastError, runAs, createdAt, updatedAt, finishedAt }], page, pageSize, total,
    pages }
  ```

  `?status=pending|done|failed|cancelled`, `?job=<handler name>`, `?page=` (default 1) and `?pageSize=` (1–100, default 20), over the newest 500.

- **GET `/v1/plugins/catalog`**: every installed plugin, and the bundled first-party plugins that are not installed. Format: [Plugin catalog format](../plugin-catalog.md#the-catalog). MCP: `list_plugin_catalog`.
  - Each has `origin`, `install` (what Server admin › Modules & plugins can do), permissions, network hosts and their purposes, tool titles, what it adds and where it is on.
  - The top level has `restartNeeded`.
  - `source` never has absolute paths.
- **GET `/v1/instance/plugins`**: `{ plugins, stored, apiVersion, supportedApiVersions, configFile, loadErrors }`: every installed plugin with `name`, `title`, `version`, `description`, `loadedFrom`, `enabledByDefault`, `health`, `warnings` and the instance switch (`enabled`, `source: "default" | "instance"`), plus the entries that failed to load.
- **PATCH `/v1/instance/plugins`**: `400 bad_request` for a body that is not a map, or a value other than `true`, `false` or `null`. `stored` is the map the server saved. Per organization: [`PATCH /v1/organizations/:oid/plugins`](organizations.md#organizations); per project: `PATCH /v1/projects/:projectId/plugins`, the same body. MCP: `update_settings` section `plugins` at each scope.
- **GET `/v1/instance/plugins/:name`**: MCP: `get_plugin`.

  ```text
  { plugin, readme, optionsSchema, options, llm, installedAt, installedBy, health: { calls, failures,
    errors }, loadError, loadedAt }
  ```

  - `plugin` is the catalog entry, with projects.
  - `options` is the instance options view below, or `null` when the plugin is not loaded.
  - `llm` is the server LLM status when the plugin needs one: `{ available, provider, model, source, problem, configurePath }`.
  - `404 not_found` for a name that is neither installed nor bundled.
- **POST `/v1/instance/plugins/:name/install`**: the body is `{ dryRun? }`, also `?dryRun=true`. Audited as `instance.plugin_installed`. Guide: [Install a bundled plugin from Server admin](../../extending/plugins.md#install-a-bundled-plugin-from-server-admin).
  - The answer is `201 { installed: true, changed: true, plugin }`, or `200` with `changed: false` when it is installed already.
  - A dry run answers `{ installed: false, dryRun: true, plugin, preview: { name, title, version, permissions, network, llm, provides, tools } }`.
  - Errors: `404 plugin_not_bundled`, `409 plugin_installed_by_config`, `409 plugin_builtin`, `409 plugin_incompatible`, and `422` with the load error code when it fails to load.
- **POST `/v1/instance/plugins/:name/uninstall`**: the body is `{ dryRun?, force? }`. Settings are kept. Audited as `instance.plugin_uninstalled`.
  - The answer is `{ uninstalled, changed, clean, restartRecommended, reasons, typesInUse }`.
  - `clean: false` when `setup()` returned no cleanup function, or the cleanup threw. A restart finishes the job.
  - Errors: `409 plugin_not_installed`, `409 plugin_installed_by_config`, `409 plugin_builtin`, and `409 plugin_types_in_use` (`details.projects`). Resend that one with `force: true`.
- **GET `/v1/instance/plugins/:name`** includes the instance options as `options`; secret values are never returned:

  ```text
  { values, secrets: { "<name>": { set, hint, updatedAt, source: "instance" | "config" | null } },
    defaults, lockedByConfig, instanceOnly, perProject, problems, updatedAt, updatedBy }
  ```

  `values`, `secrets`, `defaults` and `lockedByConfig` cover the instance-only options; `perProject` names the options each project sets. They are changed on the instance settings pages (below). Precedence: [Instance options and secrets](../../extending/plugins.md#instance-options-and-secrets).
- **POST `/v1/instance/plugins/:name/test`**: the body is `{ project? }`.
  - The answer is `{ ok, status, ms, project: { id, name }, title, summary, hint, result }`.
  - Errors: `404 plugin_test_unavailable`, `409 plugin_not_enabled`, `409 plugin_not_installed` and `404 not_found` (an unknown project).
- **PATCH `/v1/projects/:projectId/plugins`**: the project's switches, `{ "plugins": { "<name>": true | false | null } }`. Recorded as `project.plugins`.
  - `null` takes the default again (on, or off for a plugin whose manifest says `defaultEnabled: false`).
  - A project turns on only what the instance and its organization leave on.
  - Answers `{ plugins: [{ name, title, enabled, source }], stored, changed, dryRun? }`.
  - `409 plugin_types_in_use` when the schema uses the types of a plugin being turned off; `force` turns it off anyway.
- **Plugin options in a project**: change them one settings page at a time (`PUT …/plugins/:name/settings/:page`), or all at once in the [settings file](projects.md#settings-file) (`plugins.<name>.options`). `422 plugin_option_instance_only` for a changed option the manifest keeps for the instance.
- **Settings pages**: a plugin's settings screens ([Plugin API: settings screens](../plugin-api/options-and-hooks.md#settings-screens)). Instance pages hold only the instance-only options. A page exists only while the plugin is on at that level. MCP: `get_plugin_settings` and `update_plugin_settings`, with `scope: "instance"` for instance pages.
  - **GET `…/settings/:page`** answers:

    ```text
    { plugin: { name, title, version, icon, iconUrl, active, description, about, docs }, scope: "instance" | "project",
      page: { id, title, description, icon, component, preview, empty, tool, sections: [{ title?,
        description?, fields }] }, pages,
      schema, values, inherited, inheritedFrom: { "<key>": "default" | "config" }, overridden,
      secrets: { "<name>": { set, hint?, source: "instance" | "config" | "project" | null } },
      locked: { "<key>": { source: "config", reason } }, instanceOnly, readOnly, problems, updatedAt, updatedBy }
    ```

    - `schema` is the page's fields from the options schema, with their [presentation hints](../plugin-api/options-and-hooks.md#field-hints). A project page with `perSite` options adds the generated `sites` field (the page's per-site values).
    - `plugin.about` is what the screen says first ([orientation](../plugin-api/options-and-hooks.md#orientation)); `page.preview` and `page.empty` are the page's [live preview](../plugin-api/options-and-hooks.md#settings-previews) and [empty state](../plugin-api/options-and-hooks.md#empty-states), or null; `page.tool` names the plugin tool that edits the page ([settings edited in a tool](../plugin-api/options-and-hooks.md#settings-edited-in-a-tool)), or null.
    - `values` are the values in effect at this level; secret values are never returned.
    - `inherited` is what a key shows after a reset: the server default from `separe.config.*` (project pages), else the option's default.
    - `overridden` lists the keys this level sets. `locked` lists the keys the server's `separe.config.*` sets (instance pages).
  - **PUT `…/settings/:page`** takes `{ values: { "<key>": value | null }, dryRun? }`, also `?dryRun=true`.
    - Only the keys sent change, and only keys on that page (`422 invalid_options` for others, with `details`).
    - `null` removes this level's value: it falls back to the server default from `separe.config.*` (project pages), else the option's default.
    - Secrets: a string sets one, `null` removes it, `••••••` or a key left out keeps it.
    - Project pages send per-site values as `sites: [{ site, "<key>": value }]`; other pages' per-site values are kept.
    - The answer is `{ saved, dryRun?, … }` with the page view. Instance saves are audited as `instance.plugin_options_updated` (with `page`), project saves as `plugin_settings.updated`, names only. Instance pages also answer `422 plugin_option_set_by_config` (a key the server's `separe.config.*` sets, named in `details.keys`) and `400 secret_key_missing`.
  - **POST `/v1/projects/:projectId/plugins/:name/settings/:page/preview`** (project pages only) takes `{ values }` (the form's unsaved values; only keys of that page) and answers an image (`image/png`, `image/jpeg`, `image/webp` or `image/gif`, never cached). The plugin's `settingsPreview` draws it from the values in effect with these on top; secrets never reach it.
    - Errors: `404 plugin_settings_no_preview` (the page has no preview), `502 plugin_settings_preview_invalid` (the plugin answered something else than a raster image of at most 5 MB), `422 invalid_options` (a key of another page) and the plugin's own errors.
  - Errors: `409 plugin_not_active`, `404 plugin_settings_page_not_found` (`details.pages`), `404 not_found` (no such plugin), `422 invalid_options`, `422 plugin_option_set_by_config`, `400 secret_key_missing`, and `403` for project pages without `admin`.
- **GET `/p/:projectId/v1/taxonomies/:dataset/:taxonomy`**: the terms in display order. `count` is always the size of the whole taxonomy. Readers without `content:read` (the anonymous published tree of a public dataset) get no `status`.

  ```text
  { taxonomy, count, aliases, partial,
    terms: [{ id, title, slug, code, description, parent, order, depth, path, status?, children, usage,
      mergedInto, fields, match? }] }
  ```

  For large taxonomies:
  - `?parent=<id>` returns one level: its direct children, with `partial: true`.
  - `?fullUpTo=N` returns the whole tree when the taxonomy has at most N terms. Otherwise it returns the roots.
  - `?q=<text>` (at most 200 characters) searches titles in every language, codes and slugs. It returns the matches (`match: true`) with their ancestors, at most `limit` matches (default 100, max 500). `truncated: true` when cut.
  - `?ids=a,b` (at most 200) returns those terms with their ancestors.
  - A `limit` or `fullUpTo` that is not a whole number is `400 bad_request`, and so is a `fullUpTo` above 100 000. A `limit` above 500 is capped.
- **GET `/p/:projectId/v1/tree/:dataset/:type`**: at most 5,000 pages.

  ```text
  { type: { name, title, maxDepth, orderable, i18n? }, lang?, count, partial, root,
    nodes: [{ id, title, parent, order, depth, path, children, status?, orphan?, selectable?, match?, lang?,
      translations?, private? }], truncated }
  ```

  - `?root=<id>` returns the pages below a page, with `root` and its `ancestors`.
  - `?depth=N` (1–20) limits the levels. `?perspective=published` reads published pages.
  - `private: true` marks a private page of a type with `perDocumentVisibility`, whether set on the page or [inherited](../../guides/access-control/private-content.md#inheritance-in-page-trees).
  - `?site=<site id>` narrows a `siteScoped` type to that site's pages, like the Studio's lists. A page whose parent is on another site is listed at the top level.
  - `?lang=<locale>`: the tree of one language of a type with `i18n: "document"` (default: the default locale). `422 unknown_locale` for other values.
  - Large trees (`partial: true`, absolute depths): `?parent=` returns the top level and `?parent=<id>` one level, with `total`. `?offset=N&limit=N` page through a level (`limit` up to 5,000; `nextOffset` when more follow).
  - `?q=<text>` (at most 200 characters) returns the matching pages (`match: true`) with their ancestors. `limit` caps the hits (default 100, at most 500).
  - `?ids=a,b` (at most 200) returns those pages with their ancestors. `?fullUpTo=N` returns the whole tree up to N pages, else the top level.
  - `?filter=<GROQ>` with `$name=<JSON>` parameters marks the pages outside a reference field's filter `selectable: false` and leaves them out of the hits. It runs with your access, like a query; a filter that does not parse is `400`.
  - `422 not_a_tree` for other types. `404` for a type outside your read scope.
  - Templates are never in the tree. `?templates=true` returns the tree of the type's [templates](datasets.md#templates) instead, for callers with `content:write` on the type.
- **POST `/p/:projectId/v1/tree/:dataset/:type/sync-structure`**: see [Knowledge base: sync the structure](../../guides/knowledge-base.md#sync-the-structure-from-a-language).

  ```text
  { dryRun, from, to, changed, skipped, untranslated, changes: [{ id, lang, source, parent?, order? }],
    skips: [{ id, lang, source, code: "parent_not_translated", parent, message }], truncated, transactionIds,
      validation }
  ```

  - `from` defaults to the default locale, `to` to every other locale. `ids` limits it to these source pages.
  - `422 not_translatable` for a tree type without `i18n: "document"`, `422 unknown_locale` for an unknown locale.
- **POST `/p/:projectId/v1/tree/:dataset/:type/delete`**: Without it a page with child pages is refused with `409 page_has_children`.

The `/v1/instance/plugins/:name…` routes are for instance admins only: `401` for callers that are not a signed-in user (API, project and organization tokens), `403` for users who are not instance admins (organization administrators too). Their responses are `Cache-Control: private, no-store`.

Guides: [Plugins: HTTP API](../../extending/plugins.md#reference-http-api), [Taxonomies: HTTP API](../../guides/taxonomies.md#http-api) and [Knowledge base: HTTP API](../../guides/knowledge-base.md#http-api).
