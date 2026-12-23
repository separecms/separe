// TES-008: live content. Wires the hub (src/live/hub.ts) into the app: committed writes become change records, and
// each subscriber receives them as events filtered by what it may read (src/server/routes/live.ts streams them as SSE,
// the MCP tool wait_for_changes long-polls them).
//
// Event (stable contract, docs/reference/http-api/querying.md#live-content):
//   { type: 'change', id, tags, documentIds, perspective, at, transactionId?, author? }
// `transactionId` and `author` only reach principals with content:read on the dataset.
import { privateFieldsOf, readsPrivateFields } from '../content/private-fields.ts' // TES-858
import { isTemplate } from '../content/templates.ts' // TES-482 (N1)
import { createHmac } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Perspective } from '../store/types.ts'
import type { Principal } from '../auth/permissions.ts'
import { LiveHub, type LiveRecord, type LiveChange } from './hub.ts'
import { presence } from './presence.ts' // TES-434
import { canReadPrivate, privacyOf, isPrivateDoc, isPrivateLibraryFile } from '../content/visibility.ts'
import type { Doc } from '../query/index.ts'
import { can, isWriteOnly, principalKey } from '../auth/permissions.ts'
import { SepareError, forbidden } from '../lib/errors.ts'
import { projectTag, projectScoped, datasetTag, untypedTag, typeTag, docTag } from '../cache/tags.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { baseOf, isDraftId } from '../lib/names.ts'
import { authorLabels } from '../identity/author-label.ts' // 0.121

export type { LiveRecord } from './hub.ts'

/** What a subscriber receives for one change (the `data:` of an SSE message). */
export interface LiveEvent {
  type: 'change'
  /** Event id (`<boot>-<seq>`): SSE `id:`, Last-Event-ID, wait_for_changes `since`. */
  id: string
  /** Cache tags to revalidate, in the project's namespace (R-07): separe:<project>:ds:<dataset>, separe:<project>:untyped, separe:<project>:type:<type>, separe:<project>:doc:<id>, separe:<project>:routes; a dataset-wide change also carries the root tag separe:<project>. */
  tags: string[]
  /** Changed document ids as stored (drafts keep their `drafts.` prefix). Empty for a dataset-wide change. */
  documentIds: string[]
  /** `published` when published content changed (every perspective is affected), `drafts` when only drafts changed. */
  perspective: 'published' | 'drafts'
  at: string
  /** Set for dataset-wide changes without a document list (bulk import, restore, file edited on disk): refetch everything. */
  scope?: 'dataset'
  transactionId?: string
  author?: { id: string; name: string; kind: 'user' | 'token' | 'agent' | 'system' }
  /**
   * TES-434: the top-level fields each changed document had changed (document id as in `documentIds` → field names),
   * for updates of documents that existed before, in transactions of up to LIVE_LIMITS.maxFieldDocs documents. Readers only.
   */
  fields?: Record<string, string[]>
  /** TES-283: proof for a website's revalidation action (SSE only, when the project has a preview secret). */
  sig?: string
}

// ---------------------------------------------------------------- TES-283: signed live events
// A website's public revalidation action (separe/next/live `revalidateSepareTags`) accepts only tags it can
// prove came from this stream. Each SSE change and restart event carries `sig`, an HMAC-SHA256 over the event's own
// fields keyed by a sub-key of the project's preview secret (which the site already holds for draft mode). The
// sub-key keeps live signatures and draft-mode tokens apart: a signature can never be replayed as a preview token.
const LIVE_SIG_VERSION = 'separe-live-v1'
const liveKeys = new Map<string, Buffer>()
function liveKey(secret: string): Buffer {
  let k = liveKeys.get(secret)
  if (!k) {
    k = createHmac('sha256', secret).update(LIVE_SIG_VERSION).digest()
    if (liveKeys.size > 100) liveKeys.clear()
    liveKeys.set(secret, k)
  }
  return k
}
/**
 * The signed message: a JSON array, so both sides build the same bytes (sdk/next/live-core.js mirrors it). R-07: a
 * restart carries the project's root tag (`tags: ["separe:<project>"]`), signed too, so a website learns which
 * project's answers to expire without trusting the caller.
 */
