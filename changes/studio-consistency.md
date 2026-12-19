Summary:
- Folded Content panes keep a strip at the left edge, and the editing language is one menu, like the translations menu.

### Changed
- Content: the structure panes that fold into the breadcrumb (TES-793) keep one strip at the left edge, like the app sidebar's collapsed rail. It names the nearest folded pane and opens it; while that pane is open there is no strip, and its Collapse folds it back.
- Editor: a document with localized fields picks its editing language from one menu (`文A EN ●`), styled as the translations menu of a document per language and the page tree's language, with each language's state in the list. The two pills it had with two languages are gone.

### Fixed
- The keyboard shortcuts list no longer says `Space` peeks in a document list or table (Content has no peek).
