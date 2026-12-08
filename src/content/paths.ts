// Patch paths: a.b, arr[3], arr[-1], arr[_key=="k"], "dotted.key" not supported (field names are identifiers). A segment
// may hold `-` after its first character for locale keys such as `title.pt-BR` (TES-609: language ids allow it).
import { SepareError } from '../lib/errors.ts'
import { isObj, own, UNSAFE_KEYS, type Obj } from '../lib/json.ts'

export type Seg = { kind: 'field'; name: string } | { kind: 'index'; index: number } | { kind: 'key'; key: string }

/** The characters of an array item's `_key` in a strict path: no quotes, brackets, backslashes or control characters. */
const STRICT_KEY = /^[^"'[\]\\\u0000-\u001f]{1,128}$/
export const STRICT_PATH_HINT = 'Use title, title.pt-BR, seo.title, items[0] or body[_key=="abc"] (no leading, trailing or doubled dots, no spaces)'

/**
 * TES-670: the one strict grammar of a field path that is stored or compared (`ifMatch`, comment anchors, presence):
 * the path in its canonical spelling, or null. Stricter than a patch path so that two spellings never name one field:
 * it starts with a field name, has no leading, trailing or doubled dots and no spaces, writes keys as `[_key=="k"]`
 * and indexes without leading zeros. The spelling is formatPath's: `canonicalPath(p) === formatPath(parsePath(p))`.
 */
export function canonicalPath(path: unknown, maxLength = 300): string | null {
  if (typeof path !== 'string' || !path || path.length > maxLength) return null
  let segs: Seg[]
  try { segs = parsePath(path) } catch { return null }
  if (segs[0].kind !== 'field') return null
  for (const s of segs) {
    if (s.kind === 'key' && !STRICT_KEY.test(s.key)) return null
    if (s.kind === 'index' && !Number.isSafeInteger(s.index)) return null
  }
  return formatPath(segs) === path ? path : null
}

/**
 * @param opts.strict TES-670: only the canonical spelling (canonicalPath); anything else is a 400 invalid_path.
 */
export function parsePath(path: string, opts: { strict?: boolean } = {}): Seg[] {
  if (opts.strict && canonicalPath(path, Infinity) === null) throw new SepareError(400, 'invalid_path', `Invalid path "${String(path).slice(0, 80)}"`, { hint: STRICT_PATH_HINT })
  const segs: Seg[] = []
  const re = /([A-Za-z_][A-Za-z0-9_-]*)|\[(-?\d+)\]|\[_key\s*==\s*["']([^"']+)["']\]|(\.)/y
  let i = 0
  while (i < path.length) {
    re.lastIndex = i
    const m = re.exec(path)
    if (!m) throw new SepareError(400, 'invalid_path', `Invalid path "${path}" at position ${i}`, { hint: 'Use a.b, arr[0], arr[-1] or arr[_key=="abc"]' })
    if (m[1] !== undefined) {
      // A path must never leave the document: `__proto__.x` would read and write Object.prototype of the whole process.
      if (UNSAFE_KEYS.has(m[1])) throw new SepareError(400, 'invalid_path', `Invalid path "${path}": "${m[1]}" is not a field name`, { hint: 'Paths name fields of the document: a.b, arr[0], arr[-1] or arr[_key=="abc"]' })
      segs.push({ kind: 'field', name: m[1] })
    }
    else if (m[2] !== undefined) segs.push({ kind: 'index', index: Number(m[2]) })
    else if (m[3] !== undefined) segs.push({ kind: 'key', key: m[3] })
    i = re.lastIndex
  }
  if (!segs.length) throw new SepareError(400, 'invalid_path', 'Empty path')
  return segs
}

/**
 * TES-719: the segments of a path whose field names may be any key a document can hold (a space, an accent: data an
 * import or a non-strict write stored), or null. Field segments take any character but dots, brackets, quotes and
 * control characters; indexes and keys are parsePath's. Used only through storedPath, so no write creates such a key.
 */
export function parseLoosePath(path: string): Seg[] | null {
  if (typeof path !== 'string' || !path || path.length > 1000) return null
  const segs: Seg[] = []
  const re = /([^.[\]"'\u0000-\u001f]+)|\[(-?\d+)\]|\[_key\s*==\s*["']([^"']+)["']\]|(\.)/y
  let i = 0
  while (i < path.length) {
    re.lastIndex = i
    const m = re.exec(path)
    if (!m) return null
    if (m[1] !== undefined) {
      if (UNSAFE_KEYS.has(m[1])) return null
      segs.push({ kind: 'field', name: m[1] })
    } else if (m[2] !== undefined) segs.push({ kind: 'index', index: Number(m[2]) })
    else if (m[3] !== undefined) segs.push({ kind: 'key', key: m[3] })
    i = re.lastIndex
  }
  return segs.length && segs[0].kind === 'field' ? segs : null
}

/** The hint of a path that is no field path and names no key the document holds. */
export const STORED_KEY_HINT = 'Use a.b, arr[0], arr[-1] or arr[_key=="abc"]. A key the document already holds that is no field name (one with a space, say) is reached by its exact spelling, as in unset: ["seo.old key"]; '
  + 'a key with a dot, a bracket or a quote cannot be named in a path: set its parent object (or the field above it) to the value without that key'

/**
 * TES-719: the segments of a patch path in this document. A field path parses as always (parsePath); a path that is no
 * field path is accepted only when it names a value the document already holds (a stored key with a space, say), so
 * that value can be edited or removed (unset) like any other. Anything else is the 400 invalid_path of parsePath, with
 * a hint that says how to reach such a key.
 */
export function storedPath(doc: unknown, path: string): Seg[] {
  try {
    return parsePath(path)
  } catch (e) {
    if (!(e instanceof SepareError) || e.code !== 'invalid_path') throw e
    const loose = parseLoosePath(path)
    if (!loose) throw e
    if (getPath(doc, loose) !== undefined) return loose
    throw new SepareError(400, 'invalid_path', `${e.message}: no field name, and the document holds no value there`, { details: { path }, hint: STORED_KEY_HINT })
  }
}

function resolveIndex(arr: unknown[], seg: Seg): number {
  if (seg.kind === 'index') return seg.index < 0 ? arr.length + seg.index : seg.index
  if (seg.kind === 'key') return arr.findIndex((x) => isObj(x) && x._key === seg.key)
  return -1
}

export function getPath(root: unknown, segs: Seg[]): unknown {
  let cur: unknown = root
  for (const s of segs) {
    if (s.kind === 'field') cur = isObj(cur) ? own(cur, s.name) : undefined // own properties only (see parsePath)
    else cur = Array.isArray(cur) ? cur[resolveIndex(cur, s)] : undefined
    if (cur === undefined) return undefined
  }
  return cur
}

/** Set a value, creating intermediate objects for field segments. */
export function setPath(root: Obj, segs: Seg[], value: unknown) {
  let cur: unknown = root
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]
    const last = i === segs.length - 1
    if (s.kind === 'field') {
      if (!isObj(cur)) throw pathError(segs, i)
      if (last) { cur[s.name] = value; return }
      const child = own(cur, s.name)
      if (child === undefined || child === null) cur[s.name] = segs[i + 1].kind === 'field' ? {} : []
      cur = cur[s.name]
    } else {
      if (!Array.isArray(cur)) throw pathError(segs, i)
      const idx = resolveIndex(cur, s)
      if (idx < 0 || idx >= cur.length) throw pathError(segs, i, 'Array item not found', itemsHint(cur))
      if (last) { cur[idx] = value; return }
      cur = cur[idx]
    }
  }
}

