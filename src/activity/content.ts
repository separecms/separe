// 0.34 (N1, TES-365): content and media events from the write pipeline. Every content write passes ContentService, so
// one commit listener sees all of them (drafts included): create, edit, publish, unpublish, delete, discard, restore,
// duplicate, translate, release publishes and asset uploads, replacements, metadata edits and deletes.
//   - One document in a transaction: one event (document.<verb> or asset.<verb>) with the document type, the
//     revision (the transaction id), the title at the time and the changed field paths. Draft edits coalesce.
//   - Several documents in one transaction (a bulk publish, an import of items): one event with the document list.
//   - Inside an MCP tool call the documents are collected and the call becomes one event (src/mcp/server.ts).
// Values are never stored: only field paths and the document's title (private documents, such as form submissions,
// keep no title).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { PreparedWrite } from '../store/types.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { isNoteType } from '../notes/model.ts' // TES-586
import { privacyOf, isPrivateDoc, isPrivateLibraryFile } from '../content/visibility.ts'
import { documentTitle } from '../schema/title.ts'
import { diffDocuments } from '../releases/diff.ts'
import { automations } from '../automations/service.ts'
import { callScope, type CallScope, type CollectedWrite } from './scope.ts'
import { contentSummary } from './summary.ts'
import type { ContentVerb } from './actions.ts'
import type { ActivityDocument, Via } from './types.ts'
import type { ActivityInput } from './log.ts'
import { baseOf } from '../lib/names.ts'

/** Verbs by priority: a transaction that creates and publishes a document is "published". */
const PRIORITY = ['published', 'unpublished', 'deleted', 'discarded', 'restored', 'duplicated', 'translated', 'replaced', 'uploaded', 'created', 'edited', 'updated']
const KIND_VERB: Record<string, string> = { publish: 'published', unpublish: 'unpublished', delete: 'deleted', discard: 'discarded', restore: 'restored', duplicate: 'duplicated', translate: 'translated' }
/** TES-716: document.<verb> and asset.<verb>; the verbs are PRIORITY's and bulk (actions.ts CONTENT_VERBS has a sentence for each). */
type ContentAction = `${'document' | 'asset'}.${ContentVerb}`
export const MAX_DOCUMENTS = 200
const MAX_CHANGES = 50

/** `untitled`: the type's title when the document has no title of its own (TES-884: "Created an untitled post"); not stored. */
type Entry = ActivityDocument & { category: 'content' | 'media'; untitled?: string }

