# The content model

How to turn what the person described into types that people like to fill in. Two ways of writing the same model appear here: the type definition that `upsert_type` takes, and in brackets the kind that a schema proposal in the Studio takes, like [select]. Every field type with its options: `get_schema` with `format: "field-types"`; a guide with an example per kind of type: `format: "guide"`. Background: [Content modeling](../../../docs/guides/content-modeling.md).

## From words to things

1. Underline the nouns in the request. "Our **chefs** publish **recipes** with **ingredients**, grouped by **season**."
2. For each noun ask:
   - Does it have a page of its own, or do several things point to it? A **document** (`recipe`, `chef`).
   - Is it a part of one thing and useless without it? **Fields inside it** (`ingredients`: a list of amount, unit and name).
   - Do people filter or browse by it? A **taxonomy** (`season`), or a **list of choices** when it never grows (easy, medium, hard).
3. Say the connections in both directions. "A recipe has one chef; a chef has many recipes." Store it on one side only: the side with the few (`recipe.chef`). The other side is a query, or an `inverse` field that shows it in the editor.
4. Strike out what nobody will fill in.

When you hesitate between document and group: will someone ever want to change it in one place and see it everywhere? Then it is a document.

## Kinds of document type

- **A collection** [standard]: many documents of the same shape. Articles, people, products. The usual one.
- **One of a kind** [singleton], `"singleton": true`: site settings, the home page, a footer.
- **Pages that nest** [tree], `"tree": {}`: documentation, a knowledge base, a company website whose pages sit under each other. `parent` and `order` are built in; never add your own.
- **Pages to write in** [notion]: an icon, a cover, properties above a full-width text, and nesting. Wikis, handbooks, meeting notes, project pages.

Options of a type:

- **Private** (`"visibility": "private"`): the website and its tokens never read it. For anything internal, and for every type with personal data that is not meant for readers.
- **Publishing dates**: when it appeared and when it changed. For everything with a "newest first" list.
- **Featured image**: the one image that stands for the document in lists and when it is shared. Say which image field it is.
- **Translation**: per field or a document per language. See [languages-and-addresses](languages-and-addresses.md).

## Which field for what

- One line: `string` [text]. Several lines without formatting: `text` [longText]. Text with headings, links and images: an `array` of `block` [richText].
- Amounts, prices, years to sort by: `number`. Prices of a shop that keeps them elsewhere: not at all.
- Yes or no: `boolean`, titled so that "on" is clear: "Show on the home page".
- A fixed choice: `string` with a list [select]; several of them [multiSelect]. Two to about ten values.
- A choice that grows, has a hierarchy or a page of its own: a taxonomy, and a field that points to it [taxonomy].
- Free words nobody maintains: [tags]. Rarely right: the same word arrives in five spellings.
- Another document: `reference` [reference], several: [references]. The authors of an article, with roles: [byline].
- A link to a page, an address outside or an email: [link]. Not two fields "internal link" and "external link".
- Images: `image` with `hotspot` and an alt text field. Several: [gallery].
- A place on a map: [geopoint]. A country: [country]. From and to: [range]. A table with free columns: [table].
- A repeated part with its own fields (opening hours, steps, ingredients): a list of objects [list].
- The address of the page: `slug`, made from the title. Only for types with a page.

No field for what Separe already knows: when a document was created, who changed it, its status, its language, its revisions. No fields of your own for search engines: the SEO plugin brings them as one field ([Search engines](languages-and-addresses.md#search-engines)).

## Reusable groups

When two types need the same part (an address, a call to action, opening hours), make it once as an object type [add_group] and use it in both [group]. A change then reaches both. One use is not reuse: keep it as a group inside the type.

## Page builder

For pages that editors put together themselves: a landing page, a campaign, a home page. A list whose items are reusable groups; editors add, order, hide and schedule them ([Page builder](../../../docs/guides/page-builder.md)).

1. Make one group per kind of section, named by its content: `hero`, `features`, `quote`, `faq`, `callToAction`. Not `twoColumns`.
2. Add the list to the page type [sections] with the names of the groups.
3. Five to eight kinds cover most websites. A section that shows existing things holds references (three chosen case studies), not copies of their text.
4. Two looks of the same content are one group with a choice named `variant`, not two groups.

The website has to draw each kind of section. Say so: a new kind needs work in the website's code.

## Taxonomies

- One taxonomy per question a reader asks: "about what?" (topics), "where?" (regions). Not one list for everything.
- Nested only when readers narrow down step by step; two levels are usually enough.
- Give the first terms when you know them: from the request, from the documents that exist. Six to twelve that differ clearly.
- One main topic decides the address and the breadcrumb; more may be ticked.

Terms have a title, slug, code, description, parent and order already ([Taxonomies](../../../docs/guides/taxonomies.md)).

## Names, descriptions, rules

- Type names: singular, camelCase, in English: `caseStudy`. Field names: camelCase: `publishedAt`. They are hard to change later, titles are not.
- Titles in the language of the team: "Prípadová štúdia" is a good title for `caseStudy` when the editors write Slovak.
- A description where a person could hesitate: what it is for, how long, an example. "One or two sentences for the list of articles. Around 160 characters." Agents read them too.
- Required: the title, the address of a page, what the page breaks without. Everything else may stay empty.
- A limit only when something breaks beyond it. A length that is only advice is a warning.
- The most used field first; settings and details last, or on a tab of their own.

## Example

"A magazine about cycling: articles by our writers, routes on a map, both sorted by region."

- Region: a taxonomy, nested (country, area), with first terms.
- `person` "Person", collection: name (required), slug, photo, bio.
- `article` "Article", collection, publishing dates, featured image: title (required), slug (required), summary (long text, about 160 characters), cover image, text (rich text), authors (byline to `person`), regions (taxonomy).
- `route` "Route", collection, featured image: title (required), slug (required), cover image, start (map point), length in km (number), difficulty (easy, medium, hard), description (rich text), regions (taxonomy).
- `siteSettings` "Site settings", one of a kind: title, description, logo.

Four types and a taxonomy in one change. Left out and said: comments, a shop, a newsletter. Decided and said: a route has no author, because the request names none.

```json
{ "types": [
  { "name": "person", "type": "document", "title": "Person", "fields": [
    { "name": "name", "type": "string", "title": "Name", "validation": { "required": true } },
    { "name": "slug", "type": "slug", "title": "Address", "options": { "source": "name" } },
    { "name": "photo", "type": "image", "title": "Photo", "options": { "hotspot": true } },
    { "name": "bio", "type": "text", "title": "About", "description": "Two or three sentences shown under their articles." }
  ] }
] }
```

`upsert_type` checks it with `dryRun: true`, tells what stored documents it affects, and then saves the same call without `dryRun`.
