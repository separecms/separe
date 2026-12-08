// TES-429: edits that could not be saved because the session ended, kept on this device (localStorage) until the
// person signs in again and opens the document. Keyed by user, project, dataset, document and perspective, so they
// only come back to the same person in the same place. Kept for 30 days at most.

export interface UnsavedEdits {
  /** Top-level field → value (null: the field was cleared). */
  fields: Record<string, unknown>
  at: number
}
const PREFIX = 'separe.unsaved.'
const MAX_AGE = 30 * 864e5

export const unsavedKey = (o: { userId: string; pid: string; ds: string; id: string; release?: string | null }) =>
  [o.userId, o.pid, o.ds, o.id, o.release ?? 'draft'].map(encodeURIComponent).join('/')

export const unsavedEdits = {
  get(key: string): UnsavedEdits | null {
    try {
      const v = localStorage.getItem(PREFIX + key)
      if (!v) return null
      const e = JSON.parse(v) as UnsavedEdits
      if (!e?.fields || typeof e.at !== 'number' || Date.now() - e.at > MAX_AGE) { localStorage.removeItem(PREFIX + key); return null }
      return e
    } catch { return null }
  },
  /** Add fields (later values win). */
  put(key: string, fields: Record<string, unknown>) {
    try {
      const before = unsavedEdits.get(key)?.fields ?? {}
      localStorage.setItem(PREFIX + key, JSON.stringify({ fields: { ...before, ...fields }, at: Date.now() } satisfies UnsavedEdits))
    } catch { /* storage full or off */ }
  },
  clear(key: string) { try { localStorage.removeItem(PREFIX + key) } catch { /* storage off */ } },
}
