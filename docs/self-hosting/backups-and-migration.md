---
updated: 2026-12-22
---

# Backups and migration

Get content out of Separe and back in: exports and imports, scheduled snapshots on remote backup targets, restores, copying a dataset from staging to production, deploying to another server, and content migrations.

Everything uses one archive format and one snapshot format. It works the same on SQLite and Postgres, and needs no external tools. To back up the whole server (every project, users, settings, the media and the secret key) on a schedule, use [server backups](server-backups.md). They also give instance admins one view of every project's backups. For the files themselves, see [Deployment: persistence and backups](deployment.md#persistence-and-backups) and [Storage: backups](storage.md#backups).

**On this page**

- [Concepts](#concepts)
- [1. Export and import](#1-export-and-import) (a [selection](#export-a-selection), [importing an archive](#import-an-archive), and [moving documents to another project](#move-documents-to-another-project))
- [2. Migrating from Sanity](#2-migrating-from-sanity)
- [3. Snapshots](#3-snapshots)
- [4. Backup targets](#4-backup-targets)
- [5. Schedules and retention](#5-schedules-and-retention)
- [6. Restore](#6-restore)
- [7. Promote a dataset (staging → production)](#7-promote-a-dataset-staging--production)
- [8. Copy to another server](#8-copy-to-another-server)
- [9. Migrations as code](#9-migrations-as-code)
- [10. Renaming a field](#10-renaming-a-field)
- [Security](#security)
- [API reference](#api-reference)
- [See also](#see-also)

## Concepts

- **Export:** a `.tar.gz` with `data.ndjson` (or one file per dataset), `assets/`, `schema.json`, `project.json` and `manifest.json`. You download it and keep it, or import it elsewhere. It is the one archive format: a whole project, one dataset, or a selection of documents with the media they use.
- **Snapshot:** a point-in-time backup of a project (or some datasets), stored on a **backup target**. Snapshots are consistent. They are captured at one moment, so no write can land halfway through.
- **Target:** where snapshots live. That is the server disk, S3/R2/B2/MinIO/GCS, SFTP (a Hetzner Storage Box, a NAS), FTP/FTPS, rclone (WebDAV such as Nextcloud, SMB, Azure Blob, Google Drive and 70+ more) or another Separe server.
- **Safety snapshot:** taken automatically before every restore, import that overwrites documents, promote and migration, so each of them can be undone.
- **Promote:** copy content from one [dataset](../getting-started/concepts.md#dataset) to another in the same project, for example `staging` → `production`.
- **Copy to another server:** push a snapshot to another Separe server and restore it there, for example laptop → production.

What travels with content:

- every document, including drafts, asset documents and system fields such as `_sites`, `_lang`, `_translationOf`, `_hidden`, `_visibleFrom` and `_visibleUntil`. Unknown fields are kept as they are;
- asset files, including the page-builder preview images that the schema references by `/images/...` path;
- the schema, project settings (languages, sites, plugin enablement and options) and custom roles;
- who may open or change the [restricted and locked documents](../guides/access-control/document-sharing.md#what-restricted-means) (their lists, inherited ones too, with each person's email). A restore gives the documents it brings back their lists before it writes them; on another server people are found by email.

[Comments](../guides/comments.md) travel with snapshots, restores and Copy to another server, and with an export only on request:

- A snapshot holds the comments of the documents it captures, and those of documents in the Trash, so its safety snapshot keeps everything a restore removes. Trashed comments and placeholders included.
- A dataset export holds comments only with `--with-comments` (`comments=1`) ([Export with comments](#export-with-comments)).
- CSV and a snapshot downloaded as an export never hold comments. Neither does anything a website reads.
- Server backups copy the whole database, so they hold every comment too.
- See [Restore: comments](#comments-in-a-restore) for what a restore and a copy do with them.

[Discussions](../guides/discussions.md) (the project's forum) travel with snapshots, restores, Copy to another server and server backups, never with exports:

- Every snapshot of the project holds all its discussions: categories, discussions with their followers, and posts with their files and reactions, Trash included.
- Exports never hold them, with or without `--with-comments`: a dataset or project export, CSV and a snapshot downloaded as an export. Discussions are the team's conversations about the project, not dataset content, so an export made to move or share content never carries them.
- See [Discussions in a restore](#discussions-in-a-restore).

[Notes](../guides/notes.md) are documents of the dataset, so they travel like other private documents:

- Snapshots hold every note and notebook, personal ones included. A restore brings them back; subscribers and reminders are per-person state in the database, and a restore does not bring them back.
- A snapshot downloaded by a project admin, and a dataset export, leave out other people's personal notes. Only the instance admin downloads a snapshot with every personal note.
- Server backups hold everything: notes, notebooks, subscribers, reminders and notifications.
- See [Notes: exports, backups and copies](../guides/notes.md#exports-backups-and-copies).

What never travels:

- passwords, sessions, API tokens and their hashes;
- OAuth clients and tokens, invitation tickets and 2FA secrets;
- plugin secrets, webhook secrets, and any setting whose key looks like a secret (`secret`, `token`, `password`, `apiKey` …).

Revision history stays on the server. A snapshot holds the current state of each document.

Restores, imports and promotions write a new revision of each document they change:

- the document gets a new `_rev` (the id of the restore's transaction), even when it comes back to the content it had before;
- its history keeps every earlier revision, with its author, kind and time;
- a document whose content did not change keeps its `_rev`; `_rev` and `_updatedAt` alone are no change;
- a client that still holds a `_rev` from before gets `409 revision_mismatch` when it sends it as `ifRevisionID`.

## 1. Export and import

### Export

Export one dataset. It needs `content:read`. Drafts and assets are included by default.

```bash
npx separe-server dataset export --project a1b2c3d4 --dataset production --out production.tar.gz
```

Export the whole project, with all datasets, settings and custom roles. It needs `admin`.

```bash
npx separe-server dataset export --project a1b2c3d4 --out site.tar.gz
```

Leave out drafts, assets or types. `--project` can be left out when the data directory has one project.

```bash
npx separe-server dataset export --dataset production --no-drafts --no-assets --types post,author
```

Upload straight to a presigned URL (S3, R2, GCS …):

```bash
npx separe-server dataset export --dataset production \
  --put "https://bucket.s3.amazonaws.com/x.tar.gz?X-Amz-Signature=…"
```

Over HTTP, the export streams. The server writes each dataset line by line, so it works at any dataset size ([large datasets](performance-and-caching.md#snapshots-exports-and-restores-of-large-datasets)):

```bash
curl -H "Authorization: Bearer $TOKEN" -o production.tar.gz \
  "http://localhost:4400/v1/projects/a1b2c3d4/export?dataset=production"
```

In the Studio, use **Settings › Data › Export / Import › Download export**.

#### Export with comments

Comments are private, so an export leaves them out unless you ask for them:

```bash
npx separe-server dataset export production --with-comments --out production.tar.gz
```

The same switch elsewhere:

- **HTTP:** `comments=1`, or `"comments": true` in a `POST` body.
- **Agents:** `export_dataset` with `comments: true`.
- **Studio:** **Comments** on the Export / Import page, or **Include comments** in the export of selected documents.

- The archive holds the comments of the exported documents, with their attachments (`assets/comment-files/`) and reactions, in `comments.ndjson` (`datasets/<name>/comments.ndjson` in a project export). The manifest lists it under `datasets[].comments`, signed for this project.
- Only callers who may read comments get them: a person, or a token with `content:write`. A website's read token gets `403 comments_forbidden`, and the comments module must be on (`404 module_disabled`).
- An admin's export holds comments in the Trash too. Anyone else's leaves them out; a trashed first comment with replies comes as its empty placeholder.
- The Studio warns that the archive then holds private text, files and names.

**Importing it** as an admin (`dataset import`, `POST /p/<project>/v1/import/<dataset>`, the import dialog) puts the comments back, with the rules of a [restore](#comments-in-a-restore):

- Only the comments of the documents the import writes are replaced (with `--conflict overwrite`, every document of the archive that is here); comments of other documents stay.
- Authors and reactions are kept only when this server signed the file for this project. From another server or project every author is **Former member**, and reactions stay behind.
- Every record and file is checked; comments deleted forever stay deleted.
- `--no-comments` (`comments=0`) imports the documents and leaves the comments out.
- With `--conflict newIds` the documents get new ids, so their comments do not come along. An importer who is not an admin gets a warning instead of the comments.

#### Export a selection

The same archive can hold only some documents. A selection needs one dataset.

Export documents by id, with the documents they reference (one level):

```bash
npx separe-server dataset export production \
  --ids post-1,post-2 --references direct --out posts.tar.gz
```

Export what a GROQ-lite query returns:

```bash
npx separe-server dataset export production \
  --query '*[_type == "post" && category->slug.current == "news"]' --out news.tar.gz
```

- **`--ids`**: document ids (the published id; the draft comes along) and asset ids.
- **`--query`**: a GROQ-lite query. Every `_id` in its result is selected. It runs as you, so it finds only what you may read.
- **`--references direct`**: also the documents the selected ones reference.
- **`--types`** and **`--no-drafts`** narrow the selection further.

A selection carries only the media files its documents use. An id that is not in the export answers `404 not_found`.

Over HTTP, `POST` takes the same options as a JSON body, for long id lists:

```bash
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -o posts.tar.gz \
  -d '{ "dataset": "production", "ids": ["post-1", "post-2"], "references": "direct" }' \
  "http://localhost:4400/v1/projects/a1b2c3d4/export"
```

A user whose custom role limits the readable types (`types.read`) gets only those types in a dataset export.

The CLI creates export and snapshot files readable by their owner only (mode `0600`). Keep them that way when you copy them elsewhere: they hold drafts, private types and form entries.

### Import an archive

One import takes every archive: a Separe export (a project, a dataset or a [selection](#export-a-selection)), a [Sanity export](#2-migrating-from-sanity) or plain NDJSON. It writes into one dataset through the normal write pipeline (validation, history, webhooks), so `content:write` is enough for documents.

1. See the plan. Nothing is written:

   ```bash
   npx separe-server dataset import production.tar.gz \
     --project a1b2c3d4 --dataset production --dry-run
   ```

2. Import:

   ```bash
   npx separe-server dataset import production.tar.gz \
     --project a1b2c3d4 --dataset production
   ```

To restore a project's content into a new, empty project, also bring the archive's schema and settings, and keep each version as the archive has it (admins):

```bash
npx separe-server dataset import production.tar.gz \
  --project a1b2c3d4 --dataset production --schema --settings --as archive
```

Over HTTP, send the archive as the request body:

```bash
curl -X POST -H "Authorization: Bearer $TOKEN" --data-binary @production.tar.gz \
  "http://localhost:4400/p/a1b2c3d4/v1/import/production?dryRun=1"
```

In the Studio, **Import** opens the same dialog everywhere: at the top of the Content pane, in **Settings › Data › Export / Import**, **Import › From an export archive…** in the media library, a document list's **⋯** menu, and **Import documents** in ⌘K. It checks the archive first and shows what will happen to every item. Nothing is written until you press **Import**.

Agents use `import_archive` with the archive's `base64` or a public `url`: first with `dryRun: true` (the plan), then with `confirm: true` (the import).

#### Options

- **`--dataset <name>`** (the path's dataset over HTTP): where the documents go. The dataset must exist. Default: the project's default dataset.
- **`--conflict`** (`conflict`):
  - `skip` (default): existing ids are left alone.
  - `overwrite`: existing documents are replaced, after a safety snapshot of the dataset. Existing assets take the archive's metadata. The CLI asks on a terminal; scripts pass `--yes` ([Confirmations](../reference/cli.md#confirmations)).
  - `newIds`: every document gets a new id. References between the imported items (and `_translationOf`) follow. Singletons keep their id.
- **`--as`** (`as`):
  - `draft` (default): every document is written as a draft. Of each document, the draft wins over its published version. Review them, then publish. Drafts may be incomplete.
  - `published`: written as published documents.
  - `archive`: each version as the archive has it: a published version published, a draft as the draft. Use it to restore or move a whole dataset.
  - `published` and `archive` need `content:publish`. Invalid published documents are left out (`validation_failed`), and an existing draft stays.
  - A published version still under its [embargo](../guides/drafts-and-publishing.md#embargoes) is left out too (`embargoed`). Import it as a draft and schedule the publish.
- **`--source-dataset <name>`** (`sourceDataset`): a project archive has one folder per dataset; pick the one to import. Without it, such an archive answers `400 bad_request` with the datasets in `details`.
- **`--schema`** (`schema=1`): apply the archive's schema first. Its types replace this project's. Needs `admin` and `schema:write`.
- **`--settings`** (`settings=1`): also apply the archive's settings (languages, sites, plugin options) and custom roles. Needs `admin`.
  - Secrets the destination already has are kept.
  - Settings are validated like `PATCH /v1/projects/:id`. Invalid settings stop the import before anything is written, dry runs included.
  - Each role is validated like `POST /v1/projects/:id/roles`. An invalid one, for example one that grants `admin`, is skipped with a warning.
  - `settings.firewall` is never imported.
- **`--no-comments`** (`comments=0`): leave an archive's comments out ([Export with comments](#export-with-comments)).
- **`--allow-remote-assets`** (`allowRemoteAssets=1`): a Sanity export's assets referenced by URL are downloaded.
- **`--dry-run`** (`dryRun=1`): the plan only.

Without `--schema`, documents of a type this project lacks are `unknown_type` errors in the plan: add the types first, or import with the schema.

<a id="moving-items-between-projects"></a>

### Move documents to another project

To move a few documents and their media instead of a whole dataset, export a [selection](#export-a-selection). Then import it into a dataset of any project, on this server or another one. The archive needs nothing else: the media files are in it.

1. Export `post-1`, with the documents it references and every image and file they use:

   ```bash
   npx separe-server dataset export production \
     --ids post-1 --references direct --out post-1.tar.gz \
     --url https://cms.example.com --project a1b2c3d4 --token "$SOURCE_TOKEN"
   ```

2. See the plan. Nothing is written:

   ```bash
   npx separe-server dataset import post-1.tar.gz --dataset production --dry-run \
     --url https://cms.example.com --project e5f6g7h8 --token "$TARGET_TOKEN"
   ```

3. Import the documents as drafts:

   ```bash
   npx separe-server dataset import post-1.tar.gz --dataset production \
     --url https://cms.example.com --project e5f6g7h8 --token "$TARGET_TOKEN"
   ```

The source token needs `content:read`. The target token needs `content:write`, `assets:write` for the files, and `content:publish` for `--as published`. Without `--url`, both commands work on this machine's data directory.

In the Studio, **Export…** is in the editor's document menu, in a document list (**⋯ › Select documents…**, then **Actions › Export JSON**), in the media library's selection bar, and in the **⋯** menu of a file's page. It downloads the archive.

Agents use `export_dataset` with `ids` (or `query`) and `archive: true`, then `import_archive` with the archive's `base64` in the other project.

#### What is imported

- The documents of the archive's dataset, as drafts, published, or as the archive has them (`as`). An archive exported with `--no-drafts` holds published versions only.
- Every asset document in the archive, with its file and its folder.
- An asset whose file is not in the archive (exported with `--no-assets`) is used when this dataset already has it, and is an error item otherwise.
- With `--schema` and `--settings`, the archive's schema, settings and custom roles. For an admin, the archive's comments of the documents the import writes.

At most 10,000 documents and assets go into one import (`413 too_large`). For more, export the dataset in parts (`--types`, `--query`), or move the whole project with a snapshot ([Copy to another server](#8-copy-to-another-server)).

#### The plan

An import runs as a dry run first: `dryRun=1`, the CLI's `--dry-run`, the Studio dialog, or the MCP tool's default. It returns every item with a status:

- **`create`**: new here.
- **`update`**: the id exists and differs. It is written with `conflict: overwrite`. For assets: the file is already here, and metadata from the archive fills its empty fields (or replaces it with `overwrite`).
- **`unchanged`**: already here with the same content. For assets: the same file, deduplicated by content.
- **`skip`**: the id exists (`conflict: skip`), and is left alone.
- **`error`**: not imported. `reason` says why:
  - `unknown_type`: this project's schema has no such document type;
  - `type_not_allowed`: your role or token may not write it;
  - `type_change`: the id exists with another type;
  - `exists`: the id exists outside your read scope;
  - `validation_failed`: an invalid published document;
  - `invalid_asset`: a damaged, unsupported or too large file, or a file that is not in the archive.

The plan also lists:

- `format`: `separe`, `sanity` or `ndjson`;
- for each document, its validation `issues`. They are checked against this project's schema (or the archive's, with `--schema`, once it is applied) with the normal validator, so fields the schema does not know show up as `unknown_field`;
- `missingReferences`: strong references to documents that are neither in the archive nor in the dataset;
- `warnings`: unknown types and, for an archive from the same project, a different schema version;
- `schema.applied` and `settings`: what the import brings besides documents;
- `source`: the project and dataset the archive came from;
- for a Sanity export, `renamedIds` (ids made valid; references follow) and `skipped` (system documents, release versions).

#### Writing

- **The schema and settings first.** With `--schema` and `--settings`, they are applied before the documents, and the documents are checked against them.
- **Files go through this project's normal upload.** **Settings › Media** decides resizing, metadata and limits. A file that is already in the library is reused. When the settings re-encode a file, its asset id changes, and the documents point at the new id.
- **Asset metadata travels:** title, alt text (also per language), description, tags, credit line, source, license, the default focal point (hotspot) and crop, and the folder (the archive's folders join this dataset's).
- **One transaction.** The documents and the asset metadata are then written in one transaction, through the normal write pipeline (validation, history, webhooks). There is one history entry per document, of the kind `import`.
- **A safety snapshot before an overwrite.** When `--conflict overwrite` replaces documents, a snapshot of the dataset is taken first (`safetySnapshot`).
- **Creation time.** When a project admin imports, new documents keep their exported creation time (`_createdAt`). For other importers, they are created now ([Publishing dates](../guides/drafts-and-publishing.md#publishing-dates)).
- **Audit log.** Exports are recorded as `dataops.export` (with the selection's size), imports as `dataops.import`.
- **A failed import leaves no files behind.** Files are uploaded before the documents are written. When the write fails, the import deletes the media files it added, but not files that were already in the library.

## 2. Migrating from Sanity

`dataset import` takes a `sanity datasets export` archive as it is, with its assets, through the same [import](#import-an-archive). Port the schema first, then import with a dry run. `--as archive` keeps published documents published and drafts as drafts:

```bash
npx separe-server dataset import production.tar.gz \
  --project a1b2c3d4 --dataset production --as archive --dry-run
```

What the import converts and what it does not, the schema and the website code: [Migrating from Sanity](../guides/migrating/sanity.md). Every other source: [Migrating to Separe](../guides/migrating/README.md).

## 3. Snapshots

Create a snapshot on the built-in local target:

```bash
npx separe-server backup create --label "before redesign"
```

Work with snapshots:

```bash
npx separe-server backup list
npx separe-server backup show 20261106T101500123Z-a1b2c3

# Changes since the snapshot, or between two snapshots
npx separe-server backup show 20261106T101500123Z-a1b2c3 --against live
npx separe-server backup show <id> --against <other id>

# Download it as a regular export
npx separe-server backup show <id> --out backup.tar.gz

# Delete it: asks first; scripts add --yes
npx separe-server backup delete <id>
```

- In the Studio, use **Settings › Data › Backups › Create snapshot**.
- Agents use the MCP tools `create_snapshot`, `list_snapshots` and `get_snapshot` (admin tokens only). Restoring and deleting snapshots is Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)).
- Without `--target`, snapshots go to the built-in **local** target: `data/snapshots/<projectId>/`.

### The snapshot list

**Settings › Data › Backups** lists the snapshots, newest first. Each row shows:

- **The kind**: *Manual*, *Scheduled*, or one the server takes on its own: *Safety* (before a restore, an import that overwrites documents, or a promote), *Copy to server* and *Migration*. The server's own snapshots are greyed.
- **The title**: the label, or what the server took it for, such as *Before restoring the snapshot of 2 Dec 2026, 07:21*.
- **When and who**: the time (the exact time on hover) and who made it: a person, an API token, a schedule or the server.
- **Content**: per dataset, its documents and drafts, and the files the snapshot uses.
- **Size**: two numbers.
  - **Full size** is what a restore brings back: the documents and every file the snapshot uses.
  - **Added** is what this snapshot stored on its target. Files are stored once per target and shared by its snapshots, so a new snapshot usually adds only its documents.
  - A snapshot whose index row has no full size shows only what it added, until you open it. A snapshot found by a rescan shows *added: unknown*.

Filter the list by kind (*Manual and scheduled* hides the server's own) and by target. The filters stay in the address.

### A snapshot's page

Click a row, or focus it and press Enter, to open the snapshot's page. Its address, `settings/data/backups/<snapshot id>?target=<target id>`, can be shared and survives a reload. The back link returns to the list with its filters.

The page shows:

- **What it holds**: per dataset, its documents, drafts and comments; the project's discussions; the files.
- **Sizes**: full size, added, the data and the files apart, the documents before compression, and the compression.
- **Facts**: when, who made it, the kind, the label, the schedule, the target, whether it is encrypted, and the schema version.
- **Missing files**: files that were already gone from the server's storage when the snapshot was taken. A restore brings back the documents that use them, without the files.
- **Before a restore**: a safety snapshot links to the snapshot whose restore it was taken for.
- **Activity**: who created, copied, downloaded, restored or deleted it, on any target. Only roles with `activity:read` see this part.
- **Ids**: the snapshot, target and schedule ids, with a copy button.

Its actions are the same as the row menu: **Compare…**, **Restore…**, **Download**, **Copy to another target…** and **Delete…**.

Agents read the same with `get_snapshot`, or over HTTP with `GET /v1/projects/<project>/snapshots/<id>` and the activity path it returns ([Datasets and data operations](../reference/http-api/datasets.md#backups-and-data-ops)).

If the snapshot index is lost (for example on a new server), rebuild it from what is stored on the target:

```bash
npx separe-server backup list --target offsite --rescan
```

### What a snapshot holds

A snapshot holds a manifest and one compressed NDJSON file per dataset. Asset files are stored once per target under `blobs/`, named by their content hash, so the second snapshot only uploads new files.

- **Compression**: the **Project snapshots** setting of [server backups](server-backups.md) decides: zstd by default when the server has it (`.ndjson.zst`), gzip (`.ndjson.gz`) or off (`.ndjson`). The manifest records it. Snapshots sent to another Separe server always use gzip.
- **History**: every snapshot, failed and refused ones included, is recorded in the backup history of **Server admin › Backups**, with its size and who made it.
- **Size**: a snapshot, its download and its restore read and write each dataset line by line, so they work at any dataset size. A restore holds the documents it reads in memory: [Snapshots, exports and restores of large datasets](performance-and-caching.md#snapshots-exports-and-restores-of-large-datasets).
- **Turned off**: an instance admin can turn a project's backups off there, with a reason. Manual and scheduled snapshots then answer `403 project_backups_disabled`; safety snapshots and copies to another server still run ([The hub](server-backups.md#the-hub-every-projects-backups)).

```text
snapshots/<id>/manifest.json           schema, settings, roles, dataset checksums, folders, redirects, asset list (written last)
snapshots/<id>/<dataset>.ndjson.gz     .ndjson.zst or .ndjson, by the compression setting
snapshots/<id>/<dataset>.comments.ndjson.gz   the dataset's comments, when it has any, signed in the manifest
snapshots/<id>/discussions.ndjson.gz        the project's discussions, when it has any, signed in the manifest
blobs/images/<sha1>-<w>x<h>.<ext>
blobs/files/<sha1>.<ext>
activity/activity-<projectId>-<YYYY-MM>.ndjson.gz   archived activity months (see below)
```

### The activity archive

The daily [activity archive](../guides/activity.md#retention-and-the-archive) writes events older than the project's `settings.activity.retentionDays` (default 90) to `data/archive/activity/`. It copies each month's file to the project's backup targets, under `activity/`.

- A project can turn the archive off with `archiveEnabled: false`. Those events are then deleted.
- Organization and instance archives have no backup targets.
- Keep `data/archive/` in your server backups. Snapshots and exports do not include it.

## 4. Backup targets

1. Add a target in **Settings › Data › Backups › Add target**, with the API, or with the CLI:

   ```bash
   npx separe-server backup targets add --name offsite --kind s3 --config '{
     "endpoint": "https://<account>.r2.cloudflarestorage.com",
     "region": "auto",
     "bucket": "backups",
     "prefix": "my-site",
     "accessKeyId": "…",
     "secretAccessKey": "env:R2_SECRET_ACCESS_KEY"
   }'
   ```

2. Test it. The test writes, reads, lists and deletes a probe object. Every target has a **Test** action in the Studio too.

   ```bash
   npx separe-server backup targets test offsite
   ```

3. Create a snapshot on it:

   ```bash
   npx separe-server backup create --target offsite
   ```

The [backup targets reference](../reference/backup-targets.md) covers each provider.

The target kinds:

- **Local directory**: a disk or mounted NAS on the server (instance admins).
- **S3-compatible**: AWS S3, Cloudflare R2, Backblaze B2, MinIO, Wasabi, Hetzner Object Storage, Google Cloud Storage.
- **SFTP**: a Hetzner Storage Box, a Synology or QNAP NAS, any SSH server. The server's host key is pinned after you confirm it.
- **FTP / FTPS**: TLS by default; plain FTP only with a warning.
- **rclone (advanced)**: any other rclone remote, configured on the server (instance admins). WebDAV (Nextcloud, ownCloud) and SMB (Windows shares, NAS) are [rclone recipes](../reference/backup-targets.md#rclone-recipes).
- **Another Separe instance** (deploys).

SFTP and FTP run rclone, which the Docker image includes. Server backups use the same kinds and the same form ([Server backups](server-backups.md#targets)).

A Hetzner Storage Box over SFTP, with the CLI:

```bash
npx separe-server backup targets add --name storagebox --kind sftp --config '{
  "host": "u12345.your-storagebox.de",
  "port": 23,
  "user": "u12345",
  "password": "…",
  "path": "backups/my-site"
}'

npx separe-server backup targets test storagebox
```

The first test answers `host_key_unconfirmed` with the server's fingerprint. Compare it with the one Hetzner publishes, then pin it. Set `hostKey` to the `details.hostKey` value the test printed (in the Studio: **Trust this key**) and test again. See [Host key verification](../reference/backup-targets.md#host-key-verification).

### Credentials

Credentials are encrypted with AES-256-GCM, using the server's [secret key](install-and-configure.md#the-secret-key). That is `SEPARE_SECRET_KEY`, or the `secret.key` that the server generates in the data directory. Local CLI commands read it too.

- The CLI must use the same key as the server.
- Without any key (a CLI command before the server's first start), Separe refuses to store a credential (`secret_key_missing`). It suggests an environment reference instead.
- Any credential field accepts `env:NAME`, which is read from the server environment when the target is used (instance admins and the CLI only).
- SFTP and FTP passwords and keys reach rclone through the environment of one rclone process: never its command line, never a config file.
- Credentials are never returned by the API. The Studio only shows whether one is stored.

### Encryption at rest

Turn on *Encrypt snapshots* for a target to encrypt every object (manifest, data and asset files) before it leaves the server. It uses `SEPARE_SECRET_KEY`, or a per-target passphrase of at least 16 characters. Keep that key safe: without it, the backups cannot be read. A passphrase is stretched with scrypt and a random salt, so guessing it is slow ([how the key is made](../reference/backup-targets.md)).

## 5. Schedules and retention

An organization can set the schedule, the targets and the retention for all its projects. A project's own schedules and targets then wait ([Organization backups](../guides/organization-backups.md)).

1. Add a schedule:

   ```bash
   npx separe-server backup schedule add --name nightly --cron "0 3 * * *" --target offsite \
     --keep-last 7 --keep-daily 7 --keep-weekly 4 --keep-monthly 6
   ```

2. List schedules, or run one now:

   ```bash
   npx separe-server backup schedule list
   npx separe-server backup schedule run <id>
   ```

The server runs schedules itself. It checks every 30 seconds, so no cron job is needed. When several server processes share one database, one of them runs a due schedule: they take turns with a lease, so a slot gives one snapshot.

A schedule's expression is one of:

- **`@every 30m`**, **`@every 6h`**, **`@every 1d`**: a fixed interval, at least 5 minutes.
- **`@hourly`**, **`@daily`**, **`@weekly`**, **`@monthly`**: in UTC, at minute 0, at 00:00, on Sunday at 00:00, and on the 1st at 00:00.
- **`m h dom mon dow`**: 5-field cron in **UTC**, with `*`, lists (`1,15`), ranges (`1-5`), steps (`*/15`) and names (`mon`, `jan`).

For a nightly backup at 03:00 UTC, write `0 3 * * *`. Day of week `0` and `7` are both Sunday. Automation schedules read cron the same way, but in their own time zone.

### Retention

Retention works like restic's:

- `keepLast` keeps the newest N snapshots.
- `keepHourly`, `keepDaily`, `keepWeekly` and `keepMonthly` keep the newest snapshot of each of the last N hours, days, ISO weeks or months.
- A snapshot is kept when any rule keeps it.
- Retention only touches the snapshots that the schedule created.
- After deleting, Separe prunes asset files that no remaining snapshot on the target references.

Safety snapshots are trimmed separately. The newest 20 are kept. Manual snapshots are never deleted automatically.

To apply a policy by hand to the scheduled snapshots on a target, and remove unreferenced asset files:

```bash
npx separe-server backup prune --target offsite --keep-daily 14
```

`backup delete` and `backup prune` delete. On a terminal they ask first. A cron job or a CI step passes `--yes`, or the command stops with exit code `1` ([Confirmations](../reference/cli.md#confirmations)):

```bash
npx separe-server backup prune --target offsite --keep-daily 14 --yes
```

## 6. Restore

1. Preview the changes, a diff per dataset:

   ```bash
   npx separe-server backup restore <id> --dry-run
   ```

2. Restore what you need:

   ```bash
   # The whole project: datasets and schema
   npx separe-server backup restore <id> --yes

   # One dataset
   npx separe-server backup restore <id> --datasets production --yes

   # Selected documents only
   npx separe-server backup restore <id> --ids post-1,author-2 --yes

   # From another target, with settings and custom roles
   npx separe-server backup restore <id> --target offsite --settings --yes
   ```

In the Studio, open the snapshot's menu or its page › **Restore…**, pick datasets, click **Preview changes**, then **Restore now**. Every restore is recorded in the audit log.

To leave the project as it is, make a new project from the snapshot instead. It can also be a snapshot of a deleted project ([A new project from a snapshot](../guides/organization-backups.md#a-new-project-from-a-snapshot)):

```bash
npx separe-server backup restore <id> --project <project id> --new-project --dry-run
```

What happens:

- Each dataset is replaced **atomically**. Either the whole dataset is restored, or nothing changes.
- A **safety snapshot** of the affected datasets is always taken first. To undo a restore, restore the safety snapshot.
- Missing asset files are downloaded from the target.
- `--ids` restores each document and its draft as the snapshot holds them. A draft the snapshot does not have is deleted and counted under `deleted`.
- The schema is restored for full restores (`--no-schema` skips it), and left alone for `--ids` restores.
- Settings and custom roles are restored with `--settings`, validated like an import. Invalid settings stop the restore. Invalid roles are skipped and listed in `warnings`.
- `mapDatasets` (API) restores into another dataset, for example `{ "production": "restore-check" }`. Use it to inspect old content without touching production.
- Restores do not fire webhooks unless you pass `notify: true`. Deploys do.
- The restored datasets are frozen while the restore runs: other writes get `409 dataset_frozen` ([Freeze a dataset](../guides/datasets.md#freeze-a-dataset)). A frozen dataset refuses the restore.

### Comments in a restore

A restore puts back the comments of the documents it restores, as they were in the snapshot.

- **The restored documents' comments are replaced.** That means the comments of documents that were live before the restore and are restored. Comments written since the snapshot go, and the snapshot's come back, Trash included. The safety snapshot holds the replaced ones, so restoring it undoes this too.
- **Comments of documents in the Trash are never touched.** A restore that brings such a document back keeps its newer comments too.
- **Each comment goes back onto its own document**: the same id, type and creation time. A comment whose document is not in the restore is skipped.
- **`--ids` touches only those documents' comments.** Comments of every other document stay as they are, and `skipped` counts only the selected documents' comments.
- **Every comment is checked** like a new one: its text and mentions, its anchor and agent, and its times (none in the future). A bad one is skipped.
- **Authors.** The server signs the comments file of every snapshot with a key derived from `SEPARE_SECRET_KEY`. A signed file from this project keeps its authors as user ids; a person this server no longer knows shows as **Former member**. Any other file (another server, another project, an edited file) keeps no author: each one becomes **Former member** (the id `~former`), and only mentions of project members that are in the text stay.
- **Deleted forever stays deleted.** A comment an admin deleted forever never comes back; a first comment with replies comes back as its thread's empty placeholder.
- **An unreadable comments file** leaves that dataset's comments as they are, with an entry in `warnings`. The documents are still restored.
- **New comments wait.** The dataset is frozen while the restore runs: comment writes get `409 dataset_frozen`.
- **Nothing is notified.** No emails go out, and notifications are not restored.
- **The module may be off.** The comments are restored anyway, and show once the module is on.
- **Into another dataset** (`mapDatasets`), the comments get new ids where theirs are in use.
- **Attachments and reactions** come back with their comment. A snapshot holds the attachments' metadata in the comments file and their bytes as `blobs/comment-files/<file>`, uploaded once per target like media. A restore fetches the files, checks each against its hash and skips one that does not match. Comments a restore removes take their files with them. Reactions come back only from a signed file of this project (they name people); a copy to another server carries the files, never the reactions, and its uploader is **Former member**. Server backups hold the files with the rest of the media.

The result counts them per dataset. A dry run shows the same counts:

```json
{
  "dataset": "production",
  "upserted": 3,
  "deleted": 0,
  "unchanged": 40,
  "comments": { "restored": 12, "skipped": 0, "removed": 1 }
}
```

### Discussions in a restore

A restore of whole datasets (no `--ids`) brings back the project's discussions the snapshot holds that are gone. It merges; it never replaces.

- **What comes back:** categories, discussions and posts that are no longer there, with their files (checked against their hash) and reactions.
- **Nothing newer changes.** Discussions and posts written since the snapshot stay, and so do edits, pins and locks made since.
- **Deleted for good stays deleted.** A post the retention job deleted never comes back.
- **Selected documents (`--ids`)** leave the discussions alone.
- **`discussions: false`** on `POST …/snapshots/<id>/restore` leaves them alone too.
- **Authors.** The server signs the discussions file of every snapshot. A signed file from this project keeps authors, followers, mentions and reactions. Any other file (another server, another project, an edited file) shows every author as **Former member**, and leaves followers, mentions and reactions out.
- **Every record is checked** like a new post (title, text, mentions, times). A bad one is skipped and counted.
- **Nothing is notified**, and discussions restored while the module is off show once it is on.
- **Copy to another server** sends the discussions file with the snapshot. The other server merges it like a restore, with **Former member** as the author.

The answer counts them:

```json
{ "discussions": { "categories": 0, "discussions": 2, "posts": 9, "skipped": 0, "attachments": 1 } }
```

### Redirects in a restore

Every snapshot holds each dataset's [managed redirects](../guides/urls-and-routing.md#redirect-manager), manual and automatic, in its manifest. A restore of whole datasets (no `--ids`) puts them back as the snapshot holds them.

- **They are replaced, not merged.** Redirects added since the snapshot go, and changed ones get the snapshot's values back. The safety snapshot holds the replaced ones.
- **Undo a promotion:** restoring the promotion's safety snapshot removes the redirects it merged into the target.
- **Selected documents (`--ids`)** leave the redirects alone.
- **`--no-redirects`** (`redirects: false` on `POST …/snapshots/<id>/restore`) leaves them alone too.
- **Into another dataset** (`mapDatasets`), the redirects get new ids where theirs are in use.
- **Older snapshots** without redirects in the manifest leave the redirects alone.

The result counts them per dataset. A dry run shows the same counts:

```json
{ "dataset": "production", "upserted": 0, "deleted": 2, "unchanged": 40, "redirects": { "restored": 1, "removed": 2, "unchanged": 5 } }
```

## 7. Promote a dataset (staging → production)

1. Look at the diff:

   ```bash
   npx separe-server dataset promote --from staging --to production --dry-run
   ```

2. Promote:

   ```bash
   npx separe-server dataset promote --from staging --to production
   ```

In the Studio, use **Settings › Data › Promote › Promote dataset › Preview**. The preview lists the document changes, what happens to the redirects (added, changed, kept, and those with another destination in the target) and the drafts that stay behind. Turn off **Promote redirects** to leave them behind, like `--no-redirects`.

Promote freezes the target, takes a safety snapshot of it, writes atomically, unfreezes it, and fires webhooks so the site revalidates. Writes to the target while it runs get `409 dataset_frozen`; a frozen target refuses the promotion ([Freeze a dataset](../guides/datasets.md#freeze-a-dataset)).

- **`--mode published`** (the default): copy published documents and assets. The target's drafts are left alone.
- **`--mode all`**: mirror the source exactly, drafts included.
- **`--delete-missing`** (off by default): remove published documents of the target that the source does not have. It asks on a terminal; scripts pass `--yes`.
- **`--ids a,b`**: promote only these documents.
- **Redirects** go along: the source's [managed redirects](../guides/urls-and-routing.md#redirect-manager) are merged into the target's. Where both have the same `from`, the source's wins, and the dry run lists it under `redirects.conflicts`. The target's own redirects stay. `--no-redirects` leaves them behind, and so does `--ids`.
- **Undo:** restore the safety snapshot (its id is `safetySnapshot` in the result). It puts back the target's documents and its redirects as they were before the promotion ([Redirects in a restore](#redirects-in-a-restore)).
- **Drafts left behind:** with `--mode published`, the dry run and the result count the source's drafts that are not copied (`draftsLeft`).

## 8. Copy to another server

Copy a project to a project of another Separe server, for example from your laptop or staging server to production.

In the Studio:

1. On the production server, create an API token with the **admin** permission for the project.
2. In the local Studio, open **Settings › Data › Backups › Add target**. Pick **Separe instance** and enter the server's URL, the project id there and the token. Click **Test**.
3. Open **Settings › Data › Promote › Copy to another server**. Pick the target and click **Preview on remote**.
4. Check the preview, then click **Copy to server**.

From the terminal:

1. On the production server, create an API token with the **admin** permission for the project.
2. Locally (or on staging), add a target of kind `separe`, and test it:

   ```bash
   npx separe-server backup targets add --name production --kind separe \
     --config '{ "url": "https://cms.example.com", "projectId": "liveprod", "token": "env:PROD_SEPARE_TOKEN" }'
   npx separe-server backup targets test production
   ```

   `env:PROD_SEPARE_TOKEN` reads the token from that environment variable, which the server must be allowed to read. Add it to `SEPARE_TARGET_ENV_ALLOW` and restart ([configuration](../reference/configuration.md)):

   ```bash
   SEPARE_TARGET_ENV_ALLOW=PROD_SEPARE_TOKEN
   ```

   Or paste the token itself in the Studio's target form, where it is stored encrypted.
3. Preview and send:

   ```bash
   npx separe-server backup send --target production --dry-run
   npx separe-server backup send --target production
   ```

The CLI command is `backup send`. Over HTTP it is `POST /v1/projects/:projectId/copy-to-server` ([HTTP API: Backups and data ops](../reference/http-api/datasets.md#backups-and-data-ops)); agents send it with `call_api` (tool group `ops.copy`).

What a copy does:

1. It takes a snapshot.
2. It uploads it to the remote project's snapshot store, with only the asset files the remote does not have yet.
3. It asks the remote to restore it. The remote takes its own safety snapshot first, keeps its own secrets, and fires webhooks.

**Comments.** A copy replaces the review comments of the documents it copies on the remote server, as it replaces the documents. Comments written there on those documents are removed; the remote's safety snapshot keeps them. Comments of other documents there, and of documents in the Trash there, stay. The remote server did not sign the file, so the copied comments show **Former member** as their author. The details are under [Comments in a restore](#comments-in-a-restore).

The options:

- Schema and settings (languages, sites) are included by default. `--no-schema` and `--no-settings` leave them out.
- `--datasets production` copies one dataset.
- `--snapshot <id>` copies an existing snapshot.

<a id="10-migrations-as-code"></a>

## 9. Migrations as code

1. Write a migration with `defineMigration` from `separe/migrate`:

   ```js
   // migrations/2026-11-split-name.js
   import { defineMigration, at, set, setIfMissing, unset } from 'separe/migrate'

   export default defineMigration({
     title: 'Split author.name into firstName/lastName',
     documentTypes: ['author'],
     filter: 'defined(name) && !defined(lastName)',
     migrate: {
       document(doc) {
         const [first, ...rest] = String(doc.name).split(' ')
         return [
           at('firstName', setIfMissing(first)),
           at('lastName', set(rest.join(' '))),
           at('name', unset()),
         ]
       },
     },
   })
   ```

2. Run it with a dry run, then for real:

   ```bash
   npx separe-server migration run migrations/2026-11-split-name.js --dataset production --dry-run
   npx separe-server migration run migrations/2026-11-split-name.js --dataset production
   ```

   Against a running server:

   ```bash
   npx separe-server migration run migrations/2026-11-split-name.js \
     --url https://cms.example.com --project liveprod --token "$TOKEN"
   ```

The runner:

1. reads the matching documents, drafts included (`documentTypes` and the GROQ-lite `filter`);
2. calls `document(doc, context)`, then the node visitors;
3. turns every changed document into a `patch` mutation guarded by `ifRevisionID`;
4. freezes the dataset, takes a snapshot, then sends the mutations through the normal pipeline (validation, history, webhooks). Up to 1000 mutations run as one atomic transaction. The dataset is writable again when the run ends, also after a failure or Ctrl+C ([Operations freeze what they rewrite](../guides/datasets.md#operations-freeze-what-they-rewrite));
5. prints a summary: scanned, changed, mutations, transactions, the snapshot id and any validation errors.

### Visitors and helpers

- **`document(doc, ctx)`** is called for each document. It returns one of:
  - nothing (no change);
  - `at(path, op)` patches;
  - a whole document with the same `_id`;
  - mutations: `create`, `createIfNotExists`, `createOrReplace`, `delete_` (`del`), `patch(id, ops)`.
- **`object`**, **`array`**, **`string`**, **`number`**, **`boolean`**, **`null`** are called for every node of that kind. They return one of:
  - nothing;
  - an operation: `set`, `unset`, `setIfMissing`, `inc`, `dec`, `insert`, `append`, `prepend` or `replace`;
  - `at()` patches relative to the node;
  - a plain replacement value.
- **`node`** is called for any node without a more specific visitor. It returns the same as above.

What to know:

- Paths are strings (`'body[_key=="k1"].children'`) or arrays (`['body', { _key: 'k1' }, 'children']`).
- Primitive visitors skip keys starting with `_` (`_key`, `_type`, `_ref`), so a string visitor cannot break structure.
- `context.client.fetch(query, params)` reads the dataset.
- A migration that would make a published document invalid is rejected by validation, and nothing in that transaction is applied.

A migration freezes the dataset from its snapshot to its last batch, so other writes get `409 dataset_frozen` meanwhile ([Freeze a dataset](../guides/datasets.md#freeze-a-dataset)). With `--url` it holds the freeze over the HTTP API ([operation freeze](../reference/http-api/datasets.md#operation-freeze)): the token needs `admin`, and the freeze ends when the run ends, fails or is stopped with Ctrl+C.

<a id="11-renaming-a-field"></a>

## 10. Renaming a field

```bash
npx separe-server migration rename-field --type post --from summary --to excerpt --dry-run
npx separe-server migration rename-field --type post --from summary --to excerpt
```

The helper:

1. takes a snapshot;
2. adds `excerpt` to the schema next to `summary`. The old field loses its validation rules for the time being;
3. moves the values in every dataset, drafts too;
4. removes `summary`, and updates `preview.select` and `orderings`.

**Fields inside groups and lists**

`--from` takes a path. `--to` is the new name; the field stays where it is.

```bash
npx separe-server migration rename-field --type post --from seo.metaTitle --to title --dry-run
npx separe-server migration rename-field --type post --from "steps[].heading" --to title
npx separe-server migration rename-field --type page --from "sections[hero].heading" --to title
```

- `seo.metaTitle`: a field of a group (an object field).
- `steps[].heading`: a field of each item of a list.
- `sections[hero].heading`: a list with several item types; the item type is named.

**Reusable groups**

`--type` may be an object type. The values move in every document type that uses the group as a field, as a list item or through [`include`](../reference/schema/types.md#include). The result lists the places under `sites`.

```bash
npx separe-server migration rename-field --type seoFields --from metaTitle --to title --dry-run
```

The profile type (`profile: true`) keeps its values on people's profiles, not in documents. A rename in it, or in a group it uses, moves the values on every profile of the project; the result counts them in `profiles`. Snapshots do not cover profiles.

**What follows the field**

The list preview, sort options, a sibling slug's source, sibling conditions, the featured image, the publishing dates and the page options are updated to the new name. For a reusable group this covers the types that use or include it: their list preview and sort options, and where the group is included, a slug's source and conditions of the type's own fields.

**A name that is in use**

A rename never merges two fields. Dry runs answer the same, and nothing is written.

- `409 conflict`: the list already has a field with the new name, or a document (`details.documents`) or a profile holds different values under both names.
- `422 invalid_schema`: a type that includes the group already has a field with the new name.

Running a rename again after it stopped halfway is fine: the old field without its rules next to its copy is the state an interrupted rename leaves.

`--no-schema` only moves content. The same is available as `renameField(type, from, to)` from `separe/migrate`, and as `POST /v1/projects/:pid/migrate/rename-field`.

## Security

- **Permissions.** Snapshot, restore, promote, deploy, targets and schedules need the **admin** permission. Dataset exports need `content:read` on the dataset. An import needs `content:write` on the dataset, and **admin** to bring the archive's schema or settings.
- **The CLI has two modes.**
  - **Local mode** (`--project`) opens the data directory directly. It works while the server runs, for example with `docker compose exec separe separe-server backup restore …`. The server reloads the datasets the command changed before its next read ([Storage](storage.md#performance-and-sizing)). An edit that started from a version the command replaced meanwhile fails with `409 revision_mismatch`, and nothing is written; make it again.
  - **Remote mode** (`--url <server> --project <id> --token <admin token>`, or `SEPARE_TOKEN`) calls the HTTP API of a running server. Use it for everything except `backup targets` and `backup schedule`, which run only in local mode.
- **Remote stores** (`/v1/projects/:pid/backup/store/*`) only accept keys made of `[A-Za-z0-9._-/]`.
- **rclone remotes** are validated before any command runs. All external commands use argument arrays, never a shell.
- **Network targets** (S3, SFTP, FTP, Separe) of a project or an organization reach public addresses only, unless `SEPARE_ALLOW_PRIVATE_NETWORK=1`. SFTP pins the server's host key.
- **Archives.** Entries with absolute paths or `..` segments are rejected. Header checksums and asset content hashes are verified. Imports are size-limited (`SEPARE_MAX_IMPORT_MB`, default 2048).

## API reference

Every route of this page (exports, imports, snapshots, backup targets and schedules, promotion, Copy to another server, field renames and the object store) is in [HTTP API: Backups and data ops](../reference/http-api/datasets.md#backups-and-data-ops), with its parameters, answers and errors. The sections above show the call each task needs.

### MCP tools

- **`create_snapshot`**, **`list_snapshots`**, **`get_snapshot`**: create and list snapshots, and read one with its sizes, who made it and its activity.
- Restoring, deleting and pruning snapshots, and the backup targets, are Studio only: agents get `403 studio_only` with the Studio screen in `details.url` ([Agent boundaries](../reference/permissions.md#agent-boundaries)). A restore's dry run (`POST …/snapshots/<id>/restore` with `dryRun: true`) runs through `call_api`.
- **`export_dataset`**: a dataset or a selection (`ids`, `query`, `types`, `references`). `archive: true` returns the `.tar.gz` as base64.
- **`import_archive`**: a `.tar.gz` (a Separe or Sanity export) into one dataset (`content:write`; admin for `schema` and `settings`), from a public URL or base64. Run it with `dryRun: true` first; the import itself needs `confirm: true`.

NDJSON imports, snapshot details and backup schedules go through `call_api`. See [MCP tools](../reference/mcp-tools/project-admin.md#opsbackups).

## See also

- [Organization backups](../guides/organization-backups.md): one policy for every project of an organization
- [Backup targets reference](../reference/backup-targets.md): configuration and gotchas per provider
- [Access control](../guides/access-control.md): permissions and the audit log
- [Content modeling](../guides/content-modeling/deploying.md#deploying-the-schema): deploying schema changes
