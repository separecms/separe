# Images on a website

An image field stores a reference plus the editor's choices: `{ asset: { _ref: "image-<sha1>-1200x800-jpg" }, crop?, hotspot?, alt? }`. Separe resizes on request: the URL carries every parameter (`w`, `h`, `fit`, `rect`, `crop`, `fp-x`, …) and the server never reads the hotspot itself, so every URL is deterministic and cached forever. Build URLs with `separe/image`, never by hand.

**Jump to:** [The builder](#the-builder) · [Hotspot, crop and focal points](#hotspot-crop-and-focal-points) · [Responsive images](#responsive-images) · [Next.js](#nextjs) · [Placeholders and colours](#placeholders-and-colours) · [The media host](#the-media-host-cdn) · [Without JavaScript](#without-javascript) · [Files, PDFs and video](#files-pdfs-and-video) · [Checklist](#checklist)

Docs: [Media library: the image URL builder](../../../docs/guides/images-and-media/images.md#the-image-url-builder), [Connect any frontend: images](../../../docs/guides/frontend-integration.md#images), every method in the [SDK reference](../../../docs/reference/sdk/media-and-rich-text.md#image-url-builder). Uploading, alt text in the library, replacing files and rewriting stored URLs happen on the server (a person in the Studio, or an agent with the server skill `separe-media`). Files in the repository go up with `npx separe media upload <file…> --alt "…"`, which prints each asset id ([get-started](get-started.md#content-from-the-repository)).

## The builder

`separe/image` has no dependencies and runs in the browser, on the server and at the edge. One helper in the data module:

```ts
import { createImageUrlBuilder } from 'separe/image'
import { client } from './separe'

export const urlFor = createImageUrlBuilder(client).image   // or { apiHost, projectId, dataset }, or { baseUrl, … }
```

```ts
urlFor(post.mainImage).width(1200).height(630).fit('crop').auto('format').url()
```

The builder reads size and format from the asset id, so the raw field value is enough; no `asset->` is needed. It accepts an image field value, an asset document, a reference, an asset id or a Separe image URL. Methods mirror `@sanity/image-url`: `width`, `height`, `size`, `fit` (`clip`, `crop`, `fill`, `fillmax`, `max`, `min`, `scale`), `format`, `auto('format')`, `quality`, `dpr`, `blur`, `crop`, `focalPoint`, `rect`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `bg`, `flipHorizontal`, `flipVertical`, `sharpen`, `saturation`, `invert`, `pad`, `orientation`, `ignoreImageParams` ([Transform parameters](../../../docs/guides/images-and-media/images.md#transform-parameters) has the Sanity mapping). A malformed value is `400 invalid_image_param` from the server; `details.param` names it.

Incorrect: a hand-built URL loses the crop and hotspot and breaks when the media host changes.

```ts
const src = `${process.env.SEPARE_URL}/images/${post.mainImage.asset._ref}?w=800`
```

Correct:

```ts
const src = urlFor(post.mainImage).width(800).url()
```

## Hotspot, crop and focal points

- `fit('crop')` with a width **and** a height cuts a window of that aspect ratio around the editor's hotspot, inside the editor's crop (sent as `rect`). Enable the hotspot on the field: `options: { hotspot: true }`.
- A field without its own `crop` and `hotspot` uses the asset's default focal point, but only when the asset is dereferenced: query `mainImage{..., asset->}` ([Defaults on the asset](../../../docs/guides/images-and-media/images.md#defaults-on-the-asset)).
- `.focalPoint(x, y)` (fractions 0 to 1) or `.crop('entropy' | 'top,left' | …)` replace the hotspot `rect`, as in Sanity's builder. `.crop('focalpoint')` without `.focalPoint()` centres on the hotspot ([Focal point cropping](../../../docs/guides/images-and-media/images.md#focal-point-cropping)).
- The server answers `400 invalid_focal_point` for `fp-x`/`fp-y` outside 0 to 1 and `400 invalid_crop_mode` for an unknown or impossible `crop`.
- When the browser crops instead (`object-fit: cover`), set `object-position` from `hotspotToObjectPosition(image)`.
- A gallery image (`photos.images[]`) is an image value: pass it to `urlFor(img)` and `hotspotToObjectPosition(img)` as it is, and its own crop and hotspot apply. Editors set them per image when the gallery has `options: { hotspot: true }` ([Focal points in a gallery](../../../docs/guides/images-and-media/images.md#focal-points-in-a-gallery)).

## Image points

- An image field with `options.points` has `points: [{ _key, x, y, ref?, href?, label? }]`. Query a label and a link per point: `photo{..., "points": points[]{ _key, x, y, "label": coalesce(separe::locale(label, $lang), separe::locale(ref->title, $lang)), "href": coalesce(href, separe::url(ref, $lang)) }}`.
- `x` and `y` are relative to the original image. Place them with `imagePoints(image, { width?, height?, lang? })` from `separe/image`: it maps them through the crop (and the hotspot window when you pass both `width` and `height`, the same as the builder) and gives `style` (`{ left, top }` in per cent), `visible` and `href`. Draw links absolutely positioned over a `position: relative` wrapper of the image ([Image points](../../../docs/guides/images-and-media/images.md#image-points)).

## Responsive images

- Ask for widths of the ladder (`IMAGE_WIDTHS`: 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840, and smaller ones for icons). The server makes these sizes ahead of the first visitor, so pages never wait for a transform ([The width ladder](../../../docs/guides/images-and-media/delivery.md#the-width-ladder)). Odd widths (`.width(1998)`) stay exact, but every visitor of a new page waits for them.
- Build one URL with the final aspect ratio, then `builder.srcset()`: ladder widths from 256 px up to the image's width, each keeping the crop. `separeImageLoader({ src, width })` does the same per width (rounded up to the ladder).
- Without `fit()`, the server fits like `clip`, as Sanity does: a width above the image's enlarges it. `fit('max')` never enlarges. `separeImageLoader` adds `fit=max` and `srcset()` stops at the image's width, so responsive images are never enlarged; for a single URL with a fixed width, add `.fit('max')` or keep the width at most `getImageDimensions(image).width`.
- Always `alt`: `"mainImage": mainImage{..., "alt": separe::imageAlt(@, $lang)}` gives the field's `alt` for this use, else the asset's alt text in that language (`altTextI18n`, its fallbacks, then `altText`). The same for Portable Text images and gallery items (`body[]{..., _type == "inlineImage" => { "alt": separe::imageAlt(@, $lang) }}`, `photos{ display, images[]{..., "alt": separe::imageAlt(@, $lang)} }` for a `gallery`). Decorative images (a background behind a headline) keep `alt=""`.
- `auto('format')` serves AVIF or WebP from the browser's `Accept` header.
- A plain asset URL (`asset->url`, no parameters) is already an optimized rendition (AVIF or WebP, at most 2560 px, never enlarged; `?original=1` for the stored file), so a quick `<img src={asset.url}>` is not a 10 MB download. Sized URLs from the builder are still better: they match the layout ([Image optimization](../../../docs/guides/images-and-media/delivery.md#image-optimization)).

```ts
import { separeImageLoader } from 'separe/image'

const srcset = urlFor(image).width(1600).height(900).fit('crop').auto('format').srcset()   // ladder widths, none wider than the image
// One width (a custom loader): rounded up to the ladder, like ladderWidth(700) from 'separe/image'.
const src = separeImageLoader({ src: urlFor(image).width(1600).height(900).fit('crop').auto('format').url(), width: 700 })   // w=750
```

## Next.js

`next/image` with the Separe loader. `loader` is a function, so the wrapper is a client component ([Next.js: images](../../../docs/guides/frameworks/nextjs.md#images)):

```tsx
'use client'
import Image, { type ImageProps } from 'next/image'
import { separeImageLoader } from 'separe/image'

export function SepareImage(props: Omit<ImageProps, 'loader'>) {
  return <Image {...props} loader={separeImageLoader} />
}
```

Pass `src={urlFor(image).width(1200).height(630).fit('crop').url()}`, `width`, `height` and `sizes`. Like next-sanity's loader, `separeImageLoader` adds `auto=format` and `fit=max` unless the URL sets `fm`, `auto` or `fit`, and rounds `w` up to the width ladder. Keep next/image's default `deviceSizes` and `imageSizes` (they are the ladder), or set them from `IMAGE_WIDTHS`. A custom loader needs no `images.remotePatterns` entry.

## Animated images

An animated GIF or WebP (`metadata.frames` > 1) is served as uploaded at every URL: `w`, `h`, `auto=format`, presets and the loader's parameters return the stored file, so the animation is kept. Size it with CSS, and pass `unoptimized` to `next/image` so Next.js does not re-encode it. Only `fm=jpg` or `fm=png` gives a still of the first frame, for a poster or a social image ([Animated images](../../../docs/guides/images-and-media/images.md#animated-images)).

## Named presets

When the project defines presets (Settings › Media › Image presets, `settings.media.presets` of the project), prefer them for repeated sizes: `urlFor(image).preset('card').url()` gives `?preset=card`, and `separeImageLoader` adds only `w` to it, so `next/image` srcsets work. A preset carries no crop rectangle; use `hotspotToObjectPosition(image)` with `object-fit: cover` when the hotspot matters. A project that serves presets only (`settings.media.transforms.mode: "presets"`) answers every other public parameter with `403 image_presets_only`, so a site there must use presets everywhere ([Named presets](../../../docs/guides/images-and-media/images.md#named-presets)).

## Placeholders and colours

```groq
*[_type == "post" && slug.current == $slug][0]{
  mainImage,
  "lqip": mainImage.asset->metadata.lqip,
  "color": mainImage.asset->metadata.palette.dominant.background
}
```

`lqip` is a tiny WebP data URI for `blurDataURL` or a CSS background. SVGs have no LQIP or palette ([Placeholders and colours](../../../docs/guides/images-and-media/images.md#placeholders-and-colours)).

## The media host (CDN)

- When the instance serves media from its own host (`SEPARE_MEDIA_URL`, like Sanity's `cdn.sanity.io`), pass `mediaUrl` to `createClient(...)` (or `baseUrl` to the builder) so URLs built from a raw `asset._ref` use it too. A dereferenced asset's own `url` already points there ([The media host](../../../docs/guides/images-and-media/delivery.md#the-media-host)).
- URLs on the old host keep working after a move; rewriting stored URLs is a server task.

## Without JavaScript

Templates and other languages let the query build the URL, crop and hotspot included:

```groq
*[_type == "post"][0...10]{ title, "image": separe::imageUrl(mainImage, { "w": 800, "h": 450, "fit": "crop", "auto": "format" }) }
```

Options are the URL parameter names: `w`, `h`, `fit`, `fm`, `q`, `auto`, `dpr`, `blur`, `crop`, `fp-x`, `fp-y`, `min-w`, `max-w`, `min-h`, `max-h`, `bg`, `flip`, `or`, `sharp`, `sat`, `invert`, `pad` ([GROQ-lite: image URLs](../../../docs/reference/groq-lite.md#image-urls)).

## Private datasets

Assets of a private dataset need a signed URL ([Private datasets](../../../docs/guides/images-and-media/other-files-and-privacy.md#private-datasets)). A query made with a token that can read the dataset returns URLs with `exp` and `sig`; the builder and `separeImageLoader` keep them when they add parameters, so pass the dereferenced `asset->url` (or the asset document) to the builder, not the raw `_ref`. Signed URLs expire (one hour by default): render them per request or revalidate within that time, never bake them into a static build. `403 invalid_signature` means the URL lost its signature or came from a caller that cannot read the dataset; `410 url_expired` means query again.

Incorrect: the raw reference has no signature, so the image is refused.

```ts
urlFor(post.mainImage).width(800).url()   // post.mainImage = { asset: { _ref } } from a private dataset
```

Correct: query the signed URL with a server-side token and build from it.

```ts
const post = await client.fetch(defineQuery(`*[_id == $id][0]{ "image": mainImage.asset->{ url } }`), { id })
urlFor(post.image).width(800).url()       // keeps exp and sig
```

## Files, PDFs and video

Link to the asset's `url` (`file.asset->url`); `?dl=brochure.pdf` downloads it under that name ([Files, PDFs and video](../../../docs/guides/images-and-media/video-and-audio.md#files-pdfs-and-video)).

Video goes in a `video` field: an upload or a YouTube, Vimeo, HLS or Mux link, with a poster, WebVTT tracks, alt text and playback hints. Render it with `<Video>` from `separe/react` (also in Server Components), or `resolveVideo()` / `videoToHTML()` from `separe/video` in other frameworks. Both give YouTube and Vimeo an `<iframe>` and everything else a `<video>` with poster and `<track>`s:

```tsx
import { Video } from 'separe/react'

// query: intro{..., asset->, poster{..., asset->}, tracks[]{..., asset->}}
<Video value={post.intro} options={{ posterWidth: 1280 }} />
```

HLS plays natively only in Safari and on iOS; pass `hls={Hls}` (hls.js) from a client component for the rest. A query can resolve the URLs instead: `separe::videoSrc(intro)`, `separe::videoPoster(intro, { "w": 1280 })`, `separe::videoTracks(intro, $lang)` ([Video](../../../docs/guides/images-and-media/video-and-audio.md#video)).

Audio goes in an `audio` field: an uploaded file with a title, cover and chapters. Render it with `audioToHTML()` or `resolveAudio()` from `separe/audio` (the file URL, MIME type, duration and sorted chapters), and give podcast pages an ISO duration with `isoDuration()`:

```ts
import { resolveAudio } from 'separe/audio'

// query: episode{..., asset->}
const a = resolveAudio(post.episode) // { src, type, duration, durationText, title, cover, chapters }
```

([Audio](../../../docs/guides/images-and-media/video-and-audio.md#audio))

## Checklist

- [ ] Every image has `alt` and a `srcset` (or `next/image` with the loader and `sizes`).
- [ ] Videos render from the `video` field with their poster and tracks (`<Video>` or `resolveVideo`); autoplaying ones are muted.
- [ ] Audio renders from the `audio` field with `<audio controls preload="metadata">` and a label (`audioToHTML` or `resolveAudio`).
- [ ] Crops use `fit('crop')` with both `width` and `height`; the asset is dereferenced where the default focal point matters.
- [ ] No widths above the original; `auto('format')` for photos; responsive widths from the ladder (`srcset()`, the loader or `IMAGE_WIDTHS`).
- [ ] After a big import, run `npx separe media warm --all` so new pages do not wait for image sizes.
- [ ] With a media host, `mediaUrl` is set on the client.
- [ ] Private dataset: images come from a token's query (signed), are built from `asset->url`, and pages are not cached longer than the signature lives.
- [ ] Elements in draft mode carry `data-separe` so visual editing can open the image field ([visual-editing](visual-editing.md)).
