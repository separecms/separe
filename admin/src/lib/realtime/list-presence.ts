// TES-434: who is in each document, for the avatars in document lists (components/realtime/Presence.tsx ListPresence);
// TES-592: and in the full-width table, board and gallery views. One subscription per dataset, never a request per row:
// the project's live stream (lib/live.ts, `presence=dataset`) sends who is in every document the person may read when
// that changes, and the full list for the documents this tab has open; `GET /data/presence/:dataset` seeds the store
// when the stream (re)connects and again every 30 seconds while a list shows avatars (it also lets the server sweep
// people whose tab vanished without a goodbye). Rows follow their own document (list-presence-store.ts), so an event
// wakes only the rows of the document it is about.
import { useCallback, useSyncExternalStore } from 'react'
import { api } from '@/lib/api'
import type { PresenceEntry, PresenceEvent } from './presence'
import { createListPresenceStore } from './list-presence-store'

const RESEED_MS = 30_000

const store = createListPresenceStore()
let timer: ReturnType<typeof setInterval> | null = null
let gen = 0

/** The live stream of this dataset (re)connected: read who is where. Called by lib/live.ts. */
export function seedListPresence(pid: string, ds: string): void {
  const at = store.where()
  if (!at || at.pid !== pid || at.ds !== ds) store.reset(pid, ds)
  const mine = ++gen
  api<{ documents: { documentId: string; presence: PresenceEntry[] }[] }>(`/p/${encodeURIComponent(pid)}/v1/data/presence/${encodeURIComponent(ds)}`, { passive: true, tag: 'studio.list.presence' })
    .then((r) => { if (mine === gen) store.seed(pid, ds, r.documents) })
    .catch(() => { /* offline or no access: the stream's events still arrive */ })
}

/** A `presence` event of the stream (this dataset's): the document's list now. Called by lib/live.ts. */
export function applyListPresence(e: PresenceEvent): void {
  store.apply(e)
}

function follow(documentId: string, fn: () => void) {
  const stop = store.subscribe(documentId, fn)
  if (!timer) timer = setInterval(() => { const at = store.where(); if (at && document.visibilityState !== 'hidden') seedListPresence(at.pid, at.ds) }, RESEED_MS)
  return () => {
    stop()
    if (!store.size() && timer) { clearInterval(timer); timer = null }
  }
}

/** The others in a document of this project's dataset (one entry per person or agent; this person's own tabs left out). */
export function useListPresence(pid: string, ds: string, documentId: string): PresenceEntry[] {
  const subscribe = useCallback((fn: () => void) => follow(documentId, fn), [documentId])
  return useSyncExternalStore(subscribe, () => store.people(pid, ds, documentId))
}
