# Draft mode, previews and visual editing

Draft mode lets editors see unpublished changes on the real site. Visual editing builds on it: in draft mode every text value carries an invisible marker (stega) naming the document field it came from, an overlay outlines it, and a click opens that field in the Studio. The Studio's **Presentation** tool shows the site next to the editor. The website side is the same in every framework; Next.js has dedicated helpers.

**Jump to:** [Prerequisites](#prerequisites) · [Draft mode](#draft-mode) · [Settings](#settings) · [Stega](#stega) · [The overlay](#the-overlay) · [Elements without text](#elements-without-text) · [Check the connection](#check-the-connection) · [Security rules](#security-rules) · [Troubleshooting](#troubleshooting)

Docs: [Visual editing](../../../docs/guides/visual-editing.md), [Connect any frontend: draft mode](../../../docs/guides/frontend-integration.md#draft-mode-and-previews). Framework wiring: the framework references.

## Prerequisites

Presentation is part of every server. The Studio shows the **Presentation** tool once the project or a site has a preview URL in **Settings › Websites**; without one, the editor's Preview opens only the published page. Setting the URL and the secret is a step in the Studio; ask the user. It is not a code change.

## Draft mode

The Studio opens the preview URL and **POSTs** a short-lived token (5 minutes, signed with the project's preview secret, bound to project and dataset) as the form field `secret`, plus `perspective`. The site needs:

1. **An enable route** for `GET` and `POST` that checks `secret`, sets a signed draft cookie and redirects (same-site paths only, `303` after a POST).
2. **A per-request check** (middleware or hook) that reads the cookie: `{ enabled, perspective }`.
3. **Draft reads** in the data module: the server-side read token, the perspective, no cache, `Cache-Control: private, no-store` on the response.

| Framework | Enable and disable routes | Per-request check |
|---|---|---|
| Next.js | `defineEnableDraftMode({ client, secret })` and `defineDisableDraftMode()` from `separe/next` | Next's `draftMode()` |
| Everything else | `enableDraftMode(request, { secret, projectId, dataset })` and `disableDraftMode(request)` from `separe/preview` | `readDraftMode(request, secret)` |

```ts
// any framework with Web Request/Response
import { enableDraftMode, disableDraftMode, readDraftMode } from 'separe/preview'

const options = { secret: process.env.SEPARE_PREVIEW_SECRET, projectId: process.env.SEPARE_PROJECT_ID, dataset: 'production' }
export const enable = (request: Request) => enableDraftMode(request, options)   // GET and POST /api/draft-mode/enable
export const disable = (request: Request) => disableDraftMode(request)          // GET and POST /api/draft-mode/disable
const draft = await readDraftMode(request, process.env.SEPARE_PREVIEW_SECRET)   // once per request
```

Framework quirks: Astro refuses the Studio's cross-origin POST until `security.checkOrigin: false` (check origins in middleware instead); SvelteKit needs the CMS origin in `csrf.trustedOrigins`. Over HTTPS the cookies are `SameSite=None; Secure` (the SDK sets them); locally both run on `localhost`. Static builds contain only published content: previews need a server-rendered deployment.

## Settings

A person sets these in the Studio (they are not code):

1. **Settings › Websites › Draft preview**: the URL `https://www.example.com/api/draft-mode/enable?redirect={path}` (placeholders `{path}`, `{slug}`, `{id}`, `{type}`, `{lang}`, `{site}`), and the preview secret, which the site gets as `SEPARE_PREVIEW_SECRET`. Sites with their own URL set it per site in **Settings › Websites**.
2. Extra preview origins, one per line, under the same screen.

Never put `secret=` into the URL template: the Studio posts a token, so the secret never appears in a URL, browser history or analytics.

## Stega

```ts
createClient({ ...config, stega: { enabled: true, studioUrl: 'https://cms.example.com' } })
```

Stega applies only outside the `published` perspective. In draft mode pass `stega: { published: true }` per call so the Studio's Published view is annotated too (the Next.js helpers do it). URLs, slugs, dates, keys starting with `_` and keys such as `slug`, `href`, `url`, `variant`, `id`, `lang` are never encoded; `stega.filter` chooses more.

**Strip it wherever a string is not rendered as text**: `<title>` and meta tags, `alt`, comparisons and `switch`, URLs you build, dates you parse, class names.

Incorrect: the variant carries invisible characters in draft mode, so the comparison fails only in previews.

```tsx
if (section.layout === 'wide') return <Wide />
<title>{post.title}</title>
```

Correct:

```tsx
import { stegaClean } from 'separe'

if (stegaClean(section.layout) === 'wide') return <Wide />
<title>{stegaClean(post.title)}</title>
```

`stegaClean` cleans objects and arrays deeply and removes only complete markers. Debug one with `stegaDecode(text)` on text copied from the draft page.

## The overlay

Only in draft mode:

| Framework | Overlay |
|---|---|
| Next.js | `<VisualEditing studioUrl={…} />` from `separe/next/visual-editing` in the root layout |
| Any other | `enableVisualEditing({ studioUrl, refresh, navigate })` from `separe/visual-editing` |

`refresh` after an edit: Astro and plain HTML `'reload'`, SvelteKit `() => invalidateAll()`, Nuxt `() => refreshNuxtData()`, React Router `() => revalidator.revalidate()`, Angular a re-run of the data load. `navigate` follows the Studio's address bar.

## Elements without text

Images, videos and sections carry no text, so mark them:

```tsx
import { createDataAttribute } from 'separe'

const attr = createDataAttribute({ projectId, dataset, studioUrl, id: post._id, type: 'post' })
<img src={urlFor(post.mainImage).url()} data-separe={attr('mainImage')} />
<section data-separe={attr(`sections[_key=="${s._key}"]`)}>…</section>
```

This is why queries project `_id` and array `_key`s.

## Check the connection

**Test preview URL** in Settings › Websites › Draft preview, **Check the connection** under the Presentation frame, or `POST /p/<project>/v1/preview/<dataset>/check` with a read token ([Check the preview connection](../../../docs/guides/visual-editing.md#check-the-preview-connection)):

| Status | Fix |
|---|---|
| `ok` | Nothing; if there are no outlines, see [Troubleshooting](#troubleshooting). |
| `invalid_secret` | The site's `SEPARE_PREVIEW_SECRET` differs from the project's, or a hosting login wall answers `401`. |
| `not_found` | No enable route at that URL. |
| `method_not_allowed` | The route exports only `GET`: export `GET` and `POST`. |
| `unreachable`, `blocked` | The Separe server cannot reach the site (the check runs from the server). |

## Security rules

- Draft responses: `Cache-Control: private, no-store`. A page cache keyed by URL (route caches, CDNs) must never serve draft HTML to visitors or published HTML to editors.
- The read token stays on the server; the overlay needs no token.
- Do not send `X-Frame-Options: DENY` or a `frame-ancestors` policy that excludes the CMS origin.
- Give editors a way out: a banner with a link to the disable route.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| No Presentation tool | No preview URL: set it in Settings › Websites › Draft preview. |
| Blank frame | The site's origin is not a preview origin, or the site forbids framing. |
| "No visual-editing overlay on this page" | The overlay is not running (draft mode off?), or `studioUrl` does not match the Studio's origin. |
| Connected but no outlines | No stega: `stega.enabled` off, the strings were cleaned or filtered, or the query bypasses the client. Use `data-separe` for elements without text. |
| Works in a tab, not in the frame | The browser blocks the third-party draft cookie: serve CMS and site from the same site, or use HTTPS. |
| Odd characters in the page title or a URL | A stega string reached metadata: `stegaClean()`. |
| Draft not visible | The draft cookie is missing (open the enable route again) or the read token lacks `content:read`. |
