---
updated: 2026-12-22
---

# Error codes: comments, discussions, notes and the Inbox

The error codes of comments, discussions, notes and the Inbox.

Every code, with the page it is on, is listed on [Error codes](../error-codes.md). Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../../http-api.md) page.

**On this page**

- [Comment error codes](#comment-error-codes)
- [Discussion error codes](#discussion-error-codes)
- [Note error codes](#note-error-codes)
- [Inbox error codes](#inbox-error-codes)

## Comment error codes

[Comments](../collaboration.md#comments) lists the routes.

- **`403 comments_forbidden`**: the caller lacks `content:read` in the dataset, or is a project token without `content:write` (a website's read token). Use a person's credential or a token with `content:write`.
- **`403 comments_see_as`**: a write while the session sees the Studio as another user. Exit the mode first.
- **`403 comments_people_only`**: reactions or notifications asked for by a project token. They belong to a person.
- **`422 comments_not_enabled`**: the document's type has no comments: a form type, or `options.comments: false`.
- **`404 comment_not_found`**: no such comment in the dataset, or the caller may not read its document, or the document is in the Trash.
- **`403 comment_not_yours`**: an edit of someone else's comment (nobody edits another person's comment), or a trash or restore by someone who is neither the author nor an admin.
- **`409 comment_trashed`**: an edit or a trash of a comment that is in the Trash. Restore it first.
- **`409 comment_not_trashed`**: a restore of a comment that is not in the Trash.
- **`422 mention_not_allowed`**: a mention of someone who is not a project member who may read the document. `details.userIds` names them; `…/people` lists who you may mention.
- **`422 too_many_mentions`**: more than 20 people mentioned in one comment.
- **`422 comment_too_long`**: the text is over 10,000 characters.
- **`422 invalid_anchor`**: `anchor.field` is not a field path of the type, `anchor.block` is not a key, or a block without its field.
- **`409 too_many_comments`**: the document already has 2,000 comments, trashed ones included.
- **`429 comment_rate_limited`**: the author wrote 30 comments (and discussion posts) in this project in the last 10 minutes, uploaded 60 attachments, or added 120 reactions. `details.retryAfterSeconds` says how long to wait.
- **`409 comment_purged`**: a restore of a first comment an admin deleted for good (its place in the thread is kept, its text is gone).
- **`413 comment_attachment_too_large`**: a file over the server's limit (25 MB by default; `details.maxBytes`). Compress it or share a link.
- **`415 comment_attachment_type`**: a kind of file comments do not take (detected from the bytes): an executable, HTML, XML, a script, audio or video; or a kind the server does not allow (`details.kinds` lists the allowed ones). `details.mimeType` names it.
- **`422 comment_attachment_limit`**: more files on one comment than the server allows (10 by default; `details.max`).
- **`404 comment_attachment_not_found`**: no such attachment, or not yours to send or remove (an upload belongs to its uploader and its dataset), or one you may not read.
- **`429 comment_attachments_pending`**: you hold 30 uploads not sent with a comment. Send or remove them.
- **`422 invalid_reaction`**: a reaction that is not one emoji.
- **`422 too_many_reactions`**: the comment already has 20 different emoji. React with one of them.

## Discussion error codes

[Discussions](../collaboration.md#discussions) lists the routes.

- **`403 discussions_forbidden`**: the caller lacks `discussions:read`, writes without `discussions:write`, or is a project token without `discussions:write` (a website's read token). Use a person's credential or a token with `discussions:write`.
- **`403 discussions_see_as`**: a write, or a follow, while the session sees the Studio as another user. Exit the mode first.
- **`403 discussions_moderation`**: pinning, locking, categories, or someone else's post or discussion, by a caller who is not a project admin.
- **`403 discussion_not_yours`**: a rename, a category change, the answer or a trash by someone who is neither the author nor an admin.
- **`404 discussion_not_found`**: no such discussion in the project, or it is in the Trash ([Trash](../documents.md#comments-notes-and-discussions-in-the-trash)).
- **`404 discussion_post_not_found`**: no such post, or its discussion is in the Trash, or the post belongs to another discussion.
- **`404 discussion_category_not_found`**: no such category. `GET …/discussions/categories` lists them.
- **`409 discussion_category_exists`**: a category of that name exists (names are compared without case).
- **`409 too_many_categories`**: the project has 50 categories.
- **`409 too_many_discussions`**: the project has 10,000 discussions, trashed ones included.
- **`409 discussion_locked`**: a reply, an edit of a post, or a new title, category or answer in a locked discussion, by someone who is not a project admin.
- **`409 discussion_first_post`**: a trash of the first post. Move the discussion to the Trash instead.
- **`409 discussion_not_trashed`**: a restore of a discussion that is not in the Trash.
- **`422 discussion_answer_first_post`**: the first post marked as the answer. Mark a reply.
- **`422 discussion_title_too_long`**: a title over 200 characters.

Posts reuse the [comment error codes](#comment-error-codes): `comment_not_yours`, `comment_trashed`, `comment_not_trashed`, `comment_purged`, `comment_too_long`, `too_many_comments` (2,000 posts per discussion), `mention_not_allowed`, `too_many_mentions`, `comment_rate_limited`, `invalid_reaction`, `too_many_reactions`, `comments_people_only` (following, read state and reactions for a project token) and the `comment_attachment_*` codes.

## Note error codes

[Notes](../collaboration.md#notes) lists the routes.

- **`403 notes_forbidden`**: the caller lacks `content:read` in the dataset, or is a project token without `content:write` (a website's read token).
- **`403 notes_api_only`**: a document route (`/data/mutate`, `/data/actions`, an import) tried to write a note or a notebook. Use the notes routes or tools.
- **`403 notes_see_as`**: a write while the session sees the Studio as another user.
- **`403 notes_people_only`**: a project token followed or unfollowed a note for itself. Only people follow notes; pass `userIds`.
- **`404 note_not_found`**: no such note, or a personal note of someone else.
- **`404 notebook_not_found`**: no such notebook in the dataset.
- **`403 note_read_only`**: an edit, a reminder or a subscriber change without edit access to the note.
- **`403 note_not_yours`**: sharing, making personal or deleting a note that is not yours (deleting a shared note: its author or a project admin).
- **`403 notebook_not_yours`**: deleting a notebook as neither a project admin nor who created it.
- **`400 note_needs_person`**: a project token without a person wrote a personal note. Pass `"visibility": "shared"`.
- **`422 note_copy_target`**: the type to copy a note into is missing, is not a page type (a page tree or the Notion-style editor), has no rich text field, or the credential cannot read it.
- **`409 note_copy_personal`**: a copy of a personal note without `personal: true`. Others may read the page; ask the author first.
- **`409 note_copy_does_not_fit`**: the page type does not take everything in the note. `details.page.leftOut` lists it; pass `leaveOut: true` to copy without it.
- **`409 notebook_exists`**: a notebook with that name exists.
- **`422 note_title_too_long`**: a title over 200 characters.
- **`422 note_link_invalid`**: a link (or a relation property) to a document that does not exist or that you may not read, or to a note, an asset or a form submission.
- **`422 note_icon_invalid`**: the icon of a note or a notebook is not exactly one emoji (no text, markup or format characters).
- **`422 note_cover_invalid`**: the cover is not an image asset id or image value, or names no image you may use (missing, not an image, or another person's private file).
- **`422 note_properties_invalid`**: `properties` is not a list, has more than 50 items, or an item lacks a name, repeats one (ignoring case), has an unknown kind, or is too large (a value over 2,000 characters, more than 100 options or multi-select values, an option over 100 characters, more than 50 `to` types). `details.index` names the item. A value that does not fit its kind is a validation error of the write.
- **`422 note_file_invalid`**: the note (anywhere in it) or a restored version uses a private file that is neither your own upload nor one you may read where something already uses it.
- **`422 note_subscriber_invalid`**: a subscriber who may not read the note. `details.userIds` names them; a personal note has its author only.
- **`422 too_many_links`**: more than 50 linked documents.
- **`422 too_many_subscribers`**: more than 100 subscribers.
- **`422 too_many_notebooks`**: more than 200 notebooks in the dataset.
- **`422 too_many_reminders`**: more than 10 pending reminders on a note.
- **`422 reminder_in_past`**: a reminder for a time that has passed.
- **`422 reminder_too_far`**: a reminder more than five years ahead.
- **`404 reminder_not_found`**: no such reminder on the note.

## Inbox error codes

The [Inbox](../collaboration.md#inbox) and the approval rules ([Approvals](../../../guides/approvals.md#approval-rules)).

- **`403 inbox_people_only`**: a project token asked for an Inbox, its state or a saved view subscription. They belong to a person: use a Studio session, a personal agent token or an OAuth connection.
- **`400 invalid_snooze`**: `snoozeUntil` is not an ISO date and time, is in the past, or is more than a year ahead. Send `null` to wake an item.
- **`400 invalid_approval_rules`**: an approval rule is not valid. `details.field` names it (`rules[0].count`, `rules[1].id`, …), and the hint says what fits.
- **`409 already_approved`**: you approved this task already; it waits for another approver.
- **`403 approval_rule_forbids`**: an approval rule names other approvers for this task. The hint names them.
- **`403 review_own_change`**: you changed the draft, so somebody else approves it ([Who counts as an author](../../../guides/approvals.md#who-counts-as-an-author)).
- **`409 review_required`**, **`403 review_exception_forbidden`**, **`400 review_reason_required`**, **`409 review_nothing_to_publish`**, **`409 review_not_needed`**: the [review before publishing](../../mutations-and-actions.md#errors).

