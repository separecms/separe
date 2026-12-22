## Columns of content tables

Summary:
- Changed: the default table of a type leaves out long texts such as a meta description, and a long text you add uses the free width of the table.

### Changed
- **Default columns are short fields.** Long texts (`text` fields) are not in a type's default table or board; add them in **Display**. A type with nothing else to show gets its last edit. Saved views and types with their own `properties` keep their columns ([Lists and views](docs/guides/studio/lists-and-views.md)).

### Fixed
- **No empty strip beside a cut value.** A long text shares the free width with the title. After you resize the title, the last column nobody resized takes the rest.
- **Double-click a column's edge** (or press Enter on it) to give it its own width back.
