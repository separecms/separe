// TES-549: AI tags for images. The server's LLM (Server admin › AI, a model that accepts images) looks at an image and names
// what it shows (subjects, setting, colours, concepts) in a few short tags, in the project's default language. Through
// ctx.llm.vision, so the project's AI governance applies: ai:use, the AI budget, the AI log (plugin:ai-assets).
//
// Suggestions wait in the plugin store (tags:<dataset>:<asset id>) until an editor accepts or dismisses them; the
// project option uploadTags "apply" writes them on the image at once. "suggest" and "apply" also run on every new
// image upload (the onAssetUpload hook schedules a background job per image, as the uploader).
//
// Never: private files (form uploads), images of a private dataset unless the project allows it (settings.ai.privateMedia),
// and no identification of people (no names, no guesses about who someone is, their age, origin, gender, health or mood).
import { fail, coreOf, getDoc, patchAsset, audit, assetFile, canWriteAssets, assertMediaMaySend, mediaAllowed } from './core.js'
import { requireProvider } from './providers/index.js'
import { visionInput } from './image.js'
import { record, requireVision, usageToday } from './service.js'

export const UPLOAD_TAG_MODES = ['off', 'suggest', 'apply']
const MAX_TAG = 40

/** The tag options with defaults (project options uploadTags, maxTags and maxAutoTagsPerDay). */
export function tagSettings(o) {
  const n = typeof o.maxTags === 'number' && Number.isFinite(o.maxTags) ? Math.round(o.maxTags) : 8
  const cap = typeof o.maxAutoTagsPerDay === 'number' && Number.isFinite(o.maxAutoTagsPerDay) ? Math.round(o.maxAutoTagsPerDay) : 200
  return { mode: UPLOAD_TAG_MODES.includes(o.uploadTags) ? o.uploadTags : 'off', maxTags: Math.min(15, Math.max(1, n)), maxAutoTagsPerDay: Math.min(100_000, Math.max(0, cap)) }
}

/** Milliseconds until the next UTC day (the daily cap resets then), plus a minute so the counters have rolled over. */
const untilTomorrow = (now = Date.now()) => { const d = new Date(now); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now + 60_000 }

const storeKey = (pctx, id) => `tags:${pctx.dataset?.name ?? ''}:${id}`

/** A tag as the library keeps it: lower case, one space between words, no "#", at most 40 characters. */
export function cleanTag(t) {
  const s = String(t ?? '').normalize('NFC').replace(/^#+/, '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().toLocaleLowerCase()
  return s.length && s.length <= MAX_TAG && !/^[\d\W_]+$/u.test(s) ? s : ''
}

/** Distinct clean tags, without those the image already has. */
function newTags(list, existing, max) {
  const have = new Set((existing ?? []).map(cleanTag))
  const out = []
  for (const t of Array.isArray(list) ? list : []) {
    const c = cleanTag(t)
    if (c && !have.has(c) && !out.includes(c)) out.push(c)
    if (out.length >= max) break
  }
  return out
}

function languageName(pctx) {
  const st = pctx.project.settings ?? {}
  const id = st.i18n?.defaultLanguage ?? st.i18n?.languages?.[0]?.id ?? 'en'
  const lang = (st.i18n?.languages ?? []).find((l) => l.id === id)
  return { id, name: lang?.title ?? (() => { try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(id) ?? id } catch { return id } })() }
}

const SYSTEM = 'You tag images for a media library so editors can find them by what they show. You never identify people.'

function prompt(n, lang, existing) {
  return [
    `List up to ${n} tags for this image, in ${lang}. Each tag is one to three lower-case words.`,
    'Name what is visible: the main subjects and objects, the setting or place type, the scene or activity, dominant colours, the season or time of day, the style (photo, illustration, diagram) and broad concepts.',
    'Never identify people: no names, no guesses about who someone is, and nothing about their age, ethnicity, gender, health, religion or mood. "person", "people", "crowd", "hands" are fine.',
    'No brand names unless the text in the image shows them plainly. No tags about image quality.',
    existing.length ? `The image already has these tags; do not repeat them: ${existing.join(', ')}.` : '',
  ].filter(Boolean).join('\n')
}

