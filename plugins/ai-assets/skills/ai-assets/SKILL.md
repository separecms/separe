---
name: ai-assets
description: Generate images into the media library, write alt text in every project locale, tag images with what they show and set focal points with the AI Assets plugin. Use when a page needs an image that does not exist yet, when images lack alt text or tags, or when crops cut off the subject, in a project where the AI Assets plugin is enabled.
metadata:
  plugin: ai-assets
  audience: server
---

# Images with AI Assets

> **Audience:** server skill of a plugin, for an agent connected to a Separe server over MCP where the plugin is on. Map of skills, packages and agent surfaces: [Ecosystem](../../../../docs/getting-started/ecosystem.md).

For images a page needs, generate them instead of leaving image fields empty. Load the plugin's tools with `…/mcp?toolsets=core,ai-assets`. Guide: [AI Assets](../../../../docs/extending/ai-assets.md).

1. Call `ai_assets_status` once. It tells you the provider, the aspect ratios and styles it supports, whether it takes a `negativePrompt`, what edits it can do, and how many images are left today (`usage.remaining`).
2. Write a concrete prompt: the subject, the setting, the light, the mood, the composition, and the brand colours if you know them. Pick an `aspectRatio` that matches where the image goes: `16:9` for heroes, `1:1` for avatars and cards, `3:2` for articles.
3. Call `ai_assets_generate_image` with `dryRun: true`, and tell the user the estimated cost when it is not 0. Then call it again without `dryRun`. Ask for `n: 1` unless the user wants a choice.
4. Put the returned `imageValue` into the image field with `edit_document`. Keep the field's other keys.
5. Call `ai_assets_describe_image` with the new `assetId`, so every locale gets alt text. It runs the core `altText` action on the server's LLM, so your token needs `ai:use` and `content:write` too; `409 ai_assets_no_vision` means no model in Server admin › AI accepts images. For a library without alt text, call it with `missing: true` and repeat while `remaining` > 0. Costs over time: `get_ai_usage` (feature `plugin:ai-assets`).
6. For heroes and cards that get cropped, call `ai_assets_suggest_hotspot`, so the subject stays in view.
7. For findable images, call `ai_assets_suggest_tags` with the `assetId`. Without `apply` the tags wait for an editor to accept them in Media; pass `apply: true` only when the user asked you to tag. `pending: true` lists images with suggestions waiting. `ai_assets_status` shows `tags.mode`: with `suggest` or `apply`, new uploads are tagged on their own, so do not ask again for them. `403 ai_private_media`: the dataset is private and the project does not send its media; tell the user.
8. `ai_assets_edit_image` makes a variation, removes the background or extends the canvas; the original stays. With `asVersion: true` (and `scope`, like `replace_asset`) the result becomes the image's next version instead of a new image: documents that use it are repointed and the old file stays restorable. Run `dryRun: true` first (no provider call; `version.allowed` says whether the save may run), then `confirm: true`. If the save fails after the image was made, `details.generationId` keeps it for 30 minutes. Edits need `ai:use` when the server has an LLM (`403 ai_forbidden`). Rotating, flipping, cropping and scaling need no AI: use `replace_asset` with `from: { edit }`.

## Rules

- Never put people's real names or trademarks into prompts unless the user asks.
- Tags never identify people; do not add names, ages or origins of people as tags yourself either.
- Respect `ai_assets_daily_limit` (its hint says how many are left) and do not retry it.
- On `ai_assets_rejected`, rephrase once, then ask the user.
- Prompts never reach the audit log: the server stores their length and a hash.
- Generated assets carry `source.name: "ai"`; find them with `*[_type == "separe.imageAsset" && source.name == "ai"]`.
