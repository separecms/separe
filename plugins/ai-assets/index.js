// AI Assets: generate images into the media library and edit them. Alt text, tags and focal points are the core's
// (the AI actions, src/agent/actions.ts).
// A first-party, optional plugin (not built in): an instance admin installs it in Server admin › Modules & plugins (or lists it in
// separe.config.*), projects enable it under
// Settings → Plugins, and it does nothing until an image provider and its API key are set.
// Docs: docs/extending/ai-assets.md. Identity, options and the listing data live in ./manifest.json; this file adds the code.
// Core coupling: ./lib/core.js.
import { readFileSync } from 'node:fs'
import { fail } from './lib/core.js'
import { PROVIDER_IDS, PROVIDERS, configProblem } from './lib/providers/index.js'
import { ASPECT_RATIOS, STYLE_IDS } from './lib/presets.js'
import { edit, generate, saveCandidate, status, usageHistory } from './lib/service.js'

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
      // without a person (src/ai/runtime/taint.ts). The other tools call the image provider.
      egress: false,
      description: 'The configured image provider and model, what it can do (aspect ratios, styles, negative prompts, edits), the daily image limit, today\'s usage and cost. Call this before generating. Costs over time are in get_ai_usage.',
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
          altText: { type: 'string', description: 'Alt text to store (otherwise write it afterwards with run_agent_action altText)' },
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
  ]
}

export function routes(router, api) {
  const read = (c) => api.context(c) // content:read
  const write = (c) => api.context(c, { permission: 'assets:write' })
  router.get('/:pid/status', (c) => c.json(status(read(c))))
  router.post('/:pid/generate', async (c) => { const ctx = write(c); return c.json(await generate(ctx, await readBody(c))) })
  router.post('/:pid/save', async (c) => { const ctx = write(c); return c.json(await saveCandidate(ctx, await readBody(c))) })
  router.post('/:pid/edit', async (c) => { const ctx = write(c); return c.json(await edit(ctx, await readBody(c))) })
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
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
  /** Agent skills (plugin API 2): served at /v1/skills and as MCP resources where the plugin is on. */
  skills: new URL('./skills/', import.meta.url),
}

export { PROVIDER_IDS }
