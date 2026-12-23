---
updated: 2026-12-23
---

# Studio: the editor

Edit a document in the Studio: the editor and its fields, writing mode for long articles, publishing and preview, and the document's history.

In the Studio: [Create and edit content](../../manual/create-and-edit.md), [Write an article with images, video and blocks](../../manual/write-an-article.md).

The tour of the other screens, and the list of these pages, is on [Studio](../studio.md).

**On this page**

- [Editor](#editor)
- [Writing mode](#writing-mode)
- [Publishing from the editor](#publishing-from-the-editor)
- [History](#history)

## Editor

The editor is generated from the schema. Every field type has an input, chosen by its type and options, as in Sanity.

The header names where the document sits: the trail above its title shows every level when it fits, and the rest under **…**. The arrow left of it goes back to the list the document is in, which opens wide again. Its tooltip names the list.

### Notion-style pages

A type with `editor: { mode: 'document' }` opens on a **Page** tab instead of the form: a cover, an emoji icon, a large title, the fields as property rows and the text below them. Empty properties hide behind **+ Add property**. **+ New property** adds a field to the type, so every page gets it (shown with `schema:write`; it saves on a schema edited in the Studio). The header, tabs and footer stay as described here. Read [The page editor](../notion-style-pages/studio.md#the-page-editor).

### Article layout and sidebar

A type with `editor: { mode: 'article' }` opens like an article in a writing tool. The demo's blog posts use it.

- **The writing canvas**: the title as a large heading, the lead under it and the text in a reading column of about 70 characters a line. The text has the bar of [writing mode](#writing-mode): **Outline**, the word count and reading time, **Paste Markdown** and **Writing mode**. Enter in the title moves to the lead, and Enter in the lead moves to the text.
- **The sidebar**, at the right: the document at a glance, then the sidebar panels.
  - The summary: the status, the length, the last edit and who made it, the published date or the scheduled publish, the URL on the website, and the score of a plugin view such as **SEO analysis**, with **Open** to go to its tab.
  - The image (the featured image by default), with its own input.
  - The panels, each a heading that folds its fields.
- **Below the article**: the panels placed there, folded or open, and **More fields** with the fields of the tab that are in no panel.

The sidebar:

- It opens by itself where the text and the sidebar both fit. Next to the document list on a smaller screen, it waits as a slim rail and the list stays.
- **Show sidebar** on the rail opens it. The list folds to make room.
- **Hide sidebar**, the button in its header, folds it to the rail. The text gets the room.
- Drag its left edge to make it wider or narrower, or focus the edge and use the arrow keys. A double click resets the width.
- The browser remembers whether you showed or hid it, its width, and which panels are open.
- Where the list cannot fold (a small window), **Show sidebar** opens it over the text.
- While a plugin panel or the comments are open, they take the right side and the sidebar waits as the rail.

Tabs: the canvas is on the type's default tab. The other tabs show their fields as a form, with the panels that belong there. **All fields** is the plain form with every field. A jump to a field (the validation list, a comment, a link) opens its tab and its panel.

`panels` works in the default form too: sidebar panels next to the form, and panels below it. Set the layout in **Schema › Edit fields › Settings › Editor layout**, or in code: [Article layout and panels](../../reference/schema/types.md#article-layout-and-panels).

### Comments in the editor

While the [comments](../comments.md) module is on, every type except forms (and types with `options.comments: false`) adds, in the editor:

- **Comments** in the header: the side panel, next to the form on wide screens and over it on narrow ones, with the number of open threads. It is the one place of the document's comments.
- Highlighted words and markers on the blocks, fields and sections with open threads ([Where comments show in the editor](../comments.md#where-comments-show-in-the-editor)).
- **Comment** in the **⋯** menu of every object block, page-builder section and list item.

Below the fields the editor shows what belongs to the document: the [data integrity](../data-integrity.md) panel, the child pages of a page tree and, on a Notion-style page (`editor.mode: 'document'`), **Backlinks**. Other types list what points at them in the header's **Referenced by**.

### Featured image

A type with a [featured image](../content-modeling/fields.md#featured-image) shows it at the top of the form, above the other fields. With field groups it shows on **All fields** and on its own group's tab: the group of the image field, or the default group for the built-in `featuredImage`. It does not show on an **SEO** tab. In the [article layout](#article-layout-and-sidebar) it is in the sidebar, on every tab.

- **Empty**: a drop zone. Drag an image onto it, or use **Upload** or **Choose from library**.
- **Set**: a wide preview, cropped like a share card (1.91 : 1) around the focal point. Below it:
  - the file name, size and focal point;
  - **Focal point and crop**, **Replace** (upload or library) and **⋯** (details, open in the media library, open the original, **Remove image**).
- **Alt text** sits under the image. Empty, it inherits the media library's alt text.
- Click the preview for the image's media library details.
- Validation issues (for example a required featured image) show under it, and the issues list jumps to it.

### Basic fields

- **`string`, `url`, `email`**: a text input. Options:
  - `placeholder`;
  - `prepend` and `append` addons, such as `€` or `kg`;
  - a character counter, when a `max` rule is set.
- **`text`**: an auto-growing textarea (`rows`).
- **`number`**: a number box, with `prepend`, `append` and `step`.
- **`range`**: a number box plus a slider (`min`, `max`, `step`). Arrow keys and Page Up/Down move it.
- **`slug`**: a slug input with **Generate**.
- **`color`**: a colour picker, with an optional `palette` of swatches (`paletteOnly`, `alpha`).

### Choice fields

- **`string` or `number` with `options.list`**: a dropdown, or a searchable combobox for long lists.
  - With `layout: 'radio'` it shows radio buttons.
  - With `layout: 'radio'` and `direction: 'horizontal'` it shows a segmented button group.
  - List items can carry a title, description, colour and icon.
- **`array` of `string`**: checkboxes when the array has `options.list`. With `layout: 'tags'` it is a tag input.
- **`boolean`**: a switch, or a checkbox with `options.layout: "checkbox"`. Set the labels with `onLabel` and `offLabel`.

### Content fields

- **`array` of `block` (Portable Text)**: a rich-text editor with styles, lists (bulleted, numbered and to-do), marks and links. It is loaded on demand.
  - The array's other members are embedded blocks, previewed as what they are. An image shows with its caption and alt text, a gallery as thumbnails. A code snippet, a table, an embed card, a callout in its tone and a card show too ([Custom blocks](../content-modeling/rich-text.md#custom-blocks) and [Article blocks](../content-modeling/rich-text.md#article-blocks)).
  - Notion's basic blocks edit in place: a callout's text and tone, a toggle's title, a divider, a live table of contents. A file shows its name, kind and size, audio a player ([Notion's basic blocks](../notion-style-pages/studio.md#notions-basic-blocks)).
  - A to-do item has a check box: click it, or press **⌘↵** (**Ctrl+Enter**) in the item.
  - Hover, focus or select a block for **Edit** and **⋯**. **Edit** opens its fields in a side panel, and changes apply as you type. **⋯** has Move up, Move down, Duplicate and Remove. You can also drag a block.
  - **+ Insert** lists the field's blocks with icons and one-line descriptions, under headings (Basic blocks, Media, Database, Advanced, then the schema's own). It uses the groups and grid view of `options.insertMenu`.
  - An image, gallery, video, audio or file block from **+ Insert** opens the media chooser: **Upload**, **Choose from library**, or a link for a video. Nothing is added until a file is chosen ([The media chooser](../images-and-media/images.md#the-media-chooser-in-rich-text)).
  - Drop image files on the text to add them as a gallery, or as an image block for one image. Drop them on a gallery to add them to it.
  - Hover an image block and click **View larger** (top left) to see the whole image; the preview in the text crops a tall one.
  - Paste files from the clipboard the same way: a screenshot, an image copied in a browser or files copied in the file manager. The blocks go below the line with the cursor; an empty line is replaced.
  - A video file becomes a video block and any other file a file block, when the field has that block. A file the field has no block for is not added, and a message names what the field takes.
  - Paste a link on an empty line to make it an embed. Undo turns it back into the link.
  - A **linked view** (a `databaseView` member) shows a view of another database in the text: its rows in the view's layout, with **Open** to the full view. Its panel picks the database and the view. Readers who cannot read that database see a placeholder ([Linked views](../notion-style-pages/database-views.md#linked-views)).
  - Inline objects are chips in the text.
  - The editor grows with the text up to 70 % of the window, then scrolls inside. Drag its bottom edge to set a height, or focus the edge and use ↑/↓. Double-click the edge to fit the text again.
  - Markdown shortcuts and safe typography work while you type.
  - **Open writing mode** (or `⌘↵`) opens the field full screen ([Writing mode](#writing-mode)).
- **`image`, `file`**: upload by drag and drop, or pick from the media library. It has alt text and the hotspot and crop editor.
  - Clicking the image opens its media library details: alt text, title, tags, credit, usage, URLs and history.
  - An empty `alt` shows the media library's alt text, marked **From the media library**, and inherits it. **Override** writes one for this document ([Alt text](../images-and-media/images.md#alt-text)).
- **`video`**: an upload or, with `options.external`, a link (YouTube, Vimeo, HLS), with a poster frame, captions and alt text ([Video](../images-and-media/video-and-audio.md#video)).
- **`audio`**: drag and drop, upload or pick from the library ([Audio](../images-and-media/video-and-audio.md#audio)).
  - An accessible player: play and pause, a seek bar that speaks the time, back 10 s and forward 30 s, playback speed and keyboard shortcuts.
  - The duration and format, **Replace** and **Remove**, and a cover image (unless `options.cover: false`).
  - **Chapters**: add one at the player's current time, then give it a title.
- **`gallery`, or an `array` of `image` with `layout: 'grid'`**: a gallery.
  - Upload several images at once, with the button or by dropping them, or pick them from the library.
  - Drag to sort. Edit alt text and captions.
  - Images with neither their own alt text nor the library's are flagged.
  - The `gallery` type also has **Grid** / **Carousel**, which sets how the website shows it.
- **`code`**: a code editor with line numbers and syntax highlighting ([The code field](../../reference/schema/media-and-rich-text.md#the-code-field)).
  - `Tab` indents, `Shift+Tab` outdents, and `Enter` keeps the indentation. To leave the editor, press `Escape`, then `Tab`.
  - Pick the language from the field's `languages`, or from common languages when it has none. With `withFilename`, set a filename.
  - Click a line number to highlight the line, or type the lines (`2, 4-6`).
  - **Copy** copies the code.
- **`table`**: a grid of text cells.
  - Arrow keys move between cells. `Enter` goes down, and adds a row at the bottom.
  - **Add row**, **Add column**, and each row's and column's **⋯** menu insert, move and delete.
  - **First row is the header** marks the header row. The table also has a caption.
  - Cells copied from a spreadsheet are pasted across the grid, from the cell in focus, growing the table.
- **`embed`**: paste a link (YouTube, Vimeo, Spotify …). The server resolves it into a preview card with title, provider and thumbnail. **Play** shows the provider's player. **Refresh** fetches it again.

### Relational fields

- **`reference`**: a searchable picker that respects `options.filter`, with inline creation of the target. Without text it lists the most recently edited documents; as you type it searches every document of the target types, so an older one is found by its title too (form submissions only among the recent ones). A link field's **Page** choice uses the same picker. A reference to a [taxonomy](../taxonomies.md) opens the term tree picker (`leafOnly`, `allowCreate`). A reference (or an array of references) to one [page tree](../knowledge-base.md#linking-to-pages) type opens a tree picker whose results and chips show each page's path. The chip and the options show the target's preview image, which is its featured image unless `preview.select.media` says otherwise.
  - In an array of references, **Add** opens the picker at once. Closing it without a pick removes the new row. Documents already in the list show as *Added* and cannot be picked twice.
  - With a [primary item](../../reference/schema/field-types.md#primary-item) (`options.primary`), each row has a star. The filled star marks the primary one; click another row's star (or **Make primary** in its menu) to move it.
- **`link`**: an internal page (document search, optional anchor), external URL, email, phone, file or anchor. It has link text and **New tab**.
  - `text` sets the link text as optional, required or none.
  - `kinds` limits the choice.
- **`user`**: project members, one or several, filtered by `roles`.

### Date fields

- **`date`, `datetime`, `time`**: inputs with **Today** / **Now**. A `datetime` is stored in UTC. A `time` has `seconds` and a minute `step`.
  - Type a date, or pick it on the calendar (the icon, or the Down arrow key). Typing takes `2026-12-08`, `Dec 8, 2026`, `8 Dec 2026` or the numbers in your browser's order.
  - Type a time as `14:30`, `2:30 pm` or `1430`. The Up and Down arrow keys move it by 15 minutes, or by the field's `step`.
  - Every date and time in the Studio uses one format. The words stay in English. The order of day and month and the 12- or 24-hour clock follow your browser, so a moment reads the same way everywhere on a screen.

### Location fields

- **`geopoint`**: a vector map (MapLibre, loaded on demand) with address search. See [Maps](../maps.md#draw-in-the-studio).
  - For a point, click to place the pin and drag it. The exact latitude and longitude are below the map.
  - For points, a line or an area (`options.geometry`), click to add points, drag them, and right-click to remove one. A coordinate list below can be edited with the keyboard.
- **`country`**: a searchable list of countries with the flag, the name in your browser's language and the code.
  - Search by the name (in your language or English, accents optional) or by the two- or three-letter code.
  - `options.priority` countries come first, above a separator.
  - A field that is not required has a clear button.
  - An array of country is a multi-select: the picked countries are chips, and the list stays open to pick several.

### Layout fields

- **`object`**: a group of fields.
  - `collapsed: true` makes it collapsible.
  - `layout: 'row'` or `'table'` puts the sub-fields side by side.
- **`array` of objects**: draggable cards.
  - With one member type, it adds rows directly. With several, a "+" menu picks the type.
  - Duplicate and insert items. Alt+↑/↓ sorts them.
- **Page-builder arrays**: the visual section picker with previews, variants and presets, plus hide and schedule. See [Page builder](../page-builder.md#5-working-in-the-studio).
- **`message`**: a callout for editors. `tone` is info, warning or success, and the description is Markdown. It has no value.

### Advanced fields

- **`json`**: a JSON text area.

### Layout and conditional fields

- **Width**: `width` places fields side by side on a 12-column grid. The values are `1/4`, `1/3`, `1/2`, `2/3`, `3/4` and `full`. Below 640 px of editor width every field is full width, so phones never scroll sideways.
- **Fieldsets**: `fieldsets` on a type, or on an inline object, group related fields in a box.
  - `collapsible` and `collapsed` make it an accordion.
  - `columns` sets the default width of its fields.
  - A collapsed fieldset shows its error count. It opens when you jump to an issue inside it.
- **Tabs**: `groups` appear as tabs. A field joins one with `group`.
- **Conditions**: `hidden`, `readOnly` and `validation.required` take `true` or a condition, as in Sanity ([Conditional fields](../../reference/schema/fields.md#conditional-fields)).
  - A rule compares a sibling field (`hasCta`), a field of the parent object (`^.name`) or a document field (`/a.b`).
  - The operators are `== != > >= < <= in notIn contains empty notEmpty matches`. Combine rules with `all`, `any` and `not`.
  - Fields slide in and out as their `hidden` condition changes. Hidden fields keep their value and are not validated, exactly as on the server. Both use the same module.
  - The required marker (`*`) follows a conditional `required`. A `readOnly` condition locks the field, and a lock icon says why.
  - Localized fields compare in the current locale.

### More editor features

- **Groups**: the tab row starts with **All fields**, which shows every field, then one tab per group. A field without a group shows only on **All fields**. A type without groups has one **Editor** tab. Plugin views follow. The JSON and **How to get** are not tabs: they are [Inspect](#inspect), in the document menu.
- **Localized fields**: the header gets a language menu: the code of the language you edit, with a dot that shows whether its translations are complete. It is the same picker as the language switcher of a page tree, and it lists each language by code and name (**DE** Deutsch), as every language list of the Studio does.
  - It appears only when the type has a localized field somewhere, also inside objects and arrays.
  - A localized field has a language badge with a dot per language. A field without one holds one value for every language.
  - An object with per-language texts inside, such as the SEO fields, has the language badge too. Its dots show which languages have content. Its shared settings (noindex, sitemap) have no badge.
  - In a document-level translation, the document is in one language: fields have no language badge.
  - Documents with document-level translations get a language badge and a **Translations** menu instead, to open or create each language.
- **Validation**: errors and warnings show inline under each field.
  - An **issues** popover in the header lists every error and warning. Click one to jump to the field.
  - Missing translations (`missing_translation`, `localization_shape`) are not counted as warnings. The locale dots show them instead, and so does a **Translations** section in the popover. It reads "SK, CS incomplete", with a jump to the first untranslated field per language.
- **Help text and flags**: `description`s appear as help text. `readOnly` fields show a lock. `hidden` fields are not shown.
- **Autosave**: 800 ms after you stop typing, the editor sends an edit action (`sanity.action.document.edit`), guarded by the document revision. If someone else changed the document, the editor reloads and tells you.
- **Live updates**: someone else may change the open document, from another tab, as another user, or as an agent. A quiet bar under the header then says who, and the form shows the new version. See [Live content: Studio](../live-content.md#studio).
  - Your unsaved edits are never overwritten, including what you type while the new version loads. They are saved on top of the other change, and the merged document is shown.
  - Document lists, the dashboard and history refresh the same way.
- **Releases**: **Add to release** in the header puts the document into an active release. The perspective switcher next to it switches the form between the draft and the document's version in a release. A banner shows while you edit a version. See [Releases](../releases.md#in-the-studio).
- **Referenced by**: lists the documents that point at this one, and how: the field's name, or the sentence around a mention or a link in the text. Click one to open it. See [Backlinks](../notion-style-pages/connected-pages.md#backlinks).
- **Computed relations**: a field that shows the other side of a relation (an author's **Posts**) lists the documents pointing here. **+ Add** and **Remove** change the other document's draft ([Two-way relations](../notion-style-pages/connected-pages.md#two-way-relations)).
- **Mentions and links in rich text**: where the field allows them, **@** mentions a document with its live title, and the **Page** tab of the link dialog links a phrase to a document ([Mention and link pages](../notion-style-pages/studio.md#mention-and-link-pages)).
- **AI menu**: the ✨ menu on fields and documents has Generate, Improve, Shorten, Translate, Alt text and SEO. See [AI agents](../ai-agents.md#ai-actions).
  - It appears when an LLM provider is configured.
  - Results show as a diff to accept or reject.
  - The field menu is headed with the field's title ("AI assist · Excerpt").
- **AI assistant**: the ✦ **Ask <name>** button in the header opens the assistant panel on the right. So does **Ask <name>** in the ⌘K palette. See [AI assistant](../ai-assistant.md).
  - The open document is a removable context chip.
  - It answers with your access and shows each tool step.
  - It proposes changes as diffs. **Apply to draft** applies one and the form reloads. **Discard** drops it. It never publishes.
  - The panel's list holds your conversations, with their tokens and cost.
  - It shows only when the project has the assistant on and your role may use AI.
- **Header menus**: on a desktop the header keeps one line, with two menus ([Document panels](lists-and-views.md#document-panels)).
  - The ✨ **AI assist** menu holds the document's AI actions and its [saved AI actions](../ai-instructions.md#saved-ai-actions). Under **AI panels** it holds the AI panels that plugins add (**AI readiness**).
  - The document menu (**⋯**) holds the other panels, the plugin panels such as **SEO insights** among them. A panel can show its own count there, a quiet number like **Validation**'s ([Document panels](../../reference/plugin-api/studio.md#document-panels)).
  - A check marks the open panel. Choosing it again closes it.
  - In a narrow desk column, the sites and language controls show only their icons. Their tooltips name the value.
- **Plugin badges and views**: plugins can show a badge after the title and add tabs next to the form. See [Media library and document points](../../reference/plugin-api/studio.md#media-library-and-document-points).
  - For example, the SEO plugin adds an **SEO analysis** tab with its checks and previews at full width, and shows its score in that tab (**SEO analysis** `72`).
  - A view replaces the form while it is open. The **Editor** tab, or a field group tab, brings the form back.
- **Inspect**: the document menu has **Inspect** for every document, with two views. **JSON** shows the document as the API returns it ([Inspect](#inspect)). **How to get** shows how a website or an agent reads it ([How to get this content](#how-to-get-this-content)). The tab strip holds field groups and plugin views only.
- **Dates and times**: they show in your browser's locale and time zone. Next to a date-time field, the zone's short name (for example *CET*) has a tooltip with your time zone and the stored UTC time.

### Inspect

**Inspect** shows the document exactly as the API returns it. Open it from the header's document menu, or press `⌘⌥I` (`Ctrl+Alt+I`), like Sanity's Inspect. **Close**, any tab of the editor, or the shortcut again brings the form back. The bar at the top switches between **JSON** and **How to get**.

1. Pick the version: **Draft**, **Published**, or **Release: <name>** for each release that holds the document. It starts with the version the form shows.
2. Read it as a **Tree** (foldable, highlighted) or as **Raw** text.
3. Search keys and values. The tree opens the matches and marks them. Raw marks the matching lines.
4. Select a node to copy its **Path** (GROQ form, such as `seo.metaTitle.en` or `sections[_key=="a1"].heading`) or its **Value** as JSON. **Copy all** copies the whole document.

What else it shows:

- **The API URL** that returns this JSON, with **Copy URL**:
  - the draft and the published version: `GET /p/<projectId>/v1/data/doc/<dataset>/<id>` (the draft's id starts with `drafts.`);
  - a release version: a query with the `release:<id>` perspective.
- Whether the URL needs a token. Only a published document of a public type in a public dataset is public.
- **Open in Query**: the same document in the [query playground](../querying.md#the-query-playground), with its perspective.

How it behaves:

- It is read-only. Pending edits are saved before it loads, so it shows what the API has.
- It reads with your session, so read scopes and private datasets apply as for any API call.
- In the tree, `↑` `↓` move, `→` `←` open and close, and `Enter` folds. **Expand all** and **Collapse all** sit above it.
- At 375 px, long values wrap inside the view. The page never scrolls sideways.

### How to get this content

**How to get** answers one question: how does my website, or an agent, read exactly this? It is written for people who do not write code too. Each part starts with a plain sentence, such as "Your website asks Separe for this blog post with the query below, without a token."

Open it:

- **A document**: **Inspect** in the document menu (next to **Publish**), then **How to get**.
- **A document list**: **⋯ → How to get this list…** in the list's toolbar. A Content structure list includes its own filter.
- **A database view** of a [Notion-style type](lists-and-views.md#notion-style-types): **How to get** in the view's toolbar. It shows the view as it is now, with unsaved filter and sort changes.
- **A taxonomy**: **⋯ → How to get these terms…** in the taxonomy's header.

Lists open in a side sheet, full width on a phone. Close it with `Esc`.

Pick what to read:

- **Version** (documents): **Published**, **Draft**, or **Release: <name>** for each release that holds the document. The perspective follows: `published`, `drafts` or `release:<id>`.
- **Language**: localized fields are read in one language with `separe::locale(field, $lang)`. Types with one document per language filter lists by `_lang == $lang`. A document of such a type keeps its own language.
- **Site**: the site switcher's site narrows lists of site-scoped types with `$site in _sites`.

What it shows:

- **Who can read it**, from the dataset, the type, the document and the version:
  - **Public: no token needed**: a published document of a public type in a public dataset. Answers can be cached by a CDN.
  - **Needs a read token**: a private dataset, a draft, or a version in a release. Use a server-side token with `content:read`.
  - **Private: needs a token granted this type**: a [private type](../access-control/private-content.md#private-types) or a [private document](../access-control/private-content.md#private-documents). The token's grant is shown, such as `types: { read: ["*", "handbook"] }`. A website's ordinary read token gets nothing.
  - It never suggests a write token. Reading needs only `content:read`.
- **On your website**: the published address of the document in every language, with copy and open. Types without a URL pattern, unpublished documents and private documents have none.
- **The query**: the GROQ for this document (by its id) and for the list of its type (built by the [Query builder](../querying.md#build-a-query-without-writing-groq): newest first, ten, id, title and slug). A database view shows the GROQ the view runs. A taxonomy shows its terms in order with their parents.
  - **Open in Query** opens it in the [query playground](../querying.md#the-query-playground) with its parameters and perspective.
  - **Copy URL** copies the `GET …/data/query/<dataset>?query=…` URL that runs it.
- **Copy-ready code** in four tabs:
  - **Next.js**: `lib/separe.ts` with `createClient` and `defineLive`, then `separeFetch` for the query and, when the document has a URL, `resolveRoute` for its page. See [Next.js helpers](../../reference/sdk/frameworks.md#nextjs-helpers).
  - **JavaScript**: the `separe` client with the right dataset, token and perspective, and `getDocument`.
  - **HTTP**: `curl` with the query, the parameters and the token header when one is needed. A document also gets `GET …/data/doc/<dataset>/<id>`, and a view its rows route.
  - **Agents (MCP)**: the tool calls an agent makes: `get_document`, `get_document { format: "text" }` for pages, `query` (with an explicit perspective, since its default is `drafts`), `get_document_urls`, `query_view` for views and `list_terms` for taxonomies. See [MCP tools](../../reference/mcp-tools.md).
- **Good to know**: notes such as "Private documents have no URL" or "Private documents of this type are left out for readers without a grant".

The tab reads nothing new: the queries and the snippets are built from the schema and the project's API address. It uses your session only for the website addresses and the view's rows, so read scopes apply.

### Unknown fields and invalid values

A document can hold data its schema no longer describes, for example the value of a removed field. The editor shows it and never removes it on its own.

- **Unknown fields found**, under the form, lists each value without a field: its path and what is stored. **Remove** deletes one, **Remove all** deletes them after a preview, and **Move to field…** moves a value to an empty field that accepts it.
- **Invalid value** replaces the input of a field whose stored value has the wrong type. It shows the value and **Reset value**.
- **Invalid values**, under the form, lists every value that does not fit: wrong types, values outside a field's options, list items of a removed type and missing references.

Each action is an edit of the draft, with a History entry. [Data integrity](../data-integrity.md#in-the-document-editor) has the details.

## Writing mode

Writing mode is a full-screen editor for long texts in a Portable Text field, in the spirit of Medium or Gutenberg. It edits the same document as the form, with the same autosave. Nothing is copied, and what you write is saved exactly as in the form.

![Writing mode on a blog post: the title as a large heading, the formatting toolbar, headings, paragraphs, a callout and an image gallery in a reading column, the outline of the headings on the left and the word count, characters and reading time at the bottom](../../images/studio-writing-mode.png)

The body of a [Notion-style page](../notion-style-pages/studio.md#write-the-text) uses the same editor inline, and its **Writing mode** button opens it here.

### Open and close writing mode

- **Open it** with **Open writing mode**, the expand icon at the right end of the field's toolbar. Or press `⌘↵` (`Ctrl+Enter`) while the cursor is in the field.
- **The URL keeps it**: `?write=<field path>`, for example `?write=body`, or `?write=body.en` for a localized field. A reload keeps it open, and the link opens it again.
- **Close it** with **Close**, `Escape` or the browser's Back button. You return to the form, at the field. `Escape` first closes whatever menu, popover or panel is open.

### The writing screen

- **Top bar**: **Outline** (the list icon), the document title and the save status, then **Preview**, **Fields** and **Close**.
- **Title**: when the type has a string title field, it is the large heading above the text, and you edit it there. That is the field the type's preview uses, else `title`, `name`, …. `Enter` moves on to the text.
- **Text**: a reading column of about 70 characters. It has real heading sizes, paragraph spacing, quotes, and numbered and bulleted lists. The formatting toolbar stays at the top while you scroll.
- **Selection toolbar**: select text for bold, italic, underline, strikethrough, inline code and link.
- **Slash menu**: type `/` at the start of an empty line, or click the **+** next to it.
  - It lists what the field allows in Notion's order: Basic blocks (text styles, lists, toggle, callout, quote, table, divider), Media, Database, Advanced, then the schema's own blocks. Each item has its icon, and its typing shortcut at the right ([The block menu](../notion-style-pages/studio.md#write-the-text)).
  - Type to filter by title, description and keywords: `/photos` finds the gallery. `↑`/`↓` move, `Enter` inserts and `Escape` closes.
  - An inserted block opens its panel, such as the code editor or the table grid. Media blocks open the media chooser first. A callout or a toggle takes the caret for its text; a divider and a table of contents have nothing to set.
- **Block handle**: hover a block for **+** and a six-dot grip at its left. **+** adds a line below with the slash menu; the grip drags the block, and a click on it opens Turn into, Move, Duplicate, Copy link to block and Delete. On a phone it shows for the block with the caret.
  - A block inserted on the last line gets an empty line after it, so you keep writing below it.
  - Block objects look and edit exactly as in the form. Dropped images and pasted links become blocks here too.
- **Outline** (left): the headings of the text. Click one to scroll to it. It is a panel from 1280 px wide, and opens as a sheet on smaller screens.
- **Fields** (right): the document's other fields, with the same inputs as the form. It is a sheet on screens under 1024 px.
- **Status bar**: words, characters and reading time of the field's text, at about 220 words a minute.
- **Preview**: splits the screen. On narrow screens it replaces the editor until you turn it off.
  - When the project has a [preview URL](../visual-editing.md) and the document has a page on the website, the preview shows that page in draft mode. It works the way the Presentation tool opens it, and reloads the page as your edits are saved. **Text** switches to a plain render of the field.
  - Without a website page, the preview is that plain render. It shows the title, headings, paragraphs, lists, links and images, galleries (as a grid or a scrolling carousel), code, tables, embeds, callouts and dividers, set like the article.

### Typing helpers

Typing helpers work in writing mode and in the form. They work only for the styles and marks the field allows.

| Type | Result |
|---|---|
| `# ` … `#### ` at the start of a line | Heading 1 to 4 |
| `> ` | Quote |
| `- ` or `* ` | Bulleted list |
| `1. ` | Numbered list |
| `[] ` or `[x] ` | To-do item |
| `---` on an empty line | Divider |
| `**bold**`, `_italic_`, `` `code` ``, `~~strike~~` | Bold, italic, inline code, strikethrough |
| `[text](https://…)` | Link |
| `--`, `...`, `->`, `<-` | —, …, →, ← |

`Backspace` right after a replacement of `--`, `...`, `->` or `<-` undoes it. The replacement never happens inside inline code.

Quotes are left as typed, because the right typographic quotes depend on the language („…“, «…», “…”).

| Shortcut | Action |
|---|---|
| `⌘↵` | Open writing mode from the field; close it from the text |
| `/` | Slash menu (on an empty line) |
| `⌘/` | The menu of the block with the caret |
| `⌘⇧↑`, `⌘⇧↓` | Move the block |
| `⌘D` | Duplicate the block |
| `⌘↵` in a to-do item | Tick or untick it |
| `⌘B`, `⌘I`, `⌘U` | Bold, italic, underline |
| `Escape` | Close the open menu, then writing mode |

## Publishing from the editor

The footer shows the status (*Draft*, *Changed*, *Published*), when the document was last saved, and the **Publish** button (`⌘↵`).

**Document info**, the ⓘ button next to the save state, lists when the document was created, last edited and first published. These come from the history, while it is kept. For types with [publishing dates](../drafts-and-publishing.md#publishing-dates), it also lists the published and updated dates.

**Publishing dates.** For a type with a published date (`options.dates.published`), the footer shows that date next to **Publish**. While the date is empty it reads **Publish immediately**, and the publish fills it in. Otherwise it shows the date. Click it to pick a date and time.

- A **past** date back-dates the post. Publish publishes now, with that date.
- A **future** date turns the button into **Schedule**. It creates a schedule that publishes the draft at that time. A chip in the footer shows the schedule and cancels it. The button then reads **Scheduled** and is disabled. Pick another time and it reads **Reschedule**, which replaces the pending schedule.
- For a type with an updated date (`options.dates.updated`), the document menu (**⋯** in the header) has **Minor change (keep the updated date)**. The next publish leaves "Updated on" as it is, and the button shows *minor*.

**When Publish is disabled.**

- When there is nothing to publish, **Publish** is disabled and turns to an outline.
- While the document has validation errors, Publish is disabled. The tooltip says why. While an edit is saving and being validated, the button keeps its last state, so it does not flicker as you type.

**When Publish reads Request review.** An approval rule covers the document: it goes live after somebody else approved it ([Review before publishing](../approvals.md#ask-for-the-review)). The notice above the footer shows the state of the review. People who may not publish see **Request review** without a rule too ([Asking without a rule](../approvals.md#asking-without-a-rule)).

**When Unpublish and Delete read … after a review.** The rule covers taking the document down as well ([Unpublishing and deleting](../approvals.md#unpublishing-and-deleting)).

**Validation.** The validation button in the header (it shows while there are issues; the document menu always has **Validation**) counts the errors and warnings. Its panel lists each issue with the field's title first ("SEO › Meta description", "Title (SK)"), then the message and the hint. An empty required field reads "Byline is required", with the field's title. People who may change the schema also see the field's path (everyone sees it on hover). Click an issue to jump to the field.

**Required fields.** A red **\*** marks a field that blocks publishing while it is empty. The type's published date field has none: the first publish fills it. Neither does a field inside an object that is not there yet, such as the alt text of an image you have not chosen.

**Errors are counted as soon as the document opens.** Each tab counts the errors on it, a collapsed sidebar counts the errors of its fields on its rail, and the validation button counts them all, the same number the document list shows. You see what blocks publishing before you click **Publish**. In a document that is not new, each error also shows under its field.

**A new, blank document stays quiet on its fields.** A document you just created does not show "Required" under every empty field. A field shows it once you edit it or jump to it from the validation panel. All of them show when you try to publish: click **Publish** (disabled, its tooltip names what is missing) or press its shortcut. The counts and the validation panel show every error from the start, and the server validates as always, so an incomplete document still cannot be published.

**A new document starts in its title.** After **New** (in a list, ⌘K or from a template), the cursor is in the field the type takes its titles from, wherever it sits in the form, so you can start typing at once.

The other publishing actions, such as Unpublish, Schedule… and Discard changes, are in the document menu, the **⋯** button in the header ([The document menu](lists-and-views.md#document-panels)).

The header's document menu holds the rest, after the panels ([Document panels](lists-and-views.md#document-panels)):

- **Document**: **Pin to the sidebar** ([Pins](../studio.md#pins)), Duplicate, Save as template…, Export…, and the type's automations and plugin actions.
- The document's visibility, then **Delete** last, on its own.

What each one does:

- **Unpublish**: takes the document offline. The content stays as a draft. It is blocked while published documents reference the document.
- **Discard changes**: deletes the draft and reverts to the published version.
- **Schedule…**: publishes the draft (as it is then), or unpublishes the document, at a date and time in a time zone. See [Scheduling one document](../releases.md#scheduling-one-document). A published document of a type with a corrections log can take an optional note for readers with a scheduled publish ([A note with a schedule or a bulk publish](../drafts-and-publishing.md#a-note-with-a-schedule-or-a-bulk-publish)).
  - A chip in the footer shows the pending schedule and cancels it.
  - It is hidden for types with `options.schedule: false`.
- **Duplicate**: creates a new draft with the same content. Not for singletons.
  - Slugs get a unique value: `hello-world` becomes `hello-world-copy`, then `hello-world-copy-2`.
  - Agents and API clients use the same [duplicate action](../../reference/mutations-and-actions.md#separe-actions). Over MCP it is `run_document_actions` with `separe.action.document.duplicate`.
- **Delete**: deletes the draft and published versions. A confirmation first shows how many documents reference it.

### Preview

The **Preview** menu opens the document's page on the website in draft mode. See [Visual editing](../visual-editing.md) and [Next.js: draft mode](../frameworks/nextjs.md#draft-mode).

- **Presentation** shows the page side by side with the form, in the Presentation tool. **Back to editor** in its toolbar returns to this editor.
- One **Open on …** entry per site opens the page in a new tab.
- **Raw data (JSON)** opens [Inspect](#inspect), the document as the API returns it (`⌘⌥I`).
- On the page, click text to edit its field. The page refreshes as you type.
- Private types, such as form submissions, have no preview, since the website never reads them.

When the preview does not load, the frame shows the website's own answer, such as `Invalid secret`. Presentation then asks the server to call the site's draft-mode route the same way. It shows what is wrong above the frame: first in plain words (the website is not running, or not set up for previews; ask the person who runs the website), then, under **Technical details**, what the check found, with the fix:

- a rejected secret;
- a missing route;
- a route without `POST`;
- a site the server cannot reach.

**Preview not loading? Check the connection**, under the frame, runs the check by hand. **Settings › Websites › Test preview URL** checks every site. See [Check the preview connection](../visual-editing.md#check-the-preview-connection).

## History

**History** in the header's document menu opens a full-width view of the editor. The desk folds its lists to strips while it is open.

The timeline on the left lists the revisions of the draft and published versions by day, newest first. Each row shows:

- what happened: edited, published, unpublished, restored, deleted or cleaned up (a [data clean-up](../data-integrity.md));
- the time;
- who did it: a person, an AI agent, an API token or an automation;
- the fields that changed.

A publish is one entry: the draft it replaces is part of it.

Consecutive edits (autosaves) by the same person or agent are one entry, such as "14 edits". **Show N earlier edits** expands the group. The grouping window is set under **Settings › Data retention › Revision history**.

<kbd>↑</kbd> and <kbd>↓</kbd> move through the revisions. <kbd>Home</kbd> and <kbd>End</kbd> go to the newest and the oldest. The list holds the newest 200 revisions.

### What a revision changed

Select a revision to see what it changed. The newest one is open at first.

- **What this changed** compares it with the version before it. For a group of edits it shows what they changed together.
- **Against current** compares it with the current version.
- **Only changed fields** hides the rest.

A text marks the words that were removed and added. An object or a list shows only the parts that changed, each with its name, such as **Tagline › English** under **SEO**. A reference shows the title of its document, or its id when you may not read the document or it is gone. Rich text compares block by block. Data without a readable form (a JSON field) shows on request.

The version before can be gone after a [revision cleanup](#revision-cleanup). The view then says so and offers the comparison with the current version.

### Restore a revision

- **Restore this version** writes the whole version into the draft.
- **Restore field** writes one field of this version into the draft. It shows on a changed field whose current value is another one.
- **Restore block**, in rich text under **Against current**, brings back one block.

**Restore this version** and **Restore field** say what will change and ask first. A restore never publishes.

The **⋯** menu has **Copy JSON** and **Copy revision id** for developers. Click **Back to the document**, or press <kbd>Esc</kbd>, to return to the form.

### The Activity tab

The **Activity** tab lists the document's events from the [activity log](../activity.md). Everyone who can read the document sees it, without `activity:read`. It shows:

- who changed the document;
- through which surface: Studio, MCP agent, API token, CLI or automation;
- which fields changed;
- coalesced edits, such as "edited 14 times, 09:02–09:31";
- publishing;
- denied or failed attempts.

**Diff** on an event opens that revision.

The view is in the editor's address, so a reload or a shared link opens the same view. Links from the Activity page use it too:

```text
?history=revisions                    the timeline, with the newest revision open
?history=<revision>                   that revision and what it changed
?history=<revision>&against=current   that revision against the current version
?history=activity                     the Activity tab
```

### Revision cleanup

Old revisions are cleaned up daily. By default, revisions older than 90 days and beyond the newest 50 per document are removed. **Settings › Data retention** sets the limits. Its **Clean up now** shows what would be deleted before anything is. See [Revision retention](../drafts-and-publishing.md#revision-retention).
