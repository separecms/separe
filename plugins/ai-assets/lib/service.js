// The AI Assets operations. Routes (Studio) and MCP tools (agents) call the same functions with a plugin context, so
// permissions, limits, validation, cost accounting and the audit log are identical on both paths.
import { randomUUID } from 'node:crypto'
import { fail, coreOf, coreLlm, uploadImage, getDoc, patchAsset, query, assetFile, audit, promptPreview, actorKey, canWriteAssets, assertMediaMaySend, mediaAllowed } from './core.js'
import { PROVIDERS, configProblem, providerEnv, requireProvider, selectedProvider } from './providers/index.js'
import { ASPECT_RATIOS, STYLE_IDS, STYLE_PRESETS, openAiCost, stabilityCost, round } from './presets.js'
import { openAiSize } from './providers/openai.js'
import { saliencyHotspot, editInput, previewDataUrl, probe, validateHotspot, visionInput } from './image.js'
import { tagSettings } from './tags.js' // TES-549

const MB = 1024 * 1024
const CANDIDATE_TTL_MS = 30 * 60_000
const MAX_CANDIDATE_SETS = 64
const MAX_PROMPT = 4000
const EDIT_OPS = ['variation', 'remove-background', 'extend']

// ------------------------------------------------------------------------------------------------ options & limits

/** Option values with defaults applied (the runtime already merged field defaults, instance and project options). */
export function settings(o) {
  const num = (v, d, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d)
  return {
    maxImagesPerDay: num(o.maxImagesPerDay, 50, 0, 100_000),
    maxCandidates: Math.round(num(o.maxCandidates, 4, 1, 4)),
    maxBytes: Math.round(num(o.maxDownloadMb, 20, 1, 50) * MB),
    perLocaleAltText: o.perLocaleAltText !== false,
    storePrompt: o.storePrompt !== false,
    creditLine: typeof o.creditLine === 'string' ? o.creditLine : 'AI-generated ({model})',
    tags: Array.isArray(o.tags) ? o.tags.filter((t) => typeof t === 'string' && t.trim()).slice(0, 10) : ['ai-generated'],
    defaultStyle: STYLE_IDS.includes(o.defaultStyle) ? o.defaultStyle : 'none',
    costPerImageUsd: typeof o.costPerImageUsd === 'number' && o.costPerImageUsd >= 0 ? o.costPerImageUsd : null,
  }
}

const today = () => new Date().toISOString().slice(0, 10)
/** projectId:day → images reserved by requests still running (so parallel requests cannot overshoot the limit). */
const reserved = new Map()

/** Today's usage of a project (stored per UTC day in the plugin store). */
export function usageToday(pctx) {
  const s = settings(pctx.options)
  const u = pctx.store.get(`usage:${today()}`) ?? {}
  const images = u.images ?? 0
  const pending = reserved.get(`${pctx.project.id}:${today()}`) ?? 0
  return {
    date: today(), images, costUsd: round(u.costUsd ?? 0), descriptions: u.descriptions ?? 0, hotspots: u.hotspots ?? 0, tags: u.tags ?? 0, autoTags: u.autoTags ?? 0,
    limit: s.maxImagesPerDay || null, remaining: s.maxImagesPerDay ? Math.max(0, s.maxImagesPerDay - images - pending) : null,
  }
}

function reserve(pctx, n) {
  const s = settings(pctx.options)
  const key = `${pctx.project.id}:${today()}`
  const u = usageToday(pctx)
  if (s.maxImagesPerDay && u.images + (reserved.get(key) ?? 0) + n > s.maxImagesPerDay) {
    throw fail(429, 'ai_assets_daily_limit', `This project may generate ${s.maxImagesPerDay} images a day; ${u.remaining} left today`, {
      details: { limit: s.maxImagesPerDay, used: u.images, remaining: u.remaining, requested: n, resetsAt: `${today()}T24:00:00Z` },
      hint: u.remaining ? `Ask for at most ${u.remaining} image(s), or raise maxImagesPerDay under Settings › Modules & plugins › AI Assets` : 'Try again tomorrow (UTC), or raise maxImagesPerDay under Settings › Modules & plugins › AI Assets',
    })
  }
  reserved.set(key, (reserved.get(key) ?? 0) + n)
  let done = false
  return () => { if (done) return; done = true; const v = (reserved.get(key) ?? n) - n; if (v > 0) reserved.set(key, v); else reserved.delete(key) }
}

export function record(pctx, add) {
  const key = `usage:${today()}`
  const u = pctx.store.get(key) ?? {}
  const next = { ...u }
  for (const [k, v] of Object.entries(add)) next[k] = round((u[k] ?? 0) + (v ?? 0))
  pctx.store.set(key, next)
  // Keep 60 days of history.
  const cutoff = new Date(Date.now() - 60 * 86_400_000).toISOString().slice(0, 10)
  for (const e of pctx.store.list('usage:')) if (e.key.slice(6) < cutoff) pctx.store.delete(e.key)
}

