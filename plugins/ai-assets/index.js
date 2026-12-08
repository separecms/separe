// AI Assets: generate images into the media library, write alt text in every project locale, suggest focal points and
// (TES-549) tag images with what they show, also on upload.
// A first-party, optional plugin (not built in): an instance admin installs it in Server admin › Modules & plugins (or lists it in
// separe.config.*), projects enable it under
// Settings → Plugins, and it does nothing until an image provider and its API key are set.
// Docs: docs/extending/ai-assets.md. Identity, options and the listing data live in ./manifest.json; this file adds the code.
// Core coupling: ./lib/core.js and ./CORE-NEEDS.md.
import { readFileSync } from 'node:fs'
import { fail } from './lib/core.js'
import { PROVIDER_IDS, PROVIDERS, configProblem } from './lib/providers/index.js'
import { ASPECT_RATIOS, STYLE_IDS } from './lib/presets.js'
import { describe, edit, fillMissingAltText, generate, missingAltText, saveCandidate, status, suggestHotspot, usageHistory } from './lib/service.js'
import { listPendingTags, onAssetUpload, pendingTags, resolveTags, suggestTags, tagJob, tagSettings } from './lib/tags.js' // TES-549

export const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

/** The options schema lives in manifest.json (a marketplace reads it without running code); the Studio renders it. */
export const options = manifest.options

const readBody = async (c) => {
  try { const b = await c.req.json(); if (b && typeof b === 'object' && !Array.isArray(b)) return b } catch { /* fall through */ }
  throw fail(400, 'bad_request', 'Send a JSON object body')
}

const ds = { type: 'string', description: 'Dataset (default: the project default dataset)' }
const dryRun = { type: 'boolean', description: 'Check permissions, options and the daily limit and estimate the cost without calling the provider or writing anything' }

