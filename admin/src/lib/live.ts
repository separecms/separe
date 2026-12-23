// TES-008: live updates in the Studio. One EventSource per open project/dataset (GET /data/live/:dataset, perspective
// raw, cookie auth). Changes made elsewhere (another tab, another user, an agent) invalidate the document lists and
// are handed to the open editor, which shows who changed it and reloads unless there are unsaved local edits.
// OO: asset changes refresh the media library, the asset detail (which keeps unsaved metadata edits), pickers and
// image fields.
// The list queries themselves are not touched: only their TanStack keys are invalidated.
// TES-920: only a tab in front holds the stream (lib/tab-visible.ts). A tab that comes back resumes from the last event
// it saw (`lastEventId`), so it gets what changed meanwhile, or a `restart` when that is no longer kept.
import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { qk } from './queries'
import { api, isOwnTransaction } from './api'
import { invalidateDesk } from '@/components/structure/api'
import { PRESENCE_SESSION, emitPresence, emitWelcome, type PresenceEvent } from './realtime/presence' // TES-434
import { applyListPresence, seedListPresence } from './realtime/list-presence' // TES-434: avatars in document lists
import { addressStore } from './address-gate'
import { onTabVisible, tabVisible } from './tab-visible'

/** A change event (docs/reference/http-api/querying.md#live-content). */
export interface LiveChange {
  type: 'change'
  id: string
  tags: string[]
  documentIds: string[]
  perspective: 'published' | 'drafts'
  at: string
  scope?: 'dataset'
  transactionId?: string
  author?: { id: string; name: string; kind: 'user' | 'token' | 'agent' | 'system' }
  /** TES-434: the top-level fields each changed document had changed (readers only, small transactions). */
  fields?: Record<string, string[]>
}

type Listener = (e: LiveChange) => void
const listeners = new Set<Listener>()
/** Listen to changes made outside this tab (the editor uses it for its open document). */
export function onLiveChange(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn) } }
/**
 * TES-009: every change of the dataset, this tab's own edits included, plus `restart` (changes were missed). The
 * Presentation tool refreshes its preview frame with it.
 */
type AnyListener = (e: LiveChange | { type: 'restart' }) => void
const allListeners = new Set<AnyListener>()
export function onLiveEvent(fn: AnyListener) { allListeners.add(fn); return () => { allListeners.delete(fn) } }

/** Own writes reach this tab's live stream too; the HTTP response that names them may arrive just after the event. */
const SETTLE_MS = 300

const baseId = (id: string) => id.replace(/^drafts\./, '')
// Tags are project-scoped (`separe:<projectId>:type:<type>`, security audit 0.18 R-07); the type is what follows `:type:`.
const TYPE_TAG = /^separe:[^:]+:type:(.+)$/
const typesOf = (e: LiveChange) => e.tags.flatMap((t) => { const m = TYPE_TAG.exec(t); return m ? [m[1]] : [] })

/** OO: asset documents (uploads, imports, metadata edits, deletes) carry these types in their live events. */
const ASSET_TYPES = new Set(['separe.imageAsset', 'separe.fileAsset'])

function invalidate(qc: QueryClient, pid: string, ds: string, types: Set<string> | 'all', docs: Set<string>) {
  if (types === 'all') qc.invalidateQueries({ queryKey: qk.docs(pid, ds) })
  else for (const t of types) qc.invalidateQueries({ queryKey: qk.docs(pid, ds, t) })
  // OO: the media library, the asset detail, pickers and image fields. Other document changes only refresh the open
  // asset detail (its Usage tab), not the library grid, so someone typing elsewhere does not reload it continuously.
  if (types === 'all' || [...types].some((t) => ASSET_TYPES.has(t))) qc.invalidateQueries({ queryKey: qk.assets(pid, ds) })
  else if (types.size) qc.invalidateQueries({ queryKey: [...qk.assets(pid, ds), 'detail'] })
  qc.invalidateQueries({ queryKey: qk.overview(pid, ds) })
  qc.invalidateQueries({ queryKey: qk.issues(pid, ds) })
  for (const id of docs) qc.invalidateQueries({ queryKey: qk.history(pid, ds, id) })
  invalidateDesk(qc, pid, ds)
}

