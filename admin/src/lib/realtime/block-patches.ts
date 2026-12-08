// TES-434: block-level patches for long Portable Text fields (internal/realtime-design.md#block-level-patches). Instead of
// the whole field, a draft save sends only the blocks that changed, by `_key`:
//   set    `body[_key=="a"]`: <block>        a changed block            ifMatch on that block (its value when the edit began)
//   unset  `body[_key=="b"]`                 a removed block            ifMatch on that block
//   insert { after: `body[_key=="c"]` }      new blocks, after the kept block before them (before the first kept block
//                                            at the top); ifMatch: the anchor still exists, the new keys do not yet
// so another person's edit of another block never conflicts, and one of the same block (or of the anchor's existence)
// comes back as 409 field_conflict, which the Studio merges at the field level and sends again. Everything goes through
// the normal write pipeline: one transaction (the edit actions of one request), validation, history, provenance.
//
// The whole field is sent instead when that is simpler or not smaller: a short field, blocks moved, no block kept, keys
// a path cannot name, or a change that touches most blocks (a paste, a restore).
// No imports outside this folder, so the server's tests load it as it is (test/realtime-merge.test.ts).
import { fieldHash, sameValue } from './hash.ts'

/** One edit action's patch (src/content/types.ts PatchSpec, the parts used here). */
export interface EditPatch {
  set?: Record<string, unknown>
  unset?: string[]
  insert?: { before?: string; after?: string; items: unknown[] }
  ifMatch?: Record<string, string>
}

/** What a field's change becomes: the parts of the save's first patch, and one more patch per run of new blocks. */
export interface BlockPlan {
  set: Record<string, unknown>
  unset: string[]
  ifMatch: Record<string, string>
  inserts: EditPatch[]
}

export const BLOCK_PATCH_LIMITS = {
  /** Fields whose value is shorter than this (JSON characters) are sent whole. */
  minFieldChars: 2048,
  /** At most this many changed, removed or inserted blocks; more is a rewrite: the whole field. */
  maxBlocks: 40,
  /** Block patches are used only when they are at most this share of the whole field's size. */
  maxShare: 0.5,
}

type Block = Record<string, unknown> & { _key: string }
/** A key a path can name (`[_key=="…"]`; the Studio's keys are letters and digits). */
const KEY = /^[A-Za-z0-9_-]{1,64}$/
/** A field or locale name a dotted path can name. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const keyed = (v: unknown): v is Block[] => Array.isArray(v) && v.every((b) => isObj(b) && typeof b._key === 'string' && KEY.test(b._key)) && new Set(v.map((b) => (b as Block)._key)).size === v.length
const at = (path: string, key: string) => `${path}[_key=="${key}"]`

/** The keyed patches that turn `base` into `mine` at `path` (both arrays of keyed blocks), or null for the whole field. */
export function blockPatchesAt(path: string, base: unknown, mine: unknown): BlockPlan | null {
  if (!keyed(base) || !keyed(mine) || !base.length || !mine.length) return null
  const B = new Map(base.map((b) => [b._key, b]))
  const M = new Set(mine.map((b) => b._key))
  // The blocks both have keep their order (a move rewrites the field).
  const kept = mine.filter((b) => B.has(b._key)).map((b) => b._key)
  const before = base.filter((b) => M.has(b._key)).map((b) => b._key)
  if (!kept.length || kept.some((k, i) => before[i] !== k)) return null
  const plan: BlockPlan = { set: {}, unset: [], ifMatch: {}, inserts: [] }
  let touched = 0
  for (const b of base) {
    if (M.has(b._key)) continue
    plan.unset.push(at(path, b._key))
    plan.ifMatch[at(path, b._key)] = fieldHash(b)
    touched++
  }
  // New blocks in runs: each run after the kept block before it, or (at the top) before the first kept block.
  let last: string | null = null
  let run: Block[] = []
  const flush = (anchor: { after: string } | { before: string }) => {
    if (!run.length) return
    const ref = 'after' in anchor ? anchor.after : anchor.before
    const ifMatch: Record<string, string> = { [`${at(path, ref)}._key`]: fieldHash(ref) }
    for (const n of run) ifMatch[`${at(path, n._key)}._key`] = fieldHash(null) // not there yet (a retried save never adds it twice)
    plan.inserts.push({ insert: 'after' in anchor ? { after: at(path, ref), items: run } : { before: at(path, ref), items: run }, ifMatch })
    touched += run.length
    run = []
  }
  for (const b of mine) {
    const old = B.get(b._key)
    if (!old) { run.push(b); continue }
    flush(last ? { after: last } : { before: b._key })
    if (!sameValue(old, b)) {
      plan.set[at(path, b._key)] = b
      plan.ifMatch[at(path, b._key)] = fieldHash(old)
      touched++
    }
    last = b._key
  }
  flush({ after: last! })
  if (touched > BLOCK_PATCH_LIMITS.maxBlocks || plan.inserts.some((p) => Object.keys(p.ifMatch!).length > 100)) return null
  return plan
}