/** Usage per day for the last `days` days (oldest first): ai_assets_status' short history. Costs are in Settings › AI › Activity. */
export function usageHistory(pctx, days = 30) {
  const out = []
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)
    const u = pctx.store.get(`usage:${d}`) ?? {}
    out.push({ date: d, images: u.images ?? 0, costUsd: round(u.costUsd ?? 0), descriptions: u.descriptions ?? 0, tags: u.tags ?? 0 })
  }
  return out
}

// ------------------------------------------------------------------------------------------------ status

/** What the Studio and agents need to know. Never contains option values (keys stay on the server). */
export function status(pctx) {
  const o = pctx.options
  const s = settings(o)
  const problem = configProblem(o)
  const p = selectedProvider(o)
  const vision = visionFor(pctx)
  return {
    configured: !problem,
    problem: problem ? { code: problem.code, message: problem.message, hint: problem.hint } : null,
    provider: p ? { id: p.id, title: p.title, model: p.model(o), capabilities: p.capabilities(o), docs: p.docs } : null,
    providers: Object.values(PROVIDERS).filter((x) => x.id !== 'mock' || o.provider === 'mock').map((x) => ({ id: x.id, title: x.title, keySet: x.secret ? !!o[x.secret] : true })),
    vision: { available: !!vision, source: vision ? 'core' : null, model: vision?.model ?? null, ...(vision ? {} : { reason: noVisionReason(pctx).message }) },
    hotspot: { methods: vision ? ['ai', 'saliency'] : ['saliency'] },
    limits: { maxImagesPerDay: s.maxImagesPerDay || null, maxCandidates: Math.min(s.maxCandidates, p?.capabilities(o).maxN ?? 4) },
    usage: usageToday(pctx),
    styles: STYLE_PRESETS.map(({ id, title }) => ({ id, title })),
    defaultStyle: s.defaultStyle,
    aspectRatios: p?.capabilities(o).aspectRatios ?? ASPECT_RATIOS,
    locales: localesOf(pctx, s),
    canWrite: pctx.dataset && typeof pctx.can === 'function' ? canWriteAssets(pctx) : false,
    // TES-547: the Studio's "Edit with AI": a provider that edits, a person who may use AI (ai:use), and media the
    // project may send (a private dataset only with settings.ai.privateMedia).
    edit: editAvailability(pctx, p, o),
    // TES-549: may AI send this dataset's images (alt text, AI focal points, edits, tags)? And what new uploads get.
    media: { allowed: mediaAllowed(pctx), privateDataset: pctx.dataset?.visibility === 'private' },
    tags: { ...tagSettings(o), available: !!vision, privateDataset: pctx.dataset?.visibility === 'private', allowed: mediaAllowed(pctx) },
  }
}

function editAvailability(pctx, p, o) {
  const operations = p ? p.capabilities(o).edit : []
  const refusal = aiEditRefusal(pctx)
  const reason = !operations.length ? 'The image provider cannot edit images' : refusal ? refusal.message
    : !mediaAllowed(pctx) ? `Dataset "${pctx.dataset.name}" is private: AI does not send its files. A project admin allows it in Settings › AI › Access.` : null
  return { available: !reason, operations, canUseAi: !refusal, privateDataset: pctx.dataset?.visibility === 'private', reason }
}

/**
 * TES-547: who may edit images with AI, the same rule for the Studio (status.edit) and the server (edit and the MCP
 * tool). Never while the project's AI module is off. With an LLM in Server admin › AI, the caller needs ai:use (the project's
 * AI roles); a server without an LLM has no ai:use at all, so there assets:write is enough, as before 0.82.
 * Returns the refusal (an error to throw) or null.
 */
export function aiEditRefusal(pctx) {
  if (!pctx.dataset || typeof pctx.can !== 'function') return fail(403, 'forbidden', 'AI edits need a dataset and a signed-in caller')
  if (pctx.project?.modules?.ai === false) {
    return fail(403, 'ai_disabled', 'AI is switched off in this project', { hint: 'A project admin turns the AI module on in Settings › Modules & plugins' })
  }
  const hasLlm = pctx.llm?.model != null || pctx.llm?.provider != null
  if (hasLlm ? pctx.can('ai:use') : canWriteAssets(pctx)) return null
  return hasLlm
    ? fail(403, 'ai_forbidden', 'You may not use AI in this project (the Use AI permission)', { details: { required: 'ai:use' }, hint: 'A project admin adds your role to Settings › AI › Access, or gives the token ai:use' })
    : fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
}

function localesOf(pctx, s) {
  const st = pctx.project.settings ?? {}
  const all = (st.i18n?.languages ?? []).map((l) => l.id)
  const def = st.i18n?.defaultLanguage ?? all[0] ?? 'en'
  return s.perLocaleAltText ? [def, ...all.filter((l) => l !== def)] : [def]
}

// ------------------------------------------------------------------------------------------------ generation

