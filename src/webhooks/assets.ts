// TES-544: media library changes on webhooks: `asset.created`, `asset.updated`, `asset.replaced` and `asset.deleted`.
// Every asset write passes the content service (uploads, metadata edits, replaces, deletes and moves to the Trash, Trash
// restores, file moves of a visibility change), so one commit listener sees all of them. Deliveries use the webhook
// outbox like document events: the same signing, retries, debounce and per-hook filter (evaluated on each asset, with
// before() and after()). The body is fixed: `{ _operation, assets: [...] }`, one summary per asset; a projection does
// not apply.
//
// One write is one delivery per event and hook, listing its assets. Library operations that take several writes run
// in an event group (`assetEventGroup`): a bulk delete is one `asset.deleted`, and a replace (or a restore of an
// earlier version) is one `asset.replaced` for the new file instead of an upload plus link edits. A group's deliveries
// are written inside each of its writes' transactions, held back (`held:`) while it runs, and released when it ends,
// so they are as durable as document events. A write after the group ended (a timer started inside it) is queued on its own.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { PreparedWrite, Webhook } from '../store/types.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { privacyOf, isPrivateDoc, isPrivateAsset, isPrivateLibraryFile } from '../content/visibility.ts'
import { passesFilter } from './worker.ts'

export type AssetOp = 'asset.created' | 'asset.updated' | 'asset.replaced' | 'asset.deleted'

/** One change of one asset: the asset after the change (before it, for a delete) and before it. */
interface Change { op: AssetOp; doc: Doc; before: Doc | null; transactionId: string }

/** What a replace (or a restore) is, set by the library before its writes (whether the old file was deleted shows in them). */
export interface ReplaceInfo {
  previousId: string
  newId: string
  /** The documents whose references now point at the new file. */
  documents: { id: string; type: string; draft: boolean }[]
  /** TES-545: the new file is an earlier version made current again. */
  restored?: boolean
}


/** Fields that only link the versions of a file (TES-545) or stamp a revision: an edit of them alone is no `asset.updated`. */
const QUIET = new Set(['_rev', '_updatedAt', '_createdAt', 'replaces', 'replacedBy', 'replacedAt'])

/** The top-level fields that differ between two versions of an asset, system fields left out. */
export function changedFields(before: Doc | null, after: Doc): string[] {
  if (!before) return []
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  const changed = [...keys].filter((k) => !QUIET.has(k) && JSON.stringify((before as Record<string, unknown>)[k]) !== JSON.stringify((after as Record<string, unknown>)[k]))
  return [...new Set(changed.map((k) => (k === '_visibility' || k === '_inheritedVisibility' ? 'visibility' : k)))].sort() // TES-982
}

/** The asset changes of one committed write. */
function changesOf(w: PreparedWrite): Change[] {
  const out: Change[] = []
  const prev = w.previous
  for (const d of w.upserts) {
    if (!ASSET_TYPES.has(d._type)) continue
    const before = prev?.get(d._id) ?? null
    out.push({ op: before ? 'asset.updated' : 'asset.created', doc: d, before, transactionId: w.transactionId })
  }
  for (const id of w.deletes) {
    const before = prev?.get(id)
    if (!before || !ASSET_TYPES.has(before._type)) continue
    out.push({ op: 'asset.deleted', doc: before, before, transactionId: w.transactionId })
  }
  return out
}

/** Merge the changes of one asset in order: created + updated is created, created + deleted is nothing, and so on. */
function coalesce(changes: Change[]): Change[] {
  const by = new Map<string, Change>()
  for (const c of changes) {
    const id = c.doc._id
    const cur = by.get(id)
    if (!cur) { by.set(id, { ...c }); continue }
    if (cur.op === 'asset.created') {
      if (c.op === 'asset.deleted') by.delete(id)
      else by.set(id, { ...cur, doc: c.doc })
    } else if (c.op === 'asset.deleted') by.set(id, { ...c, before: cur.before })
    else by.set(id, { ...c, op: 'asset.updated', before: cur.before }) // updated + updated, or deleted + created (a restore)
  }
  return [...by.values()]
}

/** A file in private storage, or (TES-982) a private file of the media library. */
const isClosed = (d: Doc) => isPrivateAsset(d) || isPrivateLibraryFile(d)

