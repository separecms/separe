---
updated: 2026-12-23
---

# Notion-style pages: database views

Saved database views of a type: their layouts, the database header, linked views in a page's text, filters, and views over HTTP and MCP. Views work for every document type, not only Notion-style ones.

In the Studio: [Work with lists, filters and views](../../manual/lists-and-filters.md).

The type option, its fields and the other pages of this guide are on [Notion-style pages](../notion-style-pages.md).

**On this page**

- [Database views](#database-views)
- [Views over HTTP](#views-over-http)
- [Views for agents (MCP)](#views-for-agents-mcp)

## Database views

A **view** shows the pages of a type as a table, a board, a list, a gallery, a calendar, a timeline, a map or a chart, or as a record view: a form that adds pages. Views are saved per project, dataset and type. A shared view is seen by everyone who can read the type; a **personal view** (`"personal": true`) only by the person who saved it.

Every document type has views, not only Notion-style ones: the Studio's document list of a type is its views, with the tabs above the list ([Studio › Documents](../studio/lists-and-views.md#documents)). Everything below works for any type. A type without a title field reads its row titles from `preview.select.title`, or from a `name`, `label` or `heading` field.

A view is:

```json
{
  "id": "needs-review",
  "type": "handbook",
  "name": "Needs review",
  "kind": "table",
  "columns": ["state", "owner", "reviewedAt", "reviewDue"],
  "sort": [{ "field": "reviewDue", "dir": "asc" }],
  "filter": [
    { "field": "state", "op": "!=", "value": "current" },
    { "field": "reviewDue", "op": "<=", "value": "2026-12-31" }
  ],
  "groupBy": null,
  "position": 2,
  "createdBy": "usr_…",
  "updatedAt": "…"
}
```

The parts:

- **`kind`**: the layout. `table`, `board`, `list`, `gallery`, `calendar`, `timeline`, `map`, `chart` or `record` ([Layouts](#layouts)).
- **`columns`**: fields shown as columns, on cards or next to the title. The title is always shown. Empty means the type's properties. In a record view, the fields its form fills in.
- **`sort`**: up to 5 keys. Text, numbers, dates, booleans, `_updatedAt` and `_createdAt` can be sorted.
- **`filter`**: up to 20 filters. All must hold. `{ "any": [ … ] }` is an OR group: one of its conditions must hold.
- **`personal`**: `true` keeps the view for you alone. Saving one needs only the right to read the type.
- **`groupBy`**: the board's columns. A `string` field with `options.list` or a `boolean`.
- **`groupOrder`**: the order of a board's columns, as values of the `groupBy` field, with `null` for the **No value** column. For example `["doing", "todo", "done", null]`. Columns you leave out follow in their usual order: the field's list, then other values, then **No value**.
- **`nested`**: `true` shows a table's rows as the page tree, sub-pages under their parent. Tree types only. The other layouts ignore it. Left out means `false`.
- **`cover`**: a gallery's card image. An `image` field of the type, or `"none"` for cards without images. Left out: the type's preview image.
- **`cardSize`**: a gallery's card size. `small`, `medium` (the default) or `large`.
- **`date`**: a calendar's or timeline's date field ([Calendar](#calendar), [Timeline](#timeline)).
- **`endDate`**: a timeline's end field.
- **`geo`**: a map's geopoint field ([Map](#map)).
- **`chart`**: a chart's group, measure and look ([Chart](#chart)).
- **`position`**: the tab order, lower first. A new view goes last.

A field is one of:

- a schema field path: `state`, `seo.title`, `slug` (its `current` value);
- a built-in: `_updatedAt`, `_createdAt`, `_id`, or `status` for the publication status (`draft`, `changed` or `published`). When the type has its own `status` field, the publication status is `_status`. Translated types add `_lang` (the language) and site-scoped types `_sites` (the sites).

Filter operators are the [Query tool's](../querying.md#build-a-query-without-writing-groq) and work the same way:

- Text: `==`, `!=`, `match` (contains; not on fields with a list of values), `defined`, `!defined`.
- Numbers and dates: `==`, `!=`, `<`, `<=`, `>`, `>=`, `defined`, `!defined`.
- Booleans: `true`, `false`, `defined`, `!defined`.
- A reference: `==`, `!=` (compares the id), `defined`, `!defined`. The value can be `"@page"`, the page a linked view sits in ([This page](#this-page-and-the-blocks-own-filters)).
- A list of strings or of references: `in` (contains the value), `!in` (does not contain it; a page without the list matches too), `defined`, `!defined`. An empty list is not defined.
- Other fields: `defined`, `!defined`.
- People (`user` fields): `==`, `!=` (one person), `in` and `!in` (a list of people), `defined`, `!defined`.
- The language and the sites, built-ins of translated and site-scoped types: `_lang` with `==` and `!=` (a language id, such as `de`); `_sites` with `in` and `!in` (a site id), `defined`, `!defined`. Both can be columns too.
- The publication status: `==`, `!=`.

### Layouts

A view's `kind` decides how its rows look:

- **`table`**: one row per page, one column per property. Cells edit in place.
- **`board`**: cards in columns, one column per value of `groupBy`. Drag a card to another column to change the value. Drag a column by its header to reorder the columns, or use **Move left** and **Move right** in the column's menu; **Save view** keeps the order (`groupOrder`). A board wider than the screen scrolls sideways.
- **`list`**: compact rows. Each row shows the page's image or icon, the title and, under it, the view's `columns`. Pick a few: a list is for scanning.
- **`gallery`**: cards in a grid. Each card shows the `cover` image, the title and the view's `columns`. `cardSize` sets the width of the cards; the grid fills the width it has.

A gallery of the demo's blog posts, with the post image, the author and the date:

```json
{
  "id": "post-covers",
  "type": "post",
  "name": "Covers",
  "kind": "gallery",
  "cover": "mainImage",
  "cardSize": "medium",
  "columns": ["author", "publishedAt"],
  "sort": [{ "field": "publishedAt", "dir": "desc" }]
}
```

`cover` and `cardSize` apply to galleries only: another layout with them answers `view_invalid`. A `cover` that is not an image field answers `view_invalid` too, with the type's image fields in the hint.

The layouts after the gallery place pages by their values, or add pages:

- **`calendar`**: pages on the day of a date field, by month or week.
- **`timeline`**: one bar per page, from a start date to an end date.
- **`map`**: a pin per page at a geopoint field.
- **`chart`**: how many pages, or the sum of a number field, per value of a field.
- **`record`**: a form that creates one page at a time.

Each is described below. Their own keys (`date`, `endDate`, `geo`, `chart`) apply to their layouts only: another layout with them answers `view_invalid`.

In the Studio:

- **+ Add view** offers the layouts the type can use: a board needs a field to group by, a calendar and a timeline a date field, a map a geopoint field, and a form the right to create pages.
- **Display › Layout**, in the list's toolbar, switches the open view to another layout. Switching keeps the filters, the sort and the properties, and picks the new layout's fields: the first date field, the first location field, the first select field to chart.
- Change those fields under the layout in **Display** (**Show documents on**, **Start** and **End**, **Location**, the chart's **Group by** and **Measure**).

Every layout works in the desk's narrow document list and in the wide list, down to 375 px.

#### Calendar

A calendar view places each page on the day of its `date` field: a `date` or `datetime` field of the type, or `_createdAt` / `_updatedAt`. It is the publishing calendar's own month and week grid.

```json
{
  "id": "post-calendar",
  "type": "post",
  "name": "Calendar",
  "kind": "calendar",
  "date": "publishedAt",
  "columns": ["author"]
}
```

- **Move a page**: drag it to another day, or open it and pick **Move to…** (the keyboard and phone path). The date is saved as a draft edit, like a change in the editor. A `datetime` keeps its time of day.
- **Add a page on a day**: **+** on the day creates a page with that date and opens it.
- **Colours**: by publication status. Drafts are amber, published pages with changes violet, published pages green.
- **Pages without a date** are not on the calendar. A note under the toolbar counts them.
- **Phones and narrow panes**: a compact month, with the chosen day's pages under it.
- **Time zone**: days are in the project's time zone (**Settings › General**, UTC without one), as for the view's filters and the publishing calendar. When it is not your browser's zone, the toolbar says which zone the days are in. A moved `datetime` keeps its time of day there, with its seconds, across a change of summer time too.

Nobody moves or adds pages without the right to edit the type. `_createdAt` and `_updatedAt` cannot move, and a read-only field neither.

#### Timeline

A timeline view draws one bar per page, from its `date` field to its `endDate` field. Both are `date` or `datetime` fields of the type. Without `endDate`, or without a value in it, the bar is one day long.

```json
{
  "id": "review-timeline",
  "type": "handbook",
  "name": "Review timeline",
  "kind": "timeline",
  "date": "reviewedAt",
  "endDate": "reviewDue"
}
```

- **Zoom**: **Week**, **Month** or **Quarter**. **Earlier** and **Later** move along the time.
- **Move a bar**: drag it. Both dates move by the same days.
- **Change one date**: drag the start or the end of the bar.
- **Keyboard**: focus a bar. The arrow keys move it by a day; Shift with the arrow keys changes its end. The change is saved a moment after the last key, or when the focus leaves the bar.
- **Touch screens**: scroll the timeline and tap a bar to open the page. Dragging needs a mouse or a pen.
- **Open a page**: click its bar or its title.

Each change is one draft edit of the page. The timeline scrolls inside its own box, so a phone shows no horizontal page scroll.

#### Map

A map view shows a pin per page at its `geo` field, a `geopoint` field of the type. An area or a line shows as a pin at its middle. The map is the map field's own: the project's map style from **Settings › Media › Embeds and maps**.

```json
{
  "id": "showcase-venues",
  "type": "fieldShowcase",
  "name": "Venues",
  "kind": "map",
  "geo": "venue"
}
```

- **Open a page**: click a pin, or focus it and press Enter.
- **The places**: the pages are listed under the map as links, with their coordinates. The list is the keyboard path, and it works when the browser cannot draw the map.
- **Pages without a location** are not on the map. A note counts them.

#### Chart

A chart view counts the pages, or adds up a number field, per value of a field. It is read-only.

```json
{
  "id": "posts-by-category",
  "type": "post",
  "name": "By category",
  "kind": "chart",
  "chart": { "by": "categories" }
}
```

`chart` takes:

- **`by`**: the field to group by. A `string` field (a select or any text), a `number` field with `options.list`, a `boolean`, a reference or a list of references (grouped by the document, labelled with its title), a list of strings, the publication status, or a `date` or `datetime` field (by month).
- **`sum`**: a number field to add up. Left out: the chart counts pages.
- **`type`**: `bar` (the default) or `line`.

How the groups are counted:

- A page with several values (two categories) counts in each of them.
- Pages without a value form the last group, **No value**.
- A select's values come in the list's order, months in time order with empty months between them, and the other groups largest first.
- At most 50 groups; the rest are folded into **Other**.

The numbers cover every page the view's filters and the search match, not only one page of rows. The Studio lists the groups with a bar, the number and the share, and a click on a group opens the list filtered to it ([Charts open the list](../studio/lists-and-views.md#charts-open-the-list)). A reference to a document you may not read is labelled with its id.

#### Record

A record view is a form that creates pages of the type, one at a time. It fills in the view's `columns`, after the title field. A record view lists no pages. It is not a website form: those are [form types](../forms.md).

```json
{
  "id": "quick-post",
  "type": "post",
  "name": "Quick post",
  "kind": "record",
  "columns": ["author", "categories", "excerpt"]
}
```

- **The inputs**: the editor's own, so every field type, option and condition works as in the editor.
- **Fields**: the type's own top-level fields. Hidden, read-only and computed (`inverse`) fields cannot be in a record view, nor `parent`, `order` and `icon` (the page tree's and the page editor's own).
- **Values**: the values the view's filters ask for (*Kind is Party*) start the form. What the person enters is what is created.
- **Required fields** are checked before **Create**.
- **What Create does**: it creates a draft with the values. The values the view's filters ask for are added, as for any new page of the view.
- **Who can create**: people with the right to create pages of the type. Others see that they cannot.

### The database header

The full-width database shows a **header** above its title: a cover image and a description. It belongs to the database (the type), so every view of the type shows the same header.

- **Add cover**: upload an image or pick one from the media library. **Change cover** replaces it or removes it.
- **Add description**: write it in place. It is saved when you leave the field, or with ⌘ Enter; Esc cancels.
- **Without a description of its own**, the database shows the type's description from the schema. Click it to write the database's own, starting from that text.

The buttons show on hover, on keyboard focus and always on touch screens. Changing the header needs the right to change shared views of the type (`content:write` on it). Others see the header without the buttons.

The header is saved at once. The views and their unsaved changes are not touched. There is one header per type and dataset. It is kept like the type's views: a type removed from the schema keeps its header, and the header shows again when the type comes back.

Read it with the type's views, or on its own (`content:read`):

```bash
curl -s "$SEPARE/v1/projects/$PROJECT/datasets/production/types/post/header" \
  -H "Authorization: Bearer $TOKEN"
```

The answer:

```json
{
  "type": "post",
  "header": {
    "cover": "image-<hash>-1600x900-jpg",
    "description": "Every post of the blog."
  },
  "updatedAt": "…",
  "updatedBy": "usr_…"
}
```

Change it with `PATCH` (`content:write` on the type). Only the parts you send change:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/datasets/production/types/post/header" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "description": "Every post of the blog." }'
```

- **`cover`**: an image asset id. Upload the image first. `null` removes the cover.
- **`description`**: plain text, at most 2,000 characters. `null` removes it, so the type's description shows again. An empty description (`""`) is kept: the database then shows no description at all.
- **`dryRun`**: `true` (or `?dryRun=true`) checks the change and returns the result without saving it.

The answer is `{ type, header, updatedAt, updatedBy, changed }`. A type you cannot read answers `404`, as for its views. Agents change it with `call_api` on the same route ([Views for agents](#views-for-agents-mcp)).

A view has no header of its own: a view saved with `header` answers `422 view_invalid` with the path `header` and a hint to this route.

### Linked views

A **linked view** shows a view of another database inside a page: the tasks of a project, the posts of this month on the publishing page. It is a block of the page's text.

- **In the page editor**, type `/` and choose **Linked view**, or use **+ Insert**. The panel opens: pick the **Database** (a document type) and the **View** (one of its shared views). The block shows at once.
- **The block** shows the view's rows in the view's layout (a table, a board, a list, a gallery, a calendar, a timeline, a map or a chart), compact: long lists scroll inside the block. The type's title, the view's name and how many documents match are above them. **Open** goes to the full view in its database.
- **To pick another view**, select the block and choose **Edit**.
- **Filter** and **Sort** in the block's header change this block only: the view stays as it is saved ([This page and the block's own filters](#this-page-and-the-blocks-own-filters)). Change the view's own filters, sort and columns in the database itself.
- **A record view** shows a link to its form instead of the form.
- **Personal views** are not offered: other readers of the page could not see them.

Turn linked views on for a type's body:

- **In the Studio**: **Settings › Page layout › Linked views in the text** in the type builder. It needs a rich text field for the body.
- **In the schema**: add `{ "type": "databaseView" }` to the body's `of`, next to `{ "type": "block" }`. Any Portable Text field takes it, not only the body of a Notion-style type.

```json
{ "name": "body", "type": "array", "of": [{ "type": "block" }, { "type": "databaseView" }] }
```

The block stores the view's id, and its own filters and sort when it has them:

```json
{ "_type": "databaseView", "_key": "k3", "view": "tasks-by-state" }
```

- **`view`**: the id of a shared view in the same dataset (`list_views`), or a default view such as `default.task.table`. Required.
- **`filter`**, **`sort`**, **`filterMode`**: the block's own filters and sort. Left out when it has none ([This page and the block's own filters](#this-page-and-the-blocks-own-filters)).

The page names its view to everyone who reads it, so validation refuses (`view_unavailable`, an error):

- a default view of a private type (the type's name is in the id) or of a type the schema does not have;
- someone's personal view (other readers cannot see it).

A view that does not exist (deleted, or of another dataset) is a warning, `view_missing`: the page shows the placeholder.

The member sits next to `{ "type": "block" }` in the field's `of` and takes no `name`. Inside a `block` member's own `of` (inline) it is refused.

**Who sees what.** Everyone reads the block with their own access, as if they opened the view:

- A reader who cannot read the view's type sees a placeholder: *This view is not available*. Never its rows, titles or counts. A private type is the same for everyone who cannot read it.
- Private documents (per-document visibility) are left out of the rows and the count, as in every view.
- A view that was deleted, or a type that was removed, shows the same placeholder. The page keeps the block; an editor picks another view with **Choose another view**.
- A view that names a field the schema no longer has still shows its rows, with a warning above them ([Database views](#database-views)).

**For agents.** The block is ordinary content:

- Write it with `create_document` or `edit_document`: `{ "_type": "databaseView", "view": "<view id>" }` in the body. A block without a view is refused (strict writes).
- In Markdown it is a line of its own. A Markdown body written back keeps the block. In a field that takes no linked views, the line stays text:

  ```text
  [databaseView: query_view { "id": "<view id>" }]
  ```

- `get_document { format: "text" }` writes that line with the page, the block and the block's own filters, so it holds `query_view`'s arguments as they are:

  ```text
  [databaseView: query_view { "id": "<view id>", "pageId": "<page id>", "block": "<_key>",
    "linked": { "filter": [ … ] } }]
  ```

- Read the rows with `query_view { "id": "<view id>" }`. Pass `pageId` and `block` too, and you read them as the page shows them. A view you cannot read answers `404`.

**Websites** do not get linked views: anonymous readers and public reads (no `content:read`) receive the document without its `databaseView` blocks, so a view id never reaches a website. Ask the view for its GROQ (**How to get**, or `groq` in the rows answer) and query the same list on the website.

#### This page and the block's own filters

A linked view can show the rows that belong to the page it sits in: the tasks of this project, the meetings under this page. Two parts make it work:

- **`"@page"`** is a filter value: the page the linked view sits in. In the Studio it is **This page**, the first choice of a reference filter.
- **The block's own filters and sort.** **Filter** and **Sort** in the block's header change the block, not the view.

`"@page"` works on these fields:

- a reference, with `==` or `!=`;
- a list of references, with `in`;
- an inverse relation, with `in`.

On any other field it answers `view_invalid`. A tree type's pages also filter by their **Parent page**: *Parent page is This page* lists the sub-pages of the page.

Put `"@page"` in a shared view, and one view serves every page. In the demo, a backlog item's `page` field points at its handbook page:

```json
{
  "id": "page-backlog",
  "type": "backlogItem",
  "name": "Backlog of this page",
  "kind": "board",
  "groupBy": "status",
  "filter": [{ "field": "page", "op": "==", "value": "@page" }]
}
```

Or keep the view general and give each block its own filter:

```json
{
  "_type": "databaseView",
  "_key": "k3",
  "view": "backlog-all",
  "filter": [{ "field": "page", "op": "==", "value": "@page" }],
  "sort": [{ "field": "due", "dir": "asc" }]
}
```

The block's own parts:

- **`filter`**: up to 20 filters, the same shapes as a view's. They are added to the view's filters.
- **`filterMode`**: `"and"` (the default) adds them. `"replace"` uses only the block's filters. In the Studio, switch off **Also the view's filters** in the block's **Filter** menu.
- **`sort`**: up to 5 keys. It replaces the view's sort. Left out: the view's sort.

The shape is checked when the page is saved (`type_mismatch` at the part; a text value is at most 1,000 characters). A key a filter does not have is a warning (`unknown_field`) and is ignored. The fields are checked against the view's type when the rows are read: a filter on a field the type lost is left out, with a warning above the rows.

**Who sees what.** `"@page"` reads the page as the reader: a reader who cannot read the page gets no rows for it (`404`, as for a page that does not exist). Everything else is as for any linked view: private documents stay out, and a reader who cannot read the view's type sees the placeholder.

**In the database.** A view with `"@page"` has rows only inside a page. Opened in its database, it says so instead of showing rows: *This view shows the pages of the page it is linked in*. Remove the filter there, or link the view in a page.

**In the calendar.** The calendar and its feeds read a view outside any page, so there `"@page"` matches nothing: a `"@page"` condition is false, and an OR group keeps its other conditions. The calendar's view filter does not offer these views.

**A new page.** Until a page is saved, a linked view that uses `"@page"` says its rows show once the page is saved. A page that exists only in a release is read in that release.

**Over HTTP.** The rows route takes the page, and the block's own filters, in its body ([HTTP API › Documents views](../../reference/http-api/datasets.md#documents-views)):

```bash
curl -s -X POST "$SEPARE/v1/projects/$PROJECT/datasets/production/views/backlog-all/rows" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
        "page": "handbook-technical-seo",
        "linked": { "filter": [{ "field": "page", "op": "==", "value": "@page" }] }
      }'
```

- **`page`**: the id of the page the view sits in. `"@page"` is this id, as the parameter `$page` in the view's GROQ.
- **`block`**: with `page`, the `_key` of the page's `databaseView` block. Its own filters and sort apply, read from the page as you read it.
- **`linked`**: `{ "filter", "sort", "filterMode" }`, the block's own parts sent directly (the Studio sends them while you edit). The answer's `linked` says what was applied.

A view with `"@page"` read without `page` answers `400 view_needs_page`, with a hint.

### Me, today and OR groups

A view can follow whoever opens it, and the day it is opened.

- **`"@me"`** is the person reading the view, on a person field: *my open tasks* works for everyone. A project token acts for nobody, so `"@me"` matches nothing for it.
- **`"@today"`**, **`"@today-30d"`**, **`"@today+7d"`** are days relative to today, on a date or datetime field with `==`, `!=`, `<`, `<=`, `>`, `>=`. `due < "@today"` lists what is overdue.
- **`within`** takes a period: `today`, `yesterday`, `tomorrow`, `this_week`, `last_week`, `next_week`, `this_month`, `last_month`, `next_month`, `this_year`, `last_30_days` (the 30 days up to and including today) or `next_7_days` (today and the 7 days after it). Any number of days works. Weeks start on Monday.
- Today is the day in the project's time zone (**Settings › General**), UTC without one.
- **OR groups**: `{ "any": [ … ] }` holds when one of its conditions does. It sits in the filter list like any filter, so *mine, and due this week or without a date* is two entries. Groups do not nest and cannot test the publication status.

```json
{
  "id": "my-week",
  "type": "handbook",
  "name": "My week",
  "personal": true,
  "filter": [
    { "field": "owner", "op": "==", "value": "@me" },
    { "any": [
      { "field": "reviewDue", "op": "within", "value": "this_week" },
      { "field": "reviewDue", "op": "!defined" }
    ] }
  ]
}
```

The rows route and `query_view` resolve these values for the reader. The view's GROQ (`groq`, the Studio's **How to get**) carries their values for you, today, and says `dynamic: true`. `"@page"`, the page a linked view sits in, is described under [This page](#this-page-and-the-blocks-own-filters).

### Default views and how a view runs

A type without shared views gets two views that are not stored:

- **Table** (`default.<type>.table`): the properties, newest first. A translated type adds the language (`_lang`), and a site-scoped type the sites (`_sites`) when the project has more than one site.
- **Board** (`default.<type>.board`), when the type has a groupable property: grouped by the first one.

Once a type has a shared view, only the saved views are listed. The default views can still be read by id. Your personal views come after the shared ones.

The server writes a view as GROQ-lite and runs it through the normal query path, as you. Your dataset scope, type scopes and private-type grants apply as to any query. The `match` operator and `defined` behave exactly as in GROQ.

A saved view that names a field the schema no longer has still runs. That part is left out, and `warnings` says so. Saving the view again keeps the parts that come back unchanged, so it can still be renamed or moved; a new or changed part is checked against the schema.

### Sub-pages (nested views)

A table view with `"nested": true` lists the pages of a [tree type](../knowledge-base.md#the-tree-option) as their tree:

- **Order**: each page comes under its parent. Siblings follow the view's `sort`. Without a sort, they keep the tree's order, as in the sidebar.
- **Expanded rows**: only the top level shows at first. Expand a row to show its sub-pages.
- **Filters**: the rows are the matching pages plus their ancestors. An ancestor that does not match is a **context** row. The ancestors start expanded, so every match shows.
- **Counts**: `total` counts the matching pages, not the context rows.
- **Paging**: the server nests the rows first, then pages them. Every page of the answer is full, and a parent always comes before its sub-pages.

## Views over HTTP

Saved views of every kind share one route set. Database views are the kind `documents`:

```text
/v1/views/documents?scope=project:<projectId>&dataset=<dataset>
```

`dataset` defaults to the project's default dataset. The rows of a view are read under the dataset:

```text
/v1/projects/:projectId/datasets/:dataset/views/:id/rows
```

List the views of a type (`content:read`):

```bash
curl -s "$SEPARE/v1/views/documents?scope=project:$PROJECT&dataset=production&type=handbook" \
  -H "Authorization: Bearer $TOKEN"
```

The demo answers its eight saved views:

- `all-pages`: a table sorted by title.
- `by-state`: a board grouped by `state`.
- `needs-review`: a table filtered on `state` and `reviewDue`.
- `by-team`: a board grouped by `team`.
- `priorities`: a board grouped by `priority`.
- `meeting-notes`: a table of the meeting fields, filtered on `meetingDate` and newest first.
- `review-timeline`: a timeline from `reviewedAt` to `reviewDue`.
- `open-work`: a table of the pages with open tasks, filtered and sorted on computed properties.

A type without saved views answers its default views instead.

The demo's blog posts (`type=post`) have five:

- `all-posts`: a table.
- `post-covers`: a gallery of `mainImage`.
- `reading-list`: a list with the author and the published date.
- `post-calendar`: a calendar on `publishedAt`.
- `posts-by-category`: a chart of the posts per category.

The field showcase (`type=fieldShowcase`) has `showcase-all`, a table, and `showcase-venues`, a map of `venue`.

Save a shared view (`content:write`; a personal view with `"personal": true` needs only `content:read`). Check it first with `dryRun`:

```bash
curl -X PUT \
  "$SEPARE/v1/views/documents/stale-pages?scope=project:$PROJECT&dataset=production&dryRun=true" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
        "type": "handbook",
        "name": "Stale pages",
        "kind": "table",
        "columns": ["state", "reviewedAt", "priority"],
        "sort": [{ "field": "reviewedAt", "dir": "asc" }],
        "filter": [{ "field": "state", "op": "!=", "value": "current" }]
      }'
```

Send it again without `dryRun=true` to save it. A new view answers `201`, a replaced one `200`: `{ view, created }`.

Read its rows (`content:read`):

```bash
curl -s -X POST "$SEPARE/v1/projects/$PROJECT/datasets/production/views/stale-pages/rows" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "limit": 50 }'
```

The shape of the answer:

```text
{ view, total, next,
  rows: [
    { _id, title, icon, status, _updatedAt,
      values: { "state": "review", "reviewedAt": "2025-12-01", "priority": null } },
    …
  ] }
```

Edit the rows with the ordinary document routes: patch a property cell, or move a card on a board by setting its group field. Views add no write path.

The rows body (paging, a date range, a board column, an extra filter, nested pages), what boards, calendars, maps and charts add to the answer, and the other view routes: [HTTP API: Saved views](../../reference/http-api/datasets.md#saved-views).

## Views for agents (MCP)

Five tools handle views, in the `pages` [toolset](../../reference/mcp-tools.md#toolsets) and the policy groups `content.read` and `content.write`. They are not in the default tool list. Reach them in one of three ways:

- call the tool by its name;
- run it through `call_tool { name, arguments }`, for clients that call only listed tools;
- add the toolset to the MCP URL, `?toolsets=core,pages`, to list them.

The tools' descriptions point at [Database views](#database-views) for the layouts, fields and filters.

**`list_views`**: the views of a type, or its defaults, then your personal views. With `type`, the answer also has the type's database `header`.

```text
list_views { type?, dataset? }
```

**`upsert_view`**: create or replace a view of any document type. `layout` is one of the [layouts](#layouts), `table` by default. `personal: true` keeps the view for the agent alone.

```text
upsert_view { id, type, name, layout?, columns?, sort?, filter?, groupBy?, groupOrder?, nested?,
              cover?, cardSize?, date?, endDate?, geo?, chart?, template?,
              personal?, position?, dryRun?, dataset? }
```

- A gallery takes `cover` (an image field, or `"none"`) and `cardSize` (`small`, `medium`, `large`).
- A calendar takes `date`, a timeline `date` and `endDate`, a map `geo`.
- A chart takes `chart: { by, sum?, type? }`.
- A record view fills in its `columns`.

**`delete_view`**: delete a saved view. Destructive: run it with `dryRun: true`, then with `confirm: true`.

```text
delete_view { id, dryRun?, confirm, dataset? }
```

**`query_view`**: the rows of a view, with each row's `subtitle` and `media`, and `people` for the people the rows name ([People in answers](#people-in-answers)).

```text
query_view { id, cursor?, limit?, perspective?, group?, lang?, view?, expand?, collapse?,
             where?, params?, range?, pageId?, block?, linked?, dataset? }
```

- A nested view: `expand: "all"` returns the whole tree.
- `where` narrows the view further, for example `"title match $q"` with `params: { "q": "intro*" }`.
- A calendar or timeline takes `range`, and its rows carry `start` and `end`. A map's rows carry `point`. These three answer `missing` and take up to 1,000 rows.
- A chart answers `chart`, its grouped numbers.
- A linked view takes `pageId` (for `"@page"`), and `block` or `linked` for its own filters and sort ([This page](#this-page-and-the-blocks-own-filters)).

**`export_csv`**: the rows as CSV text ([CSV import and export](../csv.md)).

```text
export_csv { id, allFields?, perspective?, lang?, view?, dataset? }
```

`list_views`, `upsert_view` and `delete_view` also take `kind` for the other saved views (`activity`, `analytics`). Database views are `documents`, the default.

**The database header** ([The database header](#the-database-header)) has no tool of its own. Use `call_api`. Only the parts you pass change, and `null` removes one. It needs `content:write` on the type:

```json
{
  "name": "call_api",
  "arguments": {
    "method": "PATCH",
    "path": "/v1/projects/<project>/datasets/production/types/post/header",
    "body": { "description": "Every post of the blog." },
    "dryRun": true
  }
}
```

A typical session against the demo:

```text
list_views { "type": "handbook" }
→ { views: [{ id: "all-pages", kind: "table", … },
            { id: "by-state", kind: "board", groupBy: "state", … }, …] }

upsert_view { "id": "high-priority", "type": "handbook", "name": "High priority",
              "filter": [{ "field": "priority", "op": "==", "value": "High" }],
              "dryRun": true }
→ { view: { … }, created: true, dryRun: true }

query_view { "id": "by-state", "group": "review" }
→ { rows: [{ _id: "handbook-publishing-schedule", title: "Publishing schedule",
             icon: "🗓️", values: { … }, group: "review" }, …], total: 7 }

upsert_view { "id": "team-cards", "type": "author", "name": "Team", "layout": "gallery",
              "cover": "avatar", "cardSize": "small", "columns": ["role"] }
→ { view: { id: "team-cards", kind: "gallery", cover: "avatar", cardSize: "small", … },
    created: true }

query_view { "id": "posts-by-category", "limit": 1 }
→ { chart: { by: "categories", measure: "count",
             buckets: [{ value: "guides", label: "Guides", count: 12 }, …], total: 18 }, … }

query_view { "id": "review-timeline", "range": { "from": "2026-11-01", "to": "2026-12-31" } }
→ { rows: [{ _id: "handbook-style-rules", title: "Style rules",
             start: "2026-03-14", end: "2026-11-30", … }, …], missing: 5, … }
```

A rejected view answers `view_invalid` with `details.path`, such as `filter[0].op`, and a hint with the allowed values. Edit pages with `edit_document`, and move them in the tree with `move_page`.

[Rollups and formulas](connected-pages.md#rollups-and-formulas) are columns, filters and sorts like any field. To add one, an agent previews it, then saves the type:

```text
call_api { "method": "POST",
           "path": "/v1/projects/<project>/schema/types/handbook/computed-preview",
           "body": { "field": "openItems", "definition": { …the type with the new field… } } }
→ { groq: "(count(*[_type == \"backlogItem\" && page._ref == ^._id …]))", returns: "number",
    issues: [], value: 2,
    sample: { _id: "handbook-technical-seo", title: "Technical SEO checks" } }

upsert_type { "definition": { …the same type… }, "dryRun": true }

query_view { "id": "open-work" }
→ { rows: [{ _id: "handbook-technical-seo",
             values: { openItems: 2, nextItemDue: "2026-11-20", overdue: true, … } }, …] }
```

### People in answers

A person value is stored as a user id: `{ "_type": "userRef", "id": "usr_…" }` in a `user` field such as `owner`. Values stay as stored, so you can send them back in a patch.

`get_document { format: "text" }`, `query_view` and the rows route add `people`, the people the answer names:

```text
people: {
  "usr_ada": { name: "Ada Lovelace", avatar: "https://…" },
  "usr_old": { name: "Former member", former: true }
}
```

What each entry says follows the [profile](../profiles.md) rules, so a person value never tells more than the profile does:

- **People in the project** (a Studio session, an account connection, a personal agent token) and project admins:
  - `name` is the name members see: the display name when members may see it, else the account name. A member without a name is `Member`.
  - `avatar` is the profile picture, with the profiles module on, when members may see it.
  - `former: true`, named `Former member`, is an account that is gone or a person who left the project.
- **A project token** (other than an admin token):
  - `Member` for every id: members, people outside the project and unknown ids alike. It never gets `former`, so it cannot find out who works on the project.
  - The profiles module on and the person's project profile public: the display name and the picture, each only when it is public. Never the account name.

An email is never in `people`. Anonymous readers get no `people`. `get_document { format: "text" }` also writes the labels into `text` and each property's `text`.

GROQ returns the stored ids. `owner->` reads the person's public [profile](../profiles.md) when the profiles module is on; for names, read the page or the view.

To read one page with its icon, cover and properties, use `get_document { format: "text" }`. It returns `properties` with each value as stored and as text ([Knowledge base: the tools](../knowledge-base.md#the-tools)).