export const mcpTools = (tc) => {
  if (configProblem(tc.options)) return [] // off until a provider is configured
  const p = PROVIDERS[tc.options.provider]
  const caps = p.capabilities(tc.options)
  const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  return [
    {
      name: 'ai_assets_status', title: 'AI assets: status',
      // Reads the options and the stored usage only: nothing leaves the server, so a tainted agent run may call it
      // without a person (src/ai/runtime/taint.ts). Every other tool calls the image provider or the server's LLM.
      egress: false,
      description: 'The configured image provider and model, what it can do (aspect ratios, styles, negative prompts, edits), whether the server\'s LLM can describe images (alt text, focal points), the daily image limit, today\'s usage and cost, and the locales alt text is written in. Call this before generating. Costs over time are in get_ai_usage.',
      inputSchema: { type: 'object', properties: { dataset: ds }, additionalProperties: false },
      run: (_a, ctx) => ({ ...status(ctx), history: usageHistory(ctx, 7) }),
    },
    {
      name: 'ai_assets_generate_image', title: 'Generate image', permission: 'assets:write',
      annotations: { ...write, openWorldHint: true },
      description: `Generate image(s) from a prompt with ${p.title} and save them to the media library (source.name "ai", the prompt and model on the asset, a credit line). Returns the assets and a ready "imageValue" for an image field. Each image counts toward the project's daily limit and costs money: run with dryRun first when unsure. Styles: ${STYLE_IDS.join(', ')}. Aspect ratios: ${caps.aspectRatios.join(', ')}.${caps.negativePrompt ? ' negativePrompt is supported.' : ' This provider ignores negativePrompt.'}`,
      inputSchema: {
        type: 'object', required: ['prompt'], additionalProperties: false,
        properties: {
          prompt: { type: 'string', minLength: 3, maxLength: 4000, description: 'What to show: subject, setting, mood, composition, colours' },
          negativePrompt: { type: 'string', maxLength: 1000, description: 'What to avoid (only providers that support it)' },
          style: { type: 'string', enum: STYLE_IDS }, aspectRatio: { type: 'string', enum: caps.aspectRatios },
          n: { type: 'integer', minimum: 1, maximum: Math.min(4, caps.maxN), description: 'How many images (default 1)' },
          title: { type: 'string', description: 'Asset title (default: the prompt)' },
          altText: { type: 'string', description: 'Alt text to store (otherwise describe the image afterwards with ai_assets_describe_image)' },
          dryRun, dataset: ds,
        },
      },
      sensitiveArgs: ['prompt', 'negativePrompt'], // plugin API 2: kept out of the MCP audit log (length + hash only)
      run: (a, ctx) => generate(ctx, { ...a, save: true }),
    },
    {
      name: 'ai_assets_edit_image', title: 'Edit image with AI', permission: 'assets:write',
      // TES-547: with asVersion it replaces the image in its documents, like replace_asset: destructive, and confirm: true.
      annotations: { ...write, destructiveHint: true, openWorldHint: true },
      confirmFor: (a) => a.asVersion === true,
      description: `Make a new image from an existing image asset and save it to the media library (the original is kept). Operations ${p.title} supports: ${caps.edit.join(', ') || 'none'}. variation = a similar image (optional prompt), remove-background = transparent PNG, extend = outpaint the canvas to aspectRatio. Counts toward the daily limit. asVersion: true saves the result as the image's next version instead (like replace_asset: every document that uses it is repointed, scope "all" also published documents, "drafts" only drafts; the old file stays in its versions). Images of a private dataset are sent only when the project allows it (settings.ai.privateMedia).`,
      inputSchema: {
        type: 'object', required: ['assetId', 'operation'], additionalProperties: false,
        properties: {
          assetId: { type: 'string' }, operation: { type: 'string', enum: ['variation', 'remove-background', 'extend'] },
          prompt: { type: 'string', maxLength: 4000 }, aspectRatio: { type: 'string', enum: ASPECT_RATIOS, description: 'Required for extend' },
          asVersion: { type: 'boolean', description: 'Save the result as the next version of assetId (TES-547) instead of a new image' },
          scope: { type: 'string', enum: ['all', 'drafts'], description: 'With asVersion: which documents to update (default all; needs content:publish when published documents use the image)' },
          dryRun, dataset: ds,
        },
      },
      sensitiveArgs: ['prompt'],
      run: async (a, ctx) => {
        const { confirm: _c, ...args } = a
        if (!args.asVersion) return edit(ctx, { ...args, save: true })
        const r = await edit(ctx, { ...args, save: false })
        if (r.dryRun) return r
        try {
          return { ...(await saveCandidate(ctx, { generationId: r.generationId, index: 0, replace: true, scope: args.scope })), operation: args.operation, model: r.model, costUsd: r.costUsd, usage: r.usage }
        } catch (e) {
          // The provider was paid: the result stays a candidate for 30 minutes, to save as a new image or retry.
          throw fail(e?.status ?? 500, e?.code ?? 'ai_assets_save_failed', `The edit was made but not saved as a new version: ${e?.message ?? e}`, {
            details: { ...(e?.details && typeof e.details === 'object' ? e.details : {}), generationId: r.generationId, expiresAt: r.expiresAt },
            hint: `${e?.hint ? `${e.hint}. ` : ''}The result is kept for 30 minutes: save it with POST /plugins/ai-assets/<project>/save { generationId, index: 0 } (a new image) or { …, replace: true, scope: "drafts" }`,
          })
        }
      },
    },
    {
      name: 'ai_assets_describe_image', title: 'Describe image (alt text)', permission: 'assets:write',
      annotations: { ...write, idempotentHint: true, openWorldHint: true },
      description: 'Write alt text for image assets in every project locale (altText for the default locale, altTextI18n for the others) with the core altText action on the server\'s LLM (one call per locale; the caller also needs ai:use and content:write, and the project\'s AI budget applies). Only locales without alt text are written unless overwrite is true. Pass assetId for one image, or missing: true to fill images that lack alt text (up to limit per call; call again while remaining > 0). dryRun returns the suggestions without writing.',
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          assetId: { type: 'string' }, missing: { type: 'boolean', description: 'Fill images that lack alt text (ignores assetId)' },
          limit: { type: 'integer', minimum: 1, maximum: 25, description: 'With missing: images per call (default 10)' },
          locales: { type: 'array', items: { type: 'string' }, description: 'Only these locales (default: all project locales)' },
          overwrite: { type: 'boolean' },
          instruction: { type: 'string', maxLength: 500, description: 'Context for the writer, e.g. "the person is our CEO, Jana Novak"' }, dryRun, dataset: ds,
        },
      },
      sensitiveArgs: ['instruction'],
      run: (a, ctx) => (a.missing ? fillMissingAltText(ctx, a) : a.assetId ? describe(ctx, a) : Promise.reject(fail(400, 'bad_request', 'Pass assetId, or missing: true'))),
    },
    {
      name: 'ai_assets_suggest_tags', title: 'Suggest image tags', permission: 'assets:write',
      annotations: { ...write, openWorldHint: true },
      description: `Name what an image asset shows (subjects, setting, colours, concepts) in up to ${tagSettings(tc.options).maxTags} short tags in the project's default language, with the server's LLM (a model that accepts images; the caller needs ai:use and the project's AI budget applies). `
        + 'People are never identified: no names, ages, origins or moods. Without apply the tags wait as a suggestion that an editor accepts in Media (or pass apply: true to add them to the image\'s tags now); dryRun returns them and stores nothing. '
        + `Pass pending: true (without assetId) to list images with suggestions waiting. New uploads get suggestions on their own when the project option uploadTags is "suggest" or "apply" (now "${tagSettings(tc.options).mode}"). Images of a private dataset are sent only when the project allows it (settings.ai.privateMedia).`,
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          assetId: { type: 'string' }, apply: { type: 'boolean', description: 'Add the tags to the image now instead of suggesting them' },
          pending: { type: 'boolean', description: 'List images with suggestions waiting (no AI call)' }, limit: { type: 'integer', minimum: 1, maximum: 200, description: 'With pending: how many (default 50)' },
          dryRun, dataset: ds,
        },
      },
      run: (a, ctx) => (a.pending ? listPendingTags(ctx, { limit: a.limit ?? 50 }) : a.assetId ? suggestTags(ctx, a) : Promise.reject(fail(400, 'bad_request', 'Pass assetId, or pending: true'))),
    },
    {
      name: 'ai_assets_suggest_hotspot', title: 'Suggest focal point', permission: 'assets:write',
      annotations: { ...write, idempotentHint: true, openWorldHint: false },
      description: 'Find the subject of an image asset and save it as the asset\'s default hotspot (focal point). Image fields without their own hotspot and the focal-point crop (crop=focalpoint) use it. method: ai (the server\'s LLM, when it accepts images), saliency (local colour contrast, free) or auto. dryRun returns the hotspot without saving.',
      inputSchema: { type: 'object', required: ['assetId'], additionalProperties: false, properties: { assetId: { type: 'string' }, method: { type: 'string', enum: ['auto', 'ai', 'saliency'] }, dryRun, dataset: ds } },
      run: (a, ctx) => suggestHotspot(ctx, a),
    },
  ]
}

