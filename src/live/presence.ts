// TES-434: presence. Who has a document open and in which field, and agents that just wrote to it
// (internal/realtime-design.md#presence; docs/guides/collaboration.md; docs/reference/http-api/querying.md#presence).
//
// The Studio announces itself with POST /p/:pid/v1/data/presence/:dataset (on open, when the focused field changes and
// every PRESENCE.heartbeatSeconds) and reads the others from the answer and from `presence` events on its live stream
// (GET …/data/live/:dataset?presence=1&session=<id>). Rows live in the `presence` table (016_presence.sql), so every
// process on one database answers the same list; the process that took the heartbeat tells its streams at once.
//
// Rules:
//  - Only principals with content:read on the dataset (never anonymous, never write-only tokens) who may read the
//    document (ContentService.canRead, both versions) announce or see presence; anything else is 404 like a missing document.
//  - Who someone is comes from the authenticated principal, never from the body. A session id is scoped to its principal.
//  - "See as another user" (TES-493) reads presence but never announces it.
//  - Rows expire PRESENCE.ttlSeconds after the last heartbeat; a closed live stream ends its session's rows after a
//    short grace (a reconnect keeps them).
//  - A caret or selection inside a Portable Text field (`selection`: block and span keys and offsets) rides with the
//    heartbeat of its field path; it is validated and capped like the path.
//  - Several processes on one Postgres database: each change is announced on the NOTIFY channel PRESENCE_CHANNEL (the
//    project and dataset ids only: every role of the database can LISTEN), so the other processes re-read that dataset's
//    presence and tell their streams at once (SQLite is one process: nothing to announce).
//  - Paths and carets are for those in the document: the stream sends them only to tabs in it, GET only with the
//    caller's `session` in it (get_document keeps the path: an agent checks it before it writes).
//  - Heartbeats are capped per principal (PRESENCE.maxBeatsPerWindow) and never count toward the API quota.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { AgentTag } from '../store/types.ts'
import { stmt } from '../store/sqlite/db.ts'
import { isWriteOnly, principalKey, assertCan } from '../auth/permissions.ts'
import { SepareError, badRequest, documentNotFound, unauthorized } from '../lib/errors.ts'
import { canonicalPath } from '../content/paths.ts' // TES-670
import { live } from './index.ts'
import { baseOf } from '../lib/names.ts'
import { authorLabels } from '../identity/author-label.ts' // 0.121

/** Timings and caps (constants; tests change them). */
export const PRESENCE = {
  /** How often the Studio sends a heartbeat. */
  heartbeatSeconds: 15,
  /** A row lives this long after its last heartbeat. */
  ttlSeconds: 45,
  /** An agent's write shows this long. */
  agentTtlSeconds: 20,
  /** Live rows one principal may hold; older ones are replaced. */
  maxPerPrincipal: 50,
  /** Sessions (tabs) one principal may hold in one document; older ones are replaced (security review, W-E). */
  maxSessionsPerDocument: 5,
  /** A document's presence is published at most this often (ms); changes in between go out together. */
  publishMs: 300,
  /** After a live stream closes, its session's rows go unless a new stream of the session opened meanwhile. */
  closeGraceMs: 5000,
  /** Expired rows are deleted at most this often. */
  sweepMs: 10_000,
  /** Heartbeats (with carets) one principal may send per window; more is 429 presence_rate_limited (security review). */
  maxBeatsPerWindow: 60,
  /** The window of maxBeatsPerWindow (ms). */
  beatWindowMs: 10_000,
  /** Postgres: datasets re-read after other processes' notifications, at most this many per flush… */
  remotePerFlush: 4,
  /** …and a flush at most this often (ms): notifications in between are coalesced per dataset. */
  remoteFlushMs: 250,
  /** Notifications taken per second at most; more are dropped (the next one, or the next heartbeat, catches up). */
  remoteMaxPerSecond: 200,
}

export type PresenceState = 'viewing' | 'editing'
export interface PresenceEntry {
  /** The tab (a random id the Studio chose), or `agent:<…>` for an agent's write. */
  session: string
  kind: 'user' | 'token' | 'agent'
  /** User id, token id, or the agent's id. */
  id: string
  name: string
  /** The field (an index path such as `title` or `seo.title`), or null for the document as a whole. */
  path: string | null
  state: PresenceState
  /** The last heartbeat. */
  at: string
  /** The caller's own entry (another tab of theirs, or this one). */
  self?: boolean
  /** The caret or selection inside the Portable Text field at `path` (block and span keys, offsets in the span's text). */
  selection?: PresenceSelection
}

