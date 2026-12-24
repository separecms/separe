---
updated: 2026-12-24
---

# HTTP API: assets

Uploads, the media library, folders, attachments, versions and the asset CDN that serves images and files.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Assets](#assets)
- [Asset CDN](#asset-cdn)

## Assets

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/p/:projectId/v1/assets/images/:dataset` | `assets:write` | Upload an image. |
| POST | `/p/:projectId/v1/assets/files/:dataset` | `assets:write` | Upload any file (same options). |
| POST | `/p/:projectId/v1/assets/import/:dataset` | `assets:write` | Upload from a URL the server downloads. |
| DELETE | `/p/:projectId/v1/assets/:dataset/:assetId?force=true` | `assets:write` | Delete one asset. |

- **DELETE `/p/:projectId/v1/assets/:dataset/:assetId?force=true`**: deletes a library file or a private file you can read, and the blob when no other dataset uses it. Many assets at once: the bulk `delete` below.
  - The answer is `{ ok, deleted, versions, dryRun }`. `?dryRun=1` previews it, for private files too.
  - `409 reference_integrity` while documents reference it, unless `force`.
  - `force` needs `content:write` on every type that uses the asset, else `403 forbidden` with `details.types`.
  - `403 forbidden` (also with `force`) while documents outside your read scope use it. Private files you may not read are `404`.
  - The file in use goes with its earlier [versions](../../guides/images-and-media/library.md#versions), which the same checks cover.
- **POST `/p/:projectId/v1/assets/import/:dataset`**: the body is below. The download is SSRF-protected.

  ```text
  { url, filename?, title?, altText?, kind?: "image" | "file", folder?, visibility? }
  ```

- **POST `/p/:projectId/v1/assets/images/:dataset`**: a raw body with `Content-Type`, or `multipart/form-data` with a `file` field.
  - Query: `filename`, `title`, `altText`, `accept`, `maxSize`, `folder` and `visibility` (`public` or `private`, see [Visibility](#visibility-of-files-and-folders)).
  - `folder` is a [folder](#media-folders) to put the new file in (`404 asset_folder_not_found` before anything is stored).

Request:

```bash
curl -X POST \
  "$SEPARE/p/$PROJECT/v1/assets/images/production?filename=team.png&altText=Our%20team" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: image/png' \
  --data-binary @team.png
```

Response:

```json
{
  "document": {
    "_id": "image-0b762e3a6f64678a26983ba045e271679b14e55b-1200x800-png",
    "_type": "separe.imageAsset",
    "assetId": "0b762e3a6f64678a26983ba045e271679b14e55b",
    "sha1hash": "0b762e3a…",
    "extension": "png",
    "mimeType": "image/png",
    "size": 14269,
    "originalFilename": "team.png",
    "title": "", "altText": "Our team", "description": "", "tags": [],
    "metadata": {
      "dimensions": { "width": 1200, "height": 800, "aspectRatio": 1.5 },
      "hasAlpha": false, "isOpaque": true,
      "palette": { "dominant": { "background": "#2858c8", "foreground": "#ffffff" } },
      "lqip": "data:image/webp;base64,UklGR…"
    },
    "path": "images/0b762e3a…-1200x800.png",
    "url": "http://localhost:4400/images/<projectId>/production/0b762e3a…-1200x800.png",
    "_rev": "…", "_createdAt": "…", "_updatedAt": "…"
  },
  "deduplicated": false
}
```

The answer is `201` for a new asset. It is `200` with `"deduplicated": true` when the same bytes were uploaded before. A `title` or `altText` sent along then fills the existing asset's when it has none. Existing values stay.

An image that looks like one already in the dataset's library also returns `similar`. It is a warning: the upload is stored either way.

```text
"similar": [{ _id, title, filename, url, dimensions, size, createdAt, distance, similarity }]
```

- It lists at most 5 [near-duplicates](../../guides/images-and-media/library.md#near-duplicates), nearest first.
- It is left out when there are none, for files and private files, and for callers without `content:read` on the dataset.

Optional checks:

- `accept` (a field's accept list, for example `image/*,.pdf`) refuses other detected types with `415 asset_type_not_accepted`.
- `maxSize` (bytes, a field's `options.maxSize`) refuses larger files with `413 asset_too_large` (`details: { size, maxSize }`).

SVGs are stored sanitized (`415 invalid_svg` for malformed files). Edit metadata with `PATCH` below, or with a mutation `patch` on the asset id. See [Media library](../../guides/images-and-media.md).

Errors:

- `413 too_large`;
- `415 unsupported_media_type` (not an image);
- `422 invalid_image`: the file is an image type but does not decode (damaged or cut short);
- `400 empty_upload`;
- `400 invalid_url`: a bad or non-http(s) import URL;
- `400 private_address`: an import URL that resolves to a private, loopback or link-local address;
- `502 fetch_failed`.

### Media library

Private (form) assets are not listed. Responses are `Cache-Control: private, no-store`.
Where the table says "+ documents", the route also needs `content:write` or `content:publish` on the documents it changes.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/assets/:dataset` | `content:read` | List with filters and paging. |
| GET | `/p/:projectId/v1/assets/:dataset/stats` | `content:read` | The [storage overview](#storage-overview) of the dataset. |
| GET | `/p/:projectId/v1/assets/:dataset/:assetId` | `content:read` | The asset's detail: usage, URLs, optimization, history. |
| PATCH | `/p/:projectId/v1/assets/:dataset/:assetId` | `assets:write` | Change the asset's metadata. |
| GET | `/p/:projectId/v1/assets/:dataset/:assetId/rendition` | `content:read` | Images: what the plain URL delivers to a typical browser (AVIF, else WebP). |
| GET | `/p/:projectId/v1/assets/:dataset/:assetId/similar` | `content:read` | Library images that look like this one. |
| POST | `/p/:projectId/v1/assets/:dataset/:assetId/edit` | `assets:write` + documents | Edit an image and save it as the file's next version. |
| POST | `/p/:projectId/v1/assets/:dataset/warm` | `assets:write` | Make the image sizes websites ask for, in the background. |
| POST | `/p/:projectId/v1/assets/:dataset/:assetId/optimize` | `assets:write` (+ `content:publish` for published documents) | Store an oversized image downscaled. |
| POST | `/p/:projectId/v1/assets/:dataset/:assetId/replace` | `assets:write` + documents | Replace the file: raw body or multipart `file`. |
| POST | `/p/:projectId/v1/assets/:dataset/:assetId/restore` | `assets:write` + documents | Make an earlier version current again. |
| POST | `/p/:projectId/v1/assets/:dataset/:assetId/transcribe` | `content:write` + `ai:use` | Transcribe an audio or video file. |
| GET | `/p/:projectId/v1/transcripts/:dataset/:documentId.vtt` | as document reads | The transcript of an audio or video field as WebVTT. |
| PUT | `/p/:projectId/v1/assets/:dataset/:assetId/thumbnail` | `assets:write` | Set the preview of a file asset. |
| POST | `/p/:projectId/v1/assets/:dataset/bulk` | `assets:write` | Update or delete up to 500 assets. |
| POST | `/p/:projectId/v1/assets/:dataset/zip` | `content:read` | Download originals as one ZIP. |
| GET | `/p/:projectId/v1/assets/:dataset/folders` | `content:read` | The [folder tree](#media-folders) with file counts. |
| POST | `/p/:projectId/v1/assets/:dataset/folders` | `assets:write` | Create a folder. |
| GET | `/p/:projectId/v1/assets/:dataset/folders/:folderId` | `content:read` | One folder with its counts. |
| PATCH | `/p/:projectId/v1/assets/:dataset/folders/:folderId` | `assets:write` | Rename a folder or move it under another parent. |
| DELETE | `/p/:projectId/v1/assets/:dataset/folders/:folderId` | `assets:write` | Delete a folder: an empty one, or with `moveTo`. |
| POST | `/v1/projects/:projectId/media/rewrite-urls` | `admin` | Point stored asset URLs at the current media host. |

- **GET `/p/:projectId/v1/assets/:dataset/:assetId`**: the asset's detail. `?history=0` skips the history. EXIF GPS is included only with `assets:write`.

  ```text
  {
    asset, kind,
    usage: { count, documents: [{ id, type, typeTitle, title, draft, published }] },
    urls: { original, download, optimized?, presets?, animated?, thumbnail? },
    optimization?, exif?, exifLocationHidden?, similar?, replaces?, replacedBy?, history, traffic?,
    versions: [{
      _id, current, deleted, originalFilename?, mimeType?, size?, dimensions?, url?, thumbnail?, createdAt?,
      replacedAt?
    }]
  }
  ```

  `versions` lists the [versions](../../guides/images-and-media/library.md#versions) of the file, newest first. A deleted one has only `_id` and `deleted: true`.

  - `traffic` is there for callers with `analytics:read`, while the Analytics module is on ([Traffic of the files](#traffic-of-the-files)).
  - An animated image has no `urls.presets`: it is served as uploaded at every URL, and `urls.animated` says so ([Animated images](../../guides/images-and-media/images.md#animated-images)).
  - `urls.presets` starts with the project's [named presets](../../guides/images-and-media/images.md#named-presets) (`?preset=<name>`), listed by name in `urls.namedPresets`. In a "presets only" project they are the only presets.
  - `similar` (raster images): up to 12 [near-duplicates](../../guides/images-and-media/library.md#near-duplicates), as in `GET …/similar`.
- **PATCH `/p/:projectId/v1/assets/:dataset/:assetId`**: changes metadata and returns `{ asset, transactionId }`. `null` clears a field. `?dryRun=1` previews.
  - Fields: `title`, `altText`, `altTextI18n`, `description`, `tags`, `creditLine` and `license`.
  - `source` is `{ name, url, id, prompt, model }` or `null`. `prompt` and `model` describe [AI-generated images](../../extending/ai-assets.md).
  - Images also take `hotspot` (`{ x, y, width, height }`) and `crop` (`{ top, bottom, left, right }`). These are the [defaults](../../guides/images-and-media/images.md#defaults-on-the-asset) for image fields without their own.
- **POST `/v1/projects/:projectId/media/rewrite-urls`**: recomputes the stored `url` (and `metadata.thumbnail.url`) of every public asset from the current media host, after that setting changed. The media host is `SEPARE_MEDIA_URL`, else `SEPARE_PUBLIC_URL`. MCP: `call_api`. CLI: `separe api POST media/rewrite-urls`.
  - The body is `{ dryRun?, datasets? }`, or `?dryRun=1`.
  - The default is all datasets. A dataset-scoped admin rewrites only its own (`403 forbidden` for another).
  - It is idempotent. Private assets are left alone, and `skipped` says why.
  - It returns up to 50 documents per dataset:

    ```text
    {
      dryRun, projectId, mediaBase, changed,
      datasets: [{ dataset, assets, changed, documents: [{ id, from, to, thumbnail? }], truncated }],
      skipped?
    }
    ```

- **GET `/p/:projectId/v1/assets/:dataset`**: `{ assets, page, pageSize, total, pages, sort, order, facets }`, one [page](../http-api.md#paged-lists). Each asset is the asset document plus `kind`, `usageCount` and `uploadedBy` (`{ id, kind: "user" | "token" | "system", name }`). The filters: [List query parameters](#list-query-parameters).
- **GET `/p/:projectId/v1/assets/:dataset/stats`**: query `months` (1–60, default 12) and `largest` (1–100, default 20). Other values are `400 bad_request`. The answer: [Storage overview](#storage-overview).
- **DELETE `/p/:projectId/v1/assets/:dataset/:assetId/suggested-tags`** (`assets:write`): dismisses the [AI tags](../../guides/images-and-media/library.md#tags-for-new-images) that wait on an image. `?tags=a,b` dismisses only these. Returns `{ id, suggestedTags }`, the ones left. An asset with tags waiting carries `suggestedTags` in the library's answers.
- **GET `/p/:projectId/v1/assets/:dataset/:assetId/similar`**: the [near-duplicates](../../guides/images-and-media/library.md#near-duplicates) in the dataset's library, nearest first. Query `maxDistance` (0–32, default 12) and `limit` (1–100, default 20).

  ```text
  {
    id, maxDistance, hashed, reason?,
    similar: [{ _id, title, filename, url, dimensions, size, createdAt, distance, similarity }]
  }
  ```

  - `distance` is how many of the hash's 128 bits differ. `similarity` is a rough percentage.
  - `hashed: false` means the image has no usable hash. `reason` is then `no_detail` (a flat colour) or `svg`.
  - Private files and other datasets are never listed. A file asset is `400 not_an_image`.
- **GET `/p/:projectId/v1/assets/:dataset/:assetId/rendition`**: the rendition is made and cached now if needed.

  ```text
  { format, original, size, originalSize, width, height, maxDimension?, quality?, reason? }
  ```

  - `original: true` when the stored file is served. `reason` is then `svg`, `animated` or `smaller`.
  - `409 optimization_disabled` while `settings.media.delivery.optimize` is `false`.
- **POST `/p/:projectId/v1/assets/:dataset/warm`**: see [Sizes before the first visitor](../../guides/images-and-media/delivery.md#sizes-before-the-first-visitor).
  - The body names exactly one of `documentId`, `assetIds` (up to 1000) or `all: true`, else `400 invalid_warm_request`.
  - `dryRun` (body or query) returns `toMake` instead of queueing. `wait: true` answers when the sizes are made (`made`).
  - Skip reasons: `not_found`, `not_an_image`, `private`, `svg`, `animated`, `missing_file`.
  - The answer:

    ```text
    { dryRun, dataset, images, sizes, cached, queued, pending, dropped, cacheFull,
      made?, skipped: [{ id, reason }], skippedCount }
    ```

- **POST `/p/:projectId/v1/assets/:dataset/:assetId/optimize`**: for an image over `settings.media.upload.maxDimension` that was stored before optimization existed. It is stored downscaled, like a replace with the smaller file. See [Image optimization](../../guides/images-and-media/delivery.md#in-the-studio).
  - The answer is `201 { previousId, newId, documents, optimized: { from, to }, asset, deletedOld: true, … }`.
  - `dryRun` (body or query) returns the plan (`200`).
  - `409 optimization_disabled` while `settings.media.upload.resize` is `false`, `409 nothing_to_optimize` otherwise.
- **POST `/p/:projectId/v1/assets/:dataset/:assetId/replace`**: see [Replacing a file](../../guides/images-and-media/library.md#replacing-a-file).
  - Query: `filename`, `scope` (`all` or `drafts`), `deleteOld=1` and `dryRun=1`.
  - The answer is `201 { previousId, newId, scope, documents, aspectRatioChanged, asset, deletedOld, transactionId }`.
  - A dry run answers `200`, without `asset`.
- **POST `/p/:projectId/v1/assets/:dataset/:assetId/restore`**: `:assetId` is the file in use. See [Versions](../../guides/images-and-media/library.md#versions).
  - The body is `{ versionId, scope?, dryRun? }`. `scope` is `all` (the default) or `drafts`.
  - The answer is `201 { previousId, newId, scope, documents, aspectRatioChanged, restored: true, asset, transactionId }`. A dry run answers `200`, without `asset`.
  - Refusals: `409 not_current_version` when `:assetId` is an earlier version (`details.current` names the file in use), `409 already_current`, `409 version_deleted`, and `404 not_found` when `versionId` is not a version of the file.
- **POST `/p/:projectId/v1/assets/:dataset/:assetId/transcribe`**: `{ lang?, prompt?, dryRun? }` returns the [transcript](error-codes/media-and-forms.md#transcripts) of an audio or video file. Nothing is stored.
- **GET `/p/:projectId/v1/transcripts/:dataset/:documentId.vtt`**: `?field=<field path>` is required. `perspective=drafts` needs `content:read`. `404 transcript_not_found`.
- **PUT `/p/:projectId/v1/assets/:dataset/:assetId/thumbnail`**: a PNG, JPEG or WebP of at most 4 MB, re-encoded to WebP of at most 640 px (`422 invalid_image` when it does not decode). The query hints `duration`, `width`, `height` and `pages` fill missing metadata only.
- **POST `/p/:projectId/v1/assets/:dataset/zip`**: `{ ids }` (at most 1000 files and 2 GB) returns an `application/zip` of the originals, named by their original file names.
- **POST `/p/:projectId/v1/assets/:dataset/:assetId/edit`**: rotate, flip, crop or scale down an image ([image editor](../../guides/images-and-media/library.md#editing-an-image)). `:assetId` is the file in use.
  - The body is the edit plus `scope?`, `dryRun?` and `preview?`:

    ```json
    {
      "rotate": 90, "flipHorizontal": false, "flipVertical": false,
      "crop": { "left": 0, "top": 120, "width": 1080, "height": 1080 },
      "maxWidth": 800, "maxHeight": null,
      "scope": "all", "dryRun": true, "preview": true
    }
    ```

  - The operations apply in the order rotate, flip, crop, scale. `rotate` is `0`, `90`, `180` or `270` degrees clockwise (`-90` means `270`).
  - `crop` is in pixels of the image after rotate and flip. `{ "aspectRatio": "16:9" }` instead takes the largest crop of that shape, centred on the focal point.
  - `maxWidth` and `maxHeight` scale down to fit. They never enlarge.
  - The answer is `201` with the [replace](#media-library) fields and `{ width, height, edit, hotspot, crop, notes }`. `notes` says when the focal point or the default crop was moved or reset.
  - A dry run answers `200` without `asset` and writes nothing. With `preview: true` it adds `preview`, a WebP data URL of at most 1024 px.
  - A dry run also says `needs` and `allowed` (with `required`, `denied` and `hint` when the caller may not change the documents). The same check refuses the save with `403 forbidden` before anything is uploaded.
  - `maxWidth` and `maxHeight` are 1 to 20000. With resize on upload (`settings.media.upload`), the edit applies that limit too, so `width` and `height` are the saved size.
  - Refusals: `400 invalid_edit`, `400 nothing_to_edit` (the edit changes no pixel, or scaling would enlarge), `400 not_an_image`, `422 image_not_editable` (`details.reason` is `svg`, `animated` or `format`), and `409 not_current_version`.
- **POST `/p/:projectId/v1/assets/:dataset/bulk`**: up to 500 `ids` (`413 too_large` above). `dryRun: true` writes nothing.
  - **Update**: the same change to tags, credit, licence, source or folder on every asset ([Bulk edits](../../guides/images-and-media/library.md#bulk-edits)).

    ```text
    { action: "update", ids, addTags?, removeTags?, creditLine?, license?, source?, folder? }
    → { action, updated, unchanged, changes: [{ id, fields }], versions?, transactionId, dryRun }
    ```

    - `addTags` and `removeTags` change each tag list (case-insensitive). `null` or `""` clears a field.
    - `folder` (an id, a path or `root`) moves the assets, with the earlier versions of a file in use (`versions` in the answer).
    - Other fields are `400 invalid_asset_field`. `transactionId` is `null` in a dry run.
  - **Delete**: a file in use goes with its earlier versions (`deletedVersions`), and the checks cover them too.

    ```text
    { action: "delete", ids, force? }
    → { deleted, deletedVersions, dryRun,
        blocked: [{ id, referencedBy, versions?, outsideScope?, notWritable? }] }
    ```

    - `outsideScope` counts documents you may not read that use the asset. They block it even with `force`.
    - `notWritable` lists the types of its users you may not write. They block a forced delete.
  - Private files are not in the library: their ids answer `404 not_found`. Delete one you can read with the single `DELETE`, or through [Attachments](#attachments).

#### List query parameters

`GET /p/:projectId/v1/assets/:dataset` takes these filters. Lists are comma separated. Values within a list are OR, parameters are AND.

| Parameter | Example | Meaning |
|---|---|---|
| `kind` | `image,vector` | `image`, `vector` (SVG), `pdf`, `document`, `video`, `audio`, `archive`, `other` |
| `mime` | `video/*,application/pdf` | Exact MIME types or `type/*` |
| `tag` | `press,team` | Any of these tags (case-insensitive) |
| `uploader` | `usr_…,tok_…` | Uploader ids (from `facets.uploaders`) |
| `usage` | `used` | `used`, `unused`, `unrequested` (used, and [no request in 90 days](#traffic-of-the-files)) or `all` |
| `visibility` | `private` | `public` or `private` files, by what holds for the file: its own state or a private folder |
| `alt` | `missing` | Images (raster and SVG) `missing` or `present` alt text in the project's default language (the asset's `altText`, see [Alt text](../../guides/images-and-media/images.md#alt-text)), or `all`. Other kinds never match `missing` or `present`. |
| `from`, `to` | `2026-11-01`, `2026-11-06T12:00:00Z` | Upload time, inclusive. A date alone is the whole UTC day; the Studio sends local-time ISO bounds. |
| `q` | `annual report` | Words matched in file name, title, alt text, description, tags, credit, MIME type and id |
| `accept` | `image/*,.pdf` | A field's accept list |
| `duplicates` | `1` | Only images with a [near-duplicate](../../guides/images-and-media/library.md#near-duplicates) in the dataset |
| `similarTo` | `image-…` | Only images that look like this asset |
| `suggested` | `1` | Only images with [AI tags](../../guides/images-and-media/library.md#tags-for-new-images) waiting for a review |
| `versions` | `all` | `current` (default) leaves out the earlier [versions](../../guides/images-and-media/library.md#versions) of replaced files; `all` lists them too |
| `sort` | `size` | `created` (upload time, the default), `name`, `size` or `requests` ([90 days](#traffic-of-the-files)) |
| `order` | `asc` | `desc` (the default: newest and largest first) or `asc`; `name` sorts A to Z unless `order` is `desc` |
| `folder` | `Brand/Spring 2026` | A [folder](#media-folders) id, a path, or `root` for files in no folder. An unknown folder is `404 asset_folder_not_found` |
| `subfolders` | `true` | With `folder`: also the files of the folders below it |
| `page`, `pageSize` | `2`, `60` | The [page](../http-api.md#paged-lists); `pageSize` defaults to 20, at most 200 |

`facets` count every asset that matches the other filters: `kinds`, `mimeTypes`, `tags`, `uploaders`, `usage`, `visibility`, `altText` (`{ missing, present }`, images only), `suggestedTags` (images with AI tags waiting, only while there are some) and `nearDuplicates` (a number, only in answers to `duplicates=1`).

The unused PDFs and documents uploaded since October, largest first:

```bash
curl -G "$SEPARE/p/$PROJECT/v1/assets/production" \
  -H "Authorization: Bearer $TOKEN" \
  -d kind=pdf,document \
  -d from=2026-10-01 \
  -d usage=unused \
  -d sort=size
```

#### Traffic of the files

`sort=requests` and `usage=unrequested` read the [media traffic](../../self-hosting/analytics.md#media-traffic) of the last 90 days. They need `analytics:read` (`403 forbidden`) and the Analytics module (`404 module_disabled`).

- Each asset then has `requests`: without those of the Studio, and with those of its earlier versions.
- The answer has `traffic: { days, since, coveredDays, complete }`. While `complete` is `false`, the recording covers less than 90 days.
- `usage=unrequested` lists files that documents use, that were uploaded more than 90 days ago, and that nobody but the Studio asked for.

The detail of one asset has `traffic`:

```text
{ days, since, counts: "requests_that_reached_separe", mediaHost,
  totals: { requests, bytes, downloads, errors, notModified, plays }, lastDay, large: { requests, bytes } | null,
  series: [{ t, …counts }], sources: [{ source, requests }], origins: [{ origin, requests }], versions }
```

#### Storage overview

`GET /p/:projectId/v1/assets/:dataset/stats` (MCP `get_media_stats`) aggregates the dataset's library assets. Private form uploads are not counted.

```json
{
  "dataset": "production",
  "generatedAt": "2026-11-12T09:30:00.000Z",
  "totals": { "count": 412, "bytes": 873400112 },
  "byKind": {
    "image": { "count": 380, "bytes": 512000000 },
    "vector": { "count": 4, "bytes": 18000 },
    "pdf": { "count": 20, "bytes": 61000000 },
    "document": { "count": 0, "bytes": 0 },
    "video": { "count": 3, "bytes": 300000000 },
    "audio": { "count": 0, "bytes": 0 },
    "archive": { "count": 0, "bytes": 0 },
    "other": { "count": 5, "bytes": 382112 }
  },
  "growth": {
    "months": 12,
    "series": [{ "month": "2025-12", "count": 31, "bytes": 40211000,
                 "totalCount": 120, "totalBytes": 301000000 }]
  },
  "largest": [{
    "_id": "file-…-mp4", "_type": "separe.fileAsset", "title": null,
    "originalFilename": "intro.mp4", "kind": "video", "mimeType": "video/mp4",
    "extension": "mp4", "size": 180000000,
    "dimensions": { "width": 1920, "height": 1080 },
    "usageCount": 1, "optimizable": false, "url": "…", "thumbnail": "…",
    "createdAt": "2026-03-02T10:00:00Z"
  }],
  "unused": { "count": 37, "bytes": 21000000 },
  "unusedPublic": { "count": 30, "bytes": 18000000, "files": [{ "_id": "image-…", "…": "…" }] },
  "missingAlt": { "count": 52, "images": 384 },
  "project": {
    "count": 430, "bytes": 880000000, "byKind": { "…": "…" },
    "datasets": [
      { "name": "production", "count": 412, "bytes": 873400112 },
      { "name": "staging", "count": 40, "bytes": 9000000 }
    ]
  },
  "quota": { "limit": 10737418240, "used": 2100000000 },
  "transformCache": { "bytes": 52000000, "files": 812, "maxBytes": 2147483648 }
}
```

- `byKind` always lists every kind. `growth.series` has one entry per UTC month, oldest first: `count` and `bytes` uploaded that month, `totalCount` and `totalBytes` at its end. It is computed from the upload dates of the files that exist now, so deleted files are not counted.
- `largest`: sorted by size.
  - `usageCount` is the number of documents that reference the file: drafts and published, those you may read.
  - `optimizable` is `true` for an image the [Optimize](../../guides/images-and-media/delivery.md#in-the-studio) action (`POST …/:assetId/optimize`) can still shrink.
- `unusedPublic`: the unused files that anyone can open by their address (`?usage=unused&visibility=public`), and the 10 biggest of them in the shape of `largest`. `null` in a private dataset.
- `unused` matches `?usage=unused`, `missingAlt.count` matches `?alt=missing` (`images` is the number of image assets).
- `project` covers every dataset of the project the caller may read (`content:read` on it). Dataset-scoped tokens see their datasets only.
  - Its totals count each file once, because datasets share files.
  - The `datasets` rows count per dataset.
- `quota` is the [organization's](organizations.md#organizations) storage quota and usage, `null` when no quota is set or the caller cannot upload (`assets:write`). `transformCache` (the image transform cache of the whole server, `SEPARE_IMAGE_CACHE_MB`) is only present for instance admins.

### Media folders

Nested folders of the media library, per dataset. A file's folder is the `folder` field of its asset document; its URL never changes. See [Folders](../../guides/images-and-media/library.md#folders).

- **Folder arguments** (`:folderId`, `parent`, `moveTo`, `folder`) take a folder id (`fld_…`), a path of names from the top level (`Brand/Spring 2026`, case-insensitive), or `root` for the top level.
- **Limits:** 8 levels, 2000 folders per dataset, names of 1 to 120 characters without `/`, unique among siblings, 500 files per move.
- **Names** are stored in Unicode NFC without control and format characters (zero-width spaces, soft hyphens). Siblings and paths compare on that form, case-insensitively. `root` and `fld_…` names are refused (`invalid_folder_name`).
- **An empty, blank or slashes-only** folder argument is `404 asset_folder_not_found`. Only `root` (or leaving `parent` out) means the top level.
- **Dry runs:** every write takes `dryRun` (in the body, or `?dryRun=1`) and returns what it would do.
- **Writes** need a writable project and dataset (not archived or frozen).

A folder looks like this:

```json
{
  "id": "fld_3k9x…", "name": "Spring 2026", "parent": "fld_8a2c…",
  "path": "Brand / Spring 2026", "depth": 2,
  "assetCount": 12, "totalCount": 15, "folderCount": 1,
  "createdAt": "…", "updatedAt": "…"
}
```

`assetCount` counts the files directly inside, `totalCount` adds the folders below it.

- **GET `…/assets/:dataset/folders`**: every folder in tree order (depth first, siblings by name).

  ```text
  { folders: [<folder>…], root: { assetCount, totalCount }, maxDepth: 8 }
  ```

  `root.assetCount` counts the files in no folder, `root.totalCount` every file.
- **POST `…/assets/:dataset/folders`**: `{ name, parent?, visibility? }` → `201 { folder }`.
- **PATCH `…/assets/:dataset/folders/:folderId`**: `{ name?, parent?, visibility? }` → `{ folder, previous: { name, parent, path }, changed, effect }`. Its files and subfolders stay inside. `effect` is what happens to the [visibility](#visibility-of-files-and-folders) of its files.
- **DELETE `…/assets/:dataset/folders/:folderId?moveTo=&dryRun=`**: deletes an empty folder. Files are never deleted.
  - A folder with files or subfolders is `409 asset_folder_not_empty` (`details: { id, assets, folders }`) unless `moveTo` names where they go.
  - `hidden: true` in the details or the answer: private files or folders are inside that the token may not see. They move too; the numbers and lists leave them out.
  - With `moveTo`, its files move there and its subfolders become subfolders there.

  ```text
  { deleted: { id, path }, moveTo: { id, path } | "root" | null,
    movedAssets: [ids], movedFolders: [ids], dryRun }
  ```

- **Moving files**: the [bulk update](#media-library) with `folder`.
  - The body is `{ action: "update", ids, folder, dryRun? }`.
  - `unchanged` lists files already there. `versions` lists the earlier versions of a moved file in use, which move with it.
  - Each move is in the asset's history. Webhooks hear one `asset.updated` (`changed: ["folder"]`).
  - A replace or a version restore puts the file in the folder of the file in use.
- **Uploads** into a folder set it in the upload's own revision, also for a private file.

A file whose folder was deleted, or that came from another dataset, is at the top level.

Dataset copies, promotes, exports and imports, snapshots and restores carry the folders with the same ids ([Folders](../../guides/images-and-media/library.md#folders)). An export lists them in `manifest.json` (`datasets[].folders`; for a selection, only the folders its files use). A new folder whose name a sibling in the target already has gets ` (2)`.

Errors:

- `400 invalid_folder_name`: empty, too long, or with `/`;
- `404 asset_folder_not_found`: no such folder in this dataset, or a private one for a token without the grant;
- `409 asset_folder_exists`: the parent already has a folder of that name (`details: { id, parent }`; without `id` when the token may not see that folder);
- `409 asset_folder_not_empty`: see DELETE;
- `413 too_many_folders`: the dataset has 2000 folders;
- `422 asset_folder_too_deep`: past 8 levels (`details: { maxDepth, depth }`);
- `422 asset_folder_cycle`: a folder moved into itself or below itself, or `moveTo` inside the deleted folder.

MCP: `list_asset_folders`, `update_asset_folder`, and `folder` on `update_assets` (moves files), `list_assets` and `upload_asset`.

### Visibility of files and folders

A file of the library is `public` or `private`. It is private when it is private itself or when any folder above it is. See [Private files and folders](../../guides/images-and-media/private-files.md).

What the library's answers say of a file or a folder:

```json
{
  "visibility": "private",
  "ownVisibility": "public",
  "privateBecauseOf": { "id": "fld_3k9x…", "name": "Contracts" },
  "publicCopies": ["staging"]
}
```

- `visibility` is what holds, `ownVisibility` what is set on the file itself, and `privateBecauseOf` the folder that makes it private.
- `publicCopies` names the public datasets that hold the same bytes as a public file. The address stays open while there is one.
- Callers without the right to a private file get `404 not_found` for it, and lists, counts and facets leave it out. A folder that is private is not in their tree, and naming one in a write is `404 asset_folder_not_found`. Making image sizes ahead skips a private file as `not_found`.

To change it, send `visibility` with an upload, an import, the bulk `update`, or a folder's `POST` or `PATCH`. Making files private needs `assets:write`; whatever makes a private file public also needs `content:publish`, and a token the grant `separe.privateMedia` in `types.read`.

Every such change, a move and a folder's delete included, answers with `effect`, in a dry run too:

- `toPrivate`, `toPublic`: the ids of the files that change (a folder: their numbers).
- `already`: files that are what was asked for.
- `stayPrivate`: `byFolder` (a folder above keeps them private) and `own` (private themselves).
- `documents`, `documentCount`: published documents that lose a file. The list has at most 50.
- `publicCopies`: `[{ id, datasets }]` of files that become private and have a public copy.
- `required`, `allowed`: `content:publish` when files become public, and whether you may do it.

An upload answers with `visibility`. When a private upload finds the same bytes as a public file, the file keeps its state and `visibilityHint` says so.

Errors:

- `400 invalid_visibility`: another value than `public` or `private`;
- `403 media_publish_required`: files would become public, and you may not publish (`details.count`, and `details.files` when you may see them);
- `403 media_private_hidden`: a token without the grant would open files it cannot see;
- `409 media_visibility_api_only`: a plain mutation of the asset document would open a file. Use the routes above;
- `409 private_asset_exists`: an upload of a token without the grant has the bytes of a private file.

### Attachments

Every file outside the media library, from every file source: comment attachments (`comments`), discussion attachments (`discussions`, listed under the project's default dataset), form uploads (`forms`), files of private documents (`private`) and plugin sources (`<plugin>.<name>`). See [Attachments](../../guides/images-and-media/other-files-and-privacy.md#attachments).

- **Permission:** `files:manage` (project owners and admins, the superadmin, custom roles and tokens that grant it). Without it in any dataset of the project, every route answers `403 forbidden` with `details.required: "files:manage"`.
- **Access per file:** each source lists only the files whose use the caller may read (the comment's document, the submission's private type). A file id the caller may not manage is `404 file_not_found`, in every route.
- **File ids** are `<source>:<dataset>:<id>`, such as `forms:production:private-file-<sha1>-pdf`. URL-encode them in paths.
- **States:** `live` (in use, also by a waiting release version, approval, AI proposal or the project settings), `trashed` (used only by something in a Trash), `history` (only earlier versions use it: revisions, published or archived releases, an AI run's undo), `pending` (a comment or discussion upload never sent), `unused` (nothing uses it).
- **What a caller learns** follows its read access: `usedIn` lists only documents and submissions it may read, and `uploadedBy` and the `person` match come only from submissions it may read.

A file looks like this:

```text
{
  id, source, sourceLabel, dataset, name, mimeType, kind, size, width?, height?, pages?, createdAt, state,
  private,
  uploadedBy: { kind: "user" | "token" | "visitor" | "system", id, name } | null,
  usedIn: [{
    kind: "comment" | "discussion" | "submission" | "document" | "release" | "history" | "other", id, label,
    documentId?, documentType?, commentId?, trashed?, studioUrl
  }],
  url, thumbUrl?, downloadUrl, expiresAt,
  can: { delete, copyToLibrary }
}
```

`uploadedBy.name` follows the people rules: the name members see, never an email address. `url`, `thumbUrl` and `downloadUrl` are signed for 30 to 60 minutes.

- **GET `/v1/projects/:projectId/files`**: one page of files, newest first.
  - Filters: `dataset`, `source`, `kind` (`image`, `vector`, `pdf`, `document`, `video`, `audio`, `archive`, `other`), `state`, `uploader` (user or token ids, or `visitor`), `from` and `to` (`YYYY-MM-DD` or ISO), `minSize` and `maxSize` (bytes), `q` (the name contains). Lists are comma-separated.
  - `person`: a user id or an email address. It matches the files that person uploaded, and form uploads whose submission has that address in a field of type `email` (exact, case-insensitive). With a user id, the account's address counts too.
  - Paging: `page`, `pageSize` (default 20, at most 200), `sort` (`createdAt`, `name`, `size`) and `order`.

  ```text
  {
    files: [<file>…],
    page, pageSize, total, pages, sort, order, bytes,
    sources: [{ id, label, description, deleteRule, delete, count, plugin? }],
    facets: {
      kind: [{ id, count }],
      state: [{ id, count }],
      uploaders: [{ id, kind, name, count }],
      datasets
    }
  }
  ```
- **GET `/v1/projects/:projectId/files/sources`**: `{ sources: [{ id, label, description, deleteRule, delete, plugin? }] }`.
- **GET `/v1/projects/:projectId/files/:id`**: `{ file }`.
- **GET `/v1/projects/:projectId/files/:id/content`**: the bytes, with a signed URL (`exp`, `sig`) or a caller with `files:manage`.
  - Always `private` caching, `nosniff`, and a sandboxing CSP for anything but raster images, video, audio and PDF.
  - Inline only for raster images, video, audio, and a PDF in the Studio; everything else downloads. `?dl=1` always downloads.
  - Raster images take the [transform parameters](../../guides/images-and-media/images.md#transform-parameters) (`w`, `h`, `fit`, `auto=format`). Under load they answer like [private files](../../guides/images-and-media/other-files-and-privacy.md#private-files): never `503`, with `X-Image-Fallback` and `Cache-Control: private, no-store` on a fallback. `Range` requests work.
  - `403 invalid_signature`, `410 url_expired`, `401` without a signature or a credential.
- **POST `/v1/projects/:projectId/files/zip`**: `{ ids }` → a streamed ZIP with a folder per source. At most 500 files and 1 GB, and two downloads at once per project (`429 zip_busy`). Entry names are the file names without folders, control characters or `..`; duplicates get ` (2)`.
- **POST `/v1/projects/:projectId/files/delete`**: `{ ids, dryRun? }` (at most 200). Each file follows its source's rule (`sources[].deleteRule`).

  ```text
  { dryRun, deleted: [{ id, name, size, source, dataset }],
    skipped: [{ id, index?, code, reason }], bytes }
  ```

  - `skipped` codes: `file_not_found` (with `index`, the position among the distinct ids; the id is not repeated), `file_in_use` (a file of a private document, or a form upload also used elsewhere), `file_in_trash` (its submission or document is in the Trash), `file_in_history` (only earlier versions use it, or another document's history), `delete_unsupported`, `plugin_failed`, `plugin_refused`.
  - Each file is fetched again with the caller's access first. One activity event `file.deleted` per source and dataset. An AI agent's call is refused (`403 ai_floor`) until a person approves it. The project and the dataset must be writable.
- **POST `/v1/projects/:projectId/files/copy-to-library`**: `{ id, visibility?, folder?, altText?, title?, dryRun? }` → `201 { asset, deduplicated, visibility, dataset }`.
  - `visibility`: `private` (the default for private files: a private asset, signed URLs only) or `library` (an ordinary library asset).
  - Needs `assets:write` in the file's dataset too. Files over 200 MB are refused (`413 too_large`). Recorded as `file.copied_to_library`.
  - `library` from a private file is on the AI floor: inside an AI run it is `403 ai_floor` (`details.floor: "exposes_private"`) until a person approves the call.
- **GET `/v1/projects/:projectId/files/usage`**: the project's stored bytes by source, as the storage quota counts them.

  ```text
  { total, bySource: [{ id, label, bytes }] }
  ```

  `assets` is the media library.
- **GET `/v1/projects/:projectId/files/orphans`**: the last orphans report.

  ```text
  {
    status: "never" | "queued" | "running" | "done" | "failed" | "unsupported", requestedAt, startedAt,
    finishedAt, error,
    report: {
      scannedAt, blobs, bytes,
      orphans: [{ key, group, size, modifiedAt }],
      orphanCount, orphanBytes,
      kept: { recent, unknownAge, unknownName, inTrash, elsewhere },
      minAgeHours
    } | null
  }
  ```
- **POST `/v1/projects/:projectId/files/orphans/scan`**: `202` with the state. A background job runs the scan within seconds; it never runs in the request.
- **POST `/v1/projects/:projectId/files/orphans/cleanup`**: `{ dryRun?, keys? }` → `{ dryRun, deleted: [{ key, group, size, modifiedAt }], bytes, kept: [{ key, reason }] }`.
  - Every file is checked again first (references, the Trash, age). It runs under the project's snapshot lock.
  - Recorded as `files.orphans_cleaned`. An AI agent's cleanup waits for a person.
- The orphans routes cover every dataset of the project: a credential limited to some datasets gets `403`.

Server admin: **GET `/v1/instance/storage/usage`** (instance admins) answers the stored bytes of every project:

```text
{ sources: [{ id, label }], total, bySource,
  projects: [{ id, name, organizationId, dataset, total, bySource }],
  deleted: { projects, bytes } }
```

`deleted` counts the [deleted projects](../../guides/projects.md#deleted-projects) and their files, which are not in the totals.

MCP (toolset `media`): `list_other_files`, `copy_file_to_library`, `clean_up_orphaned_files` (its scan and dry run). Deleting files and the real cleanup are Studio only: `POST …/files/delete` and `POST …/files/orphans/cleanup` without `dryRun` answer `403 studio_only` to agents and tokens ([Agent boundaries](../permissions.md#agent-boundaries)).

## Asset CDN

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/images/:projectId/:dataset/<sha1>-<w>x<h>.<ext>` | A | Without parameters. |
| GET | `/files/:projectId/:dataset/<sha1>.<ext>` | A | Original file. Supports `Range` (206; a range starting past the end is `416` with `Content-Range: bytes */<size>`). |
| GET | `/thumbs/:projectId/:dataset/<sha1>.webp` | A | Preview of a PDF or video (`metadata.thumbnail.url`). |

- **GET `/images/:projectId/:dataset/<sha1>-<w>x<h>.<ext>`**: without parameters, an optimized rendition ([Image optimization](../../guides/images-and-media/delivery.md#image-optimization)).
  - It is AVIF or WebP by `Accept` (`Vary: Accept`), with a long edge of at most `settings.media.delivery.maxDimension`, never enlarged.
  - The stored file is served instead when it is smaller, for animated images, and while `settings.media.delivery.optimize` is `false`.
  - An animated image (GIF, animated WebP) is the stored file with parameters too, without `Vary: Accept`. Only an explicit `fm=jpg`, `pjpg` or `png` gives a still of its first frame ([Animated images](../../guides/images-and-media/images.md#animated-images)).
  - `?original=1`: the stored file. `?dl=<name>`: the stored file as a download.
  - With parameters: a transformed variant, with Sanity's [transform parameters](../../guides/images-and-media/images.md#transform-parameters): `w`, `h`, `fit` (`clip`, `crop`, `fill`, `fillmax`, `max`, `min`, `scale`), `min-w`, `max-w`, `min-h`, `max-h`, `rect`, `bg`, `pad`, `flip`, `or`, `sharp`, `blur`, `sat`, `invert`, `q`, `fm`, `auto=format` and `dpr`.
  - With `fit=crop`, also the [focal point](../../guides/images-and-media/images.md#focal-point-cropping): `crop`, `fp-x` and `fp-y`.
  - Bad values are `400 invalid_image_param`, `invalid_crop_mode` or `invalid_focal_point`.
  - `?preset=<name>`: one of the project's [named presets](../../guides/images-and-media/images.md#named-presets). An unknown name is `400 unknown_image_preset`.
  - In a project that serves presets only, a request without `content:read` on the dataset may send only `preset` and `w`. Other parameters are `403 image_presets_only`.
- **GET `/files/:projectId/:dataset/<sha1>.<ext>`**: `?dl=1` or `?dl=<filename>` forces a download (`filename*` for non-ASCII names). Unknown types are always attachments.

**Private datasets.** An asset held by a private dataset, and by no public one, is served on these three routes only:

- with `exp` and `sig` parameters: a signed URL, found in API responses of readers;
- or to a request with `content:read` on that dataset: a session cookie on the CMS address, or a bearer token.

Otherwise the answer is `403 invalid_signature`, `410 url_expired` after the expiry, or `404` under another dataset's path.

- Such responses are `Cache-Control: private` (`max-age` until expiry, or `no-store`) and `Referrer-Policy: no-referrer`, without `Cache-Tag` or `Surrogate-Key`.
- JSON responses of every route, and MCP results, carry signed URLs for callers that can read the dataset. The ETag of such a response ends in `.s<expiry>`.

**Private files of the library** are served by the same rules, in a public dataset too. A bearer token needs the grant for [private files](#visibility-of-files-and-folders), not only `content:read`.

See [Images and media: Private datasets](../../guides/images-and-media/other-files-and-privacy.md#private-datasets).

Responses for public assets are `Cache-Control: public, max-age=31536000, immutable`; transformed images also carry a strong `ETag` and, with `auto=format`, `Vary: Accept`. SVGs are served unchanged with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`.

**Media host.** With `SEPARE_MEDIA_URL=https://cdn.example.com`, asset URLs name that host, as Sanity's name `cdn.sanity.io`. The same paths are served there. Set up a CDN with the [Media CDN guide](../../self-hosting/performance-and-caching.md#media-cdn).

- A request whose `Host` is the media host, or one of `SEPARE_MEDIA_HOSTS`, may only `GET`/`HEAD` (and `OPTIONS`) the three asset paths above.
- Every other path answers `404 not_found` there, including the Studio, `/v1`, `/p/…`, `/mcp`, OAuth, sign-in, `/llms.txt` and signed private files.
- Cookies and `Authorization` are ignored there. Responses never set a cookie, and carry `Access-Control-Allow-Origin: *`.
- The CMS address keeps serving the same paths, so URLs stored before the switch keep working.

> [!WARNING]
> Asset URLs of public datasets are public, and public queries list them. To protect a file, make it [private](#visibility-of-files-and-folders). Assets of private datasets need a signed URL or a reader's credentials (see above). Files uploaded through a form into a private type are served only through short-lived signed URLs on the CMS address (`/files/private/…`, see [Forms and submissions](forms.md#forms-and-submissions)).
