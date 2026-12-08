// TES-341: documents the person opened recently, for the ⌘K palette's empty state. Stored in this browser only
// (localStorage, per user + project + dataset); every read and write is guarded, so private mode or a full quota
// just means an empty list. Private types (form submissions) are never recorded.

export interface RecentDoc { id: string; type: string; title: string; at: number }

export const RECENT_MAX = 8

const keyOf = (user: string, pid: string, ds: string) => `separe.recent.${user}.${pid}.${ds}`

function read(key: string): RecentDoc[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => x && typeof x.id === 'string' && typeof x.type === 'string') : []
  } catch { return [] }
}

/** The recent documents of this person in this project and dataset, newest first. */
export function recentDocs(user: string | undefined, pid: string, ds: string): RecentDoc[] {
  if (!user) return []
  return read(keyOf(user, pid, ds))
}

/** Records an opened document (moves it to the top; keeps the newest RECENT_MAX). */
export function rememberRecent(user: string | undefined, pid: string, ds: string, doc: { id: string; type: string; title: string }) {
  if (!user || !doc.id) return
  const key = keyOf(user, pid, ds)
  const next = [{ ...doc, at: Date.now() }, ...read(key).filter((x) => x.id !== doc.id)].slice(0, RECENT_MAX)
  try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* private mode or quota: nothing to remember */ }
}

/** Removes entries (e.g. of types the person can no longer read, or documents that are gone). */
export function forgetRecent(user: string | undefined, pid: string, ds: string, keep: (d: RecentDoc) => boolean) {
  if (!user) return
  const key = keyOf(user, pid, ds)
  const all = read(key)
  const kept = all.filter(keep)
  if (kept.length === all.length) return
  try { localStorage.setItem(key, JSON.stringify(kept)) } catch { /* ignore */ }
}
