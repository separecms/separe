---
updated: 2026-12-08
---

# Content modeling

The **schema** (content model) lists the document types of a project and their fields. Read this guide when you design or change a schema: choosing types, using each field type, adding validation, evolving the model safely and deploying it.

Separe works like Sanity. You write the schema in TypeScript with `defineType` and `defineField`, keep it in your site's repository and deploy it from there. Every option of every field type is in the [schema reference](../reference/schema.md) instead.

**On this page**

- [Pages](#pages)
- [Where the schema lives](#where-the-schema-lives)
- [Design principles](#design-principles)
- [Document types and object types](#document-types-and-object-types)
- [Sites](#sites)
- [Taxonomies](#taxonomies)
- [Page trees](#page-trees)
- [Website forms](#website-forms)
- [The Studio's Structure](#the-studios-structure)
- [Writing for agents](#writing-for-agents)
- [Recipes by kind of website](#recipes-by-kind-of-website)

## Pages

- [Content modeling: fields by example](content-modeling/fields.md): field types by example, validation, slugs, singletons, choices, references, authors and bylines, arrays, images and files, the featured image, links and embeds, reusing fields, conditional fields, the editor layout, previews, publishing dates, localized fields and a complete example.
- [Content modeling: rich text and page builders](content-modeling/rich-text.md): Portable Text with mentions, custom blocks and article blocks, Notion-style pages and page builder sections.
- [Content modeling: deploying and evolving a schema](content-modeling/deploying.md): locked types, evolving a schema, the config file, `diff` and `deploy`, CI, and the schema owner (code or live).
- [Build types in the Studio](content-modeling/studio.md): the **Add document type** wizard and the type builder: fields, settings, the preview and the code, nesting, rules and saving to a live schema.

## Where the schema lives

The schema is code in your site's repository.

1. Put the types in `separe.config.ts`, or in files it imports:

   ```ts
   // separe.config.ts
   import { defineConfig, defineField, defineType } from 'separe/schema'

   const author = defineType({
     name: 'author',
     type: 'document',
     title: 'Author',
     fields: [
       defineField({ name: 'name', type: 'string', validation: { required: true } }),
       defineField({ name: 'avatar', type: 'image', options: { hotspot: true } }),
     ],
   })

   export default defineConfig({
     projectId: 'a1b2c3d4',
     api: { url: 'https://cms.example.com', tokenEnv: 'SEPARE_SCHEMA_TOKEN' }, // a schema:write token
     schema: [author],
   })
   ```

2. Preview and deploy it:

   ```bash
   npx separe schema diff     # the changes and how many documents they would break; nothing is saved
   npx separe schema deploy   # apply them
   ```

The server keeps the deployed schema and checks every write against it. The Studio's **Schema** screen shows what is deployed (types, fields, rules and the code), but you change the schema in code.

[Deploying the schema](content-modeling/deploying.md#deploying-the-schema) covers the config file, the deploy rules, the Structure, CI and pulling an existing schema into code.

Each snippet in this guide goes into the `schema` list (a type) or into a type's `fields` (a field).

## Design principles

A good schema describes what your content **is**, not how one page lays it out.

1. **Model things, not pages.** A `person`, an `event`, a `product`. Pages reference them. The same author then appears on posts, on the team page and in an API for an app.
2. **Reuse shapes with object types.** SEO fields, a call to action or an address are defined once as object types and used in many documents.
3. **Use references for shared entities, objects for owned data.** An author is referenced by many posts. A post's SEO block belongs to that post only.
4. **Validate what matters for publishing.** Required fields, lengths and formats keep the site from breaking. Use `level: 'warning'` for editorial advice.
5. **Write descriptions.** They help editors and they are part of what agents read.

## Document types and object types

```ts
import { defineField, defineType } from 'separe/schema'

export const seo = defineType({
  name: 'seo',
  type: 'object',
  title: 'SEO',
  fields: [
    defineField({ name: 'metaTitle', type: 'string', validation: { max: 60, level: 'warning' } }),
    defineField({ name: 'metaDescription', type: 'text', validation: { max: 160, level: 'warning' } }),
  ],
})

export const post = defineType({
  name: 'post',
  type: 'document',
  title: 'Blog post',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'seo', type: 'seo' }),
  ],
})
```

- A **document type** gets its own entry in the Studio and its own documents (`_type: "post"`).
- An **object type** is only a shape. Use its name as a field type (`type: 'seo'`). The value is stored inline with `_type: "seo"`.

## Sites

One project can feed several websites.

- Mark a type `siteScoped: true` to give its documents a `_sites` list.
- Use `singleton: 'perSite'` for per-site settings, with ids such as `siteSettings--main` and `siteSettings--blog`.

See [Multisite](multisite.md).

## Taxonomies

Categories, tags and code lists (countries, statuses) are document types with the `taxonomy` option. Their documents are terms with a built-in title, slug, code, description, parent and order. Pick them with a reference:

```ts
export const topic = defineType({
  name: 'topic',
  type: 'document',
  title: 'Topic',
  taxonomy: { hierarchical: true, maxDepth: 3 },
})

defineField({ name: 'topics', type: 'array',
  of: [defineArrayMember({ type: 'reference', to: [{ type: 'topic' }] })] })
```

See [Taxonomies](taxonomies.md) for the term tree, imports and queries.

## Page trees

Nested pages, such as a knowledge base, docs or a handbook, are a document type with the `tree` option:

```ts
export const kbPage = defineType({
  name: 'kbPage', type: 'document', title: 'Handbook',
  tree: { maxDepth: 4 }, // orderable: false sorts siblings by title instead
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
  ],
})
```

- Each page gets a built-in `parent` (a page of the same type) and a hidden `order`.
- The desk shows the type as a tree you can drag. The editor shows breadcrumbs and child pages.
- Cycles and `maxDepth` are validated.
- A page moves with its child pages. A page with child pages cannot be deleted until they move.

See [Knowledge base](knowledge-base.md) for private datasets, the Studio, GROQ, the assistant and the MCP tools.

## Website forms

A form on the website is a private document type that accepts submissions. Define one per form with `defineForm` from `separe/forms`, next to your other types, and deploy it with them:

```ts
import { defineForm } from 'separe/forms'

export const contact = defineForm({
  name: 'contact', // the type name and the endpoint: …/forms/<dataset>/contact
  title: 'Contact requests',
  fields: [
    { name: 'name', type: 'string', required: true, max: 200 },
    { name: 'email', type: 'email', required: true },
    { name: 'message', type: 'text', required: true, max: 5000 },
  ],
})
```

- Submissions are never readable by anonymous visitors.
- The website submits with a write-only token.
- The team works through them in **Submissions**.
- Notifications, allowed origins and retention are form settings, not schema.

See [Forms](forms.md).

## The Studio's Structure

The navigation of the Studio's **Content** area is code too. Add `structure: defineStructure((S) => …)` to `separe.config.ts`, and it deploys with the schema ([The Structure deploys with it](content-modeling/deploying.md#the-structure-deploys-with-it)). Folders, filtered lists, singletons and per-site lists are in [Structure](structure.md).

## Writing for agents

The MCP server embeds a digest of the schema in its instructions, including your type and field descriptions, next to the project's [instructions](ai-instructions.md):

```text
- post "Blog post": A news or blog article. Friendly, concise tone; 400-1200 words. | title:string[L]* ≤120 · slug:slug* ←title · ...
```

To get better agent output:

- Put style and length guidance in the type `description` ("Friendly, concise tone; 400–1200 words").
- Explain non-obvious fields in their `description` ("Shown on social cards; 1200×630").
- Add house rules as a project [instruction](ai-instructions.md#add-an-instruction) ("Always write alt text. British spelling.").
- Mark hard requirements with validation. Agents receive exact paths and fix them.

## Recipes by kind of website

Worked models with queries and automations:

- [Real estate websites](real-estate.md): listings, developments and units with rollups, agents, offices and districts.
- [Commerce content](commerce-content.md): product content next to the shop, markets, filter landing pages, GPSR fields.
- [Careers and job postings](careers.md): `JobPosting`, the application form, an ATS import.
- [Content review dates](content-review.md): owners, review dates and reminders.