/** A point in Portable Text: the block's `_key`, the span's `_key` (none on a block object) and the offset in its text. */
export interface SelectionPoint { block: string; child?: string; offset: number }
export interface PresenceSelection { anchor: SelectionPoint; focus: SelectionPoint }

/** TES-434: the NOTIFY channel of presence changes (Postgres; payload: ids only). */
export const PRESENCE_CHANNEL = 'separe_presence'

interface Row { document_id: string; principal: string; session: string; document_type: string; path: string | null; state: string; kind: string; author: string; label: string | null; updated_at: string; expires_at: string; selection?: string | null }

const SESSION = /^[A-Za-z0-9_-]{8,64}$/
/** A field path is the strict one of paths.ts (`title`, `title.pt-BR`, `items[0]`, `body[_key=="a1"]`); its first segment must be a field of the type. */
const MAX_PATH = 120
const iso = (ms: number) => new Date(ms).toISOString()
/** A block or span key in a selection (the Studio's keys; others are not transported). */
const KEY = /^[A-Za-z0-9_-]{1,64}$/
const MAX_OFFSET = 1_000_000
const SELECTION_HINT = '{ "path": "body", "selection": { "anchor": { "block": "a1", "child": "s1", "offset": 3 }, "focus": { "block": "a1", "child": "s1", "offset": 3 } } }'

function point(v: unknown, what: string): SelectionPoint {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest(`selection.${what} must be { block, child?, offset }`, undefined, SELECTION_HINT)
  const p = v as Record<string, unknown>
  const extra = Object.keys(p).filter((k) => k !== 'block' && k !== 'child' && k !== 'offset')
  if (extra.length) throw badRequest(`selection.${what} has unknown keys: ${extra.slice(0, 3).join(', ')}`, undefined, SELECTION_HINT)
  if (typeof p.block !== 'string' || !KEY.test(p.block)) throw badRequest(`selection.${what}.block must be a block _key (letters, digits, "_" or "-", up to 64)`, undefined, SELECTION_HINT)
  if (p.child !== undefined && p.child !== null && (typeof p.child !== 'string' || !KEY.test(p.child))) throw badRequest(`selection.${what}.child must be a span _key`, undefined, SELECTION_HINT)
  if (typeof p.offset !== 'number' || !Number.isInteger(p.offset) || p.offset < 0 || p.offset > MAX_OFFSET) throw badRequest(`selection.${what}.offset must be a whole number from 0 to ${MAX_OFFSET}`, undefined, SELECTION_HINT)
  return { block: p.block, ...(typeof p.child === 'string' ? { child: p.child } : {}), offset: p.offset }
}

/** A heartbeat's `selection` (null when absent); 400 on anything but block and span keys with offsets. */
export function parseSelection(v: unknown): PresenceSelection | null {
  if (v === undefined || v === null) return null
  if (typeof v !== 'object' || Array.isArray(v)) throw badRequest('selection must be { anchor, focus }', undefined, SELECTION_HINT)
  const s = v as Record<string, unknown>
  const extra = Object.keys(s).filter((k) => k !== 'anchor' && k !== 'focus')
  if (extra.length) throw badRequest(`selection has unknown keys: ${extra.slice(0, 3).join(', ')}`, undefined, SELECTION_HINT)
  return { anchor: point(s.anchor, 'anchor'), focus: point(s.focus, 'focus') }
}

/** A stored selection, read back defensively (null when it is not one). */
function storedSelection(text: string | null | undefined): PresenceSelection | undefined {
  if (!text) return undefined
  try { return parseSelection(JSON.parse(text)) ?? undefined } catch { return undefined }
}

/** Who the principal is for presence; null when it may not announce itself (anonymous). */
function identity(ctx: Ctx): { principal: string; kind: 'user' | 'token' | 'agent'; author: string; label: string | null } | null {
  const p = ctx.access.principal
  const key = principalKey(p)
  if (!key) return null
  const agent = ctx.access.agent ?? (p.kind === 'user' ? p.agent : undefined)
  if (agent) return { principal: key, kind: 'agent', author: ctx.access.author, label: agentLabel(agent) }
  if (p.kind === 'user') return { principal: key, kind: 'user', author: p.user.id, label: null }
  return { principal: key, kind: 'token', author: ctx.access.author, label: null }
}

