# Schema as code

The content model lives in the site's repository, like a Sanity Studio's: `defineType`, `defineField` and `defineArrayMember` from `separe/schema`, listed in `separe.config.ts` and deployed with `npx separe schema deploy`. The server stores the schema as JSON, checks every write against it, and classifies every change as safe or breaking before anything is saved. For the design decisions (documents or objects, references or embedding, page builders, taxonomies, localization models) use the `separe-content-modeling` skill.

**Jump to:** [Definition syntax](#definition-syntax) · [Field types](#field-types) · [Validation](#validation) · [Diff and deploy](#diff-and-deploy) · [Owner: code or live](#owner-code-or-live) · [Rename and remove](#rename-and-remove) · [CI](#ci) · [Imports and plugins](#imports-and-plugins) · [Common mistakes](#common-mistakes)

Docs: [Content modeling](../../../docs/guides/content-modeling.md) (every field type with examples), [Schema reference](../../../docs/reference/schema.md) (every key). Working example: `examples/next-site/separe.schema.ts` in the Separe repository.

## Definition syntax

- `defineType` for every type, `defineField` for every field, `defineArrayMember` for every member of an array's `of`. They return their argument unchanged, give autocompletion and catch mistakes when the config loads (a field without `type`, a duplicate type name, a validation function).
- `title` is optional: leave it out when it only repeats the name; set it when it adds something (`'SEO'`, `'Alternative text'`).
- Give every type and every non-obvious field a `description`. Editors see it, and agents read it as an instruction from the site owner ([Writing for agents](../../../docs/guides/content-modeling.md#writing-for-agents)).
- `initialValue` is a plain value, not a function.

```ts
// schemaTypes/post.ts
import { defineArrayMember, defineField, defineType } from 'separe/schema'

export const post = defineType({
  name: 'post',
  type: 'document',
  title: 'Blog post',
  description: 'A dated article. One author, any number of categories.',
  featuredImage: 'mainImage', // the presentation image: lists, references, the SEO share image
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true, max: 120 } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'publishedAt', type: 'datetime', validation: { required: true } }),
    defineField({ name: 'author', type: 'reference', to: [{ type: 'author' }] }),
    defineField({
      name: 'categories',
      type: 'array',
      of: [defineArrayMember({ type: 'reference', to: [{ type: 'category' }] })],
      options: { primary: true }, // adds primaryCategory: breadcrumbs, articleSection, {category} URLs
    }),
    defineField({ name: 'mainImage', type: 'image', options: { hotspot: true } }),
    defineField({ name: 'body', type: 'array', of: [defineArrayMember({ type: 'block' })] }),
  ],
})
```

Shared fields: export an array and spread it, or define a named object type and use its name as a field type.

```ts
export const seoFields = [
  defineField({ name: 'metaTitle', type: 'string', validation: { max: 60, level: 'warning' } }),
  defineField({ name: 'metaDescription', type: 'text', validation: { max: 160, level: 'warning' } }),
]
defineType({ name: 'page', type: 'document', fields: [defineField({ name: 'title', type: 'string' }), ...seoFields] })
```

## Field types

`string`, `text`, `number`, `boolean`, `date`, `datetime`, `url`, `email`, `slug`, `reference`, `array`, `object`, `image`, `file`, `block`, `geopoint`, plus `video`, `audio`, `gallery`, `code`, `table`, `range`, `color`, `country`, `time`, `link`, `embed`, `user`, `message` and `json`. Every option per type: [Field types](../../../docs/reference/schema/field-types.md#field-types).

`geopoint` is the one map field. `options.geometry` picks `point` (default, Sanity's `{ lat, lng }`), `points`, `line`, `polygon` (holes allowed) or `any`; all but `point` store GeoJSON (`[lng, lat]`). `options.bounds` limits the area. Query any of them as GeoJSON with `geo(field)` and render with MapLibre or Leaflet ([Maps](../../../docs/guides/maps.md)).

| Need | Write |
|---|---|
| One choice | `string` with `options.list` (`layout: 'radio'` for a few) |
| Several choices | `array` of `string` with `options.list`; free tags: `options.layout: 'tags'` |
| Rows (FAQ, price list) | `array` of one named inline `object` |
| Page builder | `array` of named object types ([Page builder](../../../docs/guides/page-builder.md)) |
| Several references | `array` of `reference` |
| Gallery | `gallery` (images with alt and caption, `display` grid or carousel; also a Portable Text block; `options: { hotspot: true }` for a focal point per image), or `array` of `image` with `options.layout: 'grid'` |
| Code sample, data table in an article | `code` and `table` as members of the body's `of` ([portable-text](portable-text.md#article-blocks)) |
| Rich text | `array` with a `block` member, plus image or object members ([portable-text](portable-text.md)) |
| A link (internal or external) | `link` |
| A country, or several | `country` (stores the ISO code `"SK"`; `options.countries`, `exclude`, `priority`), `array` of `country` for several. The website shows the name with `countryName(code, lang)` from `separe/countries` ([country](../../../docs/reference/schema/media-and-rich-text.md#country)) |
| Video or social post | `embed` |
| An uploaded video, an audio file (podcast episode, audio version of a post) | `video`; `audio` (`options.accept`, `maxDuration`, `cover`; chapters), rendered with `separe/audio` ([images](images.md)) |
| Categories, tags, code lists | a document type with `taxonomy: { hierarchical, maxDepth }`, picked with a `reference` ([Taxonomies](../../../docs/guides/taxonomies.md)) |
| Content that exists once (settings, home page) | a document type with `singleton: true`; its id is the type name |
| Nested pages (docs, a help center, a handbook) | a document type with `tree: { maxDepth }` ([Knowledge base](../../../docs/guides/knowledge-base.md)) |
| Pages edited like Notion (cover, emoji icon, properties above the text; table, board, list, gallery, calendar, timeline, map, chart and record views) | `editor: { mode: 'document', properties: [...], icon: true, cover: true }` on the type, often with `tree` ([Notion-style pages](../../../docs/guides/notion-style-pages.md)) |
| Long articles written in the Studio (a writing canvas, the other fields in a sidebar and below) | `editor: { mode: 'article', lead: 'excerpt', panels: [{ name, title, position, fields }] }` on the type ([Article layout and panels](../../../docs/reference/schema/types.md#article-layout-and-panels)) |
| Internal records next to public content (a handbook, submissions) | `visibility: 'private'` on the type: the website and its tokens never read it; no SEO or share images ([Private types](../../../docs/guides/access-control/private-content.md#private-types)) |
| Translated text | `localized: true` on the field, or `i18n: 'document'` on the type ([localization](localization.md)) |
| A website form | `defineForm({ name, fields })` ([forms](forms.md)) |

## Validation

Rules are objects, one or a list, not Sanity's `(rule) => rule.required()` builder. A list lets each rule have its own `level` and `message`. The server answers a rule that is not an object with `422 invalid_schema` and the code `invalid_rule`.

Incorrect (refused when the config loads):

```ts
defineField({ name: 'title', type: 'string', validation: (rule) => rule.required().max(120) })
```

Correct:

```ts
defineField({
  name: 'title',
  type: 'string',
  validation: [
    { required: true, max: 120 },
    { max: 70, level: 'warning', message: 'Titles over 70 characters get truncated in search results' },
  ],
})
```

| Need | Rule |
|---|---|
| Must be filled | `{ required: true }` |
| Length, count or range | `{ min: 10, max: 160 }` |
| Exact length | `{ length: 5 }` |
| Format | `{ regex: '^[A-Z]{2}\\d{4}$', regexName: 'product code' }` |
| Must not match | `{ regex: 'lorem ipsum', invert: true, message: 'Replace placeholder text' }` |
| Whole numbers | `{ integer: true }` |
| Unique across documents | `{ unique: true }` (slugs are unique by default) |
| Advice, not a blocker | add `level: 'warning'` |
| A custom condition | `{ expr: '!defined(@.endsAt) || @.endsAt > @.startsAt', message: '…' }` (GROQ-lite; `@` is the value, `^` its parent) |

Drafts are saved even when invalid; publishing needs zero errors; warnings never block. Every issue code: [Validation codes](../../../docs/reference/validation-codes.md).

## Diff and deploy

1. Edit the types.
2. `npx separe schema diff`: read the changes (`+` added, `~` changed, `BREAKING`), the **impact** table (real documents that would fail) and the Structure plan. Show them to the user. Nothing is saved.
3. `npx separe schema deploy`.
4. `npx separe typegen` to refresh the site's types ([typegen](typegen.md)).

| Change | What happens |
|---|---|
| New types, optional fields, relaxed rules, new titles and descriptions | Deploys. |
| Removed field | Deploys; values stay (reported as `unknown_field`); a `fields_removed_with_data` warning gives the counts. List and clean them up later: [Data integrity](../../../docs/guides/data-integrity.md). |
| Breaking change no document fails (a new required field on an empty type) | Deploys with a `breaking_change_saved` warning. |
| Breaking change existing documents fail | Exit code `2` (`409 schema_breaking_change` over HTTP). Agree a plan with the user: make the field optional, fix the content, then tighten; or `--force` and fix afterwards. |

Exit codes: `0` ok or no changes, `1` an error (or `diff --exit-code` found changes), `2` deploy refused. `--json` gives `{ changes, breaking, impact, forceRequired, warnings, owner }`. After a deploy every document is re-validated in the background. All flags: [Targets and flags](../../../docs/guides/content-modeling/deploying.md#targets-and-flags).

The Structure deploys in the same command ([structure](structure.md)); `--skip-structure` leaves the stored one alone.

## Owner: code or live

`npx separe schema diff` shows who owns the schema, with what a deploy would change:

| Owner | Who changes it | `schema deploy` |
|---|---|---|
| `code` | This repository | Applies. Live edits (Studio, agents over MCP, HTTP) answer `409 schema_managed_in_code`. |
| `live` (new projects) | The Studio (**Schema › Edit JSON**) or an agent connected over MCP | Refused with `409 schema_managed_live` unless `--takeover`. |

A new project starts `live`. Its first `schema deploy` applies without `--takeover` while nothing was modeled live yet (no schema version, no Structure), and makes the code the owner.

Moving a live schema into the repository replaces it. Only after the user agrees:

```bash
npx separe schema pull --out separe.schema.ts   # defineType / defineField / defineForm code
npx separe schema deploy --takeover             # replaces the live schema; the code becomes the owner
```

Handing the schema to the Studio is an admin's call, made with the user's agreement: `npx separe api PUT /v1/projects/{project}/schema/owner --data '{"owner": "live", "dryRun": true}'` (an admin token).

## Rename and remove

- **Rename a field:** rename it in code and deploy, then move the values. Moving values is a server command, run by the person with an admin token where `@separecms/server` is installed: `npx separe-server migration rename-field --type post --from summary --to excerpt --no-schema --dry-run`, then without `--dry-run`. It takes a snapshot first ([Renaming a field](../../../docs/self-hosting/backups-and-migration.md#10-renaming-a-field)). `--from` takes a path for nested fields (`seo.metaTitle`, `"steps[].heading"`), and `--type` an object type to rename a field of a reusable group in every type that uses or includes it.
- **A rename never merges two fields:** when the new name is already a field, or documents hold a different value under both names, it stops with `409 conflict` before writing anything. To merge two fields, move the values with a migration and remove the old field.
- **Never rename by adding a field and deleting the old one:** the old values are orphaned.
- **Remove a field:** leave it out. The deploy warns while documents hold values.
- **Delete a type:** remove it and deploy.
- **Bulk content changes:** `defineMigration` from `separe/migrate`, run with `npx separe-server migration run <file>` ([Migrations as code](../../../docs/self-hosting/backups-and-migration.md#9-migrations-as-code)).

## CI

- Pull requests: `npx separe schema diff --exit-code` (fails when the branch changes the schema; drop `--exit-code` to only print). Main branch: `npx separe schema deploy`, exit code `2` fails the job.
- The token: a Developer token in the CI secrets, exposed as the variable in `api.tokenEnv`.
- Never `--force` or `--takeover` in CI.

Example workflow: [Content modeling: CI](../../../docs/guides/content-modeling/deploying.md#ci).

## Imports and plugins

- `npx -p @separecms/server separe-server migration import-acf acf-export.json --out separe.schema.ts` converts ACF field groups to `defineType` code (the `separe-migration` skill). The converter is part of the server package.
- `npx separe deploy --dry-run` compares the plugins the config's `plugins` list expects with the server (`--exit-code` fails a CI job when one differs; install plugins on the server, a deploy never does). Plugin types (such as `seo`) are never pulled; reference them by name.

## Common mistakes

| Mistake | Fix |
|---|---|
| A relative import without `.ts` in the config | Node runs the config directly: `import { post } from './schemaTypes/post.ts'`. |
| `validation: (rule) => …` | Rule objects ([Validation](#validation)). |
| Field names with `-` | Letters, digits and `_` only; prefer camelCase (`firstName`). |
| Deploying while the owner is `live` | Ask the user; `--takeover` replaces the Studio's schema. |
| Presentation in the model (`bigRedHeading`, `threeColumns`) | Model what the content is (`headline`, `features`); see `separe-content-modeling`. |