function checkPrompt(prompt, required = true) {
  if (prompt === undefined || prompt === null || prompt === '') {
    if (required) throw fail(400, 'bad_request', 'prompt is required', { hint: 'Describe the image: subject, setting, mood, composition' })
    return ''
  }
  if (typeof prompt !== 'string') throw fail(400, 'bad_request', 'prompt must be a string')
  const t = prompt.trim()
  if (required && t.length < 3) throw fail(400, 'bad_request', 'The prompt is too short', { hint: 'Describe the image in a sentence' })
  if (t.length > MAX_PROMPT) throw fail(400, 'bad_request', `The prompt is longer than ${MAX_PROMPT} characters`)
  return t
}

function generationRequest(input, o, p) {
  const s = settings(o)
  const caps = p.capabilities(o)
  const prompt = checkPrompt(input.prompt)
  const negativePrompt = input.negativePrompt ? checkPrompt(input.negativePrompt, false).slice(0, 1000) : ''
  const style = input.style ?? s.defaultStyle
  if (!STYLE_IDS.includes(style)) throw fail(400, 'bad_request', `Unknown style "${style}"`, { hint: `Styles: ${STYLE_IDS.join(', ')}` })
  const aspectRatio = input.aspectRatio ?? '1:1'
  if (!caps.aspectRatios.includes(aspectRatio)) throw fail(400, 'bad_request', `Unsupported aspect ratio "${aspectRatio}"`, { hint: `Aspect ratios: ${caps.aspectRatios.join(', ')}` })
  const maxN = Math.min(s.maxCandidates, caps.maxN)
  const n = input.n ?? 1
  if (!Number.isInteger(n) || n < 1 || n > maxN) throw fail(400, 'bad_request', `n must be a whole number from 1 to ${maxN}`)
  return { prompt, negativePrompt, style, aspectRatio, n }
}

function estimate(p, o, req, op) {
  const s = settings(o)
  if (s.costPerImageUsd !== null) return round(s.costPerImageUsd * req.n)
  if (p.id === 'mock') return 0
  if (p.id === 'openai') return openAiCost(p.model(o), o.quality || 'medium', openAiSize(p.model(o), req.aspectRatio ?? '1:1'), req.n)
  if (p.id === 'stability') {
    if (op === 'remove-background') return stabilityCost('remove-background')
    if (op === 'extend') return stabilityCost('outpaint')
    if (op === 'variation') return stabilityCost('ultra')
    const m = p.model(o)
    return stabilityCost(m.startsWith('sd3') ? m : m === 'ultra' ? 'ultra' : 'core', req.n)
  }
  return null
}

const candidates = new Map()
function sweep() {
  const now = Date.now()
  for (const [id, c] of candidates) if (now - c.at > CANDIDATE_TTL_MS) candidates.delete(id)
  while (candidates.size > MAX_CANDIDATE_SETS) candidates.delete(candidates.keys().next().value)
}

/** Check, call the provider, account and audit. Returns the images with their metadata (nothing saved yet). */
async function runProvider(pctx, kind, n, call, auditBase) {
  const core = coreOf(pctx)
  if (!canWriteAssets(core)) throw fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
  const release = reserve(pctx, n)
  let result
  try {
    result = await call()
  } catch (e) {
    release()
    audit(core, `plugin.ai-assets.${kind}`, { ...auditBase, outcome: 'error', error: e?.code ?? 'error' })
    report(pctx, { kind, provider: auditBase.provider, model: auditBase.model, status: 'error', errorCode: e?.code ?? 'error', count: 0 })
    throw e
  }
  const s = settings(pctx.options)
  const images = []
  for (const img of (result.images ?? []).slice(0, n)) {
    if (!img?.bytes || img.bytes.byteLength > s.maxBytes) { release(); throw fail(413, 'ai_assets_result_too_large', `A result is larger than ${Math.round(s.maxBytes / MB)} MB`) }
    const dims = await probe(Buffer.from(img.bytes)).catch(() => null)
    if (!dims) { release(); throw fail(502, 'ai_assets_bad_response', 'The provider returned an image that cannot be decoded') }
    images.push({ ...img, ...dims })
  }
  const costUsd = s.costPerImageUsd !== null ? round(s.costPerImageUsd * images.length) : result.costUsd ?? null
  record(pctx, { images: images.length, costUsd: costUsd ?? 0, calls: 1 })
  report(pctx, { kind, provider: auditBase.provider, model: result.model, costUsd, count: images.length })
  release()
  audit(core, `plugin.ai-assets.${kind}`, { ...auditBase, outcome: 'ok', model: result.model, images: images.length, costUsd, costKnown: costUsd !== null, usage: result.usage })
  return { core, result, images, costUsd }
}

/**
 * TES-517 (C5): every image the provider made is a row of the project's AI log (ctx.llm.record), so Settings › AI ›
 * Usage is the one place for AI usage and cost, and the project's AI budget counts it. Logging never breaks a call.
 */
function report(pctx, e) {
  try { pctx.llm?.record?.({ ...e, kind: e.kind === 'generate' ? 'image' : `image-${e.kind}` }) } catch { /* the AI log is best effort here */ }
}

