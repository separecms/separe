Summary:
- Peek at a document with `Space` (or the eye button on a row) in the document list, Tasks, a release and the Calendar: its status, main fields and last edit, with Open and Publish, without leaving the list.
- Small changes show at once (a submission's status and assignee, board, page tree and Calendar moves, page renames, webhook switches) and go back with the reason when the server refuses them.
- One Undo for every reversible action: the message's **Undo** button or `⌘Z`.

### Added

- **Peek:** `Space` on a focused row, or the eye button that shows when you point at it, opens a read-only card of the document in the document list, Tasks (agent drafts, failed schedules), a release's documents and the Calendar. It shows the title, type, status, last edit, up to six short fields, validation and references, with **Open** and **Publish** (only when you may publish the type, greyed out with the reason when there is nothing to publish). `Space` again or `Esc` closes it; `J` and `K` move to the next row and the peek follows. From 640 px it sits on the right and the list stays usable; on a phone it is a sheet. It reads the document with your access, like the editor.
- **Undo with `⌘Z`** while an Undo message shows, outside text fields, the editor's form and dialogs.
- **Undo** for a submission's status and assignee, a board move, a page tree move and rename, a Calendar move and a webhook switch.
- **Preloading:** pointing at or focusing a document row, a type in Content or a release reads it after a short pause, so it opens at once. Only what you may read is preloaded.
- New shortcuts `Space` (peek), `Esc` (close the peek) and `⌘Z` (undo) in the `?` sheet and the Studio guide.

### Changed

- A submission's status and assignee, moving a board card, a page in the page tree or a Calendar entry, renaming a page and switching a webhook show the change at once. A refusal puts it back, and the message says what failed and why (with the server's hint).
- Every Undo in the Studio uses one mechanism: moving documents, pages, notes, discussions, comments and files to the Trash, resolving and reopening a comment thread, and deleting an automation step. Each Undo runs once, and a failed Undo says why.
- Deleting a page in the page tree or a flat page list says "Moved to Trash" and offers Undo, which restores it.