export function routes(router, api) {
  const read = (c) => api.context(c) // content:read
  const write = (c) => api.context(c, { permission: 'assets:write' })
  router.get('/:pid/status', (c) => c.json(status(read(c))))
  router.get('/:pid/missing-alt', (c) => c.json(missingAltText(read(c), { limit: Number(c.req.query('limit') ?? 50) || 50 })))
  router.post('/:pid/generate', async (c) => { const ctx = write(c); return c.json(await generate(ctx, await readBody(c))) })
  router.post('/:pid/save', async (c) => { const ctx = write(c); return c.json(await saveCandidate(ctx, await readBody(c))) })
  router.post('/:pid/edit', async (c) => { const ctx = write(c); return c.json(await edit(ctx, await readBody(c))) })
  router.post('/:pid/describe', async (c) => { const ctx = write(c); return c.json(await describe(ctx, await readBody(c))) })
  router.post('/:pid/describe/missing', async (c) => { const ctx = write(c); return c.json(await fillMissingAltText(ctx, await readBody(c))) })
  router.post('/:pid/hotspot', async (c) => { const ctx = write(c); return c.json(await suggestHotspot(ctx, await readBody(c))) })
  // TES-549: AI tags. GET: the waiting suggestion of one image (?assetId=) or the review list; POST: suggest (apply,
  // dryRun); accept / dismiss: resolve a suggestion.
  router.get('/:pid/tags', (c) => { const ctx = read(c); const id = c.req.query('assetId'); return c.json(id ? { suggestion: pendingTags(ctx, id) } : listPendingTags(ctx, { limit: Number(c.req.query('limit') ?? 50) || 50 })) })
  router.post('/:pid/tags', async (c) => { const ctx = write(c); return c.json(await suggestTags(ctx, await readBody(c))) })
  router.post('/:pid/tags/accept', async (c) => { const ctx = write(c); return c.json(resolveTags(ctx, await readBody(c))) })
  router.post('/:pid/tags/dismiss', async (c) => { const ctx = write(c); return c.json(resolveTags(ctx, { ...(await readBody(c)), dismiss: true })) })
}

export default {
  name: manifest.name,
  version: manifest.version,
  title: manifest.title,
  description: manifest.description,
  // The manifest itself too, so its settings screens and `about` apply however the plugin is loaded (a path or the imported object).
  manifest,
  options,
  routes,
  mcpTools,
  // TES-549: new images get AI tag suggestions (or tags) in the background while the project option uploadTags is on.
  hooks: { onAssetUpload },
  jobs: { tags: tagJob() },
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
  /** Agent skills (plugin API 2): served at /v1/skills and as MCP resources where the plugin is on. */
  skills: new URL('./skills/', import.meta.url),
}

export { PROVIDER_IDS }
