# What AI Assets needs from core

> **Status after plugin API 2 (0.18, TES-323).** Done: 1 (`ctx.assets`), 2 (`ctx.llm`, rate limited, with usage and cost), 3 (`ctx.fetch`, pinned to `network.hosts` and `network.optionHosts`), 4 (`ctx.audit`, `PluginError`), the sensitive arguments of 6 (`sensitiveArgs`), and 7 (the runtime reads `manifest.json` / `separe.manifest`, checks `compatibility` before import, and Server admin › Plugins shows permissions and hosts). `unstable_core` is gone and `lib/core.js` imports nothing from `src/`.
>
> **Status after 0.30 (TES-327).** Done: 5. The Studio has `mediaActions` (placements `toolbar` and `selection`; `run` or a `dialog` component), `assetPanels`, `assetSources` and `Dialog*`, `DropdownMenu*` and `Progress` in `@separecms/studio` ([plugin API](../../docs/reference/plugin-api/studio.md#media-library-and-document-points)). The plugin uses them and the `fieldTypes.image` wrapper and the hand-made modal are gone. Differences from the proposal below: no `asset` placement (the asset panel covers one asset), kinds are the media library's (`image`, `vector`, `pdf`, …), and sources get `kind`, `accept` and `multiple`. Nothing is open.


The plugin works today, but it gets some of what it needs from outside the plugin contract (`apiVersion: 1`). This file lists each gap, the workaround the plugin uses now, and an exact, additive API proposal. With these APIs in core, `lib/core.js` becomes plain re-exports, and the plugin can be installed outside the server's `plugins/` folder.

Core changes made in this workstream (all small and additive):

| Change | Where | Why |
|---|---|---|
| `unstable_core: { app, ctx }` on every plugin context, non-enumerable | `src/plugins/runtime.ts` (`context()`) | MCP tools and routes need the request's core `Ctx` (principal, dataset scope) to upload assets through the pipeline. Plugin contexts expose no `access`, and MCP tool contexts have no `api.unstable_app`. Proposals 1–4 replace it. |
| `source.prompt` (4000 characters) and `source.model` on assets | `src/schema/builtins.ts`, `src/media/fields.ts`, `src/mcp/tools/media.ts` | The brief asks for `source: { name: "ai", prompt, model }`; `normalizeAssetFields` dropped unknown keys. |
| A toolset per plugin: tools carry `toolset: <plugin name>` and `inToolsets` matches it; `get_project_context` lists it under `toolsets.available` | `src/plugins/runtime.ts` (`tools()` adds `plugin`), `src/mcp/tools/plugins.ts`, `src/mcp/registry.ts` (`Tool.toolset`), `src/mcp/server.ts` | With B's lean MCP, plugin tools were reachable only through the generic `plugins` toolset. `…/mcp?toolsets=core,ai-assets` loads just this plugin's tools (audit gap G4). |
| The asset form keeps other `source` keys when saving | `admin/src/components/media/AssetDetailsTab.tsx`, `admin/src/components/media/api.ts` | Editing an AI image's title in the Studio dropped `source.id`, `prompt` and `model`. This was a latent bug for `source.id` too. |

## 1. `ctx.assets`: the media pipeline for plugins

**Workaround:** `lib/core.js` calls `app.uploadAsset(ctx, …)`, `app.content.documentsFor`, `app.content.mutate` and `blobLocalPath(app.blobs, app.blobKey(…))` through `unstable_core`.

```ts
// sdk/schema.d.ts
export interface PluginAssetsApi {
  /** Upload through the normal pipeline (assets:write, sniffing, metadata stripping, dedupe). */
  upload(bytes: Uint8Array, opts: { kind: 'image' | 'file'; filename?: string; title?: string; altText?: string }): Promise<{ document: Doc; deduplicated: boolean }>
  /** An asset document, with the caller's read rules; null when missing or not readable. */
  get(id: string): Doc | null
  /** Patch editable metadata (ASSET_EDITABLE), through ContentService. */
  update(id: string, set: Partial<Pick<AssetDoc, 'title' | 'altText' | 'altTextI18n' | 'description' | 'tags' | 'creditLine' | 'source' | 'license' | 'hotspot' | 'crop'>>): Promise<Doc>
  /** The original file's bytes (remote storage downloads it). Refuses private assets unless the plugin has includePrivate. */
  read(id: string, opts?: { maxBytes?: number }): Promise<{ bytes: Uint8Array; mimeType: string }>
}
export interface PluginContext<O> { /* … */ assets: PluginAssetsApi | null } // null without a dataset (onSchemaChange)
```

## 2. `ctx.llm`: the core LLM provider

**Workaround:** `agents(app).provider` (from `src/agent/index.ts`).

```ts
export interface PluginLlmApi {
  readonly available: boolean
  readonly model: string | null
  /** Structured output; images as base64. Throws llm_not_configured without a provider, ai_disabled / ai_forbidden / ai_budget_exceeded under the project's AI governance (0.37). */
  complete(req: { system: string; input: string; jsonSchema: object; images?: { mediaType: string; data: string }[]; maxTokens?: number }): Promise<{ output: unknown; usage?: { inputTokens?: number; outputTokens?: number }; model?: string }>
}
export interface PluginContext<O> { /* … */ llm: PluginLlmApi }
```

The call should count toward the caller's agent-action rate limit (`takeActionSlot`), like core AI actions do.

## 3. `ctx.fetch`: the outbound guard for hooks, routes and tools

**Workaround:** `lib/http.js` imports `outboundRequest` and `allowPrivateNetwork` from `src/lib/outbound.ts`. Automation steps already get a guarded `ctx.fetch`; hooks, routes and tools do not.

```ts
export interface PluginContext<O> {
  /**
   * fetch() through the core SSRF guard (private addresses refused at connect time unless SEPARE_ALLOW_PRIVATE_NETWORK),
   * no redirects, a time budget and a response size cap.
   */
  fetch(url: string, init?: RequestInit & { timeoutMs?: number; maxBytes?: number; allowedHosts?: string[] }): Promise<Response>
}
```

`allowedHosts` (exact hosts or `*.suffix`) would give every plugin the per-provider pinning this plugin does in `checkUrl()`. The manifest's `network.hosts` could become the default.

## 4. `ctx.audit` and `PluginError`

**Workaround:** `app.activity.record(...)` with the request's `Access`, and `SepareError` imported from `src/lib/errors.ts`, so that plugin errors keep their status, code and hint over HTTP and MCP.

```ts
export interface PluginContext<O> {
  /** An audit entry for the acting principal; `action` is prefixed with "plugin.<name>.". Details are redacted like core entries. */
  audit(action: string, details?: Record<string, unknown>, target?: { type: string; id: string }): void
}
// sdk/schema.js
export class PluginError extends Error { constructor(status: number, code: string, message: string, opts?: { hint?: string; details?: unknown }) }
```

The runtime would map `PluginError` like `SepareError`, and `check-docs-coverage` could collect plugin error codes from `plugins/*/` (today it scans only `src/`).

## 5. Studio: media library extension points

**Workaround:** the bulk alt text and image generation live on the plugin's own **AI assets** tool page, and the image field gets its AI actions by wrapping the built-in input (`fieldTypes.image` + `renderDefault`). Two plugins that both wrap `image` would conflict: the first one wins.

```ts
// sdk/studio.d.ts
export interface MediaAction {
  name: string; title: string; icon?: IconRef
  /** "toolbar": next to Upload; "selection": the bulk bar when assets are selected; "asset": the asset page's menu. */
  placement: 'toolbar' | 'selection' | 'asset'
  /** Asset kinds the action applies to (default: all). */
  kinds?: ('image' | 'vector' | 'video' | 'audio' | 'pdf' | 'file')[]
  disabled?: (ctx: MediaActionContext) => boolean
  run(ctx: MediaActionContext): void | Promise<void>
}
export interface MediaActionContext { projectId: string; dataset: string; assets: AssetDoc[]; reload(): Promise<void> }

export interface AssetPanel { name: string; title: string; icon?: IconRef; kinds?: string[]; component: ComponentType<{ asset: AssetDoc; reload(): Promise<void> }> }

/** Sanity-style asset sources: an extra tab in the image field's picker (Unsplash, AI generation, …). */
export interface AssetSource { name: string; title: string; icon?: IconRef; kinds: ('image' | 'file')[]; component: ComponentType<{ onSelect(asset: AssetDoc): void; onClose(): void; accept?: string }> }

export interface StudioPluginDefinition { /* … */ mediaActions?: MediaAction[]; assetPanels?: AssetPanel[]; assetSources?: AssetSource[] }
```

With these, AI Assets would add "Generate image" next to **Upload** in Media, "Generate alt text" and "Suggest focal points" to the selection bar, an "AI" panel on the asset page, and a "Generate" tab in the image picker in place of the field wrapper.

**Also wanted in `@separecms/studio`:** `Dialog*` (shadcn), `DropdownMenu*` and `Progress`. The plugin ships its own accessible modal today: focus trap, Escape, focus restore, a bottom sheet on phones.

## 6. MCP: tool names and sensitive arguments

- **Names.** The runtime requires plugin tool names to start with the plugin name, so the brief's `generate_image`, `describe_image` and `suggest_hotspot` are `ai_assets_generate_image`, `ai_assets_describe_image` and `ai_assets_suggest_hotspot`. This is a good rule for a marketplace, since it avoids collisions. Each plugin's tools are now also a toolset named after the plugin (done in this workstream, see the table above).
- **Sensitive arguments.** The `mcp.tool` audit entry stores the arguments of write tools, truncated to 500 characters, so prompts appear there in part. Proposal: `PluginTool.sensitiveArgs?: string[]` (and the same for core tools). The audit entry then stores `{ promptChars, promptSha256 }` in place of the value.

## 7. A plugin manifest the runtime understands

`definePlugin` rejects unknown keys, so `manifest.json` is a separate file. Its shape is the same as the built-in GEO plugin's (`manifestVersion`, `compatibility { separe, pluginApi, node }`, `extensionPoints`, `provides`, `options`). This plugin adds `permissions`, `network` and `providers`. Proposal: the runtime (plugin enablement) reads `manifest.json` next to the entry, or the `separe.manifest` field of `package.json`. It would show the manifest in Server admin › Modules › Plugins, check `compatibility.separe` and `compatibility.pluginApi` before importing any code, and show `network.hosts` and `permissions` to the admin who enables the plugin. The field list is in [README.md § Manifest](README.md#manifest).
