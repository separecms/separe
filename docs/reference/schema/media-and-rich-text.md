---
updated: 2026-12-16
---

# Schema: media, rich text and other field types

The details of the image, file and media field types, Portable Text with mentions and synced blocks, the article blocks, links, users, time and location.

The top level of a schema and the index of every key and field type are on the [Schema reference](../schema.md).

**On this page**

- [image and file](#image-and-file)
- [block (Portable Text)](#block-portable-text)
- [Mentions and internal links](#mentions-and-internal-links)
- [Synced blocks](#synced-blocks)
- [gallery, code and table](#gallery-code-and-table)
- [color and json](#color-and-json)
- [range](#range)
- [embed](#embed)
- [video](#video)
- [audio](#audio)
- [link](#link)
- [user](#user)
- [time](#time)
- [geopoint](#geopoint)
- [country](#country)
- [message](#message)

## image and file

```json
{ "name": "mainImage", "type": "image", "options": { "hotspot": true },
  "fields": [{ "name": "alt", "type": "string", "validation": { "required": true, "message": "Alt text is required" } }] }
{ "name": "brochure", "type": "file", "options": { "accept": "application/pdf" } }
```

Stored value:

```json
{
  "_type": "image",
  "asset": { "_type": "reference", "_ref": "image-5c854404a06965a751975dac3d22611cbdc68cdc-1200x800-jpg" },
  "hotspot": { "x": 0.5, "y": 0.4, "width": 0.3, "height": 0.3 },
  "crop": { "top": 0, "bottom": 0.1, "left": 0, "right": 0 },
  "alt": "Team at work"
}
```

- On write, an asset id string (`"mainImage": "image-…"`) or `{ "asset": "image-…" }` is accepted and expanded.
- `hotspot` and `crop` are fractions of the original image (0–1). They are set in the Studio's hotspot editor and applied by the [image URL builder](../sdk/media-and-rich-text.md#image-url-builder).
- `alt` is always allowed on images, even when not declared. Declare it to validate it.
- An empty `alt` inherits the asset's alt text from the media library in the document's language, as [`separe::imageAlt()`](../groq-lite.md#image-alt-text) resolves it.
  - A `required` `alt` is met by that inherited text.
  - When there is none, the issue is `alt_text_missing` (with the rule's `message`). It is the same code as the project's alt text policy (`settings.media.altText`, see [Validation codes](../validation-codes.md#error-codes)).
- An image field that sets neither `hotspot` nor `crop` uses the image's [default hotspot and crop](../../guides/images-and-media/images.md#defaults-on-the-asset) from the media library.
- `accept` is a comma-separated list of MIME types or patterns (`image/svg+xml,image/png`, `video/*`).
- `maxSize` is the largest file in bytes (`5242880` = 5 MB). Larger assets fail validation with `asset_too_large`. The Studio refuses them before uploading, and uploads with `?maxSize=` get `413 asset_too_large`.

### Image points

`options.points` adds numbered points to an image: each one links a spot on the picture to a document or a URL, for a lookbook or a shoppable photo. The guide is [Image points](../../guides/images-and-media/images.md#image-points).

```json
{ "name": "photo", "type": "image",
  "options": { "hotspot": true, "points": { "to": [{ "type": "product" }], "max": 8 } } }
```

`points` is `true` or an object:

- `to`: the document types a point may reference, like a reference field's `to`. Left out, a point may reference any document type of the project.
- `links`: `false` allows references only, no URLs (it needs `to`). Default `true`.
- `max`: the most points an image may have.
- `weak`: `true` stores weak references, so a point never blocks deleting its target.

Stored value (on the image, next to `hotspot` and `crop`):

```json
{
  "_type": "image",
  "asset": { "_type": "reference", "_ref": "image-…-1600x1000-jpg" },
  "points": [
    { "_type": "imagePoint", "_key": "a1", "x": 0.42, "y": 0.61,
      "ref": { "_type": "reference", "_ref": "linen-shirt" }, "label": "Linen shirt" },
    { "_type": "imagePoint", "_key": "b2", "x": 0.7, "y": 0.3, "href": "https://example.com/hat" }
  ]
}
```

- `x` and `y` are fractions 0–1 of the **original** image, from its left and top edges. The crop and the hotspot do not move them; the website maps them onto the picture it shows (`imagePoints` in [`separe/image`](../sdk/media-and-rich-text.md#image-points)).
- Each point has a `ref` or an `href`, not both. `href` is an `http(s)` URL or a path (`/sale`). A point with only a `label` is allowed (a note on the picture).
- `label` is a string, or a localized object (`{ "en": "…", "de": "…" }`).
- On write, `_type` and `_key` are added, `x` and `y` are rounded to four places, a `ref` given as an id string becomes a reference, and `drafts.` is taken off its id.
- A point's reference is a reference like any other: it shows in backlinks (`get_backlinks`), and a published document that a point references cannot be deleted (`409 reference_integrity`) unless the option has `weak: true`.
- Checks: `invalid_image_point` (with a hint that has the shape), `too_many_image_points`, and the reference checks of a reference field (`reference_missing`, `reference_type`). Points on an image field without the option warn `unknown_field`.
- Query the targets with `->`:

  ```groq
  *[_id == $id][0]{ photo{..., "points": points[]{ _key, x, y,
    "label": coalesce(separe::locale(label, $lang), separe::locale(ref->title, $lang)),
    "href": coalesce(href, separe::url(ref, $lang)),
    "product": ref->{ title, price } } } }
  ```

- **TypeScript:** `separe typegen` types the field as `SepareImage & { points?: SepareImagePoint<"product">[] }`, and query types follow the projection.
- **Agents** write points with the normal write tools; the schema digest of `get_schema` shows the shape. The AI action `points` (`run_agent_action`) suggests points from the image ([AI actions](../../guides/ai-agents.md#actions)).

## block (Portable Text)

```json
{ "name": "body", "type": "array", "of": [
  { "type": "block", "options": { "styles": ["normal", "h2", "h3", "blockquote"], "lists": ["bullet"] } },
  { "type": "image", "name": "inlineImage" }
] }
```

- `block` is only valid as an array member. The array then stores standard [Portable Text](https://portabletext.org), so `@portabletext/react` and other renderers work unchanged.
- Block objects are the other members of `of`. The editor previews each as what it is, and anything else as a card from the type's `preview.select` ([Article blocks](../../guides/content-modeling/rich-text.md#article-blocks)).
- Inline objects are members of the block's own `of` (`{ "type": "block", "of": [{ "type": "footnote" }] }`). They show as chips in the text. The built-in `mention` member mentions another document ([Mentions and internal links](#mentions-and-internal-links)).
- Studio plugins can supply their own previews ([`portableTextBlocks`](../plugin-api/studio.md#portable-text-blocks)). The website renders blocks with its own components ([Rendering custom blocks](../../guides/frontend-integration.md#rendering-custom-blocks)).
- Default styles: `normal`, `h1`, `h2`, `h3`, `h4`, `blockquote`. Default lists: `bullet`, `number`. Decorators: `strong`, `em`, `code`, plus a `link` annotation with `href`.
- `options.links` sets the link kinds ([Mentions and internal links](#mentions-and-internal-links)). `marks` and `annotations` are not block settings and are refused.
- On write, a field that holds Portable Text also accepts a **Markdown string**, or an array mixing strings and blocks. Headings, quotes, lists, `**strong**`, `*em*`, `` `code` ``, `~~strike~~` and `[links](url)` are converted. Marks nest: `**[text](url)**` is a bold link.

## Mentions and internal links

A `block` member can let the text **mention** documents and **link** to them:

```json
{ "name": "body", "type": "array", "of": [
  { "type": "block",
    "of": [{ "type": "mention", "to": [{ "type": "post" }, { "type": "author" }] }],
    "options": { "links": { "internal": { "to": [{ "type": "post" }, { "type": "page" }] } } } }
] }
```

On a Notion-style type, [`editor.mentions`](types.md#document-mode) adds both for you.

**The `mention` member.** Only valid in a `block` member's `of`.

- `to` lists the target types. `options.filter` and `options.filterParams` narrow the Studio's picker, as on `reference`.
- Stored as an inline item of the block:

  ```json
  { "_type": "mention", "_key": "m1", "_ref": "post-hello-world", "_weak": true, "block": "k3f2" }
  ```

- `_ref` is a published id. On write, a `drafts.` id is stripped and `_weak: true` is set.
- **No title is stored.** Read it with `@->title`.
- `block` is optional: the `_key` of one block of the target.

**`options.links`.** The link kinds of the block:

- **`internal`**: `{ "to": [...], "filter"?: "…" }` turns on links to documents of these types. `true` allows any type. Default: off.
- **`external`**: `false` turns links to URLs off. Default: on. Turning both off is refused.

A link to a document is an annotation (`markDefs`), in the shape of the [`link`](#link) field's internal kind:

```json
{ "_type": "link", "_key": "l1", "kind": "internal", "block": "k3f2",
  "reference": { "_type": "reference", "_ref": "post-hello-world", "_weak": true } }
```

A link to a URL stays `{ "_type": "link", "_key": "l2", "href": "https://example.com" }`, so renderers that only know `href` keep working.

**Markdown.** Both have a Markdown form, read on write and written by `get_document { format: "text" }`:

```markdown
See @[Hello world](doc:post-hello-world) and [the pricing page](doc:page-pricing#plans).
```

- `@[Title](doc:<id>)`: a mention. The title is not stored.
- `[text](doc:<id>)`: a link to a document. `#<key>` after the id names one block.

**Validation.**

- `reference_type` (error): the target is not one of the types in `to`.
- `reference_missing` (warning): the target does not exist. Mentions and links to documents are weak references: they never block unpublishing or deleting the target.
- `block_missing` (warning): `block` is not the `_key` of a block in the target.
- `unknown_member_type` (error): a mention in a block without a `mention` member.
- `link_kind_not_allowed`: a link to a document in a block without `options.links.internal` (a warning; the Studio cannot edit it there), or a link to a URL with `external: false` (an error).

**Reading.** References inside rich text count like any other: `references()`, `->` and [backlinks](../http-api/documents.md#backlinks) see them. Resolve titles and URLs in the query: the projection is in [GROQ-lite: Projections](../groq-lite.md#projections) and [Frontend integration](../../guides/frontend-integration.md#mentions-and-links-to-documents).

`get_schema` writes the targets on the field: `body:portableText [mentions → post, author] [links → post, page]`.

**People.** `people: true` on the `mention` member lets the text mention people too. Without `to`, only people:

```json
{ "type": "block", "of": [{ "type": "mention", "people": true }] }
```

- Stored as `{ "_type": "mention", "_key": "m7", "user": "<user id>" }`: the user id only, never a name or an email. An id has letters, digits, `_`, `.` and `-`; anything else is `type_mismatch`.
- On write, `"user:<id>"`, `{ "user": { "id": "<id>" } }` and Markdown `@[Name](user:<id>)` are accepted. A `name` sent along is dropped.
- Notion-style page bodies take people by default ([`editor.mentions`](types.md#document-mode); `{ "people": false }` turns it off).
- Saving text that adds a mention notifies the person once ([Mentions of people](../../guides/notion-style-pages/connected-pages.md#mentions-of-people)).
- Validation:
  - `unknown_member_type` (error): the member has no `people: true`, or it takes only people and the item is a document mention;
  - `user_missing` (warning): no such member;
  - `mention_no_access` (warning): a member who cannot read the document. Nobody is notified.
- Readers without `content:read` in the dataset get `"user": null`. GROQ does not resolve a person mention; `get_document { format: "text" }` names them.
- `get_schema` writes `[mentions → people]` on the field.

In TypeScript, `separe/schema` exports `MentionMember`, `BlockLinks`, `MentionValue`, `PersonMentionValue`, `InternalLinkValue` and `InverseOption`. Typegen writes `SepareMention`, `SeparePersonMention` and `SepareInternalLink`.

## Synced blocks

A `syncedBlock` member shows the rich-text body of another document, the original, in the field ([Synced blocks](../../guides/notion-style-pages/connected-pages.md#synced-blocks)). Only valid in an array that has a `block` member:

```json
{ "name": "body", "type": "array", "of": [
  { "type": "block" },
  { "type": "syncedBlock", "to": [{ "type": "snippet" }] }
] }
```

- `to` lists the types of originals. Each needs a rich-text field: its `editor.body`, else its first Portable Text field.
- Stored as a block. A `drafts.` id is stripped. Nothing of the original is stored.

  ```json
  { "_type": "syncedBlock", "_key": "s1", "_ref": "snippet-support-contacts", "_weak": true }
  ```

- Resolve it with `@->`:

  ```groq
  body[]{ ..., _type == "syncedBlock" => { "content": @->body } }
  ```

- Validation: `reference_missing` (a warning, the reference is weak) and `synced_block_cycle` (an error).
- Typegen writes `SepareSyncedBlock<"snippet">`.

## gallery, code and table

```json
{ "name": "body", "type": "array", "of": [
  { "type": "block" },
  { "type": "gallery", "options": { "maxSize": 5000000 }, "validation": { "max": 12 } },
  { "type": "code", "options": { "languages": ["typescript", "sh"] } },
  { "type": "table" },
  { "type": "embed" }
] }
{ "name": "photos", "type": "gallery", "fields": [{ "name": "credit", "type": "string" }] }
```

The article blocks work as a field, and as a member of an array or of Portable Text (where they are block objects). Their values keep the shapes of Sanity's community plugins, so code written for those reads them unchanged.

- **`gallery`**:
  - `images` is an array of image values: `asset`, `alt`, `caption`, `hotspot`, `crop`, and the gallery's own `fields`.
  - `display` is `grid` (the default, left out) or `carousel`.
  - `min` / `max` rules count the images.
  - On write, a list of asset ids (or one id) becomes a gallery of those images, and `display: "slider"` is read as `carousel`.
  - Image checks are the same as for `image` fields (`asset_missing`, `asset_type`, `asset_too_large`, `alt_text_missing`).
  - `options.hotspot: true` gives each image **Focal point and crop** in the Studio. Each image's `hotspot` (`x`, `y`, `width`, `height`) and `crop` (`top`, `bottom`, `left`, `right`) are fractions 0–1. A bad one fails with `invalid_hotspot_crop`. Values are kept and checked with the option off too ([Focal points in a gallery](../../guides/images-and-media/images.md#focal-points-in-a-gallery)).
- **`code`**: the value of `@sanity/code-input`. See [The code field](#the-code-field).
- **`table`**: the value of `@sanity/table`, plus `caption` and `headerRow` (the first row is the header).
  - On write, rows may be arrays of strings, and numbers become strings.
  - A Markdown table, or tab-separated text pasted from a spreadsheet, becomes rows. A Markdown table with a separator line sets `headerRow`.
  - Rows of different lengths warn `table_uneven_rows`.

**Name clashes.** A schema object type with the same name (`{ "name": "gallery", "type": "object", … }`) wins over the built-in type everywhere: validation, normalization, typegen, the agent digest and the Studio. Rename your type when you want the built-in one.

**TypeScript** (`separe typegen`):

- `SepareGallery`, or `SepareGallery<{ credit?: string }>` with extra image fields;
- `SepareCode`, or `SepareCode<"typescript" | "sh">` with a language list;
- `SepareTable` and `SepareTableRow`.

**Websites** render them with their own components, or with the dependency-free serializers in [`separe/portable-text-blocks`](../sdk/media-and-rich-text.md#article-blocks) (Markdown and HTML).

**The Studio inputs** are described in [Article blocks](../../guides/content-modeling/rich-text.md#article-blocks).

### The code field

A `code` field holds a snippet with its language. The field and the Portable Text block store the same value, so content moves between them:

```ts
defineField({
  name: 'example',
  type: 'code',
  options: {
    languages: ['typescript', 'tsx', { title: 'Shell', value: 'sh' }],
    language: 'typescript',
    withFilename: true,
  },
})
```

The stored value:

```json
{ "_type": "code", "code": "npm run dev", "language": "sh", "filename": "run.sh", "highlightedLines": [1] }
```

Options:

- **`languages`**: the languages in the Studio's picker, as names or `{ title, value }`. Other languages fail `not_in_list`. Without it, the picker lists common languages and any language is accepted. Sanity's name, `languageAlternatives`, works too.
- **`language`**: the default language. A value written without a language gets it. It must be in `languages` when both are set.
- **`withFilename`**: shows a filename input in the Studio. A stored filename is always shown.

On write:

- A plain string is the code. A Markdown fence (`` ```ts … ``` ``) also sets the language.
- Languages are lower-cased and common aliases are mapped: `js` → `javascript`, `ts` → `typescript`, `bash` and `shell` → `sh`, `yml` → `yaml`.
- `highlightedLines` holds 1-based line numbers. The string `"2, 4-6"` is accepted.
- A highlighted line past the end of the code is kept and warns `code_line_out_of_range`.

Render it on a website with `<Code>` from [`separe/react`](../sdk/media-and-rich-text.md#code-blocks-in-react) or with `codeToHTML` from `separe/portable-text-blocks`. Both work for the field and for the block.

## color and json

```json
{ "name": "brandColor", "type": "color", "options": {
  "palette": ["#4f46e5", { "value": "#16a34a", "title": "Green" }], "paletteOnly": true
} }
{ "name": "extra", "type": "json" }
```

- `color` accepts `ff8800` without `#` on write.
- `json` stores any value without validation. It is useful for data you render as-is.

## range

```json
{ "name": "rating", "type": "range", "options": { "min": 0, "max": 10, "step": 0.5, "append": "★" } }
```

A slider with a number box.

- Values outside `min`…`max` fail with `min` / `max`.
- Values off the step grid fail with `step`.
- A numeric string (`"7.5"`) is accepted on write.

## embed

```json
{ "name": "video", "type": "embed", "options": { "providers": ["youtube", "vimeo"] } }
```

Store the URL. The Studio fills the preview with `POST /v1/projects/:projectId/embed/resolve` ([HTTP API](../http-api/schema-and-structure.md#field-types-embeds-and-geocoding)). A plain URL string is accepted on write.

`html` comes from the provider. Sanitize or sandbox it when you render it.

Known providers:

- video and audio: `youtube`, `vimeo`, `spotify`, `soundcloud`;
- social posts: `x`, `instagram`, `facebook`, `tiktok`, `threads`, `bluesky`, `linkedin`, `pinterest`, `reddit`, `mastodon` (any instance).

Any other page is read for oEmbed discovery and OpenGraph tags, and its provider is its host name.

`options.providers` takes provider ids, host names and the preset `social` (every social network):

```json
{ "name": "post", "type": "embed", "options": { "providers": ["social"] } }
```

Social posts store a snapshot next to the URL: `text` (an excerpt of at most 500 characters), `authorName`, `authorHandle`, `authorUrl`, `publishedAt`, `thumbnailUrl` and `postId`. Websites render it as a card, and load the original on click with `separe/embed` ([Social embeds](../../guides/social-embeds.md)).

The thumbnail is the provider's oEmbed thumbnail: `thumbnailUrl`, hosted by the provider, with `thumbnailWidth` and `thumbnailHeight` in pixels when the provider gives a size. A refresh replaces it.

Previews go stale. These re-resolve embeds fetched more than 30 days ago (`olderThanDays`) or never resolved, and save them in place:

- `POST /v1/projects/:projectId/embeds/refresh`;
- `call_api` on that route, for agents;
- the CLI, for cron:

  ```bash
  npx separe-server embeds refresh --project <id>
  ```

Agents resolve a URL before writing it with `resolve_embed`, and coordinates for `geopoint` fields with `geocode_address`.

## video

```json
{ "name": "intro", "type": "video", "options": { "external": ["youtube", "vimeo", "mux"] } }
```

A video holds an uploaded file or an external source, never both.

- The Studio uploads into the media library, captures a poster frame in the browser and adds WebVTT tracks.
- The server never transcodes. It stores the file and serves it with Range requests.

```json
{
  "_type": "video",
  "asset": { "_type": "reference", "_ref": "file-3f2a…-mp4" },
  "poster": { "_type": "image",
    "asset": { "_type": "reference", "_ref": "image-9c1e…-1280x720-webp" } },
  "posterTime": 4.2,
  "duration": 83.5, "width": 1920, "height": 1080, "codec": "h264", "mimeType": "video/mp4",
  "tracks": [
    { "_type": "videoTrack", "_key": "k1", "kind": "subtitles", "lang": "en", "default": true,
      "asset": { "_type": "reference", "_ref": "file-77b0…-vtt" } }
  ],
  "alt": "A product tour of the Studio",
  "muted": true, "autoplay": true, "loop": true
}
```

- **`asset`**: the uploaded video, a file asset. `options.accept` defaults to `video/*`.
- **`url`**: an external source, allowed by `options.external`. `provider` is set from the URL on write: `youtube`, `vimeo`, `mux` (`stream.mux.com`), `hls` (a `.m3u8` playlist) or `url` (a video file).
- **`embed`**: for YouTube and Vimeo, the resolved preview from the same resolver as the [embed](#embed) field. Stale previews refresh with the embeds.
- **`transcript`**: the transcript of an uploaded video, in the shape and at the WebVTT address of the [audio field's](#audio). It serves as the video's captions, next to `tracks`.
- **`poster`**: an image value. The Studio stores a captured frame as an image asset and its time in `posterTime`. Its alt text is not required.
- **`duration`**, **`width`**, **`height`**, **`codec`**, **`mimeType`**: what the server read from the file header or the browser read while playing. `upload_asset` returns them in `videoValue`.
- **`tracks`**: WebVTT files (`text/vtt`), one per `kind` and `lang`. `kind` is `subtitles`, `captions`, `descriptions` or `chapters`. `lang` is a language tag (`en`, `pt-BR`), and `srclang` is accepted for it.
- **`alt`** and **`description`**: the accessible name and a longer text.
- **`autoplay`**, **`muted`**, **`loop`**, **`controls`**, **`playsInline`**: hints for the website's player. `controls` and `playsInline` default to on. Autoplay without `muted` warns, because browsers block it.

`options.external` is `false` by default: uploads only. `true` allows every provider, and a list allows only those.

On write, a `file-…` asset id string becomes an upload, and an http(s) URL string becomes an external source.

- Read the playable URL, the poster and the tracks with `separe::videoSrc()`, `separe::videoPoster()` and `separe::videoTracks()` ([GROQ-lite](../groq-lite.md#video-urls)).
- Websites render the value with `separe/video` or `<Video>` from `separe/react` ([Images and media: Video](../../guides/images-and-media/video-and-audio.md#video)).

## audio

```json
{ "name": "episode", "type": "audio", "options": { "maxDuration": 3600, "cover": true } }
```

An audio field holds one uploaded audio file. As for video, the server stores the file as it is and serves it with Range requests.

```json
{
  "_type": "audio",
  "asset": { "_type": "reference", "_ref": "file-5d0c…-mp3" },
  "title": "Episode 12: Structured content",
  "description": "Show notes…",
  "cover": { "_type": "image",
    "asset": { "_type": "reference", "_ref": "image-9c1e…-1400x1400-jpg" } },
  "duration": 1450.2, "mimeType": "audio/mpeg", "codec": "mp3",
  "chapters": [
    { "_type": "audioChapter", "_key": "c1", "start": 0, "title": "Intro" },
    { "_type": "audioChapter", "_key": "c2", "start": 95, "title": "The interview" }
  ]
}
```

- **`asset`**: the audio file, a file asset. `options.accept` defaults to `audio/*`, so a video file is refused (`asset_type`).
- **`title`** and **`description`**: the name the player and the website show, and show notes.
- **`cover`**: an image value (artwork). Its alt text is not required. `options.cover: false` (default `true`) hides it in the Studio, and a cover then warns (`audio_cover_disabled`).
- **`duration`**, **`mimeType`**, **`codec`**: what the server read from the file header (or the browser, when the header has no duration). `upload_asset` returns them in `audioValue`.
- **`chapters`**: `{ start, title }`, `start` in seconds. On write, a time string such as `"12:30"` or `"1:02:03"` becomes seconds.
- **`transcript`**: the transcript, times in seconds ([Transcripts](../../guides/images-and-media/video-and-audio.md#transcripts)).

  ```text
  { _type: "audioTranscript", text, lang?, segments?: [{ _key, start, end, text }] }
  ```

  - **Transcribe** in the Studio and the MCP tool `transcribe_asset` fill it. It stays editable.
  - Search indexes its text. It is served as WebVTT:

    ```http
    GET /p/<project>/v1/transcripts/<dataset>/<id>.vtt?field=<path>
    ```

  - A segment needs `start ≤ end` and its `text`, and `lang` is a language tag (`invalid_audio_transcript`).

Options:

- `accept`: MIME types or extensions, audio only (`audio/*`, `audio/mpeg`, `.mp3`).
- `maxSize`: the largest file in bytes (`asset_too_large`).
- `maxDuration`: the longest audio in seconds. It is checked against the duration the server read from the file (`audio_too_long`), with half a second of slack for rounding.

On write, a `file-…` asset id string becomes `{ "_type": "audio", "asset": … }`, and a cover `image-…` id becomes an image value.

- Read the file with `asset->url` and `asset->mimeType`, and the cover with `separe::imageUrl(cover, { "w": 600 })`.
- Websites render the value with `separe/audio` ([Images and media: Audio](../../guides/images-and-media/video-and-audio.md#audio)).

## link

```json
{ "name": "cta", "type": "link", "to": [{ "type": "page" }],
  "options": { "kinds": ["internal", "external", "email"], "text": "required" } }
```

| `kind` | Needs | Rendered by `separe::href` |
|---|---|---|
| `internal` | `reference` (+ optional `anchor`) | the target's URL in `$lang` (URL routing), `null` when it has none |
| `external` | `href`: an http(s) URL or a path starting with `/` | `href` |
| `email` | `href`: an address | `mailto:…` |
| `phone` | `href`: a number | `tel:…` (digits and `+`) |
| `file` | `reference` to a file asset | the asset URL |
| `anchor` | `anchor`: an element id | `#…` |

On write:

- Plain strings are accepted and typed by their form: `"https://…"`, `"/about"`, `"mailto:…"`, `"hi@example.com"`, `"tel:…"`, `"#contact"`.
- `{ "url": … }`, `{ "title": … }` and `{ "_ref": … }` are mapped to `href`, `text` and `reference`.

**Weak links.** `"weak": true` on the field stores internal and file links as weak references (`reference._weak: true`), like a weak [reference](field-types.md#reference). The target can then be unpublished or deleted, and validation reports a missing target as a `reference_missing` warning. The [Menus plugin](../../guides/menus.md) links its items this way:

```json
{ "name": "link", "type": "link", "weak": true, "options": { "text": "none" } }
```

Query a link's URL with `separe::href`:

```groq
*[_type == "page"][0]{ "cta": { "href": separe::href(cta, $lang), "text": cta.text } }
```

## user

```json
{ "name": "owner", "type": "user", "options": { "roles": ["editor", "admin"] } }
```

Stores `{ "_type": "userRef", "id": "<user id>" }`, or an array of them with `multiple`. A plain id is accepted on write.

- Values only hold the id.
- With the [profiles module](../../guides/profiles.md#profiles-in-groq), `->` on the value returns the person's public profile: `owner->{ name, slug }`. It is `null` when the profile is not public or the module is off, so anonymous readers never see a name the person did not publish, and never an email.
- Non-members produce a `user_missing` warning, and other roles `user_role_not_allowed`.

## time

```json
{ "name": "opens", "type": "time", "options": { "step": 15 } }
```

- The value is `"HH:mm"` in 24-hour time, or `"HH:mm:ss"` with `options.seconds`.
- `"9:30"` and `"9:30 pm"` are normalized on write.
- `min` / `max` rules compare as strings.

## geopoint

```json
{ "name": "location", "type": "geopoint", "options": {
  "search": true, "defaultCenter": { "lat": 48.14, "lng": 17.11 }, "defaultZoom": 13
} }
```

- `address` and `zoom` are optional.
- `"48.14, 17.11"`, `{ "latitude", "longitude" }`, a GeoJSON `Point` and numeric strings are accepted on write.
- `options.search` turns on address search in the Studio (`GET /v1/geocode?q=`).

`options.geometry` makes the field a map of more than one point. Every geometry except `point` stores a GeoJSON geometry, with positions as `[longitude, latitude]`:

- **`point`** (default): `{ "_type": "geopoint", "lat", "lng", … }` as above.
- **`points`**: `{ "type": "MultiPoint", "coordinates": [[17.10, 48.14], …] }`, at least one position.
- **`line`**: `{ "type": "LineString", "coordinates": [[17.10, 48.14], [17.12, 48.15]] }`, at least two positions.
- **`polygon`**: a GeoJSON `Polygon`. The outer ring comes first, holes after it. Each ring is closed (it ends where it starts) and has at least four positions.

  ```json
  { "type": "Polygon",
    "coordinates": [[[17.10, 48.14], [17.12, 48.14], [17.12, 48.16], [17.10, 48.14]]] }
  ```

- **`any`**: one `Point`, `MultiPoint`, `LineString` or `Polygon`.

```json
{ "name": "area", "type": "geopoint", "options": {
  "geometry": "polygon",
  "bounds": { "west": 16.8, "south": 47.9, "east": 17.4, "north": 48.4 }
} }
```

- On write, a list of `{ "lat", "lng" }` becomes the field's shape, a GeoJSON `Feature` is unwrapped, and open rings are closed.
- A value holds at most 10,000 positions.
- `options.bounds` (`{ west, south, east, north }` in degrees) limits the Studio's map. Positions outside it fail with `outside_bounds`.
- A polygon hole lies inside the outer ring and does not cross it or overlap another hole. The Studio edits holes like the outline: [Cut holes in an area](../../guides/maps.md#cut-holes-in-an-area).
- Other shape problems, holes included, are `invalid_geometry`.

The Studio, the map style and rendering on a website: [Maps](../../guides/maps.md).

## country

```json
{ "name": "country", "type": "country", "options": { "priority": ["SK", "CZ", "AT"] } }
{ "name": "region", "type": "country",
  "options": { "countries": ["SK", "CZ", "AT", "HU", "PL"] } }
{ "name": "markets", "type": "array",
  "of": [{ "type": "country", "options": { "exclude": ["RU", "BY"] } }] }
```

The stored value is the ISO 3166-1 alpha-2 code in upper case, never the name:

```json
{ "country": "SK", "markets": ["SK", "CZ", "DE"] }
```

Options:

- `options.countries`: an allow-list of codes. Empty or absent: every country.
- `options.exclude`: codes to leave out.
- `options.priority`: codes shown first in the Studio's picker, in this order, above a separator.

Each option is a list of upper-case alpha-2 codes. An unknown code, or a lowercase or alpha-3 one, fails meta-validation with the code to write instead.

On write:

- `"sk"`, `"SVK"` (alpha-3), `"703"` (numeric) and the English name `"Slovakia"` become `"SK"`.
- Arrays of country are normalized item by item.
- A code that is not in the table fails `invalid_country`. The `hint` says what to send.
- A code outside `options.countries`, or listed in `options.exclude`, fails `country_not_allowed`. The `hint` says which codes the field allows.

The table has the 249 assigned ISO 3166-1 codes plus `XK` (Kosovo), a user-assigned code. Its alpha-3 code is `XKX` and it has no numeric code.

A website shows the name in the page's language with `countryName(code, locale)` from [`separe/countries`](../sdk/media-and-rich-text.md#countries).

Typegen writes a `CountryCode` union of every code, or a union of the allowed codes when the field has `options.countries` or `options.exclude`. The JSON Schema export uses the same enums.

Query by the code:

```groq
*[_type == "store" && country == "SK"]
*[_type == "store" && country in ["SK", "CZ"]]
*[_type == "product" && "DE" in markets]
```

## message

```json
{ "name": "note", "type": "message", "options": { "tone": "warning" },
  "description": "Fill the **CTA** only on landing pages." }
```

Shown to editors, never stored or validated.
