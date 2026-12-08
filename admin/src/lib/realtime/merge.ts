// TES-434: the three-way merge of concurrent edits (internal/realtime-design.md#the-sync-model). `merge3(base, mine,
// theirs)` combines the person's unsaved value of a field (`mine`, started from `base`) with what is stored now
// (`theirs`). Rules:
//   - unchanged on one side: the other side's value; the same change on both sides: that value
//   - text (strings the mode allows): diff-match-patch, the patches base → theirs applied to mine; a hunk that does not
//     apply is a conflict (both changed the same characters) and mine wins
//   - objects: per key; arrays of keyed items (`_key`: Portable Text blocks, spans, array items): by key, items added on
//     one side keep their place after their previous neighbour, a delete on one side and an edit on the other keeps the
//     edit (reported); arrays without keys and other values are atomic: both changed differently is a conflict, mine wins
// Conflicts come back as paths (`title`, `body[_key=="a1"].children[_key=="s1"].text`), so the editor can tell the
// person that their version was kept and offer the other one. Tested in test/realtime-merge.test.ts.
import { cleanupSemantic, makeDiff } from '@sanity/diff-match-patch'
import { sameValue } from './hash.ts'

/**
 * Which strings merge as text: `all` (a string or text field, localized ones included), `spans` (only `text` keys,
 * the span text of Portable Text and the like), `none` (dates, slugs, choices, URLs: atomic).
 */
export type TextMode = 'all' | 'spans' | 'none'

export interface MergeResult {
  value: unknown
  /** Paths where both sides changed the same thing and `mine` was kept. */
  conflicts: string[]
}

type Item = Record<string, unknown> & { _key: string }
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const keyed = (v: unknown): v is Item[] => {
  if (!Array.isArray(v)) return false
  const seen = new Set<string>()
  for (const i of v) {
    if (!isObj(i) || typeof i._key !== 'string' || seen.has(i._key)) return false
    seen.add(i._key)
  }
  return true
}

export function merge3(base: unknown, mine: unknown, theirs: unknown, mode: TextMode = 'spans', path = ''): MergeResult {
  const conflicts: string[] = []
  const value = merge(base, mine, theirs, path, null, mode, conflicts)
  return { value, conflicts }
}

/** One side's change of a text, in the base's coordinates: replace base[start, end) with `text`. */
interface Edit { start: number; end: number; text: string }
function edits(base: string, side: string): Edit[] {
  const out: Edit[] = []
  let pos = 0
  for (const [op, text] of cleanupSemantic(makeDiff(base, side))) {
    if (op === 0) { pos += text.length; continue }
    const last = out[out.length - 1]
    const e = last && last.end === pos ? last : (out.push({ start: pos, end: pos, text: '' }), out[out.length - 1])
    if (op === -1) { e.end += text.length; pos += text.length } else e.text += text
  }
  return out
}

/**
 * Merge two texts that both changed from `base` (a diff3 on word-level diffs): the edits of both sides apply when they
 * touch different parts of the base; null when they overlap (both changed the same words, or both inserted different
 * text at the same place).
 */
export function mergeText(base: string, mine: string, theirs: string): string | null {
  const all = [...edits(base, mine).map((e) => ({ ...e, side: 0 })), ...edits(base, theirs).map((e) => ({ ...e, side: 1 }))]
    .sort((a, b) => a.start - b.start || a.end - b.end || a.side - b.side)
  for (let i = 1; i < all.length; i++) {
    const a = all[i - 1], b = all[i]
    if (a.side === b.side) continue
    const overlap = b.start < a.end || (a.start === a.end && b.start === b.end && a.start === b.start) || (a.start === b.start && (a.start === a.end || b.start === b.end))
    if (overlap) return null
  }
  let out = ''
  let pos = 0
  for (const e of all) { out += base.slice(pos, e.start) + e.text; pos = e.end }
  return out + base.slice(pos)
}

function merge(base: unknown, mine: unknown, theirs: unknown, path: string, key: string | null, mode: TextMode, conflicts: string[]): unknown {
  if (sameValue(mine, theirs)) return mine
  if (sameValue(base, mine)) return theirs
  if (sameValue(base, theirs)) return mine
  // Both changed, differently.
  if (typeof mine === 'string' && typeof theirs === 'string' && (mode === 'all' || (mode === 'spans' && key === 'text'))) {
    const merged = mergeText(typeof base === 'string' ? base : '', mine, theirs)
    if (merged !== null) return merged
    conflicts.push(path)
    return mine
  }
  if (isObj(mine) && isObj(theirs) && (base === undefined || base === null || isObj(base)) && mine._type === theirs._type) {
    const b = isObj(base) ? base : {}
    const out: Record<string, unknown> = {}
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const v = merge(b[k], mine[k], theirs[k], path ? `${path}.${k}` : k, k, mode, conflicts)
      if (v !== undefined) out[k] = v
    }
    return out
  }
  if (keyed(mine) && keyed(theirs) && (base === undefined || base === null || Array.isArray(base))) {
    return mergeKeyed(keyed(base) ? base : [], mine, theirs, path, mode, conflicts)
  }
  conflicts.push(path)
  return mine
}

const order = (l: Item[]) => l.map((i) => i._key)
/** Did a side reorder the items it shares with the base? */
function reordered(base: Item[], side: Item[]): boolean {
  const inSide = new Set(order(side))
  const inBase = new Set(order(base))
  const a = order(base).filter((k) => inSide.has(k))
  const b = order(side).filter((k) => inBase.has(k))
  return a.some((k, i) => b[i] !== k)
}

function mergeKeyed(base: Item[], mine: Item[], theirs: Item[], path: string, mode: TextMode, conflicts: string[]): Item[] {
  const B = new Map(base.map((i) => [i._key, i]))
  const M = new Map(mine.map((i) => [i._key, i]))
  const T = new Map(theirs.map((i) => [i._key, i]))
  const at = (k: string) => `${path}[_key=="${k}"]`
  /** The merged item, or undefined when it is deleted. */
  const decide = (k: string): Item | undefined => {
    const inM = M.has(k), inT = T.has(k), inB = B.has(k)
    if (inM && inT) return merge(B.get(k), M.get(k), T.get(k), at(k), null, mode, conflicts) as Item
    const only = (inM ? M : T).get(k)!
    if (!inB) return only // added on one side
    if (sameValue(B.get(k), only)) return undefined // deleted on the other side, unchanged here
    conflicts.push(at(k)) // deleted on one side, changed on the other: the change is kept
    return only
  }
  // The order of the side that reordered (theirs when both did); items only on the other side follow their neighbour.
  const [lead, other] = reordered(base, theirs) || !reordered(base, mine) ? [theirs, mine] : [mine, theirs]
  const leadKeys = new Set(order(lead))
  const out: Item[] = []
  for (const i of lead) { const v = decide(i._key); if (v !== undefined) out.push(v) }
  other.forEach((i, idx) => {
    if (leadKeys.has(i._key)) return
    const v = decide(i._key)
    if (v === undefined) return
    let pos = 0
    for (let j = idx - 1; j >= 0; j--) {
      const found = out.findIndex((x) => x._key === other[j]._key)
      if (found >= 0) { pos = found + 1; break }
    }
    out.splice(pos, 0, v)
  })
  return out
}
