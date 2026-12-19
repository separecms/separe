Summary:
- Row actions in tables, page trees, taxonomies and media folders appear over the row's end on hover, so titles keep their whole column.
- Bylines read well in the editor's sidebar, an overridden alt text wraps, and a media file's quick look has the file page's layout.

### Changed
- **Row actions on hover.** The table's **Open** button, the page tree's and taxonomy's **+** and **⋯**, the row menu of document-mode sidebars and the media folders' **⋯** sit over the end of the row while it is hovered or focused, instead of keeping empty room. Titles use the whole width of their column. On touch screens the actions stay in place.
- **Bylines.** Each credit is one compact row at any width: the name, and under it the role as a quiet menu with **Lead author**. The role no longer squeezes the name to a letter in the editor's sidebar.
- **Quick look of a media file** (from image fields and pickers) has the same layout as the file's page: the preview with **File**, **Usage**, **URLs and sizes**, **History** and **Similar** under it, and **Details** with the editable groups and **Save** beside it.
- **✨ on fields.** A field shows the AI assist button only when it has something to run: a built-in action, a saved action or a plugin's. Dates, numbers and references without saved actions show none; their first action starts from the editor header's ✨ menu.

### Fixed
- An image's alt text that overrides the media library's (typed or accepted from AI) wraps over several lines, as the library's alt text does, instead of a one-line input.
