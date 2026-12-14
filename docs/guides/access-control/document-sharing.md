---
updated: 2026-12-14
---

# Access control: sharing a document with chosen people

Restrict one document to the people you choose, like a private page in Notion. Everyone else in the project, whatever their role, does not see it anywhere: not in lists, search, the page tree, references, history, activity, notifications or answers of the AI assistant.

Roles and private types are on [Access control](../access-control.md) and [Private types, datasets and documents](private-content.md).

**On this page**

- [Share a document](#share-a-document)
- [Levels](#levels)
- [Who may share](#who-may-share)
- [Page trees](#page-trees)
- [What restricted means](#what-restricted-means)
- [For agents](#for-agents)
- [How it works](#how-it-works)
- [Limits](#limits)

## Share a document

1. Open the document.
2. Choose **Share** in the editor's header (the people icon).
3. Choose **Restrict to chosen people**. You get full access, and the document becomes private.
4. Find people by name or email, pick their level, and choose **Add**.

The header shows **Restricted**, and the lists mark the document with the same icon.

To change a level, pick another one next to the person. To take someone off, choose the cross. **Open to all members** lifts the restriction. The document stays private until someone makes it public.

Only documents that can be private can be restricted: documents of a private type, or of a type with per-document visibility (`perDocumentVisibility: true`). Files, notes, templates and form submissions have their own rules.

## Levels

- **Can view:** reads the document and its comments.
- **Can comment:** reads it and writes comments.
- **Can edit:** changes its content and publishes it, as far as the person's role allows.
- **Full access:** also changes who has access.

A level never adds a permission the person's role lacks. A viewer with **Can edit** still cannot edit.

**Project admins always have full access.** That includes organization administrators and instance admins. They see every restricted document and may change its list.

## Who may share

- **Restricting a document** needs `content:publish` on its type. You must be a person (a session, or an agent credential that acts for you) or a project admin.
- **Changing the list** (adding, removing, changing a level, opening the document) needs **Full access**.
- **The last person with full access** cannot be removed, except by a project admin.
- **People you add** must be members who read the dataset and the document's type.

A project token without a person never reads a restricted document and cannot share one. An agent that acts for a person (a personal agent token, an OAuth grant) reads exactly what that person reads.

## Page trees

In a page tree, the pages below a restricted page are restricted to the same people. The Share popover of such a page says so and links to the page that decides.

- **Restricting a page below** gives it its own list, starting with the people it inherits.
- **Moving a page out** of a restricted section changes who may read it, so it needs full access. A moved draft stays restricted until it is published.
- **A page made public** below a restricted page leaves the restriction, so it needs full access too.

## What restricted means

- **For people not on the list:** the document does not exist. Opening it answers `404`, lists and counts leave it out, references to it show no title, search finds nothing, and the Trash, the activity log and the Inbox do not mention it.
- **Always private:** a restricted document never reaches the website, feeds, sitemaps, `llms.txt` or anonymous readers. Making it public is refused with `409 restricted_document_public`.
- **Every version:** the list belongs to the document, not to a version. Drafts, published versions, versions in releases, revisions and Trash items all follow it, and restoring an old revision does not change it.
- **Copies:** a duplicate, a translation or a page made from it is restricted to the same people.
- **Notification channels** (Slack, email, signed webhooks of the Notifications module) never carry a restricted document, even for rules that include private content.
- **Preview links** never show a restricted document: a link opens for anyone who has it. Making one answers `403 sharing_forbidden` below full access, and `400 invalid_preview_link` with it.
- **Dataset copies and promotions** keep the restriction: the copied documents stay restricted to the same people, and the dry run counts them.
- **Anyone with `content:publish`** on a type can restrict a document of it they can read, including someone else's. They then decide who else opens it; project admins can always change that.
- **Schema changes** that would open restricted documents are refused with `409 restricted_documents_in_type` (making the type always public, or removing its page tree).

## For agents

Three MCP tools, in the `collaboration` toolset:

- **`get_document_access`**: who may open a document, and at which level. Without `id`: the restricted documents you may open.
- **`share_document`**: restrict a document (`restricted: true`) and add people at a level.
- **`unshare_document`**: take people off the list, or open the document (`open: true`).

Both writes take `dryRun: true`. Restrict a document and invite an editor:

```json
{ "id": "pay-review", "restricted": true, "add": [{ "user": "mira@example.com", "level": "edit" }] }
```

The HTTP routes are in the [HTTP API reference](../../reference/http-api/documents.md#document-access).

## How it works

One rule decides every read: the content views (`ContentViews.canRead`, `src/content/views.ts`) ask the sharing service (`src/sharing/service.ts`) for each document. Every reader goes through that rule:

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

The list is stored per document in two tables (`restricted_documents` and `document_access`), not in the document. Who may read a document is never a field an editor could change by accident or with a restore.

## Limits

- People only: roles, groups and guests without an account cannot be on a list yet.
- A preview link cannot show a restricted document.
- The Trash keeps a deleted document's list until it is purged.
- Snapshots and copies to another server hold the documents, not their lists. A snapshot restored into the same dataset keeps the restrictions. Restored into a new dataset or on another server, the documents are private but not restricted: restrict them again.
- A webhook that sends private content sends restricted documents too. Webhooks are set up by admins.
