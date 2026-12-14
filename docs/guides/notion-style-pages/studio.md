---
updated: 2026-12-14
---

# Notion-style pages: the Studio tour

A tour of Notion-style pages in the Studio: the page editor, and the type's database screen with its page sidebar, views, table and boards.

The type option, its fields and the other pages of this guide are on [Notion-style pages](../notion-style-pages.md).

**On this page**

- [The page editor](#the-page-editor)
- [Pages and database views](#pages-and-database-views)

## The page editor

A type with `editor: { mode: 'document' }` opens its documents as pages. It is the same [document editor](../studio/editor.md#editor) in another layout: the header, the tabs, the footer (publish, schedule, preview), autosave, validation, drafts, releases and the language switch work as for every other type.

![A Notion-style page in the Studio: the cover, the icon, the title, the properties and the start of the text](../../images/studio-notion-page.png)

**In this section**

- [Open a page](#open-a-page)
- [Add an icon and a cover](#add-an-icon-and-a-cover)
- [Edit the title](#edit-the-title)
- [Edit properties](#edit-properties)
- [Show an empty property](#show-an-empty-property)
- [Add a property to every page](#add-a-property-to-every-page)
- [Write the text](#write-the-text)
- [Other fields, groups and views](#other-fields-groups-and-views)
- [Keyboard](#keyboard)
- [On a phone](#on-a-phone)

### Open a page

Open a document of a Notion-style type in **Content**. It opens on the **Page** tab, next to the type's page sidebar ([Pages and database views](#pages-and-database-views)).

From top to bottom the page has:

- the cover and the icon, when the type has them (`cover: true`, `icon: true`);
- the title, from the type's `editor.title` field (default: the field named `title`);
- the properties: the type's other fields, one per row (`editor.properties` sets which ones and their order);
- **+ Add property** (an empty property of the type) and **+ New property** (a field for every page, with `schema:write`);
- the text, from the type's `editor.body` field (default: its first Portable Text field).

A page tree type (`tree`) lists its child pages under the text, as in the [knowledge base](../knowledge-base.md). After them comes **Backlinks**: the documents that link to this page ([Mention and link pages](#mention-and-link-pages)).

In the demo, open **Start here › Onboarding**. It has all of these: a cover, an icon, its filled-in properties (**Priority** among them), **+ Add property** with the empty ones, a long text with an outline, and its child pages under the text.

### Add an icon and a cover

Hover over the title. **Add icon** and **Add cover** appear above it. On a touch screen they are always there.

To set the icon:

1. Click **Add icon**.
2. Pick an emoji, or search for one by name (`rocket`, `idea`, `book`). **Random** picks one for you.

Click the icon to change it, or to remove it with **Remove icon**. You can also paste any emoji into the search box.

To set the cover:

1. Click **Add cover**.
2. Choose **Upload image** or **Choose from library**. You can also drop an image file on the cover.

Hover over the cover for its actions:

- **Change cover** uploads another image or picks one from the library.
- **Reposition** opens the focal point editor. Click or drag to the part of the image that should stay in view, or move it with the arrow keys. The cover keeps that part visible at every width.
- **Remove** removes the cover.

The icon is stored in the built-in `icon` field (an emoji string) and the cover in `cover` (an image with a hotspot). See [Content modeling](../content-modeling.md).

### Edit the title

The title is the large text at the top. Type to change it. **Enter** moves to the text below the properties.

A required title that is empty shows its error under it. On a type with field-level translations the title follows the language switch in the header.

### Edit properties

Each property row shows the field's type icon, its name and its value. Click the value to edit it. Every change is saved with the rest of the document.

How each kind of field is edited:

- **Text, URL, email**: type in place. A URL has an open-link button on hover.
- **Long text** (`text`): one line at rest; it grows while you type. **Shift+Enter** starts a new line.
- **Number**: type in place. Something that is not a number is marked and not saved.
- **Checkbox** (`boolean`): click the box.
- **Date, date and time**: type the date, or pick it on the calendar. The small **×** clears it.
- **Select** (`options.list`): the value shows as a coloured pill. Click it to pick another option or **Clear**.
- **Multi-select** (an array of strings with `options.list`): pills. The picker stays open so you can pick several.
- **Tags** (an array of strings): type a tag and press **Enter** or a comma. **Backspace** in the empty box removes the last one.
- **Relation** (`reference`): a chip with the document's title. Click the chip's title to open that document. **Change** picks another one, **×** clears it.
- **Relations** (an array of references): chips, and **+** to add more.
- **Slug**: type in place. The wand button makes it again from its source field.
- **Image**: a thumbnail. Click it to edit the image in a side panel (upload, library, hotspot and crop, alt text).
- **Anything else** (objects, maps, links, files …): a one-line summary. Click it to edit the field in a side panel with its usual input.

Fieldsets show as titled sections of properties. A collapsible fieldset collapses like its accordion in the form.

A validation problem shows on its row: the name turns red and the message is under the value. The issues list in the header jumps to the row.

### Show an empty property

Properties without a value are hidden, so a page shows only what it has. To fill in an empty one:

1. Click **+ Add property**.
2. Pick it under the type's properties.

The row appears and its input gets the focus (a picker or a side panel opens). It stays visible while you work on the page, even if you clear it again. Required properties with an error are always shown.

### Add a property to every page

**+ New property** adds a field to the type, so every page gets it. It shows only with the `schema:write` permission, and adds the field when the schema is edited in the Studio (owner `live`, see [Schema](../studio.md#schema)).

1. Click **+ New property**.
2. Type a name. The field name the API uses is shown under it (`Review date` becomes `reviewDate`).
3. Pick a type: Text, Long text, Number, Checkbox, Select, Multi-select, Tags, Date, Date & time, URL, Email, Relation or Image. A select asks for its options, one per line. A relation asks which type it links to.
   - **Show on <type>** makes the relation two-way: the other type gets a property that lists the pages pointing at it. Give it a name, such as **Tasks** for a task's **Project** ([Two-way relations](connected-pages.md#two-way-relations)).
4. Click **Add property**.

The field is saved to the schema (a new schema version), shows on this page with the focus in its input, and agents see it in the schema.

When the schema is managed in code (`separe.config.ts`), or the type comes from a plugin, the dialog explains where the field is added instead. A developer adds it to the code and runs `separe schema deploy`.

### Write the text

The text is edited full width, with the same editor as [writing mode](../studio/editor.md#writing-mode):

- Type **/** on an empty line for the block menu. Keep typing to filter, **Enter** to insert.
- Select text for a card under the selection: the block's kind (click it to turn the block into a heading, a list or a quote), bold, italic, underline, strikethrough, code, link and **Comment**.
- Markdown shortcuts work while you type: `## ` for a heading, `- ` for a list, `[] ` for a to-do, `---` for a divider.
- A page has no fixed toolbar. Blocks come from **/** and from the **+** beside a block; **Writing mode** and **Paste Markdown** are at the right above the text.

**The block menu** lists blocks in Notion's order. Each item shows its typing shortcut at the right.

- **Basic blocks**: Text, Heading 1 to 4, Bulleted list, Numbered list, To-do list, Toggle, Page, Callout, Quote, Table, Divider, Link to page, Toggle heading 1 to 3.
- **Media**: Image, Gallery, Video, Audio, Code, File, Embed (also found as "bookmark").
- **Database**: Linked view.
- **Advanced**: Table of contents, Synced block, Button, Block equation, Breadcrumb, Columns.
- Then the schema's own blocks and plugin blocks.

The menu lists only what the field holds. A new Notion-style type made in the Studio holds all of them ([Built-in blocks](#notions-basic-blocks)).

- **Page** makes a new page under this one and mentions it in the text. It shows on types with a page tree and mentions. A toast offers **Open**.
- **Link to page** opens the **[[** page picker. It shows when the text can mention pages.

**The block handle.** Hover a block: **+** and a six-dot grip show at its left.

- **+** adds a line below the block and opens the block menu on it.
- Drag the grip to move the block. A line shows where it lands.
- Click the grip for the block's menu:
  - **Turn into**: a text style, a toggle heading or a list.
  - **Move up**, **Move down**, **Duplicate**, **Copy link to block**, **Delete**.
  - **Edit** for a block with a panel, such as an image.

On a phone the handle shows for the block with the caret, inside the text's right edge. A block object keeps its own toolbar there.

From the keyboard:

- **⌘/** (**Ctrl+/**) opens the menu of the block with the caret.
- **⌘⇧↑** and **⌘⇧↓** (**Ctrl+Shift+↑/↓**) move the block.
- **⌘D** (**Ctrl+D**) duplicates it.

**Media blocks** come through a chooser. **/Image**, **/Gallery**, **/Video**, **/Audio** and **/File** (and the same items of **+ Insert** and the handle's **+**) open it:

- **Upload**, or drop a file on it.
- **Choose from library** opens the media picker, with search and folders.
- **Paste a link**, for a video where the block allows links.
- A gallery takes several images in one step.

The block is added once a file is chosen. Closing the chooser adds nothing. Uploads into a [private page](../access-control/private-content.md#private-types) are private files, as everywhere in the Studio.

Above the text:

- **Outline** lists the headings; click one to scroll to it. It sits beside the text when the editor is wide, else it opens as a panel.
- The word count and reading time.
- **Writing mode** (or **⌘↵** / **Ctrl+Enter** in the text) opens the text full screen.
- **Paste Markdown** converts Markdown into blocks: headings, quotes, lists, bold, italic, code, strikethrough and links. **Append** adds them after the text; **Replace all** puts them in its place.

**Paste a web page or a document.** Copy part of a page in a browser, or text from a word processor, and paste it. The text keeps its headings, lists and links. Each image in it becomes an image block where it stood:

- An image on the web is fetched by the server, which refuses addresses inside your network.
- An image held in the clipboard (a screenshot inside a document) is uploaded from the browser.
- While an image is being added, its block says so. The rest of the paste is in the text at once.
- An image that cannot be added (a file on the other computer, a server that refuses) leaves its block with the reason and **Choose image**. Remove the block if you do not need it.
- One paste adds at most 30 images. The field needs an image member.

### Mention and link pages

When the type allows it (`editor.mentions`, or a `mention` member on the body), the text can mention and link other documents.

**Mention a document:**

1. Type **@** in the text. A menu opens with recent documents.
2. Keep typing to search by title. Each row shows the icon, the title, its parent page, the type and the status.
3. Press **Enter** to pick. The mention shows as a chip with the document's icon and title.

- The chip always shows the current title. Rename the other page and the chip changes.
- Click the chip to open the document. **⌘-click** (**Ctrl-click**) opens it in a new tab. Hover for its type, parent page and status.
- **Create page “…”** at the end of the menu makes a new draft page with the text you typed and mentions it.
- **Escape** closes the menu and keeps what you typed.
- A document you may not read, or one that was deleted, shows as **No access or deleted**. Delete the chip with **Backspace**.

**Link a phrase to a document:**

1. Select the text and select the link icon in the card under the selection.
2. Choose the **Page** tab and pick the document. The **URL** tab links a web address as before.

- Typing **[[** on a selection opens the same picker.
- Pasting a Studio document URL over a selection makes a link to that document, not to the URL.
- **⌘-click** (**Ctrl-click**) a link to open its target.

**Link to one block:**

1. Put the caret in the block you want to link to: a heading, a paragraph, an image.
2. Open the block's menu (the six-dot grip beside it, or `⌘/`) and select **Copy link to block**.
3. Paste the link over a selection on another page.

Opening such a link scrolls to the block and highlights it for a moment.

**Backlinks** at the end of the page lists the documents that link here, grouped by type:

- Each row shows the icon, the title, the status and how it links: the property's name, or the sentence around the mention.
- Click a row to open the document, at the block that links here.
- **Show more** loads the next ones. Click the heading to fold the list; the Studio remembers it.
- A document you may not read is not listed.

Every other type has the same list behind **Referenced by** in the editor's header.

**Two-way relations** show on both pages. On the page that holds the relation it is an ordinary property. On the other page it is a property that lists the pages pointing at it:

- **+ Add** picks a page, and **Remove** takes one off. Both change the draft of the *other* page (its relation property), so the change is published with that page.
- Without write access to the other type the property is read-only.

In the demo, open *Images and media › Alt text* in the handbook: **Related from** lists two pages, and **Backlinks** shows how they link.

### Notion's basic blocks

These blocks are built-in types, like `image` or `table`. Add them to the body's `of`; a schema object type with the same name (an older `callout` object, for example) takes the name's place.

```json
{ "name": "body", "type": "array", "of": [
  { "type": "block" },
  { "type": "callout" }, { "type": "divider" }, { "type": "toggle" }, { "type": "tableOfContents" }
] }
```

- **To-do list**: a list kind of the text, on unless the block's `options.lists` leaves `todo` out.
  - Type `[] ` or `[x] ` at the start of a line, or pick **To-do list**.
  - Click the box to tick an item. **⌘↵** (**Ctrl+Enter**) ticks the item with the caret.
  - **Enter** starts the next item, not ticked. **Enter** on an empty item ends the list.
  - Ticked items show struck through.
- **Divider**: a line between sections. Type `---` on an empty line. Its panel picks **Line**, **Dots** or **Space**.
- **Callout**: a highlighted note. Write its text in place. Click its icon for the tone: **Info**, **Note**, **Success** or **Warning**.
- **Toggle**: a title that opens to show more.
  - Write the title in place. The arrow opens and closes it in the editor.
  - **Edit content** opens its panel: the content is rich text of its own, with the blocks of the text around it except toggles.
- **Table of contents**: lists the headings of the text, live. Click an entry to scroll to its heading.

The stored values and the Markdown forms are in the [schema reference](../../reference/schema/field-types.md#content-types). Websites render them with [`toHTML`](../frontend-integration.md#notions-basic-blocks) or their own components.

In the demo, open *Start here › Onboarding* in the handbook: a table of contents, a checklist, toggles and an attachment.

### Layout blocks

Lay out the text with columns, buttons, equations, a breadcrumb and sections that fold. Columns, equations, buttons and breadcrumbs are built-in types; add them to the body's `of`. A toggle heading is a heading, so every rich text has it.

```json
{ "name": "body", "type": "array", "of": [
  { "type": "block" },
  { "type": "columns" }, { "type": "equation" }, { "type": "button" }, { "type": "breadcrumb" }
] }
```

- **Toggle heading 1 to 3**: a heading that folds what follows it, up to the next heading of the same or a higher level.
  - Pick **Toggle heading 2** from **/**, or turn a heading into one from its menu (**Turn into**) or the card under a selection.
  - The arrow before the heading opens and closes the section. **⌘↵** (**Ctrl+Enter**) in the heading does the same.
  - Sections are closed when the page opens. A section opens by itself when the caret moves into it.
  - The text stays flat: the blocks below the heading are the page's own blocks, not a separate body.
- **Columns**: two to four columns of rich text side by side. In the text and on the website they stack when the space is narrow.
  - **Edit columns** opens the panel: the number of columns, then each column's text, with the blocks of the text around it except columns.
  - Fewer columns keep the content: the text of the removed columns moves to the last column.
- **Block equation**: a TeX equation, rendered.
  - The panel takes the source without `$$` and shows the equation as you type, with the error when the source cannot be read.
  - The renderer loads with the first equation you see; pages without one do not load it.
- **Button**: a call to action. The panel sets the label, the link (a page, a URL, an email address, a phone number, a file or an anchor) and the style: **Primary**, **Secondary** or **Outline**. The block shows the button and where it goes.
- **Breadcrumb**: the page's place in its page tree: the pages above it, then the page. It stores nothing; move the page and it follows. On a type without a page tree it shows only the page.

The stored values and the Markdown forms are in the [schema reference](../../reference/schema/field-types.md#content-types). Websites render them with [`toHTML`](../frontend-integration.md#notions-basic-blocks) or their own components; columns and the folded sections need no JavaScript.

In the demo, open the guide page *Editing content › Page layout* (and the handbook's *Publishing › Review and approval*).

### Media in this page

Under the page, **Media in this page** lists every image, video, audio file, attachment and embedded link the document holds: in the text, the cover and the properties.

- The heading counts them by kind, for example "3 images, 1 video and 2 files".
- Each row shows a thumbnail or an icon, the name, the kind, the format, the size and an image's dimensions. A file used several times is listed once with how many times it is used.
- Click an image to see it large. The left and right arrow keys show the page's other images, and **Show in the page** scrolls to the place that holds it.
- Click any other row to scroll to the place that holds it.
- The arrow at the right of a row opens the file in the media library, or the link in a new tab.
- A file uploaded into a private page is stored privately and is not in the media library. Its row says "private" and has no arrow.
- The list follows the document: add, replace or remove a file and it changes at once.
- A page without media has no such section. Click the heading to fold the list; the Studio remembers it.

### Other fields, groups and views

- A field that is not the title, the text or a property shows under **N more fields** below the properties.
- Field groups stay tabs next to **Page**. A group's tab shows the usual form with that group's fields.
- **SEO**, plugin views and **JSON** stay tabs as for every type.

### Keyboard

- **Enter** in a property saves it and leaves the input.
- **Escape** in a property puts back the value it had when you clicked into it.
- **Enter** in the title moves to the text.
- **/** on an empty line of the text opens the block menu.
- **⌘/** / **Ctrl+/** in the text opens the menu of the block with the caret. **⌘⇧↑** / **⌘⇧↓** move the block, **⌘D** duplicates it.
- **@** in the text opens the mention menu. **[[** does the same, and links the selection when there is one.
- **⌘↵** / **Ctrl+Enter** in the text opens writing mode; in a to-do item it ticks the item; in a toggle heading it opens or closes the section; elsewhere it publishes.
- In the icon picker, the arrow keys move through the emoji and **Enter** picks.

### On a phone

Below 640 px:

- property names sit above their values;
- pickers (select, relations, the icon, **+ Add property**) open as sheets from the bottom of the screen;
- **Add icon** and **Add cover** are always shown;
- the outline opens as a panel.

The page never scrolls sideways.

## Pages and database views

In the Studio, a document-mode type opens as its **home**: a sidebar with its pages, and its **database** with one tab per view. Open a page and the main area shows the [page editor](#the-page-editor).

![The demo's Editorial handbook: the page sidebar on the left, the All pages table view on the right](../../images/studio-notion-database.png)

This applies to the plain list of the type: **Content › Editorial handbook** in the demo, or any [Structure](../structure.md) list of that one type without a filter. A filtered Structure list of the same type stays a normal document list. Types in `form` mode keep the normal desk.

Try it in the demo:

1. In the Studio, open the `production` dataset.
2. Open **Content › Editorial handbook**. The sidebar shows the page tree. Expand **Start here › Onboarding › Your first week** to reach **Accounts and access**, four levels down.
3. **All pages** is a table sorted by title, with **State**, **Owner**, **Team**, **Review due** and **Reading time** as columns. Click a **State** cell to change it.
4. Pick **By state** in the view tabs to see a board. Drag a card to another column to change its state.
5. Pick **Needs review**: a table filtered on two properties. Open **Filter** to see them.
6. Pick **Review timeline** for a timeline, and **Open work** for a table that filters and sorts on computed properties.
7. Open **SEO**, **Images and media** or **Review and approval** for long pages with covers, properties and every block the body allows.

**In this section**

- [The layout](#the-layout)
- [The page sidebar](#the-page-sidebar)
- [Views](#views)
- [Change a view](#change-a-view)
- [Edit in the table](#edit-in-the-table)
- [Sub-pages in the table](#sub-pages-in-the-table)
- [Boards](#boards)
- [Who can do what in the Studio](#who-can-do-what-in-the-studio)

### The layout

The home has three columns: the main menu, the page sidebar, and the open page or the database.

- **The Content pane collapses** to a slim strip when the type opens, so the Structure does not take room from the pages.
- **‹ Content** at the start of the sidebar header brings the Content pane back. It stays open while you work in the type.
- **Leave the type** and the Content pane is back as it was.
- Types that are not Notion-style keep the normal desk.

**Resize the sidebar**: drag its right edge. It is 300 px wide at first, from 220 to 480 px.

- From the keyboard: focus the edge (`Tab`) and press `←` or `→`. `Shift` moves faster. `Home` and `End` jump to the narrowest and widest.
- Double-click the edge to go back to 300 px.
- The width is kept in your browser, per type.

**Hide the sidebar** for a full-width page or database. Press:

```text
⌘\        (Mac)
Ctrl+\    (Windows, Linux)
```

- The buttons do the same: the one at the end of the sidebar header, and the one at the start of the page or database header.
- The command palette (`⌘K`) lists **Hide the page sidebar** and **Show the page sidebar**.
- While it is hidden, the trail above the page keeps the page icons. **Pages** at the start of the header brings the sidebar back.
- The choice is kept in your browser, per type.

Below 1024 px the sidebar is a sheet. **Pages** at the start of the database or page header (or `⌘\`) opens it. Picking a page closes it.

### The page sidebar

The sidebar lists the pages with their emoji icons.

- **All pages** at the top opens the database.
- **New page** adds a page at the top level. Type its title and press Enter. The page opens. When the type has a [default template](templates.md#default-templates), **New page** starts from it. The arrow next to it opens the template menu ([New from a template](templates.md#new-from-a-template)).
- **Filter pages…** narrows the list as you type.
- **Change a page's icon**: click its icon. Pick an emoji, search for one, or **Remove** it. Types with `icon: true` only.

A type with [`tree`](../knowledge-base.md#the-tree-option) shows its [page tree](../knowledge-base.md#working-with-pages-in-the-studio):

- **Rows are tight**, so deep pages keep their titles: 12 px per level, and the row's buttons show over its end only while you point at it. Point at a title to see it in full.
- **The status** shows only when it needs you: a dot after the title for a draft that was never published, or for unpublished changes. Published pages show nothing.
- **A collapsed page** shows how many sub-pages it has, in small grey numbers.
- **Expand and collapse** pages with the chevrons or the arrow keys. Collapsed pages stay collapsed after a reload.
- **Add a page inside another** with the **+** that shows when you point at a row. Type the title and press Enter.
- **Drag a row** to reorder it. Drag it to the right to nest it under the row above.
- **From the keyboard**: `Alt+↑` and `Alt+↓` move a page, `Alt+→` nests it, `Alt+←` moves it out one level.
- **The row menu (…)**: **Rename** (or `F2`), **Duplicate**, **Add child page**, **Move to…** (or `M`), **Move up**, **Move down**, **Indent**, **Outdent** and **Delete…**.
- **Delete…** asks first. A page with child pages moves them up one level.

Moves use the tree routes, so `maxDepth` and cycle checks apply as anywhere else. **Duplicate** makes a new draft and opens it.

A type without `tree` shows its pages A–Z in a flat list. Rows have the same menu without the tree moves: **Open**, **Rename**, **Duplicate** and **Delete…**. `↑` `↓` move between rows, `Enter` opens one, `F2` renames it.

### Views

The database header shows the type's title and description. Under it, one tab per [saved view](database-views.md#database-views):

- A type without saved views shows its two default views: **Table** and, when it has a groupable property, **Board**.
- **Add view** adds a view of any [layout](database-views.md#layouts) and opens it. A board groups by the first groupable property. A list and a gallery start with three properties. Under **Only for me** the same adds a personal view.
- A personal view's tab has a person icon. Only you see it.
- The **…** next to the open tab renames, duplicates or deletes the view, exports it as CSV and imports a CSV file into the type ([CSV import and export](../csv.md)).
- The open view is in the URL (`?view=by-state`), so links and reloads keep it.

When the default views are still in use, the first save stores them as views of their own (`<type>-table` and `<type>-board`). Every tab stays.

### Change a view

The toolbar under the tabs changes the open view, as in every Content list ([The toolbar](../studio/lists-and-views.md#documents)). The rows follow at once.

- **Search** narrows the rows of any layout. It is not part of the view.
- **Filter › Properties** adds filter rows: a field, an operator and a value. They are the [Query tool's](../querying.md#build-a-query-without-writing-groq) operators. Every filter must hold. Text, numbers, dates, checkboxes, lists, references, people, the title and the publication status (**Status**) can be filtered.
  - **Add OR group** adds a box of conditions where one is enough. **Or…** adds another condition to it.
  - People offer **Me**: whoever opens the view.
  - Dates offer **Today**, **7 days ago**, **30 days from now** and other days relative to today next to an exact date, and the operator **is within** with periods such as **This week** or **Last 30 days**.
- **Display** holds the rest of the view:
  - **Sort by**: by title, by the last update or creation, by a date of the type or by its `orderings`. Without one, the last edited pages come first.
  - **Layout** switches the view to another [layout](database-views.md#layouts), with the layout's own fields (a calendar's date, a timeline's start and end, a map's location, a chart's group and measure).
  - **Group by** (boards) picks the field whose values are the columns: a text field with a list of values, or a checkbox.
  - **Card image** and **Card size** (galleries): the document's image, an image field, or no image; **Small**, **Medium** or **Large**.
  - **Properties** shows and hides columns (the properties on cards and list rows). Drag the shown ones to reorder them.
  - **Sub-pages** (a tree type's table).

Each column header has a menu: **Sort ascending**, **Sort descending**, **Filter**, **Move left**, **Move right** and **Hide**.

Changes are not saved until you press **Save view** in the open tab's **⋯** menu; the tab shows **Edited** until then. **Reset changes** drops them. A saved shared view changes for everyone who can read the type. **Save for me** keeps the changes as a new personal view and leaves the shared view as it was.

Column widths are your own. Drag the edge of a column header to resize it, or focus the edge and press `←` / `→`. The widths are kept in your browser, per view.

A saved view that names a field the schema no longer has still opens. A notice above the rows names the parts left out.

### Edit in the table

The **Title** column stays on the left. It shows the page's icon. Click the title, or **Open** at the end of the cell, to open the page.

Click a property cell to edit it in place. The cell editors are the page editor's compact inputs:

- **Text, numbers, URLs and dates**: type, then press Enter. Escape restores the value.
- **Select fields**: pick an option. The editor closes.
- **Checkboxes**: click to toggle.
- **References, tags and multi-selects**: pick or type in the editor that opens.
- **Other field types** open their normal input in a side panel.

Each change saves the page's draft with an ordinary edit, 0.6 seconds after you stop typing and when the cell closes. Publishing stays a step of its own, as in the page editor.

**From the keyboard**, as in a document list:

- The arrow keys move between cells. `J` and `K` move to the next and the previous row.
- `Enter` opens the page from its title or a read-only cell, and edits any other cell. `F2` edits too.
- `Space` [peeks](../studio.md#peek) at the row. On a checkbox cell it ticks the box.
- `X` selects or deselects the row. `⌘A` / `Ctrl+A` selects every row.
- `Escape` closes the cell editor.

**New page** at the end of the table adds a page. Its words name the type: in a table of blog posts it is **New blog post**. Type the title and press Enter. The page starts with the values the view filters on with **is**, so it shows in the view. **New** in the header creates the page and opens it in the editor ([The wide list](../studio/lists-and-views.md#the-wide-list)).

The table loads 50 rows at a time. **Load more** at the end loads the next 50. On a phone the table scrolls sideways inside its frame. The page itself never does.

### Sub-pages in the table

A tree type's table has **Sub-pages** in **Display**. Turn it on to show the rows as the page tree.

- **The Title column** indents each level and gets an arrow. Click the arrow to show or hide the sub-pages.
- **From the keyboard**: on a title cell, `→` expands the row and `←` collapses it. `←` on a closed row moves to its parent.
- **At first** only the top level shows, like the sidebar. Opening rows is yours and does not change the view.
- **Sorting** applies within each level. The sub-pages of a page sort among themselves.
- **A filter** shows the matching pages and their ancestors. Ancestors that do not match are grey, and they open so every match shows. The count above the table counts the matches.
- **Save view** keeps **Sub-pages** on for everyone. It is part of the view (`nested`).

Boards have no **Sub-pages**. For the API, see [Sub-pages (nested views)](database-views.md#sub-pages-nested-views).

### Boards

![The By state board of the demo's Editorial handbook: one column per state, with counts and cards](../../images/studio-notion-board.png)

A board has one column per value of its group field, with the number of pages in it, and **No value** last. Cards show the icon, the title and the shown properties that have a value.

- **Move a card**: drag it to another column. The page's group field changes to that column's value. Moving it to **No value** clears the field.
- **From the keyboard or a phone**: the card's **…** menu has **Move to** with every column. You can also focus a card, press `Space`, move it with the arrow keys and press `Space` again.
- **Add a card**: **New page** at the end of a column adds a page with that column's value.
- **Open a card**: click it, or focus its title and press `Enter`.

Each column loads 50 cards. **Show more** loads the next ones. Columns scroll sideways inside the board frame on narrow screens.

### Who can do what in the Studio

- People with `content:read` see the sidebar, every view and the rows they may read.
- Editing cells, moving cards, adding pages and saving shared views need `content:write` on the type. Without it the cells are read-only, and **New page**, **Save view** and the shared views under **Add view** are hidden.
- People who cannot save shared views keep their changes with **Save for me**, as a personal view.
- Deleting pages needs `content:publish`, as in the page tree.

The server checks the same rules. See [Permissions](../notion-style-pages.md#permissions).
