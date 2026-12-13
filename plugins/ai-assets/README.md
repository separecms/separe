# AI Assets plugin

Generate images into the media library, write alt text in every project locale, tag images with what they show (also on upload), and set focal points from the subject. It works from the Studio and for agents over MCP. AI Assets is a first-party, optional Separe plugin. It is off until a project enables it and sets an image provider with its API key.

- **Providers:** OpenAI Images (GPT Image), Google Gemini (Nano Banana), Stability AI, Replicate, any OpenAI-compatible gateway, and a mock for tests and demos.
- **Studio:** a **Generate** tab in the image picker of every image field, **Generate image** next to **Upload** in Media, **Generate alt text**, **Suggest tags** and **Suggest focal points** for the selected images, alt text, tags and a focal point in the ✨ **AI** menus of an image's details (proposed for review, saved with the details), an **AI** tab on an image's details (with tag suggestions to accept), and an **AI assets** page with bulk alt text, a tag review list and usage (the Studio's media extension points, 0.30).
- **Agents:** `ai_assets_status`, `ai_assets_generate_image`, `ai_assets_edit_image`, `ai_assets_describe_image`, `ai_assets_suggest_tags` and `ai_assets_suggest_hotspot`, with dry runs.
- **Safety:** keys are secret options, outbound calls are pinned to each provider's hosts and go through the core SSRF guard, results are size- and type-checked, there is a daily image limit per project, and every generation's cost goes to the audit log.

Full guide: [docs/extending/ai-assets.md](../../docs/extending/ai-assets.md).

## Install

An instance admin installs it in **Server admin › Modules & plugins › AI Assets › Install** (no restart), and sets the image provider and its API key in **Server admin › Modules & plugins › AI Assets › Configure** (instance-only options: no project changes them). Or list it in the server's config, which wins over Server admin:

```js
// separe.config.mjs (server)
export default {
  plugins: [{ use: './plugins/ai-assets/index.js', enabled: false }],
}
```

After a config change, restart the server. Then, in a project, switch it on in **Settings › Modules & plugins**. Its **Configure** sets the project's daily limit, style and credit line:

```bash
curl -X PUT "$SEPARE/v1/instance/plugins/ai-assets/settings/provider" -H "Authorization: Bearer $INSTANCE_ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{ "values": { "provider": "stability", "stabilityApiKey": "sk-…" } }'
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/plugins" -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{ "plugins": { "ai-assets": true } }'
curl -X PUT "$SEPARE/v1/projects/$PROJECT/plugins/ai-assets" -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{ "options": { "maxImagesPerDay": 20 } }'
```

Alt text and AI focal points come from the server's LLM (**Server admin › AI**, on a model marked as accepting images), through the core `altText` action and `ctx.llm.vision`: there is one alt text writer in Separe. The local `saliency` focal point always works. Every generated image is reported to the project's AI log (`ctx.llm.record`), so **Settings › AI › Activity** shows image costs with the rest of the project's AI.

**Mock provider.** `provider: "mock"` is available only when the server runs with `NODE_ENV=test` or `SEPARE_AI_ASSETS_MOCK=1`. It makes no network calls and costs nothing.

## Package layout

| Path | What |
|---|---|
| `manifest.json` | The listing: identity, compatibility, extension points, what it provides, the options schema, permissions, network hosts, providers |
| `icon.svg` | The plugin's icon in Server admin › Modules & plugins (an image frame with a spark) |
| `package.json` | The package (`separe-plugin-ai-assets`); `separe.manifest` points to the manifest |
| `index.js` | The plugin definition: options from the manifest, routes, MCP tools, Studio entry |
| `lib/service.js` | Generation, saving, edits, alt text, focal points, limits, usage, audit: one code path for HTTP and MCP |
| `lib/providers/*.js` | One adapter per provider behind the interface in `lib/providers/index.js` |
| `lib/http.js` | Outbound requests: host allowlist, size cap, content-type and magic-byte checks, key scrubbing |
| `lib/image.js` | Previews, provider inputs, local saliency, hotspot validation, mock images |
| `lib/presets.js` | Styles, aspect ratios, price tables |
| `lib/core.js` | The plugin's helpers over the plugin API 2 context (`ctx.assets`, `ctx.llm`, `ctx.fetch`, `ctx.audit`, `ctx.can`) and its PluginError class; no server imports ([CORE-NEEDS.md](CORE-NEEDS.md) lists what moved) |
| `studio/` | The Studio module (plain ES module, no build) and its stylesheet |

Tests: `test/plugin-ai-assets.test.ts`. Every provider is mocked, so the tests make no network calls.

### Manifest

`manifest.json` is the listing that a marketplace reads without running code. It uses the same format as the built-in GEO and SEO plugins. `index.js` takes its name, version, title, description and options from the manifest, so they cannot drift apart. `package.json` repeats the name, version, licence and keywords, and points to the manifest under `separe.manifest`. A test checks that the manifest, the package and the definition agree.

| Key | Meaning |
|---|---|
| `manifestVersion` | Format version (1) |
| `name`, `version`, `title`, `description` | Identity; `name` and `version` must match the plugin definition |
| `author`, `license`, `keywords`, `icon`, `category` | Listing data; `icon` is `./icon.svg`, the plugin's own SVG icon ([Icons](../../docs/reference/plugin-catalog.md#icons)) |
| `builtin`, `defaultEnabled` | `false`, `false`: an optional plugin that the instance installs and projects enable |
| `compatibility` | `{ separe: ">=0.59.0 <1.0.0", pluginApi: 2, node: ">=24" }` |
| `extensionPoints` | `options`, `routes`, `mcpTools`, `studio.assetSources`, `studio.mediaActions`, `studio.assetPanels`, `studio.assetAiActions`, `studio.tools`, `studio.stylesheets`, `skills` |
| `provides` | `routes`, `mcpTools`, `mcpToolset` (`ai-assets`), and the Studio slots (`assetSources: ["generate"]`, `mediaActions: ["generate", "alt-text", "focal-points", "tags"]`, `assetPanels: ["ai"]`, `assetAiActions: ["alt-text", "tags", "focal-point"]`, `tools: ["studio"]`) |
| `options` | The options schema (Separe fields), rendered as the settings form; secret options hold the keys |
| `firstParty`, `entry`, `studio` | Extra fields: first-party, and the server and Studio modules |
| `permissions` | Extra: what reading (`content:read`) and writing (`assets:write`) need |
| `network` | Extra: whether the plugin calls out, and to which hosts |
| `providers` | Extra: each provider's id, title, secret option, abilities and docs |

## Skill for agents

Add this to an agent's instructions, or to a skill, when the project has AI Assets enabled. Connect the agent with the plugin's toolset: `…/mcp?toolsets=core,ai-assets`.

> **Images with AI Assets.** For images a page needs, generate them instead of leaving image fields empty.
>
> 1. Call `ai_assets_status` once. It tells you the provider, the aspect ratios and styles it supports, whether it takes a `negativePrompt`, what edits it can do, and how many images are left today (`usage.remaining`).
> 2. Write a concrete prompt: the subject, the setting, the light, the mood, the composition, and the brand colours if you know them. Pick an `aspectRatio` that matches where the image goes: `16:9` for heroes, `1:1` for avatars and cards, `3:2` for articles.
> 3. Call `ai_assets_generate_image` with `dryRun: true`, and tell the user the estimated cost when it is not 0. Then call it again without `dryRun`. Ask for `n: 1` unless the user wants a choice.
> 4. Put the returned `imageValue` into the image field with `edit_document`. Keep the field's other keys.
> 5. Call `ai_assets_describe_image` with the new `assetId`, so every locale gets alt text. For a library without alt text, call it with `missing: true` and repeat while `remaining` > 0.
> 6. For heroes and cards that get cropped, call `ai_assets_suggest_hotspot`, so the subject stays in view.
>
> Rules: never put people's real names or trademarks into prompts unless the user asks. Respect `429 ai_assets_daily_limit` (its hint says how many are left) and do not retry it. On `422 ai_assets_rejected`, rephrase once, then ask the user. Generated assets carry `source.name: "ai"`; find them with `*[_type == "separe.imageAsset" && source.name == "ai"]`.

## Development

```bash
node --test test/plugin-ai-assets.test.ts      # unit and HTTP/MCP tests, no network
SEPARE_AI_ASSETS_MOCK=1 SEPARE_CONFIG=./ai.config.mjs npm start   # Studio with the mock provider
```

The Studio module is a plain browser ES module. React and `@separecms/studio` come from the Studio's import map, so it has no build step. Its styles are in `studio/ai-assets.css` (classes prefixed `aia-`, theme variables only).

## Licence

[AGPL-3.0-only](../../LICENSE), like the Separe server ([LICENSING.md](../../LICENSING.md)).
