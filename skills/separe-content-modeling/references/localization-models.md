# Localization models

Separe supports two translation models, chosen **per document type**, and a project can mix them. Choose before content exists: switching a type later means moving content.

Guide: [Localization](../../../docs/guides/localization.md). Keys: [Schema reference: localization](../../../docs/reference/schema/fields.md#localization).

## The two models

| | Field-level (default) | Document-level |
|---|---|---|
| Schema | `localized: true` on fields | `i18n: 'document'` on the type |
| Storage | one document; each localized field is `{ "en": …, "de": … }` | one document per language with `_lang`; translations point at the source with `_translationOf` |
| Publishing | all languages publish together | each language publishes on its own |
| Slugs | one slug field, which can itself be localized (unique per locale) | each translation has its own slug (unique per language) |
| Structure | shared by all languages | can differ per language |
| Best for | page-builder pages, settings, navigation, labels, products with short texts | articles, posts, long text written or reviewed per market |
| Read with | `separe::locale(title, $lang)` | `_lang == $lang`, `separe::translation(_id, $lang)` |

## Decision table

| Question | If yes |
|---|---|
| Is the text long and edited by different people per language? | document-level |
| Must one language go live before the others are ready? | document-level (field-level also publishes with warnings for missing languages, but every save publishes all languages) |
| Should all languages share one structure (same sections, same order)? | field-level |
| Is it a singleton (settings, home page)? | field-level (singletons cannot use document-level i18n) |
| Is it a per-site singleton? | field-level |
| Is it a taxonomy term? | built in: term titles and descriptions are localized fields |
| Do markets need different content, not just translations? | document-level, or separate documents per site ([Multisite](../../../docs/guides/multisite.md)) |

## Field-level

```ts
defineField({ name: 'title', type: 'string', localized: true, validation: { required: true } }),
defineField({ name: 'body', type: 'array', of: [defineArrayMember({ type: 'block' })], localized: true }),
defineField({ name: 'price', type: 'number' }), // not localized: the same in every language
```

- `required` applies to the default locale; other missing locales are `missing_translation` warnings, so a page can publish before every translation exists.
- Localize the leaf text fields, not containers: inside a page builder localize `heading` and `text`, not the `sections` array.
- Keep language-independent data (dates, numbers, references, images, booleans) non-localized. Localize an image only when the image itself contains text.
- Toggling `localized` later is safe: values are read leniently and normalized on the next write.

## Document-level

```ts
defineType({
  name: 'post',
  type: 'document',
  i18n: 'document',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' } }),
    defineField({ name: 'author', type: 'reference', to: [{ type: 'person' }] }),
    defineField({ name: 'sku', type: 'string', options: { translate: 'copy' } }),
    defineField({ name: 'editorNotes', type: 'text', options: { translate: 'ignore' } }),
    defineField({ name: 'body', type: 'array', of: [defineArrayMember({ type: 'block' })] }),
  ],
})
```

- Avoid `localized: true` fields on a document-level type: each document already is one language, and the server does not stop you from mixing the two.
- Groups are flat: `_translationOf` always points at the source's base id, never at another translation (`translation_chain`). Each language appears once per group (`translation_exists`).
- A source cannot be deleted while translations exist (`translation_integrity`).

### Field translate modes (`options.translate`)

| Mode | New translation | Translation sync | Translation jobs and agents |
|---|---|---|---|
| `translate` | left empty for the translator | – | translated |
| `copy` | copied from the source | kept equal to the source | skipped |
| `ignore` | never copied | – | skipped |

Defaults: `translate` for text-like fields (`string`, `text`, `slug`, Portable Text and objects or arrays containing them), `copy` for the rest (references, images, numbers, dates, strings with `options.list`). Set the mode explicitly where the default is wrong: a `string` SKU should be `copy`, internal notes `ignore`. A field has no `translatable` option: a schema with `translatable: true | false` fails validation (use `options.translate: "translate"` or `"copy"`).

### Translation sync

`translationSync: true` on a document-level type keeps `copy` fields equal to the source in every translation (a product's price, images, references). Images are synced without the field's own `alt`, so each translation inherits the asset's alt text in its language. A translation keeps its own value for fields listed in its `_syncUnlinked` (a local price). Use it for catalogue-like types where translations must not drift.

## Sites

One project can feed several websites: `siteScoped: true` gives documents a `_sites` list, and `singleton: 'perSite'` gives one settings document per site. A site can serve a subset of the project's locales. Decide `siteScoped` before the second website: documents of other types appear on every website, and a type that gets it later has documents on no website until they are given to one (`PUT …/sites` with `assign`, [Add a second website](../../../docs/guides/multisite.md#add-a-second-website)). Model "different content per market" with sites, "the same content in another language" with localization.

## Common mistakes

| Mistake | Fix |
|---|---|
| `titleEn`, `titleSk` fields | `localized: true` on `title` |
| One document per language for site settings | a singleton with localized fields |
| Localizing a whole page-builder array | localize the text fields inside the members |
| Localized fields inside a document-level type | plain fields; the document is the language |
| `_translationOf` pointing at another translation | point at the source |
| A localized `price` | a non-localized number, or `copy` with sync and `_syncUnlinked` for per-market prices |