/**
 * Block patches for a top-level field (`name`): a Portable Text array, or a localized one (`{ en: [...], de: [...] }`)
 * where one locale changed. Null when the whole field should be sent (see the rules at the top).
 */
export function blockPatches(name: string, base: unknown, mine: unknown): BlockPlan | null {
  if (!NAME.test(name)) return null
  let plan: BlockPlan | null = null
  if (Array.isArray(mine)) plan = blockPatchesAt(name, base, mine)
  else if (isObj(base) && isObj(mine)) {
    const keys = [...new Set([...Object.keys(base), ...Object.keys(mine)])].filter((k) => !sameValue(base[k], mine[k]))
    if (keys.length === 1 && NAME.test(keys[0]) && Array.isArray(mine[keys[0]])) plan = blockPatchesAt(`${name}.${keys[0]}`, base[keys[0]], mine[keys[0]])
  }
  if (!plan) return null
  const whole = JSON.stringify(mine).length
  if (whole < BLOCK_PATCH_LIMITS.minFieldChars) return null
  return JSON.stringify(plan).length <= whole * BLOCK_PATCH_LIMITS.maxShare ? plan : null
}

/** The field a patch or conflict path belongs to (`body[_key=="a"]._key` → `body`). */
export const fieldOfPath = (path: string) => path.split(/[.[]/)[0]

/**
 * The server takes at most 100 `ifMatch` paths per patch (src/content/field-hash.ts MAX_IF_MATCH); a save keeps its
 * first patch under this many, sending the fields with the most guarded blocks whole when several change a lot.
 */
export const MAX_SAVE_IF_MATCH = 90

/**
 * A draft save of these fields: the first edit's patch (whole fields and changed or removed blocks, each guarded) and
 * one patch per run of new blocks. `base` is each field's value when the edit began; `empty` says a value clears it.
 */
export function draftSavePatches(entries: [string, unknown][], base: (field: string) => unknown, empty: (v: unknown) => boolean): { patch: EditPatch; inserts: EditPatch[] } {
  const plans = new Map<string, BlockPlan>()
  for (const [k, v] of entries) {
    if (empty(v)) continue
    const plan = blockPatches(k, base(k), v)
    if (plan) plans.set(k, plan)
  }
  // Whole fields count one path each; a plan as many as it guards. The biggest plans go whole until it fits.
  const size = () => entries.length - plans.size + [...plans.values()].reduce((n, p) => n + Object.keys(p.ifMatch).length, 0)
  while (plans.size && size() > MAX_SAVE_IF_MATCH) {
    const [biggest] = [...plans.entries()].sort((a, b) => Object.keys(b[1].ifMatch).length - Object.keys(a[1].ifMatch).length)[0]
    plans.delete(biggest)
  }
  const set: Record<string, unknown> = {}
  const unset: string[] = []
  const ifMatch: Record<string, string> = {}
  const inserts: EditPatch[] = []
  for (const [k, v] of entries) {
    const plan = plans.get(k)
    if (!plan) {
      if (empty(v)) unset.push(k); else set[k] = v
      ifMatch[k] = fieldHash(base(k))
      continue
    }
    Object.assign(set, plan.set)
    unset.push(...plan.unset)
    Object.assign(ifMatch, plan.ifMatch)
    inserts.push(...plan.inserts)
  }
  const patch: EditPatch = { ifMatch }
  if (Object.keys(set).length) patch.set = set
  if (unset.length) patch.unset = unset
  return { patch, inserts }
}