export function liveSignature(secret: string, ev: { type: 'change'; id: string; at: string; scope?: string; tags: string[] } | { type: 'restart'; lastEventId: string; at: string; tags: string[] }): string {
  const parts = ev.type === 'change' ? [LIVE_SIG_VERSION, 'change', ev.id, ev.at, ev.scope ?? null, ev.tags] : [LIVE_SIG_VERSION, 'restart', ev.lastEventId, ev.at, ev.tags]
  return createHmac('sha256', liveKey(secret)).update(JSON.stringify(parts)).digest('base64url')
}

/** One subscriber's view: who it is and which perspective it follows. */
export interface LiveView { ctx: Ctx; perspective: Perspective }

/**
 * Connection-cap key of a credential: the token, user or user-level credential; anonymous callers by client IP.
 * TES-284: SSE streams and MCP wait_for_changes long polls count against the same per-key cap.
 */
export function liveCapKey(p: Principal, ip?: string | null): string {
  return principalKey(p) ?? `ip:${ip ?? 'unknown'}`
}

const PERSPECTIVES: Perspective[] = ['published', 'drafts', 'raw']

/** Perspective and access checks shared by the SSE route and the MCP long poll (same rules as the query endpoint). */
export function liveAccess(ctx: Ctx, perspective: string): Perspective {
  if (!PERSPECTIVES.includes(perspective as Perspective)) throw new SepareError(400, 'bad_request', 'perspective must be published, drafts or raw', { hint: 'Use includeDrafts=true or perspective=drafts for draft changes' })
  const p = perspective as Perspective
  const a = ctx.access
  if (a.principal.kind === 'anonymous') {
    if (ctx.ds.visibility !== 'public') throw new SepareError(401, 'unauthorized', `Dataset "${ctx.ds.name}" is private; send a token`, { hint: 'Send Authorization: Bearer <token with content:read>' })
    if (p !== 'published') throw new SepareError(401, 'unauthorized', 'Draft changes need a token with content:read', { hint: 'Send Authorization: Bearer <token with content:read>, or listen to the published perspective' })
    return p
  }
  if (isWriteOnly(a)) throw new SepareError(403, 'write_only_token', 'This token can only create documents; it cannot read content', { hint: 'Use a token with content:read' })
  if (!can(a, 'content:read', ctx.ds.name) && !(ctx.ds.visibility === 'public' && p === 'published')) throw forbidden('content:read')
  return p
}

const hubs = new WeakMap<App, LiveHub>()
/** The app's live hub (created on first use). */
export function live(app: App): LiveHub {
  let h = hubs.get(app)
  if (!h) {
    hubs.set(app, (h = new LiveHub()))
    // Changes the commit listener does not see (bulk imports without events): compare the
    // store generation and the published content version while someone listens.
    h.probe = ({ projectId, dataset }) => {
      const project = app.admin.project(projectId)
      if (!project) return null
      const ds = app.admin.datasets(projectId).find((d) => d.name === dataset)
      if (!ds) return null
      return { gen: app.store.generation(ds), contentVersion: app.admin.contentVersion(ds.id) }
    }
  }
  return h
}

/** 0.17: internal limits of live streams (constants; tests may change them). */
export const LIVE_LIMITS = {
  /** WS-Y (Y-11): document ids one change event carries at most. */
  maxIds: 1000,
  /** WS-Y (Y-11): KB a stream may queue for a reader that does not read. */
  maxBacklogKb: 1024,
  /** TES-434: transactions of up to this many documents report their changed fields. */
  maxFieldDocs: 50,
}

/** TES-434: the top-level fields that differ between two versions of a document (system fields left out). */
export function changedFields(now: Doc, prev: Doc): string[] {
  const out: string[] = []
  const keys = new Set([...Object.keys(now), ...Object.keys(prev)])
  for (const k of keys) {
    if (k.startsWith('_') && k !== '_visibility') continue
    const a = (now as Record<string, unknown>)[k]
    const b = (prev as Record<string, unknown>)[k]
    if (a === b) continue
    if (a === undefined || b === undefined || JSON.stringify(a) !== JSON.stringify(b)) out.push(k)
  }
  return out.sort()
}

function liveMaxIds(): number { return LIVE_LIMITS.maxIds }


