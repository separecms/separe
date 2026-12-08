// TES-434: the field hash of `ifMatch` (internal/realtime-design.md). A copy of src/content/field-hash.ts (fieldHash,
// canonicalJson): the Studio and the server must give the same hash for the same value; test/realtime-merge.test.ts
// checks both on the same inputs. No imports, so the server's tests can load this file as it is.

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

/** Deep equality of JSON values (key order ignored; undefined and null alike). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true
  if (typeof a !== typeof b || typeof a !== 'object' || !a || !b) return false
  return canonicalJson(a) === canonicalJson(b)
}
