Summary:
- Presentation has a **Back to editor** button, and the editor's **Preview** menu opens the raw JSON (Inspect).
- Content has no Peek: the editor opens beside the list. Peek stays in Tasks, releases and the Calendar, and its **X** closes it again.

### Fixed
- **Presentation** opened from a document's **Preview** menu had no visible way back to the editor: the toolbar starts with **Back to editor**, and the document panel's arrow is labelled **Open in the editor** with a tooltip.
- **Peek** closes with its **X** again: moving the focus back to the row opened the card a second time.

### Changed
- The editor's **Preview** menu has **Raw data (JSON)**, which opens Inspect (also in the document menu and on `⌘⌥I`).
- **Content has no Peek.** The document list and the database table lost the eye button and `Space` peeks: the editor opens beside the list, and the button covered the row's language badge and status. Peek stays in Tasks, a release and the Calendar.
- A Content row on only some of the project's sites names them ("Separe Journal", with a globe and a tooltip), not by their ids ("blog").
