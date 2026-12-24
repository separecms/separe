---
updated: 2026-12-24
---

# Media library: attachments and privacy

The files outside the library (comment attachments, form uploads and other private files), and how Separe keeps media private: photo metadata, private datasets and private files.

The other pages of this guide are listed on [Media library](../images-and-media.md).

The `curl` examples use these variables. The token needs `assets:write` for uploads and edits:

```bash
export SEPARE=http://localhost:4400   # the server
export PROJECT=<project id>
export TOKEN=<token>
```

**On this page**

- [Attachments](#attachments): files that came with a comment, a discussion, a form or a private document
- [Privacy](#privacy)

## Attachments

Not every stored file is a library asset. **Media › Attachments** lists the files that came with something else:

- **Comment attachments:** screenshots, PDFs and office documents on [comments](../comments.md#attachments), also uploads that were never sent and files of comments in the Trash.
- **Form uploads:** files website visitors sent with a [form](../forms.md), also those of submissions in the Trash.
- **Private document files:** files uploaded into a private document, or moved into private storage with their document ([Files of private documents](../access-control/private-content.md#files-follow-the-document)), and private files nothing uses.
- **Discussion attachments:** files on posts of the project's [discussions](../discussions.md), also unsent uploads and files of posts or discussions in the Trash. Discussions have no dataset, so their files are listed under the project's default dataset, to people who may read discussions.
- **Plugin sources:** files a plugin keeps, with the plugin's own label ([File sources](../../reference/plugin-api/routes-and-tools.md#file-sources)).

These files are private. They never show in the library, the pickers, GROQ, exports or the delivery API.

### Who sees them

The tab needs the permission `files:manage`.

- Project owners and admins have it, and so does the superadmin.
- A [custom role](../access-control/members.md#custom-roles), project or organization, can grant it. Tokens can have it too.
- Editors, developers and everyone else never see the tab, and the routes answer `403`.

Inside a dataset, each source adds its own rule. A file is listed only when you may read where it is used: the comment's document, the submission's form type. A token without the grant for private content sees no form uploads, and neither does a role or token without `content:private-fields` ([Form submissions](../../reference/permissions.md#form-submissions)).

**Used in**, the uploader and the **Files of a person** filter show only what you may read. A form upload that a memo you may read also uses shows the memo, but not the submission, its sender or its email address.

### The list

1. Open **Media**.
2. Open the **Attachments** tab. The URL gets `?files=other`.

The **Media** pane lists where the files came from, with their number: **All attachments**, then each source. Click a source to see only its files. The text above the list says what the source holds.

Each file shows a preview, its name, source, kind, size, uploader, date and state. **Used in** links to the comment, the submission or the document.

The state says where a file stands:

- **In use:** a comment, a submission or a document uses it, or something waiting to: a release version, a change waiting for approval, an AI proposal, the project settings.
- **In the Trash:** only something in a Trash uses it.
- **Not sent:** an upload to a comment or a discussion post that was never sent. It is removed after a day.
- **In history:** only earlier versions use it: a document's history, a published or archived release, an AI run's undo. Restoring one would need the file, so it stays.
- **Not used:** nothing uses it.

Uploaders show by name, as members see them, never by email address; someone who left shows as **Former member**. A form upload's uploader is **Website visitor**.

### Filters

The bar above the list is the same as in the library:

- **Search** the file name.
- **Filter** by source, kind, state, upload date, uploader and size, with the number of files next to each value. Each filter shows as a chip.
- **Filter › Files of a person**: the files of one person, for a data subject request (see below).
- **Display** sorts by date, size or name.

Filters live in the URL (`of.source=forms&of.state=unused`), so a view can be shared.

### Files of this person

The filter **Files of a person** takes an email address or a user id. It matches:

- the files that person **uploaded** (comment attachments, plugin files that name them);
- **form uploads of their submissions**: a submission whose field of type `email` holds exactly that address.

The match ignores case and surrounding spaces. Nothing else counts: not a name, not a phone number, and not an address typed into a text field. So the result is the same every time, and you can explain it in an audit. With a user id, the account's email address is matched against submissions too.

Use it with [Submissions](../forms/submissions.md#submissions) for the submissions themselves.

### Actions

Select files with the checkboxes (Shift-click for a range). The selection bar offers:

- **Download:** one ZIP with a folder per source. At most 500 files and 1 GB, and two downloads at once per project. Entry names are the file names, made safe (no folders, no `..`).
- **Copy to library:** a new asset from each file. The file stays where it is.
- **Delete:** see below.

Click a file to open it in a side panel: a preview (images, PDF, video, audio and text), its facts, where it is used, and the same actions.

### Copy to the library

The dialog asks for:

- **Visibility:** **Private asset** (the default for private files) or **Media library**.
  - A private asset is reached only through signed URLs and can be used in private documents. It does not show in the library grid.
  - A library asset has a public address (signed, in a [private dataset](../access-control/private-content.md#private-types-and-datasets)). The dialog warns before a private file becomes public.
- **Folder**, **title** and, for one image, **alt text**.

Copying needs `assets:write` too. It is recorded in the activity log (`file.copied_to_library`).

An AI agent never makes a private file public on its own: a copy to the media library of a form upload or a comment attachment waits for a person at every autonomy level. A private copy runs at once.

### Deleting

Deleting asks first. The dialog runs a dry run and lists what goes, what each source does, and what stays.

Each source has its own rule:

- **Comment attachments:** the file is removed from its comment. The comment stays. A comment left with neither text nor files says that a file was removed. An upload that was never sent is dropped.
- **Form uploads:** the file is removed from the submissions that use it (the field is emptied), then deleted. A file whose submission is in the Trash stays until the submission is restored or deleted for good. So does a file that a release version, a change waiting for approval or another document's history uses.
- **Private document files:** only a file nothing uses (state **Not used**). Remove a file in use from its document first. A file **In history** stays.
- **Plugin sources:** the plugin deletes the file.

Every file is checked again with your access just before it goes. Deleting is recorded in the activity log (`file.deleted`, one event per source and dataset). An AI agent never deletes files on its own: the call waits for a person.

### Orphaned files

An orphan is a private stored file that nothing references any more. Most come from a write that stored the file and then failed, such as a form submission refused after its upload.

- **Orphaned files** in the toolbar shows the last report: the files, their size and when they were written.
- A scan runs every day in the background. **Scan now** queues one, which starts within seconds; it never runs in your request.
- **Clean up** deletes them after a dry run and a confirmation. It is recorded in the activity log (`files.orphans_cleaned`).

The scan is conservative. When it is unsure, the file stays:

- A file any source still references stays: every comment and discussion attachment (sent, unsent, in the Trash), every private asset of every dataset.
- A file whose content hash is named anywhere else stays: any stored document, a release version, the history, the Trash, an AI run's undo, a change waiting for approval, an AI proposal, the project settings or a member profile. So a restore keeps working.
- A file written in the last 24 hours stays (an upload, a restore or a file move may be writing it), and so does a file without a known time.
- Only file names Separe writes are candidates. Anything else is reported as kept.
- The cleanup checks every file again, one at a time, just before it deletes it: where it is named, read again from the database, and its age, read again from the storage. An upload that stores the same bytes again marks the file as written now, so a file someone is uploading right then is never deleted. It waits while a server backup runs, a dataset of the project is frozen, or files of the project are moving between public and private storage.

The report covers every dataset of the project, so it needs `files:manage` in all of them.

### Storage by source

Every built-in source counts toward the organization's [storage quota](../organizations.md#quotas-and-usage): the library, comment and discussion attachments, form uploads and private document files. Plugin sources keep their own bytes and do not count. The breakdown by source shows:

- in **Media › Storage**, under **Storage by source** (with `files:manage`);
- in the organization's **Usage**;
- in **Server admin › Database & storage › Stored files**, per project and source.

`separe-server instance move --to s3` moves every source's files with the library ([Storage](../../self-hosting/storage.md)).

### Attachments over the API

List the form uploads of one person:

```http
GET /v1/projects/:projectId/files?dataset=production&source=forms&person=ana@example.com
```

Delete, copy and download take file ids. A file id is `<source>:<dataset>:<id>`:

```http
POST /v1/projects/:projectId/files/delete
POST /v1/projects/:projectId/files/copy-to-library
POST /v1/projects/:projectId/files/zip
GET  /v1/projects/:projectId/files/orphans
```

A dry run of a delete:

```json
{ "ids": ["forms:production:private-file-…"], "dryRun": true }
```

A private copy to the library:

```json
{ "id": "comments:production:catt_…", "visibility": "private" }
```

Every route and its body is in the [HTTP API](../../reference/http-api/assets.md#attachments). Agents load the `media` toolset: `list_other_files`, `copy_file_to_library` and `clean_up_orphaned_files` ([MCP tools](../../reference/mcp-tools/media.md#mediafiles)). The cleanup's scan and dry run run for agents. Deleting other files and orphaned files is Studio only ([Agent boundaries](../../reference/permissions.md#agent-boundaries)).

## Privacy

A file or a folder of the library can be private by itself: [Private files and folders](private-files.md).

### Photo metadata

Uploaded images are cleaned before they are stored, because the original file is publicly downloadable. Removed:

- EXIF: GPS location, camera and lens serial numbers, owner, artist and copyright names, editing software;
- XMP and IPTC blocks;
- PNG text chunks and JPEG comments;
- any data after the image. Embedded secondary images carry their own EXIF.

The pixels are not re-encoded for JPEG, PNG and WebP, so quality does not change. The orientation is kept (as a minimal EXIF block), and colour profiles stay. AVIF files with metadata are re-encoded. GIF and SVG carry no EXIF.

- **What is kept for the detail.** `metadata.exif` keeps a summary without location (camera, lens, exposure, date taken) for the file's page. `metadata.metadataRemoved` lists what was removed (`["EXIF", "XMP"]`).
- **Ids are of the cleaned file.** The asset id, SHA-1 and URL are those of the **cleaned** file. Uploading the same photo twice still deduplicates, but the SHA-1 differs from the file on your disk. Two copies that differ only in metadata become one asset.
- **The setting.** **Settings › Media › Photo metadata** (`settings.media.metadata`) chooses what stays:
  - `strip` (default): everything above is removed;
  - `keepCredit`: the creator and copyright stay in the file as EXIF Artist and Copyright. Location, serial numbers and the rest are removed;
  - `keep`: the file is stored byte for byte, for photo archives with licensing metadata. The location then stays in the public original, and is shown on the file's page to people who can edit assets.
- **Credit from metadata.** The creator, copyright, credit and caption are read before anything is removed. They fill the asset's empty credit line, licence and description (see [Media settings](../images-and-media.md#media-settings)).
- **Transforms.** Image transforms (`?w=…`) never contain metadata, with or without the setting.

### Private datasets

Assets of a **private dataset** are not public. Assets of public datasets are public and cached by CDNs, unless they are [private files](private-files.md).

A reader's query returns signed URLs. Add transform parameters, and keep `exp` and `sig`:

```bash
curl -sG "$SEPARE/p/$PROJECT/v1/data/query/staging" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode 'query=*[_type == "post"][0].mainImage.asset->url'
```

The answer:

```text
{ "result": "https://cms.example.com/images/k3v9x2ab/staging/5c85…-1200x800.jpg?exp=1767225600&sig=…", … }
```

- **Protected assets.** An asset is protected while a private dataset holds it and no public dataset does.
  - Its `/images/…`, `/files/…` and `/thumbs/…` URLs answer only to a **signed URL**, or to a request that can read that dataset. That is the Studio's session on the CMS address, or a token with `content:read` on it.
  - Anyone else gets `403 invalid_signature`. A signed URL past its expiry gets `410 url_expired`.
  - The asset under another dataset's path is a `404`.
- **Shared with a public dataset.** An asset that a public dataset also holds as a public file stays public on every URL. That happens after `promote` or a dataset copy, or when the same file is uploaded there. So promoting staging into production never breaks images.
- **API responses sign for you.** Every asset URL of a private dataset in a JSON response gets `exp` and `sig` parameters when the caller can read the dataset. That covers queries, `separe::imageUrl()`, documents, the media library and MCP results.
  - Callers that cannot read it get the plain URL, which stays refused.
  - Stored documents keep the plain URL.
- **Transforms stay free.** The signature covers the asset (kind, project, dataset and file) and the expiry, not the transform. Add or change `w`, `h`, `fm` and the rest freely, and keep `exp` and `sig`. The SDK image builder and `separeImageLoader` do this, and so does `separe::imageUrl()`.
- **Lifetime.** Signed URLs live one hour.
  - The expiry is rounded to windows of half that. So a URL stays the same for a while, and browser caches and re-renders keep working.
  - A URL is valid for 30 to 60 minutes after the response.
- **A link with its own lifetime.** Ask for one with `ttl` in seconds (60 to 86400). It returns `{ url, expiresAt }`:

  ```http
  GET /p/:projectId/v1/assets/private-url/:dataset/:assetId?ttl=<seconds>
  ```

- **Caching.** Protected responses are `Cache-Control: private`, so a shared CDN never keeps them.
  - `max-age` runs until the signature expires, at most an hour. Session and token requests get `no-store`.
  - They carry `Referrer-Policy: no-referrer`, and no `Cache-Tag`/`Surrogate-Key`.
  - Signed URLs work on the [media host](delivery.md#the-media-host) too.
- **Nothing moves.** Making a public dataset private protects its assets at once. Purge your CDN after that switch, because it may still hold public copies.

#### Private datasets and AI

Every AI feature that sends a file sends a file of a private dataset, or a [private file of the library](private-files.md), only when the project allows it: [alt text, tags and focal points](library.md#ai-for-images), [AI image edits](../../extending/ai-assets.md#edit-an-image) and [transcripts](video-and-audio.md#transcripts).

- **The switch:** **Settings › AI › Advanced › AI may send files of private datasets**. Project admins set it. It is off by default.
- **Over the API:**

  ```bash
  curl -X PATCH "$SEPARE/v1/projects/$PROJECT/ai" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{ "privateMedia": true }'
  ```

- **While it is off:** they answer `403 ai_private_media` before anything is sent. The Studio does not offer them in that dataset and says why.
- **Files in private storage** (form uploads, files of private documents) are never sent, whatever the switch says.

Form uploads are private files of their own kind, served through short-lived signed URLs on the CMS address only (see [Private files](#private-files) and [Forms](../forms.md)). Everything else about asset URL privacy is in [Security](../../self-hosting/security.md#asset-url-privacy).

### Private files

This section is about files that follow a private document. For a file or folder of the library you close yourself, see [Private files and folders](private-files.md).

Files uploaded into a private document are private files: form uploads, and what the Studio uploads into a document of a [private type](../access-control/private-content.md#private-types) or a [private document](../access-control/private-content.md#private-documents). The demo's editorial handbook keeps its covers and images this way.

- **Not in the library.** Private files have ids `private-image-…` and `private-file-…`, `private: true` and `url: null`. The media library, the asset picker and the public `/images/…` and `/files/…` routes do not know them (`404`).
- **Who sees them.** Readers of a document that uses the file: members, and tokens with `content:read` and the [grant](../access-control/private-content.md#private-types) for the type. Anonymous visitors, read tokens without the grant and tokens of other projects get `401` or `404`.
- **Signed URLs.** A reader asks for a link valid 5 minutes (`ttl` up to 3600 seconds):

  ```http
  GET /p/:projectId/v1/assets/private-url/:dataset/:assetId
  ```

  The answer:

  ```json
  {
    "url": "https://cms.example.com/files/private/<project>/<file>?exp=…&sig=…",
    "expiresAt": "…"
  }
  ```

- **Sizes.** Image links take the transform parameters of the image API after the signature:

  ```text
  https://cms.example.com/files/private/<project>/<file>?exp=…&sig=…&w=320&h=320&fit=crop&auto=format
  ```

  Variants are made in memory and never written to the server's image cache, so erasing a file leaves no copy behind.
- **Under load.** Private sizes share the pool and queue of [public images](images.md#under-load), and every permission check runs first:
  - Requests for the same size at the same time share one transform.
  - While the pool is busy, an AVIF request (`auto=format`) gets the WebP of its size, with `X-Image-Fallback: webp`.
  - A size not ready within 20 seconds, or a full queue, gets the stored file: `200` with `X-Image-Fallback: original`, never `503`.
  - The same holds for comment attachments and the files of the files area (`/v1/projects/<project>/files/<id>/content`).
- **Caching.** Every response is `Cache-Control: private, no-store`, so neither a CDN nor the browser's disk cache keeps it. Comment attachments and files of the files area are `private, max-age=<seconds the signature holds>`; their fallbacks are `private, no-store`.
- **In the Studio.** Image and gallery fields, page covers, Portable Text previews, document lists, the page tree, reference and property thumbnails, the command palette and the Trash request signed URLs as they show them, and renew them before they expire.
- **Agents.** `get_asset` with a private id returns `{ asset, private: true, url, expiresAt }` to readers, and `not_found` to everyone else.
- **Files follow their document.** A document that becomes public takes its private files into the media library: `private-image-…` becomes `image-…` with a public `url`. A document that becomes private takes the library files that only private documents use into private storage, and their public URLs stop working. A file something public still uses stays in the library. References are rewritten in the same transaction. See [Files follow the document](../access-control/private-content.md#files-follow-the-document).