const titleOf = (prompt) => { const t = String(prompt).replace(/\s+/g, ' ').trim(); return t.length > 80 ? `${t.slice(0, 79)}…` : t }
const fileOf = (prompt, ext = 'png') => `ai-${String(prompt).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'image'}.${ext}`

async function saveImage(pctx, core, img, meta) {
  const s = settings(pctx.options)
  const ext = img.mimeType === 'image/jpeg' ? 'jpg' : img.mimeType === 'image/webp' ? 'webp' : 'png'
  const up = await uploadImage(core, img.bytes, { filename: fileOf(meta.title || meta.prompt, ext), title: meta.title, altText: meta.altText })
  const doc = up.document
  // Identical bytes deduplicate to the existing asset: only label it when it is ours (never relabel a human upload).
  if (!up.deduplicated || doc.source?.name === 'ai') {
    const set = {
      title: meta.title || doc.title || '',
      source: { name: 'ai', id: meta.sourceId, model: meta.model, ...(s.storePrompt && meta.prompt ? { prompt: meta.prompt } : {}) },
      creditLine: s.creditLine.replace(/\{model\}/g, meta.model ?? '').replace(/\{provider\}/g, meta.providerTitle ?? '').trim(),
      tags: [...new Set([...(doc.tags ?? []), ...s.tags])],
      ...(meta.altText ? { altText: meta.altText } : {}),
    }
    patchAsset(core, doc._id, set)
  }
  const saved = getDoc(core, doc._id) ?? doc
  return { asset: summary(saved), deduplicated: !!up.deduplicated, imageValue: { _type: 'image', asset: { _type: 'reference', _ref: saved._id }, ...(meta.altText ? { alt: meta.altText } : {}) } }
}

const summary = (d) => ({
  _id: d._id, _type: d._type, url: d.url ?? null, title: d.title ?? '', altText: d.altText ?? '', altTextI18n: d.altTextI18n ?? {}, creditLine: d.creditLine ?? '',
  source: d.source ?? null, hotspot: d.hotspot ?? null, mimeType: d.mimeType, width: d.metadata?.dimensions?.width, height: d.metadata?.dimensions?.height,
})

/**
 * Generate images. `save: true` stores every result in the media library; otherwise the results wait (30 minutes) as
 * candidates for `saveCandidate` and the response carries small previews. `dryRun` checks everything and estimates the
 * cost without calling the provider.
 */
export async function generate(pctx, input = {}) {
  const o = pctx.options
  const p = requireProvider(o)
  const req = generationRequest(input, o, p)
  const caps = p.capabilities(o)
  const base = {
    provider: p.id, model: p.model(o), n: req.n, aspectRatio: req.aspectRatio, style: req.style,
    negativePromptApplied: !!req.negativePrompt && caps.negativePrompt, estimatedCostUsd: estimate(p, o, req),
  }
  if (input.dryRun) {
    const core = coreOf(pctx)
    if (!canWriteAssets(core)) throw fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
    const u = usageToday(pctx)
    const fits = !u.limit || u.remaining >= req.n
    return { dryRun: true, ...base, usage: u, wouldExceedDailyLimit: !fits, message: fits ? `Would generate ${req.n} image(s) with ${p.title}${base.estimatedCostUsd !== null ? ` for about $${base.estimatedCostUsd}` : ''}` : 'This would exceed the daily limit' }
  }
  const env = providerEnv(p, o, { maxBytes: settings(o).maxBytes, fetch: pctx.fetch })
  const { core, result, images, costUsd } = await runProvider(pctx, 'generate', req.n, () => p.generate({ ...req, negativePrompt: caps.negativePrompt ? req.negativePrompt : '' }, env),
    { provider: p.id, n: req.n, aspectRatio: req.aspectRatio, style: req.style, ...promptPreview(req.prompt), save: !!input.save })
  const meta = { prompt: req.prompt, model: result.model, providerTitle: p.title, title: input.title || titleOf(req.prompt), altText: typeof input.altText === 'string' ? input.altText.trim().slice(0, 1000) : '' }
  const out = { ...base, model: result.model, costUsd, negativePromptApplied: !!result.negativePromptApplied, usage: usageToday(pctx) }
  return deliver(pctx, core, images, meta, input.save, out, `${p.id}:gen`)
}

async function deliver(pctx, core, images, meta, save, out, sourcePrefix) {
  const id = randomUUID()
  if (save) {
    const assets = []
    for (const img of images) assets.push(await saveImage(pctx, core, img, { ...meta, sourceId: `${sourcePrefix}:${id}` }))
    return { ...out, saved: true, assets }
  }
  sweep()
  candidates.set(id, { at: Date.now(), projectId: pctx.project.id, dataset: pctx.dataset.name, actor: actorKey(core), images, meta, sourcePrefix, saved: new Map() })
  const list = []
  for (let i = 0; i < images.length; i++) list.push({ index: i, width: images[i].width, height: images[i].height, mimeType: images[i].mimeType, preview: await previewDataUrl(Buffer.from(images[i].bytes)) })
  return { ...out, saved: false, generationId: id, expiresAt: new Date(Date.now() + CANDIDATE_TTL_MS).toISOString(), candidates: list }
}

