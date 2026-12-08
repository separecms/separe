# Portable Text

Rich text in Separe is standard [Portable Text](https://portabletext.org): an array of JSON blocks with spans, marks, lists and custom members. The ecosystem's renderers work unchanged, and `separe/portable-text` adds dependency-free helpers for HTML and plain text.

**Jump to:** [Model it](#model-it) · [Query it](#query-it) · [Pick a renderer](#pick-a-renderer) · [React](#react) · [HTML on the server](#html-on-the-server) · [Plain text](#plain-text) · [Writing rich text from code](#writing-rich-text-from-code) · [Common mistakes](#common-mistakes)

Docs: [Content modeling: rich text](../../../docs/guides/content-modeling/rich-text.md#rich-text-with-portable-text), [Connect any frontend: Portable Text](../../../docs/guides/frontend-integration.md#portable-text), [SDK: Portable Text](../../../docs/reference/sdk/media-and-rich-text.md#portable-text).

## Model it

An `array` with a `block` member, optionally with images and custom objects:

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
    defineArrayMember({ type: 'object', name: 'callout', fields: [
      defineField({ name: 'tone', type: 'string', options: { list: ['info', 'warning', 'success'] }, validation: { required: true } }),
      defineField({ name: 'text', type: 'text', validation: { required: true } }),
    ] }),
  ],
})
```

Limit `styles` and `lists` to what the design supports. Page sections are a page builder (an array of section objects), not custom blocks inside a body field.

## Article blocks

Separe has built-in block types for long-form articles; list them in the body's `of` instead of inventing objects for them:

```ts
of: [
  defineArrayMember({ type: 'block' }),
  defineArrayMember({ type: 'gallery' }),  // { images: [image + alt + caption], display: 'grid' | 'carousel' }
  defineArrayMember({ type: 'code' }),     // @sanity/code-input's shape: { code, language, filename, highlightedLines }
  defineArrayMember({ type: 'table' }),    // @sanity/table's shape: { rows: [{ _key, cells: [string] }], caption, headerRow }
  defineArrayMember({ type: 'embed' }),    // { url, provider, title, thumbnailUrl } (+ the social snapshot: text, author, date)
  defineArrayMember({ type: 'video', options: { external: true } }), // the video field's value: an upload or a link
  defineArrayMember({ type: 'callout' }),  // { tone: 'info' | 'note' | 'success' | 'warning', text } (plain text)
  defineArrayMember({ type: 'divider' }),  // { style?: 'line' | 'dots' | 'space' }
  defineArrayMember({ type: 'toggle' }),   // { title, body } (body: rich text of the other members)
  defineArrayMember({ type: 'tableOfContents' }), // {} (the headings of the text, read when it renders)
  defineArrayMember({ type: 'columns' }),  // { columns: [{ _type: 'column', _key, body }] } (2 to 4; stack on phones)
  defineArrayMember({ type: 'equation' }), // { latex } (TeX without $$)
  defineArrayMember({ type: 'button' }),   // { label, link (a link value), style?: 'secondary' | 'outline' }
  defineArrayMember({ type: 'breadcrumb' }), // {} (the page's trail: separe::ancestors(^._id) in the query)
]
```

To-do items are a list kind of text blocks: `{ _type: 'block', listItem: 'todo', level: 1, checked: true, children }`, on by default (a block member's `options.lists` without `todo` turns them off). A toggle heading is a heading with `toggle: true`: it folds the blocks after it up to the next heading of its level or higher (Markdown: `<details><summary><h2>Title</h2></summary>`). FAQs stay ordinary object types. A schema object type of your own named `gallery`, `code`, `table`, `callout`, `divider` or `toggle` wins over the built-in type. Query gallery alt text like any image: `body[]{..., _type == "gallery" => { "images": images[]{..., "alt": separe::imageAlt(@, $lang)} }}`. `code` is also a field type of its own, with `options.languages` (the picker list), `options.language` (the default) and `withFilename`. Typegen gives `SepareGallery`, `SepareCode` (`SepareCode<"typescript" | "sh">` with a language list), `SepareTable` and `SepareVideo`. Write a `video` block like the video field (an uploaded file asset reference), or `{ "_type": "video", "url": "https://…" }` where the schema shows `video(+youtube|…)`. Render with `<Code>` and `<Video>` from `separe/react` (`components={{ types: { code: Code, video: Video } }}`), or `htmlSerializers` from `separe/portable-text-blocks`. Details: [Article blocks](../../../docs/guides/content-modeling/rich-text.md#article-blocks).

## Query it

Project the field as it is; dereference what custom members point at.

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  body[]{ ..., _type == "inlineImage" => { ..., "lqip": asset->metadata.lqip }, markDefs[]{ ..., _type == "internalLink" => { "href": separe::url(reference, $lang) } } }
}
```

A localized body: `"body": separe::locale(body, $lang)`.

### Mentions and links to documents

A block member with `of: [{ type: 'mention', to }]` lets the text mention documents, and `options.links.internal` lets a link point at one. Both store the document id only, so read the live title and the URL in the query:

```groq
"body": body[]{...,
  markDefs[]{..., _type == "link" && kind == "internal" => { "href": separe::url(reference._ref, $lang) }},
  children[]{..., _type == "mention" => { "title": @->title, "href": separe::url(_ref, $lang) }}
}
```

