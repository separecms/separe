---
updated: 2026-12-19
---

# Plugins

Install and enable plugins, set them up, and write your own. The tutorial builds a small plugin file by file. Every extension point is in the [plugin API reference](../reference/plugin-api.md), and the manifest in [Plugin catalog format](../reference/plugin-catalog.md).

Plugins extend a Separe server with code. A plugin can:

- change or reject writes, and react to publishes;
- add HTTP routes, and MCP tools for agents;
- provide validators, schema types and agent skills;
- call the server's LLM, and upload into the media library;
- add inputs, document actions, side panels, tool pages and dashboard widgets to the Studio.

A plugin is switched at three levels:

- **The server** has it installed. It is built in, listed in `separe.config.*`, or installed from **Server admin › Modules & plugins** (the first-party plugins that ship with Separe).
- **The instance** has it on or off, in **Server admin › Modules & plugins**. An organization can turn it off for its projects.
- **Each project** has it on or off, in **Settings › Modules & plugins**.

Its settings appear where it is on ([Settings screens](#settings-screens)).

Each plugin describes itself in a `manifest.json`. The server checks it before it runs any of the plugin's code, and the plugin catalog shows it.

This guide describes **plugin API 2**, the only version of the plugin contract.

**On this page**

- [Write a plugin](#write-a-plugin)
- [Prerequisites](#prerequisites)
- [Install and enable a plugin](#install-and-enable-a-plugin)
- [Built-in plugins](#built-in-plugins)
- [Install a bundled plugin from Server admin](#install-a-bundled-plugin-from-server-admin)
- [A plugin's page](#a-plugins-page)
- [Settings screens](#settings-screens)
- [Instance options and secrets](#instance-options-and-secrets)
- [Failure isolation and health](#failure-isolation-and-health)
- [Reference: HTTP API](#reference-http-api)
- [See also](#see-also)

## Write a plugin

This page installs, enables and configures plugins. Writing one has its own page:

- [Plugins: write a plugin](plugins/write-a-plugin.md): the example plugins, a tutorial that builds a plugin file by file with plugin API 2 (manifest, shared logic, server and Studio parts, an agent skill, tests, packaging), blocks and sections, extending the media library and the editor, calling another plugin, importing `separe/schema` and publishing.

## Prerequisites

- Node.js 24 or later.
- A Separe server you can restart, because plugins from `separe.config.*` load at start-up. The bundled first-party plugins install from Server admin › Modules & plugins without a restart ([below](#install-a-bundled-plugin-from-server-admin)).
- For writing plugins, plain ES modules are enough. TypeScript users get the typings from `separe/schema` (server) and `separe/studio` (Studio), both in the `separe` package:

  ```bash
  npm install --save-dev separe
  ```

## Install and enable a plugin

A plugin that ships with Separe (`ai-assets`, `seo-insights`) needs no config entry. An instance admin installs it in Server admin › Modules & plugins ([Install a bundled plugin from Server admin](#install-a-bundled-plugin-from-server-admin)), and you continue with step 3. Every other plugin is listed in the server config.

### 1. List it in the server config

Add the plugin to `plugins`, then restart the server.

The server reads its config from the first of these that exists:

1. the file named by `SEPARE_CONFIG`,
2. `separe.config.{ts,mts,mjs,js,json}` in the working directory.

```js
// separe.config.mjs (server)
export default {
  plugins: [
    './plugins/reading-time/index.js',                       // a module path, relative to this file
    'separe-plugin-seo-insights',                            // a package installed next to this file
    { use: './plugins/color-palette/index.js', options: { allowCustom: true }, enabled: false },
  ],
}
```

The entry forms:

- **A plugin object**: the result of `definePlugin(...)`, or a plain object with the same keys.
- **`'./path.js'` or `'package'`**: a module whose default export is a plugin, or a function returning one. The function is called with the entry's `options`.
- **`{ use, options, enabled, includePrivate }`**:
  - `options` are instance-level defaults.
  - `enabled` is the default for projects that have not chosen. Its default is the manifest's `defaultEnabled`, else `true`.
  - `includePrivate` grants (`true`) or denies (`false`) private documents to the plugin's hooks ([Private documents in hooks](../reference/plugin-api/options-and-hooks.md#private-documents-in-hooks)).

The config does not need `defineConfig`. A plain object works, and so does `separe.config.json`. If you want the helpers outside the Separe repository, see [Importing `separe/schema`](plugins/write-a-plugin.md#importing-separeschema).

After the restart, the server prints the loaded plugins with their versions:

```text
  Plugins: reading-time@…, seo@…, geo@…, og@…
```

An entry that fails to load is logged and skipped, and the server still starts. That covers:

- a missing module;
- an invalid definition or manifest;
- a plugin made for another Separe version (`plugin_incompatible`, refused before its code runs);
- a duplicate name.

Instance admins see these load errors in **Server admin › Modules & plugins** and at `GET /v1/plugins/catalog`. Project admins see them in Settings › Modules & plugins.

### 2. Turn it on for the instance

Each plugin has an instance switch in **Server admin › Modules & plugins**. It works like the [optional modules](../self-hosting/modules.md). While a plugin is off for the instance, it has no routes, MCP tools, hooks, schema types or Studio module in any project.

- Every installed plugin is on by default. Listing it in the config, or installing it in Server admin, is the operator's choice.
- MCP: `list_plugin_catalog` in the `instance` toolset, and `update_settings` with `scope: "instance"`, section `plugins`.
- API, for instance admins:

  ```http
  GET /v1/instance/plugins
  PATCH /v1/instance/plugins
  { "plugins": { "ai-assets": false } }
  ```

- Organizations can turn a plugin off for all their projects. An organization administrator uses **Organization settings › Modules & plugins**, or the API:

  ```http
  PATCH /v1/organizations/:oid/plugins
  { "plugins": { "ai-assets": false } }
  ```

The **Plugins** tab of **Server admin › Modules & plugins** (`/admin/instance/modules?tab=plugins`) lists every plugin as a row, grouped by the `category` of its manifest. A plugin without one is under **Other**. Search, the status filter (**On**, **Off**, **Not installed**) and the category filter narrow the list ([The Modules & plugins screen](../self-hosting/modules.md#the-modules--plugins-screen)). A row has:

- the icon, title, version and the manifest's description on one line;
- badges: **Not installed**, **Needs AI** (`"llm": "required"`), **Dashboard widgets**, and recent failures;
- **Configure** when it has server-wide settings, and the switch (or **Install** for a bundled plugin that is not installed);
- **Details**: the full description, the author or the First-party badge, where it comes from (Built in, From separe.config, Installed in Server admin, Bundled with Separe), its category and licence, and how many projects use it.

Turning a plugin off asks first, at every level. The confirmation says that its screens, fields, tools and routes go away there, and that its settings and data are kept.

A plugin's name opens [its page](#a-plugins-page).

### 3. Enable and configure it per project

1. Open **Settings › Modules & plugins** in the Studio and switch the plugin on.
2. **Configure** on its row opens its settings: `/admin/p/<project>/<dataset>/settings/plugin-settings/<name>`.
3. Change what this project needs and choose **Save**. Values you leave as they are come from the server.

The plugin's name on that page opens what the plugin is: its overview, what it adds, permissions and network access. A plugin that is off for the instance shows **Off on this server**, and its switch is disabled.

The same through the API, with the `admin` permission.

Switch the plugin on:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/plugins" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{ "plugins": { "seo-insights": true } }'
```

Set its options, one settings page at a time:

```bash
curl -X PUT "$SEPARE/v1/projects/$PROJECT/plugins/seo-insights/settings/connection" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{ "values": { "property": "sc-domain:example.com" } }'
```

The switch (`PATCH …/plugins`, MCP `update_settings` with section `plugins`):

- The body is the same as on the instance and organization routes. `null` takes the default again.
- Turning off a plugin whose types the project's schema uses answers `409 plugin_types_in_use`. Resend with `"force": true` to turn it off anyway.

The options (`PUT …/plugins/:name/settings/:page`, MCP `update_plugin_settings`):

- The settings pages are the one write path for plugin options. `PATCH /v1/projects/:pid` refuses `settings.plugins` with `400 bad_request` and a hint to the pages.
- Only the keys in `values` change. `null` puts a key back to the server default.
- Values are validated against the plugin's options schema (`422 invalid_options` with paths). The plugin's own rules run on every write ([Option rules](../reference/plugin-api/options-and-hooks.md#option-rules)).
- The answer is the page with the values in effect. Secrets are never returned: `secrets.<name>.set` says whether one is set.
- Options the manifest lists in `instanceOnlyOptions` belong to the server. Sending a different value answers `422 plugin_option_instance_only`. Sending the current value back, as forms do, is fine.
- `GET /v1/projects/:pid/plugins/:name` lists the keys the project sets itself in `overrides`.

Which value wins when the server and the project both set one: [Where a value comes from](#where-a-value-comes-from).

#### Images and per-site values

- An `image` option, such as the SEO plugin's default share image, is picked from the media library and stored as an asset reference. Plugin code gets its URL.
- In a project with [several sites](../guides/multisite.md), options a plugin marks `perSite` also take a value per site. Examples are SEO's title template and site name, and GEO's crawler policy and llms.txt summary.
  - The settings page shows a **Per website** card, where each entry picks a site. An empty field there uses the project-wide value.
  - Through the API, that is the `sites` option. An unknown site id answers `422 invalid_options` with the path.

    ```json
    { "values": { "sites": [{ "site": "blog", "titleTemplate": "%s | Separe Journal" }] } }
    ```

Details: [Plugin API: per-site options](../reference/plugin-api/options-and-hooks.md#per-site-options).

### 4. Check a site against the server

Compare the plugins in a site's `separe.config.ts` with what the server has installed and enabled. `separe deploy` does it as one of its parts; `--only plugins` runs that part alone:

```bash
npx separe deploy --only plugins --dry-run
```

```text
Deploy to https://cms.example.com (project a1b2c3d4): plugins (dry run)

Plugins
NAME          VERSION  ENABLED  IN CONFIG
reading-time  1.0.0    yes      yes
! seo-insights is declared in /site/separe.config.ts but not installed on https://cms.example.com (project a1b2c3d4)
```

The deploy only compares: it never installs a plugin. With `--dry-run --exit-code`, it exits `1` when a plugin differs (or another part would change), which makes it a CI gate. See [Content modeling: targets and flags](../guides/content-modeling/deploying.md#targets-and-flags).

## Built-in plugins

Some first-party plugins ship with Separe and load **without a config entry**. SEO and GEO are enabled by default in every project, the way Sanity ships Structure and Vision inside the `sanity` package. They use only the public plugin API, so they are also the reference for writing one. Each first-party plugin has a page on [separe.dev/plugins](https://separe.dev/plugins/) with screenshots and its changelog.

- **`seo`** ([SEO](../guides/seo.md)): meta fields, Yoast-style content analysis, search and social previews, SEO › Sitemap settings, robots.txt, JSON-LD presets, SEO audits for agents, and a Next.js helper. [On separe.dev](https://separe.dev/plugins/seo/).
- **`geo`** ([AI visibility (GEO)](../guides/geo.md)): the website's `llms.txt` and Markdown pages, AI crawler robots rules (training vs search), FAQ, how-to and author JSON-LD, citation-readiness checks, and AI crawler hits. [On separe.dev](https://separe.dev/plugins/geo/).
- **`og`** ([Share images](../guides/share-images.md)): generated share images (`og:image` cards) from templates, configured in code with the schema and in the Studio. **Off** in every project until a project admin turns it on (manifest `defaultEnabled: false`). [On separe.dev](https://separe.dev/plugins/og/).
- **`menus`** ([Menus](../guides/menus.md)): navigation menus as documents with nested items, named locations per site, a tree editor, notices for items whose page is gone, and a Next.js helper. **Off** in every project until a project admin turns it on. [On separe.dev](https://separe.dev/plugins/menus/).

How to control them:

- **Per project:** switch and configure a built-in in **Settings › Modules & plugins**, or over the API, like any plugin ([step 3](#3-enable-and-configure-it-per-project)).
- **Per instance:** the switch in **Server admin › Modules & plugins** turns a built-in off for the whole server. Built-ins always load.
- **Instance options, or off by default for projects:** list the built-in in the server config with the `builtin:` prefix:

  ```js
  { use: 'builtin:geo', options: { training: 'disallow' }, enabled: false }
  ```

- A config entry for another plugin with the same name replaces the built-in.
- The catalog shows their source as `builtin:<name>`.

The registry is `src/plugins/builtin.ts` (`BUILTIN_PLUGINS`). The code lives in `plugins/<name>/`, each with a `manifest.json`, a `package.json`, a `README.md` and an agent skill in `skills/`.

### Optional first-party plugins

These ship in `plugins/` but are not built in. An instance admin [installs them from Server admin › Modules & plugins](#install-a-bundled-plugin-from-server-admin), or the server config lists them.

- **`ai-assets`** ([AI Assets](ai-assets.md)): generate images into the media library, alt text in every locale, focal points, MCP tools, daily limits and costs. [On separe.dev](https://separe.dev/plugins/ai-assets/).
- **`seo-insights`** ([SEO insights](../guides/seo-insights.md)): Google Search Console data per page and site, opportunities with next steps, internal link suggestions, a Search insights page and MCP tools. [On separe.dev](https://separe.dev/plugins/seo-insights/).

They are also references for writing a plugin:

- AI Assets is the most complete reference for plugin API 2: `ctx.assets`, `ctx.llm` (vision), `ctx.fetch` pinned to the provider hosts, `ctx.audit`, `PluginError` codes, secret options, sensitive tool arguments and a Studio tool page.
- SEO insights shows a plugin step (`plugin:seo-insights/sync`), a document panel, a tool page and a `test` route.

Saved AI actions are part of the AI module, not a plugin ([Saved AI actions](../guides/ai-instructions.md#saved-ai-actions)).

## Install a bundled plugin from Server admin

The optional first-party plugins that ship in `plugins/` install from **Server admin › Modules & plugins**, without a config entry and without a restart. Today these are `ai-assets` and `seo-insights`: manifest `firstParty: true`, not built in. The catalog lists them with `origin: "bundled"` and `install.installable: true`.

1. Open the Plugins tab of **Server admin › Modules & plugins**, choose **Install** on the plugin's row (or open its page). The dialog shows what the plugin uses: its permissions, the hosts it calls, and whether it needs the server's LLM.
2. The plugin loads at once. Its routes, MCP tools, hooks, validators, schema types, field types, automation steps, skills and Studio module work in every project where it is on.
3. Turn it on for the server if it is off. If it has server-wide keys, **Configure** on its row opens them: set the [instance options](#instance-options-and-secrets) there, for example an image provider and its key.
4. Turn it on in a project, in **Settings › Modules & plugins** or with the API ([HTTP API: Plugins and taxonomies](../reference/http-api/schema-and-structure.md#plugins-and-taxonomies)). AI Assets and SEO insights are off in projects by default (`defaultEnabled: false`). SEO insights also needs a Google key for its Search Console data.

The same over the API, for instance admins. A dry run shows what the plugin would use, without installing it:

```bash
curl -X POST "$SEPARE/v1/instance/plugins/ai-assets/install" \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{ "dryRun": true }'
```

```json
{
  "installed": false, "changed": false, "dryRun": true,
  "plugin": { … },
  "preview": {
    "permissions": [ … ], "network": { … }, "llm": "optional", "provides": { … },
    "tools": [{ "name": "ai_assets_generate_image", "title": "Generate images", … }]
  }
}
```

Then install it. The answer is `201`:

```bash
curl -X POST "$SEPARE/v1/instance/plugins/ai-assets/install" \
  -H "Authorization: Bearer $TOKEN"
```

```json
{
  "installed": true, "changed": true,
  "plugin": { …, "origin": "admin", "sourceLabel": "Installed in Server admin" }
}
```

- Installing a plugin that is already installed answers `200` with `changed: false`.
- The choice is stored in the admin database, in the `meta` row `instance.plugin-settings`.
- At start, the server loads the plugins of `separe.config.*` first, then the built-ins, then the plugins installed in Server admin.
- Agents call the same route with `call_api` ([For agents](#plugins-in-server-admin-for-agents)).

### What can be installed here

- **Bundled, not installed.** Server admin › Modules & plugins shows "Bundled with Separe" and **Install**.
- **Installed here.** It shows "Installed in Server admin" and **Uninstall**.
- **Loaded by `separe.config.*`.** It shows "From separe.config", or "Bundled with Separe · from separe.config" for a bundled plugin. Installing or uninstalling answers `409 plugin_installed_by_config`, because the config file wins. Remove the entry there and restart.
- **Built in.** It shows "Built in". Installing or uninstalling answers `409 plugin_builtin`. Turn it off with the instance switch.
- **Anything else** (a path, an npm package). It is not offered. Installing answers `404 plugin_not_bundled`. Add it to `separe.config.*` and restart.

A plugin made for another Separe version answers `409 plugin_incompatible`. A plugin that fails to load answers `422` with its load error (`plugin_load_failed`, `plugin_manifest_invalid`), and nothing is installed.

### Uninstall

**Uninstall** removes a plugin installed here, at once and in every project. It takes `dryRun` and `force`.

```http
POST /v1/instance/plugins/:name/uninstall
```

It removes the plugin's routes, MCP tools, hooks, validators, schema types, field types, automation steps, skills, cached entries and Studio module. Hooks that are running finish first. Then the cleanup function that the plugin's `setup()` returned runs.

- **Settings are kept.** The plugin's instance options, secrets and project settings stay, so installing it again restores them.
- **Types in use.** While a project schema uses a type the plugin provides, uninstall answers `409 plugin_types_in_use` with `details.projects`. Remove those fields first, or resend with `force: true`. The fields then fail validation.
- **Restart recommended.** The answer is `{ uninstalled, changed, clean, restartRecommended, reasons, typesInUse }`.
  - When `setup()` returned no cleanup function, or the cleanup threw, the plugin is still unloaded. But timers or connections it opened stay until the server restarts.
  - Then the answer has `clean: false` and `restartRecommended: true`, and the catalog lists the plugin under `restartNeeded`.
  - A dry run says in advance whether the unload will be clean.
- A plugin that is not installed answers `409 plugin_not_installed`. A plugin installed here that failed to load can always be uninstalled. That only forgets it.

### Limits

- Only the bundled first-party plugins install from Server admin. Other plugins stay in `separe.config.*`.
- Other server processes on the same database load an install, and drop an uninstall, at their next start.
- `setup({ instanceOptions })` runs when the plugin loads, with the server level of that moment: the instance-only options and the config entry. Plugin code reads later changes through `ctx.options` at once.
- Instance admins only. Organization administrators, project admins, and API, project and organization tokens are refused (`401` or `403`). Agents need an instance admin's personal agent token.

## A plugin's page

Server admin › Modules & plugins › *plugin* (`/admin/instance/plugins/<name>`) is the plugin's page. The header has the icon, title, version, category, author (or the First-party badge), licence, compatibility and status. It has **Install** or **Uninstall** and the instance on/off switch. Plugins from `separe.config` and built-ins say why they cannot be uninstalled here. The sections:

- **Overview**: the plugin's README.
- **What it adds**: Studio panels and menus, field types, MCP tools with their titles, automation steps and skills. Routes, raw names and the permission ids are under a collapsed **For developers**.
- **Permissions**: one plain line per permission (hover it for its id).
- **Network access**: the hosts it may call and what each is for. It also lists hosts that come from options, such as a base URL an admin sets.
- **Settings**: where the plugin's settings are. Its server-wide pages link to its settings screen while the plugin is on; the project pages are listed by name. It also names the keys the server's `separe.config` sets. The header has a **Settings** button too.
- **Where it's on**: organizations and projects, with links to their Settings › Modules & plugins.
- **Changelog**: the plugin's `CHANGELOG.md`, newest first. Each version is a collapsible row; the newest is open, and the installed version is marked. Versions beyond the first five are behind **Show all**.
- **About** (on the side): what it needs, when it was installed, its links, and its health while nothing is wrong.
- **Health**: load errors, warnings and recent errors, as a card of its own when there are some.
- **Install**: shows what the plugin uses (permissions, hosts, the server LLM) before it installs. The plugin works at once, without a restart.
- **Uninstall**: warns when project schemas use the plugin's types, and says when a restart is recommended.

A plugin that needs the server's LLM links to [Server admin › AI](../guides/ai/projects.md#in-the-studio) while none is configured.

A project has the same page at `settings/plugins/<name>`: what the plugin does and adds, its permissions and network use, the on/off switch, links to its tools and a **Settings** card. Developer details (routes, hooks, manifest) are only in Server admin.

## Settings screens

A plugin's settings have their own screens, apart from its detail page. The detail page (Server admin › Modules & plugins › *plugin*, or Settings › Modules & plugins › *plugin* in a project) says what the plugin is. The settings screens are where you set it up, and they exist only while the plugin is on.

Every setting has one place. Most settings belong to a project. Only API keys, providers and server limits belong to the server.

To set up a plugin in a project:

1. Turn the plugin on in **Settings › Modules & plugins**.
2. Choose **Configure** on its row. The project's settings open at `settings/plugin-settings/<plugin>`.
3. Set it up. A plugin with several pages shows them as tabs, for example SEO's Content types, Analysis, Sitemap and robots.txt, and Site verification.

To set a plugin's key or provider for the server:

1. Turn the plugin on in **Server admin › Modules & plugins**.
2. Choose **Configure** on its row. Only plugins with server-wide keys have it, for example SEO insights (the Google service account key) and AI Assets (the image provider and its key).
3. Enter the key. Every project uses it, and no project can change it.

Turn a plugin off, and its settings leave the menus. The values are kept for later.

Each screen starts by saying what the plugin does, where you see its results, what is set on that level, and **Read the guide**, which opens the plugin's page in Help. Hide the box with ✕; **What does … do?** brings it back.

On a settings page:

- Each setting says what it does in plain words. Many also say **Why it matters**, the recommended value, and what the plugin does with the value you type ("A title wider than 580 px gets …"). **Learn more** opens the right part of the plugin's guide.
- The input fits the value: pictures for choices such as templates, sliders with units for limits, a colour picker that shows the colour in use, font specimens, and the document types grouped like Content.
- Rarely changed settings fold into **Advanced** at the end of a section.
- Some pages show a live preview beside the form. It follows every unsaved change.
- A page that is empty says what to do first, for example "No deploy targets yet".
- Each field says where its value comes from: **Set for this project**, **Server default, set in code** (the server's `separe.config.*` entry), or nothing for the plugin's default. **Reset** goes back to the server default, else the plugin's default.
- Some settings are easier to change next to their result. Then the page says where they are edited and links there, for example **Open Share images** for the look of share cards, or **Open AI visibility** for llms.txt. When every page of a plugin is edited in the same tool, the settings are one card with that link instead of tabs (Share images: its templates and brand).
- Secrets are write-only: **Saved · sk-a…abcd**, **Replace**, **Remove**.
- The save bar lists the unsaved changes, with **Discard** and **Save** (⌘S). Leaving the page with unsaved changes asks first.
- Plugin tools (SEO, AI visibility, Search insights, AI assets) have a **Settings** button in their header.
- Members who are not project admins see the project pages read-only.

The plugin decides which pages it has, in its manifest's `settings` ([Plugin API: settings screens](../reference/plugin-api/options-and-hooks.md#settings-screens)). A plugin that declares none gets a generated **Settings** page in each project, and one in Server admin if it has server-wide keys. Plugin authors: the box comes from the manifest's [`about`](../reference/plugin-api/options-and-hooks.md#orientation), the inputs and explanations from [field hints](../reference/plugin-api/options-and-hooks.md#field-hints), the preview from [`settingsPreview`](../reference/plugin-api/options-and-hooks.md#settings-previews).

Where the pages are:

- **The server's pages** (`/admin/instance/plugin-settings/<plugin>/<page>`): a link back to Modules & plugins, "Server-wide keys, providers and limits", and **About this plugin** (its page). A plugin with a check has **Test** in the header, and the outcome shows under it. AI Assets has the tabs **Provider** and **Cost and size**.
  - A value an admin changed says **Changed**, with **Reset** to the default.
  - A value the server's `separe.config` sets is locked: **Set in code**.
- **A project's pages** (`settings/plugin-settings/<plugin>/<page>`): "This project only", **About this plugin** and buttons to the plugin's tools. Options a plugin marks per site get a **Per website** card in a project with several websites. A plugin can draw a page itself, such as the **Preview** page of the `color-palette` example plugin.
- **Command palette**: each plugin and each of its pages is a destination (*Server admin › Modules & plugins › SEO insights › Configure*).

Agents and scripts use the same pages. Read a project's page, then change it:

```bash
curl "$SEPARE/v1/projects/$PROJECT/plugins/reading-time/settings/counting" \
  -H "Authorization: Bearer $ADMIN_TOKEN"

# dryRun validates and saves nothing; null puts a key back to the server default
curl -X PUT "$SEPARE/v1/projects/$PROJECT/plugins/reading-time/settings/counting" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{ "values": { "wordsPerMinute": 230 }, "dryRun": true }'
```

- MCP: `get_plugin_settings` and `update_plugin_settings`: `scope: "project"` (the default) for a project's pages, `scope: "instance"` for the server's keys.
- A page of a plugin that is off answers `409 plugin_not_active`. An unknown page answers `404 plugin_settings_page_not_found` with the pages there are.
- Routes: [HTTP API: settings pages](../reference/http-api/schema-and-structure.md#plugins-and-taxonomies).

## Instance options and secrets

Instance options are the options a plugin keeps for the server. A plugin lists them in its manifest's `instanceOnlyOptions`: API keys, providers and server limits. Every other option is set in each project.

An instance admin sets them with **Configure** on the plugin's row in **Server admin › Modules & plugins**, one settings page at a time. Over the API, the same pages:

```bash
curl -X PUT "$SEPARE/v1/instance/plugins/ai-assets/settings/provider" \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{ "values": { "provider": "openai", "openaiApiKey": "sk-…" } }'
```

```json
{
  "saved": true, "scope": "instance",
  "changed": { "options": ["provider"], "secrets": { "openaiApiKey": "set" } },
  "values": { "provider": "openai", … },
  "secrets": { "openaiApiKey": { "set": true, "hint": "sk-a…abcd", "source": "instance", … } },
  "locked": {}, …
}
```

- Only the keys you send change, and only keys on that page (`422 invalid_options` for others). `null` puts a key back to its default.
- Values are validated against the options schema (`422 invalid_options`).
- Saving empties the plugin's cache, so answers computed with the old options are not served.
- `dryRun: true` validates and saves nothing.
- Agents use `update_plugin_settings { scope: "instance", plugin, section, values }`.

### Server defaults for project options

A project option has no server-wide copy in Server admin. To give every project the same starting value, set it in the plugin's entry of the server's `separe.config.*`:

```js
// separe.config.mjs (server)
export default {
  plugins: [{ use: 'builtin:seo', options: { scoreThreshold: 40, robots: { disallow: ['/api/'] } } }],
}
```

A project that leaves the option alone uses that value; its settings page shows **Server default, set in code**. A project can still set its own.

### Where a value comes from

Lowest first, for a **project option**:

1. **Default:** the field's `initialValue` in the options schema.
2. **Server default:** `options` of the plugin's entry in `separe.config.*`.
3. **Project:** the plugin's settings pages in the project (`PUT /v1/projects/:pid/plugins/:name/settings/:page`), or MCP `update_plugin_settings`. The [settings file](../guides/settings-as-code.md) writes them through the same pages.
4. **Project secrets:** the same, for options marked `secret`.

Lowest first, for an **instance-only option**:

1. **Default:** the field's `initialValue`.
2. **Instance:** the plugin's settings pages in Server admin (`PUT /v1/instance/plugins/:name/settings/:page`), or MCP `update_plugin_settings { scope: "instance" }`. Secrets included, sealed.
3. **Server config:** `options` of the plugin's entry in `separe.config.*`. It wins, and the key is locked in Server admin ("Set in code", `422 plugin_option_set_by_config`).

Projects cannot set an instance-only option (`422 plugin_option_instance_only`), and the project's plugin list (`GET /v1/projects/:pid/plugins`, which website tokens read too) never returns one.

### Secrets

Secrets are options with `options: { secret: true }`. They are write-only.

- On a settings page (`PUT …/settings/:page`), they go in `values` like other keys:
  - a string sets the secret;
  - `null` or `''` removes it;
  - the mask `••••••`, or a key left out, keeps it.
- They are sealed with `SEPARE_SECRET_KEY`. Without one, the request answers `400 secret_key_missing`.
- They are never returned. `secrets.<name>` is `{ set, hint, updatedAt, source }`:
  - `hint` is the first and last four characters (`sk-o…abcd`) for values of 20 characters or more, only the last four (`…abcd`) for 16 to 19, and `null` under 16 or when `source` is `config`;
  - `source` is `instance` or `config`.
- The audit entry `instance.plugin_options_updated` names the changed options and `secrets: { "<name>": "set" | "removed" }`, never values.
- A secret that is not instance-only is a project secret: each project enters its own (a webhook URL of a client's own service, for example).

`GET /v1/instance/plugins/:name` returns the instance options as `options`:

- `values`, `secrets` and `defaults`, for the instance-only options;
- `lockedByConfig`: the instance-only keys the config file sets;
- `instanceOnly` and `perProject`;
- `problems`: a secret that cannot be decrypted after `SEPARE_SECRET_KEY` changed;
- `updatedAt`.

### Test

A plugin can offer a read-only check in its manifest:

```json
"test": { "route": "GET /plugins/<name>/:pid/status", "title": "…", "description": "…" }
```

**Test**, in the header of the plugin's settings in Server admin, calls that route as you. It runs in the project you name, or in the first project where the plugin is on.

```http
POST /v1/instance/plugins/:name/test
{ "project": "a1b2c3d4" }
```

It answers:

```json
{
  "ok": true, "status": 200, "ms": 41,
  "project": { "id": "a1b2c3d4", "name": "Demo site" },
  "title": "Check the provider", "summary": "The check passed", "hint": null,
  "result": { … }
}
```

- `ok` is `false` when the route answers an error, or its answer says `configured: false`, `ok: false` or has a `problem`. `summary` and `hint` then come from that problem.
- A plugin without a check answers `404 plugin_test_unavailable`.
- A plugin that is on in no project, or off in the named one, answers `409 plugin_not_enabled`.

### Plugins in Server admin for agents

An instance admin's personal agent token (with `admin` and no organization scope) gets these tools in the `instance` toolset, group `plugins.config`, and reaches the plugin routes with `call_api`:

- **`list_plugin_catalog`**: the catalog, with every plugin, `origin` and `install.installable`.
- **`get_plugin`**: what the plugin's page shows. The catalog entry, README, options schema, its server-wide keys (`instanceOnlyOptions`, secrets masked), its settings pages, LLM status and health.
- **Install**: `call_api` `POST /v1/instance/plugins/<name>/install` installs a bundled plugin. `dryRun: true` first, then `confirm: true`.
- **Uninstall**: `call_api` `POST /v1/instance/plugins/<name>/uninstall` (body `{ force? }`), with `dryRun: true` first and `confirm: true`.
- **`get_plugin_settings`**, **`update_plugin_settings`** with `scope: "instance"`: the server-wide keys, providers and secrets, one page at a time (only the keys sent change; secrets stay out of the audit log). Project options are on the project's pages (the default scope).
- **Test**: `call_api` `POST /v1/instance/plugins/<name>/test` (body `{ project? }`) runs the plugin's check.
- **`update_settings`** with `scope: "instance"`, section `plugins`: the instance switches.

Details: [MCP tools: Instance](../reference/mcp-tools/instance.md#instance).

## Failure isolation and health

Plugin code never takes the server down. What happens when it fails:

- **The module fails to import, the definition or manifest is invalid, or the plugin is incompatible.** The plugin is skipped at start-up and shown under load errors in Server admin › Modules & plugins and Settings › Modules & plugins (`plugin_load_failed`, `plugin_manifest_invalid`, `plugin_incompatible`).
- **A `PluginError` is thrown.** The caller gets its status, code and hint (HTTP) or an `isError` result (MCP). It is not a plugin failure.
- **`beforeWrite` throws another error.** That write fails with `500 plugin_error` (`details.plugin`). Other writes continue. Disable the plugin to unblock editors.
- **`beforeWrite` returns a Promise.** It is treated as a failure (`beforeWrite must be synchronous`).
- **An async hook throws or times out.** It is logged. The write already succeeded.
- **A validator throws.** The rule is skipped with a `plugin_error` warning.
- **A route throws.** `500 plugin_error`, naming the plugin.
- **An MCP tool throws.** A tool result with `isError: true` and the plugin name.
- **An automation step throws, times out or is cancelled.** That step fails (`plugin_step_failed`, `step_timeout`), and the step's `onError` applies. Other runs continue.
- **An automation step is used where the plugin is disabled.** `unknown_step_type`, with a hint to enable the plugin.
- **The Studio module fails to load.** The rest of the Studio works.
- **A Studio component crashes.** An error boundary shows "The “…” plugin stopped working" in place of that component, with where it crashed, **Try again** and **Details** (the error and the first lines of its stack, to copy).
- **The plugin is uninstalled while `setup()` returned no cleanup, or the cleanup throws.** The plugin is unloaded. `restartRecommended: true` and the catalog's `restartNeeded` say a restart finishes the job.

Every failure is logged as `[plugin:<name>] <where> failed (project <id>): <message>`. It is kept in an in-memory health log: the last 20 errors per plugin, with repeats counted. Project admins see it in Settings › Modules & plugins. The API returns it as `health` on `GET /v1/projects/:pid/plugins`. Manifest and instance-option warnings are listed with the plugin (`warnings`).

## Reference: HTTP API

The plugin routes are in [HTTP API: Plugins and taxonomies](../reference/http-api/schema-and-structure.md#plugins-and-taxonomies): the catalog, a plugin's README and changelog, the server's plugins (switch, install, uninstall, settings pages, the check) and a project's plugins (switch and options). Switching a plugin on or off at any level is described there, with its request shape.

A plugin's own routes are served at `/plugins/<name>/…` with the permissions each route declares ([Plugin API: Routes](../reference/plugin-api/routes-and-tools.md#routes)). Its Studio files are public at `/admin/plugins/<name>/<file>` ([Studio plugins](../reference/plugin-api/studio.md#studio-plugins)).

## See also

- [Plugin API reference](../reference/plugin-api.md): every extension point and context service
- [Plugin catalog format](../reference/plugin-catalog.md): the manifest and the catalog
- [Server AI](../guides/ai.md): the LLM behind `ctx.llm` (Server admin › AI)
- [Content modeling](../guides/content-modeling/deploying.md#deploying-the-schema): `defineType`, `separe.config.ts`, `separe schema diff | deploy | pull`
- `sdk/schema.d.ts` (server contract) and `sdk/studio.d.ts` (Studio contract)
- The plugins in [`plugins/`](../../plugins)
