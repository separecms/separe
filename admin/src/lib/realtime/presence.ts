// TES-434: presence in the Studio (internal/realtime-design.md#presence; docs/guides/collaboration.md). The open editor
// announces this tab (POST /data/presence: on open, when the focused field changes, every heartbeatSeconds) and learns
// who else is there from the answer and from `presence` events of the dataset's live stream (lib/live.ts opens it with
// `presence=dataset&session=<this tab>`). Heartbeats are passive requests: they never keep an idle session alive (TES-429).
// A Portable Text input reports the caret or selection in it (`setSelection`); it rides with the heartbeat of its field,
// throttled, so the others see it in their editor (components/realtime/Carets.tsx).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, getCsrf, studioHeaders } from '@/lib/api'

export interface PresenceEntry {
  session: string
  kind: 'user' | 'token' | 'agent'
  id: string
  name: string
  path: string | null
  state: 'viewing' | 'editing'
  at: string
  self?: boolean
  /** The caret or selection in the Portable Text field at `path`. */
  selection?: PresenceSelection
}
/** A point in Portable Text: block `_key`, span `_key` (none on a block object), offset in the span's text. */
export interface SelectionPoint { block: string; child?: string; offset: number }
export interface PresenceSelection { anchor: SelectionPoint; focus: SelectionPoint }
/** `scope: "dataset"`: who is in a document this tab is not in (no paths), for document lists. */
export interface PresenceEvent { type: 'presence'; scope?: 'dataset'; documentId: string; presence: PresenceEntry[]; at: string }

const randomId = () => Array.from({ length: 16 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('')
/** This tab's presence session (a new one per page load). */
export const PRESENCE_SESSION = `tab_${randomId()}`

type Listener = (e: PresenceEvent) => void
const listeners = new Set<Listener>()
export function onPresence(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn) } }
/** Called by the live stream (lib/live.ts) for every `presence` event. */
export function emitPresence(e: PresenceEvent) { for (const fn of listeners) { try { fn(e) } catch (err) { console.error('[presence] listener failed', err) } } }
const reconnectListeners = new Set<() => void>()
/** The live stream (re)connected: announce again at once. */
export function onStreamWelcome(fn: () => void) { reconnectListeners.add(fn); return () => { reconnectListeners.delete(fn) } }
export function emitWelcome() { for (const fn of reconnectListeners) { try { fn() } catch { /* ignore */ } } }

const DEFAULT_HEARTBEAT_S = 15
const DEFAULT_TTL_S = 45

