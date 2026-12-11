Summary:
- The wide Content table has the document list's keys: J and K move between the rows, Enter opens, Space peeks, X selects; in Calm, **New** opens the editor with the new document.
- The built-in project dashboard puts the editor first (Tasks for you, Recently edited) and no longer shows Quick links; arranged dashboards keep their own widgets.
- Calm: a media tile shows how many documents use it only on hover or keyboard focus.

### Changed

- **Database tables** (a Content list opened wide, Classic's full-width table, a Notion-style type's database), as in the document list:
  - `J` and `K`, like `↑` and `↓`, move the focus between the rows; the list stays wide. `Enter` opens the document from its title or a read-only cell and edits the other cells.
  - `Space` peeks at the focused row (the peek card, as in the pane). On a checkbox cell it still ticks the box. `Space` on a title cell no longer selects the row.
  - `X` selects or deselects the focused row; the row's checkbox works by click as before. The `?` sheet and the Studio guide list the keys.
- **New in the wide Content list (Calm):** the header's **New** creates the document and opens it in the editor; the list moves to its pane beside it. The table's **New** row at the bottom stays for quick entry.
- The **New** rows of a table and of a board's columns name the type: **New blog post**, *Title of the new blog post* (Notion-style types keep "page").
- **The built-in project dashboard**, for projects that have not arranged their own: **Tasks for you** and **Recently edited** come first, then Getting started, the publish blockers, Submissions and the rest. **Quick links** is no longer on it; project admins add it in **Edit dashboard**. A project with a stored dashboard keeps it as it is, and a project that saved Quick links before dashboards could be arranged keeps the widget.
- **The demo's dashboard:** Today is editor first (Tasks for you, Recently edited, the team note, Submissions, then Getting started and the publish blockers), without Quick links. `examples/next-site`'s `separe.dashboard.ts` matches.
- **Media (Calm):** the usage badge on a grid tile (the link icon with the number of documents) shows only while the pointer is on the tile or the focus is in it, and always on touch screens. Classic is unchanged.
