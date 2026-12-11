// TES-787: the rules behind an instant Studio, without React or the network, so test/instant.test.ts reads this file as
// it is (no imports).
//   Optimistic writes: a small, safe change (a status, an assignee, a rename, a move) shows in the TanStack Query cache
//   at once; the write runs; on a refusal the cache goes back to what it was (`runOptimistic`).
//   One Undo: every reversible action pushes its inverse here (`createUndoStack`); the toast's Undo button and ⌘Z take
//   the same entry, so an inverse never runs twice.
//   Peek (TES-788): what Space does in a list (`spaceAction`), and the elements that name a document to peek at or a
//   query to preload on intent (`data-peek-*`, `data-prefetch`).

// ---------------------------------------------------------------- optimistic writes

export type QueryKey = readonly unknown[]

/** The part of TanStack Query's QueryClient that an optimistic write uses. */
export interface CacheLike {
  cancelQueries(filters: { queryKey: QueryKey }): Promise<unknown>
  getQueriesData(filters: { queryKey: QueryKey }): [QueryKey, unknown][]
  setQueryData(key: QueryKey, value: unknown): unknown
  invalidateQueries(filters: { queryKey: QueryKey }): Promise<unknown>
}

/** One change to the cache: every query under `key` (a prefix) that holds data gets `update(old)`. */
export interface CachePatch {
  key: QueryKey
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  update: (old: any) => unknown
}

/**
 * Applies the patches and returns how to put the cache back. Queries in flight under the keys are cancelled first, so
 * an older answer does not overwrite the change. Restoring goes in reverse order, so two patches of one query end
 * with the value from before both.
 */
export async function patchCache(cache: CacheLike, patches: CachePatch[]): Promise<{ restore: () => void }> {
  await Promise.all(patches.map((p) => cache.cancelQueries({ queryKey: p.key })))
  const saved: [QueryKey, unknown][] = []
  for (const p of patches) {
    for (const [key, old] of cache.getQueriesData({ queryKey: p.key })) {
      if (old === undefined) continue
      const next = p.update(old)
      if (next === old) continue
      saved.push([key, old])
      cache.setQueryData(key, next)
    }
  }
  return { restore: () => { for (const [key, old] of saved.reverse()) cache.setQueryData(key, old) } }
}

export interface OptimisticPlan<T> {
  /** Cache changes shown at once. */
  patches?: CachePatch[]
  /** A screen's own state shown at once (a moved card); `rollback` undoes it when the write fails. */
  apply?: () => void
  rollback?: () => void
  /** The write. Its refusal rolls everything back. */
  write: () => Promise<T>
  /** More queries to read again once the write is done (the patched ones always are). */
  settle?: QueryKey[]
}
export type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown }

/** Shows the change, runs the write, rolls back on a refusal, then reads the touched queries again. */
export async function runOptimistic<T>(cache: CacheLike | null, plan: OptimisticPlan<T>): Promise<Outcome<T>> {
  const snapshot = cache && plan.patches?.length ? await patchCache(cache, plan.patches) : null
  plan.apply?.()
  try {
    return { ok: true, value: await plan.write() }
  } catch (error) {
    plan.rollback?.()
    snapshot?.restore()
    return { ok: false, error }
  } finally {
    if (cache) {
      const keys = [...(plan.patches ?? []).map((p) => p.key), ...(plan.settle ?? [])]
      const seen = new Set<string>()
      for (const k of keys) { const s = JSON.stringify(k); if (!seen.has(s)) { seen.add(s); void cache.invalidateQueries({ queryKey: k }) } }
    }
  }
}

type Row = Record<string, unknown>
const rowId = (r: unknown) => (r && typeof r === 'object' ? ((r as Row)._id ?? (r as Row).id) : undefined)
const mapList = (list: unknown, id: string, fn: (row: Row) => Row) =>
  Array.isArray(list) && list.some((r) => rowId(r) === id) ? list.map((r) => (rowId(r) === id ? fn(r as Row) : r)) : list

/**
 * A cached list with `fn` applied to the row `id` (its `_id` or `id`): an infinite query's `pages` of `rows`, a page's
 * `rows`, or a plain array. Anything else comes back as it was (the same object).
 */
export function mapCachedRows(old: unknown, id: string, fn: (row: Row) => Row): unknown {
  if (Array.isArray(old)) return mapList(old, id, fn)
  if (!old || typeof old !== 'object') return old
  const o = old as Row
  if (Array.isArray(o.pages)) {
    const pages = o.pages.map((pg) => (pg && typeof pg === 'object' && Array.isArray((pg as Row).rows) ? (() => { const rows = mapList((pg as Row).rows, id, fn); return rows === (pg as Row).rows ? pg : { ...(pg as Row), rows } })() : pg))
    return pages.some((pg, i) => pg !== (o.pages as unknown[])[i]) ? { ...o, pages } : old
  }
  if (Array.isArray(o.rows)) { const rows = mapList(o.rows, id, fn); return rows === o.rows ? old : { ...o, rows } }
  return old
}

/** Groups ids by a value they had (one write per old value), e.g. to set each submission's status back. */
export function groupByValue<V>(ids: string[], valueOf: (id: string) => V): { value: V; ids: string[] }[] {
  const out: { value: V; ids: string[] }[] = []
  for (const id of ids) {
    const v = valueOf(id)
    const g = out.find((x) => Object.is(x.value, v) || JSON.stringify(x.value) === JSON.stringify(v))
    if (g) g.ids.push(id)
    else out.push({ value: v, ids: [id] })
  }
  return out
}