/** The top-level field of a field path (`seo.title` → `seo`, `body[_key=="a"]` → `body`). */
export const topField = (path: string | null | undefined) => (path ? path.split(/[.[]/)[0] : null)
/**
 * A path the server takes for presence: the strict field path of src/content/paths.ts (canonicalPath; TES-670), whose
 * first segment must be a field of the type. Segments may hold `-` after their first character (`title.pt-BR`).
 * test/paths-strict.test.ts checks this mirror against the server's grammar.
 */
const PRESENCE_PATH = /^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*|\[(?:0|-?[1-9]\d{0,14})\]|\[_key=="[^"'[\]\\\u0000-\u001f]{1,128}"\])*$/
export const presencePath = (path: string) => path.length <= 120 && PRESENCE_PATH.test(path)
/** A caret is sent when it has rested this long… */
const SELECTION_IDLE_MS = 1200
/** …or at the latest this long after it started moving. */
const SELECTION_MAX_MS = 3000

/**
 * Announce this tab in a document and follow who else is in it. `path` is the field this person is in (null: none);
 * `enabled` false stops announcing (a release version, a document that is not loaded yet).
 */
export function usePresence(pid: string, ds: string, documentId: string, path: string | null, enabled = true) {
  const [entries, setEntries] = useState<PresenceEntry[]>([])
  const [, tick] = useState(0)
  const ttl = useRef(DEFAULT_TTL_S)
  const pathRef = useRef(path)
  pathRef.current = path
  /** The caret or selection a Portable Text input reported (its field path), sent while that field is the focused one. */
  const selRef = useRef<{ path: string; selection: PresenceSelection } | null>(null)
  const beatRef = useRef<(() => Promise<void>) | null>(null)
  const base = `/p/${encodeURIComponent(pid)}/v1/data/presence/${encodeURIComponent(ds)}`

  useEffect(() => {
    if (!enabled || !documentId) { setEntries([]); return }
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let every = DEFAULT_HEARTBEAT_S
    const beat = async () => {
      clearTimeout(timer)
      try {
        const field = pathRef.current
        const sel = selRef.current && field && topField(selRef.current.path) === field ? selRef.current : null
        const p = sel ? sel.path : field
        const r = await api<{ presence: PresenceEntry[]; heartbeatSeconds?: number; ttlSeconds?: number }>(base, { body: { session: PRESENCE_SESSION, documentId, path: p, state: p ? 'editing' : 'viewing', ...(sel ? { selection: sel.selection } : {}) }, passive: true, tag: 'studio.editor.presence' })
        if (!alive) return
        every = r.heartbeatSeconds ?? every
        ttl.current = r.ttlSeconds ?? ttl.current
        setEntries(r.presence)
      } catch { /* offline or no access: try again on the next beat */ }
      if (alive && document.visibilityState !== 'hidden') timer = setTimeout(beat, every * 1000)
    }
    beatRef.current = beat
    void beat()
    const off = onPresence((e) => { if (e.documentId === documentId && e.scope !== 'dataset') setEntries(e.presence) })
    const offWelcome = onStreamWelcome(() => void beat())
    const visible = () => { if (document.visibilityState === 'visible') void beat() }
    document.addEventListener('visibilitychange', visible)
    // Leaving: the page closes (pagehide) or the editor unmounts. keepalive lets the request outlive the page.
    const leave = () => {
      try {
        void fetch(base, { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': getCsrf(), ...studioHeaders(base, 'studio.editor.presence', true) },
          body: JSON.stringify({ session: PRESENCE_SESSION, documentId, leave: true }) }).catch(() => undefined)
      } catch { /* ignore */ }
    }
    window.addEventListener('pagehide', leave)
    return () => {
      alive = false
      clearTimeout(timer)
      off(); offWelcome()
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('pagehide', leave)
      beatRef.current = null
      leave()
    }
  }, [base, documentId, enabled])

  // The focused field changed: tell the others (debounced, so tabbing through a form sends one request).
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    const t = setTimeout(() => { void beatRef.current?.() }, 300)
    return () => clearTimeout(t)
  }, [path])

  // The caret moved: send it once it rests (SELECTION_IDLE_MS after the last move), and at least every
  // SELECTION_MAX_MS while it keeps moving: about one request a second while someone types (security review).
  const selTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const selFirst = useRef(0)
  const setSelection = useCallback((field: string, selection: PresenceSelection | null) => {
    const next = selection && presencePath(field) ? { path: field, selection } : null
    const cur = selRef.current
    if (!next && (!cur || cur.path !== field)) return
    if (next && cur && cur.path === next.path && JSON.stringify(cur.selection) === JSON.stringify(next.selection)) return
    selRef.current = next
    const now = Date.now()
    if (selTimer.current) clearTimeout(selTimer.current)
    else selFirst.current = now
    const wait = Math.max(0, Math.min(SELECTION_IDLE_MS, selFirst.current + SELECTION_MAX_MS - now))
    selTimer.current = setTimeout(() => { selTimer.current = null; void beatRef.current?.() }, wait)
  }, [])
  useEffect(() => () => { if (selTimer.current) clearTimeout(selTimer.current) }, [])

  // Entries whose heartbeat is older than the server's ttl drop out (a peer on another process that went away).
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 15_000); return () => clearInterval(t) }, [])
  const now = Date.now()
  const current = entries.filter((e) => !(e.self && e.session === PRESENCE_SESSION) && now - Date.parse(e.at) < ttl.current * 1000)
  // The same list object while nothing changed (the editor's contexts depend on it).
  const sig = current.map((e) => `${e.session}:${e.path}:${e.at}:${e.selection ? JSON.stringify(e.selection) : ''}`).join('|')
  const others = useMemo(() => current, [sig]) // eslint-disable-line react-hooks/exhaustive-deps
  const byField = useMemo(() => {
    const m = new Map<string, PresenceEntry[]>()
    for (const e of others) { const f = topField(e.path); if (!f) continue; let l = m.get(f); if (!l) m.set(f, (l = [])); l.push(e) }
    return m
  }, [others])
  return { others, byField, setSelection }
}

/** How an entry is named in the Studio: "You (another tab)" for the person's own other tabs. */
export const presenceName = (e: PresenceEntry) => (e.self && e.kind !== 'agent' ? 'You (another tab)' : e.name)
