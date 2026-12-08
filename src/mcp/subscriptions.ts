// TES-728: change notifications of protocol revision 2026-07-28 (basic/patterns/subscriptions).
//
// subscriptions/listen opens one response stream per request. The client names what it wants in `notifications`
// (toolsListChanged, promptsListChanged, resourcesListChanged, resourceSubscriptions: URIs), the server acknowledges
// the part it honours, then sends the notifications as they happen, each with the subscription's id in `_meta`.
// Nothing is kept between requests: a subscription lives exactly as long as its stream.
//
// How a change is noticed:
//   - a document (separe://doc/<id>, separe://<project>/doc/<id>): the live hub's records of its dataset, filtered by
//     what the credential may read (the same view as wait_for_changes);
//   - the three lists and the schema resource: a signature per stream, compared every LISTEN.checkMs. A list is
//     whatever tools/list, prompts/list and resources/list answer for the credential now, so every cause of a change
//     (a schema deploy, a module or plugin switch, a role, a saved action, a new document) is covered without a hook
//     in each of them.
// The credential is read again on every check: a revoked one ends the stream without the completion result (the
// client's next request gets 401), and what it lost access to stops being reported.
import { createHash } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { McpCredential } from './credential.ts'
import { can } from '../auth/permissions.ts'
import { live, eventFor, type LiveView, type LiveRecord } from '../live/index.ts'
import { baseOf } from '../lib/names.ts'
import { META, modernResult } from './protocol.ts'
import { splitResourceUri } from './resources.ts'

/** The timings and limits of a subscription stream. Tests shorten them. */
export const LISTEN = {
  /** How often the lists and the schema are compared with what the stream last saw. */
  checkMs: 10_000,
  /** A comment line keeps an idle stream open through proxies. */
  keepAliveMs: 25_000,
  /** The server ends a subscription after this long, with the completion result; the client listens again. */
  maxAgeMs: 3_600_000,
  /** Resource URIs of one subscription. */
  maxUris: 100,
  /** Bytes a stream may queue for a reader that does not read. */
  maxBacklogBytes: 256 * 1024,
}

/** What a subscription asked for and the server honours (the acknowledgement's `notifications`). */
export interface ListenFilter { toolsListChanged?: true; promptsListChanged?: true; resourcesListChanged?: true; resourceSubscriptions?: string[] }

/** The lists of a credential as they are now (src/mcp/server.ts builds them the way the list methods do). */
export interface ListenLists {
  tools(cred: McpCredential): unknown
  prompts(cred: McpCredential): unknown
  resources(cred: McpCredential): unknown
}

interface DocSub { uri: string; projectId: string; dataset: string; id: string }
interface SchemaSub { uri: string; projectId: string }

