---
updated: 2026-12-31
---

# Ecosystem

The map of what makes up Separe: the repositories, the npm packages, the first-party plugins, the surfaces agents use, how versions line up, and where to change what.

**On this page**

- [Repositories](#repositories)
- [npm packages](#npm-packages)
- [First-party plugins](#first-party-plugins)
- [Agent surfaces](#agent-surfaces)
- [The Separe plugin](#the-separe-plugin)
- [Which agent uses what](#which-agent-uses-what)
- [Versioning](#versioning)
- [Contributing: where to change what](#contributing-where-to-change-what)

## Repositories

- **[`separecms/separe`](https://github.com/separecms/separe)** is the single source of truth. People and agents edit it through pull requests. It holds:
  - the server, the Studio, the SDK and client CLI;
  - the npm packages (`packages/`) and the first-party plugins;
  - the documentation;
  - **every skill**, server skills and client skills, written and tested in `skills/`.
- **[`separecms/separe-skills`](https://github.com/separecms/separe-skills)** holds the **client skills**, mirrored for `npx skills add separecms/separe-skills` and [skills.sh](https://skills.sh). It is also [the Separe plugin](#the-separe-plugin) for Claude Code, Cursor and Codex: the same skills, slash commands and the MCP server. Its docs links point at the docs of the same version. Nobody edits it by hand. `scripts/publish-skills.mjs` regenerates it at every release ([Release process](../../CONTRIBUTING.md#release-process)).

## npm packages

Separe is three npm packages. They are built from this repository by `scripts/pack.mjs` and released together under one version. A website installs only the client. A server installs the server, which brings the client with it.

| Package | What it is | Who installs it | License |
|---|---|---|---|
| `separe` | The client: the SDK and the `separe` CLI | A website, a plugin repository, CI | MIT |
| `@separecms/server` | The server, the Studio and the `separe-server` CLI | A server | AGPL-3.0-only |
| `create-separe` | `npm create separe`: a new server directory | Anyone setting up a server | MIT |

The client is MIT so that a website or a plugin can have any license; the server is open source under the AGPL ([License](license.md)).

- **`separe`** is the client. A website or app installs it, a plugin repository adds it as a dev dependency, and CI uses it to deploy a schema.

  ```bash
  npm install separe
  ```

  - It holds every SDK entry point ([below](#entry-points-of-separe)) and the `separe` CLI for website and plugin work.
  - It is plain JavaScript with TypeScript types and no runtime dependencies, so no framework needs `transpilePackages`. `next` and `react` are optional peer dependencies.
  - It holds no server code. The query engine, schema validation and the type generator are in `@separecms/server` ([CLI: the engine](../reference/cli.md#the-engine-is-not-in-the-separe-package)).
- **`@separecms/server`** is the server. A server installs it through `npm create separe`, `npm install @separecms/server`, or the Docker image, which is built from this package.

  It holds the API, the built Studio, the MCP server, migrations, the first-party plugins, the docs shown in Help and every skill, compiled to JavaScript. Its command is `separe-server`, the full CLI. It depends on `separe` at exactly the same version.
- **`create-separe`** is for anyone setting up a new server:

  ```bash
  npm create separe my-cms
  ```

  It makes a directory with a `package.json` that depends on `@separecms/server` and `separe`, and installs them. Then it runs `separe-server init`, which writes the starter schema (`--template clean|blog`) to `separe.config.ts` ([Install and configure](../self-hosting/install-and-configure.md#create-separe)).

### Two commands: `separe` and `separe-server`

- **`separe`** (the `separe` package) runs website and plugin commands against a running server over HTTP:
  - `deploy` (the schema, settings, automations, dictionary and plugins of the repository) and `pull settings|automations|routes|firewall`;
  - `schema diff|deploy|pull`, `typegen`;
  - `documents query|get|create|patch|publish|unpublish|delete`;
  - `media upload`, `cors list|add|remove`;
  - `dataset`, `backup` and `migration rename-field`;
  - `demo website` (the demo's Next.js website);
  - `api` (any route of the HTTP API);
  - `doctor --url`;
  - `login`, `logout`, `whoami` and `agents`: a browser sign-in, and the MCP setup and skills of the local coding agents.

  It finds the server in the [target order](../reference/cli.md#target-order):

  1. `--url`, `--project` and `--token`;
  2. the `api` block of `separe.config.ts`;
  3. the `SEPARE_URL`, `SEPARE_PROJECT_ID` and `SEPARE_TOKEN` variables, also read from `.env.local` and `.env`;
  4. the stored login.

  A server command such as `separe init` or `separe backup create` stops with the error code `server_only` and says where it runs.
- **`separe-server`** (the `@separecms/server` package) is the full CLI: every command above plus `init`, `serve`, `demo`, `instance`, users, tokens, the database, the firewall and the rest.
- **In a server project**, where `@separecms/server` is installed, `separe` hands every command to `separe-server`. So `npx separe init` and `npx separe serve` work there too. `SEPARE_CLIENT_ONLY=1` turns that hand-over off.

The commands and their flags: [CLI reference](../reference/cli.md).

### Entry points of `separe`

Each entry point is one `import` path from `package.json` `exports`. The [SDK reference](../reference/sdk.md#entry-points) lists everything each one exports.

| Import | For |
|---|---|
| `separe` | `createClient`, `defineQuery`, `stegaClean` and the visual-editing helpers, the UI dictionary and redirect helpers |
| `separe/schema` | `defineConfig`, `defineType`, `defineField`, `defineArrayMember`, `definePlugin`: the schema as code |
| `separe/structure` | `defineStructure`: the Studio's navigation as code |
| `separe/dashboard` | `defineDashboard`, `section`, `widget`: the project dashboard as code |
| `separe/forms` | `defineForm`, `validateForm` (safe in the browser) |
| `separe/search` | `readSearchParams`, `searchHref`, `highlightParts` for a site search page (the search itself is `client.search`) |
| `separe/image` | `createImageUrlBuilder`, `separeImageLoader`, `hotspotToObjectPosition` |
| `separe/og` | `defineOgTemplate`, `h`, `fit`: share card templates for [Share images](../guides/share-images.md), a part of the SEO plugin |
| `separe/og/jsx-runtime` | JSX for those templates (`jsxImportSource: 'separe/og'`) |
| `separe/og/jsx-dev-runtime` | The same, for development builds |
| `separe/video` | `resolveVideo`, `videoToHTML`: video fields for any framework |
| `separe/audio` | `resolveAudio`, `audioToHTML`, `isoDuration`: audio fields for any framework |
| `separe/portable-text` | `toHTML`, `toPlainText`, `toMarkdown` |
| `separe/portable-text-blocks` | `htmlSerializers`, `markdownSerializers`, `galleryToHTML`, `codeToMarkdown`, … (the article blocks) |
| `separe/embed` | `embedCardHTML`, `enableEmbedConsent`, `embedOriginal`, … (social post cards, load on click) |
| `separe/embed/react` | `SocialEmbed` (the same card as a React client component) |
| `separe/countries` | `countryName`, `countryFlag`, `getCountry`, `countryList`, … (ISO 3166-1 table for `country` fields) |
| `separe/react` | `Code`, `Video` and `SyncedBlock` as React, and `Sections` with `blockComponents` for custom blocks and sections (needs `react`) |
| `separe/webhooks` | `readWebhook`, `verifySepareSignature` (any framework) |
| `separe/preview` | `enableDraftMode`, `disableDraftMode`, `readDraftMode` (any framework) |
| `separe/live` | `startLive`, `createQueryCache` (any framework) |
| `separe/visual-editing` | `enableVisualEditing` (the overlay, any framework) |
| `separe/next` | Next.js: draft mode routes, the routing proxy, `withSepareFirewall` |
| `separe/next/live` | Next.js: `defineLive` (`separeFetch`, `SepareLive`) |
| `separe/next/revalidate` | Next.js: `createRevalidateHandler` |
| `separe/next/visual-editing` | Next.js: `<VisualEditing />` |
| `separe/next/menus` | Next.js: the Menus plugin's menu of a location, with resolved URLs |
| `separe/next/seo` | Next.js: the SEO plugin's metadata (`siteMetadata`, `metadata`), JSON-LD, robots, sitemap, `llms.txt` and Markdown routes |
| `separe/firewall` | The firewall engine and AI bot catalogue, for edge and static sites |
| `separe/retry` | `withRetries`: the wrapper the client uses to send a failed read again, for your own fetches to the CMS |
| `separe/ai-bots` | The AI bot catalogue on its own: AI crawlers and assistants with their category and robots tokens |
| `separe/ai-disclosure` | AI disclosure: a label, a sentence and the schema.org `digitalSourceType` from a document's `_ai` stamp ([AI disclosure](../guides/ai-disclosure.md)) |
| `separe/firewall/site` | The website firewall for any framework with a Web `Request` (Astro, SvelteKit, Nuxt, Cloudflare Workers) |
| `separe/migrate` | `defineMigration` and the operation helpers for content migrations |
| `separe/studio` | `defineStudioPlugin`: Studio extensions of a plugin |
| `separe/studio-env` | Types for Studio plugin modules |

The `separe` CLI ships in the same package. In a site:

```bash
npx separe schema deploy
npx separe typegen
npx separe agents skills
```

The server commands (`init`, `serve` and operations) come with `@separecms/server` ([Two commands](#two-commands-separe-and-separe-server)).

## First-party plugins

First-party plugins live in `plugins/` of the main repository. They use only the public plugin API and ship with every Separe version ([Plugins](../extending/plugins.md#built-in-plugins)). They are under the AGPL like the server; your own plugins can have any license ([License](license.md#can-i-write-a-closed-source-plugin)).

- **`seo`** ([SEO](../guides/seo.md)) is built in and on by default, with the parts Search, [AI visibility](../guides/geo.md) and [Share images](../guides/share-images.md) (off until a project admin turns it on). It loads without a config entry.
- **`menus`** ([Menus](../guides/menus.md)) is built in too, but off in every project until a project admin turns it on.
- **`ai-assets`** ([AI Assets](../extending/ai-assets.md)) and **`seo-insights`** ([SEO insights](../guides/seo-insights.md)) are optional. They are bundled in `plugins/` but not loaded until installed. To turn one on:
  1. **Install** it in Server admin › Modules & plugins (no restart), or add it to `plugins: [...]` in `separe.config.*`.
  2. Turn it on per project.

Each plugin has a `manifest.json` with its compatibility range ([Versioning](#versioning)), a `README.md` and an agent skill in `skills/`.

Third-party plugins are npm packages with the `separe-plugin` keyword ([Publishing a plugin](../extending/plugins/write-a-plugin.md#publishing-a-plugin)).

## Agent surfaces

| Surface | What an agent gets |
|---|---|
| **Agent quickstart** | A page written for coding agents |
| **MCP server** | Core tools, toolsets, `call_api`, resources, agent instructions |
| **Custom MCP servers** | A part of one project: chosen content, a few tools, tokens of their own |
| **Server skills** | `separe-craft`, `separe-content-ops`, `separe-admin`, `separe-i18n`, `separe-media`, `separe-automations` |
| **Client skills** | `separe-best-practices`, `separe-content-modeling`, `separe-migration` |
| **Plugin skills** | `seo`, `menus`, `seo-insights`, `ai-assets` |
| **`/llms.txt`** | An index of every docs page and skill |
| **Documentation** | Every page of `docs/` |

What each one holds, and where to find it:

- **Agent quickstart**: connect, install the skills, model, deploy, sample content, hand off.
  - Where: [Quickstart: AI coding agents](ai-coding-agents.md), and `<server>/llms/ai-coding-agents.md`.
- **MCP server**: the [core tools](../reference/mcp-tools/core-tools.md#core-tools) (with `whoami`, `search_docs` and `read_docs`), toolsets, `call_api` for every route, resources (schema, docs, skills) and the project's agent instructions.
  - Where: `<server>/mcp` ([Connect an agent](connect-an-agent.md)). `npx separe agents` adds it to the local coding agents.
- **Custom MCP servers**: smaller MCP servers a project makes for a chat on a website or a partner's AI. An optional module ([Custom MCP servers](../guides/mcp-servers.md)).
  - Where: `<server>/mcp/<address>`, with a token of that server or a person's account.
- **Server skills**: procedures for agents connected over MCP.
  - Where: MCP resources `separe://skill/<name>` and `separe://skill/<name>/references/<topic>.md`, and `GET /v1/skills`.
- **Client skills**: procedures for coding agents in a website or plugin repository, without MCP.
  - Where: `npx separe agents skills`, `npx skills add separecms/separe-skills`, or [the plugin](#the-separe-plugin).
- **Plugin skills**: procedures for a plugin's tools. They are server skills, served only where the plugin is on.
  - Where: the same as server skills. In a repository, `npx separe agents skills --url <server>` installs them with the client skills.
- **`/llms.txt`**: per project, it adds the schema digest, a GROQ-lite cheat sheet and the write rules.
  - Where: `<server>/llms.txt` and `<server>/p/<projectId>/v1/llms.txt`.
- **Documentation**: the same text as Help in the Studio.
  - Where: `<server>/llms/<path>.md` without signing in, the documentation in one file at `<server>/llms-full.txt`, MCP resources `separe://docs/<path>`, and this repository.

Client skills link to the docs of their version on GitHub. Server skills, read over MCP or `/v1/skills`, link to the server's public documentation pages (`/llms/…`).

Every skill has the same shape, like Sanity's:

- a short `SKILL.md`: when to apply, **Global Rules** an agent must not break, and a **Quick Reference**;
- topic files in `references/`, which the agent reads only when the task needs them.

Each skill states the lowest Separe version it is written for (`metadata.separe-version`). How to write one: [CONTRIBUTING: agent skills](../../CONTRIBUTING.md#agent-skills).

## The Separe plugin

`separecms/separe-skills` is also a plugin, like Sanity's agent toolkit. In Claude Code:

```text
/plugin marketplace add separecms/separe-skills
/plugin install separe@separe-skills
```

It brings the client skills, four slash commands and the Separe MCP server:

| Command | What it does |
|---|---|
| `/separe` | Orientation: what Separe is, how to connect (`separe login`, `separe agents`), which skill to load. |
| `/separe-deploy-schema` | `schema diff`, explain breaking changes and their impact, then `schema deploy` with the user's consent. |
| `/separe-typegen` | Types for the schema and every `defineQuery()` result, wired into the build. |
| `/separe-review` | Review a website or plugin repository against the best practices. |

The MCP server is your own instance, so the plugin reads its address from `SEPARE_MCP_URL` (default `http://localhost:4400/mcp`). Set it before starting the agent, or add the server to every coding agent on the machine:

```bash
npx separe agents mcp --url <server>
```

- Cursor reads `.cursor-plugin/plugin.json`, and asks for `SEPARE_MCP_URL` as a plugin variable.
- Codex reads `.codex-plugin/plugin.json`.

`scripts/publish-skills.mjs` generates the mirror and the manifests from `skills/` and `agent-plugin/commands/` at every release. The version of the plugin is the Separe version.

## Which agent uses what

- **Setting up a website on Separe end to end**: the [agent quickstart](ai-coding-agents.md), then the client skills.

  ```bash
  npx separe login --url <server>
  npx separe agents
  ```

- **Building a website or app on Separe** (Next.js, Astro, SvelteKit, Nuxt, any stack): client skill `separe-best-practices`, with its framework, image, Portable Text, visual editing and live references. Install it in the site's repository, or use the plugin:

  ```bash
  npx separe agents skills
  ```

- **Changing the content model in a site's repository**: client skills `separe-content-modeling` and `separe-best-practices` (the `schema` reference; CLI `schema diff` and `schema deploy`). Installed the same way.
- **Connecting a website form**: client skill `separe-best-practices` (the `forms` reference). Installed the same way.
- **Writing a server plugin**: client skill `separe-best-practices` (the `plugins` reference). Installed the same way, in the plugin's repository.
- **Moving content from WordPress, Sanity or Markdown**: client skill `separe-migration`. Installed the same way.
- **Upgrading a site to a new Separe version**: the [upgrade guide](../self-hosting/deployment.md#upgrading). An agent reads it; there is no separate skill.
- **Setting up a whole project from a description** (content model, content, settings): server skill `separe-craft`. Connect over MCP, or open Craft in the Studio, which works by the same skill.
- **Editing, translating or publishing content**: server skills `separe-content-ops`, `separe-i18n` and `separe-media`. Connect over MCP ([Connect an agent](connect-an-agent.md)).
- **Administering projects, tokens, webhooks, plugins, or a schema without a repository**: server skill `separe-admin`. Connect over MCP with an admin role and an agent policy.
- **Building automations**: server skill `separe-automations`. Connect over MCP.

A coding agent can use both kinds: client skills in the repository, plus an MCP connection for content and settings. The `separe` package carries only the client skills. The server skills come over the MCP connection.

## Versioning

- **One version for Separe.** The server, the Studio, the three npm packages (`separe`, `@separecms/server`, `create-separe`), both CLIs and the skills share the version in `package.json`. `scripts/release.mjs` writes it into every package and pins the `separe` dependency of `@separecms/server` to it ([Versioning policy](../../CONTRIBUTING.md#versioning-policy)). Before 1.0, a minor may change behaviour; the [changelog](../../CHANGELOG.md) says what each change does.
- **Client skills are tagged the same.** `separecms/separe-skills` gets tag `vX.Y.Z` for Separe `vX.Y.Z`.
  - Each client skill states the lowest `separe` version it targets in `metadata.separe-version`.
  - Published and installed copies are stamped with the range they were tested with, for example `>=0.122.0 <0.123.0`.
  - `npx separe agents skills` installs the skills of the installed `separe` package, so they match its version.
- **Server skills match the server.** They ship inside the server, so a connected agent always reads the skills of the version it talks to.
- **First-party plugins have their own versions.** Each has a version in its `manifest.json` and a `CHANGELOG.md`, and is released with Separe ([Version and changelog](../reference/plugin-catalog.md#version-and-changelog)).
- **Plugins declare a range.** A plugin's `manifest.json` has `compatibility: { separe, pluginApi, node }`. The server refuses to load a plugin outside it (`plugin_incompatible`). Third-party plugins also set `peerDependencies: { "separe": ">=…" }` ([Plugin catalog format](../reference/plugin-catalog.md#the-manifest)).

## Contributing: where to change what

- **A skill (client or server)**: edit `skills/<name>/SKILL.md` and `skills/<name>/references/` in `separecms/separe`. `metadata.audience` says which kind ([how to write one](../../CONTRIBUTING.md#agent-skills)).

  ```bash
  npm test                                  # test/skills.test.ts
  node scripts/publish-skills.mjs --dry-run # client skills
  ```

- **A plugin slash command**: edit `agent-plugin/commands/<name>.md`.

  ```bash
  npm test                                  # test/publish-skills.test.ts
  node scripts/publish-skills.mjs --dry-run
  ```

- **The separe-skills mirror**: nothing by hand. It is regenerated at release.

  ```bash
  node scripts/publish-skills.mjs --dry-run
  ```

- **A plugin's skill**: edit `plugins/<name>/skills/<skill>/SKILL.md`, then run `npm test`.
- **The SDK or an entry point**: edit `sdk/` and the `exports` of `packages/separe/package.json` and of the root `package.json`, which list the same subpaths. Update this page and the [SDK reference](../reference/sdk.md).

  ```bash
  npm run typecheck
  npm test                                  # test/packages.test.ts
  node scripts/pack.mjs
  ```

- **What a package ships** (name, files, bin, dependencies): edit `packages/<dir>/package.json` and `scripts/pack.mjs`.

  ```bash
  node scripts/pack.mjs
  npm test                                  # test/packages.test.ts
  ```

- **A CLI command**: edit `src/cli/` and `sdk/cli/commands.ts` (with a `client` entry when the `separe` package runs it), the [CLI reference](../reference/cli.md) and the skills that use it.

  ```bash
  npm test
  node scripts/check-docs-coverage.mjs
  ```

- **An MCP tool**: edit `src/mcp/tools/`, the [MCP tools reference](../reference/mcp-tools.md) and the server skill that uses it.

  ```bash
  npm test
  node scripts/check-docs-coverage.mjs
  ```

- **The docs**: edit `docs/`, linked from the [index](../README.md).

  ```bash
  node scripts/check-docs-links.mjs
  ```

The rules for contributors and agents are in [CONTRIBUTING.md](../../CONTRIBUTING.md) and [AGENTS.md](../../AGENTS.md).
