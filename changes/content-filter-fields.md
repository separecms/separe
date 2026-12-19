Summary:
- Content lists filter by any field of the view from the first Filter menu: Categories, Byline, Tags, a status, yes / no and the sites, "is any of" or "is none of", as chips in the address that Save view keeps.
- Tables show the language and the sites as columns, keep the title cell to the title, and fit chip columns with "+N".
- A chart view lists its groups with a bar, the count and the share; a click opens the list filtered to that group.

### Added
- **Filter by a field.** **Filter** lists the open view's fields under **Fields** (its columns first): references and lists of references, tags, fields with options, yes / no fields and the sites. Each opens a value picker with search (the referenced documents' titles, the typed tags, the options), **Is any of** / **Is none of**, **Not set**, loading, empty and error states, and `Cmd+Enter` to apply. The filter shows as a chip such as *Categories: News, Guides*; it writes the view's own filter rows, so it is in the address and **Save view** keeps it. In the wide list, the pane and the Notion-style databases.
- **`!in` in view filters** ("does not include"), for lists of strings, references and people; a document without the list matches. Agents use it with `upsert_view` and the views API, and the Query tool offers it as **does not include**.
- **`_lang` and `_sites` in views**: the language of a translated type and the sites of a site-scoped type, as columns and filters (`_lang` with `==` / `!=`, `_sites` with `in`, `!in`, `defined`, `!defined`). A translated type's default table shows the language, and a site-scoped type's the sites when the project has more than one site.
- **Charts open the list.** A click (or `Enter`) on a chart's group opens the type's list in the view you came from (else its table or list view), filtered by the field's entry; **No value** opens **Not set**, and a month of a date its date range.

### Changed
- **Properties in Filter is now Advanced** ("AND / OR groups and operators"). It keeps the full builder; its chip counts only the rows that no field entry shows.
- **The table's title cell** holds the title, the status dot and one activity sign (an open release or schedule, and the comment count). The language and the sites moved to their own columns, which **Display** shows or hides. The title takes the room the other columns leave; chip columns have a fixed default width and show the chips that fit, then **+N** with the rest in its tooltip. Widths stay resizable and are kept per person.
- **The chart view** has a header with what is counted, the field and the total (and a note when a document counts in several groups), and a ranked list of the groups (label, bar, count, share) in place of the bar chart above a table. A line chart keeps the line above the list.
- The demo's *All posts* view shows *Language* and *Sites*.

### Fixed
- A list field that is an empty array counts as not set in view filters and the Query tool (`defined` / `!defined`), as one that is missing.