- A target the reader may not see gives `null`: render nothing for such a mention and plain text for such a link. Never store or hard-code the title.
- `toHTML` and `toMarkdown` render the projected shapes. With `@portabletext/react`, add `types.mention` and read `value.kind === 'internal'` in `marks.link`.
- `block` on a mention or a link is the `_key` of one block of the target: use it as the URL's anchor and give headings their `_key` as `id`.
- Guide: [Mentions and links to documents](../../../docs/guides/frontend-integration.md#mentions-and-links-to-documents).

## Pick a renderer

| Stack | Renderer |
|---|---|
| Any JavaScript, server-side HTML | `toHTML(blocks, { components })` from `separe/portable-text` |
| React (Next.js, React Router) | `@portabletext/react` |
| Vue (Nuxt) | `@portabletext/vue` |
| Svelte (SvelteKit) | `@portabletext/svelte` |
| Astro | `astro-portabletext`, or `toHTML` with `set:html` |
| Angular, others | `toHTML` on the server |
| Swift, Kotlin, PHP, Python | Render the JSON blocks yourself, or ask a small server route that uses `toHTML` |
| Plain text | `toPlainText(blocks)`, or `pt::text(body)` in the query |

## React

```tsx
import { PortableText, type PortableTextComponents } from '@portabletext/react'
import { urlFor } from '@/lib/separe'

const components: PortableTextComponents = {
  types: {
    // alt resolved in the query: body[]{..., _type == "inlineImage" => { "alt": separe::imageAlt(@, $lang) }}
    inlineImage: ({ value }) => <img src={urlFor(value).width(800).url()} alt={value.alt ?? ''} />,
    callout: ({ value }) => <aside className={`callout callout-${value.tone}`}>{value.text}</aside>,
  },
}

export const Body = ({ value }) => <PortableText value={value} components={components} />
```

Every custom member needs a renderer; unknown types are skipped (with a console warning in development). The article blocks need one too: in React a small component each; elsewhere `htmlSerializers` and `markdownSerializers` from `separe/portable-text-blocks` (bind image URLs with `withOptions(htmlSerializers, { image: client })`) plug into `toHTML`'s `components.types` and `toMarkdown`'s `types` ([SDK: Article blocks](../../../docs/reference/sdk/media-and-rich-text.md#article-blocks)). Render `code` as escaped text (highlight it yourself if you want): in React, `<Code>` from `separe/react` renders a `code` field or block with its filename and highlighted lines (`components={{ types: { code: Code } }}`, [SDK: Code blocks in React](../../../docs/reference/sdk/media-and-rich-text.md#code-blocks-in-react)). Never insert an embed's `html` unsandboxed.

## HTML on the server

```ts
import { toHTML, escapeHTML } from 'separe/portable-text'

const html = toHTML(post.body, {
  components: {
    types: { callout: (v) => `<aside class="callout ${escapeHTML(v.tone)}">${escapeHTML(v.text)}</aside>` },
    marks: { link: (children, mark) => `<a href="${escapeHTML(mark.href)}" rel="noopener">${children}</a>` },
    block: { h2: (children) => `<h2 class="title">${children}</h2>` },
  },
})
```

`toHTML` escapes text and neutralizes unsafe link protocols. Custom renderers return HTML strings and **must escape their own output** with `escapeHTML`; `children` is already-rendered HTML. A complete set of renderers for images and the demo's custom blocks: [the render module](../../../docs/guides/frontend-integration.md#the-render-module).

Incorrect: unescaped content in a custom renderer.

```ts
types: { callout: (v) => `<aside>${v.text}</aside>` }   // a "<script>" in the text runs on the page
```

Correct:

```ts
types: { callout: (v) => `<aside>${escapeHTML(v.text)}</aside>` }
```

## Plain text

For meta descriptions, excerpts, search indexes and reading time: `toPlainText(post.body)` (blocks joined with blank lines; custom members skipped), or `"excerpt": pt::text(body)` in the query so the page never downloads the whole body.

## Writing rich text from code

Scripts and agents may send **Markdown** as the value of a Portable Text field; the server converts it to blocks with spans and marks ([Input normalization](../../../docs/reference/mutations-and-actions.md#input-normalization)):

```ts
await client.create({ _id: 'drafts.welcome', _type: 'post', title: 'Welcome', body: '## Hello\n\nSome **bold** text and a [link](https://example.com).' })
```

In Markdown, `@[Title](doc:<id>)` is a mention and `[text](doc:<id>)` a link to a document, when the field allows them. `- [ ] task` and `- [x] done` are to-do items; where the field holds the blocks, `---` is a divider (`* * *` dots, `___` space), `> [!NOTE]` (`INFO`, `SUCCESS`, `WARNING`) followed by `> text` lines a callout, `<details><summary>Title</summary>…</details>` a toggle and `[TOC]` on its own line a table of contents; `<div class="columns">` (a `<div class="column">` each), `$$` lines, `[button: Label](https://…)` and `[breadcrumb]` are columns, an equation, a button and a breadcrumb, and `<details><summary><h2>Title</h2></summary>` a toggle heading. Reading a document as text (`toMarkdown`, `get_document { format: "text" }`) writes the same forms.

Blocks you build yourself need `_key` on every block and span. Bulk conversions from other systems: the `separe-migration` skill.

## Common mistakes

| Mistake | Fix |
|---|---|
| `dangerouslySetInnerHTML` with a stored HTML string | Model rich text as Portable Text and render it with a renderer. |
| A custom block renders nothing | Add a renderer for its `_type`. |
| Internal links point at hard-coded paths | Resolve them in the query with `separe::url()` or `separe::href()`. |
| A mention renders nothing | Project `"title": @->title` for `_type == "mention"` in `children[]`, and add a `mention` renderer. |
| Excerpts cut through Markdown or HTML | Use `pt::text()` or `toPlainText()`, then shorten. |
| Stega markers in a plain-text excerpt used for metadata | `stegaClean()` it ([visual-editing](visual-editing.md)). |
