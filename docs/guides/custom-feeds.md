---
updated: 2026-12-08
---

# Custom feeds

A custom feed exports one document type in a format you define: XML, JSON or CSV. You name every element, key or column and map it to a field of the type. Use it for partner and syndication feeds, data exports, product catalogues and spreadsheets.

Custom feeds belong to the [Feeds](feeds.md) module. Turn the module on first.

**On this page**

- [Quick start](#quick-start)
- [Define a feed](#define-a-feed)
- [Field paths](#field-paths)
- [Names: elements, keys and columns](#names-elements-keys-and-columns)
- [The formats](#the-formats)
- [Which items a feed has](#which-items-a-feed-has)
- [URLs](#urls)
- [In the schema](#in-the-schema)
- [Per site](#per-site)
- [Preview before you save](#preview-before-you-save)
- [Agents](#agents)
- [Caching and WebSub](#caching-and-websub)
- [Settings reference](#settings-reference)
- [Errors](#errors)

## Quick start

1. Open **Settings › Feeds › Custom feeds** and select **New custom feed**.
2. Give it a name, for example `products`. The name is the file name: `/feeds/products.csv`.
3. Pick the type and the formats.
4. Add a field per element or column. Pick the path from the list, for example `price.amount`. The preview shows the first items as you go.
5. Select **Create feed**. The list shows its URLs with copy buttons.

Separe serves the feed on its own route too:

```bash
curl -s "https://cms.example.com/p/PROJECT/v1/feeds/production/custom/products.csv?site=main"
```

## Define a feed

A feed has a name, a type and a list of fields. Each field has a `name` and a `path`:

```json
{
  "custom": {
    "products": {
      "type": "product",
      "title": "Product catalogue",
      "formats": ["xml", "csv"],
      "xml": { "root": "products", "item": "product" },
      "fields": [
        { "name": "@id", "path": "_id" },
        { "name": "title", "path": "title" },
        { "name": "price", "path": "price.amount" },
        { "name": "currency", "path": "price.currency" },
        { "name": "category", "path": "category" },
        { "name": "images/image", "path": "gallery[]" },
        { "name": "link", "path": "_url" },
        { "name": "brand", "value": "Acme" }
      ]
    }
  }
}
```

A field takes either a `path` or a fixed `value` (text that every item repeats).

**`html: true`** gives a Portable Text field as sanitized HTML. Without it, Portable Text is plain text.

## Field paths

A path names a field of the type. Separe checks it against the schema when you save, and says which fields exist when one does not.

- **`title`**: a field. A localized field gives its value in the feed's language.
- **`price.amount`**: a field of an object. It also reads an image's own fields (`mainImage.alt`), a geopoint's `lat` and `lng`, and `slug.current`.
- **`gallery[]`**: every member of a list. `[]` is required on a list.
- **`gallery[].caption`**: a field of every member.
- **`author`**: a reference gives the referenced document's title (or name).
- **`author->name`**: a field of the referenced document.
- **`categories[]->slug.current`**: a field of every referenced document.

What a value becomes:

- An image or a file gives its absolute public URL.
- Portable Text gives its plain text, or HTML with `html: true`.
- A slug gives its text.
- Any other object gives its JSON (in JSON: the object itself).

Built-ins of the item:

- **`_id`**: the document id.
- **`_type`**: the document type.
- **`_url`**: the document's website URL, absolute. Empty when the type has no permalink.
- **`_published`**: the published date (RFC 3339): the type's published date field, else when the document was created.
- **`_updated`**: the last change (RFC 3339).
- **`_lang`**: the language of the feed.
- **`_createdAt`**, **`_updatedAt`**: when the document was created and last saved.
- **`_authors`**: the authors' names, lead author first: the [byline](content-modeling/fields.md#authors-and-bylines)'s people with the role `author`, else the author field. Several values, like `[]` (a JSON array, `|` in a CSV cell).

After `->`, the referenced document's `_id`, `_type`, `_url`, `_createdAt` and `_updatedAt` work too: `author->_url`.

Paths never reach private content. A path into a private type is refused, and a private document behind a reference leaves the value empty.

## Names: elements, keys and columns

The `name` of a field is the element in XML, the key in JSON and the column header in CSV.

- **`a/b`** nests: `<a><b>…</b></a>` in XML, `{ "a": { "b": … } }` in JSON.
- **`@x`** is an XML attribute of the item element. **`a/@x`** is an attribute of `<a>`. In JSON it is the key `x`.
- **A prefix** such as `g:price` needs its namespace in `xml.namespaces`.

Each name is used once. To repeat an element, use a list path: `images/image` with `gallery[]` gives one `<image>` per picture inside one `<images>`.

Names are checked for every format the feed serves:

- XML names start with a letter or `_`. Spaces are not allowed.
- In XML, an element holds a value or child elements, not both. Attributes go with either: `price` and `price/@currency` give `<price currency="EUR">10</price>`.
- In JSON, a key is a value or an object, not both. `price` and `price/@currency` give the same key twice, so leave JSON out of that feed, or name them `price/amount` and `price/currency`.
- CSV headers may have spaces: `Product name`.

## The formats

**XML** (`application/xml`):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<products>
  <product id="p1">
    <title>Hammer</title>
    <price>12.5</price>
  </product>
</products>
```

- `xml.root` and `xml.item` name the root and item elements (default `items` and `item`).
- `xml.namespaces` declares prefixes: `{ "g": "http://base.google.com/ns/1.0" }`. The key `""` sets the default namespace.
- `xml.attributes` adds attributes to the root element: `{ "version": "2.0" }`.
- An empty value leaves its element out.
- Text is escaped (no CDATA). Characters XML 1.0 does not allow are removed.

**JSON** (`application/json`): an array of objects with the same names. A list path gives an array, and an empty value is `null`.

```json
[
  {
    "id": "p1",
    "title": "Hammer",
    "price": 12.5,
    "images": { "image": ["https://…/a.jpg"] }
  }
]
```

**CSV** (`text/csv`): RFC 4180 in UTF-8, with a header row and CRLF line ends.

- `csv.delimiter` is `,` (default), `;` or a tab (`"\t"`).
- A list path gives one cell, its values joined by `csv.listSeparator` (default `|`).
- `csv.bom: true` starts the file with a byte order mark, which some spreadsheet apps need to read UTF-8.
- A cell with the delimiter, a quote or a line break is quoted, and its quotes are doubled.

**Formula injection.** A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading apostrophe (`'=SUM(A1)`). Spreadsheet apps then show it as text instead of running it as a formula. Numbers are written as they are, so `-3` stays a number.

## Which items a feed has

- The published documents of the type, newest published first.
- Up to `limit` items: 1 to 10,000, default 1,000.
- Private documents never appear.
- A type with a document per language: the documents of the feed's language.
- A type that belongs to sites: the documents of the feed's site.

## URLs

Each site and language has its own copy of every custom feed.

On the website, a feed lives at `/feeds/<name>.<ext>` under the language's prefix or domain:

- `/feeds/products.xml`
- `/de/feeds/products.csv` (strategy `prefix-except-default`)

On Separe:

```text
/p/PROJECT/v1/feeds/<dataset>/custom/<name>.<xml|json|csv>?site=<site>&lang=<language>
```

**Serve them on the website** like the other feeds ([Serve the feeds on your website](feeds.md#serve-the-feeds-on-your-website)). Separe's route `…/feeds/<dataset>/at/<website path>` finds custom feeds too. Add a rewrite for `/feeds/`:

```json
{
  "rewrites": [
    {
      "source": "/feeds/:file",
      "destination": "https://cms.example.com/p/PROJECT/v1/feeds/production/at/feeds/:file?site=main"
    }
  ]
}
```

In Next.js, rewrite `/feeds/:name.:ext(xml|json|csv)` to the same route handler as the other feeds ([Next.js: Feeds](frameworks/nextjs.md#feeds)).

**Settings › Feeds › Where feeds are served** applies here too: with **Separe**, the self links (the `Link` header and the WebSub topics) point at Separe's route.

## In the schema

`options.customFeeds` on a document type defines feeds in code:

```ts
defineType({
  name: 'product', type: 'document',
  options: {
    customFeeds: [{
      name: 'products',
      formats: ['xml', 'csv'],
      xml: { root: 'products', item: 'product' },
      fields: [
        { name: '@id', path: '_id' },
        { name: 'title', path: 'title' },
        { name: 'price', path: 'price.amount' },
      ],
    }],
  },
  fields: [/* … */],
})
```

- A feed of the schema is on until the settings switch it off. Add `enabled: false` to define it switched off.
- Its `fields`, `xml` and `csv` are the schema's alone. **Settings › Feeds** shows them read-only, marked **Set in code**.
- The settings can change its `enabled`, `title`, `description`, `limit` and `formats`.
- Names are unique in the project. Meta-validation checks every path and name when you deploy the schema.

Two things no setting changes:

- `options.feed: false` on the type locks every feed of the type, the custom ones too (`409 feed_locked`).
- Private types never have a feed: the schema refuses `options.customFeeds` on them, and the API and MCP answer `409 feed_private_type`.

## Per site

Each site has the project's custom feeds. Switch one off for a site, or give it another title or limit there:

```json
{ "sites": [{ "site": "blog", "custom": { "products": { "enabled": false } } }] }
```

In the Studio, the feed's dialog has a switch per site when the project has several. A site whose feeds are off (`sites[].enabled: false`) has no custom feeds either.

## Preview before you save

A `PATCH` of the feed settings with `dryRun: true` saves nothing:

```bash
curl -s -X PATCH "https://cms.example.com/v1/projects/PROJECT/feeds" \
  -H "Authorization: Bearer $SEPARE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "dryRun": true,
    "custom": {
      "products": {
        "type": "product",
        "fields": [{ "name": "title", "path": "title" }]
      }
    }
  }'
```

The answer has `customPreview`, one entry for each custom feed in the change:

```text
customPreview: [{
  name, site, lang, enabled, total, shown,
  items: [<the first 5 items as JSON>],
  bodies: { xml, json, csv },
  problems
}]
```

The Studio's live preview is the same dry run.

## Agents

Agents use the settings tools, section `feeds`, key `custom`:

```json
{
  "name": "update_settings",
  "arguments": {
    "section": "feeds",
    "value": {
      "custom": {
        "products": {
          "type": "product",
          "formats": ["csv"],
          "fields": [
            { "name": "sku", "path": "sku" },
            { "name": "price", "path": "price.amount" }
          ]
        }
      }
    },
    "dryRun": true
  }
}
```

- Dry-run first: the answer has `customPreview`.
- An unknown path is `400 invalid_feed_settings`. `details.field` names the field and the hint lists the type's paths.
- Reading (`get_settings { section: "feeds" }`) returns `customFeeds`: every feed with its state, its problems and its URLs per site and language, and every type with the paths it offers.

## Caching and WebSub

Custom feeds work like the other feeds ([Caching](feeds.md#caching)):

- Each format of a feed is built once per change and kept in memory, apart from the other feeds. A publish, a schema change or a settings change builds it again.
- Responses carry `ETag`, `Last-Modified` (the newest item's change), `Cache-Control` and `Cache-Tag` with the type's tag, and answer `304`.
- With a WebSub hub, a publish of a document of the type pings each custom feed of the type.

A 10,000-document dataset builds a 5,500-item feed in 40 to 60 ms per format, and serves it from memory at about 1,900 requests a second ([Benchmarks](../reference/benchmarks.md#custom-feeds)).

## Settings reference

`settings.feeds.custom` of the project, one entry per feed name. `null` removes a feed.

- **`type`**: the document type (required for a feed of the settings).
- **`fields`**: `[{ name, path | value, html? }]`, 1 to 100.
- **`formats`**: `["xml", "json", "csv"]` (default all three).
- **`title`**, **`description`**: shown in the Studio and the listing (default: the name).
- **`limit`**: items, 1 to 10,000 (default 1,000).
- **`enabled`**: `false` switches the feed off.
- **`xml`**: `{ root, item, namespaces, attributes }`.
- **`csv`**: `{ delimiter, listSeparator, bom }`.

`settings.feeds.sites[].custom`: `{ "<name>": { enabled, title, description, limit } }` per site.

A name is lowercase letters, digits and hyphens, up to 64 characters. A project has at most 50 custom feeds.

## Errors

- **`400 invalid_feed_settings`**: a setting has the wrong shape, a path or a name does not fit the schema or the format, or a change touches what the schema sets. `details.field` names it.
- **`409 feed_locked`**: the schema has `options.feed: false` on the type.
- **`409 feed_private_type`**: the type is private.
- **`404 feed_not_found`**: no custom feed of that name on the site or in that language, or the format is not one of its formats.
- **`404 module_disabled`**: the Feeds module is off.
