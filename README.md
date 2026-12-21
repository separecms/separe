<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/lockup-on-dark.svg">
    <img src="brand/lockup.svg" height="88" alt="Separe">
  </picture>
</p>

<p align="center"><strong>The headless CMS for every editor, AI agent and developer.</strong></p>

<p align="center">Structured content, a polished editing Studio, automations and a built-in MCP server, in one self-hosted Node process.</p>

<p align="center">
  <img src="https://img.shields.io/badge/release-0.212.0-2B3FD8" alt="Release 0.212.0">
  <img src="https://img.shields.io/badge/node-%E2%89%A524-141E6B?logo=node.js&logoColor=white" alt="Node.js 24+">
  <img src="https://img.shields.io/badge/storage-SQLite%20%C2%B7%20Postgres-0D1026" alt="SQLite or Postgres">
  <img src="https://img.shields.io/badge/license-AGPL--3.0%20%C2%B7%20MIT%20client-545A70" alt="AGPL-3.0 server, MIT client">
  <img src="https://img.shields.io/badge/status-beta-1A2896" alt="Beta">
</p>

<p align="center">
  <a href="docs/self-hosting/install-and-configure.md">Install</a> ·
  <a href="docs/getting-started/quick-start.md">Quick start</a> ·
  <a href="docs/guides/frameworks/README.md">Frameworks</a> ·
  <a href="docs/getting-started/connect-an-agent.md">AI agents</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://x.com/separecms">X</a> ·
  <a href="mailto:separe@separe.dev">Contact</a>
</p>

> [!NOTE]
> **Public beta.** Separe is at 0.x: APIs and the schema format can change in a minor release before 1.0. The changelog marks each such change as **Breaking**, with upgrade notes. Upgrades keep your data. Pin a version, and tell us what breaks.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/studio-presentation-dark.png">
  <img src="docs/images/studio-presentation.png" alt="The Separe Studio: visual editing of a live page with the document editor beside it">
</picture>

Separe is a self-hosted headless CMS that works like Sanity. You define the schema in TypeScript and deploy it from your repository, editors write and publish in the Studio, websites query content with GROQ-lite, and AI agents work on it through an MCP server. It runs as one Node.js process with three runtime dependencies, on SQLite or Postgres.

## Why Separe

- **The Sanity way, on your own server.** `defineType` and `defineField` in `separe.config.ts`, `npx separe schema deploy`, drafts and releases, perspectives, GROQ-lite, a client shaped like `@sanity/client` and Next.js helpers shaped like `next-sanity`. Open source, no cloud account.
- **Agents are first-class users.** An MCP server with about 30 core tools plus `call_api` for every route, your schema in the tool descriptions, errors with a hint, dry runs for risky writes, and agent policies with human approval. Agents draft, people publish.
- **Simple to start, room to grow.** A new project is a name. Modules switch larger areas on or off: AI and forms are on, automations, firewall, advanced email, the translation workflow and analytics wait until you turn them on. Start on SQLite, move to Postgres and S3 when you need them.

## Top features

<table>
  <tr>
    <td width="50%" valign="top"><h3>Model your content</h3><ul><li>Schema as code, the Sanity way, or built step by step in the Studio</li><li>Sanity's field types and Portable Text, plus video and audio</li><li>Page builders, taxonomies and forms</li></ul></td>
    <td width="50%" valign="top"><h3>Edit</h3><ul><li>Visual editing on your live site</li><li>Notion-style pages with table and board views</li><li>Real-time editing with everyone's carets</li></ul></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><h3>Publish</h3><ul><li>Drafts, history and restore</li><li>Releases and scheduled publishing</li><li>Comments, tasks and notes for the team</li></ul></td>
    <td width="50%" valign="top"><h3>Deliver</h3><ul><li>GROQ queries with generated types</li><li>Next.js, Astro, SvelteKit, Nuxt and more</li><li>Live updates and fast cached reads</li></ul></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><h3>Grow</h3><ul><li>Several languages and websites per project</li><li>SEO and GEO built in</li><li>A firewall for bots and AI crawlers</li></ul></td>
    <td width="50%" valign="top"><h3>Work with AI</h3><ul><li>A built-in MCP server for your agents</li><li>Agents draft, people approve and review</li><li>An assistant, custom agents and automations with AI steps</li></ul></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><h3>Run it yourself</h3><ul><li>One Node process on SQLite or Postgres</li><li>Backups, staging and organizations</li><li>Open source (AGPL), no cloud account</li></ul></td>
    <td width="50%" valign="top"><h3>Extend</h3><ul><li>Plugins for fields, blocks and Studio panels</li><li>MCP tools and automation steps from plugins</li><li>Agent skills for your coding agent</li></ul></td>
  </tr>
