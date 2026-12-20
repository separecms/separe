---
updated: 2026-12-20
---

# Error codes: taxonomies, the calendar, corrections, feeds, templates, preview links, document access and knowledge

The error codes of taxonomies, the publishing calendar, corrections, feeds, templates, preview links, document access, knowledge bases and passages.

Every code, with the page it is on, is listed on [Error codes](../error-codes.md). Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../../http-api.md) page.

**On this page**

- [Taxonomy error codes](#taxonomy-error-codes)
- [Publishing calendar error codes](#publishing-calendar-error-codes)
- [Correction error codes](#correction-error-codes)
- [Feed error codes](#feed-error-codes)
- [Template error codes](#template-error-codes)
- [Preview link error codes](#preview-link-error-codes)
- [Document access error codes](#document-access-error-codes)
- [Knowledge error codes](#knowledge-error-codes)

## Taxonomy error codes

| Status | Code | When it happens · what to do |
|---|---|---|
| 422 | `not_a_taxonomy` | A term operation on a type that is not a taxonomy. The hint lists the project's taxonomies. |
| 422 | `not_a_tree` | A [page tree](../../../guides/knowledge-base.md#http-api) route on a type without the `tree` option. The hint lists the tree types. |
| 422 | `tree_cycle` | Moving a page (or term: `term_cycle`) under itself or one of its own descendants. Pick a parent outside its subtree. |
| 422 | `tree_parent_language` | Moving a page of a [translatable tree](../../../guides/knowledge-base.md#translatable-page-trees) under a page in another language. Pick a parent in the page's language, or translate the parent first. |
| 422 | `not_hierarchical` | Giving a term a parent in a flat taxonomy. Set `hierarchical: true` on the taxonomy, or leave `parent` out. |
| 422 | `merge_same_term` | Merging a term into itself. Pick a different target. |
| 422 | `merge_type_mismatch` | Merging terms of two different taxonomies. Merge within one taxonomy. |
| 422 | `merge_into_alias` | The target was itself merged into another term. Merge into that term (named in the hint). |

## Publishing calendar error codes

[Publishing calendar](../documents.md#publishing-calendar) lists the routes.

- **`400 invalid_calendar_range`**: `from` or `to` is not a day, `to` is before `from`, the range is over 400 days, `within` is not a period, or both forms were sent.
- **`404 calendar_entry_not_found`**: no such entry in the dataset, or the caller may not read its document. List the calendar again.
- **`422 calendar_entry_fixed`**: the entry cannot move: published content, or a draft of a type without a planned date.
- **`422 calendar_type_not_plannable`**: `plan` for a type without a planned date, a singleton, a form type or a taxonomy.
- **`422 invalid_time`**: `to` or `date` is not a day, a local time or an instant.
- **`403 calendar_feed_people_only`**: a token, an OAuth grant or an agent asked for a feed, or a session that sees Separe as another user tried to make or revoke one.
- **`404 calendar_feed_not_found`**: `DELETE /v1/calendar/feeds/:id` for a feed that is not the caller's.
- **`409 too_many_calendar_feeds`**: the person already has 10 feeds in the project. Revoke one.

A move also answers with the codes of the write behind it: `publish_at_in_past`, `publish_at_required`, `scheduling_disabled`, `schedule_not_found`, `schedule_state`, `release_not_found`, `release_state`, `release_invalid`, `embargoed`, `type_not_allowed`, `project_archived` and `invalid_timezone`.

## Correction error codes

[Corrections and updates](../../../guides/drafts-and-publishing.md#corrections-and-updates) explains the log. The action `separe.action.document.correction` and the MCP tool `add_correction` answer:

- **`422 corrections_not_enabled`**: the document's type keeps no corrections log. Turn it on with `options: { corrections: true }` on the type (`upsert_type`, or **Schema › *type* › Settings › Publishing** in the Studio).
- **`400 invalid_correction`**: `kind` is not `correction`, `update` or `clarification`, `text` is empty or over 500 characters, or `date` is not an ISO date and time. `details.field` names it. A schedule's `correction` or a bulk publish's `params.correction` that is not `{ kind, text }`, or that goes with an unpublish or another bulk action, answers the same.

The write behind it can also answer `document_type_locked`, `dataset_frozen` and `forbidden`, like any edit (and like a publish, with `publish`).

## Feed error codes

[Feeds](../sites-and-localization.md#feeds) lists the routes.

- **`400 invalid_feed_settings`**: a feed setting has the wrong shape (an unknown key, a limit outside 1 to 100, an unknown format, type or site). `details.field` names it.
- **`404 feed_not_found`**: no feed at that path or for that scope: the type has no feed, terms or authors are off, the format is off, or the language is not the site's. The hint lists what is on.
- **`409 feed_locked`**: the schema turns the type's feed off (`options.feed: false`). Remove that from the type to switch it on.
- **`409 feed_private_type`**: the type is private; feeds are public.
- **`409 feed_no_urls`**: the type has no permalink, so its items would have no links. Give it one in **Settings › Languages & URLs**.

## Template error codes

[Templates](../datasets.md#templates) lists the routes.

- **`422 templates_not_supported`**: the type cannot have templates: a singleton (per-site ones too), a form submission type, a taxonomy or a built-in type (media, notes, notebooks).
- **`404 template_not_found`**: no such template, or one you may not read.
- **`422 not_a_template`**: the id names a page, or a page inside a template (name the template's root page).
- **`422 already_a_template`**: saving a template as a template. Duplicate it instead.
- **`422 template_type_mismatch`**: the template is of another type than `type`, or than the type whose default is set.
- **`422 template_parent`**: `parent` is a template, or a write puts a page under a template (or a template's page under a page).
- **`422 tree_parent_type`**: the `parent` of a page tree's new page is of another type.
- **`400 invalid_template`**: `_template` is not `true`, or a description is not text of at most 280 characters.
- **`404 not_found`**: `parent` does not exist or you cannot read it.
- **`409 document_exists`**: `id` is taken.
- **`403 forbidden`**: no `content:write` on the dataset or the type.

A write that tries to change `_template` succeeds with the warning `template_unchanged`. So does a [release version](../documents.md#releases) that sends `_template`: a version is a template exactly when its document is, and a version of a new document never is.

## Preview link error codes

[Preview links](../documents.md#preview-links) lists the routes.

- **`400 invalid_preview_link`**: a body that does not describe a link. `details.field` names the field when there is one.
  - Neither or both of `document` and `release`, an unknown field, or a `destination` other than `cms`.
  - A label over 120 characters or with a line break.
  - `expiresAt` and `expiresInDays` together, an expiry that is not in the future, or one beyond the project's maximum (`details.maxExpiryDays`, `details.latest`).
  - A document of a private type: it cannot be shared.
- **`404 preview_link_not_found`**: no such link in the project, or one the caller may not manage (no `preview:share` in its dataset, or no read access to its document). `GET …/preview-links` lists the others.
- **`409 preview_link_revoked`**: a change to a revoked link. Make a new one.
- **`409 too_many_preview_links`**: the document or release already has 25 valid links (`details.max`), or the project holds 2,000. Revoke one, or wait for the retention to delete the ended ones.
- **`403 preview_sharing_not_allowed`**: making a link while the project's Who can share leaves the caller out: `nobody`, or `admins` for someone who is not a project admin (`details.share`). Ask a project admin, who changes it in Settings › Preview links (`share` in the settings).
- **`403 preview_releases_disabled`**: a link to a release while the project's setting `releases` is off. Share the documents one by one, or ask a project admin to turn it on.
- **`400 invalid_preview_link_settings`**: a setting that is not a whole number from 1 to 365 (or not `true` or `false` for `releases`), an unknown setting, or a default expiry longer than the maximum.

The public page answers with HTML, not with these codes ([GET `/preview/:token`](../documents.md#preview-links)).

## Document access error codes

[Document access](../documents.md#document-access) lists the routes. A restricted document you are not on the list of answers `404 not_found` everywhere, as if it did not exist.

- **`400 invalid_access_level`**: a level other than `view`, `comment`, `edit` or `full`.
- **`400 invalid_general_access`**: a `generalAccess` other than `restricted`, `view` or `comment`.
- **`403 sharing_forbidden`**: a change to who has access without full access, restricting without `content:publish` on the type, or a preview link to a restricted document. `details.required` is the level needed.
- **`403 sharing_needs_person`**: a project token without a person tried to restrict or lock a document. It could not read or edit the document afterwards.
- **`403 document_view_only`**: a write (an edit, a publish, a comment) above your level on the document. `details.level` is your level.
- **`403 document_locked`**: a write to a locked document, or a page below one, by someone who may not edit it: an edit, a publish, an unpublish, a delete, a restore, a release version, a schedule, an import, a comment when its general access is `view`. A new page or a move into a locked section too. `details.level` is your level, `details.lockedBy` the page above that holds the lock. Ask someone with full access or a project admin for **Can edit**. A token without a person never edits a locked document.
- **`403 restricted_section`**: a move or a new page would put a page in a restricted section you cannot edit. Taking a page out of a section without full access is `sharing_forbidden`.
- **`403 release_hidden_documents`**: publishing, scheduling, archiving or reverting a release that holds restricted documents you may not open. `details.hidden` is how many (never which). Someone who may open every document of the release, or a project admin, does it. A release's validation report gives the same error.
- **`404 user_not_found`**: no account with that email.
- **`409 not_restricted`**: a removal on a document without its own list. `details.inheritedFrom` names the page it inherits from.
- **`409 sharing_last_full`**: the change would leave nobody with full access. Project admins may do it.
- **`409 restricted_document_public`**: a write that would make a restricted document public. Open it first.
- **`409 restricted_document_template`**: saving a restricted page, or a page with restricted pages below it, as a template. `details.restricted` lists the restricted pages. Open them first, or save the template without its pages (`children: false`).
- **`409 restricted_documents_in_type`**: a schema change that would open restricted or locked documents: the type of a restricted document becomes always public, or the type loses its page tree while pages inherit a restriction or a lock. `details.types` counts them per type.
- **`422 sharing_not_available`**: the document cannot be restricted (its type is always public), or it cannot have a list at all (a file, a note, a template or a form submission). A document of an always-public type can be locked.
- **`422 not_a_member`**: the person is not a member who reads the dataset and the document's type.

## Knowledge error codes

[Passages and file text](../querying.md#passages-and-file-text) and [Knowledge bases](../querying.md#knowledge-bases) list the routes.

- **`400 invalid_knowledge_settings`**: knowledge settings that do not describe bases. `details.field` names the field, such as `bases[0].dataset`.
  - An unknown key, a base without a name, a name over 80 characters, an id that is not lower case letters, digits and dashes, or a purpose over 1,000.
  - An unknown dataset, or two bases with one dataset or one id.
  - A source filter that is not a GROQ condition, or one over 1,000 characters.
  - More than 10 bases, or more than 20 sources in one.
- **`404 knowledge_base_not_found`**: no base with this id, or none for the dataset. `GET /v1/projects/:projectId/knowledge` lists them.
- **`404 knowledge_entry_not_found`**: no entry with this id or path in the base, or one the caller may not read. The outline lists the paths.
- **`404 passage_not_found`**: the document or file has no passage with this key, usually because its text changed since the citation. Read its passages again without `key`.
- **`404 knowledge_build_not_found`**: no build with this id in the base. `GET …/knowledge/:base/builds` lists them (MCP `get_knowledge_build` without `build`: the newest).
- **`409 knowledge_build_running`**: a build of the base is running; `details.build` names it. Wait for it to end, or cancel it.
- **`409 knowledge_build_finished`**: cancelling a build that has ended. Only a running build can be cancelled.
- **`409 knowledge_base_invalid`**: the base's dataset is gone. Point the base at a dataset of the project (`PUT …/knowledge`).
- **`knowledge_build_interrupted`**: not an answer but a build's `error`: the server stopped while the build ran. Start the build again; it continues with what changed.
- **`400 knowledge_issue_value_required`**: approving a conflict (`kissue:<id>`) without the value to keep. `details.values` lists them; send `input: { "keep": <index> }` or `input: { "value": "…" }`, or reject the task to dismiss it.
