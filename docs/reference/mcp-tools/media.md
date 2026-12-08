---
updated: 2026-12-08
---

# MCP: media tools

This page lists the MCP tools of the `media` toolset (the `media` and `media.files` policy groups). For how tools are grouped, toolsets, results, errors and paging, read the [MCP tools reference](../mcp-tools.md).

**On this page**

- [media](#media)
- [media.files](#mediafiles)

## media

| Tool | Permission | Purpose |
|---|---|---|
| `update_assets` | `assets:write` | Change the metadata of one asset or of many: fields, tags, credit, folder. |
| `replace_asset` (confirm) | `assets:write` | The file's next version: a new file, an earlier version, or an edit of the image. |
| `delete_assets` (confirm) | `assets:write` | Delete many assets, with the reference checks. |
| `update_asset_folder` | `assets:write` | Create, rename, move or delete a media folder (`delete` needs confirm). |

- **`update_assets`** `{ ids, set?, addTags?, removeTags?, folder?, dryRun?, dataset? }`: one asset or up to 500 ([Bulk edits](../../guides/images-and-media/library.md#bulk-edits)). Asset metadata is live at once, so it is annotated destructive and counts as `content.publish` in agent policies ("Ask before publishing" holds it; a dry run runs at once).
  - `set`: the fields to change. `null` or `""` clears one.
    - `title`, `altText`, `altTextI18n` (`{ locale: text }`), `description`, `tags` (replaces the list), and for images `hotspot` (`{ x, y, width, height }`) and `crop` (`{ top, bottom, left, right }`) describe one file: they need exactly one id (`400 invalid_asset_field` otherwise).
    - `creditLine`, `license` and `source` (`{ name, url, id, prompt, model }`) apply to every id.
  - `addTags` and `removeTags` change each tag list (case-insensitive; other tags stay). `folder` moves the files (an id, a path or `root`).
  - Returns `{ updated, unchanged, changes: [{ id, fields }], versions?, transactionId, dryRun }`, and `asset` (the summary) for one id. Unchanged assets are not written; a dry run has `transactionId: null`.
- **`delete_assets`** `{ ids, force?, dryRun?, dataset? }`: up to 500 assets go to the Trash. Returns `{ deleted, deletedVersions, blocked: [{ id, referencedBy, versions?, outsideScope?, notWritable? }], dryRun }`.
  - The file in use goes with its earlier versions (`deletedVersions`; the checks below cover them too). An earlier version goes alone, and the chain closes over it.
  - A used asset is `blocked` unless `force`. `force` needs write access to every type that uses it (`notWritable` otherwise).
  - Documents outside your read scope block it even with `force` (`outsideScope`).
  - Private files are not in the library: their ids are `not_found`, with a hint to `delete_other_files`.
- **`replace_asset`** `{ id, source, scope?, dryRun?, dataset? }`: the file's next version ([Replacing a file](../../guides/images-and-media/library.md#replacing-a-file), [Versions](../../guides/images-and-media/library.md#versions)). `id` is the file in use (`not_current_version` otherwise). Ids are content hashes, so it makes a new asset that keeps the metadata, and repoints every reference in one transaction; the old file stays in `versions`.
  - `from` holds exactly one source:
    - `{ url }` or `{ base64, filename? }`: a new file (`base64` up to 20 MB; URL imports use the SSRF guard). `deleteOld: true` removes the old file when nothing uses it. The bytes of one of its earlier versions restore that version (`restored: true`).
    - `{ version }`: an earlier version from `versions` in `get_asset`, current again (`restored: true`). Refusals: `already_current`, `version_deleted`, and `not_found` for an id that is not a version.
    - `{ edit: { rotate?, flipHorizontal?, flipVertical?, crop?, maxWidth?, maxHeight? } }`: the [image editor](../../guides/images-and-media/library.md#editing-an-image), applied in the order rotate, flip, crop, scale. `crop` is `{ left, top, width, height }` in pixels after rotate and flip, or `{ aspectRatio: "16:9" }` centred on the focal point; `maxWidth` and `maxHeight` never enlarge. The focal point and default crop move with the image (`notes`). Refusals: `invalid_edit`, `nothing_to_edit`, `not_an_image`, `image_not_editable` (SVG, animations).
  - `scope`: `all` (the default) rewrites drafts and published documents and counts as `content.publish` for agent policies; `drafts` only drafts. Dry runs run at once.
  - `dryRun` lists the documents that would change, with `allowed` (for an edit also `width`, `height` and `notes`). `allowed` is `false` with `required: "human_review"` when an AI agent would change published documents of a type that needs a person's review (`ai.requireHumanReview`): use `scope: "drafts"`. The save is refused the same way (`409 human_review_required`) before anything is uploaded.
- **Making sizes ahead** (`assets:write`): `call_api` `POST /p/<project>/v1/assets/<dataset>/warm` with `body: { documentId? | assetIds? | all? }` (`dryRun: true` first) makes the sizes websites ask for in the background, behind visitors ([Sizes before the first visitor](../../guides/images-and-media/delivery.md#sizes-before-the-first-visitor)).
  - Exactly one of `documentId` (the images of one document), `assetIds` (up to 1000) or `all: true` (every published document of the dataset). Otherwise `400 invalid_warm_request`.
  - Returns `{ images, sizes, cached, queued, pending, dropped, cacheFull, skipped: [{ id, reason }], skippedCount }`. `dryRun: true` returns `toMake` instead and makes nothing.
  - The server already warms on upload and publish. Use it after an import or a restore, or before a launch.
- **Image optimization** of an image stored before upload optimization existed (`canOptimize` in `get_asset`) is the Studio's **Optimize** button. Agents call its route with `call_api` (`POST …/assets/:dataset/:assetId/optimize`, with `dryRun`).
- **Folders**: virtual and nested (8 levels), one per file, per dataset ([Folders](../../guides/images-and-media/library.md#folders)). Folder arguments take an id (`fld_…`), a path of names (`Brand/Spring 2026`, case-insensitive) or `root`.
  - **`update_asset_folder`** `{ action, folder?, name?, parent?, moveTo?, dryRun?, dataset? }`. Annotated destructive; `action: "delete"` needs `confirm: true` (or `dryRun`).
    - `create`: `name` and `parent` (default the top level) → `{ folder }`. `409 asset_folder_exists` for a sibling of the same name, `422 asset_folder_too_deep` past the limit.
    - `rename`: `folder` and `name`; `move`: `folder` and `parent` (`root` is the top level) → `{ folder, previous, changed }`. Its files and subfolders stay inside. `422 asset_folder_cycle` for a move into itself.
    - `delete`: `folder`, and `moveTo` for a folder with files or folders (`409 asset_folder_not_empty` without it) → `{ deleted, moveTo, movedAssets, movedFolders }`. Files are never deleted.
  - **Moving files**: `update_assets { ids, folder, dryRun? }`, alone or together with other fields in one transaction. Only the `folder` field of each asset changes (with history); ids, URLs and references stay. The earlier versions of a file in use move with it. Files already there are listed in `unchanged`. Webhooks hear one `asset.updated` with `changed: ["folder"]`.

Rewriting asset URLs after the media host changed (`POST …/media/rewrite-urls`) goes through `call_api`.

## media.files

[Other files](../../guides/images-and-media/other-files-and-privacy.md#other-files): every file outside the media library, from every file source (comment attachments, form uploads, files of private documents, plugin sources). Load the toolset `media`. None of these tools is in the core set.

| Tool | Permission | Purpose |
|---|---|---|
| `list_other_files` | `files:manage` | List and filter the files, with where each is used. |
| `delete_other_files` (confirm) | `files:manage` | Delete files, each by its source's rule. |
| `copy_file_to_library` | `files:manage` and `assets:write` | Make a new asset from a file. |
| `clean_up_orphaned_files` (confirm) | `files:manage` | The orphans report and its cleanup, or a new scan. |

- **`list_other_files`** `{ dataset?, source?, kind?, state?, uploader?, person?, from?, to?, minSize?, maxSize?, q?, page?, pageSize?, sort?, order? }`: read-only; 20 files a page by default. Its output is untrusted (file names and submissions come from outsiders).
  - Returns `{ files, page, pageSize, total, pages, sources, facets }`. Each file has `id` (`<source>:<dataset>:<id>`), `source`, `name`, `mimeType`, `kind`, `size`, `createdAt`, `state`, `uploadedBy { kind, id, name }`, `usedIn [{ kind, id, label, documentId, documentType, studioUrl }]`, `url` (signed; add `&dl=1` to download) and `can`.
  - `state`: `live`, `trashed`, `history`, `pending` or `unused`. `usedIn`, `uploadedBy` and the `person` match follow your read access.
  - `person`: a user id or an email address, for a data subject request. It matches their uploads and the form uploads of submissions with that address in an email field.
- **`delete_other_files`** `{ ids, dryRun? }`: at most 200 files. Annotated destructive; needs `confirm: true` (or `dryRun: true`).
  - Returns `{ deleted, skipped: [{ id, index?, code, reason }], bytes }`.
  - A comment attachment leaves its comment, a form upload its submissions. A file of a private document goes only when nothing uses it, and files used by something in a Trash stay.
  - An AI agent's delete always waits for a person (the floor of [Autonomy and approvals](../../guides/custom-agents.md#autonomy-and-approvals)).
- **`copy_file_to_library`** `{ id, visibility?, folder?, altText?, title?, dryRun? }` → `{ asset, deduplicated, visibility }`.
  - `visibility`: `private` (the default for private files) or `library`. Ask the person before making a private file public. For an AI agent, `library` from a private file is on the floor: it always waits for a person (reason `exposes_private`).
- **`clean_up_orphaned_files`** `{ scan?, dryRun?, keys? }`: the private stored files nothing references any more. Annotated destructive; a cleanup needs `confirm: true`.
  - `scan: true` queues a new scan (no confirm). The report is ready within seconds.
  - `dryRun: true` returns the last report, `{ status, finishedAt, report { blobs, bytes, orphans [{ key, group, size, modifiedAt }], orphanCount, orphanBytes, kept, minAgeHours } }`, and, when `status` is `done`, `wouldDelete`: the cleanup it would make.
  - Without `dryRun` it deletes the orphans of the last report, or only `keys` of it. Each is kept when anything uses it again, the Trash names it, or it was written in the last 24 hours. Returns `{ deleted, bytes, kept: [{ key, reason }] }`.
