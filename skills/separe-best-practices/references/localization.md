# Languages, URLs and sites on a website

The website side of localization: reading translated content, letting the CMS own URLs, hreflang and sitemaps, and UI strings from the dictionary. Which translation model a type uses (field-level or document-level) is a modeling decision (the `separe-content-modeling` skill); translating content is server work (the server skill `separe-i18n`).

**Jump to:** [Know the model](#know-the-model) · [Query per language](#query-per-language) · [CMS-owned URLs](#cms-owned-urls) · [Next.js routing](#nextjs-routing) · [Other frameworks](#other-frameworks) · [hreflang and sitemaps](#hreflang-and-sitemaps) · [UI strings](#ui-strings-the-dictionary) · [Several sites](#several-sites) · [Common mistakes](#common-mistakes)

Docs: [Localization](../../../docs/guides/localization.md), [URLs and routing](../../../docs/guides/urls-and-routing.md), [Multisite](../../../docs/guides/multisite.md).

## Know the model

| Model | In the schema | Stored as | Read with |
|---|---|---|---|
| Field-level | `localized: true` on fields | `{ "en": "Hello", "de": "Hallo" }` in one document | `separe::locale(title, $lang)` (follows the fallback chain) |
| Document-level | `i18n: 'document'` on the type | One document per language with `_lang`, linked by `_translationOf` to the source | `_lang == $lang`, `separe::translation(id, $lang)`, `separe::translations(_id)` |

Languages, the default and the fallback chains are project settings (**Settings › Languages & URLs**); pull them with `npx separe pull routes --out separe.routing.json`.

## Query per language

Pass `$lang` to every query.

```groq
// Field-level
*[_type == "page" && slug.current == $slug][0]{ "title": separe::locale(title, $lang), "body": separe::locale(body, $lang) }

// Document-level: documents in one language
*[_type == "post" && _lang == $lang] | order(publishedAt desc)[0...10]{ _id, title, "slug": slug.current }

// Document-level: one entry per post, in the reader's language when it exists
*[_type == "post" && !defined(_translationOf)]{ "doc": separe::translation(_id, $lang) }.doc{ _id, title, _lang }

// Alternates for a language switcher
*[_id == $id][0]{ "alternates": separe::translations(_id){ _lang, "slug": slug.current } }
```

Incorrect: a localized field compared or printed raw.

```groq
*[_type == "page" && title == "About"]{ title }          // title is { en, de }: never equal, prints an object
```

Correct:

```groq
*[_type == "page" && separe::locale(title, $lang) == $title]{ "title": separe::locale(title, $lang) }
```

## CMS-owned URLs

Never build URLs by hand: permalink patterns, translated path bases and redirects live in the project.

- In queries: `separe::url(ref, $lang, $site?)` returns a document's current path (absolute for a language on another domain), `separe::href(link, $lang)` the URL of a `link` field.
- In code: `client.routes.resolve(path, { lang })` answers what lives at a path (document, redirect or 404, with alternates and the switcher); `client.routes.urls(id)` a document's URL in every language; `client.routes.urlsFor(ids, { lang })` many at once for menus; `client.routes.list()` every path for static builds; `client.routes.sitemap()` the sitemap entries.
- Moved documents redirect from their old URLs (308) automatically.

```groq
*[_id == "siteSettings"][0]{ "nav": navigation[]{ _key, "label": separe::locale(label, $lang), "href": coalesce(externalUrl, separe::url(page, $lang)) } }
```

## Next.js routing

`separe/next` covers `app/[lang]/[[...path]]` ([URLs and routing: Next.js](../../../docs/guides/urls-and-routing.md#9-nextjs)):

```ts
// proxy.ts (Next 16; middleware.ts on Next 15)
import { createSepareProxy } from 'separe/next'
import routing from './separe.routing.json'
export const proxy = createSepareProxy({ config: routing, rewriteTo: '/[lang]' })
export const config = { matcher: ['/((?!_next/|api/|.*\\.[a-zA-Z0-9]+$).*)'] }
```

```tsx
// app/[lang]/[[...path]]/page.tsx
import { buildAlternates } from 'separe/next'
const { resolveRoute, separeStaticParams } = defineLive({ client, serverToken: process.env.SEPARE_READ_TOKEN })
const queries = { post: '*[_id == $id][0]{ title, body }', page: '*[_id == $id][0]{ "title": separe::locale(title, $lang), sections }' }

export const generateStaticParams = () => separeStaticParams()
export async function generateMetadata({ params }) {
  const { route, doc } = await resolveRoute(await params, { queries })
  return { title: doc?.title, alternates: buildAlternates(route) }   // canonical, hreflang, x-default
}
```

- The proxy reads the **static** snapshot and never calls the CMS: refresh it with `npx separe pull routes --out separe.routing.json` (or in the build) after changing languages, domains, `pathnames` or redirects. Permalink patterns need no new snapshot.
- `resolveRoute` calls `notFound()` and `permanentRedirect()` itself, uses the drafts perspective in draft mode, and passes `$id`, `$lang`, `$contentLang` (differs on fallback pages) and `$site` to your query.
- `htmlLang(route)` gives `{ lang, dir }` for `<html>`; `localePath(routing, lang, '/contact')` links to app routes in any language; the language switcher is `route.switcher` rendered by you (untranslated entries have `available: false`).

## Other frameworks

There is no routing helper outside Next.js: a catch-all route calls `client.routes.resolve(path, { lang })` in its loader, handles `status` 301 to 308 (redirect) and 404, and renders by `type`. Build the `<link rel="alternate">` tags from the alternates it returns.

## hreflang and sitemaps

`GET /p/<project>/v1/routes/<dataset>/sitemap.xml?site=main` is a standard sitemap with `hreflang` alternates and `x-default`; `…/sitemap` returns one file of entries as JSON (Next's `MetadataRoute.Sitemap` shape: `separeSitemap()` from `defineLive`; `…/sitemap/pages` lists the files). With a language on its own domain, pass `?host=` so each domain's sitemap lists its own URLs. Disabled languages, fallback pages and private types are never in it. The SEO plugin's sitemap settings apply ([seo-geo](seo-geo.md)).

## UI strings (the dictionary)

Menu labels, buttons and "{count} items" live in the project's dictionary, not in documents.

| Where | Read |
|---|---|
| Next.js | `const { t } = await getDictionary(lang)` (from `defineLive`) |
| Any JavaScript | `createTranslator(await client.dictionary(lang).then((d) => d.messages))`, or `formatMessage` from `separe` |
| Other languages | `GET` the dictionary over HTTP ([HTTP API](../../../docs/reference/http-api.md)) |

Write new strings with a key, params and a fallback: `t('cart.items', { count }, '{count} items')`. Register missing keys without editing the CMS by hand:

- **In development**: `createMissingKeyReporter({ enabled, client, token })` (from `separe/next` for Next.js, or from `separe`), with a token that holds only `dictionary:register` (`SEPARE_DICTIONARY_TOKEN`). Never in production settings ([Auto-register strings](../../../docs/guides/localization.md#auto-register-strings-from-your-frontend)).
- **Over the code**: `separe deploy` scans `t('key', params, 'Fallback')` calls when `separe.config.ts` has `i18n: { extract: { paths: ['src'] } }` (also `functions`, `ext`, `lang` and `unused: true`). It registers new keys and lists the keys the code does not use (never delete them without asking):

  ```bash
  npx separe deploy --only dictionary --dry-run   # the new and the unused keys
  npx separe deploy --only dictionary
  ```

New keys appear in the Studio under **Translations › Dictionary › New** for editors to translate.

## Several sites

One project can serve several sites (**Settings › Websites**): documents carry `_sites`, so filter with `$site in _sites` and map the request host to a site id. Per-site languages and URLs come with the routing snapshot ([Multisite](../../../docs/guides/multisite.md)).

## Common mistakes

| Mistake | Fix |
|---|---|
| Hard-coded `/de/` prefixes or paths | `separe::url()`, `client.routes`, `localePath()`. |
| A localized field rendered as `[object Object]` | `separe::locale(field, $lang)`. |
| Duplicate posts in a listing (every language) | Document-level types: filter `_lang == $lang`, or the `separe::translation` pattern. |
| A new language 404s in Next.js | Pull the routing snapshot again and rebuild. |
| The dictionary token in production | Development only; it can create keys. |