/** The documents of a committed write, one entry per document (draft and published ids together). */
export function documentsOf(app: App, ctx: Ctx, w: PreparedWrite): Entry[] {
  const prev = w.previous ?? new Map<string, Doc | null>()
  const by = new Map<string, { up: Map<string, Doc>; del: Set<string>; kinds: Set<string> }>()
  const slot = (id: string) => { const b = baseOf(id); let s = by.get(b); if (!s) by.set(b, (s = { up: new Map(), del: new Set(), kinds: new Set() })); return s }
  for (const d of w.upserts) { const s = slot(d._id); s.up.set(d._id, d); s.kinds.add(w.kinds.get(d._id) ?? 'edit') }
  for (const id of w.deletes) { const s = slot(id); s.del.add(id); s.kinds.add(w.kinds.get(id) ?? 'delete') }
  if (!by.size) return []
  const raw = app.store.load(ctx.ds)
  const schema = app.schemas.get(ctx.project.id)
  const privacy = privacyOf(schema)
  const out: Entry[] = []
  for (const [base, s] of by) {
    if ([...s.kinds].every((k) => k === 'sync')) continue // not a content change (TES: sync keeps "outdated" honest)
    const did = `drafts.${base}`
    const newDraft = s.up.get(did), newPub = s.up.get(base)
    const prevDraft = prev.get(did) ?? null
    // The published version before this write: from `previous` when the write touched it, else the committed one.
    const prevPub = prev.has(base) ? prev.get(base) ?? null : raw.get(base) ?? null
    const ref = newPub ?? newDraft ?? prev.get(base) ?? prevDraft ?? undefined
    if (!ref) continue
    const type = String(ref._type)
    if (isNoteType(type)) continue // TES-586: the notes service records note.* events (shared notes only)
    const asset = ASSET_TYPES.has(type)
    let verb: string | undefined
    for (const k of s.kinds) { const v = KIND_VERB[k]; if (v && (!verb || PRIORITY.indexOf(v) < PRIORITY.indexOf(verb))) verb = v }
    if (!verb) {
      if (s.del.size && !s.up.size) verb = 'deleted'
      else verb = (newDraft ? prevDraft || prevPub : prevPub) ? 'edited' : 'created'
    }
    if (asset) verb = verb === 'created' ? ((newPub ?? newDraft)?.replaces ? 'replaced' : 'uploaded') : verb === 'edited' ? 'updated' : verb
    // Field paths only. A first draft of a published document is compared with the published version.
    let changes: string[] | undefined
    // Large writes (imports): field paths for the documents the event lists, not for every one.
    if (out.length < MAX_DOCUMENTS && ['edited', 'updated', 'restored', 'created', 'published', 'translated', 'duplicated'].includes(verb)) {
      const after = verb === 'published' ? newPub : newDraft ?? newPub
      const before = verb === 'published' ? prevPub : newDraft ? prevDraft ?? prevPub : prevPub
      if (after) {
        const paths = [...new Set(diffDocuments(before ?? {}, after, MAX_CHANGES).map((c) => c.path).filter(Boolean))]
        changes = (verb === 'created' || verb === 'duplicated' || verb === 'translated' ? [...new Set(paths.map((p) => p.split(/[.[]/)[0]))] : paths).slice(0, MAX_CHANGES)
      }
    }
    const t = schema.get(type)
    // TES-455: private documents keep no title (before or after the write: a title must not outlive its privacy).
    const hidden = isPrivateDoc(ref, privacy) || [newPub, newDraft, prevPub, prevDraft].some((d) => d && isPrivateDoc(d, privacy))
    // TES-982: nor does a private file of the media library keep its name.
    const closed = asset && [newPub, prevPub].some((d) => d && isPrivateLibraryFile(d))
    const label = asset ? (!closed && typeof ref.originalFilename === 'string' ? ref.originalFilename : null) : hidden ? null : documentTitle(t, ref, ctx.project.settings.i18n.defaultLanguage) || null
    const untitled = !asset && !hidden && !label ? (t?.title || type) : undefined
    out.push({ id: base, type, label, action: verb, revision: s.up.size ? w.transactionId : null, ...(changes ? { changes } : {}), category: asset ? 'media' : 'content', ...(untitled ? { untitled } : {}) })
  }
  return out
}

/**
 * TES-472: a document's title and type for events other modules record (agent actions, reviews, schedules), so their
 * summaries name the document instead of its id. Private documents keep no title, as in documentsOf; the type is
 * returned either way so the activity scope hides the event from readers of other types.
 */
export function documentRef(app: App, ctx: Pick<Ctx, 'project' | 'ds'>, id: string, previous?: ReadonlyMap<string, Doc | null>): { label: string | null; type: string | null } {
  try {
    const base = baseOf(id)
    const raw = app.store.load(ctx.ds)
    // A draft the write just deleted (a rejected review) is only in `previous`.
    const draft = raw.get(`drafts.${base}`) ?? previous?.get(`drafts.${base}`) ?? undefined
    const pub = raw.get(base) ?? previous?.get(base) ?? undefined
    const doc = draft ?? pub
    if (!doc) return { label: null, type: null }
    const schema = app.schemas.get(ctx.project.id)
    const type = String(doc._type)
    const privacy = privacyOf(schema)
    if ([pub, draft].some((d) => d && isPrivateDoc(d, privacy))) return { label: null, type }
    return { label: documentTitle(schema.get(type), doc, ctx.project.settings.i18n.defaultLanguage) || null, type }
  } catch { return { label: null, type: null } }
}

/** The automation behind a write, with its name (details of automation events). */
function automationOf(app: App, ctx: Ctx, w: PreparedWrite): Record<string, unknown> | null {
  const a = w.agent
  if (a?.via !== 'automation' || !a.automation) return null
  let name: string | null = null
  try { name = automations(app).store.automation(ctx.project.id, a.automation)?.title ?? null } catch { name = null }
  return { id: a.automation, name, run: a.runId ?? null, depth: a.depth ?? null }
}

function agentOf(w: PreparedWrite): Record<string, unknown> | null {
  const a = w.agent
  if (!a || a.via === 'automation') return null
  const out: Record<string, unknown> = { kind: a.kind }
  for (const k of ['label', 'action', 'provider', 'model', 'client'] as const) if (a[k]) out[k] = a[k]
  return out
}

interface EmitInput {
  app: App
  projectId: string
  dataset: string
  actor: ActivityInput['actor']
  docs: Entry[]
  transactionId: string | null
  details: Record<string, unknown>
  via?: Via
  client?: string | null
  tool?: string | null
  /** TES-470: false for form submissions: no IP address or user agent (src/forms/submit.ts stores neither). */
  clientInfo?: boolean
}

/** Record the events of a set of documents: one event for one document (edits coalesce), else one bulk event. */
export function emitContent(o: EmitInput): string | null {
  const log = o.app.activity
  const { docs } = o
  if (!docs.length) return null
  const closers = docs.filter((d) => d.action !== 'edited' && d.action !== 'updated').map((d) => d.id)
  if (closers.length) log.closeEdits(o.projectId, o.dataset, closers)
  const tool = o.tool ?? null
  if (docs.length === 1) {
    const d = docs[0]
    const ns = d.category === 'media' ? 'asset' : 'document'
    const action = `${ns}.${d.action}` as ContentAction
    return log.recordContent({
      action, category: d.category, projectId: o.projectId, dataset: o.dataset, actor: o.actor, via: o.via, client: o.client,
      target: { type: ns, id: d.id, label: d.label ?? null }, docType: d.type ?? null, revision: d.revision ?? null, changes: d.changes ?? null,
      summary: contentSummary({ action, label: d.label, type: d.category === 'media' ? null : d.type, id: d.id, tool, untitled: d.untitled }),
      details: { ...o.details, ...(o.transactionId ? { transactionId: o.transactionId } : {}), ...(tool ? { tool } : {}) },
      coalesce: d.action === 'edited' || d.action === 'updated', clientInfo: o.clientInfo,
    })
  }
  const media = docs.every((d) => d.category === 'media')
  const ns = media ? 'asset' : 'document'
  const verbs = new Set(docs.map((d) => d.action))
  const action = `${ns}.${verbs.size === 1 ? docs[0].action : 'bulk'}` as ContentAction
  const types = new Set(docs.map((d) => d.type))
  return log.recordContent({
    action, category: media ? 'media' : 'content', projectId: o.projectId, dataset: o.dataset, actor: o.actor, via: o.via, client: o.client, clientInfo: o.clientInfo,
    target: { type: media ? 'assets' : 'documents', id: null, label: `${docs.length} ${media ? 'assets' : 'documents'}` }, docType: types.size === 1 ? docs[0].type ?? null : null,
    revision: o.transactionId, summary: contentSummary({ action, n: docs.length, tool }),
    details: {
      ...o.details, ...(o.transactionId ? { transactionId: o.transactionId } : {}), ...(tool ? { tool } : {}), total: docs.length,
      documents: docs.slice(0, MAX_DOCUMENTS).map(({ category: _c, untitled: _u, ...d }) => ({ ...d, ...(d.changes ? { changes: d.changes.slice(0, 20) } : {}) })),
    },
  })
}

/** The commit listener: one event per transaction, or collected into the MCP tool call it belongs to. */
export function onContentCommit(app: App, ctx: Ctx, w: PreparedWrite) {
  const docs = documentsOf(app, ctx, w)
  if (!docs.length) return
  const scope = callScope()
  // Automations started by an MCP write run on their own (their writes are the automation's, not the call's).
  if (scope && w.agent?.via !== 'automation') {
    scope.writes.push({ projectId: ctx.project.id, organizationId: ctx.access.organizationId ?? null, dataset: ctx.ds.name, transactionId: w.transactionId, documents: docs })
    return
  }
  const automation = automationOf(app, ctx, w)
  const agent = agentOf(w)
  const submission = [...w.kinds.values()].includes('submit') // TES-470: a form submission (with its files)
  emitContent({ app, projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, docs, transactionId: w.transactionId, ...(submission ? { clientInfo: false } : {}),
    details: { ...(submission ? { submission: true } : {}), ...(automation ? { automation } : {}), ...(agent ? { agent } : {}), ...(w.erasure ? { erasure: w.erasure } : {}) } })
}

/**
 * The end of an MCP tool call that wrote content: one event per project and dataset with every document the call
 * touched (a document written twice keeps its strongest verb and its last revision).
 */
export function recordCallWrites(app: App, scope: CallScope, actor: ActivityInput['actor'], opts: { details?: Record<string, unknown>; outcome?: 'success' | 'failed' }) {
  const groups = new Map<string, { w: CollectedWrite; docs: Map<string, Entry>; txs: string[] }>()
  for (const w of scope.writes) {
    const key = `${w.projectId}|${w.dataset}`
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { w, docs: new Map(), txs: [] }))
    g.txs.push(w.transactionId)
    for (const d of w.documents) {
      const cur = g.docs.get(d.id)
      if (!cur) { g.docs.set(d.id, { ...d }); continue }
      const verb = PRIORITY.indexOf(d.action) < PRIORITY.indexOf(cur.action) ? d.action : cur.action
      g.docs.set(d.id, { ...cur, ...d, action: verb, revision: d.revision ?? cur.revision, changes: [...new Set([...(cur.changes ?? []), ...(d.changes ?? [])])].slice(0, MAX_CHANGES) })
    }
  }
  for (const g of groups.values()) {
    emitContent({ app, projectId: g.w.projectId, dataset: g.w.dataset, actor, docs: [...g.docs.values()], transactionId: g.txs[g.txs.length - 1] ?? null,
      via: 'mcp', client: scope.client, tool: scope.tool,
      details: { ...(opts.details ?? {}), credential: scope.credential, ...(g.txs.length > 1 ? { transactions: g.txs.slice(0, 50) } : {}) } })
  }
}
