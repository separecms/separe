---
updated: 2026-12-23
---

# Media library: images

Use images in documents and render them at the size and crop you need: alt text, transform parameters, presets, hotspot and crop, and the image URL builder.

In the Studio: [Edit an image, alt text and focus point](../../manual/edit-an-image.md).

The other pages of this guide are listed on [Media library](../images-and-media.md).

The `curl` examples use these variables. The token needs `assets:write` for uploads and edits:

```bash
export SEPARE=http://localhost:4400   # the server
export PROJECT=<project id>
export TOKEN=<token>
```

**On this page**

- [Using assets in documents](#using-assets-in-documents)
- [Alt text](#alt-text)
- [Transform parameters](#transform-parameters)
- [Named presets](#named-presets)
- [Hotspot and crop](#hotspot-and-crop)
- [The image URL builder](#the-image-url-builder)
- [Image points](#image-points)
- [Placeholders and colours](#placeholders-and-colours)

## Using assets in documents

An `image` field stores a reference to the asset plus per-use data:

```json
{
  "mainImage": {
    "_type": "image",
    "asset": { "_type": "reference", "_ref": "image-0b762e3a6f64678a26983ba045e271679b14e55b-1200x800-png" },
    "hotspot": { "x": 0.5, "y": 0.35, "width": 0.4, "height": 0.4 },
    "crop": { "top": 0, "bottom": 0.1, "left": 0.05, "right": 0.05 },
    "alt": "Our team at the 2026 offsite"
  }
}
```

When writing, the asset id alone is enough. The server expands it:

```json
{
  "actionType": "sanity.action.document.edit",
  "publishedId": "about",
  "patch": {
    "set": { "mainImage": "image-0b762e3a6f64678a26983ba045e271679b14e55b-1200x800-png" }
  }
}
```

To limit what a field takes, set `options.accept` and `options.maxSize`:

```json
{ "name": "brochure", "type": "file", "options": { "accept": "application/pdf", "maxSize": 5242880 } }
```

- **`options.accept`** restricts the types, for example `"image/svg+xml,image/png"` or `"video/*"`. A mismatch fails validation with `asset_type`.
- **`options.maxSize`** limits the file size in bytes. It works on `image` and `file`, also as members of an array. A larger asset fails validation with `asset_too_large`, whoever wrote the document (Studio, API or agent).
- **Deleting.** Because the field references the asset, an asset in use cannot be deleted without `force`.
- **Featured image.** A type's `featuredImage` names its presentation image, shown at the top of the editor, in lists and as the SEO share image. See [Featured image](../content-modeling/fields.md#featured-image).

### The media chooser in rich text

In a Portable Text field, an image, gallery, video, audio or file block starts with a chooser. The slash menu (**/Image**, **/Gallery**, **/Video**, **/Audio**, **/File**), **+ Insert** and the block handle's **+** all open it.

- **Upload** picks files from the computer. You can also drop them on the chooser.
- **Choose from library** opens the media picker, with its search, folders and sources.
- **Paste a link** shows for a video block that takes links (`options.external`).
- A gallery takes several images at once.

The block is added with the chosen file, at the line you were on. Close the chooser and nothing is added: no empty block is left behind. An empty media block (from Markdown or an agent) shows a **Choose** button that opens the same chooser.

Files uploaded into a private document are private files ([Private document files](other-files-and-privacy.md#other-files)), whether they come through the chooser, a dropped or pasted file, a field's own uploader or **Upload new** in the library picker.

A file block shows its name, kind and size with a download link. An audio block shows a player. On a website, `toHTML` renders a file block as a download link when the query projects its asset ([Notion's basic blocks](../frontend-integration.md#notions-basic-blocks)).

### Galleries

The `gallery` type holds several images. Each is a full image value with alt text and a caption, and with focal points on, a hotspot and crop. The gallery has a display choice for the website: `grid` (the default) or `carousel`. It works as a field and as a Portable Text block ([Article blocks](../content-modeling/rich-text.md#article-blocks)), and a page builder can list it as a section.

The field:

```json
{
  "name": "photos",
  "type": "gallery",
  "options": { "maxSize": 5242880 },
  "validation": { "max": 12 }
}
```

A value:

```json
{
  "photos": {
    "_type": "gallery",
    "display": "carousel",
    "images": [
      {
        "_type": "image",
        "_key": "a1",
        "asset": { "_type": "reference", "_ref": "image-…" },
        "alt": "The stage",
        "caption": "Opening talk"
      }
    ]
  }
}
```

- **Agents** can send just the asset ids. The server builds the gallery:

  ```json
  { "photos": ["image-…", "image-…"] }
  ```

- **Alt text** works as for single images. An image without its own `alt` inherits the media library's, and `separe::imageAlt(@, $lang)` resolves it in queries:

  ```groq
  photos{ display, images[]{..., "alt": separe::imageAlt(@, $lang)} }
  ```

- **In the Studio**, the gallery uploads several files at once, picks from the media library (with its sources), sorts by drag, and edits alt text and captions. In a Portable Text field, you can also drop image files on the text to create one.
- **Sanity's own shape**, an array of images with `options.layout: "grid"`, gets the same grid editor.

#### Focal points in a gallery

A gallery added in the Studio's type builder starts with them on, like a new image field. In code, turn them on with `options.hotspot`:

```json
{ "name": "photos", "type": "gallery", "options": { "hotspot": true } }
```

In a Portable Text field, set it on the member:

```json
{
  "name": "body",
  "type": "array",
  "of": [{ "type": "block" }, { "type": "gallery", "options": { "hotspot": true } }]
}
```

- **Each image** then stores its own `hotspot` and `crop`, the shapes of an image field ([Hotspot and crop](#hotspot-and-crop)):

  ```json
  {
    "_type": "image",
    "_key": "a1",
    "asset": { "_type": "reference", "_ref": "image-…" },
    "hotspot": { "x": 0.7, "y": 0.35, "width": 0.3, "height": 0.3 },
    "crop": { "top": 0, "bottom": 0.1, "left": 0, "right": 0 }
  }
  ```

- **An image without its own** uses the media library's [default](#defaults-on-the-asset), exactly like an image field.
- **In the Studio**, each image has **Focal point and crop**: on the tile, on the row of the list view, and in its details.
  - The details show the state: "Focal point 70% × 35%", "· library default" when it comes from the media library, or "No focal point set".
  - **Use library default** removes the image's own values.
  - Every tile is cut around its focal point, as the website cuts it. Tiles with their own focal point carry a small focus mark.
- **Turning it off** hides the editor only. Stored values are kept and still delivered.
- **Checks.** Values are fractions 0–1, a crop must leave some area, and a bad value fails validation with `invalid_hotspot_crop`. An image field's own `hotspot` and `crop` are checked the same way.
- **Sanity's grid** (an array of images with `options.layout: "grid"`) reads the member's own `options.hotspot`.

On the website nothing extra is needed. A gallery image is an image value, so the URL builder applies its crop and focal point:

```ts
photos.images.map((img) => urlFor(img).width(400).height(400).fit('crop').url())
```

In a query, `separe::imageUrl` takes gallery images too:

```groq
*[_id == $id][0]{
  "photos": photos.images[]{
    _key, caption,
    "src": separe::imageUrl(@, { "w": 400, "h": 400, "fit": "crop" })
  }
}
```

Agents set one image's focal point with a patch on its `_key`:

```json
{
  "set": {
    "photos.images[_key==\"a1\"].hotspot": { "x": 0.7, "y": 0.35, "width": 0.3, "height": 0.3 }
  }
}
```

## Alt text

Alt text lives in two places, and the field wins:

1. **On the asset**, once for every use: `altText` in the default locale, and `altTextI18n` (`{ "de": "…", "fr": "…" }`) in the others. Set it in one of these ways:
   - on the file's page;
   - with `PATCH /assets/:dataset/:assetId`;
   - with `update_assets` over MCP (`set: { altText }`);
   - with `altText` on upload.
2. **On the image field**, for one document: the `alt` sub-field you declare on the image. A non-empty `alt` overrides the asset's alt text for that document. An empty one inherits it.

   ```json
   "fields": [{ "name": "alt", "type": "string" }]
   ```

Inheritance is resolved when you read, not copied on write. Fixing an asset's alt text later fixes every document that leaves its own empty, in every language.

To render the right text on a website, resolve it in the query:

```groq
*[_type == "post" && slug.current == $slug][0]{
  title,
  "mainImage": mainImage{..., "alt": separe::imageAlt(@, $lang)},
  "body": body[]{..., _type == "inlineImage" => { "alt": separe::imageAlt(@, $lang) }},
  "gallery": gallery[]{..., "alt": separe::imageAlt(@, $lang)}
}
```

With [document-level translations](../localization.md), pass the document's own language (`_lang`, or `$contentLang` in the Next.js helpers) instead of the page language. Decorative images, such as a hero background behind a headline, keep `alt=""` on the website whatever the asset says.

### Where alt text shows

- **Studio, image field.** While the field's `alt` is empty, it shows the inherited text marked **From the media library**, with an **Override** button.
  - Typing overrides it for this document. Clearing the input, or **Use the library's alt text**, inherits again.
  - The inherited text follows changes to the asset live, in the document's language with fallback to the default locale.
  - Galleries flag only images that have neither their own alt nor the library's.
- **Validation.** A `required` rule on an image's `alt` sub-field is met by the asset's alt text: its default `altText`, or `altTextI18n` in the document's language (`_lang`).
  - An image whose asset has no alt text still needs one in the field. The issue is `alt_text_missing` at the `alt` path, and the schema's `message` is kept.
  - Images without a required `alt` field follow the project's [alt text policy](../images-and-media.md#media-settings).
- **Queries.** `separe::imageAlt(image, $lang)` returns the field's `alt`, else the asset's `altTextI18n[$lang]`, the language's [fallbacks](../localization.md), then `altText`. It returns `null` when there is none. It takes an image field, a dereferenced one or an asset id ([GROQ-lite](../../reference/groq-lite.md#image-alt-text)).
- **Raw values.** `mainImage.alt` is only the field's own text. `mainImage.asset->altText` is only the asset's default. Use `separe::imageAlt()` for what a website should render.
- **MCP.** `get_document` returns the raw field, so an inherited alt is absent. `upload_asset` writes `altText` on the asset and returns an `imageValue` without `alt`. `query` with `separe::imageAlt()` shows the resolved text.
- **SEO plugin.** The alt check counts an image as described when the field or the asset has alt text.

## Transform parameters

Add transform parameters to an image URL:

```text
https://cms.example.com/images/<projectId>/<dataset>/<sha1>-<w>x<h>.<ext>?w=800&h=450&fit=crop&auto=format
```

For example, a 400×300 WebP thumbnail:

```bash
curl -o thumb.webp \
  "$SEPARE/images/$PROJECT/production/0b762e3a6f64678a26983ba045e271679b14e55b-1200x800.png?w=400&h=300&fit=crop&fm=webp&q=70"
```

- Without parameters, you get an optimized rendition: AVIF or WebP, at most 2560 px. See [Image optimization](delivery.md#image-optimization).
- `?original=1` gives the stored file.
- Malformed values are refused with `400 invalid_image_param`: a word where a number belongs, an unknown `fit`, a `bg` that is not hex. `details.param` names the parameter, and the `hint` lists them all.
- Numbers outside their range are clamped, as Sanity's pipeline does.

### The parameters

The names, values and meaning are those of Sanity's image API. An entry says where Separe differs.

- **`w`, `h`** (or `width`, `height`), 1–5000: the target size in pixels.
- **`fit`**: `clip` (the default), `crop`, `fill`, `fillmax`, `max`, `min` or `scale`. It sets how the image meets `w`×`h`. See [the fit modes](#the-fit-modes).
- **`crop`**: `center` (default), `focalpoint`, `entropy`, `top`, `bottom`, `left` or `right`. With `fit=crop` and both `w` and `h`, it sets where to cut. Edges combine as `top,left`. See [Focal point cropping](#focal-point-cropping).
- **`fp-x`, `fp-y`**, 0–1: the focal point for `crop=focalpoint`, as fractions of the image's width and height (after `rect`).
- **`min-w`, `max-w`, `min-h`, `max-h`**, 1–5000: with `fit=crop` and both `w` and `h`, the output may be narrower or shorter (down to `min-`), or wider or taller (up to `max-`). It moves toward the image's own aspect ratio, so less of it is cut away. Ignored otherwise. Sanity documents only "some freedom" for these, so the exact choice is Separe's.
- **`rect`**, `left,top,width,height`: cut this rectangle of the source first, in pixels. The SDK computes it from crop and hotspot.
- **`bg`**, hex `RGB`, `ARGB`, `RRGGBB` or `AARRGGBB` (alpha first, `#` optional): the colour of the padding of `fill`, `fillmax` and `pad`.
  - An opaque colour also fills transparent pixels. A translucent one colours padding only.
  - Without it, padding is transparent in PNG, WebP and AVIF, and white in JPEG.
- **`pad`**, 0–10000: pixels of padding on every side, in `bg`. With `w` or `h`, the total size stays and the image shrinks inside the padding.
- **`flip`**, `h`, `v` or `hv`: mirror horizontally, vertically or both.
- **`or`**, `0`, `90`, `180` or `270`: rotate the result clockwise. `w` and `h` are the size before rotation.
- **`sharp`**, 1–100: sharpen.
- **`blur`**, 1–2000: Gaussian blur. Values above 100 look like 100, as a cost bound.
- **`sat`**, -100–100: saturation. `-100` is greyscale. Other values reduce or boost colour. Sanity supports only `-100`.
- **`invert`**, `true` or `false`: invert the colours, not the alpha.
- **`q`**, 0–100: quality, default 75. 0 counts as 1.
- **`fm`**, `jpg`, `pjpg`, `png`, `webp` or `avif`: the output format. `pjpg` is progressive JPEG. `avif` is a Separe addition.
  - The default is the source format, or PNG for GIF and others.
  - `fm` wins over `auto=format`.
- **`auto`**, `format`: without `fm`, AVIF or WebP from the browser's `Accept` header. Adds `Vary: Accept`.
- **`dpr`**, 0.1–5: multiplies `w`, `h`, the `min-`/`max-` sizes and `pad`.

Sanity's `dl`, `dlRaw`, `frame`, `cs` and `fm=json` are not implemented.

### The fit modes

- **`clip`** (also what you get without `fit`): fits inside `w`×`h`. The aspect ratio is kept, and nothing is cut. Enlarges a small image: `?w=3000` of a 1248 px image is 3000 px wide.
- **`max`**: like `clip`, but never enlarges. Use it when a width may be larger than the image. The [responsive helpers](delivery.md#the-width-ladder) send it.
- **`crop`**: fills `w`×`h` exactly and cuts the overflow. `crop`, `fp-x` and `fp-y` choose what stays. Enlarges a small image.
- **`min`**: the aspect ratio of `w`×`h`, cut like `crop`, but never larger than the source. Asking 1000×1000 of a 400×200 image gives 200×200.
- **`fill`**: fits inside, then pads to exactly `w`×`h` with `bg`. Enlarges a small image.
- **`fillmax`**: like `fill`, but the image itself is never enlarged. The padding makes up the size.
- **`scale`**: stretches to exactly `w`×`h`, ignoring the aspect ratio. Enlarges a small image.

### How transforms run

- **Order.** The order is fixed: EXIF orientation, `rect` and the crop window, the resize by `fit`, `blur`, `sharp`, `sat`, `invert`, `fillmax` padding, `flip`, `or`, `pad`, `bg`, then encoding.
- **Bounds.** Whatever `w`, `h`, `dpr` and `pad` ask for, the output is at most 8192 pixels a side and 25 megapixels. Larger requests are scaled down to fit. The source may have up to 100 megapixels.
- **Caching.** Results are cached on disk and served with `Cache-Control: public, max-age=31536000, immutable` and a strong `ETag`, so a CDN can cache them forever.
- **Load.** A new size is made once, then served from the cache. The sizes websites ask for are made ahead, see [Sizes before the first visitor](delivery.md#sizes-before-the-first-visitor) and [Under load](#under-load).
- **Same pixels, one file.** Requests that give the same pixels share one cached file. For a 2000 px image that holds for `?w=3840&fit=max` and `?w=2000`, and for `?w=800` and `?w=800&fit=max`.
- **SVGs** are served unchanged (no transforms), with a restrictive `Content-Security-Policy`.
- **Animated images** are served as uploaded, whatever the parameters. Only `fm=jpg`, `pjpg` or `png` gives a still of the first frame. See [Animated images](#animated-images).

### Under load

The first visit to a page with many new images asks for many new sizes at once. A small server makes them in turn, and every image still shows.

- **Slots.** New sizes are made in a pool of half the CPU cores, at least 2. Cached sizes never wait.
- **Burst.** While more new sizes wait than the pool has slots, it grows to all cores but one, for at most 30 seconds. Then it stays at half the cores until the queue is empty. A steady flood of new sizes cannot take the whole server.
- **Threads.** Each transform runs on few threads (one on a 4-core server), so the slots never ask for more cores than there are.
- **WebP first.** When the browser takes AVIF (`auto=format`, or a plain URL) and the AVIF of a size is not made yet, the answer is the WebP of that size. WebP takes about half the time. The AVIF is made in the background, and later requests get it.
  - The WebP answer carries `X-Image-Fallback: webp`, `Vary: Accept`, no `ETag` and `Cache-Control: public, max-age=60`.
  - 60 seconds lets a CDN or the browser absorb a burst of visitors without asking again. After that, they ask again and get the AVIF, cached for a year.
  - An explicit `fm=avif` is always answered with AVIF.
- **One transform per size.** Requests for the same new size at the same time share one transform.
- **Speed.** AVIF is encoded for speed: a 2000 px screenshot takes about a quarter of a second of one core.
- **Waiting.** A request waits up to 20 seconds for its size.
- **Fallback.** When the size is not ready by then, the image URL answers `200` with an image the browser can show. This is the optimized rendition of a plain URL when it is cached and smaller, else the stored file.
  - The answer carries `Cache-Control: no-store` and `X-Image-Fallback: rendition` or `original`. No browser or CDN keeps it.
  - The size is still made, so the next request gets it.
- **Queue.** At most 64 new sizes wait in line. Past that, a new size gets the fallback at once and is not queued. Endless distinct sizes cannot pile up work, memory or disk.
- **Other limits.** The output [bounds](#how-transforms-run) cap every size, `SEPARE_IMAGE_CACHE_MB` caps the cache, and [Presets only](#presets-only) limits anonymous requests to named presets.
- **Background work.** Sizes made ahead and the AVIF after a WebP answer wait in their own queue. They start only when no visitor waits and a slot stays free for the next visitor.
- **Metrics.** `imageTransforms` in [`/v1/instance/metrics`](../../reference/http-api/operations.md) shows the pool, the queue, the fallbacks, the WebP answers (`interim`) and the background work (`background`).

[Private files](other-files-and-privacy.md#private-files) behave the same way under load, without the shared cache. The Studio's image editor answers `503 overloaded` with `Retry-After: 5` instead of a fallback.

### Animated images

An animated GIF or animated WebP is served as uploaded, so it keeps its animation everywhere: on websites, in the Studio, in presets and in copied snippets.

- **Transform parameters do not apply.** `w`, `h`, `fit`, `auto=format`, `fm=webp`, `fm=avif`, `blur`, presets and the rest return the stored file, byte for byte. A transform would keep only one frame.
- **One exception, a still frame.** An explicit `fm=jpg`, `fm=pjpg` or `fm=png` gives the first frame as a still image, with the other parameters applied. Use it for a poster or a social image.
- **The plain URL** is the stored file too. [Image optimization](delivery.md#image-optimization) never re-encodes an animation.
- **Headers.** The response does not depend on `Accept`, so it has no `Vary: Accept`. Caching, cache tags and the [private dataset](other-files-and-privacy.md#privacy) rules are those of any image.
- **The asset's URLs.** `GET …/assets/:dataset/:assetId` (and `get_asset`) give an animated image no `urls.presets`. `urls.animated` says why.
- **Metadata.** The upload records `metadata.frames` and `metadata.animationDuration`, one run of the animation in seconds. Browsers show a frame delay of 10 ms or less as 100 ms, and the duration counts it the same way.

For example, the same GIF at two URLs:

```bash
GIF="$SEPARE/images/$PROJECT/production/<sha1>-480x270.gif"

# The stored GIF, animated (the parameters do not apply)
curl -sI "$GIF?w=200&auto=format" | grep -i content-type
# content-type: image/gif

# A still of the first frame, 1200 px wide
curl -sI "$GIF?w=1200&fm=jpg" | grep -i content-type
# content-type: image/jpeg
```

**On a website**, size an animation with CSS (`width`, `height`, `object-fit`), not with URL parameters. Keep the file small before you upload it: the server never shrinks it. With `next/image`, pass `unoptimized` for animated images so Next.js does not re-encode them either.

**In the Studio:**

- **Tiles** in the media library and the pickers show the first frame and a **GIF** badge (**Animated** for WebP). The badge's tooltip has the frame count and duration.
- **Hovering** a tile, or focusing it with the keyboard, plays the animation. On a touch screen, tap the badge.
- **The preview** plays the animation, with **Play/Pause** over the image. With *reduce motion* set in the system, it starts paused. Paused, it shows the first frame.
- The **File** tab of the file page shows **Animated: 8 frames, 1.44 s**.
- **URLs** shows the uploaded file as the optimized URL, with the note "Animated images are served as uploaded; size parameters do not apply." The transform builder and the presets are hidden.

### Focal point cropping

Add `crop=focalpoint` with `fp-x` and `fp-y` to a `fit=crop` URL. This one makes a 1:1 thumbnail of a wide photo, centred on a face at 70 % across and 30 % down:

```bash
IMG="$SEPARE/images/$PROJECT/production/0b762e3a6f64678a26983ba045e271679b14e55b-1200x800.png"
curl -o face.webp "$IMG?w=300&h=300&fit=crop&crop=focalpoint&fp-x=0.7&fp-y=0.3&fm=webp"
```

`fit=crop` fills the `w`×`h` box and cuts what overflows. `crop` chooses the part that stays. Every mode of Sanity's image API is implemented:

- **`center`** (default): keeps the middle of the image.
- **`focalpoint`**: keeps the window centred on `fp-x`, `fp-y` (0–1, default 0.5 each), shifted so it stays inside the image.
- **`entropy`**: keeps the most detailed part of the image (Shannon entropy).
- **`top`, `bottom`, `left`, `right`**: keeps that edge. `top,left` keeps a corner.

Rules:

- `crop`, `fp-x` and `fp-y` only change the result with `fit=crop` and both `w` and `h`. Otherwise they are ignored, and create no new cached variant.
- `fp-x` and `fp-y` without `crop` mean `crop=focalpoint`, so `@sanity/image-url`'s `focalPoint()` works on its own. With another `crop` mode they are ignored.
- With `rect`, the focal point is a fraction of the rectangle, not of the whole image.
- Invalid values are refused. Both errors carry a `hint` with a valid example.
  - `fp-x` or `fp-y` that is not a number from 0 to 1 gives `400 invalid_focal_point`.
  - An unknown `crop` value (for example `faces`), or an impossible combination (`top,bottom`, `focalpoint,top`), gives `400 invalid_crop_mode`.

**The server never reads the asset's hotspot.** A URL fully determines its image, so CDNs and browsers can cache it forever (`immutable`).

- The editor's hotspot, or the asset's [default](#defaults-on-the-asset), reaches the server through the URL.
- The SDK builder turns it into `rect` (the Sanity way). With `.crop('focalpoint')` it turns it into `fp-x`/`fp-y`. See [The image URL builder](#the-image-url-builder).
- Changing a hotspot therefore changes the URL, never the cached bytes behind an old one.

## Named presets

A preset is a named list of transform parameters, such as `card = w=800&h=450&fit=crop&auto=format`. Image URLs ask for it by name:

```text
https://cms.example.com/images/<projectId>/<dataset>/<sha1>-<w>x<h>.<ext>?preset=card
```

- **One place to change a size.** Change `card` once, and every page that uses it gets the new size.
- **Short URLs.** `?preset=card` instead of five parameters.
- **A bounded cache.** A small server can refuse every other parameter from the public, so bots cannot fill its transform cache.

### Adding presets

1. Open **Settings › Media › Image presets**. Only admins change it.
2. Click **Add preset**. Give it a name (`a-z`, `0-9`, `-` and `_`, up to 40 characters) and the parameters, such as `w=800&h=450&fit=crop&auto=format`.
3. Click **Save presets**. **Preview** opens the preset on the newest image of the library.

Over the API they are `settings.media.presets`. Agents use MCP `update_settings` with section `project`:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "settings": { "media": { "presets": {
        "card": "w=800&h=450&fit=crop&auto=format",
        "thumb": "w=200&h=200&fit=crop&auto=format"
      } } } }'
```

- A project has at most 50 presets.
- The parameters are the [transform parameters](#transform-parameters). Invalid ones are refused with `400 invalid_media_settings`.
- `null` removes one preset, for example `{ "presets": { "thumb": null } }`.
- `get_project_context` lists the presets for agents, under `media.presets`.

### Using a preset

- **URL:** `?preset=card`. An unknown name is `400 unknown_image_preset`, and `details.presets` lists the names.
- **Width:** `?preset=card&w=640` changes the width. When the preset sets `w` and `h`, the height follows, so the shape stays.
- **Other parameters** next to `preset` override it, for example `?preset=card&fm=png`, unless the project serves [presets only](#presets-only).
- **The URL builder:** `.preset('card')`. See [The image URL builder](#the-image-url-builder).
- **Next.js:** `separeImageLoader` sets only `w` on a preset URL. See [Next.js images](delivery.md#nextjs-images).
- **GROQ:** `separe::imageUrl(mainImage, { "preset": "card" })`.
- **The file page** lists the presets under **URLs and sizes**, and `get_asset` returns them in `urls.presets`.

A preset is the whole transform. The field's crop and hotspot are not added to a preset URL, so a preset with `fit=crop` cuts from the centre. Give it `crop=entropy` to keep the busiest part, or crop in CSS with `hotspotToObjectPosition`.

### Presets only

By default any request may send any parameter, as on Sanity. A project can serve public images through presets only:

1. Open **Settings › Media › Image presets**.
2. Open **Presets only** and turn on **Presets only for public images**, then save.

Or set it over the API:

```json
{ "settings": { "media": { "transforms": { "mode": "presets" } } } }
```

Then:

- **Public requests** may use `preset`, plus `w`. That covers visitors, the [media host](delivery.md#the-media-host) and signed URLs of private datasets.
  - `w` is rounded up to the next of `settings.media.transforms.widths`. The default widths are next/image's, so `next/image` srcsets work without configuration.
  - Every other parameter is `403 image_presets_only`, with the presets in `details.presets`.
- **The Studio** (a signed-in session) and **tokens with `content:read`** on the dataset keep every parameter. The Studio's previews keep working.
- **Untransformed URLs** work as before: the plain URL (the [optimized rendition](delivery.md#optimized-delivery)), `?original=1` and `?dl`.

> [!WARNING]
> A presets-only project cannot honour per-image hotspots and crops for public requests. The URL builder sends them as `rect` (or `fp-x`/`fp-y`), and public requests may not send those. Every public image is cut the way its preset says.

- Where the focal point matters, crop in the browser instead: a preset without `fit=crop`, `object-fit: cover` and `hotspotToObjectPosition(image)`.
- Switch the website to presets first, then turn on **Presets only**.

## Hotspot and crop

1. Turn the editor on for an image field:

   ```json
   { "name": "mainImage", "type": "image", "options": { "hotspot": true } }
   ```

2. In the Studio, editors then set:
   - a **crop**: fractions to cut from each edge (`top`, `bottom`, `left`, `right`, 0–1);
   - a **hotspot**: the area that must stay visible (`x`, `y` centre plus `width`, `height`, 0–1).

The server stays stateless. The hotspot and crop live in the document, and the URL builder turns them into a `rect` parameter. The same image can therefore be cropped differently in different documents.

### Defaults on the asset

An image can also carry a **default** hotspot and crop. Set it once in one of these ways:

- **Studio:** the file's page › **Focal point and crop**, then **Save changes**. Arrow keys move the point.
- **HTTP:** `PATCH` on the asset:

  ```bash
  curl -X PATCH "$SEPARE/p/$PROJECT/v1/assets/production/$ASSET" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{ "hotspot": { "x": 0.7, "y": 0.4, "width": 0.3, "height": 0.3 },
          "crop": { "top": 0, "bottom": 0.1, "left": 0, "right": 0 } }'
  ```

- **MCP:** `update_assets` with one id.

How the defaults apply:

- An image field (or a [gallery image](#focal-points-in-a-gallery)) that sets **neither** `hotspot` nor `crop` uses the asset's defaults. A field that sets either uses its own values only. The editor shows "library default" until someone changes the field.
- The URL builder applies the defaults when the asset is dereferenced, for example `mainImage{..., asset->}`, or when you pass the asset document itself.
- The raw field value (`asset._ref` only) carries no defaults, so its URLs ignore them. `hotspotToObjectPosition` follows the same rule.
- The detail's URL presets (`urls.presets` in `GET /assets/:dataset/:assetId`) use the defaults with the same math, so they match the SDK.
- The original URL (`asset.url`, no parameters) is never cropped.
- Values are fractions 0–1. A crop must leave some area: `top + bottom < 1` and `left + right < 1`.
- Send `null` to remove them. File assets refuse them with `400 invalid_asset_field`.
- Replacing the file keeps the defaults when the new image has the same shape.

## The image URL builder

Build image URLs in JavaScript with `createImageUrlBuilder`:

```ts
import { createImageUrlBuilder } from 'separe/image'

const urlFor = createImageUrlBuilder(client).image

urlFor(post.mainImage).width(800).height(450).fit('crop').auto('format').url()
// https://cms.example.com/images/k3v9x2ab/production/5c85…-1200x800.jpg
//   ?rect=0,63,1200,675&w=800&h=450&fit=crop&auto=format
```

The builder reads dimensions and extension from the asset id. So it works on the raw field value without dereferencing `asset->`. Dereference it to use the asset's [default hotspot and crop](#defaults-on-the-asset).

It accepts image field values, asset documents, references, asset ids and Separe image URLs. All methods are listed in the [SDK reference](../../reference/sdk/media-and-rich-text.md#image-url-builder).

`.preset(name)` asks for a [named preset](#named-presets). It sends no crop rectangle, and other methods still add their parameter:

```ts
urlFor(post.mainImage).preset('card').url()            // …/5c85…-1200x800.jpg?preset=card
urlFor(post.mainImage).preset('card').width(640).url() // …?preset=card&w=640
```

### Focal point in the builder

```ts
const square = urlFor(post.mainImage).size(400, 400).fit('crop')

square.focalPoint(0.7, 0.3).url()
// …?fp-x=0.7&fp-y=0.3&w=400&h=400&fit=crop
square.crop('focalpoint').url()
// …?fp-x=0.62&fp-y=0.4&w=400&h=400&fit=crop&crop=focalpoint
square.crop('entropy').url()
// …?w=400&h=400&fit=crop&crop=entropy
```

- `.crop(mode)` and `.focalPoint(x, y)` work like `@sanity/image-url`'s. They send `crop`, `fp-x` and `fp-y` ([Focal point cropping](#focal-point-cropping)).
- As in Sanity's builder, either one replaces the hotspot `rect`.
- One Separe addition: `.crop('focalpoint')` without `.focalPoint()` sends the image's crop area as `rect`. It sends its hotspot centre as `fp-x`/`fp-y`: the field's, or the dereferenced asset's default. The server centres on the hotspot while the URL stays deterministic.

### Without JavaScript

`separe::imageUrl(image, options)` builds the same URL inside a query. Swift, Kotlin, PHP and Python clients and template engines get crop and hotspot without porting the math:

```groq
*[_type == "post"][0]{ "src": separe::imageUrl(mainImage, { "w": 800, "h": 450, "fit": "crop", "auto": "format" }) }
```

- Options are the [transform parameters](#transform-parameters) under their URL names: `w`, `h`, `fit`, `fm`, `q`, `auto`, `dpr`, `blur`, `crop`, `fp-x`, `fp-y`, `min-w`, `max-w`, `min-h`, `max-h`, `bg`, `flip`, `or`, `sharp`, `sat`, `invert` (a boolean) and `pad`.
- A field without its own crop and hotspot uses the asset's defaults.
- `{ "preset": "card" }` asks for a [named preset](#named-presets).
- See [GROQ-lite: Image URLs](../../reference/groq-lite.md#image-urls).

## Image points

Image points are numbered markers on a picture, each linked to a document or a URL: a lookbook whose products link to their pages, a floor plan whose rooms link to their descriptions, a screenshot whose parts link to the guide.

1. Turn them on for an image field. `to` names the document types a point may link to:

   ```json
   { "name": "photo", "type": "image",
     "options": { "hotspot": true, "points": { "to": [{ "type": "product" }], "max": 8 } } }
   ```

   `"points": true` allows any document type and URLs. The other settings (`links: false` for documents only, `weak`) are in the [schema reference](../../reference/schema/media-and-rich-text.md#image-points). In the type builder, it is **Points on the image** in the image field's settings.

2. In the Studio, the image field gets a **Points** button. It opens the picture with its points:
   - **Mouse:** click the picture to add a point, drag a marker to move it.
   - **Keyboard:** **Add point** puts one in the middle. Tab moves between the markers, the arrow keys move the focused one (Shift: in steps of 10%), Delete removes it.
   - **The selected point** has its **Label** and its target: **Document** (the reference picker, limited to the `to` types) or **URL**. **Remove** deletes it.
   - Each marker is a button named after its number, label and position, for example "Point 2: Linen hat, 70% from the left, 30% from the top".
   - The thumbnail of the field shows the markers, and the summary under it counts the points.

3. Publish. A point's document is a reference like any other: it is in the target's backlinks, and the target cannot be deleted while a published document points at it.

### Suggest points with AI

With AI on in the project, **Suggest points** in the Points dialog asks the vision model what the picture shows. A keyword search then links each point to a document of the allowed types. The suggestion opens as a diff: accept it, reject it or ask again. Existing points stay; new ones are added after them, up to `max`.

Agents use the same action: `run_agent_action { action: "points", documentId, path, dryRun: true }` returns the proposal, and running it without `dryRun` writes it to the draft ([AI actions](../ai-agents.md#actions)). Agents can also write `points` directly with the normal write tools.

### Points on the website

Points are stored relative to the **original** image (`x` and `y`, fractions 0–1). The crop and the hotspot do not move them, so one set of points works at every size. Query the points with their links:

```groq
*[_id == $id][0]{ photo{..., "points": points[]{ _key, x, y,
  "label": coalesce(separe::locale(label, $lang), separe::locale(ref->title, $lang)),
  "href": coalesce(href, separe::url(ref, $lang)) } } }
```

Then place them on the picture you show with `imagePoints` from `separe/image`. It maps each point through the crop (and, with `width` and `height`, through the window cut around the hotspot):

```tsx
import { imagePoints } from 'separe/image'

<figure style={{ position: 'relative' }}>
  <img src={urlFor(photo).width(1200).url()} alt={photo.alt ?? ''} />
  {imagePoints(photo).filter((p) => p.visible && p.href).map((p, i) => (
    <a key={p._key} href={p.href!} aria-label={p.label} style={{ position: 'absolute', ...p.style, translate: '-50% -50%' }}>{i + 1}</a>
  ))}
</figure>
```

Without the SDK, the position on a cropped picture is `(x − crop.left) / (1 − crop.left − crop.right)` across and `(y − crop.top) / (1 − crop.top − crop.bottom)` down. A point outside 0–1 is cut away.

The demo's Web design page has one: the picture of a page built from sections links each section to a page that uses it ([What the demo shows](../../getting-started/demo/what-the-demo-shows.md)).

## Placeholders and colours

Query the placeholder and colour with the image:

```groq
*[_type == "post" && slug.current == $slug][0]{
  mainImage,
  "lqip": mainImage.asset->metadata.lqip,
  "color": mainImage.asset->metadata.palette.dominant.background
}
```

Each image asset carries:

- **`metadata.lqip`**: a ~20 px wide WebP as a data URI, a few hundred bytes. Use it as `blurDataURL`, or as a CSS background while the image loads.
- **`metadata.palette.dominant.background`**: the dominant colour, for backgrounds behind images.
- **`metadata.palette.dominant.foreground`**: `#000000` or `#ffffff`, whichever reads better on that background.
- **`metadata.dimensions`**: `width`, `height` and `aspectRatio` of the original.

SVGs have dimensions but no LQIP or palette.
