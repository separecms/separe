Summary:
- Share one document with chosen people, like a private page in Notion: a restricted document is visible only to the people on its list (view, comment, edit, full) and to project admins, and pages below it follow it (TES-556).
- Everything else in the project leaves it out for everyone else: lists, counts, search, the page tree, references, history, the Trash, activity, notifications, Tasks, the AI assistant and MCP.

### Added

- **Restricted documents** (TES-556). **Share** in the editor's header restricts a document to chosen people, each at a level: **Can view**, **Can comment**, **Can edit** or **Full access** (also changes the list). A level never adds a permission the person's role lacks.
  - Who may share: restricting needs `content:publish` on the type and a person (a session or an agent credential that acts for one) or a project admin. Changing the list needs full access. The last person with full access stays, except for a project admin.
  - Project admins always have full access. A project token without a person never reads a restricted document.
  - Page trees: the pages below a restricted page are restricted to the same people. Moving a page out of the section, or making a page below it public, needs full access.
  - A restricted document is always private, so it never reaches the website, feeds, sitemaps or anonymous readers (`409 restricted_document_public`). The list belongs to the document: drafts, versions in releases, revisions and Trash items follow it, and copies (duplicates, translations) keep it.
  - The Studio: the **Share** popover (people picker, levels, remove, **Open to all members**, the inherited list on pages below), a **Restricted** badge in the editor and in lists.
  - HTTP: `GET /p/:projectId/v1/access/:dataset`, `GET` and `PATCH …/access/:dataset/:id` (with `dryRun`), `GET …/access/:dataset/:id/people`.
  - MCP: `get_document_access`, `share_document` and `unshare_document` (dry run).
  - The activity log records `document_access.restricted`, `document_access.updated` and `document_access.opened`.
  - Error codes: `invalid_access_level`, `sharing_forbidden`, `sharing_needs_person`, `document_view_only`, `restricted_section`, `user_not_found`, `not_restricted`, `sharing_last_full`, `restricted_document_public`, `restricted_documents_in_type`, `sharing_not_available`, `not_a_member`.
  - The demo: *Pay review 2027* in the User guide, with its child page *Pay bands*, is shared with Mira only.

### Security

- One read rule for restricted documents: the content views decide every read, and the paths that read the database directly leave out the caller's hidden documents. These paths include search (totals, facets, corrections, the query cache), the Trash, the activity log and its live stream, the organization overview, notification channels, email digests, Tasks, run logs, file usage, preview links and knowledge base sources.
- Notification channels never carry a restricted document, even for rules that include private content.
- A schema change that would open restricted documents is refused (`409 restricted_documents_in_type`).
- Dataset copies and promotions keep restricted documents restricted to the same people; the dry runs count them.
- The activity live stream, Structure badges and dynamic sources, and taxonomy terms leave out documents restricted after a reader started reading.
- Restricting a document makes it private in the same transaction, so it is never private but not yet restricted.
- Form submissions cannot be restricted. A preview link to a restricted document is refused.