/** Publish every committed write (drafts included) to the hub. Fan-out runs after the write returns. */
export function installLiveHooks(app: App) {
  app.content.listen({ name: 'live', drafts: true, inTransaction: false, run: (ctx, w) => {
    const hub = live(app)
    const changes: LiveChange[] = []
    // TES-455: documents of types with per-document visibility carry it; public before or after counts as public.
    const priv = privacyOf(app.schemas.get(ctx.project.id))
    const vis = (now: Doc | null | undefined, prev: Doc | null | undefined): { visibility?: 'public' | 'private' } => {
      const d = now ?? prev
      // TES-982: and so do files of the media library that are, or were, private.
      if (!d || !(priv.perDocument.has(d._type) || [now, prev].some((x) => x && isPrivateLibraryFile(x)))) return {}
      return { visibility: [now, prev].some((x) => x && !isPrivateDoc(x, priv)) ? 'public' : 'private' }
    }
    // TES-482 (N1): a template, before or after the write (the flag never changes; a delete has only the previous state).
    const tpl = (now: Doc | null | undefined, prev: Doc | null | undefined) => (isTemplate(now) || isTemplate(prev) ? { template: true as const } : {})
    // TES-434: which fields changed, so open editors can show who changed what (small transactions only).
    const withFields = w.upserts.length + w.deletes.length <= LIVE_LIMITS.maxFieldDocs
    const fieldsOf = (d: Doc) => {
      if (!withFields) return {}
      // A new draft of a published document: compare with the published version (what the editor showed before).
      const prev = w.previous?.get(d._id) ?? (d._id.startsWith('drafts.') ? w.previous?.get(baseOf(d._id)) ?? app.store.load(ctx.ds).get(baseOf(d._id)) ?? null : null)
      return prev ? { fields: changedFields(d, prev) } : {}
    }
    for (const d of w.upserts) changes.push({ id: d._id, type: d._type, ...(d.private === true ? { private: true } : {}), ...vis(d, w.previous?.get(d._id)), ...tpl(d, w.previous?.get(d._id)), ...fieldsOf(d) })
    for (const id of w.deletes) {
      const prev = w.previous?.get(id)
      // Unknown type (no previous state): only unrestricted readers are told (see visible()).
      changes.push({ id, type: prev?._type ?? '', ...(prev?.private === true ? { private: true } : {}), ...vis(null, prev), ...tpl(null, prev) })
    }
    if (!changes.length) return
    // WS-Y (Y-11): a transaction with thousands of documents (a big release, a bulk mutation) is kept as one entry per
    // type (and draft / private flag): the ring buffer and every subscriber's event stay small.
    const max = liveMaxIds()
    let truncated: number | undefined
    if (changes.length > max) {
      truncated = changes.length
      const seen = new Map<string, LiveChange>()
      for (const c of changes) { const k = `${c.type}\u0000${c.id.startsWith('drafts.')}\u0000${!!c.private}\u0000${c.visibility ?? ''}\u0000${!!c.template}`; if (!seen.has(k)) seen.set(k, c) }
      changes.splice(0, changes.length, ...seen.values())
    }
    // While someone listens, the poller compares store state; record that this change is accounted for.
    const listening = hub.listening(ctx.ds.id)
    if (listening) hub.mark(ctx.ds.id, app.store.generation(ctx.ds), app.admin.contentVersion(ctx.ds.id))
    const agent = w.agent ? { kind: w.agent.kind, label: w.agent.label, client: w.agent.client } : null
    const rec = { projectId: ctx.project.id, datasetId: ctx.ds.id, dataset: ctx.ds.name, changes, transactionId: w.transactionId, author: w.author, agent, ...(truncated ? { truncated } : {}) }
    // TES-434: an agent's write (a token with an agent tag, the assistant, an AI action) shows as its presence in the
    // documents it changed, at the first changed field, for a few seconds.
    const agentDocs = w.agent && withFields
      ? changes.filter((c) => c.fields?.length && !c.type.startsWith('separe.') && !ASSET_TYPES.has(c.type)).map((c) => ({ id: baseOf(c.id), type: c.type, field: c.fields![0] }))
      : []
    setImmediate(() => {
      hub.publish(rec)
      if (listening || hub.listening(ctx.ds.id)) hub.mark(ctx.ds.id, app.store.generation(ctx.ds), app.admin.contentVersion(ctx.ds.id))
      if (agentDocs.length) { try { presence(app).agentWrote(ctx, w.agent!, agentDocs) } catch (e) { console.error('[presence] agent write', e) } }
    })
  } })
}

