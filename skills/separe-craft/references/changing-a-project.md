# Changing a project in use

People work in it and a website may read it. Additions are safe; everything else needs a look at what is stored first.

## Look

1. `get_schema` for the types you touch, with `format: "full"` for one type; it also names the owner of the schema.
2. How is it filled in? `query` counts: `{ "all": count(*[_type == "article"]), "without": count(*[_type == "article" && !defined(summary)]) }`.
3. `get_structure`: where people find the type in Content. A new type in a project with a structure of its own needs a place there.
4. What reads it? With a website connected, a renamed or removed field breaks a page until its code follows. Say it before, not after.

Then name what fits already: "You have a type Post with a field Category. I would add topics to it, not a new type Article."

## Safe

- A new type, taxonomy or reusable group.
- A new field that is not required.
- A new choice in a list, a new kind of section, another type a reference may point to.
- Titles, descriptions, the order of fields.

A new **required** field is not safe while documents lack it: add it as optional, fill it in, then require it.

## Careful

Show what is affected and wait for a clear yes.

- **Rename a field**: `rename_field` moves the values with it. Never remove one and add another: the values stay behind.
- **Change the kind of a field**: text to a list of choices or to a taxonomy converts stored values. Count the different values first; make terms from them; tell which ones do not fit.
- **Remove a field**: the stored values stay in the documents and nobody sees them. Often hiding or leaving it is enough.
- **Remove a choice** that documents use: those documents fail the check until someone changes them.
- **Tighter rules**: `upsert_type` with `dryRun: true` counts the documents that would fail. Correct them first.
- **Many documents at once**: `create_snapshot` first, then a few as a trial, then the rest.

Forcing a change that makes documents invalid is the person's decision, with the number in front of them.

## The schema lives in code

`get_schema` answers owner `code`: a website's repository holds the schema, and changes here are refused.

- In the Studio, a proposed change shows the code to copy. Say who needs it: the developer of the website, who puts it into the schema file and deploys it.
- Everything else works as usual: content, terms, forms' settings, languages, modules.
- Do not take the schema over to get on with it. That is a decision about how the team works, and the person makes it.

## Several people at once

Someone may edit the same type. When a change is refused because the type changed since you read it, read it again, put your change on top and tell what the other change was.

Deeper: [Data integrity](../../../docs/guides/data-integrity.md), and the reference `live-schema-and-forms` of the skill `separe-admin`.
