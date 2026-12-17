# Documents, objects and singletons

Separe has the same building blocks as Sanity: **document types** (stored as top-level documents) and **object types** (shapes stored inside a document). Choosing correctly decides what can be referenced, published, translated and queried on its own.

Guides: [Content modeling: document types and object types](../../../docs/guides/content-modeling.md#document-types-and-object-types), [Singletons](../../../docs/guides/content-modeling/fields.md#singletons). Keys: [Schema reference: type definition](../../../docs/reference/schema/types.md#type-definition).

## Decision table

| The content … | Model it as | Example |
|---|---|---|
| Has its own lifecycle (draft, publish, history) | document type | `post`, `event`, `product` |
| Is referenced from several places | document type | `person`, `category`, `location` |
| Has its own URL | document type (with a `slug`) | `page`, `post` |
| Exists exactly once | singleton document (`singleton: true`) | `siteSettings`, `homePage`, `footer` |
| Exists once per website | per-site singleton (`singleton: 'perSite'`) | `siteSettings--main`, `siteSettings--blog` |
| Is a managed list of terms | document type with `taxonomy` | `topic`, `country` ([taxonomies](taxonomies.md)) |
| Belongs to one document and is reused as a shape | named object type | `seo`, `address`, `callToAction` |
| Belongs to one document and appears in one place only | inline object (`type: 'object'` with `fields`) | a `faqItem` row |
| Is a repeating row | array of one named inline object | FAQ, price list, opening hours |
| Is a choice of section kinds | array of several named objects | page builder ([page-builder](page-builder.md)) |
| Is submitted by website visitors | `defineForm` (a private type) | `contact`, `newsletter` |

## Document types

```ts
export const event = defineType({
  name: 'event',
  type: 'document',
  title: 'Event',
  icon: 'calendar',
  description: 'A talk, workshop or meetup. One document per occurrence.',
  preview: { select: { title: 'title', subtitle: 'startsAt', media: 'cover' } },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true, max: 90 } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'startsAt', type: 'datetime', validation: { required: true } }),
    defineField({ name: 'venue', type: 'reference', to: [{ type: 'location' }] }),
  ],
})
```

- `icon` is a lucide icon name as a string (`'calendar'`), not a React component.
- `preview.select` values are GROQ-lite expressions (`author->name`, `separe::locale(title, 'en')`); there is no `prepare` function.
- Leave `_id` to the server for ordinary documents (a create without `_id` gets a UUID). Choose ids yourself only for singletons (fixed by the type) and for migrations, where deterministic ids make reruns converge (client skill `separe-migration`).

## Object types

A **named object type** is a reusable shape. Use its name as a field type; the value is stored inline with `_type` set to the object's name:

```ts
export const address = defineType({ name: 'address', type: 'object', fields: [
  defineField({ name: 'street', type: 'string' }),
  defineField({ name: 'city', type: 'string' }),
  defineField({ name: 'country', type: 'reference', to: [{ type: 'country' }] }),
] })

defineField({ name: 'billingAddress', type: 'address' })
```

An **inline object** is defined in place. Inside an array give it a `name`: it becomes the item's `_type`.

- Objects cannot be referenced, published or translated on their own; they travel with their document.
- Keep nesting shallow. Two levels (a section with rows) are easy to edit; four are not. Deep nesting usually means a document type is missing.

## Singletons

For content that exists once:

```ts
export const siteSettings = defineType({
  name: 'siteSettings',
  type: 'document',
  singleton: true,
  title: 'Site settings',
  icon: 'settings',
  description: 'Global settings: site name, navigation, footer and social links.',
  preview: { select: { title: "'Site settings'" } },
  fields: [
    defineField({ name: 'siteName', type: 'string', validation: { required: true, max: 60 } }),
    defineField({ name: 'navigation', type: 'array', of: [defineArrayMember({ type: 'object', name: 'navItem', fields: [
      defineField({ name: 'label', type: 'string', validation: { required: true } }),
      defineField({ name: 'link', type: 'link' }),
    ] })] }),
  ],
})
```

- The id **is** the type name (`siteSettings`, draft `drafts.siteSettings`). Another id fails with `singleton_id`; a second create with `document_exists`. You do not set this up in the Structure: the Studio opens singletons directly, and the default Structure lists them first.
- Per-site singletons (`singleton: 'perSite'`) have ids `<type>--<siteId>` and follow the Studio's site switcher ([Multisite: per-site singletons](../../../docs/guides/multisite.md#3-per-site-singletons)).
- Singletons cannot use document-level i18n: translate them with `localized: true` fields.
- Query with `*[_id == "siteSettings"][0]`.

| Instead of | Use |
|---|---|
| A `settings` type with a "there should only be one" description | `singleton: true` |
| `homePage` as a `page` with slug `home` that editors could delete | a singleton `homePage`, or a `page` plus a `reference` to it from `siteSettings` |
| Several small singletons for header, footer, social links | one `siteSettings` with groups (tabs), unless different people own them |
| A singleton per language (`homePage-en`) | one singleton with localized fields |

## Settings and navigation

- Navigation is data: an array of `navItem` objects with a `label` and a `link` (the `link` type covers internal pages, external URLs, email, phone and anchors, and follows page renames).
- Global defaults (site name, default SEO image, contact details) live in the settings singleton; per-document overrides live on the document.
- Behaviour switches that are really code (feature flags, API keys) do not belong in content.

## Private and form types

- `visibility: 'private'` keeps a type away from anonymous readers (internal records). It does not make sense for anything the website renders: private types never get SEO, a sitemap entry or share images, and the deploy refuses `options.seo` (and `options.og` other than `false`) on them.
- `perDocumentVisibility: true` lets single documents differ from their type: a private post among public ones, or a shared page in a private knowledge base. `visibility` becomes the default; editors switch a document in the Studio (**Make private…** / **Make public…**). A private document gets 404 on the website and leaves sitemaps, `llms.txt` and feeds; a public document of a private type gets a URL, SEO and a share image. Not for form types ([Private documents](../../../docs/guides/access-control/private-content.md#private-documents)).
- `visibility: 'private'` on a field, a group (tab) or a fieldset keeps those fields of a public type away from the website: a project whose case study is public and whose budget, client contact and notes are not. Readers need `content:private-fields` (editing roles have it, viewers and website tokens do not); writers without it leave the fields out and their values are kept. Top-level fields of document types only, never a slug. Prefer one private tab (`{ name: 'internal', visibility: 'private' }`) over marking fields one by one ([Private fields](../../../docs/guides/access-control/private-content.md#private-fields)).
- A field can show on several tabs: `group: ['content', 'seo']`, one value on each ([A field on several tabs](../../../docs/guides/content-modeling/fields.md#a-field-on-several-tabs)).
- Website forms are `defineForm(...)` types: private, with submissions read in Submissions. One website form is one form type ([Forms](../../../docs/guides/forms.md)); the client skill `separe-best-practices` (its `forms` reference) wires them up.
