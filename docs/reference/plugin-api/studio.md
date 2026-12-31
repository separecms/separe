---
updated: 2026-12-31
---

# Plugin API: Studio plugins

The Studio part of a plugin: a browser ES module with `defineStudioPlugin`, its field inputs, actions, panels, tools, widgets, block and item previews, media points, the `@separecms/studio` API and styling.

The API version and the index of every extension point are on the [Plugin API](../plugin-api.md) page.

## Studio plugins

A plugin's Studio part is a browser ES module. It is served at `/admin/plugins/<name>/<file>` from the plugin's folder, and loaded at runtime for projects where the plugin is enabled. No build step is required.

1. Point the server definition at the entry module:

   ```js
   // server: index.js
   studio: { entry: new URL('./studio/index.js', import.meta.url) },   // assets: the entry's folder (override with `assets`)
   ```

2. Write the module and export `defineStudioPlugin(...)`:

   ```js
   // studio/index.js
   import { createElement as h } from 'react'
   import { Badge, defineStudioPlugin, useDocument } from '@separecms/studio'

   function WordCountPanel({ document }) {
     return h('p', null, 'Words: ', h(Badge, null, String(document.wordCount ?? 0)))
   }

   export default defineStudioPlugin({
     name: 'word-count',                         // must equal the server plugin name
     documentPanels: [{ name: 'words', title: 'Word count', icon: 'FileText', types: ['post'], component: WordCountPanel }],
   })
   ```

The Studio publishes its own modules through an [import map](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/script/type/importmap): `react`, `react/jsx-runtime`, `react-dom` and `@separecms/studio`.

- Plugins share the Studio's React instance, hooks and context, so never bundle React into a plugin.
- If you use a bundler or JSX, mark those four modules as external.
- Only files inside the plugin's assets folder are served. Keep server code, and anything secret, outside it.

The keys of `defineStudioPlugin`:

