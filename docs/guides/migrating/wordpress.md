---
updated: 2026-12-12
---

# Migrating from WordPress

Move a WordPress site to Separe. The schema comes from your Advanced Custom Fields (ACF) field groups, with a converter. The posts come from the WP REST API, with an import script.

Most of what you know carries over: every ACF field type has an equivalent in Separe's Sanity-style schema.

Read [Migrating to Separe](README.md) first: it has the plan, the staging dataset, verification and cutover.

**On this page**

- [Concepts](#concepts)
- [Import your field groups](#import-your-field-groups)
- [Field type mapping](#field-type-mapping)
- [Conditional logic](#conditional-logic)
- [What is different](#what-is-different)
- [Moving the content](#moving-the-content)
- [With an agent](#with-an-agent)
- [Limits](#limits)

## Concepts

- **Field group with a location rule `post_type == event`** → a document type `event` with those fields.
- **Options page** → a singleton document type: one document, its id is the type name.
- **Location `taxonomy == topic`** → a [taxonomy](../taxonomies.md): a document type with the `taxonomy` option, and extra term fields.
- **Categories, tags and custom taxonomies** → taxonomies, picked with a `reference`.
- **ACF block (`block == acf/hero`)** → a named object type, used as a page-builder section or inside rich text. Blocks you reuse on several sites, with their editor preview and their render template, become a plugin ([Custom blocks and sections](../../extending/custom-blocks-and-sections.md)).
- **Repeater** → an array of one named object.
- **Flexible Content** → an array of named objects (a [page builder](../page-builder.md)).
- **Tab field** → a tab: the type's `groups`, plus `group` on the fields after it.
- **Accordion field** → a collapsible fieldset: `fieldsets` on the type, plus `fieldset` on the fields after it.
- **Wrapper width (`50` %)** → `width: '1/2'`.
- **Instructions** → `description`. AI agents read it too.
- **Conditional logic** → `hidden` with the opposite condition. `readOnly` and `validation.required` also take a condition.
- **Post content** (HTML, Gutenberg blocks) → Portable Text.
- **Media library** → assets.
- **Users as authors** → `person` documents. Editors are invited separately.
- **Permalinks** → slugs plus [URL routing](../urls-and-routing.md). Old URLs become redirects.
- **`get_field('x')`, `the_field()`** → a GROQ query.
- **Return formats** → none. The query chooses the shape, such as `image.asset->url` or `author->{name}`.

A query instead of `get_field('x')`:

```groq
*[_type == "event" && slug.current == $slug][0]{ title, x }
```

Content is stored as JSON documents, not post meta. Every save keeps a revision, and drafts are separate from published content ([Concepts](../../getting-started/concepts.md)).

## Import your field groups

1. Export the field groups in WordPress: **ACF → Tools → Export Field Groups → Export As JSON**. Or take the files from your theme's `acf-json/` folder.

   To try the converter first, use the sample export in the Separe repository, `test/fixtures/acf/acf-export.json`. The output below comes from it.

2. Convert the export to schema code. No running server is needed. The converter is part of the server package, so run the server CLI:

   ```bash
   npx -p @separecms/server separe-server migration import-acf acf-export.json --out schema.ts
   ```

   In a project that has `@separecms/server` installed, `separe migration import-acf` does the same.

   The report:

   ```text
   ✓ 5 field groups, 48 fields → event (document), page (document), siteSettings (singleton), eventTopic (document), seoFields (object) → schema.ts
     tab                → (group tab) ×2
     text               → string ×8
     select             → string (list) ×1
     checkbox           → array of strings (list) ×1
     gallery            → gallery ×1
     repeater           → array of objects ×3
     flexible_content   → array of named objects ×1
     …
   Not imported / needs attention:
     group "Event details" › speakers › role · allow_custom: Custom values are not accepted: values must be in the list (add them to options.list)
     group "Event details" › speakers › photo · min_width: Image dimension and minimum size limits are not enforced; use a custom rule or plugin validator
     …
   ```

3. Review `schema.ts`. It is `defineType` code: one default export, `defineSchema([...])`, with a `defineType` per type.
4. Import it in your site's `separe.config.ts`:

   ```ts
   // separe.config.ts
   import { defineConfig } from 'separe/schema'
   import schema from './schema.ts'

   export default defineConfig({
     projectId: 'a1b2c3d4',
     api: { url: 'https://cms.example.com', tokenEnv: 'SEPARE_SCHEMA_TOKEN' },
     schema,
   })
   ```

5. Deploy it like any schema ([Content modeling](../content-modeling/deploying.md#deploying-the-schema)):

   ```bash
   npx separe schema diff      # what the deploy would add, and its impact
   npx separe schema deploy
   ```

The converter never drops a setting silently. Everything without an equivalent is listed under "Not imported / needs attention". When the converted schema has problems, the command lists them under "Schema problems" and exits with 1.

Output options:

- Without `--out`, the schema code is printed.
- `--out schema.json` writes the JSON wire format instead of code.
- `--json` prints the report and any schema problems as JSON, with the schema when there is no `--out`.

WordPress models are often page-shaped, such as a hero title field on every page type. Review the generated types before content exists: rename fields, merge types, and move shared fields into object types.

## Field type mapping

Each ACF field, its Separe field, and what the converter converts or reports:

- **Text** → `string`. `maxlength` → `max` rule. `placeholder`, `prepend` and `append` are kept.
- **Text Area** → `text`. `rows`, `maxlength`.
- **Number** → `number`. `min` / `max` → rules, `step`, `prepend` / `append`.
- **Range** → `range`. `min`, `max`, `step`.
- **Email**, **URL** → `email`, `url`.
- **Password** → `string`. Reported, because it is stored as plain text.
- **Image**, **File** → `image`, `file`. `mime_types` → `accept`. `max_size` (MB) → `maxSize` (bytes). Dimension and minimum size limits are reported.
- **Gallery** → `gallery`: images with `alt` and `caption`, shown as a grid or a carousel. `mime_types` and `max_size` → `options.accept` and `maxSize`. `min` / `max` → rules, which count the images.
- **WYSIWYG Editor** → `array` of `block` (Portable Text). It gets an `image` member when media uploads were allowed. The basic toolbar → paragraphs only.
- **oEmbed** → `embed`. The server resolves the preview.
- **Select** → `string` with `options.list`. `multiple` → `array` of `string` with `options.list`. `default_value` is kept.
- **Checkbox** → `array` of `string` with `options.list`. `allow_custom` is reported.
- **Radio Button** → `string` with `options.list` and `layout: 'radio'`. `other_choice` is reported.
- **Button Group** → `string` with `options.list`, `layout: 'radio'` and `direction: 'horizontal'`.
- **True / False** → `boolean`. `ui` → switch. `ui_on_text` / `ui_off_text` → labels. `required` is dropped and reported, because a boolean is always answered.
- **Link** → `link`.
- **Post Object** → `reference`, or an `array` of references when multiple. `post_type` → `to`.
- **Page Link** → `link` with `kinds: ['internal']`. Archive links are reported.
- **Relationship** → `array` of `reference`. `post_type` → `to`. `min` / `max` → rules.
- **Taxonomy** → `reference` to a taxonomy, or an `array` of them for checkbox and multi-select. The converter creates the taxonomy if the export has no group for it. `add_term` → `options.allowCreate`.
- **User** → `user`. `role` → `roles`, `multiple`.
- **Google Map** → `geopoint` with address search. `center_lat` / `center_lng`, `zoom`.
- **Date Picker**, **Date Time Picker** → `date`, `datetime`. The display format is converted to a `displayFormat` pattern (`d/m/Y` → `dd/MM/yyyy`).
- **Time Picker** → `time`. A format with seconds → `options.seconds`.
- **Color Picker** → `color`. `enable_opacity` → `alpha`.
- **Message** → `message`. The message text becomes the Markdown description.
- **Accordion** → a fieldset.
- **Tab** → a tab (`groups`). Tabs inside groups and repeaters are reported and skipped.
- **Group** → `object`. `layout` (block, row, table).
- **Repeater** → `array` of one named `object` (`<field>Item`). `sub_fields`, `min` / `max` → rules. The table and row layouts and the button label are reported.
- **Flexible Content** → `array` of named objects, one per layout, with each layout's `sub_fields`. Per-layout counts are reported.
- **Clone** → a field of a reusable object type. A cloned group becomes a named object type. Seamless clones are reported. In code, spread a shared fields array to keep the fields inline.
- **Anything else** → `json`, and reported.

**Names.** Field names are kept, because `hero_title` is a valid Separe field name. A content migration can copy values one to one. A name that is not valid, or that is used twice on one type, is changed and listed under "Renamed". Post type, options page and taxonomy slugs become camelCase type names (`event_topic` → `eventTopic`). The first line of the report lists the type names.

## Conditional logic

ACF's "Show this field if" rule groups map directly. Each OR group becomes an `all` group inside `any`.

The ACF rule:

```json
"conditional_logic": [[{ "field": "field_sold_out", "operator": "==", "value": "1" }]]
```

becomes:

```ts
hidden: { field: 'sold_out', op: '!=', value: true }
```

ACF says when to show a field. Separe, like Sanity, says when to hide it. The converter flips each rule for you: `==` becomes `!=`, `==empty` becomes `notEmpty`, "and" groups become "or" groups. A rule without an exact opposite, such as `==contains`, is wrapped in `{ not: … }`.

| ACF operator | Separe `op` |
|---|---|
| `==`, `!=`, `>`, `<` | the same |
| `==empty`, `!=empty` | `empty`, `notEmpty` |
| `==pattern` | `matches` |
| `==contains` | `contains` |

True/false values (`"1"`) become booleans, and number values become numbers. A rule with another operator, or on a field that is not in the export, is dropped and reported.

Unlike ACF, Separe also validates on the server. A field hidden by its condition is skipped by validation. To require a field only in some cases, put a condition on `required`:

```ts
validation: { required: { field: 'sold_out', op: '==', value: true } }
```

See [Conditional fields](../../reference/schema/fields.md#conditional-fields).

## What is different

- **Locations are types, not rules.** A group shown only for a page template or a user role has no direct equivalent. The converter puts the fields on the post type (or into a reusable object type) and reports the rule. Use a [hidden condition](#conditional-logic) or a separate type instead.
- **The schema is code.** Field groups live in your site's repository as `defineType` code and deploy with the CLI, not in the database.
- **References point at documents by id**, not post ids, and are checked. Publishing fails if a required target is missing.
- **Links are typed.** An ACF Link (`url`, `title`, `target`) becomes `{ kind, href | reference, text, newTab }`. Internal links follow page renames through `separe::href(link, $lang)`.
- **Repeaters and flexible content are arrays of objects** with a `_type` and a stable `_key`. Items keep their identity in history, diffs and translations.
- **Rich text is Portable Text**, not HTML. Markdown strings are accepted on write, which makes migrations and agents simpler.
- **Validation is real.** Required fields, list values, link kinds and counts are enforced on every write, by the API as well as the Studio.

## Moving the content

The schema import does not move posts. A script does: it reads the content from the WP REST API or the WordPress database, and writes it with the Separe API, CLI or MCP ([With your own script](README.md#with-your-own-script)).

### 1. Extract

The WP REST API gives JSON, with ACF values when the site exposes them (ACF's **Show in REST API** setting). Save every page of results to disk:

```bash
WP=https://old.example.com/wp-json/wp/v2
mkdir -p migration/raw
curl -s "$WP/posts?per_page=100&page=1&_embed&status=publish" > migration/raw/posts-1.json
curl -s "$WP/categories?per_page=100" > migration/raw/categories.json
curl -s "$WP/media?per_page=100&page=1" > migration/raw/media-1.json
```

- The `X-WP-TotalPages` header says how many pages there are.
- Drafts and private posts need an authenticated request, for example with an application password.
- With shell access to the server, WP-CLI works too (`wp post list --format=json`). Or read a copy of the database: `wp_posts`, `wp_postmeta`, `wp_terms` and `wp_term_relationships`. The script then reads that instead.

### 2. Map each post to a document

- **`id`** → `_id: 'post-' + id`. Pages get `page-…`.
- **`title.rendered`** → `title`. Decode the HTML entities.
- **`slug`** → `slug`. WordPress stores a slug in another script percent-encoded (`%d0%bf%d1%80…`): decode it with `decodeURIComponent`. Slugs take letters of any script ([Decide URLs and redirects](README.md#decide-urls-and-redirects)).
- **`date_gmt`** → `publishedAt`, with `Z` appended ([Dates](#dates)).
- **`modified_gmt`** → `updatedAt`, with `Z` appended.
- **`status: draft`** → `_id: 'drafts.post-' + id`.
- **`author`** → `author: 'person-' + author`.
- **`categories`, `tags`** → term slugs or codes, such as `["news", "guides"]`.
- **The primary category** of Yoast or Rank Math (post meta) → `primaryCategory`. The categories field has `options: { primary: true }`. Without it, the first category is the primary one.
- **`featured_media`** → the uploaded asset id.
- **`acf.*`** → the matching fields.
- **`content.rendered`** → Portable Text ([below](#3-convert-html-to-portable-text)).
- **`link`** → `legacyUrl`, for redirects.

The loose input rules mean ACF values mostly work as they are:

- `"yes"` or `"1"` for true/false;
- URL strings for links;
- a list item's title instead of its value;
- `"lat, lng"` strings for maps;
- Markdown or plain text for rich text.

ACF relationship fields return post ids. Map them to the target's Separe id (`post-<id>`).

### 3. Convert HTML to Portable Text

The server converts Markdown on write, not HTML. Pick one way in the script:

- **HTML to Markdown, then send the Markdown.** A library such as `turndown`, as a dependency of the script only. Good for text-heavy posts. The server converts headings, quotes, lists, bold, italic, inline code, strike-through and links, and fenced code and pipe tables when the field has the `code` and `table` blocks. What stays text comes back as a `markdown_flattened` warning ([Markdown: what the server converts](markdown.md#what-the-server-converts)).
- **HTML straight to blocks**, with a Portable Text deserializer such as `@portabletext/block-tools` (it needs a DOM, for example JSDOM).

Either way, handle these yourself, as explicit blocks next to the text:

- **`<img>`, `wp-block-image`:** upload the file, then an image member with `asset` set to the asset id. The member's name comes from your schema.
- **`<iframe>`, oEmbed URLs (YouTube, Vimeo):** an `embed` member with the URL.
- **`<pre><code>`:** the built-in `code` block: `{ "_type": "code", "language": "php", "code": "…" }` ([Article blocks](../content-modeling/rich-text.md#article-blocks)).
- **`<table>`:** the built-in `table` block.
- **`[gallery]`:** the built-in `gallery` block, with the uploaded images.
- **Other shortcodes** (`[contact-form-7]`): a custom member, or list them for the editors.
- **Gutenberg comments** (`<!-- wp:… -->`): strip them. Use them as hints for which block follows.
- **Inline styles, classes, `<span>` wrappers:** drop them.

Rewrite internal links (`https://old.example.com/2024/05/slug/`) to the new paths.

### 4. Import in order

1. **Taxonomy terms.** One CSV per taxonomy (`code;slug;title;parent`), through the term import ([Taxonomies: import and export](../taxonomies.md#import-and-export-csv--json)):

   ```bash
   curl -X POST \
     "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/taxonomies/migration/category/import?dryRun=true&publish=true" \
     -H "Authorization: Bearer $SEPARE_MIGRATION_TOKEN" \
     -H 'Content-Type: text/csv' \
     --data-binary @migration/out/categories.csv
   ```

   Run it again without `dryRun=true`. New terms get the ids `<taxonomy>-<code or slug>`. Posts then name them by slug or code. A run with a bad row writes nothing and answers `422 terms_import_failed`; `skipErrors=true` imports the other rows.
2. **Authors** as `person` documents.
3. **Media.** Upload, and keep the map from old URL to asset id.
4. **Posts and pages**, in batched transactions.
5. **Options pages:** one `createOrReplace` of each singleton, with the type name as `_id`.

### Dates

WordPress keeps a post date and a modified date. Separe models them as two fields that the type names in [`options.dates`](../../reference/schema/types.md#type-options). Later publishes then behave like WordPress: the post date stays, and the modified date moves unless the edit is a minor change.

```ts
defineType({
  name: 'post',
  type: 'document',
  options: { dates: { published: 'publishedAt', updated: 'updatedAt' } },
  fields: [
    // … the other fields
    defineField({ name: 'publishedAt', type: 'datetime' }),
    defineField({ name: 'updatedAt', type: 'datetime' }),
  ],
})
```

Which WordPress date goes where:

- **`post_date_gmt`** (REST: `date_gmt`) → `publishedAt`, with `Z` appended: `"2024-05-03T09:00:00Z"`. Without the `Z`, the server reads the time in its own time zone. Do not use `post_date` (local time without a zone).
- **`post_modified_gmt`** (REST: `modified_gmt`) → `updatedAt`, with `Z` appended.
- **The creation time** → `_createdAt`, kept with `keepCreatedAt`.

Write the published posts directly with `mutate`, as a `createOrReplace` of the published id. A direct write stores the dates you send, while a `publish` action would set `updatedAt` to the time of the import.

Send each document's original creation time as `_createdAt`, and add `?keepCreatedAt=true`:

```bash
curl -X POST "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/data/mutate/migration?keepCreatedAt=true" \
  -H "Authorization: Bearer $SEPARE_ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "mutations": [{
      "createOrReplace": {
        "_id": "post-123",
        "_type": "post",
        "_createdAt": "2024-05-03T09:00:00Z",
        "title": "Hello world",
        "publishedAt": "2024-05-03T09:00:00Z",
        "updatedAt": "2024-06-10T14:20:00Z"
      }
    }]
  }'
```

- The server keeps `_createdAt` for new documents when the token belongs to a project admin. For others it is ignored, not refused.
- Drafts (`drafts.post-…`) keep their `_createdAt` the same way, and their first publish keeps it too.
- Moving documents between Separe projects with the document import keeps creation times for admins without any flag ([Move documents to another project](../../self-hosting/backups-and-migration.md#move-documents-to-another-project)).

### 5. Redirects

Old permalinks become redirects to the new URLs: `/2024/05/hello-world/`, `/?p=123`, `/category/news/`. Build a CSV from each document's `legacyUrl` and its new path, and import it with a dry run ([Verify](README.md#verify)).

- A `from` with a query, such as `/?p=123`, matches only requests with `p=123`. It never redirects the home page `/` ([Redirect manager](../urls-and-routing.md#redirect-manager)).
- Add one row per post id for sites that were linked as `/?p=<id>`, and one per page as `/?page_id=<id>`.

One regular expression can cover a whole date-based pattern:

```text
from,to,status,match
^/\d{4}/\d{2}/(?<slug>[^/]+)/?$,/blog/$<slug>,301,regex
```

## With an agent

Connect the agent and install the skills as in [With an agent](README.md#with-an-agent). Then ask, for example:

```text
Move this WordPress site into Separe. The ACF export is in migration/raw/acf-export.json,
and the WP REST API at https://old.example.com/wp-json is public.

Convert the field groups with separe-server migration import-acf and show me the report.
Then write migration scripts that save the posts, pages, terms and media to migration/raw,
convert the HTML to Portable Text (images, embeds, code and galleries as blocks),
and import them into the migration dataset with dry runs first. Keep post dates with keepCreatedAt.
Build the redirects from each post's link. Report counts per type and every shortcode you could not map.
```

On a project whose schema is edited live (no repository), the agent sends the converted types with `upsert_type` instead, with `dryRun: true` first. It lists the field types with:

```text
get_schema { "format": "field-types" }
```

An agent's write refuses a field the type does not have (`422 field_not_in_schema`). Deploy the schema before the agent imports content.

## Limits

- **HTML is converted by the script.** The server converts Markdown, not HTML ([Convert HTML to Portable Text](#3-convert-html-to-portable-text)).
- **Location rules** for page templates and user roles have no equivalent ([What is different](#what-is-different)).
- **Page builders** such as Elementor or Divi store layout in post meta. Their pages need a custom extraction, or a manual rebuild of the important ones.
- **Multilingual sites** (WPML, Polylang) store one post per language. Map them to one document per language (`_lang` and `_translationOf`), or merge them into localized fields ([Localization](../localization.md)).
- **`title.rendered` and `excerpt.rendered`** contain HTML entities and `<p>` tags. Clean them in the script.
- **Not migrated:** comments, user accounts and passwords, revision history, plugin settings.