export interface ListenPlan {
  /** The JSON-RPC id of the subscriptions/listen request: the subscription's id. */
  id: string | number
  filter: ListenFilter
  /** False when the server honours nothing of the request: the acknowledgement and the completion result, at once. */
  open: boolean
  docs: DocSub[]
  schemas: SchemaSub[]
  lists: ListenLists
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The readable project a resource URI names for this credential, or null. */
function readable(cred: McpCredential, projectId: string | null) {
  const pid = projectId ?? cred.defaultProjectId()
  const project = pid ? cred.projects().find((p) => p.id === pid) : undefined
  const access = project ? cred.access(project.id) : null
  return project && access && can(access, 'content:read') ? { project, access } : null
}

/**
 * Read a subscriptions/listen filter. Returns the plan, or the message of an invalid filter (-32602).
 * Resource subscriptions are honoured for documents and the schema; a URI of anything else, of a project the
 * credential cannot read, or of an unknown dataset is left out of the acknowledgement.
 */
export function planListen(app: App, cred: McpCredential, id: string | number, notifications: unknown, lists: ListenLists): ListenPlan | { error: string } {
  if (!isObject(notifications)) return { error: 'subscriptions/listen needs "notifications" (the filter, an object)' }
  const filter: ListenFilter = {}
  for (const k of ['toolsListChanged', 'promptsListChanged', 'resourcesListChanged'] as const) {
    const v = notifications[k]
    if (v !== undefined && typeof v !== 'boolean') return { error: `notifications.${k} is a boolean` }
    if (v === true) filter[k] = true
  }
  const docs: DocSub[] = []
  const schemas: SchemaSub[] = []
  const uris = notifications.resourceSubscriptions
  if (uris !== undefined) {
    if (!Array.isArray(uris) || uris.some((u) => typeof u !== 'string')) return { error: 'notifications.resourceSubscriptions is an array of resource URIs' }
    if (uris.length > LISTEN.maxUris) return { error: `notifications.resourceSubscriptions holds at most ${LISTEN.maxUris} URIs (got ${uris.length}); open another subscription for more` }
    const honoured: string[] = []
    for (const uri of new Set(uris as string[])) {
      const split = splitResourceUri(uri)
      const scope = split ? readable(cred, split.project) : null
      if (!split || !scope) continue
      if (split.path === 'schema') { schemas.push({ uri, projectId: scope.project.id }); honoured.push(uri); continue }
      const m = /^doc\/([^?]+)(?:\?(.*))?$/.exec(split.path)
      if (!m) continue
      try {
        const ds = app.dataset(scope.project, new URLSearchParams(m[2] ?? '').get('dataset') ?? undefined)
        if (!can(scope.access, 'content:read', ds.name)) continue
        docs.push({ uri, projectId: scope.project.id, dataset: ds.name, id: baseOf(decodeURIComponent(m[1])) })
        honoured.push(uri)
      } catch { /* an unknown dataset or a malformed id: not honoured */ }
    }
    if (honoured.length) filter.resourceSubscriptions = honoured
  }
  return { id, filter, open: Object.keys(filter).length > 0, docs, schemas, lists }
}

const subscriptionMeta = (plan: ListenPlan) => ({ [META.subscriptionId]: plan.id })
/** The first message of every subscription: the filter the server honours. */
export const acknowledgement = (plan: ListenPlan) => ({ jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: { _meta: subscriptionMeta(plan), notifications: plan.filter } })
/** The response to subscriptions/listen: the server ends the subscription, gracefully. */
export const completion = (plan: ListenPlan) => ({ jsonrpc: '2.0', id: plan.id, result: modernResult({ _meta: subscriptionMeta(plan) }) })

const hash = (v: unknown) => createHash('sha1').update(JSON.stringify(v) ?? '').digest('base64')

/** What the stream compares between checks: one entry per list and per schema resource. */
function signature(app: App, plan: ListenPlan, cred: McpCredential): Map<string, string> {
  const s = new Map<string, string>()
  if (plan.filter.toolsListChanged) s.set('tools', hash(plan.lists.tools(cred)))
  if (plan.filter.promptsListChanged) s.set('prompts', hash(plan.lists.prompts(cred)))
  if (plan.filter.resourcesListChanged) s.set('resources', hash(plan.lists.resources(cred)))
  for (const sub of plan.schemas) if (readable(cred, sub.projectId)) s.set(`uri:${sub.uri}`, String(app.schemas.get(sub.projectId).version))
  return s
}
const LIST_METHODS: Record<string, string> = { tools: 'notifications/tools/list_changed', prompts: 'notifications/prompts/list_changed', resources: 'notifications/resources/list_changed' }

export interface ListenSink {
  /** One JSON-RPC message of the stream. */
  message(m: unknown): void
  /** A keep-alive comment line. */
  comment(): void
  /** The stream is over (after the completion result, or without one when the credential is gone). */
  close(): void
}

/**
 * Run a subscription: the acknowledgement, then notifications until `stop()` (the client closed the stream), the
 * maximum age, a server shutdown or a credential that is gone. `current` answers the credential as it is now.
 */
export function runListen(app: App, plan: ListenPlan, o: { current: () => McpCredential | null; key: string; sink: ListenSink }): { stop(): void; check(): void } {
  let over = false
  let lastWrite = Date.now()
  const send = (m: unknown) => { if (!over) { lastWrite = Date.now(); o.sink.message(m) } }
  const notify = (method: string, params: Record<string, unknown> = {}) => send({ jsonrpc: '2.0', method, params: { _meta: subscriptionMeta(plan), ...params } })
  const cleanups: (() => void)[] = []
  const stop = () => { if (over) return; over = true; for (const c of cleanups) { try { c() } catch { /* ignore */ } } }
  /** End from the server's side: the completion result when the reader may still be told. */
  const end = (graceful: boolean) => { if (over) return; if (graceful) send(completion(plan)); stop(); o.sink.close() }

  send(acknowledgement(plan))
  let cred: McpCredential | null = o.current()
  if (!cred) { end(false); return { stop, check: () => {} } }
  let seen = signature(app, plan, cred)

  // Documents: the live hub's records of each dataset, as this credential may see them.
  const hub = live(app)
  const byDataset = new Map<string, { projectId: string; dataset: string; datasetId: string; docs: DocSub[] }>()
  for (const d of plan.docs) {
    const project = cred.projects().find((p) => p.id === d.projectId)
    if (!project) continue
    const ds = app.dataset(project, d.dataset)
    let g = byDataset.get(ds.id)
    if (!g) byDataset.set(ds.id, (g = { projectId: d.projectId, dataset: d.dataset, datasetId: ds.id, docs: [] }))
    g.docs.push(d)
  }
  for (const g of byDataset.values()) {
    const push = (rec: LiveRecord) => {
      const scope = cred ? readable(cred, g.projectId) : null
      if (!scope || !can(scope.access, 'content:read', g.dataset)) return
      const view: LiveView = { ctx: { project: scope.project, ds: app.dataset(scope.project, g.dataset), access: scope.access }, perspective: 'drafts' }
      const ev = eventFor(app, view, rec)
      if (!ev) return
      const ids = ev.scope === 'dataset' ? null : new Set(ev.documentIds.map(baseOf))
      for (const d of g.docs) if (!ids || ids.has(d.id)) notify('notifications/resources/updated', { uri: d.uri })
    }
    cleanups.push(hub.subscribe({ datasetId: g.datasetId, projectId: g.projectId, dataset: g.dataset, key: o.key, push, close: () => end(true) }))
  }

  const check = () => {
    if (over) return
    try { cred = o.current() } catch { cred = null }
    if (!cred) { end(false); return }
    const now = signature(app, plan, cred)
    for (const [k, v] of now) {
      if (seen.get(k) === v) continue
      // A schema resource the credential could not read before is not news.
      if (k.startsWith('uri:')) { if (seen.has(k)) notify('notifications/resources/updated', { uri: k.slice(4) }) }
      else notify(LIST_METHODS[k])
    }
    seen = now
    if (!over && Date.now() - lastWrite >= LISTEN.keepAliveMs) { lastWrite = Date.now(); o.sink.comment() }
  }
  const timer = setInterval(check, Math.min(LISTEN.checkMs, LISTEN.keepAliveMs))
  timer.unref?.()
  const maxAge = setTimeout(() => end(true), LISTEN.maxAgeMs)
  maxAge.unref?.()
  cleanups.push(() => clearInterval(timer), () => clearTimeout(maxAge))
  // Subscriptions without a document still end with the server (the hub closes the ones above).
  if (!byDataset.size) cleanups.push(onShutdown(app, () => end(true)))
  return { stop, check }
}

const shutdowns = new WeakMap<App, Set<() => void>>()
function onShutdown(app: App, fn: () => void): () => void {
  let set = shutdowns.get(app)
  if (!set) shutdowns.set(app, (set = new Set()))
  set.add(fn)
  return () => { set!.delete(fn) }
}
/** End every open subscription with its completion result (server shutdown). */
export function closeSubscriptions(app: App) {
  for (const fn of [...(shutdowns.get(app) ?? [])]) { try { fn() } catch { /* ignore */ } }
}

const enc = new TextEncoder()
const HIGH_WATER = 16 * 1024
/** The Streamable HTTP response of a subscription. `slot` is the reader's live connection slot, released when it ends. */
export function listenResponse(app: App, plan: ListenPlan, o: { current: () => McpCredential | null; key: string; slot: { release(): void }; signal?: AbortSignal }): Response {
  let run: { stop(): void } | null = null
  let released = false
  const release = () => { if (released) return; released = true; run?.stop(); o.slot.release() }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      const close = () => { if (closed) return; closed = true; release(); try { controller.close() } catch { /* already closed */ } }
      const write = (chunk: string) => {
        if (closed) return
        // A reader that stops reading is dropped (an unexpected end: the client listens again).
        if (HIGH_WATER - (controller.desiredSize ?? 0) > LISTEN.maxBacklogBytes) { close(); return }
        try { controller.enqueue(enc.encode(chunk)) } catch { close() }
      }
      o.signal?.addEventListener('abort', close)
      run = runListen(app, plan, { current: o.current, key: o.key, sink: {
        message: (m) => write(`event: message\ndata: ${JSON.stringify(m)}\n\n`),
        comment: () => write(':\n\n'),
        close,
      } })
      if (closed) run.stop()
    },
    cancel() { release() },
  }, { highWaterMark: HIGH_WATER, size: (chunk) => chunk.byteLength })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-store, no-transform', 'x-accel-buffering': 'no', vary: 'Authorization' } })
}
