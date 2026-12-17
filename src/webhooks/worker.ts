// Webhook fan-out (outbox) and delivery worker with retries + HMAC signatures.
import type { Jobs } from '../lib/jobs.ts'
import { createHmac } from 'node:crypto'
import type { AdminStore } from '../store/sqlite/admin-store.ts'
import type { Doc } from '../query/index.ts'
import { parse, prepareQuery, evaluateIn, viewFromDocs, type DeltaContext } from '../query/index.ts'
import type { Webhook } from '../store/types.ts'
import { outboundRequest, allowPrivateNetwork } from '../lib/outbound.ts'

const DEFAULT_PROJECTION = '{_id, _type, _rev, "slug": slug.current}'

export function signBody(secret: string, body: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
}

/** WS-I: privacy options. Without them every document is treated as public (backwards compatible). */
interface EnqueuePrivacy {
  /** Is this document private (private type, private document of a per-document type, private asset)? */
  isPrivate: (d: Doc) => boolean
  /** Lookup for `->` in projections of hooks that did not opt into private data (private documents resolve to null). */
  publicLookup: (id: string) => Doc | undefined
  /** TES-858: a document without its private fields (hooks without includePrivate never get their values). */
  withoutPrivateFields?: (d: Doc) => Doc
}

export function enqueueEvents(admin: AdminStore, datasetId: string, events: { op: 'published' | 'unpublished' | 'deleted' | 'submitted'; doc: Doc; transactionId: string; before?: Doc | null }[], lookup: (id: string) => Doc | undefined, privacy?: EnqueuePrivacy,
  /** WS-K: extra payload fields per event (routed documents: `urls` / `previousUrls`). */ extra?: (ev: { doc: Doc }) => Record<string, unknown> | undefined) {
  const hooks = admin.hooksForDataset(datasetId)
  for (const hook of hooks) {
    for (const event of events) {
      // WS-I: private documents only go to hooks that opted in. Subscribing to `submitted` is that opt-in for submissions.
      const trusted = !!hook.includePrivate || event.op === 'submitted'
      const pub = privacy && !trusted ? publicEvent(event, privacy.isPrivate) : event
      if (!pub || !hook.events.includes(pub.op)) continue
      // TES-858: private fields only reach hooks with includePrivate (their filter and projection see them as absent).
      const strip = !hook.includePrivate ? privacy?.withoutPrivateFields : undefined
      const ev = strip ? { ...pub, doc: strip(pub.doc), before: pub.before ? strip(pub.before) : pub.before } : pub
      const body = render(hook, ev.doc, privacy && !hook.includePrivate ? privacy.publicLookup : lookup, deltaOf(ev))
      if (body === undefined) continue
      admin.enqueueDelivery({ webhookId: hook.id, transactionId: ev.transactionId, documentId: ev.doc._id, operation: ev.op, body: JSON.stringify({ ...body, ...extra?.(ev), _operation: ev.op }) }, hook.debounceSeconds)
    }
  }
}

type OutboxEvent = { op: 'published' | 'unpublished' | 'deleted' | 'submitted'; doc: Doc; transactionId: string; before?: Doc | null }

/**
 * An event as a hook without private data sees it (null: nothing to send). TES-455: a published document that just
 * became private left the public world, so it arrives as `unpublished` with its last public version; one that just
 * became public arrives as a create (its private `before` is never shown).
 */
export function publicEvent(ev: OutboxEvent, isPrivate: (d: Doc) => boolean): OutboxEvent | null {
  const before = ev.before && isPrivate(ev.before) ? null : ev.before
  if (!isPrivate(ev.doc)) return before === ev.before ? ev : { ...ev, before }
  if (ev.op === 'published' && before) return { ...ev, op: 'unpublished', doc: before, before }
  return null
}

/**
 * TES-021: the change a webhook filter or projection sees through before(), after() and delta::*. Published and submitted
 * documents are creates or updates of the published version; unpublishing and deleting remove it (operation "delete").
 */
export function deltaOf(ev: { op: string; doc: Doc; before?: Doc | null }): DeltaContext {
  const before = ev.before ?? null
  if (ev.op === 'deleted' || ev.op === 'unpublished') return { before: before ?? ev.doc, after: null, operation: 'delete' }
  return { before, after: ev.doc, operation: before ? 'update' : 'create' }
}

/** The parsed filter or projection of a hook. Parsed once (the query cache), not for every event of every write. */
const astOf = (expr: string) => (expr.length <= 10_000 ? prepareQuery(expr).ast : parse(expr))

/**
 * TES-544: whether a hook's filter lets a document through (no filter: yes). A filter that fails to evaluate lets it
 * through, as for document events, whose body then names the error; `error` carries the message.
 */
export function passesFilter(hook: Pick<Webhook, 'filter'>, doc: Doc, delta?: DeltaContext): { pass: boolean; error?: string } {
  if (!hook.filter) return { pass: true }
  const env = { data: { all: () => [], byType: () => [], byId: () => undefined }, params: {}, now: new Date().toISOString(), identity: null, delta }
  try { return { pass: evaluateIn(astOf(hook.filter), env, doc) === true } } catch (e) { return { pass: true, error: `webhook filter failed: ${(e as Error).message}` } }
}

