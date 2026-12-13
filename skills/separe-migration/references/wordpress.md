# From WordPress

Two parts: the **schema** comes from the ACF field groups with a converter in the server CLI (`separe-server`, package `@separecms/server`); the **content** is read from the WP REST API (or WP-CLI, or the WordPress database) by a script that writes it with the Separe API, CLI or MCP. The script also turns the HTML into Portable Text (or Markdown).

Guide: [Migrating from WordPress](../../../docs/guides/migrating/wordpress.md).

## Concepts

| WordPress / ACF | Separe |
|---|---|
| Post type with a field group | document type |
| Options page | singleton (`singleton: true`, id = type name) |
| Category, tag, custom taxonomy | document type with `taxonomy`, picked with a `reference` |
| Repeater | `array` of one named object |
| Flexible Content | `array` of named objects (a page builder) |
| ACF block (`acf/hero`) | a named object type, used as a section or inside rich text |
| Tab, Accordion, wrapper width | `groups` + `group`, `fieldsets` + `fieldset`, `width` |
| Conditional logic | `hidden` with the opposite condition (the converter flips it); `readOnly` and `validation.required` also take a condition |
| Post content (HTML, Gutenberg blocks) | Portable Text (`array` of `block` plus custom members) |
| Media library | assets |
| Users as authors | `person` documents (editors are invited separately) |
| Permalinks | slugs plus URL routing; old URLs become redirects |

## 1. Schema from ACF

