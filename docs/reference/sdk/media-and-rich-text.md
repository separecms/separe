---
updated: 2026-12-13
---

# SDK: images, media and rich text

The helpers that turn stored values into a website's images, video, audio, rich text, social embeds and country names.

Installation, every entry point with its exports, and errors are on the [SDK reference](../sdk.md).

**On this page**

- [Image URL builder](#image-url-builder)
- [Video](#video)
- [Audio](#audio)
- [Portable Text](#portable-text)
- [Social embeds](#social-embeds)
- [Countries](#countries)

## Image URL builder

```ts
import { createImageUrlBuilder } from 'separe/image'

// or { baseUrl, projectId, dataset } or { apiHost, projectId, dataset }
const builder = createImageUrlBuilder(client)
export const urlFor = (source: ImageSource) => builder.image(source)

urlFor(post.mainImage).width(800).height(450).fit('crop').auto('format').url()
// https://cms.example.com/images/38mtb72w/production/5c85…-1200x800.jpg
//   ?rect=0,63,1200,675&w=800&h=450&fit=crop&auto=format
```

The builder reads the asset id (`image-<sha1>-<w>x<h>-<ext>`), so it needs no dereference. It accepts an image field value, an asset document, a reference, an asset id string or a full Separe image URL. A [gallery image](../../guides/images-and-media/images.md#focal-points-in-a-gallery) is an image value, so its own hotspot and crop apply the same way:

```ts
photos.images.map((img) => urlFor(img).width(400).height(400).fit('crop').url())
```

### Builder methods

Each method sets a URL parameter (in parentheses).

Size and format:

- **`width(n)`, `height(n)`, `size(w, h)`** (`w`, `h`): target size in pixels (1–5000).
- **`fit(mode)`** (`fit`): `clip` (default), `crop`, `fill`, `fillmax`, `max`, `min`, `scale` ([the modes](../../guides/images-and-media/images.md#transform-parameters)).
- **`format(fm)`** (`fm`): `jpg`, `pjpg`, `png`, `webp`, `avif`.
- **`auto('format')`** (`auto`): let the server pick AVIF or WebP from the `Accept` header. An explicit `format()` wins.
- **`quality(q)`** (`q`): 0–100 (server default 75).
- **`dpr(n)`** (`dpr`): device pixel ratio, 0.1–5.
- **`minWidth(n)`, `maxWidth(n)`, `minHeight(n)`, `maxHeight(n)`** (`min-w`, `max-w`, `min-h`, `max-h`): with `fit('crop')` and both sizes, how far the output may move toward the image's aspect ratio.

Cropping:

- **`crop(mode)`** (`crop`): how `fit('crop')` cuts: `center`, `focalpoint`, `entropy`, `top`, `bottom`, `left`, `right` (`'top,left'` for a corner).
  - It replaces the hotspot `rect`.
  - `'focalpoint'` without `focalPoint()` sends the crop area as `rect` and the hotspot centre as `fp-x`/`fp-y` (a Separe addition).
- **`focalPoint(x, y)`** (`fp-x`, `fp-y`): focal point, as fractions 0–1 of the image. It replaces the hotspot `rect`. See [Focal point cropping](../../guides/images-and-media/images.md#focal-point-cropping).
- **`rect(left, top, width, height)`** (`rect`): an explicit source rectangle in pixels.
- **`ignoreImageParams()`**: ignore the image's `crop` and `hotspot`.
- **`preset(name)`** (`preset`): a [named preset](../../guides/images-and-media/images.md#named-presets) of the project, such as `'card'`.
  - The preset is the whole transform: the image's `crop` and `hotspot` are not added.
  - Other methods still add their parameter, for example `.preset('card').width(640)`. A project that serves presets only accepts just `width()` from public requests.

Effects:

- **`blur(n)`** (`blur`): 1–2000. Above 100 looks like 100.
- **`bg(colour)`** (`bg`): hex `RGB`, `ARGB`, `RRGGBB` or `AARRGGBB`. A leading `#` is dropped. It is the padding of `fill`, `fillmax` and `pad`, and an opaque colour fills transparent pixels.
- **`flipHorizontal()`, `flipVertical()`** (`flip`): `h`, `v`, or `hv` with both.
- **`orientation(deg)`** (`or`): `0`, `90`, `180`, `270`, clockwise.
- **`sharpen(n)`** (`sharp`): 1–100.
- **`saturation(n)`** (`sat`): -100 (greyscale) to 100.
- **`invert(true)`** (`invert`): invert the colours.
- **`pad(n)`** (`pad`): pixels of padding on every side (0–10000).

Output:

- **`url()`, `toString()`**: the final URL. A signed source URL keeps its signature at the end. That is an asset of a [private dataset](../../guides/images-and-media/other-files-and-privacy.md#private-datasets), with `exp` and `sig`.

### How the rectangle is computed

When the image has `crop` or `hotspot`, or when you request both width and height, the builder computes `rect`, unless `rect()`, `crop()` or `focalPoint()` is set. It applies the crop first, then cuts the requested aspect ratio around the hotspot.

A field that sets neither `crop` nor `hotspot` uses the asset's [default hotspot and crop](../../guides/images-and-media/images.md#defaults-on-the-asset). That happens when the asset is dereferenced (`mainImage{..., asset->}`), or when you pass the asset document itself. A field with its own values ignores the defaults.

### Image helpers

- **`separeImageLoader`**: `({ src, width, quality? }) => string`. A `next/image` loader.
  - It sets `w` (and `q`) on a Separe URL, scaling `h` to keep the ratio.
  - It adds `auto=format` and `fit=max`, unless the URL sets `fm`, `auto` or `fit`.
  - A [preset](../../guides/images-and-media/images.md#named-presets) URL (`?preset=card`) gets only `w`. The server scales the preset's height and, in a presets-only project, rounds the width up to an allowed one.
  - `w` is rounded up to a [ladder width](../../guides/images-and-media/delivery.md#the-width-ladder), never wider than the image (from the file name, or `rect`).
- **`IMAGE_WIDTHS`**: the width ladder, `16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840` (next/image's defaults). The server makes these sizes ahead of the first visitor.
- **`ladderWidth`**: `(width, max?) => number`. The smallest ladder width at least `width` wide (a width above the ladder stays), never wider than `max`.
- **`builder.srcset({ widths? })`**: a `srcset` value of ladder widths from 256 px (or `widths`), none wider than the image: `"<url> 256w, <url> 384w, …"`. A height from `height()` or `size()` is scaled with each width.
- **`hotspotToObjectPosition`**: `(image) => string`. CSS `object-position` from the hotspot (or the dereferenced asset's default), for example `"30% 40%"`. Default `"50% 50%"`.
- **`getImageDimensions`**: `(source) => { width, height, aspectRatio } | null`. Original dimensions parsed from the asset id.
- **`hotspotFocal`**: `({ asset, crop, hotspot }) => { rect, focal }`. The crop area in pixels, and the hotspot centre inside it as `{ x, y }` fractions (`null` when centred). It is what `crop('focalpoint')` sends without `focalPoint()`.
- **`computeRect`**: `(parsed, width?, height?) => { left, top, width, height }`. The source rectangle, exposed for tests.

### Image points

`imagePoints(image, options?)` places the [points of an image](../schema/media-and-rich-text.md#image-points) on the picture the builder requests. Points are stored relative to the original image; this maps them through the crop, or with `width` and `height` through the window cut around the hotspot (the same rectangle as `image(source).width(w).height(h)`).

```tsx
import { imagePoints } from 'separe/image'

const points = imagePoints(look.photo, { lang: 'en' })
// [{ _key: 'a1', x: 0.42, y: 0.61, left: 0.4444, top: 0.61, style: { left: '44.44%', top: '61%' },
//    visible: true, label: 'Linen shirt', href: '/products/linen-shirt', … }]

<figure style={{ position: 'relative' }}>
  <img src={urlFor(look.photo).width(1200).url()} alt={look.photo.alt ?? ''} />
  {points.filter((p) => p.visible && p.href).map((p, i) => (
    <a key={p._key} href={p.href!} aria-label={p.label} style={{ position: 'absolute', ...p.style, translate: '-50% -50%' }}>{i + 1}</a>
  ))}
</figure>
```

- Options: `width` and `height` (the requested size, for the hotspot window), `lang` (the label's language when it is localized), `resolveHref(point)` (a URL for a point the query did not give one).
- Each point keeps its fields and adds `left` and `top` (fractions of the shown picture), `style` (`{ left, top }` in per cent), `visible` (`false` when the crop or the window cuts it away), `label` (a string, `''` when none) and `href`.
- `href` is the point's own URL, else the URL the query projected on it (`href`, or `ref->{ "href": … }` / `url`), else `resolveHref(point)`, else `null`.
- An image without an asset or without points gives `[]`.

### Where the URL points

The first of these wins:

1. **`baseUrl` in the builder config**. `{ baseUrl: 'https://cdn.example.com', projectId, dataset }` gives `https://cdn.example.com/images/<projectId>/<dataset>/<file>`.
2. **`mediaUrl` in the client config**: `createClient({ …, mediaUrl: 'https://cdn.example.com' })` gives the same.
3. **The asset's own absolute `url`**, from a dereferenced `asset->` or an asset document. The server builds it on `SEPARE_MEDIA_URL`. The result is that URL plus the parameters.
4. **`apiHost`**: `{ apiHost: 'https://cms.example.com', projectId, dataset }` gives `https://cms.example.com/images/<projectId>/<dataset>/<file>`.

Project and dataset come from the config, or else from the asset's `url`.

With a [media CDN](../../self-hosting/performance-and-caching.md#media-cdn), set `mediaUrl` on the client (or `baseUrl`), so URLs built from a raw `asset._ref` point at the CDN too.

Clients that cannot run the builder (other languages, templates) get the same URL from the query ([GROQ-lite: Image URLs](../groq-lite.md#image-urls)):

```groq
separe::imageUrl(mainImage, { "w": 800, "h": 450, "fit": "crop", "auto": "format" })
```

## Video

`separe/video` turns a [video field](../schema/media-and-rich-text.md#video) value into what a player needs, in any framework. `<Video>` from `separe/react` renders it in React, also in Server Components.

```tsx
import { Video } from 'separe/react'

// query: intro{..., asset->, poster{..., asset->}, tracks[]{..., asset->}}
<Video value={post.intro} options={{ posterWidth: 1280, lang: 'en' }} className="w-full" />
```

Without dereferenced assets, pass the media host, and the SDK builds the URLs from the ids:

```ts
import { resolveVideo, videoToHTML } from 'separe/video'

const config = { baseUrl: 'https://media.example.com', projectId: 'p1', dataset: 'production' }
resolveVideo(post.intro, config)
// → { kind: 'video', provider: 'upload', src, type: 'video/mp4', poster,
//     tracks: [{ kind, srclang, label, src, default }],
//     width, height, aspectRatio, duration, title, alt, description,
//     autoplay, loop, muted, controls, playsInline }
videoToHTML(post.intro, { ...config, className: 'hero-video' }) // <video …><source …><track …></video>
```

- **`resolveVideo(value, options?)`**: `null` without a playable source.
  - `kind` is `iframe` for YouTube and Vimeo: a youtube-nocookie.com or player.vimeo.com URL with the playback hints. Otherwise it is `video`.
  - HLS and Mux streams get `type: 'application/x-mpegURL'`.
  - `muted` is true when `autoplay` is. `controls` and `playsInline` default to true.
- **Options**:
  - `baseUrl`, `mediaUrl` or `apiHost` (with `useProjectHostname`) with `projectId` and `dataset`, as for the [image builder](#where-the-url-points);
  - `image`: an image builder config or client, for the poster;
  - `posterWidth`;
  - `posterUrl`: your own poster URL function;
  - `lang`: the language of track labels made from language tags.
- **Poster**: the poster image through the image builder. Otherwise the YouTube or Vimeo thumbnail, Mux's thumbnail, or the media library's preview frame.
- **`videoToHTML(value, options?)`** and **`videoToMarkdown(value, options?)`**: an escaped `<video>` or `<iframe>`, or a Markdown link. Unsafe URLs give `''`.
- **`<Video value options hls? …>`**: renders the same markup. Other props go to the element.
  - Pass `hls` (the hls.js class, from a client component) to play HLS where the browser has no native support.
  - Without it, `<Video>` uses no hooks or refs.
- **In Portable Text**: `video` blocks hold the same value. `<Video>` plugs into `@portabletext/react`, and the renderer's own props (`isInline`, `index`, `renderNode`) stay off the element:

  ```tsx
  <PortableText
    value={post.body}
    components={{ types: { code: Code, video: ({ value }) => <Video value={value} options={config} /> } }}
  />
  ```

The same URLs come from a query: `separe::videoSrc()`, `separe::videoPoster()` and `separe::videoTracks()` ([GROQ-lite: Video URLs](../groq-lite.md#video-urls)).

## Audio

`separe/audio` turns an [audio field](../schema/media-and-rich-text.md#audio) value into what a player needs, in any framework.

```ts
import { resolveAudio, audioToHTML, isoDuration } from 'separe/audio'

const config = { baseUrl: 'https://media.example.com', projectId: 'p1', dataset: 'production' }
resolveAudio(post.audio, config)
// → { src, type: 'audio/mpeg', duration: 1450.2, durationText: '24:10', title, description, cover,
//     chapters: [{ start, title, time }] }
audioToHTML(post.audio, { ...config, className: 'episode' })
// <audio class="episode" controls preload="metadata" aria-label="…"><source …></audio>
isoDuration(1450.2) // 'PT24M10S', for schema.org PodcastEpisode or AudioObject
```

- **`resolveAudio(value, options?)`**: `null` without a file.
  - The file resolves from a dereferenced asset (`audio{..., asset->}`), or from its id with the media host.
  - `type` is the value's `mimeType`, else the asset's, else from the file extension.
  - `duration` is the value's, else the asset's `metadata.duration`.
  - `title` is the value's, else the asset's title or file name, else `Audio`.
  - `chapters` are sorted by `start`; chapters without a title are left out.
- **Options**:
  - the media host options of [`resolveVideo`](#video);
  - `image`: an image builder config or client, for the cover;
  - `coverWidth`: the square cover size (default 600);
  - `coverUrl`: your own cover URL function.
- **`audioToHTML(value, options?)`** and **`audioToMarkdown(value, options?)`**: an escaped `<audio>`, or a Markdown link with the duration. Unsafe URLs give `''`.
- **`formatDuration(seconds)`**: `75` → `1:15`. **`isoDuration(seconds)`**: `75` → `PT1M15S`.
- **Types**: `AudioValue` (the stored value) from `separe/audio` or `separe/schema`, and `AudioField` (the field definition) from `separe/schema`. `separe typegen` writes the value as `SepareAudio`.

## Portable Text

Separe rich text is standard Portable Text, so any renderer works (`@portabletext/react`, `@portabletext/svelte`, …). The SDK adds helpers for plain text, HTML and Markdown.

```ts
import { toPlainText, toHTML, escapeHTML } from 'separe/portable-text'

toPlainText(post.body)   // "Welcome\n\nThis post was created by the seed script. …"
toHTML(post.body, {
  components: {
    types: {
      callout: (v) => `<aside class="callout ${escapeHTML(v.tone)}">${escapeHTML(v.text)}</aside>`,
    },
    marks: {
      link: (children, mark) => `<a href="${escapeHTML(mark.href)}" rel="noopener">${children}</a>`,
    },
    block: { h2: (children) => `<h2 class="title">${children}</h2>` },
  },
})
// "<h2>Welcome</h2><p>This post was created by the <strong>seed script</strong>. …</p><ul><li>…</li></ul>"
```

- **`toPlainText(blocks)`**: the text of all blocks, separated by blank lines. Good for meta descriptions and search.
- **`toHTML(blocks, { components? })`**: HTML for blocks, lists, decorators and links. Unsafe `href` schemes are neutralized. Custom renderers in `types`, `marks` and `block` return HTML strings, and must escape their own output.
  - A [synced block](../../guides/notion-style-pages/connected-pages.md#synced-blocks) with its original projected as `content` renders as `<div class="synced-block">`. `toMarkdown` renders its blocks. `separe/react` has `SyncedBlock` for `@portabletext/react`.
  - A **mention** renders from what the query projected: `<a class="mention" href="…">Title</a>` with `title` and `href`, `<span class="mention">Title</span>` without `href`, nothing without a title (a document the reader may not see).
  - A **mention of a person** (`{ user }`, [Mentions of people](../../guides/notion-style-pages/connected-pages.md#mentions-of-people)) renders `<span class="mention mention-person">@Name</span>` with the `name` your app sets on it, else `@Member`. Anonymous readers get `user: null`, so a website cannot name the person by itself.
  - A **link to a document** (`kind: "internal"`) renders as `<a href>` when the query projected its `href`; without one the text stays plain. `block` becomes the `#anchor`.
  - The projection is in [Frontend integration](../../guides/frontend-integration.md#mentions-and-links-to-documents). `components.types.mention` and `components.marks.link` replace the defaults.
- **`escapeHTML(value)`**: escapes `& < > " '`.
- **`toMarkdown(blocks, { types?, unknownType?, linkUrl? })`**: CommonMark for agents, `.md` pages and feeds. See [below](#portable-text-to-markdown).
- **`escapeMarkdown(value)`**: escapes text so Markdown shows it literally: `*`, `_`, brackets, `<`, and a leading `#`, `-`, `>` or `1.`.
- **`markdownUrl(href)`**: a link target that is safe in Markdown (http(s), mailto, tel, relative; spaces and parentheses encoded), else `null`.

### Portable Text to Markdown

`toMarkdown` is the one Portable Text → Markdown converter. The server uses it when MCP tools and AI actions show block fields as Markdown, and the GEO plugin uses it for a page's Markdown version.

```ts
import { toMarkdown } from 'separe/portable-text'

toMarkdown(post.body, {
  types: {
    callout: (node, ctx) => `> **${node.tone}:** ${ctx.toMarkdown(node.body)}`,    // a block object
    kbd: (node, ctx) => (ctx.inline ? `<kbd>${ctx.escape(node.key)}</kbd>` : ''),  // an inline object
  },
  linkUrl: (mark) => (mark._type === 'internalLink' ? urlOf(mark.reference._ref) : mark.href),
})
// "## Welcome

This post was created by the **seed script**. …

- one
- two
   1. nested"
```

- **Blocks**: paragraphs, `h1`–`h6`, blockquotes, and bullet and numbered lists.
  - Lists nest three spaces per level, with numbers counted per list and level.
  - Blocks are separated by a blank line, list items by a line break.
  - Empty blocks are left out.
- **Marks**: `strong` (`**`), `em` (`*`), `code` (a code span, its text not escaped), `strike-through` (`~~`).
  - `underline` has no Markdown and stays plain text.
  - Whitespace stays outside the marks, and neighbouring spans with the same marks are joined.
  - A line break in a span is a hard break.
- **Links**: annotations with an `href` (or what `linkUrl(markDef)` returns) become `[text](url)`. `javascript:` and other unsafe schemes keep only the text.
- **Text** is escaped, so `*literal*` stays literal.
- **`types[<_type>](node, ctx)`** renders a block or inline object and wins over the defaults. `ctx` has `toMarkdown(value)` for nested Portable Text, `escape(text)` and `inline`.
- **Built in**: `image` becomes `![alt](url)` when the node carries `url` or `asset.url`, else its alt text in italics. A `mention` with a projected `title` and `href` becomes `[title](href)`, the title alone without `href`, nothing without a title. A person mention becomes `@Name` (`name` when set, else `@Member`).
- **Block objects without a serializer** are skipped, unless `unknownType(node, ctx)` renders them. Inline objects without one are skipped too.
- **Round trip**: `markdownToBlocks` on the server reads the output back (escapes, hard breaks, nested lists). So a field read as Markdown and written back keeps its text.

### Article blocks

`separe/portable-text-blocks` renders the built-in [article blocks](../schema/media-and-rich-text.md#gallery-code-and-table) (`gallery`, `code`, `table`, `embed`; `video`) as Markdown or as plain HTML. Each serializer takes the block's value. The maps plug into the per-type options of `toMarkdown` and `toHTML`:

```ts
import { toHTML, toMarkdown } from 'separe/portable-text'
import { htmlSerializers, markdownSerializers, withOptions } from 'separe/portable-text-blocks'

// Gallery images need URLs: bind the image builder's config (or your client),
// or pass imageUrl(image, width).
const html = toHTML(post.body, {
  components: { types: withOptions(htmlSerializers, { image: client }) },
})
const md = toMarkdown(post.body, { types: withOptions(markdownSerializers, { image: client }) })
```

What each block becomes:

- **`gallery`**
  - Markdown: one `![alt](url)` per image, with the caption in italics below it. An image without a URL becomes `*[Image: alt]*`.
  - HTML: `<div class="pt-gallery" data-display="grid|carousel">`, with a `<figure>` (image and `<figcaption>`) per image.
  - With the image builder bound, each URL carries the image's own crop (`rect`).
- **`code`**
  - Markdown: a fenced block with the language, and the filename above it. The fence grows past backticks in the code.
  - HTML: `<pre><code class="language-…">`, escaped, with `data-highlighted-lines` on `<pre>`, in a `<figure>` with the filename.
- **`table`**
  - Markdown: a GitHub-flavoured table, with the caption below. With `headerRow` the first row is the header. Without it, the header line is empty.
  - HTML: `<table>` with `<caption>`, and the first row in `<thead>` with `headerRow`.
- **`embed`**
  - Markdown: `[title (Provider)](url)`.
  - HTML: a link card (thumbnail, title, provider). The provider's player HTML is untrusted and never inserted.
- **`video`**
  - Markdown: `[alt text](url)`. YouTube and Vimeo link the page.
  - HTML: `<figure class="pt-video">` with `videoToHTML`'s `<video>` or `<iframe>`, and the description in `<figcaption>`.

Image URLs come from `options.imageUrl(image, width)`. Otherwise from the image builder with `options.image` (a client or `{ projectId, dataset, baseUrl? }`), else from a dereferenced `asset.url` (`images[]{..., asset->}`). Unsafe URLs (`javascript:`, `data:`) are dropped.

Style the HTML with your own CSS: a grid, or a scrolling row with scroll snapping for `data-display="carousel"`.

Video blocks:

- **`videoBlockToHTML(value, options)`** and **`videoBlockToMarkdown(value, options)`** are the `video` entries of the maps.
- Uploaded files need the media host: bind `{ apiHost, projectId, dataset }` with `withOptions`, or dereference the assets in the query (`_type == "video" => { asset->, tracks[]{..., asset->} }`).
- Posters use the image builder with `image`, as for galleries. The other options are [`resolveVideo`](#video)'s.

Code blocks:

- **`codeToHTML(value, { lines: true })`** wraps each line in `<span class="line" data-line="n">`. Highlighted lines also get `data-highlighted`. Pass it to every serializer with `withOptions(htmlSerializers, { lines: true })`.
- **`codeLines(value)`** returns the lines as `{ number, text, highlighted }`, for your own markup or highlighter.
- **`codeLanguage(value)`** returns the language, safe for a `language-…` class.

### Code blocks in React

`<Code>` from `separe/react` renders a [`code` field](../schema/media-and-rich-text.md#the-code-field) or a Portable Text `code` block. It uses no hooks and works in React Server Components.

```tsx
import { PortableText } from '@portabletext/react'
import { Code } from 'separe/react'

export function Post({ post }) {
  return (
    <>
      <Code value={post.example} lineNumbers />
      <PortableText value={post.body} components={{ types: { code: Code } }} />
    </>
  )
}
```

The markup is the same as `codeToHTML(value, { lines: true })`, in a `<figure class="separe-code">` with the filename in `<figcaption>`:

```html
<figure class="separe-code" data-language="ts">
  <figcaption>hi.ts</figcaption>
  <pre data-language="ts"><code class="language-ts"><span class="line" data-line="1">const a = 1
</span><span class="line" data-line="2" data-highlighted="">console.log(a)
</span></code></pre>
</figure>
```

Props:

- **`value`**: the code value. `<Code>` renders nothing without code.
- **`lineNumbers`**: sets `data-line-numbers` on `<pre>`, for your CSS.
- **`renderLine(line, language)`**: the content of one line, for example tokens from a highlighter. The default is the line's text.
- **`showLanguage`**: shows the language in the caption when there is no filename.
- **`className`**: added to the `<figure>`.

Style highlighted lines and line numbers with CSS:

```css
.separe-code .line { display: block; padding-inline: 1rem; }
.separe-code .line[data-highlighted] { background: rgb(245 158 11 / 0.15); }
.separe-code pre[data-line-numbers] .line::before {
  content: attr(data-line);
  display: inline-block;
  width: 2.5ch;
  margin-right: 1.5ch;
  text-align: right;
  opacity: 0.5;
}
```

A copy button needs the browser. Add it in a client component of your own, with `navigator.clipboard.writeText(value.code)`.

### Blocks and sections in React

`separe/react` has a small registry for custom blocks and page-builder sections, including the ones a plugin ships ([Custom blocks and sections](../../extending/custom-blocks-and-sections.md#5-render-them-on-the-website)). It uses no hooks and works in React Server Components.

```tsx
import { PortableText } from '@portabletext/react'
import { blockComponents, Sections } from 'separe/react'
import { components as blocksKit } from 'separe-plugin-blocks-kit/next'

const components = blockComponents(blocksKit, { hero: Hero, features: Features })

export function Page({ page }) {
  return (
    <>
      <Sections value={page.sections} components={components} />
      <PortableText value={page.body} components={{ types: components }} />
    </>
  )
}
```

**`blockComponents(...kits)`** returns one map of components by `_type`:

- A kit is a map, or an object with a `components` map (a plugin's website module).
- Later kits win, so your own component replaces a plugin's.
- A `null` entry removes a type.

**`<Sections>`** renders a list, a page builder or a list of blocks. Its props:

- **`value`**: the array as queried.
- **`components`**: the map. Each component gets `{ value, index }` and the other props.
- **`fallback`**: rendered for an item whose `_type` has no component. The default renders nothing.
- **`all`**: render hidden and scheduled-out items too. By default they are skipped, by the rule of `separe::visible()`.
- **`now`**: the time the schedule is checked against, in ms or as an ISO datetime. The default is now.
- **Any other prop** reaches every component, for example `locale`.

**`isVisibleItem(item, now?)`** is the visibility rule alone: not `_hidden`, and inside the `_visibleFrom` and `_visibleUntil` window.

Types: `BlockComponentProps<T>`, `BlockComponent<T>`, `BlockComponentMap`, `SectionsProps`.

## Social embeds

`separe/embed` renders `embed` values of social posts as privacy-friendly cards, and loads the provider's original embed on click. `separe/embed/react` has the same card as a React client component. The walkthrough with a consent example is [Social embeds](../../guides/social-embeds.md).

```tsx
import { SocialEmbed } from 'separe/embed/react'

<SocialEmbed value={post.social} remember />
```

```ts
import { embedCardHTML, enableEmbedConsent } from 'separe/embed'

const html = embedCardHTML(post.social, { locale: 'en' }) // on the server
enableEmbedConsent({ remember: true })                   // in the browser
```

- **`embedCard(value)`**: the card fields, cleaned (plain text; http(s) URLs or `''`), or `null` without a URL. `thumbnailWidth` and `thumbnailHeight` are pixels or `null`.
- **`embedCardHTML(value, options?)`**: the card as HTML. Options:
  - `consent`: the load button, default on;
  - `thumbnail`: `false` by default; `true` or a URL mapper (an `https` URL or a root-relative path). The image gets the stored size;
  - `locale`;
  - `labels: { load, notice, open }`.
- **`embedThumbnailSrc(card, thumbnail)`**: the thumbnail URL a card shows for that option, or `''`. The mapper is only called when there is a thumbnail.
- **`enableEmbedConsent({ root?, remember? })`**: turns every card under `root` into a two-click embed. Returns a cleanup function.
- **`embedOriginal(value)`**: what loading would insert: `{ type: "iframe", src, title, height?, width?, aspectRatio? }` or `{ type: "script", html, script }`, or `null`. It is built from the URL and `postId` only, never from `html`. `width` is a maximum (TikTok's player). The addresses are listed in [Social embeds: Providers](../../guides/social-embeds.md#providers).
- **`mountEmbedOriginal(element, value)`**: inserts the original embed into an element.
- **`hasEmbedConsent(provider)`**, **`rememberEmbedConsent(provider)`**, **`forgetEmbedConsent(provider?)`**: the remembered choices (`localStorage`).
- **`embedProvider(url)`**, **`embedPostId(url)`**, **`embedProviderName(id)`**, **`isSocialProvider(id)`**: detection, as the server does it.
- **`expandProviders(list)`**, **`SOCIAL_PROVIDERS`**, **`EMBED_PRESETS`**, **`EMBED_PROVIDERS`**, **`EMBED_SCRIPTS`**: the provider table and the `social` preset.
- **`EMBED_FIELDS`**: a GROQ projection of the snapshot without `html`: `social{${EMBED_FIELDS}}`.

## Countries

`separe/countries` is the ISO 3166-1 table behind the [`country` field](../schema/media-and-rich-text.md#country). The field stores the code (`"SK"`); this entry point turns it into a name in any language and a flag, also in the browser.

Names come from `Intl.DisplayNames`, the CLDR data built into Node.js and every modern browser. The English name from the table is the fallback.

A Next.js page that shows a store's country in the page's language:

```tsx
// app/[lang]/stores/[slug]/page.tsx
import { countryFlag, countryName } from 'separe/countries'
import { client } from '@/lib/separe'

type Props = { params: Promise<{ lang: string; slug: string }> }

export default async function StorePage({ params }: Props) {
  const { lang, slug } = await params
  const store = await client.fetch(
    '*[_type == "store" && slug.current == $slug][0]{ name, country }',
    { slug },
  )
  return (
    <p>
      {store.name}, {countryFlag(store.country)} {countryName(store.country, lang)}
    </p>
  )
}
```

With `lang` `sk` and `country` `"DE"`, the page shows "Nemecko"; with `de` and `"CZ"`, "Tschechien".

- **`countryName(code, locale?)`**: the name in `locale` (default `en`). An invalid locale or a missing name gives the English name. An unknown code gives `''`.
- **`countryFlag(code)`**: the flag emoji (two regional indicator letters), or `''`.
- **`getCountry(code)`**: `{ code, alpha3, numeric, name, continent, callingCodes, userAssigned }` by alpha-2, alpha-3 or numeric code, in any case. `numeric` is `null` for `XK`.
- **`isCountryCode(value)`**: `true` for a stored value: a known alpha-2 code in upper case.
- **`toCountryCode(input)`**: loose input to the code: any code in any case, or an English name (`"slovakia"` → `"SK"`). The server normalizes writes the same way.
- **`countryList(locale?, { countries?, exclude?, priority? })`**: the countries as a picker lists them, with `label` (the name in `locale`), `flag` and `priority`. Priority countries come first; the rest are sorted by name in `locale`.
- **`allowedCountryCodes({ countries?, exclude? })`**: the codes a field allows.
- **`COUNTRIES`**, **`COUNTRY_CODES`**, **`CONTINENTS`**: the table (250 entries, sorted by code), the codes, and the continent names (`AF`, `AN`, `AS`, `EU`, `NA`, `OC`, `SA`).

A select of countries in a website form:

```tsx
import { countryList } from 'separe/countries'

<select name="country">
  {countryList(lang, { priority: ['SK', 'CZ'] }).map((c) => (
    <option key={c.code} value={c.code}>{c.flag} {c.label}</option>
  ))}
</select>
```

The table is described in [Schema: country](../schema/media-and-rich-text.md#country). Its codes come from i18n-iso-countries and its English names, continents and calling codes from countries-list, both MIT licensed.
