---
name: separe-media
description: Manage images and files in Separe over MCP - uploads, image and file fields, alt text and the alt text policy, tags and search, storage usage, the largest and unused files, replacing a file everywhere, image optimization and media settings, bulk edits of credit, licence and tags, safe deletes, the versions of a file and restoring an earlier one, folders, webhooks for media changes, video fields with posters and captions, audio fields with covers and chapters, transcripts and captions of audio and video, video embeds, focal points, private files with signed URLs, other files and orphans, and the media host. Use when the user asks to add, replace, describe, organize or clean up media, or to share a private file. Triggers include upload_asset, update_assets, get_asset, list_assets, replace_asset, delete_assets, update_asset_folder, get_media_stats, transcribe_asset, asset.replaced, list_asset_folders, list_other_files, alt_text_missing, private-image-.
metadata:
  audience: server
  separe-version: ">=0.93.0"
---

# Separe media

> **Audience:** server skill, for an agent connected to a Separe server over MCP. Map of skills, packages and agent surfaces: [Ecosystem](../../docs/getting-started/ecosystem.md).

Every upload becomes an asset document (`separe.imageAsset` or `separe.fileAsset`) whose id encodes the file's content hash; fields reference it, so one asset can be used by many documents. Uploads need `assets:write`. Asset metadata has no drafts: `update_assets` changes are live at once. Guide: [Media library](../../docs/guides/images-and-media.md).

