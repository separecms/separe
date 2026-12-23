---
updated: 2026-12-23
---

# Content modeling: rich text and page builders

Model rich text with Portable Text (mentions, custom blocks and article blocks), Notion-style pages and page builder sections.

In the Studio: [Write an article with images, video and blocks](../../manual/write-an-article.md).

Where the schema lives, the design principles and the other parts of a model are on [Content modeling](../content-modeling.md). Every option of every field type is in the [schema reference](../../reference/schema.md).

**On this page**

- [Rich text with Portable Text](#rich-text-with-portable-text)
- [Notion-style pages](#notion-style-pages)
- [Page builder sections](#page-builder-sections)

## Rich text with Portable Text

Rich text is an array with a `block` member, optionally mixed with images and custom objects:

```ts
defineField({
  name: 'body',
  type: 'array',
  of: [
    defineArrayMember({ type: 'block', options: { styles: ['normal', 'h2', 'h3', 'blockquote'], lists: ['bullet', 'number'] } }),
    defineArrayMember({ type: 'image', name: 'inlineImage', fields: [
      defineField({ name: 'alt', type: 'string', validation: { required: true } }),
      defineField({ name: 'caption', type: 'string' }),
    ] }),
    defineArrayMember({ type: 'object', name: 'callout', title: 'Callout', fields: [
      defineField({ name: 'tone', type: 'string', options: { list: ['info', 'warning', 'success'] }, validation: { required: true } }),
      defineField({ name: 'text', type: 'text', validation: { required: true } }),
    ] }),
  ],
}),
```

- The stored value is standard [Portable Text](https://portabletext.org), so `@portabletext/react`, `@portabletext/svelte` or `toHTML` from the SDK render it.
- Custom members (`callout`) are rendered by your own components.
- Writers may send **Markdown** instead of blocks, and the server converts it. This is how agents write long text.
- In the Studio, long texts are easiest to write in [writing mode](../studio/editor.md#writing-mode). It shows the field full screen with an outline, a slash menu for the field's styles and block types, Markdown shortcuts and a preview. The `styles`, `lists` and members you allow here are what it offers.
- `pt::text(body)` in queries returns the plain text, for excerpts and search.

### Mentions and links to documents

Let the text mention other documents and link to them. A mention shows the document's current title. A link to a document never breaks when its slug changes.

```ts
defineArrayMember({
  type: 'block',
  of: [defineArrayMember({ type: 'mention', to: [{ type: 'post' }, { type: 'author' }] })],
  options: { links: { internal: { to: [{ type: 'post' }, { type: 'page' }] } } },
})
```

- `of` on the `block` member lists what the text can mention. `options.links.internal` lists what a link can point to.
- Both store the document id as a weak reference. No title and no URL is stored.
- Agents write them in Markdown: `@[Title](doc:<id>)` and `[text](doc:<id>)`.
- The website reads the title and the URL in its query ([Frontend integration](../frontend-integration.md#mentions-and-links-to-documents)).
- The target lists the document under its backlinks ([Backlinks](../notion-style-pages/connected-pages.md#backlinks)).
- On a Notion-style type, `editor: { mentions: true }` sets both for the body.

The rules are in the [schema reference](../../reference/schema/media-and-rich-text.md#mentions-and-internal-links).

### Custom blocks

A custom block, such as a product card, takes three parts, as in Sanity: a **schema type** listed in the field's `of`, an optional **Studio preview**, and a **component on the website**.

1. **Schema.** An object type, here a named one so several rich-text fields can use it:

   ```ts
   defineType({ name: 'youtube', type: 'object', title: 'YouTube video', fields: [
     defineField({ name: 'url', type: 'url', title: 'Video URL', validation: { required: true } }),
     defineField({ name: 'title', type: 'string' }),
   ], preview: { select: { title: 'title', subtitle: 'url' } } }),

   defineField({ name: 'body', type: 'array', of: [
     defineArrayMember({ type: 'block' }),
     defineArrayMember({ type: 'youtube' }),
   ], options: { insertMenu: { groups: [{ name: 'media', title: 'Media', of: ['youtube'] }] } } }),
   ```

   `options.insertMenu` arranges the editor's **+ Insert** menu: group tabs, a filter box and a list or grid view ([schema reference](../../reference/schema/field-types.md#array)). A plugin can contribute the type itself through [`schemaTypes`](../../reference/plugin-api/options-and-hooks.md#schema-types).

2. **Studio preview.** Without any code, the editor shows a block as what it is:

   - an image (or an object with an image field) with its caption and alt text;
   - the built-in [article blocks](#article-blocks) with their content: gallery thumbnails, code, a table, an embed card;
   - an object with a `code` field as a snippet;
   - an object with a `tone` field as a coloured callout;
   - anything else as a card with the type's `preview.select` title, subtitle and media.

   For a custom look, a Studio plugin registers a preview component with [`portableTextBlocks`](../../reference/plugin-api/studio.md#portable-text-blocks).

3. **Website.** The stored block looks like this:

   ```json
   { "_type": "youtube", "_key": "…", "url": "…", "title": "…" }
   ```

   Map the type to a component in your renderer's `components.types`. See [Rendering custom blocks](../frontend-integration.md#rendering-custom-blocks).

**Editing a block.** Click a block (or Tab to it) for its toolbar.

- **Edit** opens its fields in a side panel, and changes apply as you type.
- The **⋯** menu moves it up or down and removes it.
- You can also drag it.

**Inline objects**, such as a footnote or a mention, are members of the `block` member's own `of`. The editor shows them as chips in the text. Click one to edit it.

```ts
{ type: 'block', of: [{ type: 'object', name: 'footnote', fields: [...] }] }
```

**The insert menus.** The **+ Insert** menu and the slash menu list every block with an icon and a one-line description, under these headings:

- **Media**: images, galleries, embeds, files.
- **Structure**: code, tables, dividers, FAQs.
- **Callouts**: objects with a `tone` field, notes, quotes, buttons.
- **Blocks**: the rest.

How the menus are filled:

- A member's `description` (or its type's) is the line shown. Without one, built-in types describe themselves and objects list their first fields.
- A member's `preview.category` puts it under that heading instead.
- `options.insertMenu.groups` turn headings into tabs.
- Typing filters by title, type name, description and a few keywords. `photos` finds the gallery, `spreadsheet` the table.

### Article blocks

Long-form articles need more than text and images. Separe has built-in types for that. List them in the field's `of` like any member ([schema reference](../../reference/schema/media-and-rich-text.md#gallery-code-and-table)):

- **`gallery`**
  - Holds images (alt, caption, hotspot, crop) and a display, `grid` or `carousel`.
  - `options.hotspot: true` gives each image **Focal point and crop**, like an image field ([Focal points in a gallery](../images-and-media/images.md#focal-points-in-a-gallery)).
  - In the editor: thumbnails with the count. The panel uploads several images at once, picks from the media library and sorts by drag. **Drop image files on the text** to create a gallery, or on a gallery to add to it.
- **`code`**
  - Holds `code`, `language`, `filename` and `highlightedLines` (@sanity/code-input's shape).
  - In the editor: the snippet with syntax highlighting, its highlighted lines tinted (also in the writing-mode preview). The panel is the code editor.
  - It is also a field type of its own ([The code field](../../reference/schema/media-and-rich-text.md#the-code-field)).
- **`table`**
  - Holds rows of text cells, a caption and a header-row flag (@sanity/table's shape).
  - In the editor: the table itself. The panel is a grid with keyboard navigation and spreadsheet paste.
- **`embed`**
  - Holds a URL with the provider's title and thumbnail.
  - In the editor: a card. **Paste a link on an empty line** to turn it into an embed. Undo turns it back into the link.
- **`video`**
  - Holds the [video field](../images-and-media/video-and-audio.md#video)'s value: an upload or, with `options.external`, a link; a poster, captions and alt text.
  - In the editor: the poster with the source and duration. The panel is the video input (upload, link, poster frame, tracks).
- **`audio`** and **`file`**
  - Hold the [audio field](../images-and-media/video-and-audio.md#audio)'s value and a file reference.
  - In the editor: a player, and a file's name, kind and size with a download link.
  - Image, gallery, video, audio and file blocks start with the [media chooser](../images-and-media/images.md#the-media-chooser-in-rich-text): upload, the library or a link.
- **Notion's basic blocks**: `callout`, `divider`, `toggle` and `tableOfContents`, plus to-do items as a list kind of `block` ([Notion's basic blocks](../notion-style-pages/studio.md#notions-basic-blocks)).
- **Layout blocks**: `columns`, `equation`, `button` and `breadcrumb`, plus toggle headings (a heading with `toggle: true`) ([Layout blocks](../notion-style-pages/studio.md#layout-blocks)).
  - A schema object type or a named member with the same name takes the name's place, as the demo's `callout` and `divider` below do.

Everything else an article needs is an ordinary object type. You decide its fields, and the editor previews it from them. The demo's post body is the recipe:

```ts
defineField({ name: 'body', type: 'array', of: [
  defineArrayMember({ type: 'block' }),
  defineArrayMember({ type: 'image', name: 'inlineImage', fields: [
    defineField({ name: 'alt', type: 'string' }),
    defineField({ name: 'caption', type: 'string' }),
  ] }),
  defineArrayMember({ type: 'gallery' }),
  defineArrayMember({ type: 'embed' }),
  defineArrayMember({ type: 'code' }),
  defineArrayMember({ type: 'table' }),
  defineArrayMember({ type: 'video', options: { external: true } }), // uploads, YouTube, Vimeo, HLS and video files
  defineArrayMember({ type: 'audio' }),
  defineArrayMember({ type: 'file' }),
  // Schema-defined blocks: a callout (a `tone` field makes the editor show it as one) and a divider.
  defineArrayMember({ type: 'object', name: 'callout', description: 'A highlighted note: info, warning or success', fields: [
    defineField({ name: 'tone', type: 'string', options: { list: ['info', 'warning', 'success'] }, validation: { required: true } }),
    defineField({ name: 'text', type: 'text', validation: { required: true } }),
  ] }),
  defineArrayMember({ type: 'object', name: 'divider', description: 'A break between sections', fields: [
    defineField({ name: 'style', type: 'string', initialValue: 'line',
      options: { list: ['line', 'dots', 'space'], layout: 'radio' } }),
  ] }),
] }),
```

For a call-to-action button, add the built-in `button` member: a label, a [link](../../reference/schema/media-and-rich-text.md#link) and a style. More blocks in the same spirit, as object types with these fields:

```text
faq        items: array of { question (string), answer (array of block) }
pullQuote  text (text), attribution (string)
```

- **FAQ**: `{ type: 'object', name: 'faq', … }`. Render it as `<details>` and as `FAQPage` structured data.
- **Pull quote**: `{ type: 'object', name: 'pullQuote', … }`.

The demo article *Readable type for long articles* uses all of them. To render them:

- **React:** `examples/next-site/components/ArticleBlocks.tsx` uses `<Code>` and `<Video>` from [`separe/react`](../../reference/sdk/media-and-rich-text.md#code-blocks-in-react) and `<SocialEmbed>` from `separe/embed/react`.
- **Plain HTML and Markdown:** [`separe/portable-text-blocks`](../../reference/sdk/media-and-rich-text.md#article-blocks) has serializers for every built-in block.

Agents write these blocks like any value. `get_schema { format: "field-types" }` gives each shape.

- `code`: a Markdown code fence, or the object.
- `table`: rows as arrays of strings, or a Markdown table.
- `gallery`: asset ids.
- `embed`: a URL.
- `video`: the `videoValue` from `upload_asset`, or `{ "_type": "video", "url": "https://…" }` where the schema digest shows `video(+youtube|…)`.
- `audio`: the `audioValue` from `upload_asset`, or a file asset id. Chapter times may be strings such as `"12:30"`.
- `columns`: `{ "columns": ["Markdown of column 1", "Markdown of column 2"] }`.
- `equation`: `{ "latex": "E = mc^2" }`, or `$$` lines in Markdown.
- `button`: `{ "label": "Get started", "link": "https://…" }`; a string link becomes a link value.
- Toggle headings: `{ "style": "h2", "toggle": true }` on a heading, or `<details><summary><h2>…</h2></summary>` in Markdown.

## Notion-style pages

A type whose documents read like Notion pages sets `editor`. The Studio shows a cover, an emoji icon, a large title, the properties at the top and the body full width.

```ts
defineType({
  name: 'note', type: 'document', tree: { maxDepth: 6 },
  editor: { mode: 'document', properties: ['status', 'owner'], icon: true, cover: true },
  fields: [/* title, status, owner, body … */],
})
```

- Properties are ordinary fields. `properties` picks them and their order.
- `icon` and `cover` add built-in fields.
- `mentions: true` lets the body mention and link any document.
- The type opens as a database of its saved views. Every type has views (table, board, list and gallery), also over HTTP and MCP.
- Every property is a field of the type. A value only some pages have is a field the others leave empty.

The guide is [Notion-style pages](../notion-style-pages.md). The rules are in the [schema reference](../../reference/schema/types.md#document-mode).

## Page builder sections

An array of named object types is a page builder. Editors stack sections in any order.

```ts
defineField({
  name: 'sections',
  type: 'array',
  of: [
    defineArrayMember({ type: 'object', name: 'hero', title: 'Hero', fields: [
      defineField({ name: 'heading', type: 'string', validation: { required: true } }),
      defineField({ name: 'subheading', type: 'text' }),
      defineField({ name: 'image', type: 'image', options: { hotspot: true } }),
      defineField({ name: 'cta', type: 'cta' }),
    ] }),
    defineArrayMember({ type: 'object', name: 'textSection', title: 'Text', fields: [
      defineField({ name: 'content', type: 'array', of: [defineArrayMember({ type: 'block' })] }),
    ] }),
    defineArrayMember({ type: 'object', name: 'imageGrid', title: 'Image grid', fields: [
      defineField({ name: 'images', type: 'array', options: { layout: 'grid' },
        of: [defineArrayMember({ type: 'image', fields: [defineField({ name: 'alt', type: 'string' })] })] }),
    ] }),
  ],
}),
```

Each section is stored with `_type` (`hero`, `textSection`, …) and a `_key`. Render with a switch on `_type`.

Sections can also have picker previews, a layout variant field and presets, and can be hidden or scheduled. See [Page builder](../page-builder.md).