export function unsetPath(root: Obj, segs: Seg[]) {
  const parent = segs.length === 1 ? root : getPath(root, segs.slice(0, -1))
  const s = segs[segs.length - 1]
  if (s.kind === 'field') { if (isObj(parent)) delete parent[s.name]; return }
  if (Array.isArray(parent)) {
    const idx = resolveIndex(parent, s)
    if (idx >= 0 && idx < parent.length) parent.splice(idx, 1)
  }
}

/** insert: { before|after|replace: "arr[idx]" , items: [...] } */
export function insertAt(root: Obj, spec: { before?: string; after?: string; replace?: string; items: unknown[] }) {
  const where = spec.before ? 'before' : spec.after ? 'after' : spec.replace ? 'replace' : null
  const path = spec.before ?? spec.after ?? spec.replace
  if (!where || !path || !Array.isArray(spec.items)) throw new SepareError(400, 'invalid_patch', 'insert needs before|after|replace and items[]')
  const segs = parsePath(path)
  const last = segs[segs.length - 1]
  if (last.kind === 'field') throw new SepareError(400, 'invalid_patch', 'insert position must end with [index] or [_key=="..."]')
  const arrPath = segs.slice(0, -1)
  let arr = getPath(root, arrPath)
  if (arr === undefined) { setPath(root, arrPath, []); arr = getPath(root, arrPath) }
  if (!Array.isArray(arr)) throw new SepareError(400, 'invalid_patch', `${path} is not inside an array`)
  let idx = resolveIndex(arr, last)
  // TES-611: an anchor key that is not in the array is an error (it went to the start before), as in set and replace.
  if (last.kind === 'key' && idx < 0) throw new SepareError(400, 'invalid_path', `Array item not found: ${path}`, { details: { path, key: last.key },
    hint: `No item of ${formatPath(arrPath) || 'the array'} has _key "${last.key}" (another edit may have removed it). Read the document again and anchor on an item that exists, or use "${formatPath(arrPath)}[-1]" to append` })
  if (last.kind === 'index' && last.index === -1 && arr.length === 0) idx = -1
  if (where === 'before') arr.splice(Math.max(0, idx), 0, ...spec.items)
  else if (where === 'after') arr.splice(idx + 1, 0, ...spec.items)
  else {
    if (idx < 0) throw new SepareError(400, 'invalid_patch', `Nothing to replace at ${path}`)
    arr.splice(idx, 1, ...spec.items)
  }
}

function pathError(segs: Seg[], i: number, msg = 'Path does not match document structure', hint?: string) {
  return new SepareError(400, 'invalid_path', `${msg}: ${formatPath(segs.slice(0, i + 1))}`, hint ? { hint } : {})
}

/** What an array holds, for the hint of a path that names an item it does not have. */
function itemsHint(arr: unknown[]): string {
  const keys = arr.map((x) => (isObj(x) && typeof x._key === 'string' ? x._key : null)).filter((k): k is string => !!k)
  if (!arr.length) return 'The array is empty: add items with insert, or set the whole array'
  return keys.length ? `The array has ${arr.length} item(s) with the keys ${keys.slice(0, 20).map((k) => `"${k}"`).join(', ')}${keys.length > 20 ? ', …' : ''}; read the document again (get_document) for the current keys`
    : `The array has ${arr.length} item(s) without keys: address them by index, [0] to [${arr.length - 1}] (or [-1] for the last)`
}

export function formatPath(segs: Seg[]): string {
  return segs.map((s, i) => (s.kind === 'field' ? (i ? '.' : '') + s.name : s.kind === 'index' ? `[${s.index}]` : `[_key=="${s.key}"]`)).join('')
}
