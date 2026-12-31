---
updated: 2026-12-31
---

# Media library: private files and folders

Keep contracts, drafts and pictures of a launch in the media library without putting them on the internet. A file or a folder is **Public** (the default) or **Private**.

In the Studio: [Upload and organize files](../../manual/upload-files.md).

The other pages of this guide are listed on [Media library](../images-and-media.md).

The `curl` examples use these variables. The token needs `assets:write`, and `content:publish` to make files public:

```bash
export SEPARE=http://localhost:4400   # the server
export PROJECT=<project id>
export TOKEN=<token>
```

**On this page**

- [What private means](#what-private-means)
- [Who opens a private file](#who-opens-a-private-file)
- [In the Studio](#in-the-studio)
- [Private folders](#private-folders)
- [Permissions](#permissions)
- [On a published page](#on-a-published-page)
- [The same file in two datasets](#the-same-file-in-two-datasets)
- [New files are private](#new-files-are-private)
- [Over the API](#over-the-api)
- [For agents](#for-agents)
- [Copies, exports and snapshots](#copies-exports-and-snapshots)
- [What leaves a private file out](#what-leaves-a-private-file-out)

## What private means

- **The address stays, the door closes.** The file keeps its id and its URL. Without rights the URL answers `403 invalid_signature`: the original, every size and format, the preview picture and the earlier versions.
- **Public queries do not find it.** It is not in lists, counts, search or `asset->` of a visitor's query. A field that uses it returns the reference, and the dereferenced file is `null`.
- **It changes at once.** A configured CDN is purged by the file's tag, and once more ten seconds later for answers that were on their way. An import, a restore or a promotion that closes a file purges it too.

> [!WARNING]
> Making a file private does not reach copies that already left the server. A browser, a proxy or a person who downloaded the file while it was public can keep it.

Private files of the library are not the only private files. Files of a private document follow that document ([Files of private documents](other-files-and-privacy.md#private-files)), and the files of a private dataset are private with it ([Private datasets](other-files-and-privacy.md#private-datasets)).

## Who opens a private file

- **Members:** everybody who may read the dataset's content sees private files in the Studio, with the same signed URLs as in a [private dataset](other-files-and-privacy.md#private-datasets).
- **API tokens:** only with an explicit grant. Without it the file does not exist for the token, also when it has `content:read`. The same holds for private folders: the token cannot name one, move something into it or change it.
- **Personal agent tokens:** with **Read private data**.
- **Preview links:** only a link that shares the file itself ([Share files](../preview-links.md#share-files)). Whoever has the link opens the file until the link ends. The preview of a document never shows a private file of the library.

To give a token the grant, tick **Private media files** under **Advanced › Document types**, or name `separe.privateMedia` in its read list:

```json
{ "types": { "read": ["*", "separe.privateMedia"] } }
```

`"read": null` (all private content) and `admin` include it. Never give it to a website's token.

## In the Studio

A lock marks a private file or folder: on tiles and in the list, in the folder tree and the breadcrumb, on the file's page and in the pickers of fields. Point at it to read why the file is private. Public files have no mark.

**Make private** and **Make public** are under **Visibility** on the file's page, and in the **⋯** menu of the selection bar for many files: [Keep a file private](../../manual/upload-files.md#keep-a-file-private). The confirmation says how many files change, how many stay private because of their folder, and which published documents lose a file. **Undo** takes the change back. More than 500 files change in batches, with progress.

- **Upload:** the arrow next to **Upload** has **Upload as private files…**. **Import from URL** has a checkbox.
- **Pickers:** the picker of a private document's fields (links to files included), of an image you change in a proposed change to it, and of the database cover of a private type, says that files without a lock are public. Its **Upload new** stores a private file.
- **Find them:** the **Visibility** filter, and the **Visibility** column of a wide list.

## Private folders

A file is private when it is private itself, or when any folder above it is. There are no public files inside a private folder.

A folder's **⋯** menu has **Make private**, and a new folder has the switch **Private folder**.

- **Uploads:** a file uploaded into a private folder is private from its first moment.
- **Subfolders:** they are private too. Their lock is muted and names the folder that closes them.
- **The file keeps its own state.** Make the folder public again, and only the files that are private themselves stay private.
- **Moving files or folders** in or out says what changes: "3 files become private", with the published documents that use them, or "3 files become public".
- **Deleting a private folder** says the same about the files that move out of it.

To publish one file of a private folder, move it to a public folder.

## Permissions

- **To make a file private** you need `assets:write`.
- **To make a file public** you also need `content:publish`. The effect counts, not the button: moving a file out of a private folder, or deleting that folder, needs it too.
- A token also needs the grant for private files. It cannot open what it cannot see.

## On a published page

Validation warns when a document that reaches the website uses a private file (`asset_private`). Publishing stays possible. A file in a [private field](../access-control/private-content.md) of the document does not count: the website never gets that field.

For a token without the grant the file counts as missing (`asset_missing`), so it cannot put a private file on a page. A page that already uses one stays editable.

When you click **Publish**, the Studio asks:

- **Make public and publish** opens the files first. Files in a private folder stay private until you move them.
- **Publish anyway** publishes the document. Its readers do not get the file.

## The same file in two datasets

Files are stored by their content. When another public dataset of the project holds the same file as a public one, its address stays open. The file's page and the lock say so: "The same file is public in the dataset “staging”". Make it private there too.

An upload that asks for a private file says when the same bytes are already in the library as a public file. The upload does not change that file: make it private yourself.

## New files are private

A project can make every new file private, for example for a handbook or a launch:

1. Open **Settings › Media**. Only admins change it.
2. Under **Uploads**, set **New files are** to **Private**.
3. Click **Save settings**.

Files that are already in the library keep their state. The arrow next to **Upload** then offers **Upload as public files…**, which needs `content:publish`.

Over the API it is `settings.media.newFiles`, `public` (the default) or `private`:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "settings": { "media": { "newFiles": "private" } } }'
```

## Over the API

Upload a private file:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/assets/files/production?filename=contract.pdf&visibility=private" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/pdf' \
  --data-binary @contract.pdf
```

Ask what a change would do, then leave `dryRun` out to do it:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/assets/production/bulk" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "action": "update", "ids": ["image-…"], "visibility": "private", "dryRun": true }'
```

The answer has the numbers in `effect`:

```json
{
  "updated": ["image-…"],
  "effect": {
    "toPrivate": ["image-…"], "toPublic": [], "already": 0,
    "stayPrivate": { "byFolder": 0, "own": 0 },
    "documents": [{ "id": "home", "type": "page", "title": "Home" }], "documentCount": 1,
    "publicCopies": [], "required": null, "allowed": true
  }
}
```

`allowed: false` means the change needs `content:publish`, or the grant for private files.

Make a folder private:

```bash
curl -X PATCH "$SEPARE/p/$PROJECT/v1/assets/production/folders/Contracts" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "visibility": "private" }'
```

Every field: [HTTP API: Visibility of files and folders](../../reference/http-api/assets.md#visibility-of-files-and-folders).

## For agents

Agents work with the same rules, over MCP:

- `upload_asset` and `update_assets` take `visibility`. `update_asset_folder` has the action `visibility`, and `create` takes it too.
- `list_assets { visibility: "private" }` lists private files, for a token with the grant.
- Run `dryRun: true` first and show the user `effect`.

**Making media public waits for a person.** Over MCP every agent asks first, also one whose policy does not mention it. The effect counts here too: a move out of a private folder waits. An admin turns it off per agent with the switch **Ask before it makes media public** of the agent, which adds the entry `!media.public` ([Agent policies](../../reference/mcp-tools/policies.md#agent-policies)).

**The HTTP API does not ask.** The question is part of the agent policy, and policies apply on MCP, for this as for publishing:

- A plain token with `content:publish` and the grant makes a file public over HTTP at once.
- A token with a policy, or one that acts as a custom agent, cannot write over HTTP at all (`403 agent_policy_requires_mcp`).

To make sure that a person decides, leave `content:publish` or the grant out of the token, or give it a policy.

AI features send a private file to a model only when the project allows it: **AI may send files of private datasets** covers both ([Private datasets and AI](other-files-and-privacy.md#private-datasets-and-ai)).

**Sharing a private file by link waits too.** `create_preview_link` with a private file is the same question, and so is an update that extends such a link or turns its downloads on.

## Copies, exports and snapshots

Dataset copies, promotes, exports and imports, snapshots and copies to another server carry the state of files and folders.

- **Nothing opens by accident.** A file that is private here stays private when an older snapshot, an import or a promotion brings it as a public one.
- **A file whose private folder is gone** becomes private itself, for example after a restore from the Trash.
- **Versions** follow the file in use. Restoring an earlier version never opens it. When you replace a public file with one that is private in the library, the old file becomes private too.
- **Deleting a dataset** closes its files: their addresses answer `404`, unless another public dataset holds the same file as a public one. The bytes stay in the storage, because a snapshot can need them.

## What leaves a private file out

- **Webhooks and automations** without private data do not hear about private files. A file that becomes private reaches such a webhook as `asset.deleted`, and one that becomes public as `asset.created` ([Media events](../webhooks.md#media-events)).
- **Live updates** go only to listeners who may read the file.
- **Feeds, sitemaps, structured data and share images** never use one.
- **Plugins** see `visibility: "private"` on the asset and have to ask for the file explicitly ([ctx.assets](../../reference/plugin-api/context.md)).
- **The activity log** records a change without the name of the private file or folder. Entries from before it became private are hidden from readers who may not see it.
- **Images made from it with AI** are private too ([AI images](../../extending/ai-assets.md)).
