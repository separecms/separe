# Typegen: TypeScript types for schema and queries

`npx separe typegen` writes one interface per document and object type and, for every query marked with `defineQuery()`, the type of its result. `client.fetch(QUERY)` then returns that type instead of `any`, the way Sanity TypeGen works. It asks the Separe server for the types of the deployed schema, so deploy the schema first.

**Jump to:** [Workflow](#workflow) · [Mark queries](#mark-queries) · [Generate](#generate) · [Use the types](#use-the-types) · [What the scanner reads](#what-the-scanner-reads) · [How results are typed](#how-results-are-typed) · [Common mistakes](#common-mistakes)

Docs: [TypeScript types](../../../docs/guides/typescript.md).

## Workflow

1. Write or change a query with `defineQuery()`, or change the schema.
2. `npx separe typegen --queries 'lib/**/*.ts' --queries 'app/**/*.{ts,tsx}' --out lib/separe.types.ts`.
3. Read the result types it generated. `unknown`, or a union of every document type, means the query lacks a `_type` filter or reads a field the schema does not have: fix the query, not the type.
4. Type-check the site.

Run it after every schema or query change, ideally as a `package.json` script next to `dev`. After a schema change run it right after `schema deploy`: it reads the deployed schema, so types generated before the deploy describe the old one.

```json
{ "scripts": { "typegen": "separe typegen --queries 'lib/**/*.ts' --out lib/separe.types.ts" } }
```

## Mark queries

```ts
// lib/queries.ts
import { defineQuery } from 'separe'

const CARD = `_id, title, "slug": slug.current`

export const POSTS_QUERY = defineQuery(`*[_type == "post"] | order(publishedAt desc)[0...10]{ ${CARD}, "author": author->name }`)
export const POST_QUERY = defineQuery(`*[_type == "post" && slug.current == $slug][0]{ title, body, author->{ name, avatar } }`)
```

`defineQuery()` returns the query unchanged and keeps its literal type. The result type is named after the variable: `POSTS_QUERY` becomes `PostsQueryResult`.

## Generate

```bash
# The schema deployed on the server (the api block of separe.config.ts, or SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN)
npx separe schema deploy
npx separe typegen --queries 'lib/**/*.ts' --queries 'app/**/*.tsx' --out lib/separe.types.ts

# A named server (content:read token)
npx separe typegen --url https://cms.example.com --project i7598nwo --queries 'lib/**/*.ts' --out lib/separe.types.ts
```

- The type generator is part of the server package (`separe >=0.62`: the `separe` package is the MIT client and has no engine). Only where `@separecms/server` is installed (a server project) does `separe typegen` read the local `separe.config.ts` or `--schema separe.schema.json` without a server. Otherwise it stops with `server_only` and says so.

- Quote the globs so the shell does not expand them. `--queries` may repeat. `node_modules`, `.next`, `dist`, `build` and the output file are skipped.
- A `defineQuery()` it cannot read is printed as `typegen: <file>:<line>: <reason>`; the command writes the rest and exits `1`.
- In a script or an agent, add `--json`: it prints `{ file, source, queries, files, issues }` instead of the text (the issues are in `issues`, not on standard error).
- Let the CLI read `.env.local` itself; do not write `--project $SEPARE_PROJECT_ID` into a script (the shell expands it first).

## Use the types

The generated file ends with `declare module "separe" { interface SepareQueries { … } }`. As long as the file is inside the TypeScript project's `include`:

```ts
const posts = await client.fetch(POSTS_QUERY)            // PostsQueryResult
const post = await client.fetch(POST_QUERY, { slug })    // PostQueryResult (… | null)
const same = await separeFetch({ query: POSTS_QUERY })   // Next.js (defineLive from separe/next/live): PostsQueryResult
```

Incorrect: a hand-written result type that drifts from the query.

```ts
type Post = { title: string; slug: string }
const posts = await client.fetch<Post[]>(`*[_type == "post"]{ title, "slug": slug.current }`)
```

Correct: let typegen infer it.

```ts
const POSTS_QUERY = defineQuery(`*[_type == "post"]{ title, "slug": slug.current }`)
const posts = await client.fetch(POSTS_QUERY)
```

- Wrappers: take the query as `Q extends TypedQuery` and return `SepareQueries[Q]` (both exported by `separe`); the data modules in the framework references do this.
- An explicit `client.fetch<MyType>(query)` still wins; a query built at runtime returns `any`.
- **Forms:** the file also declares one `<Name>Submission` per form and registers it on `SepareForms`, so `client.forms.submit('contact', values)` checks `values` ([forms](forms.md)). That block is written only when the project's `package.json` depends on `separe`.

## What the scanner reads

The scanner is a tokenizer, not the TypeScript compiler. It understands:

- `defineQuery('…')`, `defineQuery("…")` and `` defineQuery(`…`) ``;
- `${NAME}` where `NAME` is a `const` string, template or `defineQuery()` **of the same file**;
- the type name from `const NAME = defineQuery(...)`.

Not understood (reported with file and line): a variable as the argument, `${expression}` other than a name, constants imported from another file. Keep fragments in the file that uses them.

## How results are typed

| Query part | Type |
|---|---|
| `*[_type == "post"]` | `Array<Post>`; without a `_type` filter, every type |
| `[0]` | The element or `null` |
| `{ a, "b": expr }`, `...` | An object type |
| `ref->`, `refs[]->` | The referenced types, or `null` |
| Optional fields | `T \| null` (only `validation: { required: true }` fields are non-null) |
| Localized fields | `Localized<T>`; `separe::locale(field, $lang)` gives `T \| null` |
| `_type == "hero" => {...}` | One object type per page builder member |
| `coalesce(a, b)` | Non-null once one argument is never null |
| `$param`, unknown functions | `unknown` |
| A rollup or formula field | `readonly name?: T \| null` on the document type; it is computed, so project its `groq` (from the schema) to get a value |

## Common mistakes

| Symptom | Cause and fix |
|---|---|
| `client.fetch` returns `any` | The query is not wrapped in `defineQuery`, the file is outside `--queries`, or the generated file is outside the TypeScript `include`. |
| Every field is `T \| null` | That is GROQ semantics: mark fields `required` in the schema, or use `coalesce()`. |
| Types are stale after a schema change | `npx separe schema deploy`, then typegen again: the deployed schema is the source. |
| `typegen: … imported constant` | Move the fragment into the same file, or inline it. |
