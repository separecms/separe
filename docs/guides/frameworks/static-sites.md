---
updated: 2026-12-08
---

# Static sites and plain JavaScript

Build a static site from Separe content with Eleventy, Hugo or another generator, rebuild it on publish, or query Separe from plain JavaScript in the browser. The concepts are explained once in [Connect any frontend](../frontend-integration.md).

Adding Separe to a site that already runs on this stack? Read [Add Separe to an existing website](../../getting-started/existing-website.md) too. It covers the steps around this page: the schema in the site's repository, URLs and redirects, the content import and going live.

**On this page**

- [How it works](#how-it-works)
- [Eleventy](#eleventy)
- [Hugo, Jekyll and other generators](#hugo-jekyll-and-other-generators)
- [Rebuild on publish](#rebuild-on-publish)
- [Draft preview](#draft-preview)
- [Plain JavaScript in the browser](#plain-javascript-in-the-browser)
- [Images](#images)
- [Portable Text](#portable-text)
- [Types](#types)
- [Deployment notes](#deployment-notes)

## How it works

A static site reads Separe once, at build time, and publishes plain files. On publish, a webhook starts a new build.

```mermaid
sequenceDiagram
  participant E as Editor
  participant T as Separe
  participant H as Host (Netlify, Vercel, Cloudflare Pages, CI)
  E->>T: publish
  T-->>H: POST deploy hook (webhook)
  H->>T: build: query content (GROQ-lite)
  H->>H: generate HTML, deploy
```

- Content is read with the query API during the build. A public dataset needs no token. A private one needs a read token stored as a CI secret.
- Images stay on Separe's image CDN, and the build only writes URLs. Files that only a private dataset holds are served only with signed URLs that expire after at most 24 hours. A static site's images should come from a public dataset.
- Every publish rebuilds the site, which takes as long as your build. For sites that publish often or need previews, use server rendering ([Astro](astro.md), [SvelteKit](sveltekit.md), [Nuxt](nuxt.md)).

## Eleventy

A global data file runs once per build and makes `posts` available to every template:

```js
// _data/posts.js
import { createClient } from 'separe'
import { createImageUrlBuilder } from 'separe/image'
import { toHTML } from 'separe/portable-text'

const client = createClient({
  apiHost: process.env.SEPARE_URL,
  projectId: process.env.SEPARE_PROJECT_ID,
  dataset: process.env.SEPARE_DATASET ?? 'production',
  apiVersion: '2026-11-01',
})
const urlFor = createImageUrlBuilder(client).image

export default async function () {
  const posts = await client.fetch(`
    *[_type == "post" && _lang == "en" && defined(slug.current)]
    | order(publishedAt desc){
      _id, title, "slug": slug.current, publishedAt, excerpt, body,
      "mainImage": mainImage{..., "alt": separe::imageAlt(@, "en")}
    }`)
  return posts.map((post) => ({
    ...post,
    image: post.mainImage?.asset
      ? urlFor(post.mainImage).width(1200).height(630).fit('crop').auto('format').url()
      : null,
    html: toHTML(post.body ?? []),
  }))
}
```

Pagination with a size of 1 turns the list into one page per post:

```njk
---
pagination:
  data: posts
  size: 1
  alias: post
permalink: "blog/{{ post.slug }}/"
---
<h1>{{ post.title }}</h1>
{% if post.image %}
<img src="{{ post.image }}" alt="{{ post.mainImage.alt }}" width="1200" height="630">
{% endif %}
{{ post.html | safe }}
```

Install and build:

```bash
npm install @11ty/eleventy separe
SEPARE_URL=https://cms.example.com SEPARE_PROJECT_ID=7cr5wa0e npx @11ty/eleventy
```

`toHTML` escapes text, so `| safe` only passes through the markup it generated.

## Hugo, Jekyll and other generators

Generators that are not written in JavaScript can still use the SDK. A small script runs before the build and writes ordinary content files. HTML content files with YAML front matter work in Hugo, Jekyll, Zola and most others, without Markdown settings.

```js
// scripts/separe-content.mjs: node scripts/separe-content.mjs && hugo
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { createClient } from 'separe'
import { createImageUrlBuilder } from 'separe/image'
import { toHTML } from 'separe/portable-text'

const client = createClient({
  apiHost: process.env.SEPARE_URL,
  projectId: process.env.SEPARE_PROJECT_ID,
  dataset: process.env.SEPARE_DATASET ?? 'production',
  apiVersion: '2026-11-01',
  token: process.env.SEPARE_READ_TOKEN, // only needed for a private dataset; never commit it
})
const urlFor = createImageUrlBuilder(client).image
const OUT = process.env.SEPARE_CONTENT_DIR ?? 'content/blog'

const posts = await client.fetch(`*[_type == "post" && _lang == "en" && defined(slug.current)]{
  _id, title, "slug": slug.current, publishedAt, excerpt, mainImage, body, "author": author[role == "author"][0].person->name
}`)

await rm(OUT, { recursive: true, force: true }) // unpublished posts disappear on the next build
await mkdir(OUT, { recursive: true })
for (const post of posts) {
  const front = {
    title: post.title,
    date: post.publishedAt,
    description: post.excerpt ?? '',
    author: post.author ?? '',
    image: post.mainImage?.asset
      ? urlFor(post.mainImage).width(1200).height(630).fit('crop').auto('format').url()
      : '',
  }
  // JSON strings are valid YAML, so every value is quoted safely.
  const yaml = Object.entries(front)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join('\n')
  const html = toHTML(post.body ?? [])
  await writeFile(`${OUT}/${post.slug}.html`, `---\n${yaml}\n---\n${html}\n`)
}
console.log(`Wrote ${posts.length} posts to ${OUT}`)
```

Run the script in the build command. For Hugo:

```bash
node scripts/separe-content.mjs && hugo --minify
```

- **Hugo** renders `content/blog/*.html` with your `single.html` layout. `.Params.image` and `.Description` come from the front matter.
- **Jekyll** reads the same files from a collection folder. Set `SEPARE_CONTENT_DIR=_posts` and name the files `YYYY-MM-DD-slug.html`, or use a collection.
- **Without Node in the build**, `curl` the query API and write JSON into the generator's data folder. The image URLs then need the [URL rules](other-languages.md#images) instead of the SDK.

Keep the generated folder out of git with `.gitignore`, so content only comes from Separe.

## Rebuild on publish

Create a webhook from a deploy hook preset: **Settings › API › Webhooks › New webhook**, then pick your host under **Send to** (Vercel, Netlify, Cloudflare Pages or GitHub Actions) and paste the hook URL. Over the API:

```json
{ "preset": "netlify", "dataset": "production", "url": "https://api.netlify.com/build_hooks/<id>" }
```

- The preset waits 30 seconds for more changes, so publishing ten documents starts one build.
- The deploy hook URL is the secret, so the signature is not checked there.
- A filter such as `_type in ["post", "page"]` skips rebuilds for content the site does not show.
- Content that depends on time (`publishedAt <= now()`, scheduled sections) changes without a publish. Add a scheduled build as well.
- Scheduled releases fire the webhook like a manual publish.

GitHub Actions and the wait are in [Webhooks: deploy hooks](../webhooks.md#rebuild-the-website-deploy-hooks).

## Draft preview

A static build only contains published content. To preview drafts, do one of these:

- Keep a server-rendered deployment for editors, with the [draft-mode routes](../frontend-integration.md#draft-mode-and-previews).
- Build a preview copy with `perspective: 'drafts'` and a read token, behind authentication.

## Plain JavaScript in the browser

A page without a build step can query a public dataset directly. Add the page's origin under **Settings › API › CORS origins**:

```html
<ul id="posts"></ul>
<script type="module">
  const url = new URL('https://cms.example.com/p/7cr5wa0e/v1/data/query/production')
  url.searchParams.set(
    'query',
    '*[_type == "post" && _lang == "en"] | order(publishedAt desc)[0...10]{ title, "slug": slug.current }',
  )
  const { result } = await (await fetch(url)).json()
  document.getElementById('posts').replaceChildren(...result.map((post) => {
    const li = document.createElement('li')
    li.textContent = post.title // textContent, never innerHTML, for content
    return li
  }))
</script>
```

With the SDK, the page also gets image URLs and rich text. The SDK is plain ESM, so the browser loads it as a module without a build step. This page loads it from a CDN that serves npm packages. You can also serve the files from `node_modules/separe` yourself.

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Blog</title>
</head>
<body>
  <div id="posts"></div>
  <script type="module">
    // Public datasets need no token. Add the page's origin under Settings › API › CORS origins.
    import { createClient } from 'https://esm.sh/separe'
    import { createImageUrlBuilder } from 'https://esm.sh/separe/image'
    import { toHTML, escapeHTML } from 'https://esm.sh/separe/portable-text'

    const client = createClient({
      apiHost: 'https://cms.example.com',
      projectId: '7cr5wa0e',
      dataset: 'production',
      useCdn: true,
    })
    const urlFor = createImageUrlBuilder(client).image

    const posts = await client.fetch(`*[_type == "post" && _lang == $lang] | order(publishedAt desc)[0...10]{
      title, mainImage{..., "alt": separe::imageAlt(@, $lang)}, body
    }`, { lang: 'en' })

    // escapeHTML for every value you interpolate; toHTML escapes the rich text itself.
    const image = (img) => {
      if (!img?.asset) return ''
      const src = urlFor(img).width(720).height(360).fit('crop').auto('format').url()
      return `<img src="${escapeHTML(src)}" alt="${escapeHTML(img.alt ?? '')}">`
    }
    document.getElementById('posts').innerHTML = posts.map((p) => `
      <article>
        <h2>${escapeHTML(p.title ?? '')}</h2>
        ${image(p.mainImage)}
        ${toHTML(p.body ?? [])}
      </article>`).join('')
  </script>
</body>
</html>
```

For live updates, add an `EventSource` and refetch on `message` ([Live updates](../frontend-integration.md#live-updates)).

Never put a token into a public page.

## Images

The URL builder runs in the build script and writes final URLs. In templates without JavaScript, let the query build the URL:

```groq
"image": separe::imageUrl(mainImage, { "w": 1200, "h": 630, "fit": "crop" })
```

See [Images](../frontend-integration.md#images).

## Portable Text

`toHTML` renders rich text at build time, as above. Custom block types need a renderer in `components.types`. See [Portable Text](../frontend-integration.md#portable-text).

## Types

Build scripts in TypeScript can use `separe typegen` and `defineQuery()` like any other project. See [TypeScript types](../typescript.md).

## Deployment notes

- Store `SEPARE_URL` and `SEPARE_PROJECT_ID` in the host's build settings, and `SEPARE_READ_TOKEN` as a secret if the dataset is private.
- A failing query should fail the build. The scripts on this page do: `client.fetch` throws on an error. A broken build then never replaces a good site with an empty one.