// ---------------------------------------------------------------- one Undo

export interface UndoEntry {
  id: number
  /** What was done ("Note deleted"), as the toast says it. */
  label: string
  /** The inverse. Throws when it cannot run (the caller shows why). */
  run: () => unknown
  expiresAt: number
}

/**
 * The reversible actions of this tab, newest last. An entry lives as long as its toast (`ttlMs`); `take` removes it
 * before it runs, so the toast's button and ⌘Z never run one inverse twice.
 */
export function createUndoStack(opts: { now?: () => number; max?: number } = {}) {
  const now = opts.now ?? Date.now
  const max = opts.max ?? 20
  let seq = 0
  let entries: UndoEntry[] = []
  const live = () => { const t = now(); entries = entries.filter((e) => e.expiresAt > t); return entries }
  return {
    push(label: string, run: () => unknown, ttlMs: number): UndoEntry {
      const e = { id: ++seq, label, run, expiresAt: now() + ttlMs }
      entries = [...live(), e].slice(-max)
      return e
    },
    /** The newest entry that can still run. */
    latest: (): UndoEntry | null => live().at(-1) ?? null,
    /** Removes and returns an entry (the newest without an id); null when it is gone or ran already. */
    take(id?: number): UndoEntry | null {
      const list = live()
      const e = id === undefined ? list.at(-1) : list.find((x) => x.id === id)
      if (!e) return null
      entries = entries.filter((x) => x !== e)
      return e
    },
    drop(id: number) { entries = entries.filter((x) => x.id !== id) },
    size: () => live().length,
  }
}
export type UndoStack = ReturnType<typeof createUndoStack>

// ---------------------------------------------------------------- peek and intent

/** A document a row names: what the peek card shows, and what a hover preloads. */
export interface PeekTarget { id: string; type: string; title?: string; href?: string }

/** The attributes that make an element a peekable row (Space and the hover button find it by them). */
export function peekAttrs(t: PeekTarget): Record<string, string> {
  return { 'data-peek-id': t.id, 'data-peek-type': t.type, ...(t.title ? { 'data-peek-title': t.title } : {}), ...(t.href ? { 'data-peek-href': t.href } : {}) }
}

interface ElementLike { closest(sel: string): { getAttribute(n: string): string | null } | null }

/** The peekable row an element is in, or null. */
export function peekTargetOf(el: unknown): PeekTarget | null {
  const row = el && typeof (el as ElementLike).closest === 'function' ? (el as ElementLike).closest('[data-peek-id]') : null
  const id = row?.getAttribute('data-peek-id')
  const type = row?.getAttribute('data-peek-type')
  if (!row || !id || !type) return null
  const title = row.getAttribute('data-peek-title') ?? undefined
  const href = row.getAttribute('data-peek-href') ?? undefined
  return { id, type, ...(title ? { title } : {}), ...(href ? { href } : {}) }
}

/**
 * What Space does: open the focused row's card, close it when it shows that row already, or close it when the focus is
 * on nothing (the page itself). Anywhere else (a button, a field) Space keeps its own meaning.
 */
export function spaceAction(open: PeekTarget | null, focused: PeekTarget | null, idle: boolean): { kind: 'open'; target: PeekTarget } | { kind: 'close' } | { kind: 'none' } {
  if (focused) return open && open.id === focused.id ? { kind: 'close' } : { kind: 'open', target: focused }
  if (open && idle) return { kind: 'close' }
  return { kind: 'none' }
}

/** A query to preload on intent: `doc:<type>/<id>` (the editor's document info), `type:<type>` (a list's views), `release:<id>`. */
export type PrefetchSpec = { kind: 'doc'; type: string; id: string } | { kind: 'type'; type: string } | { kind: 'release'; id: string }

export function parsePrefetch(s: string | null | undefined): PrefetchSpec | null {
  if (!s) return null
  const i = s.indexOf(':')
  if (i < 1) return null
  const kind = s.slice(0, i), rest = s.slice(i + 1)
  if (!rest) return null
  if (kind === 'type') return { kind, type: rest }
  if (kind === 'release') return { kind, id: rest }
  if (kind === 'doc') { const j = rest.indexOf('/'); return j > 0 && j < rest.length - 1 ? { kind, type: rest.slice(0, j), id: rest.slice(j + 1) } : null }
  return null
}

/** The element's preload: its `data-prefetch`, or the document of a peekable row. */
export function prefetchOf(el: unknown): PrefetchSpec | null {
  const at = el && typeof (el as ElementLike).closest === 'function' ? (el as ElementLike).closest('[data-prefetch],[data-peek-id]') : null
  if (!at) return null
  const own = parsePrefetch(at.getAttribute('data-prefetch'))
  if (own) return own
  const id = at.getAttribute('data-peek-id'), type = at.getAttribute('data-peek-type')
  return id && type ? { kind: 'doc', type, id } : null
}
export const prefetchKey = (s: PrefetchSpec) => (s.kind === 'doc' ? `doc:${s.type}/${s.id}` : s.kind === 'type' ? `type:${s.type}` : `release:${s.id}`)
