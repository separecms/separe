# Changelog: AI Assets

All notable changes to the `ai-assets` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in `manifest.json`; entries come from `changes/*.md` fragments, assembled at each Separe release.

Until plugins got their own versions, changes shipped with Separe releases without a version bump of the plugin. The entries below summarise that history and name the Separe release of each change.

## [Unreleased]

## [2.11.0] - 2026-12-31

### Changed
- **Generating follows the project's AI switch and the Use AI permission,** as editing does: `403 ai_disabled` while the project's AI module is off, `403 ai_forbidden` without `ai:use` on a server with an LLM. The status says so in `generate`, and the Studio shows the reason ([Who may use it](https://separe.dev/docs/extending/ai-assets#who-may-use-it)).

### Fixed
- **The project's AI budget stops images.** Images counted towards the budget, but generating and editing went on after it was used up. They now answer `402 ai_budget_exceeded` before the provider is called, and a dry run says so (`wouldExceedBudget`).
- **A paid image is not lost when it cannot be saved.** When the media library refuses an image an agent generated, the error names the generation that keeps the images for 30 minutes.
- Images waiting to be picked take at most 256 MB of the server's memory; the oldest go first.

## [2.10.1] - 2026-12-25

### Fixed
- **Private datasets.** The hint of `ai_private_media` and the disabled edit actions name the screen that has the switch: Settings › AI › Advanced.

## [2.10.0] - 2026-12-23

### Changed
- **Private files:** an edit of an image that is private in the media library asks for the project setting "AI may send files of private datasets", as for a private dataset.

### Security
- **An image made from a private one is private:** a variation, a removed background and an extended image, saved at once or later from the candidates, also when only the folder of the source is private.

## [2.9.0] - 2026-12-23

### Changed
- AI Assets generates and edits images. Alt text, tags and focal points are the core's: the **AI** menu of an image's details, **AI** for the selected images in Media, and tags for new uploads in **Settings › Media** (TES-892).

### Removed
- The MCP tools `ai_assets_describe_image`, `ai_assets_suggest_tags` and `ai_assets_suggest_hotspot`. Use `run_agent_action` (`altText`, or `describeImage` with `paths`) and `update_assets`.
- The routes `missing-alt`, `describe`, `describe/missing`, `hotspot` and `tags`, the options `perLocaleAltText`, `uploadTags`, `maxTags` and `maxAutoTagsPerDay`, the **AI assets** page, and the local focal-point method (`saliency`).

## [2.8.0] - 2026-12-13

### Changed
- **Alt text, tags and a focal point in the ✨ menus of an image's details.** The plugin registers **Write alt text in every language**, **Suggest tags** and **Suggest focal point** as asset AI actions (`studio.assetAiActions`). They run the plugin's routes as dry runs: the result comes back as a diff per field, accepted values go into the file's form, and **Save changes** writes them. The **AI** tab keeps the origin, **Edit with AI** and the tag suggestions; its immediate alt text and focal point buttons are gone. The MCP tools are unchanged.

## [2.7.1] - 2026-12-08

### Fixed
- Hints name **Settings › Modules & plugins › AI Assets**, where the provider and its key are set.

## [2.7.0] - 2026-12-07

### Changed
- **Agent runs.** `ai_assets_status` is marked as a tool that sends nothing out (`egress: false`): an AI run that read untrusted input calls it without waiting for a person. The tools that call the image provider or the server's LLM still wait.

## [2.6.0] - 2026-12-02

### Changed
- The skill points rotating, flipping, cropping and scaling at the core `replace_asset` with `from: { edit }` (the core media tools were merged).

## [2.5.0] - 2026-11-30

### Changed
- The README switches the plugin on with `PUT /v1/projects/:pid/plugins { "plugins": { "ai-assets": true } }` and sets the options with `PUT /v1/projects/:pid/plugins/ai-assets { options }`.

## [2.4.0] - 2026-11-28

### Changed
- **Costs in Settings › AI › Activity.** The plugin's menu, hints and README point to the project's AI Activity report for image usage and costs. The README sets the provider and its key on the Provider settings page (`PUT /v1/instance/plugins/ai-assets/settings/provider`).

## [2.3.0] - 2026-11-23

### Changed
- Texts that name the Studio's server administration say **Server admin** (it was *Admin*), as the Studio does since its top bar was reorganized: for example *Server admin › Modules & plugins* and *Server admin › AI*.

## [2.2.0] - 2026-11-22

### Changed
- **Focal points and image tags leave the project's instructions out (TES-551).** Separe 0.83 adds the project's instructions (tone, house rules) to every `ctx.llm` call unless the plugin passes `instructions: "none"`. The focal point and the tag calls pass it: they describe the image, and tone rules would distort them. Alt text runs through the core `altText` action and follows the instructions for AI actions.

## [2.1.0] - 2026-11-22

### Added
- **AI tags (TES-549).** The server's LLM names what an image shows (subjects, setting, colours, concepts) in a few tags in the project's default language, and never identifies people. Suggestions wait for an editor: the image's **AI** tab (click a tag, **Add all**, **Dismiss**), **Suggest tags** for the selected images in Media, and the new **Tags** tab of the AI assets page to review them ([Tags](../../docs/guides/images-and-media/library.md#tags-for-new-images)).
- **Tags for new images**: the project options `uploadTags` (`off`, `suggest`, `apply`; default `off`), `maxTags` (default 8) and `maxAutoTagsPerDay` (default 200; more uploads wait for the next UTC day). New uploads are tagged in a background job as the uploader, through the new `onAssetUpload` hook; the plugin's own generated images are not. A bulk upload is tagged at the jobs' own rate (10 a minute per project; waiting is not a failed attempt) and never rate limits the uploader's own AI calls.
- **MCP `ai_assets_suggest_tags`** (`assetId`, `apply`, `dryRun`, or `pending: true` for the review list) and the routes `GET /tags`, `POST /tags`, `POST /tags/accept`, `POST /tags/dismiss`. Calls run on the project's AI (`ai:use`, the budget, the AI log); `ai_assets_status` shows `tags` and the daily `usage.tags`.
- **Edit with AI in the Studio (TES-547).** The image's **AI** tab has **Edit with AI…**: pick a variation (with an optional prompt), background removal or a wider canvas, see the result as a preview (**Try again** makes another), pick which documents to update, and **Save as new version**. Nothing is saved until you accept. It shows when the provider edits images, you may edit the image and you may use AI in the project ([Edit with AI in the Studio](../../docs/extending/ai-assets.md#edit-with-ai-in-the-studio)).
- **An edit as the next version:** `POST /save` takes `replace: true` (with `scope` and `dryRun`) for the result of an edit. It goes through the media library's replace (`ctx.assets.replace`): documents that use the image are repointed, its alt text, credit and tags are kept, and the current file stays in **Versions**. `ai_assets_edit_image` takes `asVersion: true` and `scope` for the same in one call.
- `ai_assets_status` and `GET /status` return `edit`: the operations, whether the caller may use AI (`canUseAi`), and why an edit is not available.
- `ai_assets_edit_image` with `asVersion` needs `confirm: true` and is annotated destructive. Its dry run plans the save without calling the provider (`version`: documents, `needs`, `allowed`), a save that cannot run is refused before the provider is paid, and a save that fails afterwards returns the result's `generationId`.

### Changed
- **Private datasets:** alt text, AI focal points, edits and tags send an image of a private dataset only when the project allows it (`settings.ai.privateMedia`, Settings › AI › Access): `403 ai_private_media` otherwise, and the AI tab says why. A focal point with `method: "auto"` then uses the local method, which sends nothing. Before, alt text, focal points and edits sent them.
- Alt text, tags and AI focal points answer with the caller's real refusal (`403 ai_forbidden`, `403 ai_disabled`, `402 ai_budget_exceeded`, from `ctx.llm.refusal`) instead of `409 ai_assets_no_vision` when a vision model exists but the caller may not use it.

### Security
- **AI edits need `ai:use`** on the server too (`POST …/edit`, `ai_assets_edit_image`) when the server has an LLM (`403 ai_forbidden`), and nobody edits with AI while the project's AI module is off (`403 ai_disabled`). The Studio follows the same rule.
- The manifest declares the permissions the plugin uses: `content:publish` (saving an edit as a new version, through the caller's permission) and `ai:use`.

## [2.0.0] - 2026-11-19

### Changed
- The image provider, its keys and models, the quality, the cost per image and the largest result are instance-only options (Admin › Modules & plugins › AI Assets › Configure); a project sets its daily limit, images per request, style, alt text languages, credit line and tags (TES-517).
- Alt text is written by the core `altText` action on the server's LLM, one call per locale (the caller needs `ai:use` and `content:write`); focal points use `ctx.llm.vision`. Image providers no longer describe images.
- Generated images are reported to the project's AI log (`ctx.llm.record`), so Settings › AI › Usage shows their cost and the AI budget counts them. The tool page's **Usage** tab became **Provider**.

### Removed
- The options `visionSource`, `openaiVisionModel` and `geminiVisionModel`, the `caption` input of `ai_assets_describe_image`, and the route `GET /plugins/ai-assets/:pid/usage`.

## [1.6.0] - 2026-11-19

### Changed
- Alt text languages come from `settings.i18n`; project settings no longer have `locales` or `defaultLocale` (Separe 0.69).
- **The language model comes from Admin › AI only.** The text and vision features use the model an instance admin sets in Admin › AI; the `SEPARE_LLM_*` and `ANTHROPIC_API_KEY` variables are no longer read by the server.

## [1.5.0] - 2026-11-18

### Changed
- **Where the settings are.** The README and the hints name the new place of the plugin's settings in the Studio: **Configure** on its card in Settings › Modules & plugins (and in Admin › Modules & plugins for the server-wide values). The addresses did not change.

## [1.4.0] - 2026-11-17

### Added
- **The settings explain themselves:** what AI Assets does, where it shows and a link to the guide. Model names, base URL, cost and download limits are under Advanced.

### Changed
- **License.** The plugin is now under the GNU AGPL v3 (`AGPL-3.0-only`), like the Separe server. It was MIT. Nothing changes in how it works ([License](../../docs/getting-started/license.md)).

### Fixed
- **One outbound policy.** The plugin no longer reads `SEPARE_ALLOW_PRIVATE_NETWORK` itself: whether a private or local address may be called is decided by the server's outbound guard (`ctx.fetch`), as for webhooks and automation steps. An admin-set `openaiBaseUrl` may be `http`; URLs a provider returns stay `https` only.
- `compatibility.separe` is `>=0.59.0`, the oldest Separe with everything the plugin uses (its settings screens).
- Loaded as an imported object (not a path), the plugin lost its manifest's settings screens; the definition now carries its manifest.

## [1.3.0] - 2026-11-17

### Changed
- **Settings screens.** Admin › Plugin settings › AI Assets has Provider (one section per provider), Limits and cost, and Image defaults; each project has Images, Limits and Provider (its own key) under Settings › Plugin settings. The AI assets page has a **Settings** button, and its setup state links to the provider page.

## [1.2.0] - 2026-11-16

### Changed
- **AI assets sits in the sidebar's Content section** (`section: 'content'` on its Studio tool), after Trash, instead of the Developer group.

## [1.1.0] - 2026-11-16

### Changed
- The Studio module imports `@separecms/studio` (was `@separe/studio`), the import-map name Separe 0.53 serves; the npm organization is `separecms`.

## [1.0.0] - 2026-11-10

### Added
- Initial release, optional and first party (Separe 0.17.0): generate and edit images from a prompt, alt text in every project locale and focal-point suggestions, from the Studio and over MCP (`ai_assets_status`, `ai_assets_generate_image`, `ai_assets_edit_image`, `ai_assets_describe_image`, `ai_assets_suggest_hotspot`).
- The `ai-assets` agent skill (Separe 0.18.0).
- Installs from Admin › Plugins without a restart, with a **Test** of the image provider; `maxDownloadMb` is an instance-only option (Separe 0.21.0).

### Changed
- Runs on plugin API 2 only (Separe 0.18.0).
- Image generation moved onto the media points: a **Generate** tab in the image picker and **Generate image** in Media (Separe 0.30.0).

### Fixed
- The bulk alt text list uses the core alt text rule (Separe 0.27.0).
