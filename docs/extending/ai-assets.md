---
updated: 2026-12-13
---

# AI Assets

AI Assets is a first-party plugin for image work with AI. It generates images from a prompt into the media library, edits them, writes alt text in every project locale, tags images with what they show, and finds the subject of an image to set its focal point. This page installs it and describes each feature for editors, agents and the HTTP API.

For text in the ✨ menus, read [Saved AI actions](../guides/ai-instructions.md#saved-ai-actions) and [AI actions](../guides/ai-agents.md#ai-actions) instead. For plugins in general, read [Plugins](plugins.md).

It is an **optional plugin**, not built in. The server operator installs it, and a project admin enables it. It does nothing until an image provider and its API key are set.

Everything it writes goes on the image asset, so every field that uses the image gets it.

**On this page**

- [What it does](#what-it-does)
- [Install and enable](#install-and-enable)
- [Providers](#providers)
- [Options](#options)
- [Generate an image](#generate-an-image)
- [Edit an image](#edit-an-image)
- [Alt text](#alt-text)
- [Tags](#tags)
- [Focal points](#focal-points)
- [For agents (MCP)](#for-agents-mcp)
- [HTTP API](#http-api)
- [Limits, costs and the audit log](#limits-costs-and-the-audit-log)
- [Security and privacy](#security-and-privacy)
- [Errors](#errors)
- [Testing and demos: the mock provider](#testing-and-demos-the-mock-provider)
- [Common recipes](#common-recipes)
- [FAQ](#faq)
- [Limitations](#limitations)

## What it does

- **Generate images from a prompt**, with a style, an aspect ratio, a negative prompt (where the provider supports it) and 1–4 candidates.
  - Studio: the **Generate** tab of the image picker, and **Media › Generate image**.
  - Agents: `ai_assets_generate_image`.
- **Edit an image**: a variation, background removal, or extending the canvas to an aspect ratio.
  - Studio: **Edit with AI** in the image's **AI** tab. You see a preview, and accepting saves it as the image's next version.
  - Agents: `ai_assets_edit_image` (a new image, or the next version with `asVersion: true`).
- **Alt text in every project locale**, for one image, a selection or in bulk.
  - Studio: **Write alt text in every language** in the **AI** menu of an image's details and in the ✨ of its alt text (for review, then **Save changes**); **Generate alt text** for the selected images in Media; **AI assets › Alt text › Fill missing alt text**.
  - Agents: `ai_assets_describe_image`.
- **Tags of what an image shows**, suggested for an editor to accept, or applied at once; for new uploads too, when the project turns it on.
  - Studio: **Suggest tags** in the **AI** menu of an image's details and in the ✨ of its tags; the tag suggestions of the image's **AI** tab; **Suggest tags** for the selected images in Media; **AI assets › Tags** to review the suggestions.
  - Agents: `ai_assets_suggest_tags`.
- **The subject as the asset's default hotspot** (focal point).
  - Studio: **Suggest focal point** in the **AI** menu of an image's details and in the ✨ of its focal point; **Suggest focal points** for the selected images in Media.
  - Agents: `ai_assets_suggest_hotspot`.
- **Provider, limits, today's images and cost.**
  - Studio: **AI assets › Provider**. Usage and cost over time are in **Settings › AI › Usage**, with the rest of the project's AI.
  - Agents: `ai_assets_status`, and `get_ai_usage` for the period.

Generated images are ordinary image assets. They go through the normal upload pipeline: content-hash dedupe, metadata stripping, dimensions, palette and LQIP. They are marked so you can find them later:

```json
{
  "_type": "separe.imageAsset",
  "title": "A quiet harbour at dawn with fishing boats",
  "source": { "name": "ai", "id": "openai:gen:7b1d…", "model": "gpt-image-2", "prompt": "A quiet harbour at dawn with fishing boats" },
  "creditLine": "AI-generated (gpt-image-2)",
  "tags": ["ai-generated"]
}
```

Find them with GROQ:

```groq
*[_type == "separe.imageAsset" && source.name == "ai"]
```

## Install and enable

### 1. Install on the server

An instance admin opens **Server admin › Modules & plugins › AI Assets** and chooses **Install**. It loads at once, without a restart ([Install a bundled plugin from Server admin](plugins.md#install-a-bundled-plugin-from-server-admin); agents: `call_api` `POST /v1/instance/plugins/ai-assets/install`).

Or list the plugin in the server config, `SEPARE_CONFIG` or `separe.config.*` ([Plugins](plugins.md#install-and-enable-a-plugin)). `enabled: false` keeps it off in projects until an admin turns it on.

```js
// separe.config.mjs (server)
export default {
  plugins: [
    { use: './plugins/ai-assets/index.js', enabled: false },
  ],
}
```

With the config, restart the server. The start-up line lists `ai-assets` with its version.

The plugin lives in the server's `plugins/` folder, which the Docker image ships too. **Server admin › Modules & plugins** lists it, with the provider hosts it may call, even before it is installed.

### 2. Set the provider and its key

The image provider and its key belong to the server: every project generates with them, and no project can change them (they are the plugin's `instanceOnlyOptions`).

1. Open **Server admin › Modules & plugins** and choose **Configure** on the AI Assets row.
2. On **Provider**, choose the **Image provider** and paste its key in that provider's section.
3. Save, then press **Check the provider**.

The key is sealed and never shown again. Over the API, as an instance admin, the same Provider page (MCP `update_plugin_settings` with `scope: "instance"` and `section: "provider"`):

```bash
curl -X PUT "$SEPARE/v1/instance/plugins/ai-assets/settings/provider" \
  -H "Authorization: Bearer $INSTANCE_ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{ "values": { "provider": "openai", "openaiApiKey": "sk-…" } }'
```

The server config works too, and wins over Server admin:

```js
// separe.config.mjs (server)
export default {
  plugins: [{
    use: './plugins/ai-assets/index.js',
    options: { provider: 'openai', openaiApiKey: process.env.OPENAI_API_KEY },
  }],
}
```

### 3. Enable it in a project

1. Open **Settings › Modules & plugins** and switch **AI Assets** on.
2. Optional: **Configure** sets this project's daily limit, style and credit line.

Or use the API, which needs `admin`. Switch it on, then set a limit:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/plugins" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{ "plugins": { "ai-assets": true } }'

curl -X PUT "$SEPARE/v1/projects/$PROJECT/plugins/ai-assets/settings/limits" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{ "values": { "maxImagesPerDay": 50 } }'
```

Agents with `admin` do the same with `update_plugin_settings` (pages `images`, `tags`, `limits`). Every path validates the options against the plugin's options schema and answers `422 invalid_options`. A provider or key sent to a project answers `422 plugin_option_instance_only`.

Alt text and focal points use the server's LLM ([Server admin › AI](../guides/ai.md)), not the image provider. Set one up with a model that accepts images, and turn AI on in the project ([Which model writes it](#which-model-writes-it)).

### 4. Check it

The **AI assets** page appears in the sidebar's **Content** section. Until the provider has a key:

- the page shows what is missing;
- the image field shows no AI actions;
- the MCP tools are not listed;
- the routes answer `409 ai_assets_not_configured`.

## Providers

The providers sit behind one small adapter interface (`plugins/ai-assets/lib/providers/`).

- **[OpenAI Images](https://developers.openai.com/api/reference/resources/images)**: `provider: "openai"`, key option `openaiApiKey`.
  - Generates with `gpt-image-2` (default), `gpt-image-1.5` or `gpt-image-1-mini`.
  - Negative prompt: no. Edits: variation.
- **[Google Gemini](https://ai.google.dev/gemini-api/docs/image-generation)** ("Nano Banana"): `provider: "gemini"`, key option `geminiApiKey`.
  - Generates with `gemini-nano-banana-2.1` (default).
  - Negative prompt: no. Edits: variation.
- **[Stability AI](https://docs.stability.ai/api-reference)**: `provider: "stability"`, key option `stabilityApiKey`.
  - Generates with Stable Image Core (default), Ultra, or SD 3.5 Large, Large Turbo or Medium.
  - Negative prompt: yes. Edits: variation, remove background, extend.
- **[Replicate](https://replicate.com/docs/reference/http)**: `provider: "replicate"`, key option `replicateApiToken`.
  - Generates with any text-to-image model. The default is `black-forest-labs/flux-schnell`.
  - Negative prompt: no. Edits: none.
- **OpenAI-compatible gateway**: `provider: "openai"` with `openaiBaseUrl`, key option `openaiApiKey`.
  - Generates with whatever the gateway serves at `/images/generations`.
  - Negative prompt: no. Edits: variation.
- **Mock**: `provider: "mock"`, no key. Deterministic test images. Negative prompt and all edits: yes ([the mock provider](#testing-and-demos-the-mock-provider)).

No provider describes images: alt text and focal points are the server's LLM's job ([Alt text](#alt-text)).

### Notes from the providers' docs

- **OpenAI**
  - GPT Image models always return base64 images.
  - `/v1/images/variations` is retired, so a variation is an edit with a prompt.
  - `gpt-image-2` takes custom sizes, so 4:3 and 16:9 come out exact. Older models get the nearest of 1:1, 3:2 and 2:3.
- **Google**
  - There is no Imagen adapter.
  - Nano Banana runs through the Interactions endpoint.
  - The docs name the aspect ratios 1:1, 16:9 and 5:4, and very wide or tall ones for newer models. Other ratios are passed through as given.
  - Google publishes no fixed price per image on those pages. Set `costPerImageUsd` to record a cost.
- **Stability AI**
  - It returns one image per call, so four candidates are four calls.
  - 4:3 and 3:4 map to its nearest ratios, 5:4 and 4:5.
  - A filtered result (`CONTENT_FILTERED`) becomes `422 ai_assets_rejected`.
  - Prices are in credits (1 credit = $0.01): Core 3, Ultra 8, SD 3.5 Large 6.5, Large Turbo 4, Medium 3.5, background removal 5, outpainting 4. Failed generations are not charged.
- **Replicate**
  - It waits up to 60 s for a prediction (`Prefer: wait=60`), then polls for up to two more minutes.
  - The output files are downloaded at once from `replicate.delivery`, because Replicate deletes them after an hour.
  - The model's input names are not part of the HTTP reference. FLUX models take `prompt`, `aspect_ratio`, `num_outputs` and `output_format`. Check another model's API tab before you pick it.

### Styles and aspect ratios

- **Style presets** (`style`): `none`, `photographic`, `cinematic`, `digital-art`, `illustration`, `3d-render`, `anime`, `watercolor`, `line-art`, `isometric`, `pixel-art`. Stability gets its native `style_preset` where one exists. Every other provider gets a short style sentence added to the prompt.
- **Aspect ratios** (`aspectRatio`): `1:1`, `3:2`, `2:3`, `4:3`, `3:4`, `16:9`, `9:16`.

## Options

Each option has one place. A field you leave alone uses its default, or the server's value when the plugin's `separe.config.*` entry sets one.

- **The server's options** (instance admins): **Configure** on the AI Assets row in **Server admin › Modules & plugins**. No project can change them. **Check the provider** in the header tests the provider and its key.
- **A project's options**: **Configure** on the AI Assets row in **Settings › Modules & plugins**. The **AI assets** page has a **Settings** button to the same pages.

Each item below is the label in the Studio, then the option's key and its default.

### Server-wide: Provider

- **Image provider** (`provider`, no default): `openai`, `gemini`, `stability`, `replicate` or `mock` ([the mock provider](#testing-and-demos-the-mock-provider)). The plugin stays off until the chosen provider has an API key. Which provider can do what: [Providers](#providers).
- **API keys** (`openaiApiKey`, `geminiApiKey`, `stabilityApiKey`, `replicateApiToken`): fill in only the provider you chose.
- **OpenAI image model** (`openaiModel`, `gpt-image-2`).
- **OpenAI quality** (`quality`, `medium`): `low`, `medium` or `high`.
- **OpenAI-compatible base URL** (`openaiBaseUrl`, `https://api.openai.com/v1`): a gateway instead of OpenAI.
- **Gemini image model** (`geminiModel`, `gemini-nano-banana-2.1`).
- **Stability model** (`stabilityModel`, `core`): `core`, `ultra`, `sd3.5-large`, `sd3.5-large-turbo` or `sd3.5-medium`.
- **Replicate model** (`replicateModel`, `black-forest-labs/flux-schnell`): `owner/name` of a Replicate model.

The keys are [secret options](../reference/plugin-api/options-and-hooks.md#options). They are stored encrypted with `SEPARE_SECRET_KEY`, and nobody can read them back, not even admins. Replace a key when it changes.

### Server-wide: Cost and size

- **Cost per image (USD)** (`costPerImageUsd`, no default): replaces the built-in price table in the AI log, the usage view and the audit log. Gemini and Replicate publish no fixed price, so set it for them.
- **Largest result (MB)** (`maxDownloadMb`, `20`): the largest image the server accepts from the provider, 1–50 MB. The server's image upload limit still applies.

### Project: Images

- **Default style** (`defaultStyle`, `none`): the style the Studio preselects.
- **Alt text in every locale** (`perLocaleAltText`, `true`): alt text in each of the project's languages (`altTextI18n`), not only the default one.
- **Store the prompt on the asset** (`storePrompt`, `true`): keeps the prompt in `source.prompt`. Everyone who can read the dataset can read it.
- **Credit line** (`creditLine`, `AI-generated ({model})`): `{model}` and `{provider}` are replaced.
- **Tags for generated images** (`tags`, `["ai-generated"]`).

### Project: Tags

- **Tags for new images** (`uploadTags`, `off`): what happens when someone uploads an image ([On upload](#on-upload)).
  - `off` does nothing.
  - `suggest` makes tag suggestions for an editor to accept.
  - `apply` adds the tags to the image at once.
- **Tags per image** (`maxTags`, `8`): the most tags per suggestion, 1–15.
- **New images tagged per day** (`maxAutoTagsPerDay`, `200`): automatic tags per project and UTC day. More uploads wait for the next day. `0` means no limit.

### Project: Limits

- **Images per day** (`maxImagesPerDay`, `50`): per project and UTC day. Generations and edits count. `0` means no limit.
- **Images per request** (`maxCandidates`, `4`): the most candidates one generation returns, 1–4. More candidates cost more.

To give every project the same starting limit, set it in the plugin's `separe.config.*` entry:

```js
{ use: './plugins/ai-assets/index.js', options: { maxImagesPerDay: 20 } }
```

## Generate an image

### In an image field

1. Choose **Choose from library** (or **Replace › Choose from library**).
2. Open the **Generate** tab next to **Media library**.
3. Enter a prompt, an aspect ratio, a style and the number of images. For providers that support it, also enter what to avoid.
4. Click **Generate**, or press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>. The candidates appear.
5. Pick one with a click or the arrow keys.
6. Choose **Use image**.

Only the picked image is saved to the media library and set in the field. **Generate again** keeps the prompt. Galleries have the same tab, and each image you use joins the selection.

### In Media

1. Click **Generate image** next to **Upload**. The same form opens in a dialog.
2. Generate and pick a candidate.
3. Click **Save to media library**.

### What happens to candidates

- Unsaved candidates stay on the server for 30 minutes. Only the person who generated them can save them.
- Every candidate counts toward the daily limit, saved or not, because the provider charges for it.
- The prompt and the model are kept on the asset (`source.prompt`, `source.model`) and shown on its **AI** tab.

The plugin reads no image field options. The prompt lives on the asset, and an image field's `alt` sub-field shows the asset's alt text until you write your own ([Alt text](../guides/images-and-media/images.md#alt-text)).

## Edit an image

`ai_assets_edit_image` (and `POST …/edit`) makes a new image from an existing one. The original file is never changed.

- **`variation`**: a similar image with the same subject and style. `prompt` steers it. Providers: OpenAI, Gemini and Stability (Ultra with the image, strength 0.55).
- **`remove-background`**: a PNG with a transparent background. Provider: Stability.
- **`extend`**: outpaints the canvas to `aspectRatio`. Each side grows by at most 2000 px. Provider: Stability.

### Edit with AI in the Studio

1. Open an image in **Media** and choose the **AI** tab.
2. Choose **Edit with AI…**, pick the operation, and for a variation an optional prompt, for extend an aspect ratio.
3. Choose **Make a preview**. The provider makes the result; nothing is saved yet. **Try again** makes another one. Each try counts toward the daily limit.
4. Pick which documents to update (**Everywhere, now** or **In drafts**) and choose **Save as new version**.

The result is saved through the media library's [replace](../guides/images-and-media/library.md#replacing-a-file): it becomes the file in use, documents that use the image point at it, its alt text, credit and tags are kept, and the current file stays in **Versions**, where **Restore** undoes the edit.

The action shows only when:

- the provider can edit images (OpenAI, Gemini and Stability; Stability for background removal and extend);
- you may edit the image (`assets:write`);
- the project's AI module is on;
- you may use AI in the project (the **Use AI** permission). On a server without an LLM in Server admin › AI, nobody holds that permission, so everyone who may edit the image sees the action;
- the image's dataset is public, or the project allows its media to be sent (`settings.ai.privateMedia`, Settings › AI › Access). Otherwise the tab says why.

### Save an edit as a new version

Over HTTP, an edit made without `save: true` returns a `generationId`. Save it with:

```bash
curl -X POST "$SEPARE/plugins/ai-assets/$PROJECT/save?dataset=production" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "generationId": "…", "index": 0, "replace": true, "scope": "drafts", "dryRun": true }'
```

- `replace: true` saves it as the next version of the edited image. Without it the result is a new image.
- `scope` is `all` (the default; drafts and published documents, needs `content:publish`) or `drafts`.
- `dryRun: true` returns the documents it would touch, and saves nothing.
- The answer is the replace's: `{ previousId, newId, scope, documents, aspectRatioChanged, asset }`.

Agents pass `asVersion: true` (and `scope`) to `ai_assets_edit_image`. It runs the edit and saves it as the next version in one call.

- It needs `confirm: true`, and it is annotated destructive.
- `dryRun: true` calls no provider. It returns the estimate and `version`: the documents the save would touch, `needs` and `allowed` (scope `all` needs `content:publish` when published documents use the image).
- A save that cannot be done (no publish permission, an earlier version) is refused before the provider is paid.
- When the save fails after the provider made the image, the error carries `details.generationId`: the result is kept for 30 minutes, to save with `POST …/save`.

The same rule applies on the server and in the Studio. `POST …/edit` and `ai_assets_edit_image` answer `403 ai_disabled` while the project's AI module is off, and `403 ai_forbidden` without `ai:use` when the server has an LLM.

Rotating, flipping, cropping and scaling need no AI: use the [image editor](../guides/images-and-media/library.md#editing-an-image). To crop to an aspect ratio on the website, set the focal point and use the [focal-point crop](../guides/images-and-media/images.md#focal-point-cropping) in the image URL. The file is not changed.

## Alt text

### For one image

On the image's page in Media, or in **Image details** of an image field, open the **AI** menu next to **Details** and choose **Write alt text in every language** (or the ✨ of one language's alt text). The texts come back for review as a diff per language. Accept them, then **Save changes**. Image fields whose `alt` sub-field is empty use the saved text at once.

### For a selection

1. Select images in Media.
2. Choose **Generate alt text** in the selection bar.
3. To rewrite existing alt text, tick **Replace existing alt text**.

The dialog writes the locales each image still lacks, one image at a time, with progress, a result per image and a **Stop** button.

### In bulk

1. Open **AI assets › Alt text**. It lists images without alt text, and each row names the locales that are still missing.
2. Click **Fill missing alt text**. It works through them five at a time, with progress and a **Stop** button.

One failing image does not stop the run. A missing vision model, AI that is off or over its budget does.

An image is listed when its alt text resolves to nothing in the project's default locale. This is the same rule as `separe::imageAlt()`, validation and the media library's **Missing alt text** filter ([Alt text](../guides/images-and-media/images.md#alt-text)). An image with default alt text is not listed, because the other locales fall back to it.

Agents use `ai_assets_describe_image` with `missing: true`, and call it again while `remaining` is above 0.

### Which model writes it

Alt text is written by the core `altText` action ([AI actions](../guides/ai-agents.md)) on the server's LLM, the same action editors run from ✨ on an image field. There is one alt text writer in Separe; the plugin adds per-locale alt text on the asset and the bulk fill.

- The server's LLM must be set up in [Server admin › AI](../guides/ai.md) with a model that accepts images. The server sends images only to such models ([Images](../guides/ai/models.md#images-vision)).
- The project's AI rules apply: AI on in the project, the caller needs `ai:use` (and `content:write`, like every AI action), and the project's budget counts the calls.
- Each call is in the project's [AI log](../guides/ai/projects.md#the-ai-log) as `plugin:ai-assets`.

Without a model that sees images, `409 ai_assets_no_vision` says what to change.

### How it is written

- **Locales.** One `altText` action per locale. The default locale goes to `altText`, and the others to `altTextI18n` (`{ "de": "…" }`). With `perLocaleAltText: false`, only the default locale is written.
- **Existing text is kept.** Only locales without alt text are written, unless you pass `overwrite: true`.
- **Style.** One sentence of at most 125 characters, describing what matters to someone who cannot see the image. A leading "Image of" is removed. `instruction` adds context, such as "the person is our CEO, Jana Novák". The asset's title and description go along as context too.

## Tags

AI tags name what an image shows: its subjects and objects, the setting, the scene, dominant colours, the season or time of day, the style and broad concepts. Editors then find images by content ("harbour", "people") without typing tags, and agents get better `list_assets` searches.

- **Who writes them:** the server's LLM (Server admin › AI), a model that accepts images. The image is sent once, as a JPEG of at most 1024 px. Like alt text, it runs on the project's AI: the caller needs `ai:use`, and the project's AI budget applies.
- **The language:** the project's default language.
- **People are never identified.** The model is told not to name anyone or guess who someone is, nor their age, origin, gender, health, religion or mood. "person", "people" and "crowd" are fine. That keeps tags out of biometric data (GDPR Art. 9).
- **Clean tags:** lower case, one to three words, no `#`, at most 40 characters, nothing the image already has.

### Suggest, then accept

Tags are suggestions first. Nothing is written until an editor accepts them.

1. Open an image in Media, then its **AI** tab. Click **Suggest tags**.
2. Click a tag to add it to the image, or **Add all**. **Dismiss** drops the rest.
3. For many images, select them in Media and click **Suggest tags**. Review them on **AI assets › Tags**, where **Add** and **Dismiss** work per image.

Suggestions wait in the plugin's store, per dataset and image, until they are accepted or dismissed. A new suggestion for the same image replaces the old one.

### On upload

**Tags for new images**, on the plugin's **Tags** settings page in the project, turns it on:

- **Suggest:** every new image upload gets suggestions, to accept as above.
- **Apply at once:** the tags are added to the image.

How it runs:

- The plugin's `onAssetUpload` hook schedules one [background job](../reference/plugin-api/context.md#background-jobs) per new image. The job runs within seconds, as the person or token that uploaded, and is retried twice when the provider fails.
- **A bulk upload never blocks the uploader.** Background AI calls have their own rate, 10 a minute per project, separate from the uploader's own AI calls. Jobs over it wait for the next minute; waiting is not a failed attempt. A thousand uploads are tagged over about a hundred minutes.
- **A daily cap:** **New images tagged per day** (`maxAutoTagsPerDay`, default 200, `0` for no limit). Uploads over it wait for the next UTC day, so `apply` cannot spend without limit when the project has no AI budget.
- Uploads from the Studio, `upload_asset`, URL imports and the new file of a replace count. Images the plugin generates do not (they get `tags`), nor SVGs.
- An organization or instance token cannot schedule jobs, so its uploads get no automatic tags. Suggest them afterwards.
- No `ai:use`, AI off in the project or the budget spent: the job fails and the image stays untagged. **Suggest tags** says why.
- Uploads into a private dataset are skipped while the project does not allow AI to send its files ([Private datasets](#private-datasets)).

### Private datasets

Images of a private dataset are sent only when the project allows it: **Settings › AI › Access › AI may send files of private datasets** (`settings.ai.privateMedia`). The rule covers every AI Assets feature that sends an image: alt text, AI focal points, image edits and tags. Until then, they answer `403 ai_private_media` there, the **AI** tab says why, and a focal point with `method: "auto"` uses the local method, which sends nothing. Private files (form uploads) are never sent. See [Private datasets and AI](../guides/images-and-media/other-files-and-privacy.md#private-datasets-and-ai).

## Focal points

**Suggest focal point** (the **AI** menu of an image's details, or the ✨ of its focal point) and **Suggest focal points** (the selection bar in Media) find the subject. The first proposes it for review, and **Save changes** writes it; the selection bar saves it at once. It becomes the asset's **default hotspot**. Image fields without a hotspot of their own use it, and so does the [focal-point crop](../guides/images-and-media/images.md#focal-point-cropping) (`crop=focalpoint`). See [Defaults on the asset](../guides/images-and-media/images.md#defaults-on-the-asset).

The `method` decides how:

- **`ai`**: the server's LLM (a model that accepts images) returns the subject's box. The plugin checks it before saving: numbers 0–1, the box kept inside the image, at least 5 % per side.
- **`saliency`**: local and free. The pixels that differ most in colour from the image's border form the subject. It works well for a subject on a calm background, and less well for busy photos.
- **`auto`** (default): `ai` when the server's LLM can see images, otherwise `saliency`. If the model's answer is unusable, it falls back to `saliency` (`fallback: true`).

Vector images (SVG) have no focal point. `dryRun: true` returns the hotspot without saving it, along with the `previous` one.

## For agents (MCP)

The tools exist in projects where the plugin is enabled and a provider is configured. Like every plugin tool, their names start with the plugin name (`ai_assets_…`). The write tools need `assets:write`, which tokens with the `contributor` role or above have.

They are not in the default `core` [toolset](../reference/mcp-tools.md#toolsets). Connect with the plugin's own toolset:

```text
…/mcp?toolsets=core,ai-assets
```

`tools/call` also runs them by name from any connection, and `get_project_context { tools: true }` lists them under `toolsets.available` as `ai-assets`.

A typical agent run:

1. Call `ai_assets_status` to see the provider, its aspect ratios and what is left today.
2. Call `ai_assets_generate_image` with `dryRun: true`, tell the user the estimated cost, then call it again without `dryRun`.
3. Put the returned `imageValue` into the document with `edit_document`.
4. Call `ai_assets_describe_image` for the new asset to write its alt text in every locale.

The plugin README has a ready-made [skill section](../../plugins/ai-assets/README.md#skill-for-agents).

### The tools

- **`ai_assets_status`** (read-only): input `dataset?`. Returns the provider, model, capabilities (aspect ratios, edits, negative prompt), whether the server's LLM can describe images (`vision`), limits, today's usage and cost, the last 7 days, and the locales.

- **`ai_assets_generate_image`** (write, open world): input `prompt`, `negativePrompt?`, `style?`, `aspectRatio?`, `n?` (1–4), `title?`, `altText?`, `dryRun?`, `dataset?`. Returns the shape below. Put `imageValue` into an image field. `dryRun` returns the estimated cost and whether the daily limit allows it.

  ```text
  → { assets: [{ asset, imageValue, deduplicated }], costUsd, model, usage }
  ```

- **`ai_assets_edit_image`** (write, destructive, open world): input `assetId`, `operation` (`variation`, `remove-background`, `extend`), `prompt?`, `aspectRatio?` (required for `extend`), `asVersion?`, `scope?` (`all` or `drafts`), `dryRun?`, `dataset?`. Returns like generate, with one asset. With `asVersion: true` it needs `confirm: true` and returns the replace ([Save an edit as a new version](#save-an-edit-as-a-new-version)).

- **`ai_assets_describe_image`** (write, idempotent, open world): input `assetId`, or `missing: true` with `limit?` (1–25); also `locales?`, `overwrite?`, `instruction?`, `dryRun?`. Needs `ai:use` and `content:write` too (the core `altText` action). Returns the first shape below for one image, the second in bulk.

  ```text
  → { altText, altTextI18n, suggestions, written, model }
  → { processed, filled, failed, remaining, results }
  ```

- **`ai_assets_suggest_tags`** (write, open world): input `assetId`, `apply?`, `dryRun?`; or `pending: true` with `limit?` (no AI call) for the images with suggestions waiting. Needs `ai:use`. Without `apply`, the tags wait as a suggestion. Returns the first shape below, or the second with `pending`.

  ```text
  → { assetId, suggested, applied, tags, dryRun, model, language }
  → { total, assets: [{ assetId, tags, model, at, source, asset }] }
  ```

- **`ai_assets_suggest_hotspot`** (write, idempotent): input `assetId`, `method?`, `dryRun?`. Returns the shape below.

  ```text
  → { hotspot, method, subject, fallback, written, previous }
  ```

## HTTP API

The plugin routes are under `/plugins/ai-assets/:projectId/` and take `?dataset=`. They answer `404 plugin_disabled` where the plugin is off.

- **`GET /status`** (`content:read`): returns what `ai_assets_status` returns, without history.

- **`GET /missing-alt`** (`content:read`): with `?limit=` (≤ 200).

  ```text
  → { total, locales, assets: [{ _id, url, title, missing }] }
  ```

- **`POST /generate`** (`assets:write`): the body below. Without `save`, it returns candidates as WebP previews of at most 512 px. With `save: true`, it returns `{ assets }`.

  ```text
  { prompt, negativePrompt?, style?, aspectRatio?, n?, save?, title?, altText?, dryRun? }
  → { generationId, expiresAt, candidates: [{ index, width, height, preview }] }
  ```

- **`POST /save`** (`assets:write`): the body below. Returns `{ asset, imageValue, deduplicated }`, or the replace with `replace: true` ([Save an edit as a new version](#save-an-edit-as-a-new-version)).

  ```text
  { generationId, index, title?, altText?, replace?, scope?, dryRun? }
  ```

- **`POST /edit`** (`assets:write`): the body below. Returns like `/generate`.

  ```text
  { assetId, operation, prompt?, aspectRatio?, save?, dryRun? }
  ```

- **`POST /describe`** (`assets:write`): body and result below.

  ```text
  { assetId, locales?, overwrite?, instruction?, dryRun? }
  → { altText, altTextI18n, suggestions, written, model }
  ```

- **`POST /describe/missing`** (`assets:write`): with `{ limit?, skip?, locales?, dryRun? }`.

  ```text
  → { processed, filled, failed, remaining, results }
  ```

- **`POST /hotspot`** (`assets:write`): with `{ assetId, method?, dryRun? }`.

  ```text
  → { hotspot, method, subject, fallback, written, previous }
  ```

- **`GET /tags`** (`content:read`): with `?assetId=`, the image's waiting suggestion (`{ suggestion }`, or `null`). Without it, the images with suggestions waiting (`?limit=`, ≤ 200).

  ```text
  → { suggestion: { assetId, tags, model, at, source } | null }
  → { total, assets: [{ assetId, tags, model, at, source, asset: { _id, url, title, tags } }] }
  ```

- **`POST /tags`** (`assets:write`): suggest tags for one image, with `{ assetId, apply?, dryRun? }`.

  ```text
  → { assetId, suggested, applied, tags, dryRun, model, language }
  ```

- **`POST /tags/accept`** and **`POST /tags/dismiss`** (`assets:write`): with `{ assetId, tags? }`. Without `tags`, all of the suggestion. Accepting adds them to the image's tags.

  ```text
  → { assetId, tags, pending, accepted, dismissed }
  ```

Cookie-authenticated `POST` requests need the `X-CSRF-Token` header, as everywhere else. The Studio's `usePluginApi('ai-assets')` sends it.

## Limits, costs and the audit log

### The daily limit

`maxImagesPerDay` counts images per project per UTC day: every candidate of a generation and every edit. Alt text, tags and focal points do not count toward it.

- A request that would go over it fails with `429 ai_assets_daily_limit`.
- The error's `details` hold `limit`, `used`, `remaining` and `resetsAt`. Its hint says how many you may still ask for.
- Requests that run at the same time reserve their images first, so together they cannot go over the limit.

### Costs

Costs are estimates from the providers' published prices: OpenAI's table by model, quality and size, and Stability's credits. `costPerImageUsd` replaces them when it is set.

Gemini and Replicate publish no fixed price. Their cost is recorded as unknown (`costKnown: false`) unless you set the option. The provider's invoice is what counts.

### The audit log

The audit log gets one entry per call: `plugin.ai-assets.generate`, `plugin.ai-assets.edit`, `plugin.ai-assets.save`, `plugin.ai-assets.describe`, `plugin.ai-assets.tags` (suggested, accepted or dismissed) and `plugin.ai-assets.hotspot`. See it under **Activity**, or at `GET /v1/projects/:pid/activity`.

- Each entry holds the provider, model, image count, `costUsd`, token usage when the provider reports it, and the outcome or error code.
- It never holds the prompt itself. It holds only `promptChars`, a 40-character `promptPreview` and a short `promptSha256`.

### Usage

Every image the provider makes, and every alt text, tag and focal point call, is a row of the project's [AI log](../guides/ai/projects.md#the-ai-log), as `plugin:ai-assets` with its model and cost (`ctx.llm.record` for the image provider). So **Settings › AI › Usage** is the one place for AI usage and cost (MCP `get_ai_usage`), and the project's AI budget counts the images too. The plugin keeps its own per-day counts only for the daily limit; `ai_assets_status` shows today's.

## Security and privacy

- **API keys** are secret plugin options. They are encrypted at rest. They are never returned by the Studio, `GET /v1/projects/:pid/plugins`, the plugin's routes or MCP. Provider error messages are scrubbed of keys and bearer tokens before they reach a client, the log or the audit log.
- **No SSRF.** Provider URLs come only from the adapters.
  - Each adapter has a fixed host list: OpenAI (or the admin-set `openaiBaseUrl`), `generativelanguage.googleapis.com`, `api.stability.ai`, `api.replicate.com`, and `replicate.delivery` with its subdomains for Replicate's output files.
  - A URL a provider returns is fetched only when its host is on that list.
  - Only `https` is allowed, with no credentials in URLs and no redirects. The one exception is an admin-set `openaiBaseUrl`, which may be `http` (a gateway on your network); URLs a provider returns are always `https`.
  - Every request goes through the core outbound guard (`ctx.fetch`), the same policy as webhooks and automation steps. It refuses private, loopback and link-local addresses at connect time, DNS rebinding included. `SEPARE_ALLOW_PRIVATE_NETWORK=1` lifts that guard, which a self-hosted OpenAI-compatible gateway on your network needs; a development server on `localhost` lifts it too. The plugin has no rule of its own about private addresses.
- **Size and type checks.**
  - Responses are capped by `maxDownloadMb` and the server's image upload limit.
  - Base64 images are size-checked before they are decoded.
  - Results must be PNG, JPEG or WebP by their magic bytes, and their declared content type must agree. SVG and anything else is refused.
  - The upload pipeline then decodes the image, strips its metadata and stores it.
- **Private assets** (form uploads) are never sent to a provider: `422 ai_assets_private_asset`.
- **Private datasets.** Alt text, AI focal points, edits and tags send images of a private dataset only with `settings.ai.privateMedia` (`403 ai_private_media`).
- **No identification of people** in tags (see [Tags](#tags)).
- **Prompts in logs.** The plugin logs and audits only a short preview and a hash of a prompt. The asset keeps the full prompt in `source.prompt` unless `storePrompt` is off. Its MCP tools mark `prompt`, `negativePrompt` and `instruction` as [sensitive arguments](../reference/plugin-api/routes-and-tools.md#mcp-tools), so the core `mcp.tool` audit entry stores only their length and a hash.
- **Permissions.** Writes need `assets:write` in the dataset. A token without it sees only `ai_assets_status`. A candidate can be saved only by the principal that generated it. Edits need `ai:use` when the server has an LLM. Saving an edit as a new version with scope `all` publishes through the caller's `content:publish`; the manifest lists both.

## Errors

- **`ai_assets_not_configured`** (status: 409): No provider, its key is missing, or the mock is not allowed here
- **`ai_assets_daily_limit`** (status: 429): The request would go over `maxImagesPerDay`
- **`ai_assets_no_vision`** (status: 409): Alt text or `method: "ai"` without a model that sees images in Server admin › AI, or without AI for the caller in the project
- **`ai_assets_unsupported`** (status: 422): The provider cannot do this edit (the hint names one that can), or an SVG focal point
- **`ai_assets_private_asset`** (status: 422): The asset is private
- **`ai_private_media`** (status: 403): Alt text, an AI focal point, an edit or tags for an image of a private dataset while the project does not allow AI to send its files (`settings.ai.privateMedia`)
- **`ai_assets_daily_tag_limit`** (status: 429): A background tag job over `maxAutoTagsPerDay`: it waits for the next UTC day (not a failure)
- **`ai_assets_save_failed`** (status: 500): `ai_assets_edit_image` with `asVersion` made the image but could not save it as a version. A save error with its own code keeps that code and status. `details.generationId` names the kept result
- **`ai_assets_generation_expired`** (status: 404): The candidates are older than 30 minutes, or someone else generated them
- **`ai_assets_nothing_to_do`** (status: 422): `extend` to the ratio the image already has
- **`ai_assets_rejected`** (status: 422): The provider refused the prompt or filtered the result (content policy)
- **`ai_assets_invalid_request`** (status: 422): The provider rejected the parameters (model, size, ratio)
- **`ai_assets_provider_auth`** (status: 502): The provider rejected the key
- **`ai_assets_provider_quota`** (status: 402): The provider account is out of credits
- **`ai_assets_provider_rate_limited`** (status: 503): The provider is rate limiting
- **`ai_assets_provider_unreachable`, `ai_assets_provider_timeout`** (status: 502, 504): Network failure or no answer in time (120 s, Replicate up to 3 min)
- **`ai_assets_provider_error`** (status: 502): Any other provider failure
- **`ai_assets_bad_response`** (status: 502): Not JSON, no image, not PNG/JPEG/WebP, mismatched content type, no alt text
- **`llm_not_configured`, `ai_disabled`, `ai_forbidden`, `ai_budget_exceeded`** (status: 409, 403, 403, 402): Alt text, tags and focal points run on the project's AI ([AI governance](../guides/ai/projects.md#projects))
- **`ai_assets_invalid_hotspot`** (status: 502): The model's focal point is unusable (`method: "ai"`)
- **`ai_assets_result_too_large`** (status: 413): A result over `maxDownloadMb`
- **`ai_assets_untrusted_url`** (status: 400): A provider URL outside the adapter's hosts, not https, or with credentials
- **`ai_assets_core_unavailable`** (status: 500): The server does not expose what the plugin needs (the plugin runs outside `plugins/`, or the server does not match its `compatibility`)
- **`private_address`** (status: 400): The outbound guard refused a private address

Every error carries a `hint` when there is a next step.

## Testing and demos: the mock provider

`provider: "mock"` generates deterministic images without any network call or cost. Alt text needs the server's LLM, also with the mock. It exists for tests, demos and screenshots.

1. Write a config that uses the mock:

   ```js
   // ai.config.mjs
   export default {
     // provider is instance-only: the config sets it for the server
     plugins: [{ use: './plugins/ai-assets/index.js', options: { provider: 'mock' } }],
   }
   ```

2. Start the server with `SEPARE_AI_ASSETS_MOCK=1`:

   ```bash
   SEPARE_AI_ASSETS_MOCK=1 SEPARE_CONFIG=./ai.config.mjs npm start
   ```

The mock is available **only when `NODE_ENV=test` or `SEPARE_AI_ASSETS_MOCK=1`** is set on the server. Anywhere else it counts as not configured.

Mock prompts that contain `[[fail:policy]]` or `[[fail:auth]]` fail the way a real provider would, so you can check the error states.

## Common recipes

### Keep spending predictable

1. In the project, open **Settings › Modules & plugins**, choose **Configure** on the AI Assets row and open **Limits**.
2. Set **Images per day**, for example 20, and **Images per request** to 2.
3. For Gemini or Replicate, an instance admin sets **Cost per image (USD)** on the server's **Cost and size** page, so **Settings › AI › Usage** shows costs.
4. To cap all AI spend of the project, images included, set the project's AI budget ([Budgets](../guides/ai/projects.md#budgets)).

The same limit as an agent, after a dry run:

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "ai-assets", "section": "limits",
    "values": { "maxImagesPerDay": 10 }, "dryRun": true
  }
}
```

### Mark every generated image

Set the **Credit line** and the **Tags for generated images** in the project's **Images** page. Each new image gets them, so editors can find AI images in Media.

## FAQ

**Why do the image fields show no Generate tab?**
The chosen provider has no API key yet, or the plugin is off in the project. The **AI assets** page says what is missing.

**Does alt text need the image provider?**
No. Alt text and focal points come from the server's LLM (Server admin › AI), with a model that accepts images. The image provider only makes images.

**Can anyone read our API key?**
No. Keys are stored encrypted and never shown again, not even to admins.

**What happens when the daily limit is reached?**
Generation and edits are refused until midnight UTC. Alt text and focal points do not count toward the limit.

**Can a client project use its own image provider key?**
No. The provider and its key are the server's, like the server's LLM. Each project's images and their cost show in its **Settings › AI › Usage**, so you can bill a client for its share.

## Limitations

- **Not covered:** inpainting with a mask, upscaling, and video.
- **Costs of Gemini and Replicate** are recorded only when you set `costPerImageUsd`.
- **The bulk alt text fill** is on the **AI assets** page, not in Media.

For plugin authors: AI Assets uses only [plugin API 2](../reference/plugin-api/context.md#the-plugin-context) (`ctx.assets`, `ctx.llm`, `ctx.fetch`, `ctx.audit`) and the Studio's [media library extension points](../reference/plugin-api/studio.md#media-actions), so it is a reference for writing a plugin.

## See also

- [Plugins](plugins.md): installing, options, secrets, routes and MCP tools
- [Images and media](../guides/images-and-media.md): the asset document, hotspot and crop, focal-point cropping
- [AI agents](../guides/ai-agents.md): the core AI actions and the server's LLM
- The plugin's [README](../../plugins/ai-assets/README.md) and [manifest](../../plugins/ai-assets/manifest.json)