- **`fieldComponents`**: Inputs selected by `options.component` on a field
- **`fieldTypes`**: Inputs replacing the built-in widget for a field type
- **`documentActions`**: Items in the editor's "more actions" menu
- **`documentPanels`**: Side panels next to the editor form
- **`tools`**: Pages in the project sidebar, in the section each names (default Developer)
- **`dashboardWidgets`**: Widgets on the dashboards, drawn for the server's [dashboard widgets](context.md#dashboard-widgets)
- **`assistActions`**: Items in the editor's ✨ AI assist menus on fields and documents (see [Assist actions](#assist-actions))
- **`portableTextBlocks`**: Previews and insert-menu entries for block types in rich text (see [Portable Text blocks](#portable-text-blocks))
- **`arrayItemPreviews`**: Previews of items in lists of objects, such as page-builder section cards (see [Array item previews](#array-item-previews))
- **`mediaActions`**: Buttons next to **Upload** in Media and items in the **⋯** menu of its selection bar (see [Media actions](#media-actions))
- **`assetPanels`**: Sections of a media file's page and quick look, as tabs or in the side column (see [Asset panels](#asset-panels))
- **`assetAiActions`**: AI actions in the ✨ menus of a media file's details (see [Asset AI actions](#asset-ai-actions))
- **`assetSources`**: Tabs in the image and file picker of fields, next to the media library (see [Asset sources](#asset-sources))
- **`documentBadges`**: Badges after the document title in the editor header (see [Document badges](#document-badges))
- **`documentViews`**: Full-width tabs next to the editor form (see [Document views](#document-views))
- **`stylesheets`**: CSS files to load once (see [Styling](#styling))

### Field inputs

```js
function Stars({ value, onChange, readOnly, renderDefault }) {
  return h('div', null,
    [1, 2, 3, 4, 5].map((n) => h('button', { key: n, type: 'button', disabled: readOnly, onClick: () => onChange(n), 'aria-label': `${n} stars` }, n <= (value ?? 0) ? '★' : '☆')))
}

defineStudioPlugin({ name: 'ratings', fieldComponents: { stars: Stars } })
```

```json
{ "name": "rating", "type": "number", "options": { "component": "stars" } }
```

Props:

- `field`, `value`, `path`, `readOnly`;
- `onChange(value | undefined)`;
- `id`, for the label;
- `renderDefault(overrides?)`, to render the built-in input. Use it to wrap the input rather than replace it.

`options.component` wins over `fieldTypes`. If an input crashes, the Studio shows the built-in input with a notice.

**Inherited values**. The built-in string, text and image inputs can show what an empty field inherits:

- the value as the placeholder (an image as a thumbnail);
- "Inherited from …" under it;
- a way back once the field has its own value.

Pass it on the field:

- `field._inherited = { value, from, image? }`;
- or, for the fields of an object input, `field._inheritedFields = { [childName]: { value, from, image? } }`.

`from` names the source for people, and `image` is `{ url, alt? }`. The SEO plugin wraps its `seo` field this way:

```js
function SeoField({ field, renderDefault }) {
  const inherited = { metaTitle: { value: 'Hello – Acme', from: 'Site settings › SEO › Title template' } }
  return renderDefault({ field: { ...field, _inheritedFields: inherited } })
}
defineStudioPlugin({ name: 'seo', fieldTypes: { seo: SeoField } })
```

An image's `alt` that inherits the media library's alt text uses the same mechanism (`_inherited` as a string).

### Document actions

```js
documentActions: [{
  name: 'copy-url', title: 'Copy public URL', icon: 'Link', types: ['post'],
  disabled: ({ document }) => !document.slug?.current,
  async run({ id, document, flush, reload }) {
    await navigator.clipboard.writeText(`https://example.com/blog/${document.slug.current}`)
  },
}],
```

The context has `id`, `type`, `typeDef`, `document`, `dataset`, `projectId`, `flush()` and `reload()`. `flush()` saves pending edits and resolves `false` on failure. A rejected `run` shows an error toast naming the plugin.

### Which types an entry shows on

Document actions, panels, badges, views and assist actions take `types`.

- A list of type names shows the entry on those types only. Empty or absent means every type.
- A function decides per type. It gets the expanded type and `{ options, project }`: the plugin's effective options and the project, whose `settings` hold the permalinks and sites. It returns `true` to show the entry. It runs on every render, so keep it cheap. A function that throws hides the entry.

For example, a tab only on public types with a URL that a plugin setting does not turn off:

```js
const seoTypes = (typeDef, { options, project }) =>
  typeDef.visibility !== 'private' && options.appliesTo?.off?.includes(typeDef.name) !== true && !!project.settings?.i18n?.permalinks?.[typeDef.name]

documentViews: [{ name: 'seo', title: 'SEO analysis', types: seoTypes, component: SeoView }],
```

Saving the plugin's options refreshes the Studio's plugin list, so the entries follow at once.

### Document panels

```js
documentPanels: [{ name, title, icon?, types?, component, useBadge? }]
```

Each panel adds an item to the editor header's document menu. AI panels go to the **AI assist** menu instead. The panel docks to the right of the form on wide screens, and overlays it on small ones. The component receives `{ id, document, typeDef, locale }` and re-renders as the editor types.

`useBadge` is optional. It gives the panel a count, shown beside the panel's item in the document menu:

- It is a React hook, like a [document badge](#document-badges)'s, so it may call `useQuery`. It gets `{ id, type, typeDef, document, locale }`, with unsaved edits.
- It returns `{ label, title? }` or `null`. Keep `label` short, such as `3`. `title` is the tooltip.
- The count is a quiet number, like the counts of **Validation** and **Referenced by**. `tone` is not shown there.
- It runs while the menu is open. A hook that throws shows no count, and the panel's item stays.

```js
documentPanels: [{
  name: 'todos', title: 'Open to-dos', icon: 'ListChecks', component: TodoPanel,
  useBadge: ({ document }) => {
    const open = (document.todos ?? []).filter((t) => !t.done).length
    return open ? { label: String(open), title: `${open} open to-dos` } : null
  },
}]
```

### Tools

```js
tools: [{ name, title, icon?, section?, parent?, tabTitle?, component }]
```

Each tool adds a page at `/admin/p/<project>/<dataset>/plugins/<plugin>/<tool>`, an entry in the sidebar's **More** (a person can pin it) and a page in the command palette.

`section` picks the section of **More** the entry is listed in:

- `'content'`: with Content, Media, Releases, Translations and Trash.
- `'work'`: with the Inbox, Submissions and Automations.
- `'insights'`: with Analytics, Activity, the email log and SEO.
- `'developer'`: with Schema and Query. This is the default, also for a value the Studio does not know.

Plugin entries follow the section's built-in tools, in the order the plugins load. The TypeScript type is `NavSection` in `@separecms/studio`.

```js
tools: [{ name: 'calendar', title: 'Editorial calendar', icon: 'CalendarDays', section: 'work', component: Calendar }]
```

The page scrolls; your component draws its column. Use the column of every tool page in the Studio, so the title starts at the same left edge as the built-in tools and the page uses the width of the window:

```js
h('div', { className: 'mx-auto w-full max-w-[110rem] space-y-6 px-4 py-6 sm:px-6 sm:py-8' },
  h(PageHeader, { title: 'Editorial calendar', description: 'What goes out when.' }),
  body)
```

A form inside the page keeps a readable width of its own (`max-w-2xl` on the form), not a narrow, centred page.

#### Tabs of another tool

A tool can be a tab of another plugin's tool instead of a sidebar entry. Name that tool in `parent`, as `"<plugin>/<tool>"`:

```js
// plugins/seo-insights/studio/index.js
tools: [{ name: 'search-insights', title: 'Search insights', icon: 'TrendingUp', section: 'insights', parent: 'seo/seo', component: InsightsTool }]
```

- The parent's page gets a tab bar under the heading of the open tool's `PageHeader`: the parent first, then its children. A tool without a `PageHeader` has the bar at the top. The parent's own tab reads its `tabTitle` (default: its `title`). The bar has no page title of its own, so each tool's own heading should name its tab.
- Each tab keeps its own URL, so links into a tab, reloads and the back button work. The parent's sidebar entry stays active on every tab.
- The command palette lists a tab as "*Parent* › *Tab*".
- While the parent's plugin is off in the project, the tool keeps its own entry, in its own `section`. So set `section` too.
- One level only: a tool that is itself a tab cannot have tabs.
- Your component draws the page under the tab bar, as it would alone.

### Dashboard widgets in the Studio

```js
dashboardWidgets: [{ name, scope?, icon?, link?, component }]
```

The Studio side of a [dashboard widget](context.md#dashboard-widgets) the server part declares. `name` is the server widget's name; `scope` narrows the entry to one dashboard when the plugin has widgets of the same name in several scopes.

- The dashboard draws the card with the widget's title (or the heading a project admin gave it), its loading and error states, and the component inside it. `settings` are the placed widget's settings with the schema's defaults, and `data` is what the server's `data` returned for them.
- The component gets `{ plugin, id, scope, scopeId, settings, data, refresh }`. `settings` are the defaults of the widget's settings schema; `data` is what the server's `data(ctx, settings)` returned; `refresh()` loads it again.
- `icon` (an icon name such as `'Search'`, or a component) shows before the title; without it the card has the plugin icon.
- `link: { tool, label? }` puts a link to one of the plugin's Studio tools in the card's title row on the project dashboard, where the built-in cards have theirs (`label` defaults to "Open"). Do not repeat it inside the component.
- On the organization and instance dashboards there is no project: do not call project hooks such as `useProject` there.
- Without a Studio entry, the card says so and agents still read the data.

Numbers look like the built-in widgets' with the dashboard figures from `@separecms/studio`:

- **`StatTile`** `{ label, value, change?, up?, hint?, series?, to? }`: one figure. `value` undefined shows a skeleton. `change` is a fraction (`0.12` is +12 %); `up` says whether a rise is `'good'` (green), `'bad'` (red) or `'neutral'`. `series` draws a curve, `to` makes the tile a link.
- **`StatGrid`** `{ columns? }`: tiles side by side with hairline dividers (2, 3, 4 or 6 columns, fewer on a narrow card).
- **`Sparkline`** `{ values, label? }`, **`ChangeBadge`** `{ change, up? }` and **`BarList`** `{ items: [{ label, value, to? }], format? }`.

```js
import { StatGrid, StatTile } from '@separecms/studio'
const Clicks = ({ data }) => h(StatGrid, { columns: 2 },
  h(StatTile, { label: 'Clicks', value: data.clicks.toLocaleString('en'), change: data.change, up: 'good' }),
  h(StatTile, { label: 'Impressions', value: data.impressions.toLocaleString('en') }))
```

```js
function LongestReads({ data }) {
  const docs = data?.documents ?? []
  return h('ul', null, docs.map((d) => h('li', { key: d.id }, `${d.title}: ${d.minutes} min`)))
}
export default defineStudioPlugin({ name: 'reading-time', dashboardWidgets: [{ name: 'longest-reads', scope: 'project', component: LongestReads }] })
```

### Settings components

A project [settings page](options-and-hooks.md#settings-screens) the plugin draws itself: the page declares `"component": "<name>"` and the Studio module registers the component under that name.

```js
export default defineStudioPlugin({
  name: 'color-palette',
  settings: { 'palette-preview': PalettePreview },
})
```

- The component receives `{ plugin, page, readOnly }` and renders below the page's header and tabs, inside an error boundary.
- Read the options in effect with `usePluginOptions(plugin)`. Save through your own routes (`usePluginApi`), then refresh with `useQueryClient()`.
- Prefer `fields` or `sections`: the generated form brings Reset, locks, secrets, validation and the unsaved-changes guard. Use a component for what a form cannot show, such as a preview.

### Assist actions

`assistActions` add items to the ✨ menus the editor shows on fields and in its header, next to the core AI actions and the project's [saved AI actions](../../guides/ai-instructions.md#saved-ai-actions).

Running an item opens the Studio's review dialog:

1. Pending edits are saved.
2. Your `run()` returns a proposal.
3. The dialog shows **Current** and **Suggested**.
4. **Accept** calls your `accept()`, and then the form reloads. **Reject** calls `discard()`.

```js
assistActions: [{
  name: 'tone',
  appliesTo: (t) => t.llm.available && t.kind === 'field' && t.field.type === 'string',   // cheap: decides whether ✨ shows
  useItems(t) {                                                                         // a React hook, while the menu is open
    const api = usePluginApi('tone')
    return { items: [{
      key: 'formal', title: 'Make it formal', icon: 'Pencil',
      async run() {
        const r = await api.post('/suggest', { documentId: t.documentId, path: t.path, locale: t.locale })
        return { changes: r.changes, model: r.model, accept: () => api.post('/accept', { id: r.id }), discard: () => api.post('/discard', { id: r.id }) }
      },
    }] }
  },
}],
```

- **The target** (`t`):
  - `kind` (`field` or `document`), `documentId`, `type`, `typeDef`;
  - `document`, with unsaved edits;
  - `locale`, the field's locale for localized fields;
  - for fields: `path` (without the locale), `field`, `fieldKind`, `localized`;
  - `llm: { available, model }`, the server's LLM;
  - `options`, this plugin's options with secrets masked;
  - `openPanel(name)`, which opens one of this plugin's [document panels](#document-panels).
- **Items**:
  - `key`, `title`, `icon`, `disabled`;
  - `hint`: text at the end of the row;
  - `input: { label, placeholder }`: ask for text first. It is passed to `run(input)`;
  - `children`: a submenu;
  - `run()`, or `onSelect()` for anything else, such as opening a panel.
- **`useItems`** returns `{ items, loading?, error?, label? }`. The menu shows a loading row, an error row, and the section `label` (default: the plugin title).
- **The proposal**: `changes: [{ path, label, before, after }]`, `model`, `usage`, `note` (one line under the diff), `accept()`, `discard()`.
- Fields and types with `options.aiAssist.exclude` get no ✨ button at all.
- Read-only documents, and people without `content:write`, see no plugin items.
- A crashing item shows a notice in the menu, never a broken editor.
- `useAssist()` (from `@separecms/studio`) runs an item from your own UI inside the editor, such as a panel's "Run" button, with the same dialog. It is `null` outside the editor or without write access.

### Portable Text blocks

The Studio previews block objects in rich text out of the box: images with caption and alt text, code snippets, callouts by tone, and cards from the type's `preview.select`. `portableTextBlocks` gives a block type its own preview and its own entry in the **+ Insert** menu.

The block **type** always comes from the schema: the project's own object types, or the plugin's [`schemaTypes`](options-and-hooks.md#schema-types). A registration for a type that no rich-text field lists does nothing.

A complete plugin, a YouTube block. The e2e suite runs this one: [`e2e/support/plugins/pt-blocks-example`](../../../e2e/support/plugins/pt-blocks-example/index.js).

```js
// index.js (server): the block type
import { definePlugin } from 'separe/schema'

export default definePlugin({
  name: 'video-blocks',
  version: '1.0.0',
  title: 'Video blocks',
  description: 'A YouTube block for rich text.',
  schemaTypes: [{
    name: 'youtube', type: 'object', title: 'YouTube video',
    fields: [{ name: 'url', type: 'url', title: 'Video URL', validation: { required: true } }, { name: 'title', type: 'string' }],
    preview: { select: { title: 'title', subtitle: 'url' } },
  }],
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
})
```

```js
// studio/index.js: the editor preview and the insert-menu entry
import { createElement as h } from 'react'
import { defineStudioPlugin, icons } from '@separecms/studio'

const videoId = (url) => /(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([\w-]{11})/.exec(String(url ?? ''))?.[1]

function YouTubePreview({ value, schemaType, onEdit, readOnly, renderDefault }) {
  if (!value.url) return renderDefault()                       // nothing to show yet: the built-in card
  return h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, padding: 12, paddingRight: 112, borderRadius: 8, border: '1px solid var(--border)' } },
    h('button', { type: 'button', onClick: onEdit, disabled: readOnly, 'aria-label': `Edit ${schemaType.title}`,
      style: { width: 96, aspectRatio: '16 / 9', border: 0, borderRadius: 6, color: '#fff', background: '#dc2626' } }, h(icons.Youtube, { className: 'size-6' })),
    h('div', null, h('p', { className: 'text-sm font-medium' }, value.title || 'Untitled video'), h('p', { className: 'text-xs text-muted-foreground' }, videoId(value.url) ?? value.url)))
}

export default defineStudioPlugin({
  name: 'video-blocks',
  portableTextBlocks: [{
    type: 'youtube',
    icon: 'Youtube',
    preview: YouTubePreview,
    insertMenu: { group: 'media', image: new URL('./youtube.png', import.meta.url).href },
  }],
})
```

```json
{ "name": "body", "type": "array", "of": [{ "type": "block" }, { "type": "youtube" }] }
```

| Key | Meaning |
|---|---|
| `type` | The member type name (`_type`) the registration applies to. |
| `icon` | An icon name from `icons` (`'Youtube'`) or a component. |
| `preview` | A component that replaces the built-in preview inside the block's frame. |
| `insertMenu.group` | The group tab the type appears under. See below. |
| `insertMenu.image` | A picture (a URL) for the insert menu's grid view. |

- **`icon`** is used in the insert menu, the built-in preview and inline chips.
- **`insertMenu.group`** applies when the field declares no [`options.insertMenu.groups`](../schema/field-types.md#array) of its own. Declared groups win.
- **`insertMenu.image`**: files in the plugin's assets folder are served next to the module.
- **Props of `preview`**:
  - `value`: the block as stored;
  - `schemaType`: `{ name, type, title, description, fields, options }`;
  - `focused`: the block is selected;
  - `readOnly`;
  - `onEdit()`: opens the block's form in the side panel;
  - `renderDefault()`: the built-in preview, to wrap it or fall back to it.
- **The frame stays the Studio's.** Selection, the hover and focus toolbar (Edit, Move up, Move down, Remove, all keyboard reachable), dragging and the edit panel work the same for every block. Leave about 7rem of room at the top right of your preview for the toolbar (`paddingRight: 112` above).
- A registration applies only in projects where the plugin is enabled. Elsewhere the built-in preview shows. If two enabled plugins register the same type, the first one wins.
- If `preview` throws, an error boundary shows the built-in preview with a one-line notice naming the plugin. The editor keeps working.
- Inline objects (members of a block's own `of`) show as chips. A registration's `icon` applies to them, `preview` does not.
- The preview is for editors only. Websites render blocks with their own components, or with the components a plugin ships ([Rendering custom blocks](../../guides/frontend-integration.md#rendering-custom-blocks)).

### Array item previews

`arrayItemPreviews` previews items of a list of objects outside rich text: the section cards of a page builder, or the rows of a repeater.

```js
// studio/index.js
function PricingTablePreview({ value, variant, renderDefault }) {
  if (!value.plans?.length) return renderDefault()             // nothing to show yet: the built-in summary
  return h('ul', { className: `bk-pricing bk-pricing--${variant?.value ?? 'cards'}` }, value.plans.map((p) => h('li', { key: p._key }, p.name)))
}

defineStudioPlugin({
  name: 'blocks-kit',
  arrayItemPreviews: [{ type: 'kitPricingTable', icon: 'Table', preview: PricingTablePreview }],
})
```

The keys:

- **`type`**: the member type name (`_type`) the registration applies to.
- **`icon`**: an icon name from `icons`, or a component. It replaces the icon in the card header.
- **`preview`**: a component, shown in the body of the collapsed card.

The props of `preview`:

- `value`: the item as stored;
- `schemaType`: `{ name, type, title, description, fields, options }`;
- `variant`: `{ value, title }` of the item's layout ([variants](../../guides/page-builder.md#3-variants)), or `null`;
- `hidden`: the item is hidden from the site, `_hidden === true` (a schedule window does not count);
- `index` and `count`: the item's position and the length of the list;
- `readOnly`;
- `onEdit()`: opens the card and its form;
- `renderDefault()`: the built-in summary (the first filled-in text fields), to wrap or fall back to.

The rules:

- **The frame stays the Studio's.** The card header keeps the drag handle, the title and the variant badge, hide and schedule, and the **⋯** menu with its shortcuts (⌘D duplicate, ⌘C copy, ⌘V paste). The card opens with a click on its header, or a double click on the preview outside buttons and links. An open card shows the form, not the preview.
- **The type comes from the schema**, as for blocks. A registration for a type that no field lists does nothing.
- **Only in projects where the plugin is on.** Elsewhere the built-in card shows. If two enabled plugins register the same type, the first one wins.
- **A crashing preview falls back.** An error boundary shows the built-in summary with a line naming the plugin.
- **One component can serve both points.** `focused` is set only by `portableTextBlocks`, and `variant` only by `arrayItemPreviews`.
- **Editors only.** Websites render items with their own components, or with a plugin's ([Custom blocks and sections](../../extending/custom-blocks-and-sections.md#5-render-them-on-the-website)).

The example plugin [`blocks-kit`](../../../examples/plugins/blocks-kit/studio/index.js) uses both points, and the e2e suite runs it (`e2e/tests/plugin-blocks.spec.ts`).

### Media library and document points

Six slots extend the media library and the editor.

- A complete example of five of them runs in the e2e suite: [`e2e/support/plugins/studio-points-example`](../../../e2e/support/plugins/studio-points-example/studio/index.js).

> **Agents first.** These slots are Studio UI. A capability one wraps (generating an image, writing alt text, tagging assets) also belongs in a plugin route and an MCP tool, and the Studio calls the route.

Every entry is shown only in projects where its plugin is enabled. A crashing component shows a notice naming the plugin (badges render nothing), and the rest of the Studio keeps working.

#### Media actions

```js
mediaActions: [
  // toolbar: a button next to Upload; `dialog` is rendered (open) until it calls onClose()
  { name: 'generate', title: 'Generate image', icon: 'Sparkles', placement: 'toolbar', dialog: GenerateDialog },
  // selection: an item in the ⋯ menu of the bar shown while assets are selected; only for the selected assets of its `kinds`
  { name: 'tag', title: 'Tag as checked', icon: 'Tag', placement: 'selection', kinds: ['image'], async run({ assets, projectId, dataset, reload }) {
    for (const a of assets) await api(`/p/${projectId}/v1/assets/${dataset}/${a._id}`, { method: 'PATCH', body: { tags: [...(a.tags ?? []), 'checked'] } })
    await reload()
  } },
],
```

- **`name`, `title`, `icon`**: identity, and the action's label and icon.
- **`placement`**: `toolbar` (a button next to **Upload** in Media) or `selection` (an item in the **⋯** menu of the bar shown while assets are selected).
- **`kinds`**: for selection actions, the asset kinds it applies to: `image`, `vector`, `pdf`, `document`, `video`, `audio`, `archive`, `other`. The default is all. The action is hidden when no selected asset matches. When fewer assets match than are selected, its label counts the matching ones.
- **`disabled(ctx)`**: synchronous. `true` disables the action.
- **`run(ctx)`**: does the work. The button, or the **⋯** button of the selection bar, shows a spinner while it runs. A rejected promise shows an error toast naming the plugin.
- **`dialog`**: instead of `run`, a component rendered with the context and `onClose()`. Render an open `Dialog` from `@separecms/studio`.

The context:

- `projectId`, `dataset`;
- `assets`: empty for toolbar actions. For selection actions, the selected asset documents with their `kind`;
- `reload()`: refreshes the library, the open asset and the image fields that show it.

#### Asset panels

```js
assetPanels: [{ name, title, icon?, kinds?, placement?, order?, permission?, component }]
```

A media file's page and its quick look (image fields and pickers) are built from one list of sections. The core sections and plugin panels register the same way:

- **`placement`**: `tab` (the default) adds a tab under the preview; `side` adds a section to the side column, with the metadata.
- **`order`**: sorts within the placement. Plugins default to 100, after the core sections.
- **`kinds`**: limits it to some asset kinds.
- **`permission`**: hides it from people without that permission (for example `assets:write`).

The core sections and their order:

- side: `visibility` 5, `alt-text` 10, `details` (title, description, tags) 20, `rights` (credit and licence) 30, `focal-point` 40, `optimization` 50;
- tabs: `file` 10, `usage` 20, `urls` 30, `versions` 40, `history` 50, `similar` 60.

So a side panel with `order: 15` sits between **Alt text** and **Title, description and tags**. In the quick look, side sections are in its **Details** tab.

The component receives:

- `asset`: the asset document with its `kind`;
- `readOnly`: `true` in pickers and for people without `assets:write`;
- `reload()`;
- `replaced(newId)`: call it after the panel saved a new version of the file (`ctx.assets.replace`). The detail opens the new version;
- `setPending(pending | null)` and `saving`: side sections only, where the person may change the file. See [Join the page's Save](#join-the-pages-save).

A tab panel saves its own changes. To propose metadata the person edits in the form (alt text, title, tags, focal point), use an [asset AI action](#asset-ai-actions), so it goes through the one **Save changes**.

##### Join the page's Save

A side section can hold unsaved changes of its own and have the page's **Save changes** write them.

- **`setPending(pending)`**: call it whenever the section's changes change. Pass `{ save, reset }` while there are changes and `null` when there are none.
- **`save()`**: writes the changes and returns a promise. **Save changes** (and ⌘S) calls it after the file's details are written.
- **When `save()` resolves**, the section counts as clean. Update your own baseline inside it.
- **When `save()` rejects**, the changes stay pending, and the error is shown with the section's title.
- **`reset()`**: drops the changes. **Reset** calls it.
- **While changes are pending**, the save bar says so and leaving the page asks first, as for the details.
- **`saving`** is `true` while the page saves. Disable the section's inputs then.

`setPending` is stable for the section and absent in tabs, pickers and read-only views. A section that saves on its own ignores it. A folded section stays mounted, so its pending changes survive.

```js
function ReviewPanel({ asset, setPending, saving }) {
  const { pid, ds } = useProject()
  const [base, setBase] = useState(asset.tags?.includes('reviewed') ?? false)
  const [reviewed, setReviewed] = useState(base)
  useEffect(() => {
    if (!setPending) return
    setPending(reviewed === base ? null : {
      save: async () => {
        const path = `/p/${pid}/v1/assets/${ds}/${asset._id}`
        const tags = ((await api(path)).asset.tags ?? []).filter((t) => t !== 'reviewed')
        await api(path, { method: 'PATCH', body: { tags: reviewed ? [...tags, 'reviewed'] : tags } })
        setBase(reviewed)
      },
      reset: () => setReviewed(base),
    })
  }, [reviewed, base, setPending])
  return h(Checkbox, { checked: reviewed, disabled: !setPending || saving, onCheckedChange: (v) => setReviewed(v === true) })
}
```

#### Asset AI actions

```js
assetAiActions: [{ name, title, fills, icon?, kinds?, permission?, module?, order?, run }]
```

Each action appears in the **AI** menu of a file's details and in the ✨ menu of each field it fills. **Fill missing metadata** runs the first action (by `order`) for each empty field. Core actions register the same way and use the project's AI on raster images:

- `core.alt-text`: **Generate alt text**, order 10, fills `altText` (the agent action `altText`);
- `core.title-description`: **Generate title and description**, order 20, fills `title` and `description` (the agent action `describeImage`);
- `core.tags`: **Suggest tags**, order 30, fills `tags` (`describeImage`);
- `core.focal-point`: **Find the focal point**, order 40, fills `hotspot` (`describeImage`).

- **`fills`**: the fields it proposes: `altText` (every language), `title`, `description`, `tags`, `creditLine`, `source`, `license`, `hotspot`.
- **`kinds`**: the asset kinds it applies to (default: all).
- **`permission`**: default `ai:use`. **`module`**: default `ai`; the action is hidden while that module is off.
- **`run(target)`**: makes the proposal and saves nothing. Call your plugin's route with `dryRun: true`.

`target` has `projectId`, `dataset`, `asset`, `kind`, `locales` (default first), `altTextLocales` (the languages to write), `fields` (the ones asked for), `values` (the form's current values, unsaved edits included) and `missingOnly` (true for **Fill missing metadata**).

`run` resolves with `{ values, model?, note? }`. `values` has the same shape as `target.values`: `altText` as `{ <locale>: text }`, `tags` as a list, `hotspot` as `{ x, y, width, height }` fractions. The Studio shows a diff per field; the person accepts or rejects each. Accepted values go into the form, and **Save changes** writes them. A rejected promise shows its error and hint in the review.

```js
assetAiActions: [{
  name: 'credit', title: 'Find the credit', icon: 'BadgeCheck', kinds: ['image'], fills: ['creditLine'],
  run: async ({ projectId, dataset, asset }) => {
    const r = await pluginFetch('my-plugin', `/${projectId}/credit`, { method: 'POST', body: { assetId: asset._id, dryRun: true }, query: { dataset } })
    return { values: { creditLine: r.credit }, model: r.model }
  },
}]
```

Agents do not use these menus: give the capability an MCP tool as well (the core actions are `run_agent_action` with `altText` or `describeImage` and an `assetId`).

#### Asset sources

Each source adds a tab next to **Media library** in the picker of image, file and gallery fields:

```js
assetSources: [{ name, title, icon?, kinds, component }]
```

`kinds` lists the pickers it appears in (`image`, `file`). The component receives:

- `kind`;
- `accept`: the field's `options.accept`;
- `multiple`: a gallery, where each asset joins the selection;
- `onSelect(asset)` and `onClose()`.

The source puts the asset into the media library first: it uploads it, or calls a plugin route that does. Then it passes the asset document to `onSelect`. An image picker refuses a file that is not an image.

```js
function StockSource({ onSelect }) {
  const { pid, ds } = useProject()
  const pick = async (url) => onSelect((await api(`/p/${pid}/v1/assets/import/${ds}`, { body: { url } })).document)
  return h(Button, { onClick: () => pick('https://images.example.com/photo.jpg') }, 'Use this photo')
}
defineStudioPlugin({ name: 'stock', assetSources: [{ name: 'stock', title: 'Stock', icon: 'Image', kinds: ['image'], component: StockSource }] })
```

#### Document badges

`documentBadges: [{ name, types?, useBadge }]` shows a small badge after the document title in the editor header. Keep header badges for facts that matter on every tab; a score that belongs to one view goes in that view's tab instead ([Document views](#document-views), `useBadge`).

- `useBadge(props)` is a React hook, so it may call `useQuery`. It gets `{ id, type, typeDef, document, locale }`, with unsaved edits.
- It returns `{ label, title?, tone? }` or `null`. `tone` is `default`, `success`, `warning` or `danger`. `title` is the tooltip.
- The title truncates before the badges do, and badges take at most about half the header's title area.

```js
documentBadges: [{ name: 'words', types: ['post'], useBadge: ({ document }) => ({ label: `${countWords(document.body)} words`, tone: 'default' }) }],
```

#### Document views

Each view adds a tab to the editor's tab row.

```js
documentViews: [{ name, title, icon?, types?, component, useBadge? }]
```

- The tab comes after the field groups, or after an **Editor** tab when the type has none.
- The view replaces the form while it is open. The **Editor** tab (or a group tab) brings the form back.
- The component receives `{ id, document, typeDef, locale }`, and re-renders as the document changes.
- Use a container query (`@container`) rather than viewport breakpoints for its layout, because the editor can be one column of the desk.
- `useBadge(props)` (optional) shows a small badge inside the tab, such as a score. It is the same hook as a [document badge](#document-badges). Keep `label` short (a number or a word).

```js
documentViews: [{
  name: 'seo',
  title: 'SEO analysis',
  icon: 'Search',
  component: SeoView,
  useBadge: ({ document }) => ({ label: '72', tone: 'success', title: 'SEO: good' }),
}],
```

### The `@separecms/studio` API

**Definition**: `defineStudioPlugin`, `apiVersion`.

**Hooks**:

- `useProject()`: ids, project, permissions via `can()`, schema, locales, the project's own `brand` (name and pictures), and `to(...)` for in-app paths;
- `useDocument()`, inside the editor. `savedAt` says when the last edit was saved: put it in the key of a query whose answer the server computes from the draft;
- `useUnsavedChangesGuard(dirty, message?, { within? })`: asks before unsaved work is lost. `within: true` lets a tool with several views at one path change its query string without asking;
- `usePluginOptions(name)`;
- `useSettingsPath(name, page?)`: the path of the plugin's [settings screen](options-and-hooks.md#settings-screens) in this project, or `null` while it is off there or has no project pages. Use it for a **Settings** link from a tool: `h(Link, { to: path }, 'Settings')`;
- `usePluginApi(name)`: `get/post/put/del` on `/plugins/<name>/<projectId>…`, with CSRF;
- `useQuery`, `useMutation`, `useQueryClient`: TanStack Query, the Studio's cache;
- `useAssist()`: [assist actions](#assist-actions).

**Navigation** (react-router): `Link`, `useNavigate`, `useSearchParams`. `useSearchParams` keeps a filter or an open detail in the URL, so it can be shared. Its setter takes new parameters or an updater: `setParams((cur) => …)` receives the URL as it is at the call, so two updates in one event both count.

**Data**: `api(path, opts)`, `pluginFetch(name, path, opts)`, `ApiError`, `describeError`.

**Feedback**: `toast` (sonner), `confirmDialog`, `cn`.

**Dates** in the person's date format and time zone: `ago` ("5 minutes ago"), `fullDate` and `shortDate` ("Dec 8", with the year when it is not this year; `{ time: true }` adds the time). A calendar day (`"2026-12-08"`) stays that day in every time zone.

**Icons**: `icons.Rocket` and the rest of the set, among them `Wand`, `Code`, `Megaphone`, `Quote`, `Table`, `Video`, `Youtube`, `History`, `MinusCircle`, `ArrowUp`, `ArrowDown`, `GripVertical`, `Pin`, `PinOff`, `EyeOff`, `MoreHorizontal`, `Building2`, `Mail`, `Scale`, `Type`, `Server`, `Lock`, `TrendingUp`, `TrendingDown`, `RotateCcw`, `BookOpen`, `Menu`, `ListTree`, `IndentIncrease`, `IndentDecrease`, `PanelTop`, `Maximize2`, `Download` and `ImageOff`. Anywhere an `icon` is accepted, you can pass the name (`'Rocket'`).

**UI** (shadcn/ui):

- `Button`, `Badge`, `Input`, `Textarea`, `Label`, `Switch`, `Checkbox`, `Separator`, `Skeleton`, `Card*`, `Alert*`, `Tooltip*`, `Popover*`, `Select*`, `Tabs*`, `Table*`, `EmptyState`, `ErrorState`, `PageHeader`, `StatusBadge`, `CopyButton`, `CodeBlock`, `Kbd`;
- `Dialog`, `DialogTrigger`, `DialogContent`, `DialogHeader`, `DialogTitle`, `DialogDescription`, `DialogFooter`, `DialogClose` (focus trap, <kbd>Esc</kbd>, focus return);
- `DropdownMenu`, `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuCheckboxItem`, `DropdownMenuRadioGroup`, `DropdownMenuRadioItem`, `DropdownMenuLabel`, `DropdownMenuSeparator`, `DropdownMenuGroup`, `DropdownMenuSub`, `DropdownMenuSubTrigger`, `DropdownMenuSubContent` and `Progress`;
- `Sheet`, `SheetTrigger`, `SheetContent` (`side`), `SheetHeader`, `SheetTitle`, `SheetDescription`, `SheetFooter`, `SheetClose`;
- `PrivateBadge` (the lock with the word "Private") and `PrivateIcon` (the lock alone; `inline` inside links and buttons), the Studio's mark for private types. Both take `kind: 'type' | 'dataset'`.
- `SaveBar`: the Save and Reset row of a page saved by hand, with ⌘S and the question before leaving.
- `ImagePicker`: an image of the media library with its thumbnail, **Change** and **Remove**. `value` is the asset id; `publicOnly` refuses private images.
- `ImageLightbox`: pictures in a large dialog, one at a time (`images`, `index`, `onIndex`, `onClose`). Arrow keys move between them, and `downloadUrl` adds **Download**.
- `Code` highlights inline code ([Code blocks](#code-blocks)).
- `AssetScopeChoice` (`drafts`, `published`, `value`, `onChange`), the choice of which documents a new version of a file updates: everywhere now, or in drafts. Count `drafts` and `published` from a dry run.

**Tables**: `DataTable`, `Pagination`, `useTableState`, `pageRows`, the Studio's [paged table](#paged-tables).

**Type lists**: `useStructureTypes`, `TypeTreeList`, the document types grouped like Content ([type lists](#type-lists)).

**Trees**: `SortableTree`, nested items dragged between levels and moved with the keyboard ([sortable trees](#sortable-trees)).

**Dashboard figures**: `StatTile`, `StatGrid`, `ChangeBadge`, `Sparkline` and `BarList`, the figures of the built-in dashboard widgets ([dashboard widgets](#dashboard-widgets-in-the-studio)).

**Title**: `titleFieldOf(type)` is the field that names a type's documents, the way the server's [`ctx.schema.titleField`](context.md#ctxschema) does. Show it instead of guessing `title` or `name`.

**Authorship**: `authorsOf(doc, type, { fallback? })` and `authorshipField(type, fallback?)` read who wrote a document the way the server's `ctx.schema.authorsOf` and `ctx.schema.authorship` do ([byline](../schema/field-types.md#byline)). Run them on the live document from `useDocument()`, so a check in the editor agrees with the server's:

```js
const credits = authorsOf(document, typeDef)
const authors = credits.filter((c) => c.role === 'author')
```

**TypeScript**: import the prop types from `separe/studio`:

```ts
import type { FieldComponentProps } from 'separe/studio'
```

To type `@separecms/studio` imports, add this reference:

```ts
/// <reference types="separe/studio-env" />
```

#### Code blocks

`CodeBlock` shows read-only code with a **Copy** button. `Code` highlights a short piece inline. Both use the Studio's highlighter (highlight.js, each language loaded on first use) and its code colours in light and dark mode.

```tsx
import { Code, CodeBlock } from '@separecms/studio'

export function Snippet({ query }: { query: string }) {
  return <>
    <CodeBlock lang="groq" code={query} lineNumbers />
    <p>Filter with <Code lang="groq" code={'_type == "post"'} /></p>
  </>
}
```

`CodeBlock` takes these props:

- `code` (required) and `lang`: `ts`, `tsx`, `js`, `json`, `groq`, `bash` or `sh`, `html`, `css`, `md`, `yaml`, `sql`, `python`, `php` and the other common languages. Without `lang`, the code is plain text.
- `label`: the header text. It defaults to the language's name.
- `lineNumbers`: a gutter with line numbers. Copying the code never includes them.
- `wrap`: `false` keeps long lines on one line, with a horizontal scrollbar inside the block.
- `fill`: grows to its container's height (a whole file). `tall`: up to 70 % of the window.
- `copyLabel`, `className`.

### Paged tables

`DataTable` is the table the Studio's own lists use (Analytics, Members, Webhooks). It has:

- server paging with page numbers and a page-size menu;
- a sticky header;
- skeleton rows on the first load, an error with retry, and an empty state;
- columns that hide on narrow screens (`showFrom`);
- keyboard navigation: one tab stop, <kbd>↑</kbd> <kbd>↓</kbd> or <kbd>j</kbd> <kbd>k</kbd>, <kbd>Home</kbd> <kbd>End</kbd>, and <kbd>Enter</kbd> opens.

It scrolls sideways inside its own box, so the page never does at 375 px.

`useTableState()` keeps the page, page size and sort in the URL. `local: true` keeps them in memory instead, for a table inside a sheet or a card. It returns `query`, the paging part of a request in the `{ items, page, pageSize, total, pages }` contract.

```js
import { createElement as h } from 'react'
import { DataTable, EmptyState, ago, useProject, usePluginApi, useQuery, useSearchParams, useTableState } from '@separecms/studio'

function Runs() {
  const { pid } = useProject()
  const api = usePluginApi('my-plugin')
  const [params] = useSearchParams()
  const status = params.get('status') ?? ''
  const t = useTableState({ defaultPageSize: 25, resetOn: { status } })   // page 1 again when the filter changes
  const q = useQuery({
    queryKey: ['plugin', 'my-plugin', pid, 'runs', status, t.query],
    queryFn: () => api.get('/runs', { query: { ...t.query, ...(status ? { status } : {}) } }),
    placeholderData: (prev) => prev,                                      // keep the rows while the next page loads
  })
  return h(DataTable, {
    label: 'Runs', rows: q.data?.items, total: q.data?.total, rowKey: (r) => r.id, state: t,
    loading: q.isLoading, fetching: q.isFetching, error: q.error, onRetry: () => q.refetch(), itemLabel: 'runs',
    empty: h(EmptyState, { title: 'No runs yet' }),
    rowHref: (r) => ({ search: `?run=${r.id}` }),                          // or onRowClick: (r) => …
    columns: [
      { id: 'when', header: 'When', primary: true, cell: (r) => ago(r.at) },
      { id: 'status', header: 'Status', cell: (r) => r.status },
      { id: 'ms', header: 'Duration', align: 'right', showFrom: 'md', cell: (r) => `${r.ms} ms` },
    ],
  })
}
```

- The column and prop reference is in the typings (`separe/studio`: `Column`, `DataTableProps`, `TableStateOptions`).
- `Pagination` is the pager alone.
- `pageRows(rows, state, sortValue?)` pages and sorts a whole list on the client.

### Type lists

`TypeTreeList` renders document types grouped like **Content**, for a screen that switches something per type:

- **Groups and order** come from the project's [Content structure](../../guides/structure.md), custom or the generated default: its folders, titles and icons.
- **Titled dividers** become small sub-headings.
- **A type in several places** shows once, in the first place Content shows it.
- **Types the structure does not reach** go into a last **Other types** group.
- **Each group** is a button with `aria-expanded` and shows a summary ("2 of 3 get SEO").
- **Groups of private types only** start collapsed and show the lock. Private rows show the lock.
- **Collapsed groups** are remembered per `storageKey` and project, in local storage.
- **Nesting** stays shallow: folders deeper than three levels are flattened into their ancestor.
- **Loading** shows skeleton rows. **No rows** shows `empty`. **The structure fails to load**: the rows are listed by title, with a retry.

Each row shows the structure's title, then the type's title and name. Your control goes on the right; on a phone it wraps under the title.

```js
import { createElement as h } from 'react'
import { Switch, TypeTreeList } from '@separecms/studio'

function Types({ rows, onToggle, readOnly }) {        // rows: [{ type: 'post', on: true, reason: '…' }, …]
  return h(TypeTreeList, {
    rows, label: 'Document types', storageKey: 'my-plugin-types',
    isOn: (r) => r.on, summary: (on, total) => `${on} of ${total} get badges`,
    renderDetail: (r) => r.reason,                      // after the type name
    renderControl: (r, node) => h(Switch, { checked: r.on, disabled: readOnly || node.private, 'aria-label': `Badges for ${node.title}`, onCheckedChange: (v) => onToggle(r.type, v) }),
    rowProps: (r) => ({ 'data-testid': `my-type-${r.type}` }),
  })
}
```

- `renderBadges(row, node)` adds badges after the title, such as **Set in code**.
- `useStructureTypes(types?)` returns the grouped tree alone, `{ tree, source, isLoading, error, refetch }`, for a layout of your own. Each node is a `group`, a `section` (a titled divider) or a `type` with its `title`, `typeTitle`, `icon`, `private` and `depth`.
- The node and prop types are in the typings (`separe/studio`: `TypeTreeNode`, `TypeTreeListProps`).

### Sortable trees

`SortableTree` renders nested items that people reorder and nest, such as the items of a menu (the [Menus plugin](../../guides/menus.md) uses it). It owns no data: it reports each move, and you change your items.

- **Drag** a row by its grip: up and down, and to the right or left to change its level. The drop level follows the pointer's horizontal offset.
- **Keyboard**: <kbd>↑</kbd> <kbd>↓</kbd> move the focus, <kbd>→</kbd> <kbd>←</kbd> open, close or go to the parent, <kbd>Home</kbd> <kbd>End</kbd>. <kbd>Alt</kbd>+<kbd>↑</kbd> <kbd>↓</kbd> reorder, <kbd>Alt</kbd>+<kbd>→</kbd> indent under the row above, <kbd>Alt</kbd>+<kbd>←</kbd> outdent.
- **`maxDepth`** is the number of levels (1: a flat list). A move that would make the moved row's subtree deeper is not offered.
- **Accessibility**: the rows are a `tree` with `treeitem`s, `aria-level` and `aria-expanded`, one tab stop, and a polite announcement of each move.

```js
import { createElement as h } from 'react'
import { SortableTree } from '@separecms/studio'

h(SortableTree, {
  items, label: 'Menu items', maxDepth: 3,
  getId: (i) => i._key, getChildren: (i) => i.children, getLabel: (i) => i.title,
  onMove: ({ id, parent, index }) => setItems(move(items, id, parent, index)), // parent null: the top level
  renderRow: (i, state) => h('span', null, i.title),                           // state: depth, moves (up, down, indent, outdent), …
  onRowKeyDown: (i, e) => { if (e.key === 'Enter') open(i) },                  // keys the tree does not use
})
```

`state.moves` holds the moves a row may make (`undefined` when not possible), for a row menu with **Indent** and **Outdent**. The types are `SortableTreeMove`, `SortableTreeRowState` and `SortableTreeHandle` in `separe/studio`.

The Studio's taxonomy manager and page tree are the same component. The props they use are there for a plugin too:

- **`variant`**: `card` (bordered rows, the default), `list` (a pane's list) or `compact` (a sidebar; the row places the drag handle, `state.grip`, itself).
- **`selectedId`** and **`onRowClick`**: the open item (`aria-selected`, the first tab stop) and a click on a row outside its buttons and links.
- **`collapsed`** and **`onCollapsedChange`**: keep the closed rows yourself, to store them or to load a level when it opens (`hasChildren` tells the tree that an item has children not loaded yet).
- **`renderAfter`**: content after an item's rows, or after the last row for `null`, such as an inline "new item" field.
- **`ref`**: `focus()` the first row, or `focus(id)` a row, from a search field.

### Styling

The Studio's CSS is built with Tailwind. It contains only the utility classes the Studio itself (and the bundled example plugins) use. For anything else, use one of these:

- the shared components;
- inline `style`;
- the theme's CSS variables (`var(--primary)`, `var(--muted-foreground)`, …);
- a stylesheet you ship:

```js
defineStudioPlugin({ name: 'ratings', stylesheets: ['./ratings.css'], fieldComponents: { stars: Stars } })
```

