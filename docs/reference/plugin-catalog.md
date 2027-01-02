---
updated: 2027-01-02
---

# Plugin catalog format

A plugin describes itself in a **manifest**: what it is, which Separe it runs on, what it adds, what it may do and which hosts it calls. This page is the reference for the manifest and for the **catalog** the server builds from it.

To write a plugin, read the [Plugins guide](../extending/plugins.md). The code side is in the [plugin API reference](plugin-api.md).

The server reads manifests to refuse incompatible plugins and to build the catalog (`GET /v1/plugins/catalog`, Server admin › Modules & plugins). A future marketplace will read the same format, so a plugin with a good manifest needs no extra listing work.

**On this page**

- [The manifest](#the-manifest)
- [The catalog](#the-catalog)
- [Enablement](#enablement)
- [First-party plugins](#first-party-plugins)
- [For a marketplace](#for-a-marketplace)

## The manifest

Put the manifest in one of three places:

- `manifest.json` next to the plugin's module;
- `separe.manifest` in its `package.json`;
- `manifest` on the plugin definition.

This is `manifestVersion` 1:

```json
{
  "manifestVersion": 1,
  "name": "reading-time",
  "version": "1.0.0",
  "title": "Reading time",
  "description": "Stores the reading time of every post and warns about long posts.",
  "author": { "name": "Jane Doe", "url": "https://example.com" },
  "license": "MIT",
  "keywords": ["reading time", "editorial"],
  "icon": "./icon.svg",
  "category": "editing",
  "homepage": "https://github.com/jane/separe-plugin-reading-time",
  "docs": "https://github.com/jane/separe-plugin-reading-time#readme",
  "compatibility": { "separe": ">=0.18.0 <1.0.0", "pluginApi": 2, "node": ">=24" },
  "extensionPoints": ["options", "hooks.beforeWrite", "validators", "routes", "mcpTools", "skills"],
  "provides": { "mcpTools": ["reading_time_count"], "skills": ["reading-time"] },
  "permissions": ["content:read"],
  "network": { "outbound": false },
  "options": [
    { "name": "wordsPerMinute", "type": "number", "initialValue": 200, "validation": { "min": 50, "max": 1000 } }
  ]
}
```

A `README.md` next to the manifest (or the module) is the plugin's overview in Server admin › Modules & plugins and at `GET /v1/plugins/:name/readme`. The first `#` heading is left out. It may be at most 256 KB.

### Version and changelog

`version` in the manifest is the plugin's version: semver, and the one place it is written. The definition reads it from the manifest ([Version and changelog](plugin-api/packaging.md#version-and-changelog)), and a `package.json` next to it carries the same version.

A `CHANGELOG.md` next to the manifest (or the module) is the plugin's changelog, in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style:

```markdown
# Changelog: Reading time

## [Unreleased]

## [1.1.0] - 2026-11-20

### Added
- A reading time per language.

## [1.0.0] - 2026-11-01

### Added
- Initial release.
```

Where it shows:

- **Server admin › Modules & plugins:** the version on each row; on the plugin's page, the version in the header and a **Changelog** section, newest first, one collapsible row per version.
- **HTTP:** `changelog: true` in the [catalog](#catalog-fields), and `GET /v1/plugins/:name/changelog` for anyone signed in. An empty `[Unreleased]` section is left out; the file may be at most 256 KB.

```json
{
  "name": "reading-time",
  "version": "1.1.0",
  "latest": "1.1.0",
  "intro": "",
  "entries": [
    { "version": "1.1.0", "date": "2026-11-20", "markdown": "### Added\n- A reading time per language." },
    { "version": "1.0.0", "date": "2026-11-01", "markdown": "### Added\n- Initial release." }
  ]
}
```

- **MCP:** `list_plugin_catalog` has `version` and `changelog`; `get_plugin` returns the entries (`changelog.entries`).

Version rules: a breaking change bumps the major version (before 1.0, the minor), a feature the minor and a fix the patch. The plugins in Separe's `plugins/` folder are released with Separe: their changelog fragments set the next version (a minor for Added, Changed or Removed, a patch for Fixed or Security), and the Separe release notes list each plugin version that changed ([CONTRIBUTING § Plugin changelogs](../../CONTRIBUTING.md#plugin-changelogs)).

### Manifest keys

Required keys:

- **`manifestVersion`**: `1`.
- **`name`**: must match `^[a-z][a-z0-9-]{0,47}$` and equal the plugin definition's `name`.
- **`version`**: semver, equal to the definition's `version`.
- **`title`, `description`**: non-empty. Descriptions over 500 characters get a warning, because catalogs cut them.
- **`compatibility.separe`**: a semver range the running Separe must satisfy, for example `">=0.18.0 <1.0.0"`.
- **`compatibility.pluginApi`**: the plugin API version, `2`, or a list of versions (`[2]`). This server supports version 2.

Listing keys (optional):

- **`author`**: a string or `{ name, url?, email? }`. `url` should be an `https://` link. The catalog leaves out any other link, with a warning. First-party plugins show a **First-party** badge instead of the link.
- **`license`, `homepage`, `repository`, `docs`**: strings. Links should be http(s) URLs. `license` is your choice, an SPDX id such as `MIT` or a name such as `Proprietary`: a plugin that uses only the plugin API can have any license ([License](../getting-started/license.md#can-i-write-a-closed-source-plugin)). The first-party plugins are `AGPL-3.0-only`.
- **`keywords`**: an array of strings.
- **`icon`**: the plugin's icon in Server admin › Modules & plugins and Settings › Modules & plugins. Either a relative path to an SVG file in the plugin (`./icon.svg`, recommended, see [Icons](#icons)), or a [lucide](https://lucide.dev/icons) icon name (`Clock`). A path that leaves the plugin (`..`, absolute, a URL), or that is not an `.svg`, is an error.
- **`category`**: one of `ai`, `seo`, `content`, `media`, `editing`, `integrations`, `automation`, `analytics`, `commerce`, `developer`, `localization`, `security`, `widgets` (a plugin that only adds dashboard widgets), `other`. Others get a warning. **Modules & plugins** groups the Plugins tab by it; a plugin without a category, or with an unknown one, is listed under **Other**.
- **`builtin`, `firstParty`, `defaultEnabled`**: booleans.
  - `defaultEnabled` is the project default when the config entry does not set `enabled`.
  - `firstParty` marks a plugin that ships with Separe. One in the server's `plugins/` folder without `builtin` is offered for [install in Server admin › Modules & plugins](../extending/plugins.md#install-a-bundled-plugin-from-server-admin).
- **`entry`**: the module file of a plugin in the server's `plugins/` folder, relative to the manifest. Default: `index.js`.
- **`x-…`**: plugin-specific listing data (`x-providers`). Other unknown keys get a warning.

Keys the server accepts without a warning and does not read (optional):

- **`$schema`**: the URL of a JSON Schema for your editor's completion and checks. Separe ships no schema for the manifest; the check is the one under [What the server checks](#what-the-server-checks).
- **`studio`**: ignored. The Studio module is the plugin definition's `studio: { entry }` ([Studio plugins](plugin-api/studio.md#studio-plugins)). To list what the module adds, use `provides.studio` and the `studio.*` entries of `extensionPoints`.
- **`screenshots`**: ignored. The catalog and **Modules & plugins** show no screenshots; show them in your README or on your `homepage`.

What the plugin uses and provides (optional):

- **`compatibility.node`**: a semver range for Node.js.
- **`extensionPoints`**: what the plugin uses.
  - Server: `options`, `schemaTypes`, `fieldTypes`, `validators`, `hooks` (or `hooks.beforeWrite`, `hooks.onPublish`, `hooks.onAssetUpload`), `sitemap`, `routes`, `mcpTools`, `setup`, `automationSteps`, `skills`, `typeOptions`, `jobs`, `dashboardWidgets`, `fileSources`.
  - Studio: `studio` for any slot, or the slots by name: `studio.fieldComponents`, `studio.fieldTypes`, `studio.documentActions`, `studio.documentPanels`, `studio.tools`, `studio.dashboardWidgets`, `studio.stylesheets`, `studio.assistActions`, `studio.portableTextBlocks`, `studio.mediaActions`, `studio.assetPanels`, `studio.assetAiActions`, `studio.assetSources`, `studio.documentBadges`, `studio.documentViews`, `studio.arrayItemPreviews`.
- **`provides`**: an object listing what users will see: `routes`, `mcpTools`, `schemaTypes`, `validators`, `skills`, `studio`, … It is free form. The catalog merges it with what the code really provides. The code wins, and the manifest adds names where the code only says that it has MCP tools or routes.
- **`permissions`**: the permissions the plugin's routes and tools ask for. A list, or `{ "<purpose>": "<permission>" }`. Values: `content:read`, `content:write`, `content:publish`, `assets:write`, `schema:write`, `admin`, …
- **`calls`**: the plugins whose routes this plugin calls with [`ctx.plugins.call`](plugin-api/context.md#ctxpluginscall), for example `["seo"]`. Other calls are refused (`403 plugin_call_not_declared`). Names only, not its own name. The definition's `calls` wins when both are set and they differ (warning).
- **`options`**: the options schema (Separe fields, as in the definition). The definition wins when both are set and they differ (warning).
- **`settings`**: the plugin's settings screens ([Plugin API: settings screens](plugin-api/options-and-hooks.md#settings-screens)).

  ```text
  [{ id, title, description?, scope: "instance" | "project", icon?, order?, tool?,
     fields | sections | component }]
  ```

  - Project pages appear in each project's Settings › Modules & plugins. Instance pages (only `instanceOnlyOptions`) appear in Server admin › Modules & plugins, while the plugin is on.
  - `tool` names the plugin's Studio tool that edits a project page ([settings edited in a tool](plugin-api/options-and-hooks.md#settings-edited-in-a-tool)).
  - A page may add `preview` ([a live preview](plugin-api/options-and-hooks.md#settings-previews)) and `empty` ([what it says while nothing is set](plugin-api/options-and-hooks.md#empty-states)).
  - Options may carry [presentation hints](plugin-api/options-and-hooks.md#field-hints) in their `options`. Wrong hints are warnings.
  - The definition's `settings` wins when both are set (warning).
- **`about`**: what the settings screens say first, `{ summary?, results?, instance?, project?, guide? }`: what the plugin does, where its results show up, what is set per project and (only with `instanceOnlyOptions`) in Server admin, and its page in Help. See [Plugin API: orientation](plugin-api/options-and-hooks.md#orientation). Wrong types refuse the manifest.

Network keys (optional):

- **`network.outbound`**: whether the plugin calls other servers.
- **`network.hosts`**: hosts `ctx.fetch` may call: `api.example.com`, `*.example.com` (any subdomain), or `*` (any public host, with a warning).
- **`network.optionHosts`**: option names whose URL value adds its host (an admin-set base URL). Each must be an option in `options`.
- **`network.siteHosts`**: `true` lets `ctx.fetch` also call the hosts of the project's own site URLs (Settings › Websites), and only those of the project it runs in. It is for checks of the project's website, such as the llms.txt site check of the SEO plugin.
- **`network.anyHostWith`**: the name of a boolean option, off by default. While it is on in a project, `ctx.fetch` calls any public host there; otherwise only the hosts above. It is for a feature an admin turns on, such as the link check of the SEO plugin.
- **`network.note`**: free text for the admin.
- **`network.purposes`**: see [Listing fields](#listing-fields).

Server admin and agent keys (optional, see [Listing fields](#listing-fields)): `tools`, `instanceOnlyOptions`, `llm`, `test`.

### Listing fields

Optional fields that Server admin › Modules & plugins shows on the plugin's page.

- **`network.purposes`**: what each host (or `optionHosts` option, or `siteHosts`) is for: `{ "<host, option or siteHosts>": "<up to 200 characters>" }`. Server admin › Modules & plugins shows it next to the host. A key that is not in `hosts` or `optionHosts` (or `siteHosts` when it is on) gets a warning.
- **`tools`**: human titles of the MCP tools: `{ "<tool name>": { "title": "…", "description"?: "…" } }`. The catalog lists these instead of raw names. A tool without one gets a title from its name. A tool that `provides.mcpTools` does not list gets a warning.
- **`instanceOnlyOptions`**: option names only an instance admin sets, in Server admin › Modules & plugins or the config entry: API keys, providers, server limits. Projects cannot set them (`422 plugin_option_instance_only`), and project views never return them. Every other option is set per project; the instance settings pages never hold it, and the config entry gives every project its default. Each must be an option in `options`.
- **`llm`**: `"required"` (the plugin does nothing without the server's LLM) or `"optional"` (some features use it). Server admin › Modules & plugins links to [Server admin › AI](../guides/ai.md) while the server has none. A `"required"` plugin is off wherever the [AI module](../self-hosting/modules.md#ai-ai-on-by-default) is off (the project's plugin view says `offByModule: "ai"`); an `"optional"` one stays on and reads `ctx.llm.available: false`.
- **`test`**: a read-only check Server admin › Modules & plugins offers as **Test**: `{ "route": "GET /plugins/<name>/:pid/<path>", "title"?, "description"? }`. The route must be a `GET` route of this plugin with `:pid`. `POST /v1/instance/plugins/:name/test` calls it in a project where the plugin is on.

From AI Assets (shortened):

```json
{
  "author": { "name": "Jan Horecny", "url": "https://github.com/separecms/separe" },
  "firstParty": true,
  "network": {
    "outbound": true,
    "hosts": ["api.openai.com", "api.stability.ai", "…"],
    "optionHosts": ["openaiBaseUrl"],
    "purposes": {
      "api.openai.com": "OpenAI: image generation",
      "api.stability.ai": "Stability AI: image generation and edits",
      "openaiBaseUrl": "An OpenAI-compatible gateway, when an admin sets one"
    }
  },
  "tools": {
    "ai_assets_generate_image": {
      "title": "Generate images",
      "description": "Create images from a prompt and save them to the media library."
    },
    "ai_assets_edit_image": {
      "title": "Edit an image",
      "description": "Make a variation, remove the background or extend the canvas of an existing image."
    }
  },
  "instanceOnlyOptions": ["maxDownloadMb"],
  "test": {
    "route": "GET /plugins/ai-assets/:pid/status",
    "title": "Check the provider",
    "description": "Shows whether the image provider has an API key and which model a project uses."
  }
}
```

### What the server checks

1. **Before importing the plugin's code**, the server checks the `compatibility` block: the Separe version, the plugin API and Node. A mismatch refuses the plugin with the load error `plugin_incompatible`, for example "needs Separe >=0.19.0; this server is 0.18.0". The code never runs.
2. **At load**, it checks everything else against the plugin definition. Errors refuse the plugin with `plugin_manifest_invalid`. Examples:
   - a name or version that differs from the definition;
   - an unknown permission;
   - a host that is not a host name;
   - an `optionHosts` or `instanceOnlyOptions` entry that names no option;
   - an `llm` other than `required` or `optional`;
   - a `test.route` that is not a `GET /plugins/<this plugin>/:pid/…` route;
   - a `settings` page that names an unknown option, puts an `instanceOnlyOptions` option on a project page or another option on an instance page, puts an image option on an instance page, or declares a `component`, `preview` or `tool` on an instance page.
3. **Warnings** do not refuse the plugin. They are listed with it in Server admin › Modules & plugins, Settings › Modules & plugins and the catalog. Examples:
   - an extension point the code uses but the manifest does not list;
   - unknown keys, or an unknown category;
   - `network.hosts: ["*"]`;
   - an `author.url` that is not `https://`;
   - a `network.purposes` or `tools` key the manifest does not declare elsewhere.

`ctx.fetch` enforces `network.hosts` at runtime. A plugin without a manifest loads, but cannot call out with `ctx.fetch`.

### Icons

Give every plugin its own icon, so it is easy to find among the others in Server admin › Modules & plugins.

1. Draw an SVG like a lucide icon, so it sits well next to the Studio's own icons:
   - `viewBox="0 0 24 24"`;
   - strokes only: `fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"`;
   - small filled details at most;
   - check it at 16 and 20 px.
2. Export plain SVG, or run it through SVGO.
3. Save it in the plugin's folder and point the manifest at it. The path resolves against the manifest's folder (or the module's):

   ```json
   "icon": "./icon.svg"
   ```

   A plugin without a manifest sets it on its definition instead. The definition's `icon` wins over the manifest's. A relative string resolves against the module's folder when the server imports it by path.

   ```js
   icon: new URL('./icon.svg', import.meta.url)
   ```

Instead of an SVG, `icon` can be a [lucide](https://lucide.dev/icons) icon name:

```json
"icon": "Clock"
```

The Studio paints the icon as a **monochrome mask** filled with the current text colour. Colours in the file are ignored and only its shape (alpha) counts. So it follows the light and dark theme, the muted look of plugins that are off and hover styles exactly like a lucide icon. The SVG is never inserted into the page as markup.

#### Icon checks

The server checks the icon when the plugin loads. For a bundled plugin that is not installed, it checks when the catalog lists it.

- **Location**: a file inside the plugin's folder. `..`, absolute paths, URLs and symbolic links that point outside the folder are refused.
- **Size**: at most 8 KB. A hand-drawn icon is well under 1 KB.
- **Content**: run through the same [SVG sanitizer as uploads](../guides/images-and-media/library.md#svg-safety). The icon is refused when the sanitizer has to remove anything: scripts, event handlers (`onload`), external references (`href` to another file or site, `url(…)` other than `#id`), `foreignObject`, links, editor metadata or other elements outside the SVG allow-list. Malformed XML is refused too.
- **`viewBox`**: required, so the icon scales to any size.

A refused icon does not refuse the plugin. The plugin shows the default icon, and the reason is a warning on the plugin, in Server admin › Modules & plugins › the plugin › Health and in `warnings` in the catalog. For example:

```text
icon ./icon.svg was not used: unsafe or unsupported content (<script>, onload=)
```

Export plain SVG (or run it through SVGO) and try again.

#### Icons in the catalog

The catalog and the project plugin list return the declared value as `icon`, and the sanitized file as `iconUrl`, a `data:image/svg+xml;base64,…` URL.

Inlining keeps it simple and safe. There is no file route that could expose anything else of the plugin's folder, there is nothing to authorize, and icons are tiny. MCP `list_plugin_catalog` leaves `iconUrl` out, because an agent has no use for the picture.

## The catalog

Any signed-in principal can read the catalog. The MCP tool is `list_plugin_catalog`.

```http
GET /v1/plugins/catalog
```

The answer:

```json
{
  "apiVersion": 2,
  "version": 1,
  "restartNeeded": [],
  "plugins": [
    {
      "name": "seo", "title": "SEO", "description": "Meta fields, …", "version": "1.0.0",
      "icon": "./icon.svg", "iconUrl": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0i…", "category": "seo",
      "author": { "name": "Jan Horecny", "url": "https://github.com/separecms/separe" },
      "license": "AGPL-3.0-only", "keywords": ["seo", "…"],
      "homepage": null, "docs": null,
      "source": "builtin:seo", "origin": "builtin", "sourceLabel": "Built in",
      "firstParty": true, "builtin": true, "status": "loaded", "apiVersion": 2,
      "install": {
        "installed": true, "installable": false, "uninstallable": false,
        "reason": "Built in: it ships with the server; turn it off here instead",
        "restartNeeded": null
      },
      "compatibility": { "separe": ">=0.18.0 <1.0.0", "pluginApi": 2, "node": ">=24" },
      "manifest": true,
      "permissions": [],
      "network": { "outbound": false, "hosts": [], "optionHosts": [], "purposes": {} },
      "extensionPoints": ["options", "schemaTypes", "…"],
      "provides": {
        "schemaTypes": ["seo", "seoJsonLd"],
        "mcpTools": ["seo_audit", "…"],
        "routes": ["GET /plugins/seo/:pid/meta", "…"],
        "skills": ["seo"],
        "…": "…"
      },
      "tools": [{ "name": "seo_audit", "title": "Audit", "description": null }, "…"],
      "skills": ["seo"], "llm": null, "test": null, "instanceOnlyOptions": [], "readme": true,
      "instance": { "enabled": true, "source": "default" },
      "projects": [{
        "id": "a1b2c3d4", "name": "Blog", "dataset": "production",
        "enabled": true, "source": "default",
        "organization": { "id": "o1", "name": "Acme" }
      }],
      "enabledProjects": 1,
      "warnings": [],
      "health": { "calls": 1204, "failures": 0 }
    }
  ],
  "loadErrors": []
}
```

Every field comes from the manifest when the plugin has one. Plugins without a manifest are listed from their definition (`manifest: false`), with the definition's `icon` and no author or permissions.

### Catalog fields

- **`icon`, `iconUrl`**: the declared [icon](#icons), a lucide name or `./icon.svg`. For a custom SVG that passed the checks, `iconUrl` is the sanitized file as a `data:image/svg+xml;base64,…` URL. Otherwise it is `null`.
- **`status`**:
  - `loaded`: running.
  - `available`: a bundled first-party plugin that is not installed.
  - `error`: failed to load, with `error: { code, message, hint }`.
- **`source`**: where the code comes from, never an absolute path. One of `builtin:<name>`, `bundled:<name>` (ships in `plugins/`), a package name, `./path` relative to the config file, or `inline:<name>`.
- **`origin`, `sourceLabel`**:
  - `builtin`: "Built in".
  - `config`: "From separe.config". A bundled plugin the config loads shows "Bundled with Separe · from separe.config".
  - `admin`: "Installed in Server admin".
  - `bundled`: "Bundled with Separe". It ships with the server but is not installed.
- **`kinds`**: what the plugin is for, worked out from what it adds. `extension`: it extends the system (hooks, routes, tools, fields, Studio panels). `widgets`: it adds [dashboard widgets](plugin-api/context.md#dashboard-widgets), or its category is `widgets`. A plugin may have both. Server admin › Modules & plugins marks the plugins that add widgets with a **Dashboard widgets** badge, and searching for "widgets" finds them.
- **`firstParty`**: ships with Separe (manifest `firstParty`, or a built-in). The Studio shows a **First-party** badge instead of an author link.
- **`install`**: `{ installed, installable, uninstallable, reason, restartNeeded }`, what Server admin › Modules & plugins can do.
  - `installable` is set for bundled plugins that are not installed.
  - `uninstallable` is set for plugins installed there.
  - `reason` says why not: config, built in, not compatible.
  - `restartNeeded` is set when an uninstall was not clean ([Uninstall](../extending/plugins.md#uninstall)).
- **`network.purposes`, `tools`, `llm`, `test`, `instanceOnlyOptions`**: from the manifest's [listing fields](#listing-fields). `tools` is `[{ name, title, description }]`, in the order of `provides.mcpTools`. `test` is `{ title, description }`; the route stays on the server.
- **`settings`**: its settings screens, `[{ id, title, description, scope, icon, component, generated }]`. `component` says the page is drawn by the plugin's Studio module; `generated` marks the **Settings** page of a plugin that declares none.
- **`readme`**: whether the plugin ships a README (`GET /v1/plugins/:name/readme`).
- **`changelog`**: whether the plugin ships a `CHANGELOG.md` (`GET /v1/plugins/:name/changelog`, [Version and changelog](#version-and-changelog)). `version` is the manifest's version.
- **`instance`**: the instance switch.
  - `enabled`.
  - `source`: `default` (on, nobody changed it) or `instance` (Server admin › Modules & plugins).
- **`projects`, `enabledProjects`, `loadErrors`**: instance admins only. Where the plugin is on, with the level that decided: `default`, `instance`, `organization`, `project` or `module` (off because the AI module is off). Each project also has its default `dataset` and `organization: { id, name }`.
- **`restartNeeded`** (top level): `[{ name, reason }]`, the plugins uninstalled without a clean cleanup. A restart finishes the job.
- **`health`**: calls and failures since the server started.

## Enablement

A plugin is on only when every level allows it.

| Level | Effect |
|---|---|
| Installed | The code is loaded. |
| Instance | Off: no routes, tools, hooks, schema types, skills or Studio module anywhere. |
| Organization | Off for every project of the organization. |
| Project | On or off, and the options. |

Where each level is set:

- **Installed**: `separe.config.*`, built in, or Server admin › Modules & plugins › Install (bundled first-party plugins).
- **Instance**: Server admin › Modules & plugins, `PATCH /v1/instance/plugins`, MCP `update_settings` (`scope: "instance"`, section `plugins`).
- **Organization**: Organization settings › Modules & plugins, `PATCH /v1/organizations/:oid/plugins` (`organization.settings.plugins: { "<name>": false }`).
- **Project**: Settings › Modules & plugins, `PUT /v1/projects/:pid/plugins/:name/settings/:page`.

A lower level only turns a plugin off. It cannot turn on a plugin a higher level has off.

In code, `pluginEnabled(app, name, { organizationId, projectId })` (`src/plugins/enablement.ts`) answers for any level.

## First-party plugins

The plugins in the repository's `plugins/` folder carry complete manifests and serve as examples. Each has its own version (`manifest.json`) and `CHANGELOG.md`, released with Separe ([Version and changelog](#version-and-changelog)).

- **Built in**: `seo` and `menus` (off in every project until turned on) ([Plugins](../extending/plugins.md#built-in-plugins)).
- **Optional**: [installed in Server admin › Modules & plugins](../extending/plugins.md#install-a-bundled-plugin-from-server-admin) or listed in the server config.

The optional ones:

- **[`ai-assets`](../extending/ai-assets.md)**. Category `ai`.
  - Network: the image providers' hosts, plus an admin-set base URL (`optionHosts`).
  - Adds image generation and edits: routes, MCP tools, an asset source, a media action and an asset panel in the Studio, a skill, secret options.
- **[`seo-insights`](../guides/seo-insights.md)**. Category `seo`.
  - Network: `oauth2.googleapis.com` and `www.googleapis.com` (Google Search Console), with `purposes`. `llm: "optional"` (title suggestions).
  - Adds Search Console data, opportunities and link suggestions: routes, MCP tools (`mcpToolset: "seo-insights"`), the step `plugin:seo-insights/sync`, a document panel, a tool page, a skill, a secret option and a `test` route.

AI Assets is `defaultEnabled: false` and stays idle until configured. SEO insights does nothing until a project adds a Google service account key, apart from its link suggestions.

Their manifests show how a plugin declares what it calls. AI Assets lists every provider host; model calls through `ctx.llm` need no host, because that traffic goes through the core.

## For a marketplace

A marketplace lists plugins from their manifests and installs packages next to the server config. It never runs plugin code to describe it. What it can rely on:

- `name`, `version`, `title`, `description`, `icon`, `category`, `author`, `keywords` for the listing;
- `compatibility` to show which Separe versions a version works with;
- `permissions` and `network` (with `purposes`) to show the admin, before installing, what the plugin may do and which servers it talks to;
- `tools`, `llm` and `test` for the plugin's page;
- `provides` and `extensionPoints` for "what you get";
- `package.json` `separe.manifest` to find the manifest in a package without a registry-specific file.

Each Separe release lists its first-party plugins in this shape, with their changelogs, in `docs/releases/plugins.json` ([Module and plugin indexes](module-and-plugin-indexes.md)).
