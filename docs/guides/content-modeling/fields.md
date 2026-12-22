---
updated: 2026-12-22
---

# Content modeling: fields by example

Use each kind of field in a schema: validation, slugs, singletons, choices, references and bylines, arrays, images, links, reused fields, conditions, the editor layout, publishing dates and localized fields, then a complete example.

Where the schema lives, the design principles and the other parts of a model are on [Content modeling](../content-modeling.md). Every option of every field type is in the [schema reference](../../reference/schema.md).

**On this page**

- [Field types by example](#field-types-by-example)
- [Validation](#validation)
- [Slugs](#slugs)
- [Singletons](#singletons)
- [Choices](#choices)
- [References](#references)
- [Authors and bylines](#authors-and-bylines)
- [Arrays of objects](#arrays-of-objects)
- [Images and files](#images-and-files)
- [Featured image](#featured-image)
- [Links, embeds and other values](#links-embeds-and-other-values)
- [Reusing fields](#reusing-fields)
- [Conditional fields](#conditional-fields)
- [Editor layout: tabs, fieldsets and widths](#editor-layout-tabs-fieldsets-and-widths)
- [Groups, previews and orderings](#groups-previews-and-orderings)
- [Publishing dates](#publishing-dates)
- [Localized fields](#localized-fields)
- [A complete example](#a-complete-example)

## Field types by example

The field types are Sanity's:

- `string`, `text`, `number`, `boolean`, `date`, `datetime`, `url`, `email`, `slug`
- `reference`, `array`, `object`, `image`, `file`, `block` and `geopoint`

Separe adds value types that Sanity has no primitive for: `range`, `color`, `country`, `time`, `link`, `embed`, `user`, `message` and `json`. For media and articles there are `video`, `audio`, `gallery`, `code` and `table` ([Images and media](../images-and-media/video-and-audio.md#video), [Article blocks](rich-text.md#article-blocks)).

```ts
export const event = defineType({
  name: 'event',
  type: 'document',
  title: 'Event',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true, max: 90 } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'summary', type: 'text', options: { rows: 3 }, validation: { max: 280 } }),
    defineField({ name: 'startsAt', type: 'datetime', validation: { required: true } }),
    defineField({ name: 'date', type: 'date' }),
    defineField({ name: 'capacity', type: 'number', validation: { min: 1, integer: true } }),
    defineField({ name: 'isOnline', type: 'boolean', initialValue: false }),
    defineField({ name: 'ticketUrl', type: 'url', options: { scheme: ['https'] } }),
    defineField({ name: 'contactEmail', type: 'email' }),
    defineField({ name: 'accentColor', type: 'color' }),
    defineField({ name: 'venue', type: 'geopoint' }),
    defineField({ name: 'cover', type: 'image', options: { hotspot: true },
      fields: [defineField({ name: 'alt', type: 'string', validation: { required: true } })] }),
    defineField({ name: 'slides', type: 'file', options: { accept: 'application/pdf' } }),
    defineField({ name: 'recording', type: 'audio', options: { maxDuration: 3600 } }),
    defineField({ name: 'description', type: 'array', of: [defineArrayMember({ type: 'block' })] }),
    defineField({ name: 'raw', type: 'json', hidden: true }),
  ],
})
```

Tips:

- **Use `datetime` for moments, `date` for calendar days.** Datetimes are stored in UTC. Dates have no time zone.
- **Use `url` with `allowRelative: true`** for links that may point inside the site (`/about`).
- **Give every image an `alt` field.** An empty one inherits the image's alt text from the media library, and a `required` one is met by that inherited text too. The project's alt text policy checks images without either. Set it in **Settings › Media**: optional, warn or required ([Alt text](../images-and-media/images.md#alt-text)).
- **Prefer `json` only for data you render as-is**, such as embed configuration or imported data. It is not validated.

## Validation

Put rules in `validation`, as one object or an array. Arrays let each rule have its own level and message:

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

- **Must be filled**: `{ required: true }`
- **Length, count or range**: `{ min: 10, max: 160 }` (characters, items or value, by type)
- **Exact length**: `{ length: 5 }`
- **Format**: `{ regex: '^[A-Z]{2}\\d{4}$', regexName: 'product code' }`
- **Must not match**: `{ regex: 'lorem ipsum', invert: true, message: 'Replace placeholder text' }`
- **Whole numbers**: `{ integer: true }`
- **Unique across documents**: `{ unique: true }` (slugs are unique by default)
- **Advice, not a blocker**: add `level: 'warning'`

**Custom rules** are GROQ-lite expressions that must be `true`. `@` is the value being validated, and `^` its parent:

```ts
defineType({
  name: 'event',
  type: 'document',
  validation: [{ expr: '!defined(@.endsAt) || @.endsAt > @.startsAt', message: 'The event must end after it starts' }],
  fields: [
    defineField({ name: 'startsAt', type: 'datetime', validation: { required: true } }),
    defineField({ name: 'endsAt', type: 'datetime' }),
  ],
})
```

When validation runs:

- Every write validates and stores the result. **Drafts are saved even when invalid**, so editors and agents can work step by step.
- **Publishing requires zero errors.** Warnings never block.
- `strict: true` (default for MCP write tools) rejects invalid drafts too.
- A strict write by an agent also refuses a field the schema does not have (`422 field_not_in_schema`, with the nearest field name). Other writes keep the value with an `unknown_field` warning. See [Fields the schema does not have](../../reference/validation-codes.md#fields-the-schema-does-not-have).

See [Validation codes](../../reference/validation-codes.md) for every issue code.

## Slugs

A `slug` field holds the part of a document's address after the site's path, such as `my-first-post`. `options.source` names the field it is made from (`title`), and `options.maxLength` caps it (default 96). A slug is unique in the dataset by default.

In the Studio a slug works like WordPress's permalink:

- **A new document** that was never published: the slug follows the source while you type the title, until you publish or set your own. The field says so ("Follows the title until it is published").
- **A stored slug** is locked. **Edit** asks first, because links and previews that use the slug stop working when it changes; for a published document the question says that readers reach it now and suggests a redirect.
- **While you edit** the field has **Generate** (from the source again) and **Cancel** (back to the stored slug, also Escape).
- **A taken slug**: the Studio checks it as you type, with the same check a publish runs, and shows **Use `my-first-post-2`** with a free one.

The server enforces the same rule. Publishing a document whose slug another document of the type uses fails with `422 validation_failed`; its `unique` issue has a free `suggestion` and a hint. A type with routes also refuses a URL another published document has (`409 path_conflict`). See [Validation codes](../../reference/validation-codes.md#details).

The profile slug ([Public profiles](../profiles.md#public-profiles)) and an organization's slug ([Organizations](../organizations.md)) use the same locked field. A taken one answers `409 profile_slug_taken` or `409 slug_taken`, each with `details.suggestion`.

## Singletons

For content that exists once, such as site settings, the home page or a footer, mark the type as a singleton:

```ts
export const siteSettings = defineType({
  name: 'siteSettings',
  type: 'document',
  singleton: true,
  title: 'Site settings',
  icon: 'settings',
  description: 'Global settings: site name, navigation, footer and social links.',
  preview: { select: { title: "'Site settings'" } },
  fields: [
    defineField({ name: 'siteName', type: 'string', validation: { required: true, max: 60 } }),
    defineField({ name: 'logo', type: 'image', options: { accept: 'image/svg+xml,image/png' } }),
    defineField({ name: 'contactEmail', type: 'email' }),
  ],
})
```

- The document id is always the type name: `siteSettings` (draft `drafts.siteSettings`).
- Creating it under another id fails with `422 singleton_id`. Creating it twice fails with `409 document_exists`.
- In the Studio, a singleton is a single navigation entry that opens the editor directly.
- Query it with `*[_type == "siteSettings"][0]` or `*[_id == "siteSettings"][0]`.

## Choices

A closed set of values is a `string` (or `number`) with `options.list`, as in Sanity. Items are plain values, or `{ value, title }`:

```ts
defineField({
  name: 'kind',
  type: 'string',
  options: {
    list: [
      { value: 'talk', title: 'Talk' },
      { value: 'workshop', title: 'Workshop' },
      { value: 'meetup', title: 'Meetup' },
    ],
    layout: 'radio',          // 'dropdown' (the default) or 'radio'
    direction: 'horizontal',  // with 'radio': a compact segmented group
  },
  initialValue: 'talk',
}),
```

Several values from a list (checkboxes) are an array of strings, with the list on the array. Free tags use `layout: 'tags'`:

```ts
defineField({
  name: 'audience',
  type: 'array',
  of: [defineArrayMember({ type: 'string' })],
  options: { list: [{ value: 'beginners', title: 'Beginners' }, { value: 'pros', title: 'Professionals' }] },
}),
defineField({
  name: 'tags',
  type: 'array',
  of: [defineArrayMember({ type: 'string' })],
  options: { layout: 'tags' },
  validation: { unique: true },
}),
```

- Values are stored as plain strings or numbers, so queries stay simple (`kind == "talk"`). Typegen turns the list into a union type (`"talk" | "workshop" | "meetup"`).
- Every write checks the value. An unknown one is a `not_in_list` error, which blocks publishing.
- A write that sends an item's title instead of its value (`"Workshop"`) is stored as the value (`"workshop"`). Agents and imports can use either.
- `boolean` has `options.layout: 'switch' | 'checkbox'` and `onLabel` / `offLabel`.

## References

```ts
defineField({ name: 'author', type: 'reference', to: [{ type: 'author' }], validation: { required: true } }),
defineField({ name: 'related', type: 'array', validation: { max: 3 },
  of: [defineArrayMember({ type: 'reference', to: [{ type: 'post' }, { type: 'page' }] })] }),
defineField({ name: 'mentionedProduct', type: 'reference', to: [{ type: 'product' }], weak: true }),
defineField({ name: 'activeCategory', type: 'reference', to: [{ type: 'category' }],
  options: { filter: 'isActive == true' } }),
```

- In the type builder, both are one entry: **Relation**. Choose the types it points at, and **Several documents** for a list.
- `to` lists the allowed document types. A reference to another type fails with `reference_type`.
- Several references are an `array` of `reference` members. Each document is listed once; `validation: { unique: false }` allows repeats.
- One of several can be the main one, like a post's primary category: `options: { primary: true }` adds `primaryCategory` next to `categories`. See [Primary item](../../reference/schema/field-types.md#primary-item).
- A published document may only strongly reference **published** documents, and a referenced document cannot be unpublished or deleted. Publish related documents together in one request.
- `weak: true` drops that protection. Use it for "nice to have" links whose target may disappear.
- `options.filter` narrows the Studio's picker with a GROQ-lite condition.
- Query with `author->name` or `related[]->{ title }`. Find documents that point at something with `references($id)`.
- `inverse: { name: 'posts' }` shows the relation on the target type too, as a computed field. Nothing is stored there ([Two-way relations](../notion-style-pages/connected-pages.md#two-way-relations)):

  ```ts
  defineField({ name: 'author', type: 'reference', to: [{ type: 'author' }],
    inverse: { name: 'posts', title: 'Posts' } })
  ```

## Authors and bylines

One author per document is a reference:

```ts
defineField({ name: 'author', type: 'reference', to: [{ type: 'author' }], validation: { required: true } })
```

Several authors, or credits for photos and editing, are a byline: people with roles, in the order to show them.

```ts
defineField({ name: 'byline', type: 'byline', to: [{ type: 'author' }], validation: { required: true } })
```

- Roles: `author` (the default), `photos`, `editing` and `contributor`. Add your own with `options.roles: ['interviews']`.
- The first author is the lead author. The Studio shows a row per person with a role, drag to reorder, **Add author** to pick someone.
- Each person appears once per role. A required byline needs at least one author.
- Agents write `["mira-novak", "lena-brandt"]` (two authors) or `[{ "person": "sam-okafor", "role": "photos" }]`.
- In the type builder, pick **Byline: several people with roles** from the palette.

Who wrote a document is read one way everywhere: the type's byline, else its `author` reference. Structured data, feeds, author pages and the Studio's lists all follow it. When a type has several candidates, name the one with `options.byline: 'credits'`.

To see or pick that field in the Studio:

1. Open **Schema › *type* › Settings › Publishing**.
2. **Authors** offers **Automatic** and the type's byline and reference fields.
3. Under it, a line says which field Automatic uses right now, for example *Automatic: Byline (the first byline field)*.
4. A type without a byline field gets **Add a “Byline” field**. It adds one that points at your people type.

A type whose schema lives in code shows the value and names the option to set there: `options.byline`.

Query the people:

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  "authors": byline[role == "author"].person->{ name, "href": separe::url(_id, $lang) },
  "photos": byline[role == "photos"].person->name
}
```

An author's posts, co-authored ones included:

```groq
*[_type == "post" && references($id) && $id in byline[role == "author"].person._ref]
  | order(publishedAt desc)
```

The value shape, the validation codes and a recipe that moves an `author` reference into a byline: [byline](../../reference/schema/field-types.md#byline).

## Arrays of objects

Rows with the same sub-fields, such as an FAQ, a price list or team members, are an array of one named inline object:

```ts
defineField({
  name: 'faq',
  type: 'array',
  title: 'FAQ',
  validation: { max: 12 },
  of: [
    defineArrayMember({
      type: 'object',
      name: 'faqItem',
      fields: [
        defineField({ name: 'question', type: 'string', validation: { required: true } }),
        defineField({ name: 'answer', type: 'text' }),
      ],
    }),
  ],
}),
```

- Each row is stored as `{ "_type": "faqItem", "_key": "…", "question": "…" }`. The member `name` becomes the row's `_type`.
- An array with several named object members lets editors pick a kind per item. That is a [page builder](rich-text.md#page-builder-sections).
- `validation: { min, max }` limits the number of items. Like string lengths, the limits apply to a list that has items. Use `required: true` when the list must not be empty.
- Rows inside rows work the same way (`of` inside a member's fields). Keep nesting shallow: two levels are easy to edit, four are not.

## Images and files

```ts
defineField({ name: 'cover', type: 'image', options: { hotspot: true },
  fields: [defineField({ name: 'alt', type: 'string', validation: { required: true } })] }),
defineField({ name: 'brochure', type: 'file', options: { accept: 'application/pdf', maxSize: 5 * 1048576 } }),
defineField({
  name: 'photos',
  type: 'array',
  options: { layout: 'grid' },
  validation: { max: 20 },
  of: [defineArrayMember({ type: 'image', options: { hotspot: true },
    fields: [defineField({ name: 'alt', type: 'string' }), defineField({ name: 'caption', type: 'string' })] })],
}),
```

- An image or file stores a reference to an asset, plus the extra `fields` you declare (alt text, caption, credit). An empty `alt` inherits the asset's alt text from the media library ([Alt text](../images-and-media/images.md#alt-text)).
- A **gallery** is the `gallery` type ([Article blocks](rich-text.md#article-blocks)), also as a field: `{ name: 'photos', type: 'gallery' }`. Query it like this:

  ```groq
  photos{ display, images[]{ alt, caption, "url": asset->url } }
  ```

- Sanity's shape, an array of images with `options.layout: 'grid'` (as above), gets the same multi-upload grid in the Studio. It suits a plain list of images.
- `options.accept` and `options.maxSize` (bytes) limit uploads. See [Images and media](../images-and-media.md) for transformations and the media library.

## Featured image

Most document types have one image that stands for the document: a post's cover, a page's hero. Mark it with `featuredImage`, like WordPress's featured image.

Add a built-in field:

```ts
defineType({ name: 'page', type: 'document', featuredImage: true, fields: [/* … */] })
```

Or mark an image field you already have:

```ts
defineType({ name: 'post', type: 'document', featuredImage: 'mainImage', fields: [/* … */] })
```

What editors and readers get:

- The editor shows the image at the top of the form, with a wide preview cropped around its focal point. With field groups it shows on **All fields** and on its own group's tab (the default group for the built-in field), not on an **SEO** tab.
- Document lists, reference chips and the ⌘K palette show it as the document's thumbnail.
- The SEO plugin uses it as the share image when the editor sets none in the SEO fields, after a [generated share card](../share-images.md) when the type has one.

Make it required, or rename the field's label, with the object form:

```ts
defineType({
  name: 'page',
  type: 'document',
  featuredImage: { required: true, title: 'Hero image' },
  fields: [/* … */],
})
```

The full rules are in the [schema reference](../../reference/schema/types.md#featured-image).

## Links, embeds and other values

```ts
defineField({ name: 'ticketLink', type: 'link', options: { kinds: ['internal', 'external'], text: 'required' } }),
defineField({ name: 'teaser', type: 'embed', options: { providers: ['youtube', 'vimeo'] } }),
defineField({ name: 'host', type: 'user', options: { roles: ['editor', 'admin'] } }),
defineField({ name: 'intensity', type: 'range', options: { min: 1, max: 5 } }),
defineField({ name: 'doorsOpen', type: 'time', options: { step: 15 } }),
defineField({ name: 'venue', type: 'geopoint', options: { search: true } }),
defineField({ name: 'note', type: 'message', options: { tone: 'info' },
  description: 'Search engines show about **60 characters** of the title.' }),
```

- **`link`** covers internal pages, external URLs, email, phone, files and anchors in one value. Render it with `separe::href(ticketLink, $lang)`. Internal links follow your [URL routing](../urls-and-routing.md), so a renamed page never breaks a link.
- **`embed`** stores the URL plus a preview (title, thumbnail, player HTML). The Studio fetches it through the server's SSRF-guarded resolver. Social posts also store a snapshot (author, text, date). `options: { providers: ['social'] }` allows every network ([Social embeds](../social-embeds.md)).
- **`user`** stores only a member id, so team members never leak to the public site.
- **`range`** is a number with a slider.
- **`time`** is a time of day (`"18:30"`).
- **`message`** is a note for editors that stores nothing.
- **`geopoint`** is the map field: a point by default, or points, a line or an area with `options.geometry`. It is stored as GeoJSON. See [Maps](../maps.md).

### Countries

Use `country` when a value is a country: where a store or venue is, where a product is made, the markets a product is sold in. It stores the ISO 3166-1 alpha-2 code (`"SK"`), not a name, so it works in every language:

```ts
defineField({ name: 'country', type: 'country', options: { priority: ['SK', 'CZ', 'AT'] } }),
defineField({ name: 'shipsTo', type: 'array',
  of: [defineArrayMember({ type: 'country', options: { countries: ['SK', 'CZ', 'AT', 'HU', 'PL'] } })] }),
```

- `options.priority` puts the usual countries at the top of the Studio's picker.
- `options.countries` limits the choice; `options.exclude` removes codes.
- An array of country is a multi-select with chips in the Studio.
- The website shows the name in the page's language with `countryName(code, lang)` from [`separe/countries`](../../reference/sdk/media-and-rich-text.md#countries).

When to use something else:

- A `string` with `options.list` when the choice is not about countries, or a short list with your own labels ("Europe", "Rest of the world").
- A taxonomy (a document type with `taxonomy`) when each country needs its own content: a page, a description, a contact person. Reference it from other documents.

The details: [country](../../reference/schema/media-and-rich-text.md#country).

## Reusing fields

Define a shape once and use it in many types. A **named object type** is used as a field type, and stored as a nested value:

```ts
export const address = defineType({ name: 'address', type: 'object', fields: [
  defineField({ name: 'street', type: 'string' }),
  defineField({ name: 'city', type: 'string' }),
  defineField({ name: 'country', type: 'string' }),
] })

// Stored as billingAddress: { _type: 'address', street, city, country }
defineField({ name: 'billingAddress', type: 'address' })
```

To put the same fields **directly on several types**, not nested, include the object type. The fields become top-level fields of each type (`seoTitle`, not `seo.seoTitle`), after the type's own:

```ts
export const seoFields = defineType({ name: 'seoFields', type: 'object', fields: [
  defineField({ name: 'seoTitle', type: 'string', validation: { max: 60, level: 'warning' } }),
  defineField({ name: 'seoDescription', type: 'text', validation: { max: 160, level: 'warning' } }),
] })

defineType({ name: 'post', type: 'document',
  groups: [{ name: 'seo', title: 'SEO' }],
  include: [{ type: 'seoFields', group: 'seo' }],   // or include: ['seoFields']
  fields: [defineField({ name: 'title', type: 'string' })],
})
```

The stored schema keeps the include, so the group stays one definition: a change to it reaches every type that includes it, in the Studio's builder too. A field name may come from one place only (the type or one group). [`include` in the schema reference](../../reference/schema/types.md#include) has the rules.

In code you can also share a plain fields array and spread it:

```ts
// schema/shared.ts
export const seoFields = [
  defineField({ name: 'seoTitle', type: 'string', group: 'seo', validation: { max: 60, level: 'warning' } }),
  defineField({ name: 'seoDescription', type: 'text', group: 'seo', validation: { max: 160, level: 'warning' } }),
]

// schema/post.ts
defineType({ name: 'post', type: 'document', fields: [
  defineField({ name: 'title', type: 'string' }),
  ...seoFields,
] })
```

The deployed schema then contains plain fields on each type. Nothing references the shared array at runtime.

## Conditional fields

As in Sanity, `hidden` and `readOnly` take `true` or a condition, and so does `required` in `validation`. The field is hidden, read-only or required while the condition holds.

Hide the call to action fields until the editor turns it on:

```ts
defineField({ name: 'hasCta', type: 'boolean' }),
defineField({ name: 'ctaLabel', type: 'string', validation: { required: true },
  hidden: { field: 'hasCta', op: '!=', value: true } }),
```

Require a link only when a label is set:

```ts
defineField({ name: 'ctaLink', type: 'link',
  validation: { required: { field: 'ctaLabel', op: 'notEmpty' } } }),
```

Lock the notes once someone locks them:

```ts
defineField({ name: 'locked', type: 'boolean' }),
defineField({ name: 'notes', type: 'text', readOnly: { field: 'locked', op: '==', value: true } }),
```

Combine rules with `all`, `any` and `not`:

```ts
defineField({ name: 'discount', type: 'range', hidden: { not: { any: [
  { field: 'kind', op: 'in', value: ['sale', 'promo'] },
  { all: [{ field: '/settings.seasonal', op: '==', value: true }, { field: 'price', op: '>', value: 100 }] },
] } } }),
```

What to know:

- While its `hidden` condition holds, the field is hidden in the Studio and **skipped by validation**. A required field that is hidden never blocks publishing. Its value is kept, so showing it again restores it.
- `hidden: true` only hides the field in the Studio. Agents and the API can still write it, and it is still validated.
- Paths are a sibling name, `^.name` for the parent object's field (inside array items and sections), or `/a.b` from the document root.
- Agents see the conditions in the digest (`[hidden if hasCta != true]`, `[*if …]` for required). The Studio evaluates the same rules as the server.
- **Coming from Sanity:** write the callback `({ parent }) => !parent?.hasCta` as the condition `{ field: 'hasCta', op: '!=', value: true }`. The full list of operators is in [Conditional fields](../../reference/schema/fields.md#conditional-fields).

## Editor layout: tabs, fieldsets and widths

```ts
defineType({
  name: 'product',
  type: 'document',
  groups: [{ name: 'main', title: 'Main', default: true }, { name: 'seo', title: 'SEO' }],
  fieldsets: [{ name: 'pricing', title: 'Pricing', collapsible: true, columns: 2 }],
  fields: [
    defineField({ name: 'name', type: 'string', group: 'main', width: '2/3' }),
    defineField({ name: 'sku', type: 'string', group: 'main', width: '1/3', placeholder: 'ABC-123' }),
    defineField({ name: 'price', type: 'number', group: 'main', fieldset: 'pricing', options: { prepend: '€' } }),
    defineField({ name: 'vat', type: 'range', group: 'main', fieldset: 'pricing', initialValue: 20,
      options: { min: 0, max: 25, append: '%' } }),
  ],
})
```

Tabs (`groups`), fieldsets and widths only arrange the editor. They never change stored data, so you can rearrange freely.

### A field on several tabs

Give `group` a list. The field shows on each of those tabs, with one value:

```ts
defineField({ name: 'excerpt', type: 'text', group: ['content', 'seo'] })
```

- An edit on one tab shows on the other at once: it is the same field.
- A validation problem counts on every tab the field is on.
- In the type builder, tick the tabs under **Layout › Tabs** in the field's settings. The field's row says **Also on SEO**. Dragging the row to another tab moves it from the tab it is listed under and keeps its other tabs.
- `include` entries take a list too: `{ type: 'seoFields', group: ['seo', 'content'] }`.

The demo's blog posts have the excerpt on **Content** and **SEO**.

An `object` field takes `options.layout: 'row'` or `'table'` for compact sub-fields.

## Groups, previews and orderings

```ts
defineType({
  name: 'post',
  type: 'document',
  title: 'Blog post',
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  preview: { select: { title: 'title', subtitle: 'author->name', media: 'mainImage' } },
  orderings: [
    { name: 'newest', title: 'Newest', by: [{ field: 'publishedAt', direction: 'desc' }] },
    { name: 'title', title: 'Title A–Z', by: [{ field: 'title', direction: 'asc' }] },
  ],
  fields: [
    defineField({ name: 'title', type: 'string', group: 'content', validation: { required: true } }),
    defineField({ name: 'publishedAt', type: 'datetime', group: 'content' }),
    defineField({ name: 'author', type: 'reference', to: [{ type: 'author' }], group: 'content' }),
    defineField({ name: 'mainImage', type: 'image', group: 'content' }),
    defineField({ name: 'seo', type: 'seo', group: 'seo' }),
  ],
})
```

- **Groups** become tabs in the editor, after an **All fields** tab. A field without a group shows only on **All fields**, as in Sanity. A field with several groups shows on each ([A field on several tabs](#a-field-on-several-tabs)). The editor opens on the group with `default: true`, else on the first group.
- **A private group** (`visibility: 'private'`) makes its fields private: see [Private fields](../access-control/private-content.md#private-fields).
- **Preview** values are GROQ-lite expressions evaluated against the document. They can dereference (`author->name`), pick a locale (`separe::locale(title, 'en')`) or be literals (`"'Site settings'"`). `media` should point at an image field.
- **Orderings** are offered in the document list's sort menu.

## Publishing dates

Articles, news and events need dates that readers see. Editors can back-date them, and a typo fix does not move them. Model them as two fields and name them in `options.dates`. The server then maintains them on publish, like WordPress's post date and modified date:

```ts
defineType({
  name: 'post',
  type: 'document',
  options: { dates: { published: 'publishedAt', updated: 'updatedAt' } },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'publishedAt', type: 'datetime', validation: { required: true },
      description: 'Set on the first publish when empty.' }),
    defineField({ name: 'updatedAt', type: 'datetime',
      description: 'Set on every publish unless it is a minor change.' }),
  ],
})
```

- **Do not use `_createdAt` and `_updatedAt`** for this. They are system timestamps.
- **Recommended:** a `datetime` field called `publishedAt` for the published date, and a `datetime` field called `updatedAt` for the updated date. A `date` field works for day-only content such as events.
- Make `publishedAt` `required`. Drafts may leave it empty, and the publish fills it.
- On publish, an empty `publishedAt` becomes the publish time and is never overwritten.
- `updatedAt` becomes the publish time, unless the editor ticks **Minor change**.
- A future `publishedAt` makes the Studio schedule the publish for that time.
- With [document-level translations](../localization.md#document-level-translation) and `translationSync`, give `updatedAt` `options: { translate: 'ignore' }`, so each language keeps its own "updated on".
- `options.schedule: false` turns single-document scheduling off for a type, for example settings or legal pages that should only ever change immediately.
- Document lists in the Studio filter and sort by these dates.

Details: [Type options](../../reference/schema/types.md#type-options) and [Publishing dates](../drafts-and-publishing.md#publishing-dates).

## Localized fields

Mark a field `localized: true` to store one value per project locale:

```ts
defineField({ name: 'title', type: 'string', localized: true, validation: { required: true } })
```

The stored value:

```json
{ "title": { "en": "Hello world", "de": "Hallo Welt" } }
```

- `required` applies to the default locale. Other missing locales are warnings (`missing_translation`), so you can publish before every translation is done.
- Localize whole rich text fields (`type: 'array', of: [{ type: 'block' }], localized: true`) to give each language its own text.
- Keep language-independent data (dates, prices, references, images) non-localized.
- Query with `separe::locale(title, $lang)`, which falls back to the default locale, or with `coalesce(body[$lang], body.en)`.
- Toggling `localized` later is safe. Existing values are read leniently and normalized on the next write.

Configure locales and fallback chains in **Settings › Languages & URLs**, or with `PATCH /v1/projects/:pid/i18n`.

Field-level localization suits short, structured content: labels, category names, settings. For long content that is written, reviewed and published per language, use **document-level translations** instead. Set `i18n: 'document'` on the type, and each language becomes its own document with `_lang` and `_translationOf`. The demo `post` type works this way. See [Localization](../localization.md) for both models and how to choose.

## A complete example

A small company site: settings, pages built from sections, a blog with authors and categories, and shared object types.

```ts
// schema.ts
import { defineArrayMember, defineField, defineSchema, defineType } from 'separe/schema'

const seo = defineType({ name: 'seo', type: 'object', title: 'SEO', fields: [
  defineField({ name: 'metaTitle', type: 'string', validation: { max: 60, level: 'warning' } }),
  defineField({ name: 'metaDescription', type: 'text', validation: { max: 160, level: 'warning' } }),
  defineField({ name: 'ogImage', type: 'image' }),
  defineField({ name: 'noIndex', type: 'boolean' }),
] })

const cta = defineType({ name: 'cta', type: 'object', title: 'Call to action', fields: [
  defineField({ name: 'label', type: 'string' }),
  defineField({ name: 'href', type: 'url', options: { allowRelative: true } }),
] })

const siteSettings = defineType({ name: 'siteSettings', type: 'document', singleton: true,
  title: 'Site settings', icon: 'settings', fields: [
  defineField({ name: 'siteName', type: 'string', validation: { required: true, max: 60 } }),
  defineField({ name: 'logo', type: 'image' }),
  defineField({ name: 'navigation', type: 'array', of: [defineArrayMember({
    type: 'object', name: 'navItem',
    fields: [
      defineField({ name: 'label', type: 'string', validation: { required: true } }),
      defineField({ name: 'page', type: 'reference', to: [{ type: 'page' }, { type: 'post' }] }),
      defineField({ name: 'externalUrl', type: 'url' }),
    ],
    validation: [{ expr: 'defined(@.page) != defined(@.externalUrl)', message: 'Set either page or externalUrl' }],
  })] }),
  defineField({ name: 'social', type: 'array', of: [defineArrayMember({ type: 'object', name: 'socialLink', fields: [
    defineField({ name: 'network', type: 'string', validation: { required: true },
      options: { list: ['instagram', 'linkedin', 'x', 'youtube', 'github'] } }),
    defineField({ name: 'url', type: 'url', validation: { required: true } }),
  ] })] }),
] })

const author = defineType({ name: 'author', type: 'document', title: 'Author', icon: 'user',
  preview: { select: { title: 'name', subtitle: 'role', media: 'avatar' } },
  fields: [
    defineField({ name: 'name', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'name' } }),
    defineField({ name: 'role', type: 'string' }),
    defineField({ name: 'avatar', type: 'image', options: { hotspot: true } }),
    defineField({ name: 'bio', type: 'text', options: { rows: 3 } }),
  ] })

const category = defineType({ name: 'category', type: 'document', title: 'Category', icon: 'tag', fields: [
  defineField({ name: 'title', type: 'string', validation: { required: true } }),
  defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
  defineField({ name: 'color', type: 'color' }),
] })

const post = defineType({ name: 'post', type: 'document', title: 'Blog post', icon: 'edit',
  description: 'A news or blog article. Friendly, concise tone; 400-1200 words.',
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  preview: { select: { title: 'title', subtitle: 'author->name', media: 'mainImage' } },
  orderings: [{ name: 'newest', title: 'Newest', by: [{ field: 'publishedAt', direction: 'desc' }] }],
  fields: [
    defineField({ name: 'title', type: 'string', group: 'content',
      validation: [
        { required: true, max: 120 },
        { max: 70, level: 'warning', message: 'Long titles get truncated in search results' },
      ] }),
    defineField({ name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'publishedAt', type: 'datetime', group: 'content', validation: { required: true } }),
    defineField({ name: 'author', type: 'reference', group: 'content', to: [{ type: 'author' }], validation: { required: true } }),
    defineField({ name: 'categories', type: 'array', group: 'content', validation: { max: 3 }, options: { primary: true },
      of: [defineArrayMember({ type: 'reference', to: [{ type: 'category' }] })] }),
    defineField({ name: 'mainImage', type: 'image', group: 'content', options: { hotspot: true },
      fields: [defineField({ name: 'alt', type: 'string',
        validation: { required: true, message: 'Alt text is required for accessibility' } })] }),
    defineField({ name: 'excerpt', type: 'text', group: 'content', options: { rows: 3 }, validation: { max: 300 } }),
    defineField({ name: 'body', type: 'array', group: 'content', of: [
      defineArrayMember({ type: 'block' }),
      defineArrayMember({ type: 'image', name: 'inlineImage', fields: [
        defineField({ name: 'alt', type: 'string' }),
        defineField({ name: 'caption', type: 'string' }),
      ] }),
    ] }),
    defineField({ name: 'seo', type: 'seo', group: 'seo' }),
  ] })

const page = defineType({ name: 'page', type: 'document', title: 'Page', icon: 'file',
  preview: { select: { title: 'title', subtitle: 'slug.current' } },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'sections', type: 'array', of: [
      defineArrayMember({ type: 'object', name: 'hero', title: 'Hero', fields: [
        defineField({ name: 'heading', type: 'string', validation: { required: true } }),
        defineField({ name: 'subheading', type: 'text' }),
        defineField({ name: 'image', type: 'image', options: { hotspot: true } }),
        defineField({ name: 'cta', type: 'cta' }),
      ] }),
      defineArrayMember({ type: 'object', name: 'textSection', title: 'Text', fields: [
        defineField({ name: 'content', type: 'array', of: [defineArrayMember({ type: 'block' })] }),
      ] }),
    ] }),
    defineField({ name: 'seo', type: 'seo' }),
  ] })

export default defineSchema([siteSettings, author, category, post, page, cta, seo])
```

Import it in `separe.config.ts` as `schema` and deploy it. The demo project's model is the same idea at full size: `examples/next-site/separe.schema.ts` in the Separe repository.