export function agentLabel(a: AgentTag): string {
  return a.agentName || a.client || a.label || (a.action === 'assistant' ? 'Assistant' : 'Agent')
}

/** May this caller see or announce presence in the dataset at all? Throws the same errors as a draft read. */
export function presenceAccess(ctx: Ctx): void {
  const a = ctx.access
  if (a.principal.kind === 'anonymous') throw unauthorized('Presence is for members and agents: sign in or send a token', 'Send Authorization: Bearer <token with content:read>')
  if (isWriteOnly(a)) throw new SepareError(403, 'write_only_token', 'This token can only create documents; it cannot read content', { hint: 'Use a token with content:read' })
  assertCan(a, 'content:read', ctx.ds.name)
}

export class Presence {
  #app: App
  #lastSweep = 0
  /** Open live streams per `<principal>\0<session>` (a session's rows end when its last stream closes). */
  #streams = new Map<string, number>()
  #timers = new Set<ReturnType<typeof setTimeout>>()

  /** Postgres: this instance's id in NOTIFY payloads (its own announcements are not handled twice), and the unsubscribe. */
  #origin = Math.random().toString(36).slice(2, 10)
  #unlisten: (() => void) | null = null

  constructor(app: App) {
    this.#app = app
    // Several processes on one Postgres database: hear the presence changes of the others at once.
    const db = app.admin.db as unknown as { listen?: (channel: string, fn: (payload: string) => void) => () => void }
    if (typeof db.listen === 'function') {
      try { this.#unlisten = db.listen(PRESENCE_CHANNEL, (payload) => this.#remote(payload)) } catch (e) { console.error('[presence] LISTEN failed; other processes are seen with the next heartbeat', e) }
    }
  }

  /**
   * A presence change announced by another process (Postgres NOTIFY): `{ o, s, p, d }` (origin, schema, project,
   * dataset). Any role of the database can send one, so it is only a hint: the dataset is queued (coalesced), re-read
   * from the table at most PRESENCE.remotePerFlush datasets every PRESENCE.remoteFlushMs, and the documents whose
   * presence differs from what this process last published are published, with the per-subscriber checks of a local
   * change. Malformed payloads, other schemas, unknown projects or datasets and anything past
   * PRESENCE.remoteMaxPerSecond are ignored.
   */
  #remote(payload: string) {
    const now = Date.now()
    if (now - this.#remoteWindow.start >= 1000) this.#remoteWindow = { start: now, n: 0 }
    if (++this.#remoteWindow.n > PRESENCE.remoteMaxPerSecond) return
    if (payload.length > 1000) return
    let m: unknown
    try { m = JSON.parse(payload) } catch { return }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return
    const { o, s, p, d } = m as Record<string, unknown>
    const ok = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 100
    if (o === this.#origin || !ok(p) || !ok(d)) return
    if ((s ?? '') !== this.#schema()) return
    const key = `${p}\0${d}`
    if (this.#remoteQueue.has(key)) return
    const project = this.#app.admin.project(p as string)
    if (!project || !this.#app.admin.datasets(project.id).some((x) => x.id === d)) return
    this.stats.remoteNotifications++
    this.#remoteQueue.set(key, { projectId: project.id, datasetId: d as string })
    this.#scheduleRemote()
  }

  #scheduleRemote() {
    if (this.#remoteTimer || !this.#remoteQueue.size) return
    this.#remoteTimer = setTimeout(() => {
      this.#remoteTimer = null
      let n = 0
      for (const [key, w] of this.#remoteQueue) {
        if (n++ >= PRESENCE.remotePerFlush) break
        this.#remoteQueue.delete(key)
        try { this.#reread(w.projectId, w.datasetId) } catch { /* shutting down */ }
      }
      this.#scheduleRemote()
    }, PRESENCE.remoteFlushMs)
    this.#remoteTimer.unref?.()
  }

  #rows(projectId: string, datasetId: string): Map<string, Row[]> {
    const rows = stmt(this.#app.admin.db, 'SELECT * FROM presence WHERE project_id = ? AND dataset_id = ? AND expires_at > ? ORDER BY document_id, updated_at')
      .all(projectId, datasetId, iso(Date.now())) as unknown as Row[]
    const by = new Map<string, Row[]>()
    for (const r of rows) { let l = by.get(r.document_id); if (!l) by.set(r.document_id, (l = [])); l.push(r) }
    return by
  }

  /** What changed in a dataset (by another process): publish the documents whose presence differs from what was seen. */
  #reread(projectId: string, datasetId: string) {
    this.stats.remoteReads++
    const by = this.#rows(projectId, datasetId)
    const seen = this.#seenOf(projectId, datasetId)
    for (const d of new Set([...by.keys(), ...seen.keys()])) {
      if ((seen.get(d) ?? '') !== signature(by.get(d) ?? [])) this.#throttled(projectId, datasetId, d, false)
    }
  }

  /**
   * Per dataset, each document's presence as this process last published it (a signature without times), so a re-read
   * after another process's notification publishes only what changed.
   */
  #seen = new Map<string, Map<string, string>>()
  #seenOf(projectId: string, datasetId: string): Map<string, string> {
    const key = `${projectId}\0${datasetId}`
    let m = this.#seen.get(key)
    if (!m) {
      if (this.#seen.size >= 1000) this.#seen.clear()
      this.#seen.set(key, (m = new Map()))
    }
    return m
  }

  /**
   * A stream with presence opened on this dataset (Postgres): take what is there now as the baseline, so a later
   * change on another process (a leave included) is noticed.
   */
  watch(projectId: string, datasetId: string): void {
    if (!this.#unlisten || this.#seen.has(`${projectId}\0${datasetId}`)) return
    const seen = this.#seenOf(projectId, datasetId)
    for (const [d, rs] of this.#rows(projectId, datasetId)) seen.set(d, signature(rs))
  }

  #schema(): string { return (this.#app.admin.db as unknown as { schema?: string }).schema ?? '' }

  /** Tell the other processes (Postgres) that presence in a dataset changed (no document ids on the channel). */
  #announce(projectId: string, datasetId: string) {
    const db = this.#app.admin.db as unknown as { notify?: (channel: string, payload: string) => void }
    if (typeof db.notify !== 'function') return
    try { db.notify(PRESENCE_CHANNEL, JSON.stringify({ o: this.#origin, s: this.#schema(), p: projectId, d: datasetId })) } catch { /* shutting down */ }
  }

  /** Heartbeats per principal in the current window (PRESENCE.maxBeatsPerWindow). */
  #beats = new Map<string, { start: number; n: number }>()
  #rateLimit(principal: string) {
    const now = Date.now()
    let w = this.#beats.get(principal)
    if (!w || now - w.start >= PRESENCE.beatWindowMs) {
      if (this.#beats.size >= 10_000) for (const [k, v] of this.#beats) if (now - v.start >= PRESENCE.beatWindowMs) this.#beats.delete(k)
      this.#beats.set(principal, (w = { start: now, n: 0 }))
    }
    if (++w.n <= PRESENCE.maxBeatsPerWindow) return
    const retry = Math.max(1, Math.ceil((w.start + PRESENCE.beatWindowMs - now) / 1000))
    throw new SepareError(429, 'presence_rate_limited', `More than ${PRESENCE.maxBeatsPerWindow} presence updates in ${PRESENCE.beatWindowMs / 1000} seconds from this credential`, {
      details: { limit: PRESENCE.maxBeatsPerWindow, windowSeconds: PRESENCE.beatWindowMs / 1000, retryAfterSeconds: retry },
      hint: `Send a heartbeat every ${PRESENCE.heartbeatSeconds} seconds and when the field or caret changes (batched, about once a second); retry after ${retry} s`,
      headers: { 'Retry-After': String(retry) },
    })
  }

  stats = { remoteNotifications: 0, remoteReads: 0 }
  #remoteQueue = new Map<string, { projectId: string; datasetId: string }>()
  #remoteTimer: ReturnType<typeof setTimeout> | null = null
  #remoteWindow = { start: 0, n: 0 }

  /** The document as the caller may read it (draft and published both readable), or null. */
  documentFor(ctx: Ctx, documentId: string): Doc | null {
    const raw = this.#app.store.load(ctx.ds)
    const base = baseOf(documentId)
    const pub = raw.get(base) ?? null
    const draft = raw.get(`drafts.${base}`) ?? null
    if (!pub && !draft) return null
    for (const d of [pub, draft]) if (d && !this.#app.content.canRead(ctx, d)) return null
    return (draft ?? pub)!
  }

  #doc(ctx: Ctx, documentId: unknown): { id: string; doc: Doc } {
    if (typeof documentId !== 'string' || !documentId) throw badRequest('documentId is required', undefined, '{ "session": "<tab id>", "documentId": "post-1", "path": "title" }')
    const id = baseOf(documentId)
    const doc = this.documentFor(ctx, id)
    if (!doc) throw documentNotFound(id)
    return { id, doc }
  }

  /** Announce (or refresh) the caller's presence in a document; returns the document's presence list. */
  heartbeat(ctx: Ctx, input: { session?: unknown; documentId?: unknown; path?: unknown; state?: unknown; selection?: unknown }): { documentId: string; presence: PresenceEntry[] } {
    presenceAccess(ctx)
    const session = this.#session(input.session)
    const { id, doc } = this.#doc(ctx, input.documentId)
    const path = input.path === undefined || input.path === null || input.path === '' ? null : String(input.path)
    // Security review (W-E): others see the path as "In <field>", so only real field paths of this type are taken.
    if (path !== null) {
      const fields = this.#app.schemas.get(ctx.project.id).get(doc._type)?.fields ?? []
      const first = path.split(/[.[]/)[0]
      if (canonicalPath(path, MAX_PATH) === null || !fields.some((f) => f.name === first)) {
        throw badRequest(`path must be a field path of a ${doc._type} document, such as "${fields[0]?.name ?? 'title'}"`, undefined, `{ "path": "${fields[0]?.name ?? 'title'}" }`)
      }
    }
    // A caret or selection belongs to the field it is in: never without a path.
    const sel = parseSelection(input.selection)
    if (sel && path === null) throw badRequest('selection needs the path of the Portable Text field it is in', undefined, SELECTION_HINT)
    const selection = sel ? JSON.stringify(sel) : null
    const state: PresenceState = input.state === 'editing' ? 'editing' : 'viewing'
    const who = identity(ctx)
    if (who) this.#rateLimit(who.principal)
    const seeAs = ctx.access.principal.kind === 'user' && !!ctx.access.principal.seeAs
    if (who && !seeAs) {
      const now = Date.now()
      const before = this.#row(ctx, id, who.principal, session)
      this.#write(ctx, { id, type: doc._type, principal: who.principal, session, path, state, selection, kind: who.kind, author: who.author, label: who.label, now, ttl: PRESENCE.ttlSeconds })
      if (!before || before.path !== path || before.state !== state || (before.selection ?? null) !== selection || before.expires_at < iso(now)) this.#changed(ctx, id)
    }
    // The caller is in the document now: the whole list, paths and carets included.
    return { documentId: id, presence: this.list(ctx, id, { full: true }) }
  }

  /** The caller leaves a document (or, without documentId, every document of the session). */
  leave(ctx: Ctx, input: { session?: unknown; documentId?: unknown }): { left: number } {
    presenceAccess(ctx)
    const session = this.#session(input.session)
    const who = identity(ctx)
    if (!who) return { left: 0 }
    const db = this.#app.admin.db
    const docs = input.documentId === undefined || input.documentId === null
      ? (stmt(db, 'SELECT document_id FROM presence WHERE project_id = ? AND dataset_id = ? AND principal = ? AND session = ?').all(ctx.project.id, ctx.ds.id, who.principal, session) as { document_id: string }[]).map((r) => r.document_id)
      : [baseOf(String(input.documentId))]
    let left = 0
    for (const d of docs) {
      const n = Number(stmt(db, 'DELETE FROM presence WHERE project_id = ? AND dataset_id = ? AND document_id = ? AND principal = ? AND session = ?').run(ctx.project.id, ctx.ds.id, d, who.principal, session).changes)
      if (n) { left += n; this.#changed(ctx, d) }
    }
    return { left }
  }

  /**
   * Who is in a document now, as the caller may see it (404 when the caller may not read the document). Paths and
   * carets only for those in it (`full`, or the caller's `session` has a live row there); `paths` keeps the path
   * without carets (get_document: an agent checks which field someone is in before it writes).
   */
  list(ctx: Ctx, documentId: string, view: { full?: boolean; session?: unknown; paths?: boolean } = {}): PresenceEntry[] {
    presenceAccess(ctx)
    const { id } = this.#doc(ctx, documentId)
    this.#sweep()
    const rows = stmt(this.#app.admin.db, 'SELECT * FROM presence WHERE project_id = ? AND dataset_id = ? AND document_id = ? AND expires_at > ? ORDER BY updated_at')
      .all(ctx.project.id, ctx.ds.id, id, iso(Date.now())) as unknown as Row[]
    const mine = identity(ctx)?.principal
    const inDoc = !!view.full || this.#in(rows, mine, view.session)
    return rows.map((r) => limitEntry(this.#entry(ctx.project.id, r, mine), inDoc, !!view.paths))
  }

  /**
   * The documents of the dataset with someone present that the caller may read: who is there. Paths and carets only
   * in the documents the caller's `session` is in (as the live stream's dataset events).
   */
  listDataset(ctx: Ctx, session?: unknown): { documentId: string; type: string; presence: PresenceEntry[] }[] {
    presenceAccess(ctx)
    this.#sweep()
    const mine = identity(ctx)?.principal
    const out: { documentId: string; type: string; presence: PresenceEntry[] }[] = []
    for (const [d, rs] of this.#rows(ctx.project.id, ctx.ds.id)) {
      const doc = this.documentFor(ctx, d)
      const inDoc = this.#in(rs, mine, session)
      if (doc) out.push({ documentId: d, type: doc._type, presence: rs.map((r) => limitEntry(this.#entry(ctx.project.id, r, mine), inDoc, false)) })
    }
    return out
  }

  /** Is the caller's session (theirs, a valid id) among these rows? */
  #in(rows: Row[], mine: string | undefined, session: unknown): boolean {
    return !!mine && typeof session === 'string' && SESSION.test(session) && rows.some((r) => r.principal === mine && r.session === session)
  }

  /**
   * An agent wrote to documents (the live hook, after the commit): it shows as present in each, at the first changed
   * field, for PRESENCE.agentTtlSeconds.
   */
  agentWrote(ctx: Ctx, agent: AgentTag, docs: { id: string; type: string; field: string | null }[]): void {
    const now = Date.now()
    const runKey = agent.aiRunId ?? agent.runId ?? agent.tokenId ?? ctx.access.author
    const session = `agent-${String(runKey).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'write'}`
    const principal = principalKey(ctx.access.principal) ?? `agent:${ctx.access.author}`
    for (const d of docs) {
      this.#write(ctx, { id: d.id, type: d.type, principal, session, path: d.field, state: 'editing', selection: null, kind: 'agent', author: agent.agentId ?? ctx.access.author, label: agentLabel(agent), now, ttl: PRESENCE.agentTtlSeconds })
      this.#changed(ctx, d.id)
      // The row expires on its own; tell the streams when it does.
      const t = setTimeout(() => { this.#timers.delete(t); this.#sweep(true) }, PRESENCE.agentTtlSeconds * 1000 + 50)
      t.unref?.()
      this.#timers.add(t)
    }
  }

  /** A live stream of this session opened (the session's rows stay while one is open). */
  streamOpened(principal: string, session: string): void {
    const k = `${principal}\0${session}`
    this.#streams.set(k, (this.#streams.get(k) ?? 0) + 1)
  }

  /** A live stream closed: after the grace, the session's rows go unless another stream of it is open. */
  streamClosed(ctx: Ctx, principal: string, session: string): void {
    const k = `${principal}\0${session}`
    const n = (this.#streams.get(k) ?? 1) - 1
    if (n > 0) { this.#streams.set(k, n); return }
    this.#streams.delete(k)
    const t = setTimeout(() => {
      this.#timers.delete(t)
      if (this.#streams.has(k)) return
      const db = this.#app.admin.db
      let rows: { document_id: string }[]
      try {
        rows = stmt(db, 'SELECT document_id FROM presence WHERE project_id = ? AND dataset_id = ? AND principal = ? AND session = ?').all(ctx.project.id, ctx.ds.id, principal, session) as { document_id: string }[]
        if (!rows.length) return
        stmt(db, 'DELETE FROM presence WHERE project_id = ? AND dataset_id = ? AND principal = ? AND session = ?').run(ctx.project.id, ctx.ds.id, principal, session)
      } catch { return } // the server is shutting down, or the database is busy: the rows expire on their own
      for (const r of rows) this.#changed(ctx, r.document_id)
    }, PRESENCE.closeGraceMs)
    t.unref?.()
    this.#timers.add(t)
  }

  /** Server shutdown (and tests): stop the timers. */
  close(): void {
    for (const t of this.#timers) clearTimeout(t)
    this.#timers.clear(); this.#published.clear()
    if (this.#remoteTimer) clearTimeout(this.#remoteTimer)
    this.#remoteTimer = null; this.#remoteQueue.clear()
    this.#unlisten?.(); this.#unlisten = null
  }

  #session(v: unknown): string {
    if (typeof v !== 'string' || !SESSION.test(v)) throw badRequest('session must be 8 to 64 letters, digits, "_" or "-" (a random id per tab)', undefined, '{ "session": "k3j4h5g6f7d8", "documentId": "post-1" }')
    return v
  }

  #row(ctx: Ctx, id: string, principal: string, session: string): Row | undefined {
    return stmt(this.#app.admin.db, 'SELECT * FROM presence WHERE project_id = ? AND dataset_id = ? AND document_id = ? AND principal = ? AND session = ?')
      .get(ctx.project.id, ctx.ds.id, id, principal, session) as unknown as Row | undefined
  }

  #write(ctx: Ctx, w: { id: string; type: string; principal: string; session: string; path: string | null; state: PresenceState; selection: string | null; kind: string; author: string; label: string | null; now: number; ttl: number }) {
    const db = this.#app.admin.db
    stmt(db, `INSERT INTO presence (project_id, dataset_id, document_id, principal, session, document_type, path, state, selection, kind, author, label, updated_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (project_id, dataset_id, document_id, principal, session) DO UPDATE SET document_type = excluded.document_type, path = excluded.path, state = excluded.state,
      selection = excluded.selection, kind = excluded.kind, author = excluded.author, label = excluded.label, updated_at = excluded.updated_at, expires_at = excluded.expires_at`)
      .run(ctx.project.id, ctx.ds.id, w.id, w.principal, w.session, w.type, w.path, w.state, w.selection, w.kind, w.author, w.label, iso(w.now), iso(w.now + w.ttl * 1000))
    // A principal holds at most PRESENCE.maxSessionsPerDocument sessions in one document, and PRESENCE.maxPerPrincipal live
    // rows in all: the oldest go (a script that opens many tabs or documents in a loop).
    const here = stmt(db, 'SELECT session FROM presence WHERE project_id = ? AND dataset_id = ? AND document_id = ? AND principal = ? AND expires_at > ? ORDER BY updated_at DESC')
      .all(ctx.project.id, ctx.ds.id, w.id, w.principal, iso(w.now)) as { session: string }[]
    for (const r of here.slice(PRESENCE.maxSessionsPerDocument)) {
      stmt(db, 'DELETE FROM presence WHERE project_id = ? AND dataset_id = ? AND document_id = ? AND principal = ? AND session = ?').run(ctx.project.id, ctx.ds.id, w.id, w.principal, r.session)
    }
    const live = stmt(db, 'SELECT project_id, dataset_id, document_id, session FROM presence WHERE principal = ? AND expires_at > ? ORDER BY updated_at DESC').all(w.principal, iso(w.now)) as { project_id: string; dataset_id: string; document_id: string; session: string }[]
    for (const r of live.slice(PRESENCE.maxPerPrincipal)) {
      stmt(db, 'DELETE FROM presence WHERE project_id = ? AND dataset_id = ? AND document_id = ? AND principal = ? AND session = ?').run(r.project_id, r.dataset_id, r.document_id, w.principal, r.session)
    }
  }

  /** Delete expired rows (at most every PRESENCE.sweepMs) and tell the streams about the documents they left. */
  #sweep(force = false) {
    const now = Date.now()
    if (!force && now - this.#lastSweep < PRESENCE.sweepMs) return
    this.#lastSweep = now
    const db = this.#app.admin.db
    let rows: { project_id: string; dataset_id: string; document_id: string }[]
    try {
      rows = stmt(db, 'SELECT DISTINCT project_id, dataset_id, document_id FROM presence WHERE expires_at <= ?').all(iso(now)) as typeof rows
      if (!rows.length) return
      stmt(db, 'DELETE FROM presence WHERE expires_at <= ?').run(iso(now))
    } catch { return }
    for (const r of rows) {
      const project = this.#app.admin.project(r.project_id)
      const ds = project && this.#app.admin.datasets(r.project_id).find((d) => d.id === r.dataset_id)
      if (project && ds) this.#throttled(project.id, ds.id, r.document_id, true)
    }
  }

  /**
   * Last publish time and a pending (trailing) publish per document: at most one event per PRESENCE.publishMs.
   * `notify`: the change happened here, so the other processes are told too (with the publish, so they are throttled alike).
   */
  #published = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> | null; notify: boolean }>()
  #changed(ctx: Ctx, documentId: string) { this.#throttled(ctx.project.id, ctx.ds.id, documentId, true) }

  #throttled(projectId: string, datasetId: string, documentId: string, notify: boolean) {
    const k = `${datasetId}\0${documentId}`
    const now = Date.now()
    const cur = this.#published.get(k)
    if (cur?.timer) { if (notify) cur.notify = true; return } // a publish is due already; it reads the rows when it runs
    const wait = cur ? cur.at + PRESENCE.publishMs - now : 0
    if (wait <= 0) {
      this.#published.set(k, { at: now, timer: null, notify: false })
      if (this.#published.size > 5000) for (const [key, v] of this.#published) if (!v.timer && now - v.at > PRESENCE.publishMs) this.#published.delete(key)
      this.#publish(projectId, datasetId, documentId, notify)
      return
    }
    const entry = { at: cur!.at, timer: null as ReturnType<typeof setTimeout> | null, notify }
    entry.timer = setTimeout(() => {
      this.#timers.delete(entry.timer!)
      this.#published.set(k, { at: Date.now(), timer: null, notify: false })
      try { this.#publish(projectId, datasetId, documentId, entry.notify) } catch { /* shutting down */ }
    }, wait)
    entry.timer.unref?.()
    this.#timers.add(entry.timer)
    this.#published.set(k, entry)
  }

  /**
   * Tell the open streams of this process (each decides per subscriber whether it may know), and with `notify` the other
   * processes. `sessions`: who is in the document (`<principal>\0<session>`), so a stream knows whether its tab is.
   */
  #publish(projectId: string, datasetId: string, documentId: string, notify = false) {
    const rows = stmt(this.#app.admin.db, 'SELECT * FROM presence WHERE project_id = ? AND dataset_id = ? AND document_id = ? AND expires_at > ? ORDER BY updated_at')
      .all(projectId, datasetId, documentId, iso(Date.now())) as unknown as Row[]
    const sessions = new Set(rows.map((r) => `${r.principal}\0${r.session}`))
    live(this.#app).presence(datasetId, documentId, (mine) => rows.map((r) => this.#entry(projectId, r, mine)), sessions)
    if (this.#unlisten) {
      const seen = this.#seenOf(projectId, datasetId)
      if (rows.length) seen.set(documentId, signature(rows)); else seen.delete(documentId)
    }
    if (notify) this.#announce(projectId, datasetId)
  }

  #entry(projectId: string, r: Row, mine: string | undefined): PresenceEntry {
    const kind = (r.kind === 'agent' || r.kind === 'token' ? r.kind : 'user') as PresenceEntry['kind']
    const name = kind === 'agent' ? r.label || 'Agent' : nameOf(this.#app, projectId, kind, r.author)
    const selection = r.path ? storedSelection(r.selection) : undefined
    return { session: r.session, kind, id: r.author, name, path: r.path, state: r.state === 'editing' ? 'editing' : 'viewing', at: r.updated_at, ...(selection ? { selection } : {}), ...(mine && r.principal === mine ? { self: true } : {}) }
  }
}

/** An entry as someone outside the document sees it: no caret, and no path unless `paths`. */
function limitEntry(e: PresenceEntry, inDoc: boolean, paths: boolean): PresenceEntry {
  if (inDoc) return e
  const { selection: _s, ...rest } = e
  return paths ? rest : { ...rest, path: null }
}

/** A document's presence without times (who, where, caret): what a re-read compares. */
function signature(rows: Row[]): string {
  return rows.map((r) => [r.principal, r.session, r.kind, r.author, r.label ?? '', r.path ?? '', r.state, r.selection ?? ''].join('\u0001')).sort().join('\u0002')
}

const names = new WeakMap<App, Map<string, { name: string; at: number }>>()
/** A person's name (their email when they have none) or a token's label; cached for a minute. */
function nameOf(app: App, projectId: string, kind: 'user' | 'token', id: string): string {
  let cache = names.get(app)
  if (!cache) names.set(app, (cache = new Map()))
  const key = `${kind}\0${id}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 60_000) return hit.name
  const name = authorLabels(app, projectId, { email: true })(id).name // 0.121: the one author resolver (pat_… too)
  if (cache.size > 1000) cache.clear()
  cache.set(key, { name, at: Date.now() })
  return name
}

const services = new WeakMap<App, Presence>()
/** The app's presence service. */
export function presence(app: App): Presence {
  let s = services.get(app)
  if (!s) services.set(app, (s = new Presence(app)))
  return s
}
