# Writing a server plugin

A plugin is an ES module plus a `manifest.json` that the Separe server loads from its `separe.config.*`. Write one only when the feature needs code **inside** Separe: a write hook, a validator, an HTTP route, an MCP tool, an automation step, a Studio panel. Content changes from outside need a token or an agent, not a plugin.

**Jump to:** [Before you write one](#before-you-write-one) · [The repository](#the-repository) · [The manifest](#the-manifest) · [Settings screens](#settings-screens) · [The code](#the-code) · [Routes a website reads](#routes-a-website-reads) · [Context services](#context-services) · [Errors](#errors) · [Blocks and sections](#blocks-and-sections) · [MCP tools and a skill](#mcp-tools-and-a-skill) · [Test it](#test-it) · [Install and turn it on](#install-and-turn-it-on) · [Publish it](#publish-it)

Docs: [Plugins](../../../docs/extending/plugins.md) (a full tutorial), [Plugin API](../../../docs/reference/plugin-api.md) (every hook and service), [Plugin catalog format](../../../docs/reference/plugin-catalog.md#the-manifest).

## Before you write one

1. Does a plugin already do it? The [built-in and first-party plugins](../../../docs/extending/plugins.md#built-in-plugins) (SEO, GEO, Share images, SEO insights, AI Assets), and on a running server `GET /v1/plugins/catalog` (`npx separe api GET /v1/plugins/catalog`: every plugin with what it adds, its permissions and where it is on).
2. Is it already core? Media, languages, Presentation, releases, redirects, forms, automations and webhooks are built in ([documentation index](../../../docs/README.md)).
3. Can a webhook or an automation do it without code in the server? Prefer those.

## The repository

```bash
npm install --save-dev separe              # definePlugin, PluginError, the types
npm install --save-dev @separecms/server      # a server to test against (npx separe-server serve)
```

`separe` gives `definePlugin` and `PluginError` from `separe/schema`, `defineStudioPlugin` from `separe/studio` for Studio extensions, and `defineStep` for automation steps (give each step a `summary` for people and each `withSchema` field a `title`, and `x-ui` or `x-advanced` where it helps, so the Studio's form reads in words: [Forms for plugin steps](../../../docs/reference/plugin-api/routes-and-tools.md#forms-for-plugin-steps)). Third-party plugins also list `separe` as a peer dependency. Layout: `plugins/<name>/manifest.json`, `icon.svg`, `index.js`, `skills/<name>/SKILL.md`, `README.md`, tests.

## The manifest

The server reads `manifest.json` before it imports the code and refuses the plugin when `compatibility` does not match (`plugin_incompatible`):

```json
{
  "manifestVersion": 1,
  "name": "reading-time",
  "version": "1.0.0",
  "title": "Reading time",
  "description": "Word count and reading time for every document, and a word-count validator.",
  "icon": "./icon.svg",
  "compatibility": { "separe": ">=0.21.0 <1.0.0", "pluginApi": 2, "node": ">=24" },
  "extensionPoints": ["options", "hooks.beforeWrite", "validators", "routes", "mcpTools", "skills"],
  "provides": { "validators": ["reading-time.length"], "mcpTools": ["reading_time_count"], "skills": ["reading-time"] },
  "permissions": ["content:read"],
  "network": { "outbound": false },
  "options": [{ "name": "wordsPerMinute", "type": "number", "initialValue": 200, "validation": { "min": 50, "max": 1000 } }]
}
```

- `name` matches `^[a-z][a-z0-9-]{0,47}$`.
- `network.hosts` lists every host the plugin calls; `outbound: false` when it calls none (then `ctx.fetch` refuses every URL).
- `permissions` and `extensionPoints` are what the person approves; keep them minimal.
- `icon`: give the plugin its own `icon.svg` (24 × 24 `viewBox`, 2 px `currentColor` strokes, round caps and joins, no fills, no scripts or external references; at most 8 KB). An unsafe file is refused with a warning and the default icon shows. A lucide name (`"Clock"`) also works ([Icons](../../../docs/reference/plugin-catalog.md#icons)).

## Settings screens

A plugin's options are set per project, on their own screens in **Settings › Modules & plugins** where it is on. Only options listed in `instanceOnlyOptions` (API keys, providers, server limits) are set in **Server admin › Modules & plugins**; no option is on both. A server gives every project defaults in the plugin's `separe.config.*` entry. Declare the pages in the manifest's `settings`; without it, the server generates a **Settings** page per project, and one in Server admin for the instance-only options ([Settings screens](../../../docs/reference/plugin-api/options-and-hooks.md#settings-screens)):

```json
"settings": [
  { "id": "general", "title": "Reading time", "scope": "project", "fields": ["wordsPerMinute"] }
],
"about": { "summary": "Shows how long each post takes to read.", "results": ["The Reading time badge in the editor"] }
```

- A page has `id`, `title`, `scope` (`project`, or `instance` for instance-only options) and exactly one of `fields` (option names), `sections` (`[{ title, description?, fields }]`) or `component` (a settings component of the Studio module; project pages only). `image` options belong on project pages.
- When a Studio tool of the plugin edits some options better (with a preview of real content), give their project page `tool: "<tool>"`: the settings screen then links to the tool instead of a second form ([Settings edited in a tool](../../../docs/reference/plugin-api/options-and-hooks.md#settings-edited-in-a-tool)).
- A Studio tool can be a tab of another plugin's tool page with `parent: "<plugin>/<tool>"` (the SEO page's tabs work this way, [Tabs of another tool](../../../docs/reference/plugin-api/studio.md#tabs-of-another-tool)).
- `about` fills the box at the top of every screen: what the plugin does and where its results show ([Orientation](../../../docs/reference/plugin-api/options-and-hooks.md#orientation)).
- Options take presentation hints in `options`: `list` or `suggestions` with `{ value, title, description, preview }`, `layout`, `unit`, `slider`, `example`, `recommended`, `details`, `effect`, `advanced`, `widget` ([Field hints](../../../docs/reference/plugin-api/options-and-hooks.md#field-hints)). A wrong hint is a manifest warning.
- A project page with `preview: true` shows a picture the plugin draws on the server with `settingsPreview({ scope, page, options, ctx })` from the unsaved values (PNG, JPEG, WebP or GIF up to 5 MB) ([Settings previews](../../../docs/reference/plugin-api/options-and-hooks.md#settings-previews)).
- Secret options (`options: { secret: true }`) are write-only; never log them or return them from a route or tool.

## The code

The default export is `definePlugin({ ... })` (the [tutorial](../../../docs/extending/plugins/write-a-plugin.md#tutorial-write-a-plugin) walks through the full plugin). Take `name`, `version`, `title`, `description` and `options` from the manifest so they cannot drift:

```js
import { readFileSync } from 'node:fs'
import { definePlugin, PluginError } from 'separe/schema'
import { countWords, minutesFor } from './reading.js'   // pure functions, unit-tested on their own

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

export default definePlugin({
  name: manifest.name, version: manifest.version, title: manifest.title, description: manifest.description,
  options: manifest.options,
  skills: new URL('./skills/', import.meta.url),
  hooks: {
    beforeWrite({ ctx, doc }) {                    // inside the write pipeline, before validation
      if (doc?._type !== 'post') return
      doc.readingMinutes = minutesFor(doc, ctx.options.wordsPerMinute)
    },
  },
  validators: {
    length(value, { ruleOptions }) {               // { plugin: 'reading-time.length', options: { max: 2000 } }
      const words = countWords(value)
      return words <= (ruleOptions.max ?? Infinity) || { message: `${words} words; aim for at most ${ruleOptions.max}`, level: 'warning' }
    },
  },
  routes(router, api) {
    router.get('/:pid/stats', (c) => {
      const ctx = api.context(c)                   // the caller's permissions
      return c.json(ctx.content.query('count(*[_type == "post"])', {}, 'published'))
    })
  },
})
```

Never import the server's `src/…` files; everything goes through the context.

## Routes a website reads

`api.context(c)` checks `content:read` by default. A route a website calls without a token (a feed, metadata, an image) uses `api.context(c, { permission: 'public' })`: a public dataset is open, a private one needs `content:read`, a write-only token gets `403`, and `ctx.content` still returns only what the caller may read (published, never private types or private documents). `permission: null` checks nothing: only for an incoming webhook you verify yourself ([Routes](../../../docs/reference/plugin-api/routes-and-tools.md#routes)).

Rate-limit open routes by `api.clientIp(c)`, the caller's address as the core sees it (forwarded headers only from the server's trusted proxies); never read `X-Forwarded-For` yourself.

## Context services

| Need | Use |
|---|---|
| Read and write content (with the caller's permissions) | `ctx.content.query`, `ctx.content.mutate` |
| URLs | `ctx.routes.resolve`, `ctx.routes.docUrls`, `ctx.routes.sitemapRows` |
| Media | `ctx.assets.upload`, `ctx.assets.update`, `ctx.assets.read` |
| The server's LLM | `ctx.llm.complete`, `ctx.llm.vision` (check `ctx.llm.available`) |
| Outbound HTTP | `ctx.fetch`, only to hosts in `network.hosts` |
| Cache (emptied on publish) | `ctx.cache` |
| Audit, settings, permission checks | `ctx.audit`, `ctx.configure` (admin tools), `ctx.can` |

## Errors

Throw `PluginError(status, '<plugin>_<reason>', message, { hint })` for expected failures, with a hint whenever there is a next step. Never return `{ error }` as a successful result. Codes start with the plugin name.

## Blocks and sections

A plugin that adds a rich-text block or a page-builder section (Separe's ACF Blocks) ships three parts. The example is `examples/plugins/blocks-kit`; the walkthrough is [Custom blocks and sections](../../../docs/extending/custom-blocks-and-sections.md).

- **The type** in `schemaTypes`: an object type with a prefixed name (`kitPricingTable`), its fields and validation, a `variant` string field with a list for layouts, and `preview: { select, image, description, category }` plus `presets` for the section picker. Members that list the type inherit them. Picture files live in the Studio folder and are referenced as `/admin/plugins/<name>/<file>`.
- **The editor preview** in the Studio part: `portableTextBlocks` (rich text: `preview`, `icon`, `insertMenu`) and `arrayItemPreviews` (section cards: `preview` gets `value`, `variant`, `hidden`, `index`, `count`, `onEdit`, `renderDefault`). Fall back to `renderDefault()` when there is nothing to show. The Studio keeps the frame, the toolbar and an error boundary. List both under `extensionPoints` (`studio.portableTextBlocks`, `studio.arrayItemPreviews`).
- **The website components** in a module websites import (`next.js`): `export const components = { kitPricingTable: PricingTable }`, each component taking `{ value }`. It imports only `react` (no JSX, no hooks) and is MIT. Websites merge it with `blockComponents()` and render with `<Sections>` from `separe/react`, or pass the map to `@portabletext/react` as `types`. Export it as `./next` in `package.json`, never the server entry.
- **The project decides where the types appear.** Never edit a project's schema from the plugin. In a site repository, add the type to a field with `defineArrayMember({ type: 'kitPricingTable' })` in `separe.config.ts`, then `npx separe schema diff` and `npx separe schema deploy`. A project without a repository adds it on the plugin's page in the Studio (**Add to field…**).

## MCP tools and a skill

- Tool names are snake_case and start with the plugin name (`reading-time` gives `reading_time_…`), list them in `provides.mcpTools`, give each a `title`, a `description` written for agents, a `permission`, `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`; `openWorldHint: true` when it calls out) and `sensitiveArgs` for prompts and keys. A tool with a read permission (`content:read`) or none runs read-only: its content and asset writes are refused, so give a writing tool `content:write`, `content:publish` or `assets:write`. Writing tools are held by the agent policies ("Ask before publishing" for callers who may publish, "Ask before every change" always).
- Ship a skill in `skills/<name>/SKILL.md` that tells agents when and how to use the tools ([Step 5: an agent skill](../../../docs/extending/plugins/write-a-plugin.md#step-5-an-agent-skill)). Plugin skills are served only where the plugin is on.

## Test it

- Unit-test pure functions with `node --test`.
- Load the plugin on a **throwaway** server: a temporary `SEPARE_DATA_DIR`, `SEPARE_CONFIG` pointing at a config that lists the plugin, a free port. Never test on the person's real data. The tutorial's test does exactly this ([Step 7: test it](../../../docs/extending/plugins/write-a-plugin.md#step-7-test-it)).
- Call routes with a token, and tools with a JSON-RPC `tools/call` POST to the throwaway server's `/mcp`. Test the denials: a token without the permission gets `403`, an anonymous caller on a private dataset `401`, a host outside the manifest `plugin_host_not_allowed`.
- `GET /v1/instance/plugins` (as the throwaway instance's admin): the plugin is `loaded` with no `warnings`. Load errors say `plugin_incompatible` (fix `compatibility`) or `plugin_manifest_invalid` (fix the manifest).
- `separe/schema` resolves once `separe` is installed; without it, export plain objects ([Importing separe/schema](../../../docs/extending/plugins/write-a-plugin.md#importing-separeschema)).

## Install and turn it on

Installing is a server deploy step for a person (or an agent with the server skill `separe-admin`); tell them what to do:

1. Add the module path to `plugins: [...]` in the server's `separe.config.*` and restart. First-party plugins that ship with Separe (AI Assets, SEO insights) install from **Server admin › Modules & plugins** without a restart.
2. Installed plugins are on for the instance unless an instance admin turned them off; projects turn them on in **Settings › Modules & plugins** and set their options there (only server-wide keys and providers are in Server admin › Modules & plugins) ([Install and enable a plugin](../../../docs/extending/plugins.md#install-and-enable-a-plugin)).
3. A site that relies on the plugin lists it in its own `separe.config.ts` `plugins`, so `npx separe deploy --dry-run` catches a server without it (`--exit-code` in CI).
4. Before a plugin that calls out or uses the LLM is turned on, the person must know which servers it talks to and that LLM calls cost money: put both in the README.

## Publish it

**License.** Separe's server, Studio and first-party plugins are AGPL; the `separe` package and the example plugins are MIT. A plugin that talks to Separe only through the plugin API and copies no AGPL code may have any license, closed source included (the plugin exception). One that copies code from the server, the Studio or a first-party plugin is AGPL. Ask the user which license they want and put it in `package.json` and the manifest's `license` ([Can I write a closed-source plugin?](../../../docs/getting-started/license.md#can-i-write-a-closed-source-plugin)).

`package.json` with `"separe": { "manifest": "./manifest.json" }`, `keywords: ["separe-plugin"]` and `peerDependencies: { "separe": ">=0.21.0" }`; keep the version in step with the manifest; the README lists options, permissions and hosts ([Publishing a plugin](../../../docs/extending/plugins/write-a-plugin.md#publishing-a-plugin)). Ship a `CHANGELOG.md` (Keep a Changelog, newest first) next to the manifest and add an entry with every version: Server admin › Modules & plugins shows it ([Version and changelog](../../../docs/reference/plugin-catalog.md#version-and-changelog)). Breaking change → major, feature → minor, fix → patch. When Separe releases a new minor, re-test and widen `compatibility` ([upgrade guide](../../../docs/self-hosting/deployment.md#upgrading)).
