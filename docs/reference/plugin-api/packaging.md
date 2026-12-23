---
updated: 2026-12-23
---

# Plugin API: errors, skills, manifest and setup

What a plugin ships besides its code: errors and error codes, agent skills, the manifest, its version and changelog, its icon, and setup and cleanup.

The API version and the index of every extension point are on the [Plugin API](../plugin-api.md) page.

**On this page**

- [Errors (PluginError)](#errors-pluginerror)
- [Skills](#skills)
- [Manifest](#manifest)
- [Version and changelog](#version-and-changelog)
- [Icon](#icon)
- [Error codes](#error-codes)
- [Setup and cleanup](#setup-and-cleanup)

## Errors (PluginError)

Throw `PluginError` for expected failures, with a status, a stable snake_case code and a next step:

```js
import { PluginError } from 'separe/schema'

throw new PluginError(409, 'my_plugin_quota', 'This project used its 50 images for today', { hint: 'Try again tomorrow', details: { limit: 50 } })
```

- Routes answer `{ "error": { "code", "message", "details", "hint" } }` with the status. MCP tools return an `isError` result with the same object. Hooks fail the write with it.
- Codes start with the plugin name in snake case (`my_plugin_…`). Any other code gets the plugin prefix, except these generic codes, which are kept as they are:
  - `bad_request`, `not_found`, `forbidden`, `unauthorized`, `conflict`, `rate_limited`, `too_large`, `invalid_input`, `validation_failed`, `unsupported`, `invalid_url`, `private_address`;
  - the AI codes `llm_not_configured`, `ai_disabled`, `ai_forbidden`, `ai_budget_exceeded`, `ai_private_media`.
- A `PluginError` is not a plugin failure. It does not appear in the plugin's health.
- `{ retry: false }` in the options: in a [background job](context.md#background-jobs), fail the job at once instead of retrying.
- `{ defer: <ms> }` in the options: in a background job, run it again after that long without counting an attempt (waiting for capacity).
- Plugins that do not import `separe/schema` can throw any `Error` with `name = 'PluginError'` and numeric `status` and string `code` properties, or with the `Symbol.for('separe.pluginError')` brand on its prototype.

## Skills

A plugin ships [agent skills](../../getting-started/connect-an-agent.md#4-install-the-skills) in `skills/<name>/SKILL.md` (the Agent Skills format). Put them next to its module, or in another folder named on the definition:

```js
skills: new URL('./skills/', import.meta.url)
```

The server serves them like the core skills, only where the plugin is on (for the instance; in MCP, for the project):

- in `GET /v1/skills`, with `plugin`;
- at `GET /v1/skills/<name>`;
- as the MCP resource `separe://skill/<name>`.

Rules:

- A plugin skill's name is the plugin name or starts with it (`seo`, `seo-improve-page`). A core skill of the same name wins.
- Relative links into the Separe docs are rewritten to the server's public pages (`/llms/…`), like core skills.
- Plugin skills are server skills, for agents connected over MCP. `metadata.audience` defaults to `server`, and the first-party ones state it. They are not mirrored to `separe-skills` ([Ecosystem](../../getting-started/ecosystem.md#agent-surfaces)).
- Invalid skills are left out and listed as warnings with the plugin.

## Manifest

A plugin describes itself in a manifest (`manifestVersion` 1): identity, compatibility, extension points, what it provides, permissions, network hosts and the options schema. The format and the rules are in [Plugin catalog format](../plugin-catalog.md).

The runtime finds it in one of three places:

- `manifest` on the definition (an object or a URL);
- `separe.manifest` in the package's `package.json`;
- `manifest.json` next to the module.

It checks `compatibility` before importing the plugin, and the rest against the definition at load.

## Version and changelog

The plugin's own version is semver, and the manifest's `version` must equal the definition's. Keep one source: read it from the manifest instead of typing it twice.

```js
import { readFileSync } from 'node:fs'
import { definePlugin } from 'separe/schema'

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

export default definePlugin({
  name: manifest.name,
  version: manifest.version,
  title: manifest.title,
  manifest: new URL('./manifest.json', import.meta.url), // the server finds the plugin's folder (README.md, CHANGELOG.md)
  // …
})
```

A `CHANGELOG.md` next to the manifest ([Keep a Changelog](https://keepachangelog.com/en/1.1.0/), newest first) is shown in Server admin › Modules & plugins › *plugin* and returned by `GET /v1/plugins/:name/changelog` ([Version and changelog](../plugin-catalog.md#version-and-changelog)).

## Icon

`icon` on the definition (or in the manifest) is the plugin's icon in Server admin › Modules & plugins and Settings › Modules & plugins. It is one of:

- a lucide icon name (`'Rocket'`);
- an SVG file in the plugin: `icon: new URL('./icon.svg', import.meta.url)`. A relative string such as `'./icon.svg'` resolves against the module's folder.

The definition's `icon` wins over the manifest's.

```js
export default definePlugin({ name: 'reading-time', version: '1.0.0', title: 'Reading time', icon: new URL('./icon.svg', import.meta.url), /* … */ })
```

The file must:

- be a 24 × 24 stroke icon of at most 8 KB;
- pass the SVG sanitizer unchanged (no scripts, event handlers or external references);
- have a `viewBox`.

Otherwise the plugin shows the default icon and lists why as a warning. The Studio paints it as a monochrome `currentColor` mask. Rules and drawing tips: [Plugin catalog format › Icons](../plugin-catalog.md#icons).

## Error codes

| Code | Status | When |
|---|---|---|
| `plugin_disabled` | 404 | The plugin is off for the instance, the organization or the project |
| `plugin_error` | 500 | Plugin code threw something other than a `PluginError` |
| `plugin_rejected` | 422 | `beforeWrite` called `reject()` |
| `plugin_types_in_use` | 409 | Disabling or uninstalling a plugin whose schema types the schema uses (resend with `force`) |
| `plugin_option_instance_only` | 422 | A project sets an option the manifest lists in `instanceOnlyOptions` |
| `plugin_option_per_project` | 422 | The instance options would hold an option each project sets; its server-wide default belongs in the `separe.config.*` entry |
| `plugin_option_set_by_config` | 422 | Server admin › Modules & plugins changes an instance option that the server's `separe.config.*` entry sets |
| `plugin_not_active` | 409 | A settings page of a plugin that is off for the server or in the project |
| `plugin_settings_page_not_found` | 404 | A settings page the plugin does not have in that scope (`details.pages`) |
| `plugin_settings_no_preview` | 404 | The settings page has no preview (no `preview` on the page, or no `settingsPreview` in the plugin) |
| `plugin_settings_preview_invalid` | 502 | `settingsPreview` answered something else than a raster image of at most 5 MB |
| `invalid_options` | 422 | Options fail the plugin's options schema |
| `plugin_host_not_allowed` | 403 | `ctx.fetch` to a host the manifest does not declare |
| `plugin_fetch_timeout` | 504 | `ctx.fetch` ran out of time |
| `plugin_fetch_failed` | 502 | `ctx.fetch` could not reach the host |
| `plugin_private_asset` | 403 | `ctx.assets.read` of a private asset without `includePrivate`, or of a private library file without `allowPrivate` |
| `plugin_no_principal` | 403 | `ctx.llm`, `ctx.configure` or `ctx.plugins.call` in a context without a caller (a schema-change hook) |
| `plugin_call_not_declared` | 403 | `ctx.plugins.call` to a plugin the caller does not list in `calls` |
| `plugin_call_loop` | 508 | Plugins call each other in a circle through `ctx.plugins.call` |
| `plugin_call_failed` | the target's | A route called with `ctx.plugins.call` answered an error without the error envelope |
| `plugin_incompatible` | load error | The manifest's `compatibility` (Separe, plugin API, Node) does not match this server |
| `plugin_manifest_invalid` | load error | The manifest is invalid or disagrees with the plugin definition |
| `plugin_load_failed` | load error | The module failed to import or the definition is invalid |

## Setup and cleanup

`setup({ log, instanceOptions })` runs once when the server loads the plugin: at start, or when an instance admin installs it in Server admin › Modules & plugins. `instanceOptions` are the instance-level options at that moment (Server admin › Modules & plugins, then the config entry).

For work on a schedule, prefer [background jobs](context.md#background-jobs): they run per project, survive restarts and retry. Return a function to clean up timers or connections on shutdown and on uninstall:

```js
setup({ log }) {
  const timer = setInterval(() => log.info('still here'), 60_000)
  return () => clearInterval(timer)
},
```

Uninstalling from Server admin › Modules & plugins waits for running hooks, then calls the cleanup.

A plugin whose `setup()` returns nothing, or whose cleanup throws, is still unloaded. But the answer says `restartRecommended: true`, because what `setup()` started keeps running until the server restarts.
