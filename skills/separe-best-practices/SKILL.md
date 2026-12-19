---
name: separe-best-practices
description: Separe development best practices for a website, app or plugin repository - setup with the separe package and CLI, schema as code (defineType, defineField, defineArrayMember, defineConfig, separe schema diff and deploy), the Studio Structure and project dashboard (defineStructure, defineDashboard), GROQ-lite queries (defineQuery, params, perspectives, cache tags), typegen, Next.js (separe/next, defineLive, separeFetch, createRevalidateHandler, VisualEditing), Astro, SvelteKit, Nuxt, React Router, Angular, static sites and other languages, images (createImageUrlBuilder, separeImageLoader, hotspot), Portable Text (toHTML), draft mode and visual editing (stega, stegaClean), live content and webhooks, website forms (defineForm, validateForm), localization and routing, SEO and GEO, and server plugins (definePlugin). Use when a repository imports separe, has a separe.config.ts, calls createClient, writes GROQ, builds or debugs a site on Separe CMS, or reviews Separe frontend, schema or plugin code.
license: MIT
compatibility: For a website, app or plugin repository that depends on the separe npm package (Node 24 or newer for the CLI). Needs no MCP connection; the separe CLI reaches the Separe server over HTTP with a token or a stored separe login.
metadata:
  audience: client
  separe-version: ">=0.97.0"
---

# Separe best practices

> **Audience:** client skill, for a coding agent in a website or plugin repository; no MCP connection needed. **Targets:** `separe >=0.97.0`. Map of skills, packages and agent surfaces: [Ecosystem](../../docs/getting-started/ecosystem.md).

Separe is a self-hosted headless CMS that works the Sanity way: the schema is TypeScript in the site's repository, content is queried with GROQ (Separe's GROQ-lite), rich text is Portable Text, and editors write drafts and publish in the Studio. A website needs one package, `npm install separe`: the SDK (every entry point, zero runtime dependencies) and the `separe` CLI, under the MIT License. The server is a separate package (`@separecms/server`, AGPL) that a website never installs.

This skill is an index. Read the one or two references that match the task; each has the rules, incorrect and correct examples, and links to the documentation page for depth.

## When to Apply

- Setting up a website, app or plugin repository against a Separe server, or checking why the CLI cannot reach it.
- Adding or changing content types, fields, validation or the Studio's Structure in `separe.config.ts`.
- Writing GROQ queries, generating TypeScript types, building pages.
- Integrating a framework: Next.js, Astro, SvelteKit, Nuxt, React Router, Angular, a static site generator, a native app or a non-JavaScript backend.
- Images, Portable Text, draft previews, visual editing, live updates, revalidation on publish, website forms, languages and URLs, SEO and GEO.
- Writing, testing or packaging a server plugin.
- Reviewing a Separe codebase, or debugging stale pages, empty queries and broken previews.

