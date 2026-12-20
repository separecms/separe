---
updated: 2026-12-20
---

# Access control: sharing and locking a document

Restrict one document to the people you choose, like a private page in Notion. Everyone else in the project, whatever their role, does not see it anywhere: not in lists, search, the page tree, references, history, activity, notifications or answers of the AI assistant.

Or lock it: everyone still sees it by their role, but only the people you choose change it, like a Google Doc that others can only view. A finished policy, a page legal signed off, the guide one team owns.

Roles and private types are on [Access control](../access-control.md) and [Private types, datasets and documents](private-content.md).

**On this page**

- [Share a document](#share-a-document)
- [Lock a document](#lock-a-document)
- [General access](#general-access)
- [Levels](#levels)
- [Who may share](#who-may-share)
- [Page trees](#page-trees)
- [What restricted means](#what-restricted-means)
- [What locked means](#what-locked-means)
- [For agents](#for-agents)
- [How it works](#how-it-works)
- [Limits](#limits)

## Share a document

1. Open the document.
2. Choose **Share** in the editor's header (the people icon). The Share dialog opens.
3. On its **People** tab (next to **Preview link**, [Preview links](../preview-links.md)), choose **Restrict to chosen people**. You get full access, and the document becomes private.
4. Find people by name or email, pick their level, and choose **Add**.

The header shows **Restricted**, and the lists mark the document with the same icon.

To change a level, pick another one next to the person. To take someone off, choose the cross. **Open to all members** lifts the restriction. The document stays private until someone makes it public.

Only documents that can be private can be restricted: documents of a private type, or of a type with per-document visibility (`perDocumentVisibility: true`). Files, notes, templates and form submissions have their own rules.

## Lock a document

1. Open the document.
2. Choose **⋯ › Lock editing** in the editor's header (or **Lock editing** in the command palette).

You get full access, and everyone else keeps reading it. The header shows **Locked** with who may edit, for example **Locked · Mira and 2 others can edit**, and the lists and the page tree mark the document with a lock.

To let someone edit it, open **Share**, find them and add them with **Can edit**. To unlock it, choose **⋯ › Unlock**. The confirmation names who edits it again.

Any document can be locked, of any type, public or private. Files, notes, templates and form submissions cannot.

## General access

**General access** in the Share dialog says what everyone in the project who is not on the list may do:

- **Restricted:** nothing. Only the people on the list and project admins open it.
- **Can view:** everyone reads it by their role. Only the list with **Can edit** or **Full access**, and project admins, change it. The document is locked.
- **Can comment:** the same, and everyone may also comment.

A document without a list is open: everyone reads and edits it by their role. **Open to all members** (restricted) and **Unlock** (locked) remove the list.

Changing the general access needs full access and `content:publish` on the type. **Restricted** needs a type that can be private, and makes the document private.

## Levels

- **Can view:** reads the document and its comments.
- **Can comment:** reads it and writes comments.
- **Can edit:** changes its content and publishes it, as far as the person's role allows.
- **Full access:** also changes who has access.

A level never adds a permission the person's role lacks. A viewer with **Can edit** still cannot edit. On a locked document, a person on the list has the higher of their level and the general access.

**Project admins always have full access.** That includes organization administrators and instance admins. They see every restricted document and may change its list.

## Who may share

- **Restricting or locking a document** needs `content:publish` on its type. You must be a person (a session, or an agent credential that acts for you) or a project admin.
- **Changing the list** (adding, removing, changing a level or the general access, opening or unlocking the document) needs **Full access**.
- **The last person with full access** cannot be removed, except by a project admin.
- **People you add** must be members who read the dataset and the document's type.

A project token without a person never reads a restricted document, never edits a locked one, and cannot share or lock one. An agent that acts for a person (a personal agent token, an OAuth grant) reads and edits exactly what that person does.

## Page trees

In a page tree, the pages below a restricted page are restricted to the same people, and the pages below a locked page are locked the same way. The Share dialog of such a page says so and links to the page that decides.

- **Restricting or locking a page below** gives it its own list, starting with the people it inherits.
- **Moving a page out** of a restricted or locked section changes who may read or change it, so it needs full access. A moved draft stays restricted until it is published.
- **A new page in a locked section,** or a page moved into one, needs **Can edit** on the section.
- **A page made public** below a restricted page leaves the restriction, so it needs full access too.

## What restricted means

- **For people not on the list:** the document does not exist. Opening it answers `404`, lists and counts leave it out, references to it show no title, search finds nothing, and the Trash, the activity log and the Inbox do not mention it.
- **Always private:** a restricted document never reaches the website, feeds, sitemaps, `llms.txt` or anonymous readers. Making it public is refused with `409 restricted_document_public`.
- **Every version:** the list belongs to the document, not to a version. Drafts, published versions, versions in releases, revisions and Trash items all follow it, and restoring an old revision does not change it.
- **Copies:** a duplicate, a translation or a page made from it is restricted to the same people. When a page tree is copied as a whole (pages made from a template), the pages below the copied root follow it, as the pages below the source followed theirs; a page with a stricter list of its own keeps it.
- **Templates:** a restricted page, or a page with restricted pages below it, is never saved as a template, because a template is for everyone who creates documents of the type. Saving one answers `409 restricted_document_template`. Open the page first, or save the template without its pages (`children: false`). A locked page can be saved as a template; the template is not locked.
- **Knowledge entries** written from restricted documents are read only by the people who may open every restricted document they cite (`citations` and `builtFrom`, in any dataset of the project). Everyone else gets nothing, as for the documents themselves. The people on those lists may also edit the entry. Opening the cited document opens its entries. Citing a restricted document you may not open answers `404 not_found`. Locked documents change nothing for their entries.
- **Comments:** people on the list with **Can view** read the discussion. Commenting, replying, reacting and resolving a thread need **Can comment**.
- **Releases:** a release counts only the documents you may open. Publishing, scheduling, archiving or reverting a release that holds documents you may not open is refused with `403 release_hidden_documents`. The error gives how many documents, never which. Its validation report says the same. Someone who may open every document of the release, or a project admin, publishes it.
- **Agents:** an agent's run never reads or changes more restricted or locked documents than the person who started it, whatever the agent's role. Run logs of automations show a restricted document's title as `[restricted document]` to people who may not open it, and the runs it started without its id.
- **Notification channels** (Slack, email, signed webhooks of the Notifications module) never carry a restricted document, even for rules that include private content.
- **Preview links** never show a restricted document: a link opens for anyone who has it. Making one answers `403 sharing_forbidden` below full access, and `400 invalid_preview_link` with it.
- **Dataset copies and promotions** keep the restriction: the copied documents stay restricted to the same people, and the dry run counts them.
- **Snapshots** hold the lists of the restricted and locked documents, inherited ones too. A restore into a new dataset, or a copy to another server, gives each restored document its list before the document is written, and the dry run counts them (`access` in each dataset's result). On another server, people are found by their email; people without an account there are left out (`dropped`). A restore into the same dataset brings back the list of a document that is gone, and leaves the lists of the documents that are there as they are now.
- **Anyone with `content:publish`** on a type can restrict a document of it they can read, including someone else's. They then decide who else opens it; project admins can always change that.
- **Schema changes** that would open restricted documents are refused with `409 restricted_documents_in_type` (making the type always public, or removing its page tree).

## What locked means

- **Reading is unchanged.** Lists, search, the page tree, references, history, the website and the API show a locked document to everyone exactly as without a lock. A lock never makes a document private or public.
- **Every write is refused** for people who may not edit it, with `403 document_locked`: edits, publishing, unpublishing, deleting, discarding a draft, restoring from history or the Trash, document actions, bulk actions, imports, copies over its id, release versions and schedules. Dry runs say so too. The error names your level and how to get access.
- **The editor is read-only** for them, with a line that says who may edit, instead of saves that fail.
- **Comments:** with **Can view** everyone reads the discussion; with **Can comment** everyone may also comment.
- **Tokens and agents:** a token without a person never edits a locked document. An agent that acts for a person edits it only when that person may. An agent that may not edit it gets `document_locked`, like any other refusal, and leaves the change to a person.
- **Releases:** adding a locked document to a release, and publishing or scheduling a release that holds one, needs **Can edit** on it.
- **Schedules:** scheduling a locked document needs **Can edit**. When the schedule runs, the person who made it must still be allowed to edit it; otherwise the schedule fails and they get the failure notice. Scheduled releases follow the same rule for the person who scheduled them.
- **Copies:** a duplicate or a translation of a locked document is not locked: its maker edits it.
- **Dataset copies, promotions, snapshot restores and copies to another server** keep the lock, like a restriction.
- **Preview links** work as for any document.

## For agents

Three MCP tools, in the `collaboration` toolset:

- **`get_document_access`**: who may open and change a document, and at which level (`locked`, `canEdit`). Without `id`: the restricted and locked documents you may open.
- **`share_document`**: restrict a document (`restricted: true`) or lock it (`generalAccess: "view"` or `"comment"`), and add people at a level.
- **`unshare_document`**: take people off the list, or remove it (`open: true`): open a restricted document, unlock a locked one.

Both writes take `dryRun: true`. Restrict a document and invite an editor:

```json
{ "id": "pay-review", "restricted": true, "add": [{ "user": "mira@example.com", "level": "edit" }] }
```

Lock a page so that only Mira and you edit it:

```json
{ "id": "travel-policy", "generalAccess": "view", "add": [{ "user": "mira@example.com", "level": "edit" }] }
```

The dry run of an unlock (`unshare_document { id, open: true, dryRun: true }`) answers `editBack`: who edits the document again.

The HTTP routes are in the [HTTP API reference](../../reference/http-api/documents.md#document-access).

## How it works

One rule decides every read and every write: the content views (`ContentViews.canRead`, `src/content/views.ts`) ask the sharing service (`src/sharing/service.ts`) for each document. Every reader goes through that rule:

- GROQ, document routes, lists, views and boards;
- references, backlinks and history;
- the page tree;
- MCP tools and the AI assistant's context;
- exports, live updates and presence.

Paths that read the database directly leave out the caller's hidden documents themselves:

- search, with its totals, facets, typo corrections and query cache;
- the Trash;
- the activity log, its live stream and the organization overview;
- notification channels, email digests, Tasks and run logs;
- file usage, preview links and knowledge base sources.

The query cache keys each reader's view by the set of documents it may not read.

The website and every public path never see a restricted document because it is always private.

Every write goes through the write pipeline (`src/content/write.ts`), which asks the same service whether the caller may edit each document it changes. Releases, schedules and comments ask it before they act; the scheduler checks the person who made the schedule.

The list is stored per document in two tables (`restricted_documents`, with the general access, and `document_access`), not in the document. Who may read a document is never a field an editor could change by accident or with a restore.

## Limits

- People only: roles, groups and guests without an account cannot be on a list yet.
- A lock holds for one dataset: a document with the same id in another dataset has its own list.
- A preview link cannot show a restricted document.
- The Trash keeps a deleted document's list until it is purged.
- Ids are unique in a dataset. Creating a document with an id that is taken, or placing a page under a page you may not open, is refused, which tells that the id exists. Every other route answers an id you may not open exactly as a missing one. Give sensitive pages generated ids, which is the default.
- A webhook that sends private content sends restricted documents too. Webhooks are set up by admins.
