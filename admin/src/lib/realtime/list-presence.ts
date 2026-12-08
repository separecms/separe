// TES-434: who is in each document, for the avatars in document lists (components/realtime/Presence.tsx ListPresence).
// One subscription per dataset, never a request per row: the project's live stream (lib/live.ts, `presence=dataset`)
// sends who is in every document the person may read when that changes, and the full list for the documents this tab
// has open; `GET /data/presence/:dataset` seeds the store when the stream (re)connects and again every 30 seconds while
// a list shows avatars (it also lets the server sweep people whose tab vanished without a goodbye).
import { useSyncExternalStore } from 'react'
import { api } from '@/lib/api'
import type { PresenceEntry, PresenceEvent } from './presence'

const RESEED_MS = 30_000

let where: { pid: string; ds: string } | null = null
let docs = new Map<string, PresenceEntry[]>()
const subs = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null
let gen = 0
const notify = () => { for (const fn of subs) { try { fn() } catch { /* ignore */ } } }

/** The live stream of this dataset (re)connected: read who is where. Called by lib/live.ts. */
export function seedListPresence(pid: string, ds: string): void {
  if (!where || where.pid !== pid || where.ds !== ds) { where = { pid, ds }; docs = new Map(); notify() }
  const mine = ++gen
  api<{ documents: { documentId: string; presence: PresenceEntry[] }[] }>(`/p/${encodeURIComponent(pid)}/v1/data/presence/${encodeURIComponent(ds)}`, { passive: true, tag: 'studio.list.presence' })
    .then((r) => {
      if (mine !== gen || where?.pid !== pid || where?.ds !== ds) return
      docs = new Map(r.documents.map((d) => [d.documentId, d.presence]))
      notify()
    })
    .catch(() => { /* offline or no access: the stream's events still arrive */ })
}

/** A `presence` event of the stream (this dataset's): the document's list now. Called by lib/live.ts. */
export function applyListPresence(e: PresenceEvent): void {
  if (!where) return
  const next = new Map(docs)
  if (e.presence.length) next.set(e.documentId, e.presence)
  else next.delete(e.documentId)
  docs = next
  notify()
}

function subscribe(fn: () => void) {
  subs.add(fn)
  if (!timer) timer = setInterval(() => { if (where && document.visibilityState !== 'hidden') seedListPresence(where.pid, where.ds) }, RESEED_MS)
  return () => {
    subs.delete(fn)
    if (!subs.size && timer) { clearInterval(timer); timer = null }
  }
}

const NONE: PresenceEntry[] = []
const cache = new WeakMap<PresenceEntry[], PresenceEntry[]>()
/** The others in a document of this project's dataset (one entry per person or agent; this person's own tabs left out). */
export function useListPresence(pid: string, ds: string, documentId: string): PresenceEntry[] {
  return useSyncExternalStore(subscribe, () => {
    if (!where || where.pid !== pid || where.ds !== ds) return NONE
    const list = docs.get(documentId.replace(/^drafts\./, ''))
    if (!list) return NONE
    let people = cache.get(list)
    if (!people) {
      people = [...new Map(list.filter((e) => !e.self).map((e) => [`${e.kind}:${e.id}`, e])).values()]
      cache.set(list, people.length ? people : NONE)
    }
    return people.length ? people : NONE
  })
}
