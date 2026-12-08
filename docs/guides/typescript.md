---
updated: 2026-12-08
---

# TypeScript types

Generate TypeScript types for your website with `separe typegen`, the way Sanity TypeGen works. It writes one interface per document and object type of the schema. For every query you mark with `defineQuery()`, it also writes the type of its result, so `client.fetch(query)` returns that type instead of `any`.

**On this page**

- [1. Mark your queries](#1-mark-your-queries)
- [2. Generate the types](#2-generate-the-types)
- [3. Use them](#3-use-them)
- [How results are typed](#how-results-are-typed)
- [What the scanner understands](#what-the-scanner-understands)
- [For agents](#for-agents)

## 1. Mark your queries

`defineQuery()` from `separe` returns the query unchanged and keeps its literal type:

```ts
// lib/queries.ts
import { defineQuery } from 'separe'

const CARD = `_id, title, "slug": slug.current`

export const POSTS_QUERY = defineQuery(
  `*[_type == "post"] | order(publishedAt desc)[0...10]{ ${CARD}, "author": author->name }`,
)
export const POST_QUERY = defineQuery(
  `*[_type == "post" && slug.current == $slug][0]{ title, body, author->{ name, avatar } }`,
)
```

Fragments such as `CARD` are plain string constants of the same file, interpolated with `${NAME}`.

## 2. Generate the types

Run typegen in your site. It asks your Separe server for the types of the deployed schema, so deploy first when `separe.config.ts` changed. Add `--queries` with a glob of the files to scan:

```bash
# In the site: the schema deployed on the server of separe.config.ts
# (or SEPARE_URL and SEPARE_PROJECT_ID)
npx separe schema deploy
npx separe typegen --queries 'lib/**/*.ts' --queries 'app/**/*.tsx' \
  --out lib/separe.types.ts

# A named server (content:read token)
npx separe typegen --url https://cms.example.com --project 7cr5wa0e \
  --token "$SEPARE_READ_TOKEN" \
  --queries 'lib/**/*.ts' --out lib/separe.types.ts
```

The type generator is part of the server package. Where `@separecms/server` is installed, typegen reads the local `separe.config.ts` instead, like `sanity typegen`, with no running server and no token. It also reads a schema file there:

```bash
npm install --save-dev @separecms/server

# The schema of ./separe.config.ts
npx separe typegen --queries 'lib/**/*.ts' --out lib/separe.types.ts

# A schema file
npx separe typegen --schema separe.schema.json --queries 'src/**/*.ts' \
  --out src/separe.types.ts
```

Run it after schema changes and when queries change. A `typegen` script next to `dev` does that, as in [`examples/next-site/package.json`](../../examples/next-site/package.json):

```json
{
  "scripts": {
    "typegen": "separe typegen --queries 'lib/**/*.ts' --out lib/separe.types.ts"
  }
}
```

Let the CLI read the variables itself, rather than writing `--project $SEPARE_PROJECT_ID` in the script. The shell expands `$SEPARE_PROJECT_ID` before the CLI has loaded the file. The `separe` CLI loads `./.env.local` and then `./.env`, and the first value wins, as in Next.js. Or it loads only the file `SEPARE_ENV_FILE` names ([CLI: running the CLI](../reference/cli.md#running-the-cli)). So the script needs no other flag.

### Which schema

With the `separe` package alone, the schema is always the one deployed on the server:

- **`--url` / `--project`** name the server. They default to the `api` block and `projectId` of `separe.config.ts`, then `SEPARE_URL` and `SEPARE_PROJECT_ID`.
- When `separe.config.ts` has a `schema`, typegen says on stderr that the types come from the server. Deploy in the same step, so the types match the code.

Where `@separecms/server` is installed ([why](../reference/cli.md#the-engine-is-not-in-the-separe-package)):

- Without `--url`, `--project` or `--schema`, typegen uses a `separe.config.ts` (or `.mts`, `.mjs`, `.js`, `.json`) in the current directory that has a `schema`.
- **`--schema`** reads a JSON file.

Types from the local config match what `separe schema deploy` sends.

### Details

- **`--queries`** may be repeated. Quote the glob so the shell does not expand it. `'**/*.{ts,tsx,js,jsx,mjs,mts}'` scans every JS/TS file. `node_modules`, `.next`, `dist`, `build` and the output file are skipped.
- **Errors.** A `defineQuery()` the scanner cannot read is printed as `typegen: <file>:<line>: <reason>`. The command exits with code 1 after writing the rest.
- **Against a server**, the CLI sends the queries to the typegen route ([For agents](#for-agents), [HTTP API](../reference/http-api/schema-and-structure.md#schema)). `--token` defaults to `SEPARE_READ_TOKEN` (or `SEPARE_TOKEN`), from the environment, `./.env.local` or `./.env`.
- **Limits.** A query may be at most 100 KB after its fragments are inserted, and the scanner reports longer ones. The server takes at most 500 queries of at most 10 KB each per request.

### What it writes

The output contains:

- the schema interfaces;
- the values of built-in field types: `SepareImage`, `SepareFile`, `SepareVideo`, `SepareAudio` (with `SepareAudioChapter` and `SepareAudioTranscript`), `SepareLink`, `SepareEmbed`, `SepareCode`, `SepareTable`, `SepareGallery` and `SepareUserRef`. A [Notion-style type](notion-style-pages.md#built-in-fields) gets its `icon` and `cover` fields like any other field;
- [rollups and formulas](notion-style-pages/connected-pages.md#rollups-and-formulas) as read-only, optional values of their kind, such as `readonly openTasks?: number | null`. They are computed, never stored: a query that wants them projects their `groq`;
- one `<Name>Result` per query, named after the variable (`POSTS_QUERY` → `PostsQueryResult`);
- a `SepareQueries` map.

Each schema type's interface is its name in PascalCase: `post` becomes `Post`. A type named like one of the file's own declarations gets a `Schema` prefix, so no name is declared twice:

- the names: `Locale`, `Localized`, `Reference`, `Slug`, `ImageCrop`, `ImageHotspot`, `PortableTextSpan`, `PortableTextBlock`, `DocumentBase`, `SiteId`, `AllDocuments`, `DocumentType`, `FormSubmissions` and `CountryCode`;
- an object type `slug` is written as `SchemaSlug`, a document type `locale` as `SchemaLocale`;
- query result types use the same names.

```ts
/** lib/queries.ts:6 POSTS_QUERY */
export type PostsQueryResult = Array<{
  _id: string
  title: string
  slug: string
  author: string | null
}>

declare module "separe" {
  interface SepareQueries {
    "*[_type == \"post\"] | order(publishedAt desc)[0...10]{ _id, title, \"slug\": slug.current, \"author\": author->name }": PostsQueryResult
  }
}
```

## 3. Use them

```ts
import { client } from '@/lib/separe'
import { POSTS_QUERY, POST_QUERY } from '@/lib/queries'

const posts = await client.fetch(POSTS_QUERY)           // PostsQueryResult
const post = await client.fetch(POST_QUERY, { slug })   // PostQueryResult (… | null)

// With separe/next/live
const { separeFetch } = defineLive({ client })
const same = await separeFetch({ query: POSTS_QUERY })  // PostsQueryResult
```

The `declare module "separe"` block types the SDK as long as the generated file is part of your TypeScript project (inside `include`).

- A query typegen has not seen returns `any`. That is a new query before the next run, or a `string` built at runtime.
- `client.fetch<MyType>(query)` with an explicit type still works and wins.
- For your own wrappers, take the query as `Q extends TypedQuery` and return `SepareQueries[Q]`. The [Next.js example](../../examples/next-site/lib/separe.ts) does this in `fetchContent()`.

**Forms.** The generated file also has one `<Name>Submission` interface per form, with the values the website sends. Required fields are required, files are `Blob`, and site-scoped forms have `_site`. Typegen adds them to `SepareForms`, so `client.forms.submit('contact', values)` checks `values` ([Submit with types](forms.md#submit-with-types)). Typegen writes the `SepareForms` block only when the project's `package.json` depends on `separe`. A generated file copied into a project without the package still type-checks.

## How results are typed

The inference reads the query with the content model. It follows GROQ semantics, so `null` appears wherever the query can produce it.

- **`*[_type == "post"]`, `_type in [...]`, `||`, `!`**: the matching document types (`Array<Post>`). Filters that say nothing about `_type` keep every type.
- **`[0]`, `[-1]`**: the element or `null`. Slices and `| order()` keep the array.
- **`{ a, "b": expr, ... }`, `...`**: an object type. A spread copies the fields of the document or object.
- **`ref->`, `refs[]->`, `ref->name`**: the referenced types from the field's `to`, or `null`.
- **Optional fields**: `T | null`. Only `validation: { required: true }` fields are non-null.
- **Localized fields**: `Localized<T>`. `separe::locale(field, $lang)` and `field.en` give `T | null`.
- **`_type == "hero" => {...}`, `select(_type == "hero" => …)`**: decided per member type, so page builder sections get one object type each. Conditions about other fields make the keys optional.
- **`coalesce(a, b)`**: non-null as soon as one argument is never null.
- **`count()`, `math::sum()`, `now()`**: `number`, `number`, `string`. Other functions are typed as documented in the [reference](../reference/groq-lite.md#functions).
- **`| score(...)`**: adds `_score: number`.
- **`$param`, unknown functions, fields of types the schema cannot describe**: `unknown`.

Queries that do not parse become `unknown`, with the parse error in the comment above the type.

## What the scanner understands

The scanner is a small tokenizer, not the TypeScript compiler, so the query text must be written down.

Understood:

- `defineQuery('…')`, `defineQuery("…")` and `` defineQuery(`…`) `` with the usual escapes.
- `` `…${NAME}…` `` where `NAME` is a `const` of the same file. It may hold a string, a template of the same kind, or another `defineQuery()`.
- The type name comes from `const NAME = defineQuery(...)`. An unnamed call gets `Query<n>Result`.

Not understood, and reported: a variable as the argument, `${expression}` other than a name, constants imported from another file.

Fragments interpolated with `${}` must themselves be string literals or templates without other expressions. Then TypeScript also computes the literal type of the query. Otherwise `client.fetch` falls back to `any` for that query.

## For agents

- **HTTP** (`content:read`): the answer has each query's result type. `file: true` adds the whole TypeScript file.

  ```http
  POST /v1/projects/:projectId/schema/typescript/queries
  Content-Type: application/json

  { "queries": [{ "name": "POSTS_QUERY", "query": "…" }], "file": true }
  ```

- **MCP**: `call_api` on the same route ([MCP tools](../reference/mcp-tools.md)). `get_schema { format: "typescript" }` returns the schema interfaces only.

- **Skill**: the `separe-best-practices` [agent skill](../getting-started/connect-an-agent.md#4-install-the-skills) runs typegen after it writes queries (its `typegen` reference). The plugin has a `/separe-typegen` command.