function render(hook: Webhook, doc: Doc, lookup: (id: string) => Doc | undefined, delta?: DeltaContext): Record<string, unknown> | undefined {
  // $identity is null: a webhook runs for the change, not for a caller (TES-021).
  const env = { data: { all: () => [], byType: () => [], byId: lookup }, params: {}, now: new Date().toISOString(), identity: null, delta }
  try {
    if (hook.filter && evaluateIn(astOf(hook.filter), env, doc) !== true) return undefined
    const out = evaluateIn(astOf(hook.projection || DEFAULT_PROJECTION), env, doc)
    return (out && typeof out === 'object' ? out : { value: out }) as Record<string, unknown>
  } catch (e) {
    return { _id: doc._id, _type: doc._type, _error: `webhook filter/projection failed: ${(e as Error).message}` }
  }
}

/** Admin-defined webhook headers minus the ones Separe owns (content-type, separe-*). */
export function customHeaders(hook: Pick<Webhook, 'headers'>): Record<string, string> {
  return Object.fromEntries(Object.entries(hook.headers ?? {}).filter(([k]) => !/^(content-type|content-length|host|separe-.*)$/i.test(k)))
}

/** WS-S (TES-242): the secret could not be unsealed (SEPARE_SECRET_KEY missing or changed). */
export const SECRET_UNREADABLE = 'The webhook secret cannot be decrypted (was SEPARE_SECRET_KEY changed or removed?). Rotate the secret: POST /v1/projects/:pid/hooks/:id/secret'

export async function deliver(admin: AdminStore, d: any, opts: { allowPrivate?: boolean } = { allowPrivate: allowPrivateNetwork() }): Promise<void> {
  const hook = d.hook as Webhook
  // Never send an unsigned (or wrongly signed) payload.
  if (!hook.secret) { admin.finishDelivery(d.id, false, { error: SECRET_UNREADABLE, webhookId: hook.id, nextAttemptAt: nextAttempt(admin, d.attempts) }); return }
  // TES-212: custom headers can never replace the signature, the separe-* metadata or the content type.
  const headers: Record<string, string> = {
    ...customHeaders(hook),
    'content-type': 'application/json',
    'user-agent': 'Separe-Webhooks/1',
    'separe-operation': d.operation,
    'separe-document-id': d.document_id,
    'separe-transaction-id': d.transaction_id,
    'separe-project-id': hook.projectId,
    ...(d.dataset_name ? { 'separe-dataset': d.dataset_name } : {}), // TES-147
    'separe-webhook-id': hook.id,
    'separe-delivery-id': d.id,
    'separe-signature': signBody(hook.secret, d.body),
  }
  try {
    // TES-212: guarded against private addresses (unless allowed), no redirects, 10 s, response capped.
    const res = await outboundRequest(hook.url, { method: 'POST', headers, body: d.body, timeoutMs: 10_000, maxBytes: 64 * 1024, allowPrivate: opts.allowPrivate })
    const text = res.body.toString('utf8')
    const ok = res.status >= 200 && res.status < 300
    admin.finishDelivery(d.id, ok, { status: res.status, response: text, webhookId: hook.id,
      nextAttemptAt: ok ? null : nextAttempt(admin, d.attempts), error: ok ? undefined : `HTTP ${res.status}` })
  } catch (e) {
    admin.finishDelivery(d.id, false, { error: (e as Error).message, webhookId: hook.id, nextAttemptAt: nextAttempt(admin, d.attempts) })
  }
}

/** C16: the next try after a failure (the shared backoff), null when the delivery gives up. `attempts` is the count before this try. */
const nextAttempt = (admin: AdminStore, attempts: number) => admin.deliveryQueue.failure(attempts, Date.now()).nextAttemptAt

/**
 * One pass of the worker: the due deliveries, one webhook next to the other. The deliveries of one webhook stay in
 * order, one at a time; different webhooks do not wait for each other, so an endpoint that hangs until the 10 s
 * timeout delays its own deliveries only, not those of every other webhook and project on the server.
 * C16: every due delivery is claimed first (a lease), so several server processes on one database never send one twice.
 */
export async function deliverDue(admin: AdminStore, opts: { allowPrivate?: boolean } = {}): Promise<number> {
  const now = Date.now()
  const due = admin.dueDeliveries(20, now).filter((d) => admin.claimDelivery(d.id, now))
  const perHook = new Map<string, typeof due>()
  for (const d of due) {
    const list = perHook.get(d.hook.id)
    if (list) list.push(d)
    else perHook.set(d.hook.id, [d])
  }
  await Promise.all([...perHook.values()].map(async (list) => {
    for (const d of list) {
      try { await deliver(admin, d, opts) } catch (e) { console.error('[separe] webhook delivery', e) }
    }
  }))
  return due.length
}

/** Finished deliveries (with their bodies) are kept this long, then deleted. */
export const DELIVERY_RETENTION_DAYS = 30
const PRUNE_EVERY_MS = 60 * 60 * 1000

/** Delete finished deliveries older than the retention; returns how many. */
export function pruneDeliveries(admin: AdminStore, now = Date.now()): number {
  return admin.pruneDeliveries(new Date(now - DELIVERY_RETENTION_DAYS * 86_400_000).toISOString())
}

export function startWebhookWorker(jobs: Jobs, admin: AdminStore, intervalMs = 2000, opts: { allowPrivate?: boolean } = {}): () => void {
  let pruned = 0
  return jobs.every('webhook-deliveries', {
    intervalMs,
    run: async () => {
      if (Date.now() - pruned > PRUNE_EVERY_MS) { pruned = Date.now(); pruneDeliveries(admin) }
      await deliverDue(admin, opts)
    },
  })
}

export { viewFromDocs }
