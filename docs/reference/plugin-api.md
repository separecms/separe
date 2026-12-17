---
updated: 2026-12-17
---

# Plugin API

The reference for every extension point of a Separe plugin, on the server and in the Studio.

To install, enable and write a plugin, read the [Plugins guide](../extending/plugins.md) instead. The manifest and the catalog are in [Plugin catalog format](plugin-catalog.md).

**On this page**

- [Pages](#pages)
- [Versions](#versions)
- [Server extension points](#server-extension-points)
- [Studio plugins](#studio-plugins)

## Pages

- [Plugin API: options, hooks and schema](plugin-api/options-and-hooks.md): options and settings screens, hooks, validators, schema types, type options and field types.
- [Plugin API: routes, MCP tools and automation steps](plugin-api/routes-and-tools.md): routes, MCP tools, automation steps, the sitemap and file sources.
- [Plugin API: the plugin context, jobs and widgets](plugin-api/context.md): the plugin context and its services, background jobs and dashboard widgets.
- [Plugin API: errors, skills, manifest and setup](plugin-api/packaging.md): `PluginError`, skills, the manifest, version and changelog, the icon, error codes, setup and cleanup.
- [Plugin API: Studio plugins](plugin-api/studio.md): `defineStudioPlugin` and every Studio extension point, the `@separecms/studio` API and styling.

## Versions

There is one plugin API version, `apiVersion: 2`. `definePlugin` fills it in, so leave it out. The server refuses a plugin that says another version, and a manifest whose `compatibility.pluginApi` is not `2` (`plugin_incompatible`).

Set `compatibility.separe` in the manifest to the Separe versions the plugin is built and tested with, for example `">=0.95.0 <1.0.0"`.

Plugins do not import server modules (`src/…`). They use the [context services](plugin-api/context.md#the-plugin-context).

## Server extension points

The server part of a plugin (`definePlugin`), by extension point:

- [Options](plugin-api/options-and-hooks.md#options): [settings screens](plugin-api/options-and-hooks.md#settings-screens), [settings edited in a tool](plugin-api/options-and-hooks.md#settings-edited-in-a-tool), [orientation](plugin-api/options-and-hooks.md#orientation), [field hints](plugin-api/options-and-hooks.md#field-hints), [empty states](plugin-api/options-and-hooks.md#empty-states), [settings previews](plugin-api/options-and-hooks.md#settings-previews), [option rules](plugin-api/options-and-hooks.md#option-rules), [per-site options](plugin-api/options-and-hooks.md#per-site-options).
- [Hooks](plugin-api/options-and-hooks.md#hooks), with [private documents in hooks](plugin-api/options-and-hooks.md#private-documents-in-hooks).
- [Validators](plugin-api/options-and-hooks.md#validators).
- [Schema types](plugin-api/options-and-hooks.md#schema-types), with [section picker metadata](plugin-api/options-and-hooks.md#section-picker-metadata).
- [Type options](plugin-api/options-and-hooks.md#type-options) and [field types](plugin-api/options-and-hooks.md#field-types).
- [Routes](plugin-api/routes-and-tools.md#routes), with [HTTP caching for routes](plugin-api/routes-and-tools.md#http-caching-for-routes).
- [MCP tools](plugin-api/routes-and-tools.md#mcp-tools).
- [Automation steps](plugin-api/routes-and-tools.md#automation-steps): [the step definition](plugin-api/routes-and-tools.md#the-step-definition) and [the step context](plugin-api/routes-and-tools.md#the-step-context-ctx).
- [Sitemap](plugin-api/routes-and-tools.md#sitemap) and [file sources](plugin-api/routes-and-tools.md#file-sources).
- [The plugin context](plugin-api/context.md#the-plugin-context): [`ctx.routes`](plugin-api/context.md#ctxroutes), [`ctx.assets`](plugin-api/context.md#ctxassets), [`ctx.llm`](plugin-api/context.md#ctxllm), [`ctx.schema`](plugin-api/context.md#ctxschema), [`ctx.plugins.callTool`](plugin-api/context.md#ctxpluginscalltool), [`ctx.plugins.call`](plugin-api/context.md#ctxpluginscall), [`ctx.fetch`](plugin-api/context.md#ctxfetch), [`ctx.audit`](plugin-api/context.md#ctxaudit), [`ctx.cache`](plugin-api/context.md#ctxcache), [`ctx.configure`](plugin-api/context.md#ctxconfigure).
- [Background jobs](plugin-api/context.md#background-jobs), [dashboard widgets](plugin-api/context.md#dashboard-widgets) and their [digest sections](plugin-api/context.md#digest-sections).
- [Errors (PluginError)](plugin-api/packaging.md#errors-pluginerror) and [error codes](plugin-api/packaging.md#error-codes).
- [Skills](plugin-api/packaging.md#skills), [manifest](plugin-api/packaging.md#manifest), [version and changelog](plugin-api/packaging.md#version-and-changelog), [icon](plugin-api/packaging.md#icon).
- [Setup and cleanup](plugin-api/packaging.md#setup-and-cleanup).

## Studio plugins

The Studio part of a plugin (`defineStudioPlugin`), by extension point: [Plugin API: Studio plugins](plugin-api/studio.md#studio-plugins).

- [Field inputs](plugin-api/studio.md#field-inputs).
- [Document actions](plugin-api/studio.md#document-actions), [which types an entry shows on](plugin-api/studio.md#which-types-an-entry-shows-on), [document panels](plugin-api/studio.md#document-panels).
- [Tools](plugin-api/studio.md#tools), with [tabs of another tool](plugin-api/studio.md#tabs-of-another-tool).
- [Dashboard widgets in the Studio](plugin-api/studio.md#dashboard-widgets-in-the-studio) and [settings components](plugin-api/studio.md#settings-components).
- [Assist actions](plugin-api/studio.md#assist-actions).
- [Portable Text blocks](plugin-api/studio.md#portable-text-blocks) and [array item previews](plugin-api/studio.md#array-item-previews).
- [Media library and document points](plugin-api/studio.md#media-library-and-document-points): [media actions](plugin-api/studio.md#media-actions), [asset panels](plugin-api/studio.md#asset-panels), [asset sources](plugin-api/studio.md#asset-sources), [document badges](plugin-api/studio.md#document-badges), [document views](plugin-api/studio.md#document-views).
- [The `@separecms/studio` API](plugin-api/studio.md#the-separecmsstudio-api), with [code blocks](plugin-api/studio.md#code-blocks).
- [Paged tables](plugin-api/studio.md#paged-tables), [type lists](plugin-api/studio.md#type-lists) and [styling](plugin-api/studio.md#styling).
