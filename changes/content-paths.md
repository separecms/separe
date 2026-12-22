Summary:
- Changed: **Shorter paths in Content.** A project with up to 12 document types lists them all at the root; with more, a project admin pins the important ones to the top for everyone.
- Changed: **One layout from list to document.** Back, next and the breadcrumb keep the list's place, filters, sort and selected rows, and no pane stays empty.
- Changed: **The status is first in Filter** and has words in every list, with a Status column in a type's default table.

### Added
- **Pin to the top for everyone** in the ⋯ menu of a type in Content, for project admins: `settings.content.pinned`, over MCP with `update_settings` (section `project`) and in a settings file ([Pinned types](docs/guides/structure.md#pinned-types)). Error code `invalid_content_settings`.
- **Recently edited** beside a folder, a page tree, a taxonomy and a list of several types, narrowed to what is open. At the root and in a folder, **New** offers the types a person may write ([The Content screen](docs/guides/studio/lists-and-views.md)).
- **`types` on list panes** of `GET /p/:projectId/v1/structure/:dataset/resolve`: the document types the list reaches.
- For the Studio's code: `useRecentlyEdited(limit, scope)`, `NewDocument`, `RowStatus`, and the links that keep a list's view, `docHref` and `listHref` of `useDeskNav()` and `to(href)` of `useStructureCrumbs()`.

### Changed
- **The default Structure is flat with up to 12 types**: *Taxonomies* and *Form submissions* are headings, not folders. A Structure of your own is never rearranged ([The default structure](docs/guides/structure.md#the-default-structure)).
- **The Structure folds beside every list**, page trees and taxonomies included, as it did beside a list of one type.
- **Status** (*Draft*, *Changed*, *Published*) stands first in **Filter**, beside Language and Visibility, and one pick applies it. Saved views and shared addresses with a status filter work as before.
- **Status is the first column of a type's default table**, in the Studio and in `list_views`. In a view without the column the title says *Draft* or *Changed*, and the rows of the pane say it under the title.

### Fixed
- The back arrow of the editor, a delete and a duplicate lost the list's search, filters and sort.
- `J` and `K` jumped to the start of the list after the open document had left it, for example a draft published under the filter *Draft*.
- **Recently edited** showed a published document with changes as a draft.
- A heading of a Structure whose items are hidden for a person no longer stands over the next group.

### Upgrade notes
Nothing to do. In a project **without a Structure of its own** and with 12 document types or fewer, taxonomies move from the folder *Taxonomies* to the root of Content. Bookmarks, links in emails and sidebar pins through the folder open the same document. To keep the folder, save a Structure of your own in **Settings › Structure**.

Scripts that read the default Structure (`GET /v1/projects/:projectId/structure`, `get_structure`) find the taxonomies as rows after a divider, not in a group `taxonomies`. Default table views list `status` (`_status` for a type with a field of that name) as their first column.
