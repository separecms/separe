---
updated: 2026-12-22
---

# Trash

Deleted documents and media files go to the **Trash** of their dataset. Restoring brings them back with the same id, so references to them and their URLs work again. The same screen holds the team's deleted [comments, notes and discussions](#comments-notes-and-discussions).

In the Studio: [Create and edit content](../../manual/create-and-edit.md).

Drafts, publishing and history are on [Drafts and publishing](../drafts-and-publishing.md).

**On this page**

- [Restore a deleted document](#restore-a-deleted-document)
- [The item page](#the-item-page)
- [When a restore conflicts](#when-a-restore-conflicts)
- [Restore a page with its child pages](#restore-a-page-with-its-child-pages)
- [Delete permanently](#delete-permanently)
- [How long items are kept](#how-long-items-are-kept)
- [What goes to the Trash](#what-goes-to-the-trash)
- [Comments, notes and discussions](#comments-notes-and-discussions)
- [Trash permissions](#trash-permissions)

## Restore a deleted document

In the Studio:

1. Open **Trash** in the sidebar.
2. Find the document. Search by title or id, or use **Filter** for the type, who deleted it and when. **Display** sorts by when it was deleted, the title or the type, groups the rows by type or by who deleted them, and picks the columns. The list header is the same as on every list ([Lists and views](../studio/lists-and-views.md#the-list-header)), with **Copy link to this view**.
3. Select it. It opens on [its own page](#the-item-page) with its last version, read-only.
4. Choose **Restore**.

You can also choose **Restore** in the list row without opening the item.

Restore brings the document back as it was:

- A published document is published again. Its unpublished changes come back as a draft.
- A document that was never published comes back as a draft.
- If you may not publish, it comes back as a draft.

Choose **Restore as draft** to bring back only a draft. Select several items (`X` selects the focused row) to restore them together: the bulk bar takes the place of the list header, with **Restore** and, for admins, **Delete permanently**.

When a document that had both versions comes back as a draft only (you chose **Restore as draft**, or you may not publish):

- The published version is not restored, and the Trash entry is gone.
- It stays in the document's [history](../drafts-and-publishing.md#history-and-restore). The Studio says so, and the API answers a `published_version_not_restored` warning with the revision.
- To make it live again, open **History**, choose that revision, **Restore this version** and publish. This replaces the draft. The draft's changes stay in History.

Deleting a document in the editor shows **Moved to Trash** with **Undo**. Undo restores it at once.

### Over the API

1. List the Trash of the dataset, newest first. `q` searches titles and ids:

   ```bash
   curl "$SEPARE/p/$PROJECT/v1/trash/production?q=hello" \
     -H "Authorization: Bearer $TOKEN"
   ```

   The answer:

   ```json
   { "keptDays": 90, "total": 1, "page": 1, "pageSize": 50, "pages": 1,
     "items": [{ "id": "hello-world", "type": "post", "title": "Hello, world", "kind": "document",
       "deletedAt": "2026-11-14T09:12:03.000Z", "expiresAt": "2027-02-12T09:12:03.000Z",
       "deletedBy": { "id": "usr_…", "label": "Ada" }, "via": null,
       "published": true, "draft": false, "restoreAs": "published" }],
     "facets": { "types": [{ "type": "post", "count": 1 }], "deletedBy": [{ "id": "usr_…", "label": "Ada", "count": 1 }] } }
   ```

2. Check what the restore would do. Nothing is changed:

   ```bash
   curl -X POST "$SEPARE/p/$PROJECT/v1/trash/production/restore" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "id": "hello-world", "dryRun": true }'
   ```

3. Restore it:

   ```bash
   curl -X POST "$SEPARE/p/$PROJECT/v1/trash/production/restore" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "id": "hello-world" }'
   ```

   The answer:

   ```json
   { "id": "hello-world", "ok": true, "restoredAs": "published", "transactionId": "…", "dryRun": false }
   ```

A document that was in open releases when it was deleted goes back into the ones that are still open ([Deleted documents](../releases.md#deleted-documents)). Cancelled schedules do not come back.

Options and related requests:

- Send `"as": "draft"` to restore only a draft.
- Send `ids` (at most 100) instead of `id` for a bulk restore. The answer has one result per id, and one failure does not stop the others.
- Get one item with its last versions:

  ```http
  GET /p/:projectId/v1/trash/:dataset/:id
  ```

- Get a deleted media file's preview image. Its own URL does not work while it is in the Trash:

  ```http
  GET /p/:projectId/v1/trash/:dataset/:id/preview
  ```

Agents use the MCP tools `list_deleted_documents` and `restore_deleted_document`.

## The item page

Each item in the Trash has its own page at `/trash/<id>`. You can share the link. **← Trash** returns to the list with your search and filters.

The header shows:

- **The title**, with the type's icon and name, and the **ID**.
- **Deleted by**: the person, or the agent, automation, plugin or API token that deleted it.
- **Deleted** and **Kept until**: when it was deleted, and when it leaves the Trash.
- **Before it was deleted**: published, published with unpublished changes, or a draft only. It also says what Restore does.

The actions, of which you see those your role allows:

- **Restore**: as it was. Published again if it was published.
- **Restore as draft**: for a published document.
- **Copy JSON**: the version you are looking at.
- **Delete permanently**: for project admins. It asks for confirmation first.

On a phone **Restore** takes the row, and the other actions are in the **More actions** menu next to it.

The body shows the deleted document the way the editor lays it out, read-only:

- References show the title of the document they point to, with a link. A reference to a deleted document shows **Missing document**.
- Empty fields are left out. A line at the end names them.
- **Other data** holds values the type does not define, and hidden fields.
- A document that had unpublished changes has **Draft** and **Published** tabs.
- A deleted media file shows its file facts, and a preview when it is an image, or a PDF or video with a stored thumbnail.

## When a restore conflicts

A published restore is checked like a publish. If another document took its slug or URL in the meantime, the restore fails with `409 restore_conflict`. The message names the field.

1. Restore it as a draft: **Restore as draft** in the Studio, or `"as": "draft"`.
2. Change the slug in the editor.
3. Publish.

## Restore a page with its child pages

Deleting a page of a [page tree](../content-modeling.md#page-trees) with **children moved up one level** moves its child pages under its parent. Restoring the page moves them back under it, in their old order, in the same transaction.

- A child page goes back only if it still sits where the deletion put it.
- A child page moved somewhere else since stays where it is.
- A child page deleted since stays deleted.

In the Studio, the [item page](#the-item-page) lists the child pages and what Restore does with each one. After a restore, the message says how many moved back.

Over the API, the item lists them in `children` with a `state` (`back`, `moved` or `missing`), and the restore answer names the ones it moved (`children.movedBack`) and skipped ([HTTP API: Trash](../../reference/http-api/documents.md#trash)).

A published restore moves every version of the child pages. A restore as a draft moves only their drafts, so the published tree never points at a page that is not published. Publish the page and then the child pages to make the move live.

## Delete permanently

Project admins can delete an item for good. It cannot be undone.

In the Studio, choose **Delete permanently** on the item's page or in its row menu, and confirm. Select several items to delete them together.

Over the API, in a Studio session:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/trash/production/purge" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d '{ "id": "hello-world" }'
```

Deleting permanently is Studio only: agents and API tokens get `403 studio_only` ([Agent boundaries](../../reference/permissions.md#agent-boundaries)).

What a permanent delete does:

- It deletes the item and the document's whole revision history.
- Transactions that held its content are redacted.
- A media file that no other dataset uses is deleted too.
- The activity log records it as `document.purged` or `asset.purged`.

## How long items are kept

Items stay in the Trash as long as revision history: `settings.history.days`, 90 days by default. Change it under **Settings › Data retention** (the Revision history row; the Trash follows it).

- The daily [retention job](../drafts-and-publishing.md#revision-retention) empties older items.
- Each item shows when it leaves the Trash (`expiresAt`).
- With `settings.history.retention: false`, items stay until someone deletes them permanently (`expiresAt: null`).

## What goes to the Trash

- A document goes in when a write leaves neither its draft nor its published version. That is the `delete` action, a `delete` mutation, or discarding a draft that was never published.
- Unpublishing does not delete anything. The content stays as a draft.
- A deleted image or file goes in too. Its URL stops working while it is in the Trash, and works again after a restore. See [Images and media](../images-and-media.md).
- Documents of private types (form submissions) and private files never go to the Trash. Deleting them erases them.
- Creating a document with the same id again takes its item out of the Trash.

## Comments, notes and discussions

The Trash has a tab for each collaboration module that is on: **Comments**, **Notes** and **Discussions**, next to **Documents and media**. Each tab lists what you may restore:

- **Comments:** your own trashed comments; a project admin sees everyone's. Each row names the document the comment is on.
- **Notes:** the notes you deleted; a project admin also sees deleted shared notes. Someone else's personal note never shows, not even to an admin.
- **Discussions:** discussions and replies you moved to the Trash; a project admin sees everyone's. Discussions belong to the project, so the Trash of every dataset shows them.

Each tab has the [list header](../studio/lists-and-views.md#the-list-header): search by text or title, **Display** (the order by when it was deleted, **Group by** kind or who deleted it, and the columns), the count and **Copy link to this view**.

**Restore** puts an item back where it was: a comment into its thread, a note with its links, a discussion with its replies, a reply into its discussion.

**Delete forever** (the bin button on a row, after a confirmation) deletes an item at once. It cannot be restored, not even from a backup or snapshot:

- **Comments:** project admins ([Delete forever](../comments.md#edit-and-delete)).
- **Notes:** whoever may restore the note. That is its author, or a project admin for a shared note. The note goes with its earlier versions and the files only it used.
- **Discussions:** whoever may restore it. That is its author, or a project admin. A discussion goes with every reply and their files.

Everything else leaves the Trash when it empties.

A link to a tab:

```text
/admin/p/<project>/production/trash?kind=notes
```

Over HTTP the Trash routes take `kind` (`comments`, `notes` or `discussions`). Replace `$NOTE` with the id from the list:

```bash
# List
curl "$SEPARE/p/$PROJECT/v1/trash/production?kind=notes" \
  -H "Authorization: Bearer $TOKEN"

# Restore
curl -X POST "$SEPARE/p/$PROJECT/v1/trash/production/restore" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{ \"kind\": \"notes\", \"id\": \"$NOTE\" }"

# Delete forever (in a Studio session)
curl -X POST "$SEPARE/p/$PROJECT/v1/trash/production/purge" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d "{ \"kind\": \"notes\", \"id\": \"$NOTE\" }"
```

Agents pass the same `kind` to `list_deleted_documents` and `restore_deleted_document`. Deleting forever is Studio only.

Each kind needs its module, and follows its own rules: discussions need `discussions:read`, comments and notes `content:read`.

## Trash permissions

- **See the Trash:** `content:read`, for the types you may read.
- **Restore as a draft:** `content:write`, with the type in your write scope. Media files need `assets:write`.
- **Restore as published:** `content:publish`.
- **Delete permanently:** `admin`.

Routes, fields and error codes: [HTTP API: Trash](../../reference/http-api/documents.md#trash).
