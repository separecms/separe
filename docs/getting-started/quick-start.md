---
updated: 2026-12-12
---

# Quick start

Go from nothing to a Next.js page that lists posts you modeled in code and published in the Studio, in about 15 minutes. The steps follow Sanity's quick start: run the CMS, define the schema in TypeScript, deploy it, write content and query it.

- To let a coding agent do it, point it at the [Quickstart for AI coding agents](ai-coding-agents.md).
- **Already have a website?** Keep it and move one section to Separe at a time: [Add Separe to an existing website](existing-website.md).

You need [Node.js 24](https://nodejs.org) or newer. Separe is two npm packages ([Ecosystem: npm packages](ecosystem.md#npm-packages)):

- the server `@separecms/server`, which `npm create separe` sets up;
- the client `separe`, which the website installs.

```mermaid
flowchart LR
  code["separe.config.ts<br/>(defineType)"] -- "npx separe schema deploy" --> cms["Separe server<br/>schema · documents"]
  studio["Studio<br/>write and publish"] --> cms
  cms -- "client.fetch(GROQ)" --> site["Next.js site"]
```

**On this page**

- [1. Run Separe](#1-run-separe)
- [2. Open the project](#2-open-the-project)
- [3. Create the site](#3-create-the-site)
- [4. Define the schema in code](#4-define-the-schema-in-code)
- [5. Deploy the schema](#5-deploy-the-schema)
- [6. Write and publish in the Studio](#6-write-and-publish-in-the-studio)
- [7. Query from Next.js](#7-query-from-nextjs)
- [Next steps](#next-steps)

## 1. Run Separe

```bash
npm create separe my-cms -- --project "My site"   # installs the server, then asks four questions
cd my-cms
npm start                                         # http://localhost:4400/admin/
```

`npm create separe` makes the `my-cms` folder and installs the server and the `separe` client into it. Then it runs the setup, `separe-server init`. Like `sanity init`, it asks four things. Enter accepts each default:

1. **Where Separe runs**: this computer.
2. **The public URL**: `http://localhost:4400`.
3. **The first admin's email**: type yours. Init creates the admin and prints a generated password once.
4. **The starter schema**:
   - **Clean project** (Enter) is one *Site settings* document with the site name and the SEO plugin's site defaults.
   - **Blog** adds posts, pages, authors and categories.

   Nothing else is predefined. `--template blog` answers this question from the command line.

With the admin, init creates the project *My site* and deploys the starter schema to it. It also writes the same schema as code to `my-cms/separe.config.ts`, with the project ID filled in.

**Pressed Enter at the email?** Then there is no admin yet.

1. Open the Studio. It asks for a one-time setup token. Init wrote it to `.env` as `SEPARE_SETUP_TOKEN`.
2. Create the admin, then the project, with **New project**.
3. Put the project's ID into `separe.config.ts` as `projectId`.

Production setups (Postgres, S3, email, Docker, TLS) are in [Install and configure](../self-hosting/install-and-configure.md).

## 2. Open the project

Open `http://localhost:4400/admin/`, sign in and open *My site*. **Content** lists **Site settings** first, because the [Structure](../guides/structure.md) of the starter schema puts it there.

Connect the website you are about to create. The dashboard's **Getting started** list has **Connect your website**:

1. Click **Connect your website**.
2. Keep the address `http://localhost:3000` and the framework **Next.js**, and click **Connect website**. Separe allows requests from that address (CORS), sets the draft preview URL and generates the preview secret.
3. Click **Create a read token**.
4. Copy the `.env.local` the dialog shows. The read token in it is shown once.

The project ID, an eight-character id such as `i7598nwo`, is in that file, in `separe.config.ts`, in the address bar (`/admin/p/i7598nwo/…`) and under **Settings › General**.

## 3. Create the site

1. Next to the `my-cms` folder, create a Next.js app and install the client:

   ```bash
   npx create-next-app@latest my-site --ts --app --eslint --no-tailwind --no-src-dir --import-alias '@/*'
   cd my-site
   npm install separe
   ```

2. Paste the dialog's values into `.env.local` at the root of `my-site`:

   ```bash
   # .env.local
   SEPARE_URL=http://localhost:4400
   SEPARE_PROJECT_ID=i7598nwo       # your project ID
   SEPARE_DATASET=production
   SEPARE_READ_TOKEN=tsk_...        # the read token; never prefix it with NEXT_PUBLIC_
   SEPARE_PREVIEW_SECRET=...        # for draft previews (Next.js guide)
   ```

3. Check the connection:

   ```bash
   npx separe doctor
   ```

   It checks that the server answers, the versions match, the project is readable and a query runs.

`separe` is the client: the SDK and the `separe` CLI. It is plain JavaScript with no dependencies, so `next.config.ts` stays as it is.

Next.js and the `separe` CLI both read `.env.local`, and `create-next-app` already keeps `.env*` out of git. Like Next.js, the CLI reads `.env.local` and then `.env` in the current folder.

## 4. Define the schema in code

The schema is the TypeScript in `my-cms/separe.config.ts`, as a Sanity Studio's schema is the code in its folder. The clean starter has the site settings singleton. It holds the site name and the SEO plugin's site defaults: title template, homepage description, share image and logo.

```ts
// separe.config.ts (written by separe init)
const siteSettings = defineType({
  name: 'siteSettings',
  title: 'Site settings',
  type: 'document',
  icon: 'settings',
  singleton: true, // one document; "perSite" for one per site
  fields: [
    defineField({
      name: 'siteName', title: 'Site name', type: 'string', validation: { required: true, max: 60 },
    }),
    defineField({ name: 'seo', title: 'SEO', type: 'seoSite' }),
  ],
})
```

Now add a document type for blog posts. The Blog starter has one already, so with it, skip to step 5.

1. Put the type in its own file next to the config:

   ```ts
   // my-cms/schemaTypes/postType.ts
   import { defineField, defineType } from 'separe/schema'

   export const postType = defineType({
     name: 'post',
     title: 'Post',
     type: 'document',
     fields: [
       defineField({ name: 'title', type: 'string', validation: { required: true } }),
       defineField({
         name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true },
       }),
       defineField({ name: 'publishedAt', type: 'datetime', validation: { required: true } }),
       defineField({ name: 'image', type: 'image', options: { hotspot: true } }),
       defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
     ],
   })
   ```

2. Import it in `separe.config.ts` and add it to `schema`:

   ```ts
   // separe.config.ts
   import { defineConfig, defineField, defineType } from 'separe/schema'
   import { defineStructure } from 'separe/structure'
   import { postType } from './schemaTypes/postType.ts'

   // … siteSettings as above …

   export default defineConfig({
     projectId: 'i7598nwo', // your project ID
     dataset: 'production',
     api: { url: 'http://localhost:4400' },
     schema: [siteSettings, postType],
     structure: defineStructure((S) =>
       S.list().title('Content').items([
         S.document().schemaType('siteSettings').title('Site settings').icon('settings'),
         S.divider(),
         ...S.documentTypeListItems({ exclude: ['siteSettings'] }), // every other type, Post included
       ]),
     ),
   })
   ```

One difference from Sanity: validation is a rule object, not a `(rule) => rule.required()` function. Write `{ required: true }`, `{ max: 120 }` or a list of them. The schema is stored as JSON on the server, so `defineField` refuses functions.

Node runs this file directly, so relative imports keep their `.ts` extension.

The schema can live in the website's repository instead. Move `separe.config.ts` and `schemaTypes/` there, install `separe`, and deploy from that folder. The commands are the same.

## 5. Deploy the schema

In `my-cms`:

```bash
npx separe login --url http://localhost:4400   # once: signs the CLI in through the browser
npx separe schema diff                         # what would change; nothing is saved
npx separe schema deploy                       # dry run first, then apply
```

```text
Schema deploy: ./separe.config.ts → http://localhost:4400 (project i7598nwo) (server version 1, owner code)

     CHANGE      PATH
  +  type_added  post

1 change, 0 breaking, 0 documents would fail validation.
✓ Deployed schema version 2.
```

Instead of `separe login`, create a token with the **Developer** role in **Settings › API › Tokens** and put it in `SEPARE_TOKEN`, in `my-cms/.env.local` or in CI's environment. The CLI reads `.env.local`, then `.env`, in the current folder.

The project's schema is now owned by code. The Studio shows it read-only, and the next change is another edit and `schema deploy`. A change that would make existing documents fail validation needs `--force`. [Content modeling](../guides/content-modeling.md) covers every field type, validation, the Structure and deploying from CI.

## 6. Write and publish in the Studio

1. Reload the Studio. **Content** now lists **Site settings** and **Post**.
2. Open **Site settings**, fill in the site name and its SEO defaults (tagline, description, share image), and publish it. Every page's title, description and share card fall back to them ([SEO](../guides/seo.md#site-defaults-and-the-homepage)).
3. Open **Post**, click **New** and type a title.
4. Click **Generate** next to the slug, and pick a date for *Published at*.
5. Click **Publish** (`⌘↵`).

Every edit is saved as a draft first, and **Publish** makes it public. The status in the footer shows *Draft*, *Changed* or *Published*. Publishing is blocked while a required field is empty ([Drafts and publishing](../guides/drafts-and-publishing.md)).

## 7. Query from Next.js

1. Create the client once:

   ```ts
   // lib/separe.ts
   import { createClient } from 'separe'

   export const client = createClient({
     apiHost: process.env.SEPARE_URL!,
     projectId: process.env.SEPARE_PROJECT_ID!,
     dataset: 'production',
     apiVersion: '2026-11-01',
     useCdn: true,
   })
   ```

2. Fetch the posts in a server component with a GROQ query:

   ```tsx
   // app/page.tsx
   import { defineQuery } from 'separe'
   import { client } from '@/lib/separe'

   const POSTS_QUERY = defineQuery(`
     *[_type == "post" && defined(slug.current)] | order(publishedAt desc)[0...12]{
       _id, title, slug, publishedAt
     }`)

   export default async function Home() {
     const posts = await client.fetch(POSTS_QUERY, {}, { next: { revalidate: 30 } })
     return (
       <main>
         <h1>Posts</h1>
         <ul>
           {posts.map((post) => (
             <li key={post._id}>{post.title} · {new Date(post.publishedAt).toLocaleDateString()}</li>
           ))}
         </ul>
       </main>
     )
   }
   ```

3. Generate the types for the query. The CLI reads the deployed schema from the server, with the values in `.env.local`:

   ```bash
   npx separe typegen --out separe.types.ts --queries 'app/**/*.tsx'
   ```

   The file declares `PostsQueryResult` and registers it on the `separe` module, so `client.fetch(POSTS_QUERY)` returns that type instead of `any`, and `post` in the page is typed ([TypeScript types](../guides/typescript.md)). Run it again after a schema or query change.

4. Start the site and open `http://localhost:3000`. Your post is there.

   ```bash
   npm run dev
   ```

Published content in the public `production` dataset needs no token. The page refreshes its data at most every 30 seconds.

### Sample content

To explore sample content instead, create the demo project. Run this in the `my-cms` folder:

```bash
npx separe-server demo
```

Sign in as `demo@example.com` with the password `demo`. The Demo site shows every feature with sample content: a team with roles, releases, German translations, forms, automations and more. What it contains, and how to create it with real photos and videos: [The demo project](demo.md). Preview in the demo shows its example website, which runs from the Separe repository: [The website](demo.md#the-website).

## Next steps

- **Update on publish** instead of every 30 seconds, and **preview drafts** with the preview secret from step 2: the [Next.js guide](../guides/frameworks/nextjs.md). Other frameworks: [Frameworks](../guides/frameworks/README.md).
- **Give posts a URL and SEO fields**: a URL pattern such as `/blog/{slug}` in **Settings › Languages & URLs** ([URLs and routing](../guides/urls-and-routing.md)), then `defineField({ name: 'seo', type: 'seo' })` on the type ([SEO](../guides/seo.md)).
- **Model more content**: references, images, Portable Text, page builders, the Studio's Structure and forms: [Content modeling](../guides/content-modeling.md).
- **Let an agent help**: point your coding agent at the [Quickstart for AI coding agents](ai-coding-agents.md). Or [connect an agent](connect-an-agent.md) yourself: this adds the MCP server at `/mcp` to your coding agents and installs the agent skills.

  ```bash
  npx separe agents
  ```

- **Invite editors** and create tokens for your site: [Access control](../guides/access-control.md).
- **Run it another way on your computer** (Docker Desktop, a local LLM for AI features): [Run Separe locally](../self-hosting/local.md).
- **Put it on a server**: a step-by-step guide for your provider in [Server providers](../self-hosting/providers/README.md), and every setting in [Deployment](../self-hosting/deployment.md).
- **Learn the terms**: [Concepts](concepts.md).
