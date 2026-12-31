<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/lockup-on-dark.svg">
    <img src="brand/lockup.svg" height="88" alt="Separe">
  </picture>
</p>

<h3 align="center">For what you publish. And what you don't.</h3>

<p align="center">The open-source content platform and headless CMS for teams and AI agents.<br>Websites, apps and internal knowledge in one place, on your own server.</p>

<p align="center">
  <img src="https://img.shields.io/badge/release-0.310.0-2B3FD8" alt="Release 0.310.0">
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

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/studio-presentation-dark.png">
  <img src="docs/images/studio-presentation.png" alt="The Separe Studio: visual editing of a live page with the document editor beside it">
</picture>

Separe keeps your content in one place: the website, the app, the team handbook. People work in the Studio, AI agents work over MCP, and both follow the same permissions, drafts and history. Private content never reaches the public API.

It is one Node.js process on SQLite or Postgres. If you know Sanity, you know how it works: the schema is TypeScript in your repository, and websites query it with GROQ-lite.

> [!NOTE]
> **Public beta.** APIs and the schema format can change in a minor release before 1.0. The [changelog](CHANGELOG.md) marks each such change as **Breaking**, with upgrade notes. Upgrades keep your data.

## What you can run on it

- **Websites and apps.** Blogs, company sites, docs, shop content, several brands and languages from one server. Any frontend, with ready-made helpers for Next.js.
- **Work inside the company.** A handbook, a wiki, documentation or a small database, as [Notion-style pages](docs/guides/notion-style-pages.md) that only your team can read. Comments, discussions and an Inbox come with it.
- **Work with AI agents.** Claude Code, Cursor or your own agents read and write the same content. You decide [what each one may do](docs/reference/permissions.md#agent-boundaries), and what waits for a person.

## Start in five minutes

With Docker, on your computer:

```bash
curl -fsSL https://separe.dev/install.sh | bash
```

Without Docker, with [Node.js 24](https://nodejs.org) or newer:

```bash
npm create separe my-cms
cd my-cms && npm start
```

Open `http://localhost:4400/admin/` and create a project. To look around first, run `npx separe-server demo` in the new folder: it adds a [demo](docs/getting-started/demo.md) with websites, a wiki and agents at work. Its login is public, so run it only on your own machine.

For a Linux server with a database and HTTPS, see [the install script](docs/self-hosting/install-script.md). Every other way is in [Install and configure](docs/self-hosting/install-and-configure.md).

## Connect a website or an app

Install the client in the website's repository, define the schema and deploy it:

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

The [Quick start](docs/getting-started/quick-start.md) goes on to a finished Next.js page. There are guides for [Next.js, Astro, SvelteKit, Nuxt, React Router, Angular and other stacks](docs/guides/frameworks/README.md), for [an existing website](docs/getting-started/existing-website.md), and a complete [example website](examples/next-site).

## Connect an AI agent

Let your coding agent do the setup. Give it the [Quickstart for AI coding agents](docs/getting-started/ai-coding-agents.md), or add the MCP server and the skills yourself, in the website's repository:

```bash
npx separe agents --url http://localhost:4400
```

Then ask for something: *"Draft a post about our new office"*, or *"What does the handbook say about alt text?"*. An agent with the `contributor` role writes drafts, and a person decides about them in the Inbox. More in [Connect an agent](docs/getting-started/connect-an-agent.md).

## Features

**Content**
- [Schema in code](docs/guides/content-modeling.md) or built in the Studio, Portable Text, references, page builders, [forms](docs/guides/forms.md)
- Drafts, history, [releases](docs/guides/releases.md) and scheduled publishing
- [Languages](docs/guides/localization.md), [several websites](docs/guides/multisite.md) and [URLs with redirects](docs/guides/urls-and-routing.md) in one project
- [Private types](docs/guides/access-control/private-content.md) next to public ones

**Team**
- [The Studio](docs/guides/studio.md): [visual editing](docs/guides/visual-editing.md) on the live site, a full-screen writing mode, a media library
- [Editing together](docs/guides/collaboration.md) in real time, [comments](docs/guides/comments.md), [discussions](docs/guides/discussions.md), [notes](docs/guides/notes.md)
- Page trees with [table and board views](docs/guides/notion-style-pages.md)
- [Organizations](docs/guides/organizations.md) with their own members and projects, [roles](docs/guides/access-control.md), two-factor sign-in

**AI**
- An MCP server with dry runs, errors that say what to do next, and [approvals](docs/guides/approvals.md)
- [Custom MCP servers](docs/guides/mcp-servers.md) that show a website chat or a partner's AI only the content you choose
- [An assistant](docs/guides/ai-assistant.md) in the Studio and [custom agents](docs/guides/custom-agents.md) that work in the background, with your own AI provider
- [Automations](docs/guides/automations.md) with AI steps and human decisions

**Delivery**
- [GROQ-lite](docs/reference/groq-lite.md) with generated types, [live updates](docs/guides/live-content.md), an image CDN
- [SEO](docs/guides/seo.md), [share images](docs/guides/share-images.md) and [visibility in AI answers](docs/guides/geo.md) built in

**Your server**
- SQLite or Postgres, media on disk or [S3](docs/self-hosting/storage.md), [backups and restores](docs/self-hosting/backups-and-migration.md)
- [Modules](docs/self-hosting/modules.md) you turn on when you need them, and [plugins](docs/extending/plugins.md) for the rest

## Performance

Published content is served from memory, so reads stay as fast at 50,000 documents as at 1,000. Requests per second on one machine with 10,000 documents:

| | SQLite | Postgres |
|---|---:|---:|
| **Read:** a post by its slug | 20,000 | 20,000 |
| **Read:** the same with a read token | 17,500 | 17,500 |
| **Studio:** a page of the document list | 13,500 | 14,000 |
| **Agent:** MCP `query` | 3,000 | 3,300 |
| **Agent:** MCP `create_document` | 600 | 240 |
| **Write:** create a draft | 950 | 370 |
| **Write:** edit and publish | 230 | 100 |

The [benchmarks](docs/reference/benchmarks.md) have every scenario, a small server, and the harness to measure your own.

## How it works

Every write, from the Studio, the API, an agent or an automation, goes through one pipeline: validate, check permissions and references, save with history, then send events. The [architecture overview](docs/architecture/README.md) has the details.

## Documentation

- **Start:** [Quick start](docs/getting-started/quick-start.md) · [Concepts](docs/getting-started/concepts.md) · [Demo](docs/getting-started/demo.md)
- **Build:** [Content modeling](docs/guides/content-modeling.md) · [Querying](docs/guides/querying.md) · [Frontend integration](docs/guides/frontend-integration.md)
- **Run:** [Install](docs/self-hosting/install-and-configure.md) · [Deployment](docs/self-hosting/deployment.md) · [Access control](docs/guides/access-control.md)
- **Look up:** [HTTP API](docs/reference/http-api.md) · [MCP tools](docs/reference/mcp-tools.md) · [SDK](docs/reference/sdk.md) · [CLI](docs/reference/cli.md)

Everything is at [separe.dev/docs](https://separe.dev/docs), in the [index](docs/README.md) and in the Studio under **Help**.

## Packages and repositories

- **`separe`**: the client for websites and plugins, with the CLI. No dependencies.
- **`@separecms/server`**: the server with the Studio and MCP. `npm create separe` installs it.
- **[separe-skills](https://github.com/separecms/separe-skills)**: skills for coding agents, copied from this repository at each release.

[Ecosystem](docs/getting-started/ecosystem.md) shows how they fit together.

## Contributing and support

- **Bugs and ideas:** [open an issue](https://github.com/separecms/separe/issues/new/choose).
- **Questions:** [separe@separe.dev](mailto:separe@separe.dev), or [@separecms on X](https://x.com/separecms).
- **Security:** report privately, as [SECURITY.md](SECURITY.md) describes.
- **Code:** start with [CONTRIBUTING.md](CONTRIBUTING.md). Agents follow [AGENTS.md](AGENTS.md). The first pull request needs a signed [CLA](CLA.md).

## License

Separe is open source, copyright © 2026 Jan Horecny.

- **Server and Studio:** [GNU AGPL v3](LICENSE) (`AGPL-3.0-only`): `@separecms/server`, the Docker image and the first-party plugins.
- **Client:** [MIT](sdk/LICENSE): the `separe` package (SDK, client CLI, plugin API typings), `create-separe`, the client skills and the Next.js example. Your website and your plugins can have any license.
- **Commercial license:** available from the author when the AGPL does not fit, for example a changed Separe as a closed hosted service.

Your content is yours. [License](docs/getting-started/license.md) answers the common questions; [LICENSING.md](LICENSING.md) has the map by directory and the plugin exception. "Separe" and the logo are trademarks ([TRADEMARKS.md](TRADEMARKS.md)).
