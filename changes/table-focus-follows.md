## Keyboard focus in content tables

Summary:
- Fixed: in a content table, Tab returns to the document you were on when someone else's change moves the rows.

### Fixed
- **The table keeps your place.** When another person's change moved the rows, Tab and Shift+Tab came back to another document's cell. The cell now follows its document.
