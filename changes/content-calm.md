Summary:
- Content in the Calm look: the content root shows Recently edited, a type list opens wide until a document opens, and the Structure folds into the breadcrumb.
- One toolbar for every Content list in Calm (Search, Filter, Display, the count, Copy link, ⋯), with the view, the search, the filters and the sort in the address.
- The Calm editor header keeps a few controls and one Document panels menu; the ⋯ next to Publish keeps the publishing actions.

### Added

- **Recently edited** at the Calm content root, beside the Structure list: the documents changed last, of every type you can read (the dashboard's Recently edited query, one cache), with loading, error and empty states and a hint to `⌘K`.
- **The Structure in the breadcrumb** (Calm, from 1024 px): while a list is open, the Structure panes before it fold into the crumbs (*Content › Content collections › Blog posts*); a crumb shows its pane beside the list and folds it again. Strips show only when the panes do not fit.
- **Copy link to this view** in the Content lists (Calm), and the list's view in the address: `q`, `language`, `visibility`, `sort` (`field:asc`, comma-separated) and `filter` (the view definition's `filter` as JSON), with `view` and `date`. A sort or property filter in the address is an unsaved change of the open view; opening a document, the wide list or the pane keeps the parameters.
- **Document panels** menu in the Calm editor header: History, Referenced by, Validation, Release, the plugin panels and **Website and sites**, then Inspect, then the Document group (Pin, Duplicate, Save as template, Share preview, Export, automations, plugin actions), the visibility and Delete. ⌘K: **Website and sites** (`document.sites`).
- `J` and `K` open the next and the previous document in the Calm wide list.
- Plugin API: a document panel may give its own count with an optional `useBadge` hook, the same shape as a document view's (TES-803). The Calm **Document panels** menu shows it beside the panel's item as a quiet number. Panels without it are unchanged.
- **Open the list full width** in `⌘K` while a list is beside the open document (Calm, TES-803).

### Changed

- Calm: a type list opens full width (the type's database view) until a document opens, then returns to its pane beside the editor.
- Calm Content lists, in the pane and wide: one toolbar on the shared list header. The sort moved from Filter into **Display**, with the view's layout and properties (Classic's view settings); **How to get this list** and **Select** are in **⋯**. Saved-view tabs have no icons and plain counts.
- Calm editor header: the language, AI, presence, comments and the Document panels menu; Release and Validation show only while the document is in a release or has issues. The footer's ⋯ holds the publishing actions only. Plugin panels keep their API and list as menu items. The SEO score on its editor tab is a quiet number.
- Calm pane list: the document count is in its toolbar, as in the wide list: the number alone, with "21 documents" for screen readers and as the tooltip. The pane's title has no count (TES-803).
- Calm: with a document open, the list's crumb in the editor's breadcrumb opens the list wide, with its view, search, filters and sort. The pane has no **Open full width** button (TES-803).
- Classic is unchanged.
