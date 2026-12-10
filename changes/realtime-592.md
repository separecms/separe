## Presence in views, nested rich text and nested fields

Summary:
- Added: **The table, board and gallery views show who has a document open**, with the same avatars as the document lists.
- Added: **Carets in rich text inside blocks**: a toggle's content, a column, a text field of a block. A block someone works in shows their avatar on its edge, and fields inside other fields show who is in them.

### Added

- Presence: the full-width table, board and gallery views show small avatars on the documents someone else has open, as the desk's lists do. A person who may not read a document never sees who is in it.
- Presence: rich text inside a block (a toggle's content, a column's text, a rich text field of a custom block) shares carets and selections. Open the block with Edit to see the others' carets in its panel.
- Presence: a block of rich text someone is working in (its panel, or rich text inside it) shows their avatar on the block's edge.
- Presence: nested fields (an object's field, a list item's field, a block's field such as a callout's text or a table) show who is in them next to their label, not only the top-level field.

### Changed

- Presence: the Studio announces the field someone is in with its full path, naming list items by `_key` (`body[_key=="a1"].text`) instead of the top-level field only. `get_document` and `GET /data/presence` show agents that path.
- Presence in lists: a row follows its own document, so a presence event re-renders only the rows of that document (one shared subscription per dataset, as before). Measured: 2,000 events over 500 rows wake 2,000 rows in all, not 1,000,000.
