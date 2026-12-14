---
updated: 2026-12-08
---

# SDK: client

The HTTP client of the `separe` package: its configuration, every method, feeds, profiles, request tags, missing dictionary keys, releases and forms, and scripts that use the management API.

Installation, every entry point with its exports, and errors are on the [SDK reference](../sdk.md).

**On this page**

- [Client](#client)
- [Scripts and the management API](#scripts-and-the-management-api)

## Client

```ts
import { createClient } from 'separe'

const client = createClient({
  apiHost: 'https://cms.example.com',
  projectId: '38mtb72w',
  dataset: 'production',
  apiVersion: '2026-11-01',
  useCdn: true,
})
```

### ClientConfig

| Option | Type | Default |
|---|---|---|
| `apiHost` | string | required |
| `useProjectHostname` | boolean | `false` |
| `projectId` | string | required |
| `dataset` | string | required |
| `apiVersion` | string | `2026-11-01` |
| `token` | string | – |
| `useCdn` | boolean | `false` |
| `mediaUrl` | string | – |
| `perspective` | string or string[] | `published` |
| `stega` | boolean or object | off |
| `fetch` | function | `globalThis.fetch` |
| `requestTagPrefix` | string | – |
| `maxRetries` | number | `3` |
| `retryDelay` | function | 250 ms, doubling |
| `clientName` | string | `separe-js/<version>` |

- **`apiHost`**: server origin, for example `https://cms.example.com`. Requests go to `<apiHost>/p/<projectId>/v<apiVersion>/…`.
- **`useProjectHostname`**: send requests to the project host `https://<projectId>.<apiHost's host>/v<apiVersion>/…`. `apiHost` is then the base domain, such as `https://api.example.com`.
  - It needs a server with project hosts on ([Project hosts](../../self-hosting/project-hosts.md)).
  - `projectId` must be a valid host name label, or `createClient` throws.
  - Image and video URLs built from references use the project host too.
  - `projectApiBase(config)` returns the base URL a config produces.

  ```ts
  const client = createClient({
    apiHost: 'https://api.example.com',
    useProjectHostname: true,
    projectId: 'w9zcn2uw',
    dataset: 'production',
  })
  ```

- **`apiVersion`**: sent as the `vYYYY-MM-DD` path segment.
- **`token`**: bearer token. Keep it server-side.
- **`useCdn`**: allow HTTP caching of GET queries. Ignored when a token is set or the perspective is not `published`.
- **`mediaUrl`**: the media host the server builds asset URLs on (its `SEPARE_MEDIA_URL`, for example `https://cdn.example.com`). `createImageUrlBuilder(client)` builds image URLs on it ([Where the URL points](media-and-rich-text.md#where-the-url-points)).
- **`perspective`**: the default perspective for `fetch`: `published` \| `drafts` \| `raw` \| `release:<id>` \| `<id>,drafts` \| string[].
  - A stack such as `['<releaseId>', 'drafts']` or `'<releaseId>,drafts'` lays releases over drafts over published. The string form is the one the Studio's preview sends.
  - The `Perspective` type accepts both.
- **`stega`**: `true`, or `{ enabled, studioUrl?, filter?, published? }`. It encodes each prose string's source field into the string as invisible characters, for [visual editing](../../guides/visual-editing.md#stega-and-stegaclean).
  - It applies only outside the `published` perspective, unless `published: true`.
  - The client then requests `resultSourceMap`.
  - Strip it with `stegaClean()`.
- **`fetch`**: a custom fetch implementation.
- **`requestTagPrefix`**: the first part of every request's tag. See [Request tags](#request-tags).
- **`maxRetries`**: how often a read is sent again after it failed on the way. `0` turns it off.
  - Retried: a `GET` or `HEAD` that got no answer (no connection, a reset), or the answer `502`, `503` or `504`. A `429` is retried when its `Retry-After` is at most 5 seconds.
  - Never retried: writes (mutations, actions, uploads, form submissions), an aborted request, and answers that will not change (`400`, `401`, `403`, `404`, `500`).
  - The Next.js helpers `separe/next/seo` and `separe/next/geo` retry the same way, with the client's setting.
  - The live stream reconnects on its own.
- **`retryDelay`**: `(attempt) => milliseconds`, the wait before retry 1, 2, …. Default: 250 ms, doubling up to 4 s, with jitter.
- **`clientName`**: the `X-Separe-Client` header, `<name>/<version>`. See [Request tags](#request-tags).

### Methods

```ts
fetch<Q extends TypedQuery>(query: Q, params?: QueryParams, options?: QueryOptions): Promise<SepareQueries[Q]>
fetch<R>(query: string, params?: QueryParams, options?: QueryOptions): Promise<R>
fetch<R>(query: string, params: QueryParams | undefined, options: QueryOptions & { filterResponse: false }): Promise<RawQueryResponse<R>>
getDocument<T>(id: string, options?: { token?: string; signal?: AbortSignal }): Promise<T | undefined>
getDocuments<T>(ids: string[], options?): Promise<Array<T | null>>
getBacklinks(id: string, options?: { perspective?, types?, limit?, cursor?, includeTree? }): Promise<Backlinks>
search<D>(q: string, options?: SearchOptions): Promise<SearchResult<D>>
mutate(mutations: Mutation | Mutation[] | Patch | Transaction, options?: MutateOptions): Promise<MutationResult>
create(doc, options?) · createOrReplace(doc, options?) · createIfNotExists(doc, options?)   // like @sanity/client
delete(id | ids | { query, params }, options?) · patch(selection, operations?): Patch · transaction(mutations?): Transaction
action(actions: Action | Action[], options?: ActionOptions): Promise<ActionResult>
createVersion(args, options?) · discardVersion({ publishedId, releaseId? }, purge?, options?) · replaceVersion(args, options?) · unpublishVersion({ publishedId, releaseId }, options?)
assets.upload(kind: 'image' | 'file', body: Blob | ArrayBuffer | Uint8Array, options?: UploadOptions): Promise<SanityDocumentLike & { url: string }>
dictionary(locale?: string, options?: { prefix?, token?, cache?, next?, signal? }): Promise<DictionaryResponse | DictionaryBundle>
live.events(options?: LiveEventsOptions): LiveEventStream
forms.submit(name, values: SepareForms[name] | FormData, options?: SubmitFormOptions): Promise<{ ok: true; id: string; replayed? }>
registerDictionaryKeys(keys, options?): Promise<{ dryRun, lang, created, existing }>   // see Missing dictionary keys
routes.resolve(path, options?) · routes.urls(id) · routes.urlsFor(ids) · routes.list() · routes.sitemap({ page, host }) · routes.sitemapPages() · routes.sitemapXml({ base }) · routes.config() · routes.redirects({ site })
feeds.list({ site, lang, scope, path }) · feeds.fetch({ path } | { format, type | term | author, lang } | { custom, format }) · feeds.get(…) · feeds.custom(name)   // see Feeds
releases.getAll({ state? }) · releases.get({ releaseId }) · releases.getDocuments({ releaseId }) · releases.create({ releaseId?, metadata })
releases.edit({ releaseId, patch }) · releases.publish|archive|unarchive|unschedule|delete|revert({ releaseId }) · releases.schedule({ releaseId, publishAt })
schedules.list({ documentId?, state? }) · schedules.create({ documentId, at, action?, timezone? }) · schedules.cancel({ scheduleId })
profiles.list(options?) · profiles.get(idOrSlug, options?) · profiles.content(idOrSlug, options?)   // see Profiles
withConfig(partial: Partial<ClientConfig>): SepareClient
config(): ClientConfig
```

#### fetch

**`fetch`** runs a GROQ-lite query and returns `result`.

```ts
const posts = await client.fetch<{ title: string; slug: string }[]>(
  '*[_type == "post"] | order(publishedAt desc)[0...10]{ "title": separe::locale(title, $lang), "slug": slug.current }',
  { lang: 'en' },
)

const raw = await client.fetch('count(*[_type == "post"])', {}, { filterResponse: false })
// { query: 'count(*[_type == "post"])', result: 6, ms: 0.14, cacheTags: ['separe:38mtb72w:type:post'] }
```

- Parameters are JSON-encoded.
- A query whose GET URL would be 8192 characters or longer is sent as POST. POST responses are never cached.

`QueryOptions`:

- **`perspective`**: overrides the client perspective.
- **`token`**: overrides the client token for this call.
- **`signal`**: an `AbortSignal`.
- **`cache`**: the `RequestCache` passed to `fetch`. When neither `cache` nor `next` is given and the request is not cacheable, the client sends `cache: 'no-store'`.
- **`next`**: `{ revalidate?, tags? }`, passed to Next.js' `fetch`.
- **`filterResponse`**: `false` returns the whole body `{ query, result, ms, cacheTags, resultSourceMap? }`.
- **`stega`**: `false` turns it off for this call, `true` on. An object overrides parts of the client's `stega`.
- **`resultSourceMap`**: ask for the [content source map](../../guides/visual-editing.md#content-source-maps). Read it with `filterResponse: false`.
- **`tag`**: the [request tag](#request-tags) of this call, after `requestTagPrefix`. `null` sends no tag.
- **`visibility`**: `'public'` reads what an anonymous caller reads, whatever the token may read. The token only identifies the caller, so the call does not spend the anonymous query budget. For public pages.

**`defineQuery(query)`** returns the query unchanged, with its literal type.

```ts
import { defineQuery } from 'separe'
export const POSTS_QUERY = defineQuery('*[_type == "post"]{ title, "slug": slug.current }')
const posts = await client.fetch(POSTS_QUERY) // PostsQueryResult after `separe typegen --queries`
```

- `separe typegen --queries` finds these calls and writes the result types into the `SepareQueries` interface (module augmentation).
- So `client.fetch(QUERY)` and `separeFetch({ query: QUERY })` return the inferred type. Other queries stay `any`.
- `TypedQuery` is `keyof SepareQueries`. See [TypeScript types](../../guides/typescript.md).

**`getDocument` / `getDocuments`** fetch by full id through `/data/doc`. Without a token, only published documents of public datasets are returned. Missing ids become `undefined` / `null`. `getDocuments` takes any number of ids: it asks in groups of 100, and sends a group by POST when its URL would reach 8192 characters.

**`getBacklinks(id)`** lists the documents that point at a document, and how: `{ id, total, next, backlinks: [{ id, type, title, icon, status, updatedAt, via }] }`. `via` names the reference field, the mention or link in rich text (with a snippet), or a note's relation property ([Backlinks](../http-api/documents.md#backlinks)). Without a token it answers with the published, public documents of a public dataset, so a website can show "pages that link here". Pass `cursor: next` for the next page.

```ts
const { backlinks } = await client.getBacklinks('handbook-alt-text', { types: ['handbook'] })
```

**`search(q, options)`** runs a [full-text search](../../guides/search.md). It resolves to:

```text
{ query, perspective, matched, corrections?, capped?,
  hits: [{ id, type, lang, title, score, updatedAt, highlights: [{ path, snippet }], document? }],
  page, pageSize, total, pages, sort, order, facets?, indexing?, ms }
```

Options: `types`, `languages` (or `language`), `site`, `terms`, `perspective`, `visibility`, `facets`, `filter`, `projection`, `params`, `typos`, `page`, `pageSize`, `sort` (`relevance`, `updatedAt`, `title`), `order`, `token`, `signal`, `cache`, `next`, `tag`.

- Without a token it searches the published, public documents of a public dataset, and with `useCdn` the request may be cached like a query. Anonymous totals stop at 1000 (`capped: true`: show "1000+"), totals with a token at 10,000.
- On a website's server, pass the read token and `visibility: 'public'`: public documents only, whatever the token reads. Limit searches per visitor in the route ([Search](../../guides/search.md#search-from-a-website)).
- Short requests are a GET, long ones a POST ([Search](../http-api/querying.md#search)).

```ts
const { hits, total } = await client.search<{ url: string }>('harbor lights', {
  token: process.env.SEPARE_READ_TOKEN,
  visibility: 'public',
  languages: ['en'],
  site: 'main',
  projection: '{"url": separe::url(_id, $lang, $site)}',
  params: { lang: 'en', site: 'main' },
})
```

**`separe/search`** has the helpers of a search page:

- `readSearchParams(searchParams, defaults?)` turns `?q=&page=&type=&language=&site=&term=` into `client.search` options.
- `searchHref(path, state)` builds the URL of a facet or a page.
- `highlightParts(snippet)` splits a snippet into `{ text, mark }` parts, so you render the marks without HTML.
- `snippetText(snippet)` drops the marks.

#### Writing

**`mutate`** sends [mutations](../mutations-and-actions.md#mutations): mutation objects, a `Patch` or a `Transaction`.

- `MutateOptions`: `dryRun`, `strict`, `transactionId`, `returnDocuments`, `token`, `signal`.
- It resolves to the full result. `results` always lists every touched id. `documents` holds the written documents with `returnDocuments`, and on dry runs.

  ```text
  { transactionId, dryRun, results: [{ id, operation }], validation: [{ id, valid, errors, warnings }], documents? }
  ```

**Write helpers** sit on top of `mutate`, with the option names and return shapes of `@sanity/client`. `validation` and `dryRun` stay in the id results.

- **`create(doc)`, `createOrReplace(doc)`, `createIfNotExists(doc)`**: resolve to the written document. With `returnDocuments: false`, to `{ transactionId, results, documentId, … }`.
- **`patch(selection, operations?)`** returns a `Patch`. Then `.commit()` resolves to the patched document, or all of them (an array) for a list of ids or a query. Options: `returnFirst`, `returnDocuments`.
- **`transaction(mutations?)`** returns a `Transaction`. Then `.commit()` resolves to `{ transactionId, results, documentIds, … }`. With `returnDocuments: true`, to the documents. Option: `returnFirst`.
- **`delete(id | ids | { query, params })`**: resolves to `{ transactionId, results, documentIds, … }`.

Every write takes `dryRun`, `strict`, `transactionId`, `token` and `signal`. `create` needs `_type`, and `createOrReplace` and `createIfNotExists` need `_id`. A missing one is thrown before any request.

**`Patch` methods:**

- `set(attrs)`, `setIfMissing(attrs)`, `unset(paths)`, `inc(attrs)`, `dec(attrs)`;
- `insert('before' | 'after' | 'replace', selector, items)`;
- `append(selector, items)`, which is `insert('after', selector + '[-1]')`;
- `prepend(selector, items)`, which is `insert('before', selector + '[0]')`;
- `ifRevisionId(rev)`: 409 `revision_mismatch` when the document changed;
- `serialize()`, `reset()`, `clone()`, `commit(options?)`.

One insert per patch. There is no `diffMatchPatch` and no `splice`.

**`Transaction` methods:** `create`, `createOrReplace`, `createIfNotExists`, `delete(id)`, `patch(patch)`, `patch(id, (p) => p.set(…))`, `patch(id, { set: … })`, `transactionId(id?)`, `serialize()`, `reset()`, `commit(options?)`.

```ts
const writer = client.withConfig({ token: process.env.SEPARE_WRITE_TOKEN })

const doc = await writer.create({
  _type: 'testimonial', _id: 'drafts.quote-3', quote: 'Great.', name: 'Eva',
})
await writer
  .patch('drafts.quote-3')
  .set({ rating: 5 })
  .setIfMissing({ tags: [] })
  .append('tags', ['home'])
  .commit()
const { documentIds } = await writer
  .transaction()
  .createIfNotExists({ _id: 'settings', _type: 'siteSettings', title: 'Acme' })
  .patch('settings', (p) => p.inc({ visits: 1 }))
  .delete('drafts.old-quote')
  .commit({ dryRun: true })
```

**`action`** sends [actions](../mutations-and-actions.md#actions) with Sanity's action names. The `Action` type lists each one's fields. `ActionOptions`: `dryRun`, `strict`, `returnDocuments`, `transactionId`, `token`, `signal`.

- `sanity.action.document.create`, `.edit`, `.publish`, `.unpublish`, `.discard`, `.delete`;
- `sanity.action.document.version.create`, `.discard`, `.replace`, `.unpublish`;
- the `sanity.action.release.*` actions;
- Separe's `separe.action.document.duplicate`, `.restore`, `.translate`, `.visibility` and `separe.action.release.revert`.

```ts
await writer.action([
  {
    actionType: 'sanity.action.document.create',
    publishedId: 'quote-4',
    attributes: { _type: 'testimonial', quote: 'Great.', name: 'Eva' },
  },
  { actionType: 'sanity.action.document.publish', publishedId: 'quote-4' },
])
```

The examples use the `testimonial` type that the [HTTP API reference](../http-api/schema-and-structure.md#schema) adds to the demo project.

**Version helpers** run the version actions. Without `releaseId` they work on the draft (`drafts.<id>`). With one, they work on the release version (`versions.<releaseId>.<id>`).

- **`createVersion`** runs `sanity.action.document.version.create`: from a document, or a copy of `baseId`. A document with a version `_id` needs no `publishedId`.

  ```text
  createVersion({ document, publishedId, releaseId? })
  createVersion({ baseId, publishedId, releaseId?, ifBaseRevisionId? })
  ```

- **`discardVersion({ publishedId, releaseId? }, purge?)`** runs `sanity.action.document.version.discard`.
- **`replaceVersion({ document, publishedId?, releaseId? })`** runs `sanity.action.document.version.replace`.
- **`unpublishVersion({ publishedId, releaseId })`** runs `sanity.action.document.version.unpublish`: unpublish the document when the release is published.

#### Assets

**`assets.upload`** uploads raw bytes and returns the asset document. `UploadOptions`: `filename`, `contentType` (defaults to the Blob's type), `altText`, `title`, `signal`.

```ts
const file = new Blob([await readFile('team.jpg')], { type: 'image/jpeg' })
const asset = await writer.assets.upload('image', file, { filename: 'team.jpg', altText: 'Our team' })
// asset._id is "image-<sha1>-<w>x<h>-jpg"; a plain asset id is accepted as an image field value
// the edit action creates the draft from the published document when there is none yet
await writer.action({
  actionType: 'sanity.action.document.edit',
  publishedId: 'hello-world',
  patch: { set: { mainImage: { asset: asset._id } } },
})
```

- `altText` is stored on the asset. An image field whose `alt` is empty inherits it, and a required `alt` (like the demo post's `mainImage`) is met by it. Set the field's `alt` only to say something else in this document.
- Read the resolved text with `separe::imageAlt(mainImage, $lang)` ([Alt text](../../guides/images-and-media/images.md#alt-text)).
- Uploading bytes that are already in the library returns that asset, and fills its title and alt text where they are empty.

#### Dictionary and routes

**`dictionary`** reads the [UI dictionary](../../guides/localization.md#ui-dictionary).

- With a locale, it returns `{ locale, tag, dir, chain, messages, fallbacks, missing }`, resolved with the language's fallback chain.
- Without one, it returns every entry in every language.

**`routes.*`** are described in [URLs and routing](../../guides/urls-and-routing.md#reference). `routes.redirects({ site })` returns a site's managed redirects, from its routing snapshot (`routes.config({ site })`).

The root entry also exports the pure helpers behind them. They have no dependencies and are edge-safe.

- **`createTranslator(messages, { locale, onMissing?, report? })`**: `t(key, params?, fallback?)` over resolved messages, with `t.has(key)`.
  - A missing key returns the fallback formatted with `params`, or the key.
  - It calls `onMissing(key, { fallback, params })`.
  - With `report`, it registers the key ([below](#missing-dictionary-keys)).
- **`createMissingKeyReporter(options)`**: batches missing keys and registers them in the dictionary ([below](#missing-dictionary-keys)).
- **`formatMessage(message, params, locale)`**: `{name}` placeholders, plural forms by `params.count` with `Intl.PluralRules(locale)` (`zero` wins for 0), and numbers with `Intl.NumberFormat`.
- **`compileRedirects(list)`, `matchRedirect(compiled, { path, site?, lang? })`, `redirectLoops(list)`, `checkRedirect(r)`**: the redirect matcher the server and the Next proxy share.
- **`matchPathname(pattern, path)`, `fillPathname(pattern, params)`**: `{param}` matching for [pathnames](../../guides/urls-and-routing.md#3b-app-defined-routes-pathnames).

#### Live events

**`live.events`** listens to the [live content API](../http-api/querying.md#live-content). It returns an async iterable of `welcome`, `change`, `restart` and `goaway` messages.

```ts
const stream = client.live.events({ includeDrafts: true, token: process.env.SEPARE_READ_TOKEN })
for await (const e of stream) {
  if (e.type === 'change') console.log(e.documentIds, e.tags)
  if (e.type === 'restart') refetchEverything()
}
// stream.close() stops it; stream.lastEventId is the last change seen.
```

- It uses fetch streaming, so it works in browsers with a token, in Node and on edge runtimes.
- It reconnects on its own with `Last-Event-ID` and backoff, and detects stalled connections from the ping interval.
- `401`, `403` and `400` are thrown as `SepareClientError`. `goaway` ends the iteration.

`LiveEventsOptions`:

- **`includeDrafts`**: draft changes too (perspective `drafts`). Needs a token with `content:read`.
- **`perspective`**: `published` (default), `drafts` or `raw`.
- **`tags`**: only yield change events that carry one of these cache tags.
- **`tag`**: request tag, sent as `?tag=` (shows in logs).
- **`lastEventId`**: continue after this event id.
- **`token`, `signal`**: override the client token. Stop with an `AbortSignal`, or call `close()`.

### Feeds

The [Feeds](../../guides/feeds.md) module's routes (public for public datasets; send a token for a private one):

- **`client.feeds.list(options?)`**: the feeds of a site. `path` (and `host`) returns the feeds to advertise on that page; `lang` and `scope` (`site`, `type`, `term`, `author`) filter; `offset` and `limit` page.

  ```text
  → { site, servedFrom, formats, hub, total, next,
      feeds: [{ key, scope, lang, tag, type?, ref?, title, homeUrl,
                urls: { rss: { url, website, separe, type }, atom, json } }] }
  ```

- **`client.feeds.fetch(options)`**: one feed as the server sends it, `{ status, body, contentType, etag, lastModified }`. Pass `path` (the website path, `/blog/feed.xml`; the format comes from the extension), or `format` (`rss`, `atom`, `json`) with `type`, `term` or `author` and `lang`. `ifNoneMatch` and `ifModifiedSince` may answer `status: 304`.
- **`client.feeds.get(options)`**: the body only.
- **`client.feeds.fetch({ custom, format })`**: a [custom feed](../../guides/custom-feeds.md) by name, in `format` `xml`, `json` (the default) or `csv`, with `site` and `lang`. A website path (`path: '/feeds/products.csv'`) works too.
- **`client.feeds.custom(name, options?)`**: a custom feed's items as JSON, the array of objects its fields describe.
- `client.feeds.list()` also returns `custom`: the site's custom feeds with their URLs per format (not with `path`).

```ts
const xml = await client.feeds.get({ path: '/blog/feed.xml', site: 'main' })
const { feeds } = await client.feeds.list({ site: 'main', path: '/blog/hello-world' })
const products = await client.feeds.custom('products', { site: 'main', lang: 'en' })
```

A path without a feed throws `SepareClientError` with `status: 404` and `code: "feed_not_found"`.

### Profiles

Public [user profiles](../../guides/profiles.md) and author archives (the `profiles` module). A website sees the fields a person made public, never an email.

```ts
const profiles = await client.profiles.list({ page: 1, pageSize: 50 })
const profile = await client.profiles.get('mira-novak')
const archive = await client.profiles.content('mira-novak', { type: 'post', page: 1, pageSize: 20 })
```

- **`list(options?)`**: one page of the public profiles of the project, by name. `page` and `pageSize` (default 100, max 500).
- **`get(idOrSlug, options?)`**: one profile by slug or user id. `null` when there is no public profile.
- **`content(idOrSlug, options?)`**: `{ profile, linked, documents, total }`, or `null`. `type` (a name or an array), `page` and `pageSize` (default 50, max 200).
- With `defineLive()`, `getProfileContent(idOrSlug, { type, page, pageSize })` takes the same options.
- Options of every call: `token`, `next`, `cache`, `signal`, `tag`. Cached like queries: no token and `useCdn`.
- Types: `Profile<Fields>`, `ProfileContent<Fields>`, `ProfileDocument`. `Fields` are your custom profile fields; `separe typegen` writes `SepareProfile` with them.

With `defineLive()` from `separe/next/live`:

```ts
const { getProfile, getProfiles, getProfileContent } = defineLive({ client })
const profile = await getProfile('mira-novak', { revalidate: 300 })
```

- Cached under `separe:<projectId>:profiles` and `separe:<projectId>:untyped`.
- A profile change sends no webhook. `<SepareLive />` refreshes the pages at once; otherwise the helpers revalidate after `revalidate` seconds (default 60).
- In draft mode they read with the server token and no cache.

### Request tags

Each request carries `?tag=<tag>` and the server records it, as in Sanity. [Analytics](../../self-hosting/analytics.md) then shows which page or part of your site made each request: filter `tag=website.blog*`, or open **Analytics › Requests** and set **Group by** to **Tag**.

```ts
const client = createClient({ apiHost, projectId, dataset, requestTagPrefix: 'website' })

await client.fetch(POSTS_QUERY, {}, { tag: 'blog.list' })         // ?tag=website.blog.list
await client.getDocument('post-1', { tag: 'blog.post' })           // ?tag=website.blog.post
await client.create({ _type: 'lead', email }, { tag: 'contact' })  // ?tag=website.contact
await client.fetch(SETTINGS_QUERY)                                  // ?tag=website (the prefix alone)
```

- **Which calls take `{ tag }`:** `fetch`, `getDocument(s)`, `getBacklinks`, `search`, `mutate` and the write helpers (`create`, `patch().commit()`, `transaction().commit()`, `delete`), `action` and the version helpers, `assets.upload`, `routes.*`, `feeds.*`, `profiles.*`, `dictionary`, `registerDictionaryKeys`, `forms.submit`, `releases.*`, `schedules.*`, and `live.events` (default tag `live`).
- **The final tag** is `<requestTagPrefix>.<tag>`. Without a prefix it is the tag alone, and without a tag the prefix alone. `tag: null` sends none.
- **Characters:** letters, digits, `.`, `_` and `-`, at most 75 characters in all.
  - An invalid prefix throws in `createClient`.
  - An invalid tag rejects the call before anything is sent.
  - The server answers `400 invalid_tag` to an invalid tag from other clients.
- **Naming:** dot-separated, from general to specific (`website.blog.post`, `shop.checkout.cart`). Name the page or the feature, never an id, a slug or user input. Analytics keeps the 200 most used tags per project and hour, and counts the rest as `(other)`.
- **Transport:** the tag travels in the query string on every method (GET and POST). Clients that cannot change the URL can send the `X-Separe-Tag` header instead.

**`X-Separe-Client`.** Every request also names the client: `separe-js/<version>`, or `clientName`. The Next.js helpers send `separe-next/<version>` and keep a custom `clientName`. Analytics shows it under Sources › Clients, and uses it to tell a website from a server script.

- In a browser, the SDK sends the header only on requests that need a CORS preflight anyway (a token, a JSON body). So anonymous reads stay simple requests, without an extra `OPTIONS` round trip. The server then names the browser instead.
- The server allows both headers in CORS preflights.

### Missing dictionary keys

Keys `t()` cannot find can register themselves in the project's dictionary, with the fallback as the default-language text ([guide](../../guides/localization.md#auto-register-strings-from-your-frontend)). Only new keys are added. Existing keys are never changed.

```ts
import { createClient, createTranslator, createMissingKeyReporter } from 'separe'

const report = createMissingKeyReporter({
  enabled: process.env.NODE_ENV === 'development',
  client,
  token: process.env.SEPARE_DICTIONARY_TOKEN,
})
const t = createTranslator(messages, { locale: 'en', report })
t('cart.items', { count: 3 }, '{count} items') // "3 items"; registers cart.items with "{count} items"
```

**`client.registerDictionaryKeys(keys, options?)`** posts to [`/p/:pid/v1/i18n/dictionary/missing`](../http-api/sites-and-localization.md#ui-dictionary).

- `keys` are strings or `{ key, defaultValue?, description?, params? }`, at most 100.
- Options:
  - `token`: a token with `dictionary:register`. Default: the client's;
  - `source`: `auto` (default) or `extract`;
  - `lang`: the language of the default values;
  - `dryRun`, `signal`.
- It returns `{ dryRun, lang, created, existing }`, with key names only.

**`createMissingKeyReporter(options)`** (from `separe`) returns `{ report(key, info?), flush(), enabled, pending() }`. Pass it to `createTranslator(messages, { report })` or `defineLive({ missingKeys })`. Options:

- **`enabled`** (default `false`): nothing is sent unless true. Use `process.env.NODE_ENV === 'development'` or a preview flag.
- **`client`, `token`**: send with `client.registerDictionaryKeys` and this `dictionary:register` token.
- **`endpoint`**: instead, `POST { keys, source, lang? }` to this URL. Use a same-origin route that adds the token, such as `createMissingKeysHandler`.
- **`lang`** (default: the project default): the language of the fallback texts.
- **`delay`** (default `1000`): debounce in ms. 100 queued keys are sent at once.
- **`maxKeys`** (default `500`): keys reported per session. A session is a page load in a browser, and a process on a server.
- **`fetch`, `headers`** (default: global `fetch`): for `endpoint`.
- **`onRegistered(result)`, `onError(err)`**: called after each request.

How it behaves:

- Each key is queued once per session.
- Invalid keys (not the [key format](../../guides/localization.md#ui-dictionary)) are skipped.
- Only param **names** are sent, never values.
- After `401`, `403` or `404` the reporter stops, and `enabled` becomes false.
- After `429` it waits for `Retry-After` and tries again.
- In a script or static build, `await reporter.flush()` before exit.

### Releases

**`releases.*`** (the shape of `@sanity/client`'s release API) manage [content releases and scheduled publishing](../../guides/releases.md).

- Reads use the [release routes](../http-api/documents.md#releases). Writes are release [actions](../mutations-and-actions.md#actions) (`POST /data/actions`).
- The token needs `content:read` (reads), `content:write` (create, edit, versions) or `content:publish` (publish, schedule, archive, revert, document schedules).
- Calls are never cached. They throw `SepareClientError` with the server's code (`release_not_found`, `release_locked`, `validation_failed`, …).

Methods:

- **`getAll({ state? })`**: `Release[]`. `state` is one state or a list.
- **`get({ releaseId })`**: the release with `documents`, or `undefined` when there is none.
- **`getDocuments({ releaseId })`**: one entry per version in the release (`id`, `type`, `action`, `status`, `outdated`, …).
- **`create({ releaseId?, metadata })`**: `sanity.action.release.create`.
  - `releaseId` is generated when missing: `r` and 8 letters or digits.
  - `metadata.releaseType` defaults to `undecided`.
  - It resolves to the action result plus `releaseId` and `metadata`.
- **`edit({ releaseId, patch })`**: `sanity.action.release.edit`, for example `patch: { set: { metadata: { title: 'Spring' } } }`.
- **`publish({ releaseId }, { dryRun? })`**: publishes every version atomically. `dryRun` only validates.
- **`schedule({ releaseId, publishAt })`, `unschedule({ releaseId })`**: `publishAt` is an ISO string or a `Date`.
- **`archive`, `unarchive`, `delete({ releaseId })`**: lifecycle.
- **`revert({ releaseId })`**: Separe's `separe.action.release.revert`. A new release that restores the revisions from before this one was published.

Every write takes the `ActionOptions` of [`action`](#methods) (`dryRun`, `transactionId`, `token`, `signal`, …). Add versions of documents with [`createVersion`](#methods). Change them with the `sanity.action.document.edit` action and its `versionId`.

```ts
const editor = client.withConfig({ token: process.env.SEPARE_WRITE_TOKEN })
const { releaseId } = await editor.releases.create({ metadata: { title: 'Spring campaign' } })
await editor.createVersion({ baseId: 'home', publishedId: 'home', releaseId })
await editor.action({
  actionType: 'sanity.action.document.edit',
  publishedId: 'home',
  versionId: `versions.${releaseId}.home`,
  patch: { set: { 'hero.title': 'Spring is here' } },
})
await editor.unpublishVersion({ publishedId: 'winter-sale', releaseId })

// Preview: the release over published, or over drafts
const home = await editor.fetch('*[_id == "home"][0]', {}, { perspective: `release:${releaseId}` })
const withDrafts = await editor.fetch('*[_id == "home"][0]', {}, { perspective: [releaseId, 'drafts'] })

await editor.releases.publish({ releaseId }, { dryRun: true })   // validates only
await editor.releases.schedule({ releaseId, publishAt: new Date('2026-12-01T09:00:00Z') })
```

**`schedules.*`** publish or unpublish one document at a time, without a release (`/schedules/:dataset`):

- `list({ documentId?, state? })`;
- `create({ documentId, at, action?: 'publish' | 'unpublish', timezone? })`;
- `cancel({ scheduleId })`.

```ts
await editor.schedules.create({ documentId: 'spring-sale', at: '2026-12-01T09:00:00Z', action: 'publish' })
```

**`withConfig`** returns a new client with some options changed, for example a drafts client:

```ts
const previewClient = client.withConfig({
  perspective: 'drafts',
  token: process.env.SEPARE_READ_TOKEN,
  useCdn: false,
})
```

### Forms

Website forms are defined in code with `defineForm` ([Forms](../../guides/forms.md#define-a-form-in-your-frontends-schema)). The same definition checks values in the browser and types the submit.

```ts
import { validateForm } from 'separe/forms'
import { contact } from '@/lib/forms' // defineForm({ name: 'contact', fields: [...] })

// { valid, errors: [{ path, code, message, field }], fieldErrors, values }
const r = validateForm(contact, formData)
if (r.valid) await writer.forms.submit('contact', formData, { page: '/contact', clientIp })
```

**`client.forms.submit(name, values, options?)`** sends `POST /forms/:dataset/:name`. Use a write-only token on the server.

- `values` is a plain object or a `FormData`. Next's `$ACTION_*` keys are dropped.
- With `separe typegen` output in the project, `values` is typed by the `SepareForms` map (`ContactSubmission`, …).
- A `422` throws `SepareClientError` with `details: [{ path, code, message, field }]`, the shape of `validateForm` errors.

**`SubmitFormOptions`**:

- `page` (`_page`), `formTitle` (`_formTitle`), `captchaToken` (`_captcha`);
- `screen` (`_screen`): `true` reads `window.screen`. `"1440x900"` or `{ width, height }` sets it, in whole numbers from 1 to 16384. Anything else throws a `TypeError`. The [client details module](../../guides/client-details.md#the-screen-size-of-a-form) keeps it. `screenSize(value)` from `separe/forms` builds the same value;
- `files` (multipart), `idempotencyKey`;
- `clientIp` and `clientUserAgent`: server only, honoured with a token. `clientUserAgent` is the visitor's user agent for the client details module, sent as `X-Separe-Client-User-Agent`;
- `token`, `signal`.

**`validateForm(def, values)`** applies the server's rules for the form's input fields.

- Codes: `required`, `consent_required`, `invalid_email`, `invalid_url`, `invalid_date`, `not_in_list`, `min`, `max`, `length`, `regex`, `integer`, `type_mismatch`, `duplicate_reference`, `unknown_field`. Inputs starting with `_` are ignored.
- A reference field is checked for its shape only (an id, `{ _ref }`, a list without repeats). Whether the document exists and may be read is the server's check.
- The codes and messages are the same as the server's `422 validation_failed` details.
- `values` is coerced like the server does: form strings to numbers and booleans, and trimmed emails.

**`defineForm(def)`** returns a private document type with the form enabled. See [Schema: forms in code](../schema/checks-and-changes.md#forms-in-code-defineform). `InferFormValues<typeof contact>` gives the values type without typegen: a reference field is `string | { _ref: string }`, an array of them with `multiple: true`.

## Scripts and the management API

`createClient` delivers and writes content. The management API under `/v1/projects/:projectId` (tasks, automations, email, members, tokens, settings) has no client in the `separe` package. Scripts, CI jobs and agents call its routes:

- **On a terminal or in CI:** `separe api <METHOD> <path>` calls any route with the stored login or a token ([CLI: api](../cli/content.md#api)):

  ```bash
  npx separe api GET tasks --query kind=automation_step --query mine=1
  npx separe api PUT automations/notify-on-publish --data @automation.json
  npx separe api POST email/test --data '{"to":"me@acme.com"}'
  ```

- **In code:** `fetch` with a token. Every route answers JSON, and an error is `{ error: { code, message, details?, hint? } }`:

  ```ts
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`https://cms.example.com/v1/projects/38mtb72w${path}`, {
      method,
      headers: {
        authorization: `Bearer ${process.env.SEPARE_ADMIN_TOKEN}`,
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const json = await res.json()
    if (!res.ok) throw new Error(`${json.error.code}: ${json.error.message}`)
    return json
  }

  const { tasks } = await api('GET', '/tasks?kind=automation_step&mine=1')
  await api('POST', '/tasks/decide', {
    ids: [tasks[0].id], decision: 'approve', comment: 'Prices checked',
  })
  ```

- **Agents:** the MCP tools, and `call_api` for the routes without one ([MCP: call_api](../mcp-tools/call-api.md#call_api-and-describe_api)).

The routes and their bodies: [Tasks](../http-api/automations-and-webhooks.md#tasks), [automations](../http-api/automations-and-webhooks.md#automations), [email](../http-api/email.md#email). The token needs the permissions of the calls it makes (`automations:write`, `email:manage`, …). Keep it on the server.