Export the field groups (**ACF › Tools › Export Field Groups › Export As JSON**, or the theme's `acf-json/` folder) and convert them. No running server is needed, but the converter is part of the server package, so run the server CLI:

```bash
npx -p @separecms/server separe-server migration import-acf acf-export.json --out schema/acf.ts
```

- The output is `defineType` code, one export per type. The report lists every conversion and everything under "Not imported / needs attention" (custom choice values, image dimension limits, location rules, seamless clones). Read it with the user; nothing is dropped silently.
- `--out schema.json` writes the JSON wire format instead; `--json` prints the schema and the report as JSON.
- Field names are kept as in ACF (so values copy one to one); post type, options page and taxonomy slugs become camelCase type names (event_topic becomes `eventTopic`); the report lists each rename. Rename fields to camelCase now if the user wants, before content exists, and map the names in the content script.
- Review the model with the client skill `separe-content-modeling`: WordPress models are often page-shaped (a hero title field on every page type). Location rules for templates or roles have no direct equivalent: use `conditions` or a separate type.
- Import the generated types in `separe.config.ts`, then `npx separe schema diff` and `npx separe schema deploy`.

The full ACF field mapping (every field type, options and limits) is in [Field type mapping](../../../docs/guides/migrating/wordpress.md#field-type-mapping).

## 2. Extract the content

The WP REST API gives JSON with ACF values when the site exposes them (ACF's "Show in REST API" setting, or a plugin):

```bash
# pages of 100; X-WP-TotalPages says how many
curl -s "https://old.example.com/wp-json/wp/v2/posts?per_page=100&page=1&_embed&status=publish" > migration/raw/posts-1.json
curl -s "https://old.example.com/wp-json/wp/v2/categories?per_page=100" > migration/raw/categories.json
curl -s "https://old.example.com/wp-json/wp/v2/media?per_page=100&page=1" > migration/raw/media-1.json
```

Drafts and private posts need an authenticated request (an application password). With shell access, `wp post list --format=json` works too, or a copy of the WordPress database (the posts, post meta, terms and term relationships tables); the script then reads that instead. Keep everything in `migration/raw/`.

## 3. Transform

| Source | Separe value |
|---|---|
| `id` | `_id: 'post-' + id` (pages `page-…`) |
| `title.rendered` | `title` (decode HTML entities) |
| `slug` | `slug`; decode a percent-encoded slug (`decodeURIComponent`): slugs take letters of any script |
| date_gmt | `publishedAt` (append `Z`; a time without a zone is read in the server's time zone, so never send the local `date` without a zone; the write warns with `datetime_without_zone` if you do) |
| modified_gmt | `updatedAt` (append `Z`) |
| the post's creation time (date_gmt) | `_createdAt`, sent with `mutate` `keepCreatedAt: true` (admin tokens only; others are ignored) |
| `status: draft` | `_id: 'drafts.post-' + id` |
| `author` | `author: 'person-' + author` |
| `categories`, `tags` | term slugs or codes: `["news", "guides"]` |
| The primary category of Yoast or Rank Math (post meta) | `primaryCategory` (the array has `options: { primary: true }`; leave it out and the first category is primary) |
| featured_media | the uploaded asset id |
| `acf.*` | the matching fields; ACF's loose values mostly work as they are (`"1"` for true/false, URL strings for links, `"lat, lng"` for maps, a list item's title instead of its value) |
| `content.rendered` | Portable Text (below) |
| `link` | `legacyUrl` (for redirects) |

### HTML to Portable Text

The server converts Markdown, not HTML. Two options:

1. **HTML to Markdown, then send Markdown.** A library such as `turndown` in the migration script (a dev dependency of the script, not of the site). Good for text-heavy posts. The server then converts headings, quotes, lists, bold, italic, inline code, strike-through and links, and fenced code and pipe tables where the field has `code` and `table` members. Anything else (images, HTML, shortcodes) stays text and comes back as a `markdown_flattened` warning per block: handle those as below.
2. **HTML straight to blocks** with a Portable Text deserializer such as `@portabletext/block-tools` (needs a DOM, for example JSDOM) and your own rules for images, embeds and shortcodes.

Either way, handle explicitly. The body field lists the built-in blocks in its `of`: `[{ type: 'block' }, { type: 'image', name: 'inlineImage' }, { type: 'code' }, { type: 'table' }, { type: 'gallery' }, { type: 'embed' }]` ([Schema reference: article blocks](../../../docs/reference/schema/media-and-rich-text.md#gallery-code-and-table)). Declare a custom object only for what has no built-in block.

| In the HTML | Write |
|---|---|
| `<img>` / `wp-block-image` | upload the file, then an image member (`{ _type: 'inlineImage', asset: 'image-…', alt }`; the member name comes from your schema) |
| `<iframe>`, oEmbed URLs (YouTube, Vimeo) | an `embed` member or field with the URL (normalized to `{ url, provider }`) |
| `<pre><code>` | the built-in `code` block: `{ _type: 'code', language, code }` (or fenced code in Markdown, when the field has a `code` member) |
| `<table>` | the built-in `table` block: `{ _type: 'table', rows: [{ _type: 'tableRow', cells: ['…'] }], headerRow? }` |
| `[gallery]`, `wp-block-gallery` | the built-in `gallery` block: `{ _type: 'gallery', images: [image…], display? }` (upload the images first; `display` is `grid` or `carousel`) |
| Other shortcodes (`[contact-form-7]`) | a custom member, or report them |
| Gutenberg comments (`<!-- wp:… -->`) | strip; use them as hints for which block type follows |
| Inline styles, classes, `<span>` wrappers | drop |

Rewrite internal links (`https://old.example.com/2024/05/slug/`) to the new URLs, or to `link` values that reference the target document.

## 4. Import

Dates: give the post type `options: { dates: { published: 'publishedAt', updated: 'updatedAt' } }` ([Type options](../../../docs/reference/schema/types.md#type-options)) so later publishes keep the post date and move the updated date like WordPress. Import published posts with `mutate` (`createOrReplace` of the published id, `keepCreatedAt: true`): a direct write keeps the `publishedAt` and `updatedAt` you send, a `publish` action would set `updatedAt` to the import time. Guide: [Dates](../../../docs/guides/migrating/wordpress.md#dates).

1. Taxonomy terms first. Per taxonomy, a CSV (`code;slug;title;parent`) through the import route (`content:write`; the Studio's tree manager does the same):

   ```bash
   curl -X POST "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/taxonomies/production/category/import?dryRun=true&publish=true" \
     -H "Authorization: Bearer $SEPARE_MIGRATION_TOKEN" -H 'Content-Type: text/csv' --data-binary @migration/out/categories.csv
   ```

   New terms get ids `<taxonomy>-<code or slug>`; posts then reference them by slug or code. A real run with a bad row writes nothing and answers `422 terms_import_failed` (the report is in `error.details`); send `skipErrors=true` to import the other rows. A frozen dataset answers `409 dataset_frozen` ([Import and export](../../../docs/guides/taxonomies.md#import-and-export-csv--json)).
2. Authors (`person`), then media (uploads; keep the URL-to-asset-id map), then posts and pages in batched transactions ([import-scripts](import-scripts.md)).
3. Options pages: one `createOrReplace` of the singleton (`_id` = type name).

## 5. Redirects

Old permalinks (`/2024/05/hello-world/`, `/?p=123`, `/category/news/`) become redirects to the new URLs. Build a CSV from `legacyUrl` and the new paths and import it ([verification-and-cutover](verification-and-cutover.md#redirects)).

- A `from` with a query (`/?p=123`, `/?page_id=7`) matches only requests with those parameters; it never redirects `/`. One row per id the old site was linked by.
- Then resolve every legacy URL ([verification-and-cutover](verification-and-cutover.md#every-old-url)).

## Traps

- `title.rendered` and `excerpt.rendered` contain HTML entities and `<p>` tags.
- Multilingual sites (WPML, Polylang) store one post per language: map them to document-level i18n with `_lang` and `_translationOf`, or merge them into localized fields; decide with the user.
- Page builders (Elementor, Divi) store layout in post meta; their content needs a custom extraction or a manual rebuild of the important pages.
- ACF relationship fields return post ids: map them to the target's Separe id (`post-<id>`).