**Toolsets.** `upload_asset` and `list_assets` are core tools; `get_asset`, `update_assets`, `replace_asset`, `delete_assets` and `update_asset_folder` `get_media_stats`, `list_asset_folders`, `list_similar_assets` and the other files tools need `/mcp?toolsets=core,media`. Any tool your permissions allow can also be called by name; `get_project_context` lists the toolsets. See [Toolsets](../../docs/reference/mcp-tools.md#toolsets).

## Global Rules

1. **Only upload files the user gave you or pointed you to.** Never invent or guess image URLs, asset ids or alt text you cannot see.
2. **Asset metadata is live at once** (no drafts): `update_assets` changes what every page shows. Dry-run changes to many assets. Under an "Ask before publishing" policy it is queued for a person (`approval_required`); a dry run is not.
3. **Check usage before deleting or replacing.** `get_asset` shows `usage.documents`; never force a delete that breaks references without the user's explicit agreement.
4. **Replacing or deleting is a dry run first**, then `confirm: true` after the user saw the affected documents.
5. **Document changes stay drafts**; publishing follows the server skill `separe-content-ops`.
6. **When unsure, read the docs** with `search_docs` and `read_docs`; on `forbidden`, call `whoami` and say which permission is missing (uploads need `assets:write`).

Actions without a tool (warming sizes, optimizing, rewriting URLs): ready `call_api` requests are in the server skill `separe-admin`, reference `api-recipes-content`.

## Upload and use an image

1. Only upload files the user gave you or pointed you to. Never invent or guess image URLs.
2. From a public URL: `upload_asset` with `url` (and `altText`, `title`). From bytes you have: `upload_asset` with a `dataUrl` (`data:image/png;base64,…`) or `base64` plus `filename`. The type is detected from the bytes; identical bytes return the existing asset (`deduplicated: true`), and an `altText` or `title` you send fills its empty ones.
3. Put the returned `imageValue` (or `fileValue`) into the field with `create_document` or `edit_document`, e.g. `set: { "mainImage": <imageValue> }`. In arrays and Portable Text the item needs a `_key` (generated when you omit it). The asset id alone also works as a field value (the server expands it), and gallery fields accept a list of asset ids: a `gallery` field (or Portable Text block) becomes `{ "_type": "gallery", "images": [imageValue…], "display": "grid" | "carousel" }`, so set `alt` and `caption` per image inside `images`.
4. The document change is a draft as usual; publishing follows the server skill `separe-content-ops`.
5. Near-duplicates: an image that looks like one already in the library comes back with `similar` (id, title, url, `distance` of 128 bits). It is stored either way. Tell the user, and ask whether to use the existing image instead; never delete either one on your own ([Near-duplicates](../../docs/guides/images-and-media/library.md#near-duplicates)).

Field options matter: check `get_schema` for the field's `options.accept` list before uploading; a file type the field does not accept fails validation with `asset_type`.

## Video fields

A `video` field holds an uploaded video or, when the field's `options.external` allows it, a YouTube, Vimeo, HLS, Mux or video file URL ([schema reference](../../docs/reference/schema/media-and-rich-text.md#video)).

A `video` block in Portable Text holds the same value: append `{ "_type": "video", …the value… }` to the body array (the `_key` is filled in). The schema digest shows `video(+youtube|…)` where the block takes links.

1. Upload the video with `upload_asset` (a `url` or bytes). Put the returned `videoValue` into the field: it already has `duration`, `width`, `height` and `codec`. For an external source, write `{ "_type": "video", "url": "https://…" }` (a plain URL string works too); the server sets `provider`. For YouTube and Vimeo, `resolve_embed` first and add its value as `embed`, so the website has the title and thumbnail.
2. Poster: upload an image and set `poster` to its `imageValue`. You cannot capture a frame; editors do that in the Studio. The poster needs no alt text.
3. Captions and subtitles: upload each `.vtt` file with `upload_asset` (it must start with `WEBVTT`), then add `{ "kind": "subtitles", "lang": "en", "asset": <fileValue.asset>, "default": true }` to `tracks`. `kind` is `subtitles`, `captions`, `descriptions` or `chapters`.
4. Write `alt` for the video. Set `autoplay` only together with `muted: true` (`video_autoplay_unmuted` warns otherwise).
5. Check with `query`: `separe::videoSrc(intro)`, `separe::videoPoster(intro)` and `separe::videoTracks(intro, "en")` return what the website plays.

Errors: `video_source_not_allowed` (an external URL on an uploads-only field: upload the file instead), `video_source_conflict` (both `asset` and `url`), `invalid_video_track` (bad `kind`, `lang` or a missing `.vtt` file), `asset_type` (the asset is not a video, or a track is not WebVTT).

## Audio fields

An `audio` field holds one uploaded audio file (a podcast episode, a narrated article) with a title, description, cover image and chapters ([schema reference](../../docs/reference/schema/media-and-rich-text.md#audio)). Uploads only: there are no external links.

1. Upload the file with `upload_asset` (a `url` or bytes: MP3, M4A, Ogg, Opus, WAV, FLAC, or WebM with only sound). Put the returned `audioValue` into the field with `create_document` or `edit_document`: it already has `mimeType`, `duration` and `codec`.
2. Set `title` and `description` (show notes). For a cover, upload an image and set `cover` to its `imageValue`; it needs no alt text. Skip `cover` where the field has `options.cover: false`.
3. Chapters: `chapters: [{ "start": "0:00", "title": "Intro" }, { "start": "12:30", "title": "Interview" }]`. Times may be seconds or `m:ss`/`h:mm:ss` strings; keep them in order.
4. Transcript: see [Transcripts](#transcripts).
5. Check with `query`: `episode{title, duration, "src": asset->url, "type": asset->mimeType}`.

Errors: `asset_type` (not an audio file; `options.accept` defaults to `audio/*`), `audio_too_long` (longer than `options.maxDuration`, measured by the server), `asset_too_large`, `invalid_audio_chapter` (a chapter without a title or with a bad `start`; out of order and after the end are warnings).

## Transcripts

The transcript of an audio or uploaded video field is `transcript: { text, lang, segments: [{ start, end, text }] }` on the field's value (seconds). Websites show it as captions, search finds the document by it, and `/p/<project>/v1/transcripts/<dataset>/<id>.vtt?field=<path>` serves it as WebVTT ([Transcripts](../../docs/guides/images-and-media/video-and-audio.md#transcripts)).

1. `transcribe_asset` with `documentId`, `path` (the field: `audio`, `media.audio`) and `dryRun: true`. It returns `parts` and `estimatedCostUsd`; tell the user the cost when it is not 0. It is listed with `?toolsets=core,media` and needs `ai:use` and `content:write`.
2. Run it again without `dryRun`. It writes the transcript into the draft's `<path>.transcript`. Pass `lang` when you know the language, and `prompt` with names and terms to spell right.
3. Read the result back and fix obvious errors (names, terms) with `edit_document` on `<path>.transcript.segments[<i>].text`; keep `start` and `end`, and keep `text` the lines joined.
4. With only `assetId`, it returns the transcript without writing; use that for a file not in a field yet.
5. The draft is reviewed and published as usual (server skill `separe-content-ops`).

Errors, each with a hint: `409 transcription_unavailable` (the project's models cannot transcribe: Anthropic and OpenRouter have no speech-to-text; an admin adds an OpenAI model under Server admin › AI › Use for › Transcription; do not retry), `403 ai_private_media` (a private dataset whose media the project does not send: tell the user, a project admin decides with `settings.ai.privateMedia`), `413 transcription_too_large` (over 24 MB and not MP3 or WAV, or over 200 MB: ask for an MP3), `422 transcription_no_file` (an external video: nothing to transcribe), `402 ai_budget_exceeded`. External YouTube and Vimeo videos have their own captions.

## AI tags

`run_agent_action` with `describeImage` and `paths: ["tags"]` names what an image shows, in the project's default language. It never identifies people; do not add names, ages or origins of people as tags yourself either. It writes nothing: add what you keep with `update_assets` (`addTags`).

A project can tag every new upload (`settings.media.aiTags.onUpload`: `off`, `suggest` or `apply`), so do not ask again for new images there. `list_assets` with `suggested: true` lists the images whose tags wait for a review ([Tags for new images](../../docs/guides/images-and-media/library.md#tags-for-new-images)).

## Alt text and metadata

- Write alt text that describes what the image shows for someone who cannot see it; no "image of". Localized alt text goes in `altTextI18n` (`{ "de": "…" }`).
- One file: `update_assets { ids: [id], set: { … } }` with only the fields to change: `title`, `altText`, `altTextI18n`, `description`, `tags` (replaces the whole list), `creditLine`, `source`, `license`. The answer has the `asset`.
- Many files at once ("tag the 40 photos from the shoot and set the credit"): one `update_assets` call with `ids` (up to 500), `addTags` / `removeTags` (other tags stay) and `set: { creditLine, license, source }` (`null` or `""` clears). Run `dryRun: true` first and show `changes` (the fields per file); `unchanged` files are not written. It is one transaction, live at once. Alt text, title, description, tags (as a whole list), hotspot and crop describe one file: they need exactly one id.
- When AI actions are enabled, `run_agent_action` with `action: "altText"` drafts alt text from the image itself (`assetId` returns a suggestion; `documentId` + `path` writes the field's `alt`).
- `run_agent_action` with `action: "describeImage"` and an `assetId` suggests a title and a description from the image; `paths` picks `title`, `description`, `tags` or `hotspot` (the focal point). It writes nothing: set what you keep with `update_assets`.
- Alt text is inherited: an image field whose `alt` is empty uses the asset's alt text (`altTextI18n` in the document's language, else `altText`), and a required `alt` is met by it. So write alt text once on the asset; set the field's own `alt` (`set: { "mainImage.alt": "…" }`) only when this document needs different wording. `imageValue` from `upload_asset` has no `alt` on purpose.
- To see what a page will render, `query` with `separe::imageAlt(mainImage, "<locale>")`; `get_document` shows only the field's own `alt`.
- The project's alt text policy is `get_project_context` → `media.altText`: `warn` (default) reports images without alt text (own or inherited) as the warning `alt_text_missing`; `required` makes publishing fail with the same code until each one has alt text. Fix it once on the asset with `update_assets` (`set: { altText }`, or the field's `alt`), then publish again.
- Uploaded photos may arrive with `creditLine`, `license` and `description` filled from their own tags (`settings.media.creditFromMetadata`); never copy those into alt text.

## Image optimization and media settings

- Plain image URLs serve an optimized rendition (AVIF or WebP, long edge at most 2560 px); `?original=1` is the stored file. Large uploads (over 4096 px) are stored downscaled; `metadata.optimized` says from what to what. Defaults and limits are in `get_project_context` → `media` ([Image optimization](../../docs/guides/images-and-media/delivery.md#image-optimization)).
- `get_asset` returns `optimization` (`upload.state`: `optimized`, `within`, `notOptimized` or `never`; `canOptimize`); `delivery: true` adds `delivered` (what websites receive: format, bytes, size).
- An older, oversized image (`canOptimize` in `get_asset`) is stored again at the limit by the Studio's **Optimize**, or `call_api` `POST …/assets/<dataset>/<id>/optimize`. Like `replace_asset` it creates a new asset and repoints every reference: `dryRun: true` first, show the expected sizes and documents. Only one image at a time, and only when the user asks.
- Sizes before the first visitor: the server makes the sizes websites ask for (the width ladder up to 3840 px as AVIF and WebP, field crops, the plain URL's rendition) on upload and publish, in the background behind visitors. `settings.media.warm: { enabled, maxWidth }` turns it off or narrows it. After an import, a restore or before a launch, call `call_api` `POST /p/<project>/v1/assets/<dataset>/warm` with `all: true` (or `documentId`, or `assetIds`): `dryRun: true` first says how many sizes would be made (`toMake`); the real call queues them (`queued`, `dropped` when the queue is full, `cacheFull` when the cache is above its share). It needs `assets:write` ([Sizes before the first visitor](../../docs/guides/images-and-media/delivery.md#sizes-before-the-first-visitor)).
- Named presets: `settings.media.presets`, e.g. `{ "card": "w=800&h=450&fit=crop&auto=format" }`; image URLs ask for one with `?preset=card` (`get_asset` lists them in `urls.presets`, `get_project_context` in `media.presets`). `null` removes one. With `transforms: { mode: "presets" }` public requests may use only `preset` plus `w` (rounded up to `transforms.widths`); other parameters are `403 image_presets_only`, while the Studio and tokens with `content:read` keep them. Switch the website to presets before turning that on ([Named presets](../../docs/guides/images-and-media/images.md#named-presets)).
- Media settings (`metadata`, `creditFromMetadata`, `maxImageMb`, `maxFileMb`, `altText`, `inlinePdf`, `delivery`, `upload`, `presets`, `transforms`, `warm`) change with `update_settings` section `project` (`admin`), e.g. `value: { settings: { media: { altText: "required" } } }`. Bad values: `400 invalid_media_settings`; its hint lists every key ([Media settings](../../docs/guides/images-and-media.md#media-settings)).

## Find and organize

- `get_media_stats`: the storage overview of a dataset in one call. `totals` and `byKind` (files, bytes), `growth.series` per month, `largest` (the 20 biggest files with `usageCount` and `optimizable`), `unused`, `unusedPublic` (unused files anyone can open, with the 10 biggest: ask whether to delete them or make them private), `missingAlt` (images without alt text in the default language), `project` (every dataset you may read; each file counted once) and `quota` (the organization's storage limit, when set). Use it for "what takes the most space", "how much is unused", "which images lack alt text"; there are no bandwidth figures.
- `list_assets`: filter by `kind` (`image`, `vector`, `pdf`, `document`, `video`, `audio`, `archive`, `other`), `mime`, `tags`, `uploader`, `usage` (`unused` finds files no document references, `unrequested` used files nobody asked for in 90 days), `alt: "missing"` (images without alt text, to fix with `update_assets`), upload dates `from`/`to`, search text `q`; sort with `sort` (`created`, `name`, `size`, `requests`) and `order`; page with `page` / `pageSize` (the answer has `total` and `pages`).
- Requests need `analytics:read` and the Analytics module. Read `traffic.coveredDays` before you say that nobody asks for a file, and never delete one only for that reason: a CDN and browser caches answer without Separe ([Media traffic](../../docs/self-hosting/analytics.md#media-traffic)).
- `get_asset`: metadata (dimensions, colours, EXIF, pages, duration), the documents using it (`usage.documents`), its `traffic` of 90 days, ready URLs, `similar` images, history and `versions` (see [Versions](#versions)).
- Near-duplicates: `list_similar_assets { id }` lists the library images that look like one image, nearest first (`distance` 0–4 the same picture, up to 12 a close copy; `maxDistance` 0–32). Without `id`, `list_similar_assets` lists every image that has a look-alike (with `tags`, `folder` and paging). Flat graphics and gradients can look alike: show the user both images before suggesting a `replace_asset` (which repoints references) or a delete.
- In GROQ: `mainImage.asset->{url, metadata}`; `asset->metadata.lqip` is the blur placeholder.

## Folders

The library has virtual, nested folders (up to 8 levels), one per file, per dataset. Moving a file changes only its `folder` field; its id, URL and the documents that use it stay the same ([Folders](../../docs/guides/images-and-media/library.md#folders)).

- Read the tree with `list_asset_folders`: each folder has `id`, `path` (`Brand / Spring 2026`), `assetCount` (files directly inside) and `totalCount` (with the folders below). `root.assetCount` counts the files in no folder.
- Folder arguments take an id (`fld_…`), a path of names (`Brand/Spring 2026`, case-insensitive) or `"root"` for the top level. Prefer ids from `list_asset_folders`; never guess one.
- List one folder with `list_assets { folder }`; add `subfolders: true` for the whole branch. Upload straight into one with `upload_asset { folder }` (a file already in the library moves only when it is in no folder).
- `update_asset_folder { action: "create", name, parent? }`; names are unique among siblings (`asset_folder_exists`), at most 120 characters, without `/`; `root` and `fld_…` are reserved. A blank folder argument is a 404, never the top level: pass `"root"` for that.
- Promotes, imports, snapshots and copies to another server carry the folders; you need not recreate them.
- `update_assets { ids, folder }` (alone or together with other bulk fields) moves up to 500 files, and the earlier versions of each file in use come along; `dryRun: true` first when moving many, and tell the user what moves. `unchanged` lists files already there.
- `update_asset_folder { action: "rename", folder, name }` renames a folder; `{ action: "move", folder, parent }` moves it with everything inside (`asset_folder_cycle` for a move into itself).
- `update_asset_folder { action: "delete", folder, moveTo? }` needs `confirm: true`. A folder that holds files or folders answers `asset_folder_not_empty` (`details.assets`, `details.folders`): ask the user where they should go, then pass `moveTo` (a folder or `"root"`). Files are never deleted with a folder.
- Sort by what the user asks (campaign, brand, client). Do not reorganize a library on your own initiative.

## Private files and folders

A library file is private when it is private itself or a folder above it is ([Private files and folders](../../docs/guides/images-and-media/private-files.md)). The website, public queries and tokens without the grant (`separe.privateMedia` in `types.read`) do not get it.

- Upload a contract, a draft or anything the user does not want on the internet with `upload_asset { visibility: "private" }`, or into a private folder. Read `visibilityHint`: the same bytes may already be here as a public file.
- Close files with `update_assets { ids, visibility: "private" }`, a folder with `update_asset_folder { action: "visibility", folder, visibility: "private" }`. Run `dryRun: true` first and show `effect`: `toPrivate`, and `documents`, the published pages that lose the file.
- Making files public (`visibility: "public"`, a move out of a private folder, deleting one) needs `content:publish` and, over MCP, waits for a person (`approval_required`). Do it only when the user asks. The HTTP API does not ask: never use it to get around the question. `effect.stayPrivate.byFolder` counts files a private folder keeps closed: move them out.
- `effect.publicCopies` names datasets where the same file is still public. Tell the user its address stays open.
- To give a private file to somebody without an account, do not make it public: share it by link with `create_preview_link { files: [ids] }` (toolset `content`, needs `preview:share`). It has an expiry, can be revoked and waits for a person ([Share files](../../docs/guides/preview-links.md#share-files)).
- The validation warning `asset_private` means a page uses a private file. Ask the user: make it public, or use another file. Without the grant a private file answers like one that does not exist (`not_found`, `asset_missing`, `asset_folder_not_found`): ask the user before you upload it again.

## Replace or delete

- Replace a file everywhere (new logo, corrected PDF): `replace_asset` with `source: { url }` or `source: { base64, filename }`. Ids are content hashes, so it creates a new asset that inherits the metadata and repoints every reference in one transaction. `scope: "drafts"` changes only drafts (live on publish); the default `all` also changes published documents and needs `content:publish`. A dry run with `allowed: false` and `required: "human_review"` means published documents of a type that needs a person's review use the file: use `scope: "drafts"`. Run `dryRun: true` first, show the affected documents, then `confirm: true`. Leave `from.deleteOld` off unless the user asks: the old file then stays as an earlier version that can be restored.
- Fix an image itself (a sideways photo, a screenshot to crop for good, a file too large): `replace_asset` with `id` and `source: { edit: { … } }`: `rotate` (90, 180, 270 clockwise), `flipHorizontal`, `flipVertical`, `crop` and `maxWidth`/`maxHeight` (scale down only). The order is rotate, flip, crop, scale. `crop` is `{ left, top, width, height }` in pixels of the image after rotate and flip (`get_asset` gives `dimensions`; swap them for 90/270), or `{ aspectRatio: "16:9" }` centred on the focal point. It saves like any replace (a new version, the old file kept, metadata kept; the focal point moves with the image or is reset: read `notes`). Run `dryRun: true` first and show `width`, `height`, `documents` and `notes`, then `confirm: true`; `scope` works as for `replace_asset`. `allowed: false` in the dry run (`required: "content:publish"`) means published documents use it and you may not publish: use `scope: "drafts"`. For a different crop per layout, do not edit the file: set the focal point (`update_assets` `set.hotspot`) and crop in the image URL. SVG and animations answer `image_not_editable`; an edit that changes nothing `nothing_to_edit`. ([Editing an image](../../docs/guides/images-and-media/library.md#editing-an-image))
- Delete: `delete_assets` with `ids` (one or up to 500). `dryRun: true` first: `blocked` lists the files documents still use (`referencedBy`), `deleted` what would go. Then `confirm: true`. `force: true` would break those references, so only with the user's explicit agreement; it needs write access to every type that uses the file (`notWritable` otherwise). `outsideScope` (even with force) means documents you may not read use it: tell the user a project admin must delete it. Private files (`private-…`) are not in the library and answer `not_found`. A deleted file moves to the Trash: its URL stops working until `restore_deleted_document` brings it back (`list_deleted_documents` with `types: ["separe.imageAsset", "separe.fileAsset"]` finds it).
- Clean-up of unused files: `get_media_stats` for how many and how much space, then `list_assets` with `usage: "unused"` (add `sort: "size"` for the biggest first), show the list, then `delete_assets` with the ids the user confirms. A large image with `optimizable: true` is better optimized (the optimize route) than deleted.

## Versions

Every replace and image edit keeps the earlier file (unless `deleteOld` removed it), so a bad replace or edit can be undone ([Versions](../../docs/guides/images-and-media/library.md#versions)).

1. `get_asset` returns `versions`, newest first: `current: true` is the file in use, `deleted: true` one that was removed (it cannot be restored until `restore_deleted_document` brings it back from the Trash).
2. To undo ("put the old logo back"): `replace_asset` with `id` = the file in use (`versions[0]._id`) and `source: { version }` = the earlier one, `dryRun: true` first, show `documents`, then `confirm: true`. `scope` works as for `replace_asset`.
3. The current file becomes an earlier version; nothing is deleted. `not_current_version` means you passed an earlier version as `id`: use `details.current`.

## Webhooks for media changes

A project admin can subscribe a webhook to `asset.created`, `asset.updated`, `asset.replaced` and `asset.deleted` (`call_api` `POST /v1/projects/<project>/hooks` with `events`; webhooks always wait for a person's approval in the Inbox), for example to purge a CDN when a file is replaced. One bulk call or replace is one delivery listing the files; the webhook's filter applies to each file ([Media events](../../docs/guides/webhooks.md#media-events)).

## Embeds and maps

- Video and social embeds (`embed` fields; for `video` fields see [Video fields](#video-fields)): `resolve_embed` with the `url` (and the field's `options.providers`; `["social"]` stands for every network) returns the full value with title, thumbnail and player HTML; write its `embed` into the field. A plain URL string is accepted too, but has no preview until resolved.
- The thumbnail stays the provider's: write `thumbnailUrl`, `thumbnailWidth` and `thumbnailHeight` as returned. Never upload it with `upload_asset` or add an image field for it; the embed refresh (`call_api` `POST /v1/projects/<project>/embeds/refresh`) replaces it with the provider's current thumbnail. `resolve_embed` with `fresh: true` skips the one-day cache.
- Social posts (X, Instagram, Facebook, TikTok, Threads, Bluesky, LinkedIn, Pinterest, Reddit, Mastodon on any instance) come back with a snapshot: `text`, `authorName`, `authorHandle`, `publishedAt`, `postId`. Never invent these fields; write what `resolve_embed` returned.
- Instagram, Facebook, Threads and TikTok return almost nothing: the post id and the handle in the URL. That is expected; the website's card links to the post and loads the original on click.
- `embed_token_required` on an Instagram or Facebook link: Meta wants an app token. The token is [Studio only](../../docs/reference/permissions.md#agent-boundaries): ask a project admin to set it in Settings › Media › Embeds and maps. `get_settings` with `section: "embeds"` shows whether one is set.
- `embed_not_embeddable`: the post does not exist, is private, or its author turned off embedding. Ask for another link.
- `partial: true` with `warning.code` `embed_provider_refused`: the network refused the server. The `embed` is a link card; write it, and the embed refresh fills in the snapshot later.
- Stale previews: `call_api` `POST /v1/projects/<project>/embeds/refresh` (body `{ dataset?, ids?, olderThanDays?, limit? }`) with `dryRun: true` lists embeds older than `olderThanDays` (default 30); run it without `dryRun` to save them. Published documents need `content:publish` (otherwise they come back as `skipped`). Call again while `remaining` > 0. On the CMS host `npx separe-server embeds refresh --project <id>` does the same from cron.
- Places (`geopoint` fields): `geocode_address` with `q`, then write `{ "_type": "geopoint", "lat": …, "lng": … }` of the result the user means. Ask when several results fit.
- Map fields with `options.geometry` (`points`, `line`, `polygon`, `any`) store GeoJSON with positions as `[lng, lat]`: `{ "type": "Polygon", "coordinates": [[[17.10, 48.14], [17.12, 48.14], [17.12, 48.16], [17.10, 48.14]]] }`. A list of `{ "lat", "lng" }` is accepted and rings are closed for you. Holes are more rings after the outer one: each lies inside the outer ring and does not overlap another hole (`invalid_geometry` otherwise, with an `at` path to the ring or position). `outside_bounds` means a position is outside the field's `options.bounds`. `get_schema { format: "field-types" }` shows each field's shape ([Maps](../../docs/guides/maps.md)).
- The Studio's map style: `get_settings` / `update_settings` section `map` (`style` with `{key}`, `apiKey`, `attribution`, `origins`; `null` clears a key). The default is OpenFreeMap without a key.

## Images on a website

Building image URLs in a website (the `separe/image` builder, hotspot and focal-point crops, `srcset`, the `next/image` loader) is the client skill `separe-best-practices` (reference `images`), for a coding agent in the site's repository. From here:

- Give a document's image a URL in a query: `separe::imageUrl(mainImage, { "w": 800, "h": 450, "fit": "crop" })` applies the crop and hotspot ([Transform parameters](../../docs/guides/images-and-media/images.md#transform-parameters)). `separe::imageUrl(mainImage, { "preset": "card" })` uses a named preset (no crop rectangle).
- Set one gallery image's own focal point with `edit_document`: `set: { "photos.images[_key==\"a1\"].hotspot": { "x": 0.7, "y": 0.35, "width": 0.3, "height": 0.3 } }` (and `crop` `{ top, bottom, left, right }`, fractions 0–1; `invalid_hotspot_crop` otherwise). `unset` both to use the asset's default again. The Studio shows **Focal point and crop** when the gallery has `options.hotspot` ([Focal points in a gallery](../../docs/guides/images-and-media/images.md#focal-points-in-a-gallery)).
- Image points (an image field with `options.points`, see `get_schema { type }`): write the field's `points` with `edit_document`, `set: { "photo.points": [{ "x": 0.42, "y": 0.61, "ref": { "_type": "reference", "_ref": "linen-shirt" }, "label": "Linen shirt" }, { "x": 0.7, "y": 0.3, "href": "/sale" }] }`. `x` and `y` are fractions 0–1 of the original image (not of the crop); each point has a `ref` (a document of the `to` types) or an `href`, not both. `invalid_image_point` and `too_many_image_points` have hints. With AI on, `run_agent_action { action: "points", documentId, path: "photo", dryRun: true }` proposes points from the image (`image_points_off` when the field has no `options.points`) ([Image points](../../docs/guides/images-and-media/images.md#image-points)).
- Set an asset's default focal point and crop with `update_assets` (one id, `set: { hotspot, crop }`, fractions 0–1); fields without their own hotspot use it ([Defaults on the asset](../../docs/guides/images-and-media/images.md#defaults-on-the-asset)).
- Files and PDFs: link to the asset `url` (download URLs are in `get_asset`).
- Animated GIF and WebP (`metadata.frames` > 1) are served as uploaded at every URL; parameters and presets do not apply (`get_asset` has `urls.animated` instead of `urls.presets`). Only `fm=jpg`, `fm=pjpg` or `fm=png` gives a still of the first frame ([Animated images](../../docs/guides/images-and-media/images.md#animated-images)).
- Image parameters are Sanity's (`fit` clip/crop/fill/fillmax/max/min/scale, `min-w`…`max-h`, `bg`, `pad`, `flip`, `or`, `sharp`, `blur`, `sat`, `invert`, `q`, `fm`, `auto`, `dpr`, `rect`, `crop`, `fp-x`, `fp-y`); `separe::imageUrl()` takes them under the same names. A bad value is `400 invalid_image_param` naming the parameter.

## Private datasets

Files of private documents and form uploads are private files (ids `private-image-…`, `private-file-…`, `url: null`), not in the library: `get_asset` with such an id returns `{ asset, private: true, url, expiresAt }`, a link valid 5 minutes that takes image parameters after the signature (`&w=800&auto=format`). Never copy it into public content ([Private files](../../docs/guides/images-and-media/other-files-and-privacy.md#private-files)).

Assets of a private dataset are not public: their URLs need `exp` and `sig` ([Private datasets](../../docs/guides/images-and-media/other-files-and-privacy.md#private-datasets)). Your query and tool results already carry signed URLs, valid up to one hour; hand them on as they are and do not strip the parameters. For a link with its own lifetime (an email, a review link) use `call_api` `GET /p/<project>/v1/assets/private-url/<dataset>/<assetId>` with `query: { "ttl": <seconds> }` (60–86400) → `{ url, expiresAt }`. Promoting or copying into a public dataset makes the asset public. If a user asks why an image of a private dataset returns `403 invalid_signature`, the URL was used without its signature or by someone who cannot read the dataset; `410 url_expired` means fetch the document again.

## Attachments

Files outside the library ([Attachments](../../docs/guides/images-and-media/other-files-and-privacy.md#attachments)): comment and discussion attachments, form uploads, files of private documents and plugin sources. Their tools are in the toolset `media` (`/mcp?toolsets=core,media`) and need `files:manage`. The procedure (listing, data subject requests, copying into the library, orphaned files, storage by source; deleting is Studio only) is in the server skill `separe-admin`, reference `backups-and-storage`, section "Attachments and orphaned files".

## Media host and CDN

- Asset documents store an absolute `url`. After the instance moved its media to a CDN host (`SEPARE_MEDIA_URL`) or changed its address, older assets still point at the old host (it keeps serving them). Fix them with `call_api` `POST /v1/projects/<project>/media/rewrite-urls` (needs `admin`): `dryRun: true` first, show `mediaBase` and the `changed` count per dataset, then `confirm: true`. It is idempotent; private assets are left alone. On the host: `npx separe-server api POST media/rewrite-urls --data '{"dryRun": true}'`.
- The media host serves only `/images/`, `/files/` and `/thumbs/` URLs; the API, MCP and Studio are always on the CMS address. CDN setup (Cloudflare, Bunny, CloudFront) is a host task: [Media CDN](../../docs/self-hosting/performance-and-caching.md#media-cdn).

## Limits

Images up to 25 MB, files and URL imports up to 200 MB by default (a project may set lower limits: `media.maxImageMb`, `media.maxFileMb`; a larger upload is `413 too_large` with a hint naming the setting); URLs that resolve to private or loopback addresses are refused on import (`private_address`; a malformed URL is `invalid_url`). Details: [Limits and formats](../../docs/guides/images-and-media.md#limits-and-formats).
