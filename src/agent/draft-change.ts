// TES-931: what an agent changed in a draft that waits for a person (agent_proposals.change), field by field, so the
// review shows that change only, Approve keeps it and Reject undoes it without touching what a person wrote.
//
//   before   the value before the agent's change (absent: the field was empty); a person's value, or what was published
//   after    hashes of the values the agent gave the field (fieldHash): enough to tell whether its text still stands
//
// A field `holds` while the draft has one of the agent's values, is `gone` when it is back to what it was before (undone
// by a person or by the revert of a run) and `edited` when somebody else changed it since. An object field (SEO) is
// recorded per member and a localized field per language; a list or rich text is one field.
// Written by the commit listener (./index.ts), read by the draft reviews (./draft-review.ts). Pure.
import { objectFields, type SchemaIndex } from '../schema/builtins.ts'
import type { FieldDef } from '../schema/types.ts'
import { clone, isObj, type Obj } from '../lib/json.ts'
import { fieldHash } from '../content/field-hash.ts'
import { getPath, parsePath, setPath, unsetPath } from '../content/paths.ts'

export interface ChangedField { before?: unknown; after: string[] }
export interface DraftChange {
  /** The agent created the document: it had neither a draft nor a published version before. */
  created?: true
  /**
   * TES-935: the writes the change is made of, for the review that settles them (src/ai/content-reviews.ts). Absent: not all
   * of them are known.
   */
  writes?: string[]
  fields: Record<string, ChangedField>
}
export type FieldState = 'holds' | 'gone' | 'edited'

/** The agent's values of one field that are remembered (its newest ones). */
const MAX_AFTER = 20
/** More writes than this in one waiting change are not listed. */
const MAX_WRITES = 200
const same = (a: unknown, b: unknown) => fieldHash(a) === fieldHash(b)
const mapOrNone = (v: unknown): v is Obj | undefined | null => v === undefined || v === null || isObj(v)

/** The fields that differ between two versions of a document, by path. */
export function changedFields(schema: SchemaIndex, type: string, before: Obj | null, after: Obj | null): Map<string, { before: unknown; after: unknown }> {
  const out = new Map<string, { before: unknown; after: unknown }>()
  const walk = (a: Obj, b: Obj, fields: readonly FieldDef[] | undefined, prefix: string) => {
    // In the order of the schema, as the editor shows the fields; what the type does not know comes last.
    for (const k of new Set([...(fields ?? []).map((f) => f.name), ...Object.keys(a), ...Object.keys(b)])) {
      if (k.startsWith('_')) continue
      one(a[k], b[k], fields?.find((f) => f.name === k), `${prefix}${k}`)
    }
  }
  const one = (a: unknown, b: unknown, f: FieldDef | undefined, path: string) => {
    if (same(a, b)) return
    if (f && mapOrNone(a) && mapOrNone(b)) {
      const x = a ?? {}, y = b ?? {}
      if (f.localized) { for (const l of new Set([...Object.keys(x), ...Object.keys(y)])) one(x[l], y[l], { ...f, localized: false }, `${path}.${l}`); return }
      const members = objectFields(schema, f)
      if (members) { walk(x, y, members, `${path}.`); return }
    }
    out.set(path, { before: a, after: b })
  }
  walk(before ?? {}, after ?? {}, schema.get(type)?.fields, '')
  return out
}

/**
 * The agent's change after one more of its writes (`before` → `after`, the draft on both sides). A field somebody else
 * changed in between starts again from their value: that is what a rejection brings back. `write`: the write's id, when
 * the draft is all of the document that it changed (null: it is not listed, so no review settles it).
 */
export function addChange(prev: DraftChange | null, diff: ReturnType<typeof changedFields>, created: boolean, write: string | null = null): DraftChange {
  const fields = { ...prev?.fields }
  for (const [path, d] of diff) {
    const had = fields[path]
    const goesOn = !!had && had.after.includes(fieldHash(d.before))
    const before = goesOn ? had.before : d.before
    if (same(before, d.after)) { delete fields[path]; continue }
    fields[path] = { ...(before === undefined || before === null ? {} : { before }), after: [...(goesOn ? had.after : []), fieldHash(d.after)].slice(-MAX_AFTER) }
  }
  const writes = prev && !prev.writes ? undefined : [...(prev?.writes ?? []), ...(write ? [write] : [])]
  return { ...(created || prev?.created ? { created: true as const } : {}), ...(writes && writes.length <= MAX_WRITES ? { writes } : {}), fields }
}

export const valueAt = (doc: Obj | null | undefined, path: string): unknown => { try { return doc ? getPath(doc, parsePath(path)) : undefined } catch { return undefined } }

export function stateOf(f: ChangedField, now: unknown): FieldState {
  return same(now, f.before) ? 'gone' : f.after.includes(fieldHash(now)) ? 'holds' : 'edited'
}

/** Nothing of the agent's change is left in the draft (a document it created stays its change). */
export const isGone = (c: DraftChange, draft: Obj): boolean => !c.created && Object.entries(c.fields).every(([p, f]) => stateOf(f, valueAt(draft, p)) === 'gone')

/** The patch that takes the agent's values out of the draft, the draft as it is then, and what stays because somebody else changed it. */
export function undoChange(c: DraftChange, draft: Obj): { patch: { set?: Obj; unset?: string[] }; result: Obj; undone: string[]; kept: string[] } {
  const result = clone(draft)
  const set: Obj = {}
  const unset = new Set<string>()
  const undone: string[] = [], kept: string[] = []
  for (const [path, f] of Object.entries(c.fields)) {
    const st = stateOf(f, valueAt(draft, path))
    if (st === 'gone') continue
    if (st === 'edited') { kept.push(path); continue }
    undone.push(path)
    if ('before' in f) { set[path] = f.before; setPath(result, parsePath(path), clone(f.before)) } else { unset.add(path); unsetPath(result, parsePath(path)) }
  }
  // An object the change leaves without a value goes with it: no empty SEO object or language map stays behind.
  for (const path of [...unset]) {
    for (let p = path; p.includes('.');) {
      p = p.slice(0, p.lastIndexOf('.'))
      const v = valueAt(result, p)
      if (!isObj(v) || Object.keys(v).some((k) => !k.startsWith('_'))) break
      unsetPath(result, parsePath(p))
      for (const u of [...unset]) if (u.startsWith(`${p}.`)) unset.delete(u)
      unset.add(p)
    }
  }
  return { patch: { ...(Object.keys(set).length ? { set } : {}), ...(unset.size ? { unset: [...unset] } : {}) }, result, undone, kept }
}
