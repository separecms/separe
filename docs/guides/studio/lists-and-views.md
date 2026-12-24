---
updated: 2026-12-24
---

# Studio: lists and views

How the Studio lists documents and records: **Content** with its types, document lists and views, the panes, export and import, and the pager and tables every list shares.

In the Studio: [Work with lists, filters and views](../../manual/lists-and-filters.md).

The tour of the other screens, and the list of these pages, is on [Studio](../studio.md).

**On this page**

- [Content](#content)
- [Export and import documents](#export-and-import-documents)
- [The list header](#the-list-header)
- [Paged lists](#paged-lists)
- [Tables](#tables)

## Content

**Content** opens panes from left to right: a list of sections, then documents, then the editor.

- Without a custom [Structure](../structure.md), the first pane lists the document types.
- With one, it shows the folders, filtered lists and links you configured.
- Items that point at a document type the schema no longer has are skipped. Admins see a warning row at the top that links to Settings › Structure ([Problems and stale items](../structure.md#problems-and-stale-items)).

- A project admin can pin the important types to the top of the first pane, for everyone ([Pinned types](../structure.md#pinned-types)).

From 1024 px, one rule holds for every list: **its document opens to the right of it, and the Structure folds into the breadcrumb.**

- **No document is open**: a list of one type takes the desk ([The wide list](#the-wide-list)). Beside the content root, a folder, a page tree, a taxonomy or a list of several types, Content shows **Recently edited**.
- **A document is open**: its list is the pane beside the editor, with the same rows in the same order.
- **The list's crumb opens it wide again**: click it in the editor's breadcrumb, such as *Blog posts*. `Tab` reaches the crumb, and `⌘K` offers **Open the list full width**.
- **The Structure folds into the breadcrumb** while a list is open: *Content › Content collections › Authors*. Click a crumb to show that pane beside the list. Click it again, or the pane's collapse button, to fold it back.
- **One strip at the left edge** is the way back to the folded Structure. It names the nearest folded pane, such as *Content collections*; click it to show that pane. While the pane is open the strip is gone, and the pane's collapse button folds it back.
- **Other strips** show only when the panes do not fit ([Panes](#panes)).

**The list keeps its place** while you open a document, go back and open the next one:

- the view, the search, the filters and the sort (they are in the address);
- the scroll position, the loaded rows, expanded sub-pages and changes to a view you did not save;
- the selected rows, with the selection bar.

The document you came from is in view and has the keyboard focus, so `Enter` opens it again. In the pane, `J` and `K` go to the next and the previous document. When the open document leaves the list, for example a draft you published under the filter *Status: Draft*, `J` opens the one that took its place. Opening another list starts fresh.

**Recently edited** shows the 16 documents changed last in the open place, of the types you can read:

- The newest four are cards with their picture. The others are rows by day: *Today*, *Yesterday*, *Last 7 days*, *Earlier*. A place without pictures, such as categories, has rows only.
- Each one shows its status, its type and who is in it now. A click opens it.
- **All**, **By me** and **Not published** choose what is listed: every edit, the documents you edited last, or new drafts and changes that wait to be published.
- **Coming up** (at the root of Content) lists scheduled publishes, releases and planned dates of the next 7 days. It shows only when there are some.
- **New** (at the root and in a folder) creates a document of a type you can write; with several types it asks which one. A list, a page tree and a taxonomy have their own **New**.

`⌘K` finds any other document.

### Types

**Types** lists the document types with counts. Singletons, and per-site singletons, open their one document directly.

### Documents

**Documents** lists the documents of a type. Create one with **New**.

The list is the type's **saved views**, the same views as a [Notion-style database](../notion-style-pages/database-views.md#database-views). Every type has them:

- **View tabs** sit above the list once the type has more than one view, or while the open view has unsaved changes, one tab per view. A type without saved views has its default **Table** (and **Board**, when it has a field to group by). A type with one view is a plain list without tabs. Pick a tab to switch views. The open view is kept in the URL (`?view=`), so opening a document keeps it.
- **Add view**, in the toolbar's **⋯**, adds a view: **Table**, **Board**, **List**, **Gallery**, **Calendar**, **Timeline**, **Map**, **Chart** or **Record**, for everyone or only for you. A layout the type cannot use is not offered: **Board** needs a field to group by, **Calendar** and **Timeline** a date field, **Map** a location field, and **Record** the right to create documents.
- **Display** in the toolbar changes the sort and the open view: its layout, a board's group, a gallery's card image and size, a calendar's date, a timeline's start and end, a map's location, a chart's group and measure, and the properties it shows (a record view's fields).
- **The tab menu** (**⋯** on the open tab) renames, duplicates, exports or deletes the view.
- A changed view marks its tab **Edited**. The tab menu then starts with **Save view** (for everyone; needs write access to the type), **Save for me** (a personal view) and **Reset changes**.

How each layout looks in the pane:

- **Table** and **Board**: compact rows, title first. The pane is too narrow for columns. They show as a table or a board when the list is 640 px wide or more, such as on a tablet, where the list is the only pane.
- **List**: compact rows with the title and the view's properties under it.
- **Gallery**: cards with an image from the view's image field, the title and the properties. The card size is small, medium or large.
- **Calendar**: the documents on the day of a date field. A compact month in the pane, with the chosen day's documents under it; the month or week grid when the list is wide. Drag a document to another day, or use **Move to…** on it.
- **Timeline**: a bar per document from a start date to an end date, by week, month or quarter. Drag a bar or its ends to change the dates, or use the arrow keys on it.
- **Map**: a pin per document at a location field, and the places as links under the map.
- **Chart**: counts or sums per value of a field, as a ranked list of bars (or a line above the list). Click a group to open the list filtered to it ([Charts open the list](#charts-open-the-list)).
- **Record**: a form of the view's fields that creates documents of the type, one at a time. It is not a website form.

Moving dates saves the document's draft, like an edit in the editor. People who cannot edit the type see the dates without moving them, and a record view tells them they cannot create documents. More: [Notion-style pages › Layouts](../notion-style-pages/database-views.md#layouts).

#### The wide list

A type list opens wide from 1024 px: the view itself across the desk, the table with every column, the board, the list, the gallery or the view's layout, with the same toolbar as the pane. The header shows the database's cover and description, the same in every view of the type: **Add cover** and **Add description** change them in place ([The database header](../notion-style-pages/database-views.md#the-database-header)).

**New** in the header creates the document and opens it in the editor, with the cursor in its title; the list moves to its pane beside it. The table's **New** row at the bottom stays for quick entry. It names the type, such as *Title of the new blog post*. A board's **New** row in each column does the same.

A type with no documents yet shows **Create the first one**. When another dataset of the project has documents of the type, a note says how many and switches to it. A locked type shows a padlock next to its name.

**Keyboard** in the wide list, as in the pane:

- `J` and `K`, or `↑` and `↓`, move the focus between the rows of the table. The list stays wide.
- `Enter` opens the focused document.
- `X` selects or deselects it. The row's checkbox works by click too.

In the other layouts, `J` and `K` open the next and the previous document.

The demo's blog posts have five views: **All posts** (a table), **Covers** (a gallery of the post images), **Reading list** (a list with the author and the published date), **Calendar** (the posts on their publish date) and **By category** (a chart). The handbook has a **Review timeline**, and the field showcase a map of its venues (**Venues**).

Each row of the pane shows:

- a preview built from the type's `preview.select` (title, subtitle, image). Without `preview.select.media`, the image is the type's [featured image](../content-modeling/fields.md#featured-image), else its first image field;
- the status: a dot, with the word *Draft* or *Changed* beside it. A green dot alone is a published document; its tooltip and screen readers say so;
- an issue badge for invalid documents;
- a release badge for documents in an open release or with a pending schedule;
- for translated types, language badges.

**In a table**, the title cell holds the title and one activity sign for an open release or schedule and the comment count. The rest are columns that **Display** shows or hides:

- **Status**: *Draft*, *Changed* or *Published*. It is the first column of a type's default table. In a view without the column, the title cell says *Draft* or *Changed*. A type with a field `status` of its own calls the column **Document status**.
- **Language**, for translated types: the document's language. Its tooltip names the source language, or the document it translates. A translated type's default table shows it.
- **Sites**, for types published per site: **All sites** or the names of the sites. The default table shows it when the project has more than one site.

The default table shows the status and the type's short fields. It leaves out long texts, such as a summary or a meta description; add one in **Display**. A type with nothing else to show gets **Last edited**.

The title gets the room the other columns leave, and shares it with the long texts you add. A column of chips (categories, tags, sites) shows the chips that fit, then **+N**; the tooltip of **+N** lists the rest. Drag a column's edge to resize it; the widths are kept for you. Double-click the edge to reset it.

**The toolbar** is one row, in the pane and wide, from left to right:

- **Search**: `/` puts the cursor in it.
- **Filter**: the same Filter menu and chips as every other list. Pick **Status** (*Draft*, *Changed* or *Published*), **Language** (translated types), **Visibility** (types with per-document visibility), **Date** (a date of the type, then a range), a field of the view under **Fields** ([Filter by a field](#filter-by-a-field)) or **Advanced** (AND / OR groups and operators). Each active filter is a chip under the toolbar: click it to change it, or its × to remove it. **Clear all** removes every chip at once, field filters and Advanced included; the search stays. `F` opens the menu.
- **Display**: the sort, then the open view's layout and properties, and **Sub-pages** in a tree type's table.
- **The count**, such as "21 documents". In the pane it is the number alone, such as "21".
- **Copy link to this view** (the link icon).
- **⋯**: **How to get this list…**, **Select documents…**, **Add view**, the CSV export and import, and **Import…**.

The search uses [search](../search.md): the list shows the type's documents that match, the best match first (unless the view has a sort of its own), with the matched words under each title. Typos are corrected, and the filters still apply. A view with a sort of its own sorts the best 5,000 matches; with more, the list says so. While the search index is being updated, the list says that some matches may be missing.

The sort and the property filters belong to the open view: changing them changes the view (its tab is marked **Edited**), and **Save view** keeps them. The search, the language, the visibility and the date are the list's own. They apply to every view and are not saved with one.

**The view is in the address.** The open view, the search, the filters and the sort are URL parameters. A reload, the back button and a copied link show the same list, and opening a document keeps them:

```text
/content/collections/post?view=all&q=summit&language=de&visibility=public&date=publishedAt:7d&sort=title:asc
```

- `view`: the saved view.
- `q`: the search.
- `language`: a language of a translated type, such as `de`.
- `visibility`: `public` or `private`, for types with per-document visibility.
- `date`: the date filter.
- `sort`: the sort, when it is not the view's own: `field:asc` or `field:desc`, several separated by commas.
- `filter`: the view's property filters, when they are not the view's own, as the JSON of the view definition's `filter`.

A sort or a property filter in the address changes the open view without saving it: the open tab is marked **Edited** and its menu offers **Save view**. Picking another view drops them.

Lists load **50 documents at a time** from the server, with the total in the toolbar. **Load more** at the end of the list loads the next 50. It also loads by itself when you scroll to it. A type with 20,000 documents opens as fast as one with 20.

**Search** with `/`. The server searches every document of the list, not only the loaded ones. Each word must start a word of the preview title, a slug or the id: `hel wor` finds "Hello world".

**Sort** (in **Display**) with the type's `orderings`, by title, or by last update. You can also sort by creation (**Recently created**). Types with [publishing dates](../drafts-and-publishing.md#publishing-dates) can sort newest first by the published or updated date. The view's own sort is the default. **Custom (this view)** is a sort of the view's own that is none of these, such as one saved with the view or set in the address. Sorting, filters and the site switcher run on the server too, so they apply to the whole list and its count.

#### Filter by a field

**Filter** lists the fields of the open view under **Fields**: the view's columns first, then its other fields. Type in the menu to find one. Each has a short hint, such as *Documents it links to*.

A field offers **Is any of** and **Is none of** with one or more values, and **Not set**, which finds documents without a value. Search finds the values: the titles of the documents a reference links to, the tags people typed, a select's options, the sites, the people. A yes / no field offers **Yes**, **No** and **Not set**. `Cmd+Enter` (`Ctrl+Enter`) applies the filter.

The filter shows as a chip, such as *Categories: News, Guides* or *Tags: not agents*.

The fields offered:

- references and lists of references, such as **Categories** and **Byline**;
- lists of strings (tags);
- fields with a list of options;
- yes / no fields;
- **Sites**, for types published per site.

The entries write the view's own filter rows, so they are in the address and **Save view** keeps them:

- **Is any of** one value is one row (`categories` `in` `news`); several values are an OR group.
- **Is none of** is one row per value with `!in`, which also matches documents with no value.
- **Not set** is `!defined`. An empty list counts as not set.

Agents save the same filters with the `upsert_view` MCP tool or `PUT /v1/projects/<project>/datasets/<dataset>/views/<id>`. A view of the posts in News or Guides, without the tag `agents`:

```json
{
  "type": "post",
  "name": "News and guides",
  "kind": "table",
  "filter": [
    { "any": [
      { "field": "categories", "op": "in", "value": "news" },
      { "field": "categories", "op": "in", "value": "guides" }
    ] },
    { "field": "tags", "op": "!in", "value": "agents" }
  ]
}
```

The operators: [Notion-style pages › Database views](../notion-style-pages/database-views.md#database-views).

**Advanced** in **Filter** has the full builder: **Add filter** adds a row (a field, an operator, a value), and **Add OR group** a group that holds when one of its rows does ([Me, today and OR groups](../notion-style-pages/database-views.md#me-today-and-or-groups)). Its chip counts the rows that no field entry shows, such as *2 advanced filters*.

#### Charts open the list

A chart view lists its groups from the largest down: the label, a bar, the number and its share of the documents. The header says what is counted, by which field, and the total. A field with several values per document, such as categories, counts a post in each of its categories, and the header says so.

Click a group, or press `Enter` on it, to open the list filtered to it:

- It opens in the view you came from before the chart, else the type's table or list view.
- The filter is the field's entry, such as *Categories: News*, so it is a chip in the address that you can remove.
- **No value** opens the documents without a value (**Not set**).
- A month of a date opens the list with that month as its date range.
- **Other** is not a link: it holds the smaller groups.

The demo's **By category** view of the blog posts shows it.

#### Filter by date

**Date** in **Filter** takes a date of the type: its published and updated dates (`options.dates`), **Created** or **Last edited**. The ranges are **Any time**, **Today**, **Last 7 days**, **Last 30 days**, **This year** and **Custom range…**. A custom range includes both of its days, and either may be left open. The media library's **Uploaded** filter offers the same choices.

Days follow your browser's time zone. The active filter shows as a chip under the toolbar. It is kept in the URL (`?date=publishedAt:7d`), so it survives a reload and can be shared. Opening a document keeps it. It combines with search and the language filter.

**An empty list** says so when another dataset has documents of the type, and **Switch to <dataset>** opens the same screen there. Datasets you cannot read count as empty.

#### Bulk actions

Act on many documents at once from the selection bar: [Change several posts at once](../../manual/lists-and-filters.md#change-several-posts-at-once).

- **Selecting**: the wide list's table has a checkbox in each title cell and **select all** in the header; the list and gallery layouts have **Select** in the toolbar. In the pane, **⋯ → Select documents…** turns the rows into checkboxes. **Select all** selects every loaded row, not the whole list.
- **The actions** are in the bar at the bottom, and first in the command palette (`⌘K`) under "N selected":
  - **Publish** and **Unpublish**;
  - **Add to release…**: an active release, or **New release…** with a title;
  - **Set a field…**: a top-level text, number, yes/no, date, select, reference, person or byline field, and its new value (or **Clear the field instead**). It changes the drafts.
    - In a person, byline or reference field, **Replace a person** (or **Replace one with another**) swaps one for another and keeps the rest. **Replace** lists who the selected documents name now, people who left included;
  - **Run AI action…**: a [saved AI action](../ai-instructions.md#saved-ai-actions) of the type. It needs the AI module and AI access, runs one document at a time and spends the AI budget;
  - **Export JSON** ([Export and import documents](#export-and-import-documents));
  - **Move to Trash…**.
- **The check**: before anything changes, the dialog says how many documents will change and lists the skipped ones, grouped by reason, each linking to its document.
  - **Publish** of documents that are already published, of a type with a corrections log, has an optional **What changed?** block. It adds one note for readers to each of them, and says how many get it ([A note with a schedule or a bulk publish](../drafts-and-publishing.md#a-note-with-a-schedule-or-a-bulk-publish)).
- **The run**: a progress bar follows it. **Stop** stops it before the next batch. The summary has the skipped documents with their reasons.

Reasons a document is skipped include:

- it is already published, or not published;
- your role may not change its type;
- it is already in the release, or already has the value, or does not name the person you replace;
- its type has no such field;
- validation errors;
- published documents reference it, or it is a page with sub-pages (unless they are selected too);
- the AI instruction is for another type.

Each document is written on its own, with your permissions, validation, history, webhooks and the activity log. One that fails does not stop the others. Agents do the same with the `run_bulk_action` MCP tool and `POST /p/<project>/v1/data/bulk/<dataset>` ([HTTP API](../../reference/http-api/documents.md#bulk-actions)).

**Keyboard**: `↑` and `↓` move between rows (and gallery cards), `Enter` opens one, `→` moves to the open editor. While selecting, `Space` or a click ticks a row, `Shift`-click a range, `⌘A` / `Ctrl+A` all. `Escape` stops selecting.

A list of several types (a [Structure](../structure.md) list with more than one type) and the per-site rows of a per-site singleton have no views: they show compact rows with the same toolbar.

### Notion-style types

A type with [`editor: { mode: "document" }`](../notion-style-pages.md#make-a-type-notion-style) opens as its **home** instead of a document list:

- **A page sidebar**: the type's page tree, or its pages A–Z for a type without `tree`, with **New page**, a filter and a row menu (**Rename**, **Duplicate**, **Move to…**, **Delete…**). Rows show the page icons.
- **The database**: the view's cover and description, tabs for the type's saved views, **Add view** (the layouts the type can use) and the list's toolbar: **Search**, **Filter** and **Display** (the sort, the layout and its fields, a board's group, a gallery's cards and the properties). **Save view** stores the changes for everyone. It is the same database as a type's [wide list](#the-wide-list).
- **Table cells edit in place**, and board cards move between columns by drag or from their menu. Both save the page's draft with ordinary edits.
- **An open page** shows in the main area, next to the sidebar. Its trail shows the parent pages' icons.
- **The Content pane collapses** to a strip while the type is open. **‹ Content** in the sidebar header brings it back. Leaving the type restores it.
- **Resize the sidebar** by dragging its edge, or focus the edge and press `←` / `→`. Double-click resets it to 300 px.
- **Hide the sidebar** with `⌘\` (`Ctrl+\`), the header buttons or the command palette. **Pages** brings it back. Width and hidden state are kept per type.
- **Sub-pages** (in **Display**) in a tree type's table shows the rows as the page tree. Save the view to keep it.

Below 1024 px the sidebar opens as a sheet from the **Pages** button. The table and the board scroll sideways inside their frames.

![The demo's Editorial handbook as a Notion-style home: the page sidebar and the All pages table view](../../images/studio-notion-database.png)

The whole tour, task by task: [Pages and database views](../notion-style-pages/studio.md#pages-and-database-views).

### Editor header

The path shows in small type above the document title, for example *Content › … › Blog posts*. In Presentation it shows the document type instead.

- The title has a line of its own.
- The document's tools sit on the right. They move to a row of their own when the title would get too narrow.
- The header keeps a few controls and one document menu ([Document panels](#document-panels)).
- A document of a private type shows a **Private** badge with a crossed-out eye on the title's line, centred with the title. Badges from plugins sit there too.

### How the Studio shows private types and datasets

A crossed-out eye marks private content wherever the Studio names it. Private means: never returned to the website or public tokens. Only members and granted tokens read it. Details: [Private types and datasets](../access-control/private-content.md#private-types-and-datasets).

Where the lock shows:

- **Private types**: their items in the Content pane (a folder only when everything in it is private), the list, page sidebar and database headers, new-document menus and type pickers, the command palette's results and the Schema list.
- **Documents of a private type**: a **Private** badge in the editor header.
- **Private documents** of a type with per-document visibility: the **Private** badge in the editor header, the crossed-out eye on their row in document lists and in the command palette. These lists also have a **Visibility** filter (all, public or private). **Make private…** and **Make public…** are in the editor's document menu (**⋯** in the header) ([Private documents](../access-control/private-content.md#private-documents)).
- **Private datasets**: before the dataset name in the top bar, and in the dataset menu.

Point at the mark, or focus it with `Tab`, to read what private means. The mark is the same everywhere: a small grey crossed-out eye, in light and dark mode. A padlock is something else: a [locked document type](../content-modeling/deploying.md#locked-types).

### Panes

The desk keeps the editor wide enough for its form, however deep the Structure is. Panes that do not fit collapse to slim strips with a vertical title.

**Which panes collapse**

- The editor aims for about 784 px: the form's width plus a scrollbar. A plugin panel docked next to the form adds 320 px.
- The oldest panes collapse first.
- The list next to the editor collapses last. It stays open while the editor keeps at least 600 px.
- Without an open document, the panes collapse only when the placeholder on the right would get less than 320 px.
- The desk never scrolls sideways. The editor is always fully visible.

**Collapse and expand by hand**

- **Collapse a pane** with the collapse button at the right end of its header.
- **Expand a strip** by clicking it, or focus it and press `Enter`.
- An expanded pane stays open. Older panes collapse around it, and the editor gives up room down to 480 px.
- **Show the list next to the editor** with the button at the start of the editor header. It appears when that list is collapsed.
- A pane you collapse stays collapsed, even when there is room, while it stays on the path. A reload keeps it in the same browser tab.

**Resize**

- Drag the edge of a list to resize it, or focus the edge and press `←` / `→`. Double-click the edge to reset it.
- Widths are remembered per kind of pane (lists and document lists).
- While a document is open, a pane that collapsed for lack of room stays collapsed when you narrow a list, so the room goes to the editor.

**Very deep paths and narrow windows**

- When even the strips do not fit, the oldest ones fold into one **more panes** strip. Click it to pick a pane.
- Below 1024 px, the desk shows one pane at a time, with a back button in each header.
- Width changes animate, except when your system asks for reduced motion.

### Document panels

The editor header keeps three to five controls: the language, the AI menu, presence, comments, sharing and **⋯**, the document menu. **Release** and **Validation** come back into the header while they have something to say: the document is in a release, or it has errors or warnings.

The document menu (**Document actions and panels**), in this order:

- **Publishing**: Unpublish, Schedule… (Reschedule… while a schedule is pending), Discard changes and, for a type with an updated date, Minor change. People who can only read the document do not see this group.
- **Panels**: **History**, **Referenced by**, **Validation** (*No issues*, or the count), **Release** (the release or *Draft*), the plugin panels such as **SEO insights** (with their own count, where the plugin gives one), and **Website and sites** (the sites that show the document).
- **Inspect**: the JSON and **How to get** (`⌘⌥I`).
- **Document**: **Pin to the sidebar**, Duplicate, Save as template…, Export…, the type's automations and plugin actions.
- The document's visibility, then **Delete**.

**Share** is its own button in the header. The command palette (`⌘K`) lists every item of the menu, and Share.

Plugin panels keep their API: each one is a menu item that opens the same panel beside the form ([Document panels](../../reference/plugin-api/studio.md#document-panels)).

## Export and import documents

Any document or media file can travel to another project, on this server or another one. The export is the same archive (`.tar.gz`) as a dataset export, with only the selected documents and the media they use. Details: [Move documents to another project](../../self-hosting/backups-and-migration.md#move-documents-to-another-project).

### Export

1. Open **Export…**. It is in four places:
   - the editor's document menu (the **⋯** button in the header);
   - a document list's selection bar (**⋯ → Select documents…**, then **Actions › Export JSON**);
   - the media library's selection bar;
   - the **⋯** menu of a file's page.
2. Choose whether to include the documents they reference.
3. Choose whether to export published versions only.
4. Choose whether to include the files. It is on by default. Without them the archive is smaller, and it imports into a project that already has the same files.
5. Click **Download archive**.

The images and files the documents use come along, with their alt text, tags, credit and focal point.

### Import

1. Click **Import** (the archive icon) at the top of the Content pane. It is also in a document list's **⋯** menu, under **Import → From an export archive…** in the media library, and as **Import documents** in ⌘K.
2. Drop or choose the `.tar.gz`. The dialog checks it and lists every item as *New*, *Update*, *Unchanged*, *Skip* or *Error*. It shows validation problems and references that point nowhere.
3. Pick what happens with ids that exist here: keep them, overwrite them, or import copies with new ids.
4. Pick whether documents arrive as drafts or published.
5. Click **Import**. The summary links to the imported items.

Of each document, the draft is imported when the archive has one. Files go through this project's media settings. A file that is already in the library is reused.

## The list header

The list screens have one header, with the same controls in the same places:

- **All tasks** (in the Inbox): **All** and each kind's view;
- **Submissions**: each form, **All forms** and **Assigned to me**;
- **Activity**;
- the email logs: **Email › Log**, **Server admin › Email** and **Organization settings › Email**;
- **Media** (the library) and the dialog that picks a file for a field;
- the **Trash**: documents, comments, notes and discussions;
- the AI runs: **Settings › AI › Calls › Runs**.

The Content lists use this header too ([Documents](#documents)).

Tabs above the header are views of the list, such as the statuses of **Submissions**. **All** comes first, and each tab shows how many rows it has. The kinds of **All tasks** are a **View** menu instead, with the same counts.

The controls, from left to right:

- **The period**, where a list has one (Submissions, the AI runs): **Any time**, a preset such as **Last 7 days**, or a custom range. It is in the address with the filters.
- **Search**: type to search. `/` puts the cursor in it.
- **Filter**: pick a field, then one or more values. `F` opens the menu.
- **Display**: how the list looks and updates:
  - the sort and its order (the same as clicking a column header);
  - **Group by**, where a list has groups: the rows of the page under a heading per value, such as the kind of a task or the form of a submission;
  - **Properties**: the columns or details the rows show. The title always shows;
  - **Reset grouping and properties** goes back to the list's default;
  - the density of a table, **Comfortable** or **Compact**;
  - the layout, where a list has more than one (**Grid**, **List** and **Storage** in Media);
  - **Live**, where the list can stream new rows (Activity);
  - **Refresh**, and the screen's export where it has one.
- **The count**: how many rows match, such as "312 emails".
- **Copy link to this view** (the link icon). The file picker of a field has no link: it is a dialog.

**Group by** and **Properties** are in these lists:

- **All tasks › All**: group by kind, who asked or document type; show the kind, the document, who asked and the time.
- **Submissions**: group by status or assignee (and by form in **All forms**); show the details, the excerpt, the received time, the status, the assignee, the follow-up date and the files.
- **Media** in the **List** layout: group by kind, usage or the month it was uploaded; show the kind, the size, the dimensions, the upload date and the usage.
- **Trash**: group by type or who deleted it (by kind in comments, notes and discussions); show the type, when it was deleted and how long it is kept.

Grouping orders the rows of the page you see. `J` and `K`, `Shift`-click ranges and the bulk bar follow the grouped order.

Each filter shows as a chip under the header:

- Click a chip to change its values.
- Its × removes the filter.
- **Clear all** removes every filter and the search.

Some fields take one value at a time, because the list can show one at a time, such as the agent of the AI runs. Picking another value replaces the one before.

### Links to views

The search, every filter, the period, the view tab, the sort, the grouping (`group`) and the properties (`props`) are in the address. A reload, the back button and a shared link open the same view.

**Copy link to this view** copies that address without the page number. It is also in the command palette (`⌘K`) while the list is open. Paste it in a chat or a ticket. Whoever opens it sees the same list, as far as their own access allows.

The density is not part of the link. It is how you like to read, so the Studio keeps it in this browser for each list.

### Selection and bulk actions

Where a list has bulk actions (All tasks, Submissions, Media, the Trash), each row or tile has a checkbox:

- `J` and `K` move between rows. `X` selects or clears the row.
- Shift-click selects a range.
- The checkbox in the table's header selects every row of the page.

While rows are selected, the bulk bar takes the place of the header's row:

- how many rows are selected;
- **Select all**, while some rows of the page are not selected;
- the list's bulk actions;
- × to clear the selection.

### Agents

The parameters in the address are the list route's own, so an agent asks for the same view with `call_api` or the list's MCP tool. The AI runs, for example:

```text
list_ai_runs { q: "newsletter", sort: "cost", from: "2026-11-01" }
GET /v1/projects/<project>/ai/runs?q=newsletter&sort=cost&from=2026-11-01
```

The Studio sends the period as `from` and `to`. Grouping and properties change only how the Studio shows the rows, so the routes do not take them.

## Paged lists

Lists that can grow are paged on the server:

- Server admin › Users and Organizations;
- the activity table;
- the email log;
- members;
- API tokens;
- webhook deliveries;
- automation runs;
- releases;
- form submissions in Submissions;
- backup snapshots.

How the pager works:

- **Range and total**: under each list the pager shows the range and the total, such as "26–50 of 312 users". A list that fits on one page at the smallest page size has no pager.
- **Pages**: first, previous, numbered, next and last pages. On phones it shows "2 / 13".
- **Rows per page**: 25 to 500.
- **Sort**: click a column header to sort by it. Click again to reverse.
- **Address**: the page, the page size and the sort are in the address. A reload, the back button or a shared link opens the same page. Changing a filter, the search or the page size goes back to page 1.
- **Keyboard**: in a table, ↑ ↓ (or j k) move between rows and Enter opens one.

The same paging is in the [HTTP API](../../reference/http-api.md#paged-lists) and the MCP list tools.

Smaller lists the server returns whole are paged in the browser with the same pager: the firewall's recent events and the email suppressions.

## Tables

Every list of records in the Studio is the same table, from Datasets and Members to Redirects, the Dictionary, the Media list view and the schema review.

- **Narrow screens**: a table shows its key columns and moves the rest under the first one, or scrolls sideways inside its own box. The page never scrolls sideways.
- **Selection**: where a list has bulk actions (the Trash, the Media list view), the first column has checkboxes. The box in the header selects or clears the rows of the page. Shift-click selects the range from the last row you clicked.
- **Empty, loading and error**: an empty table says why and what to do next, the first load shows placeholder rows, and an error has **Try again**.
