# References vs embedding

Should content be linked to another document (a `reference`) or stored inside this one (an object)? The choice decides whether a change happens once or everywhere, what publishing checks, and how queries look.

Guide: [Content modeling: references](../../../docs/guides/content-modeling/fields.md#references). Keys: [Schema reference: reference](../../../docs/reference/schema/field-types.md#reference).

## Trade-offs

| Aspect | Reference | Embedded object |
|---|---|---|
| Reuse | One document shared by many | Copied into each document |
| Updating | Change once, every page follows | Change every copy |
| Lifecycle | Own draft, publish and history | Published with its parent |
| Integrity | A published document may only strongly reference published documents; the target cannot be unpublished or deleted while referenced | None needed |
| Querying | Dereference with `->` (`author->name`) | Inline (`seo.metaTitle`) |
| Editing | Picker in the Studio, edit the target separately | All fields in one form |
| Translation (document-level i18n) | Copied into translations by default | Copied or translated per its fields |

## Reference when the content

- is reused (an author on many posts, a product on several landing pages);
- needs one source of truth (a price, an opening time, a speaker bio);
- has its own lifecycle or URL (a category page, an event page);
- is a term of a taxonomy (categories, tags; countries only when each needs its own content, otherwise the `country` field type).

## Embed when the content

- belongs to this document only (its SEO block, its hero, its address);
- makes no sense on its own (a single FAQ row, a table cell);
- should be a snapshot that does not change with the source (an order line's price at the time of sale);
- is edited together with its parent and published with it.

```ts
// Reference: one author, many posts
defineField({ name: 'author', type: 'reference', to: [{ type: 'person' }], validation: { required: true } }),

// Several references
defineField({ name: 'relatedPosts', type: 'array', validation: { max: 3 },
  of: [defineArrayMember({ type: 'reference', to: [{ type: 'post' }] })] }),

// Embedded: SEO belongs to this post
defineField({ name: 'seo', type: 'seo' }),
```

## Reference options

| Need | Write |
|---|---|
| Several target types | `to: [{ type: 'post' }, { type: 'page' }]` (another type fails with `reference_type`) |
| A link that may disappear without blocking anything | `weak: true` |
| Narrow the Studio picker | `options: { filter: 'isActive == true' }` (GROQ-lite) |
| Terms that editors may create on the fly | `options: { allowCreate: true }` on a reference to a taxonomy |
| The target shows the relation too (an author's posts) | `inverse: { name: 'posts', title: 'Posts' }` on the reference field: a computed field on the target, nothing stored twice ([Two-way relations](../../../docs/guides/notion-style-pages/connected-pages.md#two-way-relations)) |
| A count, total or date over the related documents (an author's post count, a project's open tasks) | a `rollup` field over the reference or inverse relation, never a stored copy that drifts ([Rollups and formulas](../../../docs/guides/notion-style-pages/connected-pages.md#rollups-and-formulas)) |
| A document named inside running text | a `mention` member in the rich text's `block` member, not a reference field ([Mentions](../../../docs/reference/schema/media-and-rich-text.md#mentions-and-internal-links)) |

Strong references protect the website: publishing a post whose author is still a draft fails until both are published (publish them in one request), and a referenced person cannot be deleted. Use `weak: true` only for "nice to have" links, such as a mention of a product that may be discontinued.

## The hybrid pattern: reference plus overrides

When a page shows a shared entity but needs a local tweak, wrap the reference in an object:

```ts
defineArrayMember({ type: 'object', name: 'featuredProduct', fields: [
  defineField({ name: 'product', type: 'reference', to: [{ type: 'product' }], validation: { required: true } }),
  defineField({ name: 'headline', type: 'string', description: 'Optional. Replaces the product name in this section only.' }),
] })
```

```groq
featured[]{ "headline": coalesce(headline, product->name), "price": product->price }
```

## Links are not references to everything

For links in navigation or buttons use the `link` field type: it stores an internal reference, an external URL, email, phone or anchor in one value, and `separe::href(link, $lang)` builds the URL from the target's current slug. Do not model a link as a `url` string pointing at your own pages: it breaks when a slug changes.

## People: authors, users and profiles

- An **author** is content: a document with a name, a portrait and a bio the editors control. Guest writers have one too.
- One author per document is a `reference`. Several authors, or credits for photos and editing, are a **byline**: `{ name: 'byline', type: 'byline', to: [{ type: 'author' }] }` stores `[{ person, role }]` in display order (roles `author`, `photos`, `editing`, `contributor`; the first author is the lead author). Write `["<id>", "<id>"]` for authors or `[{ "person": "<id>", "role": "photos" }]`. SEO, GEO, feeds and author pages read the byline, else the `author` reference; `options.byline` names the field when a type has several ([Authors and bylines](../../../docs/guides/content-modeling/fields.md#authors-and-bylines)).
- A **`user` field** points at a person who signs in to the Studio (an owner, a reviewer, an assignee).
- To show what a person shares about themselves (bio, links, custom profile fields), add a `user` field to the author type and read `profile->` in GROQ. That needs the `profiles` module on the server; without it the value is `null`.
- Do not copy profile data into documents, and never put an email address in a public field.
- Fields every team member fills in about themselves belong in the profile type (an object type with `profile: true`, each field with an `audience`), not in the author type.

Guide: [User profiles and author pages](../../../docs/guides/profiles.md).

## Common mistakes

| Mistake | Fix |
|---|---|
| An `authorName` string on every post | a `person` document and a `reference` |
| A category typed as free text | a taxonomy document type and a `reference` ([taxonomies](taxonomies.md)) |
| A page's sections as separate `section` documents | sections as objects in a page-builder array; a document only for sections reused across pages (a shared `testimonial`) |
| References pointing into another document's array item | references always point at documents; model the item as a document if it must be referenced |
| `weak: true` everywhere "to avoid errors" | strong references by default; the errors are the integrity check |