/** Save one candidate of a generation to the media library. Only the person (or token) who generated it can. */
export async function saveCandidate(pctx, input = {}) {
  const core = coreOf(pctx)
  if (!canWriteAssets(core)) throw fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
  sweep()
  const c = typeof input.generationId === 'string' ? candidates.get(input.generationId) : undefined
  if (!c || c.projectId !== pctx.project.id || c.dataset !== pctx.dataset.name || c.actor !== actorKey(core)) {
    throw fail(404, 'ai_assets_generation_expired', 'This generation is unknown or has expired', { hint: 'Results are kept for 30 minutes; generate again' })
  }
  const i = input.index ?? 0
  if (!Number.isInteger(i) || !c.images[i]) throw fail(400, 'bad_request', `index must be 0–${c.images.length - 1}`)
  if (input.replace === true) return saveAsVersion(pctx, core, c, i, input)
  if (c.saved.has(i)) return c.saved.get(i)
  const meta = { ...c.meta, ...(typeof input.title === 'string' && input.title.trim() ? { title: input.title.trim().slice(0, 300) } : {}), ...(typeof input.altText === 'string' ? { altText: input.altText.trim().slice(0, 1000) } : {}) }
  const r = await saveImage(pctx, core, c.images[i], { ...meta, sourceId: `${c.sourcePrefix}:${input.generationId}` })
  c.saved.set(i, r)
  audit(core, 'plugin.ai-assets.save', { generationId: input.generationId, index: i, assetId: r.asset._id }, { type: 'asset', id: r.asset._id })
  return r
}

/**
 * TES-547: save an edit's result as the next version of the image it was made from, through the media library's replace
 * (ctx.assets.replace): every document that uses the image is repointed (scope "all", the default, also published
 * documents and needs content:publish; "drafts" only drafts), the metadata is kept, and the old file stays as an earlier
 * version. dryRun returns the documents it would touch.
 */
async function saveAsVersion(pctx, core, c, i, input) {
  const sourceId = c.meta.sourceAssetId
  if (!sourceId) throw fail(400, 'bad_request', 'Only the result of an edit can be saved as a new version', { hint: 'Save a generated image with replace: false (a new image in the library)' })
  if (input.scope !== undefined && input.scope !== 'all' && input.scope !== 'drafts') throw fail(400, 'bad_request', 'scope must be "all" or "drafts"')
  if (typeof core.assets.replace !== 'function') throw fail(500, 'ai_assets_core_unavailable', 'This server cannot save a new version for a plugin', { hint: 'Update Separe (ctx.assets.replace, 0.82)' })
  const img = c.images[i]
  const original = getDoc(core, sourceId)
  if (!original) throw fail(404, 'not_found', `Image asset ${sourceId} not found`, { hint: 'It was deleted or replaced since the edit; save the result as a new image instead' })
  const ext = img.mimeType === 'image/jpeg' ? 'jpg' : img.mimeType === 'image/webp' ? 'webp' : 'png'
  const base = String(original.originalFilename || 'image').replace(/\.[a-z0-9]+$/i, '')
  const r = await core.assets.replace(sourceId, img.bytes, { scope: input.scope ?? 'all', dryRun: input.dryRun === true, filename: `${base}.${ext}` })
  if (r.dryRun) return { ...r, replace: true }
  // The new version keeps the image's metadata; it records where it came from when the image had no source of its own.
  if (!original.source && r.newId) {
    try { patchAsset(core, r.newId, { source: { name: 'ai', id: `${c.sourcePrefix}:${input.generationId}`, model: c.meta.model, ...(settings(pctx.options).storePrompt && c.meta.prompt ? { prompt: c.meta.prompt } : {}) } }) } catch { /* provenance is best effort */ }
  }
  audit(core, 'plugin.ai-assets.save', { generationId: input.generationId, index: i, assetId: r.newId, replaces: sourceId, scope: r.scope, operation: c.meta.operation }, { type: 'asset', id: r.newId })
  const saved = getDoc(core, r.newId) ?? r.asset
  return { ...r, replace: true, asset: saved ? summary(saved) : null }
}

// ------------------------------------------------------------------------------------------------ edits

