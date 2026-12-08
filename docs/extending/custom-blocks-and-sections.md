---
updated: 2026-12-08
---

# Custom blocks and sections

A plugin can ship ready-made content pieces: a block editors drop into rich text, or a section for a page builder. Each piece has its fields, a preview in the editor that looks like the result, and a React component that renders it on the website. If you know WordPress, this is Separe's take on ACF Blocks.

This guide builds one plugin from start to finish: the example [`blocks-kit`](../../examples/plugins/blocks-kit/README.md) in the repository. It has two pieces:

- **Call to action** (`kitCallToAction`): a heading, a text, a button and a tone. It works as a rich-text block and as a section.
- **Pricing table** (`kitPricingTable`): plans with prices and features, in two layouts (`cards` and `compact`), with presets.

For plugins in general, read [Plugins](plugins.md) first. Every extension point is in the [Plugin API](../reference/plugin-api.md) reference.

**On this page**

- [How the pieces fit](#how-the-pieces-fit)
- [Try the example](#try-the-example)
- [1. Define the types](#1-define-the-types)
- [2. Preview them in the Studio](#2-preview-them-in-the-studio)
- [3. The insert menu and the section picker](#3-the-insert-menu-and-the-section-picker)
- [4. Add them to a field](#4-add-them-to-a-field)
- [5. Render them on the website](#5-render-them-on-the-website)
- [6. Let agents use them](#6-let-agents-use-them)
- [7. Test](#7-test)
- [8. Ship](#8-ship)

## How the pieces fit

A plugin ships three parts. Each runs in a different place:

- **The types** run on the server (`index.js`, `schemaTypes`). They define the fields, the validation, and what the section picker shows: a thumbnail, a category, layout variants and presets.
- **The previews** run in the Studio (`studio/index.js`). `portableTextBlocks` previews a block in rich text, and `arrayItemPreviews` previews a section card in a page builder.
- **The components** run on the website (`next.js`). They are React components, one per type.

The project decides where the types appear. A plugin type shows up in the editor only once a field lists it in its `of`. You add it to a field in the Studio, over MCP or in code ([step 4](#4-add-them-to-a-field)).

## Try the example

1. Copy `examples/plugins/blocks-kit/` next to your server config and list it:

   ```js
   // separe.config.mjs (server)
   export default {
     plugins: ['./plugins/blocks-kit/index.js'],
   }
   ```

2. Restart the server, then turn the plugin on in **Settings › Modules & plugins** for your project.
3. Open **Blocks kit** on that page. Under **Blocks and sections**, use **Add to field…** to add *Pricing table* to your page builder and *Call to action* to a rich-text field.
4. Open a page. **Add section** now offers *Pricing table* under **Conversion**, and **Insert** in the rich text offers *Call to action*.

**See it in the demo.** The demo config of this repository (`plugins/separe.config.mjs`) loads the plugin, and the seed uses it in the Demo site:

```bash
SEPARE_CONFIG=plugins/separe.config.mjs npm run seed
SEPARE_CONFIG=plugins/separe.config.mjs npm start
```

- **Section:** the page *Services › Content strategy* has a pricing table in the cards layout.
- **Block:** the post *Connect an AI agent* ends with a call to action.
- **Fields:** the post body and the page builder list the types, so **Settings › Modules & plugins › Blocks kit** shows where each is used.
- **Website:** the Next.js example renders both with the plugin's components, as in [step 5](#5-render-them-on-the-website). See `components/plugin-blocks.ts` in [`examples/next-site`](../../examples/next-site/README.md).

More in [What the demo shows](../getting-started/demo/what-the-demo-shows.md#content-model).

## 1. Define the types

The types are ordinary object types in the plugin's `schemaTypes`. Here is the pricing table, shortened:

```js
// index.js (server)
import { definePlugin } from 'separe/schema'

const asset = (file) => `/admin/plugins/blocks-kit/${file}`   // files of the Studio folder

export const pricingTable = {
  name: 'kitPricingTable',
  type: 'object',
  title: 'Pricing table',
  description: 'Two to four plans with a price, features and a button; one may be highlighted.',
  fields: [
    { name: 'variant', type: 'string', title: 'Layout', initialValue: 'cards', options: { layout: 'radio', list: [
      { value: 'cards', title: 'Cards', description: 'Plans side by side.', image: asset('previews/pricing-cards.svg') },
      { value: 'compact', title: 'Compact', description: 'One row per plan.', image: asset('previews/pricing-compact.svg') },
    ] } },
    { name: 'heading', type: 'string', title: 'Heading', validation: { max: 80 } },
    { name: 'currency', type: 'string', initialValue: 'EUR',
      validation: { regex: '^[A-Z]{3}$', regexName: 'a three-letter currency code' } },
    { name: 'plans', type: 'array', of: [plan], validation: { required: true, min: 1, max: 4 } },
  ],
  preview: {
    select: { title: 'heading', subtitle: 'variant' },
    image: asset('previews/pricing-cards.svg'),
    description: 'Plans side by side or as a compact list, with one highlighted.',
    category: 'Conversion',
  },
  presets: [
    { title: 'Three plans', value: { variant: 'cards', heading: 'Simple pricing', plans: [/* … */] } },
  ],
}

export default definePlugin({
  name: 'blocks-kit',
  schemaTypes: [callToAction, pricingTable],
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
})
```

What each part does:

- **`fields` and `validation`** work like in any type. The server validates every write, including writes from agents.
- **`variant`**, a string field with a list, becomes the section's layout switcher. Its list items may have an `image` and a `description`. See [Page builder: variants](../guides/page-builder.md#3-variants).
- **`preview.image`, `preview.description` and `preview.category`** are the section picker's thumbnail, line and tab.
- **`presets`** are pre-filled starting points in the picker. A preset's `value` holds the fields, without `_type` and `_key`.

A member that lists the type, `{ type: 'kitPricingTable' }`, inherits the thumbnail, the category, the description and the presets. A field can still set its own on the member. The member's preview keys win one by one, and its `presets` replace the type's.

### Naming and ownership

- **Prefix the names** (`kit…`). A project type with the same name wins over a plugin type, so a short prefix keeps your types from clashing with the project's own.
- **The types are read-only in the project.** They are never stored with the project's schema, and editing one answers `409 plugin_type`.
- **The types exist only while the plugin is on.** A project that turns the plugin off loses them. Its documents keep their values, which fail validation until it is on again.
- **Localized fields** need a project with several languages. A plugin type that sets `localized: true` stores `{ "en": … }` values, so leave it out unless your plugin targets multilingual sites.

Meta-validation checks the type-level keys when the plugin loads:

- an invalid `preview.image` is refused;
- a preset that names an unknown field is refused;
- `presets` on a document type are refused.

## 2. Preview them in the Studio

The Studio previews every block and section out of the box: a card with the title and the first fields. The plugin's Studio part replaces that card with a preview that looks like the result.

The Studio part is a browser ES module, `studio/index.js`. It has no build step, and React comes from the Studio ([Studio plugins](../reference/plugin-api/studio.md#studio-plugins)).

```js
// studio/index.js
import { createElement as h } from 'react'
import { defineStudioPlugin } from '@separecms/studio'

function CallToActionPreview({ value, onEdit, readOnly, renderDefault, focused }) {
  if (!value.heading && !value.buttonLabel) return renderDefault()   // nothing to show yet: the built-in card
  const inText = focused !== undefined                               // portableTextBlocks pass `focused`
  return h('div', { className: `bk-cta bk-cta--${value.tone ?? 'brand'}${inText ? ' bk-cta--in-text' : ''}` },
    h('p', { className: 'bk-cta__heading' }, value.heading),
    h('button', { type: 'button', onClick: onEdit, disabled: readOnly }, value.buttonLabel))
}

function PricingTablePreview({ value, variant, renderDefault }) {
  if (!value.plans?.length) return renderDefault()
  return h('ul', { className: `bk-pricing bk-pricing--${variant?.value ?? 'cards'}` },
    value.plans.map((p) => h('li', { key: p._key }, p.name)))
}

export default defineStudioPlugin({
  name: 'blocks-kit',
  stylesheets: ['./blocks-kit.css'],
  portableTextBlocks: [{ type: 'kitCallToAction', icon: 'Megaphone', preview: CallToActionPreview }],
  arrayItemPreviews: [
    { type: 'kitPricingTable', icon: 'Table', preview: PricingTablePreview },
    { type: 'kitCallToAction', icon: 'Megaphone', preview: CallToActionPreview },
  ],
})
```

### Rich-text blocks: `portableTextBlocks`

The preview replaces the built-in card inside the block's frame:

- **The frame stays the Studio's.** Selection, the toolbar (Edit, Move up, Move down, Remove), the keyboard, dragging and the edit panel work the same for every block.
- **Leave room for the toolbar.** Keep about 7rem free at the top right of your preview. The example adds `padding-right: 7.5rem` in rich text.
- **Props:** `value`, `schemaType`, `focused`, `readOnly`, `onEdit()` and `renderDefault()`.

### Page-builder sections: `arrayItemPreviews`

The preview fills the body of a collapsed section card, under the Studio's header:

- **The header stays the Studio's.** It has the drag handle, the title and the variant, hide and schedule, and the **⋯** menu with its shortcuts (⌘D, ⌘C, ⌘V). The card opens with a click on the header or a double click on the preview.
- **Props:**
  - `value`, `schemaType`, `readOnly`, `onEdit()` and `renderDefault()`, as for blocks;
  - `variant`: `{ value, title }` of the item's layout, or `null`;
  - `hidden`: the item is hidden from the site (`_hidden === true`; a schedule does not count);
  - `index` and `count`: its position in the list.
- **`icon`** replaces the icon in the card header.
- **It works in any list of objects**, not only page builders: a repeater of plans, a list of team members.

One component can serve both points, as `CallToActionPreview` does above. `focused` is set only in rich text, and `variant` only on cards.

### What both points share

- **The fallback.** If a preview throws, an error boundary shows the built-in card with a line naming the plugin. The editor keeps working.
- **Off means off.** A registration applies only in projects where the plugin is on. If two plugins register the same type, the first one wins.
- **Styling.** The Studio's Tailwind build contains only its own classes. Ship a stylesheet (`stylesheets`) and use the theme's variables (`var(--primary)`, `var(--border)`), so the preview works in light and dark mode ([Styling](../reference/plugin-api/studio.md#styling)).
- **Editors only.** The preview never reaches the website. Websites use the components of [step 5](#5-render-them-on-the-website).

## 3. The insert menu and the section picker

**Rich text.** A block type appears under **Insert** in every rich-text field that lists it. `portableTextBlocks` sets how it appears there:

- `insertMenu.group`: the tab it appears under, when the field declares no groups of its own;
- `insertMenu.image`: its picture in the grid view.

```js
portableTextBlocks: [{ type: 'kitCallToAction', icon: 'Megaphone', preview: CallToActionPreview,
  insertMenu: { group: 'marketing', image: new URL('./previews/call-to-action.svg', import.meta.url).href } }],
```

**Page builders.** A section type appears under **Add section**. The picker reads the type itself ([step 1](#1-define-the-types)):

- the **thumbnail** is `preview.image`, or else the first variant's image, or else a wireframe drawn from the fields;
- the **tab** is `preview.category`;
- the **line under the title** is `preview.description`, or else the type's `description`;
- **variants** become chips on the card, and large thumbnails in the second step;
- **presets** appear in the second step and insert pre-filled sections, with fresh keys for nested items.

The picker opens instead of a plain menu as soon as one member has a thumbnail, a category, variants or presets. The hide and schedule controls ([visibility](../guides/page-builder.md#6-visibility-hide-and-schedule-sections)) come with it.

**Pictures.** Keep them in the Studio folder. Files there are served at `/admin/plugins/<name>/<file>`, so a type can name them by path, as `asset()` does above. The ideal ratio is 16:10, for example 960×600. SVG stays sharp at every size.

## 4. Add them to a field

A plugin never changes a project's schema. A person or an agent decides which fields offer its types, in one of four ways.

### In the Studio

1. Open **Settings › Modules & plugins** and the plugin's page.
2. Under **Blocks and sections**, each type lists the fields that use it. Click **Add to field…** next to a type.
3. Choose a field. Page builders come first for a section, rich-text fields first for a block.
4. The Studio checks the change with a dry run. Click **Add to field**.

You need the schema permission (`schema:write`).

### Over HTTP

```http
POST /v1/projects/:projectId/schema/types/page/members
{ "field": "sections", "member": "kitPricingTable", "dryRun": true }
```

The answer lists the `changes`. Send it again without `dryRun` to save. A field inside an object is a dot path, such as `hero.links`.

### Over MCP

The tool `add_field_member` takes the same arguments:

```json
{ "type": "page", "field": "sections", "member": "kitPricingTable", "dryRun": true }
```

### In code

When the site's repository owns the schema (owner `code`, the default for sites with a `separe.config.ts`), add the member there and deploy:

```ts
defineField({ name: 'sections', type: 'array', of: [
  defineArrayMember({ type: 'hero' }),
  defineArrayMember({ type: 'kitPricingTable' }),
] })
```

```bash
npx separe schema diff
npx separe schema deploy
```

In such a project, the Studio dialog and the dry run show that line instead of saving. A write answers `409 schema_managed_in_code`.

### Answers and errors

- **Adding again changes nothing.** The answer says `already: true`.
- **Removing a type** is an ordinary schema change: edit the field's `of`. Documents that use it keep their values.

The errors, each with a hint that lists the fields that fit:

- `404 not_found`: the type, the field or the member type does not exist. A plugin type exists only while the plugin is on.
- `400 field_not_array`: the field is not a list of objects.
- `409 plugin_type`: the field belongs to a plugin's own type.
- `409 member_name_conflict`: the field has an inline member with the same name. Both would store the same `_type`, so rename the inline member first.
- `409 schema_type_changed`: you sent `ifVersion`, and someone changed the type since. Read the schema again.

## 5. Render them on the website

The plugin ships the components, so a website renders `blocks-kit` types without writing them itself.

### The contract

- A plugin's website module exports `components`: one React component per `_type`.
- Each component takes `{ value }`, the item as the query projected it. A component may take more props, such as `locale`, but must work with `value` alone.
- The module imports only `react`: no JSX, no hooks. So it renders in React Server Components.
- It is MIT, so any website can import it ([License](#license)).

`separe/react` has the registry:

- `blockComponents(...kits)` merges kits into one map. Later kits win, so your own component replaces the plugin's, and `null` removes a type.
- `<Sections>` renders a list with that map.

### A page builder

```tsx
// app/[[...path]]/page.tsx (Next.js App Router)
import { blockComponents, Sections } from 'separe/react'
import { components as blocksKit } from 'separe-plugin-blocks-kit/next'
import 'separe-plugin-blocks-kit/styles.css'
import { Hero } from '@/components/Hero'

const components = blockComponents(blocksKit, { hero: Hero })

export default async function Page() {
  const page = await client.fetch(`*[_type == "page" && slug.current == $slug][0]{
    title, "sections": separe::visible(sections)
  }`, { slug: 'pricing' })
  return <Sections value={page.sections} components={components} fallback={Missing} locale="en-US" />
}

function Missing({ value }: { value: { _type: string } }) {
  return process.env.NODE_ENV === 'production' ? null : <p>No component for “{value._type}”.</p>
}
```

`<Sections>` works like this:

- **Each item** renders with the component of its `_type`, keyed by `_key`.
- **An item without a component** renders `fallback`. Without a `fallback`, it renders nothing.
- **Hidden and scheduled-out items** are skipped, by the same rule as `separe::visible()`. Pass `all` to render them, for example in a preview. Still filter in the query, so cached pages leave them out too ([Querying with `separe::visible()`](../guides/page-builder.md#7-querying-with-separevisible)).
- **Other props** reach every component. `locale` above formats prices.

### Rich text

The same map plugs into `@portabletext/react`:

```tsx
import { PortableText } from '@portabletext/react'

<PortableText value={post.body} components={{ types: components }} />
```

Without React, write a `toHTML` renderer for the types instead ([Rendering custom blocks](../guides/frontend-integration.md#rendering-custom-blocks)).

### Styles

The components render semantic HTML with `bk-*` classes. `styles.css` is a starting point. Override its variables, or replace it with your own styles.

### Typed website code

`separe typegen` generates types for plugin types like for the project's own:

```ts
export interface KitPricingTable {
  _type?: "kitPricingTable"
  variant?: "cards" | "compact"
  heading?: string
  currency?: string
  plans: Array<({ name: string; price?: number /* … */ } & { _type: "kitPlan"; _key: string })>
}
```

A page builder's items also get `_hidden?`, `_visibleFrom?` and `_visibleUntil?`. The plugin's `next.d.ts` declares the same shapes, so its components accept your generated types.

### Packaging the website module

Publish the plugin with an `exports` map, so websites import only the browser-safe part:

```json
{
  "name": "separe-plugin-blocks-kit",
  "license": "MIT",
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./next": { "types": "./next.d.ts", "default": "./next.js" },
    "./styles.css": "./styles.css"
  },
  "peerDependencies": { "react": ">=18", "separe": ">=0.83.0" },
  "peerDependenciesMeta": { "react": { "optional": true } }
}
```

The server loads `.` and the website loads `./next`. Never import the server part (`index.js`) in a website: it reads files and belongs to the server.

<a id="license"></a>**License.** A website imports the website module, so give it a license a website can use. The example is MIT ([LICENSING.md](../../LICENSING.md#license-map)). First-party plugins in `plugins/` are AGPL. Their website helpers (`plugins/seo/next.js`, `plugins/geo/next.js`) are the MIT exceptions, marked `SPDX-License-Identifier: MIT` and shipped in the `separe` package. A third-party plugin chooses its own license under the [plugin exception](../../LICENSING.md#plugin-exception). Make its website module permissive, as the example does.

## 6. Let agents use them

Agents find the types and write them like any content:

- **Discover.** `get_schema` marks each plugin type with where it is used: `[plugin blocks-kit; in page.sections]`, or `[plugin blocks-kit; in no field yet: add_field_member]`. The fields, the variants and their values are in the same digest.
- **Page builder details.** The project's `llms.txt` lists each page-builder section with its category, its plugin and its presets.
- **Add to a field.** Call `add_field_member` with `dryRun: true`, show the change, then call it again without `dryRun`. Like `upsert_type`, it always waits for a person's approval when the agent's autonomy asks for one.
- **Write.** Use the core document tools. An item needs `_type`, and the server adds `_key`.
- **Fix mistakes.** Validation errors name the exact path, with the keyed form, for example `sections[_key=="a1"].currency` with the code `regex`, or `…variant` with `not_in_list` and the hint `Allowed: cards, compact`.
- **Skill.** The example ships a [plugin skill](../reference/plugin-api/packaging.md#skills), `blocks-kit`, which the server serves over MCP while the plugin is on. Write one for your plugin: what each type is for, its fields, and a valid example.

## 7. Test

Test each part where it runs.

**The types.** Load the plugin into a test server and turn it on in a project:

- A plugin whose types fail meta-validation does not load. **Settings › Modules & plugins** and `GET /v1/projects/<id>/plugins` (`loadErrors`) say why.
- Then write a document with an MCP or HTTP dry run, and check that a mistake comes back with the path you expect.

**The Studio module.** It is a plain ES module. Import it under Node with `react` and `@separecms/studio` stubbed, then call the previews as functions. The repository's `test/plugin-blocks.test.ts` does this with `registerHooks` from `node:module`.

**The website module.** Render it with `react-dom/server`:

```ts
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement as h } from 'react'
import { blockComponents, Sections } from 'separe/react'
import { components } from './next.js'

const value = [{ _type: 'kitPricingTable', _key: 'p', plans: [{ name: 'Team', price: 49 }] }]
const html = renderToStaticMarkup(h(Sections, { value, components: blockComponents(components) }))
assert.match(html, /bk-pricing--cards/)
```

**End to end.** The repository's `e2e/tests/plugin-blocks.spec.ts` loads the plugin, turns it on in a test project and checks:

- the section card previews;
- the picker's thumbnail, variants and presets;
- the rich-text block and its Insert entry;
- **Add to field**, on a desktop screen and at 375 px.

## 8. Ship

Before you publish, check these:

- **The manifest.** List the extension points (`schemaTypes`, `studio`, `studio.portableTextBlocks`, `studio.arrayItemPreviews`, `skills`) and what the plugin `provides`. Give it an icon and an `about` text for its page in the Studio ([Plugin catalog format](../reference/plugin-catalog.md)).
- **Compatibility.** Set `compatibility.separe` to the Separe versions the plugin is built and tested with ([Versions](../reference/plugin-api.md#versions)).
- **Version and changelog.** The version lives in `manifest.json` only. Keep a `CHANGELOG.md`. A plugin in the Separe repository's `plugins/` adds a fragment to `changes/` with each change ([Version and changelog](../reference/plugin-api/packaging.md#version-and-changelog)).
- **Renaming a type** breaks the projects that use it: their documents keep the old `_type`. Add a new type instead, and keep the old one until projects have moved.
- **Removing a field, or a variant value**, makes documents that use it invalid. Add first and remove later, as for any [schema change](../guides/page-builder.md#schema-changes).

## See also

- [Page builder](../guides/page-builder.md): sections, variants, presets and visibility from the project's side.
- [Plugin API](../reference/plugin-api.md): [schema types](../reference/plugin-api/options-and-hooks.md#schema-types), [Portable Text blocks](../reference/plugin-api/studio.md#portable-text-blocks), [array item previews](../reference/plugin-api/studio.md#array-item-previews).
- [Connect any frontend: rendering custom blocks](../guides/frontend-integration.md#rendering-custom-blocks).
- [Migrating from WordPress](../guides/migrating/wordpress.md): ACF blocks and Flexible Content.
