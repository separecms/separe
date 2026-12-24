# Languages, addresses and the website

## Languages

Decide before the first content. Adding a language later is easy; changing the main language, or removing one that has content, is not.

`get_settings` with `section: "i18n"` shows them, `update_settings` with the same section changes them, `dryRun: true` first: it tells which addresses change. `languages` is the whole list each time.

How a type is translated:

- **Per field** (`"localized": true` on its texts): one document, a value per language. The same content everywhere: pages of a company, products, people, site settings. The usual choice.
- **A document per language** (`"i18n": "document"` on the type): each language is written, published and sometimes left out on its own. Articles, news, documentation. Not for one-of-a-kind types.

Do not mix both on one type. Images, dates, numbers, choices and references have no language. A taxonomy's title is per field.

One language today and maybe more later: say that texts can become translatable later, and build for one.

Translating what exists: skill `separe-i18n`. Never invent a translation of legal text without saying that it needs a person.

## Addresses of pages

A type has pages when it has a pattern for its address, set in the section `i18n` under `permalinks`:

```json
{ "permalinks": { "article": { "pattern": "/news/{slug}" }, "page": { "pattern": "/{path}" } } }
```

- `{path}` follows pages that nest: `/company/contact`.
- `{category}`, `{yyyy}` and `{mm}` work as well; short addresses live longer.
- `permalinks` replaces the stored list: read it, add yours, send all of them.
- The words in an address belong to its language: `localized` gives a pattern per language.
- An address that changes gets a redirect by itself. Tell the person anyway.

No pattern for things without a page: settings, people without a profile, terms without a list page.

## The website

`section: "sites"` holds the websites the project serves: a name, its address and the address of its preview. The list replaces the old one. With it, "Open on the website" and the preview of drafts work, once the website supports them.

Separe does not draw the website. Someone builds it with the content from here: say what they need, which is the project id, the dataset and the page [Connect your frontend](../../../docs/guides/frontend-integration.md). A coding agent takes the skill `separe-best-practices`. An access token, when one is needed, is made by a person: [settings-and-people](settings-and-people.md).

## Search engines

With the SEO plugin on, every type with an address is in the sitemap. The title, description and share image for search engines are one field of the type `seo`, which the plugin brings: give it to every type with a page (`{ "name": "seo", "type": "seo", "title": "SEO" }`; in a proposal: kind `group`, `to: ["seo"]`). Do not build such fields yourself. Without the plugin the type does not exist: suggest turning it on. `seo_audit` lists what is missing. Guide: [SEO](../../../docs/guides/seo.md).

## Menus

With the Menus plugin on, there is a type `menu` with locations such as `header` and `footer`. Create one menu per location with links to documents, so an address that changes does not break it. Without the plugin, suggest turning it on before you model a menu yourself ([Menus](../../../docs/guides/menus.md)).
