// The plumbing of the Studio's live lists (Activity, Analytics › Requests): a Server-Sent Events stream with its
// reconnects, polling when there is no stream, and a pause that keeps new rows in a buffer. The screens say what to
// load first, which URL to open, what each event means and how to poll; this file opens, reconnects and cleans up.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { addressStore } from './address-gate'
import { onTabVisible, tabVisible } from './tab-visible'

export type StreamMode = 'off' | 'connecting' | 'live' | 'reconnecting' | 'polling'

/** One connection's behaviour, made fresh for every connection (its closure keeps that connection's cursor). */
export interface StreamSetup {
  /** Before the stream opens (the starting cursor, the first rows); a failure still connects. */
  start?: () => Promise<unknown>
  /** The stream's address, asked again on every reconnect (so it resumes from the cursor). */
  url: () => string
  /** Named SSE events and what to do with their data; an event that throws is skipped. */
  on: Record<string, (data: string, event: MessageEvent) => void>
  /**
   * One poll: every `pollMs` while the tab is visible when there is no stream (a failure waits for the next one), and once
   * when a tab that was hidden comes back, for what it missed.
   */
  poll: () => Promise<unknown>
  pollMs: number
}

/**
 * Opens the stream `setup` describes while `setup` is given; `key` reconnects when it changes. The server's `reconnect`
 * event (the connection's maximum age) opens a new stream from the cursor; `goaway` (signed out, shutting down) and a
 * refused stream (the stream limit) switch to polling. `alive()` is false once this connection is replaced or closed,
 * so a late answer for old filters is dropped. A hidden tab holds no stream (lib/tab-visible.ts): it closes, and coming
 * back polls once and opens the stream again.
 */
export function useEventStream(setup: ((alive: () => boolean) => StreamSetup) | null, key: string): StreamMode {
  const [mode, setMode] = useState<StreamMode>(setup ? 'connecting' : 'off')
  const ref = useRef(setup)
  ref.current = setup
  const enabled = !!setup
  // TES-993: let in again after a refused address: a new stream instead of polling on.
  const returns = useSyncExternalStore(addressStore.subscribe, addressStore.returns, () => 0)
  useEffect(() => {
    const make = ref.current
    if (!make) { setMode('off'); return }
    let stop = false
    let started = false
    /** Counts the times the tab came and went, so a slow `start` or `poll` never opens the stream of a tab that left. */
    let turn = 0
    let es: EventSource | null = null
    let timer: ReturnType<typeof setInterval> | null = null
    const s = make(() => !stop)
    setMode('connecting')
    const poll = () => {
      setMode('polling')
      timer = setInterval(() => { if (!document.hidden) s.poll().catch(() => { /* the next tick retries */ }) }, s.pollMs)
    }
    const connect = () => {
      if (typeof EventSource === 'undefined') return poll()
      const cur = new EventSource(s.url(), { withCredentials: true })
      es = cur
      cur.onopen = () => { if (!stop) setMode('live') }
      for (const [name, fn] of Object.entries(s.on)) {
        cur.addEventListener(name, (e) => { try { fn((e as MessageEvent).data, e as MessageEvent) } catch { /* skip a bad event */ } })
      }
      cur.addEventListener('reconnect', () => { cur.close(); es = null; if (!stop) connect() })
      cur.addEventListener('goaway', () => { cur.close(); es = null; if (!stop) poll() })
      cur.onerror = () => {
        if (stop || es !== cur) return
        // CLOSED: the server refused the stream (the stream limit, or TES-993 this address): poll instead, the first
        // time at once, so a refusal shows now.
        if (cur.readyState === EventSource.CLOSED) { cur.close(); es = null; poll(); s.poll().catch(() => { /* the next tick retries */ }) } else setMode('reconnecting')
      }
    }
    const show = () => {
      if (es || timer) return
      const mine = ++turn
      const open = () => { if (!stop && mine === turn) connect() }
      const before = started ? s.poll() : s.start ? s.start() : Promise.resolve()
      started = true
      before.then(open, open)
    }
    const hide = () => { turn++; if (es) { es.close(); es = null; setMode('connecting') } }
    const off = onTabVisible((visible) => { if (visible) show(); else hide() })
    if (tabVisible()) show()
    return () => { stop = true; off(); es?.close(); if (timer) clearInterval(timer) }
  }, [enabled, key, returns])
  return mode
}

/**
 * The rows a live list shows, newest first: `add` puts new rows on top (or into the waiting buffer while paused) and
 * marks them fresh; `resume` moves the buffer onto the list. `merge(news, current)` decides order, duplicates and the cap.
 */
export function useLiveRows<T, K>(merge: (news: T[], cur: T[]) => T[], id: (row: T) => K) {
  const [rows, setRows] = useState<T[]>([])
  const [waiting, setWaiting] = useState<T[]>([])
  const [paused, setPaused] = useState(false)
  const [fresh, setFresh] = useState<Set<K>>(new Set())
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const add = useCallback((news: T[]) => {
    if (!news.length) return
    setFresh(new Set(news.map(id)))
    if (pausedRef.current) setWaiting((w) => merge(news, w))
    else setRows((cur) => merge(news, cur))
  }, [merge, id])
  const pause = useCallback(() => setPaused(true), [])
  const resume = useCallback(() => { setRows((cur) => merge(waiting, cur)); setWaiting([]); setPaused(false) }, [waiting, merge])
  const clear = useCallback(() => { setRows([]); setWaiting([]) }, [])
  return { rows, waiting, paused, fresh, add, pause, resume, clear }
}