Related client skills: `separe-content-modeling` (how to shape the model) and `separe-migration` (moving content in from WordPress, Sanity or Markdown). To upgrade Separe, read the [upgrade guide](../../docs/self-hosting/deployment.md#upgrading).

## Global Rules

1. **The schema is code when a repository exists.** Edit `separe.config.ts`, run `npx separe schema diff`, show the user the changes and the impact, then `npx separe schema deploy`. Never pass `--force` or `--takeover` without the user's explicit agreement, and never in CI.
2. **No secret reaches the browser or the repository.** Read tokens, deploy tokens, form tokens, the webhook secret and the preview secret live in server-only environment variables: never with a public prefix (`NEXT_PUBLIC_`, `PUBLIC_`, `VITE_`, `NUXT_PUBLIC_`), never in Angular `environment.ts`, never in an app binary, never committed. The browser reads a public dataset without a token.
3. **Public pages show only public content.** Render published content (the default perspective); drafts only in draft mode, never cached. A server token that can read private types (form submissions), private documents (a type with `perDocumentVisibility` named in its `types.read`) or a private dataset never feeds a public page or API response; filter every query by `_type`. The site's read token without that grant simply does not see private documents: the page is a 404.
4. **Agents and scripts write drafts; people publish.** Publish only when the user asks for it and the token allows it.
5. **Use the SDK, not hand-written requests.** `createClient` from `separe`, the framework helpers and `separe/image` build the URLs, headers, tags and signatures. Plain HTTP is for other languages only. A site's server (SSR, builds) queries with its read token even for public content: anonymous queries share a time budget per address (`429 query_rate_limited`). `defineLive({ serverToken })` sends it with published queries too, with `visibility: 'public'` (the server answers with the public view); elsewhere pass `{ token, visibility: 'public' }` to `client.fetch` for public pages.
6. **GROQ takes parameters.** Pass values as `$params`; never build a query by string concatenation. Mark every query with `defineQuery()` and run `npx separe typegen` after schema or query changes.
7. **Arrays have `_key`.** Project `_key` with array items and use it as the render key (React `key`, Vue `:key`); an index breaks visual editing and reordering.
8. **Clean stega before logic.** In draft mode strings carry invisible markers: `stegaClean()` every value used in metadata, comparisons, URLs, dates or keys.
9. **Validation is a rule object.** `validation: { required: true, max: 120 }`, not Sanity's `(rule) => …` builder; `defineField` refuses functions.
10. **Versions match.** Pin `separe` in `package.json` to the server's minor version; `npx separe doctor` warns when they differ; the [upgrade guide](../../docs/self-hosting/deployment.md#upgrading) has the steps.
11. **Settings belong to people.** Tokens, webhooks, CORS origins, preview URLs and modules are set by a person in the Studio (the references name the screen) or over HTTP with their admin token. Never ask for an admin token to be pasted into chat.
12. **Verify, do not guess.** Check exports in the package's `exports` map or the [SDK reference](../../docs/reference/sdk.md), commands with `npx separe <command> --help`, and the connection with `npx separe doctor`.

## Quick Reference

### Setup and schema

- [get-started](references/get-started.md) - a new project (create it, then deploy), install the package, connect the CLI (env, `separe login`), `doctor`, the first deploy and query, content from the repository (`documents create`, `media upload`), agent skills
- [schema](references/schema.md) - `defineType` and `defineField`, field types, validation rules, diff and deploy, owner, renames, CI
- [structure](references/structure.md) - the Studio's navigation with `defineStructure`, singletons, porting Sanity's Structure Builder
- [dashboard](references/dashboard.md) - the project dashboard in code with `defineDashboard`, deployed with the schema, managed in code, pulling an arranged one
- [groq](references/groq.md) - GROQ-lite queries, params, perspectives, cache tags, Separe functions, differences from GROQ, performance
- [typegen](references/typegen.md) - `defineQuery`, `separe typegen`, typed `client.fetch`, typed forms

### Frameworks

- [nextjs](references/nextjs.md) - `separe/next`: `defineLive`, `separeFetch`, revalidation, draft mode, `<VisualEditing />`, routing proxy
- [astro](references/astro.md) - Astro server rendering with the framework-neutral helpers
- [sveltekit](references/sveltekit.md) - SvelteKit hooks, load functions and routes
- [nuxt](references/nuxt.md) - Nuxt `runtimeConfig`, server routes and `refreshNuxtData`
- [react-router](references/react-router.md) - React Router (framework mode) loaders and middleware
- [angular](references/angular.md) - Angular SSR with Express routes
- [static-sites](references/static-sites.md) - static builds and rebuild webhooks
- [other-languages](references/other-languages.md) - native apps and non-JavaScript backends over HTTP

### Content and delivery

- [images](references/images.md) - the image URL builder, hotspot and crop, `srcset`, `next/image`, placeholders, the media host
- [portable-text](references/portable-text.md) - rendering rich text, custom blocks, plain text, writing Markdown
- [visual-editing](references/visual-editing.md) - draft mode, the Presentation tool, stega, the overlay, `data-separe`
- [live-and-revalidation](references/live-and-revalidation.md) - cache tags, the query cache, signed webhooks, live content
- [forms](references/forms.md) - `defineForm`, form settings, `validateForm`, write-only tokens, test submissions
- [localization](references/localization.md) - `$lang`, `separe::locale`, translations, URLs, hreflang, the UI dictionary
- [search](references/search.md) - site search with `client.search` and `separe/search`, highlights, facets, field weights (`options.search`)
- [seo-geo](references/seo-geo.md) - the `seo` field, metadata, sitemaps, robots, JSON-LD, `llms.txt` and Markdown pages
- [plugins](references/plugins.md) - writing, testing, packaging and publishing a server plugin, its settings screens, website-facing routes and its license

## How to Use

1. New repository or a broken connection: start with [get-started](references/get-started.md).
2. Building pages: read the framework reference, then the cross-cutting reference for the feature (images, previews, revalidation, forms, languages).
3. Changing the model: [schema](references/schema.md) for the code and the deploy, and the `separe-content-modeling` skill for the design decision.
4. Read further references only when the task crosses into them. The documentation pages they link are the full source; the [docs index](../../docs/README.md) lists every page.
5. Before you report back, run what the reference says to verify (`npx separe schema diff`, `npx separe typegen`, `npx separe doctor`, the site's own build and tests).
