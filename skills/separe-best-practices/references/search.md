# Site search

Separe has full-text search built in: ranked, typo tolerant, as you type, per language, with highlights and facets. A website calls it with `client.search`; there is no search service to run. The read rules are those of queries: without a token, the published, public documents of a public dataset. Form submissions are not in the index.

**Jump to:** [Search a site](#search-a-site) · [A search page](#a-search-page) · [Weights](#weights) · [Rules](#rules)

Docs: [Search](../../../docs/guides/search.md), the endpoint: [HTTP API: Search](../../../docs/reference/http-api/querying.md#search).

## Search a site

```ts
import { client } from '@/lib/separe'

// On the server: the read token never reaches the browser, and `visibility: 'public'` keeps the results public.
const result = await client.search<{ url: string | null }>(q, {
  token: process.env.SEPARE_READ_TOKEN,
  visibility: 'public',
  languages: [lang],              // the page's language
  site,                           // multisite: this site's documents
  types: ['post', 'page'],        // the types the site links to
  projection: '{"url": separe::url(_id, $lang, $site)}',
  params: { lang, site },
  facets: ['type'],
  page, pageSize: 10,
  cache: 'no-store',
})
// result.hits: [{ id, type, lang, title, score, highlights: [{ path, snippet }], document: { url } }]
// result.total (a lower bound when result.capped: show "1000+"), result.pages, result.facets.type,
// result.matched ('words' | 'typos' | 'substring' | 'none'), result.indexing (the index is being updated)
```

- Build links with `separe::url` in the `projection`, never by hand.
- `result.corrections` lists the typos it corrected: show "Results for …".
- `filter` (GROQ-lite, with `params`) narrows further, for example `publishedAt > $since`.

## A search page

`separe/search` has the helpers. The Next.js example has a complete page: `examples/next-site/app/[site]/[lang]/search/page.tsx`.

```tsx
import { highlightParts, readSearchParams, searchHref } from 'separe/search'

const state = readSearchParams(await searchParams)   // { q, page, types?, languages?, site?, terms? }
const next = searchHref('/search', { q: state.q, page: state.page + 1 })

// A snippet is HTML escaped with the matched words in <mark>: render it as text parts.
const Snippet = ({ snippet }: { snippet: string }) => <>{highlightParts(snippet).map((p, i) => (p.mark ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</>
```

- A plain `<form method="get">` with an input named `q` works without JavaScript, and every state has a URL.
- Mark result pages `noindex`.
- Search from the website's server with the read token and `visibility: 'public'`. Then the CMS sees one address, the server's, and does not limit searches per visitor: limit them per visitor in the route (the example's `lib/search-limit.ts`: 30 a minute per address).
- Without a token a search is anonymous: 120 a minute per address (an IPv6 /64 counts as one), totals and facet counts up to 1000 (`capped`), at most two facets. With a token, totals stop at 10,000 (`capped`), as far as pages reach. The example's page limits each visitor with or without a token, and shows a note on a `429`. From the browser, debounce as-you-type requests.

## Weights

Field weights live in the schema, as `options.search` (see the `schema` reference):

```ts
defineField({ name: 'excerpt', type: 'text', options: { search: { weight: 6 } } })   // 1–10
defineField({ name: 'seo', type: 'seo', options: { search: false } })                 // not searched
defineField({ name: 'sku', type: 'string', options: { search: true } })              // codes: only on request
```

Defaults: the title 10, other top-level strings 5, top-level text 2, rich text and nested fields 1. Deploy the schema (`npx separe schema deploy`); the server rebuilds its search index by itself.

## Rules

1. Search for text, query for structure: use `client.search` for what a visitor types, `client.fetch` for lists, filters and pages.
2. Pass the page's language and site, so results link to pages in that language on that site.
3. Never render a snippet with the HTML of a different source: use `highlightParts`, or insert the snippet as it comes (it is escaped).
4. Drafts need a token (`perspective: 'drafts'`); keep it on the server.
