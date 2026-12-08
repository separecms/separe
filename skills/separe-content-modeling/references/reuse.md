# Reuse

Define a shape once and use it in many places, without turning the model into an abstraction nobody can edit.

Guide: [Content modeling: reusing fields](../../../docs/guides/content-modeling/fields.md#reusing-fields).

## The reuse spectrum

| Level | Mechanism | Stored as | Use for |
|---|---|---|---|
| Shared **entity** | a document type, referenced | one document, many references | authors, products, testimonials, locations |
| Shared **term** | a taxonomy, referenced | one term document | categories, tags, countries |
| Shared **shape** (nested) | a named object type used as a field type | `{ _type: 'seo', … }` inside each document | SEO, address, call to action, link with label |
| Shared **fields** (flat) | `include: ['<object type>']` on each type (or, in code only, an array of `defineField` calls spread into the types) | top-level fields on each type | SEO fields, a page header, publishing dates |
| Shared **fragment** | a document type for reusable content blocks, referenced from page builders | one document, referenced | a newsletter sign-up block, a legal notice |

## Named object type (nested)

```ts
export const seo = defineType({ name: 'seo', type: 'object', title: 'SEO', fields: [
  defineField({ name: 'metaTitle', type: 'string', validation: { max: 60, level: 'warning' } }),
  defineField({ name: 'metaDescription', type: 'text', validation: { max: 160, level: 'warning' } }),
  defineField({ name: 'ogImage', type: 'image' }),
] })

defineField({ name: 'seo', type: 'seo', group: 'seo' })
```

Changing `seo` changes it in every type at once. Queries read `seo.metaTitle`.

> The built-in SEO plugin (on by default) brings its own `seo` field type. Check what the project already has (`npx separe schema pull --out current.ts`) before defining another one; a project type with the same name wins.

## Included object type (flat)

When the fields should sit directly on each type (no nesting), include the object type:

```ts
export const seoFields = defineType({ name: 'seoFields', type: 'object', fields: [
  defineField({ name: 'metaTitle', type: 'string' }),
  defineField({ name: 'metaDescription', type: 'text' }),
] })

defineType({ name: 'post', type: 'document',
  groups: [{ name: 'seo', title: 'SEO' }],
  include: [{ type: 'seoFields', group: 'seo' }],   // or include: ['seoFields']
  fields: [defineField({ name: 'title', type: 'string', validation: { required: true } })],
})
```

A `post` holds `title`, `metaTitle` and `metaDescription`; queries read `metaTitle`. The schema keeps one definition: a change to `seoFields` reaches every type that includes it, and people see the include in the Studio's builder. A field name may come from one place only (the type or one group). Rules: [Schema: include](../../../docs/reference/schema/types.md#include).

## Shared fields array (flat, code only)

To share fields without a type of their own, spread an array in code:

```ts
// schema/shared.ts
export const publishingFields = [
  defineField({ name: 'publishedAt', type: 'datetime', group: 'content' }),
  defineField({ name: 'featured', type: 'boolean', initialValue: false }),
]

// schema/post.ts
defineType({ name: 'post', type: 'document', fields: [
  defineField({ name: 'title', type: 'string', validation: { required: true } }),
  ...publishingFields,
] })
```

The deployed schema contains plain fields on each type; nothing references the shared array at run time. This is also how to keep ACF "seamless clone" fields inline after an import.

## Content fragments

A block that editors maintain once and place on many pages is a document, referenced from the page builder:

```ts
defineType({ name: 'ctaBlock', type: 'document', title: 'Reusable call to action', fields: [
  defineField({ name: 'heading', type: 'string', validation: { required: true } }),
  defineField({ name: 'link', type: 'link' }),
] })

// a page-builder member that points at it
defineArrayMember({ type: 'object', name: 'sharedCta', title: 'Shared call to action', fields: [
  defineField({ name: 'block', type: 'reference', to: [{ type: 'ctaBlock' }], validation: { required: true } }),
] })
```

## Anti-pattern: over-abstraction

| Symptom | Problem | Fix |
|---|---|---|
| A generic `contentBlock` with `kind`, `field1`, `field2` | Editors and agents cannot tell what a field means; validation cannot be specific | one named object per real kind of block |
| A `fields` array of `{ key, value }` pairs | Untyped data, no validation, no typegen | real fields |
| `json` fields for structured content | Not validated, not editable | object types; keep `json` for data rendered as-is (imported config, embed settings) |
| One `page` type with conditional fields for every page kind | A form nobody understands | separate types (`landingPage`, `legalPage`) or a page builder |
| A reference for something used exactly once | An extra document to manage | an embedded object |

Reuse is right when the shared thing has **one meaning** everywhere. If two places need "almost the same" fields with different rules, define two shapes.
