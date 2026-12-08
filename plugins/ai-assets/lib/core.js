// What this plugin needs from the server, through the stable plugin API 2 context (no server imports, so the plugin
// loads from any folder): ctx.assets (the media pipeline), ctx.llm (the core LLM for vision), ctx.fetch (outbound
// calls pinned to the manifest's network hosts), ctx.audit, ctx.can, and PluginError-branded errors.
// Before 0.18 this file reached into src/ through `unstable_core`; CORE-NEEDS.md lists what moved where.
import { createHash } from 'node:crypto'
import sharp from 'sharp'

export { sharp }

/**
 * A machine-readable error with a next step (status, stable snake_case code, message, hint). It carries the
 * PluginError brand, so the runtime answers HTTP with the core error envelope and MCP with an isError result.
 */
export class AiAssetsError extends Error {
  constructor(status, code, message, { hint, details } = {}) {
    super(message)
    this.name = 'PluginError'
    this.status = status
    this.code = code
    if (hint) this.hint = hint
    if (details !== undefined) this.details = details
  }
  toJSON() { return { error: { code: this.code, message: this.message, ...(this.details !== undefined ? { details: this.details } : {}), ...(this.hint ? { hint: this.hint } : {}) } } }
}
Object.defineProperty(AiAssetsError.prototype, Symbol.for('separe.pluginError'), { value: true })

export function fail(status, code, message, opts = {}) {
  return new AiAssetsError(status, code, message, opts)
}

/** A core or plugin error (status + code), from whichever copy of the server raised it. */
export const isCoded = (e) => !!e && typeof e.code === 'string' && typeof e.status === 'number'

/** The plugin context, checked for the plugin API 2 services this plugin needs. */
export function coreOf(pctx) {
  if (!pctx?.assets || typeof pctx.fetch !== 'function' || !pctx.llm || typeof pctx.audit !== 'function') {
    throw fail(500, 'ai_assets_core_unavailable', 'This server does not offer the plugin API the AI Assets plugin needs', {
      hint: 'Run the plugin on Separe 0.18 or later (plugin API 2), from a route or MCP tool with a dataset',
    })
  }
  return pctx
}

/** The server's LLM (Server admin › AI) through ctx.llm, or null when none is configured. */
export function coreLlm(pctx) {
  return pctx?.llm?.available ? pctx.llm : null
}

/** Upload bytes through the normal pipeline (assets:write check, sniffing, metadata stripping, dedupe, commit). */
export function uploadImage(pctx, bytes, opts) {
  return pctx.assets.upload(bytes, { kind: 'image', ...opts })
}

/** Read one asset with the caller's read rules. */
export function getDoc(pctx, id) {
  return pctx.assets.get(id)
}

/** Patch an asset's editable metadata through ContentService (validation, history, webhooks, assets:write). */
export function patchAsset(pctx, id, set) {
  return pctx.assets.update(id, set)
}

/** GROQ with the caller's permissions (drafts perspective). */
export function query(pctx, groq, params = {}) {
  return pctx.content.query(groq, params, 'drafts')
}

/** The asset's original file as bytes (remote storage downloads it). Private assets are refused by ctx.assets. */
export async function assetFile(pctx, asset) {
  const { bytes } = await pctx.assets.read(asset._id)
  return Buffer.from(bytes)
}

/** An audit log entry for the acting principal ("plugin.ai-assets.<action>"). Details must never hold secrets or full prompts. */
export function audit(pctx, action, details, target) {
  pctx.audit(action, details, target)
}

/** A short, non-reversible description of a prompt for logs and the audit log: never the full text. */
export function promptPreview(prompt) {
  const s = String(prompt ?? '')
  return { promptChars: s.length, promptPreview: s.length > 40 ? `${s.slice(0, 40)}…` : s, promptSha256: createHash('sha256').update(s).digest('hex').slice(0, 16) }
}

/** Who is acting, as a stable key (candidates of a Studio generation belong to the person who generated them). */
export function actorKey(pctx) {
  return `${pctx.actor.kind}:${pctx.actor.id}`
}

/** May AI send files of the context's dataset? Public datasets always; private ones only with settings.ai.privateMedia. */
export function mediaAllowed(pctx) {
  return pctx.dataset?.visibility !== 'private' || pctx.project?.settings?.ai?.privateMedia === true
}

/**
 * TES-549: every path that sends an image to a provider (alt text, AI focal points, edits, tags) asks first: private
 * files never (422 ai_assets_private_asset), files of a private dataset only with settings.ai.privateMedia (403
 * ai_private_media, the core's code, passed through unprefixed).
 */
export function assertMediaMaySend(pctx, asset) {
  if (asset.private === true) throw fail(422, 'ai_assets_private_asset', 'Private assets are never sent to AI providers')
  if (!mediaAllowed(pctx)) {
    throw fail(403, 'ai_private_media', `Dataset "${pctx.dataset.name}" is private: AI does not send its files`, {
      details: { dataset: pctx.dataset.name, setting: 'settings.ai.privateMedia' },
      hint: `A project admin allows it in Settings › AI › Access, "AI may send files of private datasets" (PATCH /v1/projects/${pctx.project.id}/ai { "privateMedia": true })`,
    })
  }
}

/** Can the principal write assets in this dataset? */
export function canWriteAssets(pctx) {
  return pctx.can('assets:write')
}

/** Clamp a hotspot to the core's shape `{ x, y, width, height }` (fractions of the image; what ctx.assets.update stores). */
export function normalizeHotspot(h) {
  const f = (v, lo, hi) => Math.round(Math.min(hi, Math.max(lo, Number(v))) * 10000) / 10000 // the core keeps 4 decimals
  return { x: f(h.x, 0, 1), y: f(h.y, 0, 1), width: f(h.width ?? 1, 0.0001, 1), height: f(h.height ?? 1, 0.0001, 1) }
}
