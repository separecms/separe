Summary:
- Added: **New page asks who it is for.** Only you, the project, or the readers of a knowledge base, in one menu.
- Added: **Notes and the pages you work with are one list**, and each card says who can read it.
- Added: **Copy a note to a page.** Its author sees who will read the copy and what does not fit before it is made.

### Added
- **New page** on the Notes screen, in `⌘K` and among the choices of **New** in Content: a personal note, a shared note or a page of a type with a page tree or the Notion-style editor. It offers only what you may create ([Note or page](docs/guides/workspace.md#note-or-page)).
- **Pages you work with** on the Notes screen: the pages you created or changed in the last 90 days. `withPages` on `GET /p/:pid/v1/notes/:dataset` and on `list_notes` returns them as `workedOn`.
- **Copy to a page**: `POST /p/:pid/v1/notes/:dataset/:id/copy` and `update_note { copyTo }`, both with a dry run. The copy is a draft and the note stays. Errors: `note_copy_target`, `note_copy_personal`, `note_copy_does_not_fit` ([Copy a note to a page](docs/guides/workspace.md#copy-a-note-to-a-page)).

### Changed
- **Write a note** is **New page › Personal note**.
- `⌘K` lists what you can create first when the search starts with "new", "write", "create" or "add".
- The guide [Workspace](docs/guides/workspace.md#note-or-page) explains when to write a note and when a page; the guides of notes and knowledge bases link to it.