/** The image asset, checked: an image (not SVG) the caller may send. */
function taggableImage(core, pctx, id) {
  if (typeof id !== 'string' || !id) throw fail(400, 'bad_request', 'assetId is required', { hint: 'Image asset ids look like image-<sha1>-<w>x<h>-<ext>; list them with list_assets' })
  const doc = getDoc(core, id)
  if (!doc || doc._type !== 'separe.imageAsset') throw fail(404, 'not_found', `Image asset ${id} not found`, { hint: 'Image asset ids look like image-<sha1>-<w>x<h>-<ext>; list them with list_assets' })
  assertMediaMaySend(pctx, doc)
  if (doc.mimeType === 'image/svg+xml') throw fail(422, 'ai_assets_unsupported', 'Vector images (SVG) are not tagged')
  return doc
}

/**
 * Suggest tags for one image: stored as a suggestion (or written on the image with `apply`). `dryRun` returns the
 * suggestions and stores nothing. Needs assets:write and AI in the project.
 */
export async function suggestTags(pctx, input = {}) {
  requireProvider(pctx.options)
  const core = coreOf(pctx)
  if (!canWriteAssets(core)) throw fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
  const s = tagSettings(pctx.options)
  const asset = taggableImage(core, pctx, input.assetId)
  const vision = requireVision(core)
  const lang = languageName(pctx)
  const existing = (asset.tags ?? []).map(cleanTag).filter(Boolean)
  const image = await visionInput(await assetFile(core, asset))
  let r
  try {
    r = await vision.llm.vision({
      system: SYSTEM, input: prompt(s.maxTags, lang.name, existing),
      jsonSchema: { type: 'object', additionalProperties: false, required: ['tags'], properties: { tags: { type: 'array', items: { type: 'string' } } } },
      images: [{ mediaType: image.mimeType, data: image.data }], maxTokens: 1000,
      instructions: 'none', // tags describe the image; the project's tone rules would distort them (Separe 0.83)
    })
  } catch (e) {
    audit(core, 'plugin.ai-assets.tags', { assetId: asset._id, outcome: 'error', error: e?.code ?? 'error', source: input.source ?? 'request' }, { type: 'asset', id: asset._id })
    throw e
  }
  const tags = newTags(r.output?.tags, existing, s.maxTags)
  const apply = !input.dryRun && (input.apply === true || (input.source === 'upload' && s.mode === 'apply'))
  record(pctx, { tags: 1 })
  if (apply && tags.length) {
    patchAsset(core, asset._id, { tags: [...(asset.tags ?? []), ...tags] })
    pctx.store.delete(storeKey(pctx, asset._id))
  } else if (!input.dryRun) {
    if (tags.length) pctx.store.set(storeKey(pctx, asset._id), { tags, model: r.model ?? vision.model ?? null, at: new Date().toISOString(), source: input.source ?? 'request' })
    else pctx.store.delete(storeKey(pctx, asset._id))
  }
  audit(core, 'plugin.ai-assets.tags', { assetId: asset._id, outcome: 'ok', model: r.model ?? null, count: tags.length, applied: apply, dryRun: !!input.dryRun, source: input.source ?? 'request' }, { type: 'asset', id: asset._id })
  return { assetId: asset._id, suggested: tags, applied: apply && tags.length > 0, tags: apply ? [...(asset.tags ?? []), ...tags] : asset.tags ?? [], dryRun: !!input.dryRun, model: r.model ?? null, language: lang.id }
}

/** The waiting suggestion of an image, or null. Needs content:read. */
export function pendingTags(pctx, assetId) {
  const v = pctx.store.get(storeKey(pctx, String(assetId ?? '')))
  return v && Array.isArray(v.tags) && v.tags.length ? { assetId: String(assetId), ...v } : null
}

/** Images of the dataset with suggestions waiting (newest first). */
export function listPendingTags(pctx, { limit = 50 } = {}) {
  const prefix = `tags:${pctx.dataset?.name ?? ''}:`
  const rows = pctx.store.list(prefix).map((e) => ({ assetId: e.key.slice(prefix.length), ...e.value })).filter((r) => Array.isArray(r.tags) && r.tags.length)
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  const core = coreOf(pctx)
  const out = []
  for (const r of rows) {
    const doc = getDoc(core, r.assetId)
    if (!doc) { pctx.store.delete(`${prefix}${r.assetId}`); continue } // deleted since
    out.push({ assetId: r.assetId, tags: r.tags, model: r.model ?? null, at: r.at ?? null, source: r.source ?? null, asset: { _id: doc._id, url: doc.url ?? null, title: doc.title || doc.originalFilename || doc._id, tags: doc.tags ?? [] } })
    if (out.length >= Math.max(1, Math.min(200, limit))) break
  }
  return { total: rows.length, assets: out }
}