/**
 * A change as a hook without private data may know it (null: not at all). TES-982: a file that turned private left its
 * world, so it is deleted there, and one that turned public is new, like documents (src/webhooks/worker.ts).
 */
function asPublic(c: Change): Change | null {
  const was = c.before !== null && !isClosed(c.before)
  if (c.op === 'asset.deleted') return was ? c : null
  if (isClosed(c.doc)) return was ? { ...c, op: 'asset.deleted', doc: c.before! } : null
  return c.before && !was && c.op === 'asset.updated' ? { ...c, op: 'asset.created', before: null } : c
}

/** The summary of an asset in a delivery body. */
function summary(c: Change, extra: Record<string, unknown>): Record<string, unknown> {
  const d = c.doc as Record<string, unknown>
  const m = (d.metadata ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = {
    _id: d._id, _type: d._type, _rev: d._rev ?? null, assetId: d.assetId ?? null, originalFilename: d.originalFilename ?? null, mimeType: d.mimeType ?? null,
    extension: d.extension ?? null, size: d.size ?? null, url: d.url ?? null, title: d.title ?? null, tags: Array.isArray(d.tags) ? d.tags : [],
  }
  if (m.dimensions) out.dimensions = m.dimensions
  if (isClosed(c.doc)) out.private = true
  return { ...out, ...extra }
}

/** One delivery to queue: a hook, an event and the body listing its assets. */
interface Delivery { hook: Webhook; op: AssetOp; transactionId: string; documentId: string; body: string }

/** The deliveries of a set of changes, per hook and event (pure: nothing is queued here). */
function render(app: App, ctx: Ctx, raw: Change[], replace?: ReplaceInfo): Delivery[] {
  const hooks = app.admin.hooksForDataset(ctx.ds.id).filter((h) => (h.events as string[]).some((e) => e.startsWith('asset.')))
  if (!hooks.length || !raw.length) return []
  let changes = coalesce(raw)
  const extra = new Map<string, Record<string, unknown>>()
  if (replace) {
    // The new file is one `asset.replaced`; the old one's link edit is not news (its delete, with deleteOld, is).
    changes = changes.filter((c) => !(c.doc._id === replace.previousId && c.op !== 'asset.deleted'))
    const prevDoc = raw.find((c) => c.doc._id === replace.previousId)?.before ?? null
    const hit = changes.find((c) => c.doc._id === replace.newId)
    const deleted = changes.some((c) => c.doc._id === replace.previousId && c.op === 'asset.deleted')
    const previous = { _id: replace.previousId, url: (prevDoc as Record<string, unknown> | null)?.url ?? null, deleted }
    const info = { previous, documents: replace.documents.map((d) => ({ _id: d.id, _type: d.type, draft: d.draft })), ...(replace.restored ? { restored: true } : {}) }
    if (hit) { hit.op = 'asset.replaced'; extra.set(hit.doc._id, info) }
  }
  // An edit of nothing but the version links (or a no-op patch) is no update.
  changes = changes.filter((c) => {
    if (c.op !== 'asset.updated') return true
    const fields = changedFields(c.before, c.doc)
    if (!fields.length) return false
    extra.set(c.doc._id, { changed: fields })
    return true
  })
  if (!changes.length) return []
  const ops: AssetOp[] = ['asset.created', 'asset.updated', 'asset.replaced', 'asset.deleted']
  const privacy = replace ? privacyOf(app.schemas.get(ctx.project.id)) : null
  const live = replace ? app.store.load(ctx.ds) : null
  const isPrivate = (id: string) => { const d = live?.get(id); return !!d && !!privacy && isPrivateDoc(d, privacy) }
  const out: Delivery[] = []
  for (const hook of hooks) {
    // Private files (form uploads, files of private documents, private library files) only go to hooks that opted into private data.
    const seen = hook.includePrivate ? changes : changes.flatMap((c) => asPublic(c) ?? [])
    for (const op of ops) {
      if (!(hook.events as string[]).includes(op)) continue
      const assets: Record<string, unknown>[] = []
      let tx = ''
      for (const c of seen) {
        if (c.op !== op) continue
        const delta = op === 'asset.deleted' ? { before: c.before ?? c.doc, after: null, operation: 'delete' as const }
          : { before: op === 'asset.created' ? null : c.before, after: c.doc, operation: op === 'asset.created' ? 'create' as const : 'update' as const }
        const f = passesFilter(hook, c.doc, delta)
        if (!f.pass) continue
        // Documents that use a replaced file: private ones are named only to hooks with private data.
        let more = op === 'asset.updated' || op === 'asset.replaced' ? extra.get(c.doc._id) ?? {} : {}
        if (Array.isArray(more.documents) && !hook.includePrivate) more = { ...more, documents: (more.documents as { _id: string }[]).filter((d) => !isPrivate(d._id)) }
        assets.push(summary(c, { ...more, ...(f.error ? { _error: f.error } : {}) }))
        tx ||= c.transactionId
      }
      if (assets.length) out.push({ hook, op, transactionId: tx, documentId: String(assets[0]._id), body: JSON.stringify({ _operation: op, assets }) })
    }
  }
  return out
}

/** How long a group's deliveries are held while it runs. A hold that is never released (a crash) runs out, and they go. */
export const HOLD_MS = 120_000

interface Group {
  ctx: Ctx
  changes: Change[]
  replace?: ReplaceInfo
  /** Set when the group has ended: a write after that (a timer started inside it) is queued on its own. */
  closed: boolean
  /** The held delivery of each hook and event (`<hookId> <op>`). */
  held: Map<string, { id: string; hook: Webhook; transactionId: string }>
}
const groups = new AsyncLocalStorage<Group>()

/**
 * Bring the group's held deliveries in line with everything it has written so far. Runs inside each write's
 * transaction, so what the write changed is queued (held) with it: a crash after the commit cannot lose it.
 */
function syncHeld(app: App, g: Group) {
  const until = new Date(Date.now() + HOLD_MS).toISOString()
  const want = new Map(render(app, g.ctx, g.changes, g.replace).map((d) => [`${d.hook.id} ${d.op}`, d]))
  for (const [key, row] of g.held) if (!want.has(key)) { app.admin.dropHeldDelivery(row.id); g.held.delete(key) }
  for (const [key, d] of want) {
    const row = g.held.get(key)
    const data = { transactionId: d.transactionId, documentId: d.documentId, operation: d.op, body: d.body }
    if (row && app.admin.rewriteHeldDelivery(row.id, data, until)) { row.transactionId = d.transactionId; continue }
    g.held.set(key, { id: app.admin.holdDelivery({ webhookId: d.hook.id, ...data }, until), hook: d.hook, transactionId: d.transactionId })
  }
}

/**
 * Run `fn` as one event group: the asset changes of its writes in this dataset become one delivery per event and hook,
 * held in the outbox while it runs and released when it ends (also when it throws: what was committed is reported).
 * `replaced` describes a replace before its writes (a failed one is reported as what it wrote).
 */
export async function assetEventGroup<T>(app: App, ctx: Ctx, fn: (g: { replaced: (info: ReplaceInfo) => void }) => Promise<T> | T): Promise<T> {
  const outer = groups.getStore()
  if (outer && !outer.closed) return fn({ replaced: (info) => { outer.replace = info } }) // nested: the outer group sends
  const group: Group = { ctx, changes: [], closed: false, held: new Map() }
  let failed = false
  try {
    return await groups.run(group, () => fn({ replaced: (info) => { group.replace = info } }))
  } catch (e) {
    failed = true
    throw e
  } finally {
    group.closed = true
    try {
      if (failed && group.replace) { group.replace = undefined; if (group.changes.length) syncHeld(app, group) }
      const now = Date.now()
      for (const row of group.held.values()) app.admin.releaseHeldDelivery(row.id, row.transactionId, new Date(now + row.hook.debounceSeconds * 1000).toISOString())
    } catch (e) { console.error('[separe] asset webhooks', e) } // the holds run out on their own
  }
}

/** Install the commit listener (once per App). */
export function installAssetWebhooks(app: App) {
  app.content.listen({ name: 'asset-webhooks', drafts: true, inTransaction: true, run: (ctx, write) => {
    const changes = changesOf(write)
    if (!changes.length) return
    const g = groups.getStore()
    if (g && !g.closed && g.ctx.ds.id === ctx.ds.id) { g.changes.push(...changes); syncHeld(app, g); return }
    for (const d of render(app, ctx, changes)) app.admin.enqueueDelivery({ webhookId: d.hook.id, transactionId: d.transactionId, documentId: d.documentId, operation: d.op, body: d.body }, d.hook.debounceSeconds)
  } })
}
