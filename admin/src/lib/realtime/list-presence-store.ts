// TES-592: the store behind the avatars in document lists and views (lib/realtime/list-presence.ts wires it to the live
// stream and the presence GET). One map per dataset, never a request per row. Rows subscribe by document: an event for
// one document wakes only the rows of that document, and a re-read (every 30 seconds) only the rows whose people
// changed, so a table or a board of hundreds of rows does not re-render as people come and go elsewhere. Pure: test/
// realtime-merge.test.ts measures it with a large view.
import { onePerPerson, type PresenceEntry, type PresenceEvent } from './presence-core.ts'

const NONE: PresenceEntry[] = []
const base = (id: string) => id.replace(/^drafts\./, '')
/** What a row shows of a document's list: one entry per person or agent, this person's own tabs left out. */
const peopleOf = (list: PresenceEntry[]): PresenceEntry[] => {
  const people = onePerPerson(list.filter((e) => !e.self))
  return people.length ? people : NONE
}
const sigOf = (people: PresenceEntry[]) => people.map((e) => `${e.kind}:${e.id}:${e.name}`).join('|')

export interface ListPresenceStore {
  /** The dataset the stream follows changed: start over (every row is woken). */
  reset(pid: string, ds: string): void
  /** A full read of who is where (`GET /data/presence/:dataset`): only the documents whose people changed are woken. */
  seed(pid: string, ds: string, documents: { documentId: string; presence: PresenceEntry[] }[]): void
  /** A `presence` event of the stream: that document's list now. */
  apply(e: PresenceEvent): void
  /** Follow one document (a row); the returned function stops. */
  subscribe(documentId: string, fn: () => void): () => void
  /** The others in a document of this dataset (the same array while they do not change). */
  people(pid: string, ds: string, documentId: string): PresenceEntry[]
  /** How many rows follow documents now. */
  size(): number
  where(): { pid: string; ds: string } | null
}

export function createListPresenceStore(): ListPresenceStore {
  let at: { pid: string; ds: string } | null = null
  let docs = new Map<string, PresenceEntry[]>()
  const subs = new Map<string, Set<() => void>>()
  let count = 0
  const wake = (id: string) => { for (const fn of subs.get(id) ?? []) { try { fn() } catch { /* ignore */ } } }
  const wakeAll = () => { for (const id of [...subs.keys()]) wake(id) }
  const set = (id: string, list: PresenceEntry[]): boolean => {
    const next = peopleOf(list)
    const cur = docs.get(id) ?? NONE
    if (sigOf(cur) === sigOf(next)) return false
    if (next.length) docs.set(id, next)
    else docs.delete(id)
    return true
  }
  return {
    reset(pid, ds) { at = { pid, ds }; docs = new Map(); wakeAll() },
    seed(pid, ds, documents) {
      if (!at || at.pid !== pid || at.ds !== ds) return
      const seen = new Set<string>()
      const changed: string[] = []
      for (const d of documents) { const id = base(d.documentId); seen.add(id); if (set(id, d.presence)) changed.push(id) }
      for (const id of [...docs.keys()]) if (!seen.has(id) && set(id, NONE)) changed.push(id)
      for (const id of changed) wake(id)
    },
    apply(e) {
      if (!at) return
      const id = base(e.documentId)
      if (set(id, e.presence)) wake(id)
    },
    subscribe(documentId, fn) {
      const id = base(documentId)
      let s = subs.get(id)
      if (!s) subs.set(id, (s = new Set()))
      s.add(fn)
      count++
      return () => {
        const cur = subs.get(id)
        if (!cur?.delete(fn)) return
        count--
        if (!cur.size) subs.delete(id)
      }
    },
    people(pid, ds, documentId) {
      if (!at || at.pid !== pid || at.ds !== ds) return NONE
      return docs.get(base(documentId)) ?? NONE
    },
    size: () => count,
    where: () => at,
  }
}