/**
 * Accept suggested tags (all, or `tags`): they are added to the image's tags and leave the suggestion. `dismiss` drops
 * them (all, or `tags`) without writing. Needs assets:write.
 */
export function resolveTags(pctx, input = {}) {
  const core = coreOf(pctx)
  if (!canWriteAssets(core)) throw fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
  const id = String(input.assetId ?? '')
  const doc = getDoc(core, id)
  if (!doc || doc._type !== 'separe.imageAsset') throw fail(404, 'not_found', `Image asset ${id} not found`)
  const pending = pendingTags(pctx, id)?.tags ?? []
  const pick = Array.isArray(input.tags) ? input.tags.map(cleanTag).filter(Boolean) : pending
  const rest = pending.filter((t) => !pick.includes(t))
  let tags = doc.tags ?? []
  if (!input.dismiss) {
    const add = newTags(pick, tags, 50)
    if (add.length) { tags = [...tags, ...add]; patchAsset(core, id, { tags }) }
  }
  const key = storeKey(pctx, id)
  const prev = pctx.store.get(key)
  if (rest.length) pctx.store.set(key, { ...prev, tags: rest })
  else pctx.store.delete(key)
  audit(core, 'plugin.ai-assets.tags', { assetId: id, outcome: input.dismiss ? 'dismissed' : 'accepted', count: pick.length }, { type: 'asset', id })
  return { assetId: id, tags, pending: rest, accepted: input.dismiss ? [] : pick, dismissed: input.dismiss ? pick : [] }
}

/** The onAssetUpload hook: one background job per new raster image while uploadTags is on. */
export function onAssetUpload({ ctx, assets }) {
  if (tagSettings(ctx.options).mode === 'off' || !ctx.dataset) return
  // A private dataset whose media the project does not send: no job (it would only fail with ai_private_media).
  if (!mediaAllowed(ctx)) return
  for (const a of assets) {
    if (a._type !== 'separe.imageAsset' || a.mimeType === 'image/svg+xml' || a.private === true) continue
    try { ctx.jobs.schedule('tags', { assetId: a._id }, { key: `tags:${ctx.dataset.name}:${a._id}` }) } catch (e) {
      // Credentials that cannot schedule (organization and instance tokens): no automatic tags; Suggest tags still works.
      try { ctx.log?.warn?.(`AI tags on upload skipped for ${a._id}: ${e?.code ?? e?.message ?? e}`) } catch { /* no logger */ }
    }
  }
}

/** Errors a retry would not fix: the job fails at once. */
const FINAL = new Set(['ai_assets_not_configured', 'ai_assets_no_vision', 'ai_assets_private_asset', 'ai_private_media', 'ai_assets_unsupported', 'not_found', 'forbidden', 'ai_disabled', 'ai_forbidden', 'ai_budget_exceeded', 'llm_not_configured', 'llm_vision_unavailable', 'module_disabled', 'agent_refused'])

/**
 * The background job: tag one uploaded image (suggest, or apply when uploadTags is "apply"). Waiting is not failing:
 * over the project's daily cap (maxAutoTagsPerDay) the job is deferred to the next UTC day, and over the core's
 * per-project rate for background AI calls (the error carries `defer`) to the next minute; neither counts an attempt.
 */
export function tagJob() {
  return {
    permission: 'assets:write', retries: 2, backoffMs: [60_000, 600_000], timeoutMs: 120_000,
    async run({ ctx, payload }) {
      const s = tagSettings(ctx.options)
      if (s.mode === 'off') return // switched off since
      const used = usageToday(ctx).autoTags
      if (s.maxAutoTagsPerDay && used >= s.maxAutoTagsPerDay) {
        throw Object.assign(fail(429, 'ai_assets_daily_tag_limit', `This project tags at most ${s.maxAutoTagsPerDay} new images a day; the rest wait for tomorrow (UTC)`, {
          hint: 'Raise maxAutoTagsPerDay under Settings › Modules & plugins › AI Assets › Tags, or suggest tags by hand',
        }), { defer: untilTomorrow() })
      }
      // Reserve the slot before the first await: jobs run side by side, and each must see the others' count.
      record(ctx, { autoTags: 1 })
      try { await suggestTags(ctx, { assetId: payload?.assetId, source: 'upload' }) } catch (e) {
        record(ctx, { autoTags: -1 })
        if (FINAL.has(e?.code)) e.retry = false
        throw e
      }
    },
  }
}