/** Subscribe the Studio to live changes of a dataset while the project is open. */
export function useLiveUpdates(pid: string, ds: string | undefined, enabled = true) {
  const qc = useQueryClient()
  useEffect(() => {
    if (!enabled || !ds || typeof EventSource === 'undefined') return
    let es: EventSource | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    let flushTimer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    /** The newest event this tab knows of: where the stream resumes. */
    let lastId = ''
    /** The tab was hidden before it had a position to resume from: its data may be older than the stream. */
    let behind = !tabVisible()
    /** The server ended the stream for good (signed out, shutting down). */
    let gone = false
    const queue: LiveChange[] = []
    let all = false

    const flush = () => {
      flushTimer = undefined
      const batch = queue.splice(0)
      const missed = all
      for (const fn of allListeners) { try { if (missed) fn({ type: 'restart' }); for (const e of batch) fn(e) } catch (err) { console.error('[live] listener failed', err) } }
      const foreign = batch.filter((e) => !isOwnTransaction(e.transactionId))
      const types = new Set<string>()
      const docs = new Set<string>()
      for (const e of foreign) {
        if (e.scope === 'dataset') all = true
        for (const t of typesOf(e)) types.add(t)
        for (const d of e.documentIds) docs.add(baseId(d))
      }
      if (all || foreign.length) invalidate(qc, pid, ds, all ? 'all' : types, docs)
      all = false
      for (const e of foreign) for (const fn of listeners) { try { fn(e) } catch (err) { console.error('[live] listener failed', err) } }
    }
    const schedule = () => { flushTimer ??= setTimeout(flush, SETTLE_MS) }

    const connect = () => {
      // TES-361: EventSource cannot send X-Separe-Tag. TES-434: presence events for this tab's session (the documents it
      // has open) and, for the document lists, who is in the other documents of the dataset (presence=dataset).
      es = new EventSource(`/p/${encodeURIComponent(pid)}/v1/data/live/${encodeURIComponent(ds)}?perspective=raw&tag=studio.live&presence=dataset&session=${PRESENCE_SESSION}${lastId ? `&lastEventId=${encodeURIComponent(lastId)}` : ''}`)
      es.addEventListener('welcome', (m) => {
        // `welcome` names the newest event; the ones missed since `lastId` follow it.
        if (!lastId) try { lastId = (JSON.parse((m as MessageEvent).data) as { lastEventId?: string }).lastEventId ?? '' } catch { /* no position: the next return refreshes everything */ }
        if (behind) { behind = false; all = true; schedule() }
        emitWelcome(); seedListPresence(pid, ds)
      })
      es.addEventListener('presence', (m) => {
        let e: PresenceEvent
        try { e = JSON.parse((m as MessageEvent).data) as PresenceEvent } catch { return }
        emitPresence(e)
        applyListPresence(e)
      })
      es.onmessage = (m) => {
        if (m.lastEventId) lastId = m.lastEventId
        try { queue.push(JSON.parse(m.data) as LiveChange) } catch { return }
        schedule()
      }
      // Missed changes (server restarted, or offline too long): refresh every list.
      es.addEventListener('restart', (m) => {
        try { lastId = (JSON.parse((m as MessageEvent).data) as { lastEventId?: string }).lastEventId ?? lastId } catch { /* keep the position */ }
        all = true; schedule()
      })
      es.addEventListener('goaway', () => { gone = true; es?.close() })
      es.onerror = () => {
        // EventSource retries on its own while the connection drops; a refused stream (401, 429) ends in CLOSED.
        if (es?.readyState !== EventSource.CLOSED || stopped) return
        clearTimeout(retry)
        // TES-993: refused because of this address? The question waits until it is allowed again, then the stream opens at once.
        const mine = es, before = addressStore.returns()
        void api('/v1/auth/status', { passive: true }).catch(() => { /* connect says more */ }).then(() => {
          if (stopped || es !== mine) return // the tab was away meanwhile: coming back opened a stream
          clearTimeout(retry)
          retry = setTimeout(connect, addressStore.returns() !== before ? 0 : 15_000)
        })
      }
    }
    const off = onTabVisible((visible) => {
      if (gone) return
      clearTimeout(retry)
      es?.close()
      es = null
      if (visible) connect()
      else if (!lastId) behind = true
    })
    if (tabVisible()) connect()
    return () => { stopped = true; off(); es?.close(); clearTimeout(retry); clearTimeout(flushTimer) }
  }, [pid, ds, enabled, qc])
}