/** A new image from an existing one: a variation, the background removed, or the canvas extended to an aspect ratio. */
export async function edit(pctx, input = {}) {
  const o = pctx.options
  const p = requireProvider(o)
  const core = coreOf(pctx)
  const op = input.operation
  if (!EDIT_OPS.includes(op)) throw fail(400, 'bad_request', `operation must be one of ${EDIT_OPS.join(', ')}`)
  const caps = p.capabilities(o)
  if (!caps.edit.includes(op) || !p.edit) {
    const who = Object.values(PROVIDERS).filter((x) => x.id !== 'mock' && x.capabilities(o).edit.includes(op)).map((x) => x.title)
    throw fail(422, 'ai_assets_unsupported', `${p.title} cannot do "${op}"`, { hint: who.length ? `Providers that can: ${who.join(', ')}` : undefined })
  }
  if (op === 'extend' && !ASPECT_RATIOS.includes(input.aspectRatio)) throw fail(400, 'bad_request', 'extend needs an aspectRatio', { hint: `Aspect ratios: ${ASPECT_RATIOS.join(', ')}` })
  const prompt = checkPrompt(input.prompt, false)
  const refusal = aiEditRefusal(pctx) // TES-547: ai:use on the server, not only in the Studio
  if (refusal) throw refusal
  const asset = imageAsset(core, input.assetId)
  const req = { n: 1, aspectRatio: input.aspectRatio }
  const base = { provider: p.id, model: p.model(o), operation: op, assetId: asset._id, estimatedCostUsd: estimate(p, o, req, op) }
  if (!canWriteAssets(core)) throw fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
  // asVersion (TES-547): what the save would touch, checked before the provider is paid (documents, publish, current file).
  const version = input.asVersion === true ? await core.assets.replace(asset._id, null, { scope: input.scope === 'drafts' ? 'drafts' : 'all', dryRun: true }) : null
  if (input.dryRun) return { dryRun: true, ...base, usage: usageToday(pctx), ...(version ? { asVersion: true, version } : {}) }
  if (version && !version.allowed) throw fail(403, 'forbidden', `Saving it as a new version needs ${version.required}`, { details: { required: version.required, documents: version.denied }, hint: version.hint })
  const image = await editInput(await assetFile(core, asset))
  const env = providerEnv(p, o, { maxBytes: settings(o).maxBytes, fetch: pctx.fetch })
  const { result, images, costUsd } = await runProvider(pctx, 'edit', 1, () => p.edit({ operation: op, image, prompt, aspectRatio: input.aspectRatio }, env),
    { provider: p.id, operation: op, assetId: asset._id, ...(prompt ? promptPreview(prompt) : {}) })
  const label = { variation: 'variation', 'remove-background': 'background removed', extend: `extended to ${input.aspectRatio}` }[op]
  const title = `${asset.title || asset.originalFilename || 'Image'} (${label})`.slice(0, 300)
  // sourceAssetId: a candidate of an edit can be saved as the next version of that image (saveCandidate replace: true).
  const meta = { prompt: prompt || `${op} of ${asset._id}`, model: result.model, providerTitle: p.title, title, altText: asset.altText ?? '', sourceAssetId: asset._id, operation: op }
  return deliver(pctx, core, images, meta, input.save, { ...base, model: result.model, costUsd, usage: usageToday(pctx) }, `${p.id}:${op}:${asset._id}`)
}

/** The image asset; with `send` (default) checked against the privacy rule before anything leaves the server. */
function imageAsset(core, id, { send = true } = {}) {
  if (typeof id !== 'string' || !id) throw fail(400, 'bad_request', 'assetId is required', { hint: 'Image asset ids look like image-<sha1>-<w>x<h>-<ext>; list them with list_assets' })
  const doc = getDoc(core, id)
  if (!doc || doc._type !== 'separe.imageAsset') throw fail(404, 'not_found', `Image asset ${id} not found`, { hint: 'Image asset ids look like image-<sha1>-<w>x<h>-<ext>; list them with list_assets' })
  if (send) assertMediaMaySend(core, doc)
  else if (doc.private === true) throw fail(422, 'ai_assets_private_asset', 'Private assets are never sent to AI providers')
  return doc
}

// ------------------------------------------------------------------------------------------------ vision

/**
 * TES-517 (C5): images are described by the server's LLM (Server admin › AI) only, through the core AI actions: alt text is the
 * core `altText` action, the focal point a ctx.llm.vision call. Not when the LLM says that none of its models accepts
 * images (ctx.llm.canSeeImages === false); true or null (unknown) still count.
 */
export function visionFor(pctx) {
  const llm = pctx ? coreLlm(pctx) : null
  return llm && llm.canSeeImages !== false ? { model: llm.model, llm } : null
}

/** Why no model can describe images (for ai_assets_no_vision). */
function noVisionReason(pctx) {
  const llm = pctx ? coreLlm(pctx) : null
  if (llm && llm.canSeeImages === false) {
    return { message: 'No vision model is available: none of the models set up in Server admin › AI accepts images', hint: 'In Server admin › AI, turn on "Accepts images" for a model that can see images, or add one as a fallback' }
  }
  return { message: 'No vision model is available to describe images', hint: 'Set up the server\'s LLM in Server admin › AI (with a model that accepts images), and give the person or token ai:use in the project' }
}