</table>

Every feature, with links to its docs: [Features](#features).

## Quick start

### 1. Run the server

**On your computer, with Docker** (Docker Desktop, OrbStack or Colima on macOS; WSL 2 on Windows; Linux). Separe runs on `http://localhost:4400/admin/`:

```bash
curl -fsSL https://separe.dev/install.sh | bash
```

**On a server.** On a Linux server the same script installs Separe with Docker, a database and HTTPS:

```bash
curl -fsSL https://separe.dev/install.sh | sudo bash
```

**Without Docker.** You need [Node.js 24](https://nodejs.org) or newer, on any system:

```bash
npm create separe my-cms     # installs @separecms/server, then four questions: where it runs, the URL, the first admin, the starter schema
cd my-cms && npm start       # http://localhost:4400/admin/
```

- A server that already runs a web server keeps it: add `--behind-proxy` ([how](docs/self-hosting/install-script.md#on-a-server-that-already-runs-a-web-server)).
- The script installs Docker on Ubuntu and Debian servers. Elsewhere it uses the Docker you have ([what it needs](docs/self-hosting/install-script.md#on-your-computer)).
- [The install script](docs/self-hosting/install-script.md) lists its options; [Install and configure](docs/self-hosting/install-and-configure.md) covers every other way to run Separe.

### 2. Connect your website

Create a project in the Studio. In your website's repository, install the client and define the schema:

```bash
npm install separe
```

```ts
// separe.config.ts
import { defineConfig, defineField, defineType } from 'separe/schema'

const post = defineType({
  name: 'post',
  type: 'document',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' } }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
  ],
})

export default defineConfig({ projectId: process.env.SEPARE_PROJECT_ID!, api: { url: process.env.SEPARE_URL! }, schema: [post] })
```

```bash
npx separe schema deploy     # diff, impact on existing documents, then apply
```

The [Quick start](docs/getting-started/quick-start.md) walks through all of it, ending with a Next.js page. Already have a website? [Add Separe to an existing website](docs/getting-started/existing-website.md) moves one section at a time and keeps your URLs. Want sample content? `npx separe-server demo` (or `npm run demo` in a checkout) creates a [demo project](docs/getting-started/demo.md); its login `demo@example.com` / `demo` is public, so use it only on your own machine. Docker, from a checkout: `cp .env.example .env && docker compose up -d --build` ([Deployment](docs/self-hosting/deployment.md#docker)).

## Connect your frontend

Websites read published content over HTTP without a token, and use a read token for drafts and previews. The shared concepts (caching and revalidation, draft mode, visual editing, images, Portable Text) are in [Connect any frontend](docs/guides/frontend-integration.md).

- **Next.js:** [Next.js](docs/guides/frameworks/nextjs.md), with ready-made helpers in `separe/next`.
- **Astro, SvelteKit, Nuxt:** [Astro](docs/guides/frameworks/astro.md), [SvelteKit](docs/guides/frameworks/sveltekit.md), [Nuxt](docs/guides/frameworks/nuxt.md).
- **React Router, Angular:** [React Router](docs/guides/frameworks/react-router.md), [Angular](docs/guides/frameworks/angular.md).
- **Static sites, mobile apps, other languages:** [Static sites](docs/guides/frameworks/static-sites.md), [Other languages](docs/guides/frameworks/other-languages.md).

Each guide has the full code of its site. The reference website is [`examples/next-site`](examples/next-site): the website of the [demo project](docs/getting-started/demo.md), with every website feature of Separe (page builder, blog, two languages, two sites, seven forms, SEO, draft mode and visual editing). Run it next to `npm run demo` and open `/demo` for the tour.

## Built for AI agents

**Let your coding agent set it up.** Tell Claude Code, Cursor or Codex *"connect to Separe at https://cms.example.com and set up this website"* and point it at the [Quickstart for AI coding agents](docs/getting-started/ai-coding-agents.md), a page written for the agent: it signs in (`npx separe login`), adds the MCP server and the skills to your editors (`npx separe agents`), models the content in code, deploys it and adds sample content.

Or connect Claude Code, claude.ai or any MCP client to `/mcp` yourself:

```bash
claude mcp add --transport http separe http://localhost:4400/mcp --header "Authorization: Bearer $AGENT_TOKEN"
```

Then ask, for example, *"draft a post about our new office with a photo from this link"*. The agent gets about 30 core tools, `call_api` for any HTTP route, toolsets for more, and the project's schema in its context. Tokens carry Sanity's roles; a `contributor` agent writes drafts that wait in **All tasks** for a person ([Connect an agent](docs/getting-started/connect-an-agent.md)).

Coding agents in a website or plugin repository get **client skills** instead, with no MCP connection needed: `npx separe agents skills` (from the installed package), `npx skills add separecms/separe-skills`, or the plugin for Claude Code, Cursor and Codex (`/plugin marketplace add separecms/separe-skills`). `separe-best-practices` covers the schema as code, GROQ, typegen, every framework, images, Portable Text, visual editing, forms, languages, SEO and plugins; `separe-content-modeling` and `separe-migration` cover the rest.

## Ecosystem

| Part | What | Where |
|---|---|---|
| `separecms/separe` | Server, Studio, SDK and CLI, the npm packages, first-party plugins, docs, and every skill (the source of truth) | This repository |
| `separecms/separe-skills` | The client skills, mirrored at each release for `npx skills add` and skills.sh; never edited by hand | [separe-skills](https://github.com/separecms/separe-skills) |
| `separe` package | The client for websites and plugins: SDK entry points (`separe`, `separe/schema`, `separe/next`, `separe/image`, `separe/firewall`, …) and the `separe` CLI; plain JavaScript, no dependencies | `packages/separe`, built by `scripts/pack.mjs` |
| `@separecms/server` package | The server, the built Studio, MCP, migrations, plugins, docs and skills; the `separe-server` CLI | `packages/server`, built by `scripts/pack.mjs` |
| `create-separe` | `npm create separe`: sets up a server with `@separecms/server` | `packages/create-separe` |
| First-party plugins | SEO and GEO built in; AI Assets optional | `plugins/` |
| Agent surfaces | MCP at `/mcp` with server skills; client skills in site repositories; `/llms.txt`; plugin skills | [Connect an agent](docs/getting-started/connect-an-agent.md) |

Building a website: client skills. Editing content or administering: connect over MCP. Everything shares one version, and the client skills are tagged the same. The full map, with versioning and where to change what: [Ecosystem](docs/getting-started/ecosystem.md).

## Features

**Content**
- Sanity's field types: strings, numbers, dates, slugs, references, arrays and objects, images with hotspot and crop, files, Portable Text, geopoints, plus video, audio with chapters, links, embeds, colors and countries ([schema reference](docs/reference/schema.md))
- **Notion-style pages**: a document type can open as pages with a cover, an emoji icon, properties per type and per page and the text full width, in a page tree with saved table and board views, for the Studio, the API and agents ([Notion-style pages](docs/guides/notion-style-pages.md))
- Private types next to public content (an internal handbook, form submissions): the website and its tokens never read them ([access control](docs/guides/access-control/private-content.md#private-types))
- Drafts, revisions with restore, **releases** and scheduled publishing, singletons, reference integrity, validation with exact paths
- Field-level and document-level translations, URL routing with redirects, several websites from one project ([localization](docs/guides/localization.md))
- Page builders, taxonomies, and website forms defined in code with `defineForm`, with spam protection and private submissions ([forms](docs/guides/forms.md))
- Built-in **SEO**, **Share images** and **GEO** plugins: meta fields, analysis and previews, sitemaps, robots, generated share cards, `llms.txt` and AI crawler rules, with one list of the types each applies to ([SEO](docs/guides/seo.md), [Share images](docs/guides/share-images.md), [GEO](docs/guides/geo.md))

**Studio**
- Structure in code (`defineStructure`), a sidebar in sections (Content, Work, Insights, Developer) with one SEO page for search and AI answer engines, a schema-driven editor with autosave, a media library with replace-everywhere, alt text set once per image and a storage overview
- A **Schema** screen that shows every type in words, and **Add document type**, a step-by-step builder that writes the same `defineType` code ([Schema](docs/guides/studio.md#schema))
- **Writing mode** for long articles: Portable Text full screen (`⌘↵`) with article typography, a `/` menu, Markdown shortcuts, an outline, word count and a preview; blocks look like what they are while you edit, and plugins can preview their own blocks ([writing mode](docs/guides/studio/editor.md#writing-mode), [custom blocks](docs/guides/content-modeling/rich-text.md#custom-blocks))
- **Visual editing**: the live site beside the editor, with click-to-edit ([visual editing](docs/guides/visual-editing.md))
- Query playground with a visual query builder, an Inbox with every task, Submissions for form submissions, a Trash, and the full documentation under **Help**

**Delivery**
- GROQ-lite with projections, `->` dereferences, ordering, slicing, `match`, `references()` and helper functions ([GROQ-lite](docs/reference/groq-lite.md))
- Perspectives (published, drafts, releases), a result cache, ETags, CDN cache tags with purge on publish
- **Live content** over Server-Sent Events, typed queries with `separe typegen`, image transforms on a media CDN host

**Operations and access**
- **Organizations**, like Sanity's: almost separate instances on one server, with their own members, projects, tokens for agents and quotas; the boundary between them is audited and tested on every route ([organizations](docs/guides/organizations.md))
- SQLite, **Postgres** and **S3-compatible** media storage, with `separe instance move` ([storage](docs/self-hosting/storage.md))
- Snapshots and scheduled backups to S3, SFTP, rclone or another Separe server; promotion from staging to production; documents and media moved between projects as one JSON file
- Sanity's roles for members and tokens, custom roles with dataset and type scopes, two-factor authentication, an audit log ([access control](docs/guides/access-control.md))
- Server email (SMTP or an API provider) set up in **Server admin › Email** with a connection test, sealed credentials and an email log ([email](docs/self-hosting/email.md))
- `separe doctor`, health and Prometheus metrics, **Server admin › Database** with sizes and a redacted row preview, Docker and Caddy setups
- Modules you switch per server, organization and project: AI and forms are on by default; automations, firewall, advanced email, the translation workflow, analytics, Presentation and backups are off until you need them ([modules](docs/self-hosting/modules.md))

**Extending**
- Plugins (API v2) add hooks, validators, field types, routes, MCP tools, automation steps, Studio panels and agent skills, with a manifest, a catalog and switches per instance, organization and project ([plugins](docs/extending/plugins.md)); [AI Assets](docs/extending/ai-assets.md) is an optional first-party plugin for image generation. [Saved AI instructions](docs/guides/ai-instructions.md) per field and document type are part of the AI module: run from the ✨ menus and reviewed as a diff (Sanity's AI Assist)

## Performance

Reads are answered from an in-memory copy of each dataset, so they make no database round trip and stay as fast at 50,000 documents as at 1,000.

Requests per second on one machine, with 10,000 documents:

| | SQLite | Postgres |
|---|---:|---:|
| **Read:** a post by its slug | 20,000 | 20,000 |
| **Read:** the same with a read token | 17,500 | 17,500 |
| **Studio:** a page of the document list | 13,500 | 14,000 |
| **Agent:** MCP `query` | 3,000 | 3,300 |
| **Agent:** MCP `create_document` | 600 | 240 |
| **Write:** create a draft | 950 | 370 |
| **Write:** edit and publish | 230 | 100 |

A read takes under 1 ms, a publish about 5 ms. The [benchmarks](docs/reference/benchmarks.md) have every scenario, 50,000 documents, a small 4-core server, and the harness to measure your own.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    ST[Studio<br/>React + shadcn/ui]
    WEB[Website<br/>any framework + SDK]
    AG[AI agents<br/>MCP · OAuth 2.1]
    EXT[Forms and<br/>incoming webhooks]
  end
  subgraph Separe["Separe server (one Node 24 process)"]
    FW[Firewall<br/>rate limits · IP and geo rules]
    API[HTTP API<br/>/v1 · /p/:projectId]
    MCP[MCP server<br/>/mcp]
    LIVE[Live API<br/>Server-Sent Events]
    CDN[Asset CDN<br/>/images · /files]
    CS[Content service<br/>validate · normalize · integrity]
    Q[GROQ-lite<br/>in-memory mirror + caches]
    REL[Releases and<br/>scheduler]
    AUTO[Automations<br/>durable runs]
    OUT[Webhooks · email<br/>AI providers]
  end
  subgraph Storage
    DB[(SQLite or Postgres)]
    BL[(Media: disk or<br/>S3-compatible)]
  end
  ST & WEB & EXT --> FW
  AG --> FW
  FW --> API & MCP & LIVE & CDN
  API & MCP --> CS
  API & MCP --> Q
  REL --> CS
  AUTO --> CS
  CS -->|events| AUTO & LIVE & OUT
  CS --> DB
  CDN --> BL
  AUTO --> OUT
  OUT -->|signed POST| WEB
```

Every write, whether from the Studio, the API, an agent or an automation, goes through one pipeline: normalize, validate, check integrity, commit atomically, then emit events. More in the [architecture overview](docs/architecture/README.md).

<table>
  <tr>
    <td width="50%"><img src="docs/images/studio-dashboard.png" alt="Project dashboard with the Getting started checklist"></td>
    <td width="50%"><img src="docs/images/studio-query.png" alt="Query playground with the visual builder: type, filter, order and fields on the left, the results with timing and cache status on the right"></td>
  </tr>
  <tr>
    <td align="center">Project dashboard and the Getting started checklist</td>
    <td align="center">Query playground and the visual builder</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/studio-content.png" alt="The blog post list and a post open in the document editor, with its published date next to Publish"></td>
    <td width="50%"><img src="docs/images/studio-ai-assist.png" alt="The ✨ AI assist menu on the Excerpt field with Generate, Improve writing, Shorten and saved instructions"></td>
  </tr>
  <tr>
    <td align="center">Content structure and the document editor</td>
    <td align="center">✨ AI assist on a field</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/studio-writing-mode.png" alt="Writing mode: a blog post in a full-screen editor with the outline of its headings on the left and the word count at the bottom"></td>
    <td width="50%"><img src="docs/images/studio-automation-canvas.png" alt="An automation on the canvas: a form trigger, an AI classify step, a create step and an if step that branches to Slack or email"></td>
  </tr>
  <tr>
    <td align="center">Writing mode for long texts</td>
    <td align="center">Automations on a canvas</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/studio-notion-page.png" alt="A Notion-style page of the demo's Editorial handbook: the cover, the icon, the title, the properties and the start of the text"></td>
    <td width="50%"><img src="docs/images/studio-notion-database.png" alt="The demo's Editorial handbook as a Notion-style home: the page sidebar and the All pages table view"></td>
  </tr>
  <tr>
    <td align="center">Notion-style pages</td>
    <td align="center">Database views of a page type</td>
  </tr>
</table>

## Documentation

The documentation is also in the Studio under **Help**, and agents read it as MCP resources (index: `/llms.txt`).

| Start here | Build | Run |
|---|---|---|
| [Quick start](docs/getting-started/quick-start.md) | [Content modeling](docs/guides/content-modeling.md) | [Install and configure](docs/self-hosting/install-and-configure.md) |
| [Concepts](docs/getting-started/concepts.md) | [Frameworks](docs/guides/frameworks/README.md) | [Deployment](docs/self-hosting/deployment.md) |
| [Connect an agent](docs/getting-started/connect-an-agent.md) | [Querying cookbook](docs/guides/querying.md) | [Access control](docs/guides/access-control.md) |
| [Documentation index](docs/README.md) | [HTTP API](docs/reference/http-api.md) · [MCP tools](docs/reference/mcp-tools.md) · [SDK](docs/reference/sdk.md) · [CLI](docs/reference/cli.md) | [Backups](docs/self-hosting/backups-and-migration.md) |

## Project status

Separe is in **beta**. The release badge above names the current version. What each release added is in the [changelog](CHANGELOG.md), with [detailed notes](docs/releases/README.md) per version. Before 1.0, APIs and the schema format can change in any release; the changelog lists each change under Changed or Removed.

## Contributing

Contributions are welcome:
- [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, conventions and the commit style.
- Run `scripts/gates.sh` before you open a pull request.
- AI agents working on the repository follow [AGENTS.md](AGENTS.md).
- Report security issues privately as described in [SECURITY.md](SECURITY.md).
- Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- Before your first pull request is merged, you sign the [Contributor License Agreement](CLA.md) with one line ([how](CONTRIBUTING.md#contributor-license-agreement)).

## Support and contact

- **Bugs and ideas:** [open an issue](https://github.com/separecms/separe/issues/new/choose).
- **Questions and feedback:** [separe@separe.dev](mailto:separe@separe.dev).
- **News and releases:** [@separecms on X](https://x.com/separecms).
- **Security reports:** privately ([SECURITY.md](SECURITY.md)).

[SUPPORT.md](SUPPORT.md) says what to include.

## Brand

The brand is Cobalt Room: a one-colour doorway arch around a round table in cobalt `#2B3FD8`, the wordmark separe in Funnel Display, white, chalk and ink around one saturated blue. Logos, the app icon, the social card, colours with their contrast audit, type and usage rules are in [brand/](brand/README.md); everything there is generated by `node brand/build.mjs`.

## License

Separe is open source, copyright © 2026 Jan Horecny.

- **Server and Studio:** [GNU AGPL v3](LICENSE) (`AGPL-3.0-only`): `@separecms/server`, the Docker image and the first-party plugins.
- **Client:** [MIT](sdk/LICENSE): the `separe` package (SDK, client CLI, plugin API typings), `create-separe`, the client skills and the Next.js example. Your website and your plugins can have any license.
- **Commercial license:** available from the author when the AGPL does not fit, for example a changed Separe as a closed hosted service.

Your content is yours. [License](docs/getting-started/license.md) answers the common questions; [LICENSING.md](LICENSING.md) has the map by directory and the plugin exception. "Separe" and the logo are trademarks ([TRADEMARKS.md](TRADEMARKS.md)).
