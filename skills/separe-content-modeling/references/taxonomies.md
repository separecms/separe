# Taxonomies and classification

Categories, tags, topics, regions, statuses and code lists are **taxonomies**: a document type with the `taxonomy` option. Each term is a document (drafts, history, references, webhooks); content picks terms with a `reference`. Separe adds a tree manager, CSV import, merging with redirects and writes by slug or code.

Guide: [Taxonomies](../../../docs/guides/taxonomies.md).

## Which kind

| Kind | Example | Model |
|---|---|---|
| Fixed set of a few values the code depends on | `status: draft \| review \| done`, a section `variant` | `string` with `options.list` (no documents) |
| A country as a plain value (where a store is, markets) | `"SK"`, `["SK", "CZ"]` | the `country` field type (ISO code, names in every language), no documents |
| Code list editors maintain | countries with their own content, languages, product types | flat taxonomy: `taxonomy: {}` |
| Tree | Europe → Slovakia → Bratislava; Technology → Web → Next.js | hierarchical: `taxonomy: { hierarchical: true, maxDepth: 3 }` |
| Free tags without management | quick keywords on a post | `array` of `string` with `options.layout: 'tags'` |
| Several independent dimensions (facets) | a product's material, colour and size | one taxonomy per facet, one reference field per facet |
| Pages nested under pages (a handbook, docs) | Engineering › On-call › Escalation | not a taxonomy: a document type with `tree` ([knowledge-base](knowledge-base.md)) |

Rule of thumb: if editors need to add, rename, translate or describe values, or values need their own page, it is a taxonomy. If only developers change the values and the code switches on them, it is a list.

## Define and connect

```ts
export const topic = defineType({
  name: 'topic',
  type: 'document',
  title: 'Topic',
  taxonomy: { hierarchical: true, maxDepth: 3 },
  description: 'Subject areas for posts. Keep names short; at most three levels.',
  fields: [defineField({ name: 'color', type: 'color' })],
})

defineField({ name: 'topics', type: 'array', validation: { max: 5 },
  of: [defineArrayMember({ type: 'reference', to: [{ type: 'topic' }], options: { allowCreate: true } })] }),
defineField({ name: 'country', type: 'reference', to: [{ type: 'country' }] }),
```

- Every term has built-in `title` and `slug` (required), `code` (unique, for stable keys such as `SK`), `description`, `order`, and `parent` in hierarchical taxonomies. Do not declare them; extra `fields` cannot reuse their names.
- `title` and `description` are localized automatically when the project has more than one locale, whatever the model of the content that uses them.
- Picker options on the reference: `allowCreate` (create a term from the editor), `leafOnly` (only terms without children), `filter`.
- A taxonomy cannot be a singleton.

## Design principles

1. **Name terms the way readers do**, not the org chart (`Pricing`, not `Commercial department content`).
2. **Balance depth.** Two or three levels are navigable; set `maxDepth` to enforce it.
3. **Mutual exclusivity where it matters.** A post with one primary category: a single `reference`. Many tags: an array with a `max`.
4. **One dimension per taxonomy.** Do not mix "Article type" and "Topic" in one tree; facets are separate taxonomies.
5. **Use `code` for anything code or imports match on.** Writes accept a term id, code or slug (`"topics": ["nextjs"]`, `"country": "SK"`), so imports and agents do not look up ids.
6. **Govern it.** Describe the taxonomy (who adds terms, how specific); merge duplicates instead of letting synonyms grow (the Studio's merge keeps the old slug as a redirect).

## Querying

```groq
*[_type == "post"]{ title, "topics": topics[]->{ "title": separe::locale(title, $lang), "slug": slug.current } }

// a topic and everything under it
*[_type == "post" && count(topics[@._ref in separe::descendants($topicId)]) > 0]
```

`separe::ancestors(term)` gives breadcrumbs and `separe::path(term, $lang)` a title path ([Query terms with GROQ](../../../docs/guides/taxonomies.md#query-terms-with-groq)).

## Common mistakes

| Mistake | Fix |
|---|---|
| Categories as a `string` field typed by hand | a taxonomy and a `reference`; the CSV import moves existing values ([Migrating existing content](../../../docs/guides/taxonomies.md#migrating-existing-content)) |
| A `category` document type with home-made `parent` and `slug` fields | add `taxonomy` to it and drop the home-made fields |
| Over-categorization: 200 tags used once each | fewer, broader terms; tags with a `max` |
| Inconsistent granularity ("Web" next to "React 19 hooks") | restructure the tree, merge terms |
| A taxonomy for values the code switches on | `options.list` |
