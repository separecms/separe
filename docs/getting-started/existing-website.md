---
updated: 2026-12-13
---

# Add Separe to an existing website

Move one section of a running website to Separe, so editors (or agents) manage it in a CMS without a rewrite. You keep every URL the site already has, and add the rest when you are ready.

It works for any framework or language. JavaScript sites use the `separe` SDK, and everything else reads the same HTTP API. Starting from nothing instead? Follow the [Quick start](quick-start.md), which creates a new Next.js site.

**On this page**

- [1. When this fits](#1-when-this-fits)
- [2. Run Separe next to the site](#2-run-separe-next-to-the-site)
- [3. Connect the site's repository](#3-connect-the-sites-repository)
- [4. Adopt it step by step](#4-adopt-it-step-by-step)
- [5. Bring the content over](#5-bring-the-content-over)
- [6. Updates, previews and webhooks on your hosting](#6-updates-previews-and-webhooks-on-your-hosting)
- [7. Let coding agents work on the content](#7-let-coding-agents-work-on-the-content)
- [8. Checklist before going live](#8-checklist-before-going-live)

## 1. When this fits

- The site is in production on any stack: Next.js, Astro, Nuxt, SvelteKit, a static generator, Laravel, Django, Rails, a single-page app or plain HTML.
- One part of it changes more often than deploys should: a **blog** or **news**, **careers**, **docs or a knowledge base**, **landing pages**, case studies, team members.
- You want to move that part first and leave the rest of the site as it is.

The site keeps its routes, layout, hosting and deploy pipeline. Separe takes over the content of the section you move. Editors write and publish it in the Studio, and the site reads it with GROQ queries.

You need [Node.js 24](https://nodejs.org) or newer in two places: on the machine that runs the server, and wherever you run the `separe` CLI (development and CI). The site itself can be in any language.

## 2. Run Separe next to the site

Pick one way to run the server. Both run the same server, and a [dataset export](../self-hosting/backups-and-migration.md) moves the content from one to the other.

### A separate server (the usual choice)

1. Create the server in its own folder next to the site, not inside it:

   ```bash
   npm create separe my-cms -- --project "Example website"   # installs the server, then asks four questions
   cd my-cms
   npm start                                                 # http://localhost:4400/admin/
   ```

   Pick the **Clean project** starter. You add your own types in the next step.
2. In the Studio, open the project and note two values:
   - the **project ID**: eight characters, also in the address bar and in `separe.config.ts`;
   - a **token** with the **Developer** role, from **Settings › API › Tokens**. It is for schema deploys and typegen from CI. On your own machine, `npx separe login` replaces it.

This is one Node process with SQLite, or Postgres and S3 later. Editors sign in to the Studio, content goes live on publish, and one server can hold several projects and sites. Put it on a server later with [Deployment](../self-hosting/deployment.md).

Want content to try first? This creates the demo project with posts, pages, authors and images, and prints the project ID and tokens. Run it in `my-cms`:

```bash
npx separe-server demo
```

### With Docker Compose

The same server in a container, from a checkout of the Separe repository, next to the site's own containers. It fits when the rest of your infrastructure is Compose. There is no published image yet ([Docker](../self-hosting/deployment.md#docker)).

```bash
git clone https://github.com/separecms/separe.git separe && cd separe
cp .env.example .env              # set SEPARE_PUBLIC_URL first
docker compose up -d --build      # listens on 127.0.0.1:4400
docker compose logs separe        # the one-time setup token for the first admin
```

## 3. Connect the site's repository

The schema lives in the site's repository, next to the code that renders it, as a Sanity project keeps its schema in code. A site that is not JavaScript gets a small `package.json` for the tooling only. Its pages read the HTTP API.

1. Install the client in the site's folder. For a non-JavaScript site, a dev dependency is enough.

   ```bash
   cd my-site
   npm install separe                # the SDK and the separe CLI
   ```

2. Put the connection into `.env.local` or `.env`, and keep both files out of git:

   ```bash
   # .env.local
   SEPARE_URL=http://localhost:4400   # the Separe server
   SEPARE_PROJECT_ID=i7598nwo         # your project ID
   SEPARE_DATASET=production
   SEPARE_TOKEN=tsk_...               # Developer token for the CLI in CI; not needed after separe login
   SEPARE_READ_TOKEN=tsk_...          # Viewer token, only for draft mode or a private dataset
   ```

3. Model only the section you move, in `separe.config.ts`. For a blog that already has URLs like `/blog/<slug>`, the type keeps the same slug:

   ```ts
   // separe.config.ts
   import { defineConfig, defineField, defineType } from 'separe/schema'

   const post = defineType({
     name: 'post',
     title: 'Post',
     type: 'document',
     fields: [
       defineField({ name: 'title', type: 'string', validation: { required: true } }),
       defineField({
         name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true },
       }),
       defineField({ name: 'publishedAt', type: 'datetime', validation: { required: true } }),
       defineField({ name: 'mainImage', type: 'image', options: { hotspot: true } }),
       defineField({ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] }),
       defineField({ name: 'seo', type: 'seo' }), // meta title, description, share image, robots
     ],
   })

   export default defineConfig({
     projectId: process.env.SEPARE_PROJECT_ID!,
     dataset: 'production',
     api: { url: process.env.SEPARE_URL! },
     schema: [post],
   })
   ```

4. Copy the `siteSettings` type from the project's starter schema in `my-cms/separe.config.ts` into this file too. Otherwise the deploy would remove it.
5. Sign in, check the connection, deploy and generate types:

   ```bash
   npx separe login                     # once per machine: opens the browser (uses SEPARE_URL)
   npx separe doctor                    # server, versions, project and a query
   npx separe schema deploy --dry-run   # what would change; nothing is saved
   npx separe schema deploy             # apply
   npx separe typegen --out separe.types.ts \
     --queries 'src/**/*.ts' --queries 'src/**/*.tsx'
   ```

The CLI reads `.env.local` first, then `.env`.

None of these variables may reach the browser. Do not give them a `NEXT_PUBLIC_`, `PUBLIC_`, `VITE_` or `NUXT_PUBLIC_` prefix. Published content of a public dataset needs no token at all ([Tokens and CORS](../guides/frontend-integration.md#tokens-and-cors)).

From now on, the schema changes in this repository, in pull requests, and CI deploys it with the Developer token ([Deploying the schema](../guides/content-modeling/deploying.md#deploying-the-schema)). Field types, references, Portable Text and validation: [Content modeling](../guides/content-modeling.md).

Typegen is for TypeScript sites. Other languages read the JSON as it comes ([TypeScript types](../guides/typescript.md)).

## 4. Adopt it step by step

Move one section, ship it, then the next. The rest of the site stays untouched.

### Render one section from Separe

Replace the section's data source (Markdown files, a database table, an old CMS call) with one GROQ query per page, and keep the templates. In JavaScript:

```ts
// lib/separe.ts: server-only
import { createClient } from 'separe'

export const client = createClient({
  apiHost: process.env.SEPARE_URL!,
  projectId: process.env.SEPARE_PROJECT_ID!,
  dataset: 'production',
  apiVersion: '2026-11-01',
  useCdn: true,
})

export const getPost = (slug: string) =>
  client.fetch(
    `*[_type == "post" && slug.current == $slug][0]{ title, publishedAt, mainImage, body, seo }`,
    { slug },
  )
```

Any other language sends the same query as one GET request:

```bash
curl -G "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/data/query/production" \
  --data-urlencode 'query=*[_type == "post" && slug.current == $slug][0]{ title, publishedAt, body }' \
  --data-urlencode '$slug="hello-world"'
```

The code for each stack (data module, caching, draft mode) is in the [framework guides](../guides/frameworks/README.md). PHP, Python, Swift and Kotlin are in [Other languages](../guides/frameworks/other-languages.md).

### Keep the routes

The site keeps owning its routes. `/blog/[slug]` stays a route of your framework, and only its data comes from Separe.

Two settings make Separe know the URLs too. Then the Studio's **Preview**, sitemaps, hreflang and internal links (`separe::url()`) point at the right pages.

1. In **Settings › Websites**, set the site's public URL.
2. In **Settings › Languages & URLs › Permalinks**, set the same pattern the site uses, for example `/blog/{slug}` or `/news/{yyyy}/{mm}/{slug}` ([Permalinks](../guides/urls-and-routing.md#3-permalinks)).

### Redirects for moved pages

When a slug or a URL pattern changes during the move, add the old URLs in **Settings › Languages & URLs › Redirects**. Add them one at a time, or import a CSV (`from,to,status`) with a preview first. Later slug changes in the Studio redirect on their own.

The site applies the redirects in one of three ways ([Redirect manager](../guides/urls-and-routing.md#redirect-manager)):

- **Next.js:** `createSepareProxy` reads a snapshot and applies redirects before your routes ([URLs and routing: Next.js](../guides/urls-and-routing.md#9-nextjs)). Pull the snapshot with:

  ```bash
  npx separe pull routes --out separe.routing.json
  ```

- **Any server:** in the 404 handler, call `client.routes.resolve(path)`, or `GET /p/:projectId/v1/routes/:dataset/resolve?path=`. For a moved page it answers with `status: 308` and `redirect` ([Resolving URLs](../guides/urls-and-routing.md#6-resolving-urls)).
- **Static hosting:** export the CSV from the same screen, and add the rules to your host's redirect file.

### Images through Separe

Upload images with the content. The import routes in [step 5](#5-bring-the-content-over) do it from URLs. Render them with Separe's image URLs: resized, cropped around the editor's hotspot and served as AVIF or WebP ([Images](../guides/frontend-integration.md#images)).

- In JavaScript, `createImageUrlBuilder` from `separe/image` builds them.
- In other languages, the query returns the URL with `separe::imageUrl(mainImage, { "w": 1200, "auto": "format" })`.

Images that stay on the old site can stay where they are. Move them section by section.

### SEO fields

The `seo` field in the type above gives each page a meta title, description, share image and robots settings. They fall back to the site defaults in **Site settings**. Render them into the page's `<head>` as the old templates did. Next.js has helpers for it ([SEO](../guides/seo.md)).

Keep existing canonical URLs and sitemaps until the section's permalink is set. Then Separe can produce the sitemap entries (`client.routes.sitemap()`).

## 5. Bring the content over

1. Import into a dataset you can throw away, or run with `--dry-run` first.
2. Check the result in the Studio.
3. Import into `production`.

Each source has its own page, and [Migrating to Separe](../guides/migrating/README.md) has the plan they share. This is the map.

**WordPress.** Convert ACF field groups to types, then move the posts from the WP REST API with the mutate API, keeping their dates ([Migrating from WordPress](../guides/migrating/wordpress.md)).

```bash
npx -p @separecms/server separe-server migration import-acf acf-export.json --out schemaTypes/acf.ts
```

**Sanity.** Export the dataset and import the archive as it is, assets included ([Migrating from Sanity](../guides/migrating/sanity.md)).

```bash
npx sanity@latest datasets export production production.tar.gz
npx separe-server dataset import production.tar.gz --project <id> --dataset production --dry-run
npx separe-server dataset import production.tar.gz --project <id> --dataset production
```

**Markdown or MDX files.** Write a small script that reads the front matter and sends each file as a document. The body can stay Markdown: writes accept Markdown for Portable Text fields and convert it ([Input normalization](../reference/mutations-and-actions.md#input-normalization)). Components inside MDX become custom blocks ([Migrating from Markdown](../guides/migrating/markdown.md)).

**Notion.** Export the workspace as Markdown and CSV, or read the Notion API. A script writes the pages as a page tree and rewrites links between pages ([Migrating from Notion](../guides/migrating/notion.md)).

**CSV, JSON or a database.** Turn the rows into documents (`_id`, `_type` and the fields). Send them through the [mutate API](../reference/mutations-and-actions.md) in batches, or as one NDJSON file ([Import an archive](../self-hosting/backups-and-migration.md#import-an-archive)). Categories and tags go in with the taxonomy CSV import ([Taxonomies](../guides/taxonomies.md#import-and-export-csv--json)). Flat rows of one type need no script: the CSV import ([Migrating from other CMSes and spreadsheets](../guides/migrating/other-sources.md)).

```bash
npx separe-server dataset import posts.ndjson --project <id> --dry-run
```

**Images from the old site.** The import route downloads each file and returns the asset to reference ([HTTP API: Assets](../reference/http-api/assets.md)):

```http
POST /p/:projectId/v1/assets/import/:dataset
{ "url": "https://www.example.com/images/team.jpg", "altText": "The team in the office" }
```

Files on disk go up with the CLI, which prints each asset id:

```bash
npx separe media upload images/*.jpg
```

**Another Separe project or server.** Export selected documents with their media, then import them into the other project ([Move documents to another project](../self-hosting/backups-and-migration.md#move-documents-to-another-project)):

```bash
npx separe-server dataset export production --project <id> \
  --ids post-1,post-2 --references direct --out posts.tar.gz
npx separe-server dataset import posts.tar.gz --project <other id> \
  --dataset production --conflict skip --dry-run
```

### A Markdown file in one request

Write the document to a file:

```json
{ "_id": "post-hello-world", "_type": "post", "title": "Hello world", "slug": "hello-world",
  "publishedAt": "2024-05-03T09:00:00Z", "body": "## Intro\n\nThe **first** post." }
```

Then send it from the site's repository with a Developer or Editor token (`SEPARE_TOKEN`). `publishedAt` stays as you send it.

```bash
npx separe documents create hello.json --replace --dry-run
npx separe documents create hello.json --replace
```

- `--replace` overwrites a document with the same `_id`, so the script can run again.
- An `_id` without `drafts.` writes the published document. `drafts.post-hello-world` writes a draft, which you publish later:

  ```bash
  npx separe documents publish post-hello-world
  ```

- A file can hold an array of documents, or NDJSON with one document per line. `-` reads standard input, so a script can pipe its output:

  ```bash
  node convert.mjs | npx separe documents create - --replace
  ```

The same request over HTTP is `POST /p/:projectId/v1/data/mutate/:dataset` ([Mutations](../reference/mutations-and-actions.md#mutations)).

### Where to run the server CLI

`npx separe-server dataset import` is the server CLI ([Running the CLI](../reference/cli.md#running-the-cli)):

- in the `my-cms` folder, with the server stopped;
- or against the running server, with `--url`, `--project` and an admin `--token`;
- outside a server folder, `npx -p @separecms/server separe-server …` fetches it.

An agent connected over MCP can do the same import from a folder of files ([step 7](#7-let-coding-agents-work-on-the-content)).

## 6. Updates, previews and webhooks on your hosting

### Updates on publish

Without anything else, cache published queries for a short time: `revalidate: 60` in Next.js, a `Cache-Control` max-age elsewhere.

To update the moment an editor publishes:

1. Add a webhook in **Settings › API › Webhooks** that calls a route on your site.
2. Sign it with a secret the site knows as `SEPARE_WEBHOOK_SECRET`.
3. Handle the call on the site, depending on the hosting:
   - **Vercel, Netlify and other serverless hosts:** a route handler that verifies the signature and revalidates by cache tag. Next.js has `createRevalidateHandler` from `separe/next/revalidate`. Other frameworks use `readWebhook` from `separe/webhooks` ([Caching and revalidation](../guides/frontend-integration.md#caching-and-revalidation)).
   - **Your own Node server:** the same route clears an in-process query cache (`createQueryCache` from `separe/live`). `startLive` can clear it even sooner.
   - **Static builds:** point the webhook at the host's deploy hook and rebuild ([Rebuild on publish](../guides/frameworks/static-sites.md#rebuild-on-publish)).
   - **Other languages:** verify `separe-signature` with the verifiers in the [Webhooks reference](../reference/webhooks.md#verifiers).

### Draft preview

Editors see unpublished changes on the real site through draft mode ([Draft mode and previews](../guides/frontend-integration.md#draft-mode-and-previews)).

1. Add an enable route to the site.
2. Set its URL in **Settings › Websites › Draft preview**.

Draft mode needs a server-rendered deployment and `SEPARE_READ_TOKEN`. A static site gets a separate preview deployment instead.

### CORS

Requests from the site's server need no CORS entry. Only code that calls Separe from the browser needs one: client-side search, live updates or a single-page app. Add the site's origin under **Settings › API › CORS origins**, or with an admin token:

```bash
npx separe cors add https://www.example.com
```

### Live updates

If you want them: pages that refresh while an editor types, or a widget that shows new posts without a reload ([Live updates](../guides/frontend-integration.md#live-updates)).

## 7. Let coding agents work on the content

A coding agent in the site's repository (Claude Code, Cursor, Codex, VS Code) can model content, deploy the schema, import content and write drafts. Give it two things, the MCP server and the client skills. Sign in once, then connect the agents:

```bash
npx separe login --url https://cms.example.com
npx separe agents --scope project   # .mcp.json, .cursor/mcp.json and others (OAuth, no secret in files), and the skills in .claude/skills
```

`separe agents` takes the server from `--url`, `SEPARE_URL` or your login.

Over MCP, the agent reads the schema and writes drafts with your permissions. Publishing, schema changes and admin are yours to choose on the consent screen ([Connect an agent](connect-an-agent.md#3-choose-what-the-agent-may-do)). To let the agent run the whole setup, point it at the [Quickstart for AI coding agents](ai-coding-agents.md).

## 8. Checklist before going live

- [ ] The server runs on its production address with HTTPS, backups and a monitored `/healthz` ([Production checklist](../self-hosting/deployment.md#production-checklist)).
- [ ] The site's environment has `SEPARE_URL`, `SEPARE_PROJECT_ID` and only the tokens it needs, server-side: none for published content of a public dataset, a Viewer token for draft mode.
- [ ] The schema deploys from CI (`npx separe schema deploy` with a Developer token), and `npx separe doctor` passes against the production server.
- [ ] Every page of the moved section renders from Separe, and the old data source is no longer read.
- [ ] Old URLs answer with a redirect or the same page. Crawl the old sitemap and check for 404s.
- [ ] **Settings › Websites** has the public URL, and the permalinks match the site's routes. The Studio's **Preview** opens the right page.
- [ ] The webhook is created, **Send test** succeeds, and a publish shows on the site.
- [ ] Draft preview works for an editor, if you use it, and draft pages are never cached.
- [ ] Browser calls work from the site's origin (CORS), if there are any.
- [ ] Meta titles, descriptions, canonical URLs and the sitemap match what the old pages had.
- [ ] Editors are invited with the right roles ([Access control](../guides/access-control.md)).
