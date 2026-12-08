# Data over presentation

A content model describes what the content **is**. The website decides how it looks. When the two are mixed, every redesign becomes a content migration, a second channel (an app, a newsletter, an agent reading `llms.txt`) gets layout noise instead of meaning, and editors make visual decisions the design system should make.

Guide: [Content modeling: design principles](../../../docs/guides/content-modeling.md#design-principles).

## The redesign test

Ask of every type and field name: *if the site were redesigned tomorrow, would this still make sense?*

| Name | Passes? | Better |
|---|---|---|
| `threeColumnLayout` | No: what if it becomes two columns? | `features` (an array of `feature`) |
| `bigHeroText` | No: size is styling | `heroStatement` or `headline` |
| `redButton` | No: colour is styling | `callToAction` with a `variant` the site maps to colours |
| `leftImage` / `rightText` | No: position is layout | `image`, `text`, and a section `variant: 'imageLeft' \| 'imageRight'` if editors really choose |
| `fontSize`, `color` on a heading | No | a `tone` or `emphasis` list (`'default' \| 'highlight'`) only when it carries meaning |
| `sidebarLinks` | Borderline: is it "related reading"? | `relatedPosts` (references) |
| `homepageTitle` on `post` | No: ties a post to one page | the page queries the post's `title` |

## Model things, then pages

1. List the **things** the business talks about: people, products, events, locations, services, posts.
2. Give each one a document type with the fields that describe it, independent of any page.
3. Pages then **reference** or **query** those things. The team page lists `person` documents; the event page renders one `event`; the home page picks three `product` references.

```ts
// Incorrect: the page owns the data, so the same person is typed in three places
defineType({ name: 'teamPage', type: 'document', fields: [
  defineField({ name: 'members', type: 'array', of: [defineArrayMember({ type: 'object', name: 'member', fields: [
    defineField({ name: 'name', type: 'string' }),
    defineField({ name: 'photo', type: 'image' }),
  ] })] }),
] })

// Correct: one person document, referenced (or simply queried) where needed
defineType({ name: 'person', type: 'document', description: 'Someone on the team. Shown on the team page and as a post author.', fields: [
  defineField({ name: 'name', type: 'string', validation: { required: true } }),
  defineField({ name: 'role', type: 'string' }),
  defineField({ name: 'photo', type: 'image', options: { hotspot: true },
    fields: [defineField({ name: 'alt', type: 'string', validation: { required: true } })] }),
] })
```

A page that shows "all team members" needs no field at all: `*[_type == "person"] | order(name asc)`. Add a reference array only when editors choose and order a subset.

## When presentation choices are legitimate

Editors sometimes do choose a layout. Keep those choices small, named and closed:

- A section `variant` field (`string` with `options.list`) whose values are layout names the frontend knows (`centered`, `split`). See [page-builder](page-builder.md).
- A `tone` or `emphasis` list with two or three values, mapped to the design system by the frontend.
- `hotspot` and `crop` on images: they describe the subject of the photo, not a CSS rule.

Never free-form CSS, hex colours for text, pixel sizes or class names. The `color` field type exists for content that **is** a colour (a product colour, a brand swatch), not for styling text.

## Names

- Types: singular nouns, camelCase, `^[a-z][a-zA-Z0-9]{0,63}$`: `post`, `caseStudy`, `siteSettings`. No `_` or `-`; names starting with `separe` are reserved.
- Fields: camelCase nouns (`publishedAt`, `heroImage`, `relatedPosts`). Field names may contain `_` (the ACF converter keeps WordPress field names as they are), but new models use camelCase.
- Booleans read as questions: `isOnline`, `hasCta`, `noIndex`.
- Dates say what they mark: `publishedAt`, `startsAt`, `validUntil`; `datetime` for moments, `date` for calendar days.
- Arrays are plural (`authors`, `sections`); a single reference is singular (`author`).
- Leave out `title` when it only humanizes the name (`publishedAt` already shows as "Published At"); set it for acronyms (`'SEO'`) or clarity.

## Checklist

- [ ] No type or field is named after a position, size, colour or column count.
- [ ] Every entity that appears on more than one page is its own document type.
- [ ] Pages reference or query entities instead of copying their fields.
- [ ] Editor layout choices are closed lists, not free values.
