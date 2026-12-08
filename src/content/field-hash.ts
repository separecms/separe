// TES-434: per-field optimistic concurrency (internal/realtime-design.md). A patch may carry `ifMatch: { <path>: <hash> }`:
// the hash of the value each path had when the writer read it. Before the patch is applied, every path is read from the
// stored version and hashed; any mismatch refuses the whole transaction with 409 field_conflict and the current values,
// so the writer can merge and send again. Edits to other fields never conflict, unlike a whole-document ifRevisionID.
//
// `fieldHash` is mirrored in the Studio (admin/src/lib/realtime/hash.ts; test/realtime-merge.test.ts checks both give the
// same results): canonical JSON (keys sorted; undefined and a missing value are null) hashed with two 32-bit FNV-1a
// variants into 16 hex digits. Not cryptographic: it only tells two versions of one field apart.
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { canonicalPath, getPath, parsePath, STRICT_PATH_HINT } from './paths.ts'

/** Canonical JSON: object keys sorted, undefined as null (a missing field and null are the same "empty" value). */
export function canonicalJson(v: unknown): string {
  if (v === undefined || v === null) return 'null'
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

/** The hash of a field value, as `ifMatch` expects it (16 hex digits). */
export function fieldHash(v: unknown): string {
  const s = canonicalJson(v)
  let a = 0x811c9dc5
  let b = 0x050c5d1f
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15)
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
}

/** The top-level fields of a document with their hashes (MCP get_document `fieldHashes`; system fields left out). */
export function fieldHashes(doc: Obj | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!doc) return out
  for (const [k, v] of Object.entries(doc)) if (!k.startsWith('_')) out[k] = fieldHash(v)
  return out
}

export const MAX_IF_MATCH = 100
/** Security review (W-E): a conflict returns a current value only up to this size, and all of them up to MAX_CONFLICT_BYTES. */
export const MAX_CONFLICT_VALUE_BYTES = 64 * 1024
export const MAX_CONFLICT_BYTES = 256 * 1024

export const FIELD_CONFLICT_HINT = 'Someone else changed these fields since you read them: merge your change with details.conflicts[].value and send it again with ifMatch set to each conflict\'s current hash (or read the document again)'

/**
 * A path of `ifMatch` in its one spelling (`seo.title`, `title.pt-BR`, `body[_key=="a1"].children[0].text`), or a 400.
 * The strict grammar of paths.ts (TES-670): two spellings never name the same field (each conflict carries the field's
 * value: aliases would multiply the answer), and unsafe names (`__proto__`, …) are refused.
 */
function ifMatchPath(path: string): string {
  const p = canonicalPath(path)
  if (p === null) throw new SepareError(400, 'invalid_patch', `ifMatch path "${path.slice(0, 80)}" is not a field path`, { hint: STRICT_PATH_HINT })
  return p
}

/** Check the shape of `ifMatch` (400 invalid_patch); returns the paths with their hashes, each path once. */
export function parseIfMatch(ifMatch: unknown): [string, string][] {
  if (ifMatch === undefined || ifMatch === null) return []
  if (!isObj(ifMatch)) throw new SepareError(400, 'invalid_patch', 'ifMatch must be an object of path → field hash', { hint: '{ "ifMatch": { "title": "<fieldHashes.title from get_document>" } }' })
  const entries = Object.entries(ifMatch)
  if (entries.length > MAX_IF_MATCH) throw new SepareError(400, 'invalid_patch', `ifMatch names at most ${MAX_IF_MATCH} paths`, { hint: 'Guard the top-level fields you change, not every nested path' })
  const seen = new Set<string>()
  const out: [string, string][] = []
  for (const [raw, h] of entries) {
    if (typeof h !== 'string' || !/^[0-9a-f]{16}$/.test(h)) throw new SepareError(400, 'invalid_patch', `ifMatch.${raw.slice(0, 80)} must be a field hash (16 hex digits)`, { hint: 'Use fieldHashes from get_document, or the hash of the value you read (docs/reference/mutations-and-actions.md#ifmatch)' })
    const path = ifMatchPath(raw)
    if (seen.has(path)) throw new SepareError(400, 'invalid_patch', `ifMatch names ${path} twice`)
    seen.add(path)
    out.push([path, h])
  }
  return out
}

/**
 * Throw 409 field_conflict when a path of `ifMatch` no longer holds the value the writer read. `doc` is the stored
 * version the patch applies to. Each conflict carries the current value when it is small enough
 * (MAX_CONFLICT_VALUE_BYTES each, MAX_CONFLICT_BYTES in all); a larger one has `valueOmitted: true` and its size: read
 * the document again for it.
 */
export function checkIfMatch(id: string, doc: Obj | null | undefined, ifMatch: unknown): void {
  const entries = parseIfMatch(ifMatch)
  if (!entries.length) return
  const conflicts: { path: string; expected: string; current: string; value?: unknown; valueOmitted?: true; bytes?: number }[] = []
  let total = 0
  for (const [path, expected] of entries) {
    const value = doc ? getPath(doc, parsePath(path)) : undefined
    const current = fieldHash(value)
    if (current === expected) continue
    const bytes = value === undefined ? 4 : JSON.stringify(value).length
    if (bytes > MAX_CONFLICT_VALUE_BYTES || total + bytes > MAX_CONFLICT_BYTES) conflicts.push({ path, expected, current, valueOmitted: true, bytes })
    else { total += bytes; conflicts.push({ path, expected, current, value: value === undefined ? null : value }) }
  }
  if (!conflicts.length) return
  const omitted = conflicts.some((c) => c.valueOmitted)
  throw new SepareError(409, 'field_conflict', `${conflicts.map((c) => c.path).join(', ')} of ${id} changed since you read ${conflicts.length === 1 ? 'it' : 'them'}`, {
    details: { id, rev: typeof doc?._rev === 'string' ? doc._rev : null, conflicts },
    hint: omitted ? `${FIELD_CONFLICT_HINT}. Values over ${MAX_CONFLICT_VALUE_BYTES / 1024} KB are left out (valueOmitted): read the document again for them` : FIELD_CONFLICT_HINT,
  })
}
