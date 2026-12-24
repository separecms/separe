---
updated: 2026-12-23
---

# Notes

Keep the team's notes next to the content: meeting notes, decisions, checklists and ideas. Group them in notebooks, link them to documents, follow them and discuss them below each note.

A note is a page like a [Notion-style page](notion-style-pages.md): a cover image, an emoji icon, its own properties and the text.

Each note is **personal** (only you can read it) or **shared** with the project. When to write a note and when a page of a knowledge base: [Note or page](workspace.md#note-or-page). Websites, GROQ queries, `llms.txt`, sitemaps, webhooks and the search index never see notes.

Notes are a part of the [Workspace module](../self-hosting/modules.md#workspace-workspace-on-by-default), off until an instance admin turns them on in **Server admin › Modules & plugins**. They do not need Comments.

**On this page**

- [Try it in the demo](#try-it-in-the-demo)
- [Write a note](#write-a-note)
- [Icon, cover and properties](#icon-cover-and-properties)
- [Notebooks](#notebooks)
- [Personal and shared notes](#personal-and-shared-notes)
- [Linked documents](#linked-documents)
- [Subscribers](#subscribers)
- [Versions](#versions)
- [Reminders](#reminders)
- [Discussion](#discussion)
- [Who may do what](#who-may-do-what)
- [Agents (MCP)](#agents-mcp)
- [HTTP API](#http-api)
- [How notes are stored](#how-notes-are-stored)
- [Exports, backups and copies](#exports-backups-and-copies)
- [Agents that wait for approval](#agents-that-wait-for-approval)
- [Deleted accounts](#deleted-accounts)
- [Activity](#activity)
- [Deleted notes](#deleted-notes)
- [Limits](#limits)
- [Errors](#errors)

## Try it in the demo

Sign in as `demo@example.com` and open **Notes** in the sidebar (under **Work**).

- *Winter campaign launch checklist* is pinned. It has an icon, a cover and three properties (status, launch date, owner). It links to a post and the home page, has four subscribers, a reminder in three days, a discussion with replies and reactions, and two versions to compare.
- *Moodboard for the spring redesign* has two pictures. Its cover is one of them, a private file of the note.
- *Acme Corp: kickoff call* has a cover from the media library and the client, the call date and a checkbox as properties.
- *My priorities this week* is the demo admin's personal note, with an icon and a property.
- The notebooks *Team*, *Clients* and *Scratchpad* have icons.
- The editor Mira has a personal note too. You do not see it, as an admin either.

## Write a note

1. Open **Notes** in the sidebar.
2. Click **New page** and pick **Personal note** or **Shared note**. The note opens, in the notebook you filter by.
3. Type the title, press `Enter` and write. Changes save as you type.

`⌘K` starts one too: type "new page". The menu also offers the pages of your knowledge bases ([Note or page](workspace.md#note-or-page)).

The body is the [page editor](notion-style-pages/studio.md#the-page-editor) of Notion-style pages:

- `/` opens the block menu: headings, lists and to-dos, toggles, callouts, quotes, tables, dividers, images, galleries, videos, audio, files, embeds, code and a table of contents ([Notion's basic blocks](notion-style-pages/studio.md#notions-basic-blocks)).
- `[] ` starts a to-do; click its box to tick it.
- Hover a block for **+** and the grip: drag it, or open its menu to turn it into another block, move, duplicate or delete it.
- Paste or drop an image or a file to add it where you write.
- `@` mentions a person (they are notified) or a document.
- **Writing mode** opens the text full screen.

Pictures you add to a note are private files. Only people who may read the note open them.

## Icon, cover and properties

The top of a note works like a [Notion-style page](notion-style-pages/studio.md#the-page-editor). Point at the title to see **Add icon** and **Add cover** (they always show on a phone).

- **Add icon** picks an emoji. It shows before the title on the note, on its card, in a document's **Notes** list, in the Inbox and in the `⌘K` palette. Click the icon to change or remove it.
- **Add cover** uploads an image or picks one from the media library. Drop an image on the cover to replace it. **Reposition** picks the part that stays in view; **Remove** takes it off.
- **Add property** adds a property of this note: text, number, checkbox, date, URL, select, multi-select, person or relation (documents you may read). Click a property's name to rename it, change its kind or delete it.

### How note properties differ from a type's properties

A Notion-style page type's properties are the fields of its schema, so every page of the type has them.

A note has only its own properties. The note type is built in, and the project's schema never adds fields to it, so **Add property** has no **New property** for the whole type. Each note keeps its own list, with names unique in the note. It is stored as `extraProperties`, and the API calls it `properties`.

### The cover is as private as the note

An image you upload as a cover is a private file, like the pictures in the text:

- A personal note's cover is its author's alone, on every path: signed URLs, the media tools, **Media › Attachments**, exports and snapshot downloads. Admins do not see it either.
- A shared note's cover is read by everyone who reads the note.
- Deleting the note keeps the cover with it in the Trash. A deleted account's personal notes take their covers with them.

An image from the media library stays a library image: it was public before you used it.

Which files a note may use:

- A private file you uploaded, or one you may read where something already uses it.
- Not someone else's file: the picture of their personal note, their upload that is not saved yet, a form upload you may not read. That fails with `422 note_cover_invalid` or `422 note_file_invalid`.
- Uploading the same bytes privately as another person's file you may not read fails with `409 private_file_exists`, and shows nothing of that file.

When a file is deleted:

- A cover or picture you replace or remove stays with the note while an earlier version holds it. Only the note's readers open it, and restoring that version brings it back.
- A file no earlier version holds is deleted at once. That happens when you change it again within the same minute, which is one version.
- When the Trash empties a note for good, or history retention removes the versions that held a file, the file goes too, unless something else still uses it.
- Only real references count. A file id typed as text, in a note or any other document, holds nothing.

### The Notes screen

- **Notebooks** sit in a row above the notes: **All notebooks**, each notebook with its count, and **No notebook**. With a notebook selected, **Notebook options** at the end of the row edits or deletes it.
- **Shared notes**, **Personal notes** and **Pages you work with** filter the list. The search box finds words in the titles and text of notes and in the titles of pages.
- Your notes, the shared notes and the [pages you work with](workspace.md#see-them-together) show as cards, newest first, grouped by date: **Pinned**, **Today**, **Yesterday**, **This week**, **This month**, then by month.
- A card says what it is and who reads it. A note's card also shows the start of the text, the author, the date, the notebook and the number of comments.
- The `⌘K` palette finds notes by the words in their title or text, under **Notes**.
- The **⋯** menu of a card pins the note, moves it to a notebook, shares it or makes it personal, copies it to a page, or deletes it.

Cards sit in a grid on wide screens and in a list on a phone.

### The note page

The page is on the left: the cover, the icon, the title, the properties and the text. On the right:

- **Notebook**: pick one, or **No notebook**.
- **Pinned to top**: pinned notes come first on the Notes screen.
- **Who can read it**: **Personal** or **Shared**.
- **Linked documents**: the documents the note is about.
- **Followers**, **Versions** and **Reminders**: see below ([Subscribers](#subscribers)).

Below the text is the [discussion](#discussion).

## Notebooks

A notebook groups notes by team, client or topic. A note belongs to one notebook or to none.

- **Create notebook** on the Notes screen. Names are unique in a dataset (at most 200 notebooks).
- A notebook may have an emoji icon: click the button next to the name. It shows in the notebook row, on the cards and on the note page.
- Edit (name and icon) or delete a notebook with **⋯** next to the notebook row.
- Deleting a notebook keeps its notes. They have no notebook then.

Everyone who uses notes sees every notebook. A notebook's name says nothing about who reads its notes: that is each note's own setting.

## Personal and shared notes

- **Personal** (the default): only the author reads the note. Project admins, organization administrators and the instance admin do not read it either. "See as another user" does not show it.
- **Shared**: everyone in the project who uses notes reads it. People with `content:write` edit it.

Only the author shares a note or makes it personal again. Making a shared note personal removes the other subscribers.

The author can also [copy a note to a page](workspace.md#copy-a-note-to-a-page) of a knowledge base.

The author's own agent credential (MCP OAuth or a personal agent token) reads and writes the author's personal notes, as the author. A project token without a person writes shared notes only.

## Linked documents

Link a note to the documents it is about: a post it plans, a page it reviews.

- On the note page, use **+** under **Linked documents**.
- Agents list the notes about a document with `list_notes { linkedTo: "<document id>" }`.
- Scripts use `linkedTo` on the list route:

  ```bash
  curl "$SEPARE/p/$PROJECT/v1/notes/production?linkedTo=hello-world" \
    -H "Authorization: Bearer $TOKEN"
  ```

Links are weak references: deleting a document keeps the note. Linked notes do not count as "referenced by" for the document.

## Subscribers

The people who subscribe to a note are its followers. The note page lists them under **Followers**, the same block as a [discussion's](discussions.md#follow-unread-and-notifications), with **Follow** and **Unfollow**. An editor removes someone with the cross next to the name and adds people with **Add people** (on a shared note).

Subscribers hear about a note:

- **Changes** to the page: the title, the text, the icon, the cover or the properties. Saves in a row are one notification; the email goes out when the note has been quiet for five minutes.
- **Comments** in its discussion.
- **Reminders** when they are due.

Nobody hears about their own changes. People a comment already notifies (mentions, replies) get no second notification.

Notifications show in the Inbox's **Updates** in the Studio. Emails follow **Account › Notifications**:

- `notes.updated` (**Note changes**): changes and comments. It can go in the daily digest.
- `notes.reminder` (**Note reminders**): reminders, never held for the digest.

Who subscribes:

- The author of a new note.
- **Follow** and **Unfollow** on the note page subscribe and unsubscribe you.
- **Add people** adds members who may read the note (people who may edit the note add others).
- You, when you comment in its discussion.
- You, when someone mentions you: in a comment (also one edited to add you), or in the title or text.

How mentions subscribe:

- A mention subscribes only people who may read the note. In a shared note that is anyone who uses notes. In a personal note it is the author only, so mentioning someone else adds nobody.
- A mention in the text counts once. A save subscribes the people it newly mentions, not the ones earlier versions already had.
- A mention subscribes you again after you unfollowed. Unfollow once more if you do not want the later notifications.
- The mention notification tells you about that comment or save. You hear about what comes after it as a subscriber, never twice about the same event.

## Versions

Every save is a revision of the note. Saves by one person within a minute are one revision.

- **Versions** on the note page lists the latest ones. Click one to compare it with the current note.
- The comparison shows the text block by block, with the words that changed ([Compare two versions](drafts-and-publishing.md#compare-two-versions)).
- **Restore this version**, **Restore field** or **Restore block** bring back the title, the text, the icon, the cover or the properties. The notebook, the visibility, the pin and the links are settings, not versions.

## Reminders

A reminder is a date and time. Then every subscriber gets a notification once, in the Studio and by email.

1. On the note page, click **Add** under **Reminders**.
2. Pick the date and time. Add what to do, if you like.
3. Click **Set reminder**.

- The time starts at 09:00. An agent or script may send a day alone, such as `"at": "2026-12-01"`: the reminder is then at 09:00 in the project's time zone (**Settings › General**).
- At most 10 pending reminders per note, at most five years ahead.
- Reminders are stored on the server and sent by a job every 30 seconds, so they survive a restart.
- Deleting the note cancels its reminders. While the module is off, reminders wait and nothing is sent.

## Discussion

Below each note is a discussion: the comments engine of [Comments](comments.md).

- Threads are numbered #1, #2, … in the order they started.
- Replies, `@mentions`, reactions and files work as on documents.
- The discussion works whether or not comments are on. Comments on other documents still need Comments.

The comment tools and routes take the note's id as `documentId`.

## Who may do what

Everyone below needs notes on for the project.

- **Read shared notes and notebooks:** a person (a Studio session or a person's agent credential) with `content:read` in the dataset, or a project token with `content:write`. A website's read token never reads notes.
- **Read a personal note:** its author only.
- **Write notes, notebooks and reminders:** `content:write` in the dataset. Personal notes: their author.
- **Share or make personal:** the author.
- **Delete a note:** the author, or a project admin for a shared note.
- **Delete a notebook:** a project admin, or who created it.
- **Follow (subscribe):** anyone who reads the note.

Type scopes of roles and tokens do not apply to notes: they name the project's own types.

## Agents (MCP)

The note tools are in the `collaboration` toolset. Add it to the MCP URL:

```text
https://cms.example.com/mcp?toolsets=core,collaboration
```

- `list_notes`: notes you may read, with filters (notebook, visibility, pinned, words, linked document).
- `get_note`: one note with its text, icon, cover, properties, subscribers and reminders. `people: true` adds who may follow it.
- `write_note`: a new note. The body may be Markdown. `icon`, `cover` and `properties` set the page's top.
- `update_note`: change the title, text, icon, cover, properties, notebook, visibility, pin or links. `properties` is the full list: read the note first to keep the others.
- `delete_note`: needs `dryRun: true` first, then `confirm: true`. AI agents wait for a person.
- Notebooks: `list_notes` returns them; `call_api` `POST /p/<project>/v1/notes/<dataset>/notebooks` creates one (`{ title, icon? }`).
- Following: `call_api` `POST /p/<project>/v1/notes/<dataset>/<id>/follow` with `{ following }` follows (`true`) or unfollows (`false`), yourself or others (`userIds`).
- `set_note_reminder`: set a reminder, or remove one.
- `list_deleted_documents` and `restore_deleted_document` with `kind: "notes"`: your deleted notes ([Deleted notes](#deleted-notes)).

The discussion uses `list_comments` and `add_comment` with the note's id. Versions use `get_history` and `get_revision_diff` with the note's id. Full list: [MCP tools](../reference/mcp-tools/collaboration.md#notes).

A shared note in the demo's *Clients* notebook:

```json
{ "name": "write_note", "arguments": {
  "title": "Call with Acme",
  "body": "- Brand guide next week\n- Weekly check-in on Thursdays",
  "visibility": "shared",
  "notebook": "notebook-clients" } }
```

A cover and properties. First upload the cover with `private: true`, so the file is as private as the note:

```json
{ "name": "upload_asset", "arguments": {
  "url": "https://example.com/whiteboard.jpg", "private": true } }
```

Then set it on the note, with the note's id from `write_note` and the file's id from the upload:

```json
{ "name": "update_note", "arguments": {
  "id": "note-…",
  "icon": "🤝",
  "cover": "private-image-…",
  "properties": [
    { "name": "Client", "kind": "text", "value": "Acme Corp" },
    { "name": "Status", "kind": "select", "value": "Follow-up", "options": ["Follow-up", "Done"] },
    { "name": "Next call", "kind": "date", "value": "2026-12-10" }
  ] } }
```

A property is `{ name, kind, value?, options?, to? }`. The value matches the kind:

- `text`, `url`, `select`: a string.
- `person`: a user id.
- `number`: a number.
- `checkbox`: `true` or `false`.
- `date`: `YYYY-MM-DD`.
- `multiSelect`: a list of strings.
- `relation`: a list of document ids.

`null` for `icon`, `cover` or `properties` removes them.

## HTTP API

The routes are under `/p/<project>/v1/notes/<dataset>`. See [HTTP API: Notes](../reference/http-api/collaboration.md#notes).

List the notes you may read:

```bash
curl "$SEPARE/p/$PROJECT/v1/notes/production" \
  -H "Authorization: Bearer $TOKEN"
```

Write a shared note:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/notes/production" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "title": "Launch checklist", "body": "- Images\n- Captions", "visibility": "shared" }'
```

Give it an icon and a property. `$NOTE` is the id from the answer above:

```bash
curl -X PATCH "$SEPARE/p/$PROJECT/v1/notes/production/$NOTE" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "icon": "🚀", "properties": [
        { "name": "Status", "kind": "select", "value": "Planned", "options": ["Planned", "Done"] } ] }'
```

The document routes (`/data/mutate`, `/data/actions`) refuse notes and notebooks with `403 notes_api_only`, so the rules above always hold.

## How notes are stored

Notes and notebooks are documents of two built-in private types, `separe.note` and `separe.notebook`, in the dataset.

- They are not part of your schema: the schema editor, `GET …/schema`, typegen and `get_schema` never list them.
- They are in no GROQ result, for anyone. Read them with the notes routes and tools.
- Reading one by id (`/data/doc`, history, revisions) follows the rules above.
- A note has a title, a rich-text body, an icon, a cover, its own properties (`extraProperties`), a notebook, its visibility, a pin, its author and its links. The icon, the cover and `extraProperties` are the built-in fields of `editor: { icon: true, cover: true, extraProperties: true }`, as on a Notion-style page type.
- A notebook has a title, a description and an icon.

Subscribers, reminders and the notes' notifications are kept in the server's database, not in the note.

Files you add to a note, its cover included, are private files. Only people who may read the note read them, on every path: GROQ, documents by id, signed URLs, the media tools, **Media › Attachments** (under **Private document files**). Admins do not read the files of other people's personal notes either. They count toward the project's storage, and the orphans report never counts them while a note, its history or the Trash uses them.

## Exports, backups and copies

Personal notes stay their author's in everything a person can take out of the server. Copies the server keeps for itself hold everything.

- **Server backups** (Server admin › Backups, the instance admin) keep everything: notes, notebooks, subscribers, reminders and notifications.
- **Snapshots** hold every note and notebook, personal ones included, so a **restore** brings a dataset back complete. Subscribers and reminders are per-person state in the server's database: a restore does not bring them back.
- **Snapshot downloads** by a project admin leave out other people's personal notes and the files only those notes use (the activity event `snapshot.download` counts them in `personalNotesLeftOut`). Only the instance admin downloads a snapshot with every personal note, as with server backups.
- **Dataset copies**, **promotions** and **copies to another server** carry notes and notebooks like other private documents.
- **Dataset exports** include notes only as the caller may read them: shared notes, and the caller's own personal notes. An admin's export leaves out other people's personal notes.
- **Archive imports** write notes as the archive holds them, but never change who wrote a note that exists: an existing note keeps its author.
- A deleted note is in the project's Trash until the Trash empties (Settings › Data retention): **Trash › Notes**, for its author ([Deleted notes](#deleted-notes)). Its files stay its author's while it is there.

## Agents that wait for approval

When an agent's policy holds a note tool for a person (in the Inbox), the held call can carry the note's text:

- A held call on a personal note, or one that writes a personal note, is visible only to the agent that asked and to the note's author. Only the author approves or rejects it.
- Held calls on shared notes follow the usual rule: people who may read the dataset see them; people who may do the same themselves decide them.

## Deleted accounts

When an account is deleted (Server admin › Users), its personal notes go with it, in every project:

- the notes, live and in the Trash, and their history;
- the private files only those notes use;
- their discussions, subscribers, reminders and notifications.

Shared notes stay: they belong to the project. Their author shows as **Former member**, like everything else a deleted account wrote. The activity log records `notes.erased` with a count and no titles.

## Activity

Shared notes record events in the activity log. Personal notes record none: not their changes, reminders or comments.

- `note.created`, `note.updated` (saves in a row are one event), `note.deleted`, `note.restored`, `note.purged`
- `note.shared`, `note.made_personal`, `note.pinned`, `note.unpinned`, `note.moved`, `note.linked`
- `note.subscribers_added`, `note.subscribers_removed`, `note.reminder_set`, `note.reminder_removed`, `note.reminder_sent`
- `notebook.created`, `notebook.updated`, `notebook.deleted`

## Deleted notes

Deleting a note moves it to the project's [Trash](drafts-and-publishing/trash.md#comments-notes-and-discussions).

- **Trash › Notes** lists the notes you deleted. A project admin also sees deleted shared notes. Someone else's personal note never shows there, not even to an admin.
- **Restore** brings a note back with its links. Its cancelled reminders stay cancelled. **Undo** in the message after a delete does the same.
- A deleted note stays in the Trash as long as revision history (**Settings › Data retention**).
- **Delete forever** (the bin button on its row) deletes it at once, with its earlier versions and the files only it used. It cannot be restored. Its author can do it, and a project admin for a shared note.

Over the API, with the note's id as `$NOTE`:

```bash
# Restore
curl -X POST "$SEPARE/p/$PROJECT/v1/trash/production/restore" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{ \"kind\": \"notes\", \"id\": \"$NOTE\" }"

# Delete forever (in a Studio session)
curl -X POST "$SEPARE/p/$PROJECT/v1/trash/production/purge" \
  -b cookies.txt -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d "{ \"kind\": \"notes\", \"id\": \"$NOTE\" }"
```

Agents use `restore_deleted_document` with `kind: "notes"` and the `id`. Deleting forever is Studio only ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

## Limits

- A title: 200 characters. A body: 2,000 blocks. An icon: one emoji.
- A note: 50 properties, names up to 100 characters and unique in the note (ignoring case).
- A property: a value up to 2,000 characters, 100 options (and multi-select values) of up to 100 characters each, 50 document types for a relation. A URL property takes `http`, `https` and `mailto` links only.
- A note: 50 linked documents, 100 subscribers, 10 pending reminders (at most five years ahead).
- A dataset: 200 notebooks.
- A list: at most 200 notes per page.

## Errors

- **`422 note_icon_invalid`**: the icon of a note or notebook is not exactly one emoji.
- **`422 note_cover_invalid`**: the cover is not an image you may use (missing, not an image, or another person's private file).
- **`422 note_properties_invalid`**: the properties are not a list, a name is missing or used twice, a kind is unknown, or a property is too large ([Limits](#limits)). A value that does not fit its kind fails validation (`422`, with the property's path).
- **`422 note_file_invalid`**: the note, or a version you restore, uses a private file that is neither your upload nor one you may read.
- **`409 private_file_exists`**: a private upload has the same bytes as another person's private file.

See [HTTP API: Note error codes](../reference/http-api/error-codes/collaboration.md#note-error-codes).
