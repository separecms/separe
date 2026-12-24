---
updated: 2026-12-24
---

# GraphQL

Read the content of a project with GraphQL, from a website, an app or a tool that speaks it. Separe makes the GraphQL schema from your content model, so there is nothing to write or deploy.

The API is read-only: it has no mutations and no subscriptions. It is an optional module, off by default.

**On this page**

- [Quick start](#quick-start)
- [GraphQL or GROQ](#graphql-or-groq)
- [What the schema has](#what-the-schema-has)
- [Lists, filters and order](#lists-filters-and-order)
- [References and page builders](#references-and-page-builders)
- [Images and files](#images-and-files)
- [Rich text](#rich-text)
- [Languages and sites](#languages-and-sites)
- [Drafts and releases](#drafts-and-releases)
- [Who sees what](#who-sees-what)
- [Next.js](#nextjs)
- [Types for your code](#types-for-your-code)
- [The query screen](#the-query-screen)
- [Limits](#limits)
- [Caching](#caching)
- [Agents](#agents)
- [Errors](#errors)

## Quick start

1. An instance admin turns on **GraphQL API** in **Server admin › Modules & plugins**. An organization or a project can turn it off for itself. In the demo it is on.
2. Send a query to the dataset's address:

   ```bash
   curl "$SEPARE/p/$PROJECT/v1/data/graphql/production" \
     -H 'content-type: application/json' \
     -d '{ "query": "{ allPost(limit: 2) { title slug } }" }'
   ```

   ```json
   { "data": { "allPost": [
     { "title": "How we label AI-assisted writing", "slug": "how-we-label-ai-assisted-writing" },
     { "title": "Hallo Welt", "slug": "hallo-welt" }
   ] } }
   ```

The published content of a public dataset needs no token. Everything else needs one with `content:read`, sent as `Authorization: Bearer <token>`.

The easiest place to write a query is the Studio: [the query screen](#the-query-screen) has a first query for your project, a list of the others and the whole schema.

## GraphQL or GROQ

Both read the same content, with the same tokens and the same rights. [GROQ](querying.md) is the language Separe is built on, and it can do more.

Choose **GraphQL** when:

- your team or your tools already use it: a GraphQL client, a gateway, a code generator;
- a page needs lists, single documents and the documents they refer to.

Choose **GROQ** when:

- a filter needs "or", a comparison of two fields, or a condition on a referenced document;
- you shape the result: new names, joined text, counts per item;
- you search with a score, or read several types in one list;
- an [agent](#agents) reads the content.

A website can use both. The SDK, live updates and visual editing work with GROQ.

## What the schema has

For a document type named `blogPost`, the schema has the type `BlogPost` and four queries:

- **`blogPost(id)`**: one document by its id.
- **`blogPostBySlug(slug)`**: one document by its slug, when the type has a slug field.
- **`allBlogPost`**: a list.
- **`blogPostCount`**: how many documents match.

A type with a single document, such as `siteSettings`, has one query with its name: `siteSettings`.

How the fields are mapped:

- **Text, dates, numbers and switches** are `String`, `Date`, `DateTime`, `Float` and `Boolean`. A slug is a `String`.
- **An object type of the schema**, such as `seo`, is a type of its own (`Seo`). An object written inside a type is named after its place: `Post_Details`.
- **Lists** are lists. A list with several kinds of items is a union.
- **System fields** are `_id`, `_type`, `_createdAt`, `_updatedAt` and `_rev`. `_url` is the path of the document on the website.
- **Rollups and formulas** are computed, as in GROQ. A relation read from the other side is a list.
- **Types that are the same in every project** start with `Separe`: `SepareImage`, `SepareLink`, `SepareGeopoint`.

Every value can be `null`: a document may be older than the field.

**What is left out.** Two types or two fields can get the same GraphQL name. Separe then leaves them out instead of guessing, and says which ones and why. The [schema route](../reference/http-api/querying.md#graphql), `separe graphql schema` and the **Schema** panel of the query screen show the list. Rename a type or a field to read it with GraphQL.

## Lists, filters and order

```graphql
{
  allPost(
    where: { publishedAt: { gte: "2025-01-01" }, title: { match: "a*" } }
    orderBy: [publishedAt_DESC]
    limit: 10
    offset: 0
  ) {
    title
    publishedAt
  }
  postCount(where: { publishedAt: { gte: "2025-01-01" }, title: { match: "a*" } })
}
```

- **`limit`** is 20 when you leave it out, and 100 at most. **`offset`** skips documents.
- **`orderBy`** takes up to 5 fields with `_ASC` or `_DESC`. Without it, the documents created last come first.
- **`where`** matches documents that meet every condition.

The conditions of a field depend on its type:

- **Text**: `eq`, `ne`, `in` and `match`. `match` finds whole words; end a word with `*` to find its beginning.
- **Numbers and dates**: `eq`, `ne`, `gt`, `gte`, `lt` and `lte`. Numbers also take `in`.
- **Switches**: `eq` and `ne`.
- **A reference**: `eq`, `ne` and `in`, with the id of the document.
- **A list of texts or references**: `has`, with one value or id.

`eq: null` finds documents without a value.

For "or", or a condition on the referenced document, use [GROQ](querying.md#listings).

## References and page builders

Follow a reference by asking for the fields of the document behind it:

```graphql
{
  allPost(limit: 3) {
    title
    author {
      role
      person {
        name
      }
    }
    categories(limit: 2) {
      title
      _url
    }
  }
}
```

- A list of references takes `limit` and `offset`, up to 100.
- A document that is missing, not published or not yours to read is `null`, or not in the list.

A list with several kinds of blocks, such as a page builder, is a union. Ask for each kind you render:

```graphql
{
  pageBySlug(slug: "about") {
    title
    sections {
      __typename
      ... on Page_Sections_RichText {
        content
      }
      ... on Page_Sections_Stats {
        items {
          value
          label
        }
      }
    }
  }
}
```

Blocks that an editor has hidden are not in the list.

## Images and files

An image has its address, its size and its alternative text:

```graphql
{
  allPost(limit: 3) {
    mainImage {
      url(width: 800, height: 450, fit: crop)
      alt
      width
      height
      placeholder
    }
  }
}
```

- **`url`** keeps the crop and the focal point of the editor. It takes `width`, `height`, `fit`, `format`, `quality` and `preset` ([Image URLs](images-and-media.md)).
- **`width`** and **`height`** are the size of the original.
- **`alt`** is the text of the field, else the one from the media library.
- **`placeholder`** is a tiny image to show while the real one loads.

Files, videos and audio have their `url` and what is known about them, such as `size` or `duration`.

## Rich text

Rich text is JSON in the [Portable Text](../reference/schema/media-and-rich-text.md) format, the same as in GROQ. Render it with a Portable Text component.

Links to documents have their `href`, and images inside the text their `url` and `alt`, so the text needs no second query.

## Languages and sites

Every query takes `locale`:

```graphql
{
  siteSettings(locale: "de") {
    tagline
  }
  allPost(locale: "de", limit: 5) {
    title
    _url
  }
}
```

- **Fields in several languages** come in that language, with the [fallbacks](localization.md) of the project. This also holds for everything below the query: referenced documents, links and image texts.
- **Types with a document per language** (posts in the demo): a list has the documents of that language. One document by id comes in its translation, when there is one.
- Without `locale`, you get the default language, and lists have the documents of every language.
- **`_translations`** lists a document in every language, for a language switch.

In a project with several [sites](multisite.md), `site` limits a query to the documents of one site.

## Drafts and releases

Send `perspective` next to the query, or add it to the address as `?perspective=drafts`:

```json
{ "query": "{ allPost { title } }", "perspective": "drafts" }
```

The perspectives are those of the query API: `published` (the default), `drafts`, `raw` and `release:<id>`. All but `published` need a token with `content:read`.

`"visibility": "public"` reads what a visitor without a token would get. Use it when your website sends a token, so nothing private reaches a page.

## Who sees what

The GraphQL schema is made for the caller. A private type, a private field or a type outside a token's rights is not in it: a query that names one gets the same error as for a type that does not exist.

**Reading the schema** needs a token with `content:read`. To let everybody read it, turn on **Public API description** in **Settings › API › Connections**. Queries of a public dataset work without either.

## Next.js

One function sends the query. Next.js keeps the answer until one of its tags is revalidated:

```ts
// lib/graphql.ts
const project = process.env.SEPARE_PROJECT_ID!
const endpoint = `${process.env.SEPARE_URL}/p/${project}/v1/data/graphql/production`

export async function graphql<T>(query: string, variables: Record<string, unknown> = {}, types: string[] = []): Promise<T> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.SEPARE_READ_TOKEN}` },
    body: JSON.stringify({ query, variables, visibility: 'public' }),
    cache: 'force-cache',
    next: { tags: types.map((type) => `separe:${project}:type:${type}`) },
  })
  const { data, errors } = await res.json()
  if (errors) throw new Error(errors[0].message)
  return data
}
```

A page names the document types it shows:

```tsx
// app/blog/[slug]/page.tsx
import { notFound } from 'next/navigation'
import { graphql } from '@/lib/graphql'

const POST = `
  query Post($slug: String!) {
    postBySlug(slug: $slug) {
      title
      excerpt
      mainImage {
        url(width: 1200)
        alt
      }
    }
  }
`

type Post = { title: string; excerpt: string | null; mainImage: { url: string; alt: string | null } | null }

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const { postBySlug: post } = await graphql<{ postBySlug: Post | null }>(POST, { slug }, ['post'])
  if (!post) notFound()
  return (
    <article>
      <h1>{post.title}</h1>
      {post.mainImage && <img src={post.mainImage.url} alt={post.mainImage.alt ?? ''} />}
      <p>{post.excerpt}</p>
    </article>
  )
}
```

The tags are the ones Separe's webhook handler revalidates after a publish: set it up as in [Next.js: cache tags and revalidation](frameworks/nextjs.md#cache-tags-and-revalidation).

For live updates and visual editing, use the [Next.js helpers](frameworks/nextjs.md) with GROQ.

## Types for your code

Write the schema to a file, and point your GraphQL code generator or your editor at it:

```bash
npx separe graphql schema --out schema.graphql
```

Run it again after a schema change. The command needs the project's address and a read token ([separe graphql](../reference/cli/content.md#graphql)).

The standard introspection query works too, with the same token.

## The query screen

Open **Query** in the sidebar's **Developer** section and choose **GraphQL** above the editor.

- **The editor** starts with a query of your project. Run it with **Run** or <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd>.
- **Queries** lists every query of the schema. Picking one puts it in the editor, or adds it to a query you have edited.
- **Schema** shows every type with its fields. Search it, or copy it as text.
- **Variables** is a JSON object with the values of the query's variables.
- **Dataset**, **Perspective**, the result and **Copy link** work as [for GROQ](querying.md#the-query-playground).

The schema and the result are the ones of your own rights.

## Limits

A query is checked before anything is read. One that asks for too much answers `400 graphql_too_complex`, with the limit and a hint.

- **Items of one list**: 100. Use `offset` for the next ones.
- **Length of a query**: 20,000 characters.
- **Levels of fields**: 12.
- **Fields**: 1,000. A fragment counts each time it is used.
- **Aliases**: 50.
- **Cost**: 100,000. The cost is the number of fields times the items of the lists they are in. For example, 10 fields of 100 posts cost 1,000, and 5 fields of 10 topics of each of these posts cost 5,000 more. A list without a `limit` inside a document counts as 10 items.

Then the limits of the query API apply: the work and the result size of one query, the rate limits, and the time budget of callers without a token ([Query limits](../self-hosting/performance-and-caching.md#query-limits)).

## Caching

One GraphQL request runs as one query, also when it follows references, and uses the same cache as GROQ. The same request again is answered from the cache until the content changes.

For a browser or a CDN to keep an answer, send the query with GET, without a token. The answer then has the cache headers and the purge tags of the query API ([Performance and caching](../self-hosting/performance-and-caching.md)).

## Agents

GROQ is the first choice for agents. The MCP tool `query` runs it, and the content model an agent reads is written for it.

An agent that works on a website with GraphQL can try its queries with `call_api`:

```json
{ "method": "POST", "path": "/p/<project>/v1/data/graphql/production", "body": { "query": "{ allPost(limit: 2) { title } }" } }
```

`GET` on the same address with `/schema` returns the schema as text.

## Errors

Errors come in the GraphQL format, with the code and the next step in `extensions`, and with a fitting HTTP status:

```json
{ "errors": [{
  "message": "Cannot query field \"titel\" on type \"Post\".",
  "locations": [{ "line": 1, "column": 13 }],
  "extensions": { "code": "graphql_invalid_query", "hint": "Check the operation against the schema: …" }
}] }
```

A request either works as a whole or fails as a whole: `data` and `errors` never come together. The codes are on [GraphQL error codes](../reference/http-api/error-codes/content-features.md#graphql-error-codes).