export function requireVision(pctx) {
  const v = visionFor(pctx)
  if (!v) {
    // TES-549: the caller's own refusal (no ai:use, AI off in the project, the budget spent) says what to do.
    const r = pctx?.llm?.refusal
    if (r && ['ai_forbidden', 'ai_disabled', 'ai_budget_exceeded'].includes(r.code)) throw fail(r.code === 'ai_budget_exceeded' ? 402 : 403, r.code, r.message, { hint: r.hint ?? undefined })
    const why = noVisionReason(pctx)
    throw fail(409, 'ai_assets_no_vision', why.message, { hint: why.hint })
  }
  return v
}


const tidyAlt = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().replace(/^(an?\s+)?(image|picture|photo(graph)?)\s+of\s+/i, '').replace(/^./, (c) => c.toUpperCase()).slice(0, 1000)

/** The locales an asset still lacks alt text in. */
function missingLocales(asset, locales, def) {
  return locales.filter((l) => !(l === def ? asset.altText : asset.altTextI18n?.[l]))
}

/**
 * Alt text for one image in the project's locales, written by the core `altText` action (one call per locale, through
 * ctx.llm.action: the project's AI governance, log and budget apply). Writes `altText` (default locale) and
 * `altTextI18n` (other locales) for locales that have none, or all with `overwrite`; `dryRun` only returns the
 * suggestions.
 */
export async function describe(pctx, input = {}) {
  requireProvider(pctx.options) // the plugin stays off until a provider is configured
  const core = coreOf(pctx)
  if (!canWriteAssets(core)) throw fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
  const s = settings(pctx.options)
  const asset = imageAsset(core, input.assetId)
  const all = localesOf(pctx, s)
  const def = all[0]
  let locales = all
  if (input.locales !== undefined) {
    if (!Array.isArray(input.locales) || !input.locales.every((l) => all.includes(l))) throw fail(400, 'bad_request', `locales must be a subset of ${all.join(', ')}`)
    locales = all.filter((l) => input.locales.includes(l))
  }
  const target = input.overwrite ? locales : missingLocales(asset, locales, def)
  if (!target.length) return { assetId: asset._id, skipped: 'has_alt_text', altText: asset.altText ?? '', altTextI18n: asset.altTextI18n ?? {}, written: false }
  const vision = requireVision(core)
  const note = [asset.title && `Title: ${asset.title}`, asset.description && `Description: ${asset.description}`, typeof input.instruction === 'string' && input.instruction.trim() && `Editor's note: ${input.instruction.trim().slice(0, 500)}`].filter(Boolean).join('\n')
  const alt = {}
  let model = vision.model
  try {
    for (const l of target) {
      const r = await vision.llm.action({ action: 'altText', assetId: asset._id, locale: l, ...(note ? { context: note } : {}) })
      const v = tidyAlt(r.suggestion?.altText)
      if (v) alt[l] = v
      model = r.model ?? model
    }
  } catch (e) {
    audit(core, 'plugin.ai-assets.describe', { assetId: asset._id, outcome: 'error', error: e?.code ?? 'error' }, { type: 'asset', id: asset._id })
    throw e
  }
  if (!Object.keys(alt).length) throw fail(502, 'ai_assets_bad_response', 'The model returned no alt text')
  const set = {}
  if (alt[def] && target.includes(def)) set.altText = alt[def]
  const others = Object.fromEntries(Object.entries(alt).filter(([l]) => l !== def && target.includes(l)))
  if (Object.keys(others).length) set.altTextI18n = { ...(asset.altTextI18n ?? {}), ...others }
  const write = !input.dryRun && Object.keys(set).length > 0
  if (write) patchAsset(core, asset._id, set)
  record(pctx, { descriptions: 1 })
  audit(core, 'plugin.ai-assets.describe', { assetId: asset._id, outcome: 'ok', locales: Object.keys(alt), model, written: write, dryRun: !!input.dryRun }, { type: 'asset', id: asset._id })
  return { assetId: asset._id, altText: alt[def] ?? asset.altText ?? '', altTextI18n: { ...(asset.altTextI18n ?? {}), ...others }, suggestions: alt, written: write, dryRun: !!input.dryRun, model }
}

/**
 * Image assets without alt text (newest first): those that resolve to nothing in the project's default locale with
 * core's one alt text resolver (separe::imageAlt, the media library's "Missing alt text" filter and validation use the
 * same), so an image whose other locales fall back to its default alt text is not missing. `missing` lists the
 * locales `describe` would still write for it.
 */
export function missingAltText(pctx, { limit = 50 } = {}) {
  requireProvider(pctx.options)
  const core = coreOf(pctx)
  const s = settings(pctx.options)
  const locales = localesOf(pctx, s)
  const missing = query(core, '*[_type == "separe.imageAsset" && private != true && !defined(separe::imageAlt(@, $lang))] | order(_createdAt desc) [0...5000] { _id, url, title, originalFilename, altText, altTextI18n }', { lang: locales[0] }) ?? []
  return { total: missing.length, locales, assets: missing.slice(0, Math.max(0, Math.min(limit, 200))).map((a) => ({ _id: a._id, url: a.url ?? null, title: a.title || a.originalFilename || a._id, missing: missingLocales(a, locales, locales[0]) })) }
}

