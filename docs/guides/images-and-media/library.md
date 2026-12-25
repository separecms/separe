---
updated: 2026-12-25
---

# Media library: the library and uploads

Browse, upload, organise, edit, replace and delete the files of a dataset in **Media**, and the asset document that describes each file.

In the Studio: [Upload and organize files](../../manual/upload-files.md), [Edit an image, alt text and focus point](../../manual/edit-an-image.md).

The other pages of this guide are listed on [Media library](../images-and-media.md).

The `curl` examples use these variables. The token needs `assets:write` for uploads and edits:

```bash
export SEPARE=http://localhost:4400   # the server
export PROJECT=<project id>
export TOKEN=<token>
```

**On this page**

- [The library](#the-library)
- [Folders](#folders)
- [Storage overview](#storage-overview)
- [The file page](#the-file-page)
- [AI for images](#ai-for-images)
- [Uploading](#uploading)
- [File kinds](#file-kinds)
- [SVG safety](#svg-safety)
- [The asset document](#the-asset-document)
- [Near-duplicates](#near-duplicates)
- [Editing and deleting assets](#editing-and-deleting-assets) (with [bulk edits](#bulk-edits))
- [Replacing a file](#replacing-a-file), its [versions](#versions) and [editing an image](#editing-an-image)

## The library

**Media** in the Studio lists every file of the dataset, newest first, as a grid or a list. The list shows the name, kind, size, dimensions (or duration or pages), upload date and the number of documents that use the file. In the grid, a tile that documents use has a link badge with their number. The badge shows while the pointer is on the tile or the focus is in it.

The library has the Studio's [list header](../studio/lists-and-views.md#the-list-header):

- **Search:** file name, title, alt text, description, tags and id.
- **Filter**, each with its counts:
  - **Kind**: Images, Vectors, PDFs, Documents, Video, Audio, Archives, Other;
  - **Uploaded**: one choice of **Any time**, **Today**, **Last 7 days**, **Last 30 days**, **This year** or **Custom range…** (a from and a to day), as in the Content lists;
  - **Tag**, **Uploaded by** and **File type** (the exact MIME type);
  - **Usage**: used in documents, not used anywhere, or used without a request in 90 days (for people who read [Analytics](../../self-hosting/analytics.md#in-the-media-library));
  - **Visibility**: public or [private](private-files.md) files;
  - **Alt text**: images without alt text;
  - **Suggested tags**: images with [AI tags](#tags-for-new-images) that wait for a review;
  - **Look-alikes**: [near-duplicates](#near-duplicates).
- **Display:** the sort (upload date, name or size, either way, and requests for people who read Analytics) and the layout (**Grid**, **List** or the [Storage overview](#storage-overview)). In the **List** layout, **Group by** puts the loaded files under a heading per kind, usage or month uploaded, and **Properties** picks the columns: kind, size, dimensions, upload date, visibility and usage.
- **The count** of matching files, and **Copy link to this view**.
- **One entry per file.** The earlier [versions](#versions) of a replaced file are in its **Versions** tab. Over the API, `versions=all` (MCP `versions: "all"`) lists them too.
- **Shareable views.** Filters, sort and view live in the URL, such as `/media?kind=pdf&date=30d&sort=size`.
- **Paging.** Filtering and paging run on the server. More files load as you scroll.
- **Select** with the checkbox on a tile, Ctrl/⌘-click or Space. Shift-click or Shift+arrow selects a range. Ctrl/⌘+A selects everything loaded. Esc clears.
- **The selection bar** takes the place of the header while files are selected. Files still in use are listed and kept on **Delete**, unless you choose **Delete anyway**. See [Bulk edits](#bulk-edits).
  - **In the bar:** **Tags**, **Move to…**, **Share** and **Delete**.
  - **In its ⋯ menu:** [**Make private** and **Make public**](private-files.md), **Credits…** (credit and licence), [**Fill metadata with AI…**](#for-a-selection), the actions of plugins, **Download** (the originals as one ZIP, with their size) and **Export…**.
- **Keyboard and drop.** Arrow keys move between tiles, and Enter opens the detail. Drag files anywhere on the page to upload them.
- **Live.** Files that another tab, another person or an agent uploads, edits or deletes appear without a reload: in the library, the file page, the pickers and image fields.
  - Unsaved edits in the open detail are kept, and a note says the asset changed elsewhere.
  - **Save changes** then sends only the fields you edited, so it does not undo the other change.

## Folders

Folders sort the library by campaign, brand or client. They are virtual: moving a file changes only its folder, never its URL or the documents that use it.

- **Nested,** up to 8 levels. A dataset holds at most 2000 folders (`413 too_many_folders`).
- **One folder per file.** A file without a folder is at the top level.
- **Per dataset.** Each dataset has its own tree. Copying a dataset copies its folders.
- **Names** are 1 to 120 characters, without `/`. Two folders with the same parent cannot share a name: case, Unicode normalization (NFC) and invisible characters such as zero-width spaces do not count. `root` and names that look like an id (`fld_…`) are reserved.
- **Public or private.** A private folder closes every file in it and below it ([Private folders](private-files.md#private-folders)).
- **Data operations carry them.** Copying a dataset, a promote, an export and its import, a snapshot and its restore, and a copy to another server all bring the folders along, with the same ids.
  - A promote or an import adds the folders the target lacks. A file the target already sorted into one of its own folders stays there. A new folder named like one the target has gets `(2)`.
  - A promote with mode `all` makes the target's tree the source's.
  - Restoring a snapshot brings back the tree as it was. Restoring selected documents adds the folders their files use.

### Browse folders

From 1024 px, the folder tree is the **Media** pane next to the app navigation, like the **Content** pane on the Content screen. The library is to its right. Below 1024 px the tree opens from the **Folders** button.

- The pane's header has **New folder** and the collapse button. A collapsed pane is a slim strip: click it, or focus it and press `Enter`, to expand it. A reload keeps it collapsed in the same browser tab.
- Drag the pane's right edge to resize it. It shares its width with the Content pane, so the library keeps its place when you switch screens.
- The pane stays in the **Storage** overview. No folder is highlighted there, and picking one opens the library at that folder.
- On the **Attachments** tab the pane lists where the files came from instead of the folders ([Attachments](other-files-and-privacy.md#the-list)).
- **All files** lists every file.
- A folder lists its files and the files of every folder below it. Its subfolders show as tiles above the files.
- Turn **Include subfolders** off to list only the files directly inside the folder.
- **Not in a folder** lists the files at the top level.
- Inside a folder, the breadcrumb above the filters leads back up. Its **⋯** menu acts on the open folder.
- The folder is in the URL, such as `/media?folder=fld_…`, so a folder view can be bookmarked. `&sub=0` lists only the files directly inside it. `?folder=root` is the top level.
- Search and filters work inside the open folder.

The tree works with the keyboard:

- ↑ and ↓ move between folders. Home and End go to the first and last.
- → opens a folder's subfolders, ← closes them or goes to the parent.
- Enter opens the folder. F2 renames it.
- Shift+F10 or the context-menu key opens the folder's **⋯** menu.

### Create, rename and delete

**New folder** in the pane's header (in the **Folders** sheet below 1024 px) creates one inside the open folder. The **⋯** menu of a folder, in the tree or in the breadcrumb, has the rest ([Keep order with folders and tags](../../manual/upload-files.md#keep-order-with-folders-and-tags)):

- **Rename** keeps the files and subfolders inside.
- **Move to…** moves the folder, with everything in it, under another folder or to the top level.
- **Make private** and **Make public** change who opens the files in it.
- **Delete** removes an empty folder at once. A folder that still holds files or folders asks where they go: its parent or the top level. Files are never deleted with a folder.

### Move files

- **Drag** files onto a folder in the tree, or onto a subfolder tile. Dragging a selected file moves the whole selection.
- **Move to…** in the selection bar moves the selection. It opens a searchable list of folders. More than 500 files move in batches, with progress.
- A move in or out of a private folder says which files become private or public, and asks.
- The earlier [versions](#versions) of a file move with it.
- A move reaches [webhooks](../webhooks.md) as one `asset.updated` whose assets have `changed: ["folder"]`. Deleting a folder with `moveTo` is one delivery too.
- **M** on a focused file opens **Move to…** for that file, or for the selection.

**Upload** becomes **Upload here** in a folder: new files go into it. A file that is already in the library stays in the folder it is in.

### Pickers in fields

The image and file pickers have a folder menu next to the library's list header: the search, **Filter** with chips, the sort in **Display** and the count. An image field's picker offers only images and vectors under **Kind**. The picker keeps its filters to itself: they are not in the address, and it has no **Copy link to this view**.

- A picker opens at the folder you used last in that dataset.
- **Upload new** puts the file into that folder.

### Folders over the API

Create a folder:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/assets/production/folders" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "name": "Campaigns", "parent": "root" }'
```

Move files into it, by id or by path:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/assets/production/bulk" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "action": "update", "ids": ["image-…"], "folder": "Campaigns" }'
```

List the files of a folder and the folders below it:

```http
GET /p/:projectId/v1/assets/:dataset?folder=Campaigns&subfolders=true
```

Reading, renaming and deleting folders: [HTTP API: Media folders](../../reference/http-api/assets.md#media-folders).

- **Folder arguments** take a folder id (`fld_…`), a path of names such as `Brand/Spring 2026`, or `root` for the top level. An empty or blank value names no folder: it is `404 asset_folder_not_found`, never the top level.
- **Uploads:** `?folder=<folder>` on an upload, or `folder` in the body of a URL import, puts the new file into a folder.
- **Deleting** a folder that is not empty answers `409 asset_folder_not_empty` until `moveTo` says where its contents go.
- **Dry runs:** every write takes `dryRun`.
- **Permissions:** reading the tree needs `content:read`. Changing it and moving files needs `assets:write`. A change that makes private files public also needs `content:publish`.

Each file's folder is the `folder` field of its [asset document](#the-asset-document), so GROQ can read it:

```groq
*[_type == "separe.imageAsset" && folder == "fld_…"]
```

Agents use `list_asset_folders`, `update_asset_folder` (create, rename, move or delete a folder), and `update_assets { ids, folder }` to move files (see [Media for agents](../images-and-media.md#media-for-agents)).

## Storage overview

The **Storage** layout of the library, in **Display**, has the address `/media?view=storage`.

The overview shows how much space the media takes and where it goes:

- **Cards:** storage used and number of files in the dataset, the most common kinds, **Unused files** (count and size) and **Images without alt text**.
  - Their **Show** links open the library with the matching filter: `?usage=unused` and `?alt=missing`.
- **Storage by kind:** one stacked bar and a row per kind with files, size and share.
- **Growth:** the storage at the end of each of the last 12 months (**Total**), or the bytes uploaded per month (**Added**). It is computed from the upload dates of the files that exist today, so deleted files are not counted and a month never shows a drop.
- **Largest files:** the 20 biggest files with kind, dimensions, size and how many documents use them. A row opens the file's page.
  - An **Optimize** badge marks an image stored larger than the upload limit. The [Optimize](delivery.md#in-the-studio) action makes it smaller.
  - The badge is shown to people who can edit assets, while **Resize large uploads** is on.
- **Public and not used anywhere:** the number and size of the files that no document uses and anyone with the address can open, and the 10 biggest of them. **Show all** opens the library with `?usage=unused&visibility=public`. Another website or an email can still use such a file, so check before you delete it or make it private. A private dataset has no such list.
- **Project storage**, when the project has more than one dataset: files and size per dataset you can read, and the total stored for the project. Datasets share files, so a file in two datasets is stored, and counted, once.
- **Organization storage:** used and limit as a bar, when the organization has a storage quota (see [Organizations](../organizations.md)). It is shown to people who can upload, since uploads past the quota are refused.
- **Image transform cache:** its size and limit (`SEPARE_IMAGE_CACHE_MB`). Only instance admins see it, because one cache serves every project on the server.

The overview updates live like the library.

- It counts the files of the library. Form uploads and comment and discussion attachments are not part of it. People with `files:manage` see them under **Storage by source** ([Attachments](other-files-and-privacy.md#attachments)).
- It is about storage. How often files are asked for and how much data they send is in **Analytics › Media**, while Analytics is on ([Media traffic](../../self-hosting/analytics.md#media-traffic)).

The same numbers come from the API. `months` takes 1–60 (default 12), and `largest` takes 1–100 (default 20):

```http
GET /p/:projectId/v1/assets/:dataset/stats?months=12&largest=20
```

Agents use `get_media_stats` (see [Media for agents](../images-and-media.md#media-for-agents)).

## The file page

Click a file to open its page, `/p/<project>/<dataset>/media/<assetId>`. It is a link you can share.

- **Media library** (or Esc) returns to the library with its search, filters, sort, folder and scroll position. The file you came from has the focus.
- **← n / m →** in the header, or the ← and → keys, move to the previous and next file of the list you came from.
- An old link with `?asset=<id>` opens the page.

The page has a fixed layout at desktop width:

- **The header:** the name, kind, dimensions, size and age, the position in the list, **Edit** (still raster images), **Download** and the **⋯** menu.
- **Left:** the preview, and under it the tabs **File**, **Usage**, **Traffic**, **URLs and sizes**, **Versions**, **History**, **Similar** and the tabs of plugins.
- **Right:** **Details**, the metadata you edit, in sections you can fold, with one **Save changes** bar (⌘S). Nothing is written until you save, and leaving with unsaved changes asks first. Plugin sections in this column can join the same Save: their changes count as unsaved, **Save changes** writes them after the details, and **Reset** drops them.

### Quick look

Image fields and the image and file pickers open the same view in a large dialog, so you stay in the editor.

- The dialog has the page's layout: the preview with the tabs under it, and **Details** beside it with the same sections and save bar.
- **Open the full page** goes to the file's page.
- Pickers add **Use this file**.
- In an image field, clicking the image opens the quick look. What you save there shows in the field at once. **Focal point and crop** stays a button of its own; the field's **⋯** menu has **Image details** and **Open in media library**.

### Details

The sections of the right column:

- **Alt text** (images and SVGs): one text per project language, each with its language code. It is the default for every image field that leaves its own alt empty (see [Alt text](images.md#alt-text)). A missing default alt text is flagged.
- **Title, description and tags.**
- **Credit and licence:** credit line, source, source URL and licence. Folded while empty.
- **Focal point and crop** (raster images): the default for image fields without their own (see [Hotspot and crop](images.md#hotspot-and-crop)). **Set** or **Edit** opens the editor; the values go into the form and **Save changes** writes them.
- **Optimization** (images): see [Image optimization](delivery.md#in-the-studio).

If someone else changes the file while you edit, a note says so. Your unsaved edits stay; saving writes only the fields you changed.

### Tabs

- **File:** the facts: kind, MIME type, size, dimensions, duration, codec, pages, dominant colour, PDF title and author, EXIF camera, lens, exposure and date taken, uploader, upload and update dates, id and SHA-1. The location from EXIF is shown only to people who can edit assets.
- **Usage:** the documents that reference the file, with draft and published state, linked to the editor. **Replace file** and **Delete** are here too.
- **Traffic:** the requests for the file in the last 90 days: data, downloads, errors, a chart per day, and the websites and sources that asked. Shown to people who read Analytics, while it is on ([Media traffic](../../self-hosting/analytics.md#media-traffic)).
- **URLs and sizes:** the optimized URL (what websites get), the original and download URLs, transform presets (the project's [named presets](images.md#named-presets) first), a builder for width, height, fit, format and quality, and snippets (Markdown, HTML, and the field value as JSON).
- **Versions:** shown once the file was replaced. The earlier files, newest first, with **Restore** (see [Versions](#versions)).
- **History:** upload and metadata edits, with author and time.
- **Similar** (raster images): files of the library that look like this one (see [Near-duplicates](#near-duplicates)).
- **Plugin sections:** enabled plugins add tabs or sections of the right column. AI Assets adds the **AI** tab (origin, **Edit with AI**).
  - Plugins can also add buttons next to **Upload** and actions in the **⋯** menu of the selection bar.
  - They can add tabs in the image and file picker next to **Media library**. AI Assets adds **Generate**.
  - See [Media library and document points](../../reference/plugin-api/studio.md#media-library-and-document-points).

### The preview

- images and SVGs with zoom (fit, 25 % to 400 %) on a checkerboard, white or dark background. Animated images play, with **Play/Pause** over the image (see [Animated images](images.md#animated-images));
- PDFs with the first page and an inline viewer;
- video with a player and **Use current frame as poster**;
- audio with the [audio field's player](video-and-audio.md#the-player) (speed, keyboard), the codec, format, duration and size;
- CSV, JSON, Markdown and text files of up to 512 KB with an excerpt;
- other files with an icon and a download button.

The **⋯** menu copies the URL or id, opens the original, exports the file, **edits the image**, **replaces the file** and deletes it. **Edit** (still raster images, the file in use): rotate, flip, crop and scale down, saved as a new version ([Editing an image](#editing-an-image)).

## AI for images

With the [AI module](../ai-agents.md) on and a model set up that accepts images, AI describes your images: alt text, a title and a description, tags and the focal point. It reads raster images. PDFs, video, audio and SVGs are left out.

### On the file page

The **AI** menu next to **Details** and the ✨ buttons next to the fields work like the ✨ menus of the document editor ([AI actions](../ai-agents.md#ai-actions)).

- **Fill missing metadata** fills every empty field in one go: alt text, title, description, tags and the focal point.
- The menu also lists each action on its own:
  - **Generate alt text:** alt text in each language.
  - **Generate title and description:** a short title and a one to three sentence description, in the project's default language. The ✨ next to **Title** or **Description** fills only that field.
  - **Suggest tags:** what the image shows, in the project's default language. Tags the file has stay.
  - **Find the focal point:** the main subject, as the image's default focal point.
- **Results come back for review.** The review shows a diff per field: tick the ones to keep, then **Accept all** (or **Accept 1 of 3**), or **Reject**. Accepted values go into the form; **Save changes** writes them.
- When AI cannot run, the menu says why and where to turn it on: the AI module (**Settings › Modules & plugins**), the model (**Server admin › AI**), or the files of a private dataset (**Settings › AI › Advanced**).

Plugins add actions to the same menus ([Asset AI actions](../../reference/plugin-api/studio.md#asset-ai-actions)).

### For a selection

**Fill metadata with AI…** in the **⋯** menu of the selection bar fills alt text (in every language), title, description, tags and the focal point of the selected images ([Let AI describe your images](../../manual/edit-an-image.md#let-ai-describe-your-images)).

It works through the images one by one, with progress and a **Stop** button. It fills only what is empty and saves it at once. One failing image does not stop the run; AI that is off or over its budget does.

### Tags for new images

**Settings › Media › AI tags for new images** tags each new upload in the background:

- **Off** (the default): new images are not sent to AI.
- **Suggest:** the tags wait on the image. On the file page they are under **Tags**: add one, **Add all**, or **Dismiss**. **Save changes** writes the ones you added. The filter **Suggested tags** lists the images that wait.
- **Add at once:** the tags are added to the image.

How it runs:

- It runs as the person or token that uploaded, within seconds. They need `ai:use`, and the project's AI budget applies. Without them the image stays untagged.
- A bulk upload never waits for it. Background AI calls have their own rate, 10 a minute per project; the rest follow in the next minutes.
- **New images per day** (default 200) is a cap per UTC day. More uploads wait for the next day. `0` means no limit.
- A failing model is tried again twice.
- Private files, SVGs, images AI generated, and images of a private dataset while the project [does not allow it](other-files-and-privacy.md#private-datasets-and-ai) are skipped.

### What the tags hold

- Subjects, the setting, colours, the season or time of day, and broad concepts. Lower case, one to three words, at most 40 characters each.
- **People are never identified.** The model is told not to name anyone, nor to guess age, origin, gender, health, religion or mood. "person" and "crowd" are fine. That keeps tags out of biometric data (GDPR Art. 9).
- At most **Tags per image** (default 8), also when an editor or an agent asks.

### For agents

Both core actions are `run_agent_action` calls. They return a suggestion and write nothing; the agent writes what it keeps with `update_assets`:

```json
{ "action": "altText", "assetId": "image-…", "locale": "de" }
{ "action": "describeImage", "assetId": "image-…", "paths": ["title", "description", "tags", "hotspot"] }
```

- For a library without alt text, page through `list_assets` with `alt: "missing"`.
- `list_assets` with `suggested: true` lists the images with tags waiting, each with `suggestedTags`. Adding a tag to the image takes it out of the suggestion. `call_api` dismisses the rest:

  ```http
  DELETE /p/:projectId/v1/assets/:dataset/:assetId/suggested-tags?tags=sea,boat
  ```

- `update_settings` sets the project's `settings.media.aiTags`: `{ "onUpload": "suggest", "max": 8, "perDay": 200 }`.

## Uploading

There are five ways. All need `assets:write`.

- **Studio:** drag files into **Media**, or upload from an image field. **Import from URL** fetches a remote file.
- **HTTP:** send the raw bytes, or `multipart/form-data` with a `file` field, to the images or the files route.

  ```http
  POST /p/:projectId/v1/assets/images/:dataset
  POST /p/:projectId/v1/assets/files/:dataset
  ```

  Upload an image:

  ```bash
  curl -X POST \
    "$SEPARE/p/$PROJECT/v1/assets/images/production?filename=team.png&altText=Our%20team" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: image/png' \
    --data-binary @team.png
  ```

  Import one from a URL:

  ```bash
  curl -X POST "$SEPARE/p/$PROJECT/v1/assets/import/production" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{ "url": "https://images.example.org/photo.jpg", "altText": "Harbour at dusk" }'
  ```

- **SDK:**

  ```ts
  await client.assets.upload('image', blob, { filename: 'team.png', altText: 'Our team' })
  ```

- **CLI:** `separe media upload` sends each file and prints its asset id, the id an image or file field references ([CLI reference](../../reference/cli/content.md#media)).

  ```bash
  npx separe media upload team.png brochure.pdf --alt "Our team"
  ```

- **MCP:** `upload_asset`, with `url` or a data URL. It returns the asset and a ready `imageValue` to put into a field. Its `altText` goes to the asset. `imageValue` has no `alt` of its own, so it inherits it.

The response has status `201`:

```text
{ "document": { …the asset document… }, "deduplicated": false }
```

What the server checks and does:

- **Type.** The MIME type is detected from the file's bytes. The `Content-Type` header is not trusted.
- **Duplicates.** Uploading the same bytes again returns the existing asset with `"deduplicated": true`, and status `200` instead of `201`.
  - A `title` or `altText` sent with it fills the asset's when it has none.
  - Existing values are never overwritten. Change them with `PATCH`.
- **Visibility.** `?visibility=private` stores the file as a [private file](private-files.md). A file uploaded into a private folder is private anyway.
- **Near-duplicates.** An image that only looks like one in the library is stored, and the response names the look-alikes in `similar`. See [Near-duplicates](#near-duplicates).
- **URL imports** follow up to 3 redirects and time out after 30 seconds. They refuse private, loopback and link-local addresses with `400 invalid_url`.
- **`?accept=`** checks the detected type against a field's accept list, such as `image/*,.pdf`. Other types are refused with `415 asset_type_not_accepted`. The Studio sends it for uploads from a field's picker.
- **`?maxSize=`** (bytes) refuses larger files with `413 asset_too_large`, before anything is stored. The Studio sends a field's `options.maxSize`, and checks the size in the browser first.
- **Previews.** The Studio makes a preview of each uploaded PDF (its first page) and video (a frame) in the browser, and stores it with `PUT /assets/:dataset/:assetId/thumbnail`. The server re-encodes it as WebP.

## File kinds

The kind is detected from the file's bytes. The file name only refines plain text (`.csv`, `.md`). It never turns unknown bytes into a type a browser would render.

- **Image**: JPEG, PNG, GIF, WebP, AVIF. HEIC, TIFF, BMP and ICO are stored as files. Metadata: dimensions, palette, LQIP, and for animations `frames` and `animationDuration` (one run, in seconds). See [Animated images](images.md#animated-images).
- **Vector**: SVG, sanitized (see [SVG safety](#svg-safety)). Metadata: dimensions from `width`/`height`/`viewBox`.
- **PDF**: PDF. Metadata: `pages`, `pdf.title`, `author`, `producer`, `version`, `encrypted`, `hasJavaScript`, `hasEmbeddedFiles`.
- **Document**: Word, Excel and PowerPoint (OOXML and legacy), OpenDocument, EPUB, RTF, plain text, CSV, Markdown, JSON, XML, WebVTT captions. No extra metadata.
- **Video**: MP4, MOV, WebM, Matroska, Ogg video, 3GP. Metadata: `duration` (seconds), `dimensions`, `codec` (`h264`, `hevc`, `av1`, `vp9`, `vp8`).
- **Audio**: MP3, WAV, Ogg (Vorbis, Opus), FLAC, AAC, M4A, and WebM or MP4 files with only a sound track (`audio/webm`, stored as `.weba`; `audio/mp4`). Metadata: `duration` (seconds), `codec` (`mp3`, `aac`, `opus`, `vorbis`, `flac`, `pcm`, …).
- **Archive**: ZIP, gzip, tar, 7z, RAR, bzip2, xz. No extra metadata.
- **Other**: fonts and everything else (`application/octet-stream`). No extra metadata.

How the metadata is read:

- **Durations** come from the container headers: MP4 `mvhd`, WebM/Matroska `Info`, WAV `fmt`/`data`, MP3 Xing/VBRI or the bitrate, Ogg granule positions, FLAC `STREAMINFO`. Nothing is decoded, and no external tool runs.
- **PDF metadata** comes from a read-only scan of the file's objects. Compressed object streams are inflated under a byte budget (16 MB per file), so a crafted PDF cannot stall the server. Scripts in PDFs are never executed.
- **HTML, XML and unknown files** are served with `Content-Disposition: attachment` and a sandboxing CSP, never as pages.

## SVG safety

Uploaded SVGs are re-serialized from an allow-list before they are stored. The stored file is then safe wherever it is served.

Removed:

- `DOCTYPE` with any internal subset and entity declarations. There are no external entities and no entity expansion. Only the five XML entities and numeric character references are kept.
- Comments, processing instructions, and CDATA outside `<style>`.
- Every element that is not plain SVG drawing, with its content: `script`, `foreignObject`, `iframe`, `embed`, `object`, `audio`, `video`, `canvas`, HTML-namespace elements, XInclude and editor metadata. `<a>` links are unwrapped, and their content stays.
- Event handler attributes (`on…`), attributes in foreign namespaces, `xml:base`, and any value with `javascript:`, `vbscript:`, `data:text/html` or `data:image/svg`.
- External references:
  - `href` and `xlink:href` may only point inside the file (`#id`), or be an inline PNG, JPEG, GIF or WebP data URI on `<image>`;
  - `url(…)` in attributes and CSS may only be `url(#id)`;
  - `@import`, `expression()`, `behavior` and `-moz-binding` are dropped.
- Animations (`set`, `animate`…) that target `href`, event handlers or `style`.

What else happens:

- Malformed markup (unterminated or mismatched tags) is refused with `415 invalid_svg` instead of being repaired.
- The text of a `<style>` element is checked as a whole, so a comment, CDATA section or processing instruction cannot split `url(` or `@import` past the checks. Elements inside `<style>` are removed.
- A `<style>` element or `style` attribute longer than 2 MB is refused with `415 invalid_svg`.
- An SVG without a size (`width`/`height` or `viewBox`) is refused as an image.
- SVGs are never rasterized.
- The id and URL are those of the sanitized bytes. `metadata.sanitized` lists what was removed.
- The CDN still serves them with a sandboxing `Content-Security-Policy` and `X-Content-Type-Options: nosniff`.

## The asset document

Each upload creates a document of type `separe.imageAsset` or `separe.fileAsset` in the dataset. Its id encodes the content hash, dimensions and extension:

```json
{
  "_id": "image-0b762e3a6f64678a26983ba045e271679b14e55b-1200x800-png",
  "_type": "separe.imageAsset",
  "assetId": "0b762e3a6f64678a26983ba045e271679b14e55b",
  "sha1hash": "0b762e3a6f64678a26983ba045e271679b14e55b",
  "extension": "png",
  "mimeType": "image/png",
  "size": 14269,
  "originalFilename": "team.png",
  "title": "",
  "altText": "Our team",
  "description": "",
  "tags": [],
  "metadata": {
    "dimensions": { "width": 1200, "height": 800, "aspectRatio": 1.5 },
    "hasAlpha": false,
    "isOpaque": true,
    "palette": { "dominant": { "background": "#2858c8", "foreground": "#ffffff" } },
    "lqip": "data:image/webp;base64,UklGRkAAAABXRUJQVlA4IDQ…"
  },
  "path": "images/0b762e3a6f64678a26983ba045e271679b14e55b-1200x800.png",
  "url": "https://cms.example.com/images/k3v9x2ab/production/0b762e3a6f64678a26983ba045e271679b14e55b-1200x800.png"
}
```

Editable metadata sits next to these fields:

- `title`, `altText`, `altTextI18n`, `description` and `tags`;
- `creditLine` and `license`;
- `source`, as `{ name, url, id }`. [AI-generated images](../../extending/ai-assets.md) also carry `prompt` and `model`, and have `name: "ai"`;
- for images, the default `hotspot` and `crop`;
- `folder`, the id of its [folder](#folders). It is absent at the top level. Change it with the [bulk update](#bulk-edits) or `update_assets { folder }`, which check that the folder exists. A `createOrReplace` that leaves it out keeps it. A patch's `unset` or `null` moves the file to the top level.

File assets have ids like `file-<sha1>-pdf` and an empty `metadata`. Asset documents are ordinary documents. Query them with `*[_type == "separe.imageAsset"]`, and dereference them from fields with `asset->`.

> [!NOTE]
> `url` is absolute, like the `https://cdn.sanity.io/…` URLs of Sanity's asset documents. It is computed at upload time from `SEPARE_MEDIA_URL`, or from `SEPARE_PUBLIC_URL` when that is unset. Set it before uploading in production. When it changes later, update the stored URLs: see [The media host](delivery.md#the-media-host).

## Near-duplicates

Separe warns when an image looks like one already in the library: a re-saved, recompressed, resized or lightly edited copy. Exact copies are [deduplicated](#uploading) anyway. A warning never blocks anything.

Where it shows:

- **Uploads in the Studio:** a warning names the look-alike, in the library, in pickers and in image fields. In the library, **Review** opens the new file's detail.
- **The file page:** the **Similar** tab lists them with a preview and how alike they are. **Show all** opens the library filtered to them.
- **The library:** the **Near-duplicates** filter lists every image that has a look-alike (`?duplicates=1`). Its count shows while it is on.
- **The upload response:** `similar`, with at most 5 look-alikes. MCP `upload_asset` returns them too.
- **Agents:** `list_similar_assets { id }` for one image, and `list_similar_assets` without `id` for every image with a look-alike.
- **HTTP:** the `similar` route of an asset, and the list filters `duplicates` and `similarTo` ([Media library](../../reference/http-api/assets.md#media-library)).

  ```http
  GET /p/:projectId/v1/assets/:dataset/:assetId/similar
  GET /p/:projectId/v1/assets/:dataset?duplicates=1
  ```

How it works:

- Each raster image gets a perceptual hash of its stored file at upload: 128 bits that describe its light and dark areas. SVGs are not hashed.
- Images stored by imports and dataset copies are hashed by a background job, 500 every 10 minutes.
- Two images are similar when at most 12 of the 128 bits differ. `maxDistance` (0–32) changes that on the API and in `list_similar_assets`.
- Only the same dataset is searched, and only files you can see in the library. Private files and other datasets never show.
- The **Near-duplicates** filter runs only when asked. It compares only images that share a band of their hash, and keeps the answer until an image is added, removed or hashed. With 100,000 images the first answer takes under a second.
- A hash is kept per file. It is deleted when no asset of the project uses the file any more, and the background job sweeps any left behind. An image that cannot be read now is tried again an hour later.

The hash can be fooled. Flat graphics and plain gradients can look alike, and an image with almost no detail gets no hash at all. So check the look-alikes before you delete or replace one. [Replacing a file](#replacing-a-file) keeps every reference working.

## Editing and deleting assets

Change an asset's metadata in one of these ways:

- **Studio:** the file page.
- **HTTP:** a `PATCH` on the asset.

  ```bash
  ASSET=image-0b762e3a6f64678a26983ba045e271679b14e55b-1200x800-png
  curl -X PATCH "$SEPARE/p/$PROJECT/v1/assets/production/$ASSET" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{ "title": "Team photo", "altText": "Our team",
          "altTextI18n": { "de": "Unser Team" }, "tags": ["team"],
          "creditLine": "Photo: Jane Doe", "license": "CC BY 4.0" }'
  ```

- **MCP:** `update_assets` with one id.
- **Mutation:** a patch on the asset id.

  ```json
  {
    "mutations": [
      {
        "patch": {
          "id": "image-0b762e3a6f64678a26983ba045e271679b14e55b-1200x800-png",
          "set": { "title": "Team photo", "tags": ["team"] }
        }
      }
    ]
  }
  ```

The editable fields:

- `title`;
- `altText`, and `altTextI18n`: alt text in the project's other locales, `{ "de": "…" }`;
- `description` and `tags`;
- `creditLine`, `license`, and `source` (`{ name, url, id }`, http(s) URLs only);
- for images, `hotspot` and `crop` ([defaults](images.md#defaults-on-the-asset)).

Values are trimmed and checked. They must be strings, with at most 50 tags of 64 characters, and duplicate tags are merged. Other fields are ignored by mutations and refused by `PATCH` (`400 invalid_asset_field`). Asset metadata has no draft, so changes are live at once.

### Bulk edits

Set the same credit, licence, source or tags on up to 500 files at once, for example a whole photo shoot.

- **Studio:** select the files, then **Tags** in the selection bar, or **Credits…** in its **⋯** menu.
- **MCP:** `update_assets`.
- **HTTP:** the bulk route with `action: "update"`.

  ```bash
  curl -X POST "$SEPARE/p/$PROJECT/v1/assets/production/bulk" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{ "action": "update", "ids": ["image-…", "image-…"],
          "addTags": ["shoot-2026"], "creditLine": "Photo: Jane Doe",
          "license": "CC BY 4.0", "dryRun": true }'
  ```

What an update takes:

- `addTags` and `removeTags`: change each file's tag list. Case does not matter, and other tags stay.
- `creditLine`, `license` and `source`: replace the value on every file. `null` or `""` clears it.
- `folder`: moves every file into a [folder](#folders) (an id, a path or `root`), like **Move to…**. The earlier versions of a file in use come along (`versions` in the answer).
- `visibility`: `public` or `private` ([Private files and folders](private-files.md#over-the-api)).
- `dryRun: true`: returns `changes` (the fields per file) and writes nothing.

The answer lists `updated` and `unchanged`. Files the change would not alter are not written. All changes are one transaction. Title, alt text and description describe one file, so they are edited one file at a time.

### Delete

- **One asset:** send a `DELETE`. It fails with `409 reference_integrity` while documents use the asset, unless you add `?force=true`.

  ```http
  DELETE /p/:projectId/v1/assets/:dataset/:assetId
  ```

- **In bulk:** the [bulk route](#bulk-edits) with `action: "delete"` deletes up to 500 assets at once, and so does the MCP tool `delete_assets`. Used assets are reported under `blocked` and kept, unless `force`. `dryRun: true` reports what would happen.
- **Earlier versions go too.** Deleting the file in use also deletes its earlier [versions](#versions), so no copy of a deleted file is left behind.
  - A used earlier version blocks the delete like a used file.
  - The answer lists them: `versions` for a single `DELETE`, `deletedVersions` in bulk, also in a dry run (`?dryRun=1`).
  - Deleting an earlier version deletes only that one.
- **Force needs write access to every document that uses the asset.** `force` leaves their references pointing at nothing, so it needs `content:write` on each of their types.
  - Otherwise a single delete answers `403 forbidden` with the types in `details.types`.
  - In bulk, also in a dry run, the asset is `blocked` with `notWritable`, the types you may not write.
  - Remove the asset from those documents first, or ask someone who may edit them.
- **Documents you cannot read.** An asset used by documents outside your read scope (private documents, types your role does not read) is never deleted by you, not even with `force`. A single delete answers `403 forbidden`. In bulk the asset is `blocked` with `outsideScope`, the number of those documents. Ask a project admin to delete it.

A deleted file moves to the [Trash](../drafts-and-publishing/trash.md):

- Its URL stops working while it is in the Trash. Its [Trash item page](../drafts-and-publishing/trash.md#the-item-page) still shows a preview and the file facts.
- **Restore** in the Trash, or the **Undo** after a delete, brings it back at the same URL.
- **Delete permanently** removes the file when no other dataset of the project still has it.
- Private files (form uploads) skip the Trash. The file is removed at once.

## Replacing a file

Asset ids and URLs are content hashes, so a file cannot change in place. An old URL always serves the old bytes, and CDNs cache them forever.

To replace a file, use one of these:

- **Studio:** **Replace file** (detail › **⋯**).
- **MCP:** `replace_asset`.
- **HTTP:**

  ```bash
  curl -X POST \
    "$SEPARE/p/$PROJECT/v1/assets/production/$ASSET/replace?scope=drafts&deleteOld=1&filename=logo-2026.svg" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: image/svg+xml' \
    --data-binary @logo-2026.svg
  ```

`dryRun=1` returns the documents that would change, without uploading anything.

A replace:

1. Uploads the new file as a new asset of the same kind. An image can only be replaced by an image.
2. Copies the title, alt text, description, tags, credit, source and licence where the new asset has none, and records `replaces` on it.
3. Repoints every reference to the old asset in **one transaction**:
   - **Scope `all`** (default): drafts and published versions are rewritten, so published pages change immediately. This needs `content:publish`. Published documents must still be valid (for example a file field's `accept` list). Otherwise nothing changes, and the error says which document fails.
   - **Scope `drafts`**: only drafts change. A draft is created for documents that are only published, and each document switches when it is published. The old file stays until then.
4. With `deleteOld`, deletes the old asset when nothing references it any more. Otherwise, marks it with `replacedBy` and `replacedAt`, and it stays as an earlier [version](#versions).

- Hotspots and crops in documents are fractions and are kept. The response says `aspectRatioChanged` when the new file has another shape.
- Identical bytes are refused (`409 replace_same_file`).
- In the Studio, **Delete the old file** is off by default, so the old file stays in **Versions**.
- [Webhooks](../webhooks.md#media-events) hear one `asset.replaced`.

### Versions

Every replace keeps the earlier file, unless `deleteOld` removed it. The versions of a file are that chain, newest first: the file in use, the one it replaced, and so on.

- **Studio:** the **Versions** tab of the file page. Each earlier file has a preview, its size and when it was replaced.
- **MCP:** `get_asset` returns `versions`.
- **HTTP:** the asset detail (`GET /assets/:dataset/:assetId`) returns `versions`.

Each version has `_id`, `current` (the file in use), `deleted`, `originalFilename`, `size`, `dimensions`, `url`, `thumbnail`, `createdAt` and `replacedAt`. The detail of an earlier file lists the same versions and links to the current one.

How the versions behave:

- **The library lists only the file in use.** Earlier versions keep their URLs and still count in the [storage overview](#storage-overview).
- **Only the file in use is replaced.** Replacing an earlier version answers `409 not_current_version`. Replacing with the bytes of one of its earlier versions restores that version (see below). A file that already belongs to another file's versions is refused with `409 version_conflict`.
- **Deleting an earlier version** (from its detail, or by id) deletes only that one, and the chain closes over it: the newer and the older version now link to each other. A replace with `deleteOld` works the same way.
- **Deleting the file in use** deletes its earlier versions too ([Delete](#delete)). A file you delete leaves no copy behind.
- **Versions stay in one [folder](#folders).** A replace and a restore put the file where the file in use is, and moving the file in use moves its earlier versions too. Folder counts leave earlier versions out, as the library does.
- **Versions follow their file's privacy.** When a [private document](other-files-and-privacy.md#private-files) takes its file into private storage, the file's earlier versions go with it, and their public URLs stop working. They come back to the library with it. An earlier version that something public still uses stays public.
- A chain whose next version no longer exists ends in a **Deleted file** entry. That entry cannot be restored (`409 version_deleted`).
- A file lists at most 50 versions.

**Restore** makes an earlier file current again. It works like a replace with that file:

- Every document that uses the current file is repointed, with the same `scope` (`all` or `drafts`) and the same permissions.
- The restored file takes the current file's title, alt text and credits where it has none.
- The current file becomes the newest earlier version. Nothing is deleted.
- Run it with a dry run first to see the documents.

To restore over MCP, call `replace_asset` with `source: { version }`. Over HTTP:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/assets/production/$CURRENT/restore" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "versionId": "image-…", "scope": "all", "dryRun": true }'
```

These answers refuse a restore:

- `409 not_current_version`: the id is an earlier version. Restore from the file in use, which `details.current` names.
- `409 already_current`: the version is the file in use.
- `409 version_deleted`: the version was deleted. Restore it from the Trash first.
- `404 not_found`: `versionId` is not a version of this file.

[Webhooks](../webhooks.md#media-events) hear one `asset.replaced` with `restored: true`.

For agents, `replace_asset` (a new file, a restore or an image edit) and an optimize with scope `all` change published documents, so they count as publishing: an agent policy that asks before publishing holds them for a person. Scope `drafts` and dry runs run at once.

### Editing an image

The image editor fixes a sideways photo or crops a screenshot for good. It saves the result as the file's next [version](#versions), so the edit is a replace and the old file stays restorable.

It edits still JPEG, PNG, WebP, AVIF and GIF images. SVG files and animated images are not edited (`422 image_not_editable`). The editor works on one frame, so it would drop an animation. For an animated image the Studio shows **Edit** disabled, and its tooltip says why: edit the frames in an image tool, then use **Replace file**.

**In the Studio:**

**Edit** on the file's page opens it ([Turn, flip or crop the file itself](../../manual/edit-an-image.md#turn-flip-or-crop-the-file-itself)).

- **Crop:** free, or at 1:1, 4:3, 3:2, 16:9, 4:5 or 9:16. With the keyboard, focus the frame or a handle and use the arrow keys (Shift moves 10 %).
- **Scale down to width:** the height follows. A larger width than the image's does nothing; the editor never enlarges.
- **Preview** renders the result on the server. It shows its size, the documents that use the image and what happens to the focal point.
- **Everywhere, now** or **In drafts** says which documents change, like [Replacing a file](#replacing-a-file).

What a save keeps and changes:

- **Kept:** title, alt text, description, tags, credit, source and licence. The new version stays in the file's [folder](#folders), with its earlier versions.
- **Moved with the image:** the default [focal point and crop](images.md#defaults-on-the-asset) are rotated, flipped and re-expressed inside the crop.
- **Reset with a note:** a focal point whose centre falls outside the crop, and a default crop the new crop leaves out.
- **Metadata:** the new file is stripped like an upload ([Privacy](other-files-and-privacy.md#privacy)). JPEG and WebP are written at quality 90, AVIF at 70, PNG lossless.
- **The operations apply in a fixed order:** rotate, flip, crop, then scale.
- Hotspots and crops set in documents are fractions and are kept. The review warns when the shape changes.

**Over HTTP** it is the `edit` route ([reference](../../reference/http-api/assets.md#media-library)). Run it with `dryRun` first:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/assets/production/$ASSET/edit" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "rotate": 90, "crop": { "aspectRatio": "16:9" }, "maxWidth": 1600,
        "scope": "drafts", "dryRun": true }'
```

**For agents:** `replace_asset` takes the same operations as `source: { edit: { … } }`. Run it with `dryRun: true` first, then with `confirm: true`.

```json
{
  "id": "image-…",
  "from": { "edit": { "rotate": 90, "crop": { "aspectRatio": "16:9" }, "maxWidth": 1600 } },
  "scope": "drafts",
  "dryRun": true
}
```

- **The dry run** returns the resulting `width` and `height`, the `documents` the save would touch, the `notes`, and `allowed`.
- **`crop`** is `{ left, top, width, height }` in pixels of the image after rotate and flip. `get_asset` gives the dimensions; swap them for 90 and 270. `{ "aspectRatio": "16:9" }` takes the largest crop of that shape, centred on the focal point.
- **The default scope is `all`**, which counts as publishing for agent policies, like a replace. When published documents use the image and you lack `content:publish`, the dry run says `allowed: false` with `required: "content:publish"` and a hint to use `scope: "drafts"`. The save itself is refused before anything is uploaded.
- When the project resizes uploads (`settings.media.upload`), the edit applies the same limit, so the size it reports is the size it saves.

To undo an edit, restore the earlier version from **Versions** (`replace_asset` with `source: { version }`).

For edits with AI (a variation, background removal, a wider canvas), see [AI Assets](../../extending/ai-assets.md#edit-an-image).
