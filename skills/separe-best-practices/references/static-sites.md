# Static sites and plain JavaScript with Separe

A static site reads Separe once, at build time, and publishes plain files; on publish, a webhook to the host's deploy hook starts a new build. Separe has no generator plugins (Eleventy, Hugo, Jekyll): use the `separe` client in a data file or a small pre-build script. In the browser without a build step, query the HTTP API of a public dataset directly. Long-form guide, with a complete plain HTML page: [Static sites and plain JavaScript](../../../docs/guides/frameworks/static-sites.md#plain-javascript-in-the-browser).

Jump to:

- [When static fits](#when-static-fits)
- [Build-time client](#build-time-client)
- [Eleventy](#eleventy)
- [Hugo, Jekyll and other generators](#hugo-jekyll-and-other-generators)
- [Rebuild on publish](#rebuild-on-publish)
- [Drafts](#drafts)
- [Plain JavaScript in the browser](#plain-javascript-in-the-browser)
- [Common mistakes](#common-mistakes)
- [Checklist](#checklist)

## When static fits

| Need | Static build? |
|---|---|
| Published content, images | Yes: query at build time; images stay on Separe's image CDN |
| Updates on publish | Yes, as a rebuild (as slow as your build) |
| Draft preview, visual editing | No: needs a server route for draft mode, or a separate server-rendered preview deployment |
| Content that depends on the clock (`publishedAt <= now()`, scheduled sections) | Only with a scheduled build as well |
| Forms | No: submissions need a server route with a write-only token ([forms](forms.md)) |
| Live updates in open pages | Yes: the browser listens and refetches (public dataset, CORS origin) |

Sites that publish often or need previews belong on server rendering: [astro](astro.md), [sveltekit](sveltekit.md), [nuxt](nuxt.md), [nextjs](nextjs.md).

## Build-time client

```js
import { createClient } from 'separe'
import { createImageUrlBuilder } from 'separe/image'
import { toHTML } from 'separe/portable-text'

export const client = createClient({
  apiHost: process.env.SEPARE_URL,
  projectId: process.env.SEPARE_PROJECT_ID,
  dataset: process.env.SEPARE_DATASET ?? 'production',
  apiVersion: '2026-11-01',
  token: process.env.SEPARE_READ_TOKEN, // only for a private dataset; a CI secret, never committed
})
export const urlFor = createImageUrlBuilder(client).image
```

- A public dataset needs no token. A private one needs a viewer token stored as a build secret in the host's settings.
- Write final image URLs at build time: `urlFor(image).width(1200).height(630).fit('crop').auto('format').url()` keeps the editor's crop and hotspot ([images](images.md)).
- Render rich text with `toHTML(body)`; it escapes text, so the template may output it unescaped ([portable-text](portable-text.md)).
- A failing query must fail the build, so a broken build never replaces a good site with an empty one.

## Eleventy

A global data file runs once per build:

```js
// _data/posts.js
import { client, urlFor } from '../lib/separe.js'
import { toHTML } from 'separe/portable-text'

export default async function () {
  const posts = await client.fetch(`*[_type == "post" && _lang == "en" && defined(slug.current)] | order(publishedAt desc){
    _id, title, "slug": slug.current, publishedAt, excerpt, mainImage, body
  }`)
  return posts.map((post) => ({
    ...post,
    image: post.mainImage?.asset ? urlFor(post.mainImage).width(1200).height(630).fit('crop').auto('format').url() : null,
    html: toHTML(post.body ?? []),
  }))
}
```

Pagination with `size: 1` and `permalink: "blog/{{ post.slug }}/"` turns the list into one page per post; output the body with `{{ post.html | safe }}`.

## Hugo, Jekyll and other generators

Generators not written in JavaScript get content from a Node script that runs before the build and writes ordinary content files (HTML with YAML front matter works in Hugo, Jekyll, Zola and most others):

```js
// scripts/separe-content.mjs, run as: node scripts/separe-content.mjs && hugo --minify
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { client, urlFor } from '../lib/separe.js'
import { toHTML } from 'separe/portable-text'

const OUT = process.env.SEPARE_CONTENT_DIR ?? 'content/blog'
const posts = await client.fetch(`*[_type == "post" && _lang == "en" && defined(slug.current)]{
  title, "slug": slug.current, publishedAt, excerpt, mainImage, body, "author": author->name
}`)
await rm(OUT, { recursive: true, force: true }) // unpublished posts disappear on the next build
await mkdir(OUT, { recursive: true })
for (const post of posts) {
  const front = { title: post.title, date: post.publishedAt, description: post.excerpt ?? '', author: post.author ?? '',
    image: post.mainImage?.asset ? urlFor(post.mainImage).width(1200).height(630).fit('crop').auto('format').url() : '' }
  const yaml = Object.entries(front).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n') // JSON strings are valid YAML
  await writeFile(`${OUT}/${post.slug}.html`, `---\n${yaml}\n---\n${toHTML(post.body ?? [])}\n`)
}
```

Keep the generated folder in `.gitignore`, so content only comes from Separe. Without Node in the build, `curl` the query API into the generator's data folder and build image URLs with `separe::imageUrl(...)` in the query ([other-languages](other-languages.md)).

## Rebuild on publish

A person creates a webhook in the Studio (**Settings › API › Webhooks › New webhook**) and picks the host under **Send to** (Vercel, Netlify, Cloudflare Pages or GitHub Actions). Over HTTP with an API token, the same call waits for a person's approval (`202` with the held request) and runs once someone approves it in the Inbox:

```bash
curl -X POST "$SEPARE_URL/v1/projects/$SEPARE_PROJECT/hooks" -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "preset": "vercel", "dataset": "production", "url": "https://api.vercel.com/v1/integrations/deploy/…" }'
```

The preset picks the events `published`, `unpublished` and `deleted` and waits 30 seconds for more changes (`debounceSeconds`), so a burst of publishes is one build:

- The deploy hook URL is the secret, so no signature is checked there. Treat it like a token.
- A filter such as `_type in ["post", "page"]` skips rebuilds for content the site does not show.
- Scheduled releases fire the webhook like a manual publish. Time-dependent content still needs a scheduled build.
- GitHub Actions (`preset: "github-dispatch"` with `repo` and `token`) and the wait: [Webhooks: deploy hooks](../../../docs/guides/webhooks.md#rebuild-the-website-deploy-hooks).

## Drafts

A static build contains published content only. To preview drafts, keep a server-rendered deployment for editors with the draft-mode routes ([visual-editing](visual-editing.md)), or build a preview copy with `perspective: 'drafts'` and a read token, behind authentication.

## Plain JavaScript in the browser

A page without a build step queries a public dataset directly. A person adds the page's origin under **Settings › API › CORS origins**:

```html
<ul id="posts"></ul>
<script type="module">
  const url = new URL('https://cms.example.com/p/7cr5wa0e/v1/data/query/production')
  url.searchParams.set('query', '*[_type == "post" && _lang == "en"] | order(publishedAt desc)[0...10]{ title, "slug": slug.current }')
  const { result } = await (await fetch(url)).json()
  document.getElementById('posts').replaceChildren(...result.map((post) => {
    const li = document.createElement('li')
    li.textContent = post.title // textContent, never innerHTML, for content
    return li
  }))
</script>
```

For live updates, open an `EventSource` on the live endpoint and refetch on `message` ([live-and-revalidation](live-and-revalidation.md)). Never put a token into a public page.

## Common mistakes

```js
// Incorrect: the token is committed, or exposed to the browser bundle
const client = createClient({ ...config, token: 'tsk_live_...' })

// Correct: a build secret, only for a private dataset
const client = createClient({ ...config, token: process.env.SEPARE_READ_TOKEN })
```

```js
// Incorrect: a failed query yields an empty site that still deploys
const posts = await client.fetch(QUERY).catch(() => [])

// Correct: let it throw, the build fails and the old site stays live
const posts = await client.fetch(QUERY)
```

```js
// Incorrect: the original asset URL ignores the editor's crop and hotspot
image: post.mainImage.asset.url

// Correct
image: urlFor(post.mainImage).width(1200).height(630).fit('crop').auto('format').url()
```

## Checklist

- [ ] `SEPARE_URL` and `SEPARE_PROJECT_ID` in the host's build settings; `SEPARE_READ_TOKEN` as a secret only for private datasets.
- [ ] A webhook to the deploy hook, filtered to the types the site shows; a scheduled build for time-dependent content.
- [ ] Failing queries fail the build; generated content folders are not committed.
- [ ] Browser queries only read a public dataset, without a token, from a CORS origin.