/**
 * May this subscriber learn about this change? ContentService.canRead as on the raw perspective: scoped roles and tokens
 * never hear about types outside their read scope, not even on the published perspective.
 */
function visible(app: App, v: LiveView, c: LiveChange, unrestricted: boolean): boolean {
  if (!c.type) return unrestricted
  // TES-482 (N1): a template reads like one (canRead: only who may list templates), whoever else may read the type.
  const d = { _id: c.id, _type: c.type, ...(c.private ? { private: true } : {}), ...(c.visibility ? { _visibility: c.visibility } : {}), ...(c.template ? { _template: true } : {}) }
  return app.content.canRead(v.ctx, d as never, 'raw')
}

const authorNames = new WeakMap<App, Map<string, { name: string; kind: 'user' | 'token' | 'system' }>>()
function authorOf(app: App, projectId: string, rec: LiveRecord): LiveEvent['author'] {
  const id = rec.author ?? 'system'
  if (rec.agent) return { id, name: rec.agent.client || rec.agent.label || 'Agent', kind: 'agent' }
  let cache = authorNames.get(app)
  if (!cache) authorNames.set(app, (cache = new Map()))
  let a = cache.get(id)
  if (!a) {
    const l = authorLabels(app, projectId, { email: true })(id) // 0.121: the one author resolver
    a = { name: l.name, kind: l.kind }
    if (cache.size > 1000) cache.clear()
    cache.set(id, a)
  }
  return { id, ...a }
}

/** The event this subscriber receives for a record, or null when nothing in it is visible to them. */
export function eventFor(app: App, v: LiveView, rec: LiveRecord): LiveEvent | null {
  const reader = canReadPrivate(v.ctx.access, v.ctx.ds.name)
  const dsTag = datasetTag(rec.projectId, rec.dataset)
  if (rec.coarse) {
    if (!reader && !rec.coarse.publicChange) return null
    return { type: 'change', id: rec.id, tags: [projectTag(rec.projectId), dsTag, untypedTag(rec.projectId)], documentIds: [], perspective: 'published', at: rec.at, scope: 'dataset' }
  }
  const unrestricted = reader && app.content.readsEverything(v.ctx)
  const privateOnly = reader && !readsPrivateFields(v.ctx.access, v.ctx.ds.name)
  const ids: string[] = []
  const types = new Set<string>()
  const docs = new Set<string>()
  let published = false
  let routed = false
  const fields: Record<string, string[]> = {}
  for (const c of rec.changes) {
    if (v.perspective === 'published' && isDraftId(c.id)) continue
    if (!visible(app, v, c, unrestricted)) continue
    ids.push(c.id)
    if (c.fields && reader && !rec.truncated) {
      // TES-858: the names of changed private fields only for readers of private fields.
      const hidden = privateOnly ? privateFieldsOf(app.schemas.get(v.ctx.project.id)).get(c.type) : undefined
      const shown = hidden ? c.fields.filter((f) => !hidden.has(f)) : c.fields
      if (shown.length) fields[c.id] = shown
    }
    if (c.type) types.add(c.type)
    // TES-482 (N1): a template is no website content: no document or routes tag a website would revalidate on.
    if (c.template) continue
    docs.add(baseOf(c.id))
    if (!isDraftId(c.id)) { published = true; if (!ASSET_TYPES.has(c.type)) routed = true }
  }
  if (!ids.length) return null
  const tags = [dsTag, untypedTag(rec.projectId), ...[...types].map((t) => typeTag(rec.projectId, t)), ...(rec.truncated ? [] : [...docs].map((d) => docTag(rec.projectId, d)))]
  if (routed) tags.push(projectScoped(rec.projectId, 'routes'))
  const ev: LiveEvent = rec.truncated
    ? { type: 'change', id: rec.id, tags, documentIds: [], perspective: published ? 'published' : 'drafts', at: rec.at, scope: 'dataset' }
    : { type: 'change', id: rec.id, tags, documentIds: ids, perspective: published ? 'published' : 'drafts', at: rec.at }
  if (reader) {
    if (rec.transactionId) ev.transactionId = rec.transactionId
    ev.author = authorOf(app, rec.projectId, rec)
    if (Object.keys(fields).length) ev.fields = fields
  }
  return ev
}
