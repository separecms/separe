---
updated: 2026-12-13
---

# Plugins: write a plugin

Write your own plugin with plugin API 2: the example plugins, a tutorial that builds a small plugin file by file, tests and packages it, and the other parts of plugin development.

Installing, enabling and configuring plugins, and the prerequisites, are on [Plugins](../plugins.md). Every extension point is in the [plugin API reference](../../reference/plugin-api.md), and the manifest in [Plugin catalog format](../../reference/plugin-catalog.md).

**On this page**

- [Example plugins](#example-plugins)
- [Tutorial: write a plugin](#tutorial-write-a-plugin)
- [Blocks and sections](#blocks-and-sections)
- [Extend the media library and the editor](#extend-the-media-library-and-the-editor)
- [Calling another plugin](#calling-another-plugin)
- [Importing `separe/schema`](#importing-separeschema)
- [Publishing a plugin](#publishing-a-plugin)

## Example plugins

The repository has four small example plugins in [`examples/plugins/`](../../../examples/plugins). They are not part of the `@separecms/server` package or the plugin catalog. The demo config loads one of them, `blocks-kit` ([The demo config](#the-demo-config)). Copy one to start your own plugin.

To try one, copy its folder next to your server config and list it:

```js
// separe.config.mjs (server)
export default {
  plugins: [
    './plugins/reading-time/index.js',
    './plugins/color-palette/index.js',
    './plugins/automation-step-example/index.js',
    './plugins/blocks-kit/index.js',
  ],
}
```

- **[`reading-time`](../../../examples/plugins/reading-time/README.md)**: word count and reading time per document, a badge in the editor and a word-count validator. The [tutorial](#tutorial-write-a-plugin) walks through it.
  - Extension points: options, `beforeWrite`, validator, route, MCP tool, document badge, skill.
- **[`color-palette`](../../../examples/plugins/color-palette/README.md)**: pick colours from a brand palette. Values outside it fail validation.
  - Extension points: field input, validator, a settings page drawn by the plugin.
- **[`automation-step-example`](../../../examples/plugins/automation-step-example/README.md)**: two [automation steps](../../reference/plugin-api/routes-and-tools.md#automation-steps), *Slugify text* and *Post to a chat webhook* (Slack-compatible).
  - Extension point: `automationSteps`.
- **[`blocks-kit`](../../../examples/plugins/blocks-kit/README.md)**: a *Call to action* block for rich text and a *Pricing table* section for page builders, with previews in the editor and React components for the website. The guide [Custom blocks and sections](../custom-blocks-and-sections.md) walks through it.
  - Extension points: `schemaTypes` (with picker thumbnails, variants and presets), `portableTextBlocks`, `arrayItemPreviews`, skill, and a website module (`next.js`).

Each example's `README.md` says how to turn it on, what its settings do and what to copy. `color-palette`, `automation-step-example` and `blocks-kit` are under the MIT License. `reading-time` and the first-party plugins in `plugins/` are under the AGPL like the server ([License](../../getting-started/license.md#can-i-write-a-closed-source-plugin)).

### The demo config

The repository and the `@separecms/server` package ship a config for the demo. It does three things:

- gives every project a default for two options of the built-in SEO plugin;
- loads the first-party plugin [SEO insights](../../guides/seo-insights.md);
- loads the example plugin [`blocks-kit`](../custom-blocks-and-sections.md#try-the-example), off by default, in a checkout of the repository. The demo turns it on in the Demo site. The npm package and the Docker image ship no `examples/`, so there the config loads without it.

Start the server with it:

```bash
SEPARE_CONFIG=node_modules/@separecms/server/plugins/separe.config.mjs npm start   # a server project (npm create separe)
SEPARE_CONFIG=plugins/separe.config.mjs npm start                               # a checkout of the repository
```

<a id="deploy-hooks"></a>To rebuild the website when content is published, you need no plugin: a deploy hook is a webhook with a preset ([Webhooks: deploy hooks](../../guides/webhooks.md#rebuild-the-website-deploy-hooks)).

## Tutorial: write a plugin

This tutorial walks through **[Reading time](../../../examples/plugins/reading-time/README.md)**, a small example plugin in the repository under `examples/plugins/reading-time/`. It counts the words of every document and shows the reading time. It uses only the public API, so it runs from any folder.

What it does:

- shows "4 min read · 820 words" after the document title as editors type;
- warns when a text has too few or too many words;
- fills a `readingMinutes` field on save, so websites can sort by it with GROQ;
- answers the counts over HTTP and MCP, and teaches agents with a skill.

The code blocks below are the plugin's files. A test in the Separe repository (`test/plugin-tutorial.test.ts`) checks that they match `examples/plugins/reading-time/`, copies them into an empty folder, loads them and runs every step, so the code works as written.

The layout:

```text
plugins/reading-time/
  manifest.json          identity, version, compatibility, permissions, settings (what the catalog shows)
  icon.svg               the plugin's icon in Server admin › Modules & plugins
  index.js               the server part: hook, validator, route, MCP tool
  studio/count.js        the counting, shared by the server and the Studio
  studio/index.js        the Studio part: the badge
  skills/reading-time/SKILL.md
  test/reading-time.test.js
  README.md, CHANGELOG.md, changes/
  package.json           for publishing (step 8)
```

### Step 1: the manifest

The manifest describes the plugin without running it. The server reads `manifest.json` next to the module before it imports the code. When `compatibility` does not match the server, it refuses the plugin with `plugin_incompatible`. The full field list is in [Plugin catalog format](../../reference/plugin-catalog.md#the-manifest).

<!-- tutorial-file: plugins/reading-time/manifest.json -->
```json
{
  "manifestVersion": 1,
  "name": "reading-time",
  "version": "1.3.0",
  "title": "Reading time",
  "description": "Word count and reading time for every document: a badge in the editor, a word-count validator, a readingMinutes field for GROQ, an MCP tool and a dashboard widget.",
  "author": { "name": "Jan Horecny", "url": "https://github.com/separecms/separe" },
  "license": "AGPL-3.0-only",
  "keywords": ["reading time", "word count", "editorial", "dashboard"],
  "icon": "./icon.svg",
  "category": "editing",
  "compatibility": { "separe": ">=0.80.0 <1.0.0", "pluginApi": 2, "node": ">=24" },
  "extensionPoints": ["options", "hooks.beforeWrite", "validators", "routes", "mcpTools", "skills", "studio", "studio.documentBadges", "dashboardWidgets", "studio.dashboardWidgets"],
  "provides": {
    "validators": ["reading-time.length"],
    "routes": ["GET /plugins/reading-time/:pid/documents/:id"],
    "mcpTools": ["reading_time_count"],
    "studio": { "documentBadges": ["reading-time"], "dashboardWidgets": ["longest-reads"] },
    "dashboardWidgets": ["reading-time.longest-reads"],
    "skills": ["reading-time"]
  },
  "permissions": ["content:read"],
  "network": { "outbound": false },
  "about": {
    "summary": "Counts the words of every document and shows how long it takes to read, so editors see at a glance when a post gets long.",
    "results": [
      "The \"5 min read\" badge in the editor header",
      "A readingMinutes value your website can show",
      "A warning on very long texts",
      "The \"Longest reads\" widget on the project dashboard"
    ],
    "project": "the reading speed and the fields that count. A technical site may read slower than a magazine; a server sets every project's default in its separe.config entry."
  },
  "settings": [
    {"id": "counting", "title": "Counting", "scope": "project", "description": "How the editor badge, the readingMinutes field and the word-count validator count words in this project.", "icon": "Gauge", "fields": ["wordsPerMinute", "fields"]}
  ],
  "options": [
    {
      "name": "wordsPerMinute",
      "type": "number",
      "title": "Reading speed",
      "description": "How many words an average reader reads in a minute. The reading time is the word count divided by this.",
      "initialValue": 200,
      "validation": {
        "min": 50,
        "max": 1000,
        "integer": true
      },
      "options": {
        "unit": "words per minute",
        "slider": true,
        "step": 10,
        "recommended": "200 for most text, 150 for technical text",
        "effect": "Reading time = words ÷ {value}, rounded to whole minutes (at least 1)."
      }
    },
    {
      "name": "fields",
      "type": "array",
      "title": "Fields that count",
      "description": "Top-level field names to count, such as body. Leave it empty to count every text and rich text field.",
      "of": [
        {
          "type": "string"
        }
      ],
      "options": {
        "layout": "tags",
        "example": "body"
      }
    }
  ]
}
```

- `version` is the plugin's one version source. `index.js` reads it, and `package.json` repeats it for npm.
- `license` is your choice. This example is `AGPL-3.0-only`, like the server. Your own plugin can have any license, for example `MIT` or a closed one, when it uses only the plugin API ([License](../../getting-started/license.md#can-i-write-a-closed-source-plugin)).
- `options` are the settings. The server validates them with the same engine as documents.
- `settings` puts them on screens: a **Counting** page in each project's Settings › Modules & plugins › Reading time › Configure. The Studio renders the form from the options ([Settings screens](../plugins.md#settings-screens)). Reading time has no server-wide keys, so Server admin has no page for it; a server gives every project another reading speed in the plugin's `separe.config.*` entry.
- `network.outbound: false` means the plugin never calls other servers, so `ctx.fetch` would refuse every URL.

`"icon": "./icon.svg"` gives the plugin its own icon. Draw it like a [lucide](https://lucide.dev/icons) icon: a 24 × 24 `viewBox`, 2 px strokes in `currentColor` with round caps and joins, and no fills. Reading time is an open book with a clock hand:

<!-- tutorial-file: plugins/reading-time/icon.svg -->
```svg
<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 7v14"/>
  <path d="M12 7a4 4 0 0 0-4-4H3v14h6a3 3 0 0 1 3 3"/>
  <path d="M12 7a4 4 0 0 1 4-4h5v6"/>
  <circle cx="18" cy="16" r="4"/>
  <path d="M18 14v2l1.2 1.2"/>
</svg>
```

The Studio paints the file as a monochrome mask in the current text colour, so it follows the light and dark theme. Colours in the file do not matter.

The server refuses an icon with scripts, event handlers or references to other files. It shows the default icon with a warning instead ([Plugin catalog format › Icons](../../reference/plugin-catalog.md#icons)). A lucide icon name (`"icon": "Clock"`) works too.

### Step 2: the shared logic

Keep the logic in plain functions without imports. Then the server, the Studio and the tests use the same code:

<!-- tutorial-file: plugins/reading-time/studio/count.js -->
```js
// Word count and reading time. A plain ES module without imports, so the server and the Studio share it.

/** Plain text of a field value: a string, Portable Text, a localized value (`{ en, de }`) or a nested object. */
export function textOf(value, locale) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map((item) => (item?._type === 'block' ? (item.children ?? []).map((span) => span.text ?? '').join('') : textOf(item, locale))).join('\n')
  }
  if (value && typeof value === 'object') {
    if (locale && value[locale] !== undefined) return textOf(value[locale], locale)
    return Object.entries(value).filter(([key]) => !key.startsWith('_')).map(([, v]) => textOf(v, locale)).join('\n')
  }
  return ''
}

/** Words in a text: runs of letters or digits, so punctuation and Markdown marks do not count. */
export const countWords = (text) => (String(text).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length

const isText = (field) => field.type === 'string' || field.type === 'text' || (field.type === 'array' && (field.of ?? []).some((m) => m.type === 'block'))

/** The fields that count: the `fields` option, or every string, text and rich text field of the type. */
export function countedFields(typeDef, fields) {
  if (Array.isArray(fields) && fields.length) return fields
  return (typeDef?.fields ?? []).filter(isText).map((f) => f.name)
}

/** `{ words, minutes, fields: { body: 812, … } }` for a document. Anything with words reads in at least a minute. */
export function readingTime(doc, { typeDef, fields, wordsPerMinute = 200, locale } = {}) {
  const perField = {}
  for (const name of countedFields(typeDef, fields)) perField[name] = countWords(textOf(doc?.[name], locale))
  const words = Object.values(perField).reduce((a, b) => a + b, 0)
  const minutes = words ? Math.max(1, Math.round(words / (Number(wordsPerMinute) || 200))) : 0
  return { words, minutes, fields: perField }
}
```

The file sits in `studio/` because the Studio may only import files from the plugin's Studio module and its relative imports. The server imports it from there too.

### Step 3: the server part

The module's default export is the plugin. It takes its identity and settings from the manifest, so they cannot drift apart.

<!-- tutorial-file: plugins/reading-time/index.js -->
```js
// Reading time: word count and reading time for every document. A small, complete plugin that the plugin guide
// (docs/extending/plugins.md) walks through: options, a hook, a validator, a route, an MCP tool, a Studio badge, a skill,
// and a dashboard widget, "Longest reads", with settings and a data provider agents read with get_widget_data.
import { readFileSync } from 'node:fs'
import { definePlugin, PluginError } from 'separe/schema'
import { countWords, readingTime, textOf } from './studio/count.js'

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

const settings = (ctx, typeDef) => ({ typeDef, fields: ctx.options.fields, wordsPerMinute: ctx.options.wordsPerMinute, locale: ctx.project.defaultLocale })

/** Counts for a document as the caller sees it (the draft when there is one). */
function countDocument(ctx, id) {
  const base = String(id ?? '').replace(/^drafts\./, '')
  const doc = ctx.content.getDocument(`drafts.${base}`) ?? ctx.content.getDocument(base)
  if (!doc) throw new PluginError(404, 'reading_time_not_found', `No document ${base}`, { hint: 'Check the id. The draft is read when there is one' })
  return { id: base, type: doc._type, ...readingTime(doc, settings(ctx, ctx.schema.type(doc._type))), wordsPerMinute: ctx.options.wordsPerMinute }
}

/** The longest documents of the chosen types (all readable document types by default), as the widget shows them. */
function longestReads(ctx, s) {
  const wanted = Array.isArray(s.types) && s.types.length ? s.types : null
  const types = ctx.schema.types().filter((t) => t.type === 'document' && (!wanted || wanted.includes(t.name)))
  if (!types.length) return { documents: [] }
  // The newest 200 documents (drafts over their published versions), counted as the editor badge counts them.
  const docs = ctx.content.query('*[_type in $types] | order(_updatedAt desc)[0...200]', { types: types.map((t) => t.name) }, 'drafts') ?? []
  const rows = docs.map((d) => {
    const typeDef = types.find((t) => t.name === d._type)
    const r = readingTime(d, settings(ctx, typeDef))
    const title = typeof d.title === 'string' ? d.title : typeof d.name === 'string' ? d.name : d._id
    return { id: String(d._id).replace(/^drafts\./, ''), type: d._type, title, words: r.words, minutes: r.minutes }
  })
  return { wordsPerMinute: ctx.options.wordsPerMinute, documents: rows.filter((r) => r.words > 0).sort((a, b) => b.words - a.words).slice(0, s.limit ?? 5) }
}

export default definePlugin({
  name: manifest.name,
  version: manifest.version,
  manifest: new URL('./manifest.json', import.meta.url),
  title: manifest.title,
  description: manifest.description,
  icon: new URL('./icon.svg', import.meta.url),
  options: manifest.options,
  skills: new URL('./skills/', import.meta.url),
  studio: { entry: new URL('./studio/index.js', import.meta.url) },

  hooks: {
    // Inside the write pipeline: a type with a `readingMinutes` number field gets it filled on every save, so websites
    // can sort by it and show it with GROQ (`*[_type == "post"] | order(readingMinutes desc)`).
    beforeWrite({ ctx, doc }) {
      const typeDef = doc && ctx.schema.type(doc._type)
      if (!typeDef?.fields?.some((f) => f.name === 'readingMinutes' && f.type === 'number')) return
      doc.readingMinutes = readingTime(doc, settings(ctx, typeDef)).minutes
    },
  },

  validators: {
    // { plugin: 'reading-time.length', options: { min: 300, max: 2000 }, level: 'warning' } on a text or rich text
    // field. A localized field is checked per language. Empty values pass: use `required` for those.
    length(value, { ruleOptions, project }) {
      const { min = 0, max = Infinity } = ruleOptions
      const localized = value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((k) => project.locales.includes(k))
      const issues = []
      for (const [lang, v] of localized ? Object.entries(value) : [[null, value]]) {
        const words = countWords(textOf(v))
        const where = lang ? ` (${lang.toUpperCase()})` : ''
        const path = lang ? { path: lang } : {}
        if (words && words < min) issues.push({ message: `${words} words${where}; aim for at least ${min}`, ...path })
        if (words > max) issues.push({ message: `${words} words${where}; aim for at most ${max}`, ...path })
      }
      return issues.length ? issues : true
    },
  },

  routes(router, api) {
    // Editors and tokens with content:read, the default permission of api.context.
    router.get('/:pid/documents/:id', (c) => c.json(countDocument(api.context(c), c.req.param('id'))))
  },

  // A widget for the project dashboard. The Studio draws it (studio/index.js, the same name); agents read the
  // same data with get_widget_data { widget: "reading-time.longest-reads" }.
  dashboardWidgets: [{
    name: 'longest-reads',
    scope: 'project',
    title: 'Longest reads',
    description: 'The documents that take the longest to read, with their word count and reading time.',
    category: 'editorial',
    width: 6,
    settings: {
      type: 'object', additionalProperties: false,
      properties: {
        types: { type: 'array', items: { type: 'string' }, title: 'Document types', description: 'Only these types. Leave it empty for every document type', 'x-options': 'types' },
        limit: { type: 'integer', minimum: 3, maximum: 10, default: 5, title: 'Rows' },
      },
    },
    visible: (access) => access.can('content:read'),
    data: longestReads,
  }],

  mcpTools: () => [{
    name: 'reading_time_count',
    title: 'Count words and reading time',
    description: 'Word count and reading time of a document (its draft when there is one), in total and per counted field. Use it to check a text against a length brief.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Document id' } }, required: ['id'], additionalProperties: false },
    permission: 'content:read',
    run: ({ id }, ctx) => countDocument(ctx, id),
  }],
})
```

What each part uses:

- **`beforeWrite`**: the write pipeline, `ctx.options` and `ctx.schema`. See [Hooks](../../reference/plugin-api/options-and-hooks.md#hooks) and [`ctx.schema`](../../reference/plugin-api/context.md#ctxschema).
- **`length`**: a validator, which schema rules name as `reading-time.length`. It returns issues with a `path` per language. See [Validators](../../reference/plugin-api/options-and-hooks.md#validators).
- **`/documents/:id`**: `api.context(c)`, which checks `content:read` by default, and `PluginError`. See [Routes](../../reference/plugin-api/routes-and-tools.md#routes) and [Errors](../../reference/plugin-api/packaging.md#errors-pluginerror).
- **`reading_time_count`**: an MCP tool. Its `permission` is `content:read`, so MCP clients see it as read-only. See [MCP tools](../../reference/plugin-api/routes-and-tools.md#mcp-tools).

Plugin errors use codes that start with the plugin name (`reading_time_not_found`). They never count as plugin failures.

- Over HTTP, they become `{ "error": { "code", "message", "hint" } }` with their status.
- Over MCP, they become an `isError` result.

The reference has the services this plugin does not need, each with an example: [`ctx.cache`](../../reference/plugin-api/context.md#ctxcache) and [`api.cache`](../../reference/plugin-api/routes-and-tools.md#http-caching-for-routes) for cached and public routes, [`ctx.configure`](../../reference/plugin-api/context.md#ctxconfigure) for tools that change the settings, [`ctx.llm`](../../reference/plugin-api/context.md#ctxllm) for the server's LLM and [`ctx.fetch`](../../reference/plugin-api/context.md#ctxfetch) for outbound calls.

`dashboardWidgets` adds **Longest reads** to the project dashboard ([Dashboards](../../guides/dashboards.md)). `data` returns the documents its card lists, and agents read the same with `get_widget_data`. `settings` is a JSON schema: the Studio draws the form from it, and `x-options: "types"` offers the project's document types ([Plugin API › Dashboard widgets](../../reference/plugin-api/context.md#dashboard-widgets)).

### Step 4: the Studio part

The Studio module is a plain browser ES module. React and `@separecms/studio` come from the Studio's import map, so there is no build step. This one adds a [document badge](../../reference/plugin-api/studio.md#document-badges) that follows the editor as you type:

<!-- tutorial-file: plugins/reading-time/studio/index.js -->
```js
// The Studio part: a badge after the document title, "4 min read · 820 words", that follows the editor as you type,
// and the "Longest reads" dashboard widget. The server's data provider (index.js) lists the documents; the
// Studio draws them inside the dashboard's card. A plain browser module: React and @separecms/studio come from the
// Studio's import map, so there is no build step.
import { createElement as h } from 'react'
import { Link, defineStudioPlugin, usePluginOptions, useProject } from '@separecms/studio'
import { readingTime } from './count.js'

function useReadingTimeBadge({ document, typeDef, locale }) {
  const options = usePluginOptions('reading-time')
  const r = readingTime(document, { typeDef, locale, fields: options.fields, wordsPerMinute: options.wordsPerMinute })
  if (!r.words) return null
  const counted = Object.entries(r.fields).filter(([, n]) => n).map(([name, n]) => `${name} ${n}`).join(', ')
  return { label: `${r.minutes} min read · ${r.words.toLocaleString('en')} words`, title: `Words: ${counted}. At ${options.wordsPerMinute ?? 200} words per minute.` }
}

/** The widget's body: `data` is what the server's provider returned ({ documents: [{ id, type, title, words, minutes }] }). */
function LongestReads({ data }) {
  const p = useProject()
  const docs = data?.documents ?? []
  if (!docs.length) return h('p', { className: 'text-sm text-muted-foreground' }, 'No text to count yet. Long reads show up here.')
  return h('ul', { className: '-mx-4 -my-4 divide-y sm:-mx-5', 'data-testid': 'longest-reads' }, docs.map((d) => h('li', { key: d.id },
    h(Link, { to: p.to('content', d.type, d.id), className: 'flex min-w-0 items-center gap-3 px-4 py-2.5 hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none sm:px-5' },
      h('span', { className: 'min-w-0 flex-1 truncate text-sm font-medium' }, d.title),
      h('span', { className: 'shrink-0 text-xs text-muted-foreground tabular-nums' }, `${d.minutes} min · ${d.words.toLocaleString('en')} words`)))))
}

export default defineStudioPlugin({
  name: 'reading-time',
  documentBadges: [{ name: 'reading-time', useBadge: useReadingTimeBadge }],
  dashboardWidgets: [{ name: 'longest-reads', scope: 'project', component: LongestReads }],
})
```

`usePluginOptions` reads the project's settings for the plugin. The server's `studio.entry` points at this file, and the Studio loads it only in projects where the plugin is on. More Studio points (inputs, panels, tool pages, dashboard widgets) are in [Studio plugins](../../reference/plugin-api/studio.md#studio-plugins).

### Step 5: an agent skill

Agents learn how to use the plugin from a skill. In projects where the plugin is on, the server serves it next to the core skills: at `GET /v1/skills/reading-time`, and as the MCP resource `separe://skill/reading-time`. A plugin skill's name is the plugin name or starts with it.

<!-- tutorial-file: plugins/reading-time/skills/reading-time/SKILL.md -->
```markdown
---
name: reading-time
description: Check how long a document is with the Reading time plugin (words and minutes, per field). Use when a person asks how long a text takes to read, or to keep a draft inside a length brief such as "800 to 1,200 words".
metadata:
  plugin: reading-time
  audience: server
---

# Reading time

> **Audience:** server skill of a plugin, for an agent connected to a Separe server over MCP where the plugin is on. Map of skills, packages and agent surfaces: [Ecosystem](../../../../docs/getting-started/ecosystem.md).

1. Call `reading_time_count` with the document id. It reads the draft when there is one and returns `words`, `minutes` and `fields` (words per counted field).
2. To meet a length brief, edit the draft with the core document tools (dry run first), then call `reading_time_count` again.
3. A schema can warn about length with the validator `{ "plugin": "reading-time.length", "options": { "min": 300, "max": 2000 }, "level": "warning" }` on a text or rich text field.
4. A type with a `readingMinutes` number field gets it filled on every save, so GROQ can sort by it.
```

Plugin skills are server skills, for agents connected over MCP. A coding agent in a website repository gets them with the core skills when the CLI knows the server: `--url`, `SEPARE_URL` or your login ([CLI](../../reference/cli/login-and-agents.md#agents)):

```bash
npx separe agents skills --url <server>
```

### Step 6: use it in a schema and load it

Add the validator and a `readingMinutes` field to your post type:

<!-- tutorial-file: separe.config.mjs -->
```js
// separe.config.mjs
export default {
  schema: {
    types: [
      {
        name: 'post', type: 'document',
        fields: [
          { name: 'title', type: 'string' },
          { name: 'body', type: 'array', of: [{ type: 'block' }], validation: [{ plugin: 'reading-time.length', options: { min: 50, max: 1500 }, level: 'warning' }] },
          { name: 'readingMinutes', type: 'number', readOnly: true },
        ],
      },
    ],
  },
  plugins: ['./plugins/reading-time/index.js'],
}
```

Start the server with this config. In a plugin repository, add the server as a dev dependency first.

```bash
npm install --save-dev @separecms/server              # in a plugin repository, once
SEPARE_CONFIG=./separe.config.mjs npx separe-server serve
```

Or deploy the schema to a running server:

```bash
npx separe schema deploy
```

The start-up log lists `reading-time` with its version. In the Studio:

- **Server admin › Modules & plugins** shows Reading time with its icon, permissions and "no outbound calls".
- **Settings › Modules & plugins** turns it on. Then **Configure** on its row has the "Reading speed" and "Fields that count" settings.
- A post shows "1 min read · 120 words" after its title. Saving fills `readingMinutes`, and a body over 1,500 words gets a warning.

Over HTTP, the route answers the counts:

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "$SEPARE/plugins/reading-time/$PROJECT/documents/hello-world"
```

```json
{ "id": "hello-world", "type": "post", "words": 120, "minutes": 1,
  "fields": { "title": 2, "body": 118 }, "wordsPerMinute": 200 }
```

An unknown id answers `404` with the plugin's error:

```json
{ "error": { "code": "reading_time_not_found", "message": "No document nope",
  "hint": "Check the id. The draft is read when there is one" } }
```

An agent connected with `…/mcp?toolsets=core,reading-time` sees `reading_time_count`. Any connection can call it by name.

### Step 7: test it

Test the plain functions and the hook with `node --test`. No server is needed:

<!-- tutorial-file: plugins/reading-time/test/reading-time.test.js -->
```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import plugin from '../index.js'
import { countWords, readingTime } from '../studio/count.js'

const post = { name: 'post', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'readingMinutes', type: 'number' }] }

test('counts words in strings, Portable Text and localized values', () => {
  assert.equal(countWords('Hello, world: it’s 2 o’clock.'), 5)
  const doc = { title: { en: 'Two words', de: 'Zwei Wörter hier' }, body: [{ _type: 'block', children: [{ _type: 'span', text: 'three more words' }] }] }
  assert.deepEqual(readingTime(doc, { typeDef: post, locale: 'en' }), { words: 5, minutes: 1, fields: { title: 2, body: 3 } })
  assert.equal(readingTime({ body: 'word '.repeat(900) }, { fields: ['body'], wordsPerMinute: 300 }).minutes, 3)
})

test('the hook fills readingMinutes when the type has that field', () => {
  const doc = { _type: 'post', title: 'Hello', body: 'word '.repeat(450) }
  const ctx = { options: { wordsPerMinute: 200 }, project: { defaultLocale: 'en' }, schema: { type: () => post } }
  plugin.hooks.beforeWrite({ ctx, doc })
  assert.equal(doc.readingMinutes, 2)
})

test('the validator warns outside the range, per language', () => {
  const check = (value, ruleOptions) => plugin.validators.length(value, { ruleOptions, project: { locales: ['en', 'de'] } })
  assert.equal(check('one two three', { max: 5 }), true)
  assert.deepEqual(check('one two three', { min: 5 }), [{ message: '3 words; aim for at least 5' }])
  assert.deepEqual(check({ en: 'one two', de: 'eins zwei drei' }, { max: 2 }), [{ message: '3 words (DE); aim for at most 2', path: 'de' }])
})

test('the Longest reads widget lists the longest documents of the chosen types', () => {
  const w = plugin.dashboardWidgets.find((x) => x.name === 'longest-reads')
  assert.equal(w.scope, 'project')
  const docs = [
    { _id: 'drafts.a', _type: 'post', title: 'Short', body: 'word '.repeat(10) },
    { _id: 'b', _type: 'post', title: 'Long', body: 'word '.repeat(900) },
    { _id: 'c', _type: 'post' },
  ]
  const ctx = { options: { wordsPerMinute: 300 }, project: { defaultLocale: 'en' }, schema: { types: () => [{ ...post, type: 'document' }], type: () => post },
    content: { query: (q, params) => (params.types.includes('post') ? docs : []) } }
  const r = w.data(ctx, { limit: 5 })
  assert.deepEqual(r.documents.map((d) => [d.id, d.title, d.minutes]), [['b', 'Long', 3], ['a', 'Short', 1]])
  assert.deepEqual(w.data(ctx, { types: ['page'], limit: 5 }).documents, [])
  assert.equal(w.visible({ can: (p) => p === 'content:read' }), true)
})
```

Outside the Separe repository, `separe/schema` must resolve for these tests: see [Importing `separe/schema`](#importing-separeschema).

Then test the plugin on a real server:

1. Run one with a temporary data folder:

   ```bash
   SEPARE_DATA_DIR=$(mktemp -d) SEPARE_CONFIG=./separe.config.mjs npx separe-server serve --port 4600
   ```

2. Call the route and the tool as above.
3. Check **Server admin › Modules & plugins** for warnings about the manifest.

### Step 8: package it

<!-- tutorial-file: plugins/reading-time/package.json -->
```json
{
  "name": "separe-plugin-reading-time",
  "version": "1.3.0",
  "description": "Word count and reading time for Separe documents.",
  "type": "module",
  "license": "AGPL-3.0-only",
  "author": "Jan Horecny",
  "keywords": ["separe", "separe-plugin", "reading-time"],
  "exports": { ".": "./index.js", "./manifest.json": "./manifest.json" },
  "files": ["index.js", "manifest.json", "icon.svg", "studio/", "skills/", "README.md", "CHANGELOG.md"],
  "engines": { "node": ">=24" },
  "peerDependencies": { "separe": ">=0.32.0" },
  "separe": { "manifest": "./manifest.json" }
}
```

The copy in the Separe repository has no `package.json`, because it ships inside the Separe package. Yours needs one to publish.

Keep `version` the same in `package.json` and `manifest.json`. The server refuses a manifest whose `name` or `version` differs from the plugin definition. `separe.manifest` tells the runtime and catalogs where the manifest is. How to publish it is in [Publishing a plugin](#publishing-a-plugin).

Record what changed in each release in a `CHANGELOG.md` ([Keep a Changelog](https://keepachangelog.com/en/1.1.0/)) and raise the version in `manifest.json` by [Semantic Versioning](https://semver.org/): a fix is a patch, a new feature a minor, and a breaking change a major.

## Blocks and sections

A plugin can ship content pieces editors drop into a page: a block for rich text, a section for a page builder. It ships three parts:

- **the type**, in `schemaTypes`, with the section picker's thumbnail, category, variants and presets;
- **the editor preview**, in the Studio part: `portableTextBlocks` for rich text, `arrayItemPreviews` for section cards;
- **the website components**, in a module websites import (`next.js`), one React component per type.

A project then adds the type to a field. It does so on the plugin's page under **Blocks and sections › Add to field…**, with the MCP tool `add_field_member`, or in code.

The guide [Custom blocks and sections](../custom-blocks-and-sections.md) builds the example plugin [`blocks-kit`](../../../examples/plugins/blocks-kit/README.md) step by step, from the types to the tests.

## Extend the media library and the editor

A plugin's Studio module can add:

- buttons to the media library;
- tabs to an asset's details and to the image picker;
- a badge after a document's title;
- a full-width tab next to the form.

The reading-time plugin from the tutorial could show its estimate as a badge, and offer a "Mark as reviewed" action for selected images:

```js
// studio/index.js
import { createElement as h } from 'react'
import { api, defineStudioPlugin, toast } from '@separecms/studio'

const minutes = (doc) => Math.max(1, Math.round(JSON.stringify(doc.body ?? '').split(/\s+/).length / 200))

export default defineStudioPlugin({
  name: 'reading-time',
  // A badge after the title of every post: a React hook that gets the document with its unsaved edits.
  documentBadges: [{
    name: 'minutes', types: ['post'],
    useBadge: ({ document }) => ({ label: `${minutes(document)} min read`, title: 'Estimated reading time' }),
  }],
  // A button in Media's selection bar for the selected images.
  mediaActions: [{
    name: 'reviewed', title: 'Mark as reviewed', icon: 'Check', placement: 'selection', kinds: ['image'],
    async run({ assets, projectId, dataset, reload }) {
      for (const a of assets) {
        await api(`/p/${projectId}/v1/assets/${dataset}/${a._id}`, {
          method: 'PATCH', body: { tags: [...(a.tags ?? []), 'reviewed'] },
        })
      }
      await reload()
      toast.success(`${assets.length} marked as reviewed`)
    },
  }],
})
```

List what it uses in the manifest:

```json
"extensionPoints": ["studio.documentBadges", "studio.mediaActions"]
```

The other slots:

- `assetPanels`: a section of a media file's page, as a tab or in the side column;
- `assetAiActions`: an AI action in the ✨ menus of a file's details, whose proposal the person reviews before saving;
- `assetSources`: a tab in the image and file picker that hands an asset to the field, like an Unsplash or Drive source;
- `documentViews`: a tab next to the form.

The [reference](../../reference/plugin-api/studio.md#media-library-and-document-points) has every key and prop. [AI Assets](../ai-assets.md) and the built-in SEO plugin use them.

Keep the agent path. When a button does real work (tagging, generating, describing), the same work should be a plugin route and an MCP tool, and the button calls the route. Here, agents tag assets with the core `update_assets` tool.

Files a plugin keeps outside the library (signed contracts, exported reports) show in **Media › Other files** with a server-side `fileSources` entry in `definePlugin` (extension point `fileSources`). People with `files:manage` then list, preview, download, copy and delete them, and agents reach them with the `media.files` tools. See [File sources](../../reference/plugin-api/routes-and-tools.md#file-sources).

## Calling another plugin

A plugin can use another plugin's routes on the server, so their answers fit together without the website fetching both. The SEO plugin does this for robots.txt and JSON-LD. With GEO on, SEO's robots routes include GEO's AI crawler rules, and its page metadata includes GEO's Article and FAQ markup.

1. Declare what the plugin calls: `calls: ['geo']` in the definition, or `"calls": ["geo"]` in the manifest. Admins see it in Settings › Modules & plugins. A call to anything else is refused (`403 plugin_call_not_declared`).
2. Check that the other plugin is on, then call its route as the caller:

   ```js
   if (ctx.plugins.enabled('geo')) {
     const { data } = await ctx.plugins.call('geo', 'GET', `/${ctx.project.id}/robots`, { query: { site } })
   }
   ```

The called route runs in-process with the caller's access, in the same project and dataset. An anonymous website request stays anonymous, and the route's own permission checks apply. Its errors come back with their code and hint.

Reference: [`ctx.plugins.call`](../../reference/plugin-api/context.md#ctxpluginscall). To use another plugin's MCP tool instead, see [`ctx.plugins.callTool`](../../reference/plugin-api/context.md#ctxpluginscalltool).

## Importing `separe/schema`

`definePlugin`, `defineConfig`, `defineType` and `PluginError` come from `separe/schema`, in the `separe` package. That is the client: plain JavaScript with types, and no dependencies.

They are optional helpers. A plain object with the same keys is a valid plugin or config. The built-in plugins use plain objects, so they load from any folder.

A plugin repository installs the package as a dev dependency, for the types and the tests. It declares the versions it supports as a peer dependency ([Step 8](#step-8-package-it)).

```bash
npm install --save-dev separe
```

```js
import { definePlugin, PluginError } from 'separe/schema'
```

On the server, `separe/schema` resolves wherever `@separecms/server` is installed, because the server depends on the `separe` package. A config or plugin inside the server's project directory imports it with nothing else to install. Inside the Separe repository, `separe/schema` always resolves too.

When it does not resolve, the server and the CLI name the file that imports it and print a hint with these options:

1. **Install the package** where the config or plugin lives:

   ```bash
   npm install separe
   ```

2. **Drop the import.** Export plain objects. For errors, throw an `Error` with `name = 'PluginError'` and `status`, `code` and `hint` properties. The runtime treats it as a `PluginError`.
3. **In Docker**, put the plugin under `/app`, for example a mount at `/app/my-plugins/reading-time`. The image installs `separe` in `/app/node_modules`, so `separe/schema` resolves for every file under `/app` ([Deployment: plugins](../../self-hosting/deployment.md#plugins)).

## Publishing a plugin

Publish a plugin as an npm package (or a git repository) that operators install next to their server config:

1. Give the package a `manifest.json`, point `separe.manifest` in `package.json` at it, and keep the versions in step.
2. Add `separe-plugin` to `keywords` and `separe` as a peer dependency.
3. Ship the skill (`skills/`), and a `README.md` next to the manifest with the options, the permissions and the hosts the plugin calls. The plugin's page shows the README as its overview, without the first heading.
4. Add a `CHANGELOG.md` (Keep a Changelog, newest first). The plugin's page shows the version and the changelog ([Version and changelog](../../reference/plugin-catalog.md#version-and-changelog)).
5. Write `compatibility.separe` as the range you tested. Bump `compatibility.pluginApi` only when you use a newer plugin API.
6. Fill in the listing fields of the manifest ([format](../../reference/plugin-catalog.md#the-manifest)):
   - `tools`: titles for the MCP tools;
   - `network.purposes`: what each host is for;
   - `llm`, when it uses the server's LLM;
   - a `test` route.
7. Check the listing. Load the plugin on a test server and read `GET /v1/plugins/catalog`, or **Server admin › Modules & plugins**. It shows the listing and the warnings about the manifest.

A marketplace will read the same manifests: [Plugin catalog format](../../reference/plugin-catalog.md).
