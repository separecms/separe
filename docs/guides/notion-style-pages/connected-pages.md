---
updated: 2026-12-22
---

# Notion-style pages: links, mentions, rollups and synced blocks

Connect pages and the content in them: mentions and links, backlinks, two-way relations, mentions of people, rollups and formulas, and synced blocks. They work for every document type, not only Notion-style ones.

The type option, its fields and the other pages of this guide are on [Notion-style pages](../notion-style-pages.md).

**On this page**

- [Connected pages](#connected-pages)
- [Mentions of people](#mentions-of-people)
- [Rollups and formulas](#rollups-and-formulas)
- [Synced blocks](#synced-blocks)

## Connected pages

Pages link to each other, and to any other document, in three ways:

- A **mention** in the text: the other document's icon and title, always current.
- A **link to a document** on a piece of text, optionally to one block of it.
- A **relation** between two types that shows on both sides.

Every one of them shows up as a **backlink** on the document it points at.

Three rules hold for all of them:

- **Nothing is copied.** A mention stores the document id, never its title. The title is read when the page is shown, so a rename shows everywhere at once.
- **Links are weak references.** They never block unpublishing or deleting the target. A link to a missing document is a warning (`reference_missing`).
- **Readers see only what they may read.** Titles, backlinks and relations are read with the reader's own access. A private document never shows its title in a mention or in someone's backlinks.

### Mentions and links

Turn them on for a Notion-style type with one key:

```ts
editor: { mode: 'document', mentions: true }
```

For any other rich text field, declare them on its `block` member ([schema reference](../../reference/schema/media-and-rich-text.md#mentions-and-internal-links)):

```ts
defineField({ name: 'body', type: 'array', of: [
  defineArrayMember({
    type: 'block',
    of: [defineArrayMember({ type: 'mention', to: [{ type: 'post' }, { type: 'author' }] })],
    options: { links: { internal: { to: [{ type: 'post' }, { type: 'page' }] } } },
  }),
] })
```

A mention is an inline item of a block:

```json
{ "_type": "mention", "_key": "m1", "_ref": "handbook-alt-text", "_weak": true }
```

A link to a document is an annotation, like a link to a URL:

```json
{
  "_type": "link",
  "_key": "l1",
  "kind": "internal",
  "reference": { "_type": "reference", "_ref": "handbook-alt-text", "_weak": true }
}
```

A link to a URL stays `{ "_type": "link", "href": "https://…" }`.

**In Markdown.** Agents and scripts write both as Markdown. Rich text fields take Markdown on every write:

```markdown
Before you publish, check @[Alt text](doc:handbook-alt-text) and [the style rules](doc:handbook-style-rules).
```

- `@[Title](doc:<id>)` is a mention. The title in brackets is for the reader of the Markdown. It is not stored.
- `[text](doc:<id>)` is a link to a document.
- `get_document { format: "text" }` writes them back in the same form, with the current title.

Try it on the demo handbook:

```bash
curl -X POST "$SEPARE/p/$PROJECT/v1/data/mutate/production" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "mutations": [ { "patch": {
        "id": "drafts.handbook-podcasts",
        "set": { "body": "Describe every cover image: see @[Alt text](doc:handbook-alt-text)." }
      } } ] }'
```

What the write checks:

- **`reference_type`** (error): the target is not one of the types in `to`.
- **`reference_missing`** (warning): the target does not exist.
- **`unknown_member_type`** (error): a mention in a field that has no `mention` member.
- **`link_kind_not_allowed`**: a link to a document in a field without `options.links.internal` (a warning), or a link to a URL in a field with `external: false` (an error).

### Link to one block

A mention or a link can point at one block of the target: a heading, a paragraph, an image. Add `block`, the `_key` of that block:

```json
{
  "_type": "link",
  "_key": "l1",
  "kind": "internal",
  "reference": { "_type": "reference", "_ref": "guide-account", "_weak": true },
  "block": "two-factor"
}
```

In Markdown the block follows a `#`:

```markdown
Turn on [two-factor authentication](doc:guide-account#two-factor).
```

- The Studio opens the target at that block: `…/content/<type>/<id>?block=<key>`.
- A website uses the key as the anchor of the URL ([On a website](#on-a-website)).
- A `block` that is not in the target is a warning (`block_missing`). The link still opens the document.

### Backlinks

Every document lists the documents that point at it, and how:

```bash
curl -s "$SEPARE/p/$PROJECT/v1/data/backlinks/production/handbook-alt-text" \
  -H "Authorization: Bearer $TOKEN"
```

The answer, trimmed:

```text
{
  "id": "handbook-alt-text",
  "total": 2,
  "next": null,
  "backlinks": [
    {
      "id": "handbook-review-and-approval",
      "type": "handbook",
      "title": "Review and approval",
      "icon": "✅",
      "status": "published",
      "updatedAt": "…",
      "via": [
        { "kind": "field", "field": "related", "title": "Related pages" },
        {
          "kind": "link",
          "field": "body",
          "block": "a1TXrE94",
          "path": "body[_key==\"a1TXrE94\"].markDefs[_key==\"pkvEHopP\"]",
          "snippet": "Every image has alt text (Alt text) and the main image has a focal point."
        }
      ]
    },
    { "id": "handbook-images-and-media", "type": "handbook", "title": "Images and media", … }
  ]
}
```

`via` says how each document points here:

- **`field`**: a reference field. `title` is the field's title.
- **`mention`** and **`link`**: in rich text, with the `block`, the `path` of the mention or the link (it works in a patch) and a `snippet` of up to 160 characters. Mentions are written `@Title` in the snippet.
- **`synced`**: a [synced block](#synced-blocks) that shows this document, with the `block`.
- **`extra`**: a relation property of a [note's own](../notes.md#icon-cover-and-properties). `title` is its name.
- **`parent`**: a child page of a page tree. Left out unless you ask with `includeTree=true`.

Query parameters:

- **`perspective`**: `drafts` (the default with `content:read`: the draft when there is one) or `published`.
- **`types`**: only backlinks from these types, comma-separated.
- **`kind`**: only backlinks of one kind, such as `synced`.
- **`limit`** (default 50, at most 200) and **`cursor`** (the `next` of the previous answer).
- **`includeTree`**: `true` also lists child pages.

Who sees what:

- The answer is the same as `*[references($id)]` for the caller. Sources the caller may not read are left out, and `total` does not count them.
- Without a token, a public dataset answers with published, public documents only. A website can show "pages that link here".
- A target the caller may not read answers `404 not_found`, like a document that does not exist.

The [relation map](../relation-map.md) shows all of them at once: around one document, or for the whole project.

Agents use `get_backlinks { id }` (the `pages` toolset) before they rename, unpublish or delete a page. `get_document { format: "text" }` reports `backlinks: { total, top }` with the first ten.

### Two-way relations

A reference field shows only on the document that holds it. Add `inverse`, and the target type shows the relation too:

```ts
// On the post type:
defineField({
  name: 'author',
  type: 'reference',
  to: [{ type: 'author' }],
  inverse: { name: 'posts', title: 'Posts' },
})
```

In the type builder, it is **Show on the other side** in the settings of a **Relation** field.

Every author now has a computed, read-only field **Posts**: the posts whose `author` is this author.

- **Nothing is stored on the author.** The list is computed when it is read. There is no second write, no sync and no stale value.
- It works for one reference and for an array of references, and for a type that relates to itself (`related` with `inverse: { name: 'relatedFrom' }`).
- The resolved schema carries the field with its source and its GROQ expression:

  ```json
  {
    "name": "posts",
    "title": "Posts",
    "type": "inverse",
    "readOnly": true,
    "from": { "type": "post", "path": "author" },
    "groq": "*[_type == \"post\" && author._ref == ^._id]"
  }
  ```

- A Notion-style target shows it as a property, after its own properties. Name it in `editor.properties` to place it yourself.
- Views take it as a column ([Database views](database-views.md#database-views)). `get_document { format: "text" }` lists it in `properties` with `kind: "inverse"`.
- To change the relation, edit the reference field on the other document. A value written to the inverse field is not stored.

A website reads the other side with the expression from the schema. Queries never add it by themselves:

```groq
*[_type == "author" && slug.current == $slug][0]{
  name,
  "posts": *[_type == "post" && author._ref == ^._id] | order(publishedAt desc){
    title,
    "href": separe::url(_id, $lang)
  }
}
```

Rules, checked when the schema is saved (`422 invalid_schema`, path `types[i].fields[j].inverse`):

- the field is a top-level reference, or an array of references, of a document type;
- it is not localized, and not on a form submission type;
- no field of the target type uses the name.

Details: [schema reference](../../reference/schema/field-types.md#inverse).

### On a website

A website renders mentions and links to documents from one projection. It reads the live title and the URL of every target:

```groq
"body": body[]{
  ...,
  markDefs[]{
    ...,
    _type == "link" && kind == "internal" => { "href": separe::url(reference._ref, $lang) }
  },
  children[]{
    ...,
    _type == "mention" => { "title": @->title, "href": separe::url(_ref, $lang) }
  }
}
```

- A target the reader may not see gives `title: null` and `href: null`. Show nothing for such a mention, and plain text for such a link.
- `toHTML` and `toMarkdown` of `separe/portable-text` render the projected shapes ([SDK reference](../../reference/sdk/media-and-rich-text.md#portable-text)).
- With `@portabletext/react`, add a `mention` type and read `kind` in the `link` mark. The Next.js example does both in `components/Body.tsx`.

More: [Frontend integration](../frontend-integration.md#mentions-and-links-to-documents).

## Mentions of people

> **Page mentions always notify.** Mentions of people in the text of a page are a core feature: the person is notified in the Inbox and by email whether or not the [comments](../../self-hosting/modules.md#workspace-workspace-on-by-default) are on. Only mentions **inside comments** need them on ([Comments](../comments.md#mention-someone)). While it is off, the Inbox lists page mentions only.

Type `@` in a page and pick a person. The mention shows as a chip with their name, and they get a notification once: in the Studio's Inbox, where it waits in **Needs you** until they open it, and by email if they want it.

- A mention stores the **user id only**, never a name or an email. The chip shows the current name, by the same rules as everywhere: the name members see, never an email.
- Someone whose account is gone, or who left the project, shows as **Former member**.
- The `@` menu lists only people who may **read this page**: project members (and organization administrators) with read access to the dataset, the type and the page's visibility.

### Turn them on

Notion-style page bodies take people **by default**.

In the Studio:

1. Open **Schema**, then the type, then **Settings › Page layout**.
2. Switch **Mention people** on or off.
3. **Mention pages** does the same for mentions and links of other pages.

In code, turn people off with `people: false`:

```ts
editor: { mode: 'document', mentions: { people: false } }
```

The `mentions` shortcut and people:

- **Not set**: people can be mentioned, documents cannot.
- **`true`**: documents and people.
- **`{ to: [...] }`**: those document types, and people.
- **`{ to: [...], people: false }`**: those document types only.
- **`false`**: no mentions at all.

Any other rich text field opts in on its `mention` member ([schema reference](../../reference/schema/media-and-rich-text.md#mentions-and-internal-links)):

```ts
defineArrayMember({
  type: 'block',
  of: [defineArrayMember({ type: 'mention', people: true })], // people only; add `to` for documents too
})
```

`get_schema` marks such a field `[mentions → people]`.

### The stored value

A mention of a person is an inline item of a block:

```json
{ "_type": "mention", "_key": "m7", "user": "usr_8k2…" }
```

In Markdown it is `@[Name](user:<id>)`. The name in brackets is for the reader of the Markdown. It is not stored:

```markdown
How do we pick a buddy? @[Mira Novak](user:usr_8k2…) suggests a rota by Friday.
```

`get_document { format: "text" }` writes mentions back in this form, with the current name.

### Who is notified

Saving a document that **adds** a mention notifies that person once. The rules:

- **The first save that contains the mention notifies.** That is usually a draft. Later saves, publishing and a retried request (`409 transaction_exists`) notify nobody again.
- **Mentions that already existed** in the draft or the published version never notify again, even when the text around them is rewritten.
- **Once a day per page.** A person hears about one page at most once in 24 hours. Removing a mention and adding it again, or pasting it with a new key, does not notify again within that day.
- **Never yourself.** A person's agent writes as that person, so their own agent does not notify them either.
- **Never in See as another user.** An admin who writes while seeing the Studio as someone else notifies nobody: the notification would carry the other person's name.
- **Never someone who cannot read the page.** The write keeps the mention and returns a warning: `mention_no_access` (a member without access) or `user_missing` (no such member). Nobody is notified for it.
- **Never from a template.** A template's mentions notify nobody, and neither does a page made from a template or duplicated. Mentions added to it later do.
- **Publishing.** A publish notifies in the name of whoever publishes. A scheduled publish (a release or one document's schedule) notifies in the name of whoever scheduled it.
- **No spam from bulk work.** Imports, dataset restores and promotions, Trash and history restores and translations of a page notify nobody. A write that would notify about more than 10 documents at once (a CSV import, `upsert_documents` with many rows) notifies nobody. One save notifies at most 20 people per document, counting only people who may read it.

### What the person gets

- **The Inbox** in the Studio (**Updates**): "*Name* mentioned you in *Page*", with the text of the block **as it was when the mention was saved**. A later edit of the block does not change it. A click opens the page at that block. People in the text and the author are named as members see them: never an email, and **Former member** for anyone outside the project.
- **An email** (kind `content.mention`, **Page mentions** in Account › Notifications): at once, in the daily digest, or not at all. At most one email per person and page in 15 minutes, and at most 5 from one author to one person in 15 minutes, comment emails included.
- Both are checked again later: a person who lost access to the page no longer sees the notification, nor its text.
- The kept text holds user ids, never names or emails. Names are shown by the profile rules of the moment, so someone who left reads as **Former member**. The text is deleted with the notification, when the page is deleted for good or the person's account is erased.

The [activity log](../activity.md) records `document.mentioned` with the page and the people notified, never the text.

### Person mentions on a website

Person mentions are private. Readers without `content:read` in the dataset (anonymous readers of a public dataset, write-only tokens) get the mention **without the user id**, in every type and whatever the schema says now (a mention stored before a schema change too):

```json
{ "_type": "mention", "_key": "m7", "user": null }
```

- A token with `content:read` (a preview token) gets the id, as it does for user fields.
- `toHTML` and `toMarkdown` of `separe/portable-text` render a person mention as `@Member`, or `@` and the `name` your app sets on it.
- The demo's handbook is private, so the Next.js example has no person mentions to show.

### Agents

1. List who may be mentioned:

   ```json
   { "name": "list_mentionable_people", "arguments": { "documentId": "handbook-buddy-system" } }
   ```

2. Write the mention in Markdown. Rich text takes Markdown on every write (`create_document`, `edit_document`, `upsert_documents`):

   ```json
   {
     "name": "create_document",
     "arguments": {
       "type": "handbook",
       "attributes": {
         "title": "Buddy rota",
         "parent": "handbook-buddy-system",
         "body": "Ask @[Mira Novak](user:usr_8k2…) before you change the rota."
       }
     }
   }
   ```

   In an existing page, add a block instead of replacing the body. `edit_document` with `insert` takes Portable Text:

   ```json
   {
     "name": "edit_document",
     "arguments": {
       "id": "handbook-buddy-system",
       "insert": {
         "after": "body[-1]",
         "items": [
           {
             "_type": "block",
             "children": [
               { "_type": "span", "text": "Ask " },
               { "_type": "mention", "user": "usr_8k2…" }
             ]
           }
         ]
       }
     }
   }
   ```

3. `get_document { format: "text" }` shows it as `@[Mira Novak](user:usr_8k2…)`, and `people` names every person in the answer.

`list_mentionable_people` needs `content:write`. The same list over HTTP ([HTTP API](../../reference/http-api/collaboration.md#mentions)):

```http
GET /p/:pid/v1/mentions/:dataset/people?documentId=<id>
```

### Try it

1. Sign in as `demo@example.com` and open **Editorial handbook › Start here › Onboarding › Buddy system** (a draft).
2. The open questions mention Mira Novak (the editor) and Sam Okafor (a developer).
3. Sign in as `mira@example.com` (password `demo`, [Logins and tokens](../../getting-started/demo.md#logins-and-tokens)) and open the bell: the mention is in the Inbox's **Needs you**.

## Rollups and formulas

A page can show values computed from other documents and from its own fields. Both are field types. Neither stores anything: the value is computed each time it is read.

- **`rollup`**: a calculation over the documents of a relation. For example, how many of a project's tasks are open.
- **`formula`**: a GROQ-lite expression over the page's own fields. For example, whether a project is overdue.

```ts
// On the handbook type. A backlog item's `page` field has inverse: { name: 'backlog' },
// so each page has "Backlog".
defineField({
  name: 'openItems',
  type: 'rollup',
  title: 'Open items',
  options: { relation: 'backlog', calc: 'count', where: 'status != "done"' },
}),
defineField({
  name: 'nextItemDue',
  type: 'rollup',
  title: 'Next item due',
  options: { relation: 'backlog', property: 'due', calc: 'earliest', where: 'status != "done"' },
}),
defineField({
  name: 'overdue',
  type: 'formula',
  title: 'Overdue',
  options: {
    expression: 'defined(nextItemDue) && nextItemDue < string::split(now(), "T")[0]',
    returns: 'boolean',
  },
}),
```

In the demo, open *Technical SEO checks* in the handbook: **Open items** is 2 and **Overdue** is on. The view **Open work** lists the pages with open backlog items, the earliest due date first.

### Rollups

A rollup takes four options:

- **`relation`**: a reference field, an array of references or an [inverse relation](#two-way-relations) of the same type.
- **`calc`**: what to calculate (the list below).
- **`property`**: a field of the related documents. `count` needs none. The built-ins `_id`, `_createdAt` and `_updatedAt` work too.
- **`where`** (optional): a GROQ-lite condition on each related document. `@` is the related document, `^` is this page.

The calculations:

- **`count`**: how many related documents.
- **`count_values`**: how many have a value in `property` (not empty, not `""`, not `[]`).
- **`sum`**, **`avg`**, **`min`**, **`max`**: of a number property.
- **`earliest`**, **`latest`**: of a date or datetime property.
- **`percent_checked`**: the share of related documents whose boolean property is true, from 0 to 100 (one decimal).
- **`percent_empty`**: the share whose property is empty, from 0 to 100.
- **`show_original`**: the values themselves, as a list (at most 100).

What a rollup gives:

- `count`, `count_values`, the number calcs and the percentages give a **number**. With no related document, `count` is 0, `sum` is 0, and `avg`, `min`, `max` and the percentages are empty.
- `earliest` and `latest` give a **date**.
- `show_original` gives a **list**.

A rollup never reads another rollup, a formula or an inverse relation of the related type. Roll up a stored field instead.

### Formulas

A formula takes two options:

- **`expression`**: GROQ-lite, with the page as `@`. Name a field to read it: `due`, `title`, `price * quantity`.
- **`returns`**: `string`, `number`, `boolean` or `date`.

A formula can name the type's rollups, other formulas and inverse relations:

```groq
openItems > 0 && due < now()
title + " (" + string(openItems) + " open)"
count(backlog)
select(openItems == 0 => "Done", openItems < 3 => "Almost", "Busy")
```

Useful functions: `defined()`, `coalesce()`, `select()`, `count()`, `round()`, `now()`, `dateTime()`, `lower()`, `upper()`, `string()`, `string::split()`, `string::startsWith()`, `array::join()`, `math::sum()` and the other `math::` functions.

Limits:

- No parameters (`$name`), no `identity()` and no `*[...]`. To read other documents, use a rollup.
- An expression has at most 2,000 characters, and compiles to at most 4,000.

#### Named formulas

A formula that names another formula, a rollup or an inverse relation reads it once, however often it names it. The compiled `groq` binds each one in a projection of the page, then computes the formula over it:

```text
(@{..., "openItems": count(*[_type == "backlogItem" && page._ref == ^._id && …])}
  {"overdue": openItems > 0 && due < separe::now()}.overdue)
```

- The value is the same as with each expression written out where it is named.
- The size of `groq` grows with what the formula reads, not with how often it names it. A chain of formulas that each name the one before twice stays small.
- It is plain GROQ-lite, so a website projects it like any other expression.

#### Today in a formula

`now()` in a formula, and in a rollup's `where`, is the current time in the **project's time zone**. It has the zone's offset:

```text
2026-11-25T00:30:00.000+01:00
```

- Set the zone in **Settings › General** (`settings.timeZone`). Without one it is UTC (`2026-11-24T23:30:00.000Z`).
- `string::split(now(), "T")[0]` is today in that zone. It changes at the project's midnight.
- The compiled `groq` calls [`separe::now()`](../../reference/groq-lite.md#separe-functions) for it.

A date field compares with today as text:

```groq
defined(due) && due < string::split(now(), "T")[0]
```

A `datetime` field is stored in UTC. Compare instants with `dateTime()`, which turns both into UTC:

```groq
dateTime(publishAt) < dateTime(now())
```

### Where they show

- **The page editor**: as read-only properties. Point at one to see how it is computed.
- **Database views**: as columns of tables, lists, galleries and boards, and as properties of calendar and timeline cards. Filter and sort by them like by a stored field of the same kind. A board can group by a formula. A list from `show_original` filters by "has a value" only.
- **`get_document { format: "text" }`** (MCP): in `properties`, with `kind: "rollup"` or `"formula"`, the `value` and `returns`.
- **The resolved schema**: each field carries its compiled `groq` and `returns`.

A calendar or timeline places documents by a stored date field, because moving a card writes that date. A computed date cannot be its `date`.

### Read them on a website

Queries never add computed fields by themselves. Project the field's `groq` from the resolved schema:

```bash
curl -s "$SEPARE/v1/projects/$PROJECT/schema/types/handbook" \
  -H "Authorization: Bearer $TOKEN"
```

The field in the answer:

```json
{
  "name": "openItems",
  "type": "rollup",
  "readOnly": true,
  "returns": "number",
  "options": { "relation": "backlog", "calc": "count", "where": "status != \"done\"" },
  "groq": "(count(*[_type == \"backlogItem\" && page._ref == ^._id && defined(_id) && _template != true && (status != \"done\")]))"
}
```

The query that projects it:

```groq
*[_type == "handbook"]{
  title,
  "openItems": (count(*[_type == "backlogItem" && page._ref == ^._id && defined(_id)
    && _template != true && (status != "done")]))
}
```

`separe typegen` writes the fields as read-only, optional values (`readonly openItems?: number | null`) ([TypeScript types](../typescript.md)).

### Who sees what

A rollup counts only what the reader may read. Its expression always runs inside the reader's own query:

- documents of a [private type](../access-control/private-content.md#private-types) count only for readers who may read that type;
- a role with a read scope (`types.read`) counts only the types in its scope;
- [private documents](../access-control/private-content.md#private-documents) count only for readers who may read them;
- only documents of the dataset being read count;
- [templates](templates.md#templates) never count.

So the same page can show 3 open items to an editor and 1 to a read token.

The public schema (`schema.json`, `llms.txt`) leaves out every rollup and formula that can read a private type, so anonymous readers never learn the private type's field names. That covers:

- a rollup over a relation with a private target;
- a formula that names a private inverse relation;
- a formula or `where` that dereferences (`->`) into a private type;
- everything that names one of these.

### Checks when the schema is saved

A broken rollup or formula is refused with `422 invalid_schema`. Each entry of `details` has the `path`, a `code` and a `hint`:

- **`rollup_unknown_relation`**: `relation` is missing, or is not a reference field, an array of references or an inverse relation of the type. The hint lists the relations.
- **`rollup_unknown_property`**: the related type has no such field, or the calc needs a property and there is none.
- **`rollup_calc_mismatch`**: the calc does not fit the property, such as `sum` of a text. The hint lists the calcs that fit and the fields that fit the calc.
- **`rollup_of_rollup`**: the property, or a field `where` reads, is a rollup, a formula or an inverse relation of the related type.
- **`rollup_where_invalid`**: `where` does not parse, uses a parameter, or is longer than 500 characters.
- **`formula_parse_error`**: the expression does not parse, uses a parameter, `identity()`, `*[...]` or an unknown function.
- **`formula_unknown_field`**: the expression names a field the type does not have.
- **`formula_cycle`**: formulas name each other in a circle, such as `a → b → a`.
- **`formula_returns_mismatch`**: the expression clearly gives another kind than `returns`, such as a comparison with `returns: "number"`.
- **`computed_in_scope`**: a computed field is named where it is not computed: inside a filter or projection (`count(backlog[openItems > 0])`), after `->` (`lead->openItems`) or through `^` in `where`. Only the top level of a formula reads computed fields.
- **`computed_too_large`**: the compiled expression would be longer than 4,000 characters. A formula holds the expressions of everything it reads, each once ([Named formulas](#named-formulas)). Shorten them, or read fewer in one formula.
- **`computed_field_invalid`**: anything else: a field inside an object, `localized`, `validation`, an unknown option or `returns` that is not one of the four.

Changing a field to or from a rollup or a formula is never a breaking change. Nothing was stored.

### Build them in the Studio

1. Open **Schema**, then the type, and add a field: **Rollup** (under Relations) or **Formula** (under Advanced).
2. For a rollup, pick the **Relation**, then the **Property** and what to **Calculate**. Add an **Only where** condition if you need one.
3. For a formula, write the **Expression** and pick what it **Returns**.
4. The **Preview** shows the value on a recently edited page of the type (the most recent one whose value is not empty, 0 or false), and the problems the check finds, before you save.

Agents do the same with `call_api` on `POST …/schema/types/<type>/computed-preview`, then `upsert_type` ([Views for agents](database-views.md#views-for-agents-mcp)).

### Performance

- The expression is compiled once per schema version.
- A rollup over an inverse relation reads the related documents through an index of the reference field, so a table does not run a query per row.
- The related documents of each row are found once per version of the dataset. Filtering, sorting and showing a rollup column reuse them. So do the next pages and later requests of readers with the same access, until the next write to the dataset.

## Synced blocks

A synced block shows the same content in many pages. Edit the original once, and every page that holds it shows the change. Use it for support contacts, a disclaimer, a call to action or product facts.

In the demo, the handbook's *Support contacts* shows at the end of *Your first week* and *Accounts and access*.

### How it works

- **The original** is an ordinary document with a rich-text body, of a type you choose (the demo's is `snippet`).
- **The block** in a page stores only the original's id. Nothing of the original is copied:

  ```json
  { "_type": "syncedBlock", "_key": "s1", "_ref": "snippet-support-contacts", "_weak": true }
  ```

- **Every reader** sees the original as they may read it: in the Studio, in `get_document { format: "text" }` and on the website. A private original shows nothing to readers who may not see it.
- **Backlinks** list each page that shows an original, with the kind `synced`.

### Turn them on

In the Studio:

1. Make a type for the originals, with a title and a rich text field (the demo's is **Synced block**, `snippet`).
2. Open the page type in **Schema**, then **Settings › Page layout**.
3. Switch **Synced blocks** on and tick the types the originals may have.

The switch adds a `syncedBlock` member to the page's body. In code, add it to any rich-text field, with the types that can be originals:

```ts
// The type of the originals.
defineType({
  name: 'snippet',
  type: 'document',
  title: 'Synced block',
  visibility: 'private',
  fields: [
    defineField({ name: 'title', type: 'string' }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
  ],
})

// On the page type: the body takes synced blocks.
defineField({
  name: 'body',
  type: 'array',
  of: [{ type: 'block' }, { type: 'syncedBlock', to: [{ type: 'snippet' }] }],
})
```

Rules, checked when the schema is saved:

- `syncedBlock` is only valid in an array that also has a `block` member.
- Each type in `to` needs a rich-text field. The block shows its `editor.body`, else its first Portable Text field.
- The member takes no `name`.

### In the Studio

- Type `/` in the page, or use **Insert**, and pick **Synced block**.
- Choose the original by name, or type a new name and **Create** it.
- The block shows the original's text inside a dashed frame, with **Synced in N pages**.
- **Edit original** opens the original. Your changes show in every page.
- **Edit** in the block's toolbar picks another original.
- **Unsync** copies the original's text into the page ([Unsync](#unsync)).

### Unsync

Unsync turns a synced block back into ordinary text:

- The block is replaced by a copy of the original's blocks, as you read them now (its draft, if it has one).
- The copy belongs to the page from then on. Later edits of the original no longer show in it.
- The original and the other pages that show it do not change.
- It is an edit of the page's draft, so the history keeps it and you can undo it in the editor.
- People mentioned in the copied text are notified, as for any edit that adds a mention.

An original you may not read, or one that was deleted, has nothing to copy. Remove the block instead.

### Cycles

A synced block may not show the page it is in, directly or through other synced blocks. Originals may hold synced blocks themselves, so the check follows all of them, in their drafts and their published versions: a cycle that a publish would close is found too.

- The error is `synced_block_cycle`. A draft keeps it, but it cannot be published.
- A synced block may lead to at most 100 originals through other synced blocks. Past that, the error is `synced_block_limit`.
- Agents' writes (`add_synced_block`) refuse it.

### In Markdown

A synced block is a line of its own:

```text
[syncedBlock: doc:snippet-support-contacts]
```

Fields with a `syncedBlock` member read this line back as the block. `get_document { format: "text" }` writes it, and gives the original's content in `synced`.

### On a website

Resolve the original in the query, with the original type's body field. The reader's access applies: a private original resolves to `null`.

```groq
*[_type == "handbook" && slug.current == $slug][0]{
  title,
  body[]{ ..., _type == "syncedBlock" => { "content": @->body } }
}
```

The SDK renders the projected `content`:

- `toHTML` writes `<div class="synced-block">` with the original's blocks, and nothing when `content` is `null`.
- `toMarkdown` writes the original's blocks.
- In React, `SyncedBlock` from `separe/react` wraps your own Portable Text component:

  ```tsx
  import { SyncedBlock } from 'separe/react'

  const components = {
    types: {
      syncedBlock: ({ value }) => (
        <SyncedBlock value={value}>
          {(blocks) => <PortableText value={blocks} components={components} />}
        </SyncedBlock>
      ),
    },
  }
  ```

Synced blocks inside originals render up to three levels deep.

### Synced blocks for agents

- An original is an ordinary document: `create_document { type, attributes: { title, body } }` with the body as Markdown. `list_synced_block_usages` names the types an original may have and their body field (`types: [{ type, field }]`).
- **`add_synced_block`** `{ pageId, original, after?, before?, field?, dryRun? }`: puts a synced block into a page's draft.
- **`list_synced_block_usages`** `{ id?, limit?, cursor? }`: with `id`, the pages that show that original. Without it, the originals with `usedIn` and the original `types`.
- **`unsync_block`** `{ pageId, key, field?, dryRun? }`: [unsyncs](#unsync) the synced block with that `_key` in the page's draft. `dryRun: true` returns the copied `blocks` without writing.
- **`get_document { format: "text" }`**: the page's `synced` list, each `{ key, id, title, text }`, where `text` is the original's body as Markdown (`null` when the caller may not read it). For an original, `syncedIn` counts the pages that show it.
- To change the content everywhere, edit the original with `edit_document`. Check `list_synced_block_usages` first.
