// TES-434: remote changes into an open Portable Text editor (internal/realtime-design.md#the-sync-model). The editor
// applies `patches` on top of what the person has (their caret and unsaved typing stay); a new `initialValue` would
// remount it. `ptPatches(prev, next)` describes prev → next per block: `unset` a removed block, `insert` a new one after
// its neighbour, `diffMatchPatch` per span when only span text changed, `set` the block otherwise. Null when it cannot
// (no keys, blocks reordered, an empty editor): the input remounts as before.
//
// `markLive` / `isLive`: the editor marks the values it puts into the form from a remote change or a merge, so an input
// can tell them from a wholesale replacement (a locale switch, a restore, a Markdown paste), which still remounts.
import { makePatches, stringifyPatches } from '@sanity/diff-match-patch'
import { sameValue } from './hash.ts'

type KeyedSegment = { _key: string }
type PathSegment = string | number | KeyedSegment
export type PTPatch =
  | { type: 'set'; path: PathSegment[]; value: unknown; origin: 'remote' }
  | { type: 'unset'; path: PathSegment[]; origin: 'remote' }
  | { type: 'insert'; path: PathSegment[]; position: 'before' | 'after'; items: unknown[]; origin: 'remote' }
  | { type: 'diffMatchPatch'; path: PathSegment[]; value: string; origin: 'remote' }

type Block = Record<string, unknown> & { _key: string }
const isBlock = (v: unknown): v is Block => !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Block)._key === 'string'
const keyedList = (v: unknown): v is Block[] => Array.isArray(v) && v.every(isBlock) && new Set(v.map((b) => b._key)).size === v.length

/** Span-level patches when only the text of spans changed (same spans, marks and block properties); else null. */
function spanPatches(a: Block, b: Block): PTPatch[] | null {
  if (a._type !== 'block' || b._type !== 'block') return null
  const ac = a.children, bc = b.children
  if (!keyedList(ac) || !keyedList(bc) || ac.length !== bc.length) return null
  const { children: _a, ...aRest } = a
  const { children: _b, ...bRest } = b
  if (!sameValue(aRest, bRest)) return null
  const out: PTPatch[] = []
  for (let i = 0; i < ac.length; i++) {
    const x = ac[i], y = bc[i]
    if (x._key !== y._key) return null
    const { text: tx, ...rx } = x
    const { text: ty, ...ry } = y
    if (!sameValue(rx, ry) || typeof tx !== 'string' || typeof ty !== 'string') return null
    if (tx !== ty) out.push({ type: 'diffMatchPatch', path: [{ _key: a._key }, 'children', { _key: x._key }, 'text'], value: stringifyPatches(makePatches(tx, ty)), origin: 'remote' })
  }
  return out
}

export function ptPatches(prev: unknown, next: unknown): PTPatch[] | null {
  const p = prev === undefined || prev === null ? [] : prev
  const n = next === undefined || next === null ? [] : next
  if (!keyedList(p) || !keyedList(n) || !p.length) return null
  const P = new Map(p.map((b) => [b._key, b]))
  const N = new Set(n.map((b) => b._key))
  // The blocks both have must keep their order (a move is a remount).
  const kept = n.filter((b) => P.has(b._key)).map((b) => b._key)
  const before = p.filter((b) => N.has(b._key)).map((b) => b._key)
  if (kept.some((k, i) => before[i] !== k)) return null
  if (!kept.length) return null // nothing to anchor new blocks to
  const out: PTPatch[] = []
  for (const b of p) if (!N.has(b._key)) out.push({ type: 'unset', path: [{ _key: b._key }], origin: 'remote' })
  let last: string | null = null
  const pendingHead: Block[] = []
  for (const b of n) {
    const old = P.get(b._key)
    if (!old) {
      if (last) { out.push({ type: 'insert', path: [{ _key: last }], position: 'after', items: [b], origin: 'remote' }) ; last = b._key }
      else pendingHead.push(b)
      continue
    }
    if (pendingHead.length) { out.push({ type: 'insert', path: [{ _key: b._key }], position: 'before', items: pendingHead.splice(0), origin: 'remote' }) }
    if (!sameValue(old, b)) {
      const spans = spanPatches(old, b)
      if (spans) out.push(...spans)
      else out.push({ type: 'set', path: [{ _key: b._key }], value: b, origin: 'remote' })
    }
    last = b._key
  }
  return out
}

// ---------------------------------------------------------------- live values
const live = new WeakSet<object>()
/** Mark a value (and the arrays and objects inside it) as put into the form by a remote change or a merge. */
export function markLive(v: unknown, depth = 0): void {
  if (!v || typeof v !== 'object' || depth > 4) return
  live.add(v)
  if (Array.isArray(v)) return
  for (const x of Object.values(v)) if (Array.isArray(x) || (x && typeof x === 'object')) markLive(x, depth + 1)
}
export const isLive = (v: unknown): boolean => !!v && typeof v === 'object' && live.has(v)