/**
 * Fill missing alt text for up to `limit` images (max 25 per call; call again while `remaining` > 0). Failures of one
 * image do not stop the batch.
 */
export async function fillMissingAltText(pctx, input = {}) {
  const core = coreOf(pctx)
  if (!canWriteAssets(core)) throw fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
  requireVision(core)
  const limit = input.limit ?? 10
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw fail(400, 'bad_request', 'limit must be a whole number from 1 to 25')
  const skip = new Set(Array.isArray(input.skip) ? input.skip.filter((x) => typeof x === 'string') : [])
  const todo = missingAltText(pctx, { limit: 200 }).assets.filter((a) => !skip.has(a._id))
  const batch = todo.slice(0, limit)
  const results = []
  for (const a of batch) {
    try {
      const r = await describe(pctx, { assetId: a._id, dryRun: input.dryRun, locales: input.locales })
      results.push({ assetId: a._id, ok: true, altText: r.altText, altTextI18n: r.altTextI18n, written: r.written })
    } catch (e) {
      results.push({ assetId: a._id, ok: false, error: { code: e?.code ?? 'error', message: e?.message ?? String(e) } })
      if (['ai_assets_no_vision', 'llm_not_configured', 'ai_disabled', 'ai_forbidden', 'ai_budget_exceeded', 'rate_limited', 'ai_private_media'].includes(e?.code)) break // the rest would fail too
    }
  }
  // Remaining = images still missing alt text, minus those the caller skips and those that just failed.
  const failed = new Set(results.filter((r) => !r.ok).map((r) => r.assetId))
  const remaining = input.dryRun ? todo.length - batch.length : missingAltText(pctx, { limit: 200 }).assets.filter((a) => !skip.has(a._id) && !failed.has(a._id)).length
  return { processed: results.length, filled: results.filter((r) => r.ok && r.written).length, failed: failed.size, remaining: Math.max(0, remaining), dryRun: !!input.dryRun, results }
}

// ------------------------------------------------------------------------------------------------ hotspot

/**
 * Suggest the default hotspot (focal point) of an image asset and save it unless `dryRun`. `method`: `ai` (a vision
 * model finds the subject), `saliency` (local colour-contrast saliency, free) or `auto` (ai when available, otherwise saliency).
 * Image fields without their own hotspot use the asset's default, and so does the focal-point crop (`crop=focalpoint`).
 */
export async function suggestHotspot(pctx, input = {}) {
  requireProvider(pctx.options)
  const core = coreOf(pctx)
  if (!canWriteAssets(core)) throw fail(403, 'forbidden', 'Missing permission: assets:write', { details: { required: 'assets:write' } })
  const method = input.method ?? 'auto'
  if (!['auto', 'ai', 'saliency'].includes(method)) throw fail(400, 'bad_request', 'method must be auto, ai or saliency')
  // TES-549: "ai" sends the image (the privacy rule applies); "saliency" never does, and "auto" uses it where AI may not send.
  const asset = imageAsset(core, input.assetId, { send: method === 'ai' })
  if (asset.mimeType === 'image/svg+xml') throw fail(422, 'ai_assets_unsupported', 'Vector images have no focal point')
  const file = await assetFile(core, asset)
  const vision = method === 'saliency' || !mediaAllowed(core) ? null : visionFor(core)
  if (method === 'ai' && !vision) requireVision(core)
  let hotspot, used = 'saliency', subject = null, model = null, fallback = false
  if (vision) {
    try {
      const image = await visionInput(file)
      // ctx.llm.vision: rate limited like AI actions, in the project's AI log and budget.
      const r = await vision.llm.vision({
        system: 'You find the main subject of a photo or illustration so that crops keep it in view.',
        input: 'Return the main subject as a box in fractions of the image (0 = left/top, 1 = right/bottom): x and y are the centre of the box, width and height its size. Keep the box tight around the subject (a face, a person, the product).',
        jsonSchema: { type: 'object', additionalProperties: false, required: ['subject', 'x', 'y', 'width', 'height'], properties: { subject: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } } },
        images: [{ mediaType: image.mimeType, data: image.data }], maxTokens: 2000,
        instructions: 'none', // a focal point needs none of the project's tone and house rules (Separe 0.83)
      })
      hotspot = validateHotspot(r.output)
      used = 'ai'; subject = typeof r.output?.subject === 'string' ? r.output.subject.slice(0, 200) : null; model = r.model
    } catch (e) {
      if (method === 'ai') throw e
      fallback = true // auto: fall back to the local method
    }
  }
  if (!hotspot) hotspot = await saliencyHotspot(file)
  const write = !input.dryRun
  if (write) patchAsset(core, asset._id, { hotspot })
  record(pctx, { hotspots: 1 })
  audit(core, 'plugin.ai-assets.hotspot', { assetId: asset._id, method: used, model, written: write, fallback }, { type: 'asset', id: asset._id })
  return { assetId: asset._id, hotspot, method: used, subject, model, fallback, written: write, dryRun: !!input.dryRun, previous: asset.hotspot ?? null }
}
