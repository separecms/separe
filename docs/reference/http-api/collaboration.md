---
updated: 2026-12-23
---

# HTTP API: comments, discussions, notes and the Inbox

Comment threads, project discussions, notes and mentions.
Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../http-api.md) page.

**On this page**

- [Comments](#comments)
- [Discussions](#discussions)
- [Notes](#notes)
- [Mentions](#mentions)
- [Inbox](#inbox)

## Comments

Private comment threads on documents of every type except forms, unless the type has `options.comments: false`. Comments carry formatting, attachments and reactions. Guide: [Comments](../../guides/comments.md).

- The routes belong to `workspace.comments`, a part of the [workspace module](../../self-hosting/modules.md#workspace-workspace-on-by-default): while it is off they answer `404 module_disabled`.
- A person's notifications are the [Inbox](#inbox)'s Updates, which are core. While the module is off they hold [page mentions](#mentions) and no comment notices.
- Comments are never part of the content: GROQ, history, webhooks and the public delivery API never see them. An export holds them only on request (`comments=1`, [Dataset export](../../self-hosting/backups-and-migration.md#export-with-comments)).

Who may call them:

- **A person:** a Studio session, or an agent credential that acts for a person (a personal agent token, an OAuth grant). Needs `content:read` in the dataset.
- **A project token without a person:** needs `content:write` too. A website's read token gets `403 comments_forbidden`.
- **Every caller** also needs read access to the document (type scopes, private types and documents). Anyone else gets `404`, as if it did not exist. Anonymous callers get `401`.

The answers carry `Cache-Control: private, no-store`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/comments/:dataset` | comment access | Threads → `{ threads, page, pageSize, total, pages, sort, order }`. |
| GET | `/p/:projectId/v1/comments/:dataset/counts` | comment access | `?ids=a,b` → `{ counts }`. |
| POST | `/p/:projectId/v1/comments/:dataset/counts` | comment access | `{ ids }` → `{ counts }`: the same, for long id lists. |
| GET | `/p/:projectId/v1/comments/:dataset/people` | comment access | `?documentId=` → `{ people }`: who may be mentioned. |
| GET | `/p/:projectId/v1/comments/:dataset/:id` | comment access | `{ thread }`: the thread of a comment. |
| POST | `/p/:projectId/v1/comments/:dataset` | comment access | A thread or a reply → `201 { comment, thread }`. |
| PATCH | `/p/:projectId/v1/comments/:dataset/:id` | the author | `{ body?, attachments? }`: edit → `{ comment }`. |
| POST | `/p/:projectId/v1/comments/:dataset/:id/resolve` | comment access | `{ resolved? }`: resolve, or reopen with `false` → `{ thread }`. |
| DELETE | `/p/:projectId/v1/comments/:dataset/:id` | the author or `admin` | Move to the Trash → `{ comment }`. |
| POST | `/p/:projectId/v1/comments/:dataset/attachments` | comment access | One file (raw body or multipart `file`), `?documentId=&filename=` → `201 { attachment }`: a pending upload. |
| DELETE | `/p/:projectId/v1/comments/:dataset/attachments/:attachmentId` | the uploader | Remove a pending upload → `{ removed }`. |
| GET | `/p/:projectId/v1/comments/:dataset/attachments/:attachmentId` | a signed URL, or comment access | The file. `w`, `h`, `fit`, `fm`, `auto` for images; `dl=1` downloads. |
| POST | `/p/:projectId/v1/comments/:dataset/:id/reactions` | a person with comment access | `{ emoji }`: add your reaction → `{ comment }`. |
| DELETE | `/p/:projectId/v1/comments/:dataset/:id/reactions` | a person with comment access | `?emoji=`: remove your reaction → `{ comment }`. |

**GET `/p/:projectId/v1/comments/:dataset`**

- `documentId`: the threads of one document, oldest first. Without it: the threads of every document the caller may read in the dataset, newest activity first, each with `documentTitle`.
- `status`: `open` (default), `resolved` or `all`.
- `awaiting=me`: only the open threads that wait for the caller ([Waiting for me](../../guides/comments.md#waiting-for-me)), oldest waiting first. Each thread has `waiting` and `documentTitle`, and the answer has `documents`.
- `page` and `pageSize` (default and at most 200) page the threads ([Paged lists](../http-api.md#paged-lists)). `limit` and `offset` answer `400 bad_request`.
- The one sort is `time`; `order` reverses the orders above.
- `total` counts every thread that matches, across all pages.

```text
{
  threads: [{
    id, documentId, documentType, dataset,
    anchor: { field?, block?, text? } | null,
    status: "open" | "resolved",
    resolved: { at, by: { id, name } } | null,
    lastActivityAt,
    comments: [{
      id, threadId, body,
      mentions: [{ id, name, former? }],
      author: { kind: "user" | "token", id, name, agent, former? },
      createdAt, editedAt, trashed?,
      can: { edit, trash, restore, purge, react },
      attachments: [{
        id, name, mimeType, size, kind: "image" | "pdf" | "file", width?, height?, pages?, createdAt, url,
        thumbUrl?, downloadUrl, expiresAt
      }],
      reactions: [{ emoji, count, mine, people: [{ id, name }] }]
    }]
  }],
  page, pageSize, total, pages, sort, order
}
```

With `awaiting=me`, each thread also has:

```text
waiting: { reason: "mention" | "reply", commentId, author, excerpt, at, ageSeconds }
```

The answer also has:

```text
documents: [{ id, type, title, studioUrl, threads, oldestAt }]
```

- A comment belongs to the document it was written on: its id, its type and its `_createdAt`. A new document that reuses the id of a deleted one starts without comments.
- `body` is the text as written, in the [Markdown subset](../../guides/comments.md#formatting). A mention is `<@user id>`; `mentions` names each person.
- `attachments`: the files, in order. The URLs are signed for the caller and valid 30 to 60 minutes; list again for fresh ones. A placeholder has none.
- `reactions`: one entry per emoji, most used first. `people` gives names, never emails. `mine`: the caller reacted with it.
- A thread's `id` is the id of its first comment, which holds the `anchor` and the resolved state.
- A thread whose first comment is in the Trash keeps it as a placeholder (`body` empty, `trashed` set) while replies remain. With no live comment left, the thread is not listed.
- `author.agent` is set when an agent wrote it: `{ label, via }`. An agent credential that acts for a person writes as that person.
- `former: true` (on `author` and in `mentions`) marks a person whose account no longer exists on this server: a deleted account, or the author of a comment restored from a snapshot this server did not sign (its id is then `~former`). The `name` is then `Former member`, as is `resolved.by.name` and `trashed.by` for them. A member removed from the project keeps their name.
- `can.purge`: the caller may delete the comment for good (a project admin, a comment in the Trash).
- Trashed comments carry `trashed: { at, by, expiresAt }`. `expiresAt` is when the retention job deletes it, or `null` while revision history keeps everything.

**POST `/p/:projectId/v1/comments/:dataset`**

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/comments/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "documentId": "handbook-onboarding",
    "body": "Add the VPN step here? <@usr_…>",
    "anchor": { "field": "body", "block": "a1b2c3", "text": "Day one" }
  }'
# → 201 { "comment": { "id": "cmt_…", … }, "thread": { … } }
```

- Body: `{ documentId, body, anchor?, threadId?, attachments?, dryRun? }`. `?dryRun=true` works too.
- `attachments`: up to 10 entries. Each is a pending upload id (`catt_…`), `{ "assetId": "image-…" }` (a media asset the caller may read, copied) or `{ "url": "https://…", "name"? }` (fetched once, with the same limits). `body` may be empty when there are attachments.
- `threadId` replies to a thread (the id of any of its comments). A reply has no anchor. A reply to a resolved thread reopens it.
- `anchor` (new threads only): `field` is a field path of the type in its one spelling (`body`, `seo.title`, `title.pt-BR`, `items[0]`, `body[_key=="a1"]`; the [paths of `ifMatch`](../mutations-and-actions.md#ifmatch), without indexes from the end), `block` the `_key` of a Portable Text block in that field, `text` the quoted words (500 characters at most).
- `body`: up to 10,000 characters and 20 mentions.
- Each mention must be a project member who may read the document, or the request is `422 mention_not_allowed` with `details.userIds`.
- Mentioned people get a notification of reason `mention`. People who wrote in the thread before get `reply`. The author never gets one.
- Emails follow each person's switches: at most one per person and thread in 15 minutes, and at most 5 from one author to one person in 15 minutes (new threads included). Subjects name no document; the body does.
- Each author writes at most 30 comments in 10 minutes per project (`429 comment_rate_limited`).

**PATCH `/p/:projectId/v1/comments/:dataset/:id`**

- Only the author edits, admins included (`403 comment_not_yours`). A person's agent credential edits that person's comments.
- New mentions are checked and notified. The ones already there are neither checked nor notified again.
- `attachments`: the comment's files after the edit: ids of its own files to keep, in order, and pending uploads to add. Left out, the files stay as they are. Removed files are deleted.

**DELETE and the Trash**

- The author, or a project admin for any comment, moves a comment to the Trash. The [Trash](documents.md#comments-notes-and-discussions-in-the-trash) lists, restores and purges it (`kind: "comments"`).
- A trashed comment leaves lists, counts and notifications at once.
- The Trash keeps it as long as revision history (`settings.history.days`, Settings › Data retention), also while the module is off. Then the retention job deletes it.
- A first comment whose thread still has replies stays as an empty placeholder until the replies are gone.
- The Trash's purge (admins) deletes a trashed comment at once. A first comment with replies keeps its place, without its text; it cannot be restored or purged again then (`409 comment_purged`), and it leaves the Trash list. A purge also holds against later snapshot restores and copies: they never bring the text back.
- Every write answers `409 dataset_frozen` while the dataset is frozen (by hand, or while a restore, a copy or a promotion runs).
- When a document is deleted for good, its comments go with it: purged from the Trash or expired there, a private document (which has no Trash), and a document a dataset import or snapshot restore removes. While the document is only in the Trash, its comments answer `404` and come back with a restore.

**Attachments**

Upload each file first, then send its id with the comment, like the media upload API:

```bash
# 1. Upload: the raw body (or multipart field "file"); the document you will comment on
curl -X POST \
  "$SEPARE/p/$PROJECT/v1/comments/production/attachments?documentId=handbook-onboarding&filename=screen.png" \
  -H "Authorization: Bearer $TOKEN" --data-binary @screen.png
# → 201 { "attachment": { "id": "catt_…", "kind": "image", "pending": true, … } }

# 2. Send it with a comment
curl -X POST "$SEPARE/p/$PROJECT/v1/comments/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "documentId": "handbook-onboarding",
    "body": "The header is cut off",
    "attachments": ["catt_…"]
  }'
```

- At most 10 files per comment and 25 MB per file.
- The type is read from the bytes, never from the name or the Content-Type.
- Allowed: images (JPEG, PNG, GIF, WebP, AVIF, and SVG as a file), PDF, office documents (Word, Excel, PowerPoint, OpenDocument, RTF), text, CSV, Markdown and ZIP.
- Refused (`415 comment_attachment_type`): executables, HTML, XML, scripts, audio and video. A text file named like a script (`.sh`, `.js`, `.bat` …) is refused too.
- SVG is stored sanitized and served only as a download. Raster images lose their metadata (GPS) on upload.
- A pending upload belongs to its uploader and its dataset. It is deleted after a day when no comment uses it. A person holds at most 30 pending uploads per project, and uploads at most 60 files in 10 minutes (`429`).
- Attachments are never media library assets. No asset list, picker, search, GROQ query, export, sitemap or `llms.txt` sees them.

**GET `/p/:projectId/v1/comments/:dataset/attachments/:attachmentId`**

- With `exp` and `sig` (the URLs in answers): no credential needed until the signature expires (`410 url_expired`). A wrong signature is `403 invalid_signature`. Once the comment is in the Trash, the signature is not enough: only its author and project admins open it, with their credential.
- Without them: a caller who may read the comment. A pending upload is its uploader's; a comment in the Trash is its author's and admins'; a purged one nobody's. Anonymous: `401`.
- Headers: `Cache-Control: private` (never a shared cache or a CDN), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a sandboxing CSP for anything but images and PDF.
- `Content-Disposition` is `inline` only for raster images, and for a PDF opened by the Studio itself. Everything else downloads, under its name with the extension of its real type.
- Raster images take `w`, `h`, `fit`, `fm`, `auto` like `/images` (made in memory, never cached on disk). Under load they answer like [private files](../../guides/images-and-media/other-files-and-privacy.md#private-files): WebP for AVIF, or the stored file with `X-Image-Fallback` and `Cache-Control: private, no-store`, never `503`.

**Reactions**

- `POST …/:id/reactions { "emoji": "👍" }` adds the caller's reaction; `DELETE …/:id/reactions?emoji=👍` removes it. Both answer `{ comment }`.
- People only: a project token gets `403 comments_people_only`.
- One emoji (skin tones included), once per person; at most 20 different emoji per comment (`422 too_many_reactions`); 120 reactions per person in 10 minutes.
- Nobody is notified. Reactions go with their comment: hidden in the Trash, deleted with it, and with the person's account.

**GET and POST `/p/:projectId/v1/comments/:dataset/counts`**

- `ids`: up to 500 document ids (`413 too_large` beyond). GET takes them as `?ids=a,b`; POST as `{ "ids": ["a", "b"] }`, which no proxy's URL limit cuts. The Studio sends POST, 500 ids per request.
- `→ { counts: { "<documentId>": { open, resolved, comments } } }`: open and resolved threads, and live comments.

**GET `/p/:projectId/v1/comments/:dataset/people`**

- Project members, and administrators of the project's organization, who may read the document: `{ id, name, email? }`.
- `email` only for a Studio session. Agent credentials and project tokens get ids and the names of [People in answers](../../guides/notion-style-pages/database-views.md#people-in-answers): never an email, `Member` for a person without a name, and a project token sees a public profile name or `Member`.
- Documents the caller may not read, of types without comments, or without comments are left out.

**Notifications**

- A comment notification:

  ```text
  { id, reason: "mention" | "reply", createdAt, readAt,
    comment: { id, threadId, excerpt, author, createdAt },
    document: { id, type, dataset, title } }
  ```

- A mention in the text of a page:

  ```text
  { id, reason: "text_mention", createdAt, readAt, comment: null,
    mention: { key, field, block, excerpt, author }, document }
  ```

  `excerpt` is the block's text as it is now ([Mentions](#mentions)). Its id starts with `mnt_`; `…/notifications/read` takes both kinds of ids.
- They are listed only while the person may still read the document and the comment is not in the Trash.
- Project tokens have none: `403 comments_people_only`.
- Comment emails are switched per person with the kinds `comments.mention` and `comments.reply` in `PATCH /v1/auth/notifications` (Account › Notifications), also while the module is off ([Emails reference](../emails.md#notification-settings)). Page mentions: `content.mention`.

## Discussions

Project discussions: a forum for the project's team ([Discussions](../../guides/discussions.md)). Posts carry formatting, mentions, attachments and reactions, like comments. The routes belong to `workspace.discussions`, a part of the [workspace module](../../self-hosting/modules.md#workspace-workspace-on-by-default): while it is off they answer `404 module_disabled`. Discussions are never part of the content: GROQ, history, exports, webhooks and the public delivery API never see them.

Who may call them:

- **A person:** a Studio session, or an agent credential that acts for a person (a personal agent token, an OAuth grant). Needs `discussions:read`; writing needs `discussions:write`.
- **A project token without a person:** needs `discussions:write`, even to read. A website's read token gets `403 discussions_forbidden`.
- **Anonymous callers** get `401`. A dataset or type scope does not hide discussions: they are project-wide.

The answers carry `Cache-Control: private, no-store`. Every path below starts with `/v1/projects/:projectId/discussions`.

The list and new discussions:

- `GET /`: the list → `{ discussions, page, pageSize, total, pages, sort, order, unread, counts }`.
- `POST /`: `{ title, body?, categoryId?, attachments?, dryRun? }` → `201 { discussion }`.
- `GET /people`: who may be mentioned → `{ people }`, named as for [comments](#comments) people (`email` only for a Studio session).
- `GET /unread-count`: the live discussions with activity since you last read them → `{ unread }` (one query; the sidebar's count; `0` for a project token).

Categories:

- `GET /categories` → `{ categories }`.
- `POST /categories`: `{ name, description?, color?, position? }` → `201 { category }`. `admin`.
- `PATCH /categories/:categoryId`: the same fields → `{ category }`. `admin`.
- `DELETE /categories/:categoryId` → `{ deleted, discussions }`. Its discussions stay, without a category. `admin`.

Attachments:

- `POST /attachments`: one file (raw body or multipart `file`), `?filename=` → `201 { attachment }`: a pending upload. `discussions:write`.
- `DELETE /attachments/:attachmentId`: remove your pending upload → `{ removed }`.
- `GET /attachments/:attachmentId`: the file, with a signed URL (`exp`, `sig`) or a caller who may read its post.

Posts:

- `PATCH /posts/:postId`: `{ body?, attachments?, dryRun? }` → `{ post }`. The author only.
- `DELETE /posts/:postId`: move a reply to the Trash → `{ post }`. The author, or `admin` for any reply.
- `POST /posts/:postId/reactions`: `{ emoji }` → `{ post }`. A person.
- `DELETE /posts/:postId/reactions`: `?emoji=` → `{ post }`. A person.

One discussion:

- `GET /:id` → `{ discussion }`. One in the Trash is listed and restored by the [Trash](documents.md#comments-notes-and-discussions-in-the-trash) (`kind: "discussions"`).
- `PATCH /:id`: `{ title?, categoryId?, answerId?, pinned?, locked?, dryRun? }` → `{ discussion, changes }`.
- `DELETE /:id`: move it to the Trash → `{ discussion }`. The author or `admin`.
- `POST /:id/replies`: `{ body?, attachments?, dryRun? }` → `201 { post, discussion }`.
- `POST /:id/follow`: `{ following? }` (`false` unfollows) → `{ following, followers }`. A person.
- `POST /:id/read`: mark it read for you, and its notifications → `{ readAt }`. A person.
- `GET /:id/history`: its activity, newest first → `{ events: [{ id, action, at, actor, summary }] }`. Never the texts.

**GET `/v1/projects/:projectId/discussions`**

- `filter`: `unread`, `mine` (you started it or wrote in it), `following`, `answered`, `unanswered` (open, no answer marked and no reply from anyone but its author) or `waiting` ([Waiting for me](../../guides/discussions.md#waiting-for-me)).
- `category`: a category id, or `none` for the discussions without one.
- `q`: words in titles and posts (at most 200 characters, any case). A search finds at most 500 discussions and stops there.
- `page` and `pageSize` (default 50, at most 100) page the list ([Paged lists](../http-api.md#paged-lists)). `limit` and `offset` answer `400 bad_request`.
- Pinned discussions come first, then the newest activity. With `filter=waiting`, the oldest waiting first. The one sort is `time`; `order` reverses it, and pinned discussions stay first.
- `unread` and `counts { all, unread, mine, following, answered, unanswered, waiting }` count the live discussions, without the filters.
- Unread: activity since you last read it (opening it marks it read, and so does writing in it).
- Filters, order and paging run in the database: only the page's posts are read.

```text
{ discussions: [{
    id, title, category: { id, name, color } | null, author,
    createdAt, editedAt, lastActivityAt,
    replies, participants: [{ id, name }], participantCount,
    pinned: { at, by } | null, locked: { at, by } | null,
    answered: { postId, number, at, by } | null,
    excerpt, following, unread, waiting?, studioUrl }],
  page, pageSize, total, pages, sort, order, unread, counts }
```

- `replies` counts the live replies, not the first post. `participants` holds at most 5 people, the author first.
- `following` and `unread` belong to a person; a project token always gets `false`.
- `waiting` (with `filter=waiting`): `{ reason: "mention" | "reply", commentId, excerpt, at }`.

**GET `/v1/projects/:projectId/discussions/:id`**

The summary above, plus:

```text
posts: [{
  id, number, discussionId, answer, body, mentions, author, createdAt, editedAt, attachments,
  reactions, can
}],
followers: [{ id, name }],
can: { reply, edit, answer, moderate, trash, restore, follow }
```

- `posts`: the first post (`number: 0`), then the live replies, oldest first, numbered from 1. A post has the fields of a comment ([Comments](#comments)): `body` in the Markdown subset, `mentions`, signed `attachments`, `reactions`.
- Reading does not mark it read: `POST …/:id/read` does.

**POST `/v1/projects/:projectId/discussions`** and **`…/:id/replies`**

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/discussions" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "title": "How do we name image files?",
    "body": "Any rules? <@usr_…>",
    "categoryId": "dcat_…"
  }'
# → 201 { "discussion": { "id": "dsc_…", … } }
```

- `title`: at most 200 characters (`422 discussion_title_too_long`). `body`: up to 10,000 characters and 20 mentions; it may be empty when there are attachments.
- `attachments`: up to 10 entries, as for comments: a pending upload id (`catt_…`), `{ "assetId": "image-…" }` or `{ "url": "https://…", "name"? }`.
- Each mention must be a project member or organization administrator who may read discussions, or the request is `422 mention_not_allowed` with `details.userIds`.
- The author follows the discussion; a replier follows it unless they unfollowed before.
- Mentioned people get a notification of reason `mention`, followers of reason `reply`. The author never gets one.
- A locked discussion takes replies, post edits and changes of its title, category or answer from project admins only (`409 discussion_locked`).
- Each author writes at most 30 posts and comments in 10 minutes per project (`429 comment_rate_limited`).
- `dryRun` (in the body or `?dryRun=true`) checks everything and writes nothing.

**PATCH `/v1/projects/:projectId/discussions/:id`**

- `title`, `categoryId` (`null`: none): the author or `admin` (`403 discussion_not_yours`).
- `answerId`: a live reply of this discussion, or `null` to take the answer back. The author or `admin`. The first post is `422 discussion_answer_first_post`.
- `pinned`, `locked` (`true` or `false`): `admin` only (`403 discussions_moderation`). An AI agent's call waits for a person (`403 ai_floor` inside a run that nobody approved).
- `changes` lists the activity actions it recorded, such as `discussion.pinned`.

**Trash**

- Moving a discussion to the Trash takes its posts and files with it. The first post cannot be trashed alone (`409 discussion_first_post`).
- The Trash keeps them as long as revision history (`settings.history.days`), also while the module is off. Then the retention job deletes them for good.
- A signed attachment URL stops working once its post or discussion is in the Trash.

**Attachments**

The limits and rules of [comment attachments](#comments) apply: 10 files of 25 MB per post, the type read from the bytes, private files never cached by a CDN. A pending upload belongs to its uploader and is deleted after a day when no post uses it.

**Notifications**

Discussion notifications are in the person's [Inbox](#inbox) (`GET /v1/projects/:projectId/inbox?tab=updates`, kinds `discussions.mention` and `discussions.reply`) while the module is on. A mention also waits in Needs you until it is read. The item's `notification`:

```text
{ id, reason: "mention" | "reply", createdAt, readAt, comment: { id, threadId, excerpt, author, createdAt },
  document: null, discussion: { id, title, post } }
```

`post` is the post's number (0 for the first post). Emails use the kinds `discussions.reply` and `discussions.mention` ([Emails reference](../emails.md#notification-settings)).

## Notes

Project notes and notebooks ([Notes](../../guides/notes.md)). The routes belong to `workspace.notes`, a part of the [workspace module](../../self-hosting/modules.md#workspace-workspace-on-by-default): while it is off they answer `404 module_disabled`. Notes are documents of the built-in private types `separe.note` and `separe.notebook`; the document routes refuse to write them (`403 notes_api_only`) and GROQ never returns them.

Who may call them:

- **A person:** a Studio session, or an agent credential that acts for a person. Needs `content:read` in the dataset; writes need `content:write`.
- **A project token without a person:** needs `content:write` too, and writes shared notes only. A website's read token gets `403 notes_forbidden`. Anonymous callers get `401`.
- **Personal notes** exist for their author only. Everyone else, admins included, gets `404 note_not_found`.

The answers carry `Cache-Control: private, no-store`. Write routes take `dryRun` (body or query) unless noted.

List and write:

- `GET /p/:projectId/v1/notes/:dataset` → `{ notes, notebooks, page, pageSize, total, pages, sort, order }`. Query: `notebook` (an id, or `none`), `visibility` (`personal` or `shared`), `pinned`, `q`, `linkedTo` (a document id), `page`, `pageSize` (default and at most 200), `sort` (`created`) and `order`. Pinned first, then the newest. `limit` and `offset` answer `400 bad_request`.
  - `withPages=true` adds `workedOn`: the pages the caller created or changed in the last 90 days, newest first, at most 50. A page is a document of a type with a page tree or the Notion-style editor.
  - Each has `id`, `type`, `typeTitle`, `title`, `icon`, `readers`, `status`, `editedAt` and `studioUrl`. `readers` is `people` (shared with chosen people), `project` or `website`.
  - `q` filters the pages by title. The list is empty with `notebook`, `visibility`, `pinned` or `linkedTo`, and for a project token without a person.
- `POST /p/:projectId/v1/notes/:dataset` → `201 { note }`. Body: `title`, `body` (Portable Text, or Markdown), `notebook`, `visibility` (default `personal`), `pinned`, `links` (document ids), `subscribers` (user ids), `icon`, `cover`, `properties`.
- `GET /p/:projectId/v1/notes/:dataset/:id` → `{ note }` with `body`, `cover`, `properties`, `subscriberList` and `reminders`.
- `PATCH /p/:projectId/v1/notes/:dataset/:id` → `{ note }`. Body: any of `title`, `body`, `icon`, `cover`, `properties` (the full list), `notebook` (`null`: none), `visibility` (the author only), `pinned`, `links` (the full list), `ifRevisionID`. `null` removes the icon, the cover or the properties.
- A note's page fields ([Icon, cover and properties](../../guides/notes.md#icon-cover-and-properties)):
  - `icon` is one emoji. Notes and notebooks show it in every list.
  - `cover` is an image asset id or `{ "asset": { "_ref": "<id>" }, "hotspot"?: {…} }`. Upload it with `?private=true` so the file is as private as the note.
  - `properties` is `[{ "name", "kind", "value"?, "options"?, "to"? }]`. `kind` is one of `text`, `number`, `checkbox`, `date`, `url`, `select`, `multiSelect`, `person`, `relation`.
- `DELETE /p/:projectId/v1/notes/:dataset/:id` → `{ deleted, remindersCancelled }`. The author, or a project admin for a shared note. The note goes to the [Trash](documents.md#comments-notes-and-discussions-in-the-trash) (`kind: "notes"`), which restores it.
- `POST /p/:projectId/v1/notes/:dataset/:id/revisions/restore` → `{ note }`. Body: `revision` (a rev from the document history), and `fields` (any of `title`, `body`, `icon`, `cover`, `properties`) or `block` (`{ "field": "body", "key": "<_key>" }`).
- `POST /p/:projectId/v1/notes/:dataset/:id/copy` → `201 { page }`: copies the note into a new draft of a page type. The note's author only; the caller needs to create and read the type.
  - Body: `type`, and optionally `parent` (a page id of the same type), `site`, `lang`, `personal` and `leaveOut`.
  - `dryRun: true` → `{ dryRun, page, needs }`. `page` has `type`, `typeTitle`, `title`, `parent`, `readers` and `leftOut` (`[{ what, count, how }]`, where `how` is `left_out` or `plain_text`). `needs` names what the copy asks you to confirm.
  - `personal: true` confirms that others may read the copy of a personal note (else `409 note_copy_personal`).
  - `leaveOut: true` confirms that what does not fit is left out (else `409 note_copy_does_not_fit`).
- `GET /p/:projectId/v1/notes/:dataset/type` → `{ type }`: the note type as the page editor uses it (title, body, icon, cover and `extraProperties`, with the project's mention targets).

Notebooks:

- `GET /p/:projectId/v1/notes/:dataset/notebooks` → `{ notebooks }`.
- `POST /p/:projectId/v1/notes/:dataset/notebooks` → `201 { notebook }`. Body: `title` (unique in the dataset), `description`, `icon` (one emoji).
- `PATCH /p/:projectId/v1/notes/:dataset/notebooks/:id` → `{ notebook }`. Body: `title`, `description`, `icon` (`null` removes it).
- `DELETE /p/:projectId/v1/notes/:dataset/notebooks/:id` → `{ deleted, notes }`. A project admin, or who created it. Its notes stay, without a notebook.

Subscribers, reminders and notices:

- `POST /p/:projectId/v1/notes/:dataset/:id/follow` → `{ note }`. Body `{ "following"?: true | false }`: `true` (the default) subscribes you, `false` unsubscribes you. With `"userIds": [...]` it adds or removes those people instead (needs edit access; they must be able to read it). Commenting and being mentioned subscribe too ([Subscribers](../../guides/notes.md#subscribers)).
- `GET /p/:projectId/v1/notes/:dataset/:id/people` → `{ people }`: who may be added as subscribers.
- `POST /p/:projectId/v1/notes/:dataset/:id/reminders` → `201 { note }`. Body: `at` (ISO date and time, in the future; or a day alone, `2026-12-01`, at 09:00 in the project's time zone), `text`.
- `DELETE /p/:projectId/v1/notes/:dataset/:id/reminders/:reminderId` → `{ note }`.
- `POST /p/:projectId/v1/notes/:dataset/:id/read` → `{ read }`: marks your notices about the note read (opening a note in the Studio does it). No `dryRun`.

The notices of notes join a person's [Inbox](#inbox) Updates (kind `notes.updated`) with `notification.reason: "note"` and `note: { kind: updated | comment | reminder, excerpt, author, count?, at? }`. A note's discussion is the [comment routes](#comments) with the note's id as `documentId`: they answer while notes are on, with or without Comments.

## Mentions

Mentions of people in page text, `{ "_type": "mention", "user": "<user id>" }` ([Mentions of people](../../guides/notion-style-pages/connected-pages.md#mentions-of-people)). They are written with the ordinary content writes (`data/mutate`, `data/actions`), in Markdown as `@[Name](user:<id>)`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/p/:projectId/v1/mentions/:dataset/people` | `content:write` | `?documentId=<id>[&type=<type>][&q=<words>][&limit=]` → `{ people }`: who may be mentioned in that document. |
| GET | `/p/:projectId/v1/mentions/:dataset/names` | `content:read` | `?ids=<user id>,…` (at most 200) → `{ people: { "<id>": { name, avatar?, former? } } }`: the names of mentioned people as the caller may see them. |

Request:

```bash
curl "$SEPARE/p/$PROJECT/v1/mentions/production/people?documentId=handbook-buddy-system" \
  -H "Authorization: Bearer $TOKEN"
```

Response:

```json
{
  "people": [
    { "id": "usr_…", "name": "Mira Novak" },
    { "id": "usr_…", "name": "Sam Okafor" }
  ]
}
```

- **Who is listed:** project members and administrators of the project's organization who may read the document: the dataset, the type scope and the document's visibility. Sorted by name, at most 500.
- **`email`** only for a Studio session; `avatar` when the profile is visible to the caller. Names follow the profile rules ([People in answers](../../guides/notion-style-pages/database-views.md#people-in-answers)).
- **`type`**: for a document that is not saved yet. Without it, an unknown id answers `404 not_found`.
- **`q`**: only people whose name (or, for a Studio session, email) has every word.
- **Denied:** anonymous `401`; without `content:write` in the dataset, or without write access to the type, `403 forbidden` (a viewer or a website's read token cannot list who works on a project); a document the caller may not read `404 not_found`.
- Not part of Comments: both routes answer while comments are off. Page mention notifications (the Inbox and the email kind `content.mention`) go out in either case; only mentions inside comments need comments on.

**`…/mentions/:dataset/names`** names people by the profile rules ([People in answers](../../guides/notion-style-pages/database-views.md#people-in-answers)):

- Project members and organization administrators get the name members see. A project token gets `Member`.
- Anyone else (a deleted account, someone who left, an unknown id) is `{ "name": "Former member", "former": true }`. Never an email.
- **Denied:** anonymous `401`; without `content:read` in the dataset `403 forbidden`; more than 200 ids `413 too_large`.

**What a write does with person mentions:**

- `{ user }`, `"user:<id>"` and `{ user: { id } }` are stored as `{ _type: "mention", _key, user }`. A `name` or an `email` sent along is dropped.
- A field without `people: true` on its mention member: `unknown_member_type` (an error).
- A `user` that is not a user id (letters, digits, `_`, `.` and `-`, at most 128 characters): `type_mismatch` (an error).
- A person who is no member: `user_missing`; a member who cannot read the document: `mention_no_access`. Both are warnings: the text is saved and nobody is notified.
- Readers without `content:read` in the dataset get `user: null`, in every type and whatever the schema says now: the public view strips any stored `{ _type: "mention", user }` ([Person mentions on a website](../../guides/notion-style-pages/connected-pages.md#person-mentions-on-a-website)).

## Inbox

A person's Inbox in a project: Needs you, Updates and My work, with snooze, done and read; review requests; saved view subscriptions; the approval rules. Guide: [Inbox](../../guides/inbox.md). Every notification of a person is here: comment, discussion and page mentions and replies, note notices, and the Inbox's own kinds.

- The Inbox belongs to a person: a Studio session or a person's agent credential. A project token gets `403 inbox_people_only`.
- Every route needs `content:read` in the project. Items are filtered per person: a task they may decide, a document or dataset they may read, automations for `automations.failed`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/v1/projects/:projectId/inbox` | a person with `content:read` | `?tab=needs\|updates\|mine&snoozed=&done=&unread=&limit=` (default 100, at most 200). |
| GET | `/v1/projects/:projectId/inbox/counts` | a person with `content:read` | `{ needs, tasks, outside, threads, asks, updates, snoozed }` ([The count](#the-count)). |
| GET | `/v1/projects/:projectId/inbox/events` | a person with `content:read` | The person's live Inbox: Server-Sent Events `welcome` and `inbox`, each with the counts. |
| POST | `/v1/projects/:projectId/inbox/state` | a person with `content:read` | `{ ids, snoozeUntil?, done?, read? }` → `{ changed, ids }`. |
| POST | `/v1/projects/:projectId/inbox/review-requests` | `content:read` | `{ documentId, users, dataset?, note? }` → `{ asked, skipped }`. |
| GET | `/v1/projects/:projectId/inbox/subscriptions` | a person with `content:read` | `{ subscriptions: [{ viewId, type, dataset }] }`. |
| PUT | `/v1/projects/:projectId/inbox/subscriptions` | a person with `content:read` | `{ viewId, dataset?, on? }` → `{ following, … }`. |

**Needs you and Updates.** `tab=needs` (the default) and `tab=updates` answer `{ tab, items, total, counts: { open, unread, snoozed } }`. Each item:

- `id`: the task id (`aiprop:…`, `review:<dataset>:<id>`, …), `thread:<id>` for a comment thread, or the notification id (`cnt_…`, `inb_…`, …);
- `source`: `task`, `thread` or `notification`; `kind`: the task kind or the notification kind;
- `title`, `summary`, `createdAt`, `readAt` (updates), `expiresAt` (tasks), `snoozedUntil` (with `snoozed=true`);
- `path`: the Studio path inside the dataset (`inbox?tab=tasks&view=drafts`, `content/post/hello-world?comment=<id>`, …), and `dataset`;
- `level`: the organization or the server, for an agent's call that waits outside projects. Its `path` starts with `/` and is a Studio path of its own (`/inbox?task=call:apr_…`);
- `task` (with its `approval`) or `notification`: `{ id, reason, createdAt, readAt, comment, document, discussion?, mention?, note?, inbox? }`, the notice in its own source.

Needs you lists the open tasks the person may decide, the comment threads that wait for their answer, and the direct asks (kinds `review.requested`, `agents.escalated`, `content.mention`, `discussions.mention`) while unread. Updates lists every notification, the asks included, except `review.waiting` and `review.reminder`: those are about a task that already waits in Needs you, and go out by email and to channels only.

Without `snoozed` or `done`, a tab lists what is neither snoozed nor done. `snoozed=true` lists the snoozed items; `done=true` the done updates.

**My work.** `tab=mine` answers `{ tab, mine: { waiting, drafts, scheduled, runs, asked } }`. Each list holds `{ id, title, summary?, at, path, dataset, status? }`.

**State.** One call changes up to 200 ids:

- `snoozeUntil`: an ISO time in the future, at most a year ahead; `null` wakes the item. Otherwise `400 invalid_snooze`.
- `done: true` takes an update out of the Inbox (and marks it read); `false` brings it back.
- `read: true | false` marks the notification read or unread in its own store, whatever its kind: a comment, mention or discussion notification, a note notice or an Inbox notification. Reading a direct ask takes it out of Needs you.

The ids are your own: an id of someone else's item changes nothing (`changed` counts only what changed).

```http
POST /v1/projects/<project>/inbox/state
{ "ids": ["aiprop:prp_1", "inb_2"], "snoozeUntil": "2026-12-15T08:00:00Z" }
```

<a id="the-count"></a>**The count.** `needs` is the Studio's one number, on the bell: the length of Needs you without the snoozed and done items, `tasks + threads + asks`. `outside` is how many of `tasks` wait at an organization or the server. `updates` is the unread updates that are not asks (the bell's dot when `needs` is 0), counted up to 1000. Each count is for one person in one project. An agent reads them with `list_inbox { counts: true }`, and `get_project_context` answers `inbox: { needs, unreadUpdates }`.

**Review requests.** `users` are 1 to 20 user ids or emails of members. Each one who may read the document gets a `review.requested` notification. `skipped` names the others with `not_a_member` or `cannot_read`. The activity log records `document.review_requested`.

**Live Inbox.** `GET …/inbox/events` streams one person's Inbox in one project, so a client needs no polling:

- `welcome`: `{ type, counts, heartbeatSeconds, at }` when the stream opens.
- `inbox`: `{ type, counts, at }` whenever the person's Inbox changed: a new task or notification, a decision, a snooze that ended, their own read, snooze or done in another tab. Read the lists again when it comes.
- A heartbeat every 15 seconds keeps the connection open and checks the reader again. After an hour the stream ends with `reconnect`; open it again.

An event carries the person's own counts only, never an item, an id or anything of another person's Inbox. At most 5 streams per person: the sixth is `429 too_many_connections` (`Retry-After`), and `GET …/inbox/counts` answers the same numbers.

**Subscriptions.** Following stores what the view matches now; the `inbox` job (every minute, after activity in the project) notifies the new matches with `views.matched`. A view the person may not read is `404 not_found`.

## Approval rules

Who must approve what, how many people, and which calls of agents wait ([Approval rules](../../guides/approvals.md#approval-rules)). Each level has its own list. The rules of all levels hold together; a recommended review rule may be replaced or switched off below.

| Method | Path | Who |
|---|---|---|
| GET | `/v1/projects/:projectId/approval-rules` | `content:read` |
| PUT | `/v1/projects/:projectId/approval-rules` | `admin` |
| GET, PUT | `/v1/organizations/:oid/approval-rules` | the organization's administrators, instance admins |
| GET, PUT | `/v1/instance/approval-rules` | instance admins |

- `GET` answers `{ approvals: { rules, remindAfterHours? }, inherited, actions, risks, defaultRemindAfterHours }`. `inherited` lists the rules of the levels above, each with its `level` (`instance` or `organization`) and `state`: `on` (it holds here), `off` or `replaced`.
- `PUT` takes the whole list of the level and answers `{ dryRun, approvals, affected, inherited, … }`. An agent gets `403 studio_only`.
- `remindAfterHours` belongs to a project.


```json
{ "rules": [{ "id": "two-for-publish", "title": "Two people approve publishing", "actions": ["publish", "schema"], "count": 2 }], "remindAfterHours": 24 }
```

- A rule: `id` (lower case, digits and dashes), `title?`, `kinds?` (task kinds), `actions?` (`publish`, `schema`, `content`, `call`, `instruction`, `automation`), `types?`, `datasets?`, `risk?` (`low`, `medium`, `high`), `approvers?: { roles?, users? }`, `count?` (1 to 5), `hold?` (`true`: agents' calls the rule covers wait, whatever the agent's policy).
- A [review rule](../../guides/approvals.md#review-before-publishing) has more fields:
  - `review: true`: what the rule covers is published only after its approval, whoever publishes. Leave out `kinds`; `actions` includes `publish` when it lists any.
  - `takedown: true`: a published document the rule covers is also [unpublished and deleted](../../guides/approvals.md#unpublishing-and-deleting) only after an approval. Default `false`.
  - `exception: false`: no administrator goes on without the approval. Default `true`.
  - `enforcement`: `required` (the default) or `recommended`, for a rule of the server or an organization. A rule with `hold` is always required.
  - `replaces`: the recommended rule of a level above that this one stands in for (`instance:<id>`, `organization:<id>`).
- `off` next to `rules`: the recommended rules of the levels above that this level switches off, by the same keys.
- At most 50 rules. A rule with `count` 1 must name approvers, or set `hold` or `review`.
- `approvers.roles` of an organization's or the server's rule are built-in roles, `organization:administrator`, `instance:admin`, and at an organization the ids of its own roles. A role made in a project is refused there.
- `dryRun: true` stores nothing and lists in `affected` the open tasks each rule covers now.
- Errors: `400 invalid_approval_rules` with `details.field`.
- The activity log records `project.approval_rules_updated`, `organization.approval_rules_updated` or `instance.approval_rules_updated`.

Covered tasks carry `approval: { need, by, rules, approvers, mayApprove, reason? }` in `GET …/tasks`. An inherited rule is named with its level (`organization:<id>`, `instance:<id>`). Approving through `POST …/tasks/decide` records the approval (`task.approval_recorded`) until the count is reached; the last approval decides the task. A draft review has two: `approval` for `approve` (rule action `content`) and `publish.approval` for `publish` (rule action `publish`); a change to the draft starts them again. Errors: `409 already_approved`, `403 approval_rule_forbids`, `403 human_required`. A dry run of the decision says which one happens.

