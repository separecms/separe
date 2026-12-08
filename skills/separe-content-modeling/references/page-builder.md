# Page builder

A page builder is an `array` whose members are named object types: editors stack sections (hero, features, call to action) in any order, pick a layout variant, and hide or schedule sections. It is Sanity's array-of-objects pattern, with a section picker, variants, presets and visibility added by the Studio.

Guide: [Page builder](../../../docs/guides/page-builder.md). Rendering it in a site: the client skill `separe-best-practices` (its `nextjs` or framework reference).

## When to use one

| Situation | Model |
|---|---|
| Marketing and landing pages that editors assemble | page builder (`sections` array) |
| Articles, posts, docs: one flow of text | Portable Text (`array` of `block`, plus image and custom object members) |
| A fixed template (product page, event page) | plain fields; the template is code |
| A mix: a fixed header plus free content below | fields for the fixed part, a page builder for the rest |

Do not build every page from sections "for flexibility": structured types query better, validate better and survive redesigns.

## Sections are content, not layout

Each member describes one kind of content. Name it by meaning (`hero`, `features`, `testimonials`, `pricing`, `faq`), not by layout (`twoColumns`, `grayBox`).

```ts
defineField({
  name: 'sections',
  type: 'array',
  of: [
    defineArrayMember({ type: 'object', name: 'hero', title: 'Hero',
      preview: { description: 'The opening banner: a headline, a short pitch and a call to action.', category: 'Hero' },
      fields: [
        defineField({ name: 'variant', type: 'string', initialValue: 'centered', options: { layout: 'radio', list: [
          { value: 'centered', title: 'Centered', description: 'Headline centred, no image needed.' },
          { value: 'split', title: 'Split', description: 'Text left, image right.' },
        ] } }),
        defineField({ name: 'heading', type: 'string', validation: { required: true } }),
        defineField({ name: 'image', type: 'image', options: { hotspot: true },
          fields: [defineField({ name: 'alt', type: 'string' })] }),
        defineField({ name: 'cta', type: 'callToAction' }),
      ] }),
    defineArrayMember({ type: 'object', name: 'features', title: 'Features', fields: [
      defineField({ name: 'heading', type: 'string' }),
      defineField({ name: 'items', type: 'array', validation: { max: 6 }, of: [defineArrayMember({ type: 'object', name: 'feature',
        fields: [defineField({ name: 'title', type: 'string', validation: { required: true } }), defineField({ name: 'text', type: 'text' })] })] }),
    ] }),
    defineArrayMember({ type: 'callToAction' }), // a named object type defined elsewhere
  ],
})
```

- The member `name` becomes each item's `_type`; every item gets a `_key`. Frontends switch on `_type` and use `_key` as the render key.
- Members can be inline objects or named object types; both get pickers, variants and presets.
- Keep members shallow: section → rows is fine; section → rows → columns → cards is a sign the section should be split.

## Variants

A variant is an ordinary `string` field named `variant` with `options.list` (items may carry `image` and `description` for the visual picker). Adding a value is safe (`list_options_added`); removing one that documents use is breaking (`list_options_removed`). Use variants for layout choices of the **same content**; different content is a different member.

| Instead of | Use |
|---|---|
| `heroCentered`, `heroSplit`, `heroImage` members with the same fields | one `hero` member with a `variant` |
| A `variant` that switches on fields only one layout uses | separate members, or a `hidden` condition on those fields |

## Presets and previews

- `preview: { image, description, category }` on a member shows a thumbnail, a line of text and a tab in the section picker. Without an image the Studio draws a wireframe.
- `presets: [{ title, value, description? }]` offers pre-filled starting points. `value` uses the stored shape and never sets `_type` or `_key`.
- A reusable section is a named object type listed in several page builders (`defineArrayMember({ type: 'pricingTable' })`). Put its `preview.image`, `preview.description`, `preview.category` and `presets` on the type itself: every member that lists it inherits them, and a member can still override them. A plugin's sections work this way ([Custom blocks and sections](../../../docs/extending/custom-blocks-and-sections.md)).

## Hidden and scheduled sections

Array items accept `_hidden`, `_visibleFrom` and `_visibleUntil`. The site must query `separe::visible(sections)` to honour them; errors inside a hidden section become warnings, so an unfinished section never blocks publishing. The eye and calendar controls appear on arrays whose members have a `preview` or `presets`; force them with `options: { visibility: true | false }` on the array. Do not enable visibility on arrays the frontend renders in full (navigation) unless the query filters them.

## Shared sections

A section reused across pages (a sign-up block, a legal notice) is a document type referenced from a small member; see [reuse](reuse.md#content-fragments).

## Localization

Page-builder pages usually use **field-level** localization: localize the text fields inside members (`heading`, `text`), not the `sections` array, so all languages share one structure. If markets need different sections, use document-level i18n on the page type ([localization-models](localization-models.md)).
