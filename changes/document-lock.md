Summary:
- Lock a document: everyone in the project keeps reading it, only the people you choose and project admins change it (**⋯ › Lock editing** in the editor, General access in Share, `share_document { generalAccess: "view" }` for agents).
- Scheduled publishing of a restricted or locked document runs when the person who scheduled it may still edit it.

### Added
- **Locked documents** (TES-852). The Share popover has a **General access** row: **Restricted** (only the list opens it), **Can view** or **Can comment** (everyone opens it; only the list with Can edit or Full access, and project admins, change it). **Lock editing** and **Unlock** are actions of the editor's document menu and the command palette; Unlock says who edits the document again. The editor header shows **Locked · Mira and 2 others can edit**, the editor is read-only with the reason for everyone else, and the lists and the page tree mark locked documents. Pages below a locked page follow it. Any document can be locked, public or private; reading, the website and the API are unchanged.
- **One refusal for every write:** `403 document_locked` (with a hint) for edits, publishing, unpublishing, deleting, discarding, history and Trash restores, document actions, bulk actions, imports, copies over the id, release versions, release publishing and scheduling, and document schedules, dry runs included. Comments follow the general access (Can comment allows them). A token without a person never edits a locked document; an agent that acts for a person edits it only when that person may.
- **Agents:** `get_document_access` answers `locked`, `generalAccess` and `canEdit`; `share_document` takes `generalAccess`; `unshare_document { open: true }` unlocks, and its dry run answers `editBack`. The same fields on `GET`/`PATCH /v1/access/{dataset}/{id}` and the access list. New error code `invalid_general_access`.
- **Demo:** the user guide page *Publishing* is locked (Mira and the demo admin edit it, Leo reads it), and *Scheduled releases* below it follows.

### Changed
- Duplicates, translations and documents from a template of a locked document are not locked; dataset copies, promotions and snapshot restores keep the lock.
- Adding a document to a release, and publishing or scheduling a release that holds it, needs Can edit on a shared document.

### Fixed
- A scheduled publish or unpublish of a restricted document failed when it ran, because the scheduler could not read it. It now runs when the person who scheduled it may still edit the document, and fails with the reason otherwise.
