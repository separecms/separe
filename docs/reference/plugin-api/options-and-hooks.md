---
updated: 2026-12-31
---

# Plugin API: options, hooks and schema

The server extension points that configure a plugin and change content: options and settings screens, hooks, validators, schema types, type options and field types.

The API version and the index of every extension point are on the [Plugin API](../plugin-api.md) page.

**On this page**

- [Options](#options)
- [Parts](#parts)
- [Hooks](#hooks)
- [Validators](#validators)
- [Schema types](#schema-types)
- [Type options](#type-options)
- [Field types](#field-types)

## Options

Options are described with regular Separe fields, so the Studio can render the form and the server validates values with the same engine as documents.

```js
options: [
  { name: 'threshold', type: 'number', initialValue: 3, validation: { min: 1, max: 10 } },
  { name: 'types', type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } },
  { name: 'apiKey', type: 'string', title: 'API key', options: { secret: true } },
],
```

- Supported types: `string`, `text`, `number`, `boolean`, `date`, `datetime`, `url`, `email`, `color`, `json`, `image`, `object` and `array` (no references, files, slugs or rich text).
- `image` stores an asset reference picked in the media library (`{ _type: 'image', asset: { _ref } }`).
  - A save with an asset that is not in the project is refused (`422 invalid_options`).
  - In `ctx.options` it also carries the asset's `url`, `width`, `height` and `alt`. A private asset has no `url`.
  - Image options are project options: the media library is in the project.
- `perSite: true` (top-level fields) gives the option a value per site of the project (Settings › Websites). See [Per-site options](#per-site-options).
- `initialValue` is the default.
- `options: { secret: true }` (top-level `string`, `text` or `url` fields) stores the value outside the project settings.
  - Reads return `••••••` plus `secrets: { apiKey: { set: true } }`.
  - Sending the mask back keeps the value. `null` or `''` clears it.

Plugin code receives the effective options, secrets included, as `ctx.options`. Every option has one home, and its value is resolved in this order:

- **Project options** (the default): the field's `initialValue`, then the `options` of the plugin's entry in `separe.config.*` (every project's default), then the project's own value and secrets (Settings › Modules & plugins).
- **Instance-only options** (the manifest's `instanceOnlyOptions`: keys, providers, server limits): the field's `initialValue`, then what an instance admin sets in Server admin › Modules & plugins (secrets sealed with `SEPARE_SECRET_KEY`), then the config entry, which wins and locks the key in Server admin ("Set in code", `422 plugin_option_set_by_config`). Project views (`GET /v1/projects/:pid/plugins`, read by website tokens too) leave them out.

`definePlugin({ setup })` receives the server level as `instanceOptions`: the instance-only options and the config entry. See [Instance options and secrets](../../extending/plugins.md#instance-options-and-secrets).

Where people set the options is declared with [settings screens](#settings-screens).

### Settings screens

A plugin's settings live on their own screens, apart from its detail page (Server admin › Modules & plugins › *plugin*, which says what the plugin is). The screens exist while the plugin is on.

- **Project options** are set in each project. **Configure** on the plugin's row in **Settings › Modules & plugins** opens them, at `settings/plugin-settings/<plugin>[/<page>]`. Project admins change them; other members see them read-only.
- **Instance-only options**: instance admins set them in **Server admin › Modules & plugins › Configure**, at `/admin/instance/plugin-settings/<plugin>[/<page>]`.

There is no server-wide copy of a project option. To give every project the same starting value, put it in the plugin's config entry:

```js
// separe.config.mjs (server)
export default {
  plugins: [{ use: 'builtin:seo', options: { scoreThreshold: 40 } }],
}
```

Declare the pages in the manifest's `settings` (or `definePlugin({ settings })`, which wins, like `options`). Each page names options of the options schema; the Studio renders the form:

```json
{
  "options": [
    { "name": "provider", "type": "string", "title": "Provider", "initialValue": "openai", "options": { "list": ["openai", "gemini"] } },
    { "name": "openaiApiKey", "type": "string", "title": "OpenAI API key", "options": { "secret": true } },
    { "name": "geminiApiKey", "type": "string", "title": "Gemini API key", "options": { "secret": true } },
    { "name": "maxDownloadMb", "type": "number", "title": "Largest result (MB)", "initialValue": 10 },
    { "name": "maxPerDay", "type": "number", "title": "Images per day", "initialValue": 50, "validation": { "min": 0 } },
    { "name": "style", "type": "string", "title": "Default style" },
    { "name": "watermark", "type": "image", "title": "Watermark" }
  ],
  "instanceOnlyOptions": ["provider", "openaiApiKey", "geminiApiKey", "maxDownloadMb"],
  "settings": [
    { "id": "provider", "title": "Provider", "scope": "instance", "icon": "Server",
      "description": "The provider and its key. Every project generates with them.",
      "sections": [
        { "title": "Provider", "fields": ["provider", "maxDownloadMb"] },
        { "title": "Keys", "description": "Stored encrypted, never shown again.", "fields": ["openaiApiKey", "geminiApiKey"] }
      ] },
    { "id": "images", "title": "Images", "scope": "project", "icon": "Image", "fields": ["style", "watermark", "maxPerDay"] },
    { "id": "preview", "title": "Preview", "scope": "project", "icon": "Eye", "component": "image-preview", "order": 50 }
  ]
}
```

A page:

- **`id`**: `^[a-z][a-z0-9-]{0,47}$`, unique within its scope (an instance and a project page may share one). It is the last part of the URL; the first page also opens at the plugin's URL.
- **`title`**: the tab's name, up to 60 characters. **`description`**: a sentence under it. **`icon`**: a name from the Studio's plugin icon set, for the tab. With six tabs or more, the tabs show titles only.
- **`scope`**: `"project"`, or `"instance"` for a page of instance-only options.
- **Exactly one of:**
  - `fields`: option names, in the order shown;
  - `sections`: cards of options, each `{ title?, description?, fields }`;
  - `component`: a settings component of the plugin's Studio module (project pages only; see [Settings components](studio.md#settings-components)).
- **`tool`** (project pages with `fields` or `sections`): the plugin's Studio tool that edits these options, `"<tool>"` or `"<tool>#<tab>"`. See [Settings edited in a tool](#settings-edited-in-a-tool).
- **`order`**: sorts the pages of a scope (default: the order they are declared). Several pages become tabs.

The server checks the declaration at load (errors refuse the plugin, `plugin_manifest_invalid`):

- every field must be an option of the plugin, listed once per page; `sites` is generated, so list the `perSite` options themselves;
- an instance page lists only options in `instanceOnlyOptions`, and those belong on instance pages only;
- `image` options (and objects or arrays holding one) belong on project pages only: the media library is there;
- `component`, `preview` and `tool` are for project pages.

An option on no page is a warning: only `separe.config.*` and the API set it. A plugin with options and no `settings` gets generated **Settings** pages: one per project with the project options, and one in Server admin with the instance-only options, if it has any.

What the form does:

- **Where a value comes from.** On a project page each field says "Set for this project", "Server default, set in code" (the `separe.config.*` entry) or nothing (the default). **Reset** goes back to the server default, else the option's default.
- **Set in code.** Instance-only keys the server's `separe.config.*` entry sets are shown locked in Server admin.
- **Secrets.** Write-only: Saved with the first and last four characters, Replace, Remove.
- **Per-site values.** A project page with `perSite` options adds a **Per website** card for those options.
- **Saving.** A sticky bar lists the unsaved changes; ⌘S saves; leaving the page with unsaved changes asks first. Only the changed keys are sent.

Agents and scripts use the same pages: [`GET` and `PUT …/settings/:page`](../http-api/schema-and-structure.md#plugins-and-taxonomies) (`{ values, dryRun? }`, `null` resets a key), and the MCP tools `get_plugin_settings` and `update_plugin_settings` (`scope: "instance"` for the instance-only options). The page view carries the plugin's `about`, the page's `preview`, `empty` and `tool`, and every field's hints.

Sending a project option to the server level fails with `422 plugin_option_per_project`; sending an instance-only option to a project fails with `422 plugin_option_instance_only`. Both name the keys and say where they go.

Link to a project page from your tools with [`useSettingsPath(plugin, page?)`](studio.md#the-separecmsstudio-api).

### Settings edited in a tool

For settings that are easier to change next to their result (the look of a share card, an llms.txt), the plugin's [tool](studio.md#tools) is their one editor, and the settings screen points there:

```json
{ "id": "brand", "title": "Brand", "scope": "project", "tool": "share-images", "fields": ["siteName", "logo", "accent"] }
```

- The Studio shows the page as a link, **Open Share images**, instead of a form. `"geo#llms"` opens the tool with `#llms` in the address, for a tool with tabs of its own.
- The settings API reads and writes the page like any other, so agents keep `get_plugin_settings` and `update_plugin_settings`.
- The tool saves through the plugin's own routes or the API. It should not link back to the settings screen.

### Orientation

Every settings screen starts with a short box from the manifest's `about` (or `definePlugin({ about })`, which wins):

```json
"about": {
  "summary": "Every page with a URL gets its own share card: the picture people see when a link is shared.",
  "results": ["Link previews on social networks and in chat apps", "The Share image tab in the editor"],
  "project": "which document types get cards, and this website's brand.",
  "guide": "guides/share-images"
}
```

- **`summary`**: one or two plain sentences, what the plugin does. Without it the box shows the manifest's `description`.
- **`results`**: where its results show up, up to 8 short items ("Where you see the results").
- **`project`**: what people set in each project. **`instance`**: what instance admins set in Server admin (the keys and providers in `instanceOnlyOptions`); leave it out when the plugin has none. The box shows the one of the screen's level after "Set here:" or "Set in this project:".
- **`guide`**: the path of a page in Separe's Help without `.md` (first-party plugins), for **Read the guide**. Other plugins leave it out: the button then opens the manifest's `docs` URL.

The box can be hidden; a **What does … do?** button brings it back.

### Field hints

Option fields take presentation hints in `options`. The settings form uses them to pick the input and to explain the value; the server checks them and reports mistakes as manifest warnings (a hint it cannot use is ignored):

```json
{
  "name": "titleWidthPx", "type": "number", "title": "Longest search title",
  "description": "How wide an SEO title may be before search results cut it off.",
  "initialValue": 580, "validation": { "min": 300, "max": 1000, "integer": true },
  "options": {
    "unit": "px", "slider": true, "step": 10,
    "recommended": "580 px (about 55 characters)",
    "details": "Google shows about 580 px of a title on a desktop result.",
    "effect": "A title wider than {value} gets \"search results cut it after {value}\".",
    "docsAnchor": "content-analysis"
  }
}
```

What each hint does:

- **`list`**: the choices, `[{ value, title, description?, preview? }]`. A closed list: other values are refused (`422 invalid_options`).
- **`suggestions`**: the same entries, but open: other values are allowed (a template the schema defines, a font installed later). Use it for pickers that a project can extend.
- **`preview`** (on a choice): a picture. A relative path is a file in the plugin's Studio folder, served at `/admin/plugins/<plugin>/<path>`; `https://` and `data:image/` URLs work too.
- **`layout`**: how choices show. `cards` (pictures, the default when a choice has one), `radio` (the default when choices have descriptions), `segmented` (the default for up to four short choices), `dropdown`.
- **`unit`**: shown after numbers, and in `recommended` and `effect` ("580 px", "300 words").
- **`slider`**: a slider beside the number, between the `min` and `max` of the field's validation. **`step`**: the step of both.
- **`example`**: the placeholder of an empty text or secret ("e.g. acme/website").
- **`fallback`**: the value the plugin uses while the option is empty, when that is not `initialValue` (colour fields show the colour, choices mark it Default). Never stored.
- **`recommended`**: shown as "Recommended: …".
- **`details`**: the longer "Why it matters", folded under the description.
- **`effect`**: a sentence with `{value}`: what the plugin does with the current value, updated as people type.
- **`docsAnchor`**: a heading anchor of the plugin's guide (`about.guide`), for **Learn more**.
- **`advanced: true`**: the field folds into an **Advanced** group at the end of its section. It opens by itself when the field is set or has a problem.
- **`widget`**: an input the field type alone does not give:
  - `font` (string): specimen cards of the `suggestions`, plus **Another family** with `allowOther: true`.
  - `documentTypes` (array of strings): the project's document types grouped like Content, with checkboxes.
  - `datasets` (array of strings): the project's datasets as checkboxes.
  - `emptyMeans`: with `documentTypes` and `datasets`, what an empty list means ("every type with a URL gets them").

Field types pick their own input too: `color` fields get a colour picker that shows the colour in use (the project's server value or the `fallback`), `boolean` a switch, `image` the media library (project pages).

A plugin's own field component (`options.component`, [Studio field inputs](studio.md#field-inputs)) replaces the input on project pages, where the plugin's Studio module is loaded. Give such a field the hints too: Server admin loads no plugin Studio modules, and agents read the hints. The form's pickers are exported for such components as `SettingsChoices` and `SettingsFontPicker` from `@separecms/studio`.

### Empty states

A page whose purpose is to fill something in says so while nothing is filled in:

```json
{ "id": "connection", "title": "Search Console", "scope": "project", "fields": ["serviceAccountKey", "property"],
  "empty": { "fields": ["serviceAccountKey"], "title": "Not connected yet", "description": "Paste the JSON key of a Google service account." } }
```

The box shows while none of `empty.fields` (options on that page; secrets count when they are set) has a value.

### Settings previews

A project page can show a live preview beside its form: the plugin draws it on the server from the form's unsaved values. Declare `preview` on the page (`true`, or `{ title?, description?, aspect? }`, with `aspect` like `"1200/630"`), and give the plugin `settingsPreview`:

```js
export default definePlugin({
  // …
  async settingsPreview({ scope, page, options, ctx }) {
    // scope: 'project'; options: the values in effect with the unsaved ones on top (never secrets)
    // ctx: the project's plugin context
    const bytes = await drawSampleCard(options, ctx)
    return { contentType: 'image/jpeg', body: bytes }
  },
})
```

- The Studio asks again 450 ms after the last change and keeps the last picture while the next one renders. Errors show with their hint.
- Answer a PNG, JPEG, WebP or GIF image of at most 5 MB. Anything else (SVG, HTML) is refused with `502 plugin_settings_preview_invalid`: nothing that could run script in the Studio.
- The route is `POST /v1/projects/:pid/plugins/:name/settings/:page/preview` (`content:read`) with `{ values }`. A page without `preview`, or a plugin without `settingsPreview`, answers `404 plugin_settings_no_preview`.
- Instance pages have no preview.

When the result is best seen on real content, edit it in the plugin's tool instead ([Settings edited in a tool](#settings-edited-in-a-tool)).

### Option rules

The options schema checks each value on its own. A rule that needs the project, such as "this must name a public document type", goes in `checkOptions`. The server runs it on every write of project options: the settings pages, `update_plugin_settings`, the settings file and the plugin's own `ctx.configure`.

```js
export default definePlugin({
  // …
  checkOptions({ options, previous, types, settings }) {
    // options: what would be stored; previous: what is stored now; types: the project's schema types
    return (options.types ?? []).filter((t) => !types.some((x) => x.name === t))
      .map((t) => ({ path: 'types', message: `Unknown type "${t}"`, hint: 'Pick one of the schema types' }))
  },
})
```

- Return the problems as `{ path, message, hint? }`. Any problem refuses the write with `422 invalid_options` and the problems as `details`.
- Check what changed (compare with `previous`), so an older value never blocks an unrelated save.

### Per-site options

An option can have a value per site of a multisite project.

1. Mark those top-level fields `perSite: true`:

   ```js
   options: [
     { name: 'titleTemplate', type: 'string', initialValue: '%s', perSite: true },
     { name: 'shareImage', type: 'image', perSite: true },
     { name: 'apiKey', type: 'string', options: { secret: true } },   // secrets cannot be perSite
   ],
   ```

2. Set the values per site. In a project with sites, the options schema (`GET /v1/projects/:pid/plugins/:name` → `optionsSchema`) gains a generated option `sites`. It is a list of `{ site, <perSite fields> }`, with the site picked from the project's site ids and every field optional. The Settings form renders it like any array option, and agents set it like any option:

   ```json
   { "options": { "titleTemplate": "%s · Acme", "sites": [{ "site": "shop", "titleTemplate": "%s | Acme Shop" }] } }
   ```

3. Read one site's options in plugin code with [`ctx.siteOptions(site)`](context.md#the-plugin-context).

Rules:

- An empty value in a site's entry falls back to the project-wide one.
- A site id that is not one of the project's, or two entries for one site, is refused: `422 invalid_options` with `details: [{ path: "sites[0].site", message }]`.
- A plugin with `perSite` fields cannot declare its own option named `sites` (a load error).
- `ctx.options.sites` holds the raw entries.

## Parts

A plugin that does several jobs can split what it adds into parts, each with its own switch. The built-in `seo` does: `search`, `ai` and `images`. A project then turns on one job without the others.

1. List the parts in `manifest.json`. `defaultEnabled: false` leaves a part off until somebody turns it on; `guide` is the part's page in Help.

   ```json
   {
     "parts": [
       { "name": "feed", "title": "Feed", "description": "A product feed." },
       { "name": "badges", "title": "Badges", "defaultEnabled": false }
     ],
     "settings": [{ "id": "feed", "title": "Feed", "part": "feed", "fields": ["currency"] }]
   }
   ```

2. Give each part what it adds:

   ```js
   export default definePlugin({
     name: 'shop', version: '1.0.0',
     options,
     parts: {
       feed: { routes: feedRoutes, mcpTools: feedTools },
       badges: { schemaTypes: [badge], dashboardWidgets: [badgeWidget] },
     },
   })
   ```

   A part takes `routes`, `mcpTools`, `schemaTypes`, `validators` and `dashboardWidgets`. Hooks, the sitemap, type options and everything outside `parts` belong to the plugin.

3. Mark Studio extensions (tools, panels, widgets) with `part: 'badges'`.
4. A settings page that several parts share takes a list, `"part": ["feed", "badges"]`. It shows while one of them is on.

The switches:

- The name is `<plugin>.<part>`, in the same maps as the plugin's own switch: **Modules & plugins** of the server, the organization and the project, `PATCH /v1/projects/:pid/plugins`, `update_settings` and the settings file.

  ```json
  { "plugins": { "shop.badges": true } }
  ```

- A part is on only where its plugin is on. Turning the plugin off keeps the switches of its parts.
- While a part is off, its routes answer `404 plugin_disabled`, and its tools, types, validators, widgets and settings pages are not there.
- `ctx.parts` tells the plugin which parts are on (`{ feed: true, badges: false }`).
- A server's default for every project is `parts` in the config entry: `{ use: 'separe-plugin-shop', parts: { badges: true } }`.

## Hooks

| Hook | Sync? | Can it block the write? |
|---|---|---|
| `beforeWrite` | **sync** | Yes: `reject()` or throw |
| `onPublish` | async ok | No |
| `onAssetUpload` | async ok | No |

When each hook runs:

- **`beforeWrite`**: inside the write pipeline, for every document a transaction creates, updates or deletes, after normalization and before validation. Drafts are included and assets excluded. It also runs on dry runs.
- **`onPublish`**: after a successful commit (not dry runs), for the documents written under their published id.
- **`onAssetUpload`**: after files are added to the media library (a [private file](../../guides/images-and-media/private-files.md) only with `includePrivate`), for the new asset documents (`separe.imageAsset`, `separe.fileAsset`). Uploads in the Studio, `upload_asset`, URL imports and the new file of a replace count; metadata edits do not. Its `ctx` acts as the uploader. Declare `hooks.onAssetUpload` in the manifest's `extensionPoints`.

```js
hooks: {
  beforeWrite({ ctx, id, operation, doc, previous, isDraft, dryRun, reject }) {
    if (operation === 'delete' && previous?.locked) reject('Locked documents cannot be deleted')
    if (doc?._type === 'post' && /lorem ipsum/i.test(doc.title ?? '')) reject('Replace the placeholder title', { field: 'title' })
    if (doc) doc.lastEditedBy = ctx.actor.id   // mutate in place, or return a new document
  },
  async onPublish({ ctx, transactionId, documents }) {
    await ctx.fetch('https://example.com/notify', { method: 'POST', body: JSON.stringify(documents.map((d) => d._id)) })
  },
  onAssetUpload({ ctx, transactionId, assets }) {
    for (const a of assets) if (a._type === 'separe.imageAsset') ctx.jobs.schedule('scan', { assetId: a._id }, { key: `scan:${a._id}` })
  },
},
```

- `beforeWrite` is synchronous: it runs inside the write's database transaction. It cannot write content itself, so change `doc` instead. System fields (`_id`, `_type`, `_createdAt`, `_rev`) are restored after the hook.
- `reject(message, details)` aborts the whole transaction with `422 plugin_rejected`. The message is prefixed with the plugin name.
- `beforeWrite` gets one `ctx` for all the documents of a write: options, secrets and services are resolved once. Do not keep per-document state on `ctx`. A change of the plugin's options during the write gives the next document a new `ctx`.
- Async hooks run after the response, detached from the request. They are awaited with a timeout (30 s). Failures and timeouts are logged and recorded in the plugin's health.
- Writes a plugin makes through `ctx.content`, `ctx.assets` (uploads and updates) and `ctx.llm.action` do not trigger that plugin's own `onPublish` (or `onAssetUpload`) again. So hooks cannot loop on themselves. This also holds for a write that finishes later, such as an upload or an AI action.

### Private documents in hooks

Hooks see whole documents. So a hook that receives a form submission, or another document of a [private type](../../guides/forms.md), gets the personal data in it. Private documents (private types and private assets) reach `beforeWrite` and `onPublish` only when the plugin opts in:

```js
export default definePlugin({
  name: 'crm-sync',
  version: '1.0.0',
  includePrivate: true, // hooks also receive leads, submissions and private assets
  hooks: { async onPublish({ documents }) { /* … */ } },
})
```

- Without `includePrivate`, a transaction's private documents are left out of `onPublish`, and the hook is not called when nothing is left. `beforeWrite` does not run for them. Private files (form uploads, files of private documents) are left out of `onAssetUpload` the same way. The documents `onPublish` gets carry no [private fields](../schema/fields.md#private-fields) either.
- The operator decides in the server config:
  - `{ use: 'crm-sync', includePrivate: false }` denies private documents to a plugin that asks for them;
  - `{ use: 'old-plugin', includePrivate: true }` grants them to a plugin that does not ask for them.
- `GET /v1/projects/:pid/plugins` shows the effective setting as `provides.includePrivate`.
- The setting is not a sandbox: plugins are trusted code in the server process. Validators wired to a field in the schema still receive the document they validate, and `ctx.content` reads follow the caller's permissions.

## Validators

Validators are named, synchronous functions that schema rules reference as `"<plugin>.<validator>"`:

```js
validators: {
  maxWords(value, { ruleOptions, options, document, path, parent, field, forPublish, project }) {
    if (typeof value !== 'string') return true
    const n = value.trim().split(/\s+/).length
    return n <= (ruleOptions.max ?? options.threshold) || `Use at most ${ruleOptions.max} words (${n})`
  },
},
```

```json
{ "name": "headline", "type": "string", "validation": [{ "plugin": "word-count.maxWords", "options": { "max": 12 }, "level": "warning" }] }
```

| Return value | Result |
|---|---|
| `true`, `undefined`, `null` | Valid |
| `false` | One issue with the rule's `message` |
| a string | One issue with that message |
| `{ message, level?, path? }` or an array of them | Those issues; `path` is relative to the value (e.g. `'title'`) |

- Issues use the rule's `level` (default `error`) unless the issue sets one. They appear with code `plugin` in the usual [validation format](../validation-codes.md). Warnings never block publishing.
- `project` is `{ id, locales, defaultLocale, routedTypes }`, so a validator can check every language of a localized field. `routedTypes` lists the document types with a URL: a permalink pattern for the project or one of its sites.
- `type` is the document's type, expanded (a copy), or `null`. A validator can follow the type's own options.
- `titleField` is the name of the field that holds the title of the type's documents, or `null` (the rule of [`ctx.schema.titleField`](context.md#ctxschema)).
- Validators also run for empty values, so they can suggest filling a field. Return `true` for `undefined` if you only check present values.
- Saving a schema that references a validator no server plugin provides fails with `422 invalid_schema`. If the plugin is installed but disabled in the project, the rule is skipped with a `plugin_unavailable` warning.
- A validator that throws is skipped with a `plugin_error` warning and recorded in the plugin's health. It never blocks a write.

## Schema types

`schemaTypes` are merged into the schema of every project where the plugin is enabled, so users can reference them like their own types:

```js
schemaTypes: [{ name: 'seoMeta', type: 'object', fields: [{ name: 'title', type: 'string' }, { name: 'description', type: 'text' }] }],
```

```json
{ "name": "seo", "type": "seoMeta" }
```

- Plugin types appear in `GET …/schema`, the Studio, typegen, the agent digest and `llms.txt`, marked with `"plugin": "<name>"`.
- They are never stored with the project schema. `PUT …/schema` strips them, so round-tripping the schema is safe, and `separe schema pull` leaves them out.
- They are read-only. `PUT`/`DELETE …/schema/types/<name>` returns `409 plugin_type`.
- A user type with the same name wins over the plugin type.
- This is how a plugin ships a **custom Portable Text block** or a **page-builder section**: the type here, and its editor preview in the Studio part ([Portable Text blocks](studio.md#portable-text-blocks), [array item previews](studio.md#array-item-previews)). A project still decides where the type may appear, by listing it in a field's `of`. It does so on the plugin's page in the Studio (**Blocks and sections › Add to field…**), with the MCP tool `add_field_member`, or in code. The guide [Custom blocks and sections](../../extending/custom-blocks-and-sections.md) builds a complete example.

### Section picker metadata

An object type can carry what the [section picker](../../guides/page-builder.md#2-previews-for-the-section-picker) shows. Every array member that lists the type inherits it:

```js
schemaTypes: [{
  name: 'kitPricingTable', type: 'object', title: 'Pricing table',
  fields: [{
    name: 'variant',
    type: 'string',
    options: { list: [
      { value: 'cards', image: '/admin/plugins/blocks-kit/previews/pricing-cards.svg' },
      { value: 'compact' },
    ] },
  }, /* … */],
  preview: { select: { title: 'heading' }, image: '/admin/plugins/blocks-kit/previews/pricing-cards.svg', description: 'Plans side by side.', category: 'Conversion' },
  presets: [{ title: 'Three plans', value: { variant: 'cards', plans: [/* … */] } }],
}],
```

- **`preview.image`, `preview.description`, `preview.category`**: the picker's thumbnail, line and tab. The image is an `https://` URL, a path, or an image asset id. Files of the plugin's Studio folder are served at `/admin/plugins/<name>/<file>`.
- **`presets`**: pre-filled starting points, as on a member ([Presets](../../guides/page-builder.md#4-presets)). Only object types have them.
- **`variant`**: a string field with a list. It works as on a member, and the picker reads it from the type's fields.
- **The member wins.** A member that sets its own `preview` keys or `presets` overrides the type: the preview key by key, presets as a whole.
- **Where else it shows:** the page builder's hide and schedule controls, the visibility keys in typegen, and `llms.txt`, where the section is marked `(plugin <name>)`.
- **Meta-validation** checks the keys as on a member: image references, unknown preset fields, and presets on document types.

## Type options

A plugin that reads its own key in a document type's `options` (the SEO plugin's [Share images](../share-images.md#type-options) part reads `options.og`) checks it when the schema is saved or deployed:

```js
typeOptions: {
  og(value, { type, types, checkExpression }) {
    if (value === true || value === false) return []
    if (typeof value?.title === 'string' && checkExpression(value.title)) return [{ path: 'title', message: `Invalid expression: ${checkExpression(value.title)}` }]
    return []
  },
},
```

- The key is the name inside `options` (`seo` checks `options.seo` and `options.og`). The first loaded plugin with a key checks it.
- The check gets the value, the type as written, every type, and `checkExpression(expr)`, which returns a GROQ-lite parse error or `null`.
- Return `[{ path, message }]`, with `path` relative to the key. Any issue refuses the save: `422 invalid_schema`, at `types[i].options.<key>.<path>`, with `(plugin <name>)` after the message.
- The check runs whenever the plugin is loaded, also in projects where it is off.
- A check that throws becomes an issue at the key and is recorded in the plugin's health.
- `GET /v1/projects/:pid/plugins` lists the keys as `provides.typeOptions`.

## Field types

`fieldTypes` adds new field types to the field type registry. A type is defined once, and every layer uses it: schema meta-validation, value validation, normalization of loose input, typegen, the agent digest, `GET /v1/field-types` and `get_schema { format: "field-types" }`.

```js
import { definePlugin, defineFieldType } from 'separe/schema'

const starRating = defineFieldType({
  name: 'starRating', title: 'Star rating', category: 'choice', primitive: 'number',
  description: 'One to five stars.',
  validate: (value) => (Number.isInteger(value) && value >= 1 && value <= 5 ? [] : [{ code: 'invalid_rating', message: 'Pick 1–5 stars', stop: true }]),
  normalize: (value) => (typeof value === 'string' && /^[1-5]$/.test(value) ? Number(value) : value),
  tsType: () => '1 | 2 | 3 | 4 | 5',
  agentHint: () => 'a whole number from 1 to 5, e.g. 4',
  optionsSchema: { type: 'object', properties: { color: { type: 'string' } } },
})

export default definePlugin({ name: 'star-rating', version: '1.0.0', fieldTypes: [starRating] })
```

```json
{ "name": "rating", "type": "starRating" }
```

- **Required**: `name` (`^[a-z][a-zA-Z0-9]{0,63}$`), `title`, `description`, `category`, and the functions `tsType` and `agentHint`.
- **Optional**: `checkDef` (options), `validate` (returns issues `{ code, message?, level?, at?, stop? }`), `normalize`, `isEmpty`, `describe` (digest notation), `translatable`, `fromForm`, `groq`, `optionsSchema`, `fieldKeys`.
- Field types are instance-wide definitions. They are registered when the plugin loads, whether or not a project enables it.
- They cannot replace a core type or another plugin's type. Such a plugin fails to load, with a message in Settings › Modules & plugins.
- A `validate` that throws becomes a `field_type_error` warning and never blocks a write. `normalize` errors leave the value unchanged.
- Register a Studio input for the same name with a [field input](studio.md#field-inputs) so editors get a real control.
