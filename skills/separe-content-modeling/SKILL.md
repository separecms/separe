---
name: separe-content-modeling
description: Design or review a Separe content model the structured-content way - what content is rather than how a page looks, document types versus object types, references versus embedded objects, singletons and settings, page builders, taxonomies, field-level versus document-level localization, reuse, naming, validation rule objects and descriptions written for editors and agents. Use when the user plans a new schema, adds content types, asks whether something should be a reference or an object, models a blog, landing pages, products, real estate listings and developments, job postings, navigation, categories or translations, refactors a page-shaped schema, or reviews defineType and defineField code in separe.config.ts.
license: MIT
compatibility: For a website or plugin repository that depends on the separe npm package (Node 24 or newer). Needs no MCP connection; the separe CLI reaches the Separe server over HTTP with a token or a stored login.
metadata:
  audience: client
  separe-version: ">=0.90.0"
---

# Separe content modeling

> **Audience:** client skill, for a coding agent in a website or plugin repository; no MCP connection needed. **Targets:** `separe >=0.90.0`. Map of skills, packages and agent surfaces: [Ecosystem](../../docs/getting-started/ecosystem.md).

Principles and patterns for designing a Separe schema that stays useful when the website is redesigned, a second channel appears or a second language arrives. Separe models content like Sanity: document and object types written with `defineType`, `defineField` and `defineArrayMember` from `separe/schema`, kept in the site's `separe.config.ts` and deployed with `npx separe schema deploy`. Get the package with `npm install separe` (it carries the schema helpers and the CLI; see [Ecosystem: npm packages](../../docs/getting-started/ecosystem.md#npm-packages)).

This skill decides **what** to model. The mechanics (config file, `schema diff`, `schema deploy`, typegen, CI) are in the client skill `separe-best-practices` (its `schema` and `structure` references). The full option list is the [Schema reference](../../docs/reference/schema.md); the guide is [Content modeling](../../docs/guides/content-modeling.md).

## When to Apply

- Starting a project: turning a site's pages, templates and components into types.
- Adding a content type or a field to an existing model.
- Deciding between a reference and an embedded object, a document and an object, a singleton and a list.
- Modeling landing pages (page builder), navigation, settings, categories, tags or code lists.
- Adding a second language, or a second website, to a model built for one.
- Reviewing a schema that has drifted towards page layouts (`threeColumnRow`, `bigRedButton`).
- Migrating a model from WordPress, Sanity or Markdown (with the client skill `separe-migration`).
- Modeling a kind of website: real estate (listings, developments and units, districts), a shop's content next to the shop, careers, pages with review dates.

## Global Rules

