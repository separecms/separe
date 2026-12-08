// TES-432: the schema option of a field, `options.search` (the settings that do not change a value's shape live in
// `options`, like `options.translate`). No imports beyond JSON helpers: schema meta-validation uses it.
import type { FieldDef, MemberDef } from '../schema/types.ts'
import { isObj } from '../lib/json.ts'

export type SearchOption = { exclude: true } | { weight: number | null }

/** `options.search` of a field: excluded, an explicit weight, `true` (null weight: the default) or unset (undefined). */
export function searchOption(f: FieldDef | MemberDef): SearchOption | undefined {
  const o = f.options?.search
  if (o === undefined) return undefined
  if (o === false) return { exclude: true }
  if (o === true) return { weight: null }
  if (isObj(o) && typeof o.weight === 'number' && Number.isFinite(o.weight)) return { weight: Math.min(10, Math.max(1, Math.round(o.weight))) }
  return undefined
}

/** Meta-validation of `options.search` (src/schema/meta.ts): false, true or { weight: 1–10 }. */
export function checkSearchOption(f: FieldDef | MemberDef, path: string): { path: string; message: string }[] {
  const o = f.options?.search
  if (o === undefined || o === true || o === false) return []
  if (!isObj(o)) return [{ path: `${path}.options.search`, message: 'options.search must be false, true or { "weight": 1–10 }' }]
  const extra = Object.keys(o).filter((k) => k !== 'weight')
  if (extra.length) return [{ path: `${path}.options.search`, message: `options.search takes only "weight" (not ${extra.map((k) => `"${k}"`).join(', ')})` }]
  if (typeof o.weight !== 'number' || !Number.isInteger(o.weight) || o.weight < 1 || o.weight > 10) return [{ path: `${path}.options.search.weight`, message: 'options.search.weight must be a whole number from 1 to 10' }]
  return []
}

