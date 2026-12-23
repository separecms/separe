---
updated: 2026-12-22
---

# Comments

Discuss a document with your team without changing it. Comment on the whole document, a field, a block or some words. Mention people with `@`, attach files, react, reply, and resolve a thread when it is done. For conversations that belong to no document, use [Discussions](discussions.md).

In the Studio: [Comments and mentions](../manual/comments.md).

Comments are private and never part of the content. Websites, GROQ queries, webhooks and the public API never see them. An export holds them only when you ask for them ([Backups, restores and copies](#backups-restores-and-copies)). Only people and credentials that may read the document read them.

Comments are a part of the [Workspace module](../self-hosting/modules.md#workspace-workspace-on-by-default), off until an instance admin turns them on in **Server admin › Modules & plugins**. While they are on, every document type except forms has comments, and a type can turn them off in its schema. The demo has comments on every type except the site settings.

**On this page**

- [Turn comments off for a type](#turn-comments-off-for-a-type)
- [Comment on a document](#comment-on-a-document)
- [Comment on a field or a block](#comment-on-a-field-or-a-block)
- [Where comments show in the editor](#where-comments-show-in-the-editor)
- [Mention someone](#mention-someone)
- [Formatting](#formatting)
- [Attachments](#attachments)
- [Reactions](#reactions)
- [Reply, resolve and reopen](#reply-resolve-and-reopen)
- [Edit and delete](#edit-and-delete)
- [Notifications](#notifications)
- [Waiting for me](#waiting-for-me)
- [Comment counts in lists](#comment-counts-in-lists)
- [People who leave](#people-who-leave)
- [Who can do what](#who-can-do-what)
- [Agents](#agents)
- [Comments over HTTP](#comments-over-http)
- [Activity](#activity)
- [Retention and deleted documents](#retention-and-deleted-documents)
- [Backups, restores and copies](#backups-restores-and-copies)
- [Limits](#limits)
- [Errors](#errors)

## Turn comments off for a type

While the module is on, every document type has comments, except form types: submissions have internal notes in Submissions. Turn them off for a type nobody discusses, such as site settings or a lookup list.

In the Studio, open **Schema**, pick the type, then **Settings › Comments**, and turn off **People can comment**.

In code, set `options.comments` to `false` on the type:

```ts
defineType({
  name: 'siteSettings',
  type: 'document',
  options: { comments: false },
  fields: [/* … */],
})
```

- `options.comments` is `true` or `false`. Leaving it out means on.
- An agent changes it with `upsert_type`, like any type option.
- Turning comments off hides the comments of that type. They are kept and come back when you turn them on again.
- While the module is off, the option stays in the schema and nothing shows.

See [Type options](../reference/schema/types.md#type-options).

## Comment on a document

1. Open the document.
2. Select **Comments** (the speech bubble) in the editor's header. The number next to it counts the open threads.
3. Type in the box at the bottom of the panel and select **Comment**, or press ⌘↵ (Ctrl+Enter).

The panel sits next to the form on wide screens and over it on narrow ones. It holds every thread of the document, on the whole document or on a part of it. Its tabs are **Open** and **Resolved**. Deleted comments are in the [Trash](#edit-and-delete).

A link to a comment (from the Inbox or an email) opens the document with the panel open at that thread:

```text
/admin/p/<project>/production/content/handbook/handbook-onboarding?comment=cmt_…
```

## Comment on a field or a block

- **A field:** hover a field in the form and select the comment button next to its label. On a phone the button is always there. A field with open threads shows their number.
- **A paragraph:** in a rich text field, place the caret in it and select **Comment on this paragraph** in the toolbar. On a Notion-style page, open the block's menu (the six-dot grip) and select **Comment**.
- **Some words:** select them and select the comment button in the selection toolbar of a Notion-style page or of writing mode. The thread quotes the words. People who may only read the document can comment on a selection too.
- **An object block** (a callout, a table, an image, code, a gallery, an embed, a synced block, a database view, a plugin's block): open its **⋯** menu and select **Comment**. People who may only read the document get a comment button on the block.
- **A page-builder section, or any item of a list:** open its **⋯** menu and select **Comment**.

In the stored anchor, `block` is the `_key` of the block or of the list item, and `field` the field it is in:

```json
{ "field": "sections", "block": "hero-1a2b" }
```

A thread on a field or a block shows what it points at. Select it to jump there: the field scrolls into view, a block flashes.

## Where comments show in the editor

Open threads show where they are, like in Google Docs or Notion:

- **Quoted words** are highlighted (amber, in light and dark mode). Select them to open the thread.
- **A block, an object block or a section** with open threads has a marker with their number (a speech bubble, "2 comments"). Select it, or press Enter on it, to open the thread.
- **A field** shows the number on its comment button.
- **Resolved threads** show nothing in the editor.

Hover or focus a thread in the panel to highlight its words in the editor, and hover the words or a marker to highlight the thread in the panel.

When the text changes:

- **The quoted words were edited:** the thread stays on its block. The block keeps its marker.
- **The words are gone:** the panel marks the thread **Text changed**.
- **The block was deleted:** the panel lists the thread under **Detached**.

The highlights work in Notion-style pages, the form, rich text in any field and the page builder, at any width.

## Mention someone

Type `@` and pick a person, or select **@** under the box.

- The list shows only project members who may read this document. Someone without access to its type, its dataset or a private page is not in it.
- The server checks it again: a mention of anyone else is refused (`422 mention_not_allowed`). A mention never tells someone about a page they cannot open.
- The mentioned person gets a [notification](#notifications).

In the stored text a mention is `<@user id>`. The Studio and the API show the person's current name. Agents may also write `@[Name](user:<id>)`, the mention of page text and notes: it is stored as `<@user id>`.

## Formatting

Comments take a small, safe Markdown subset:

- `**bold**`, `*italic*`, `` `code` `` and code blocks (three backticks)
- links: `[text](https://…)`, only `http`, `https` and `mailto`
- bullet (`- `) and numbered (`1. `) lists, and quotes (`> `)
- document links: type `[[` and pick a document. It is stored as `[Title](doc:<type>/<id>)` and shows the document's current title to people who may open it.
- mentions: `<@user id>`, picked with `@`

The box has buttons for them, and shortcuts: ⌘B (Ctrl+B) bold, ⌘I italic, ⌘E code, ⌘K a link. **Preview** shows the comment as it will look.

- No HTML is ever rendered, and images in the text are never loaded: only their words show.
- Links open in a new tab, with `rel="noopener noreferrer"`.
- A line break stays a line break. Headings and tables show as plain text.
- The text is stored as written.
- Emails and the Inbox show plain text, without the marks.

## Attachments

Attach screenshots and files to a comment, a reply or an edit:

- **The paperclip** opens the file picker. On a phone it offers the camera too.
- **Drop** files on the box.
- **Paste** a screenshot (⌘V or Ctrl+V). Pasting text stays text.

Each file uploads at once, with its progress. Remove it with its **×** before you send. Editing a comment keeps, adds and removes files.

Limits:

- At most **10 files** per comment and **25 MB** per file. Uploads count towards the organization's storage quota ([Limits](#limits)).
- At most 30 uploads waiting to be sent, and 60 uploads in 10 minutes, per person and project.
- Allowed: images (JPEG, PNG, GIF, WebP, AVIF; SVG only as a file), PDF, office documents (Word, Excel, PowerPoint, OpenDocument, RTF), text, CSV, Markdown and ZIP.
- Refused: executables, HTML, XML, scripts, audio and video (`415 comment_attachment_type`). The type is read from the file's bytes, not its name, and a text file named like a script is refused.

In the thread:

- **Images** show as thumbnails. Select one for the lightbox: the arrow keys move between images, Escape closes.
- **PDFs** open in the browser's PDF viewer.
- **Other files** are a card with the name, the size and **Download**. SVG files only download.

How attachments are kept:

- They are private files of the comment, stored like media (on disk or S3), never media library assets. The library, pickers, search, usage counts, GROQ, exports, `llms.txt`, sitemaps and the delivery API never see them.
- Only people and credentials that may read the comment can open them: the document's read access, its dataset and type scope, and the comment Trash rules. The links in API answers are signed for the caller and expire within an hour. A file is never public and never cached by a CDN.
- Images lose their metadata (such as GPS) on upload. SVG files are cleaned of scripts.
- A file goes with its comment: hidden while the comment is in the Trash, back with a restore, deleted with **Delete forever**, the retention job, or the document's deletion.
- An upload that is never sent is deleted after a day.

Agents attach files too: `add_comment` and `edit_comment` take `attachments` ([Agents](#agents)).

## Reactions

React to any comment or reply with an emoji: select the smiley under it.

- The picker has a search box, categories, your recently used emoji and a skin tone. Use the arrow keys to move and Enter to pick.
- Reactions show as chips with a count. Yours is highlighted; select it to take it back. Hover a chip to see who reacted (names, never emails).
- Each person reacts with each emoji once. A comment takes at most 20 different emoji, and a person adds at most 120 reactions in 10 minutes per project.
- Reactions notify nobody: no email and nothing in the Inbox.
- Reactions belong to people. Project tokens cannot react; agents acting for a person can (`react_to_comment`).
- They go with their comment (the Trash, a restore, Delete forever) and with the person's account.

## Reply, resolve and reopen

- **Reply** under a thread. Everyone who wrote in the thread is notified.
- **Resolve** a thread when it is done. It moves to the **Resolved** tab.
- **Reopen** brings it back. A reply to a resolved thread reopens it too.

Anyone who may comment on the document may resolve and reopen.

## Edit and delete

Open the menu (**⋯**) of a comment.

- **Edit**: only your own comments. Nobody edits someone else's comment, admins included. New mentions in an edit are notified.
- **Move to Trash**: your own comments. Project admins may move anyone's comment to the Trash. **Undo** in the message brings it back.
- **Trash › Comments** (the project's one [Trash](drafts-and-publishing/trash.md)) lists your trashed comments (an admin's: everyone's), with the document each is on and when it leaves the Trash. **Restore** puts one back into its thread.
- Project admins delete a trashed comment for good: the bin button on its row in **Trash › Comments**, then confirm. Agents cannot (`403 studio_only`). Over HTTP, in a Studio session:

  ```http
  POST /p/:projectId/v1/trash/:dataset/purge
  Content-Type: application/json

  { "kind": "comments", "id": "cmt_…" }
  ```

A trashed comment disappears from the threads, the counts and notifications at once. When the first comment of a thread is trashed and others replied, the thread stays with a "This comment is in the Trash" note.

When an admin deletes such a first comment forever, its text is gone at once and it leaves the Trash. The thread keeps the note in its place while the replies remain. It cannot be restored.

**Delete forever also holds against restores.** The project keeps a list of the comments deleted forever, and a later restore of an older snapshot, or a copy from another server, never brings their text back. Use it to remove personal data. A server backup restored as a whole is the exception: it puts back the whole database as it was.

## Notifications

> **Page mentions always notify; comment notifications need comments on.** The [Inbox](inbox.md) is always there. [Mentions in the text of a page](notion-style-pages/connected-pages.md#mentions-of-people) notify whether or not comments are on. Mentions and replies in comments need them: while they are off (the default), the Inbox lists page mentions only.

Your notifications in the project are in the Inbox's **Updates**. Its **Needs you** lists what waits for you: the threads that wait for your answer ([Waiting for me](#waiting-for-me)), the tasks you may decide, and the page mentions you have not opened. Its length is the number on the bell in the project bar ([The count](inbox.md#the-count)). A mention in a comment counts once: as its thread, which waits for your answer until you reply or resolve it.

- **Mentions**: someone mentioned you in a comment.
- **Replies**: someone replied in a thread you wrote in.
- **Page mentions**: someone mentioned you in the text of a page ([Mentions of people](notion-style-pages/connected-pages.md#mentions-of-people)). Select it to open the page at that block. The notification shows the block's text as it is now, with people named as members see them (never an email).

The Inbox shows the comment's text without formatting. Select one to open the document at that comment. It is then marked read; **Mark all read** clears them all. You never get a notification for your own comment, and a notification disappears when you can no longer read the document.

**Emails.** A mention or a reply also sends an email, at most one per person and thread in 15 minutes. Later ones stay in the Inbox.

- The subject names who wrote and the project. The body names the document. The email never holds the comment's text or its files.
- One person sends another at most 5 emails in 15 minutes, new threads and page mentions included. The rest stay in the Inbox.
- Turn them off in **Account › Notifications**: **Comment mentions**, **Comment replies** and **Page mentions** each have a switch (kinds `comments.mention`, `comments.reply` and `content.mention`). This works while the module is off too. Agents change them with `call_api`:

  ```http
  PATCH /v1/auth/notifications
  ```

- The unsubscribe link at the bottom of a comment email turns that kind off in one click.
- **Send: In the daily digest** collects them into one email a day instead ([Daily digest](../reference/emails.md#daily-digest)). Every comment is listed there.
- They go through the project's email settings and show in its email log (source `notification`). See [Email](../self-hosting/email.md).

## Waiting for me

The open threads where someone waits for your answer. A thread waits for you when:

- **You are mentioned** in a comment by someone else, and you have written nothing in the thread since that comment, or
- **You started the thread**, and the newest comment in it is someone else's.

Resolved threads, comments in the Trash and documents you may not read never count. Replying, or resolving the thread, takes it off the list.

Where to find it:

- **The Inbox:** the **Needs you** tab, with the tasks that wait for your decision; the bell counts them. Each thread names who waits and how long, and opens the thread.
- **Agents:** `list_comments` with `awaiting: "me"`, for the agent's person (or for a project token, its own threads). It groups the threads by document:

  ```json
  { "name": "list_comments", "arguments": { "awaiting": "me" } }
  ```

- **HTTP:**

  ```http
  GET /p/:projectId/v1/comments/:dataset?awaiting=me
  ```

The answer has `threads`, oldest waiting first, each with `waiting: { reason, author, excerpt, at, ageSeconds }`. It also has `documents`, each with its title, type, Studio URL and number of threads.

## Comment counts in lists

The views of a type with comments show the open threads of each document: on list rows, table rows, gallery cards, board cards, calendar entries and timeline rows, in the desk and in the full-width database.

- Resolved threads and comments in the Trash do not count.
- Nothing shows while the module is off, or for documents you may not read.

## People who leave

**A deleted account.** When an instance admin deletes a person's account, their comments stay.

- They show **Former member** as the author, with a plain avatar and no email.
- Mentions of the person show as **@Former member**. So does "Resolved by" and who moved a comment to the Trash.
- They are not in the **@** list, cannot be mentioned (`422 mention_not_allowed`), and are never notified or emailed. Their notifications, their reactions and their uploads that were never sent are deleted with the account. Files on their comments stay with the comments.
- An admin can move such a comment to the Trash and delete it forever, like any other.

**A member removed from the project.** The account still exists, so their comments keep their name. They are no longer in the **@** list and get no notifications for this project.

Over HTTP and MCP, a former member carries `former: true` on the author and in `mentions`. A comment restored from a snapshot this server did not sign has the author id `~former`, which matches no person.

## Who can do what

Who reads and writes comments:

- **People** who may read the document: any role with `content:read`, viewers included.
- **Agents that act for a person** (MCP OAuth, a personal agent token): as that person.
- **Project tokens with `content:write`**: as the token.

Who never does:

- **A website's read token and a forms token**: `403 comments_forbidden`.
- **Anonymous callers**: `401`.

The rules:

- Each person writes at most 30 comments in 10 minutes per project.
- Every caller also needs read access to the document: the dataset, the type scope of their role or token, private types and private documents. Anyone else gets `404`, as if the document did not exist.
- Only the author edits a comment. The author or a project admin moves it to the Trash and restores it.
- "See as another user" shows the comments that person would see, but cannot write them.

See [Permissions: comments](../reference/permissions.md#comments).

## Agents

Agents review by commenting instead of rewriting. The MCP tools are offered while the module is on:

- `list_comments`: the threads of a document, or of every document you may read in the dataset (the review queue), with files and reactions. `people: true` lists who you may mention. `awaiting: "me"` lists the threads [waiting for you](#waiting-for-me).
- `add_comment`: a new thread, with an `anchor` on a field or a block, or a reply with `threadId`. `attachments` adds files.
- `edit_comment`, `resolve_comment`, `delete_comment`.
- `list_deleted_documents` and `restore_deleted_document` with `kind: "comments"`: the comments in the Trash.
- `react_to_comment`: add or remove an emoji reaction (agents acting for a person).
- `list_inbox { tab: "updates" }` (core): your person's mentions and replies, and mentions in the text of pages (`kind: "content.mention"`); `update_inbox { ids, read: true }` marks them read ([Inbox › Agents](inbox.md#agents)).

For example, an agent reviews a handbook page:

```json
{
  "name": "add_comment",
  "arguments": {
    "documentId": "handbook-onboarding",
    "body": "The VPN step is missing between day one and day two.",
    "anchor": { "field": "body", "block": "k3j9x2", "text": "Day two" }
  }
}
```

Attach files by asset or by URL:

```json
{
  "name": "add_comment",
  "arguments": {
    "documentId": "handbook-onboarding",
    "body": "The header is cut off on phones, see the screenshot.",
    "attachments": [
      { "assetId": "image-3c4f…-1200x800-png" },
      { "url": "https://example.com/report.pdf" }
    ]
  }
}
```

- An asset must be one you may read. It is copied, so the comment does not change when the asset does.
- A URL is fetched once through the server's SSRF-safe fetcher, with the same limits. It counts as sending data out: in an AI agent's run after it read untrusted input, the call waits for a person.

`get_schema` marks the types that turned comments off as `[no comments]`. See [MCP tools: comments](../reference/mcp-tools/collaboration.md#comments).

## Comments over HTTP

Read the open threads of a document, then start a thread that mentions a person:

```bash
curl "$SEPARE/p/$PROJECT/v1/comments/production?documentId=handbook-onboarding" \
  -H "Authorization: Bearer $TOKEN"

curl -X POST "$SEPARE/p/$PROJECT/v1/comments/production" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "documentId": "handbook-onboarding", "body": "Please check this, <@usr_…>" }'
```

Attach a file in two steps. Upload it, then send its id:

```bash
curl -X POST \
  "$SEPARE/p/$PROJECT/v1/comments/production/attachments?documentId=handbook-onboarding&filename=screen.png" \
  -H "Authorization: Bearer $TOKEN" --data-binary @screen.png

curl -X POST "$SEPARE/p/$PROJECT/v1/comments/production" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "documentId": "handbook-onboarding",
    "body": "See the screenshot",
    "attachments": ["catt_…"]
  }'
```

Every route is in the [HTTP API reference](../reference/http-api/collaboration.md#comments).

## Activity

The [activity log](activity.md) records `comment.created`, `comment.edited`, `comment.resolved`, `comment.reopened`, `comment.trashed`, `comment.restored` and `comment.purged`, with the document as the target. It never records the text.

Comments send no webhook: they never leave the server.

## Retention and deleted documents

- Live comments stay until someone moves them to the Trash.
- The Trash keeps comments as long as revision history keeps old versions (**Settings › Data retention**, `settings.history.days`). Then the daily retention job deletes them, also while the module is off. A first comment stays as a placeholder while its thread has replies.
- Attachments and reactions go with their comment in all of this. Uploads never sent with a comment are deleted after a day.
- While a document is in the Trash, its comments are hidden. Restoring the document brings them back. When the document is deleted for good (from the Trash, a private document, an import that leaves it out), its comments are deleted with it.
- Comments belong to the document they were written on. A new document that reuses an old id starts without comments.

## Backups, restores and copies

Comments live in the server's database, not in the dataset.

- **They travel with:** project snapshots (with the comments of documents in the Trash), their restores, Copy to another server, and server backups. A snapshot holds their attachments and reactions too.
- **On request, in exports:** a dataset export with comments holds them with their attachments and reactions. Ask with `--with-comments`, `comments=1`, `export_dataset { comments: true }`, or **Comments** in the Studio's export. It is off by default and only for people and credentials that may read comments. An import puts them back with the restore rules below ([Export with comments](../self-hosting/backups-and-migration.md#export-with-comments)).
- **They never travel with:** CSV, a snapshot downloaded as an export, a promoted dataset, or anything a website reads.

What a restore does with them:

- It replaces the comments of the documents it restores with those of the snapshot. Comments written since then on those documents are removed. The safety snapshot it takes first keeps them.
- Each comment goes back onto its own document: the same id, type and creation time. Comments of documents that are not restored, and of documents in the Trash, are left alone.
- Authors stay user ids only in a snapshot this server made for this project (it signs the comments file). From anywhere else, every author shows as **Former member**.
- Comments deleted forever never come back, and neither do their files.
- Each comment comes back with its files (checked against their hash) and its reactions. A restore that removes newer comments removes their files too. Reactions come back only from a snapshot this server signed. A copy to another server carries the files, not the reactions.
- Nothing is notified, and comments restored while the module is off show once it is on.
- The dataset is frozen while the restore runs, so new comments wait (`409 dataset_frozen`).

**Copy to another server replaces review comments on the other server.** For every document it copies, the comments there are replaced by the ones it sends. Comments written there on those documents are removed. The other server's safety snapshot, taken before the copy, keeps them. Comments of documents the copy does not send, or that are in the Trash there, stay. The copied comments show **Former member** as their author.

See [Backups and migration: comments in a restore](../self-hosting/backups-and-migration.md#comments-in-a-restore).

## Limits

Comments, discussion posts and the discussions below notes share fixed limits. Nothing in the settings changes them.

- **Files:** at most 25 MB each and 10 per comment or post, of the kinds listed under [Attachments](#attachments). A comment that holds more files keeps them and can still be edited, as long as the edit adds no file.
- **Storage:** uploads count towards the organization's storage quota.
- **Size:** a comment has at most 10,000 characters and 20 mentions. A document has at most 2,000 comments, trashed ones included.
- **Rate:** per person and project, 30 comments, 60 uploads and 120 reactions in 10 minutes.
- **Reactions:** always on.
- **Emails:** each person chooses in **Account › Notifications** whether a kind comes at once (the default) or in the daily digest.
- **Data retention:** the Trash keeps comments as long as each project's revision history (**Settings › Data retention** in the project).

## Errors

- **`422 comments_not_enabled`**: the type has no comments: a form type, or `options.comments: false` in the schema.
- **`403 comments_forbidden`**: a token without `content:write`, such as a website's read token.
- **`422 mention_not_allowed`**: you mentioned someone who may not read the document.
- **`403 comment_not_yours`**: you tried to edit someone else's comment, or to trash it without being an admin.
- **`404 comment_not_found`**: the comment is gone, its document is in the Trash, or you may not read it.
- **`413 comment_attachment_too_large`**: a file over 25 MB.
- **`415 comment_attachment_type`**: a kind of file comments do not take.
- **`422 comment_attachment_limit`**: more than 10 files on a comment.
- **`404 comment_attachment_not_found`**: an upload that is not yours, or no longer there.
- **`429 comment_attachments_pending`**: 30 uploads waiting to be sent. Send or remove them.
- **`422 invalid_reaction`**, **`422 too_many_reactions`**: a reaction that is not one emoji, or a 21st different emoji.
- **`422 comment_too_long`**, **`422 too_many_mentions`**: a comment over 10,000 characters, or with more than 20 mentions.
- **`409 too_many_comments`**: the document already has 2,000 comments, trashed ones included.
- **`409 comment_trashed`**: an edit or a reaction on a comment in the Trash. Restore it first.
- **`403 comments_people_only`**: a project token asked for reactions or notifications. They belong to a person.
- **`403 comments_see_as`**: a write while you see the Studio as another user.
- **`429 comment_rate_limited`**: more than 30 comments, 60 uploads or 120 reactions in 10 minutes per person and project. `details.retryAfterSeconds` says how long to wait.

Every code is in the [HTTP API reference](../reference/http-api/error-codes/collaboration.md#comment-error-codes).
