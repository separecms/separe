---
updated: 2026-12-23
---

# Media library

Upload, organise and render images and files. Separe stores each file once, by content hash, and describes it with an asset document.

- Images get dimensions, a blur placeholder and a dominant colour at upload time, and are resized on the fly through URL parameters.
- SVGs are sanitized. PDFs get their page count, and video and audio their duration.
- The media host serves files like Sanity's CDN `cdn.sanity.io`.

For video fields on a page, go to [Video](images-and-media/video-and-audio.md#video); for podcasts and other sound, go to [Audio](images-and-media/video-and-audio.md#audio). For the agent tools, go to [Media for agents](#media-for-agents).

The `curl` examples use these variables. The token needs `assets:write` for uploads and edits:

```bash
export SEPARE=http://localhost:4400   # the server
export PROJECT=<project id>
export TOKEN=<token>
```

**On this page**

- [Pages](#pages)
- [Media for agents](#media-for-agents)
- [Limits and formats](#limits-and-formats)
- [Media settings](#media-settings)
- [Demo media](#demo-media)

## Pages

- [Media library: the library and uploads](images-and-media/library.md): the library screen, folders, the storage overview, the file page, uploading, file kinds, SVG safety, the asset document, near-duplicates, editing and deleting, replacing a file and its versions.
- [Media library: images](images-and-media/images.md): images in documents (the media chooser, galleries), alt text, transform parameters, named presets, hotspot and crop, the image URL builder, placeholders and colours.
- [Media library: image delivery](images-and-media/delivery.md): the media host, the width ladder, Next.js images, sizes before the first visitor, image optimization, running without a CDN and a CDN in front of images.
- [Media library: files, video and audio](images-and-media/video-and-audio.md): files and PDFs, video and audio fields with their players, and transcripts.
- [Media library: private files and folders](images-and-media/private-files.md): who opens a private file, private folders, permissions, and what agents may do
- [Media library: attachments and privacy](images-and-media/other-files-and-privacy.md): Attachments (comment attachments, form uploads, private files), photo metadata, private datasets and private files.

## Media for agents

Every argument is in the [MCP tools reference](../reference/mcp-tools/media.md). The tools by task:

- **Upload:** `upload_asset` imports from a public URL (`url`), or takes a data URL or base64.
  - `altText` and `title` go to the asset, and the returned `imageValue` inherits the alt text.
  - A video also returns `videoValue` for a [video field](images-and-media/video-and-audio.md#video), and an audio file `audioValue` for an [audio field](images-and-media/video-and-audio.md#audio).
  - An image that looks like one in the library also returns `similar`.
- **Find:** `list_assets` filters by kind, MIME type, tags, uploader, usage (`used`, `unused`, or `unrequested`: used without a request in 90 days), alt text (`alt: "missing"`), upload date (`from`/`to`), search text (`q`), folder and a field's `accept` list. It sorts, pages and returns facets.
- **Read one file:** `get_asset` returns what the detail view shows: metadata, EXIF, the documents that use the file, URLs (with the [named presets](images-and-media/images.md#named-presets)), image optimization, similar images, history and [versions](images-and-media/library.md#versions).
  - `delivery: true` adds what websites receive from the plain URL (format, bytes, size).
  - For a [private file](images-and-media/other-files-and-privacy.md#private-files) it returns a signed URL instead.
- **Edit metadata:** `update_assets` sets the metadata of one file (`set`: title, alt text, description, tags, the default `hotspot` and `crop`), or the same tags, credit, licence, source or folder on up to 500 files ([Bulk edits](images-and-media/library.md#bulk-edits)). Changes are live. Run it with `dryRun` first.
- **Delete:** `delete_assets` deletes up to 500 files, with the reference checks of a single delete (`blocked`, `force`). The file in use goes with its earlier versions (`deletedVersions`). Run it with `dryRun` first, then `confirm: true`.
- **Replace, restore or edit:** `replace_asset` gives a file its next version, with `scope`. Run it with `dryRun` first, then `confirm: true`. `source` is one of:
  - `{ url }` or `{ base64 }`: a new file, with `deleteOld` ([Replacing a file](images-and-media/library.md#replacing-a-file));
  - `{ version }`: an earlier version, current again ([Versions](images-and-media/library.md#versions));
  - `{ edit }`: rotate, flip, crop or scale down ([Editing an image](images-and-media/library.md#editing-an-image)).
- **Folders:** `list_asset_folders` returns the tree with file counts. `update_asset_folder` changes it (`action`: `create`, `rename`, `move` or `delete`; `delete` with `moveTo`, `dryRun` and `confirm: true`). `update_assets { ids, folder }` moves files. See [Folders](images-and-media/library.md#folders).
- **Visibility:** `upload_asset`, `update_assets` and `update_asset_folder` make files and folders [private or public](images-and-media/private-files.md#for-agents). Making media public waits for a person.
- **Storage:** `get_media_stats` returns the [storage overview](images-and-media/library.md#storage-overview) of a dataset, with `usageCount` and `optimizable` on the largest files.
- **Look-alikes:** `list_similar_assets` returns the library images that look like one image, nearest first, with `distance` and `similarity` ([Near-duplicates](images-and-media/library.md#near-duplicates)).
- **Sizes ahead:** `call_api` `POST /p/<project>/v1/assets/<dataset>/warm`, with `dryRun: true` first ([Warm on demand](images-and-media/delivery.md#warm-on-demand)).
- **Describe an image:** `run_agent_action` with `altText` or `describeImage` proposes alt text, a title, a description, tags and a focal point ([AI for images](images-and-media/library.md#ai-for-images)). Needs `ai:use`.
- **Transcripts:** `transcribe_asset` writes the [transcript](images-and-media/video-and-audio.md#transcripts) of an audio or uploaded video file into a document's draft, or returns it. Needs `ai:use`.
- **Attachments:** the `media` toolset ([Attachments over the API](images-and-media/other-files-and-privacy.md#attachments-over-the-api)).

Two routes have no tool of their own. Agents send them with `call_api`, with `dryRun` first:

```http
POST /p/:projectId/v1/assets/:dataset/:assetId/optimize
POST /v1/projects/:projectId/media/rewrite-urls
```

- `optimize` downscales an image stored larger than the upload limit ([Optimize an older image](images-and-media/delivery.md#optimize-an-older-image)).
- `rewrite-urls` points stored asset URLs at the current [media host](images-and-media/delivery.md#the-media-host). It needs admin and `confirm: true`.
- The assistant and custom agents write only in the policy groups of their toolsets. Another write answers `403 route_not_in_toolsets` and names the toolset that allows it ([call_api](../reference/mcp-tools/call-api.md)).

To hear about changes to the library (a new upload to describe, a replaced file to purge from a CDN), subscribe a webhook to the [media events](webhooks.md#media-events).

The optional [AI Assets](../extending/ai-assets.md) plugin adds `ai_assets_generate_image` and `ai_assets_edit_image`.

The same features are on HTTP: see [Assets](../reference/http-api/assets.md#assets) and [Media library](../reference/http-api/assets.md#media-library).

## Limits and formats

- **Image upload size**: 25 MB by default. Set it with `SEPARE_MAX_IMAGE_MB`. A project can set a lower one with `settings.media.maxImageMb`.
- **File upload and URL import size**: 200 MB by default. Set it with `SEPARE_MAX_FILE_MB`. A project can set a lower one with `settings.media.maxFileMb`.
- **Stored image size**: long edge 4096 px by default. Larger uploads are downscaled. Set it with `settings.media.upload`.
- **Plain image URLs**: AVIF or WebP, long edge 2560 px, quality 80 by default. Set them with `settings.media.delivery`.
- **Image input pixels**: 100 megapixels. Fixed.
- **Image formats**: JPEG, PNG, WebP, AVIF, GIF, SVG.
- **File kinds**: see [File kinds](images-and-media/library.md#file-kinds). Restrict them with a field's `options.accept`, or `?accept=` on upload.
- **Size per field**: the upload limits above. Lower it with a field's `options.maxSize` (bytes), or `?maxSize=` on upload.
- **Client-made previews (PDF, video)**: 4 MB in, re-encoded to WebP of at most 640 px.
- **Bulk actions**: 500 assets per bulk action.
- **ZIP downloads**: at most 1000 files and 2 GB from the library, and 500 files and 1 GB from [Attachments](images-and-media/other-files-and-privacy.md#actions).
- **Folders**: 8 levels and 2000 folders per dataset.
- **Transform size**: `w`/`h` up to 5000 px, `dpr` up to 5. The output is at most 8192 px a side and 25 megapixels.
- **Signed URLs of private datasets**: valid 30 to 60 minutes ([Private datasets](images-and-media/other-files-and-privacy.md#private-datasets)).

The transform cache in `data/cache/images` is capped by `SEPARE_IMAGE_CACHE_MB` (default 2048). When it grows past the cap, the least recently used files are deleted until it is at 90 % of the cap. It is safe to delete at any time.

## Media settings

**Settings › Media** is the one place for media settings. Only admins change them. Over the API they are `settings.media`, changed with `PATCH /v1/projects/:projectId` or MCP `update_settings` (section `project`):

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "settings": { "media": {
        "altText": "required", "maxImageMb": 10, "upload": { "maxDimension": 3000 }
      } } }'
```

The page shows the switches; the numbers, the upload limits and **Show PDFs in the browser** are under **Advanced**, which opens by itself when a value is not the default.

Invalid values are refused with `400 invalid_media_settings`. Its `hint` lists every setting.

- **`delivery.optimize`, `delivery.maxDimension`, `delivery.quality`** (defaults `true`, `2560`, `80`): [optimized delivery](images-and-media/delivery.md#optimized-delivery) of plain image URLs. 256–8192 px, quality 1–100.
- **`upload.resize`, `upload.maxDimension`** (defaults `true`, `4096`): [resize on upload](images-and-media/delivery.md#resize-on-upload). 1024–10000 px.
- **`metadata`** (default `"strip"`): what stays in uploaded originals: `strip`, `keepCredit` or `keep` ([Photo metadata](images-and-media/other-files-and-privacy.md#photo-metadata)).
- **`creditFromMetadata`** (default `true`): on upload, fill an image's empty fields from its tags:
  - the **credit line**: the creator, and the IPTC/XMP credit ("Jane Doe / Agency");
  - the **licence**: the copyright notice;
  - the **description**: the IPTC/XMP caption.

  Alt text is never taken from the file. Only the first 64 KB of an image's XMP are read.
- **`maxImageMb`, `maxFileMb`** (default unset): a project's upload limits in MB, lower than the server's (`SEPARE_MAX_IMAGE_MB`, `SEPARE_MAX_FILE_MB`). A higher value has no effect. Larger uploads get `413 too_large`, with a hint that names the setting.
- **`altText`** (default `"warn"`): what happens to images without alt text.
  - `optional`: not flagged;
  - `warn`: a validation warning, publishing works;
  - `required`: publishing fails.
- **`newFiles`** (default `"public"`, **New files are** in the Studio): `private` makes files uploaded from now on [private](images-and-media/private-files.md#new-files-are-private).
- **`inlinePdf`** (default `false`): show PDFs inline when linked from other sites ([Files, PDFs and video](images-and-media/video-and-audio.md#files-pdfs-and-video)).
- **`presets`** (default none): [named presets](images-and-media/images.md#named-presets), `{ "<name>": "<parameters>" }`.
- **`transforms.mode`** (default `"any"`): `"presets"` serves public images through [presets only](images-and-media/images.md#presets-only).
- **`transforms.widths`** (default the [width ladder](images-and-media/delivery.md#the-width-ladder)): the widths a public preset URL may ask for.
- **`warm.enabled`, `warm.maxWidth`** (defaults `true`, `3840`): [sizes before the first visitor](images-and-media/delivery.md#sizes-before-the-first-visitor). 256–5000 px.
- **`warm.qualities`, `warm.aspectRatios`** (default none): the other qualities (1–100) and the cropped shapes (`"16:9"`) your site asks for, at most four of each.
- **`aiTags`** (default `{ "onUpload": "off", "max": 8, "perDay": 200 }`): [AI tags for new images](images-and-media/library.md#tags-for-new-images). `onUpload` is `off`, `suggest` or `apply`; `max` is 1–15 tags per image; `perDay` is a cap per UTC day (`0`: no limit).

### Alt text policy

An image's alt text is resolved the same way everywhere ([Alt text](images-and-media/images.md#alt-text), `separe::imageAlt`):

1. the field's own `alt`;
2. else the asset's `altTextI18n` in the document's language (`_lang`, or the locale key the image sits under in a localized field);
3. its fallbacks;
4. then `altText`.

Every raster image in a document counts, including images in Portable Text and arrays. SVGs are not checked.

- A missing one is the validation issue `alt_text_missing` (a [validation code](../reference/validation-codes.md)) with a hint.
- The rule covers what websites show. A document of a private type (a handbook page, a task, a note) is not checked; a required `alt` field in its schema still is.
- The issue is at the image's path. When the schema declares the `alt` sub-field `required`, it is at that field instead, and it is an error whatever the policy.
- Each image gets at most one such issue.
- With `required`, it is an error when the document is published (drafts show a warning). Publishing fails until the image or its asset gets alt text.

## Demo media

The demo project can use real photos and videos from [Pexels](https://www.pexels.com/license/) instead of the pictures it draws: many frames, sizes and formats for trying the media features.

Create the demo with `--photos`. It fetches them once into the cache, then uses them.

```bash
npx separe-server demo --photos
```

In a checkout of this repository:

```bash
npm run demo -- --photos
```

- **The cache:** the files go to `~/.cache/separe/demo-media`, outside every repository.
- **The manifest:** `src/cli/seed/demo-media.json` lists every file: the Pexels id, the photographer, the page and file URLs, the SHA-256, the size, the frame and what the file is in the dataset for.
- **Checks:** the fetch checks each file's size and SHA-256, and the limits: at most 32 images, 8 videos and 150 MB in all, each video at most 15 seconds and 20 MB.
- **Derived formats:** the fetch makes a PNG with transparency (a product cut out of its white background), a WebP, an AVIF and an animated GIF with sharp.
- **Safe to repeat:** files that match stay; a broken download continues with a range request.

What the demo does with the files:

- Each file gets a title, a description, tags, alt text in English and German, a hotspot where it helps, the photographer as credit (`Photo: <name> / Pexels`), the Pexels page as source and `Pexels License` as licence.
- The files sit in folders: *Photography* with a subfolder per subject, *Video* and *Formats*.
- Each photo takes the place of the drawn picture with the same subject, in every document that uses it. Image fields there have no alt of their own, so they show the photo's [inherited alt text](images-and-media/images.md#alt-text), also in German.
- The demo adds what only real media shows: a team gallery on About, a split hero on Team, a full-bleed hero on a panorama on Services, a portrait (9:16) video in "Video on a fast website", the 4K clip in the field showcase, the recording booth in the podcast episode, and on Web design a gallery of every frame (9:16, 2:3, 4:5, 1:1) and one of the derived formats.

Without `--photos`, `separe demo` downloads nothing. It uses the cache when it is there; without the cache, it draws every picture itself.

The files are not in the repository, because the Pexels License does not allow redistributing them as a collection. Pexels asks for no attribution. The demo credits every file anyway, to show the credit and source fields. The command: [demo media](../reference/cli/server.md#demo-media).
