---
updated: 2026-12-08
---

# Page builder: sections, variants and visibility

A **page builder** is an array field whose items are sections, such as a hero, a feature grid or a call to action. It is Sanity's array of named object types. Use it when editors should assemble landing pages themselves.

Editors pick each section from a visual gallery, choose a layout variant, duplicate or copy sections between pages, and hide or schedule sections without deleting them. For the basics of arrays and object types, read [Content modeling](content-modeling/rich-text.md#page-builder-sections) first.

**On this page**

- [Quick start](#quick-start)
- [1. Model the sections](#1-model-the-sections)
- [2. Previews for the section picker](#2-previews-for-the-section-picker)
- [3. Variants](#3-variants)
- [4. Presets](#4-presets)
- [5. Working in the Studio](#5-working-in-the-studio)
- [6. Visibility: hide and schedule sections](#6-visibility-hide-and-schedule-sections)
- [7. Querying with `separe::visible()`](#7-querying-with-separevisible)
- [8. Rendering sections and variants in Next.js](#8-rendering-sections-and-variants-in-nextjs)
- [9. Writing sections from agents and the API](#9-writing-sections-from-agents-and-the-api)
- [10. Sections from plugins](#10-sections-from-plugins)
- [Reference](#reference)

## Quick start

The demo project already contains a page builder.

1. Create the demo project and start the server ([The demo project](../getting-started/demo.md)):

   ```bash
   npx separe-server seed   # the demo project, with the section preview images
   npm start                # http://localhost:4400/admin/
   ```

   In a checkout of the repository, the first command is `npm run seed`.

2. Open **Pages › Home** and scroll to **Sections**.
3. Click **Add section** to open the picker.

The demo page shows:

- a split hero
- a logo strip
- a feature grid with icons and a feature list
- media and text, stats on a cobalt band and testimonials
- a hidden rich-text section
- a call-to-action banner
- a call-to-action card scheduled for December

The other demo pages use the rest of its seventeen section types (see [The demo's section types](#the-demos-section-types)). Their schema is in `examples/next-site/separe.sections.ts`. With the demo config, the page builder also offers the Blocks kit *Pricing table* ([Sections from plugins](#10-sections-from-plugins)).

### The demo's section types

Each is a named object (or a built-in type) in the `sections` array, with a preview, a category and, where it has a layout choice, a `variant` field:

- **Hero** (`hero`): `centered`, `split`, `background` or `video` (a muted, looping clip behind the headline; its image is the poster and what visitors who prefer less motion see).
- **Features** (`features`): `grid` or `list`; each item picks an icon from a list.
- **Stats** (`stats`): `row` or `band` (the numbers on a coloured band).
- **Timeline** (`steps`): `timeline` (dated milestones) or `steps` (a numbered process).
- **FAQ** (`faq`): `split` or `stacked`. The example adds FAQ structured data for its questions.
- **Team** (`team`): `grid` or `list` of references to authors.
- **Location** (`location`): an address, a map point (`geopoint`), opening hours and a photo.
- **Rich text** (`richText`).
- **Media and text** (`mediaText`): `image` or `video`, with a checklist and a *Media first* switch.
- **Gallery** (the built-in `gallery` type): a mosaic or a carousel.
- **Video** (`video`) and **Embed** (the built-in `embed` type).
- **Audio** (`podcast`): an `audio` field with its cover and chapters.
- **Logo strip** (`logoStrip`): `row` or `grid`.
- **Testimonials** (`quotes`): `single` or `grid`.
- **Pricing** (`pricing`): plans, one of them featured, and a PDF to download.
- **Call to action** (`callToAction`): `banner` or `card`.

## 1. Model the sections

A page builder is an ordinary `array` field whose members are named objects. Each member becomes one section type, and its `name` becomes the item's `_type`.

```ts
import { defineArrayMember, defineField, defineType } from 'separe/schema'

export const page = defineType({
  name: 'page',
  type: 'document',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({
      name: 'sections',
      type: 'array',
      of: [
        defineArrayMember({
          type: 'object',
          name: 'hero',
          title: 'Hero',
          fields: [
            defineField({ name: 'heading', type: 'string', validation: { required: true } }),
            defineField({ name: 'subheading', type: 'text' }),
            defineField({ name: 'image', type: 'image', options: { hotspot: true } }),
          ],
        }),
        defineArrayMember({
          type: 'object',
          name: 'features',
          title: 'Features',
          fields: [
            defineField({ name: 'heading', type: 'string' }),
            defineField({
              name: 'items',
              type: 'array',
              of: [
                defineArrayMember({
                  type: 'object',
                  name: 'feature',
                  fields: [
                    defineField({ name: 'title', type: 'string' }),
                    defineField({ name: 'text', type: 'text' }),
                  ],
                }),
              ],
            }),
          ],
        }),
        defineArrayMember({ type: 'callToAction' }),
      ],
    }),
  ],
})
```

Members can be inline objects (`type: 'object'` plus a `name`), or a named object type defined elsewhere (`{ type: 'callToAction' }`). Both support everything in this guide.

A named object type can carry its own picker metadata: `preview.image`, `preview.description`, `preview.category` and `presets`. Every member that lists it inherits them, and the member's own keys win. Define a reusable section once, with its thumbnail and presets, and list it in several page builders. A [plugin's sections](#10-sections-from-plugins) work this way.

## 2. Previews for the section picker

Give each member a `preview` so editors recognise sections at a glance:

```ts
defineArrayMember({
  type: 'object',
  name: 'hero',
  title: 'Hero',
  preview: {
    image: '/images/<projectId>/production/<sha1>-960x600.png',
    description: 'The opening banner: a headline, a short pitch and a call to action.',
    category: 'Hero',
  },
  fields: [/* … */],
})
```

- **`image`**: the thumbnail in the picker. Use an `https://` URL, a path such as `/images/...`, or an image asset id (`image-<sha1>-<w>x<h>-<ext>`). The ideal ratio is 16:10, for example 960×600.
- **`description`**: one line under the title. Defaults to the member's `description`.
- **`category`**: groups members under tabs in the picker. Members without one go under "Other".

### Preview images

1. Upload the thumbnail to the project's media library: Studio **Media**, or the MCP tool `upload_asset`.
2. Copy its `/images/...` path or asset id into `preview.image`.

The picker requests a resized 16:10 copy of a media-library image, never the full file.

### Without an image

Without an image, the Studio draws a **wireframe** of the member. Every section type still looks distinct. A broken image URL falls back to the same wireframe.

The layout comes from the variant value (`split`, `grid`, `banner`, …), or else from the field types:

- image + heading → split
- array of objects → cards
- rich text → paragraphs
- images only → gallery
- video file → player

> The demo seed draws its previews as wireframes and uploads them as 960×600 PNG image assets, titled "Section preview: …". They are ordinary assets, like the ones you upload yourself.

## 3. Variants

Variants are layout options for the same content: a hero can be centred, split or full-bleed. Add a `string` field named `variant` with `options.list` to the member. List items may carry an `image` and a `description`, which the Studio shows in a visual picker:

```ts
defineArrayMember({
  type: 'object',
  name: 'hero',
  fields: [
    defineField({
      name: 'variant',
      type: 'string',
      title: 'Variant',
      initialValue: 'centered',
      options: {
        layout: 'radio',
        list: [
          {
            value: 'centered',
            title: 'Centered',
            description: 'Headline centred, no image needed.',
          },
          {
            value: 'split',
            title: 'Split',
            image: '/images/<projectId>/production/<sha1>-960x600.png',
            description: 'Text left, image right.',
          },
          {
            value: 'background',
            title: 'Background image',
            description: 'Full-bleed photo with the headline over it.',
          },
        ],
      },
    }),
    defineField({ name: 'heading', type: 'string', validation: { required: true } }),
    /* … */
  ],
})
```

Because it is a normal field, it behaves like any string with a list:

- **Validation.** An unknown value is a `not_in_list` error whose hint lists the allowed values. Add `validation: { required: true }` to require one.
- **A default.** `initialValue` fills new sections. Items without a value stay without one, so render a fallback (`s.variant ?? 'centered'`).
- **Types.** `separe typegen` emits `variant?: "centered" | "split" | "background"`.
- **Agents.** The MCP schema digest and `llms.txt` list the values with their descriptions, so agents know what each one means.
- **Schema safety.** Adding a value is safe (`list_options_added`). Removing one that documents still use is a breaking change (`list_options_removed`). The deploy stops with an impact report unless you pass `--force`.

The Studio treats a member's `variant` field with a list as its layout switcher. It shows variant chips in the picker, large thumbnails in the second picker step, and thumbnails at the top of an open section card.

Nothing is added to the schema for you. A member without a `variant` field simply has no variants.

## 4. Presets

Presets are pre-filled starting points offered in the picker. They are handy for "Product launch hero" or "Three benefits" sections:

```ts
defineArrayMember({
  type: 'object',
  name: 'features',
  presets: [
    {
      title: 'Three benefits',
      description: 'A grid with three short cards.',
      value: {
        variant: 'grid',
        heading: { en: 'Why choose us' },
        items: [
          { _type: 'feature', title: { en: 'Fast' } },
          { _type: 'feature', title: { en: 'Simple' } },
          { _type: 'feature', title: { en: 'Reliable' } },
        ],
      },
    },
  ],
  fields: [/* … */],
})
```

- `value` holds the fields to pre-fill, in their stored shape. Localized fields are `{ en: … }`.
- `value` must not set `_type` or `_key`. The Studio adds them, and gives every nested array item a fresh `_key`.
- A preset can also choose a `variant`.
- Validation rejects unknown fields and unknown variant values with exact paths, such as `types[3].fields[2].of[0].presets[1].value.nope`.

## 5. Working in the Studio

### The section picker

Click **Add section**. **Insert above…** and **Insert below…** on an existing section open the same picker at that position.

You get the picker when any member has a preview, a variant field or a preset, or when the array has more than six members. Otherwise you get the compact dropdown. The picker has:

- A grid of 16:10 cards, each with a thumbnail, title, description and variant count.
- **Category tabs** with counts, and a **search** that matches titles, descriptions, categories, variants and presets.
- **Variant chips** on each card insert that variant in one click.
- Choosing a card that has variants or presets opens a **second step** with large variant thumbnails and a **Presets** group.

Keys in the picker:

- **Type**: search.
- **↑ ↓ ← →**: move through the grid. While the search box has text, ← → move the text cursor.
- **Home / End**: the first or last card.
- **↵**: insert the section, or open its variants and presets.
- **Esc**, or **⌫** in an empty search: back from the variants step.
- **Esc**: close.

### Section cards

- **Reorder**: the drag handle. With the keyboard: space, arrows, space.
- **Move up, down, to top or to bottom**, **Insert above…** and **Insert below…**: the ⋯ menu.
- **Duplicate**: the ⋯ menu, or ⌘D / Ctrl+D. The copy gets a new `_key`, and so do its nested items.
- **Copy**: the ⋯ menu, or ⌘C / Ctrl+C. It copies the section as JSON.
- **Paste below**: the ⋯ menu, or ⌘V / Ctrl+V.
- **Paste** next to *Add section*: pastes at the end.
- **Hide or show**: the eye icon, or the ⋯ menu.
- **Schedule**: the calendar icon.
- **Switch variant**: the thumbnails at the top of the open card. The header shows the current one.

The shortcuts work while the card's header has the focus.

Copied sections are plain JSON. You can paste them into another document, another dataset or another browser tab, or edit them in a text editor first.

Paste accepts a single item or an array. Items whose `_type` the target array does not accept are skipped, and a message tells you which ones.

## 6. Visibility: hide and schedule sections

In the Studio:

1. Click the **eye icon** on a section to hide or show it. A hidden card is dimmed, with a dashed border and a **Hidden** badge.
2. Click the **calendar icon** to schedule it. The popover has *Visible from* and *Visible until* in your local time zone, quick ranges (1 day, 1 week, 30 days from tomorrow) and *Clear schedule*.

Then make sure your site's query uses [`separe::visible()`](#7-querying-with-separevisible).

Three system keys on an array item control visibility:

| Key | Type | Meaning |
|---|---|---|
| `_hidden` | `true` | Temporarily disabled: the item stays in the document but is not shown on the site. |
| `_visibleFrom` | ISO datetime | Not shown before this time. |
| `_visibleUntil` | ISO datetime | Not shown from this time on. |

A badge on the card shows the state:

| Badge | Meaning |
|---|---|
| **Hidden** | `_hidden` is set |
| **Scheduled · Dec 1** | the window has not started yet |
| **Live until Jan 1** | inside the window |
| **Expired** | the window has ended |

### Validation of hidden items

Validation is softened for hidden items. Rules still run inside a hidden section, but its errors become **warnings**. They carry `"downgraded": true`, and "(in a hidden item…)" is appended to the message. An unfinished draft section therefore never blocks publishing. Show it again and the errors block publishing as usual.

The visibility keys themselves are always checked. An invalid date is `invalid_date`, and an *until* that is not after *from* is `visibility_window`.

Scheduled sections are validated normally, because they will go live on their own.

### Which arrays get the controls

The eye and calendar appear on page-builder arrays: those where a member has a `preview` or `presets`. In the Studio, a `variant` field with a list counts too.

Hiding only works if the site's query filters hidden items. So the Studio does not offer it on arrays the frontend probably renders in full, such as navigation.

- Override this per field with `options: { visibility: true }` or `false`.
- Items that are already hidden always show their badge and a *Show on site* menu entry.

### Normalization on write

The server normalises these keys on write:

- `"true"` becomes `true`.
- `false`, `null` and `""` remove the key.
- Datetimes become UTC `Z` strings.

## 7. Querying with `separe::visible()`

Visibility is evaluated **at query time**. Wrap the array in `separe::visible()`:

```groq
*[_type == "page" && slug.current == $slug][0]{
  "title": separe::locale(title, $lang),
  "sections": separe::visible(sections)[]{
    _type, _key, variant,
    "heading": separe::locale(heading, $lang),
    image
  }
}
```

`separe::visible(array, at?)` returns the items that are not `_hidden` and are inside their `_visibleFrom`/`_visibleUntil` window at `now()`.

- Pass an ISO datetime as `at` to see the page as of another time:

  ```groq
  separe::visible(sections, $previewAt)
  ```

- Primitive items are always kept. A non-array argument returns `null`.
- It composes like any array:

  ```groq
  count(separe::visible(sections))
  separe::visible(sections)[_type == "hero"][0]
  ```

Without the function you get every item, hidden ones included. Use the raw array when you build tooling, and `separe::visible()` when you render the site.

`<Sections>` from `separe/react` applies the same rule when it renders, as a second line of defence ([below](#a-component-per-type-the-sections-component)).

## 8. Rendering sections and variants in Next.js

The [Next example](../../examples/next-site) renders all demo sections with one component per type, in `components/sections/`. Its queries live in `lib/queries.ts`. This is the page query, shortened. The route resolver passes `$id`, `$lang` and `$site`:

```ts
const SECTIONS = `separe::visible(sections)[]{
    _type, _key, variant,
    "heading": separe::locale(heading, $lang),
    "subheading": separe::locale(subheading, $lang),
    image,
    "items": items[]{
      _key, icon,
      "title": separe::locale(title, $lang),
      "text": separe::locale(text, $lang)
    }
  }`

export const PAGE = defineQuery(`*[_id == $id && _type == "page"][0]{
  _id, "title": separe::locale(title, $lang),
  "sections": ${SECTIONS}
}`)
```

`components/Sections.tsx` switches on `_type`, and each component on its `variant` (simplified):

```tsx
function Hero({ s }: { s: Section }) {
  switch (s.variant ?? 'centered') {
    case 'background': return <section className="hero hero-background">…</section>
    case 'split':      return <section className="hero-split">…</section>
    default:           return <section className="hero-centered">…</section>
  }
}

export function Sections({ sections }: { sections?: Section[] | null }) {
  return <>{sections?.map((s) => {
    switch (s._type) {
      case 'hero': return <Hero key={s._key} s={s} />
      case 'features': return <Features key={s._key} s={s} />          // grid | list
      case 'callToAction': return <CallToAction key={s._key} s={s} />  // banner | card
      default: return null                                             // unknown types are skipped
    }
  })}</>
}
```

Render a sensible default for an unknown or missing variant (`s.variant ?? 'centered'`), because an older client might meet a variant you added later.

### A component per type: the Sections component

`separe/react` has the switch above as a component. It renders each item with the component of its `_type`, keyed by `_key`, and skips hidden and scheduled-out items:

```tsx
import { blockComponents, Sections } from 'separe/react'
import { components as blocksKit } from 'separe-plugin-blocks-kit/next' // a plugin's sections

const components = blockComponents(blocksKit, {
  hero: Hero,
  features: Features,
  callToAction: CallToAction,
})

export function PageSections({ sections }: { sections?: Section[] | null }) {
  return <Sections value={sections} components={components} fallback={() => null} />
}
```

Each component gets `{ value }`, the item as queried. See the [SDK reference](../reference/sdk/media-and-rich-text.md#blocks-and-sections-in-react).

### Scheduled sections and caching (ISR)

Regenerate pages with scheduled sections on a timer, as the example does in `app/[site]/[lang]/[[...path]]/page.tsx`:

```tsx
export const revalidate = 300   // seconds; how late a scheduled section may appear or disappear
```

When a schedule window opens or closes, **no webhook fires**. Nothing in the document changed, only the clock moved. A page cached until a tag is revalidated would keep showing the old set of sections.

Choose the interval to match how precise schedules need to be. Hiding, showing or editing a section is a normal document change, so it still triggers the webhook and on-demand revalidation immediately.

## 9. Writing sections from agents and the API

Sections are ordinary array items, so every write path works: REST actions and mutations, MCP tools and `dryRun`. Send these actions as `{ "actions": [ … ] }` to the actions route:

```http
POST /p/:projectId/v1/data/actions/:dataset
```

In the examples, `home` is the demo's home page and `a1b2` stands for the section's `_key`.

**Hide a section.** Keyed paths survive reordering:

```json
{
  "actionType": "sanity.action.document.edit",
  "publishedId": "home",
  "patch": { "set": { "sections[_key==\"a1b2\"]._hidden": true } }
}
```

**Schedule one:**

```json
{
  "actionType": "sanity.action.document.edit",
  "publishedId": "home",
  "patch": {
    "set": {
      "sections[_key==\"a1b2\"]._visibleFrom": "2026-12-01T00:00:00Z",
      "sections[_key==\"a1b2\"]._visibleUntil": "2027-01-01T00:00:00Z"
    }
  }
}
```

**Add a section with a variant.** The server adds the `_key`:

```json
{
  "actionType": "sanity.action.document.edit",
  "publishedId": "home",
  "patch": {
    "insert": {
      "after": "sections[-1]",
      "items": [
        { "_type": "hero", "variant": "split", "heading": { "en": "Hello" } }
      ]
    }
  }
}
```

Each edit writes the draft. Publish it to change the website ([Drafts and publishing](drafts-and-publishing.md)).

Agents learn all of this from the project's `llms.txt` and from the MCP instructions. The `llms.txt` section is **Page builder**, and reading it needs a token.

## 10. Sections from plugins

A plugin can ship section types: its `schemaTypes`, with a thumbnail, a category, variants and presets, a preview for the section card, and React components for the website. The example plugin [`blocks-kit`](../../examples/plugins/blocks-kit/README.md) has a *Pricing table* section.

1. Turn the plugin on in **Settings › Modules & plugins**.
2. Add its section to your page builder. On the plugin's page, under **Blocks and sections**, use **Add to field…**. Agents call `add_field_member`. In code, add the member to the field's `of`:

   ```ts
   defineArrayMember({ type: 'kitPricingTable' })
   ```

3. **Add section** now offers it, with the plugin's thumbnail, category, variants and presets. The member inherits them from the type, and you can still override them on the member.
4. Its card in the editor shows the plugin's preview ([array item previews](../reference/plugin-api/studio.md#array-item-previews)). Hide, schedule, duplicate and copy work as for every section.
5. On the website, render it with the plugin's components and [`<Sections>`](#a-component-per-type-the-sections-component).

To write such a plugin, read [Custom blocks and sections](../extending/custom-blocks-and-sections.md).

## Reference

### Member keys

- **`preview.image`** (string): a URL, a `/images/...` path or an image asset id.
- **`preview.description`** (string): the picker description. Defaults to the member's `description`.
- **`preview.category`** (string): the picker tab.
- **`presets[]`**: object members only. `value` has no `_type` or `_key`.

  ```ts
  { title, value, description?, image? }
  ```

The same `preview` keys and `presets` may sit on a named object type. A member that lists the type inherits them, and its own keys win.

A variant is a field of the member:

```ts
{ name: 'variant', type: 'string', options: { list: [{ value, title?, image?, description? }] } }
```

### Array field option

| Option | Default | Notes |
|---|---|---|
| `options.visibility` | auto | `true` or `false` forces the eye and schedule controls on or off |

### Validation codes

| Code | Level | When |
|---|---|---|
| `not_in_list` | error | `variant` is not one of the listed values |
| `invalid_date` | error | `_visibleFrom` / `_visibleUntil` is not an ISO datetime |
| `visibility_window` | error | `_visibleUntil` is not later than `_visibleFrom` |
| `type_mismatch` | error | `_hidden` is not a boolean |
| *any* | warning (`downgraded: true`) | an error inside a hidden item |

### Schema changes

- **Add or edit a preview or preset**: safe (`presentation_changed`).
- **Add a variant value**: safe (`list_options_added`).
- **Remove a variant value**: breaking (`list_options_removed`). It needs `--force` when documents use it.

## See also

- [Content modeling](content-modeling/rich-text.md#page-builder-sections)
- [Schema reference](../reference/schema.md)
- [GROQ-lite reference](../reference/groq-lite.md)
- [Next.js example](../../examples/next-site)
- [Custom blocks and sections](../extending/custom-blocks-and-sections.md): sections and blocks from plugins
