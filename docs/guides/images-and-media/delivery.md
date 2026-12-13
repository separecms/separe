---
updated: 2026-12-09
---

# Media library: image delivery

How the media host serves images and files to websites: the width ladder, Next.js images, warming sizes, image optimization and CDNs.

The other pages of this guide are listed on [Media library](../images-and-media.md).

The `curl` examples use these variables. The token needs `assets:write` for uploads and edits:

```bash
export SEPARE=http://localhost:4400   # the server
export PROJECT=<project id>
export TOKEN=<token>
```

**On this page**

- [The media host](#the-media-host)
- [The width ladder](#the-width-ladder)
- [Next.js images](#nextjs-images)
- [Sizes before the first visitor](#sizes-before-the-first-visitor)
- [Image optimization](#image-optimization)
- [Running without a CDN](#running-without-a-cdn)
- [A CDN in front of images](#a-cdn-in-front-of-images)

## The media host

Sanity serves every asset from a separate CDN host, `https://cdn.sanity.io/images/<projectId>/<dataset>/<file>`. Separe serves the same URL shape from its own origin, and can put it on a host of its own:

1. Set the media host in the server's environment, then restart the server:

   ```bash
   SEPARE_MEDIA_URL=https://cdn.example.com
   ```

2. Point the stored URLs of existing assets at the new host. Dry run first:

   ```bash
   npx separe-server api POST media/rewrite-urls --data '{"dryRun": true}'
   npx separe-server api POST media/rewrite-urls
   ```

   Over the API, a project admin sends this request. Agents send it with MCP `call_api`:

   ```http
   POST /v1/projects/:projectId/media/rewrite-urls
   ```

3. In frontends, set `mediaUrl` on the SDK client, or `baseUrl` on the builder (as with `@sanity/image-url`). URLs built from a raw `asset._ref` then point at the CDN too.

What changes:

- Asset `url`s are built on `https://cdn.example.com/images/…` and `/files/…`: uploads, the asset detail's presets, PDF and video previews, `separe::imageUrl()` and MCP results.
- On that host, Separe answers only `GET`/`HEAD` of `/images/`, `/files/` and `/thumbs/` URLs, reads no credentials and sets no cookie. A CDN in front of it can cache everything it gets.
- The CMS address keeps serving the same paths, so URLs stored earlier keep working.

The full setup, with Cloudflare, Bunny or CloudFront in front, is in [Performance and caching: Media CDN](../../self-hosting/performance-and-caching.md#media-cdn).

## The width ladder

Responsive images ask for many widths. When every page asks for the same few, each one is made once, and the server can make them before anyone asks.

The ladder is `IMAGE_WIDTHS` in `separe/image`:

```text
16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840
```

These are next/image's default `imageSizes` and `deviceSizes`, so a default Next.js config already matches.

- **The helpers use it.** `separeImageLoader` rounds the width next/image asks for up to the next ladder width, never wider than the image. The builder's `srcset()` lists the ladder from 256 px up to the image's width.
- **An exact width stays exact.** `.width(1998)` asks for 1998 px. The server never changes the size of an exact request.
- **Custom loaders** (Astro, Nuxt, plain HTML) should ask for ladder widths too:

  ```ts
  import { createImageUrlBuilder, ladderWidth, IMAGE_WIDTHS } from 'separe/image'

  const urlFor = createImageUrlBuilder(client).image

  // "…?w=256&auto=format 256w, …"
  const srcset = urlFor(post.mainImage).auto('format').srcset()
  // w=750
  const src = urlFor(post.mainImage).width(ladderWidth(700)).auto('format').url()
  ```

- **next/image with its own widths.** If you set `deviceSizes` or `imageSizes`, use the ladder, or leave them at the defaults:

  ```ts
  // next.config.ts
  import { IMAGE_WIDTHS } from 'separe/image'

  export default {
    images: {
      deviceSizes: IMAGE_WIDTHS.filter((w) => w >= 640),
      imageSizes: IMAGE_WIDTHS.filter((w) => w < 640),
    },
  }
  ```

## Next.js images

Use `next/image` with the Separe loader. Separe does the resizing, and Next only picks widths for the `srcset`.

1. Wrap `next/image` with the loader in a client component:

   ```tsx
   'use client'
   import Image, { type ImageProps } from 'next/image'
   import { separeImageLoader } from 'separe/image'

   export function SepareImage(props: Omit<ImageProps, 'loader'>) {
     return <Image {...props} loader={separeImageLoader} />
   }
   ```

2. Render it with a URL from the builder. The query resolves the [alt text](images.md#alt-text) with `separe::imageAlt`:

   ```tsx
   <SepareImage
     src={urlFor(post.mainImage).width(1200).height(630).fit('crop').url()}
     alt={post.mainImage.alt ?? ''}
     width={1200}
     height={630}
     placeholder={post.lqip ? 'blur' : 'empty'}
     blurDataURL={post.lqip}
     sizes="(max-width: 768px) 100vw, 768px"
   />
   ```

How the loader behaves:

- `separeImageLoader` replaces `w` (and `q`) and scales `h` to keep the ratio, so the crop rectangle from the builder still applies.
- Like next-sanity's loader, it adds `auto=format` (AVIF or WebP for the browser) and `fit=max` (never wider than the image), unless the URL already sets `fm`, `auto` or `fit`.
- When the browser crops instead (`object-fit: cover`), use `hotspotToObjectPosition(image)` as CSS `object-position`.
- For a [preset](images.md#named-presets) URL (`urlFor(image).preset('card').url()`), it sets only `w`. The preset chooses format, fit and quality, so the `quality` prop has no effect. This also works when the project serves [presets only](images.md#presets-only).
- `w` is a [ladder width](#the-width-ladder), never wider than the image. The server makes these sizes ahead ([Sizes before the first visitor](#sizes-before-the-first-visitor)).

## Sizes before the first visitor

The first view of a page with new images would wait while the server makes their sizes. Separe makes them before anyone asks, in the background.

**When.**

- When an image is uploaded (Studio, API, MCP, URL import, replacing a file).
- When a document that uses images is published. This also makes the sizes of the image field's crop and hotspot.
- Both wait for a pause in writes: the work starts once nothing was written for two seconds, and at the latest 30 seconds after the first image came in. A run of publishes (a bulk action, an agent, an import with notifications) is not slowed by the sizes of its images. A size someone asks for meanwhile is made on request.
- `separe-server demo` leaves the demo's images warm: it makes the WebP sizes, and the server makes the AVIF sizes after it starts. Until then, an AVIF request gets the WebP of its size at once (see [Under load](images.md#under-load)).
- After an import, a restore or a promotion of a dataset, for the images it brought.

**Which sizes.** For each image:

- the [ladder widths](#the-width-ladder) from 256 px up to the image's width and `settings.media.warm.maxWidth` (default 3840), plus the image's own width;
- as AVIF and WebP, the two formats `auto=format` serves, with the parameters the helpers send (`w`, `auto=format`, `fit=max`, quality 75);
- with and without the crop of the image field;
- the [optimized rendition](#optimized-delivery) of the plain URL.

A 2000 px screenshot gets 20 sizes. In a project that serves [presets only](images.md#presets-only), each preset is made instead of the ladder. SVGs and animated images are served as stored, so they get none.

**What your site adds.** Two settings tell the server what else your site asks for:

- **`qualities`**: other `quality` values your images use besides 75, such as the `images.qualities` of your Next.js config. Each one adds the ladder again in that quality.
- **`aspectRatios`**: the shapes your site crops to with width, height and `fit('crop')`, as in [Next.js images](#nextjs-images). `"2:1"` covers `urlFor(image).width(1600).height(800).fit('crop')` given to next/image: each ladder width, with the height scaled and the hotspot window the SDK cuts.

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "settings": { "media": { "warm": {
        "qualities": [90], "aspectRatios": ["2:1", "8:5"]
      } } } }'
```

- At most four of each. Every value adds a full set of sizes to every image, so list only what your pages use.
- The ratio must equal width:height of your URLs: `1600×800` is `"2:1"`, `1200×630` is `"40:21"` or `"1200:630"`.

**Made on request, not ahead.** The server cannot know these, so the first request makes them:

- exact widths that are not ladder widths, such as `.width(1998)`;
- `srcset()` with a height, and width and height without `fit('crop')`;
- other parameters: `blur`, `sat`, `bg`, `pad`, a crop mode, a focal point, `dpr`;
- formats other than AVIF and WebP (`fm=jpg`, `fm=png`).

**Never in the way.**

- Visitors first. Background work starts only when no visitor's size waits, and it never takes the last free slot.
- At most 5000 sizes wait. More are dropped, and made on request instead.
- It pauses while the transform cache is above 80 % of `SEPARE_IMAGE_CACHE_MB`. It never pushes out sizes visitors use.
- Waiting work survives a restart. The server keeps the images whose sizes are not all made yet in `warm-pending.json`, next to the image cache. About five seconds after the next start, it skips what is cached and queues the rest. A crash loses at most the last second of that list. Those sizes are made on request or by the next warm.

**Private files.** Form uploads, comment attachments and files of private documents are never made ahead: their sizes are never cached ([Private files](other-files-and-privacy.md#private-files)). Images of [private datasets](other-files-and-privacy.md#private-datasets) are made into the same cache as a reader's request would. Every request still needs its signature or a session.

**Turn it off or narrow it.** In **Settings › Media › Make sizes before the first visitor**, or over the API:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "settings": { "media": { "warm": { "enabled": true, "maxWidth": 2048 } } } }'
```

The same screen sets the other qualities and the cropped shapes.

### Warm on demand

The server makes the sizes by itself after an import, a restore and a promotion of a dataset. Before a launch, or after a change to the shapes the site uses, make the sizes of a document, a list of images, or everything published in a dataset. A dry run counts the sizes first.

```bash
# everything published, counted first
npx separe api POST '/p/{project}/v1/assets/production/warm' --data '{"all": true, "dryRun": true}'
npx separe api POST '/p/{project}/v1/assets/production/warm' --data '{"all": true}'

# one document, or a list of images
npx separe api POST '/p/{project}/v1/assets/production/warm' --data '{"documentId": "<documentId>"}'
npx separe api POST '/p/{project}/v1/assets/production/warm' --data '{"assetIds": ["image-…", "image-…"], "wait": true}'
```

`separe api` finds the server and the token like every remote command: `--url`, `--project` and `--token`, `separe.config.*`, the `SEPARE_*` variables or your login ([CLI: api](../../reference/cli/content.md#api)).

- **HTTP:** the body has one of `documentId`, `assetIds` (an array) or `all: true`, plus `dryRun` or `wait`.

  ```http
  POST /p/:projectId/v1/assets/:dataset/warm
  ```

- **MCP:** `call_api` `POST /p/<project>/v1/assets/<dataset>/warm`, with `dryRun: true` first.
- **Permission:** `assets:write` on the dataset. Read tokens, which websites often expose, cannot spend server time on it.
- **The answer:** how many images and sizes, how many were already made, queued, already queued (`pending`), dropped (`dropped`, the queue is full) or not queued because the cache is full (`cacheFull`). Skipped images come with a reason: `not_found`, `not_an_image`, `private`, `svg`, `animated` or `missing_file`.
- **`wait`** answers when the sizes are made.
- It works whether or not `settings.media.warm.enabled` is on.
- `400 invalid_warm_request` when none or more than one of `documentId`, `assetIds` and `all` is given, or more than 1000 asset ids.

## Image optimization

Without a CDN in front, a 10 MB photo uploaded from a phone would be sent to every visitor as 10 MB. Separe keeps images small in two places. Both are on by default, and set in **Settings › Media › Image optimization**.

### Optimized delivery

A plain image URL, without transform parameters, serves an optimized rendition instead of the stored file. Compare the two:

```bash
PHOTO="$SEPARE/images/$PROJECT/production/<sha1>-6000x4000.jpg"

curl -sI "$PHOTO" -H 'Accept: image/avif,image/webp,*/*' | grep -i content-type
# content-type: image/avif   (2560 × 1707)
curl -sI "$PHOTO?original=1" | grep -i content-type
# content-type: image/jpeg   (the stored file)
```

- **Format by browser:** AVIF when the request's `Accept` header allows it, else WebP, else the image's own format (like `auto=format`). Responses carry `Vary: Accept`, so caches keep one copy per format.
- **Size:** the long edge is capped at `settings.media.delivery.maxDimension` (default 2560 px). Smaller images keep their size. Nothing is enlarged.
- **Quality:** `settings.media.delivery.quality` (default 80).
- **Never worse:** when the rendition would not be smaller than the stored file (a small, well-compressed image), the stored file is served.
- **Untouched:** [animated images](images.md#animated-images) and SVG are served as stored.
- **The stored file:**
  - `?original=1` serves it byte for byte. Next to transform parameters (`?w=800`, `?fm=png`) it is ignored.
  - `?dl=<name>` always downloads the stored file. The Studio's **Download** uses this.
- **Cache.** Renditions go through the same disk cache as transforms (`SEPARE_IMAGE_CACHE_MB`) and carry an `ETag`, so a revalidation answers `304`.
- **Private datasets.** Their assets still need their signed URL.
- **Turn it off.** `settings.media.delivery.optimize: false`: plain URLs serve the stored file.

Responses stay `Cache-Control: public, max-age=31536000, immutable`. After you change the delivery settings, browsers and CDNs that cached a plain URL keep the earlier rendition until it expires or you purge the CDN.

### Resize on upload

An uploaded raster image (JPEG, PNG, WebP, AVIF) whose long edge is above `settings.media.upload.maxDimension` (default 4096 px) is stored downscaled to that size.

- **Format.** It keeps its own format: JPEG and WebP at quality 90, AVIF at 70, PNG lossless.
- **Orientation.** The EXIF orientation is applied first, so the stored file is upright. Metadata follows [Photo metadata](other-files-and-privacy.md#photo-metadata).
- **What is never changed.** Images within the limit are stored byte for byte. Animated images, GIF and SVG are never changed. If re-encoding would not make the file smaller, the upload is stored as is.
- **The record.** The asset records what happened in `metadata.optimized: { from: { width, height, size }, to: { width, height, size } }`. `from.size` is the uploaded file. The asset's id, dimensions and `size` are those of the stored file.
- **Deduplication still works.** Resizing is deterministic, so the same file uploaded twice gives the same stored bytes and the same asset.
- **Every upload path.** It applies to the Studio, `POST /assets/images/:dataset`, URL import, MCP `upload_asset`, the SDK, form uploads, replacing a file and Sanity archive imports.
- **Turn it off.** `settings.media.upload.resize: false` stores every upload as it is.

### In the Studio

The asset detail shows an **Optimization** block under the file facts for images. Each part appears only while its setting is on.

- **With resize on upload on:** for example **Resized from 6000 × 4000 · 10.2 MB to 4096 × 2731 · 2.1 MB (−79 %)**. Or it says why the image was not resized: it is within the limit, it was stored larger than the limit, or it is an animated image, GIF or SVG, which are never changed.
- **With optimized delivery on:** what websites receive for a typical browser, for example **Delivered as AVIF · 2560 px · 186 KB (original 2.1 MB)**. It is read from the server's cached rendition (the `rendition` route of the asset).
- **Optimize**, for an image stored larger than the limit. It asks for confirmation, then stores the image again at the limit.

Uploads that were resized show the same "Resized from …" note in the upload notification.

#### Optimize an older image

An image is stored larger than the limit when it was uploaded while resize on upload was off, or while the limit was higher.

- **Studio:** **Optimize** in the Optimization block.
- **HTTP:** the `optimize` route, with `dryRun`.

  ```http
  POST /p/:projectId/v1/assets/:dataset/:assetId/optimize
  ```

- **MCP:** `call_api` on that route, with `dryRun`.

Because asset ids are content hashes, this works like [Replacing a file](library.md#replacing-a-file):

- A new asset inherits the title, alt text, credit, focal point and crop.
- Every reference (drafts and published) is repointed in one transaction.
- The old asset is deleted.

Rules:

- It needs `assets:write`, and `content:publish` when published documents use the image.
- It is refused with `409 optimization_disabled` while resize on upload is off.
- It is refused with `409 nothing_to_optimize` when there is nothing to do.
- There is no bulk optimize.

## Running without a CDN

Separe can serve a site's media by itself:

1. Keep the defaults. Plain image URLs are AVIF or WebP at most 2560 px, and uploads are stored at most 4096 px. A 10 MB, 6000 px photo is stored at about 2 to 3.5 MB, and reaches visitors at a few hundred KB.
2. Use sized URLs on your pages where you can. Every size is made once and cached on disk. Use the builder, or `next/image` with `separeImageLoader`:

   ```ts
   urlFor(image).width(800).auto('format')
   ```

3. Give the transform cache room on fast disk (`SEPARE_IMAGE_CACHE_MB`, default 2048). See [Performance and caching](../../self-hosting/performance-and-caching.md#image-delivery-without-a-cdn).
4. A reverse proxy (Caddy, nginx) may cache `/images/` responses. Keep `Vary: Accept`.

A CDN in front ([A CDN in front of images](#a-cdn-in-front-of-images)) still helps with traffic far from your server. It is not needed to keep pages light.

## A CDN in front of images

Image URLs never change their content: a new file gets a new URL, and every size is its own URL. A CDN can keep them for good.

**What to configure.**

- **Cache key: the full URL, query string included.** Do not sort or strip parameters.
- **`Accept`.** `auto=format` and plain URLs answer AVIF or WebP by the `Accept` header, with `Vary: Accept`. Vary the cache on `Accept`, ideally normalised to AVIF, WebP or other. If the CDN cannot, use `fm=webp` in your URLs instead of `auto=format`.
- **Respect the origin's `Cache-Control`.**
  - Sizes and files: `public, max-age=31536000, immutable`.
  - [WebP answers](images.md#under-load) while the AVIF is made: `public, max-age=60`. Keep them 60 seconds, not longer.
  - Fallbacks under load: `no-store`. Never cache them.
  - Images of private datasets: `private`. Never cache them.
- **No cookies.** Do not forward them.

**Cloudflare.** With the CMS host proxied, add a Cache Rule:

```text
When:  Hostname equals cms.example.com  AND  URI Path starts with /images/
Then:  Eligible for cache
       Edge TTL: Use cache-control header if present, bypass cache if not
       Browser TTL: Respect origin
       Cache key: query string All
```

Turn on *Vary for Images* for `auto=format` (paid plans), or use `fm=webp`. Leave Cloudflare's own image resizing off.

**A reverse proxy that caches.** nginx can cache `/images/`. Caddy needs the cache-handler plugin.

```nginx
proxy_cache_path /var/cache/nginx/separe keys_zone=separe_images:50m max_size=10g inactive=30d;

location /images/ {
  proxy_pass http://127.0.0.1:4400;
  proxy_set_header Host $host;
  proxy_cache separe_images;
  proxy_cache_key "$scheme$host$request_uri$http_accept";
  proxy_ignore_headers Set-Cookie;
}
```

nginx honours `Cache-Control` and does not store `no-store` or `private` answers. The key holds the `Accept` header, so it keeps one copy per browser kind.

**What a CDN does not solve.** The first request for a size still reaches the server and waits for the transform. [Sizes before the first visitor](#sizes-before-the-first-visitor) covers that.

For a media host of its own (`SEPARE_MEDIA_URL`) and Bunny or CloudFront, see [Media CDN](../../self-hosting/performance-and-caching.md#media-cdn).
