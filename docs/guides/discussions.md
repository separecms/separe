---
updated: 2026-12-22
---

# Discussions

Talk with your team in one place per project: announcements, questions, ideas and decisions that belong to no single document. A discussion has a title and a first post, then replies. To discuss one document, use [Comments](comments.md).

Discussions are private to the project's team and never part of the content. Websites, GROQ queries, exports, webhooks and the public API never see them.

Discussions are a part of the [Workspace module](../self-hosting/modules.md#workspace-workspace-on-by-default), on by default. They do not need Comments. The demo has six discussions ([What the demo shows](../getting-started/demo/what-the-demo-shows.md)).

**On this page**

- [Turn discussions on](#turn-discussions-on)
- [The discussion list](#the-discussion-list)
- [Start a discussion](#start-a-discussion)
- [Reply](#reply)
- [Mentions, formatting, files and reactions](#mentions-formatting-files-and-reactions)
- [Categories](#categories)
- [Pin, lock and mark the answer](#pin-lock-and-mark-the-answer)
- [Follow, unread and notifications](#follow-unread-and-notifications)
- [Waiting for me](#waiting-for-me)
- [Edit and delete](#edit-and-delete)
- [Who can do what](#who-can-do-what)
- [Agents](#agents)
- [Discussions over HTTP](#discussions-over-http)
- [Activity](#activity)
- [Trash and retention](#trash-and-retention)
- [Backups, restores and exports](#backups-restores-and-exports)
- [Limits](#limits)
- [Errors](#errors)

## Turn discussions on

Discussions are on for a new server. An instance admin turns them off, or on again, for the server:

```bash
npx separe-server instance off workspace.discussions
```

In the Studio: **Server admin › Modules & plugins**, the row **Discussions** under **Workspace**. An organization or a project can turn them off for itself ([Turn modules on or off](../self-hosting/modules.md#turn-modules-on-or-off)).

While they are on, every member with `discussions:read` (every built-in role has it) sees **Discussions** in the project sidebar, under **Work**.

## The discussion list

Open **Discussions** in the sidebar. The number next to it counts the discussions you have not read.

- **Pinned discussions** come first, then the rest by newest activity.
- Each row shows the title, the category, who wrote in it, the number of replies, and whether it is answered, locked or unread.
- **Filters:** All, Unread, Mine (you started it or wrote in it), Following, Answered, Unanswered (open, no answer marked and no reply from anyone but its author) and Waiting for me, each with its count. A filter with no discussions is not offered.
- **Category:** pick one to see only its discussions, or the ones without a category.
- **Search:** finds words in titles and in the text of posts, in any case. It lists at most 500 discussions; add words to narrow it.

**⌘K** offers **Discussions** and **New discussion** too.

A link to the list, and to one discussion:

```text
/admin/p/<project>/production/discussions
/admin/p/<project>/production/discussions/dsc_…
```

## Start a discussion

1. Open **Discussions** and select **New discussion**.
2. Write a title (at most 200 characters) and the first post.
3. Pick a category, when the project has some.
4. Send it.

You follow the discussion you started. People you mention in the first post are notified.

## Reply

Open a discussion. The title and the first post are at the top, then the replies, numbered **#1**, **#2** and on. The composer is at the end.

- Write your reply and send it. You then follow the discussion, unless you unfollowed it before.
- Everyone who follows the discussion is notified, and so is everyone you mention.
- A **locked** discussion takes no new replies, except from project admins.

The right column shows the category, the followers, and for admins the **Pinned** and **Locked** switches. **History of changes** lists who started, replied, edited, moved and moderated the discussion (never the texts).

## Mentions, formatting, files and reactions

Posts use the comment editor, so they work like [comments](comments.md):

- **Mentions:** type `@` and pick a person. The list holds only people who may read the project's discussions. A mention of anyone else is refused (`422 mention_not_allowed`). In the stored text a mention is `<@user id>`. Agents may also write `@[Name](user:<id>)`, the mention of page text and notes.
- **Formatting:** the same small Markdown subset as comments: bold, italic, code, links, lists, quotes and document links ([Formatting](comments.md#formatting)).
- **Files:** pick, drop or paste them. At most 10 files per post, 25 MB each, of the kinds comments take ([Attachments](comments.md#attachments)). They are private files of the post, never media library assets.
- **Reactions:** select the smiley under a post. Reactions notify nobody ([Reactions](comments.md#reactions)).

## Categories

Categories sort the discussions, such as Announcements, Questions and Ideas. A project starts with none. Project admins manage them with **Categories** on the Discussions screen.

- Project admins create, change and delete them: a name (at most 60 characters), a description, a colour and a position.
- Names are unique in the project, whatever the case.
- Deleting a category keeps its discussions. They stay without a category.
- The author of a discussion, or an admin, moves it to another category.

Over HTTP:

```http
POST /v1/projects/:projectId/discussions/categories
Content-Type: application/json

{ "name": "Questions", "description": "Ask the team", "color": "blue", "position": 1 }
```

The colours are `gray`, `blue`, `green`, `amber`, `red`, `purple`, `pink` and `teal`.

## Pin, lock and mark the answer

**Pin** keeps a discussion at the top of the list.

**Lock** closes it: no new replies, no edits of posts, and no new title, category or answer. Project admins still can. Anyone else gets `409 discussion_locked`.

Both are moderation:

- Only project admins pin and lock (`403 discussions_moderation` for anyone else).
- An AI agent never pins or locks on its own. The call always waits for a person ([Agents](#agents)).

**Mark as answer** on a reply shows that it answers the question:

- The author of the discussion, or an admin, marks it. Marking another reply moves the answer.
- Only a reply can be the answer, never the first post (`422 discussion_answer_first_post`).
- The discussion then counts as **Answered**. A reply moved to the Trash stops being the answer.

## Follow, unread and notifications

**Follow** a discussion to hear about every new reply, and **Unfollow** to stop. The buttons are in the right column, with the list of **Followers**. A [note's](notes.md#subscribers) followers show in the same block.

- You follow the discussions you start and the ones you reply in. Once you unfollow, a later reply of yours does not follow it again.
- You follow a discussion when a post mentions you, also a post edited to add you. This works after an unfollow too: a mention asks for your attention.
- Anyone who may read discussions can follow, viewers included.

The mention notification covers the post that mentions you. Later replies reach you as a follower.

**Unread.** A discussion is unread when there was activity since you last opened it or wrote in it. Opening it marks it read, with its notifications in the Inbox.

The [Inbox](inbox.md) lists:

- **Mentions:** someone mentioned you in a post. A mention also waits in **Needs you**, and counts on the bell, until you open it.
- **Replies:** a new reply in a discussion you follow, in **Updates**.

You never get a notification for your own post, and a notification disappears when you can no longer read discussions.

**Emails.** A mention or a reply also sends an email:

- At most one per person and discussion in 15 minutes, and at most 5 from one person to another in 15 minutes (comment emails included). The rest stay in the Inbox.
- The subject names who wrote and the project. The body names the discussion. The email never holds the post's text or its files.
- Turn them off in **Account › Notifications**: **Discussion replies** and **Discussion mentions** (kinds `discussions.reply` and `discussions.mention`). This works while the module is off too.
- **Send: In the daily digest** collects them into one email a day ([Daily digest](../reference/emails.md#daily-digest)).

## Waiting for me

The **Waiting for me** filter lists the discussions where someone waits for your answer. A discussion waits for you when:

- **You are mentioned** in a post by someone else, and you have posted nothing since, or
- **You started it**, and the newest post is someone else's.

Answered and locked discussions never wait. Replying takes a discussion off the list. The oldest waiting comes first.

Agents ask the same:

```json
{ "name": "list_discussions", "arguments": { "filter": "waiting" } }
```

Each discussion in the answer has `waiting: { reason, commentId, excerpt, at }`.

## Edit and delete

- **Edit:** only your own posts. Nobody edits someone else's post, admins included. New mentions in an edit are notified.
- **Rename** a discussion: its author or an admin.
- **Move a reply to the Trash:** your own replies. Admins may move anyone's reply to the Trash.
- **Move a discussion to the Trash:** its author or an admin, with **Move to Trash** in the right column. Its posts and files go with it. The first post cannot be trashed alone (`409 discussion_first_post`).
- **Restore:** the author or an admin brings a discussion or a reply back from **Trash › Discussions**, the project's one [Trash](drafts-and-publishing/trash.md#comments-notes-and-discussions). **Undo** in the message after a move to the Trash does the same.
- **Delete forever:** the same people delete a discussion (with every reply and their files) or a reply for good, with the bin button in **Trash › Discussions**. It cannot be restored, not even from a snapshot.

## Who can do what

Two permissions decide it: `discussions:read` and `discussions:write`.

- **Owner, admin, developer, editor and contributor** have both: they read, start, reply, react and follow.
- **Viewer** has `discussions:read`: it reads and follows, but does not post.
- **Custom roles and tokens** can grant either one. `discussions:write` includes `discussions:read`.

Who never reads discussions:

- **Anonymous callers:** `401`.
- **A project token without a person** (no agent credential of a person) unless it has `discussions:write`. So a website's read token gets `403 discussions_forbidden`, even though the viewer role reads them.

Other rules:

- Moderation needs a project admin: pin, lock, categories, and trashing other people's posts and discussions.
- Discussions are project-wide. A dataset or type scope does not hide them.
- Each person writes at most 30 posts in 10 minutes per project, comments included.
- "See as another user" reads discussions but writes nothing (`403 discussions_see_as`).
- A deleted account shows as **Former member**, as in [comments](comments.md#people-who-leave).

See [Permissions: discussions](../reference/permissions.md#discussions).

## Agents

The MCP tools are offered while the module is on, in the toolset `collaboration` (not core). Load it in the MCP URL:

```text
https://cms.example.com/mcp?toolsets=core,collaboration
```

The tools:

- `list_discussions`: the list, with `filter`, `category`, `q` and `categories: true` (adds the categories).
- `get_discussion`: one discussion with its numbered posts. `people: true` adds who you may mention, and `history: true` its activity.
- `start_discussion`: a title and a first post, with `categoryId` and `attachments`.
- `reply_to_discussion`: a reply, with `attachments`.
- `update_discussion`: the title, the category, the answer (`answerId`), `pinned` and `locked` (admins), and `trash: true`. With `postId` it changes one post: edit your own (`body`, `attachments`), trash a reply (`trash: true`), or react (`react`, `unreact`).
- Follow or unfollow, for the agent's person: `call_api` `POST /v1/projects/<project>/discussions/<id>/follow` with `body: { following }`.
- **The Trash** uses the trash tools with `kind: "discussions"`: `list_deleted_documents` and `restore_deleted_document`. Deleting for good is Studio only (the author or an admin).

For example, an agent asks the team a question:

```json
{
  "name": "start_discussion",
  "arguments": {
    "title": "Which time zone do scheduled posts use?",
    "body": "The calendar shows Berlin time. <@usr_…>, is that right for the newsletter?",
    "categoryId": "dcat_…",
    "dryRun": true
  }
}
```

- `start_discussion`, `reply_to_discussion` and `update_discussion` take `dryRun: true`: every check runs and nothing is written.
- An agent credential that acts for a person (MCP OAuth, a personal agent token) posts as that person, and edits and trashes only that person's posts. A project token posts as itself and cannot follow or react (`403 comments_people_only`).
- Files attach as an upload id, `{ assetId }` or `{ url }`, as for comments. A URL is fetched once and counts as sending data out.

**AI agents** ([Custom AI agents](custom-agents.md)):

- Starting a discussion and replying are ordinary writes (group `content.write`). They follow the agent's autonomy and its ask-first list.
- Moderation is on the fixed floor: pinning, locking, categories and trashing other people's posts always wait for a person in **All tasks**. `update_discussion` with `pinned` or `locked` is in the policy group `admin.discussions`.
- Moving a discussion or a post to the Trash is a delete, so it waits for a person too.

See [MCP tools: discussions](../reference/mcp-tools/collaboration.md#discussions).

## Discussions over HTTP

List the unread discussions, start one and reply:

```bash
# The unread discussions
curl "$SEPARE/v1/projects/$PROJECT/discussions?filter=unread" \
  -H "Authorization: Bearer $TOKEN"

# Start one
curl -X POST "$SEPARE/v1/projects/$PROJECT/discussions" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "title": "Winter intake", "body": "Two new editors start on 2 December." }'

# Reply
curl -X POST "$SEPARE/v1/projects/$PROJECT/discussions/dsc_…/replies" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "body": "Welcome, <@usr_…>!" }'
```

Attach a file in two steps. Upload it, then send its id:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/discussions/attachments?filename=screen.png" \
  -H "Authorization: Bearer $TOKEN" --data-binary @screen.png

curl -X POST "$SEPARE/v1/projects/$PROJECT/discussions/dsc_…/replies" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "body": "See the screenshot", "attachments": ["catt_…"] }'
```

Every route is in the [HTTP API reference](../reference/http-api/collaboration.md#discussions).

## Activity

The [activity log](activity.md) records, with the discussion as the target:

- `discussion.started`, `discussion.replied`, `discussion.post_edited`;
- `discussion.updated` (a new title or category), `discussion.answered`, `discussion.unanswered`;
- `discussion.pinned`, `discussion.unpinned`, `discussion.locked`, `discussion.unlocked`;
- `discussion.trashed`, `discussion.restored`, `discussion.post_trashed`, `discussion.post_restored`, `discussion.purged`, `discussion.post_purged`;
- `discussion.category_created`, `discussion.category_updated`, `discussion.category_deleted`.

It never records the text. Discussions send no webhook: they never leave the server.

## Trash and retention

- Live discussions and posts stay until someone moves them to the Trash.
- In the Trash, their author or an admin can delete them for good at once (**Delete forever**).
- The Trash keeps them as long as revision history keeps old versions (**Settings › Data retention**, the **Trashed discussions** row, `settings.history.days`). Then the daily retention job deletes them for good, with their files, reactions and notifications, also while the module is off.
- A post deleted this way never comes back, not even from a snapshot.
- Files never sent with a post are deleted after a day.

## Backups, restores and exports

Discussions live in the server's database, not in a dataset.

**Snapshots** hold every discussion of the project: categories, discussions with their followers, and posts with their files and reactions, Trash included. The file is `snapshots/<id>/discussions.ndjson` (compressed like the documents), signed by the server in the manifest.

**A restore of whole datasets** merges the discussions back:

- Categories, discussions and posts the snapshot holds that are gone come back, with their files.
- Nothing newer is removed or changed.
- A post deleted for good never returns.
- Authors, followers and reactions come back only from a snapshot this server signed for this project. From anywhere else every author shows as **Former member**.
- A restore of selected documents (`ids`) leaves the discussions alone.
- `discussions: false` on the restore route skips them.
- A snapshot that holds no discussions leaves them as they are.

**Copy to another server** sends the discussions with the snapshot. The other server merges them like a restore, with **Former member** as the author.

**Server backups** hold them as part of the database, and their files with the media.

**Exports do not hold discussions.** A dataset or project export (`separe dataset export`, the Studio's export), CSV and a snapshot downloaded as an export never include them. Use snapshots or server backups to keep them.

See [Backups and migration: discussions](../self-hosting/backups-and-migration.md#discussions-in-a-restore).

## Limits

- A title: 200 characters.
- A post: 10,000 characters, 20 mentions, 10 files of 25 MB ([Comments: Limits](comments.md#limits)).
- A discussion: 2,000 posts, trashed ones included.
- A project: 10,000 discussions, trashed ones included, and 50 categories.
- A category: a name of 60 characters, a description of 300.
- A list: at most 100 discussions per page (50 by default). A search: 200 characters.
- Posting: 30 posts (and comments) per person in 10 minutes per project.

## Errors

- **`403 discussions_forbidden`**: no `discussions:read`, or a project token without `discussions:write` (a website's read token).
- **`403 discussions_see_as`**: a write while you see the Studio as another user.
- **`403 discussions_moderation`**: pinning, locking, categories or other people's posts by someone who is not a project admin.
- **`403 discussion_not_yours`**: a rename, a category change, an answer or a trash by someone who is neither the author nor an admin.
- **`404 discussion_not_found`**, **`404 discussion_post_not_found`**, **`404 discussion_category_not_found`**: gone, in the Trash, or never there.
- **`409 discussion_locked`**: a reply, an edit of a post, or a new title, category or answer in a locked discussion, by someone who is not a project admin.
- **`409 discussion_first_post`**: the first post moved to the Trash alone. Trash the discussion instead.
- **`409 discussion_not_trashed`**: a restore of a discussion that is not in the Trash.
- **`422 discussion_answer_first_post`**: the first post marked as the answer.
- **`422 discussion_title_too_long`**: a title over 200 characters.
- **`409 discussion_category_exists`**: a category name the project already has.
- **`409 too_many_categories`**, **`409 too_many_discussions`**: a project limit.

Posts reuse the comment codes: `comment_not_yours`, `comment_trashed`, `comment_not_trashed`, `comment_too_long`, `too_many_comments` (2,000 posts), `mention_not_allowed`, `too_many_mentions`, `comment_rate_limited`, `invalid_reaction`, `too_many_reactions`, `comments_people_only` and the `comment_attachment_*` codes. Every code is in the [HTTP API reference](../reference/http-api/error-codes/collaboration.md#discussion-error-codes).