1. **Model what content is, not how one page shows it.** Name types and fields by meaning (`event`, `callToAction`, `summary`), never by layout or style (`leftColumn`, `bigHeading`, `redButton`). Test: would the name survive a redesign?
2. **One kind of thing is one document type.** Things that have their own lifecycle, are reused or are linked from several places (people, products, events, categories) are documents, connected with `reference`. Data that belongs to one document only (an SEO block, an address, a section) is an object.
3. **Validation is rule objects, never functions.** Write `validation: { required: true, max: 120 }` or a list of rules, `{ expr, message }` for cross-field checks, `level: 'warning'` for advice. `defineField` throws on `(rule) => …`, and `initialValue` must be a plain value.
4. **Names follow the server's rules.** Type names match `^[a-z][a-zA-Z0-9]{0,63}$` (camelCase, no `_` or `-`, never starting with `separe`); field names match `^[a-zA-Z][a-zA-Z0-9_]{0,63}$` and never start with `_`. Use camelCase for both.
5. **Describe every type and every non-obvious field.** `description` is shown to editors and embedded in what agents read; put tone, length, image sizes and intent there.
6. **Choose the localization model per type before content exists.** Field-level (`localized: true`) for short or structural content, document-level (`i18n: 'document'`) for long text published per language. Keep dates, prices, references and images out of localization.
7. **Content that exists once is a singleton** (`singleton: true`, id equal to the type name). Singletons cannot use document-level i18n; taxonomies cannot be singletons.
8. **Several references are an array of references**, and each document is listed once (`validation: { unique: false }` allows repeats). When one of them is the main one (a post's primary category, a product's main brand), set `options: { primary: true }`: it adds a built-in reference field (`categories` → `primaryCategory`) that is always one of the items, used by the SEO plugin's breadcrumbs and `articleSection` and by `{category}` permalinks ([Primary item](../../docs/reference/schema/field-types.md#primary-item)).
9. **Every image gets an `alt` field**, declared on the image (`fields: [defineField({ name: 'alt', … })]`), required where the image carries meaning. A type whose documents have one image that stands for them (a post's cover, a page's hero) sets `featuredImage`: `true` adds a built-in `featuredImage` field (hotspot, alt), `'mainImage'` marks your own image field. The Studio shows it at the top of the editor and in lists, and the SEO plugin uses it as the share image ([Featured image](../../docs/guides/content-modeling/fields.md#featured-image)). With Share images on (the SEO plugin), `options: { og: { template, eyebrow, … } }` on the type configures its generated share card, which shows that image inside it ([Cards in code](../../docs/guides/share-images.md#cards-in-code)).
10. **Never change the model blind.** Run `npx separe schema diff` and read the impact before `npx separe schema deploy`; rename fields by moving their values, never by adding a new field and deleting the old one; use `--force` only after the user agreed to the listed failing documents.
11. **Prefer Separe's built-in shapes** over home-made ones: `slug`, `link`, `reference` to a taxonomy, `string` with `options.list`, `array` of `image` with `options.layout: 'grid'`, Portable Text (`array` of `block`).
12. **Custom blocks in rich text are object types in the field's `of`**, never HTML strings: a video is `{ type: 'youtube' }` with a `url` field, a code sample an object with a `code` field. Name a type once and list it wherever it may appear; arrange the editor's insert menu with `options.insertMenu` (groups, grid view). The website renders each block type with its own component ([Custom blocks](../../docs/guides/content-modeling/rich-text.md#custom-blocks)).
13. **Pick the kind of each document type first**, the same five the Studio's Add document type offers: a **collection** (none of the keys below), a **Notion-style page** (`editor: { mode: 'document', icon: true, cover: true }` with `tree: {}`), a **page tree** (`tree: {}`), **one per site** (`singleton: true`, or `'perSite'` for one per website) and a **website form** (`defineForm` from `separe/forms`). Then the options: `visibility: 'private'`, `localized: true` on text fields or `i18n: 'document'`, `options.dates` for publishing dates, `featuredImage`. Examples of each: [What each kind writes](../../docs/guides/content-modeling/studio.md#what-each-kind-writes)).
14. **Finished content can be locked.** `options: { locked: true }` on a document type (published policies, a past event's archive) makes its documents read-only for everyone (`409 document_type_locked`); a project admin unlocks it in the Studio. To fill a new locked type, deploy it without the lock, write, then deploy the lock ([Locked types](../../docs/guides/content-modeling/deploying.md#locked-types)).
15. **Long articles get the article layout:** `editor: { mode: 'article', lead, panels }`, a writing canvas with fields in a sidebar or below ([Article layout and panels](../../docs/reference/schema/types.md#article-layout-and-panels)).
16. **News and articles tell readers what changed.** `options: { corrections: true }` on an article type adds a built-in `corrections` field (dated `correction`, `update` or `clarification` notes); do not model it by hand. An agent adds a note with the action `separe.action.document.correction`; the SEO plugin puts corrections into the Article's JSON-LD ([Corrections](../../docs/reference/schema/types.md#corrections)).
17. **Content under embargo names its date.** `options: { embargo: 'embargoUntil' }` names a top-level `datetime` field (press releases, results, announcements): a document cannot be published before that time, by anyone (`409 embargoed`); schedule the publish at or after it ([Embargoes](../../docs/guides/drafts-and-publishing.md#embargoes)).

## Quick Reference

Principles

- [data-over-presentation](references/data-over-presentation.md) - meaning over layout, the redesign test, naming
- [documents-and-objects](references/documents-and-objects.md) - document vs object vs inline object, singletons, settings, ids
- [references-vs-embedding](references/references-vs-embedding.md) - when to link, when to embed, weak references, the hybrid pattern
- [reuse](references/reuse.md) - named object types, shared field arrays, the reuse spectrum, over-abstraction

Patterns

- [page-builder](references/page-builder.md) - sections as named objects, variants, presets, hidden and scheduled sections
- [taxonomies](references/taxonomies.md) - code lists, categories, tags, hierarchies, facets
- [knowledge-base](references/knowledge-base.md) - nested pages with the `tree` option: handbooks, docs, private knowledge bases; Notion-style pages with the `editor` option; mentions, links to documents, two-way relations (`inverse`), backlinks, synced blocks (`syncedBlock`), and computed properties (`rollup`, `formula`)
- [localization-models](references/localization-models.md) - field-level vs document-level, translate/copy/ignore, sync, sites
- [real-estate](references/real-estate.md) - listings, developments and units with rollups ("3 of 24 available, from €X"), agents and offices, districts as polygons, energy certificates with conditional required fields, price on request, lifecycle dates for automations

Quality

- [validation-and-descriptions](references/validation-and-descriptions.md) - rule objects, custom rules, warnings, conditional fields, writing for agents
- [evolving-the-model](references/evolving-the-model.md) - safe and breaking changes, renames, removals, deprecation

## How to Use

1. Read the site first: routes, templates, components and any existing content. List the **things** (people, products, posts) before the **pages**.
2. Open the one or two references that match the decision in front of you. For a new model, read `data-over-presentation`, `documents-and-objects` and `references-vs-embedding` first.
3. Sketch the types as a short list (type, kind, key fields, references) and show it to the user before writing code. Ask about languages, several websites and who edits what.
4. Write the types with `defineType` and `defineField`; keep each type in its own module and import them into `separe.config.ts`.
5. Check with `npx separe schema diff`, deploy with `npx separe schema deploy`, regenerate types with `npx separe typegen` (details in the client skill `separe-best-practices`).
6. A complete worked model (settings, pages with sections, blog, authors, categories, shared objects): [Content modeling: a complete example](../../docs/guides/content-modeling/fields.md#a-complete-example).
7. Recipes by kind of website, with schema, queries and automations: [Real estate](../../docs/guides/real-estate.md), [Commerce content](../../docs/guides/commerce-content.md) (what the shop, a PIM and the CMS each own, markets, filter landing pages, GPSR fields), [Careers](../../docs/guides/careers.md) (`JobPosting`), [Content review dates](../../docs/guides/content-review.md).
