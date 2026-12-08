export type Obj = Record<string, unknown>
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A JSON text column: its parsed value, or `fallback` when it is empty, not text or not JSON. */
export const parseJsonColumn = <T>(v: unknown, fallback: T): T => { if (typeof v !== 'string' || !v) return fallback; try { return JSON.parse(v) as T } catch { return fallback } }
/** A nullable column as text: null and undefined stay null. */
export const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
/** A numeric column: null, undefined and anything not numeric are 0. */
export const num = (v: unknown): number => Number(v ?? 0) || 0
export const clone = <T>(v: T): T => structuredClone(v)
/**
 * Keys that reach an object's prototype instead of its own data. Anything that walks or merges client-supplied keys or
 * paths (patch paths, settings merges, dotted attribute paths) must refuse or skip them: `a.__proto__.x = 1` writes to
 * Object.prototype, which every object of the process then inherits.
 */
export const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])
/** An own property of an object (never an inherited one such as `__proto__` or `constructor`). */
export const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined)

/** Stable stringify with sorted keys (ETags, settings files). */
export function stableStringify(v: unknown, indent = 0): string {
  const sort = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(sort)
    if (isObj(x)) {
      const out: Obj = {}
      for (const k of Object.keys(x).sort((a, b) => (a.startsWith('_') === b.startsWith('_') ? a.localeCompare(b) : a.startsWith('_') ? -1 : 1))) out[k] = sort(x[k])
      return out
    }
    return x
  }
  return JSON.stringify(sort(v), null, indent)
}

/**
 * True when `v` holds an object or array more than `max` levels below its root (the root is level 0). The recursion is
 * bounded by `max`, so a body nested thousands of levels deep is answered here instead of overflowing the stack in a
 * clone, normalization or validation pass further on.
 */
export function deeperThan(v: unknown, max: number): boolean {
  if (v === null || typeof v !== 'object') return false
  if (max < 0) return true
  if (Array.isArray(v)) { for (const x of v) if (deeperThan(x, max - 1)) return true; return false }
  for (const k in v as Obj) if (deeperThan((v as Obj)[k], max - 1)) return true
  return false
}

/**
 * Every object with a string `_ref` in a value (a reference, strong or weak), depth first in document order; what a
 * reference holds besides `_ref` is walked too. `maxDepth`: how many levels below `v` are read (arrays count);
 * `stop`: asked before each step, true ends the walk.
 */
export function eachRef(v: unknown, visit: (ref: Obj & { _ref: string }) => void, opts: { maxDepth?: number; stop?: () => boolean } = {}): void {
  const max = opts.maxDepth ?? Infinity
  const walk = (x: unknown, depth: number): void => {
    if (depth > max || opts.stop?.()) return
    if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return }
    if (!isObj(x)) return
    if (typeof x._ref === 'string') visit(x as Obj & { _ref: string })
    for (const k in x) if (k !== '_ref') walk(x[k], depth + 1)
  }
  walk(v, 0)
}
