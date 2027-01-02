---
updated: 2026-12-24
---

# MCP: plugin tools

This page lists the MCP tools that plugins add, the transcript tool, and how to add a tool to the server. For how tools are grouped, toolsets, results, errors and paging, read the [MCP tools reference](../mcp-tools.md).

**On this page**

- [Plugin and AI tools](#plugin-and-ai-tools)
- [Plugin tools](#plugin-tools)
- [Extending the tool list](#extending-the-tool-list)

## Plugin and AI tools

- Enabled plugins can add tools in the policy group `plugins.tools`. Each plugin's tools are the toolset named after the plugin, as in `?toolsets=core,seo` ([Plugins: MCP tools](../plugin-api/routes-and-tools.md#mcp-tools)).
- The built-in SEO plugin adds `seo_audit` (a document or the whole site), `seo_links` (broken links), `seo_meta`, `seo_sitemap_check` and `seo_settings_check`. They are read-only and need `content:read`. It also adds `seo_configure` (`admin`, with `dryRun`): it switches types on or off for SEO, and always waits for a person's approval in All tasks, whatever the agent policy; a dry run runs at once. Every other plugin option, here and in every plugin, is a settings page: `update_plugin_settings` ([SEO: agents](../../guides/seo/settings-and-agents.md#agents-and-mcp-tools), [sitemap settings per site](../../guides/seo/sitemaps.md#sitemap-settings-per-site)).
- Its part Share images (off until a project turns it on) adds `seo_card_templates` and `seo_card_preview` (read-only, `content:read`), `seo_card_regenerate` (`content:publish`; new addresses for cards), `seo_card_template` (`admin`; saves or deletes a template of blocks), `seo_card_types` and `seo_card_font` (`admin`; downloads a Google font for the cards), with dry runs for the last four. The preview returns the picture itself. `seo_card_template`, `seo_card_types` and `seo_card_font` always wait for a person's approval in All tasks; a dry run runs at once ([Share images: agents](../../guides/share-images.md#agents)).
- **Plugin settings**: `get_plugin_settings` and `update_plugin_settings` are the one read and write path for plugin options. See [Settings pages](../http-api/schema-and-structure.md#plugins-and-taxonomies) and [Plugin API: settings screens](../plugin-api/options-and-hooks.md#settings-screens).
  - **`get_plugin_settings`** `{ scope?, plugin?, section?, detail? }` (read-only, `content:read`): without `plugin`, the plugins that are on in the project with their settings pages. With `plugin` (and `section`, a page id), one page:
    - its fields, one line each: name, type, title, allowed values. `detail: true` returns the full field definitions;
    - the values in effect, and `overridden`: what the project sets;
    - `inherited` and `inheritedFrom`: what a reset gives. That is the server default from `separe.config.*`, else the option's default;
    - `page.tool`: a plugin tool that edits the page in the Studio. The API still reads and writes it;
    - which secrets are set, never their values.
  - **`update_plugin_settings`** `{ scope?, plugin, section, values, dryRun? }` (`admin`, confirm; idempotent, not destructive): changes the keys it sends on one page.
    - The call always waits for a person's approval in All tasks, whatever the agent policy; a dry run runs at once.
    - `null` goes back to the inherited value.
    - Secret options are Studio only: a call that sets one answers `403 studio_only`, and a person sets it in the Studio ([Agent boundaries](../permissions.md#agent-boundaries)).
    - `409 plugin_not_active` while the plugin is off there.
  - `scope` is `project` (the default) or `instance`. The instance scope reaches the server's pages: the instance-only options such as keys, providers and server limits. It is for instance admins ([Modules and plugins](instance.md#modules-and-plugins)).
- **Plugin background jobs** (`admin`, through `call_api`):
  - `GET /v1/projects/<project>/plugins/<plugin>/jobs` (query `status?`, `job?`, `page?`, `pageSize?`) lists a plugin's [background jobs](../plugin-api/context.md#background-jobs) in the project with their status, attempts, next run, last error and who they run as.
  - `DELETE /v1/projects/<project>/plugins/<plugin>/jobs/<id>` with `confirm: true` cancels a pending one.
- With a configured LLM provider, `run_agent_action` (group `content.write`) runs [AI actions](../../guides/ai-agents.md#ai-actions). It is listed only for credentials that may use AI in the project (`ai:use`, [Server AI](../../guides/ai/projects.md#who-may-use-ai-aiuse)).
- `transcribe_asset` (group `content.write`, module `ai`) is listed on the same terms: [Transcripts](#transcripts).

### Transcripts

`transcribe_asset` turns the speech of an audio or uploaded video file into a [transcript](../../guides/images-and-media/video-and-audio.md#transcripts). It is in the toolset `media`, not in `core`.

Arguments:

- `documentId` and `path`: the document and its audio or video field (`episode`, `media.audio`; no array items). The transcript is written into the draft at `<path>.transcript`.
- `assetId`: the file (`file-…`), when no document is named. The transcript is returned and nothing is written.
- `lang`: the language of the speech (`en`). Without it, the model detects it.
- `prompt`: names and terms to spell right, up to 800 characters. Kept out of the MCP audit log.
- `dryRun`: the requests the file needs and the estimated cost. Nothing is sent.
- `dataset`.

It returns:

```json
{
  "assetId": "file-…-mp3",
  "transcript": {
    "_type": "audioTranscript", "text": "…", "lang": "en",
    "segments": [{ "_key": "…", "start": 0, "end": 4.2, "text": "…" }]
  },
  "model": "whisper-1", "provider": "openai",
  "duration": 1520.4, "parts": 3, "bytes": 61234567, "costUsd": 0.152,
  "documentId": "…", "path": "audio", "written": true
}
```

Errors, each with a hint:

- `409 transcription_unavailable`: the project's models cannot transcribe (Anthropic). Add an OpenAI, OpenRouter or OpenAI-compatible model under Server admin › AI › Use for › Transcription.
- `403 ai_private_media`: the file is in a private dataset and the project does not allow AI to send its files (`settings.ai.privateMedia`). `422 ai_private_media`: a private file (form upload), never sent.
- `413 transcription_too_large`: an M4A, Ogg, WebM, FLAC or video file over 24 MB, or any file over 200 MB.
- `422 transcription_unsupported_asset` (not an audio or video file), `422 transcription_unsupported_field` (`path` is not an audio or video field), `422 transcription_no_file` (the field has no uploaded file), `422 unsupported_path`.
- The AI errors `403 ai_disabled`, `403 ai_forbidden`, `402 ai_budget_exceeded`, `409 llm_not_configured`, and `429 rate_limited`.

## Plugin tools

Plugins add tools for projects where they are enabled ([Plugins: MCP tools](../plugin-api/routes-and-tools.md#mcp-tools)).

- Their descriptions end with the suffix `(plugin: <name>)`.
- They are in the `instance` toolset (`?toolsets=core,instance`), and can always be called by name.
- A tool that declares a read permission (`content:read`, `analytics:read`, `automations:read`, `email:read`, `activity:read`) or none runs with read-only access. Its content, asset and plugin-call writes are refused with `403 forbidden`, whatever the caller may do.
- A tool with any other permission is never listed as read-only, and the [agent policies](policies.md#agent-policies) hold it like a write: "Ask before every change" always, "Ask before publishing" when the caller may publish.
- [AI visibility](../../guides/geo.md#for-agents), a part of the SEO plugin, adds six read-only tools: `seo_ai_audit`, `seo_llms_txt` (the file, its configuration or a section test), `seo_llms_txt_check`, `seo_ai_page` (Markdown or JSON-LD of a page), `seo_robots` and `seo_crawler_hits`, and `seo_llms_txt_update` (`admin`), which always waits for a person's approval in All tasks, whatever the agent policy; a dry run runs at once.

## Extending the tool list

This section is for contributors to the server. A plugin adds tools through the [plugin API](../plugin-api/routes-and-tools.md#mcp-tools) instead.

Every tool lives in a file of `src/mcp/tools/` and is registered through a registry. A provider is a function that receives `{ app, project, access, digest, credential }` per request and returns tools:

```ts
// src/mcp/tools/example.ts
import { registerToolProvider, toolHelpers, ANN } from '../registry.ts'

registerToolProvider(({ app, project }) => [{
  name: 'count_documents',
  group: 'content.read',
  annotations: { title: 'Count documents', ...ANN.read },
  description: 'Count documents of one type.',
  inputSchema: toolHelpers.obj({ type: { type: 'string' }, dataset: toolHelpers.dataset }, ['type']),
  run: (args, ctx) => app.content.query(ctx, 'count(*[_type == $type])', { type: args.type }, 'drafts').result,
}])
```

Then add one line to `src/mcp/tools/index.ts`:

```ts
import './example.ts'
```

Rules ([CONTRIBUTING](../../../CONTRIBUTING.md#mcp-tools)):

- Name tools verb first: `count_documents`, `list_*`, `get_*`, `update_*`.
- Tools with a `perm` are hidden from tokens without it.
- Every tool declares its `toolset` (exactly one: a name of `TOOLSETS` in `src/mcp/toolsets.ts`; a plugin's tools get the plugin's name), its `group` (the policy group), its `annotations` (an `ANN` preset of `src/mcp/registry.ts`) and, for an optional module, its `module` (it disappears while the module is off). Nothing is derived; `test/mcp-tool-metadata.test.ts` checks every tool.
- Set `confirm: true` on destructive tools.
- The core set is `CORE_TOOLS` in `src/mcp/toolsets.ts`. Keep it small, and reach rare operations through `call_api`.
- Tools that map onto one HTTP route use `apiTool()` from `src/mcp/tools/_api.ts`, which runs the route in-process as the agent.
- Instance-level tools register with `registerGlobalToolProvider`.
